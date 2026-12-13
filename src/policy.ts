

/**
 * Policy: loads policy/policy.yaml, validates it, and decides.
 *
 * The engine SUGGESTS; this file DECIDES. Floors are applied after the engine
 * has spoken, so no engine output and no task text can pull a model below a
 * floor (floors applied after the engine; engine or task text cannot go below a floor (rule 7)).
 *
 * `applyPolicy` is a pure function. Cache warmth and break-even come in as
 * inputs computed by cost.ts, so the decision logic can be unit-tested without
 * a provider, a clock or a session.
 */

import { parseYaml, type YamlValue } from "./yaml.ts";

export interface PolicyModel {
	name: string;
	tier: string;
	provider: string;
	id: string;
	supports_effort: boolean;
	context_tokens: number;
	max_output_tokens: number;
	/** Free-plan caps from policy.yaml; null when the model declares none. */
	tokens_per_minute?: number | null;
	requests_per_minute?: number | null;
	price_basis: string;
	price_stand_in_for: string | null;
	input_usd_per_mtok: number;
	output_usd_per_mtok: number;
	/** Overrides the provider default; caching is per-model here (E7, G17). */
	cache_observed?: boolean;
	/** Absent means enabled. A disabled model is a record, not a target. */
	enabled?: boolean;
	disabled_reason?: string;
}

export interface ProviderPolicy {
	cache_ttl_s: number;
	cache_ttl_measured_from: string;
	cache_read_multiplier: number;
	cache_write_multiplier: number;
	cache_observed: boolean;
}

export interface FloorRule {
	path_glob: string;
	min_tier: string;
	reason: string;
}

