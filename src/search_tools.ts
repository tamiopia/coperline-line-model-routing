/**
 * grep / find execution with a system fallback when the preferred tool is
 * missing (policy 0.20.0).
 *
 * Measured failure (held-out A, 2026-12-12): Pi's built-in `grep` tool needs
 * ripgrep and its `find` tool needs fd. Neither is installed in the task
 * containers and neither can be downloaded there, so every call failed with
 * "ripgrep (rg) is not available and could not be downloaded" — 21 failed
 * grep results across the 5 A tasks. The model had to fall back to bash by
 * itself, and task 1 ran out of recovery budget while doing so.
 *
 * These helpers are called from src/index.ts, which overrides Pi's built-in
 * grep/find tools at session start with wrappers that keep the same tool
 * names and schemas. Each call checks for the preferred program first and
 * falls back to the system `grep -rn` / `find` when it is missing. Every
 * argument is safely quoted (see `shellQuote`): the pattern, path and glob
 * come from the model, so they are data, never shell code.
 *
 * The backend that actually ran ("rg" or "grep", "fd" or "find") is recorded
 * by the caller in the trace, so a run shows which path was used.
 *
 * Output shape matches Pi's own tools, so the model sees the same text:
 * grep returns "path:line:content" lines, capped at the given match limit and
 * at 50 KB; find returns one relative path per line, capped at the result
 * limit. Directory results are made relative to the search path, absolute
 * results stay absolute.
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type SearchBackend = "rg" | "grep" | "fd" | "find";

export interface GrepArgs {
	pattern: string;
	path?: string;
	glob?: string;
	ignoreCase?: boolean;
	literal?: boolean;
	context?: number;
	limit?: number;
}

export interface FindArgs {
	pattern: string;
	path?: string;
	limit?: number;
}

export interface SearchRun {
	output: string;
	backend: SearchBackend;
	/** True when the match/result limit cut the output short. */
	limitReached: boolean;
	/** True when at least one match was found (grep) / at least one file (find). */
	found: boolean;
}

/** Output caps, the same values Pi's own grep/find tools use. */
export const SEARCH_MAX_BYTES = 50 * 1024;
const GREP_MAX_LINE_LENGTH = 500;

type SpawnFn = (file: string, args: string[], cwd: string) =>
	Promise<{ stdout: string; stderr: string; code: number | null }>;

/**
 * Quote one value for a POSIX shell. Single quotes are the strongest form:
 * everything inside them is literal except a single quote itself, which is
 * written as `'\''` (close, escaped quote, reopen). Control characters such
 * as a newline or NUL can never enter a shell word safely, so they are
 * replaced with a space.
 */
