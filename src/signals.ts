/**
 * In-run signals that argue for a stronger or cheaper model.
 *
 * Thresholds are NOT defined here — they come from policy.yaml and are passed
 * in (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)). This file only counts things and reports which named
 * conditions are currently met.
 *
 * Hysteresis lives in the reset behaviour: after a step-up is applied the
 * counters that fired are cleared, so the same evidence cannot push the model
 * up twice. Without that, one bad patch of a run would ratchet straight to the
 * top tier.
 */

export interface SignalThresholds {
	failed_commands_in_a_row: number;
	failing_test_runs_in_a_row: number;
	same_file_edits: number;
	turns_without_progress: number;
}

export interface SignalSummary {
	/** Conditions that fire on first occurrence. */
	immediate: string[];
	/** Hysteresis conditions whose thresholds are currently met. */
	hysteresisMet: string[];
	cleanTurns: number;
	/** Turns that changed code or ran the tests (see requireEditOrTest). */
	turnsWithRealWork: number;
	counters: {
		failedCommandsInARow: number;
		failingTestRunsInARow: number;
		maxEditsToOneFile: number;
		turnsWithoutProgress: number;
	};
}

export class Signals {
	private failedCommandsInARow = 0;
	private failingTestRunsInARow = 0;
	private turnsWithoutProgress = 0;
	private cleanTurns = 0;
	private editCounts = new Map<string, number>();
	private immediate = new Set<string>();
	/** Any failure seen during the current turn, used to judge turn cleanliness. */
	private turnHadFailure = false;
	/** An edit landed during the current turn (any tool, any path). */
	private turnHadEdit = false;
	/** The tests were run during the current turn. */
	private turnHadTestRun = false;
	/** Edits and test runs seen on this task, for the "no evidence yet" rule. */
	private editsTotal = 0;
	private testRunsTotal = 0;
	private turnsWithRealWork = 0;

	// Declared explicitly rather than as a constructor parameter property:
	// Node's --experimental-strip-types runs in strip-only mode and rejects
	// those, and the extension must load without a build step.
	private thresholds: SignalThresholds;
	/**
	 * When true, only an edit or a test run counts as progress. Reading files
	 * and grepping is investigation, not progress (policy.progress).
	 */
	private requireEditOrTest: boolean;

	constructor(thresholds: SignalThresholds, opts: { requireEditOrTest?: boolean } = {}) {
		this.thresholds = thresholds;
		this.requireEditOrTest = opts.requireEditOrTest === true;
	}

	recordCommand(ok: boolean): void {
		if (ok) {
			this.failedCommandsInARow = 0;
		} else {
			this.failedCommandsInARow++;
			this.turnHadFailure = true;
		}
	}

	recordTestRun(passed: boolean): void {
		this.turnHadTestRun = true;
		this.testRunsTotal++;
		if (passed) {
			this.failingTestRunsInARow = 0;
		} else {
			this.failingTestRunsInARow++;
			this.turnHadFailure = true;
		}
	}

	recordEdit(path: string): void {
		const key = path.replace(/\\/g, "/");
		this.editCounts.set(key, (this.editCounts.get(key) ?? 0) + 1);
		this.turnHadEdit = true;
		this.editsTotal++;
	}

	/**
	 * A file changed through bash (sed -i, a redirect, a patch) rather than the
	 * edit tool. No path, so it must not count towards same_file_edits, but it
	 * is still real work.
	 */
	recordFileChange(): void {
		this.turnHadEdit = true;
		this.editsTotal++;
	}

	recordInvalidToolCall(): void {
		this.immediate.add("invalid_tool_call");
		this.turnHadFailure = true;
	}

	recordBrokenOutputFormat(): void {
		this.immediate.add("broken_output_format");
		this.turnHadFailure = true;
	}

