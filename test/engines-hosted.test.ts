/**
 * Engine 2 (hosted / Jev) unit tests. No network: fetch is injected.
 *
 * What must hold:
 *  - shadow mode: the rules suggestion is returned unchanged; Jev's pick is
 *    only recorded (and read once).
 *  - active mode: the pick from the last completed Jev call is used; before
 *    the first pick lands, and after any failure, rules covers.
 *  - failures (no key, HTTP error, malformed answer, throw) never escape
 *    suggest()/refreshNow(); they are recorded in the shadow info.
 *  - answers and picks are validated hard (the video pattern): a non-noul
 *    answer, or a probability outside 0..1, is a failure, not a guess.
 *  - effort is always "default" (policy.effort.mode = never_change).
 *  - sensitive beats multi-step (asymmetric cost of being wrong).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HostedEngine, parseJevAnswers, pickFromAnswers, type JevAnswers } from "../src/engines/hosted.ts";
import { loadPolicyFromString, type Policy } from "../src/policy.ts";
import { Signals } from "../src/signals.ts";
import type { EngineFeatures } from "../src/engines/types.ts";

function realPolicy(overrides: { enabled?: boolean; mode?: string } = {}): Policy {
	let src = readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8");
	if (overrides.enabled !== undefined) {
		// Target the HOSTED block only. policy.yaml now has another
		// `enabled: true` (context_guard) earlier in the file, so a bare
		// replace would flip the guard instead of the engine.
		const marker = "hosted:";
		const at = src.indexOf(marker);
		if (at < 0) throw new Error("policy.yaml: hosted block not found");
		const head = src.slice(0, at);
		const tail = src.slice(at).replace("enabled: true", `enabled: ${overrides.enabled}`);
		src = head + tail;
	}
	if (overrides.mode !== undefined) {
		src = src.replace("mode: shadow", `mode: ${overrides.mode}`);
	}
	return loadPolicyFromString(src);
}

const emptySignals = new Signals({ failed_commands_in_a_row: 2, failing_test_runs_in_a_row: 2, same_file_edits: 3, turns_without_progress: 4 }).summary();

function features(over: Partial<EngineFeatures> = {}): EngineFeatures {
	return { taskText: "fix a typo in a comment", touchedPaths: [], signals: emptySignals, callIndex: 1, currentModel: null, ...over };
}

function okFetch(answers: Partial<Record<"sensitive" | "multi_step", number>>) {
	return async () => ({
		ok: true,
		status: 200,
		json: async () => ({
			model: "typesafe/jev-1.14",
			answers: {
				sensitive: { type: "noul", noul: answers.sensitive ?? 0 },
				multi_step: { type: "noul", noul: answers.multi_step ?? 0 },
			},
			usage: { input_tokens: 120, output_tokens: 0, cost: 0.000005 },
		}),
	});
}

test("parseJevAnswers accepts a well-formed response", () => {
	const a = parseJevAnswers({
		answers: {
			sensitive: { type: "noul", noul: 0.9 },
			multi_step: { type: "noul", noul: 0.2 },
		},
	});
	assert.deepEqual(a, { sensitive: 0.9, multiStep: 0.2 });
});

test("parseJevAnswers rejects malformed responses hard", () => {
	assert.throws(() => parseJevAnswers(null), /no `answers`/);
	assert.throws(() => parseJevAnswers({ answers: {} }), /not a noul/);
	assert.throws(
		() => parseJevAnswers({ answers: { sensitive: { type: "choice", choice: "x" }, multi_step: { type: "noul", noul: 0.1 } } }),
		/not a noul/,
	);
	assert.throws(
		() => parseJevAnswers({ answers: { sensitive: { type: "noul", noul: 1.7 }, multi_step: { type: "noul", noul: 0.1 } } }),
		/not a probability/,
	);
	assert.throws(
		() => parseJevAnswers({ answers: { sensitive: { type: "noul", noul: "high" }, multi_step: { type: "noul", noul: 0.1 } } }),
		/not a probability/,
	);
});

test("pickFromAnswers: sensitive -> strong, multi-step -> strong on a two-tier pool, else cheap", () => {
	const p = realPolicy();
	const sensitive: JevAnswers = { sensitive: 0.9, multiStep: 0.1 };
	assert.equal(pickFromAnswers(p, sensitive).tier, "strong");
	assert.equal(pickFromAnswers(p, sensitive).model, "strong");
	const multi: JevAnswers = { sensitive: 0.1, multiStep: 0.9 };
	assert.equal(pickFromAnswers(p, multi).tier, "strong", "two-tier pool: no mid tier, so multi-step lands on strong");
	assert.equal(pickFromAnswers(p, multi).model, "strong");
	const plain: JevAnswers = { sensitive: 0.1, multiStep: 0.1 };
	assert.equal(pickFromAnswers(p, plain).tier, "cheap");
	assert.equal(pickFromAnswers(p, plain).confidence, 0.9);
});

test("pickFromAnswers: sensitive outranks multi-step even when both are high", () => {
	const p = realPolicy();
	const both: JevAnswers = { sensitive: 0.8, multiStep: 0.95 };
	assert.equal(pickFromAnswers(p, both).tier, "strong");
});

test("buildState never sends the conversation and respects the size budget", () => {
	const e = new HostedEngine(realPolicy(), { fetchFn: okFetch({}), apiKey: "k" });
	const longTask = "x".repeat(10000);
	const state = e.buildState(features({ taskText: longTask, touchedPaths: Array.from({ length: 30 }, (_, i) => `f${i}.ts`) })) as any;
	assert.ok(state.task.length <= 1200, `task text truncated to 60% of 2000 budget, got ${state.task.length}`);
	assert.equal(state.touched_paths.length, 10);
	assert.equal(state.call_index, 1);
});

test("shadow mode: suggest returns the rules suggestion unchanged, pick is recorded once", async () => {
	const p = realPolicy({ enabled: true, mode: "shadow" });
	const e = new HostedEngine(p, { fetchFn: okFetch({ sensitive: 0.95, multi_step: 0.1 }), apiKey: "k" });
	const f = features({ taskText: "fix formatting" });
	const before = e.suggest(f);
	assert.equal(before.model, "cheap", "rules suggestion is what policy acts on in shadow mode");
	const pick = await e.refreshNow(f);
	assert.ok(pick, "refresh returned a pick");
	assert.equal(pick!.model, "strong");
	const info = e.shadowInfo();
	assert.ok(info);
	assert.equal(info!.pick_model, "strong");
	assert.equal(info!.sensitive, 0.95);
	assert.equal(info!.error, null);
	assert.equal(e.shadowInfo(), null, "shadow info is read-once");
});

test("shadow mode: a Jev failure is recorded, rules suggestion unchanged, nothing throws", async () => {
	const p = realPolicy({ enabled: true, mode: "shadow" });
	const e = new HostedEngine(p, {
		fetchFn: async () => {
			throw new Error("network down");
		},
		apiKey: "k",
	});
	const f = features({ taskText: "fix formatting" });
	const out = e.suggest(f);
	assert.equal(out.model, "cheap");
	const pick = await e.refreshNow(f);
	assert.equal(pick, null);
	const info = e.shadowInfo();
	assert.ok(info);
	assert.equal(info!.pick_model, null);
	assert.match(info!.error!, /jev call failed \(network down\); rules engine used/);
});

test("no API key: refresh falls back and says why, without calling fetch", async () => {
	const p = realPolicy({ enabled: true });
	let called = false;
	const e = new HostedEngine(p, {
		fetchFn: async () => {
			called = true;
			throw new Error("should not be called");
		},
		apiKey: null,
	});
	const pick = await e.refreshNow(features());
	assert.equal(pick, null);
	assert.equal(called, false);
	assert.match(e.shadowInfo()!.error!, /no OPENROUTER_API_KEY/);
});

test("HTTP error and malformed answer both fall back without throwing", async () => {
	const p = realPolicy({ enabled: true });
	const httpErr = new HostedEngine(p, {
		fetchFn: async () => ({ ok: false, status: 401, json: async () => ({}) }),
		apiKey: "k",
	});
	assert.equal(await httpErr.refreshNow(features()), null);
	assert.match(httpErr.shadowInfo()!.error!, /jev HTTP 401/);

	const malformed = new HostedEngine(p, {
		fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ answers: { sensitive: { type: "noul", noul: 2 } } }) }),
		apiKey: "k",
	});
	assert.equal(await malformed.refreshNow(features()), null);
	assert.match(malformed.shadowInfo()!.error!, /jev call failed/);
});

test("active mode: before the first pick lands, rules covers; after, Jev's pick is used", async () => {
	const p = realPolicy({ enabled: true, mode: "active" });
	const e = new HostedEngine(p, { fetchFn: okFetch({ sensitive: 0.95, multi_step: 0.1 }), apiKey: "k" });
	const f = features({ taskText: "fix formatting" });
	assert.equal(e.suggest(f).model, "cheap", "no pick yet: rules suggestion");
	const pick = await e.refreshNow(f);
	assert.ok(pick);
	const out = e.suggest(f);
	assert.equal(out.model, "strong", "completed Jev pick is the suggestion in active mode");
	assert.equal(out.effort, "default");
});

test("active mode: after a failed refresh, the last good pick is still used", async () => {
	const p = realPolicy({ enabled: true, mode: "active" });
	let fail = false;
	const e = new HostedEngine(p, {
		fetchFn: async () => {
			if (fail) throw new Error("down");
			return {
				ok: true,
				status: 200,
				json: async () => ({
					answers: {
						sensitive: { type: "noul", noul: 0.9 },
						multi_step: { type: "noul", noul: 0.1 },
					},
					usage: { input_tokens: 10 },
				}),
			};
		},
		apiKey: "k",
	});
	const f = features({ taskText: "fix formatting" });
	await e.refreshNow(f);
	fail = true;
	assert.equal(await e.refreshNow(f), null);
	assert.equal(e.suggest(f).model, "strong", "last good pick survives a later failure");
});

test("disabled engine is a pure pass-through to rules", async () => {
	const p = realPolicy({ enabled: false });
	let called = false;
	const e = new HostedEngine(p, {
		fetchFn: async () => {
			called = true;
			throw new Error("should not be called");
		},
		apiKey: "k",
	});
	const out = e.suggest(features({ taskText: "fix a payment bug" }));
	assert.equal(out.model, "strong", "rules suggestion, unchanged");
	assert.equal(called, false, "no network call when disabled");
	assert.equal(await e.refreshNow(features()), null);
	assert.match(e.shadowInfo()!.error!, /disabled in policy/);
});

test("effort is always \"default\", never varied", async () => {
	const p = realPolicy({ enabled: true, mode: "active" });
	const e = new HostedEngine(p, { fetchFn: okFetch({ sensitive: 0.9, multi_step: 0.9 }), apiKey: "k" });
	const f = features({ taskText: "fix a payment bug" });
	await e.refreshNow(f);
	assert.equal(e.suggest(f).effort, "default");
});

test("refreshNow records usage and latency from the response", async () => {
	const p = realPolicy({ enabled: true });
	const e = new HostedEngine(p, { fetchFn: okFetch({ sensitive: 0.1, multi_step: 0.1 }), apiKey: "k" });
	const pick = await e.refreshNow(features());
	assert.ok(pick);
	assert.equal(pick!.usage.inputTokens, 120);
	assert.equal(pick!.usage.costUsd, 0.000005);
	assert.equal(typeof pick!.latencyMs, "number");
});
