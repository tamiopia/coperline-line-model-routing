/**
 * Recovery after a run stops on a harness-level failure.
 *
 * Measured failures (E12, held-out runs): Pi ends the agent when the model
 * emits a tool call that is not valid JSON or does not match the tool schema,
 * and when the stream drops (`other side closed`, `Connect Timeout Error`,
 * `This operation was aborted`). In both cases the task stops with no code
 * change even though nothing about the task itself failed.
 *
 * This module only CLASSIFIES a finished assistant message. The policy in
 * policy.yaml decides whether to recover (`recovery`), and src/index.ts asks
 * for one continuation. Text is matched against the provider's own words, not
 * guessed, and an unknown message is `none` so it is never retried blindly.
 */

export type RecoveryKind = "tool_call_error" | "stream_abort" | "channel_leak" | "none";

export interface StopInfo {
	stopReason: string;
	errorMessage: string | null;
}

/** The two invalid-tool-call messages seen in the held-out runs. */
const TOOL_CALL_ERROR = /Failed to parse tool call arguments as JSON|Tool call validation failed|did not match schema|missing properties/i;

/**
 * Channel leak (measured 2026-12-12, runs 12-36-29 and 12-56-37).
 *
 * Models trained on OpenAI Harmony (gpt-oss on Groq) put tool calls on a
 * `commentary` channel. When the serving stack does not strip the channel
 * markers, the tool name arrives polluted: `bash<|channel|>commentary`, or
 * just `commentary` when the real name was lost entirely. Pi rejects both
 * ("attempted to call tool ... which was not in request.tools") and ends
 * the agent. This is known upstream (earendil-works/pi#4439): Pi treats the
 * marker as part of the name, and no config of ours stops the model from
 * emitting it. What we CAN do is recover with a prompt that names the real
 * tool to call, instead of the generic "call the same tool again" that
 * left the model guessing (the 12-56-37 thinking trace shows it reasoning
 * in circles about "commentary" for several turns).
 */
const CHANNEL_LEAK = /attempted to call tool '([^']+)' which was not in request\.tools/;

/**
 * Invented tool name, second wording (measured 2026-12-12, tuning runs
 * 19-32-32, 19-51-43, 20-01-06): the model calls a tool that does not exist
 * and Pi ends the run with `Model called python tool which was not enabled
 * for this request`. Groq words the same class of failure as `attempted to
 * call tool '<name>' which was not in request.tools`, so this is matched as
 * a PATTERN, not one exact sentence, and the name is pulled out.
 *
 * Before this rule the message matched nothing, so `classifyStop` returned
 * `none`: no recovery ran, no recovery record was written, and a run that
 * was still working simply ended (both 0.22.0 tuning runs died this way at
 * 13 and 14 calls with zero edits).
 */
const TOOL_NOT_ENABLED = /Model called\s+([^\s]+)\s+tool\s+which\s+was\s+not\s+enabled/i;

/** Channel words Harmony uses, never real tool names in Pi. */
const CHANNEL_WORDS = new Set(["commentary", "analysis", "final"]);

/**
 * The real tool a leaked call meant to invoke, or null when it cannot be
 * known. `bash<|channel|>commentary` -> `bash`. A bare `commentary` lost
 * the name entirely, so null: the recovery prompt must not invent one.
 */
export function intendedTool(errorMessage: string | null | undefined): string | null {
	if (!errorMessage) return null;
	const m = CHANNEL_LEAK.exec(errorMessage);
	if (!m) return null;
	const raw = m[1].trim();
	const before = raw.split(/<\|[^>]*\|>/)[0].trim();
	if (!before || CHANNEL_WORDS.has(before.toLowerCase())) return null;
	return before;
}

/**
 * The tool an "attempted to call tool '<name>'" error named, or null.
 *
 * E17/E18 (measured): Groq gpt-oss-120b called a tool named `grep` seven
 * times. Pi's system prompt lists grep only as an example bash command
 * (`bash: Execute bash commands (ls, grep, find, etc.)`), so the model
 * promoted the example into a tool. A channel-leak name (`bash<|channel|>...`
 * or a bare channel word) is NOT returned here: that stays channel_leak,
 * with its own prompt and budget.
 */
