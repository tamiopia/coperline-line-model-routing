import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPolicyFromString, type Policy } from "../src/policy.ts";
import { RulesEngine } from "../src/engines/rules.ts";
import { Router } from "../src/router.ts";
import { TraceWriter } from "../src/trace.ts";

function build(startModel = "cheap") {
	const policy: Policy = loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
	let ms = 1_000_000;
	const trace = new TraceWriter({ file: null, policyVersion: policy.policy_version, stdoutMarker: null, now: () => new Date(ms).toISOString() });
	const router = new Router({ policy, engine: new RulesEngine(policy), trace, startModel, nowMs: () => ms });
	return { policy, trace, router, advanceMs: (n: number) => { ms += n; } };
}

function slowCall(router: Router, advanceMs: (n: number) => void) {
	router.noteCallStarted(1000);
	advanceMs(25_000); // 25s > 20s target
	router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 1000, output: 100, costUsdFromProvider: null, model: "cheap" });
}

function fastCall(router: Router, advanceMs: (n: number) => void) {
	router.noteCallStarted(1000);
	advanceMs(1_000); // 1s < 20s target
	router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 1000, output: 100, costUsdFromProvider: null, model: "cheap" });
}

test("three slow calls trigger a latency step-up and it is traced", () => {
	const { router, trace, advanceMs } = build();
	router.setTaskText("some refactor");
	slowCall(router, advanceMs);
	slowCall(router, advanceMs);
	slowCall(router, advanceMs);
	assert.equal(router.callsOverLatencyTarget(), 3);
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.match(out.decision.rule_fired, /latency_over_target/);
	assert.equal(out.decision.to_model, "strong");
	const rec = trace.all().at(-1)!;
	assert.equal(rec.engine_input.calls_over_latency_target, 3);
	// The latency is carried on the usage record (FIX 1).
	const usageIdx = trace.all().findIndex((r) => r.level === "usage");
	assert.ok(usageIdx >= 0 || router.stats().usage[0].latencyMs === 25_000);
	assert.equal(router.stats().usage[0].latencyMs, 25_000);
});

test("one slow call alone does not trigger enforcement", () => {
	const { router, advanceMs } = build();
	router.setTaskText("some refactor");
	slowCall(router, advanceMs);
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.ok(!out.decision.rule_fired.includes("latency_over_target"));
});

test("fast calls never trigger enforcement", () => {
	const { router, advanceMs } = build();
	router.setTaskText("some refactor");
	fastCall(router, advanceMs);
	fastCall(router, advanceMs);
	fastCall(router, advanceMs);
	fastCall(router, advanceMs);
	assert.equal(router.callsOverLatencyTarget(), 0);
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.ok(!out.decision.rule_fired.includes("latency_over_target"));
});

test("latency on the top tier logs latency_over_target_no_higher_tier and does not switch", () => {
	const { router, trace, advanceMs } = build("strong");
	router.setTaskText("some refactor");
	// Start on strong: there is no higher tier to step to.
	for (let i = 0; i < 3; i++) {
		router.noteCallStarted(1000);
		advanceMs(25_000);
		router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 1000, output: 100, costUsdFromProvider: null, model: "strong" });
	}
	assert.equal(router.callsOverLatencyTarget(), 3);
	router.noteCallStarted(1000);
	const out = router.decideForNextCall()!;
	assert.equal(out.decision.rule_fired, "step_up:latency_over_target_no_higher_tier");
	assert.equal(out.decision.to_model, "strong");
	assert.equal(out.decision.switched, false);
	const rec = trace.all().at(-1)!;
	assert.equal(rec.engine_input.calls_over_latency_target, 3);
});

test("median and p90 latency come from measured calls", () => {
	const { router, advanceMs } = build();
	router.setTaskText("some refactor");
	// latencies: 1000, 2000, 3000, 4000 ms
	for (const ms of [1000, 2000, 3000, 4000]) {
		router.noteCallStarted(1000);
		advanceMs(ms);
		router.recordUsage({ cacheRead: 0, cacheWrite: 0, uncachedInput: 1000, output: 100, costUsdFromProvider: null, model: "cheap" });
	}
	assert.equal(router.medianLatencyMs(), 2500);
	// p90 of [1000,2000,3000,4000]: pos 2.7 -> 3000*0.3 + 4000*0.7 = 3700
	assert.ok(Math.abs((router.p90LatencyMs() ?? -1) - 3700) < 1e-6, `p90=${router.p90LatencyMs()}`);
});
