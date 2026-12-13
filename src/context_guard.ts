/**
 * Context guard: keep one request inside a model's per-minute token limit.
 *
 * Measured failure (live tuning run, 2026-12-11): the agent ran `ls -R` from
 * the filesystem root. The tool result grew the next request to 19,249
 * tokens. The free limit is 8,000 tokens per minute, so Groq rejected it
 * with code 413 and the turn ended with no code change.
 *
 * A wait cannot fix an oversized request: the request itself exceeds the
 * limit. So the guard has three parts, all driven by policy.yaml
 * (`context_guard` and per-model `tokens_per_minute`):
 *
 *  1. `capText` — cap ONE tool result before it enters the context. Head and
 *     tail stay; the middle is replaced by a note. This edits the result
 *     the tool just produced, not an earlier message, so it does not break
 *     request prefix never edited after the first call (rule 6). The expensive `ls -R` output is the case it exists for:
 *     the agent still sees the start and the end, and can narrow the
 *     command. The cap itself is a SHARE of the model's per-minute limit
 *     (`toolResultLimitFor`, E21): a fixed 2,000-token cap hid the middle
 *     of every file from a 250,000-per-minute model in E20, so the model
 *     read the same head+tail 15 times and called the file corrupted.
 *     At share 0.25 the old 8,000 free limit gives the old 2,000 cap, and
 *     a 250,000 limit gives 62,500, so a normal 44 KB file passes whole.
 *  2. `waitMsForWindow` — pacing for the other failure: many small calls in
 *     one minute. Given the stamps of recent call starts and this call's
 *     estimated size, it returns how long to wait so the window (sent tokens
 *     plus this request) stays under the limit. Zero means "send now".
 *  3. `estimateRequestTokens` and `toolResultBudget` — the conservative
 *     estimate for a whole request, and the room it leaves for one result.
 *
 * Token counts here are estimates, never measurements. They are
 * guard rails, not measurements: the trace records the real usage from the
 * provider, and this module never writes a number into a result file.
 */

import type { PolicyModel } from "./policy.ts";

/** Token count for a character count, using the policy divisor (fallback 4). */
function tokensFor(chars: number, charsPerToken: number): number {
	return Math.ceil(chars / (charsPerToken > 0 ? charsPerToken : 4));
}

/**
 * Head+tail cap for one tool-result text block. Pure, so it can be tested.
 * `charsPerToken` is the same divisor the request estimate uses, so a capped
 * result cannot be bigger than the guard thinks it is. `noteTemplate` is the
 * policy string (`tool_result_truncated_note`); `{before}`/`{limit}` are
 * filled here. Without a template the built-in note names `offset`/`limit`,
 * the read tool's real range arguments (E21).
 */
export function capText(
	text: string,
	limitTokens: number,
	charsPerToken = 4,
	noteTemplate?: string,
): { text: string; capped: boolean; beforeTokens: number } {
	const beforeTokens = tokensFor(text.length, charsPerToken);
	if (limitTokens <= 0 || beforeTokens <= limitTokens) return { text, capped: false, beforeTokens };
	const budgetChars = limitTokens * (charsPerToken > 0 ? charsPerToken : 4);
	const tpl = noteTemplate ?? "[... tool result truncated by the context guard: about {before} tokens requested, limit {limit}. For the read tool, ask again with offset and limit to see the middle; for other tools, run a narrower command. ...]";
	const note = "\n" + tpl.replaceAll("{before}", String(beforeTokens)).replaceAll("{limit}", String(limitTokens)) + "\n";
	const keepChars = Math.max(0, budgetChars - note.length);
	const headChars = Math.floor(keepChars / 2);
	const tailChars = keepChars - headChars;
	const capped = text.slice(0, headChars) + note + (tailChars > 0 ? text.slice(text.length - tailChars) : "");
	return { text: capped, capped: true, beforeTokens };
}

/**
 * How long to wait before sending a request of `requestTokens` tokens, given
 * the recent call starts. Returns 0 when the request fits now. The window is
 * the last 60 seconds; entries older than that no longer count.
 */
export function waitMsForWindow(
	sent: { atMs: number; tokens: number }[],
	nowMs: number,
	requestTokens: number,
	limitTokensPerMinute: number,
): number {
	if (limitTokensPerMinute <= 0) return 0;
	const inWindow = sent.filter((s) => nowMs - s.atMs < 60_000);
	const total = inWindow.reduce((sum, s) => sum + s.tokens, 0);
	if (total + requestTokens <= limitTokensPerMinute) return 0;
	// Wait until the oldest entry leaves the window, then re-check from there.
	// A single request bigger than the whole limit can never fit by waiting;
	// return the wait for the full window so the caller still makes progress
	// instead of sending a request it knows will be rejected.
	const oldest = inWindow[0];
	if (!oldest) return 0;
	return Math.max(0, oldest.atMs + 60_000 - nowMs);
}

/**
 * Conservative token estimate for one BUILT request payload.
 *
 * Dividing by 4 was measured too low: a request the provider counted as 8,073
 * tokens read 5,816 here, 28% under. Code-heavy prompts have more tokens per
 * character. The policy therefore sets `estimate_chars_per_token` (3.0) and a
 * fixed `headroom_tokens` for the system prompt and tool schemas, which the
 * payload estimate does not see.
 */
export function estimateRequestTokens(payloadChars: number, charsPerToken: number, headroomTokens: number): number {
	return tokensFor(payloadChars, charsPerToken) + Math.max(0, headroomTokens);
}

/**
 * How many tokens one tool result may add so that the NEXT request stays
 * under the per-minute limit.
 *
 * The context already built cannot shrink without editing the request prefix
 * (request prefix never edited after the first call (rule 6)), so the only lever is the result about to enter it. When the
 * context plus headroom already leaves less than `minBudgetTokens`, this
 * returns the minimum and `overBudget: true`, which the caller traces.
 */
export function toolResultBudget(
	contextTokens: number,
	limitTokens: number,
	headroomTokens: number,
	minBudgetTokens = 200,
): { budget: number; overBudget: boolean } {
	if (limitTokens <= 0) return { budget: 0, overBudget: false };
	const room = limitTokens - Math.max(0, headroomTokens) - Math.max(0, contextTokens);
	if (room >= minBudgetTokens) return { budget: room, overBudget: false };
	return { budget: minBudgetTokens, overBudget: true };
}

/** The per-minute token limit for a model, or 0 when none is declared. */
export function tokenLimitFor(model: PolicyModel | null | undefined): number {
	return model?.tokens_per_minute ?? 0;
}

/**
 * Token limit for ONE tool result: a share of the model's per-minute limit
 * (policy `context_guard.tool_result_limit_share`, E21). Returns 0 (never
 * cut) when the model declares no per-minute limit or the share is not a
 * positive number. Pure, so it can be tested.
 */
export function toolResultLimitFor(modelLimitTokens: number, share: number | undefined): number {
	if (!(modelLimitTokens > 0) || !(share !== undefined && share > 0)) return 0;
	return Math.floor(modelLimitTokens * share);
}
