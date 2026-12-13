/**
 * The router core: holds session state and runs engine -> cost -> policy ->
 * trace for each decision.
 *
 * Kept separate from index.ts (which only registers Pi hooks) so the whole
 * decision path can be unit-tested with no Pi, no provider and no clock.
 *
 * WHEN decisions happen (E4): between calls. `decideForNextCall` is invoked
 * after a call's outcome is known, and the model it picks takes effect on the
 * NEXT call via pi.setModel. We never decide inside before_provider_request,
 * because by then the payload is already built and the choice would silently
 * apply one call later than the trace claims.
 */

import { estimate, type CostEstimate } from "./cost.ts";
import { HostedEngine } from "./engines/hosted.ts";
import type { Engine } from "./engines/types.ts";
import { applyPolicy, fallbackModel, modelByName, providerFailurePlan, type Decision, type Policy, type PolicyModel, type ProviderFailurePlan } from "./policy.ts";
import { Signals } from "./signals.ts";
import { forkSubtask, formatSubtaskSpec, type SubtaskSpec } from "./subtask.ts";
import type { TraceProviderError, TraceRecord, TraceWriter } from "./trace.ts";

export interface RouterOptions {
	policy: Policy;
	engine: Engine;
	trace: TraceWriter;
	/** Model the session starts on, as a policy model name. */
	startModel?: string | null;
	/** Injectable clock, in milliseconds. */
	nowMs?: () => number;
}

export interface CallUsage {
	cacheRead: number;
	cacheWrite: number;
	uncachedInput: number;
	output: number;
	costUsdFromProvider: number | null;
	model: string;
	/** Per-call wall clock in ms, measured from the previous noteCallStarted. */
	latencyMs?: number | null;
}

export class Router {
	readonly policy: Policy;
	private engine: Engine;
	/** The hosted engine when the policy selects it, for its trace info. */
	private hosted: HostedEngine | null = null;
	private trace: TraceWriter;
	private nowMs: () => number;
	private signals: Signals;

	private callIndex = 0;
	private currentModelName: string | null;
	private touchedPaths: string[] = [];
	private taskText = "";
	private switchesSoFar = 0;
	private callsSinceLastSwitch = Number.MAX_SAFE_INTEGER;
	private lastCallStartedMs: number | null = null;
	private compactionSinceLastCall = false;
	private lastPrefixTokens = 0;
	/**
	 * When each model last served a call, by policy model name.
	 *
	 * The cache is per model and survives a switch away (E2), so pricing a
	 * return needs this rather than one session-wide "seconds since last call".
	 * G20.
	 */
	private lastCallAtByModel = new Map<string, number>();
	private usage: CallUsage[] = [];
	/** Per-call wall clock, for the latency target that policy reports on. */
	private latenciesMs: number[] = [];

	/** Set by `/route off`. While pinned, no decision is applied. */
	private pinnedModel: string | null = null;

	/** Consecutive provider failures on the current model. */
	private consecutiveProviderErrors = 0;
	/** When the current failure streak began, for the retry window (G23). */
	private providerErrorWindowStartMs: number | null = null;
	/**
	 * Model we were on before an outage forced us down, or null.
	 *
	 * A temporary downgrade is not a routing decision — an outage chose it — so
	 * it never counts as a switch, and we climb back as soon as the preferred
	 * model answers again. Without that, the outage silently becomes the new
	 * normal for the rest of the task.
	 */
	private temporaryDowngradeFrom: string | null = null;

	/** Scoped paths of the current sub-task, or null outside one (subtask.ts). */
	private subtaskPaths: string[] | null = null;
	/** How many sub-tasks this session has started. */
	private subtaskCount = 0;

	constructor(opts: RouterOptions) {
		this.policy = opts.policy;
		this.engine = opts.engine;
		this.trace = opts.trace;
		this.hosted = opts.engine instanceof HostedEngine ? opts.engine : null;
		this.nowMs = opts.nowMs ?? (() => Date.now());
		this.currentModelName = opts.startModel ?? null;
		this.signals = new Signals(
			{
				failed_commands_in_a_row: this.policy.step_up.hysteresis?.failed_commands_in_a_row ?? 0,
				failing_test_runs_in_a_row: this.policy.step_up.hysteresis?.failing_test_runs_in_a_row ?? 0,
				same_file_edits: this.policy.step_up.hysteresis?.same_file_edits ?? 0,
				turns_without_progress: this.policy.step_up.hysteresis?.turns_without_progress ?? 0,
			},
			// Reading code is not progress: only an edit or a test run is
			// (policy.progress.require_edit_or_test).
			{ requireEditOrTest: this.policy.progress?.require_edit_or_test === true },
		);
	}

