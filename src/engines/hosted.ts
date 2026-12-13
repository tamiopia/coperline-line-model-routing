/**
 * Engine 2: hosted. TypeSafe Jev (via OpenRouter's decisions API) suggests a
 * tier; policy.ts still decides, and floors still come after (floors applied after the engine; engine or task text cannot go below a floor (rule 7)).
 *
 * Why Jev and not a chat LLM: Jev returns typed numbers (a probability per
 * question), costs $0.042 per 1M input tokens with free output, and answers
 * in well under a second. A chat model asked "easy or hard?" returns prose
 * we would have to parse. Two rules from that experience shape the design:
 *
 *  - Ask SMALL questions. One broad "simple or complex?" question routed
 *    almost everything to simple in Google's test. So we ask two atomic
 *    questions: is it sensitive, and does it need more than one step?
 *  - Send a BOUNDED state, never the conversation. The full Pi history is
 *    tens of thousands of tokens; Jev needs the task text, the touched paths
 *    and the signal counters, capped by policy `state_max_chars`.
 *
 * Modes (policy `engines.hosted.mode`):
 *  - shadow: Jev is called, its pick is recorded in the trace on the next
 *    decision (`engine_input.hosted_shadow`), and the RULES engine's
 *    suggestion is what policy acts on. Decisions are unchanged; the shadow
 *    picks are the evidence for trusting Jev later.
 *  - active: the last completed Jev pick is the suggestion. Until the first
 *    pick lands, and after any failure, the rules engine suggests instead.
 *
 * Failure is a normal path, not an exception that escapes: no API key, an
 * HTTP error, a timeout, or a malformed answer all fall back to the rules
 * engine and are recorded in the shadow info. The router core is synchronous
 * (decisions happen between calls, E4), so `suggest()` never awaits the
 * network: it returns the best suggestion available NOW and starts (or
 * reuses) a background Jev call whose result lands on a later decision.
 * `refreshNow()` is the awaitable form, used by the smoke script and tests.
 *
 * Effort: always "default", same as the rules engine. policy.effort.mode is
 * never_change; Jev also suggesting an effort would change nothing and would
 * risk invalidating the message cache on some providers.
 */

import { modelForTier, type Policy } from "../policy.ts";
import { RulesEngine } from "./rules.ts";
import type { Engine, EngineFeatures, EngineOutput } from "./types.ts";

export const JEV_ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
export const JEV_MODEL = "typesafe/jev-1.14";

export interface JevAnswers {
	sensitive: number;
	multiStep: number;
}

export interface JevPick {
	answers: JevAnswers;
	/** Policy model name the answers map to. */
	model: string;
	confidence: number;
	reason: string;
	latencyMs: number;
	usage: { inputTokens: number | null; costUsd: number | null } | null;
}

export interface HostedShadowInfo {
	mode: string;
	for_call_index: number;
	/** The model Jev would have suggested, or null when the call failed. */
	pick_model: string | null;
	sensitive: number | null;
	multi_step: number | null;
	confidence: number | null;
	/** Set when Jev failed and the rules engine covered. Never silent. */
	error: string | null;
	latency_ms: number | null;
	jev_input_tokens: number | null;
	jev_cost_usd: number | null;
}

type FetchFn = (url: string, init: Record<string, unknown>) => Promise<any>;

export interface HostedOptions {
	/** Engine used whenever Jev has no usable pick. Defaults to rules. */
	fallback?: Engine;
	/** Injectable for tests. Defaults to global fetch. */
	fetchFn?: FetchFn;
	/** Defaults to process.env.OPENROUTER_API_KEY. Null means "no key". */
	apiKey?: string | null;
	/** Injectable clock in ms, for deterministic tests. */
	nowMs?: () => number;
}

/**
 * The two questions, kept atomic on purpose (see header). `noul` is Jev's
 * yes/no type: it returns the probability that the statement is true.
 */
