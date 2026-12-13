/**
 * `/route`, `/route off`, and the end-of-task receipt (Req 7).
 *
 * These are pure formatters over trace records and session state, so they can
 * be unit-tested without Pi and so what an engineer reads is provably the same
 * data that is in the trace.
 *
 * Two honesty rules enforced here:
 *  - Any figure derived from stand-in prices is labelled an estimate, because
 *    every model we can actually run is free (KNOWN_GAPS G6).
 *  - The cache hit rate reports that no cache hit has ever been observed on
 *    this pool rather than quietly printing 0% as if it were a result (G5).
 */

import { counterfactualCost } from "./cost.ts";
import { modelByName, type Policy } from "./policy.ts";
import type { CallUsage } from "./router.ts";
import type { TraceRecord } from "./trace.ts";

function usd(n: number): string {
	if (n === 0) return "$0";
	if (n < 0.01) return `$${n.toFixed(6)}`;
	return `$${n.toFixed(4)}`;
}

/** Turn one trace record into a sentence a person can check against the file. */
export function explainRecord(r: TraceRecord): string {
	const d = r.decision;
	if (r.level === "routing_off") return `call ${r.call_index}: routing is OFF, pinned to ${d?.to_model ?? "?"}.`;
	if (!d) return `call ${r.call_index}: ${r.level}, no decision recorded.`;

	// Records that observe rather than decide: Pi told us the model changed, or
	// the session started. No engine ran, so saying so plainly beats printing
	// an empty engine sentence.
	if (!r.engine_output) {
		if (r.level === "model_select") {
			return `call ${r.call_index}: Pi reported the model changing ${d.from_model} -> ${d.to_model} (${r.rule_fired ?? "source unknown"}). Observed, not decided here.`;
		}
		if (r.level === "session_start") {
			return `call ${r.call_index}: session started on ${d.to_model ?? "an unrecognised model"} (${r.rule_fired ?? ""}).`;
		}
		return `call ${r.call_index}: ${r.level}, no engine suggestion recorded. Rule: ${r.rule_fired ?? "none"}.`;
	}

	const parts: string[] = [];
	parts.push(`call ${r.call_index}: ${r.engine} suggested ${r.engine_output.model} (confidence ${r.engine_output.confidence}) because ${r.engine_output.reason}.`);

	if (d.switched) {
		// An upgrade is a quality decision, not a saving, so say so in those
		// terms and put the price of the choice next to it. Reporting an
		// upgrade the same way as a downgrade invites the reader to think the
		// router is trying and failing to save money.
		const e = r.estimate;
		const isUpgrade = e != null && e.switch_cost_per_call != null && e.stay_cost_per_call != null && e.switch_cost_per_call > e.stay_cost_per_call;
		if (isUpgrade) {
			const why = r.rule_fired?.startsWith("floor:") || d.mandatory ? "a floor required it" : (r.engine_output?.reason ?? r.rule_fired ?? "signals");
			parts.push(`Stepped up for quality: ${why}. This call costs ~${usd(e!.switch_cost_per_call!)} instead of ~${usd(e!.stay_cost_per_call!)} (estimate).`);
			parts.push(`Switched ${d.from_model} -> ${d.to_model}${d.mandatory ? " (mandatory)" : ""}.`);
		} else {
			parts.push(`Switched ${d.from_model} -> ${d.to_model}${d.mandatory ? " (mandatory: a floor required it)" : ""}.`);
			if (e?.switch_cost_per_call != null && e?.stay_cost_per_call != null) {
				parts.push(`Stepped down to save: this call costs ~${usd(e.switch_cost_per_call)} instead of ~${usd(e.stay_cost_per_call)} (estimate).`);
			}
		}
	} else if (d.blocked_by) {
		parts.push(`Wanted ${d.wanted_model} but stayed on ${d.to_model}, blocked by ${d.blocked_by}.`);
	} else {
		parts.push(`Stayed on ${d.to_model}.`);
	}

	parts.push(`Rule: ${r.rule_fired ?? "none"}.`);

	if (r.estimate) {
		const e = r.estimate;
		const warm = e.cache_warm ? "warm" : `cold${e.cold_cache_reason ? ` (${e.cold_cache_reason})` : ""}`;
		const be = e.never_breaks_even ? ", and switching never repays its cache re-warm on cost alone" : e.break_even_calls != null ? `, break-even at ${e.break_even_calls} calls` : "";
		parts.push(`Cache was ${warm}; staying estimated at ${usd(e.stay_cost)} vs switching ${usd(e.switch_cost)} over the expected remaining calls${be}. These are estimates from stand-in prices, not money spent.`);
	}

	if (r.provider_error) {
		parts.push(`Provider error ${r.provider_error.code}${r.provider_error.limit_source ? ` (${r.provider_error.limit_source})` : ""}, retry ${r.retry_count}. This is a provider failure, not a routing switch.`);
	}

	return parts.join(" ");
}