export interface Policy {
	policy_version: string;
	tiers: string[];
	providers: Record<string, ProviderPolicy>;
	/** "Only these tools exist" line in the system prompt (Fix, 0.22.0). */
	tool_list_line?: { enabled?: boolean; text?: string };
	models: PolicyModel[];
	/** Declared but disabled, kept for POLICY.md and for re-enabling. */
	disabled_models: PolicyModel[];
	decision_point: {
		apply_between_calls: boolean;
		takes_effect_on_call: string;
		decide_inside_before_provider_request: boolean;
	};
	floors: FloorRule[];
	step_up: {
		immediate: string[];
		hysteresis: {
			failed_commands_in_a_row: number;
			failing_test_runs_in_a_row: number;
			same_file_edits: number;
			turns_without_progress: number;
		};
		max_tiers_per_step: number;
	};
	step_down: {
		clean_turns_required: number;
		max_tiers_per_step: number;
		never_below_floor: boolean;
	};
	switching: {
		max_switches_per_task: number;
		min_calls_between_switches: number;
		block_when_warm_and_below_breakeven: boolean;
		prefer_switch_when_cache_cold: boolean;
		cold_cache_triggers: string[];
		log_blocked_switches: boolean;
		/** Prior for the break-even test; see the note in policy.yaml. */
		expected_total_calls_per_task: number;
		expected_output_tokens_per_call: number;
		/** "downgrades_only" | "all" — which switches cost may veto. */
		breakeven_applies_to: string;
	};
	floors_enforcement: { mandatory_bypasses_switch_gating: boolean };
	limits: {
		/** Enforced: blocks non-mandatory upgrades once estimated spend passes it. */
		cost_ceiling_usd_per_task: number;
		cost_ceiling_basis: string;
		/** FIX 3: enforced (policy 0.26.0, clarified 0.26.1). Repeated over-target calls step up. */
		latency_target_ms_per_call: number;
		latency_target_enforced: boolean;
		/** Over-target calls in the task that trigger enforcement; absent = 3. */
		latency_enforced_after_over_target_calls?: number;
	};
	effort: { mode: string };
	/** What counts as progress for step-down clean turns and turns_without_progress. */
	progress: { require_edit_or_test: boolean };
	context_integrity: {
		edit_request_prefix_after_first_call: boolean;
		edit_system_prompt_once_before_first_call: boolean;
		edit_tool_list_after_first_call: boolean;
		edit_earlier_messages: boolean;
		append_messages_at_end_only: boolean;
		subtask_fresh_context_allowed: boolean;
	};
	/** Level-2 routing: fresh-context sub-tasks (src/subtask.ts). */
	subtask?: {
		enabled?: boolean;
		spec_max_chars?: number;
		parent_learned_max_items?: number;
	};
	provider_errors: {
		max_retries: number;
		honour_retry_after: boolean;
		max_retry_window_s: number;
		fallback_min_tier: string;
		counts_as_switch: boolean;
		on_persistent_failure: { floored_path: string; non_floored_path: string };
		temporary_downgrade: { counts_as_switch: boolean; restore_when_available: boolean };
		trace_fields: string[];
	};
	/** Guard against a request that exceeds a per-minute token limit (see policy.yaml). */
	context_guard: {
		enabled: boolean;
		/** Share (0..1) of the model's per-minute token limit allowed to one tool result (E21). */
		tool_result_limit_share?: number;
		/** Cut note shown when a result is capped; `{before}`/`{limit}` filled at runtime. */
		tool_result_truncated_note?: string;
		tool_result_min_tokens: number;
		estimate_chars_per_token: number;
		headroom_tokens: number;
		wait_for_window: boolean;
		command_timeout_s: number;
	};
	/** Recovery from harness-level stops that are not task results (E12). */
	recovery: {
		enabled: boolean;
		max_retries_per_task: number;
		tool_call_error_max_retries?: number;
		stream_abort_max_retries?: number;
		channel_leak_max_retries?: number;
		max_consecutive_retries?: number;
		tool_call_error_retry: boolean;
		stream_abort_retry: boolean;
		tool_call_error_prompt: string;
		stream_abort_prompt: string;
		/** Absent means channel leaks are not recovered. */
		channel_leak_retry?: boolean;
		/** Prompt head for channel leaks; `{tool}` names the intended tool. */
		channel_leak_prompt?: string;
		/** Prompt head for an unknown tool name; `{tool}`/`{tools}` filled at runtime. */
		unknown_tool_prompt?: string;
		/** Built-in Pi tools enabled at session start (E20); absent = defaults only. */
		extra_builtin_tools?: string[];
		/** grep/find system fallback when rg/fd are missing (Fix A, 0.20.0); absent = on. */
		search_fallback_enabled?: boolean;
		/** py_compile syntax check after .py edits (Fix 1, 0.21.0); absent = on. */
		syntax_check_enabled?: boolean;
		/** One reminder before the run ends (Fix 2, 0.24.0). */
		finish_reminder_enabled?: boolean;
		finish_reminder_syntax_text?: string;
		finish_reminder_tests_text?: string;
	};
	engines: {
		active: string;
		available: string[];
		rules: { strong_keywords: string[]; cheap_keywords: string[]; default_tier: string };
		hosted: {
			enabled: boolean;
			model: string | null;
			provider: string;
			mode: string | null;
			timeout_ms: number | null;
			state_max_chars: number | null;
			sensitive_threshold: number | null;
			multi_step_threshold: number | null;
		};
	};
}

function must<T>(value: T | undefined | null, what: string): T {
	if (value === undefined || value === null) throw new Error(`policy: missing ${what}`);
	return value;
}

function asRecord(v: YamlValue, what: string): Record<string, YamlValue> {
	if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error(`policy: ${what} must be a mapping`);
	return v as Record<string, YamlValue>;
}

function asArray(v: YamlValue, what: string): YamlValue[] {
	if (!Array.isArray(v)) throw new Error(`policy: ${what} must be a list`);
	return v;
}

