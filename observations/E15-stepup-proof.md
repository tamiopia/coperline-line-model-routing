# E15 step-up proof — real switch (policy 0.15.0, 2026-12-12)

Question: the 13-30-17 proof showed `step_up:turns_without_progress` firing on a
run that already sat on the top tier, so no switch could be seen. Does a real
switch happen when the run starts below the top tier?

Run: `runs/tuning/BestCheap/2026-12-12__13-39-56`
(`swe-rebench/macbre__sql-metadata-553` only, routing on, session starts on the
cheap model). `BestCheap` is a tuning-only config added for this proof; its
output goes to `runs/tuning/` and its trace to `traces/harbor/BestCheap/`, so it
cannot reach RESULTS.md. No held-out task ran.

## What happened

- 20 tool calls, all `read` and `bash`. Edit-like calls: **0**.
- Decisions 0-3: `hold:cheap`. `turns_without_progress` = 0, 1, 2, 3.
- **Decision 4: `step_up:turns_without_progress`, cheap -> strong,
  `switched=true`.** One `model_select` record: `cheap->strong (source:set)`.
- Model sequence by usage record: `CCCC` then 17 x `S`.
  Cheap: 4 requests. Strong: 17. Total provider replies: 20.
- Receipt: `switches: 1, calls: 20, models_used: [cheap, strong]`.
- After the switch the counter resets (hysteresis), then climbs again and the
  rule fires at call 8 onward with `switched=false`, because the run is now on
  the top tier. `clean_turns` never left 0, so no step down followed.
- No provider error codes. No recovery record.

## Reward and free use

- Reward **0**. 1 of 2 tests passed. The failing test is the task's original
  bug (`['foo_table', 'bar']`), because the agent never edited, on either
  model.
- Free-account use: **17 requests** of the 50/day limit.
- Provider cost in `result.json`: $0.00150959 (Groq cheap calls; the free
  strong calls cost $0). Real spend is that Groq figure only.

## What this proves and what it does not

Proves: with no edit and no test run, the router detects a stuck agent at 4
turns and makes a real cheap -> strong switch, and the switch takes effect on
the next call (E4). The progress fix works end to end.

Does not prove: that a switch improves the score. Both models spent the whole
20-call budget reading. The switch was right and the task still failed.

Evidence: `runs/tuning/BestCheap/2026-12-12__13-39-56/agent/pi.txt`,
`verifier/report.json`, `traces/harbor/BestCheap/decisions.jsonl`.
