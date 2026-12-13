# E17 — 50 steps test (policy 0.16.0, 2026-12-12)

Question: does the agent edit if it gets 50 steps instead of 20?

Run: `runs/tuning/Best/2026-12-12__14-04-24`
(`swe-rebench/macbre__sql-metadata-553` only, Best, Groq strong, MAX_TURNS=50
passed as agent kwarg). Config proves `max_turns: 50` reached Harbor.
No held-out task ran.

## What happened

The run still stopped at 20 calls. Receipt: `calls: 20`. Not the step limit.

- 13 tool calls in `pi.txt` (bash 4, read 9). Edit-like: **0**.
- 20 provider replies, all strong. $0.0259.
- 6 recovery records, 2 `recovery:budget_exhausted`. Last error:
  `attempted to call tool 'grep' which was not in request.tools`.
  The model invented a tool that does not exist. Recovery asked it to retry
  with a real tool 6 times. The budget ran out. Pi settled the agent.
- Reward **0**. 1 of 2 tests passed. No edit, so the original bug remains.

## Meaning

50 steps were available. The agent died at call 20 on bad tool calls, before
steps ran out. More steps do not help this task. The limit that binds is tool
discipline, not turns. The model reads, then invents tools (`grep`,
`commentary`), recovery burns its budget, the run ends.

Next lever is not steps. It is the instruction (tell it to edit, then test)
or a model with clean tool calls. Note: E16's 20-step run on the same model
and task also made 0 edits, with 5 recoveries. Two runs, same result.

Evidence: `runs/tuning/Best/2026-12-12__14-04-24/agent/pi.txt`,
`verifier/report.json`, `config.json` (`max_turns: 50`), lines after 1303 in
`traces/harbor/Best/decisions.jsonl`.
