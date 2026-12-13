/**
 * Engine 1: rules. No LLM call, no network, deterministic (Req 2).
 *
 * Inputs are only things already known in-run: ticket keywords, the paths
 * touched, and session signals. Every keyword and the default tier come from
 * policy.yaml, so changing the engine's vocabulary does not mean changing code
 * (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)).
 *
 * This engine deliberately does NOT try to enforce safety. It may suggest
 * "cheap" for a payments ticket; the floor in policy.ts is what prevents that
 * from being acted on. Keeping the suggestion honest makes the trace show what
 * the engine actually thought, which is what /route has to explain.
 */

import { modelForTier, tierIndex, type Policy } from "../policy.ts";
import type { Engine, EngineFeatures, EngineOutput } from "./types.ts";

/** Word-boundary, case-insensitive match so "authorise" does not match "auth". */
function mentions(text: string, phrase: string): boolean {
	const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
}

export class RulesEngine implements Engine {
	readonly name = "rules";

	// Not a parameter property: strip-only TypeScript (no build step) rejects those.
	private policy: Policy;

	constructor(policy: Policy) {
		this.policy = policy;
	}

	suggest(f: EngineFeatures): EngineOutput {
		const cfg = this.policy.engines.rules;
		const tiers = this.policy.tiers;
		const top = tiers.length - 1;
		const reasons: string[] = [];

		let idx = tierIndex(this.policy, cfg.default_tier);
		let confidence = 0.4;
		reasons.push(`default tier ${cfg.default_tier}`);

		const cheapHits = (cfg.cheap_keywords ?? []).filter((k) => mentions(f.taskText, k));
		if (cheapHits.length > 0) {
			idx = 0;
			confidence = 0.6;
			reasons.push(`task text mentions ${cheapHits.join(", ")}, which reads as low-risk`);
		}

		// Strong keywords outrank cheap ones: the cost of being wrong is not
		// symmetric. A needlessly strong model costs money; a needlessly weak
		// one on a payments change costs correctness.
		const strongHits = (cfg.strong_keywords ?? []).filter((k) => mentions(f.taskText, k));
		if (strongHits.length > 0) {
			idx = top;
			confidence = 0.8;
			reasons.push(`task text mentions ${strongHits.join(", ")}, which reads as high-risk`);
		}

		// Paths carry more weight than words: they are evidence of what the run
		// is actually touching, not what the ticket claims.
		const sensitive = f.touchedPaths.filter((p) => this.policy.floors.some((fl) => p.replace(/\\/g, "/").startsWith(fl.path_glob.replace(/\*+$/, "").replace(/\/$/, "") + "/")));
		if (sensitive.length > 0) {
			idx = top;
			confidence = 0.9;
			reasons.push(`touched ${sensitive.slice(0, 3).join(", ")}, which sits under a floored path`);
		}

		const stepUp = [...f.signals.immediate, ...f.signals.hysteresisMet];
		if (stepUp.length > 0 && f.currentModel) {
			const currentIdx = tierIndex(this.policy, this.policy.models.find((m) => m.name === f.currentModel)!.tier);
			const raised = Math.min(top, currentIdx + 1);
			if (raised > idx) {
				idx = raised;
				confidence = 0.75;
			}
			reasons.push(`signals firing: ${stepUp.join(", ")}`);
		} else if (f.signals.cleanTurns >= this.policy.step_down.clean_turns_required) {
			reasons.push(`${f.signals.cleanTurns} clean turns in a row`);
		}

		return {
			model: modelForTier(this.policy, tiers[idx]).name,
			// Fixed at "default", never varied.
			//
			// The engine interface requires an effort so the contract is
			// complete and a future engine can use it, but policy.effort.mode
			// is never_change: on some providers an effort change invalidates
			// the message-level cache, and we have no measurement that would
			// justify paying for that. "default" means "leave Pi's own
			// thinking level alone" and is what the policy then applies, which
			// is nothing. See DESIGN.md.
			effort: "default",
			confidence,
			reason: reasons.join("; "),
		};
	}
}
