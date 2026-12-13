import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPolicyFromString, type Policy } from "../src/policy.ts";
import { RulesEngine } from "../src/engines/rules.ts";
import { Router } from "../src/router.ts";
import { TraceWriter } from "../src/trace.ts";
import { receipt, routeExplanation } from "../src/commands.ts";

function realPolicy(): Policy {
	return loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
}

function build(startModel: string | null = "cheap", startMs = 1_000_000) {
	const policy = realPolicy();
	let ms = startMs;
	const trace = new TraceWriter({ file: null, policyVersion: policy.policy_version, stdoutMarker: null, now: () => new Date(ms).toISOString() });
	const router = new Router({ policy, engine: new RulesEngine(policy), trace, startModel, nowMs: () => ms });
	return { policy, trace, router, advance: (s: number) => { ms += s * 1000; } };
}

test("a decision is traced with engine output, rule and estimate", () => {
	const { router, trace } = build();
	router.setTaskText("fix a typo");
	router.noteCallStarted(5000);
	const out = router.decideForNextCall();
	assert.ok(out);
	const r = trace.all().at(-1)!;
	assert.equal(r.engine, "rules");
	assert.ok(r.engine_output);
	assert.ok(r.estimate, "every decision is priced before it happens");
	assert.ok(r.rule_fired);
	assert.equal(r.level, "call");
});

test("effort is never set, on any decision", () => {
	const { router, trace } = build();
	router.setTaskText("payment race condition");
	router.noteCallStarted(1000);
	router.decideForNextCall();
	for (const r of trace.all()) {
		// The APPLIED effort is always null: the policy never changes it.
		assert.equal(r.decision?.effort ?? null, null);
		// The engine's suggestion carries a fixed value, so the interface is
		// complete without the policy ever acting on it.
		if (r.engine_output) assert.equal(r.engine_output.effort, "default");
	}
});

test("a floored path forces strong even from a cheap-sounding ticket", () => {
	const { router } = build("cheap");
	router.setTaskText("tiny typo fix");
	router.notePath("payments/ledger.ts");
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.equal(out.decision.to_model, "strong");
	assert.equal(out.decision.mandatory, true);
	assert.equal(router.currentModel, "strong");
});

test("switch budget is enforced across decisions", () => {
	const { router, advance } = build("cheap");
	router.setTaskText("security migration");
	// Each decision needs a fresh call and enough spacing to clear the
	// min-calls rule, so only the budget can bite.
	let switches = 0;
	for (let i = 0; i < 6; i++) {
		router.noteCallStarted(1000);
		router.noteCallStarted(1000);
		router.noteCallStarted(1000);
		advance(1);
		const out = router.decideForNextCall()!;
		if (out.decision.switched) switches++;
		// Alternate the ticket so the engine keeps changing its mind.
		router.setTaskText(i % 2 === 0 ? "fix a typo" : "security migration");
	}
	assert.ok(switches <= router.policy.switching.max_switches_per_task, `made ${switches} switches, budget is ${router.policy.switching.max_switches_per_task}`);
});

test("min calls between switches blocks a rapid second switch and traces why", () => {
	const { router, trace } = build("cheap");
	router.setTaskText("security migration");
	router.noteCallStarted(1000);
	const first = router.decideForNextCall()!;
	assert.equal(first.decision.switched, true, "cheap -> strong on a security ticket");

	// Immediately want to go back down, with no calls in between.
	router.setTaskText("fix a typo");
	router.noteCallStarted(1000);
	const second = router.decideForNextCall()!;
	assert.equal(second.decision.switched, false);
	const r = trace.all().at(-1)!;
	assert.ok(r.decision?.blocked_by ?? r.rule_fired?.includes("hold"), "either blocked or held, but not switched");
});

test("a cold cache from idle time is recorded on the estimate", () => {
	const { router, advance, trace } = build("strong");
	router.setTaskText("fix a typo");
	router.noteCallStarted(50_000);
	advance(400); // past the 300s TTL
	router.decideForNextCall();
	const r = trace.all().at(-1)!;
	assert.equal(r.estimate?.cache_warm, false);
	assert.equal(r.estimate?.cold_cache_reason, "idle_exceeds_ttl");
});

test("compaction marks the cache cold even with no idle time", () => {
	const { router, trace } = build("strong");
	router.setTaskText("fix a typo");
	router.noteCallStarted(50_000);
	router.noteCompaction();
	router.decideForNextCall();
	assert.equal(trace.all().at(-1)!.estimate?.cold_cache_reason, "after_compaction");
});

