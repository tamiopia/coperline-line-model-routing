/**
 * The "only these tools exist" line for the system prompt (policy 0.22.0).
 *
 * Measured failure (E17–E22, held-out A and B, tuning run 19-32-32): the
 * model keeps emitting tool CALLS for names that are not tools — `grep`,
 * `sed`, `search`, `python`. Groq rejects each one before any arguments
 * reach the harness, so the recovery prompt is the only channel back to
 * the model. Naming the real tool set in the prompt removes the guess
 * before it happens.
 *
 * The list is never typed into code or policy: `buildToolListLine` is
 * given the names from the REAL request (`request.tools` /
 * `systemPromptOptions.selectedTools`), and the sentence itself is the
 * policy's `tool_list_line.text` with `{tools}` filled in. A prompt line
 * that named a tool the request does not carry would be the same bug in
 * a new place.
 */

/**
 * Fill the policy template with the real tool names, or return null when
 * there is no list to state (never print an empty list).
 *
 * Duplicates are dropped and the order of the request is kept, so the
 * line reads the same way as the tool list the model receives.
 */
export function buildToolListLine(template: string, tools: readonly string[]): string | null {
	const names: string[] = [];
	for (const raw of tools ?? []) {
		const name = String(raw ?? "").trim();
		if (name && !names.includes(name)) names.push(name);
	}
	if (names.length === 0) return null;
	const text = String(template ?? "");
	if (!text) return null;
	return text.split("{tools}").join(names.join(", "));
}

/** True when the given system prompt already carries this exact line. */
export function promptHasLine(systemPrompt: string | null | undefined, line: string | null): boolean {
	if (!line) return false;
	return typeof systemPrompt === "string" && systemPrompt.includes(line);
}
