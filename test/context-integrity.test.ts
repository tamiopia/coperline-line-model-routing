import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAgainstSnapshot, checkPrefixUnchanged, extendSnapshotWithAppended, firstDivergence, isAppendOnly, messageHash, prefixHash, prefixOf, snapshotPrefix } from "../src/context_integrity.ts";

function payload(system: unknown, tools: unknown, messages: unknown[]) {
	return { system, tools, messages };
}

test("appending a message at the end passes the snapshot guard", () => {
	const before = payload("sys", ["read", "bash"], [{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }]);
	const after = payload("sys", ["read", "bash"], [
		{ role: "user", content: "hi" },
		{ role: "assistant", content: "ok" },
		{ role: "user", content: "recovery: try again" },
	]);
	// FIX 2 guard semantics: snapshot the first payload, then allow growth
	// at the END. Editing any earlier message, the system prompt or the
	// tool list must be caught, and truncating too.
	const snap = snapshotPrefix(before);
	assert.equal(checkAgainstSnapshot(snap, after).ok, true, "append at end must pass");
	assert.equal(checkAgainstSnapshot(snap, before).ok, true, "identical payload must pass");
	const edited = payload("sys", ["read", "bash"], [{ role: "user", content: "hi EDITED" }, { role: "assistant", content: "ok" }]);
	const chk = checkAgainstSnapshot(snap, edited);
	assert.equal(chk.ok, false);
	assert.equal(chk.divergence, "message:0");
	assert.equal(checkAgainstSnapshot(snap, payload("sys CHANGED", ["read", "bash"], before.messages)).divergence, "system");
	assert.equal(checkAgainstSnapshot(snap, payload("sys", ["read"], before.messages)).divergence, "tools");
	assert.equal(checkAgainstSnapshot(snap, payload("sys", ["read", "bash"], [{ role: "user", content: "hi" }])).divergence, "truncated");
	// Older hash helper remains for reference; its equality is NOT the guard.
	assert.equal(typeof messageHash, "function");
	assert.equal(typeof prefixHash, "function");
	assert.equal(typeof checkPrefixUnchanged, "function");
});

test("editing an earlier message changes the prefix hash", () => {
	const before = payload("sys", [], [{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }, { role: "user", content: "next" }]);
	const after = payload("sys", [], [{ role: "user", content: "hi EDITED" }, { role: "assistant", content: "ok" }, { role: "user", content: "next" }]);
	assert.notEqual(prefixHash(before), prefixHash(after));
});

test("editing the system prompt or tool list changes the prefix hash", () => {
	const base = payload("sys", ["read"], [{ role: "user", content: "hi" }]);
	assert.notEqual(prefixHash(base), prefixHash(payload("sys CHANGED", ["read"], [{ role: "user", content: "hi" }])));
	assert.notEqual(prefixHash(base), prefixHash(payload("sys", ["read", "bash"], [{ role: "user", content: "hi" }])));
});

test("prefixOf drops only the last message", () => {
	assert.deepEqual(prefixOf([1, 2, 3]), [1, 2]);
	assert.deepEqual(prefixOf([1]), []);
	assert.deepEqual(prefixOf([]), []);
});

test("append-only check passes for growth at the end and fails for edits", () => {
	const before = [{ a: 1 }, { b: 2 }];
	assert.equal(isAppendOnly(before, [...before, { c: 3 }]), true);
	assert.equal(isAppendOnly(before, before), true);
	assert.equal(isAppendOnly(before, [{ a: 9 }, { b: 2 }]), false);
	assert.equal(isAppendOnly(before, [{ a: 1 }]), false, "truncation is not append-only");
	assert.equal(firstDivergence(before, [{ a: 1 }, { b: 9 }]), 1);
});

test("simulated run: recovery, syntax note and finish reminder are append-only", () => {
	// Mirrors how src/index.ts injects text: recovery and finish reminder are
	// NEW messages at the end; a syntax note / cut note rides inside the NEW
	// tool-result message when it is created. The system prompt and tool list
	// were fixed before request 1 (tool-list line, setActiveTools at
	// session_start) and never change after it.
	const tools = ["read", "bash", "edit", "grep"];
	const sys = "You are Pi.\n\nOnly these tools exist: read, bash, edit, grep.";
	let snap = snapshotPrefix(payload(sys, tools, [{ role: "user", content: "fix the bug" }]));
	const step = (pl: ReturnType<typeof payload>, expect: boolean, label: string) => {
		const chk = checkAgainstSnapshot(snap, pl);
		assert.equal(chk.ok, expect, label);
		if (chk.ok) snap = extendSnapshotWithAppended(snap, pl);
		return chk;
	};
	// Call 1 -> assistant reply + a tool result carrying a syntax note.
	step(payload(sys, tools, [
		{ role: "user", content: "fix the bug" },
		{ role: "assistant", content: "reading now" },
		{ role: "tool", content: "EDITED parser.py\nSyntaxError: expected ':' (line 12)" },
	]), true, "tool result with syntax note appended");
	// Recovery message appended at the end (agent_before_settle / sendUserMessage).
	step(payload(sys, tools, [
		{ role: "user", content: "fix the bug" },
		{ role: "assistant", content: "reading now" },
		{ role: "tool", content: "EDITED parser.py\nSyntaxError: expected ':' (line 12)" },
		{ role: "user", content: "Your last tool call failed... call bash again" },
	]), true, "recovery message appended");
	// Finish reminder appended at the end.
	step(payload(sys, tools, [
		{ role: "user", content: "fix the bug" },
		{ role: "assistant", content: "reading now" },
		{ role: "tool", content: "EDITED parser.py\nSyntaxError: expected ':' (line 12)" },
		{ role: "user", content: "Your last tool call failed... call bash again" },
		{ role: "user", content: "You edited files but ran no tests since..." },
		{ role: "assistant", content: "running tests" },
	]), true, "finish reminder appended");
	// Now editing ANY earlier message - including an appended recovery - fails,
	// and because the snapshot is never re-taken it keeps failing.
	const editedRecovery = payload(sys, tools, [
		{ role: "user", content: "fix the bug" },
		{ role: "assistant", content: "reading now" },
		{ role: "tool", content: "EDITED parser.py\nSyntaxError: expected ':' (line 12)" },
		{ role: "user", content: "EDITED recovery text" },
		{ role: "user", content: "You edited files but ran no tests since..." },
		{ role: "assistant", content: "running tests" },
	]);
	assert.equal(step(editedRecovery, false, "editing an appended message must fail").divergence, "message:3");
	assert.equal(checkAgainstSnapshot(snap, editedRecovery).ok, false, "still fails: snapshot never re-taken");
	assert.equal(checkAgainstSnapshot(snap, payload(sys + "\nchanged later", tools, editedRecovery.messages)).divergence, "system");
	assert.equal(checkAgainstSnapshot(snap, payload(sys, [...tools, "python"], editedRecovery.messages)).divergence, "tools");
});
