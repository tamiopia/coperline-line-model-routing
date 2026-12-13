# E14 — Why recovery stopped retrying, and the fix

Date: 2026-12-12. Policy 0.11.0. Source evidence: the paid-plan Best run set
in `runs/Best/2026-12-12__11-57-20` to `2026-12-12__12-18-22` (five held-out
tasks, Developer plan) and `traces/harbor/Best/decisions.jsonl`. No new run
was made for this note. Held-out ids were read only to explain a harness
failure, not to tune routing (never tune, test or debug on held-out ids; tuning in runs/tuning/ only (rule 4)).

## What happened

Three of the five runs ended in `stopReason: error` on a bad tool call:

- pyinfra: 6 error stops, all "Failed to parse tool call arguments as JSON".
- copier: 6 error stops (unknown tool `grep`, `repo_browser.search`; bad JSON).
- fusesoc: 6 error stops (missing `command`; unknown tools `search`, `commentary`).

The trace shows recovery fired twice in each run (`tool_call_error#1`,
`tool_call_error#2`), then never again. Total recovery records in the whole
trace file: 10.

## Why

1. **The budget was one shared counter, capped at 2.** `max_retries_per_task: 2`
   covered both kinds. One retry was spent early, one mid-task. The next bad
   call had no budget left, so the run ended. Six bad calls met two retries.
2. **Pi already retries once by itself.** Each bad call appears twice in a
   row in `pi.txt`. Pi's agent-level retry (settings: `retry.maxRetries`
   default 3) spends the first repeat. Our recovery was the only second
   chance, and it ran out.
3. **An aborted run skips `agent_before_settle`.** Pi docs
   (extensions.md, run lifecycle): "An aborted run skips
   `agent_before_settle` and goes from `agent_end` to `agent_settled`."
   nesquena and ytmusicapi ended `aborted` at the 20-turn limit, so the
   tool-call handler never ran there. Recovery correctly does not retry
   `This operation was aborted` (a deliberate stop, E13). Those two runs
   needed more turns, not more retries.
4. **A refusal was silent.** When the budget ran out, no trace record said
   so. "Recovery never ran" and "recovery ran out" looked identical.

## The fix (code only, 2026-12-12)

- `src/recovery.ts`: budgets are now per kind.
  `tool_call_error_max_retries: 6`, `stream_abort_max_retries: 2`.
  `max_consecutive_retries: 3` stops a model that fails every time; a call
  that produces output resets the consecutive count, so recovery can help
  again later in a long task. The old single-counter call form still works.
- `src/index.ts`: uses the state object; a good call (output > 0) resets the
  consecutive run; a budget refusal now writes a `recovery` record with
  `outcome: "budget_exhausted"` and both counters.
- `src/policy.ts` + `policy/policy.yaml`: the three new keys, declared so
  the coverage test holds (policy and code must match; policy/policy.yaml is the single source of truth (rule 8)). POLICY.md regenerated.
- `test/recovery.test.ts`: three new tests (per-kind caps, consecutive cap
  and reset, fallback to the shared cap). No existing expected value changed.

Result: 184 tests pass, 0 fail (`node --experimental-strip-types --test
test/*.test.ts`). `gen_policy_md.ts --check` passes. Plugin copied to
`vendor/plugin`.

## What this does not prove

No run has exercised the new budget yet. The next tuning run must show:
bad calls recovered more than twice, a `budget_exhausted` record only after
the per-kind cap, and no loop when the model fails every time. Even then,
recovery only gives the model more chances; it does not make a weak model
write valid tool calls or correct fixes. That is the stronger-model plan
(`STRONG_MODEL_PLAN.md`).

## Proof run — 2026-12-12, tuning only

Run `runs/tuning/Best/2026-12-12__12-36-29` (Best, Developer plan,
`swe-rebench/macbre__sql-metadata-553` only). One tuning task, as agreed.
No held-out task ran.

- Calls: 17. Switches: 1. Provider error codes: none.
- One bad tool call type, three times in a row:
  `attempted to call tool 'bash<|channel|>commentary' which was not in request.tools`.
  Pi's own retry spent the first two. Our recovery fired once:
  `kind: tool_call_error, attempt: 1, max_attempts: 6, consecutive: 1`.
- The run then continued and ended with `stopReason: stop` — a normal
  finish, not an error end. Under the old shared cap the same pattern
  (recover, then fail again later) left nothing for the next failure.
- No `budget_exhausted` record: the budget never ran out, so that path
  stays proved by unit test only.
- Reward: 0. Verifier: 1 of 2 tests passed. Failure text:
  `assert ['foo_table', 'bar'] == ['foo_table']`. The model's fix was
  wrong. Recovery gives more chances; it does not make the fix correct.
- Harbor cost for the run: $0.012949 (101,497 in / 68,608 cache / 643 out).

## Free strong model run — 2026-12-12, tuning only

Run `runs/tuning/Best/2026-12-12__12-56-37` (Best, policy 0.13.0,
`swe-rebench/macbre__sql-metadata-553` only). Strong model was the free
`nvidia/nemotron-3-ultra-550b-a55b:free` on OpenRouter. No held-out task ran.

- Requests: 17 provider replies. Strong (free): 10. Cheap (Groq): 7.
  Switches: 3. Provider error codes: none (no 402, no 429).
- Tool errors: 6, all the same text — the model called a tool named
  `commentary` that does not exist in request.tools (Pi's own retry spent
  most of them). Recovery fired 2 times (`attempt 1 of 6`, then `attempt 2
  of 6`, `consecutive: 1` each). The run continued and ended
  `stopReason: stop`.
- Reward: 0. Verifier: 1 of 2 tests passed. Failure text:
  `assert ['foo_table', 'bar'] == ['foo_table']` — the same wrong fix as
  the Groq runs. Clean tool calls were not achieved; the model still
  invents tool names, though it finished the task instead of dying on them.
- Free-account use: 10 free requests of the 50/day limit. The paid
  stand-in cost in result.json ($0.003407) is an estimate; real spend $0.

## Channel-leak fix proof run — 2026-12-12 (policy 0.14.0)

Run `runs/tuning/Best/2026-12-12__13-06-55` (Best,
`swe-rebench/macbre__sql-metadata-553` only). No held-out task ran.

- Requests: 20 provider replies. Strong (free Nemotron): 3.
  Cheap (Groq): 18. Switches: 1. Provider codes: none.
- Channel leaks: **zero**. No `commentary` tool call was attempted.
  So the `channel_leak` recovery path did not fire in this run; there was
  nothing to prove it with. The path is proved by unit tests only (3 new
  tests in `test/recovery.test.ts`, 187 pass total).
- Other tool errors: 3x `Failed to parse tool call arguments as JSON`
  (generic `tool_call_error` kind). Recovery fired 1x
  (`attempt 1 of 6`, `consecutive: 1`, `intended_tool: null`), which Pi
  retried itself in part. The run then hit the 20-turn limit:
  4x `This operation was aborted` (turn limit), ended without a budget
  refusal trace.
- Reward: 0. Verifier: 1 of 2 tests passed. Same failed assertion:
  `assert ['foo_table', 'bar'] == ['foo_table']`. The models still
  write the same wrong fix; that is a model quality issue, not a
  tool-call channel issue.