export function unknownToolName(errorMessage: string | null | undefined): string | null {
	if (!errorMessage) return null;
	// `attempted to call tool '<name>' which was not in request.tools`
	const notInRequest = CHANNEL_LEAK.exec(errorMessage);
	if (notInRequest) {
		const raw = notInRequest[1].trim();
		if (!raw || raw.includes("<|") || CHANNEL_WORDS.has(raw.toLowerCase())) return null;
		return raw;
	}
	// `Model called <name> tool which was not enabled for this request`
	const notEnabled = TOOL_NOT_ENABLED.exec(errorMessage);
	if (notEnabled) {
		const raw = notEnabled[1].trim().replace(/[.,;:]+$/, "");
		if (!raw || raw.includes("<|") || CHANNEL_WORDS.has(raw.toLowerCase())) return null;
		return raw;
	}
	return null;
}

/**
 * Tool names from a real provider request payload (`request.tools`).
 *
 * The unknown-tool message must list the tools the model was actually
 * offered, read from the payload Pi built — never a list typed into code
 * or policy, which would drift from the real tool set (E18 order).
 */
export function toolNamesFromPayload(payload: unknown): string[] {
	try {
		const tools = (payload as any)?.tools;
		if (!Array.isArray(tools)) return [];
		const names: string[] = [];
		for (const t of tools) {
			const name = typeof t?.name === "string" ? t.name : typeof t?.function?.name === "string" ? t.function.name : null;
			if (name) names.push(name);
		}
		return names;
	} catch {
		return [];
	}
}

/**
 * Recovery text for one stop (E18). Pure, so the message split is testable
 * without Pi:
 *
 * - unknown tool name -> the unknown-tool prompt from policy, with `{tool}`
 *   and `{tools}` filled from the error and the real request payload.
 *   The policy text stores line breaks as the two characters \n (the YAML
 *   subset parser keeps them literal), so they are expanded here.
 * - channel leak -> the channel-leak prompt naming the intended tool.
 * - anything else (bad JSON, wrong arguments, stream abort) -> the
 *   unchanged prompt heads the caller already used.
 */
export function recoveryMessage(
	kind: RecoveryKind,
	errorMessage: string | null | undefined,
	opts: { toolCallErrorPrompt?: string; streamAbortPrompt?: string; channelLeakPrompt?: string; unknownToolPrompt?: string; toolNames?: string[] },
): string {
	const err = (errorMessage ?? "").slice(0, 300);
	if (kind === "channel_leak") {
		const tool = intendedTool(errorMessage);
		return `${(opts.channelLeakPrompt ?? "").replace("{tool}", tool ?? "a real tool")} Reason: ${err}`;
	}
	if (kind === "tool_call_error") {
		const bad = unknownToolName(errorMessage);
		if (bad !== null && opts.unknownToolPrompt) {
			const head = opts.unknownToolPrompt.replace(/\\n/g, "\n").replace("{tool}", bad).replace("{tools}", (opts.toolNames ?? []).join(", "));
			return `${head}Reason: ${err}`;
		}
		return `${opts.toolCallErrorPrompt ?? ""}${err}`;
	}
	if (kind === "stream_abort") return `${opts.streamAbortPrompt ?? ""}${err}`;
	return err;
}

/**
 * Transport failures that are not the task's fault.
 *
 * `This operation was aborted` is deliberately NOT here. A live run on
 * 2026-12-12 showed Pi uses that exact text for a deliberate abort too
 * (ctx.compact() and the harness turn limit). Retrying it restarted runs the
 * harness had ended on purpose.
 */
const STREAM_ABORT = /other side closed|UND_ERR_SOCKET|Connect Timeout Error|socket hang up|ECONNRESET|ETIMEDOUT|fetch failed/i;

/**
 * Classify a finished assistant message.
 *
 * A message with no error text is never a recovery target: a user Escape also
 * ends with stopReason "aborted", and an extension must not resume work the
 * user stopped.
 */