export function loadPolicyFromString(src: string): Policy {
	const root = asRecord(parseYaml(src), "document");
	const policy = root as unknown as Policy;

	const tiers = asArray(must(root.tiers as YamlValue, "tiers"), "tiers").map(String);
	if (tiers.length === 0) throw new Error("policy: tiers must not be empty");

	// A disabled model keeps its entry (with the measurements that justify
	// disabling it) but is not a routing target, so its tier need not appear in
	// `tiers`. Validating its tier would force a tier with nothing in it, and a
	// step-up aiming at an empty tier is worse than no step-up at all.
	const allModels = asArray(must(root.models as YamlValue, "models"), "models").map((m) => {
		const r = asRecord(m, "models[]");
		const model = r as unknown as PolicyModel;
		must(r.id, `models[${String(r.name)}].id`);
		must(r.input_usd_per_mtok, `models[${String(r.name)}].input_usd_per_mtok`);
		must(r.output_usd_per_mtok, `models[${String(r.name)}].output_usd_per_mtok`);
		must(r.tier, "models[].tier");
		return model;
	});
	const models = allModels.filter((m) => m.enabled !== false);
	const disabledModels = allModels.filter((m) => m.enabled === false);
	if (models.length === 0) throw new Error("policy: every model is disabled; there is nothing to route to");
	for (const m of models) {
		if (!tiers.includes(m.tier)) {
			throw new Error(`policy: model "${m.name}" has tier "${m.tier}" which is not in tiers`);
		}
	}
	// Every declared tier must have at least one enabled model, or modelForTier
	// would throw mid-run on a step-up.
	for (const t of tiers) {
		if (!models.some((m) => m.tier === t)) throw new Error(`policy: tier "${t}" has no enabled model`);
	}

	// A policy with no floors is legitimate, so an absent or empty `floors:`
	// section means "no floors" rather than being an error. But every floor
	// that IS declared must name a tier that exists: a floor pointing at an
	// unknown tier would silently never apply, which is the worst possible
	// failure for a safety rule.
	const floorsRaw = root.floors as YamlValue;
	const floors: FloorRule[] = (floorsRaw === null || floorsRaw === undefined ? [] : asArray(floorsRaw, "floors")).map((f) => {
		const r = asRecord(f, "floors[]");
		const minTier = String(must(r.min_tier, "floors[].min_tier"));
		if (!tiers.includes(minTier)) throw new Error(`policy: floor min_tier "${minTier}" is not a known tier`);
		must(r.path_glob, "floors[].path_glob");
		return r as unknown as FloorRule;
	});

	must(root.policy_version, "policy_version");
	must(root.step_up as YamlValue, "step_up");
	must(root.step_down as YamlValue, "step_down");
	must(root.switching as YamlValue, "switching");
	must(root.effort as YamlValue, "effort");
	must(root.provider_errors as YamlValue, "provider_errors");
	must(root.engines as YamlValue, "engines");
	must(root.floors_enforcement as YamlValue, "floors_enforcement");
	const pe = asRecord(must(root.provider_errors as YamlValue, "provider_errors"), "provider_errors");
	must(pe.max_retry_window_s, "provider_errors.max_retry_window_s");
	const onFail = asRecord(must(pe.on_persistent_failure as YamlValue, "provider_errors.on_persistent_failure"), "on_persistent_failure");
	for (const key of ["floored_path", "non_floored_path"]) {
		const v = String(must(onFail[key], `provider_errors.on_persistent_failure.${key}`));
		if (!["stop_task", "temporary_downgrade"].includes(v)) {
			throw new Error(`policy: on_persistent_failure.${key} must be stop_task or temporary_downgrade, got "${v}"`);
		}
	}
	must(root.context_guard as YamlValue, "context_guard");
	// A recovery limit without a number would either never fire or never stop.
	const rec = asRecord(must(root.recovery as YamlValue, "recovery"), "recovery");
	must(rec.max_retries_per_task, "recovery.max_retries_per_task");
	const limits = asRecord(must(root.limits as YamlValue, "limits"), "limits");
	must(limits.cost_ceiling_usd_per_task, "limits.cost_ceiling_usd_per_task");
	must(limits.latency_target_ms_per_call, "limits.latency_target_ms_per_call");

	const engines = asRecord(root.engines as YamlValue, "engines");
	const active = String(must(engines.active, "engines.active"));
	const available = asArray(must(engines.available as YamlValue, "engines.available"), "engines.available").map(String);
	if (!available.includes(active)) throw new Error(`policy: engines.active "${active}" is not in engines.available`);

	policy.tiers = tiers;
	policy.models = models;
	policy.disabled_models = disabledModels;
	policy.floors = floors;
	return policy;
}

