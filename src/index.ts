/**
 * Copperline Router — Pi extension entry point.
 *
 * This file only WIRES Pi's hooks to the router core (src/router.ts). The
 * decision logic lives there so it can be unit-tested without Pi.
 *
 * Context integrity (request prefix never edited after the first call (rule 6), corrected 0.25.0 after the Week Final
 * review): the router never edits the request prefix, the tool list or an
 * earlier message after the first call, because any front-of-request change
 * is a cache miss on every later call. Two declared exceptions live in
 * policy.context_integrity and are traced: (1) ONE tool-list line appended
 * to the system prompt before the first call (policy 0.22.0) — same bytes
 * on every call of the run, so the cache is paid once, before any prefix
 * exists; (2) NEW messages appended at the END of the conversation (recovery,
 * syntax-check notes, the finish reminder) — earlier bytes are untouched.
 * Level-2 sub-tasks (src/subtask.ts) build a FRESH context from a written
 * spec and never edit the parent request at all.
 *
 * Decision timing (E4): decisions are made BETWEEN calls, from the outcome of
 * the call that just finished, and applied with `pi.setModel` so they take
 * effect on the next call. We never decide inside `before_provider_request` —
 * the payload is already built by then, so the choice would land one call
 * later than the trace claims.
 *
 * Effort is never changed (policy.effort.mode = never_change).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { receipt, routeExplanation } from "./commands.ts";
import { capText, estimateRequestTokens, tokenLimitFor, toolResultBudget, toolResultLimitFor, waitMsForWindow } from "./context_guard.ts";
import { classifyStop, emptyRecoveryState, finishReminderFor, intendedTool, noteGoodCall, noteSuccessfulToolCall, recordRecovery, recoveryAllowed, recoveryMessage, toolNamesFromPayload, unknownToolName, type RecoveryState } from "./recovery.ts";
import { isDirectoryPath, pathExists, piBinDir, programInDirs, resolveSearchPath, runFind, runGrep, type SearchBackend } from "./search_tools.ts";
import { checkPythonSyntax, isPythonFile, spawnPyCompile, syntaxFailureMessage } from "./syntax_check.ts";
import { buildToolListLine, promptHasLine } from "./tool_list_line.ts";
import { checkAgainstSnapshot, snapshotPrefix, extendSnapshotWithAppended, type PrefixSnapshot } from "./context_integrity.ts";

/**
 * Extra built-in Pi tools enabled for the run (E20).
 *
 * Pi ships read-only `grep`, `find` and `ls` tools but leaves them inactive
 * by default (`defaultTools` = read/bash/edit/write). In E17/E18 the model
 * kept calling a tool named `grep` that was not in `request.tools`, so
 * recovery burned its whole budget on a name the model was never offered.
 * Enabling the built-ins puts the names the model reaches for into the
 * real tool list, so those calls run instead of being rejected (no alias
 * layer: a rejected call never reaches extension code with its arguments).
 * `sed` stays out on purpose. The list is a policy key (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)).
 */
export const EXTRA_BUILTIN_TOOLS = ["grep", "find", "ls"];

/**
 * JSON-schema definitions for the grep and find tools (policy 0.20.0).
 *
 * These are Pi's own built-in schemas returned as plain JSON Schema (no
 * TypeBox dependency, so this file imports nothing new). The wrapper tools
 * reuse Pi's built-in definitions when Pi exposes them; these plain objects
 * are the fallback shape if that import is unavailable.
 */
export const GREP_FALLBACK_SCHEMA = {
	type: "object",
	properties: {
		pattern: { type: "string", description: "Search pattern (regex or literal string)" },
		path: { type: "string", description: "Directory or file to search (default: current directory)" },
		glob: { type: "string", description: "Filter files by glob pattern relative to path, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth" },
		ignoreCase: { type: "boolean", description: "Case-insensitive search (default: false)" },
		literal: { type: "boolean", description: "Treat pattern as literal string instead of regex (default: false)" },
		context: { type: "number", description: "Number of lines to show before and after each match (default: 0)" },
		limit: { type: "number", description: "Maximum number of matches to return (default: 100)" },
	},
	required: ["pattern"],
};

export const FIND_FALLBACK_SCHEMA = {
	type: "object",
	properties: {
		pattern: { type: "string", description: "Glob pattern relative to the search directory, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth" },
		path: { type: "string", description: "Directory to search in (default: current directory)" },
		limit: { type: "number", description: "Maximum number of results (default: 1000)" },
	},
	required: ["pattern"],
};

/** Pure: the active list with the extras added, order kept, no duplicates. */
export function withExtraTools(active: string[], extra: string[]): string[] {
	const out = [...active];
	for (const name of extra) if (!out.includes(name)) out.push(name);
	return out;
}
import { HostedEngine } from "./engines/hosted.ts";
import { RulesEngine } from "./engines/rules.ts";
import { loadPolicyFromString, modelByName, modelForTier, type Policy } from "./policy.ts";
import { Router } from "./router.ts";
import { TraceWriter } from "./trace.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function loadPolicy(): Policy {
	const explicit = process.env.COPPERLINE_POLICY;
	const candidates = [explicit, join(HERE, "..", "policy", "policy.yaml"), join(process.cwd(), "policy", "policy.yaml")].filter(Boolean) as string[];
	const errors: string[] = [];
	for (const path of candidates) {
		try {
			return loadPolicyFromString(readFileSync(path, "utf8"));
		} catch (err) {
			errors.push(`${path}: ${String(err)}`);
		}
	}
	// Loud failure: a router that cannot read its policy must not invent one.
	throw new Error(`copperline: could not load policy.yaml. Tried:\n${errors.join("\n")}`);
}

/**
 * Rough token estimate for a provider payload. The divisor comes from
 * policy (`context_guard.estimate_chars_per_token`): 4 chars/token measured
 * 28% low on the held-out runs, so the policy is more conservative.
 */
function estimatePrefixTokens(payload: unknown, charsPerToken: number): number {
	try {
		return estimateRequestTokens(JSON.stringify(payload ?? {}).length, charsPerToken, 0);
	} catch {
		return 0;
	}
}

/** Does this bash command look like a test run? Keywords, not magic. */
const TEST_HINT = /(^|\s)(npm\s+(run\s+)?test|pytest|jest|vitest|go\s+test|cargo\s+test|mvn\s+test|tox|node\s+--test|unittest)(\s|$)/;
/**
 * Does this bash command change a file? In-place sed, a redirect, tee or
 * patch. Such a change is real work even though the edit tool was not used,
 * so it must count for policy.progress. Deliberately narrow: `2>/dev/null`
 * and `sed -n '1,20p'` are reads, not writes.
 */
const WRITE_HINT = /(^|\s)sed\s+-i|(^|\s)patch\s|(^|\s)tee\s|\s>\s*[^&|]|\s>>\s*[^&|]/;