export function classifyStop(stop: StopInfo | null | undefined): RecoveryKind {
	if (!stop) return "none";
	const msg = stop.errorMessage ?? "";
	if (msg.trim() === "") return "none";
	if (stop.stopReason !== "error" && stop.stopReason !== "aborted") return "none";
	// Channel leak first: its message also matches TOOL_CALL_ERROR, but it
	// needs its own prompt (name the real tool) and its own budget, so a
	// leaking model cannot spend the generic tool-call budget doing damage
	// the generic prompt cannot fix.
	if (CHANNEL_LEAK.test(msg) && isChannelLeakName(msg)) return "channel_leak";
	// Any invented tool name is a recoverable tool-call error: the model was
	// told a name that is not a tool, or made one up, and the cure is the
	// unknown-tool message naming the real tools from the request (0.23.0).
	if (TOOL_NOT_ENABLED.test(msg) || CHANNEL_LEAK.test(msg)) return "tool_call_error";
	if (TOOL_CALL_ERROR.test(msg)) return "tool_call_error";
	if (STREAM_ABORT.test(msg)) return "stream_abort";
	return "none";
}

function isChannelLeakName(msg: string): boolean {
	const m = CHANNEL_LEAK.exec(msg);
	if (!m) return false;
	const raw = m[1];
	return raw.includes("<|") || CHANNEL_WORDS.has(raw.trim().toLowerCase());
}

export interface RecoveryPolicy {
	enabled: boolean;
	max_retries_per_task: number;
	/** Separate cap for tool-call errors. Absent means use max_retries_per_task. */
	tool_call_error_max_retries?: number;
	/** Separate cap for stream aborts. Absent means use max_retries_per_task. */
	stream_abort_max_retries?: number;
	/** Separate cap for channel leaks. Absent means use max_retries_per_task. */
	channel_leak_max_retries?: number;
	/** Stop after this many recoveries in a row with no good call between. 0 = no limit. */
	max_consecutive_retries?: number;
	tool_call_error_retry: boolean;
	stream_abort_retry: boolean;
	/** Absent means channel leaks are not recovered. */
	channel_leak_retry?: boolean;
	/** Prompt head for channel leaks; `{tool}` is replaced with the intended tool name. */
	channel_leak_prompt?: string;
	/** Prompt head for an unknown tool name; `{tool}` bad name, `{tools}` real list. */
	unknown_tool_prompt?: string;
}

/** Attempts used, split by kind, plus the current run of back-to-back recoveries. */
export interface RecoveryState {
	tool_call_error: number;
	stream_abort: number;
	channel_leak: number;
	consecutive: number;
}

export function emptyRecoveryState(): RecoveryState {
	return { tool_call_error: 0, stream_abort: 0, channel_leak: 0, consecutive: 0 };
}

/**
 * True when the policy allows one more recovery attempt of this kind.
 *
 * The budget is per kind: a burst of network drops must not spend the tool-call
 * budget, and the other way round. `max_consecutive_retries` (0 = off) also
 * stops a model that fails every time from looping until something else ends
 * the run — a good call resets the run.
 */
export function recoveryAllowed(
	policy: Partial<RecoveryPolicy> | null | undefined,
	kind: RecoveryKind,
	state: RecoveryState | number,
): boolean {
	if (!policy || policy.enabled !== true) return false;
	if (kind === "none") return false;
	// Old callers passed a single counter; treat it as this kind's count.
	const s: RecoveryState = typeof state === "number"
		? { tool_call_error: kind === "tool_call_error" ? state : 0, stream_abort: kind === "stream_abort" ? state : 0, channel_leak: kind === "channel_leak" ? state : 0, consecutive: state }
		: { ...emptyRecoveryState(), ...(state ?? {}) };
	const fallback = policy.max_retries_per_task ?? 0;
	const cap = kind === "tool_call_error" ? (policy.tool_call_error_max_retries ?? fallback) : kind === "channel_leak" ? (policy.channel_leak_max_retries ?? fallback) : (policy.stream_abort_max_retries ?? fallback);
	if ((s[kind] ?? 0) >= cap) return false;
	const consecutiveCap = policy.max_consecutive_retries ?? 0;
	if (consecutiveCap > 0 && s.consecutive >= consecutiveCap) return false;
	if (kind === "tool_call_error") return policy.tool_call_error_retry === true;
	if (kind === "stream_abort") return policy.stream_abort_retry === true;
	if (kind === "channel_leak") return policy.channel_leak_retry === true;
	return false;
}

