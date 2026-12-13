import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote, grepCommandLine, findCommandLine, globFilter, findNamePattern, programInDirs, resolveSearchPath, runGrep, runFind } from "../src/search_tools.ts";

// Fix A (policy 0.20.0): Pi's built-in grep needs ripgrep and find needs fd.
// Neither is in the task containers, so the plugin runs the system
// `grep -rn` / `find` instead, with the same tool names and schemas.
// These tests prove: the fallback runs when rg/fd are missing and returns
// real matches, and every argument is safely quoted.

function tempTree(): string {
	const dir = mkdtempSync(join(tmpdir(), "copperline-search-"));
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, "src", "alpha.py"), "def greet():\n    return 'hello needle'\n");
	writeFileSync(join(dir, "src", "beta.py"), "nothing here\n");
	writeFileSync(join(dir, "other.txt"), "another needle line\n");
	return dir;
}

test("shellQuote wraps in single quotes and escapes an embedded quote", () => {
	assert.equal(shellQuote("plain"), "'plain'");
	assert.equal(shellQuote("it's"), "'it'\\''s'");
	assert.equal(shellQuote(""), "''");
});

test("shellQuote keeps dangerous text inside one quoted word", () => {
	// Command substitution, separators and newlines must stay inert text.
	const nasty = "$(rm -rf /); `whoami` | cat\nnext line";
	const q = shellQuote(nasty);
	assert.ok(q.startsWith("'") && q.endsWith("'"), q);
	assert.ok(!q.replace(/'[^']*'/g, "").includes("$"), "no unquoted $ survives");
	assert.ok(!/[\n\r]/.test(q), "no raw newline survives");
	assert.equal(q, "'$(rm -rf /); `whoami` | cat next line'");
});

test("grepCommandLine quotes pattern, path and glob", () => {
	const line = grepCommandLine("grep", { pattern: "a'b; $(x)", path: "/tmp/a b", glob: "*.py", ignoreCase: true, literal: true, context: 2 }, "/tmp/a b");
	assert.ok(line.startsWith("grep"), line);
	assert.ok(line.includes("-F") && line.includes("-i") && line.includes("-C 2"), line);
	assert.ok(line.includes("'*.py'"), line);
	assert.ok(line.includes("'a'\\''b; $(x)'"), line);
	assert.ok((line.match(/'/g) ?? []).length >= 6, line);
});

test("findCommandLine quotes root and pattern", () => {
	const line = findCommandLine("/tmp/a'b", "x; rm -rf /");
	assert.equal(line, "find '/tmp/a'\\''b' -name 'x; rm -rf /'");
});

test("programInDirs finds a file in a directory and returns null when missing", () => {
	const dir = tempTree();
	writeFileSync(join(dir, "mytool"), "x");
	assert.equal(programInDirs("mytool", [dir]), join(dir, "mytool"));
	assert.equal(programInDirs("no-such-program-xyz", [dir]), null);
	assert.equal(programInDirs("mytool", []), null);
});

test("resolveSearchPath joins a relative path to the cwd and keeps absolute paths", () => {
	assert.equal(resolveSearchPath("src", "/work"), join("/work", "src"));
	assert.equal(resolveSearchPath(undefined, "/work"), join("/work", "."));
	assert.equal(resolveSearchPath("/abs/dir", "/work"), "/abs/dir");
});

test("findNamePattern maps a bare file name and rejects a path pattern", () => {
	assert.equal(findNamePattern("*.py"), "*.py");
	assert.equal(findNamePattern("./alpha.py"), "alpha.py");
	assert.equal(findNamePattern("src/**/*.py"), null);
});

test("globFilter matches ** across directories and * within one segment", () => {
	assert.equal(globFilter("src/sub/a.py", "src/**/*.py"), true);
	assert.equal(globFilter("src/sub/a.txt", "src/**/*.py"), false);
	assert.equal(globFilter("a.py", "*.py"), true);
	assert.equal(globFilter("sub/a.py", "*.py"), true);
	assert.equal(globFilter("src/a.py", "other.py"), false);
});

test("runGrep with no rg uses the system grep fallback and returns real matches", async () => {
	const dir = tempTree();
	const r = await runGrep({ pattern: "needle" }, { rgPath: null, cwd: dir });
	assert.equal(r.backend, "grep");
	assert.equal(r.found, true);
	assert.match(r.output, /src\/alpha\.py:2:/);
	assert.match(r.output, /other\.txt:1:/);
	assert.ok(!/beta\.py/.test(r.output), "no match from beta.py");
});

test("runGrep with rg present uses rg, not the fallback", async () => {
	const seen: string[][] = [];
	const fakeRun = async (file: string, args: string[]) => {
		seen.push([file, ...args]);
		return { stdout: "src/alpha.py:2:hello needle\n", stderr: "", code: 0 };
	};
	const r = await runGrep({ pattern: "needle" }, { rgPath: "/usr/bin/rg", cwd: "/tmp" , run: fakeRun});
	assert.equal(r.backend, "rg");
	assert.equal(r.found, true);
	assert.equal(seen.length, 1);
	assert.equal(seen[0][0], "/usr/bin/rg");
	assert.ok(seen[0].includes("--hidden") && seen[0].includes("--"), "rg argv shape kept");
});

test("runGrep passes pattern and path as separate argv entries, never through a shell", async () => {
	const dir = tempTree();
	const seen: string[][] = [];
	const fakeRun = async (file: string, args: string[]) => {
		seen.push([file, ...args]);
		return { stdout: "", stderr: "", code: 1 };
	};
	await runGrep({ pattern: "x; rm -rf /", path: "src" }, { rgPath: null, cwd: dir, run: fakeRun });
	assert.equal(seen[0][0], "grep");
	assert.ok(seen[0].includes("x; rm -rf /"), "pattern is one argv entry, inert");
	assert.ok(seen[0].includes(join(dir, "src")), "path resolved to cwd: " + seen[0].join(" "));
});

test("runGrep respects literal, ignoreCase and limit", async () => {
	const dir = tempTree();
	const lit = await runGrep({ pattern: "HELLO", literal: true }, { rgPath: null, cwd: dir });
	assert.equal(lit.found, false, "literal HELLO is not in the files");
	const ic = await runGrep({ pattern: "HELLO", ignoreCase: true }, { rgPath: null, cwd: dir });
	assert.equal(ic.found, true);
	const one = await runGrep({ pattern: "needle", limit: 1 }, { rgPath: null, cwd: dir });
	assert.equal(one.limitReached, true);
	assert.match(one.output, /1 matches limit reached/);
});

test("runGrep throws a clear error for a missing path", async () => {
	const dir = tempTree();
	await assert.rejects(() => runGrep({ pattern: "x", path: join(dir, "nope") }, { rgPath: null, cwd: dir }), /Path not found/);
});

test("runFind with no fd uses the system find fallback and returns real paths", async () => {
	const dir = tempTree();
	const r = await runFind({ pattern: "*.py" }, { fdPath: null, cwd: dir });
	assert.equal(r.backend, "find");
	assert.equal(r.found, true);
	assert.match(r.output, /(^|\n)src\/alpha\.py(\n|$)/);
	assert.match(r.output, /(^|\n)src\/beta\.py(\n|$)/);
	assert.ok(!/other\.txt/.test(r.output), "txt file not matched by *.py");
});

test("runFind with fd present uses fd, not the fallback", async () => {
	const seen: string[][] = [];
	const fakeRun = async (file: string, args: string[]) => {
		seen.push([file, ...args]);
		return { stdout: "src/alpha.py\n", stderr: "", code: 0 };
	};
	const r = await runFind({ pattern: "*.py" }, { fdPath: "/usr/bin/fd", cwd: "/tmp", run: fakeRun });
	assert.equal(r.backend, "fd");
	assert.equal(seen[0][0], "/usr/bin/fd");
	assert.ok(seen[0].includes("--glob"));
});

test("runFind with a path pattern filters the find output by glob", async () => {
	const dir = tempTree();
	const r = await runFind({ pattern: "src/*.py" }, { fdPath: null, cwd: dir });
	assert.equal(r.backend, "find");
	assert.equal(r.found, true);
	assert.match(r.output, /alpha\.py/);
});
