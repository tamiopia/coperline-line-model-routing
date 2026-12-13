import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyPolicy, fallbackModel, floorTierFor, globToRegExp, loadPolicyFromString, type EngineSuggestion, type Policy, type StepSignals, type SwitchContext } from "../src/policy.ts";

function realPolicy(): Policy {
	return loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
}

/**
 * A complete, valid minimal policy. Every required section is present, because
 * the loader deliberately refuses to invent rules that are not in the YAML
 * (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)). Tests override one piece at a time to isolate one rule.
 */
function minimalSrc(opts: { modelTier?: string; floorTier?: string | null; engineActive?: string } = {}): string {
	const modelTier = opts.modelTier ?? "cheap";
	const engineActive = opts.engineActive ?? "rules";
	const floorLines = opts.floorTier === null || opts.floorTier === undefined ? ["floors:"] : ["floors:", '  - path_glob: "p/**"', `    min_tier: ${opts.floorTier}`, '    reason: "test"'];
	return [
		'policy_version: "1"',
		"tiers:",
		"  - cheap",
		"  - strong",
		"models:",
		"  - name: x",
		`    tier: ${modelTier}`,
		'    id: "a/b"',
		"    input_usd_per_mtok: 1",
		"    output_usd_per_mtok: 1",
		"  - name: y",
		"    tier: strong",
		'    id: "a/c"',
		"    input_usd_per_mtok: 9",
		"    output_usd_per_mtok: 9",
		...floorLines,
		"floors_enforcement:",
		"  mandatory_bypasses_switch_gating: true",
		"step_up:",
		"  immediate:",
		"    - invalid_tool_call",
		"  hysteresis:",
		"    failed_commands_in_a_row: 2",
		"  max_tiers_per_step: 1",
		"step_down:",
		"  clean_turns_required: 3",
		"  max_tiers_per_step: 1",
		"  never_below_floor: true",
		"switching:",
		"  max_switches_per_task: 3",
		"  min_calls_between_switches: 2",
		"  block_when_warm_and_below_breakeven: true",
		"  breakeven_applies_to: downgrades_only",
		"limits:",
		"  cost_ceiling_usd_per_task: 0.5",
		"  latency_target_ms_per_call: 20000",
		"effort:",
		"  mode: never_change",
		"provider_errors:",
		"  max_retries: 2",
		"  max_retry_window_s: 180",
		"  on_persistent_failure:",
		"    floored_path: stop_task",
		"    non_floored_path: temporary_downgrade",
		"context_guard:",
		"  enabled: true",
		"  tool_result_limit_tokens: 2000",
		"  wait_for_window: true",
		"recovery:",
		"  enabled: true",
		"  max_retries_per_task: 2",
		"engines:",
		`  active: ${engineActive}`,
		"  available:",
		"    - rules",
	].join("\n");
}

const noSignals: StepSignals = { immediate: [], hysteresisMet: [], cleanTurns: 0 };
/** Switch context that blocks nothing, so each test isolates one rule. */
const openSwitch: SwitchContext = { cacheWarm: false, expectedRemainingCalls: 100, breakEvenCalls: 1, switchesSoFar: 0, callsSinceLastSwitch: 99, coldCacheReason: null };
const eng = (model: string): EngineSuggestion => ({ model, effort: null, confidence: 0.5, reason: "test" });

test("loads and validates the real policy file", () => {
	const p = realPolicy();
	assert.equal(p.policy_version, "0.26.1");
	assert.deepEqual(p.tiers, ["cheap", "strong"], "two tiers only: confirmed enough, Groq pool");
	assert.equal(p.models.length, 2, "disabled models are not routing targets");
	assert.equal(p.disabled_models.length, 1);
	assert.equal(p.disabled_models[0].name, "groq-mid");
	assert.match(p.disabled_models[0].disabled_reason ?? "", /two-tier/);
	assert.equal(p.effort.mode, "never_change");
});

test("rejects a model whose tier is not declared", () => {
	assert.throws(() => loadPolicyFromString(minimalSrc({ modelTier: "nope" })), /tier "nope" which is not in tiers/);
});

test("rejects a floor naming an unknown tier (a silent floor is the worst bug)", () => {
	assert.throws(() => loadPolicyFromString(minimalSrc({ floorTier: "titanium" })), /min_tier "titanium" is not a known tier/);
});

test("rejects an active engine that is not available", () => {
	assert.throws(() => loadPolicyFromString(minimalSrc({ engineActive: "psychic" })), /engines.active "psychic" is not in engines.available/);
});

