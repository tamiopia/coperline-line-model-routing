/**
 * Stay vs switch, priced before the switch happens (Req 3).
 *
 * Every price, multiplier and TTL comes from policy.yaml. Nothing is
 * hard-coded here (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)).
 *
 * The core idea: a switch is not free even when the target model is cheaper,
 * because the new model starts with a COLD cache and has to pay to write the
 * prefix again. So the question is never "is B cheaper per token" but "will
 * there be enough calls left on B to earn back the re-warm". When the cache is
 * already cold — idle past the TTL, after a compaction, or at the start of a
 * sub-task — that re-warm cost is owed anyway, which is exactly when a switch
 * is cheapest.
 *
 * Honesty note carried into the output: on our free pool, prices are stand-ins
 * for the paid listings (KNOWN_GAPS G6) and no cache hit was ever observed
 * (E1, G5). So these are ESTIMATES in token-price arithmetic, and every
 * surface that shows them says so.
 */

import type { Policy, PolicyModel } from "./policy.ts";

export interface CostInputs {
	fromModel: PolicyModel;
	toModel: PolicyModel;
	/** Size of the cacheable request prefix, in tokens. */
	prefixTokens: number;
	secondsSinceLastCall: number;
	/** How many more LLM calls we expect this task to need. */
	expectedRemainingCalls: number;
	expectedOutputTokensPerCall: number;
	compactionSinceLastCall?: boolean;
	newSubtask?: boolean;
	/**
	 * Seconds since the TARGET model last served a call in this task, or null
	 * if it has never served one.
	 *
	 * E2 measured that the cache is held per model and survives being switched
	 * away from: liquid read 1536 of 1597 tokens after an intervening nvidia
	 * call. So a return to a model still inside its TTL pays a READ, not a
	 * write, and pricing it as a write made the estimator refuse exactly the
	 * cheap switch it should take (KNOWN_GAPS G20).
	 */
	targetLastUsedSecondsAgo?: number | null;
}

export interface CostEstimate {
	prefix_tokens: number;
	seconds_since_last_call: number;
	cache_ttl_s: number;
	cache_warm: boolean;
	cold_cache_reason: string | null;
	stay_cost: number;
	switch_cost: number;
	/** Cost of ONE steady-state call on each side, for per-call explanations. */
	stay_cost_per_call: number;
	switch_cost_per_call: number;
	/** Remaining calls needed before switching is cheaper than staying. */
	break_even_calls: number;
	/** True when switching never pays off at any call count. */
	never_breaks_even: boolean;
	unit: string;
	prices_are_stand_in: boolean;
	cache_observed: boolean;
	/** True when the target model's own cached prefix is still inside its TTL. */
	target_cache_warm: boolean;
	/** Seconds since the target last served a call; null if never. */
	target_last_used_s: number | null;
}

function perToken(usdPerMtok: number): number {
	return usdPerMtok / 1_000_000;
}

function providerFor(policy: Policy, model: PolicyModel) {
	const p = policy.providers?.[model.provider];
	if (!p) throw new Error(`cost: no provider policy for "${model.provider}"`);
	return p;
}

/**
 * Is the cached prefix still usable? TTL is measured from the START of the
 * request that last read or wrote it (policy.providers.*.cache_ttl_measured_from),
 * not from when the response finished — measuring from the response would
 * overestimate warmth and make us skip switches we should take.
 */
export function cacheWarmth(policy: Policy, inputs: CostInputs): { warm: boolean; reason: string | null; ttl: number } {
	const prov = providerFor(policy, inputs.fromModel);
	const ttl = prov.cache_ttl_s;
	if (inputs.newSubtask) return { warm: false, reason: "new_subtask", ttl };
	if (inputs.compactionSinceLastCall) return { warm: false, reason: "after_compaction", ttl };
	if (inputs.prefixTokens <= 0) return { warm: false, reason: "no_prefix", ttl };
	if (inputs.secondsSinceLastCall > ttl) return { warm: false, reason: "idle_exceeds_ttl", ttl };
	return { warm: true, reason: null, ttl };
}

