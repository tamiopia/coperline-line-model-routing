# E15 — Why no fix was written at all (2026-12-12)

Question: two models "wrote the same wrong fix" on the tuning task
`swe-rebench/macbre__sql-metadata-553`. Which fix, and why was it wrong?

Answer: **neither model wrote any fix.** The claim was wrong, and the raw logs
say so.

## What the logs show

Every `pi.txt` under `runs/` was scanned for edit-like calls: the `edit` and
`write` tools, `sed -i`, redirects, `tee`, `patch` and `apply_patch`.

| Runs scanned | Edit-like calls found |
| --- | --- |
| 40 (A, B, Best, tuning) | 1 (`runs/Best/2026-12-12__12-18-22`, pyinfra) |

On this tuning task: 0 edits in every run, including
`2026-12-12__11-53-00` (20 calls), `12-36-29` (14), `12-56-37` (14) and
`13-06-55` (19).

So the verifier result is the task's ORIGINAL failing test, untouched:

```
FAILED test/test_alter.py::test_alter_table_indices_key
  AssertionError: assert ['foo_table', 'bar'] == ['foo_table']
```

`['foo_table', 'bar']` is what the unmodified parser returns for
`ALTER TABLE foo_table ADD KEY bar (x)`: it treats the key column as a table.
That is the bug in the task text, not a failed attempt to fix it.

## Why the models never edited

- `13-06-55`: 19 tool calls, all `read`, `find`, `grep` and `sed -n` (reads).
  The thinking text at call 14 has the right hypothesis: "the token is likely
  being identified as potential_table_name for columns". It never reached an
  edit. Call 21 was `This operation was aborted` (the 20-turn cap).
- The same loop appears in every run: repeated greps for the same string
  (`#3` and `#4` are identical in `12-56-37`), re-reading the same line ranges.
- The tool list did reach the model (`read`, `bash`, `edit`, `write`), so this
  is not a missing-tool bug. It is the model spending the whole budget on
  investigation of a 1,000-line parser.

## What the router contributed

Two defects, both in our own progress definition (fixed in policy 0.15.0):

1. `13-06-55` decision trace, call 3: `step_down:clean_turns=3` moved
   strong -> cheap after **three read-only turns**. Reading counted as a clean
   turn, so the router left the strong model during discovery, and the weaker
   model had 18 of the 20 calls.
2. `turns_without_progress` stayed at 0 for the whole run even though no code
   changed in 20 calls, because a successful read reset it. The step-up that
   exists for a stuck agent never fired.

Raw evidence: `runs/tuning/Best/2026-12-12__13-06-55/` (`agent/pi.txt`,
`verifier/report.json`) and `traces/harbor/Best/decisions.jsonl`.