/**
 * Record one recovery attempt of this kind. Mutates and returns the state.
 * Totals are never reset: the per-kind budget in `recoveryAllowed` is a
 * run-wide count (policy 0.20.0 Fix B keeps that per-kind behaviour and
 * only changes what stops a run — `consecutive`, see below).
 */
export function recordRecovery(state: RecoveryState, kind: RecoveryKind): RecoveryState {
	if (kind === "tool_call_error" || kind === "stream_abort" || kind === "channel_leak") {
		state[kind] = (state[kind] ?? 0) + 1;
		state.consecutive += 1;
	}
	return state;
}

/**
 * A successful tool call breaks any run of back-to-back recoveries.
 *
 * Policy 0.20.0 Fix B: the recovery budget that STOPs a run now counts
 * consecutive errors only. Any successful tool call resets this counter to
 * 0, so a model that recovers, works for a while, then fails late in the
 * task is not stopped by errors spent long ago. Call this from the
 * `tool_execution_end` handler when a tool result came back without an
 * error, in addition to the existing noteGoodCall on output (
 * message_end), so a good call counts whether or not it produced output
 * tokens.
 */
export function noteGoodCall(state: RecoveryState): RecoveryState {
	state.consecutive = 0;
	return state;
}

/**
 * Reset the whole recovery budget after a successful tool call (Fix B).
 *
 * The per-kind totals go back to 0 as well as the consecutive run: the cap
 * that stops a run is now a count of CONSECUTIVE errors, and a success means
 * the model is working again, so errors from before the success no longer
 * count against it. The per-kind caps in `recoveryAllowed` still bound a
 * run of failures with no success in between (6 in a row stops the run).
 */
export function noteSuccessfulToolCall(state: RecoveryState): RecoveryState {
	state.tool_call_error = 0;
	state.stream_abort = 0;
	state.channel_leak = 0;
	state.consecutive = 0;
	return state;
}

/**
 * The one "finish reminder" to send before a run ends (Fix 2, 0.24.0).
 *
 * Measured: models edit, break the syntax (held-out B3, tuning 20-19-21),
 * or edit and never run a test (held-out A tasks 2-4, B2), then settle with a
 * confident final answer and the task fails. The harness already knows both
 * facts; this sends ONE message about them and lets the model continue.
 *
 * Priority: a file whose LAST syntax check failed comes first, because a
 * broken file cannot pass any test. Then: edits with no bash call after the
 * last edit. Pure, so the decision and the text are testable without Pi.
 */
export function finishReminderFor(state: {
	enabled: boolean;
	alreadySent: boolean;
	stopReason: string | null | undefined;
	edits: number;
	bashSinceLastEdit: boolean;
	brokenFiles: Array<{ file: string; error: string }>;
	syntaxTemplate: string;
	testsTemplate: string;
}): { reason: "syntax" | "no_tests"; text: string } | null {
	if (!state.enabled || state.alreadySent) return null;
	if (String(state.stopReason ?? "") !== "stop") return null;
	const broken = state.brokenFiles.filter((f) => f && f.file);
	if (broken.length > 0) {
		const first = broken[0];
		const text = String(state.syntaxTemplate ?? "")
			.split("{file}").join(first.file)
			.split("{error}").join(first.error || "syntax error");
		return text ? { reason: "syntax", text } : null;
	}
	if (!(state.edits > 0) || state.bashSinceLastEdit) return null;
	const text = String(state.testsTemplate ?? "");
	return text ? { reason: "no_tests", text } : null;
}