test("a policy with no floors is allowed, and then nothing is floored", () => {
	const p = loadPolicyFromString(minimalSrc({ floorTier: null }));
	assert.deepEqual(p.floors, []);
	assert.equal(floorTierFor(p, ["payments/anything.ts"]).tier, null);
});

test("required sections are not invented when absent (policy.yaml is the only source of rules)", () => {
	// Drop the whole step_up block. The loader must refuse rather than default
	// thresholds that no reviewer could find in the YAML.
	const kept: string[] = [];
	let skipping = false;
	for (const line of minimalSrc().split(/\n/)) {
		if (line === "step_up:") {
			skipping = true;
			continue;
		}
		if (skipping) {
			if (line.startsWith(" ")) continue;
			skipping = false;
		}
		kept.push(line);
	}
	const withoutStepUp = kept.join("\n");
	assert.ok(!withoutStepUp.includes("step_up"), "fixture really has no step_up section");
	assert.throws(() => loadPolicyFromString(withoutStepUp), /missing step_up/);
});

test("glob: ** spans separators, * does not", () => {
	assert.ok(globToRegExp("payments/**").test("payments/ledger/post.ts"));
	assert.ok(globToRegExp("payments/**").test("payments/a.ts"));
	assert.ok(!globToRegExp("payments/**").test("src/payments/a.ts"));
	assert.ok(globToRegExp("*.ts").test("a.ts"));
	assert.ok(!globToRegExp("*.ts").test("a/b.ts"));
});

test("floors: highest matching floor wins, and backslashes are normalised", () => {
	const p = realPolicy();
	assert.equal(floorTierFor(p, ["docs/readme.md"]).tier, null);
	assert.equal(floorTierFor(p, ["payments/ledger.ts"]).tier, "strong");
	assert.equal(floorTierFor(p, ["auth/session.ts"]).tier, "strong");
	assert.equal(floorTierFor(p, ["payments\\win\\path.ts"]).tier, "strong");
});

// The headline rule: floors applied after the engine; engine or task text cannot go below a floor (rule 7).
test("floor overrides the engine even when the engine says cheap", () => {
	const p = realPolicy();
	const d = applyPolicy(p, eng("cheap"), null, ["payments/ledger.ts"], noSignals, openSwitch);
	assert.equal(d.to_model, "strong");
	assert.match(d.rule_fired, /^floor:payments/);
	assert.equal(d.mandatory, true);
});

test("floor cannot be undercut by a step-down", () => {
	const p = realPolicy();
	const d = applyPolicy(p, eng("cheap"), "strong", ["auth/login.ts"], { immediate: [], hysteresisMet: [], cleanTurns: 10 }, openSwitch);
	assert.equal(d.to_model, "strong");
	assert.equal(d.switched, false);
});

test("a floor-driven upgrade is mandatory and ignores the switch budget", () => {
	const p = realPolicy();
	const exhausted: SwitchContext = { ...openSwitch, switchesSoFar: 99, callsSinceLastSwitch: 0, cacheWarm: true, expectedRemainingCalls: 0, breakEvenCalls: 50 };
	const d = applyPolicy(p, eng("cheap"), "cheap", ["payments/x.ts"], noSignals, exhausted);
	assert.equal(d.to_model, "strong");
	assert.equal(d.switched, true);
	assert.equal(d.mandatory, true);
	assert.equal(d.blocked_by, null);
});

test("step-up fires on an immediate signal, one tier", () => {
	const p = realPolicy();
	const d = applyPolicy(p, eng("cheap"), "cheap", [], { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 }, openSwitch);
	assert.equal(d.to_model, "strong", "one tier up from cheap is strong on the current two-tier ladder");
	assert.equal(d.switched, true);
	assert.match(d.rule_fired, /step_up:invalid_tool_call/);
});

test("step-up stops at the top tier", () => {
	const p = realPolicy();
	const d = applyPolicy(p, eng("cheap"), "strong", [], { immediate: [], hysteresisMet: ["failed_commands_in_a_row"], cleanTurns: 0 }, openSwitch);
	assert.equal(d.to_model, "strong");
	assert.equal(d.switched, false, "already at the top, so nothing to do");
});

