# G15 — Do the step-up signals actually fire against real Pi output?

**Question:** the signals were unit-tested against synthetic inputs, but the
code that feeds them reads Pi's tool names and output text heuristically. G15
flagged that as unverified and, worse, silent: if the heuristic misses, step-up
simply never fires and the router looks stable while being blind.

**Method:** a fixture with a repeatably failing test
(`fixtures/g15/sum.mjs` returns `a + b + 1`), and a task that asks for the test
to be run twice with **no edits**, so two consecutive test failures are the only
thing that could explain a step-up. Started on the cheap tier so a step-up is
visible. Traces: `raw/G15-signal-trace.jsonl`, `raw/G15-signal-fix.jsonl`.

**Date:** 2026-12-08 · **Requests spent:** 12 (cap was 12)

## Result: the pipeline fires, but it was labelling the wrong signal

A step-up did fire from real Pi output, end to end:

```
[call] call=2 cheap->mid sw=True rule=step_up:failed_commands_in_a_row
       counters={failedCommandsInARow: 2, failingTestRunsInARow: 0, ...}
```

So signals -> engine -> policy -> `setModel` -> trace works against a live
provider. **But the signal was misidentified.** The task ran
`node --test sum.test.mjs` twice; that should have raised
`failing_test_runs_in_a_row`, and `failingTestRunsInARow` stayed 0 while
`failedCommandsInARow` climbed to 2.

### Bug: the command text was never readable

`src/index.ts` read `event.args.command` in `tool_execution_end`. Pi documents
that event as carrying only `toolCallId`, `toolName`, `result` and `isError` —
`args` is carried by `tool_execution_start`, and the built-in bash tool's input
is documented as `event.input` of shape `{command, timeout?}`.

So the command string was always `""`, `TEST_HINT` never matched, and every
test run was filed as a generic command failure. **This is exactly the silent
failure G15 predicted**: the counters still moved, so nothing looked broken, but
the router was reasoning about the wrong evidence. A policy that treats test
failures differently from command failures would have been acting on noise.

Fixed by capturing arguments at `tool_execution_start` keyed by `toolCallId`,
preferring `event.input`, and — importantly — **refusing to classify when the
command text is unreadable** rather than defaulting to "command failure".

Verified after the fix (`raw/G15-signal-fix.jsonl`), one test run:

```
call=1 failingTestRuns=1 failedCommands=0 rule=hold:cheap
```

The right counter now moves, and the wrong one stays still.

### Second bug: clean turns accumulated during an outage

The same trace shows:

```
[call] call=5 strong->mid sw=True rule=step_down:clean_turns=3
```

A step-**down** fired while every provider call was 429ing. A turn in which no
call returned any tokens was being counted as a clean turn, so `clean_turns`
climbed through the outage and earned a step-down that nothing had earned.
Fixed: a turn only counts as progress if some call in it actually produced
tokens. **This fix is not yet verified end-to-end** (G21).

## What is now established

- The signal path works against real Pi output, not just in unit tests.
- `failing_test_runs_in_a_row` is correctly detected after the fix.
- Not yet observed firing against live output: `same_file_edits`,
  `turns_without_progress`, `invalid_tool_call`, `broken_output_format`. G15
  stays open for those, narrowed to the four.

## Limits

- One fixture, one task shape, free tier. The mid tier (particle) 429'd through
  most of the run, so the post-step-up behaviour was never exercised.
- `invalid_tool_call` detection still relies on matching phrases like "invalid
  argument" in result text, which is a guess about wording and has never
  matched anything real.