function jevQuestions() {
	return {
		sensitive: {
			type: "noul",
			instructions:
				"Does this task touch money movement, payments, billing, authentication, or other security-sensitive code, or otherwise need extra care to be correct?",
			criteria: {
				true: "The task involves payments, billing, money, authentication, security, or a correctness-critical change.",
				false: "The task is ordinary code work with no such sensitivity.",
			},
		},
		multi_step: {
			type: "noul",
			instructions:
				"Does completing this task require more than one sequential step of reasoning, simulation, or deduction, rather than a single direct lookup, format check, or one-step edit?",
			criteria: {
				true: "The task needs several chained steps of reasoning or work before it is done.",
				false: "The task can be done in one direct step.",
			},
		},
	};
}

/** Strict shape check: anything unusable throws, and the caller falls back. */
export function parseJevAnswers(payload: unknown): JevAnswers {
	const answers = (payload as any)?.answers;
	if (!answers || typeof answers !== "object") throw new Error("jev: response has no `answers` object");
	const read = (key: string): number => {
		const a = answers[key];
		if (!a || a.type !== "noul") throw new Error(`jev: answer "${key}" is not a noul answer`);
		const v = a.noul;
		if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
			throw new Error(`jev: answer "${key}" noul is not a probability in 0..1 (got ${JSON.stringify(v)})`);
		}
		return v;
	};
	return { sensitive: read("sensitive"), multiStep: read("multi_step") };
}

/** Map the two probabilities to a tier. Sensitive wins: being wrong is not symmetric. */
export function pickFromAnswers(policy: Policy, a: JevAnswers): { model: string; confidence: number; tier: string } {
	const cfg = policy.engines.hosted;
	const sensitiveAt = cfg.sensitive_threshold ?? 0.5;
	const multiAt = cfg.multi_step_threshold ?? 0.5;
	const tiers = policy.tiers;
	const top = tiers[tiers.length - 1];
	if (a.sensitive >= sensitiveAt) {
		return { model: modelForTier(policy, top).name, confidence: a.sensitive, tier: top };
	}
	if (a.multiStep >= multiAt) {
		const mid = tiers.length > 2 ? tiers[1] : top;
		return { model: modelForTier(policy, mid).name, confidence: a.multiStep, tier: mid };
	}
	return { model: modelForTier(policy, tiers[0]).name, confidence: 1 - a.multiStep, tier: tiers[0] };
}

export class HostedEngine implements Engine {
	readonly name = "hosted";
	private policy: Policy;
	private fallbackEngine: Engine;
	private fetchFn: FetchFn;
	private apiKey: string | null;
	private nowMs: () => number;

	private lastPick: JevPick | null = null;
	private lastShadow: HostedShadowInfo | null = null;
	private inFlight: Promise<JevPick | null> | null = null;
	private lastFeatures: EngineFeatures | null = null;