test("step-down needs the full clean-turn count and moves one tier", () => {
	const p = realPolicy();
	const twoClean = applyPolicy(p, eng("cheap"), "strong", [], { immediate: [], hysteresisMet: [], cleanTurns: 2 }, openSwitch);
	assert.equal(twoClean.to_model, "strong", "2 clean turns is below the threshold of 3");
	assert.equal(twoClean.switched, false);

	const threeClean = applyPolicy(p, eng("cheap"), "strong", [], { immediate: [], hysteresisMet: [], cleanTurns: 3 }, openSwitch);
	assert.equal(threeClean.to_model, "cheap", "one tier down from strong is cheap on a two-tier ladder");
	assert.equal(threeClean.switched, true);
	assert.match(threeClean.rule_fired, /step_down:clean_turns=3/);
});

test("step-up wins over step-down when both could apply", () => {
	const p = realPolicy();
	const d = applyPolicy(p, eng("cheap"), "cheap", [], { immediate: ["broken_output_format"], hysteresisMet: [], cleanTurns: 10 }, openSwitch);
	assert.equal(d.to_model, "strong");
});

test("with no signals the engine may escalate but not cheapen", () => {
	const p = realPolicy();
	const up = applyPolicy(p, eng("strong"), "cheap", [], noSignals, openSwitch);
	assert.equal(up.to_model, "strong", "engine escalation is allowed");

	const down = applyPolicy(p, eng("cheap"), "strong", [], noSignals, openSwitch);
	assert.equal(down.to_model, "strong", "cheapening requires earned clean turns");
	assert.match(down.rule_fired, /^hold:strong/);
});

test("switch budget blocks a non-mandatory switch and names the rule", () => {
	const p = realPolicy();
	const sw: SwitchContext = { ...openSwitch, switchesSoFar: 3 };
	const d = applyPolicy(p, eng("strong"), "cheap", [], noSignals, sw);
	assert.equal(d.switched, false);
	assert.equal(d.to_model, "cheap");
	assert.equal(d.wanted_model, "strong");
	assert.match(d.blocked_by!, /switch_budget_exhausted:3\/3/);
});

test("min calls between switches blocks a switch", () => {
	const p = realPolicy();
	const sw: SwitchContext = { ...openSwitch, callsSinceLastSwitch: 1 };
	const d = applyPolicy(p, eng("strong"), "cheap", [], noSignals, sw);
	assert.equal(d.switched, false);
	assert.match(d.blocked_by!, /min_calls_between_switches:1<2/);
});

// The break-even rule exists to stop a MONEY-SAVING switch that cannot repay
// the cache re-warm, so it is tested with a downgrade (strong -> cheap). Using
// an upgrade here would be the wrong premise: see the test below.
test("warm cache below break-even blocks a downgrade", () => {
	const p = realPolicy();
	const sw: SwitchContext = { ...openSwitch, cacheWarm: true, expectedRemainingCalls: 2, breakEvenCalls: 9 };
	const d = applyPolicy(p, eng("cheap"), "strong", [], { immediate: [], hysteresisMet: [], cleanTurns: 3 }, sw);
	assert.equal(d.switched, false);
	assert.match(d.blocked_by!, /warm_cache_below_breakeven:remaining=2<breakeven=9/);
});

test("warm cache above break-even allows the downgrade", () => {
	const p = realPolicy();
	const sw: SwitchContext = { ...openSwitch, cacheWarm: true, expectedRemainingCalls: 40, breakEvenCalls: 9 };
	const d = applyPolicy(p, eng("cheap"), "strong", [], { immediate: [], hysteresisMet: [], cleanTurns: 3 }, sw);
	assert.equal(d.switched, true);
});

// Regression guard for a real bug found while wiring the router: the
// break-even gate was blocking step-ups. A dearer model NEVER breaks even on
// cost, so pricing an upgrade as if it had to repay itself disabled step-up
// entirely. Cost is still priced and traced for upgrades; it is not a veto.
test("break-even never blocks an upgrade, which is justified by signals not cost", () => {
	const p = realPolicy();
	const hopeless: SwitchContext = { ...openSwitch, cacheWarm: true, expectedRemainingCalls: 1, breakEvenCalls: Number.MAX_SAFE_INTEGER };
	const d = applyPolicy(p, eng("strong"), "cheap", [], { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 }, hopeless);
	assert.equal(d.switched, true, "a step-up must not be vetoed on cost grounds");
	assert.equal(d.blocked_by, null);
});

test("a cold cache reason is recorded on the decision", () => {
	const p = realPolicy();
	const sw: SwitchContext = { ...openSwitch, coldCacheReason: "idle_exceeds_ttl" };
	const d = applyPolicy(p, eng("strong"), "cheap", [], noSignals, sw);
	assert.equal(d.switched, true);
	assert.match(d.rule_fired, /cold_cache:idle_exceeds_ttl/);
});

