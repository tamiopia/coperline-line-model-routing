import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyRecoveryState, intendedTool, noteGoodCall, noteSuccessfulToolCall, recordRecovery, classifyStop, recoveryAllowed, recoveryMessage, toolNamesFromPayload, unknownToolName } from "../src/recovery.ts";

const POLICY = {
	enabled: true,
	max_retries_per_task: 2,
	tool_call_error_retry: true,
	stream_abort_retry: true,
};

test("classifyStop names the two invalid tool-call messages from the held-out runs", () => {
	assert.equal(
		classifyStop({ stopReason: "error", errorMessage: "Failed to parse tool call arguments as JSON" }),
		"tool_call_error",
	);
	assert.equal(
		classifyStop({
			stopReason: "error",
			errorMessage: "Tool call validation failed: parameters for tool bash did not match schema: missing properties: 'command'",
		}),
		"tool_call_error",
	);
});

test("classifyStop names the network failures from the held-out runs", () => {
	for (const msg of [
		"Connection error.: other side closed (UND_ERR_SOCKET)",
		"Request timed out.: Connect Timeout Error (attempted addresses: 104.18.38.236:443)",
		"socket hang up (ECONNRESET)",
	]) {
		assert.equal(classifyStop({ stopReason: "aborted", errorMessage: msg }), "stream_abort", msg);
	}
});

test("classifyStop does not retry a generic abort: Pi uses it for deliberate stops too", () => {
	// Live run 2026-12-12: ctx.compact() and the harness turn limit both ended
	// the run with this exact text, and retrying restarted runs on purpose.
	assert.equal(classifyStop({ stopReason: "aborted", errorMessage: "This operation was aborted" }), "none");
});

test("classifyStop never recovers a stop with no error text (a user abort)", () => {
	assert.equal(classifyStop({ stopReason: "aborted", errorMessage: null }), "none");
	assert.equal(classifyStop({ stopReason: "aborted", errorMessage: "  " }), "none");
});

test("classifyStop returns none for a normal stop and for an unknown message", () => {
	assert.equal(classifyStop({ stopReason: "stop", errorMessage: "other side closed" }), "none");
	assert.equal(classifyStop({ stopReason: "error", errorMessage: "model exploded" }), "none");
	assert.equal(classifyStop(null), "none");
});

test("recoveryAllowed is bounded by the policy and by the per-kind flags", () => {
	assert.equal(recoveryAllowed(POLICY, "tool_call_error", 0), true);
	assert.equal(recoveryAllowed(POLICY, "tool_call_error", 2), false, "max retries reached");
	assert.equal(recoveryAllowed({ ...POLICY, enabled: false }, "stream_abort", 0), false);
	assert.equal(recoveryAllowed({ ...POLICY, stream_abort_retry: false }, "stream_abort", 0), false);
	assert.equal(recoveryAllowed(POLICY, "none", 0), false);
	assert.equal(recoveryAllowed(null, "tool_call_error", 0), false);
});

const SPLIT_POLICY = {
	enabled: true,
	max_retries_per_task: 2,
	tool_call_error_max_retries: 6,
	stream_abort_max_retries: 2,
	max_consecutive_retries: 3,
	tool_call_error_retry: true,
	stream_abort_retry: true,
};

test("the per-kind caps are separate: tool-call errors have their own budget", () => {
	// Measured 2026-12-12: the bad call came twice in a row, Pi's own retry
	// spent one attempt, and the shared cap of 2 ended recovery for the task.
	const s = emptyRecoveryState();
	recordRecovery(s, "tool_call_error");
	recordRecovery(s, "tool_call_error");
	assert.equal(s.tool_call_error, 2);
	assert.equal(recoveryAllowed(SPLIT_POLICY, "tool_call_error", s), true, "2 of 6 used still recovers");
	assert.equal(recoveryAllowed(SPLIT_POLICY, "stream_abort", s), true, "the stream-abort budget is untouched by tool-call errors");
});

test("max_consecutive_retries stops a model that fails every time, and a good call resets it", () => {
	const s = emptyRecoveryState();
	for (let i = 0; i < 3; i++) recordRecovery(s, "tool_call_error");
	assert.equal(s.consecutive, 3);
	assert.equal(recoveryAllowed(SPLIT_POLICY, "tool_call_error", s), false, "3 in a row with no good call between stops");
	noteGoodCall(s);
	assert.equal(s.consecutive, 0);
	assert.equal(s.tool_call_error, 3);
	assert.equal(recoveryAllowed(SPLIT_POLICY, "tool_call_error", s), true, "a good call lets recovery help again later in the task");
});