export default async function (pi: any) {
	const policy = loadPolicy();
	const traceFile = process.env.COPPERLINE_TRACE_FILE ?? join(process.env.COPPERLINE_TRACE_DIR ?? "traces", "decisions.jsonl");
	const trace = new TraceWriter({
		file: traceFile,
		policyVersion: policy.policy_version,
		taskId: process.env.COPPERLINE_TASK_ID ?? null,
	});

	const engineName = policy.engines.active;
	const rules = new RulesEngine(policy);
	let engine: any = rules;
	if (engineName === "hosted") {
		// Engine 2 (Phase 6): Jev. Construction never throws for a missing key;
		// suggest() falls back to the rules engine and says so in the trace.
		engine = new HostedEngine(policy, { fallback: rules });
	} else if (engineName !== "rules") {
		// Fail loudly rather than silently running a different engine than the
		// policy names. A typo in engines.active must stop the run.
		throw new Error(`copperline: unknown engine "${engineName}" in engines.active; known: rules, hosted`);
	}

	const router = new Router({ policy, engine, trace, startModel: null });

	// --- grep / find override (policy 0.20.0 Fix A) ---
	// Pi's built-in grep needs ripgrep and its built-in find needs fd; neither
	// is in the task containers and neither can be downloaded there (held-out
	// A: 21 failed grep results). Registering our own grep/find tools keeps
	// the same names and schemas the model sees, and runs the system
	// `grep -rn` / `find` when the preferred program is missing. The backend
	// that ran is traced on every call. Registration happens here, before any
	// session starts, so the tool list is stable for the whole task (one
	// prompt, one cache prefix). `ls` keeps Pi's built-in tool.
	const searchFallbackOn = (policy.recovery as any)?.search_fallback_enabled !== false;
	if (searchFallbackOn) {
		try {
			const piPkg: any = await import("@earendil-works/pi-coding-agent");
			const cwdForTools: string = process.cwd();
			const builtinGrep = typeof piPkg.createGrepToolDefinition === "function" ? piPkg.createGrepToolDefinition(cwdForTools) : null;
			const builtinFind = typeof piPkg.createFindToolDefinition === "function" ? piPkg.createFindToolDefinition(cwdForTools) : null;
			const pathDirs = (process.env.PATH ?? "").split(/[;:]/).filter(Boolean);
			const lookupDirs = [piBinDir(homedir()), ...pathDirs];
			const rgPath = programInDirs("rg", lookupDirs);
			const fdPath = programInDirs("fd", lookupDirs) ?? programInDirs("fdfind", lookupDirs);
			const traceSearch = (tool: string, backend: SearchBackend, args: any, found: boolean, limitReached: boolean) => {
				trace.write({
					call_index: router.stats().callIndex,
					level: "search_tool",
					engine: null,
					engine_input: { tool, backend, pattern: String(args?.pattern ?? "").slice(0, 200), path: args?.path ?? null, found, limit_reached: limitReached },
					rule_fired: `search:${tool}:${backend}`,
				});
			};
			pi.registerTool({
				name: "grep",
				label: "grep",
				description: builtinGrep?.description ?? "Search file contents for a pattern. Returns matching lines with file paths and line numbers. Output is truncated to 100 matches or 50KB (whichever is hit first). Long lines are truncated to 500 chars.",
				promptSnippet: builtinGrep?.promptSnippet ?? "Search file contents for patterns",
				parameters: builtinGrep?.parameters ?? GREP_FALLBACK_SCHEMA,
				async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
					const cwd = String(ctx?.cwd ?? cwdForTools);
					const r = await runGrep(params ?? {}, { rgPath, cwd });
					traceSearch("grep", r.backend, params, r.found, r.limitReached);
					return { content: [{ type: "text", text: r.output }], details: { backend: r.backend } };
				},
			});
			pi.registerTool({
				name: "find",
				label: "find",
				description: builtinFind?.description ?? "Search for files by glob pattern. Returns matching file paths relative to the search directory. Output is truncated to 1000 results or 50KB (whichever is hit first).",
				promptSnippet: builtinFind?.promptSnippet ?? "Find files by glob pattern",
				parameters: builtinFind?.parameters ?? FIND_FALLBACK_SCHEMA,
				async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
					const cwd = String(ctx?.cwd ?? cwdForTools);
					const r = await runFind(params ?? {}, { fdPath, cwd });
					traceSearch("find", r.backend, params, r.found, r.limitReached);
					return { content: [{ type: "text", text: r.output }], details: { backend: r.backend } };
				},
			});
			trace.write({
					call_index: 0,
					level: "search_tools_registered",
					engine: null,
					engine_input: { rg_found: rgPath !== null, fd_found: fdPath !== null, grep_schema: builtinGrep ? "pi_builtin" : "fallback", find_schema: builtinFind ? "pi_builtin" : "fallback" },
					rule_fired: "search:tools_registered",
				});
		} catch (err) {
			console.error(`[copperline] registering grep/find fallback tools failed: ${String(err)}`);
		}
	}

	// Proof of load, written before any session exists.
	//
	// Every other record needs a session or a provider call, so a run that dies
	// during setup leaves no evidence the extension was ever there — which is
	// exactly the state KNOWN_GAPS G10 is about. This line costs no provider
	// request and distinguishes "the plugin did not load" from "the plugin
	// loaded and the run failed for another reason".
	trace.write({
		call_index: 0,
		level: "extension_loaded",
		engine: null,
		engine_input: {
			policy_version: policy.policy_version,
			engine_active: policy.engines.active,
			models: policy.models.map((m) => m.name),
			trace_file: traceFile,
			cwd: process.cwd(),
			pid: process.pid,
		},
	});

	/**
	 * Tool arguments, captured at tool_execution_start and keyed by call id.
	 *
	 * tool_execution_end documents only toolCallId/toolName/result/isError, so
	 * `event.args` is not reliably present there. Reading it from the end event
	 * silently yielded "" and made every test run look like a plain command
	 * failure — the exact silent misclassification KNOWN_GAPS G15 warned about,
	 * confirmed by the G15 run.
	 */
	const toolArgs = new Map<string, any>();

	// Routing off (configs A and B): pin one model and stop deciding, but keep
	// the plugin loaded and logging exactly as it does with routing on. A and
	// Best then differ in routing alone, so a difference in results cannot be
	// blamed on whether anything was instrumented.
	if ((process.env.COPPERLINE_ROUTING ?? "on").toLowerCase() === "off") {
		const pinName = process.env.COPPERLINE_PIN_MODEL ?? modelForTier(policy, "strong").name;
		try {
			router.pin(pinName);
			trace.write({
				call_index: 0,
				level: "routing_off",
				engine: null,
				engine_input: { pinned_to: pinName, source: "COPPERLINE_ROUTING=off" },
				rule_fired: `pinned:${pinName}`,
				decision: { from_model: pinName, to_model: pinName, effort: null, switched: false },
			});
		} catch (err) {
			throw new Error(`copperline: COPPERLINE_PIN_MODEL="${pinName}" is not a model in policy.yaml (${String(err)})`);
		}
	}

	/** Guards the pre-call-1 decision so it happens exactly once. */
	let firstDecisionMade = false;
	/** Turn-local progress tracking. */
	let turnHadSuccessfulTool = false;
	let turnHadErrorTool = false;
	/**
	 * Did any call in this turn actually return tokens? A turn whose every
	 * provider call 429'd produced nothing, so counting it as a clean turn let
	 * clean_turns climb during an outage and triggered a spurious step-down
	 * (seen in the G15 run).
	 */
	let turnProducedTokens = false;

	// --- Context guard (policy.context_guard) ---
	// Keeps one request inside the model's tokens-per-minute limit. See
	// src/context_guard.ts for why a wait alone cannot fix an oversized request.
	const guard = policy.context_guard;
	const guardOn = guard?.enabled === true;
	/** Conservative estimate settings (see context_guard in policy.yaml). */
	const charsPerToken = guard?.estimate_chars_per_token ?? 4;
	const guardHeadroom = guard?.headroom_tokens ?? 0;
	const recovery = policy.recovery;
	/** The last assistant stop, for the recovery handlers. */
	let lastStop: { stopReason: string; errorMessage: string | null } | null = null;
	/** Recovery attempts used on this task, split by kind, so a broken model cannot loop. */
	let recoveryState: RecoveryState = emptyRecoveryState();
	/** Call starts inside the per-minute window, for pacing. */
	const sentWindow: { atMs: number; tokens: number }[] = [];
	/** Context size estimate from the last request payload (G14). */
	let lastPrefixTokens = 0;
	/** Real tool names from the last request payload (E18 unknown-tool message). */
	let lastRequestToolNames: string[] = [];
	/**
	 * Raw provider stream events, buffered per assistant reply (E18 order).
	 *
	 * E17 left this evidence unknown: the stored session kept only the
	 * reasoning text and the error for a rejected call, not the raw response
	 * that carried the bad tool call. So the raw events are now saved before
	 * Pi normalises them: every event is appended to the trace file as one
	 * `raw_provider_event` JSONL line, and the whole block for a rejected
	 * call is repeated on the `rejected_call_raw` line written at recovery
	 * time. The event data is read-only here; nothing is mutated.
	 */
	let rawEventBuffer: string[] = [];
	/**
	 * Successful edits and bash calls this run, for the finish reminder.
	 * `editSeq` counts successful edit/write calls; `bashSeqAtLastEdit`
	 * holds the bash counter at the last edit, so "no bash since the last
	 * edit" is one comparison.
	 */
	let editSeq = 0;
	let bashSeq = 0;
	let bashSeqAtLastEdit = -1;
	/** Edit paths by call id: tool_result has no args. */
	const editPathByCall = new Map<string, string>();
	/** The tool list line added to this run's prompt, for the payload check. */
	let toolListLine: string | null = null;
	let promptLineChecked = false;
	/** Snapshot of the first provider request, for the FIX 2 guard. */
	let firstSnapshot: PrefixSnapshot | null = null;
	let prefixViolations = 0;
	/** Last syntax result per edited file, for the finish reminder (Fix 2). */
	const syntaxStatus = new Map<string, { passed: boolean; error: string | null }>();
	/** The finish reminder goes out at most once per run. */
	let finishReminderSent = false;
	/** How the last assistant message ended, whatever it was. */
	let lastAssistantStopReason: string | null = null;


	const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

	/** The instruction appended after a recoverable stop, with its error text. */
	function recoveryPrompt(kind: "tool_call_error" | "stream_abort" | "channel_leak", errorMessage: string | null): string {
		return recoveryMessage(kind, errorMessage, {
			toolCallErrorPrompt: recovery?.tool_call_error_prompt,
			streamAbortPrompt: recovery?.stream_abort_prompt,
			channelLeakPrompt: recovery?.channel_leak_prompt,
			unknownToolPrompt: recovery?.unknown_tool_prompt,
			// Real list from the last request Pi built (E18): never a typed-in list.
			toolNames: lastRequestToolNames,
		});
	}

	function traceRecovery(kind: string, errorMessage: string | null): void {
		const cap = kind === "tool_call_error" ? (recovery?.tool_call_error_max_retries ?? recovery?.max_retries_per_task ?? 0) : kind === "channel_leak" ? (recovery?.channel_leak_max_retries ?? recovery?.max_retries_per_task ?? 0) : (recovery?.stream_abort_max_retries ?? recovery?.max_retries_per_task ?? 0);
		trace.write({
			call_index: router.stats().callIndex,
			level: "recovery",
			engine: null,
			engine_input: {
				kind,
				attempt: (recoveryState as any)[kind] ?? recoveryState.consecutive,
				max_attempts: cap,
				consecutive: recoveryState.consecutive,
				error: (errorMessage ?? "").slice(0, 300),
				intended_tool: kind === "channel_leak" ? intendedTool(errorMessage) : null,
				unknown_tool: kind === "tool_call_error" ? unknownToolName(errorMessage) : null,
			},
			rule_fired: kind === "tool_call_error" ? "recovery:tool_call_retry" : kind === "channel_leak" ? "recovery:channel_leak_retry" : "recovery:stream_abort_retry",
		});
		// A rejected call keeps its raw response events with the recovery
		// record (E18 order), so the evidence E17 lost is on disk either way:
		// per event as `raw_provider_event` lines, and as one block here.
		if (errorMessage && rawEventBuffer.length > 0) {
			trace.write({
				call_index: router.stats().callIndex,
				level: "rejected_call_raw",
				engine: null,
				engine_input: { kind, error: errorMessage.slice(0, 300), raw_events: rawEventBuffer.slice(0, 200) },
				rule_fired: "recovery:rejected_call_raw_saved",
			});
			rawEventBuffer = [];
		}
	}

	function currentGuardModel(): any {
		const name = router.currentModel;
		if (name) {
			try { return modelByName(policy, name); } catch { /* fall through */ }
		}
		return policy.models[0] ?? null;
	}

	async function applyDecision(ctx: any, opts: { newSubtask?: boolean; beforeFirstCall?: boolean } = {}): Promise<void> {
		// Belt and braces for configs A and B: while pinned, setModel is never
		// reached. decideForNextCall already returns null when pinned, but this
		// makes the guarantee local and obvious rather than inherited.
		if (router.isPinned) return;
		// Compaction is deliberately NOT requested here. A live run on 2026-12-12
		// proved ctx.compact() ends the agent run (`This operation was aborted`,
		// then "Nothing to compact (session too small)"). The guard keeps
		// requests small by capping tool results instead (E13).
		const outcome = router.decideForNextCall(opts);
		if (!outcome || !outcome.decision.switched) return;
		const target = modelByName(policy, outcome.decision.to_model);
		try {
			const found = ctx?.modelRegistry?.find?.(target.provider, target.id);
			if (!found) {
				console.error(`[copperline] model not in registry: ${target.provider}/${target.id}; staying put`);
				return;
			}
			const ok = await pi.setModel(found);
			if (!ok) console.error(`[copperline] setModel refused ${target.id} (no credentials for ${target.provider}?)`);
		} catch (err) {
			console.error(`[copperline] setModel failed: ${String(err)}`);
		}
	}

	pi.on("session_start", async (event: any, ctx: any) => {
		// E20: enable the built-in read-only grep/find/ls tools for this run.
		// setActiveTools here (before the first provider request) keeps the
		// tool list stable for the whole task: one prompt, one cache prefix.
		try {
			const extra = recovery?.extra_builtin_tools ?? EXTRA_BUILTIN_TOOLS;
			let active = pi.getActiveTools();
			// Fix A (policy 0.20.0): our registered grep/find must be active.
			// Pi may name the built-ins only when they are in the active list;
			// registered tools are active by default, but union anyway so the
			// list the provider sees always contains them.
			if (searchFallbackOn) active = withExtraTools(active, ["grep", "find"]);
			const wanted = withExtraTools(active, extra);
			pi.setActiveTools(wanted);
			trace.write({
				call_index: 0,
				level: "tools_enabled",
				engine: null,
				engine_input: { added: extra.filter((n: string) => !active.includes(n)), active_before: active, active_after: pi.getActiveTools() },
				rule_fired: "tools:extra_builtin_enabled",
			});
		} catch (err) {
			console.error(`[copperline] enabling extra builtin tools failed: ${String(err)}`);
		}
		// model_select does not fire on session restore, so read the starting
		// model here.
		trace.setSessionId(event?.sessionId ?? ctx?.sessionId ?? null);
		const startId: string | undefined = ctx?.model?.id;
		const known = startId ? policy.models.find((m) => m.id === startId) : undefined;
		// Seed the router with the real starting model, so the first decision
		// is a genuine switch and setModel is actually called (E7 bug).
		if (known) router.setCurrentModel(known.name);
		trace.write({
			call_index: 0,
			level: "session_start",
			engine: null,
			engine_input: { ctx_model: startId ?? null, recognised: Boolean(known) },
			decision: { from_model: null, to_model: known?.name ?? null, effort: null, switched: false },
			rule_fired: known ? `start:${known.name}` : "start:unknown_model_not_in_policy",
		});
	});

	// --- System prompt tool list line (policy 0.22.0) ---
	// The sentence comes from policy.tool_list_line.text; the tool names come
	// from THIS request's tool list (systemPromptOptions.selectedTools, else
	// the active tool list). Both are stable for the whole task, so every run
	// gets the same prefix and the cache is not broken mid-task.
	pi.on("before_agent_start", async (event: any) => {
		const cfg = (policy as any).tool_list_line;
		if (!cfg || cfg.enabled !== true) return undefined;
		const selected = event?.systemPromptOptions?.selectedTools;
		let tools: string[] = Array.isArray(selected) ? selected.map((t: any) => String(t)) : [];
		if (tools.length === 0) {
			try { tools = pi.getActiveTools().map((t: any) => String(t)); } catch { tools = []; }
		}
		const line = buildToolListLine(String(cfg.text ?? ""), tools);
		if (!line) return undefined;
		toolListLine = line;
		const current = String(event?.systemPrompt ?? "");
		const present = promptHasLine(current, line);
		trace.write({
			call_index: router.stats().callIndex,
			level: "system_prompt",
			engine: null,
			engine_input: { rule: "tool_list_line", tools, line, already_present: present },
			rule_fired: present ? "prompt:tool_list_line_present" : "prompt:tool_list_line_added",
		});
		if (present) return undefined;
		return { systemPrompt: current + "\n\n" + line };
	});

	// Capture the task text without altering it, then decide BEFORE call 1.
	//
	// Deciding here rather than in session_start is deliberate: the task text
	// only exists once the user's input arrives, and the engine's main input is
	// that text. session_start fires too early to route on anything but a
	// default, which would spend call 1 on the wrong model.
	pi.on("input", async (event: any, ctx: any) => {
		const text = typeof event?.text === "string" ? event.text : typeof event?.content === "string" ? event.content : null;
		if (text) router.setTaskText(text);
		if (!firstDecisionMade) {
			firstDecisionMade = true;
			await applyDecision(ctx, { beforeFirstCall: true });
		}
		return undefined; // never transform the input
	});

	pi.on("before_provider_request", async (event: any) => {
		lastRequestToolNames = toolNamesFromPayload(event?.payload);
		rawEventBuffer = [];
		// FIX 2 guard (owner amendment, 0.26.0): snapshot the FIRST request's
		// system prompt, tool list and per-message hashes once, and check
		// every later request against that ORIGINAL snapshot. Never
		// re-snapshot: a violation stays a violation for the rest of the run
		// (logged error + trace, and any test asserting 0 violations fails).
		// New messages appended at the END (recovery, syntax note, finish
		// reminder) are tracked via extendSnapshotWithAppended so editing one
		// later is caught too; appending itself is allowed. The pre-first-call
		// tool-list line and the session-start tool list are fixed BEFORE the
		// first request, so they are part of the snapshot, never a change.
		try {
			if (firstSnapshot === null) {
				firstSnapshot = snapshotPrefix(event?.payload);
			} else {
				const chk = checkAgainstSnapshot(firstSnapshot, event?.payload);
				if (!chk.ok) {
					prefixViolations++;
					console.error(`[copperline] CONTEXT GUARD VIOLATION (${chk.divergence}) on request; original snapshot kept, violations=${prefixViolations}`);
					trace.write({
						call_index: router.stats().callIndex,
						level: "context_guard",
						engine: null,
						engine_input: { action: "prefix_changed", divergence: chk.divergence, violations: prefixViolations },
						rule_fired: "context_guard:prefix_changed",
					});
					// NOT re-snapshotting: the original snapshot stands, so the
					// same edit keeps failing the check on every later call.
				} else {
					firstSnapshot = extendSnapshotWithAppended(firstSnapshot, event?.payload);
				}
			}
		} catch { /* the guard must never break a run */ }
		// Prove the tool list line reached the real request, once per task.
		if (toolListLine && !promptLineChecked) {
			promptLineChecked = true;
			let present = false;
			try { present = JSON.stringify(event?.payload ?? {}).includes(toolListLine); } catch { present = false; }
			trace.write({
				call_index: router.stats().callIndex,
				level: "system_prompt",
				engine: null,
				engine_input: { rule: "tool_list_line_payload_check", present_in_request: present, request_tools: lastRequestToolNames },
				rule_fired: present ? "prompt:tool_list_line_in_request" : "prompt:tool_list_line_missing",
			});
		}
		// Conservative estimate: chars / estimate_chars_per_token plus a fixed
		// headroom for the system prompt and tool schemas. The old /4 estimate
		// read a 8,073-token request as 5,816 and let it through (E12, G34).
		const prefixTokens = estimatePrefixTokens(event?.payload, charsPerToken);
		router.noteCallStarted(prefixTokens);
		lastPrefixTokens = prefixTokens;
		const limit = tokenLimitFor(currentGuardModel());
		const requestTokens = prefixTokens + (guardOn ? guardHeadroom : 0);
		// Pacing for the per-minute window. Returning undefined leaves the
		// request unchanged (request prefix never edited after the first call (rule 6)); we only choose WHEN it is sent.
		// Waiting here delays this call, and the decision for it was already
		// made between calls, so nothing about the trace becomes false.
		if (guardOn && limit > 0 && requestTokens > limit) {
			// A wait cannot shrink a request that is over the limit by itself.
			// Trace it, so an oversized send is visible next to its outcome.
			trace.write({
				call_index: router.stats().callIndex,
				level: "context_guard",
				engine: null,
				engine_input: { action: "over_limit", estimated_request_tokens: requestTokens, limit_tokens_per_minute: limit, headroom_tokens: guardHeadroom },
				rule_fired: "context_guard:over_limit",
			});
		}
		if (guardOn && guard.wait_for_window && limit > 0 && requestTokens <= limit) {
			let waitMs = waitMsForWindow(sentWindow, Date.now(), requestTokens, limit);
			let guardLoops = 0;
			while (waitMs > 0 && guardLoops < 4) {
				trace.write({
					call_index: router.stats().callIndex,
					level: "context_guard",
					engine: null,
					engine_input: { action: "wait", wait_ms: waitMs, estimated_request_tokens: requestTokens, limit_tokens_per_minute: limit, headroom_tokens: guardHeadroom },
					rule_fired: "context_guard:wait_for_window",
				});
				await sleep(waitMs);
				waitMs = waitMsForWindow(sentWindow, Date.now(), requestTokens, limit);
				guardLoops++;
			}
		}
		sentWindow.push({ atMs: Date.now(), tokens: requestTokens });
		while (sentWindow.length > 0 && Date.now() - sentWindow[0].atMs >= 60_000) sentWindow.shift();
		return undefined; // READ-ONLY: never edit the request prefix
	});

	// Save the raw provider stream events before Pi normalises them (E18).
	// `event.data` is the earliest structured value Pi has; it is read-only
	// here and written to the trace file so a rejected call keeps its raw
	// response body as evidence. Handlers are awaited in stream order, so
	// keep this cheap: one stringify and one append per event.
	pi.on("provider_stream_event", async (event: any) => {
		try {
			const line = JSON.stringify({ ts: new Date().toISOString(), data: event?.data ?? null });
			rawEventBuffer.push(line);
			trace.write({
				call_index: router.stats().callIndex,
				level: "raw_provider_event",
				engine: null,
				engine_input: { raw: line },
			});
		} catch { /* a raw event that will not serialise must never break the run */ }
	});

	pi.on("after_provider_response", async (event: any, ctx: any) => {
		const status = event?.status;

		// Count EVERY provider response, success or failure, including retried
		// attempts (Pi fires this hook for each). This is the only honest
		// request counter available to us: OpenRouter's GET /api/v1/key reports
		// credit spend, not request count, and reads 0 on a free pool
		// (KNOWN_GAPS G22). `scripts/count_requests.py` totals these records.
		//
		// Deliberately carries provider_error: null so it can never be mistaken
		// for a routing decision or disturb a switch count.
		trace.write({
			call_index: router.stats().callIndex,
			level: "provider_response",
			engine: null,
			engine_input: {
				status: status ?? null,
				retry_after: event?.headers?.["retry-after"] ?? null,
				billable_attempt: typeof status === "number",
			},
			decision: null,
		});

		if (typeof status !== "number" || status < 400) return;
		const retryAfterRaw = event?.headers?.["retry-after"];
		const { shouldFallback } = router.recordProviderError({
			code: status,
			provider_name: event?.headers?.["x-provider-name"] ?? null,
			retry_after_s: retryAfterRaw === undefined ? null : Number(retryAfterRaw),
		});
		if (!shouldFallback) return;

		// Persistent failure: ask the policy what to do next (G23). On a
		// two-model pool there is usually nothing at or above the top tier, and
		// policy then allows a temporary downgrade off a floored path — without
		// it a single provider outage ended the task (live run 2026-12-12:
		// four 429s on strong, then agent_settled with the work half done).
		// This is NOT a routing switch and does not spend switch budget.
		const plan = router.planForProviderFailure(retryAfterRaw === undefined ? null : Number(retryAfterRaw));
		if (plan.action === "retry") return;
		if (!plan.target) {
			router.recordProviderUnavailable(plan);
			return;
		}
		try {
			const found = ctx?.modelRegistry?.find?.(plan.target.provider, plan.target.id);
			if (found && (await pi.setModel(found))) router.applyProviderForcedMove(plan.target, plan);
		} catch (err) {
			console.error(`[copperline] provider fallback failed: ${String(err)}`);
		}
	});

	// Cap ONE tool result before it enters the context. This is the hook Pi
	// documents for modifying a result (ToolResultEventResult), and it edits
	// the result the tool just produced — not an earlier message and not the
	// request prefix — so request prefix never edited after the first call (rule 6) holds. Without it, one `ls -R` result
	// grew the next request to 19,249 tokens and Groq rejected it (code 413).
	pi.on("tool_result", async (event: any) => {
		// Syntax check after a successful edit/write to a .py file (policy
		// 0.21.0 Fix 1). Runs before the size cap below so the appended line
		// is part of the result the cap sees, never cut off by it. A tool
		// result is not the request prefix, so request prefix never edited after the first call (rule 6) holds.
		let syntaxNote: string | null = null;
		const editsEnabled = (policy.recovery as any)?.syntax_check_enabled !== false;
		if (editsEnabled && (event as any)?.isError !== true) {
			const toolName = String(event?.toolName ?? "");
			const isEditLike = toolName === "edit" || toolName === "write" || toolName === "str_replace" || toolName === "apply_patch";
			const targetPath = editPathByCall.get(String(event?.toolCallId ?? "")) ?? "";
			const cwd = String((process as any).cwd?.() ?? ".");
			if (isEditLike && targetPath && isPythonFile(targetPath) && pathExists(targetPath, cwd)) {
				const r = await checkPythonSyntax(targetPath, cwd, spawnPyCompile);
				const record = r.passed ? "syntax_check:passed" : r.spawnFailed ? "syntax_check:spawn_failed" : "syntax_check:failed";
				trace.write({
					call_index: router.stats().callIndex,
					level: "syntax_check",
					engine: null,
					engine_input: { file: targetPath, passed: r.passed, spawn_failed: r.spawnFailed, error_line: r.errorLine },
					rule_fired: record,
				});
				if (!r.passed && !r.spawnFailed) syntaxNote = syntaxFailureMessage(r.errorLine ?? "syntax error");
				syntaxStatus.set(targetPath, { passed: r.passed, error: r.errorLine });
			}
		}
		if (!guardOn) {
			if (!syntaxNote) return undefined;
			const base = Array.isArray(event?.content) ? event.content : [];
			const out = base.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? { ...b, text: b.text + "\n" + syntaxNote } : b));
			if (out.length === 0) out.push({ type: "text", text: syntaxNote });
			return { content: out };
		}
		// Share of the current model's per-minute limit (E21). A fixed
		// 2,000-token cap hid the middle of every file from the 250,000/min
		// Groq models in E20; the share keeps the old 2,000 on the old
		// 8,000/min free limit and lets a normal file through whole here.
		// 0 when the model declares no limit: then nothing is cut.
		const modelLimit = tokenLimitFor(currentGuardModel());
		const limit = toolResultLimitFor(modelLimit, guard.tool_result_limit_share);
		if (!Array.isArray(event?.content)) return undefined;
		if (limit <= 0 && !(guard.tool_result_min_tokens > 0)) return undefined;
		// Adaptive cap (E12): a result may only add the room the context
		// has left. The room can tighten the share cap, never loosen it.
		let effectiveLimit = limit;
		let overBudget = false;
		if (modelLimit > 0) {
			const b = toolResultBudget(lastPrefixTokens, modelLimit, guardHeadroom, guard.tool_result_min_tokens ?? 0);
			if (limit > 0 && b.budget > 0) effectiveLimit = Math.min(limit, b.budget);
			else if (limit <= 0 && b.budget > 0) effectiveLimit = b.budget;
			overBudget = b.overBudget;
		}
		if (effectiveLimit <= 0) return undefined;
		let changed = false;
		let before = 0;
		let remaining = effectiveLimit;
		const content = event.content.map((block: any) => {
			if (block?.type !== "text" || typeof block.text !== "string") return block;
			const capped = capText(block.text, remaining, charsPerToken, guard.tool_result_truncated_note);
			before += capped.beforeTokens;
			remaining = Math.max(0, remaining - estimateRequestTokens(capped.text.length, charsPerToken, 0));
			if (!capped.capped) return block;
			changed = true;
			return { ...block, text: capped.text };
		});
		if (overBudget || changed) {
			trace.write({
				call_index: router.stats().callIndex,
				level: "context_guard",
				engine: null,
				engine_input: {
					action: overBudget ? "cap_tool_result_over_budget" : "cap_tool_result",
					tool: String(event?.toolName ?? "unknown"),
					before_tokens_est: before,
					limit_tokens: effectiveLimit,
					policy_limit_tokens: limit,
					context_tokens_est: lastPrefixTokens,
					over_budget: overBudget,
				},
				rule_fired: "context_guard:cap_tool_result",
			});
		}
		if (!changed) {
			if (!syntaxNote) return undefined;
			const out = event.content.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? { ...b, text: b.text + "\n" + syntaxNote } : b));
			if (out.length === 0) out.push({ type: "text", text: syntaxNote });
			return { content: out };
		}
		if (syntaxNote) {
			let appended = false;
			const withNote = content.map((b: any) => {
				if (!appended && b?.type === "text" && typeof b.text === "string") { appended = true; return { ...b, text: b.text + "\n" + syntaxNote }; }
				return b;
			});
			return { content: appended ? withNote : [{ type: "text", text: syntaxNote }, ...content] };
		}
		return { content };
	});

	// Per-command time limit. Live run 2026-12-11: `grep -R` from `/` ran for
	// 41 minutes with no timeout, so capping the result size was not enough —
	// the command never finished to produce a result to cap. Pi's `tool_call`
	// hook fires before execution and the bash input carries an optional
	// `timeout` in seconds; setting it only LOWERS a limit the agent left
	// unset or higher, never raises one it chose. Traced, so a timed-out
	// command in a held-out run is visible as a guard kill, not a task hang.
	pi.on("tool_call", async (event: any) => {
		if (!guardOn) return undefined;
		const limitS = guard.command_timeout_s ?? 0;
		if (limitS <= 0) return undefined;
		const name = String(event?.toolName ?? "");
		if (name !== "bash" && name !== "shell" && name !== "run") return undefined;
		const current = event?.input?.timeout;
		if (typeof current === "number" && current > 0 && current <= limitS) return undefined;
		event.input.timeout = limitS;
		trace.write({
			call_index: router.stats().callIndex,
			level: "context_guard",
			engine: null,
			engine_input: { action: "command_timeout", tool: name, timeout_s: limitS, previous_timeout_s: typeof current === "number" ? current : null },
			rule_fired: "context_guard:command_timeout",
		});
		return undefined;
	});

	pi.on("tool_execution_start", async (event: any) => {
		const id = String(event?.toolCallId ?? "");
		// `input` is the documented shape for built-in tools ({command, ...});
		// `args` is carried by the start/update events. Keep whichever arrives.
		if (id) toolArgs.set(id, event?.input ?? event?.args ?? {});
		// Remember an edited path here: tool_result has no args, and
		// tool_execution_end deletes them.
		const tn = String(event?.toolName ?? "");
		if (tn === "edit" || tn === "write" || tn === "str_replace" || tn === "apply_patch") {
			const a0: any = event?.input ?? event?.args ?? {};
			const pth = String(a0?.path ?? a0?.file_path ?? a0?.filename ?? "");
			if (id && pth) editPathByCall.set(id, pth);
		}
	});

	pi.on("tool_execution_end", async (event: any) => {
		const name = String(event?.toolName ?? "");
		const id = String(event?.toolCallId ?? "");
		const a = event?.input ?? event?.args ?? toolArgs.get(id) ?? {};
		if (id) { toolArgs.delete(id); editPathByCall.delete(id); }
		const isError = Boolean(event?.isError);
		if (isError) turnHadErrorTool = true;
		else {
			turnHadSuccessfulTool = true;
			// Fix B (policy 0.20.0): a good tool call resets the recovery budget,
			// so only consecutive errors count against the cap. Errors that
			// happened before this success no longer stop the run.
			noteSuccessfulToolCall(recoveryState);
		}

		if (name === "bash" || name === "shell" || name === "run") {
			bashSeq++;
			const cmd = String(a?.command ?? a?.cmd ?? a?.script ?? "");
			if (cmd === "") {
				// Never classify blind: an unreadable command would otherwise be
				// filed as a generic failure and quietly skew the signals.
				console.error("[copperline] bash tool args unreadable; signal not recorded for this call");
				return undefined;
			}
			if (TEST_HINT.test(cmd)) router.signalsView.recordTestRun(!isError);
			else {
				router.signalsView.recordCommand(!isError);
				if (!isError && WRITE_HINT.test(cmd)) router.signalsView.recordFileChange();
			}
		} else if (name === "edit" || name === "write" || name === "str_replace" || name === "apply_patch") {
			const path = String(a?.path ?? a?.file_path ?? a?.filename ?? "");
			if (!isError && path) { editSeq++; bashSeqAtLastEdit = bashSeq; }
			if (path) {
				router.signalsView.recordEdit(path);
				router.notePath(path);
			}
			if (isError) router.signalsView.recordCommand(false);
		} else if (name === "read" || name === "cat") {
			const path = String(a?.path ?? a?.file_path ?? "");
			if (path) router.notePath(path);
		}

		// An error naming the arguments is a protocol failure, not a task
		// failure: the model did not call the tool correctly.
		const resultText = typeof event?.result === "string" ? event.result : JSON.stringify(event?.result ?? "");
		if (isError && /invalid (argument|parameter|input)|schema|required property|unknown tool|validation/i.test(resultText)) {
			router.signalsView.recordInvalidToolCall();
		}
	});

	pi.on("message_end", async (event: any, ctx: any) => {
		if (event?.message?.role !== "assistant") return undefined;
		const u = event?.message?.usage ?? {};
		// Replace the window estimate with the provider's own count once it
		// arrives. Groq's TPM is measured on its side; pacing on estimates read
		// a prior call as 6,714 when the provider had used 5,177 and rejected
		// the next request as over the limit (live run 2026-12-12).
		const measuredTokens = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) + (u.output ?? 0);
		if (measuredTokens > 0 && sentWindow.length > 0) {
			sentWindow[sentWindow.length - 1].tokens = measuredTokens;
		}
		// Climb back to the model an outage forced us off, now that it answers.
		if (measuredTokens > 0 && router.isTemporarilyDowngraded) {
			const back = router.pendingRestoreTarget();
			if (back) {
				try {
					const found = ctx?.modelRegistry?.find?.(back.provider, back.id);
					if (found && (await pi.setModel(found))) router.applyRestore(back);
				} catch (err) {
					console.error(`[copperline] provider restore failed: ${String(err)}`);
				}
			}
		}
		const modelId = String(event?.message?.model ?? "");
		const known = policy.models.find((m) => m.id === modelId);
		if ((u.output ?? 0) > 0 || (u.input ?? 0) > 0) turnProducedTokens = true;
		// A call that produced output breaks any run of back-to-back recoveries,
		// so the consecutive cap only stops a model that fails every time. A
		// failed tool call carries 0 output tokens, so it never resets the run.
		if ((u.output ?? 0) > 0) noteGoodCall(recoveryState);
		const usageRec: Parameters<typeof router.recordUsage>[0] = {
			cacheRead: u.cacheRead ?? 0,
			cacheWrite: u.cacheWrite ?? 0,
			uncachedInput: u.input ?? 0,
			output: u.output ?? 0,
			// Only a provider-supplied cost is a measurement; anything else is
			// an estimate and must not be recorded as cost_usd.
			costUsdFromProvider: u?.cost?.totalFromProvider ? (u.cost.total ?? null) : null,
			model: known?.name ?? modelId,
		};
		router.recordUsage(usageRec);
		trace.write({
			call_index: router.stats().callIndex,
			level: "usage",
			engine: null,
			engine_input: { message_model: modelId },
			reported_usage: {
				cache_read: u.cacheRead ?? 0,
				cache_write: u.cacheWrite ?? 0,
				uncached_input: u.input ?? 0,
				output: u.output ?? 0,
				cost_usd: u?.cost?.totalFromProvider ? (u.cost.total ?? null) : null,
				// FIX 1: per-call latency, filled by Router.recordUsage from
				// the same clock the receipt uses. null (never invented) when
				// no call start was stamped.
				latency_ms: usageRec.latencyMs ?? null,
			},
		});
		// Remember how this call ended. A normal stop clears it, so a failure
		// that Pi retries itself is never recovered twice.
		const stopReason = String(event?.message?.stopReason ?? "");
		lastAssistantStopReason = stopReason || null;
		lastStop = stopReason === "error" || stopReason === "aborted"
			? { stopReason, errorMessage: event?.message?.errorMessage ?? null }
			: null;
		return undefined; // never replace the message
	});

	// Recovery from harness-level stops (E12, G35/G36).
	//
	// Pi ends the agent when the model emits an invalid tool call or the stream
	// drops. Neither is a task result, and the run stops with no code change.
	// The policy allows a bounded number of retries per task. The appended
	// message carries the provider's own error text; it is a new message at the
	// end of the conversation, never an edit to the request prefix (#6).
	pi.on("agent_before_settle", async (event: any) => {
		// Finish reminder (Fix 2, policy 0.24.0): one message, then continue.
		// Reason a: a file whose LAST syntax check failed. Reason b: edits with
		// no bash call after the last edit. General: no task, file or answer.
		const brokenFiles: Array<{ file: string; error: string }> = [];
		for (const [file, st] of syntaxStatus) if (!st.passed) brokenFiles.push({ file, error: st.error ?? "syntax error" });
		const reminder = finishReminderFor({
			enabled: (recovery as any)?.finish_reminder_enabled === true,
			alreadySent: finishReminderSent,
			stopReason: lastAssistantStopReason,
			edits: editSeq,
			bashSinceLastEdit: bashSeq > bashSeqAtLastEdit,
			brokenFiles,
			syntaxTemplate: String((recovery as any)?.finish_reminder_syntax_text ?? ""),
			testsTemplate: String((recovery as any)?.finish_reminder_tests_text ?? ""),
		});
		if (reminder) {
			finishReminderSent = true;
			trace.write({
				call_index: router.stats().callIndex,
				level: "finish_reminder",
				engine: null,
				engine_input: { reason: reminder.reason, edits: editSeq, bash_calls: bashSeq, bash_since_last_edit: bashSeq > bashSeqAtLastEdit, broken_files: brokenFiles, stop_reason: lastAssistantStopReason },
				rule_fired: "finish_reminder:" + reminder.reason,
			});
			return {
				entries: [...(event?.entries ?? []), { type: "custom_message", customType: "copperline-finish-reminder", content: reminder.text, display: false }],
				continue: true,
			};
		}
		const kind = classifyStop(lastStop);
		if (kind !== "tool_call_error" && kind !== "channel_leak") return undefined; // stream aborts settle below
		if (!recoveryAllowed(recovery, kind, recoveryState)) {
			// Trace why: a silent budget refusal looks exactly like recovery
			// never ran, which is how this went unnoticed on 2026-12-12.
			trace.write({
				call_index: router.stats().callIndex,
				level: "recovery",
				engine: null,
				engine_input: { kind, outcome: "budget_exhausted", tool_call_errors: recoveryState.tool_call_error, stream_aborts: recoveryState.stream_abort, consecutive: recoveryState.consecutive, error: (lastStop?.errorMessage ?? "").slice(0, 300) },
				rule_fired: "recovery:budget_exhausted",
			});
			return undefined;
		}
		recordRecovery(recoveryState, kind);
		const content = recoveryPrompt(kind, lastStop?.errorMessage ?? null);
		traceRecovery(kind, lastStop?.errorMessage ?? null);
		lastStop = null;
		return {
			entries: [...(event?.entries ?? []), { type: "custom_message", customType: "copperline-recovery", content, display: false }],
			continue: true,
		};
	});

	pi.on("agent_settled", async () => {
		const kind = classifyStop(lastStop);
		if (kind === "none") return;
		if (!recoveryAllowed(recovery, kind, recoveryState)) {
			trace.write({
				call_index: router.stats().callIndex,
				level: "recovery",
				engine: null,
				engine_input: { kind, outcome: "budget_exhausted", tool_call_errors: recoveryState.tool_call_error, stream_aborts: recoveryState.stream_abort, consecutive: recoveryState.consecutive, error: (lastStop?.errorMessage ?? "").slice(0, 300) },
				rule_fired: "recovery:budget_exhausted",
			});
			return;
		}
		recordRecovery(recoveryState, kind);
		const content = recoveryPrompt(kind, lastStop?.errorMessage ?? null);
		traceRecovery(kind, lastStop?.errorMessage ?? null);
		lastStop = null;
		try {
			// Deferred until the settled handlers finish, then starts one run.
			pi.sendUserMessage(content, { deliverAs: "followUp" });
		} catch (err) {
			console.error(`[copperline] recovery sendUserMessage failed: ${String(err)}`);
		}
	});

	pi.on("turn_end", async (event: any, ctx: any) => {
		const progress = turnProducedTokens && (turnHadSuccessfulTool || (!turnHadErrorTool && (event?.toolResults?.length ?? 0) === 0));
		router.signalsView.endTurn(progress);
		turnHadSuccessfulTool = false;
		turnHadErrorTool = false;
		turnProducedTokens = false;

		// Decide here: the turn's outcome is known and the next provider
		// request has not been built yet (E4).
		firstDecisionMade = true;
		await applyDecision(ctx);
		return undefined; // never propose context entries
	});

	// Compaction rewrites history, so the cache is cold regardless of elapsed time.
	pi.on("session_compact", async () => {
		router.noteCompaction();
		// The context shrank: re-read the size from the next request instead of
		// the pre-compaction estimate.
		lastPrefixTokens = 0;
	});
	pi.on("session_before_compact", async () => {
		router.noteCompaction();
	});

	pi.on("model_select", async (event: any) => {
		trace.write({
			call_index: router.stats().callIndex,
			level: "model_select",
			engine: null,
			rule_fired: `source:${event?.source ?? "unknown"}`,
			decision: {
				from_model: policy.models.find((m) => m.id === event?.previousModel?.id)?.name ?? event?.previousModel?.id ?? null,
				to_model: policy.models.find((m) => m.id === event?.model?.id)?.name ?? event?.model?.id ?? null,
				effort: null,
				// Reported by Pi, not chosen here: this record observes the
				// change, it does not claim credit for it.
				switched: false,
			},
		});
	});

	pi.registerCommand("route", {
		description: "Explain recent routing decisions; /route off pins one model; /route subtask <goal> starts a fresh-context sub-task",
		handler: async (args: string, ctx: any) => {
			const arg = (args ?? "").trim();
			const lower = arg.toLowerCase();

			// Level-2 routing (0.25.0): /route subtask <goal text>
			// Builds a fresh-context spec (src/subtask.ts), resets the signal
			// counters, scopes floors to the spec's files, and runs the same
			// decision path with newSubtask: true. The outcome (model,
			// priced cold-cache switch, spec text) is traced as
			// level: "subtask" and shown to the user. The parent request is
			// never edited; the spec becomes the sub-task's OWN starting
			// context in a new session.
			if (lower === "subtask" || lower.startsWith("subtask ")) {
				const goal = arg.slice("subtask".length).trim();
				if (!goal) {
					ctx?.ui?.notify?.("Usage: /route subtask <goal> — the goal becomes the sub-task spec. Files in scope come from what this session has touched.", "error");
					return;
				}
				try {
					const started = router.startSubtask({
						goal,
						filesInScope: router.stats().touchedPaths,
						constraints: [],
						parentLearned: [],
					});
					if (!started) {
						ctx?.ui?.notify?.("Routing is OFF (pinned). The sub-task spec was not applied; unpin with /route on first.", "error");
						return;
					}
					// Apply the sub-task model now. The spec text is the new
					// context's first content; it is NOT inserted into the
					// live parent request.
					await applyDecision(ctx, { newSubtask: true });
					ctx?.ui?.notify?.(
						`Sub-task started (fresh context, level: subtask). Model: ${started.startModel ?? router.currentModel ?? "?"}. Rule: ${started.decision.rule_fired}. Switch priced cold (new prefix). Spec:\n${started.startContext}`,
						"info",
					);
				} catch (err) {
					ctx?.ui?.notify?.(`Sub-task not started: ${err instanceof Error ? err.message : String(err)}`, "error");
				}
				return;
			}

			const argLower = lower;
			if (argLower === "off" || argLower.startsWith("off ")) {
				const requested = argLower.split(/\s+/)[1];
				const pinName = requested ?? router.currentModel ?? modelForTier(policy, "strong").name;
				try {
					router.pin(pinName);
				} catch {
					ctx?.ui?.notify?.(`Unknown model "${pinName}". Known: ${policy.models.map((m) => m.name).join(", ")}`, "error");
					return;
				}
				const target = modelByName(policy, pinName);
				const found = ctx?.modelRegistry?.find?.(target.provider, target.id);
				if (found) await pi.setModel(found);
				ctx?.ui?.notify?.(`Routing OFF. Pinned to ${pinName} (${target.id}). Re-enable with /route on.`, "info");
				return;
			}

			if (argLower === "on") {
				router.unpin();
				ctx?.ui?.notify?.("Routing ON.", "info");
				return;
			}

			if (argLower === "receipt") {
				ctx?.ui?.notify?.(receipt({ policy, records: trace.all(), usage: router.stats().usage, latenciesMs: router.stats().latenciesMs, counterfactualModel: modelForTier(policy, "strong").name }), "info");
				return;
			}

			ctx?.ui?.notify?.(routeExplanation(trace.all(), 5), "info");
		},
	});

	pi.on("session_shutdown", async () => {
		const text = receipt({ policy, records: trace.all(), usage: router.stats().usage, latenciesMs: router.stats().latenciesMs, counterfactualModel: modelForTier(policy, "strong").name });

		// Write the receipt to a file as well as stdout, so a Harbor run leaves
		// one per task in runs/ rather than only in captured agent output.
		const receiptPath = process.env.COPPERLINE_RECEIPT_FILE ?? join(dirname(traceFile), `receipt-${process.env.COPPERLINE_TASK_ID ?? "task"}.txt`);
		try {
			mkdirSync(dirname(receiptPath), { recursive: true });
			writeFileSync(receiptPath, text + "\n");
		} catch (err) {
			console.error(`[copperline] could not write receipt to ${receiptPath}: ${String(err)}`);
		}

		trace.write({
			call_index: router.stats().callIndex,
			level: "receipt",
			engine: null,
			engine_input: { switches: router.stats().switches, calls: router.stats().callIndex, models_used: [...new Set(router.stats().usage.map((u) => u.model))] },
		});
		console.log(text);
	});
}
