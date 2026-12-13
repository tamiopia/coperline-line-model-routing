/**
 * Level-2 routing: fresh-context sub-tasks (DESIGN.md; request prefix never edited after the first call).
 *
 * A sub-task does NOT inherit the parent conversation. It starts from a
 * written spec — goal, files in scope, limits, and what the parent already
 * learned — assembled here as NEW text for a NEW context. Nothing in the
 * parent request is edited, so the parent's prompt cache stays warm and the
 * no-prefix-edit rule holds: building a fresh context is the one place the
 * plugin composes prompt text, and it never touches the live request.
 *
 * This module is pure (format + validate). The decision itself is the same
 * Router.decideForNextCall({ newSubtask: true }) path used per call, which
 * prices the switch as a cold-cache write for the sub-task's own prefix and
 * traces it with `level: "subtask"`. Wiring: /route subtask <goal> in
 * src/index.ts, and forkSubtask() below for the fresh session state a
 * sub-task gets (its own signals and counters, the parent's touched paths
 * only as the spec says).
 */

export interface SubtaskSpec {
	/** What the sub-task must achieve. One goal, in the owner's words. */
	goal: string;
	/** Repo-relative paths it may touch. Empty means "read anywhere, edit nowhere named". */
	filesInScope: string[];
	/** Hard limits for the sub-task (turns, what not to do). */
	constraints: string[];
	/** What the parent already learned, worth carrying over. Keep it short. */
	parentLearned: string[];
	/** Optional size budget for the spec body, in characters. Default in policy. */
	maxChars?: number;
}

export interface ForkedSubtaskState {
	/** Fresh signal counters: a sub-task starts knowing nothing about the parent's struggles. */
	resetSignals: true;
	/** The spec is the sub-task's whole starting context. */
	startContext: string;
	/** The model this sub-task should start on, decided by the router. */
	startModel: string | null;
	/** Paths the sub-task may touch; floors are checked against these. */
	scopedPaths: string[];
}

const DEFAULT_MAX_CHARS = 4000;

function cleanLines(items: string[] | undefined, cap: number): string[] {
	const out: string[] = [];
	for (const raw of items ?? []) {
		const line = String(raw ?? "").replace(/\s+/g, " ").trim();
		if (!line) continue;
		out.push(line.slice(0, 500));
		if (out.length >= cap) break;
	}
	return out;
}

/**
 * Validate a spec before it becomes a context. A sub-task with no goal is a
 * mistake the caller should hear about now, not a failed run later.
 */
export function validateSubtaskSpec(spec: SubtaskSpec): string[] {
	const errors: string[] = [];
	if (!String(spec?.goal ?? "").trim()) errors.push("subtask spec needs a goal");
	for (const p of spec?.filesInScope ?? []) {
		if (!String(p).trim()) errors.push("filesInScope contains an empty path");
	}
	return errors;
}

/**
 * Assemble the fresh context for a sub-task. Deterministic: same spec, same
 * text. The text is the sub-task's FIRST message context and is never merged
 * into the parent conversation.
 */
export function formatSubtaskSpec(spec: SubtaskSpec): string {
	const errors = validateSubtaskSpec(spec);
	if (errors.length > 0) throw new Error(`subtask: ${errors.join("; ")}`);
	const maxChars = spec.maxChars && spec.maxChars > 0 ? spec.maxChars : DEFAULT_MAX_CHARS;

	const lines: string[] = ["# Sub-task", "", `Goal: ${String(spec.goal).trim()}`];
	const files = cleanLines(spec.filesInScope, 50);
	if (files.length > 0) lines.push("", "Files in scope:", ...files.map((f) => `- ${f}`));
	else lines.push("", "Files in scope: none named — investigate read-only unless the goal requires an edit.");
	const learned = cleanLines(spec.parentLearned, 20);
	if (learned.length > 0) lines.push("", "What the parent already learned:", ...learned.map((f) => `- ${f}`));
	const limits = cleanLines(spec.constraints, 20);
	if (limits.length > 0) lines.push("", "Limits:", ...limits.map((f) => `- ${f}`));

	let text = lines.join("\n");
	if (text.length > maxChars) text = text.slice(0, maxChars) + "\n[spec truncated to fit the budget]";
	return text;
}

/**
 * The fresh state a sub-task starts with. Signals reset (the sub-task has
 * not failed yet), the spec is its context, and scopedPaths is the only
 * path set floors are checked against until it touches more.
 */
export function forkSubtask(spec: SubtaskSpec, startModel: string | null): ForkedSubtaskState {
	return {
		resetSignals: true,
		startContext: formatSubtaskSpec(spec),
		startModel,
		scopedPaths: cleanLines(spec.filesInScope, 50),
	};
}
