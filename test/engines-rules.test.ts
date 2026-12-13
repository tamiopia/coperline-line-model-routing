import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPolicyFromString, type Policy } from "../src/policy.ts";
import { RulesEngine } from "../src/engines/rules.ts";
import type { EngineFeatures } from "../src/engines/types.ts";
import { Signals } from "../src/signals.ts";

function realPolicy(): Policy {
	return loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
}

const emptySignals = new Signals({ failed_commands_in_a_row: 2, failing_test_runs_in_a_row: 2, same_file_edits: 3, turns_without_progress: 4 }).summary();

function features(over: Partial<EngineFeatures> = {}): EngineFeatures {
	return { taskText: "", touchedPaths: [], signals: emptySignals, callIndex: 1, currentModel: null, ...over };
}

test("engine is deterministic and needs no network", () => {
	const e = new RulesEngine(realPolicy());
	const f = features({ taskText: "fix the billing rounding bug" });
	assert.deepEqual(e.suggest(f), e.suggest(f));
});

test("default tier when nothing is known", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "do the thing" }));
	assert.equal(out.model, "cheap", "default_tier is cheap now that mid is disabled");
	assert.match(out.reason, /default tier cheap/);
});

test("cheap keywords suggest the cheap tier", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "fix a typo in the docstring" }));
	assert.equal(out.model, "cheap");
	assert.match(out.reason, /low-risk/);
});

test("strong keywords suggest the strong tier", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "fix a race condition in the ledger" }));
	assert.equal(out.model, "strong");
	assert.match(out.reason, /high-risk/);
});

test("strong keywords outrank cheap ones (asymmetric cost of being wrong)", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "fix a typo in the payment handler" }));
	assert.equal(out.model, "strong");
});

test("keyword matching respects word boundaries", () => {
	const e = new RulesEngine(realPolicy());
	// "authorise" must not trigger the "auth" keyword.
	const out = e.suggest(features({ taskText: "rename the authorise helper" }));
	assert.equal(out.model, "cheap", "matched rename, not auth");
});

test("touched paths under a floored path outweigh the ticket text", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "just a typo", touchedPaths: ["payments/ledger.ts"] }));
	assert.equal(out.model, "strong");
	assert.ok(out.confidence >= 0.9, "paths are evidence, so confidence is higher than for words");
	assert.match(out.reason, /floored path/);
});

test("the engine may still suggest cheap for a floored ticket — the floor, not the engine, is the guard", () => {
	const e = new RulesEngine(realPolicy());
	// No touched paths yet and only a cheap keyword: the engine is honest
	// about what it sees. policy.ts is what refuses to act on it.
	const out = e.suggest(features({ taskText: "fix formatting" }));
	assert.equal(out.model, "cheap");
});

test("firing signals raise the suggestion one tier above current", () => {
	const p = realPolicy();
	const e = new RulesEngine(p);
	const sig = { ...emptySignals, hysteresisMet: ["failed_commands_in_a_row"] };
	const out = e.suggest(features({ taskText: "fix formatting", currentModel: "cheap", signals: sig }));
	assert.equal(out.model, "strong");
	assert.match(out.reason, /signals firing: failed_commands_in_a_row/);
});

test("signals never push past the top tier", () => {
	const e = new RulesEngine(realPolicy());
	const sig = { ...emptySignals, immediate: ["invalid_tool_call"] };
	const out = e.suggest(features({ currentModel: "strong", signals: sig }));
	assert.equal(out.model, "strong");
});

// The engine's output must CARRY an effort (the interface requires it) but it
// is fixed, because policy.effort.mode is never_change.
test("engine always reports a fixed effort, never a varying one", () => {
	const e = new RulesEngine(realPolicy());
	const seen = new Set<string | null>();
	for (const text of ["payment bug", "typo", "whatever", "race condition in auth"]) {
		seen.add(e.suggest(features({ taskText: text })).effort);
	}
	assert.deepEqual([...seen], ["default"], "one fixed value for every input");
});

test("engine output carries all three required fields", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "fix a payment bug" }));
	assert.equal(typeof out.model, "string");
	assert.equal(typeof out.effort, "string");
	assert.equal(typeof out.confidence, "number");
	assert.ok(out.confidence >= 0 && out.confidence <= 1);
	assert.equal(typeof out.reason, "string");
});

test("suggested model name always exists in the policy", () => {
	const p = realPolicy();
	const e = new RulesEngine(p);
	const names = p.models.map((m) => m.name);
	for (const text of ["payment", "typo", "", "migration and rename"]) {
		assert.ok(names.includes(e.suggest(features({ taskText: text })).model));
	}
});

test("engine reports a reason a person can read", () => {
	const e = new RulesEngine(realPolicy());
	const out = e.suggest(features({ taskText: "harden auth session handling", touchedPaths: ["auth/session.ts"] }));
	assert.ok(out.reason.length > 20);
	assert.match(out.reason, /auth/);
});
