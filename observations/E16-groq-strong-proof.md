# E16 — Groq strong model back as strong (policy 0.16.0, 2026-12-12)

Owner decision: go back to the Groq strong model (`openai/gpt-oss-120b`) and
run tasks to make sure it can perform, then move on. So strong is Groq 120B
again (policy 0.16.0), cheap stays Groq 20B. The free Nemotron strong
(0.13.0–0.15.0) is replaced. Pool is one provider again (G32 open).

One tuning task only: `runs/tuning/Best/2026-12-12__13-57-24`
(`swe-rebench/macbre__sql-metadata-553`, Best, routing on, starts on strong).
No held-out task ran.

## Result

- 15 tool calls in `pi.txt` (bash 4, read 11). Edit-like calls: **0**.
- 20 provider replies, all strong. 21 usage records, all `openai/gpt-oss-120b`.
  0 switches. 0 provider error codes. 5 recovery records (channel leaks on
  this Harmony model; recovery fired, run finished).
- Router behaved as fixed in 0.15.0: `clean_turns` stayed 0,
  `turns_without_progress` climbed to 21, `step_up:turns_without_progress`
  fired from call 4 (no switch: already top tier).
- Reward **0**. 1 of 2 tests passed. The failing test is the task's original
  bug (`['foo_table', 'bar']`), because no edit was made.
- `result.json` cost: $0.0350 (Groq list prices; real Developer-plan spend).

## What this proves

The Groq strong model behaves the same way on this task as the free Nemotron
and the cheap 20B: it reads, it never edits, it hits the 20-turn limit. So the
"no edit" problem is not the strong model's identity. It is the agent loop:
20 turns are spent investigating, and no edit step happens.

Pool note: price gap is now 0.33/0.17 ≈ 1.9x input, 0.71/0.36 ≈ 2.0x output.
Both gaps are below the 3x rule (G32). One provider. This is the old 0.8.0
pool shape. Any held-out run on this pool would need the owner and program
team decision recorded in G32 first.

Evidence: `runs/tuning/Best/2026-12-12__13-57-24/agent/pi.txt`,
`verifier/report.json`, lines after 1217 in `traces/harbor/Best/decisions.jsonl`.