	get currentModel(): string | null {
		return this.currentModelName;
	}

	/**
	 * Tell the router which model the session actually starts on.
	 *
	 * Must be called from session_start. Without it the first decision sees
	 * `current = null`, records `switched: false`, and so never calls
	 * setModel — leaving the provider on the starting model while the trace
	 * claims the new one. That divergence was a real bug found in the first
	 * end-to-end run (observations/E7).
	 */
	setCurrentModel(modelName: string | null): void {
		this.currentModelName = modelName;
	}

	get isPinned(): boolean {
		return this.pinnedModel !== null;
	}

	get signalsView(): Signals {
		return this.signals;
	}

	setTaskText(text: string): void {
		this.taskText = text ?? "";
	}

	/**
	 * Level-2 routing (src/subtask.ts): start a fresh-context sub-task.
	 *
	 * What happens, in order:
	 *  1. The spec is validated and assembled as NEW text (formatSubtaskSpec).
	 *     A spec with no goal throws before any state changes.
	 *  2. Signal counters reset: the sub-task has not failed yet, so the
	 *     parent's failures must not argue for its model.
	 *  3. Touched paths are replaced by the spec's filesInScope, so floors
	 *     are checked against what the sub-task may touch.
	 *  4. The normal decision path runs with newSubtask: true. The estimate
	 *     prices the switch as a cold-cache write for the sub-task's own
	 *     prefix, and the trace record is `level: "subtask"`, so a sub-task
	 *     decision can always be told apart from a per-call one.
	 *
	 * The parent context is never edited. The spec text is returned for the
	 * caller (the /route subtask command) to use as the sub-task's starting
	 * context in its own session; the parent's cache keeps its prefix.
	 * Returns null when routing is off (pinned). Throws on an invalid spec.
	 */
	startSubtask(spec: SubtaskSpec): { startContext: string; startModel: string | null; scopedPaths: string[]; decision: Decision } | null {
		if (this.policy.subtask?.enabled === false) throw new Error("subtask: level-2 routing is disabled in policy (subtask.enabled)");
		const maxChars = spec.maxChars ?? this.policy.subtask?.spec_max_chars;
		const startContext = formatSubtaskSpec(maxChars ? { ...spec, maxChars } : spec);
		const scoped = forkSubtask(spec, null).scopedPaths;
		this.subtaskCount++;
		this.signals.reset();
		this.touchedPaths = [...scoped];
		this.subtaskPaths = scoped;
		this.taskText = String(spec.goal ?? "");
		const out = this.decideForNextCall({ newSubtask: true });
		if (!out) return null;
		return { startContext, startModel: out.decision.to_model, scopedPaths: scoped, decision: out.decision };
	}

	/** Paths the current sub-task may touch, or null outside a sub-task. */
	get currentSubtaskPaths(): string[] | null {
		return this.subtaskPaths ? [...this.subtaskPaths] : null;
	}

	/** How many sub-tasks this session has started. */
	get subtasksStarted(): number {
		return this.subtaskCount;
	}

	notePath(path: string): void {
		const p = path.replace(/\\/g, "/");
		if (!this.touchedPaths.includes(p)) this.touchedPaths.push(p);
	}

	noteCompaction(): void {
		this.compactionSinceLastCall = true;
	}

	/** Called when a request goes out, to measure cache warmth next time. */
	noteCallStarted(prefixTokens: number): void {
		this.callIndex++;
		this.callsSinceLastSwitch = this.callsSinceLastSwitch === Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : this.callsSinceLastSwitch + 1;
		// TTL is measured from request start (policy), so stamp it here.
		this.lastCallStartedMs = this.nowMs();
		// Stamp the model that is serving THIS call, so a later return to it
		// can be priced as a read.
		if (this.currentModelName) this.lastCallAtByModel.set(this.currentModelName, this.lastCallStartedMs);
		this.lastPrefixTokens = prefixTokens;
		this.compactionSinceLastCall = false;
	}

