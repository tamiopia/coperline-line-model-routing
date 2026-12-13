# E15 proof run — progress fix (policy 0.15.0, 2026-12-12)

Run: `runs/tuning/Best/2026-12-12__13-06-55` replaced by
`runs/tuning/Best/2026-12-12__13-30-17` (Best, `swe-rebench/macbre__sql-metadata-553`
only). No held-out task ran.

## What the old code did (13-06-55)

- 3 read-only turns counted as clean.
- At call 3: `step_down:clean_turns=3`, strong -> cheap.
- `turns_without_progress` stayed at 0 in a run with no edit at all.
- The weak model then had 18 of the 20 calls.

## What the new code did (13-30-17)

- 20 tool calls, all `read` or `bash`. Edit-like calls: **0**.
- `clean_turns` stayed at 0 at every decision. No step down happened.
- `turns_without_progress` climbed 0 -> 21.
- At call 4 the rule `step_up:turns_without_progress` fired and kept firing.
- **But it switched nothing.** The run started on the strong model, which is
  the top tier. A step up from the top tier has nowhere to go, so
  `switched=false` and the model stayed put. The trace shows the signal being
  seen and correctly ignored.

So the two questions separate:

1. *Does Best stay on strong?* **Yes.** 21 usage records, all strong.
   0 switches. Compare 13-06-55, where cheap had 18 of 20 calls.
2. *Does a step up fire when no edit happens?* **The rule fires, the switch
   does not and cannot.** A run that starts on the top tier cannot step up
   further. The proof shows the detection works; it cannot show a move.
   To prove a move, the run would have to start on cheap, which Best does not
   do (it starts on strong and only comes down).

## Cost of the proof

- 20 provider replies, all strong (free Nemotron, OpenRouter).
- Free-account use: **21 requests** of the 50/day limit.
- No provider error codes. No recovery record.
- Reward **0**. The verifier still reports the task's original failing test
  (`test_alter_table_indices_key` FAILED, 1 of 2 passed) because, again, no
  edit was made. The progress fix changes routing only; it cannot make the
  model write code.
- Provider cost in `result.json` is `null` this time; the stand-in estimate
  is not money spent.

Evidence: `runs/tuning/Best/2026-12-12__13-30-17/agent/pi.txt`,
`verifier/report.json`, and lines after 1137 in
`traces/harbor/Best/decisions.jsonl`.
