/**
 * JSONL decision trace (Req 7, Req 8). One JSON object per line, schema from
 * the project rules.
 *
 * Two rules this file enforces so the evidence stays trustworthy:
 *
 *  - Fields nobody computed are `null`, never invented. A stub that writes
 *    plausible zeros into `estimate` would make a trace look like a priced
 *    decision when no pricing happened.
 *  - `provider_error` and `retry_count` keep a provider failure distinct from
 *    a routing decision. A retry forced by a 429 is NOT a switch, so
 *    `decision.switched` stays false for it, and any switch count must exclude
 *    records carrying a provider_error (observations/E6).
 *
 * Records are also mirrored to stdout behind a fixed marker, because inside a
 * sandbox the trace file may not be reachable afterwards.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface TraceDecision {
	from_model: string | null;
	to_model: string | null;
	effort: string | null;
	switched: boolean;
	blocked_by?: string | null;
	wanted_model?: string | null;
	mandatory?: boolean;
}

export interface TraceEngineOutput {
	model: string;
	effort: string | null;
	confidence: number;
	reason: string;
}

export interface TraceEstimate {
	prefix_tokens: number;
	seconds_since_last_call: number;
	cache_ttl_s: number;
	cache_warm: boolean;
	stay_cost: number;
	switch_cost: number;
	stay_cost_per_call?: number;
	switch_cost_per_call?: number;
	unit: string;
	break_even_calls?: number | null;
	never_breaks_even?: boolean;
	cold_cache_reason?: string | null;
	prices_are_stand_in?: boolean;
	cache_observed?: boolean;
	/** The target's own cache state, which decides read vs write on a switch (G20). */
	target_cache_warm?: boolean;
	target_last_used_s?: number | null;
}

export interface TraceReportedUsage {
	cache_read: number;
	cache_write: number;
	uncached_input: number;
	output: number;
	cost_usd: number | null;
	/** Per-call wall clock in ms (FIX 1). Absent/null on historic traces. */
	latency_ms?: number | null;
}

export interface TraceProviderError {
	code: number;
	provider_name?: string | null;
	provider_error_code?: string | null;
	limit_source?: string | null;
	retry_after_s?: number | null;
}

export interface TraceRecord {
	ts: string;
	task_id: string | null;
	session_id: string | null;
	call_index: number;
	level: string;
	policy_version: string;
	engine: string | null;
	engine_input: Record<string, unknown>;
	engine_output: TraceEngineOutput | null;
	rule_fired: string | null;
	decision: TraceDecision | null;
	estimate: TraceEstimate | null;
	reported_usage: TraceReportedUsage | null;
	provider_error: TraceProviderError | null;
	retry_count: number;
	task_outcome: string | null;
}

export const TRACE_STDOUT_MARKER = "COPPERLINE_TRACE";

/** Field order matches the schema in traces/README.md, so lines are easy to eyeball. */
const FIELD_ORDER: (keyof TraceRecord)[] = [
	"ts",
	"task_id",
	"session_id",
	"call_index",
	"level",
	"policy_version",
	"engine",
	"engine_input",
	"engine_output",
	"rule_fired",
	"decision",
	"estimate",
	"reported_usage",
	"provider_error",
	"retry_count",
	"task_outcome",
];

export interface TraceWriterOptions {
	file?: string | null;
	taskId?: string | null;
	sessionId?: string | null;
	policyVersion: string;
	/** Set null to suppress the stdout mirror (used by tests). */
	stdoutMarker?: string | null;
	/** Injectable for deterministic tests. */
	now?: () => string;
}

export class TraceWriter {
	private file: string | null;
	private taskId: string | null;
	private sessionId: string | null;
	private policyVersion: string;
	private stdoutMarker: string | null;
	private now: () => string;
	private memory: TraceRecord[] = [];

	constructor(opts: TraceWriterOptions) {
		this.file = opts.file ?? null;
		this.taskId = opts.taskId ?? null;
		this.sessionId = opts.sessionId ?? null;
		this.policyVersion = opts.policyVersion;
		this.stdoutMarker = opts.stdoutMarker === undefined ? TRACE_STDOUT_MARKER : opts.stdoutMarker;
		this.now = opts.now ?? (() => new Date().toISOString());
	}

	setSessionId(id: string | null): void {
		this.sessionId = id;
	}

	setTaskId(id: string | null): void {
		this.taskId = id;
	}

	write(partial: Partial<TraceRecord> & { call_index: number; level: string }): TraceRecord {
		const record: TraceRecord = {
			ts: this.now(),
			task_id: this.taskId,
			session_id: this.sessionId,
			call_index: partial.call_index,
			level: partial.level,
			policy_version: this.policyVersion,
			engine: partial.engine ?? null,
			engine_input: partial.engine_input ?? {},
			engine_output: partial.engine_output ?? null,
			rule_fired: partial.rule_fired ?? null,
			decision: partial.decision ?? null,
			estimate: partial.estimate ?? null,
			reported_usage: partial.reported_usage ?? null,
			provider_error: partial.provider_error ?? null,
			retry_count: partial.retry_count ?? 0,
			task_outcome: partial.task_outcome ?? null,
		};

		// Reorder so the serialized line follows the documented schema.
		const ordered: Record<string, unknown> = {};
		for (const key of FIELD_ORDER) ordered[key] = record[key];
		const line = JSON.stringify(ordered);

		this.memory.push(record);
		if (this.stdoutMarker) console.log(`${this.stdoutMarker} ${line}`);
		if (this.file) {
			try {
				mkdirSync(dirname(this.file), { recursive: true });
				appendFileSync(this.file, line + "\n");
			} catch (err) {
				// Tracing must never break a run; the stdout mirror is already out.
				console.error(`[copperline] trace write failed (${this.file}): ${String(err)}`);
			}
		}
		return record;
	}

	all(): TraceRecord[] {
		return [...this.memory];
	}

	/** Decisions only — what /route explains. */
	decisions(): TraceRecord[] {
		return this.memory.filter((r) => r.decision !== null && r.engine !== null);
	}

	/**
	 * Switches actually made by the router. Excludes provider-error records so
	 * a forced retry can never be counted as a routing switch.
	 */
	switches(): TraceRecord[] {
		return this.memory.filter((r) => r.decision?.switched === true && r.provider_error === null);
	}

	blockedSwitches(): TraceRecord[] {
		return this.memory.filter((r) => (r.decision?.blocked_by ?? null) !== null);
	}
}

/** Shape check used by tests and by scripts/replay.ts. */
export function validateTraceRecord(value: unknown): string[] {
	const problems: string[] = [];
	if (value === null || typeof value !== "object") return ["record is not an object"];
	const r = value as Record<string, unknown>;
	for (const key of FIELD_ORDER) {
		if (!(key in r)) problems.push(`missing field: ${key}`);
	}
	if (typeof r.ts === "string" && Number.isNaN(Date.parse(r.ts as string))) problems.push("ts is not a parsable timestamp");
	if (typeof r.call_index !== "number") problems.push("call_index must be a number");
	if (typeof r.retry_count !== "number") problems.push("retry_count must be a number");
	if (typeof r.policy_version !== "string" || r.policy_version === "") problems.push("policy_version must be a non-empty string");
	return problems;
}
