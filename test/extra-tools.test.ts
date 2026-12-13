import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXTRA_BUILTIN_TOOLS, withExtraTools } from "../src/index.ts";
import { loadPolicyFromString } from "../src/policy.ts";
import { toolNamesFromPayload } from "../src/recovery.ts";

// E20: Pi built-in grep/find/ls tools are enabled for the run, so the
// tool list sent to the provider is read,bash,edit,write,grep,find,ls.
// These tests cover the list logic and the policy key. The tools
// themselves are Pi built-ins (grep runs ripgrep); the live E20 run is
// the proof they execute and return output inside the task.

test("E20: the extras are exactly grep, find, ls (no sed)", () => {
	assert.deepEqual(EXTRA_BUILTIN_TOOLS, ["grep", "find", "ls"]);
	assert.ok(!EXTRA_BUILTIN_TOOLS.includes("sed"));
});

test("E20: withExtraTools adds the extras and keeps what was active", () => {
	assert.deepEqual(withExtraTools(["read", "bash", "edit", "write"], EXTRA_BUILTIN_TOOLS), ["read", "bash", "edit", "write", "grep", "find", "ls"]);
	assert.deepEqual(withExtraTools(["read", "bash", "edit", "write", "grep"], EXTRA_BUILTIN_TOOLS), ["read", "bash", "edit", "write", "grep", "find", "ls"], "no duplicates");
	assert.deepEqual(withExtraTools([], EXTRA_BUILTIN_TOOLS), ["grep", "find", "ls"]);
});

test("E20: the 7-tool list is what the provider payload parsing returns", () => {
	const payload = { tools: withExtraTools(["read", "bash", "edit", "write"], EXTRA_BUILTIN_TOOLS).map((name) => ({ name })) };
	assert.deepEqual(toolNamesFromPayload(payload), ["read", "bash", "edit", "write", "grep", "find", "ls"]);
});

test("E20: policy.yaml enables the same three tools", () => {
	const p = loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
	assert.deepEqual(p.recovery.extra_builtin_tools, ["grep", "find", "ls"]);
	assert.equal(p.policy_version, "0.26.1");
});
