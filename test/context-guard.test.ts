import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { capText, estimateRequestTokens, tokenLimitFor, toolResultBudget, toolResultLimitFor, waitMsForWindow } from "../src/context_guard.ts";
import { loadPolicyFromString } from "../src/policy.ts";

function realPolicy() {
	return loadPolicyFromString(readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8"));
}

test("capText leaves a small result unchanged", () => {
	const r = capText("small output", 2000);
	assert.equal(r.capped, false);
	assert.equal(r.text, "small output");
});

test("capText keeps head and tail and fits the limit, with a note in the middle", () => {
	// The live failure: an `ls -R` result sized to about 19,000 tokens.
	const big = "HEADMARKER" + "x".repeat(19_000 * 4) + "TAILMARKER";
	const r = capText(big, 2000);
	assert.equal(r.capped, true);
	assert.ok(r.beforeTokens > 19_000, `beforeTokens=${r.beforeTokens}`);
	assert.ok(r.text.startsWith("HEADMARKER"), "head is kept");
	assert.ok(r.text.includes("TAILMARKER"), "tail is kept");
	assert.ok(r.text.includes("truncated by the context guard"), "the cut is explained, not silent");
	const cappedTokens = estimateRequestTokens(r.text.length, 4, 0);
	assert.ok(cappedTokens <= 2000, `capped size ${cappedTokens} <= 2000`);
});

test("capText with a zero limit never cuts", () => {
	const r = capText("x".repeat(100_000), 0);
	assert.equal(r.capped, false);
});

test("waitMsForWindow is zero when the request fits now", () => {
	const sent = [{ atMs: 1_000_000, tokens: 1000 }];
	assert.equal(waitMsForWindow(sent, 1_001_000, 500, 8000), 0);
});

test("waitMsForWindow waits for the oldest entry to leave the window", () => {
	const now = 1_000_000;
	const sent = [{ atMs: now, tokens: 7000 }];
	// 7000 already sent; a 2000-token request would pass the 8000 limit.
	const wait = waitMsForWindow(sent, now + 10_000, 2000, 8000);
	assert.equal(wait, 50_000);
});

test("waitMsForWindow ignores entries older than one minute", () => {
	const now = 1_000_000;
	const sent = [{ atMs: now - 61_000, tokens: 7000 }];
	assert.equal(waitMsForWindow(sent, now, 2000, 8000), 0);
});

test("waitMsForWindow with no declared limit never waits", () => {
	assert.equal(waitMsForWindow([{ atMs: 0, tokens: 999_999 }], 1000, 999_999, 0), 0);
});

test("estimateRequestTokens is conservative and adds the headroom", () => {
	// The held-out 413: the provider counted 8,073 tokens for a payload the old
	// /4 estimate read as 5,816 (23,264 chars). At 3.0 chars/token plus 400
	// headroom the guard must read it as over the 8,000 limit, not under it.
	const est = estimateRequestTokens(23_264, 3.0, 400);
	assert.equal(est, 8_155);
	assert.ok(est > 8_000, `estimate ${est} must exceed the limit`);
});

test("estimateRequestTokens with no headroom and a zero divisor falls back to /4", () => {
	assert.equal(estimateRequestTokens(400, 4, 0), 100);
	assert.equal(estimateRequestTokens(400, 0, 0), 100);
});

test("toolResultBudget leaves only the room the limit still has", () => {
	const b = toolResultBudget(3_000, 8_000, 400, 200);
	assert.equal(b.overBudget, false);
	assert.equal(b.budget, 4_600);
});

test("toolResultBudget flags over budget and returns the minimum", () => {
	const b = toolResultBudget(7_900, 8_000, 400, 200);
	assert.equal(b.overBudget, true);
	assert.equal(b.budget, 200, "a zero budget would hide the problem");
});

test("toolResultBudget with no declared limit is inert", () => {
	assert.deepEqual(toolResultBudget(999_999, 0, 400, 200), { budget: 0, overBudget: false });
});

test("the real policy declares the guard and the per-model caps", () => {
	const p = realPolicy();
	assert.equal(p.context_guard.enabled, true);
	assert.equal(p.context_guard.tool_result_limit_share, 0.25, "E21: one result may use a quarter of the model limit");
	// Both models are on the Groq Developer plan (policy 0.16.0), so both
	// declare the same 250,000 tokens/minute cap and the guard applies to both.
	const byName = Object.fromEntries(p.models.map((m) => [m.name, m]));
	assert.equal(tokenLimitFor(byName.cheap), 250000, "cheap developer-plan tokens_per_minute");
	assert.equal(tokenLimitFor(byName.strong), 250000, "strong developer-plan tokens_per_minute (policy 0.16.0)");
	assert.equal(p.context_guard.wait_for_window, true);
	assert.ok(p.context_guard.command_timeout_s > 0 && p.context_guard.command_timeout_s <= 300, "command timeout is set and bounded (the 41-minute grep)");
	// E12: the old estimate allowed an 8,073-token request past an 8,000 limit.
	assert.ok(p.context_guard.estimate_chars_per_token > 0 && p.context_guard.estimate_chars_per_token < 4, "the estimate is more conservative than the old /4");
	assert.ok(p.context_guard.headroom_tokens > 0, "headroom for the system prompt and tool schemas is reserved");
	assert.ok(p.context_guard.tool_result_min_tokens > 0, "a capped result keeps a usable floor");
	assert.equal(p.recovery.enabled, true);
	assert.ok(p.recovery.max_retries_per_task > 0, "recovery is bounded but enabled");
});

test("E21: toolResultLimitFor is a share of the model limit", () => {
	assert.equal(toolResultLimitFor(250000, 0.25), 62500, "Groq Developer models");
	assert.equal(toolResultLimitFor(8000, 0.25), 2000, "the old free limit keeps the old 2000 cap");
	assert.equal(toolResultLimitFor(0, 0.25), 0, "no declared limit: never cut");
	assert.equal(toolResultLimitFor(250000, undefined), 0, "no share in policy: never cut");
	assert.equal(toolResultLimitFor(250000, 0), 0, "a zero share: never cut");
});

test("E21: a 44 KB file passes whole on the 250,000/min model", () => {
	// parser.py in E20: 44,061 bytes, about 14,687 tokens at 3.0 chars/token.
	const file = "x".repeat(44061);
	const limit = toolResultLimitFor(250000, 0.25);
	const r = capText(file, limit, 3.0);
	assert.equal(r.beforeTokens, 14687);
	assert.equal(r.capped, false, "the middle must reach the model");
	assert.equal(r.text, file);
});

test("E21: the same file is still cut on the old 8,000/min free limit", () => {
	const r = capText("x".repeat(44061), toolResultLimitFor(8000, 0.25), 3.0);
	assert.equal(r.capped, true);
});

test("E21: the cut note names offset and limit and fills {before}/{limit}", () => {
	const big = "HEADMARKER" + "x".repeat(19_000 * 4) + "TAILMARKER";
	const tpl = "[... about {before} tokens requested, limit {limit}. For the read tool, ask again with offset and limit ...]";
	const r = capText(big, 2000, 4, tpl);
	assert.equal(r.capped, true);
	assert.ok(r.text.includes("offset and limit"), "the note names the read arguments");
	assert.ok(r.text.includes(String(r.beforeTokens)), "{before} is filled");
	assert.ok(r.text.includes("limit 2000"), "{limit} is filled");
	assert.ok(!r.text.includes("{before}") && !r.text.includes("{limit}"), "no placeholders left");
});

test("E21: the built-in note (no template) also names offset and limit", () => {
	const r = capText("x".repeat(100_000), 2000);
	assert.ok(r.text.includes("offset and limit"));
});

test("E21: the real policy note names offset and limit", () => {
	const p = realPolicy();
	assert.ok((p.context_guard.tool_result_truncated_note ?? "").includes("offset and limit"));
	assert.equal(p.policy_version, "0.26.1");
});
