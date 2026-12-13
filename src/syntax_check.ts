/**
 * Syntax check after an edit to a Python file (policy 0.21.0, Fix 1).
 *
 * Measured failure (held-out B3, E22 task 1): the model edited a file,
 * broke its syntax, and settled with no signal that anything was wrong —
 * the verifier then died at collection (`IndentationError`) or inside the
 * edited module. Running `python -m py_compile <file>` (argv, no shell)
 * after every successful edit/write to a `.py` file turns that silent
 * break into an immediate, specific line in the tool result the model
 * already sees, so it can fix the break in the same run.
 *
 * This module is pure apart from the injected `run` function: the caller
 * supplies how the compiler process is spawned, which keeps the logic
 * unit-testable without Pi or a real interpreter.
 */

import { spawn } from "node:child_process";

export interface PyCompileRun {
	code: number | null;
	stdout: string;
	stderr: string;
}

export type PyCompileRunner = (file: string, cwd: string) => Promise<PyCompileRun>;

export interface SyntaxCheckResult {
	file: string;
	passed: boolean;
	/** The compiler's error line, or null when the file compiled. */
	errorLine: string | null;
	/** True when the compiler could not even be started (e.g. no python). */
	spawnFailed: boolean;
}

/** True for a path whose edits get a syntax check. */
export function isPythonFile(path: string): boolean {
	return /\.py$/i.test(path);
}

/**
 * The one error line to show the model: py_compile prints the source line
 * and then the exception line (`SyntaxError: ...`). The exception line is
 * the actionable part, so take the last `*Error` line; fall back to the
 * last non-empty line of stderr, then stdout.
 */
export function pyCompileErrorLine(stdout: string, stderr: string): string | null {
	const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	if (lines.length === 0) return null;
	for (let i = lines.length - 1; i >= 0; i--) {
		if (/^[A-Za-z_.]*Error\b/.test(lines[i])) return lines[i];
	}
	return lines[lines.length - 1];
}

/** The exact sentence appended to a failed edit's tool result. */
export function syntaxFailureMessage(errorLine: string): string {
	return `Your edit broke the syntax: ${errorLine}. Fix it before continuing.`;
}

/**
 * Run the compiler on one file through the injected runner and fold the
 * outcome into a result. A spawn failure is reported separately so the
 * caller can log it without blaming the model's edit.
 */
export async function checkPythonSyntax(
	file: string,
	cwd: string,
	run: PyCompileRunner,
): Promise<SyntaxCheckResult> {
	try {
		const r = await run(file, cwd);
		if (r.code === 0) return { file, passed: true, errorLine: null, spawnFailed: false };
		return { file, passed: false, errorLine: pyCompileErrorLine(r.stdout, r.stderr), spawnFailed: false };
	} catch {
		return { file, passed: false, errorLine: null, spawnFailed: true };
	}
}

/** Default runner: `python -m py_compile <file>`, argv only, no shell. */
export const spawnPyCompile: PyCompileRunner = (file, cwd) =>
	new Promise((resolve, reject) => {
		const child = spawn("python", ["-m", "py_compile", file], { cwd });
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (d) => { stdout += String(d); });
		child.stderr?.on("data", (d) => { stderr += String(d); });
		child.on("error", (err) => reject(err));
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