	recordUsage(u: CallUsage): void {
		this.usage.push(u);
		if (this.lastCallStartedMs !== null) {
			const ms = this.nowMs() - this.lastCallStartedMs;
			this.latenciesMs.push(ms);
			// Carry the measured latency on the usage record itself (FIX 1),
			// so RESULTS can compute median/p90 per config from traces alone.
			// An explicit value from the caller wins; the router clock is the
			// fallback and is the same clock the receipt uses.
			if (u.latencyMs === undefined || u.latencyMs === null) u.latencyMs = ms;
		}
		// Only a call that actually produced tokens counts as recovery.
		//
		// Pi emits a usage record even for a call that failed upstream, with
		// every token count at zero. Treating that as success reset the
		// consecutive-error count on every 429, so `retry_count` never passed
		// max_retries and the provider fallback could never fire — the router
		// would sit on a dead model forever. Found in the G15 run
		// (observations/G15-signal-test.md).
		const producedTokens = u.output > 0 || u.uncachedInput > 0 || u.cacheRead > 0 || u.cacheWrite > 0;
		if (producedTokens) {
			this.consecutiveProviderErrors = 0;
			this.providerErrorWindowStartMs = null;
		}
	}

	/** True when an outage forced us below the model we would otherwise use. */
	get isTemporarilyDowngraded(): boolean {
		return this.temporaryDowngradeFrom !== null;
	}

	/** Decide what to do about a model that keeps failing (G23). */
	planForProviderFailure(retryAfterS: number | null): ProviderFailurePlan {
		if (this.providerErrorWindowStartMs === null) this.providerErrorWindowStartMs = this.nowMs();
		const elapsedInWindowS = (this.nowMs() - this.providerErrorWindowStartMs) / 1000;
		return providerFailurePlan(this.policy, this.currentModelName ?? this.policy.models[0].name, this.touchedPaths, {
			consecutiveErrors: this.consecutiveProviderErrors,
			elapsedInWindowS,
			retryAfterS,
		});
	}

	/**
	 * Record a provider-forced move. Deliberately does NOT touch
	 * switchesSoFar: an outage must not spend the task's switch budget
	 * (policy.provider_errors.counts_as_switch = false).
	 */
	applyProviderForcedMove(target: PolicyModel, plan: ProviderFailurePlan): void {
		const from = this.currentModelName;
		if (plan.action === "temporary_downgrade" && from) this.temporaryDowngradeFrom = from;
		this.currentModelName = target.name;
		this.consecutiveProviderErrors = 0;
		this.providerErrorWindowStartMs = null;
		this.trace.write({
			call_index: this.callIndex,
			level: plan.action === "temporary_downgrade" ? "provider_forced_downgrade" : "provider_forced_fallback",
			engine: null,
			engine_input: { plan: plan.action, reason: plan.reason, restore_to: this.temporaryDowngradeFrom },
			rule_fired: `provider_forced:${plan.action}`,
			decision: {
				from_model: from,
				to_model: target.name,
				effort: null,
				// NOT a switch: the router did not choose this.
				switched: false,
			},
		});
	}

	/** The model to climb back to, or null if we are not downgraded. */
	pendingRestoreTarget(): PolicyModel | null {
		if (this.temporaryDowngradeFrom === null) return null;
		if (this.policy.provider_errors.temporary_downgrade?.restore_when_available === false) return null;
		return modelByName(this.policy, this.temporaryDowngradeFrom);
	}

	applyRestore(target: PolicyModel): void {
		const from = this.currentModelName;
		this.temporaryDowngradeFrom = null;
		this.currentModelName = target.name;
		this.trace.write({
			call_index: this.callIndex,
			level: "provider_forced_restore",
			engine: null,
			engine_input: { reason: `${target.name} answered again; leaving the temporary downgrade` },
			rule_fired: "provider_forced:restore",
			decision: { from_model: from, to_model: target.name, effort: null, switched: false },
		});
	}