export function shellQuote(value: string): string {
	const safe = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");
	return `'${safe.replace(/'/g, `'\\''`)}'`;
}

/**
 * One shell line for `grep -rn` with the same meaning as the grep tool call:
 * the pattern, the path, the flags and the glob all go through `shellQuote`.
 * Only used in tests to prove the quoting; the real run passes arguments
 * directly to the child process, so no shell ever sees them.
 */
export function grepCommandLine(bin: string, args: GrepArgs, searchPath: string): string {
	const parts: string[] = [bin];
	if (args.literal) parts.push("-F");
	if (args.ignoreCase) parts.push("-i");
	if ((args.context ?? 0) > 0) parts.push("-C", String(Math.floor(args.context as number)));
	if (args.glob) parts.push("--include=" + shellQuote(args.glob.replace(/^(!?)(?:\.\/)+/, "$1")));
	parts.push("-n", shellQuote(args.pattern), shellQuote(searchPath));
	return parts.join(" ");
}

/** One shell line for system `find` (tests only, same quoting rule). */
export function findCommandLine(root: string, pattern: string): string {
	return `find ${shellQuote(root)} -name ${shellQuote(pattern)}`;
}

/** Does a program exist in the given directories (PATH entries)? Pure of spawn. */
export function programInDirs(name: string, dirs: string[]): string | null {
	for (const dir of dirs) {
		if (!dir) continue;
		const full = join(dir, name);
		try {
			if (existsSync(full) && statSync(full).isFile()) return full;
		} catch {
			/* keep looking */
		}
	}
	return null;
}

/**
 * Pi's tool directory (`~/.pi/agent/bin`), where Pi puts a downloaded rg/fd.
 * The agent dir is only read here, never written, so no agent files change.
 */
export function piBinDir(homeDir: string = homedir()): string {
	return join(homeDir, ".pi", "agent", "bin");
}

/** Absolute pattern: keep it. Relative: join to the current directory. */
export function resolveSearchPath(searchDir: string | undefined, cwd: string): string {
	const p = searchDir && searchDir.trim() !== "" ? searchDir : ".";
	if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(p)) return p;
	return join(cwd, p);
}

/** True when the path exists and is a directory. */
export function isDirectoryPath(p: string): boolean {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
}

/** True when the path exists at all. */
export function pathExists(p: string): boolean {
	try {
		return existsSync(p);
	} catch {
		return false;
	}
}

/**
 * Turn an fd-style glob into a system `find -name` pattern, or null when the
 * pattern has a wider meaning than one file name. A pattern without `/`
 * matches a file name at any depth, so it maps directly. A pattern with
 * `/` cannot be one `find -name` argument; the caller then runs `find`
 * without a name test and filters the lines with `globFilter`.
 */
export function findNamePattern(pattern: string): string | null {
	const clean = pattern.replace(/^!\.\//, "").replace(/^\.\//, "");
	if (clean.includes("/")) return null;
	return clean;
}

/**
 * Simple glob match for one relative path: `*` = any run except `/`,
 * `**` = any run including `/`, `?` = one character except `/`. Used only to
 * filter system-`find` output for patterns with a `/` (see findNamePattern).
 */
export function globFilter(relPath: string, pattern: string): boolean {
	const clean = pattern.replace(/^\.\//, "");
	const pat = clean.includes("/") ? clean : `**/${clean}`;
	let re = "^";
	for (let i = 0; i < pat.length; i++) {
		const c = pat[i];
		if (c === "*") {
			if (pat[i + 1] === "*") {
				re += ".*";
				i++;
				if (pat[i + 1] === "/") i++; // `**/` also matches the empty prefix
			} else re += "[^/]*";
		} else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	re += "$";
	return new RegExp(re).test(relPath);
}

function defaultSpawn(file: string, args: string[], cwd: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
	return new Promise((resolve) => {
		const child = spawn(file, args, { cwd, shell: false });
		let stdout = "";
		let stderr = "";
		let done = false;
		const finish = (code: number | null) => {
			if (done) return;
			done = true;
			resolve({ stdout, stderr, code });
		};
		child.stdout?.on("data", (d) => { stdout += String(d); });
		child.stderr?.on("data", (d) => { stderr += String(d); });
		child.on("error", () => finish(null));
		child.on("close", (code) => finish(code));
	});
}

/** Cap output at `maxBytes` of text; lines past the cap are dropped whole. */
export function capOutput(text: string, maxBytes: number): { text: string; truncated: boolean } {
	if (text.length <= maxBytes) return { text, truncated: false };
	const lines = text.split("\n");
	let used = 0;
	const kept: string[] = [];
	for (const line of lines) {
		if (used + line.length + 1 > maxBytes) break;
		kept.push(line);
		used += line.length + 1;
	}
	return { text: kept.join("\n"), truncated: true };
}

/** Run one search. `rgPath`/`fdPath` are the preferred programs or null. */
export async function runGrep(
	args: GrepArgs,
	opts: { rgPath: string | null; cwd: string; run?: SpawnFn },
): Promise<SearchRun> {
	const run = opts.run ?? defaultSpawn;
	const searchPath = resolveSearchPath(args.path, opts.cwd);
	if (!pathExists(searchPath)) throw new Error(`Path not found: ${searchPath}`);
	const effectiveLimit = Math.max(1, Math.floor(args.limit ?? 100));
	const contextValue = args.context && args.context > 0 ? Math.min(Math.floor(args.context), Number.MAX_SAFE_INTEGER) : 0;

	if (opts.rgPath) {
		const argv = ["--no-config", "--line-number", "--column=never", "--color=never", "--hidden"];
		if (args.ignoreCase) argv.push("--ignore-case");
		if (args.literal) argv.push("--fixed-strings");
		if (args.glob) argv.push("--glob", args.glob.replace(/^(!?)(?:\.\/)+/, "$1"));
		if (contextValue > 0) argv.push("--context", String(contextValue));
		argv.push("--", args.pattern, searchPath);
		const r = await run(opts.rgPath, argv, opts.cwd);
		if (r.code !== 0 && r.code !== 1) throw new Error((r.stderr.trim() || `rg failed with code ${r.code}`).slice(0, 500));
		const rawLines = r.stdout.split("\n").filter((l) => l.length > 0);
		const matchLines = rawLines.filter((l) => /:\d+:/.test(l) || /:\d+-\d+-/.test(l));
		return finishGrep("rg", rawLines, matchLines.length, effectiveLimit, contextValue);
	}

	const argv: string[] = ["-rn"];
	if (args.literal) argv.push("-F");
	if (args.ignoreCase) argv.push("-i");
	if (args.glob) {
		// `--include` takes a file-name glob; a `!`-negated glob cannot be one
		// include pattern, so it is dropped rather than guessed.
		const g = args.glob.replace(/^(!?)(?:\.\/)+/, "$1");
		if (!g.startsWith("!")) argv.push("--include=" + g);
	}
	if (contextValue > 0) argv.push("-C", String(contextValue));
	argv.push("-e", args.pattern, "--", searchPath);
	const r = await run("grep", argv, opts.cwd);
	if (r.code !== 0 && r.code !== 1) throw new Error((r.stderr.trim() || `grep failed with code ${r.code}`).slice(0, 500));
	const rawLines = r.stdout === "" ? [] : r.stdout.split("\n").filter((l) => l.length > 0);
	// A match line is "path:line:content" (context lines carry '-' separators).
	const matchLines = rawLines.filter((l) => /:\d+:/.test(l));
	return finishGrep("grep", rawLines, matchLines.length, effectiveLimit, contextValue);
}

function finishGrep(backend: "rg" | "grep", rawLines: string[], matchCount: number, limit: number, contextValue: number): SearchRun {
	const matches = rawLines.filter((l) => /:\d+:/.test(l));
	const truncatedLines = matches.map((l) => {
		if (l.length <= GREP_MAX_LINE_LENGTH) return l;
		return l.slice(0, GREP_MAX_LINE_LENGTH);
	});
	const linesTruncated = truncatedLines.some((l, i) => l.length !== matches[i].length);
	let lines = truncatedLines;
	let limitReached = false;
	if (matches.length > limit) {
		limitReached = true;
		// Keep whole matches only: with context, lines belonging to the first
		// `limit` matches are kept, the rest are dropped.
		lines = [];
		let seen = 0;
		for (const l of truncatedLines) {
			if (/:\d+:/.test(l)) {
				seen++;
				if (seen > limit) break;
			}
			lines.push(l);
		}
	}
	const capped = capOutput(lines.join("\n"), SEARCH_MAX_BYTES);
	let output = capped.text;
	const notices: string[] = [];
	if (limitReached) notices.push(`${limit} matches limit reached. Use limit=${limit * 2} for more, or refine pattern`);
	if (capped.truncated) notices.push(`50 KB limit reached`);
	if (linesTruncated) notices.push(`Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`);
	if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
	void contextValue;
	return { output, backend, limitReached, found: matchCount > 0 };
}

/** Run one find. `fdPath` is the preferred program or null. */
export async function runFind(
	args: FindArgs,
	opts: { fdPath: string | null; cwd: string; run?: SpawnFn },
): Promise<SearchRun> {
	const run = opts.run ?? defaultSpawn;
	const searchPath = resolveSearchPath(args.path, opts.cwd);
	if (!pathExists(searchPath)) throw new Error(`Path not found: ${searchPath}`);
	const effectiveLimit = Math.max(1, Math.floor(args.limit ?? 1000));

	if (opts.fdPath) {
		const argv = ["--color=never", "--hidden", "--no-require-git", "--max-results", String(effectiveLimit + 1), "--glob", args.pattern.replace(/^\.\//, ""), searchPath];
		const r = await run(opts.fdPath, argv, opts.cwd);
		if (r.code !== 0) throw new Error((r.stderr.trim() || `fd failed with code ${r.code}`).slice(0, 500));
		const all = r.stdout.split("\n").filter((l) => l.length > 0);
		return finishFind("fd", all, effectiveLimit, searchPath);
	}

	const namePattern = findNamePattern(args.pattern);
	const argv: string[] = [searchPath];
	if (namePattern !== null) argv.push("-name", namePattern);
	argv.push("-type", "f", "-o", "-type", "d");
	const r = await run("find", argv, opts.cwd);
	if (r.code !== 0) throw new Error((r.stderr.trim() || `find failed with code ${r.code}`).slice(0, 500));
	const absLines = r.stdout.split("\n").filter((l) => l.length > 0);
	let relLines = absLines.map((l) => relativize(l, searchPath));
	if (namePattern === null) {
		relLines = relLines.filter((l) => globFilter(l.replace(/\/$/, ""), args.pattern));
	}
	return finishFind("find", relLines, effectiveLimit, searchPath);
}

function relativize(full: string, root: string): string {
	const sep = "/";
	const norm = (s: string) => s.split("\\").join(sep);
	const f = norm(full);
	const r = norm(root).replace(/\/$/, "");
	if (f === r) return ".";
	if (f.startsWith(r + sep)) return f.slice(r.length + 1);
	return f;
}

function finishFind(backend: "fd" | "find", allLines: string[], limit: number, searchPath: string): SearchRun {
	void searchPath;
	const limitReached = allLines.length > limit;
	const kept = allLines.slice(0, limit);
	const capped = capOutput(kept.join("\n"), SEARCH_MAX_BYTES);
	let output = capped.text;
	const notices: string[] = [];
	if (limitReached) notices.push(`${limit} results limit reached`);
	if (capped.truncated) notices.push(`50 KB limit reached`);
	if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
	return { output, backend, limitReached, found: kept.length > 0 };
}