test("signals drive a step-up through the full path", () => {
	const { router } = build("cheap");
	router.setTaskText("some refactor");
	router.signalsView.recordCommand(false);
	router.signalsView.recordCommand(false);
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.equal(out.decision.to_model, "strong");
	assert.match(out.decision.rule_fired, /step_up/);
});

test("step-up evidence is consumed, so it cannot ratchet twice", () => {
	const { router, advance } = build("cheap");
	router.setTaskText("some refactor");
	router.signalsView.recordCommand(false);
	router.signalsView.recordCommand(false);
	router.noteCallStarted(1000);
	assert.equal(router.decideForNextCall()!.decision.to_model, "strong");

	// Without new failures, the next decision must not step up again.
	router.noteCallStarted(1000);
	router.noteCallStarted(1000);
	advance(1);
	const second = router.decideForNextCall()!;
	assert.equal(second.decision.to_model, "strong");
	assert.equal(second.decision.switched, false);
});

// Regression guard for the bug the first end-to-end run exposed (E7): the
// router was never told its starting model, so the first decision saw
// current=null, recorded switched:false, and index.ts therefore never called
// setModel. The trace claimed "strong" while every call stayed on cheap.
test("a seeded starting model makes the first escalation a real switch", () => {
	const { router } = build(null);
	router.setCurrentModel("cheap"); // what session_start does from ctx.model
	router.setTaskText("harden auth handling");
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.equal(out.decision.from_model, "cheap");
	assert.equal(out.decision.to_model, "strong");
	assert.equal(out.decision.switched, true, "must be a switch, or setModel is never called");
});

test("without a seeded model the first decision does not claim a switch it did not make", () => {
	const { router } = build(null);
	router.setTaskText("harden auth handling");
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	// from_model null is honest: we did not know what we were on. The point of
	// seeding is that this case should not happen in a real session.
	assert.equal(out.decision.from_model, null);
	assert.equal(out.decision.switched, false);
});

test("`/route off` pins a model and stops deciding", () => {
	const { router, trace } = build("cheap");
	router.pin("strong");
	assert.equal(router.isPinned, true);
	router.noteCallStarted(1000);
	assert.equal(router.decideForNextCall(), null, "no decision while pinned");
	const r = trace.all().at(-1)!;
	assert.equal(r.level, "routing_off");
	assert.match(r.rule_fired!, /pinned:strong/);
	assert.equal(r.decision?.switched, false);
});

test("pinning an unknown model fails loudly", () => {
	const { router } = build();
	assert.throws(() => router.pin("ludicrous"), /unknown model/);
});

test("provider errors retry up to the policy limit, then fall back without spending switch budget", () => {
	const { router } = build("cheap");
	const err = { code: 429, limit_source: "upstream_provider_shared_pool", retry_after_s: 1 };
	assert.equal(router.recordProviderError(err).shouldFallback, false, "retry 1 of 2");
	assert.equal(router.recordProviderError(err).shouldFallback, false, "retry 2 of 2");
	const third = router.recordProviderError(err);
	assert.equal(third.shouldFallback, true, "past max_retries");
	assert.equal(third.retryCount, 3);

	const before = router.stats().switches;
	const fb = router.providerFallback()!;
	assert.equal(fb.name, "strong", "never downgrades");
	router.applyProviderFallback(fb);
	assert.equal(router.stats().switches, before, "a provider outage must not consume the switch budget");
	assert.equal(router.currentModel, "strong");
});

test("a provider error gets its own record carrying no decision", () => {
	const { router, trace } = build("cheap");
	router.recordProviderError({ code: 429, limit_source: "upstream_provider_shared_pool", retry_after_s: 1 });
	const r = trace.all().at(-1)!;
	assert.equal(r.level, "provider_error");
	assert.equal(r.provider_error?.code, 429);
	assert.equal(r.provider_error?.limit_source, "upstream_provider_shared_pool");
	assert.equal(r.retry_count, 1);
	assert.equal(r.decision, null, "a provider failure is not a routing decision");
	assert.equal(trace.switches().length, 0);
});

