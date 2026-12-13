import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildToolListLine, promptHasLine } from "../src/tool_list_line.ts";
import { loadPolicyFromString } from "../src/policy.ts";

const TEMPLATE = "Only these tools exist: {tools}. Run any other command (python, sed, pytest, etc.) through bash.";

test("the line lists exactly the tools it was given, in request order", () => {
	const tools = ["read", "bash", "edit", "write", "grep", "find", "ls"];
	assert.equal(
		buildToolListLine(TEMPLATE, tools),
		"Only these tools exist: read, bash, edit, write, grep, find, ls. Run any other command (python, sed, pytest, etc.) through bash.",
	);
});

test("a different request gives a different line: nothing is fixed in code", () => {
	const line = buildToolListLine(TEMPLATE, ["read", "bash"]);
	assert.equal(line, "Only these tools exist: read, bash. Run any other command (python, sed, pytest, etc.) through bash.");
	assert.equal(promptHasLine("prefix\n\n" + (line ?? "") + "\nsuffix", line), true);
	assert.equal(promptHasLine("Only these tools exist: read, bash, edit. Run any other command (python, sed, pytest, etc.) through bash.", line), false);
});

test("duplicates and blanks are dropped, order kept", () => {
	assert.equal(buildToolListLine("{tools}", ["bash", "read", "bash", "  ", "read"]), "bash, read");
});

test("an empty tool list produces no line at all", () => {
	assert.equal(buildToolListLine(TEMPLATE, []), null);
	assert.equal(buildToolListLine(TEMPLATE, ["", "   "]), null);
	assert.equal(promptHasLine("anything", null), false);
});

test("the policy template is the one the code fills, and names the real request tools", () => {
	const policy = loadPolicyFromString(readFileSync(join(process.cwd(), "policy", "policy.yaml"), "utf8"));
	const cfg = (policy as any).tool_list_line;
	assert.equal(cfg.enabled, true);
	assert.match(cfg.text, /\{tools\}/);
	// The filled line must contain every tool name from a stand-in request list.
	const requestTools = ["bash", "edit", "find", "grep", "ls", "read", "write"];
	const line = buildToolListLine(cfg.text, requestTools) ?? "";
	for (const name of requestTools) assert.ok(line.includes(name), `line is missing ${name}`);
	assert.ok(line.endsWith("through bash."));
});