/**
 * Every policy key the TypeScript actually consults, as dotted paths.
 *
 * The point is policy and code must match; policy/policy.yaml is the single source of truth (rule 8): no rule may live in code that is not in the YAML.
 * `test/policy-coverage.test.ts` asserts each of these resolves in the parsed
 * policy, so adding a code path gated on a new key fails the suite until the
 * key is declared in policy.yaml (and therefore appears in POLICY.md).
 */
export const POLICY_KEYS_READ_BY_CODE: string[] = [
	"policy_version",
	"tiers",
	"models",
	"providers",
	"decision_point.apply_between_calls",
	"decision_point.decide_inside_before_provider_request",
	"floors",
	"floors_enforcement.mandatory_bypasses_switch_gating",
	"step_up.immediate",
	"step_up.hysteresis.failed_commands_in_a_row",
	"step_up.hysteresis.failing_test_runs_in_a_row",
	"step_up.hysteresis.same_file_edits",
	"step_up.hysteresis.turns_without_progress",
	"step_up.max_tiers_per_step",
	"step_down.clean_turns_required",
	"step_down.max_tiers_per_step",
	"step_down.never_below_floor",
	"switching.max_switches_per_task",
	"switching.min_calls_between_switches",
	"switching.block_when_warm_and_below_breakeven",
	"switching.breakeven_applies_to",
	"switching.expected_total_calls_per_task",
	"switching.expected_output_tokens_per_call",
	"switching.cold_cache_triggers",
	"switching.log_blocked_switches",
		"limits.cost_ceiling_usd_per_task",
	"limits.latency_target_ms_per_call",
	"limits.latency_target_enforced",
	"limits.latency_enforced_after_over_target_calls",,
	"effort.mode",
	"progress.require_edit_or_test",
	"context_integrity.edit_request_prefix",
	"context_integrity.edit_request_prefix_after_first_call",
	"context_integrity.edit_system_prompt_once_before_first_call",
	"context_integrity.append_messages_at_end_only",
	"context_integrity.subtask_fresh_context_allowed",
	"context_integrity.prefix_guard_enabled",
	"subtask.enabled",
	"subtask.spec_max_chars",
	"provider_errors.max_retries",
	"provider_errors.max_retry_window_s",
	"provider_errors.on_persistent_failure.floored_path",
	"provider_errors.on_persistent_failure.non_floored_path",
	"provider_errors.temporary_downgrade.restore_when_available",
	"provider_errors.honour_retry_after",
	"provider_errors.fallback_min_tier",
		"provider_errors.counts_as_switch",
	"context_guard.enabled",
		"context_guard.tool_result_limit_share",
	"context_guard.tool_result_truncated_note",
	"context_guard.tool_result_min_tokens",
	"context_guard.estimate_chars_per_token",
	"context_guard.headroom_tokens",
	"context_guard.wait_for_window",
	"context_guard.command_timeout_s",
	"recovery.enabled",
	"recovery.max_retries_per_task",
	"recovery.tool_call_error_max_retries",
	"recovery.stream_abort_max_retries",
	"recovery.max_consecutive_retries",
	"recovery.stream_abort_retry",
	"recovery.tool_call_error_prompt",
	"recovery.stream_abort_prompt",
	"recovery.channel_leak_max_retries",
	"recovery.channel_leak_retry",
	"recovery.channel_leak_prompt",
	"recovery.unknown_tool_prompt",
	"recovery.extra_builtin_tools",
	"recovery.search_fallback_enabled",
	"recovery.syntax_check_enabled",
	"recovery.finish_reminder_enabled",
	"recovery.finish_reminder_syntax_text",
	"recovery.finish_reminder_tests_text",
	"tool_list_line.enabled",
	"tool_list_line.text",
	"engines.active",
	"engines.available",
	"engines.rules.default_tier",
	"engines.rules.strong_keywords",
	"engines.rules.cheap_keywords",
	"engines.hosted.enabled",
	"engines.hosted.model",
	"engines.hosted.provider",
	"engines.hosted.mode",
	"engines.hosted.timeout_ms",
	"engines.hosted.state_max_chars",
	"engines.hosted.sensitive_threshold",
	"engines.hosted.multi_step_threshold",
];