/** `/route` — the last N decisions in plain words. */
export function routeExplanation(records: TraceRecord[], lastN = 5): string {
	const decisions = records.filter((r) => r.decision !== null);
	if (decisions.length === 0) return "No routing decisions yet.";
	const slice = decisions.slice(-lastN);
	const lines = [`Last ${slice.length} routing decision(s), newest last:`, ""];
	for (const r of slice) lines.push(`  - ${explainRecord(r)}`);
	return lines.join("\n");
}

export interface ReceiptInput {
	policy: Policy;
	records: TraceRecord[];
	usage: CallUsage[];
	/** Per-call wall clock, for the latency target policy reports on. */
	latenciesMs?: number[];
	/** Model name the "what if we had pinned the strong model" line prices. */
	counterfactualModel: string;
}

/** End-of-task receipt (Req 7). */
export function receipt(input: ReceiptInput): string {
	const { policy, records, usage } = input;

	const mix = new Map<string, number>();
	for (const u of usage) mix.set(u.model, (mix.get(u.model) ?? 0) + 1);

	let cacheRead = 0;
	let cacheWrite = 0;
	let uncached = 0;
	let output = 0;
	let providerCost = 0;
	let providerCostKnown = false;
	for (const u of usage) {
		cacheRead += u.cacheRead;
		cacheWrite += u.cacheWrite;
		uncached += u.uncachedInput;
		output += u.output;
		if (u.costUsdFromProvider !== null) {
			providerCost += u.costUsdFromProvider;
			providerCostKnown = true;
		}
	}

	// Estimated actual cost: real token counts, stand-in prices.
	let estimatedActual = 0;
	for (const u of usage) {
		const m = policy.models.find((x) => x.name === u.model || x.id === u.model);
		if (!m) continue;
		const prov = policy.providers[m.provider];
		estimatedActual += (u.cacheRead * (prov?.cache_read_multiplier ?? 1) + u.cacheWrite * (prov?.cache_write_multiplier ?? 1) + u.uncachedInput) * (m.input_usd_per_mtok / 1_000_000);
		estimatedActual += u.output * (m.output_usd_per_mtok / 1_000_000);
	}

	const strong = modelByName(policy, input.counterfactualModel);
	const counterfactual = counterfactualCost(
		policy,
		strong,
		usage.map((u) => ({ prefixTokens: u.cacheRead + u.cacheWrite + u.uncachedInput, outputTokens: u.output, cacheWarm: u.cacheRead > 0 })),
	);

	const switches = records.filter((r) => r.decision?.switched === true && r.provider_error === null);
	const blocked = records.filter((r) => (r.decision?.blocked_by ?? null) !== null);
	const providerErrors = records.filter((r) => r.provider_error !== null);
	const totalInput = cacheRead + cacheWrite + uncached;

	const lines: string[] = [];
	lines.push("Copperline routing receipt");
	lines.push(`policy ${policy.policy_version} | engine ${records.find((r) => r.engine)?.engine ?? "n/a"} | ${usage.length} model call(s)`);
	lines.push("");

	lines.push("Model mix:");
	if (mix.size === 0) lines.push("  (no model calls recorded)");
	for (const [model, n] of mix) {
		const pct = usage.length > 0 ? Math.round((n / usage.length) * 100) : 0;
		lines.push(`  ${model}: ${n} call(s), ${pct}%`);
	}
	lines.push("");

	lines.push("Tokens:");
	lines.push(`  cache read ${cacheRead} | cache write ${cacheWrite} | uncached input ${uncached} | output ${output}`);
	if (totalInput === 0) {
		lines.push("  cache hit rate: n/a (no input tokens recorded)");
	} else if (cacheRead === 0) {
		// Deliberately not a blanket "caching never works here": E7 observed real
		// cache reads on liquid while E1 observed none on nvidia, so whether a
		// zero is expected depends on which models this run actually used.
		lines.push(`  cache hit rate: 0% of ${totalInput} input tokens. Caching is model-specific on this pool: cache reads have been observed on liquid but not on nvidia (observations/E1, E7), so check which models this run used before reading a zero as a routing failure.`);
	} else {
		lines.push(`  cache hit rate: ${Math.round((cacheRead / totalInput) * 100)}% of ${totalInput} input tokens`);
	}
	lines.push("");

	lines.push("Switches:");
	lines.push(`  made ${switches.length} | blocked ${blocked.length} | switch budget ${policy.switching.max_switches_per_task}`);
	for (const b of blocked) lines.push(`  blocked: wanted ${b.decision?.wanted_model} - ${b.decision?.blocked_by}`);
	if (providerErrors.length > 0) {
		lines.push(`  provider errors ${providerErrors.length} (retries ${providerErrors.reduce((a, r) => a + r.retry_count, 0)}) - not counted as switches`);
	}
	lines.push("");

	lines.push("Cost:");
	lines.push(`  provider-reported: ${providerCostKnown ? usd(providerCost) : "not reported"}${providerCostKnown && providerCost === 0 ? " (every model in this pool is free, so a real saving cannot be measured - KNOWN_GAPS G6)" : ""}`);
	lines.push(`  ESTIMATED actual, using real token counts at stand-in paid prices: ${usd(estimatedActual)}`);
	lines.push(`  ESTIMATED cost of staying on "${input.counterfactualModel}" the whole task: ${usd(counterfactual)}`);
	const delta = counterfactual - estimatedActual;
	lines.push(`  ESTIMATED difference: ${delta >= 0 ? "saved" : "extra"} ${usd(Math.abs(delta))}`);
	lines.push("  Both of the last three lines are ESTIMATES computed from stand-in prices and this run's token counts. They are not money spent.");
	lines.push("");

	// Latency is reported against the policy target; when policy enables it
	// (0.26.0: latency_target_enforced: true) repeated over-target calls also
	// step the model up (reason latency_over_target, src/policy.ts).
	const lat = (input.latenciesMs ?? []).slice().sort((a, b) => a - b);
	const target = policy.limits?.latency_target_ms_per_call;
	lines.push("Latency:");
	if (lat.length === 0) {
		lines.push("  no per-call timings recorded");
	} else {
		const median = lat[Math.floor((lat.length - 1) / 2)];
		const over = typeof target === "number" ? lat.filter((ms) => ms > target).length : 0;
		lines.push(`  median ${median} ms | slowest ${lat[lat.length - 1]} ms | target ${target ?? "n/a"} ms`);
		lines.push(`  calls over target: ${over} of ${lat.length}${typeof target === "number" ? " (enforced after repeated slow calls when policy enables it; otherwise reported only)" : ""}`);
	}
	lines.push("");

	const ceiling = policy.limits?.cost_ceiling_usd_per_task;
	if (typeof ceiling === "number") {
		const pct = ceiling > 0 ? Math.round((estimatedActual / ceiling) * 100) : 0;
		lines.push(`Cost ceiling: ${usd(estimatedActual)} of ${usd(ceiling)} used (${pct}%), basis ${policy.limits?.cost_ceiling_basis ?? "unknown"}.`);
		if (estimatedActual >= ceiling) {
			lines.push("  Ceiling reached: further non-mandatory upgrades were refused. A floor can still exceed it, and the trace says so when that happens.");
		}
		lines.push("");
	}

	lines.push("Turn routing off with: /route off");

	return lines.join("\n");
}