// Regression guard for the second bug the end-to-end runs exposed (E7).
// Provider errors used to be attached to the NEXT decision record. When that
// decision was a genuine switch, the filter that stops provider retries being
// miscounted excluded it — turning an overcount guard into an undercount.
test("a provider error does not hide a genuine switch from the switch count", () => {
	const { router, trace } = build("cheap");
	router.setTaskText("harden auth handling");
	router.recordProviderError({ code: 429, limit_source: "upstream_provider_shared_pool" });
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.equal(out.decision.switched, true, "cheap -> strong on an auth ticket");
	assert.equal(trace.switches().length, 1, "the switch must still be counted");
	// Both facts survive, on separate records.
	assert.equal(trace.all().filter((r) => r.provider_error !== null).length, 1);
	assert.equal(trace.all().find((r) => r.decision?.switched)!.provider_error, null);
});

test("/route explains decisions in plain words, including the estimate caveat", () => {
	const { router, trace } = build("cheap");
	router.setTaskText("harden auth handling");
	router.notePath("auth/session.ts");
	router.noteCallStarted(4000);
	router.decideForNextCall();
	const text = routeExplanation(trace.all());
	assert.match(text, /rules suggested/);
	assert.match(text, /Rule: /);
	assert.match(text, /estimates from stand-in prices, not money spent/);
	assert.match(text, /Cache was/);
});

test("/route with no decisions says so rather than printing an empty table", () => {
	assert.match(routeExplanation([]), /No routing decisions yet/);
});

test("receipt reports mix, switches and clearly-labelled estimates", () => {
	const { router, policy, trace } = build("cheap");
	router.setTaskText("security migration");
	router.noteCallStarted(10_000);
	router.decideForNextCall();
	router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 10_000, output: 500, costUsdFromProvider: 0, model: "strong" });
	router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 12_000, output: 400, costUsdFromProvider: 0, model: "strong" });

	const text = receipt({ policy, records: trace.all(), usage: router.stats().usage, counterfactualModel: "strong" });
	assert.match(text, /Model mix:/);
	assert.match(text, /strong: 2 call\(s\), 100%/);
	assert.match(text, /ESTIMATED cost of staying on "strong"/);
	assert.match(text, /not money spent/);
	assert.match(text, /Caching is model-specific on this pool/);
	assert.match(text, /\/route off/);
	assert.match(text, /KNOWN_GAPS G6/);
});

test("receipt handles a run with no calls without dividing by zero", () => {
	const { policy } = build();
	const text = receipt({ policy, records: [], usage: [], counterfactualModel: "strong" });
	assert.match(text, /no model calls recorded/);
	assert.match(text, /cache hit rate: n\/a/);
});

test("/route describes observer records plainly instead of printing an empty engine sentence", () => {
	const { router, trace } = build("cheap");
	// A model_select record: Pi reporting a change, with no engine behind it.
	trace.write({ call_index: 1, level: "model_select", engine: null, rule_fired: "source:set", decision: { from_model: "cheap", to_model: "strong", effort: null, switched: false } });
	const text = routeExplanation(trace.all());
	assert.match(text, /Pi reported the model changing cheap -> strong/);
	assert.match(text, /Observed, not decided here/);
	assert.ok(!text.includes("no engine made no suggestion"));
});

// Regression guard for the bug the G15 run exposed: Pi emits a zero-token
// usage record even for a call that failed upstream. Counting that as a
// success reset the consecutive-error tally on every 429, so retry_count never
// passed max_retries and the provider fallback never fired — the router would
// stay on a dead model indefinitely.
test("a zero-token usage record does not clear the provider-error tally", () => {
	const { router } = build("cheap");
	const err = { code: 429, limit_source: "upstream_provider_shared_pool" };
	const zeroUsage = { cacheRead: 0, cacheWrite: 0, uncachedInput: 0, output: 0, costUsdFromProvider: null, model: "cheap" };

	assert.equal(router.recordProviderError(err).retryCount, 1);
	router.recordUsage(zeroUsage); // the failed call's empty usage record
	assert.equal(router.recordProviderError(err).retryCount, 2, "tally must survive an empty usage record");
	router.recordUsage(zeroUsage);
	const third = router.recordProviderError(err);
	assert.equal(third.retryCount, 3);
	assert.equal(third.shouldFallback, true, "past max_retries of 2, so fall back");
});

test("a usage record with real tokens does clear the tally", () => {
	const { router } = build("cheap");
	const err = { code: 429, limit_source: "upstream_provider_shared_pool" };
	assert.equal(router.recordProviderError(err).retryCount, 1);
	router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 1200, output: 40, costUsdFromProvider: 0, model: "cheap" });
	assert.equal(router.recordProviderError(err).retryCount, 1, "a real success resets the tally");
});

