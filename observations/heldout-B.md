# Held-out B error collection — Step 2 (2026-12-12)

**B's tasks are no longer clean held-out.** B ran the same 5 task ids as A
(cheap model, routing off, 50 turns, policy 0.19.0). The background chain
was stopped by the owner at task 4, so B has 3 finished tasks, 1 killed
task, and 1 task that never started. This file diagnoses the finished
tasks from the traces. Task 5 (ytmusicapi-909) never ran on B.

B result so far: **0 of 3 finished tasks passed.** All rewards 0.
Provider errors: 0 in all 3. `cap_tool_result` records: 0 in all 3.
Cost from each `result.json`: B1 $0.0575, B2 (see result.json), B3 (see
result.json).

## Task B1 — hermes-webui-330 (runs/B/2026-12-12__16-45-24)

- Reward 0. Calls 16 (receipt). Tools: read 8, grep 4, edit 3, ls 3,
  write 1, find 1, bash 1.
- Edits: 3 edit calls + 1 write. The edits replaced text.
- Stopped by: the model itself. Session last message stop reason `stop`
  with a final answer; the last thinking was about recursion in the
  edited code. No harness stop.
- Errors: 1 rejected call — bad JSON (`Failed to parse tool call
  arguments as JSON`), recovered at attempt 1, consecutive 1
  (trace line 2057). `budget_exhausted`: 0. Max consecutive: 1.
  Provider errors: 0. Caps: 0.
- Grep failed 3 times: `ripgrep (rg) is not available and could not be
  downloaded`. One `find` call also ran (fd missing in container).
- Verifier: 5 failed, 3 passed. Failure: `KeyError: 'system'` at
  `/testbed/api/onboarding.py:422` — the edit's logic, not a crash.
- Verdict: **MODEL LIMIT.** The harness recovered from the one bad
  JSON. The model stopped itself with a final answer. The edit itself
  failed the tests.

## Task B2 — pyinfra-1679 (runs/B/2026-12-12__17-01-49)

- Reward 0. Calls 8 (receipt). Tools: read 2, grep 3, edit 2, bash 3,
  ls 1, find 1, write 1.
- Edits: 2 edit calls, both replaced text, in
  `src/pyinfra/connectors/sshuserclient/client.py`.
- Stopped by: the model itself. Last message stop reason `stop`; final
  thinking: "Let's run tests? No. Let's provide final answer."
- Errors: 1 rejected call — the model called a tool `search` that does
  not exist (trace line 5479, recovered, consecutive 1).
  `budget_exhausted`: 0. Max consecutive: 1. Provider errors: 0.
- Grep failed 2 times (ripgrep missing).
- Verifier: 3 failed, 10 passed. Failures: `assert None == 12` and
  `assert None == 5` in `test_sshuserclient.py` — the edited getter
  returned the wrong value.
- Verdict: **MODEL LIMIT.** The model declined to run its own tests
  and stopped. The edit was incomplete on its merits.

## Task B3 — copier-2646 (runs/B/2026-12-12__17-04-23)

- Reward 0. Calls 11 (receipt). Tools: read 4, grep 5, edit 2, ls 3,
  bash 1, find 1, write 1.
- Edits: 2 edit calls.
- Stopped by: the model itself. Last stop reason `stop`. No recovery
  records at all.
- Errors: 0 rejected calls in the trace. `budget_exhausted`: 0.
  Max consecutive: 0. Provider errors: 0. Caps: 0.
- Grep failed 2 times (ripgrep missing).
- Verifier: collection ERROR — `IndentationError: unexpected indent`
  while loading conftest. The edit broke the syntax of a file.
- Verdict: **MODEL LIMIT.** No harness error stopped this run. The
  model edited, broke indentation, and stopped. The verifier could
  not even collect the tests.

## Task B4 — fusesoc-776 (runs/B/2026-12-12__17-13-12) — KILLED

- Not finished. The owner stopped the chain during this task
  (container killed with the chain). No `result.json`, no verifier
  reward. This task is **incomplete evidence, not a result**.
- Trace up to the kill: calls 16 (receipt). Tools: edit 6, read 6,
  ls 3, grep 2, bash 1, find 1, write 1. 2 rejected calls recovered:
  1 channel leak (`ls<|channel|>commentary`, line 7489) and 1 grep
  schema error (missing `pattern`, line 7628). Max consecutive 1.
  1 grep failed (ripgrep missing).
- Verdict: **missing** — killed before finishing. Do not count it.

## Task B5 — ytmusicapi-909

- Never ran on B (the chain was stopped at task 4). **Missing.**

## Combined harness-bug causes from A + B

| # | Cause | Tasks hit | Evidence |
|---|---|---:|---|
| 1 | grep tool fails in container: no ripgrep, no download | A 5/5, B 3/3 finished (8 of 8) | `ripgrep (rg) is not available and could not be downloaded`: A 21 failed grep results; B1 3, B2 2, B3 2 (B4 killed: 1 so far). Same text in every task. |
| 2 | recovery budget counts all errors in the run; good calls do not reset it | A 2/5 (tasks 1, 5 stopped by `budget_exhausted`); B 0/3 | A trace: `recovery:budget_exhausted` twice in each of A1, A5. B max consecutive was 1 in every task, so the budget never fired on B. |
| 3 | find tool needs fd, which is also missing (same download path) | A 1 (task 5 find), B 3+ (B1, B2, B3 each called find once) | find calls present in sessions; fd missing in container (Pi `ensureTool("fd")` needs download). Fallback behaviour was not traced before 0.20.0. |

## Already fixed in 0.20.0 (not yet run on A or B)

- Cause 1 + 3: plugin registers its own `grep`/`find` tools (Fix A).
  Without rg/fd they fall back to system `grep -rn` / `find`. Backend
  is logged per call. Proven on the tuning task (reward 1) and on one
  A task (task 1: grep backend `grep` on all 5 calls, 0 failed greps).
  See `observations/E22-grep-fallback-budget.md`.
- Cause 2: a successful tool call resets the error counters (Fix B).
  Cap stays 6 consecutive errors. **Note:** a separate policy cap,
  `max_consecutive_retries: 3`, is unchanged and stopped task 1 in the
  Step 3 check after 3 bad-JSON replies in a row. Whether to change
  that cap is an owner decision, not yet made.

Verdicts so far: A — HARNESS BUG 2, MODEL LIMIT 3. B finished tasks —
HARNESS BUG 0, MODEL LIMIT 3 (all 3 model limits, but the grep tool
failure wasted calls in all of them).

No fix was made in this step. Shared `vendor/` was synced to 0.20.0
after the chain stopped; full suite 227 pass.
