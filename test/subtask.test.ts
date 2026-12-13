import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPolicyFromString, type Policy } from "../src/policy.ts";
import { RulesEngine } from "../src/engines/rules.ts";
import { Router } from "../src/router.ts";
import { TraceWriter } from "../src/trace.ts";
import { forkSubtask, formatSubtaskSpec, validateSubtaskSpec } from "../src/subtask.ts";

function realPolicy(): Policy {
	return loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
}

function build(startModel: string | null = "cheap") {
	const policy = realPolicy();
	let ms = 1_000_000;
	const trace = new TraceWriter({ file: null, policyVersion: policy.policy_version, stdoutMarker: null, now: () => new Date(ms).toISOString() });
	const router = new Router({ policy, engine: new RulesEngine(policy), trace, startModel, nowMs: () => ms });
	return { policy, trace, router, advance: (s: number) => { ms += s * 1000; } };
}

test("a spec with no goal is refused before anything changes", () => {
	assert.deepEqual(validateSubtaskSpec({ goal: " ", filesInScope: [], constraints: [], parentLearned: [] }), ["subtask spec needs a goal"]);
	assert.throws(() => formatSubtaskSpec({ goal: "", filesInScope: [], constraints: [], parentLearned: [] }), /needs a goal/);
});

test("the spec text carries goal, files, limits and parent learning, and is bounded", () => {
	const text = formatSubtaskSpec({
		goal: "fix the parser",
		filesInScope: ["src/parser.ts"],
		constraints: ["do not edit payments/**"],
		parentLearned: ["the bug is in the lexer"],
		maxChars: 4000,
	});
	assert.match(text, /Goal: fix the parser/);
	assert.match(text, /src\/parser\.ts/);
	assert.match(text, /do not edit payments/);
	assert.match(text, /bug is in the lexer/);
	const bounded = formatSubtaskSpec({ goal: "g".repeat(50), filesInScope: [], constraints: [], parentLearned: [], maxChars: 60 });
	assert.ok(bounded.length <= 120, `spec must be cut to its budget, got ${bounded.length} chars`);
	assert.match(bounded, /truncated/);
});

test("forkSubtask gives a fresh state: reset signals, spec as context, scoped paths", () => {
	const f = forkSubtask({ goal: "edit the lexer", filesInScope: ["src/lexer.ts"], constraints: [], parentLearned: [] }, "strong");
	assert.equal(f.resetSignals, true);
	assert.equal(f.startModel, "strong");
	assert.deepEqual(f.scopedPaths, ["src/lexer.ts"]);
	assert.match(f.startContext, /Goal: edit the lexer/);
});

test("startSubtask decides through the normal path and traces level subtask", () => {
	const { router, trace } = build("cheap");
	router.setTaskText("fix a typo");
	router.noteCallStarted(2000);
	// Poison the parent signals first: the sub-task must not inherit them.
	router.signalsView.recordInvalidToolCall();
	router.notePath("auth/session.ts");
	const before = trace.all().length;
	const out = router.startSubtask({
		goal: "rename a local variable",
		filesInScope: ["src/util.ts"],
		constraints: [],
		parentLearned: [],
	});
	assert.ok(out, "routing is on, so a sub-task decision must come back");
	assert.match(out.startContext, /Goal: rename a local variable/);
	assert.equal(router.subtasksStarted, 1);
	assert.deepEqual(router.currentSubtaskPaths, ["src/util.ts"]);
	const recs = trace.all().slice(before);
	const sub = recs.find((r) => r.level === "subtask");
	assert.ok(sub, "one record must be level subtask, told apart from per-call records");
	assert.equal(sub.decision?.to_model, out.decision.to_model);
	// Floors are checked against the spec paths, not the parent's auth/ path:
	// the parent had touched a floored path, the sub-task scoped to util.ts.
	assert.deepEqual(router.stats().touchedPaths, ["src/util.ts"]);
	// A parent failure signal must not leak into the sub-task decision.
	assert.equal(router.signalsView.summary().immediate.includes("invalid_tool_call"), false);
});

test("a floored spec path still forces the strong model at the sub-task boundary", () => {
	const { router } = build("cheap");
	router.setTaskText("ordinary work");
	const out = router.startSubtask({
		goal: "change the login check",
		filesInScope: ["auth/session.ts"],
		constraints: [],
		parentLearned: [],
	});
	assert.ok(out);
	assert.equal(out.startModel, "strong", "floors apply after the engine, at subtask level too");
});