test("without per-kind caps the old shared cap still applies, per kind", () => {
	const s = emptyRecoveryState();
	recordRecovery(s, "stream_abort");
	recordRecovery(s, "stream_abort");
	assert.equal(recoveryAllowed(POLICY, "stream_abort", s), false);
	assert.equal(recoveryAllowed(POLICY, "tool_call_error", s), true, "stream aborts do not spend the tool-call budget");
});

test("classifyStop names channel-leak tool names (measured 2026-12-12)", () => {
	// Groq gpt-oss-20b run 12-36-29: name polluted with the Harmony marker.
	assert.equal(
		classifyStop({ stopReason: "error", errorMessage: "Tool call validation failed: attempted to call tool 'bash<|channel|>commentary' which was not in request.tools" }),
		"channel_leak",
	);
	// Free Nemotron run 12-56-37: the name itself was lost, only the channel word came through.
	assert.equal(
		classifyStop({ stopReason: "error", errorMessage: "Tool call validation failed: attempted to call tool 'commentary' which was not in request.tools" }),
		"channel_leak",
	);
	// An unknown tool name that is NOT a channel word is a plain tool-call error.
	assert.equal(
		classifyStop({ stopReason: "error", errorMessage: "Tool call validation failed: attempted to call tool 'grep' which was not in request.tools" }),
		"tool_call_error",
	);
});

test("intendedTool recovers the real name from a leaked call, or null when it was lost", () => {
	assert.equal(intendedTool("attempted to call tool 'bash<|channel|>commentary' which was not in request.tools"), "bash");
	assert.equal(intendedTool("attempted to call tool 'read<|channel|>commentary' which was not in request.tools"), "read");
	assert.equal(intendedTool("attempted to call tool 'commentary' which was not in request.tools"), null);
	assert.equal(intendedTool("attempted to call tool 'grep' which was not in request.tools"), "grep");
	assert.equal(intendedTool(null), null);
	assert.equal(intendedTool("other side closed"), null);
});

test("channel leaks have their own budget, separate from tool-call errors", () => {
	const leakPolicy = { ...SPLIT_POLICY, channel_leak_max_retries: 6, max_consecutive_retries: 0, channel_leak_retry: true };
	const s = emptyRecoveryState();
	for (let i = 0; i < 6; i++) recordRecovery(s, "channel_leak");
	assert.equal(s.channel_leak, 6);
	assert.equal(recoveryAllowed(leakPolicy, "channel_leak", s), false, "6 leaks used up the leak budget");
	assert.equal(recoveryAllowed(leakPolicy, "tool_call_error", s), true, "leaks do not spend the tool-call budget");
	const s2 = emptyRecoveryState();
	assert.equal(recoveryAllowed(SPLIT_POLICY, "channel_leak", s2), false, "no channel_leak_retry flag means no leak recovery");
});

// --- E18: split recovery message by error type (unknown tool vs bad args) ---

const PROMPTS = {
	toolCallErrorPrompt: "Your last tool call was rejected by the harness. Call the same tool again with valid JSON arguments that match its schema. Reason: ",
	streamAbortPrompt: "The previous request failed at the network. Reason: ",
	channelLeakPrompt: "Your last tool call failed because the tool name contained a channel marker. Call {tool} next. ",
	unknownToolPrompt: 'Tool "{tool}" does not exist. Do not call it again.\nAvailable tools: {tools}.\nTo search files, use bash, for example: grep -rn PATTERN PATH\n',
};

const UNKNOWN_TOOL_ERR = "Tool call validation failed: tool call validation failed: attempted to call tool 'grep' which was not in request.tools";

test("unknownToolName names a plain invented tool, not a channel leak (E18)", () => {
	assert.equal(unknownToolName(UNKNOWN_TOOL_ERR), "grep");
	assert.equal(unknownToolName("attempted to call tool 'bash<|channel|>commentary' which was not in request.tools"), null, "a channel leak keeps its own kind and prompt");
	assert.equal(unknownToolName("attempted to call tool 'commentary' which was not in request.tools"), null);
	assert.equal(unknownToolName("Failed to parse tool call arguments as JSON"), null);
	assert.equal(unknownToolName(null), null);
});

test("toolNamesFromPayload reads the real tool list from request.tools (E18)", () => {
	assert.deepEqual(toolNamesFromPayload({ tools: [{ name: "read" }, { name: "bash" }, { name: "edit" }, { name: "write" }] }), ["read", "bash", "edit", "write"]);
	assert.deepEqual(toolNamesFromPayload({ tools: [{ function: { name: "bash" } }] }), ["bash"], "OpenAI-style function wrapper");
	assert.deepEqual(toolNamesFromPayload({}), []);
	assert.deepEqual(toolNamesFromPayload(null), []);
});