	constructor(policy: Policy, opts: HostedOptions = {}) {
		this.policy = policy;
		this.fallbackEngine = opts.fallback ?? new RulesEngine(policy);
		this.fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init as any));
		this.apiKey = opts.apiKey === undefined ? (process.env.OPENROUTER_API_KEY ?? null) : opts.apiKey;
		this.nowMs = opts.nowMs ?? (() => Date.now());
	}

	private get cfg() {
		return this.policy.engines.hosted;
	}

	private get mode(): string {
		return this.cfg.mode ?? "shadow";
	}

	/**
	 * Bounded state for Jev: task text (truncated), touched paths (capped)
	 * and signal counters. Never the conversation, never tool output.
	 */
	buildState(f: EngineFeatures): Record<string, unknown> {
		const budget = this.cfg.state_max_chars ?? 2000;
		const taskBudget = Math.max(200, Math.floor(budget * 0.6));
		return {
			task: (f.taskText ?? "").slice(0, taskBudget),
			touched_paths: f.touchedPaths.slice(0, 10),
			call_index: f.callIndex,
			current_model: f.currentModel,
			signals: {
				immediate: f.signals.immediate,
				hysteresis_met: f.signals.hysteresisMet,
				clean_turns: f.signals.cleanTurns,
				counters: f.signals.counters,
			},
		};
	}

	buildRequest(f: EngineFeatures): Record<string, unknown> {
		return {
			model: this.cfg.model ?? JEV_MODEL,
			state: this.buildState(f),
			questions: jevQuestions(),
		};
	}

	/**
	 * One Jev call, awaited. Returns the pick, or null after recording the
	 * failure in the shadow info. Never throws: a hosted engine that takes
	 * the router down with it has failed its only job.
	 */
	async refreshNow(f: EngineFeatures): Promise<JevPick | null> {
		this.lastFeatures = f;
		if (!this.cfg.enabled) {
			this.recordShadow(f, null, "hosted engine disabled in policy; rules engine used");
			return null;
		}
		if (!this.apiKey) {
			this.recordShadow(f, null, "no OPENROUTER_API_KEY set; rules engine used");
			return null;
		}
		const started = this.nowMs();
		try {
			const controller = new AbortController();
			const timeoutMs = this.cfg.timeout_ms ?? 5000;
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			let res: any;
			try {
				res = await this.fetchFn(JEV_ENDPOINT, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${this.apiKey}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(this.buildRequest(f)),
					signal: controller.signal,
				});
			} finally {
				clearTimeout(timer);
			}
			if (!res || res.ok !== true) {
				throw new Error(`jev HTTP ${res?.status ?? "no response"}`);
			}
			const payload = await res.json();
			const answers = parseJevAnswers(payload);
			const mapped = pickFromAnswers(this.policy, answers);
			const usage = (payload as any)?.usage ?? null;
			const pick: JevPick = {
				answers,
				model: mapped.model,
				confidence: mapped.confidence,
				reason:
					`jev sensitive=${answers.sensitive.toFixed(2)} multi_step=${answers.multiStep.toFixed(2)} ` +
					`-> ${mapped.tier} tier (${mapped.model}) via ${this.cfg.model ?? JEV_MODEL}`,
				latencyMs: this.nowMs() - started,
				usage: {
					inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : null,
					costUsd: typeof usage?.cost === "number" ? usage.cost : null,
				},
			};
			this.lastPick = pick;
			this.recordShadow(f, pick, null);
			return pick;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.recordShadow(f, null, `jev call failed (${msg}); rules engine used`);
			return null;
		}
	}

	private recordShadow(f: EngineFeatures, pick: JevPick | null, error: string | null): void {
		this.lastShadow = {
			mode: this.mode,
			for_call_index: f.callIndex,
			pick_model: pick?.model ?? null,
			sensitive: pick?.answers.sensitive ?? null,
			multi_step: pick?.answers.multiStep ?? null,
			confidence: pick?.confidence ?? null,
			error,
			latency_ms: pick?.latencyMs ?? null,
			jev_input_tokens: pick?.usage.inputTokens ?? null,
			jev_cost_usd: pick?.usage.costUsd ?? null,
		};
	}

	/** Start a background refresh if none is running. Fire-and-forget by design. */
	private kickRefresh(f: EngineFeatures): void {
		if (this.inFlight) return;
		this.inFlight = this.refreshNow(f).then(
			() => {
				this.inFlight = null;
			},
			() => {
				this.inFlight = null;
			},
		);
	}

	suggest(f: EngineFeatures): EngineOutput {
		const fallback = this.fallbackEngine.suggest(f);
		if (!this.cfg.enabled) return fallback;

		this.kickRefresh(f);

		// Shadow: the rules suggestion is what policy acts on. Jev's pick is
		// recorded for the next trace record via shadowInfo().
		if (this.mode !== "active") return fallback;

		// Active: use the last completed Jev pick when we have one. The pick
		// stays valid only while its inputs have not changed beyond the
		// signal counters, which is why a fresh refresh is kicked every call.
		if (this.lastPick) {
			return {
				model: this.lastPick.model,
				effort: "default",
				confidence: this.lastPick.confidence,
				reason: this.lastPick.reason,
			};
		}
		return fallback;
	}

	/**
	 * The most recent Jev outcome, for the trace. Read-once: the router calls
	 * this once per decision, so each pick is recorded exactly once.
	 */
	shadowInfo(): HostedShadowInfo | null {
		const s = this.lastShadow;
		this.lastShadow = null;
		return s;
	}

	/** Last successful pick, or null. Used by the smoke script. */
	getLastPick(): JevPick | null {
		return this.lastPick;
	}

	/** Features from the most recent refresh, or null. Used by the smoke script. */
	getLastFeatures(): EngineFeatures | null {
		return this.lastFeatures;
	}
}