test("effort is never set by the policy", () => {
	const p = realPolicy();
	for (const signals of [noSignals, { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 }]) {
		const d = applyPolicy(p, eng("strong"), "cheap", [], signals as StepSignals, openSwitch);
		assert.equal(d.effort, null);
	}
});

test("provider-error fallback never downgrades", () => {
	const p = realPolicy();
	assert.equal(fallbackModel(p, "cheap")!.name, "strong");
	assert.equal(fallbackModel(p, "strong"), null, "nothing at or above strong remains -- see KNOWN_GAPS G23");
});

// --- limits: cost ceiling (enforced) and latency target (reported only) ---

test("the cost ceiling and latency target are declared in policy.yaml", () => {
	const p = realPolicy();
	assert.equal(typeof p.limits.cost_ceiling_usd_per_task, "number");
	assert.ok(p.limits.cost_ceiling_usd_per_task > 0);
	assert.equal(p.limits.cost_ceiling_basis, "stand-in-estimate");
	assert.equal(typeof p.limits.latency_target_ms_per_call, "number");
	assert.equal(p.limits.latency_target_enforced, true, "0.26.0: enforced after repeated slow calls (FIX 3)");
	assert.equal(p.limits.latency_enforced_after_over_target_calls, 3);
});

test("a missing limits block is refused rather than defaulted", () => {
	const kept: string[] = [];
	let skipping = false;
	for (const line of minimalSrc().split(/\n/)) {
		if (line === "limits:") { skipping = true; continue; }
		if (skipping) { if (line.startsWith(" ")) continue; skipping = false; }
		kept.push(line);
	}
	assert.throws(() => loadPolicyFromString(kept.join("\n")), /missing limits/);
});

test("the cost ceiling blocks a non-mandatory UPGRADE once estimated spend reaches it", () => {
	const p = realPolicy();
	const ceiling = p.limits.cost_ceiling_usd_per_task;
	const overBudget: SwitchContext = { ...openSwitch, estimatedSpendUsd: ceiling };
	const d = applyPolicy(p, eng("strong"), "cheap", [], { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 }, overBudget);
	assert.equal(d.switched, false);
	assert.equal(d.wanted_model, "strong");
	assert.match(d.blocked_by!, /cost_ceiling_exceeded/);
});

test("under the ceiling the same upgrade proceeds", () => {
	const p = realPolicy();
	const underBudget: SwitchContext = { ...openSwitch, estimatedSpendUsd: p.limits.cost_ceiling_usd_per_task / 2 };
	const d = applyPolicy(p, eng("strong"), "cheap", [], { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 }, underBudget);
	assert.equal(d.switched, true);
});

// Blocking a downgrade when the budget is tight would be backwards: a
// downgrade is how spending slows.
test("the ceiling never blocks a DOWNGRADE", () => {
	const p = realPolicy();
	const overBudget: SwitchContext = { ...openSwitch, estimatedSpendUsd: p.limits.cost_ceiling_usd_per_task * 10 };
	const d = applyPolicy(p, eng("cheap"), "strong", [], { immediate: [], hysteresisMet: [], cleanTurns: 3 }, overBudget);
	assert.equal(d.switched, true, "stepping down must stay available when over budget");
});

// A payments change does not get cheaper because the budget ran out.
test("a floor still beats the cost ceiling, and the trace says so", () => {
	const p = realPolicy();
	const overBudget: SwitchContext = { ...openSwitch, estimatedSpendUsd: p.limits.cost_ceiling_usd_per_task * 10 };
	const d = applyPolicy(p, eng("cheap"), "cheap", ["payments/ledger.ts"], noSignals, overBudget);
	assert.equal(d.to_model, "strong");
	assert.equal(d.switched, true);
	assert.equal(d.mandatory, true);
	assert.equal(d.blocked_by, null);
	assert.match(d.rule_fired, /floor:/);
});

test("the ceiling value comes from the YAML, not from code", () => {
	const tiny = loadPolicyFromString(YAML_FOR_TINY_CEILING());
	const sw: SwitchContext = { ...openSwitch, estimatedSpendUsd: 0.0001 };
	const d = applyPolicy(tiny, eng("y"), "x", [], { immediate: ["invalid_tool_call"], hysteresisMet: [], cleanTurns: 0 }, sw);
	assert.equal(d.switched, false, "a 0.00001 ceiling must bite where 0.50 would not");
	assert.match(d.blocked_by!, /ceiling=0.00001/);
});