test("E18: an unknown-tool error gets the new message with the real tool list", () => {
	const tools = toolNamesFromPayload({ tools: [{ name: "read" }, { name: "bash" }, { name: "edit" }, { name: "write" }] });
	const msg = recoveryMessage("tool_call_error", UNKNOWN_TOOL_ERR, { ...PROMPTS, toolNames: tools });
	assert.match(msg, /^Tool "grep" does not exist\. Do not call it again\./);
	assert.ok(msg.includes("Available tools: read, bash, edit, write."), `real list from request.tools, got: ${msg}`);
	assert.ok(msg.includes("use bash, for example: grep -rn PATTERN PATH"), "search hint uses bash");
	assert.ok(!msg.includes("Call the same tool again"), "must not tell the model to retry the non-existent tool");
	assert.ok(msg.includes("Reason: " + UNKNOWN_TOOL_ERR), "provider error text is kept");
});

test("E18: a bad-args error still gets the old message unchanged", () => {
	const err = "Tool call validation failed: parameters for tool bash did not match schema: missing properties: 'command'";
	const msg = recoveryMessage("tool_call_error", err, { ...PROMPTS, toolNames: ["read", "bash"] });
	assert.equal(msg, PROMPTS.toolCallErrorPrompt + err);
	const jsonErr = "Failed to parse tool call arguments as JSON";
	assert.equal(recoveryMessage("tool_call_error", jsonErr, { ...PROMPTS, toolNames: ["read"] }), PROMPTS.toolCallErrorPrompt + jsonErr);
});

test("E18: a channel leak keeps its own message, not the unknown-tool one", () => {
	const msg = recoveryMessage("channel_leak", "attempted to call tool 'bash<|channel|>commentary' which was not in request.tools", { ...PROMPTS, toolNames: ["read", "bash"] });
	assert.ok(msg.includes("Call bash next"), msg);
	assert.ok(!msg.includes("does not exist"), msg);
});

// --- Fix B (policy 0.20.0): the stopping budget counts consecutive errors ---
// Cap 6 per kind, consecutive cap off so only the per-kind cap is measured.
// A successful tool call resets the counter to 0.

const FIX_B_POLICY = {
	enabled: true,
	max_retries_per_task: 2,
	tool_call_error_max_retries: 6,
	stream_abort_max_retries: 6,
	channel_leak_max_retries: 6,
	max_consecutive_retries: 0,
	tool_call_error_retry: true,
	stream_abort_retry: true,
	channel_leak_retry: true,
};

test("Fix B: 5 errors, 1 success, 5 errors -> no budget_exhausted", () => {
	const s = emptyRecoveryState();
	for (let i = 0; i < 5; i++) {
		assert.equal(recoveryAllowed(FIX_B_POLICY, "tool_call_error", s), true, `error ${i + 1} of 5 still allowed`);
		recordRecovery(s, "tool_call_error");
	}
	assert.equal(s.tool_call_error, 5);
	assert.equal(s.consecutive, 5);
	noteSuccessfulToolCall(s);
	assert.equal(s.tool_call_error, 0, "success resets the per-kind counter");
	assert.equal(s.stream_abort, 0);
	assert.equal(s.channel_leak, 0);
	assert.equal(s.consecutive, 0);
	for (let i = 0; i < 5; i++) {
		assert.equal(recoveryAllowed(FIX_B_POLICY, "tool_call_error", s), true, `error ${i + 1} after the success still allowed`);
		recordRecovery(s, "tool_call_error");
	}
	assert.equal(s.tool_call_error, 5);
	assert.equal(recoveryAllowed(FIX_B_POLICY, "tool_call_error", s), true, "5 + success + 5 must not exhaust the budget");
});

test("Fix B: 6 errors in a row -> budget_exhausted", () => {
	const s = emptyRecoveryState();
	for (let i = 0; i < 6; i++) recordRecovery(s, "tool_call_error");
	assert.equal(s.tool_call_error, 6);
	assert.equal(recoveryAllowed(FIX_B_POLICY, "tool_call_error", s), false, "6 in a row stops the run");
});

test("Fix B: a success resets every kind, not only tool-call errors", () => {
	const s = emptyRecoveryState();
	recordRecovery(s, "tool_call_error");
	recordRecovery(s, "stream_abort");
	recordRecovery(s, "channel_leak");
	noteSuccessfulToolCall(s);
	assert.deepEqual({ ...s }, { tool_call_error: 0, stream_abort: 0, channel_leak: 0, consecutive: 0 });
	assert.equal(recoveryAllowed(FIX_B_POLICY, "tool_call_error", s), true);
	assert.equal(recoveryAllowed(FIX_B_POLICY, "stream_abort", s), true);
	assert.equal(recoveryAllowed(FIX_B_POLICY, "channel_leak", s), true);
});
