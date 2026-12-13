/**
 * Render `/route` and the receipt from a trace file, offline.
 *
 * Lets the explanation surfaces be inspected without spending provider
 * requests, and proves /route reads nothing but the trace.
 *
 *   node --experimental-strip-types scripts/show_route.ts <trace.jsonl>
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPolicyFromString, modelForTier } from "../src/policy.ts";
import { receipt, routeExplanation } from "../src/commands.ts";
import type { TraceRecord } from "../src/trace.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const policy = loadPolicyFromString(readFileSync(join(ROOT, "policy", "policy.yaml"), "utf8"));
const path = process.argv[2];
if (!path) throw new Error("usage: show_route.ts <trace.jsonl>");
const records: TraceRecord[] = readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

const usage = records
	.filter((r) => r.reported_usage !== null)
	.map((r) => ({
		cacheRead: r.reported_usage!.cache_read,
		cacheWrite: r.reported_usage!.cache_write,
		uncachedInput: r.reported_usage!.uncached_input,
		output: r.reported_usage!.output,
		costUsdFromProvider: r.reported_usage!.cost_usd,
		model: String((r.engine_input as any)?.message_model ?? "unknown"),
	}));

console.log("=== /route ===\n");
console.log(routeExplanation(records, 5));
console.log("\n=== /route receipt ===\n");
console.log(receipt({ policy, records, usage, counterfactualModel: modelForTier(policy, "strong").name }));
