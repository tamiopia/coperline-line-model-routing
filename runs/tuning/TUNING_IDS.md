# Tuning task ids

Self-chosen task ids used for tuning and smoke runs. **Recorded before the run
that uses them**, so a convenient result can never be retro-fitted to a task
chosen afterwards.

These are **not** held-out ids. Held-out ids arrive Friday and go in
`HELDOUT.md`, committed unchanged. Never tune, test or debug on those ids.
Nothing in `runs/tuning/` may appear in RESULTS.md.

## Dataset

`swe-rebench/swe-rebench-leaderboard@latest`, downloaded 2026-12-09 with
`harbor download swe-rebench/swe-rebench-leaderboard@latest`. 860 tasks, all
labelled `difficulty = "medium"` — there is no "easy" subset to pick from.

## Ids

| # | Task id | Why chosen | Recorded |
|---|---|---|---|
| T1 | `hello-world/hello-world` | Harbor's own smoke task; used for STEP D to prove the extension loads inside a Harbor container. Not a routing result. | 2026-12-09, before STEP D |
| T2 | `swe-rebench/macbre__sql-metadata-553` | Smallest of the 860 on disk (25 KB) with a 346-byte instruction, so the least likely to exhaust a free-tier budget. `sql-metadata` is a small pure-Python library. Its `task.toml` sets `verifier.timeout_sec = 3000` and `agent.timeout_sec = 3000`, so the 120 s verifier timeout that broke STEP D (G28) does not apply. | 2026-12-09, before STEP E |

### T2 details, read from the task before running

- instruction: `ALTER TABLE ... ADD KEY ...` is parsed with the columns counted
  as tables, while `ADD INDEX` gives one table. A parser bug with a clear,
  checkable expected result.
- category `debugging`, tags `debugging`, `swe-rebench`
- environment: `cpus = 1`, `memory = 8G`, `storage = 16G`,
  `build_timeout_sec = 1800`
- base image `swerebench/sweb.eval.x86_64.macbre_1776_sql-metadata-553:latest`
  — a pull of unknown size, which is the main risk on this connection given
  that the `node:22-bookworm` pull failed outright in Phase 0.
- source: `nebius/SWE-rebench-leaderboard::test/macbre__sql-metadata-553`

Chosen on size and timeout headroom only. The task was **not** run, inspected
for difficulty, or screened for a likely pass before being recorded here.
