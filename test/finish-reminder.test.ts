import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { finishReminderFor } from "../src/recovery.ts";
import { loadPolicyFromString } from "../src/policy.ts";

const SYNTAX = "Your edit to {file} still has a syntax error: {error}. Fix it, then run the tests.";
const TESTS = "You edited files but ran no tests since. Run the relevant tests and fix any failures before you finish.";

const base = {
	enabled: true,
	alreadySent: false,
	stopReason: "stop",
	edits: 2,
	bashSinceLastEdit: false,
	brokenFiles: [] as Array<{ file: string; error: string }>,
	syntaxTemplate: SYNTAX,
	testsTemplate: TESTS,
};

test("a file whose last syntax check failed is named first", () => {
	const r = finishReminderFor({ ...base, brokenFiles: [{ file: "pkg/mod.py", error: "SyntaxError: invalid syntax" }] });
	assert.equal(r?.reason, "syntax");
	assert.equal(r?.text, "Your edit to pkg/mod.py still has a syntax error: SyntaxError: invalid syntax. Fix it, then run the tests.");
});

test("a syntax break wins over the no-tests reason", () => {
	const r = finishReminderFor({ ...base, bashSinceLastEdit: true, brokenFiles: [{ file: "a.py", error: "IndentationError: unexpected indent" }] });
	assert.equal(r?.reason, "syntax");
});

test("edits with no bash call after the last edit get the test reminder", () => {
	const r = finishReminderFor(base);
	assert.equal(r?.reason, "no_tests");
	assert.equal(r?.text, TESTS);
});

test("a bash call after the last edit, nothing broken: no reminder", () => {
	assert.equal(finishReminderFor({ ...base, bashSinceLastEdit: true }), null);
});

test("no edits: no reminder", () => {
	assert.equal(finishReminderFor({ ...base, edits: 0 }), null);
});

test("only once per run", () => {
	assert.equal(finishReminderFor({ ...base, alreadySent: true }), null);
	assert.equal(finishReminderFor({ ...base, alreadySent: true, brokenFiles: [{ file: "a.py", error: "E" }] }), null);
});

test("only on a normal stop: an error stop belongs to recovery", () => {
	assert.equal(finishReminderFor({ ...base, stopReason: "error" }), null);
	assert.equal(finishReminderFor({ ...base, stopReason: "aborted" }), null);
	assert.equal(finishReminderFor({ ...base, stopReason: null }), null);
});

test("the switch turns it off", () => {
	assert.equal(finishReminderFor({ ...base, enabled: false }), null);
	assert.equal(finishReminderFor({ ...base, enabled: false, brokenFiles: [{ file: "a.py", error: "E" }] }), null);
});

test("the policy holds both exact texts", () => {
	const policy = loadPolicyFromString(readFileSync(join(process.cwd(), "policy", "policy.yaml"), "utf8"));
	const rec = (policy as any).recovery;
	assert.equal(rec.finish_reminder_enabled, true);
	assert.equal(rec.finish_reminder_syntax_text, SYNTAX);
	assert.equal(rec.finish_reminder_tests_text, TESTS);
});