	/** Trace a task we are stopping because nothing safe is left (G23). */
	recordProviderUnavailable(plan: ProviderFailurePlan): void {
		this.trace.write({
			call_index: this.callIndex,
			level: "provider_unavailable",
			engine: null,
			engine_input: { reason: plan.reason, touched_paths: this.touchedPaths.slice(0, 10) },
			rule_fired: "provider_unavailable:stop_task",
			decision: null,
			task_outcome: "stopped_provider_unavailable",
		});
	}

	/**
	 * Returns true when the model should be swapped for a healthier one.
	 *
	 * The error gets its OWN trace record rather than being attached to the
	 * next decision. Attaching it meant a genuine switch landing on the same
	 * record was excluded from switch counts by the very filter meant to stop
	 * provider retries being miscounted — an undercount instead of an
	 * overcount. Found in the second end-to-end run (observations/E7).
	 */
	recordProviderError(err: TraceProviderError): { shouldFallback: boolean; retryCount: number } {
		this.consecutiveProviderErrors++;
		const maxRetries = this.policy.provider_errors.max_retries ?? 0;
		const shouldFallback = this.consecutiveProviderErrors > maxRetries;
		this.trace.write({
			call_index: this.callIndex,
			level: "provider_error",
			engine: null,
			engine_input: { consecutive_on_current_model: this.consecutiveProviderErrors, max_retries: maxRetries, will_fall_back: shouldFallback },
			// No decision on this record: a provider failure is not a routing
			// decision, so there is nothing here for a switch count to read.
			decision: null,
			provider_error: err,
			retry_count: this.consecutiveProviderErrors,
		});
		return { shouldFallback, retryCount: this.consecutiveProviderErrors };
	}

	/** Pin one model and stop routing (`/route off`). */
	pin(modelName: string): void {
		modelByName(this.policy, modelName); // throws if unknown
		this.pinnedModel = modelName;
		this.currentModelName = modelName;
	}

	unpin(): void {
		this.pinnedModel = null;
	}

	private expectedRemainingCalls(): number {
		const total = this.policy.switching.expected_total_calls_per_task ?? 0;
		return Math.max(0, total - this.callIndex);
	}

	/**
	 * Estimated spend on this task so far, in stand-in-price dollars.
	 *
	 * Real spend is $0 on this pool (G6), so the cost ceiling necessarily binds
	 * on the estimate. Same arithmetic as the receipt, so the number the
	 * ceiling uses is the number a human is shown.
	 */
	estimatedSpendUsd(): number {
		let total = 0;
		for (const u of this.usage) {
			const m = this.policy.models.find((x) => x.name === u.model || x.id === u.model);
			if (!m) continue;
			const prov = this.policy.providers[m.provider];
			total += (u.cacheRead * (prov?.cache_read_multiplier ?? 1) + u.cacheWrite * (prov?.cache_write_multiplier ?? 1) + u.uncachedInput) * (m.input_usd_per_mtok / 1_000_000);
			total += u.output * (m.output_usd_per_mtok / 1_000_000);
		}
		return total;
	}

	private secondsSinceLastCall(): number {
		if (this.lastCallStartedMs === null) return Number.POSITIVE_INFINITY;
		return (this.nowMs() - this.lastCallStartedMs) / 1000;
	}

	/** Seconds since `modelName` last served a call, or null if it never has. */
	private secondsSinceModelLastUsed(modelName: string): number | null {
		const at = this.lastCallAtByModel.get(modelName);
		if (at === undefined) return null;
		return (this.nowMs() - at) / 1000;
	}

	/** Price the move from the current model to a candidate. */
	priceAgainst(candidate: PolicyModel): CostEstimate {
		const from = this.currentModelName ? modelByName(this.policy, this.currentModelName) : candidate;
		return estimate(this.policy, {
			fromModel: from,
			toModel: candidate,
			prefixTokens: this.lastPrefixTokens,
			secondsSinceLastCall: this.secondsSinceLastCall(),
			expectedRemainingCalls: this.expectedRemainingCalls(),
			expectedOutputTokensPerCall: this.policy.switching.expected_output_tokens_per_call ?? 0,
			compactionSinceLastCall: this.compactionSinceLastCall,
			targetLastUsedSecondsAgo: this.secondsSinceModelLastUsed(candidate.name),
		});
	}

