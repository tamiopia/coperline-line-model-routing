import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TraceWriter, validateTraceRecord } from "../src/trace.ts";

function writer(file?: string) {
	let n = 0;
	return new TraceWriter({
		file: file ?? null,
		policyVersion: "0.1.0",
		taskId: "task-1",
		sessionId: "sess-1",
		stdoutMarker: null, // keep test output clean
		now: () => `2026-12-08T00:00:0${n++}.000Z`,
	});
}

test("record carries every schema field, with nulls rather than invented values", () => {
	const w = writer();
	const r = w.write({ call_index: 1, level: "call" });
	assert.deepEqual(validateTraceRecord(r), []);
	assert.equal(r.engine, null);
	assert.equal(r.engine_output, null);
	assert.equal(r.estimate, null, "a stub must not fabricate an estimate");
	assert.equal(r.reported_usage, null);
	assert.equal(r.provider_error, null);
	assert.equal(r.retry_count, 0);
	assert.equal(r.task_outcome, null, "filled after the run by a script, never here");
	assert.equal(r.policy_version, "0.1.0");
	assert.equal(r.task_id, "task-1");
});

test("serialized line is valid JSON in the documented field order", () => {
	const dir = mkdtempSync(join(tmpdir(), "cl-trace-"));
	const file = join(dir, "t.jsonl");
	const w = writer(file);
	w.write({ call_index: 1, level: "call" });
	w.write({ call_index: 2, level: "usage" });
	const lines = readFileSync(file, "utf8").trim().split("\n");
	assert.equal(lines.length, 2);
	const keys = Object.keys(JSON.parse(lines[0]));
	assert.deepEqual(keys.slice(0, 6), ["ts", "task_id", "session_id", "call_index", "level", "policy_version"]);
	assert.equal(keys[keys.length - 1], "task_outcome");
	for (const l of lines) assert.deepEqual(validateTraceRecord(JSON.parse(l)), []);
});

test("one object per line, so the file is append-only JSONL", () => {
	const dir = mkdtempSync(join(tmpdir(), "cl-trace-"));
	const file = join(dir, "t.jsonl");
	const w = writer(file);
	for (let i = 1; i <= 5; i++) w.write({ call_index: i, level: "call" });
	const raw = readFileSync(file, "utf8");
	assert.equal(raw.trimEnd().split("\n").length, 5);
	assert.ok(raw.endsWith("\n"), "trailing newline keeps appends clean");
});

test("decisions() returns only engine-backed decisions", () => {
	const w = writer();
	w.write({ call_index: 1, level: "session_start" });
	w.write({ call_index: 1, level: "call", engine: "rules", engine_output: { model: "mid", effort: null, confidence: 0.4, reason: "r" }, decision: { from_model: null, to_model: "mid", effort: null, switched: false } });
	assert.equal(w.decisions().length, 1);
});

// The E6 guarantee.
test("a provider-error retry is never counted as a switch", () => {
	const w = writer();
	w.write({
		call_index: 1,
		level: "call",
		engine: "rules",
		decision: { from_model: "strong", to_model: "strong", effort: null, switched: false },
		provider_error: { code: 429, provider_name: "Particle AI", provider_error_code: "admission_queue_timeout", limit_source: "upstream_provider_shared_pool", retry_after_s: 1 },
		retry_count: 1,
	});
	w.write({
		call_index: 2,
		level: "call",
		engine: "rules",
		decision: { from_model: "strong", to_model: "cheap", effort: null, switched: true },
	});
	assert.equal(w.switches().length, 1, "only the real routing switch counts");
	assert.equal(w.switches()[0].decision!.to_model, "cheap");
	assert.equal(w.all()[0].retry_count, 1);
	assert.equal(w.all()[0].provider_error!.limit_source, "upstream_provider_shared_pool");
});

test("blocked switches are recorded with the rule that blocked them", () => {
	const w = writer();
	w.write({
		call_index: 3,
		level: "call",
		engine: "rules",
		rule_fired: "engine:cheap blocked_by:warm_cache_below_breakeven:remaining=2<breakeven=9",
		decision: { from_model: "strong", to_model: "strong", effort: null, switched: false, blocked_by: "warm_cache_below_breakeven:remaining=2<breakeven=9", wanted_model: "cheap" },
	});
	const blocked = w.blockedSwitches();
	assert.equal(blocked.length, 1);
	assert.equal(blocked[0].decision!.wanted_model, "cheap");
	assert.equal(w.switches().length, 0, "a blocked switch is not a switch");
});

test("estimate and reported usage round-trip through the line", () => {
	const dir = mkdtempSync(join(tmpdir(), "cl-trace-"));
	const file = join(dir, "t.jsonl");
	const w = writer(file);
	w.write({
		call_index: 1,
		level: "call",
		estimate: { prefix_tokens: 10000, seconds_since_last_call: 5, cache_ttl_s: 300, cache_warm: true, stay_cost: 0.00125, switch_cost: 0.0011, unit: "usd-estimate@stand-in-prices", break_even_calls: 4, prices_are_stand_in: true, cache_observed: false },
		reported_usage: { cache_read: 0, cache_write: 0, uncached_input: 2788, output: 20, cost_usd: 0 },
	});
	const parsed = JSON.parse(readFileSync(file, "utf8").trim());
	assert.equal(parsed.estimate.stay_cost, 0.00125);
	assert.equal(parsed.estimate.prices_are_stand_in, true);
	assert.equal(parsed.estimate.cache_observed, false);
	assert.equal(parsed.reported_usage.uncached_input, 2788);
});

test("validator catches a record missing fields", () => {
	const problems = validateTraceRecord({ ts: "2026-12-08T00:00:00Z", call_index: 1 });
	assert.ok(problems.length > 0);
	assert.ok(problems.some((p) => p.includes("policy_version")));
});

test("validator rejects a bad timestamp and non-numeric counters", () => {
	const base = { ts: "not-a-date", task_id: null, session_id: null, call_index: "x", level: "call", policy_version: "1", engine: null, engine_input: {}, engine_output: null, rule_fired: null, decision: null, estimate: null, reported_usage: null, provider_error: null, retry_count: "y", task_outcome: null };
	const problems = validateTraceRecord(base);
	assert.ok(problems.some((p) => p.includes("ts is not a parsable timestamp")));
	assert.ok(problems.some((p) => p.includes("call_index")));
	assert.ok(problems.some((p) => p.includes("retry_count")));
});

test("a failing file write does not throw (tracing must not break a run)", () => {
	// A directory path that cannot hold a file.
	const w = new TraceWriter({ file: "/proc/self/cmdline/nope.jsonl", policyVersion: "0.1.0", stdoutMarker: null });
	assert.doesNotThrow(() => w.write({ call_index: 1, level: "call" }));
	assert.equal(w.all().length, 1, "the record is still kept in memory");
});
