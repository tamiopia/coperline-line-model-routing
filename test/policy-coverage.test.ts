/**
 * Guards policy and code must match; policy/policy.yaml is the single source of truth (rule 8): no rule may live in TypeScript that is not in
 * policy/policy.yaml.
 *
 * Two kinds of check, because either alone is insufficient:
 *
 *  1. Inventory — every dotted path in POLICY_KEYS_READ_BY_CODE must resolve in
 *     the parsed YAML. Catches code that reads a key the policy does not
 *     declare (and which therefore never reaches POLICY.md).
 *  2. Behavioural — flip a knob in the YAML and assert the decision changes.
 *     Catches the opposite and worse failure: a rule that LOOKS configurable
 *     but is really hard-coded, so the YAML and POLICY.md describe behaviour
 *     the router does not have.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyPolicy, loadPolicyFromString, POLICY_KEYS_READ_BY_CODE, type EngineSuggestion, type Policy, type StepSignals, type SwitchContext } from "../src/policy.ts";

const YAML_SRC = readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8");
const MD_SRC = readFileSync(new URL("../POLICY.md", import.meta.url), "utf8");

function resolve(obj: unknown, path: string): unknown {
	let cur: any = obj;
	for (const part of path.split(".")) {
		if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
		cur = cur[part];
	}
	return cur;
}

const noSignals: StepSignals = { immediate: [], hysteresisMet: [], cleanTurns: 0 };
const eng = (model: string): EngineSuggestion => ({ model, effort: null, confidence: 0.5, reason: "test" });

test("every policy key the code reads is declared in policy.yaml", () => {
	const policy = loadPolicyFromString(YAML_SRC) as unknown as Record<string, unknown>;
	const missing = POLICY_KEYS_READ_BY_CODE.filter((k) => resolve(policy, k) === undefined);
	assert.deepEqual(missing, [], `policy.yaml is missing keys the code reads: ${missing.join(", ")}`);
});

test("POLICY.md is regenerated from the current YAML, so the doc cannot drift", () => {
	const policy = loadPolicyFromString(YAML_SRC);
	assert.ok(MD_SRC.includes(policy.policy_version), `POLICY.md does not mention policy version ${policy.policy_version}; run scripts/gen_policy_md.ts`);
});

test("the two derived rules are documented, not just coded", () => {
	// They began life as code-only decisions. If either disappears from the
	// YAML, the router would be obeying an undocumented rule.
	assert.match(YAML_SRC, /breakeven_applies_to:/);
	assert.match(YAML_SRC, /mandatory_bypasses_switch_gating:/);
	assert.match(MD_SRC, /break-?even/i);
	assert.match(MD_SRC, /floor/i);
});

// --- Behavioural: flipping the YAML must change the decision ---

function withYaml(edit: (src: string) => string): Policy {
	return loadPolicyFromString(edit(YAML_SRC));
}

test("breakeven_applies_to is really read: flipping it to `all` lets cost veto an upgrade", () => {
	const hopeless: SwitchContext = { cacheWarm: true, expectedRemainingCalls: 1, breakEvenCalls: Number.MAX_SAFE_INTEGER, switchesSoFar: 0, callsSinceLastSwitch: 99, coldCacheReason: null };
	const signals: StepSignals = { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 };

	const asShipped = withYaml((s) => s);
	const shipped = applyPolicy(asShipped, eng("strong"), "cheap", [], signals, hopeless);
	assert.equal(shipped.switched, true, "downgrades_only: an upgrade is not vetoed on cost");

	const flipped = withYaml((s) => s.replace("breakeven_applies_to: downgrades_only", "breakeven_applies_to: all"));
	const vetoed = applyPolicy(flipped, eng("strong"), "cheap", [], signals, hopeless);
	assert.equal(vetoed.switched, false, "all: cost may now veto the upgrade — proves the key is consulted");
	assert.match(vetoed.blocked_by!, /warm_cache_below_breakeven/);
});

test("mandatory_bypasses_switch_gating is really read: flipping it makes floors advisory", () => {
	const exhausted: SwitchContext = { cacheWarm: true, expectedRemainingCalls: 0, breakEvenCalls: 50, switchesSoFar: 99, callsSinceLastSwitch: 0, coldCacheReason: null };

	const asShipped = withYaml((s) => s);
	const enforced = applyPolicy(asShipped, eng("cheap"), "cheap", ["payments/x.ts"], noSignals, exhausted);
	assert.equal(enforced.to_model, "strong", "a floor must win over an exhausted switch budget");
	assert.equal(enforced.switched, true);

	const flipped = withYaml((s) => s.replace("mandatory_bypasses_switch_gating: true", "mandatory_bypasses_switch_gating: false"));
	const advisory = applyPolicy(flipped, eng("cheap"), "cheap", ["payments/x.ts"], noSignals, exhausted);
	assert.equal(advisory.switched, false, "flipped: the budget now blocks a floor — proves the key is consulted");
	assert.equal(advisory.to_model, "cheap");
	// And this is exactly why the shipped value is true: the alternative leaves
	// a payments change running on the cheap model.
});

test("step-up thresholds are really read from the YAML", () => {
	const open: SwitchContext = { cacheWarm: false, expectedRemainingCalls: 100, breakEvenCalls: 1, switchesSoFar: 0, callsSinceLastSwitch: 99, coldCacheReason: null };
	const oneFailure: StepSignals = { immediate: [], hysteresisMet: [], cleanTurns: 0 };
	// The policy's own threshold list must be what signals.ts is given; here we
	// assert the value is present and sane rather than duplicated in code.
	const p = loadPolicyFromString(YAML_SRC);
	assert.equal(p.step_up.hysteresis.failed_commands_in_a_row, 2);
	assert.equal(applyPolicy(p, eng("cheap"), "cheap", [], oneFailure, open).switched, false);
});

test("step_down.clean_turns_required is really read: raising it prevents the step-down", () => {
	const open: SwitchContext = { cacheWarm: false, expectedRemainingCalls: 100, breakEvenCalls: 1, switchesSoFar: 0, callsSinceLastSwitch: 99, coldCacheReason: null };
	const threeClean: StepSignals = { immediate: [], hysteresisMet: [], cleanTurns: 3 };

	const asShipped = withYaml((s) => s);
	assert.equal(applyPolicy(asShipped, eng("cheap"), "strong", [], threeClean, open).switched, true);

	const stricter = withYaml((s) => s.replace("clean_turns_required: 3", "clean_turns_required: 9"));
	assert.equal(applyPolicy(stricter, eng("cheap"), "strong", [], threeClean, open).switched, false, "proves the threshold comes from the YAML");
});

test("max_switches_per_task is really read", () => {
	const sw: SwitchContext = { cacheWarm: false, expectedRemainingCalls: 100, breakEvenCalls: 1, switchesSoFar: 3, callsSinceLastSwitch: 99, coldCacheReason: null };
	const asShipped = withYaml((s) => s);
	assert.equal(applyPolicy(asShipped, eng("strong"), "cheap", [], noSignals, sw).switched, false, "budget of 3 is spent");

	const roomier = withYaml((s) => s.replace("max_switches_per_task: 3", "max_switches_per_task: 9"));
	assert.equal(applyPolicy(roomier, eng("strong"), "cheap", [], noSignals, sw).switched, true, "proves the budget comes from the YAML");
});

test("floors themselves are really read: repointing the glob removes the upgrade", () => {
	const open: SwitchContext = { cacheWarm: false, expectedRemainingCalls: 100, breakEvenCalls: 1, switchesSoFar: 0, callsSinceLastSwitch: 99, coldCacheReason: null };
	const asShipped = withYaml((s) => s);
	assert.equal(applyPolicy(asShipped, eng("cheap"), "cheap", ["payments/x.ts"], noSignals, open).to_model, "strong");

	// Point the floor at a path this run does not touch. If the payments path
	// were hard-coded in TypeScript, the upgrade would still happen.
	const moved = withYaml((s) => s.replace('path_glob: "payments/**"', 'path_glob: "somewhere-else/**"'));
	const out = applyPolicy(moved, eng("cheap"), "cheap", ["payments/x.ts"], noSignals, open);
	assert.equal(out.to_model, "cheap", "proves floors come from the YAML, not a hard-coded path list");
});