	/**
	 * Decide the model for the next call, trace it, and return the decision.
	 * Returns null when routing is off.
	 */
	decideForNextCall(opts: { newSubtask?: boolean } = {}): { decision: Decision; estimate: CostEstimate; record: TraceRecord } | null {
		if (this.pinnedModel !== null) {
			this.trace.write({
				call_index: this.callIndex,
				level: "routing_off",
				engine: null,
				rule_fired: `pinned:${this.pinnedModel}`,
				decision: { from_model: this.pinnedModel, to_model: this.pinnedModel, effort: null, switched: false },
			});
			return null;
		}

		const signalsRaw = this.signals.summary();
		// FIX 3: latency enforcement. When the policy enforces the latency
		// target and too many calls in this task have exceeded it, the next
		// decision steps up (never down) via a `latency_over_target` reason
		// in applyPolicy. Fast calls never add this reason.
		const signals = { ...signalsRaw, latencyOverTarget: this.latencyOverTarget() };
		const suggestion = this.engine.suggest({
			taskText: this.taskText,
			touchedPaths: [...this.touchedPaths],
			signals,
			callIndex: this.callIndex,
			currentModel: this.currentModelName,
		});
		// Engine 2's own record (shadow pick, or the failure that made it fall
		// back to rules). Read-once, so each Jev outcome is traced exactly once
		// and never silently dropped. Null for the rules engine.
		const hostedShadow = this.hosted ? this.hosted.shadowInfo() : null;

		const candidate = modelByName(this.policy, suggestion.model);
		const est = estimate(this.policy, {
			fromModel: this.currentModelName ? modelByName(this.policy, this.currentModelName) : candidate,
			toModel: candidate,
			prefixTokens: this.lastPrefixTokens,
			secondsSinceLastCall: this.secondsSinceLastCall(),
			expectedRemainingCalls: this.expectedRemainingCalls(),
			expectedOutputTokensPerCall: this.policy.switching.expected_output_tokens_per_call ?? 0,
			compactionSinceLastCall: this.compactionSinceLastCall,
			newSubtask: opts.newSubtask,
			targetLastUsedSecondsAgo: this.secondsSinceModelLastUsed(candidate.name),
		});

		const decision = applyPolicy(this.policy, suggestion, this.currentModelName, this.touchedPaths, signals, {
			cacheWarm: est.cache_warm,
			expectedRemainingCalls: this.expectedRemainingCalls(),
			breakEvenCalls: est.break_even_calls,
			switchesSoFar: this.switchesSoFar,
			callsSinceLastSwitch: this.callsSinceLastSwitch,
			coldCacheReason: est.cold_cache_reason,
			estimatedSpendUsd: this.estimatedSpendUsd(),
		});

		const record = this.trace.write({
			call_index: this.callIndex,
			level: opts.newSubtask ? "subtask" : "call",
			engine: this.engine.name,
			engine_input: {
				touched_paths: this.touchedPaths.slice(0, 10),
				signals: signals.counters,
				immediate: signals.immediate,
				hysteresis_met: signals.hysteresisMet,
				clean_turns: signals.cleanTurns,
				turns_with_real_work: signals.turnsWithRealWork,
				expected_remaining_calls: this.expectedRemainingCalls(),
				estimated_spend_usd: this.estimatedSpendUsd(),
				cost_ceiling_usd: this.policy.limits?.cost_ceiling_usd_per_task ?? null,
				calls_over_latency_target: this.callsOverLatencyTarget(),
				hosted_shadow: hostedShadow,
			},
			engine_output: { model: suggestion.model, effort: suggestion.effort, confidence: suggestion.confidence, reason: suggestion.reason },
			rule_fired: decision.rule_fired,
			decision: {
				from_model: decision.from_model,
				to_model: decision.to_model,
				effort: decision.effort,
				switched: decision.switched,
				blocked_by: decision.blocked_by,
				wanted_model: decision.wanted_model,
				mandatory: decision.mandatory,
			},
			estimate: {
				prefix_tokens: est.prefix_tokens,
				seconds_since_last_call: Number.isFinite(est.seconds_since_last_call) ? est.seconds_since_last_call : -1,
				cache_ttl_s: est.cache_ttl_s,
				cache_warm: est.cache_warm,
				stay_cost: est.stay_cost,
				switch_cost: est.switch_cost,
				stay_cost_per_call: est.stay_cost_per_call,
				switch_cost_per_call: est.switch_cost_per_call,
				unit: est.unit,
				// null, not MAX_SAFE_INTEGER: "9007199254740991 calls" reads as
				// a computed number when it means "switching never repays".
				break_even_calls: est.never_breaks_even ? null : est.break_even_calls,
				never_breaks_even: est.never_breaks_even,
				cold_cache_reason: est.cold_cache_reason,
				target_cache_warm: est.target_cache_warm,
				target_last_used_s: est.target_last_used_s,
				prices_are_stand_in: est.prices_are_stand_in,
				cache_observed: est.cache_observed,
			},
			// Provider errors live on their own records (see recordProviderError),
			// so a decision record never carries one. That keeps switch counts
			// readable without a provider outage distorting them.
			provider_error: null,
			retry_count: 0,
		});

		// Commit the decision to session state.
		if (decision.switched) {
			this.switchesSoFar++;
			this.callsSinceLastSwitch = 0;
			this.currentModelName = decision.to_model;
			const steppedUp = decision.rule_fired.startsWith("step_up");
			if (steppedUp) this.signals.onStepUpApplied();
			else if (decision.rule_fired.startsWith("step_down")) this.signals.onStepDownApplied();
		} else if (this.currentModelName === null) {
			this.currentModelName = decision.to_model;
		}

		return { decision, estimate: est, record };
	}