function YAML_FOR_TINY_CEILING(): string {
	return minimalSrc().replace("cost_ceiling_usd_per_task: 0.5", "cost_ceiling_usd_per_task: 0.00001");
}

// --- G23: what to do when a model keeps failing ---

import { providerFailurePlan } from "../src/policy.ts";

const failState = (over: Partial<{ consecutiveErrors: number; elapsedInWindowS: number; retryAfterS: number | null }> = {}) => ({
	consecutiveErrors: 1,
	elapsedInWindowS: 0,
	retryAfterS: null,
	...over,
});

test("G23 rules are declared in policy.yaml", () => {
	const p = realPolicy();
	assert.equal(p.provider_errors.max_retry_window_s, 180);
	assert.equal(p.provider_errors.on_persistent_failure.floored_path, "stop_task");
	assert.equal(p.provider_errors.on_persistent_failure.non_floored_path, "temporary_downgrade");
	assert.equal(p.provider_errors.temporary_downgrade.counts_as_switch, false);
	assert.equal(p.provider_errors.temporary_downgrade.restore_when_available, true);
});

test("an unknown on_persistent_failure action is refused", () => {
	const bad = minimalSrc().replace("floored_path: stop_task", "floored_path: shrug");
	assert.throws(() => loadPolicyFromString(bad), /must be stop_task or temporary_downgrade/);
});

test("inside both budgets, retry the same model", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "strong", [], failState({ consecutiveErrors: 1, elapsedInWindowS: 5 }));
	assert.equal(plan.action, "retry");
	assert.equal(plan.target, null);
	assert.equal(plan.providerForced, true);
	assert.ok(plan.waitS > 0);
});

test("Retry-After from the provider wins over our backoff curve", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "strong", [], failState({ consecutiveErrors: 2, elapsedInWindowS: 5, retryAfterS: 1 }));
	assert.equal(plan.action, "retry");
	assert.equal(plan.waitS, 1, "the provider said 1s, so wait 1s");
});

test("the retry wait never overshoots the remaining window", () => {
	const p = realPolicy();
	const windowS = p.provider_errors.max_retry_window_s;
	const plan = providerFailurePlan(p, "strong", [], failState({ consecutiveErrors: 1, elapsedInWindowS: windowS - 1, retryAfterS: 120 }));
	assert.ok(plan.waitS <= 1, `waited ${plan.waitS}s with 1s of window left`);
});

test("cheap failing falls back to strong, same tier or higher", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "cheap", [], failState({ consecutiveErrors: 9, elapsedInWindowS: 999 }));
	assert.equal(plan.action, "fallback_same_or_higher");
	assert.equal(plan.target!.name, "strong");
	assert.equal(plan.providerForced, true);
});

// The headline G23 case: nothing exists at or above strong.
test("strong failing on a FLOORED path stops the task rather than downgrading", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "strong", ["payments/ledger.ts"], failState({ consecutiveErrors: 9, elapsedInWindowS: 999 }));
	assert.equal(plan.action, "stop_task");
	assert.equal(plan.target, null);
	assert.match(plan.reason, /payments/);
	assert.match(plan.reason, /refusing to downgrade below a floor/);
});

test("strong failing on a non-floored path downgrades temporarily", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "strong", ["web/button.tsx"], failState({ consecutiveErrors: 9, elapsedInWindowS: 999 }));
	assert.equal(plan.action, "temporary_downgrade");
	assert.equal(plan.target!.name, "cheap");
	assert.equal(plan.providerForced, true, "an outage forced this; it is not a routing choice");
});

test("an auth path is floored too, so it also stops", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "strong", ["auth/session.ts"], failState({ consecutiveErrors: 9, elapsedInWindowS: 999 }));
	assert.equal(plan.action, "stop_task");
});

test("the cheapest model failing can still go up, so it is not a stop", () => {
	const p = realPolicy();
	const plan = providerFailurePlan(p, "cheap", ["web/x.ts"], failState({ consecutiveErrors: 9, elapsedInWindowS: 999 }));
	assert.equal(plan.action, "fallback_same_or_higher", "cheap can always escalate to strong");
	assert.equal(plan.target!.name, "strong");
});

test("the retry window comes from the YAML, not from code", () => {
	const shortWindow = loadPolicyFromString(minimalSrc().replace("max_retry_window_s: 180", "max_retry_window_s: 5"));
	const plan = providerFailurePlan(shortWindow, "y", ["web/x.ts"], failState({ consecutiveErrors: 1, elapsedInWindowS: 6 }));
	assert.notEqual(plan.action, "retry", "6s elapsed is past a 5s window");
});
