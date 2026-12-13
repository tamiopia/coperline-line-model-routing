/**
 * The engine interface (Req 2).
 *
 * An engine SUGGESTS a (model, effort, confidence, reason). It never decides:
 * policy.ts applies floors and gating afterwards (floors applied after the engine; engine or task text cannot go below a floor (rule 7)). This split is
 * what lets engine 2 be swapped in during Phase 6 with no policy change.
 *
 * `model` must be the NAME of a model declared in policy.yaml (e.g. "cheap"),
 * not a provider id. An engine that invents a name fails loudly in policy.ts
 * rather than silently routing somewhere undeclared.
 */

import type { SignalSummary } from "../signals.ts";

export interface EngineFeatures {
	/** The task/ticket text, as given. Never rewritten. */
	taskText: string;
	/** Repo-relative paths touched so far this session. */
	touchedPaths: string[];
	signals: SignalSummary;
	callIndex: number;
	/** Model name currently in use, or null before the first decision. */
	currentModel: string | null;
}

export interface EngineOutput {
	model: string;
	/** Always null while policy.effort.mode is never_change. */
	effort: string | null;
	/** 0..1. Used for explanation, never to override a floor. */
	confidence: number;
	reason: string;
}

export interface Engine {
	readonly name: string;
	suggest(features: EngineFeatures): EngineOutput;
}