	/** The engine in use. Tests and the smoke script inspect it. */
	get activeEngine(): Engine {
		return this.engine;
	}

	/** Model to move to after repeated provider failures. Not a switch. */
	providerFallback(): PolicyModel | null {
		if (this.currentModelName === null) return null;
		return fallbackModel(this.policy, this.currentModelName);
	}

	applyProviderFallback(model: PolicyModel): void {
		this.currentModelName = model.name;
		this.consecutiveProviderErrors = 0;
		// Deliberately does NOT touch switchesSoFar: a provider outage must not
		// consume the task's switch budget (policy.provider_errors.counts_as_switch).
	}

	/** How many calls exceeded policy.limits.latency_target_ms_per_call. */
	callsOverLatencyTarget(): number {
		const target = this.policy.limits?.latency_target_ms_per_call;
		if (typeof target !== "number" || target <= 0) return 0;
		return this.latenciesMs.filter((ms) => ms > target).length;
	}

	/**
	 * FIX 3: true when latency enforcement is on and the count of over-target
	 * calls in this task has reached the policy threshold. A slow call alone
	 * does not trigger it; the threshold keeps one slow call from thrashing.
	 */
	latencyOverTarget(): boolean {
		if (this.policy.limits?.latency_target_enforced !== true) return false;
		const after = this.policy.limits?.latency_enforced_after_over_target_calls ?? 3;
		return this.callsOverLatencyTarget() >= Math.max(1, after);
	}

	/** Median per-call latency in ms, or null when no call was timed (FIX 1). */
	medianLatencyMs(): number | null {
		if (this.latenciesMs.length === 0) return null;
		const xs = [...this.latenciesMs].sort((a, b) => a - b);
		const mid = Math.floor(xs.length / 2);
		return xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
	}

	/** 90th-percentile per-call latency in ms (linear interpolation), or null. */
	p90LatencyMs(): number | null {
		if (this.latenciesMs.length === 0) return null;
		const xs = [...this.latenciesMs].sort((a, b) => a - b);
		if (xs.length === 1) return xs[0];
		const pos = 0.9 * (xs.length - 1);
		const lo = Math.floor(pos);
		const hi = Math.min(lo + 1, xs.length - 1);
		return xs[lo] * (1 - (pos - lo)) + xs[hi] * (pos - lo);
	}

	stats() {
		return {
			callIndex: this.callIndex,
			switches: this.switchesSoFar,
			currentModel: this.currentModelName,
			pinned: this.pinnedModel,
			usage: [...this.usage],
			latenciesMs: [...this.latenciesMs],
			callsOverLatencyTarget: this.callsOverLatencyTarget(),
			estimatedSpendUsd: this.estimatedSpendUsd(),
			touchedPaths: [...this.touchedPaths],
		};
	}
}