	/**
	 * Close a turn.
	 *
	 * `activity` is the harness view of the turn: it produced tokens and a tool
	 * call worked. That is NOT the same as progress. Measured 2026-12-12
	 * (`runs/tuning/Best/2026-12-12__13-06-55`): a run made 19 successful read
	 * and grep calls and no code change at all. Counting that as progress let
	 * the router step strong->cheap after 3 read-only turns, and kept
	 * turns_without_progress at 0 in a run that never edited anything, so the
	 * step-up that exists for a stuck agent never fired.
	 *
	 * With `requireEditOrTest` on (policy.progress), progress means an edit or
	 * a test run, and a clean turn only starts counting once the task has shown
	 * some real work.
	 */
	endTurn(activity: boolean): void {
		const realWork = this.turnHadEdit || this.turnHadTestRun;
		const progressed = this.requireEditOrTest ? realWork : activity;
		if (progressed) this.turnsWithoutProgress = 0;
		else this.turnsWithoutProgress++;
		if (realWork) this.turnsWithRealWork++;

		if (this.turnHadFailure || !activity) this.cleanTurns = 0;
		else if (this.requireEditOrTest && this.editsTotal === 0 && this.testRunsTotal === 0) {
			// No code change and no test run yet: nothing shows the task is
			// going well, so a cheap model has not earned a step-down.
			this.cleanTurns = 0;
		} else this.cleanTurns++;
		this.turnHadFailure = false;
		this.turnHadEdit = false;
		this.turnHadTestRun = false;
	}

	private maxEdits(): number {
		let max = 0;
		for (const n of this.editCounts.values()) if (n > max) max = n;
		return max;
	}

	summary(): SignalSummary {
		const met: string[] = [];
		const t = this.thresholds;
		if (t.failed_commands_in_a_row > 0 && this.failedCommandsInARow >= t.failed_commands_in_a_row) met.push("failed_commands_in_a_row");
		if (t.failing_test_runs_in_a_row > 0 && this.failingTestRunsInARow >= t.failing_test_runs_in_a_row) met.push("failing_test_runs_in_a_row");
		if (t.same_file_edits > 0 && this.maxEdits() >= t.same_file_edits) met.push("same_file_edits");
		if (t.turns_without_progress > 0 && this.turnsWithoutProgress >= t.turns_without_progress) met.push("turns_without_progress");
		return {
			immediate: [...this.immediate],
			hysteresisMet: met,
			cleanTurns: this.cleanTurns,
			turnsWithRealWork: this.turnsWithRealWork,
			counters: {
				failedCommandsInARow: this.failedCommandsInARow,
				failingTestRunsInARow: this.failingTestRunsInARow,
				maxEditsToOneFile: this.maxEdits(),
				turnsWithoutProgress: this.turnsWithoutProgress,
			},
		};
	}

	/** Hysteresis: the evidence that caused a step-up is spent. */
	onStepUpApplied(): void {
		this.failedCommandsInARow = 0;
		this.failingTestRunsInARow = 0;
		this.turnsWithoutProgress = 0;
		this.editCounts.clear();
		this.immediate.clear();
		this.cleanTurns = 0;
	}

	/** A step-down consumes its clean turns, so the next one must be earned. */
	onStepDownApplied(): void {
		this.cleanTurns = 0;
	}

	/**
	 * Fresh counters for a fresh context (level-2 routing, src/subtask.ts).
	 * A sub-task starts from its written spec, not from the parent's
	 * failures, so the counters that argued for the parent's model must not
	 * be inherited. Thresholds and the progress rule are session policy and
	 * are kept; only the evidence resets.
	 */
	reset(): void {
		this.failedCommandsInARow = 0;
		this.failingTestRunsInARow = 0;
		this.turnsWithoutProgress = 0;
		this.cleanTurns = 0;
		this.editCounts.clear();
		this.immediate.clear();
		this.turnHadFailure = false;
		this.turnHadEdit = false;
		this.turnHadTestRun = false;
		this.editsTotal = 0;
		this.testRunsTotal = 0;
		this.turnsWithRealWork = 0;
	}
}
