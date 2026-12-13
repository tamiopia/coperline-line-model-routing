import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseYaml } from "../src/yaml.ts";

test("scalars: types are coerced, not left as strings", () => {
	const v = parseYaml(["s: hello", 'q: "quoted"', "i: 42", "f: 0.25", "neg: -3", "t: true", "fa: false", "n: null", "tilde: ~", "empty:"].join("\n")) as any;
	assert.equal(v.s, "hello");
	assert.equal(v.q, "quoted");
	assert.equal(v.i, 42);
	assert.equal(v.f, 0.25);
	assert.equal(v.neg, -3);
	assert.equal(v.t, true);
	assert.equal(v.fa, false);
	assert.equal(v.n, null);
	assert.equal(v.tilde, null);
	assert.equal(v.empty, null);
});

test("comments and blank lines are ignored, but not inside quotes", () => {
	const v = parseYaml(['a: 1 # trailing', "# whole line", "", 'b: "has # hash"', "c: 2"].join("\n")) as any;
	assert.equal(v.a, 1);
	assert.equal(v.b, "has # hash");
	assert.equal(v.c, 2);
});

test("nested mappings", () => {
	const v = parseYaml(["top:", "  mid:", "    leaf: 7", "  other: x", "after: 1"].join("\n")) as any;
	assert.equal(v.top.mid.leaf, 7);
	assert.equal(v.top.other, "x");
	assert.equal(v.after, 1);
});

test("sequence of scalars, at parent indent and indented", () => {
	const a = parseYaml(["list:", "- one", "- two"].join("\n")) as any;
	assert.deepEqual(a.list, ["one", "two"]);
	const b = parseYaml(["list:", "  - one", "  - two"].join("\n")) as any;
	assert.deepEqual(b.list, ["one", "two"]);
});

test("sequence of mappings with multiple keys", () => {
	const v = parseYaml(["models:", "  - name: cheap", "    tier: 1", "  - name: strong", "    tier: 3", "trailing: ok"].join("\n")) as any;
	assert.equal(v.models.length, 2);
	assert.deepEqual(v.models[0], { name: "cheap", tier: 1 });
	assert.deepEqual(v.models[1], { name: "strong", tier: 3 });
	assert.equal(v.trailing, "ok");
});

test("nested sequence inside a sequence item mapping", () => {
	const v = parseYaml(["rules:", "  - name: a", "    tags:", "      - x", "      - y"].join("\n")) as any;
	assert.deepEqual(v.rules[0].tags, ["x", "y"]);
});

test("colon inside a quoted value is not a key separator", () => {
	const v = parseYaml(['url: "https://example.com/a:b"'].join("\n")) as any;
	assert.equal(v.url, "https://example.com/a:b");
});

test("model ids containing a colon suffix survive", () => {
	const v = parseYaml(['id: "liquid/lfm-3-1.7b:free"'].join("\n")) as any;
	assert.equal(v.id, "liquid/lfm-3-1.7b:free");
});

// The whole point of a subset parser is that it refuses what it cannot do.
test("rejects unsupported syntax instead of guessing", () => {
	assert.throws(() => parseYaml("a: [1, 2]"), /flow collections/);
	assert.throws(() => parseYaml("a: {b: 1}"), /flow collections/);
	assert.throws(() => parseYaml("a: &anchor x"), /anchors/);
	assert.throws(() => parseYaml("a: |\n  text"), /multi-line/);
	assert.throws(() => parseYaml("a:\n\tb: 1"), /tab/);
	assert.throws(() => parseYaml("just a scalar line"), /expected "key: value"/);
});

test("rejects duplicate keys", () => {
	assert.throws(() => parseYaml("a: 1\na: 2"), /duplicate key/);
});

// Guards the real contract: this parser must handle OUR policy file.
test("parses the real policy/policy.yaml", () => {
	const src = readFileSync(new URL("../policy/policy.yaml", import.meta.url), "utf8");
	const p = parseYaml(src) as any;
	assert.equal(p.policy_version, "0.26.1");
	assert.deepEqual(p.tiers, ["cheap", "strong"]);
	assert.equal(p.models.length, 3, "raw YAML keeps the disabled model as a record");
	assert.equal(p.models[0].id, "openai/gpt-oss-20b");
	assert.equal(p.models[1].id, "openai/gpt-oss-120b");
	assert.equal(p.models[1].input_usd_per_mtok, 0.33);
	assert.equal(p.providers.openrouter.cache_ttl_s, 300);
	assert.equal(p.floors[0].path_glob, "payments/**");
	assert.equal(p.step_up.hysteresis.failed_commands_in_a_row, 2);
	assert.deepEqual(p.step_up.immediate, ["invalid_tool_call", "broken_output_format"]);
	assert.equal(p.effort.mode, "never_change");
	assert.equal(p.context_integrity.edit_request_prefix, false);
	assert.equal(p.engines.active, "hosted");
	assert.equal(p.engines.hosted.model, "typesafe/jev-1.14");
	assert.equal(p.engines.hosted.provider, "openrouter");
	assert.equal(p.engines.hosted.mode, "shadow");
});
