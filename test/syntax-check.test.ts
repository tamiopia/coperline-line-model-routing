import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPythonSyntax, isPythonFile, pyCompileErrorLine, spawnPyCompile, syntaxFailureMessage, type PyCompileRunner } from "../src/syntax_check.ts";

test("only .py files get a syntax check", () => {
	assert.equal(isPythonFile("pkg/mod.py"), true);
	assert.equal(isPythonFile("pkg/mod.PY"), true);
	assert.equal(isPythonFile("pkg/mod.pyw"), false);
	assert.equal(isPythonFile("pkg/mod.ts"), false);
	assert.equal(isPythonFile("Makefile"), false);
});

test("the error line is the exception line, with its message", () => {
	const stderr = [
		'  File "mod.py", line 3',
		"    def broken(:",
		"               ^",
		"SyntaxError: invalid syntax",
		"",
	].join("\n");
	assert.equal(pyCompileErrorLine("", stderr), "SyntaxError: invalid syntax");
	assert.equal(pyCompileErrorLine("", "IndentationError: unexpected indent\n"), "IndentationError: unexpected indent");
	assert.equal(pyCompileErrorLine("", ""), null);
});

test("the message names the error and says fix it", () => {
	assert.equal(
		syntaxFailureMessage("SyntaxError: invalid syntax"),
		"Your edit broke the syntax: SyntaxError: invalid syntax. Fix it before continuing.",
	);
});

test("a passing compile reports passed with no error line", async () => {
	const run: PyCompileRunner = async () => ({ code: 0, stdout: "", stderr: "" });
	const r = await checkPythonSyntax("a.py", "/tmp", run);
	assert.deepEqual(r, { file: "a.py", passed: true, errorLine: null, spawnFailed: false });
});

test("a failing compile reports the error line", async () => {
	const run: PyCompileRunner = async () => ({ code: 1, stdout: "", stderr: '  File "b.py", line 2\nSyntaxError: invalid syntax\n' });
	const r = await checkPythonSyntax("b.py", "/tmp", run);
	assert.equal(r.passed, false);
	assert.equal(r.errorLine, "SyntaxError: invalid syntax");
	assert.equal(r.spawnFailed, false);
});

test("a runner failure is spawnFailed, not a broken edit", async () => {
	const run: PyCompileRunner = async () => { throw new Error("ENOENT: python"); };
	const r = await checkPythonSyntax("c.py", "/tmp", run);
	assert.equal(r.passed, false);
	assert.equal(r.errorLine, null);
	assert.equal(r.spawnFailed, true);
});

// The real spawn path: a good file passes, a broken one fails with its line.
test("spawnPyCompile runs the real python compiler", async () => {
	const dir = mkdtempSync(join(tmpdir(), "copperline-py-"));
	const good = join(dir, "good.py");
	writeFileSync(good, "x = 1\n");
	const bad = join(dir, "bad.py");
	writeFileSync(bad, "def broken(:\n    pass\n");
	const ok = await checkPythonSyntax(good, dir, spawnPyCompile);
	assert.equal(ok.passed, true);
	assert.equal(ok.errorLine, null);
	const broken = await checkPythonSyntax(bad, dir, spawnPyCompile);
	assert.equal(broken.passed, false);
	assert.match(broken.errorLine ?? "", /SyntaxError/);
});
