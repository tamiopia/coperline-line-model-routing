import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyStop, recoveryAllowed, recoveryMessage, unknownToolName } from "../src/recovery.ts";

const NOT_ENABLED = "Model called python tool which was not enabled for this request";
const NOT_IN_REQUEST = "Tool call validation failed: attempted to call tool 'search' which was not in request.tools";
const PLAIN_NOT_IN_REQUEST = "attempted to call tool 'sed' which was not in request.tools";

test("both invented-tool wordings are recoverable tool-call errors", () => {
	assert.equal(classifyStop({ stopReason: "error", errorMessage: NOT_ENABLED }), "tool_call_error");
	assert.equal(classifyStop({ stopReason: "error", errorMessage: NOT_IN_REQUEST }), "tool_call_error");
	assert.equal(classifyStop({ stopReason: "error", errorMessage: PLAIN_NOT_IN_REQUEST }), "tool_call_error");
});

test("the invented name is pulled out of both wordings", () => {
	assert.equal(unknownToolName(NOT_ENABLED), "python");
	assert.equal(unknownToolName(NOT_IN_REQUEST), "search");
	assert.equal(unknownToolName(PLAIN_NOT_IN_REQUEST), "sed");
	// Any name, not one hard-coded sentence.
	assert.equal(unknownToolName("Model called rg tool which was not enabled for this request"), "rg");
	assert.equal(unknownToolName("Model called my_tool.v2 tool which was not enabled"), "my_tool.v2");
});

test("a channel leak stays a channel leak: its name is not reported as a real tool", () => {
	const leak = "attempted to call tool 'bash<|channel|>commentary' which was not in request.tools";
	assert.equal(classifyStop({ stopReason: "error", errorMessage: leak }), "channel_leak");
	assert.equal(unknownToolName(leak), null);
	assert.equal(classifyStop({ stopReason: "error", errorMessage: "attempted to call tool 'commentary' which was not in request.tools" }), "channel_leak");
});

test("other errors are unchanged", () => {
	assert.equal(classifyStop({ stopReason: "error", errorMessage: "other side closed" }), "stream_abort");
	assert.equal(classifyStop({ stopReason: "error", errorMessage: "This operation was aborted" }), "none");
	assert.equal(classifyStop({ stopReason: "stop", errorMessage: NOT_ENABLED }), "none");
	assert.equal(classifyStop(null), "none");
	assert.equal(classifyStop({ stopReason: "error", errorMessage: "" }), "none");
});

test("the recovery message names the real tools from the request", () => {
	const text = recoveryMessage("tool_call_error", NOT_ENABLED, {
		toolCallErrorPrompt: "generic: ",
		unknownToolPrompt: 'Tool "{tool}" does not exist. Do not call it again.\\nAvailable tools: {tools}.\\n',
		toolNames: ["read", "bash", "edit", "write", "grep", "find", "ls"],
	});
	assert.ok(text.includes('"python" does not exist'));
	assert.ok(text.includes("Available tools: read, bash, edit, write, grep, find, ls."));
	assert.ok(text.includes("\n"));
	assert.ok(text.includes("Reason: Model called python tool"));
});

test("the budget for it is the tool-call budget, capped by the same consecutive cap of 3", () => {
	const policy = { enabled: true, max_retries_per_task: 2, tool_call_error_max_retries: 6, tool_call_error_retry: true, max_consecutive_retries: 3 };
	assert.equal(recoveryAllowed(policy, "tool_call_error", { tool_call_error: 0, stream_abort: 0, channel_leak: 0, consecutive: 0 }), true);
	assert.equal(recoveryAllowed(policy, "tool_call_error", { tool_call_error: 1, stream_abort: 0, channel_leak: 0, consecutive: 1 }), true);
	assert.equal(recoveryAllowed(policy, "tool_call_error", { tool_call_error: 3, stream_abort: 0, channel_leak: 0, consecutive: 3 }), false);
});
