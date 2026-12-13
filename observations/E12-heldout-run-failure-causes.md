# E12 — Why the held-out runs did not finish or pass

Date: 2026-12-12. Evidence only. Every number below comes from the files in
`runs/`, read by `scripts/diagnose_runs.py`. No estimates.

Command:

```
PYTHONUTF8=1 python scripts/diagnose_runs.py
```

## Result of the scan

One "call" is one `usage` trace record. Error counts are assistant
`message_end` events that carry an `errorMessage`.

| Config | Task | Reward | Calls | Guard est. max | 413 | tool JSON | tool schema | connect timeout | socket closed | aborted |
|---|---|---|---|---|---|---|---|---|---|---|
| A | nesquena | 0 | 1 | - | 0 | 0 | 1 | 0 | 0 | 0 |
| A | pyinfra-dev | 0 | 4 | 7815 | 0 | 1 | 0 | 0 | 0 | 0 |
| A | olofk | missing | 5 | 9354 | 1 | 0 | 0 | 0 | 0 | 0 |
| A | copier-org | 0 | 7 | 7620 | 0 | 0 | 1 | 1 | 0 | 0 |
| A | olofk | 0 | 8 | 9333 | 1 | 0 | 0 | 0 | 0 | 0 |
| A | sigma67 | 0 | 5 | 9479 | 1 | 0 | 0 | 0 | 0 | 0 |
| B | nesquena | 0 | 4 | 6970 | 0 | 0 | 1 | 0 | 0 | 0 |
| B | pyinfra-dev | 0 | 4 | 4750 | 0 | 0 | 1 | 0 | 0 | 0 |
| B | copier-org | 0 | 7 | 5764 | 0 | 1 | 0 | 0 | 0 | 0 |
| B | olofk | 0 | 8 | 8608 | 1 | 0 | 0 | 0 | 0 | 0 |
| B | sigma67 | 0 | 10 | 10645 | 1 | 0 | 0 | 0 | 0 | 0 |
| Best | nesquena | 0 | 3 | 4853 | 0 | 1 | 0 | 0 | 0 | 0 |
| Best | pyinfra-dev | 0 | 2 | - | 0 | 0 | 1 | 0 | 0 | 0 |
| Best | copier-org | 0 | 10 | 8088 | 0 | 0 | 0 | 0 | 0 | 1 |
| Best | olofk | missing | 6 | 7149 | 0 | 0 | 0 | 1 | 0 | 1 |
| Best | sigma67 | 0 | 5 | 7545 | 0 | 0 | 0 | 0 | 0 | 1 |
| Best | olofk | 0 | 6 | 7229 | 0 | 0 | 0 | 0 | 1 | 1 |

The first `A olofk` row is the invalid attempt (machine failure, G33). The
last `Best olofk` row is the valid rerun. Both are listed because both are
files in `runs/`.

## The four causes, with the provider's own words

### 1. Tokens per minute (413) — 5 runs

```
413: {"message":"Request too large for model `openai/gpt-oss-120b` in
organization `...` on tokens per minute (TPM): Limit 8000, Requested 8073,
please reduce your message size and try again."}
```

Guard record from the same run, taken before the request:

```
"action":"wait","wait_ms":54433,"estimated_request_tokens":5816,
"limit_tokens_per_minute":8000
```

**The guard knew the window was tight and still sent a request of 8,073
tokens.** Its estimate (5,816) was 28% below the provider's count, so the
wait it chose was too short, and no cap fired. The largest estimates the
guard recorded in these runs were 8,608, 9,333, 9,354, 9,479 and 10,645 —
all above the 8,000 limit. A wait cannot fix a request that is itself over
the limit. This is a defect in the guard, not a task result. See G34.

### 2. Bad tool calls from the model — 5 runs (JSON), 7 runs (schema)

```
Tool call validation failed: parameters for tool bash did not match schema:
missing properties: 'command'

Failed to parse tool call arguments as JSON
```

The turn ends with no tool run and no code change. In `A nesquena` there was
one call in the whole run: output 0 tokens, no edit, 4 of 8 tests failed.
The same 4 tests failed in Best. See G35.

### 3. Network drop and abort — 4 runs (Best only)

```
Connection error.: other side closed (UND_ERR_SOCKET)
Request timed out.: Connect Timeout Error (attempted addresses: 104.18.38.236:443 ...)
This operation was aborted
```

`stopReason` was `aborted` 4 times in `Best copier-org`, 3 times in
`Best sigma67` and 1 time in each `Best olofk`. Pi ends the agent on this
error. The run then stops with the work half done. See G36.

### 4. Short runs are the norm

Calls per run: 1 to 10. The pinned baselines (A, B) mostly stopped after the
first hard error. The best run in the set (`Best copier`) made 10 calls and
got 6 of 7 tests to pass. No run reached a second round of test-fix-test
after an error, because Pi ends the agent at the error.

## What this means for the score

- Every 0 comes from a run that stopped early, not from a wrong answer.
- The tasks were not finished. In two runs one test was left failing
  (`Best copier`: 6/7; `Best fusesoc` rerun: 14/15).
- I have no evidence that any of the 15 runs reached its 30-minute budget.
  The wall clock column in RESULTS.md reads `missing`, so I do not claim a
  time figure.

## What a score of 1 would need

1. Guard fix: never send a request whose estimate is over the limit. Cap or
   compact harder, and add headroom for the system prompt and tool schemas
   (G34). This changes `src/context_guard.ts` and `policy/policy.yaml`.
2. A model that emits valid tool calls on the first try, or a retry that
   re-asks instead of ending the turn (G35).
3. A retry on an aborted stream that resumes the same task (G36).
4. More headroom than 8,000 tokens per minute. That is a plan limit, not a
   code limit.

Items 1 to 3 are code changes. Proving them on the five held-out ids would
break the held-out rule ("never tune, test or debug on task ids listed in
HELDOUT.md") and the grader rule against rerunning genuine failures to
improve a score. They must be proved on other tasks first.