export function tierIndex(policy: Policy, tier: string): number {
	const i = policy.tiers.indexOf(tier);
	if (i < 0) throw new Error(`policy: unknown tier "${tier}"`);
	return i;
}

export function modelByName(policy: Policy, name: string): PolicyModel {
	const m = policy.models.find((x) => x.name === name);
	if (!m) throw new Error(`policy: unknown model "${name}"`);
	return m;
}

export function modelById(policy: Policy, id: string): PolicyModel | undefined {
	return policy.models.find((x) => x.id === id);
}

/** Lowest-index model at a tier. */
export function modelForTier(policy: Policy, tier: string): PolicyModel {
	const m = policy.models.find((x) => x.tier === tier);
	if (!m) throw new Error(`policy: no model for tier "${tier}"`);
	return m;
}

/** Minimal glob: `**` spans separators, `*` does not, `?` is one character. */
export function globToRegExp(glob: string): RegExp {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*") {
			if (glob[i + 1] === "*") {
				out += ".*";
				i++;
				if (glob[i + 1] === "/") i++; // `a/**/b` should also match `a/b`
			} else out += "[^/]*";
		} else if (c === "?") out += "[^/]";
		else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${out}$`);
}

/** The highest floor tier triggered by the paths touched so far. */
export function floorTierFor(policy: Policy, touchedPaths: string[]): { tier: string | null; rule: FloorRule | null } {
	let best: { tier: string; rule: FloorRule } | null = null;
	for (const rule of policy.floors) {
		const re = globToRegExp(rule.path_glob);
		if (!touchedPaths.some((p) => re.test(p.replace(/\\/g, "/")))) continue;
		if (best === null || tierIndex(policy, rule.min_tier) > tierIndex(policy, best.tier)) {
			best = { tier: rule.min_tier, rule };
		}
	}
	return best ? { tier: best.tier, rule: best.rule } : { tier: null, rule: null };
}

export interface EngineSuggestion {
	model: string;
	effort: string | null;
	confidence: number;
	reason: string;
}

export interface StepSignals {
	/** Names of immediate step-up conditions seen since the last decision. */
	immediate: string[];
	/** Names of hysteresis thresholds currently met. */
	hysteresisMet: string[];
	/** Consecutive clean turns. */
	cleanTurns: number;
	/**
	 * FIX 3: true when recent per-call latency exceeded
	 * limits.latency_target_ms_per_call often enough to trigger enforcement
	 * (policy.limits.latency_enforced_after_over_target_calls). Computed by
	 * the router from measured latencies; absent = not enforced / no data.
	 */
	latencyOverTarget?: boolean;
}

export interface SwitchContext {
	cacheWarm: boolean;
	/** Estimated spend on this task so far, in stand-in-price dollars. */
	estimatedSpendUsd?: number;
	expectedRemainingCalls: number;
	breakEvenCalls: number;
	switchesSoFar: number;
	callsSinceLastSwitch: number;
	coldCacheReason: string | null;
}

export interface Decision {
	from_model: string | null;
	to_model: string;
	effort: string | null;
	switched: boolean;
	/** Set when a switch was wanted but refused, naming the blocking rule. */
	blocked_by: string | null;
	/** The model we would have moved to had nothing blocked it. */
	wanted_model: string | null;
	rule_fired: string;
	mandatory: boolean;
}

/**
 * Decide the model for the NEXT call.
 *
 * Order, and why:
 *  1. engine suggestion is the baseline
 *  2. signals may raise (step up) or, when clean, lower by one tier
 *  3. floors raise the result — applied last so nothing can undercut them
 *  4. switch gating may refuse a non-mandatory switch
 *
 * A floor-driven upgrade is MANDATORY and bypasses gating. If a switch budget
 * could keep us below a floor, the floor would not be a floor.
 */
export function applyPolicy(
	policy: Policy,
	engine: EngineSuggestion,
	currentModelName: string | null,
	touchedPaths: string[],
	signals: StepSignals,
	sw: SwitchContext,
): Decision {
	const engineModel = modelByName(policy, engine.model);
	const current = currentModelName ? modelByName(policy, currentModelName) : null;
	const currentIdx = current ? tierIndex(policy, current.tier) : -1;
	const top = policy.tiers.length - 1;

	let targetIdx = tierIndex(policy, engineModel.tier);
	let rule = `engine:${engine.model}`;

	const stepUpReasons = [...signals.immediate, ...signals.hysteresisMet];
	if (signals.latencyOverTarget) {
		// 0.26.1 log clarity: when latency alone wants to step up but the
		// current model is already on the top tier, name that fact in the
		// reason string. latency_over_target_no_higher_tier means the rule
		// fired and there is nowhere higher to go, so no switch happened.
		// If another reason is also present, keep latency_over_target as-is.
		const latencyOnly = stepUpReasons.length === 0;
		const noHigherTier = current !== null && currentIdx >= top;
		stepUpReasons.push(latencyOnly && noHigherTier ? "latency_over_target_no_higher_tier" : "latency_over_target");
	}
	const wantStepUp = stepUpReasons.length > 0;
	const wantStepDown = !wantStepUp && current !== null && signals.cleanTurns >= policy.step_down.clean_turns_required;

	if (current !== null) {
		if (wantStepUp) {
			const stepped = Math.min(top, currentIdx + policy.step_up.max_tiers_per_step);
			if (stepped > targetIdx) targetIdx = stepped;
			rule = `step_up:${stepUpReasons.join("+")}`;
		} else if (wantStepDown) {
			// One tier at a time, and never past what the engine asked for.
			const stepped = Math.max(0, currentIdx - policy.step_down.max_tiers_per_step);
			targetIdx = Math.max(targetIdx, stepped);
			if (targetIdx < currentIdx) rule = `step_down:clean_turns=${signals.cleanTurns}`;
			else rule = `hold:${current.name}`;
		} else {
			// No signal either way: let the engine escalate but never cheapen
			// without earned clean turns. Prevents engine jitter from thrashing.
			targetIdx = Math.max(targetIdx, currentIdx);
			if (targetIdx === currentIdx) rule = `hold:${current.name}`;
		}
	}

	// Floors LAST (floors applied after the engine; engine or task text cannot go below a floor (rule 7)).
	const floor = floorTierFor(policy, touchedPaths);
	let mandatory = false;
	if (floor.tier !== null) {
		const floorIdx = tierIndex(policy, floor.tier);
		if (floorIdx > targetIdx) {
			targetIdx = floorIdx;
			rule = `floor:${floor.rule?.path_glob}>=${floor.tier}`;
		}
		// "Mandatory" means a floor is BINDING at the chosen tier, so the
		// decision must not be weakened or blocked by a switch gate. It is
		// judged against the tier we landed on, not against whether the engine
		// happened to agree: if the engine also said "strong", the move is
		// still floor-mandated, and letting a switch budget block it would
		// leave the session running below a floor — making the floor advisory.
		if (floorIdx >= targetIdx) {
			mandatory = true;
			if (!rule.startsWith("floor:")) rule = `${rule} floor:${floor.rule?.path_glob}>=${floor.tier}`;
		}
	}

	const target = modelForTier(policy, policy.tiers[targetIdx]);
	const from = current ? current.name : null;

	if (current === null) {
		return { from_model: null, to_model: target.name, effort: null, switched: false, blocked_by: null, wanted_model: null, rule_fired: rule, mandatory };
	}
	if (target.name === current.name) {
		return { from_model: from, to_model: current.name, effort: null, switched: false, blocked_by: null, wanted_model: null, rule_fired: rule, mandatory: false };
	}

	// Gating. Whether a floor-mandated switch skips it is a POLICY choice, read
	// from floors_enforcement.mandatory_bypasses_switch_gating, not assumed here.
	const floorsBypass = policy.floors_enforcement?.mandatory_bypasses_switch_gating === true;
	if (!(mandatory && floorsBypass)) {
		// Cost ceiling. Only upgrades are refused: blocking a DOWNGRADE when the
		// budget is tight would be backwards, since a downgrade is how spending
		// slows. Floors are exempt because they are mandatory and skip this
		// block entirely.
		const ceiling = policy.limits?.cost_ceiling_usd_per_task;
		const spend = sw.estimatedSpendUsd ?? 0;
		const isUpgrade = tierIndex(policy, target.tier) > currentIdx;
		if (isUpgrade && typeof ceiling === "number" && ceiling > 0 && spend >= ceiling) {
			return blocked(from, current.name, target.name, `cost_ceiling_exceeded:spend=${spend.toFixed(6)}>=ceiling=${ceiling}`, rule);
		}
		if (sw.switchesSoFar >= policy.switching.max_switches_per_task) {
			return blocked(from, current.name, target.name, `switch_budget_exhausted:${sw.switchesSoFar}/${policy.switching.max_switches_per_task}`, rule);
		}
		if (sw.callsSinceLastSwitch < policy.switching.min_calls_between_switches) {
			return blocked(from, current.name, target.name, `min_calls_between_switches:${sw.callsSinceLastSwitch}<${policy.switching.min_calls_between_switches}`, rule);
		}
		// The break-even test applies ONLY to a downgrade, i.e. a switch whose
		// justification is saving money. An upgrade is justified by a signal or
		// a floor; asking it to pay for itself against a warm cache would block
		// every step-up, since moving to a dearer model never breaks even on
		// cost. Cost is still priced and traced for upgrades — it is just not a
		// veto.
		const isDowngrade = tierIndex(policy, target.tier) < currentIdx;
		const breakevenScope = policy.switching.breakeven_applies_to ?? "downgrades_only";
		const breakevenMayVeto = breakevenScope === "all" || (breakevenScope === "downgrades_only" && isDowngrade);
		if (breakevenMayVeto && policy.switching.block_when_warm_and_below_breakeven && sw.cacheWarm && sw.expectedRemainingCalls < sw.breakEvenCalls) {
			return blocked(
				from,
				current.name,
				target.name,
				`warm_cache_below_breakeven:remaining=${sw.expectedRemainingCalls}<breakeven=${sw.breakEvenCalls}`,
				rule,
			);
		}
	}

	const coldNote = sw.coldCacheReason ? ` cold_cache:${sw.coldCacheReason}` : "";
	return {
		from_model: from,
		to_model: target.name,
		effort: null,
		switched: true,
		blocked_by: null,
		wanted_model: null,
		rule_fired: `${rule}${coldNote}`,
		mandatory,
	};
}

function blocked(from: string | null, stay: string, wanted: string, by: string, rule: string): Decision {
	return {
		from_model: from,
		to_model: stay,
		effort: null,
		switched: false,
		blocked_by: by,
		wanted_model: wanted,
		rule_fired: `${rule} blocked_by:${by}`,
		mandatory: false,
	};
}

/**
 * Pick a replacement model after a provider keeps failing. Never downgrades:
 * someone else's outage is not a reason to run a weaker model
 * (policy.provider_errors.fallback_min_tier = same).
 */
export function fallbackModel(policy: Policy, failingModelName: string): PolicyModel | null {
	const failing = modelByName(policy, failingModelName);
	const minIdx = tierIndex(policy, failing.tier);
	const candidates = policy.models
		.filter((m) => m.name !== failing.name && tierIndex(policy, m.tier) >= minIdx)
		.sort((a, b) => tierIndex(policy, a.tier) - tierIndex(policy, b.tier));
	return candidates[0] ?? null;
}


/**
 * What to do about a model that keeps failing (KNOWN_GAPS G23).
 *
 * Pure, so the branch a real outage would take can be tested without one.
 *
 * The shape of the answer is deliberately asymmetric. Off a floored path a
 * weaker answer beats no answer, so we drop a tier and keep going. On a floored
 * path there is nothing safe left to do, so the task stops: a stalled task is
 * recoverable, a payments change made by the wrong model is not.
 */
export type ProviderFailureAction = "retry" | "fallback_same_or_higher" | "temporary_downgrade" | "stop_task";

export interface ProviderFailurePlan {
	action: ProviderFailureAction;
	/** Model to move to, when the action implies one. */
	target: PolicyModel | null;
	/** Seconds to wait before the next attempt, when retrying. */
	waitS: number;
	reason: string;
	/** True when this move must not be counted as a routing switch. */
	providerForced: boolean;
}

export function providerFailurePlan(
	policy: Policy,
	failingModelName: string,
	touchedPaths: string[],
	state: { consecutiveErrors: number; elapsedInWindowS: number; retryAfterS: number | null },
): ProviderFailurePlan {
	const pe = policy.provider_errors;
	const maxRetries = pe.max_retries ?? 0;
	const windowS = pe.max_retry_window_s ?? 0;

	// Still inside both budgets: wait and try the same model again. Honour the
	// provider's own Retry-After when it sent one, since it knows better than
	// our backoff curve; otherwise grow the wait with the attempt count.
	const withinRetries = state.consecutiveErrors <= maxRetries;
	const withinWindow = state.elapsedInWindowS < windowS;
	if (withinRetries && withinWindow) {
		const backoff = pe.honour_retry_after && state.retryAfterS !== null ? state.retryAfterS : Math.min(2 ** state.consecutiveErrors, 30);
		return {
			action: "retry",
			target: null,
			waitS: Math.max(0, Math.min(backoff, Math.max(0, windowS - state.elapsedInWindowS))),
			reason: `retry ${state.consecutiveErrors}/${maxRetries} within ${windowS}s window`,
			providerForced: true,
		};
	}

	// Prefer a healthy model at the same tier or higher. On a two-model pool
	// this returns null for the top tier, which is the case G23 is about.
	const sameOrHigher = fallbackModel(policy, failingModelName);
	if (sameOrHigher) {
		return {
			action: "fallback_same_or_higher",
			target: sameOrHigher,
			waitS: 0,
			reason: `${failingModelName} persistently failing; moving to ${sameOrHigher.name} at the same tier or higher`,
			providerForced: true,
		};
	}

	const floor = floorTierFor(policy, touchedPaths);
	const onFloor = floor.tier !== null;
	const choice = onFloor ? pe.on_persistent_failure?.floored_path : pe.on_persistent_failure?.non_floored_path;

	if (choice === "stop_task" || onFloor) {
		return {
			action: "stop_task",
			target: null,
			waitS: 0,
			reason: onFloor
				? `${failingModelName} unavailable after ${windowS}s and the task touches ${floor.rule?.path_glob} which floors at ${floor.tier}; refusing to downgrade below a floor`
				: `${failingModelName} unavailable after ${windowS}s and policy says stop_task`,
			providerForced: true,
		};
	}

	// Temporary downgrade: cheapest available tier, explicitly provider-forced.
	const cheapest = modelForTier(policy, policy.tiers[0]);
	if (cheapest.name === failingModelName) {
		return {
			action: "stop_task",
			target: null,
			waitS: 0,
			reason: `${failingModelName} is already the cheapest model and is unavailable; nothing left to fall back to`,
			providerForced: true,
		};
	}
	return {
		action: "temporary_downgrade",
		target: cheapest,
		waitS: 0,
		reason: `${failingModelName} unavailable after ${windowS}s on a non-floored path; temporarily using ${cheapest.name}`,
		providerForced: true,
	};
}