// --- configs A and B: pinned, same logging, never decides ---

test("while pinned, repeated decisions never switch and never leave a decision to apply", () => {
	const { router, trace, advance } = build("cheap");
	router.pin("strong");
	router.setTaskText("security migration touching payments");
	router.notePath("payments/ledger.ts");

	for (let i = 0; i < 5; i++) {
		router.noteCallStarted(10_000);
		advance(1);
		// null is what index.ts checks before it would ever call setModel.
		assert.equal(router.decideForNextCall(), null, `decision ${i} must be null while pinned`);
	}

	assert.equal(trace.switches().length, 0, "a pinned run makes no switches");
	assert.equal(router.currentModel, "strong", "and never leaves the pinned model");
	// Even a floored path cannot move a pinned run: routing is off, so the
	// floor is not enforced either. That is the honest consequence of pinning
	// and is why A/B are controls rather than safe configurations.
	const offRecords = trace.all().filter((r) => r.level === "routing_off");
	assert.equal(offRecords.length, 5, "every decision point is still logged");
	assert.ok(offRecords.every((r) => r.decision?.switched === false));
});

test("a pinned run still logs, so A/B are instrumented like Best", () => {
	const { router, trace } = build("cheap");
	router.pin("cheap");
	router.noteCallStarted(5000);
	router.decideForNextCall();
	router.recordUsage({ cacheRead: 100, cacheWrite: 0, uncachedInput: 900, output: 50, costUsdFromProvider: 0, model: "cheap" });
	const levels = trace.all().map((r) => r.level);
	assert.ok(levels.includes("routing_off"), "the decision point is recorded");
	assert.ok(router.stats().usage.length === 1, "usage is still collected");
	assert.ok(trace.all().every((r) => r.policy_version === router.policy.policy_version), "every record carries the policy version");
});

// --- G23 wiring through the router ---

test("a persistent outage on a floored path stops the task and traces it", () => {
	const { router, trace } = build("strong");
	router.notePath("payments/ledger.ts");
	const err = { code: 429, limit_source: "upstream_provider_shared_pool" };
	for (let i = 0; i < 4; i++) router.recordProviderError(err);
	const plan = router.planForProviderFailure(null);
	assert.equal(plan.action, "stop_task");
	router.recordProviderUnavailable(plan);
	const rec = trace.all().at(-1)!;
	assert.equal(rec.level, "provider_unavailable");
	assert.equal(rec.task_outcome, "stopped_provider_unavailable");
	assert.match(String(rec.engine_input.reason), /refusing to downgrade below a floor/);
});

test("a persistent outage off a floored path downgrades without spending switch budget", () => {
	const { router, trace } = build("strong");
	router.notePath("web/button.tsx");
	const err = { code: 429, limit_source: "upstream_provider_shared_pool" };
	for (let i = 0; i < 4; i++) router.recordProviderError(err);
	const plan = router.planForProviderFailure(null);
	assert.equal(plan.action, "temporary_downgrade");

	const before = router.stats().switches;
	router.applyProviderForcedMove(plan.target!, plan);
	assert.equal(router.currentModel, "cheap");
	assert.equal(router.stats().switches, before, "an outage must not spend switch budget");
	assert.equal(router.isTemporarilyDowngraded, true);

	const rec = trace.all().at(-1)!;
	assert.equal(rec.level, "provider_forced_downgrade");
	assert.equal(rec.decision?.switched, false, "provider-forced, so not a switch");
	assert.equal(trace.switches().length, 0);
});

test("once the preferred model answers again, the router climbs back", () => {
	const { router, trace } = build("strong");
	router.notePath("web/button.tsx");
	for (let i = 0; i < 4; i++) router.recordProviderError({ code: 429 });
	const plan = router.planForProviderFailure(null);
	router.applyProviderForcedMove(plan.target!, plan);

	const restore = router.pendingRestoreTarget();
	assert.equal(restore!.name, "strong", "we remember what we were pushed off");
	router.applyRestore(restore!);
	assert.equal(router.currentModel, "strong");
	assert.equal(router.isTemporarilyDowngraded, false);
	assert.equal(trace.all().at(-1)!.level, "provider_forced_restore");
	assert.equal(trace.switches().length, 0, "neither leg counts as a routing switch");
});

test("there is nothing to restore when we were never downgraded", () => {
	const { router } = build("strong");
	assert.equal(router.pendingRestoreTarget(), null);
	assert.equal(router.isTemporarilyDowngraded, false);
});