export function estimate(policy: Policy, inputs: CostInputs): CostEstimate {
	const from = inputs.fromModel;
	const to = inputs.toModel;
	const provFrom = providerFor(policy, from);
	const provTo = providerFor(policy, to);
	const { warm, reason, ttl } = cacheWarmth(policy, inputs);

	const n = Math.max(1, inputs.expectedRemainingCalls);
	const out = inputs.expectedOutputTokensPerCall;
	const prefix = Math.max(0, inputs.prefixTokens);

	const outCostFrom = out * perToken(from.output_usd_per_mtok);
	const outCostTo = out * perToken(to.output_usd_per_mtok);

	const readFrom = prefix * perToken(from.input_usd_per_mtok) * provFrom.cache_read_multiplier;
	const writeFrom = prefix * perToken(from.input_usd_per_mtok) * provFrom.cache_write_multiplier;
	const readTo = prefix * perToken(to.input_usd_per_mtok) * provTo.cache_read_multiplier;
	const writeTo = prefix * perToken(to.input_usd_per_mtok) * provTo.cache_write_multiplier;

	// Staying pays a write only if the cache has gone cold.
	const firstStay = (warm ? readFrom : writeFrom) + outCostFrom;
	const perStay = readFrom + outCostFrom;
	// Switching pays a write only when the TARGET is cold. A model used
	// recently in this task still holds its own cached prefix (E2), so coming
	// back to it is a read. Compaction and a new sub-task rewrite the prefix
	// itself, so they make every model cold regardless of when it was used.
	const targetAge = inputs.targetLastUsedSecondsAgo ?? null;
	const targetCacheWarm =
		targetAge !== null &&
		prefix > 0 &&
		targetAge <= provTo.cache_ttl_s &&
		!inputs.compactionSinceLastCall &&
		!inputs.newSubtask;
	const firstSwitch = (targetCacheWarm ? readTo : writeTo) + outCostTo;
	const perSwitch = readTo + outCostTo;

	const stay = firstStay + (n - 1) * perStay;
	const sw = firstSwitch + (n - 1) * perSwitch;

	// Break-even: smallest n with switch(n) <= stay(n).
	//   (n-1) * (perStay - perSwitch) >= firstSwitch - firstStay
	const savingPerCall = perStay - perSwitch;
	const upFrontExtra = firstSwitch - firstStay;
	let breakEven: number;
	let never = false;
	if (upFrontExtra <= 0) {
		breakEven = 1; // cheaper immediately
	} else if (savingPerCall <= 0) {
		breakEven = Number.POSITIVE_INFINITY;
		never = true;
	} else {
		breakEven = 1 + Math.ceil(upFrontExtra / savingPerCall);
	}

	return {
		prefix_tokens: prefix,
		seconds_since_last_call: inputs.secondsSinceLastCall,
		cache_ttl_s: ttl,
		cache_warm: warm,
		cold_cache_reason: reason,
		stay_cost: stay,
		switch_cost: sw,
		stay_cost_per_call: perStay,
		switch_cost_per_call: perSwitch,
		break_even_calls: never ? Number.MAX_SAFE_INTEGER : breakEven,
		never_breaks_even: never,
		unit: `usd-estimate@${from.price_basis}-prices`,
		prices_are_stand_in: from.price_basis === "stand-in" || to.price_basis === "stand-in",
		// Model-level overrides the provider default: caching is per-model on
		// this gateway (E7 — liquid caches, nvidia does not). G17.
		cache_observed: (from.cache_observed ?? provFrom.cache_observed) && (to.cache_observed ?? provTo.cache_observed),
		target_cache_warm: targetCacheWarm,
		target_last_used_s: targetAge,
	};
}

/**
 * What the whole task would have cost on one pinned model, for the receipt's
 * "cost of staying on the strong model" line. Labelled an estimate wherever it
 * is shown: it is a counterfactual, never a measurement.
 */
export function counterfactualCost(
	policy: Policy,
	model: PolicyModel,
	calls: { prefixTokens: number; outputTokens: number; cacheWarm: boolean }[],
): number {
	const prov = providerFor(policy, model);
	let total = 0;
	for (const c of calls) {
		const mult = c.cacheWarm ? prov.cache_read_multiplier : prov.cache_write_multiplier;
		total += c.prefixTokens * perToken(model.input_usd_per_mtok) * mult;
		total += c.outputTokens * perToken(model.output_usd_per_mtok);
	}
	return total;
}
