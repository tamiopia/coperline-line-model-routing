# Held-out A diagnosis — Step 1 (2026-12-12)

**These 5 tasks are no longer clean held-out.** They were run as held-out
(A, strong model pinned, routing off, 50 turns, policy 0.19.0), and are now
used for diagnosis. Any fix based on this file is tuned with knowledge of
these tasks. A clean held-out claim needs new tasks.

No fix was made for this diagnosis. B was still running on the same code,
so no shared code was changed.

A result: **0 of 5 passed.** All rewards 0. No `cap_tool_result` records in
any task (the E22 cap never fired). Provider errors: 0 in all 5 tasks
(no 429). Cost from each `result.json`: task 1 $0.1085, task 2 $0.0131,
task 3 $0.0516, task 4 $0.1363, task 5 $0.0570.

## Task 1 — hermes-webui-330 (runs/A/2026-12-12__15-35-11)

- Reward 0. Calls 30 (receipt). Tools: ls 3, read 8, grep 7, edit 3.
- Edits: 3 calls to `api/onboarding.py`; 2 replaced text, 1 failed with
  "Could not find the exact text".
- Stopped by: recovery budget. Trace: `recovery:budget_exhausted`
  twice, error `Failed to parse tool call arguments as JSON`.
  Last assistant message stop reason: `error`.
- Rejected: 6 bad JSON. `tool_call_retry` 6, `budget_exhausted` 2.
  Cap records: 0. Provider errors: 0.
- Last thinking: "It seems the edit tool expects JSON array of edits...
  The newText contains double quotes inside; need to escape them
  properly."
- Verdict: **HARNESS BUG.** The model made 2 good edits and still had
  turns left (30 of 50 calls). Six bad-JSON replies in total used the
  whole recovery budget, and the run stopped. The budget counts all
  errors in the run, so good edits in between did not reset it.
  Also: all 7 grep calls failed (see common cause below).

## Task 2 — pyinfra-1679 (runs/A/2026-12-12__16-02-58)

- Reward 0. Calls 9. Tools: ls 2, read 2, edit 2, grep 1, bash 1.
- Edits: 2 calls, both replaced text, in
  `src/pyinfra/connectors/sshuserclient/client.py`.
- Stopped by: the model itself. Last message stop reason `stop`, with a
  final answer text. No recovery records at all.
- Rejected: 0. Budget exhausted: 0. Cap: 0. Provider errors: 0.
- Last thinking: "Missing dependency gevent... The changes compile...
  Now produce final answer describing change."
- Verdict: **MODEL LIMIT.** The harness worked. The model edited, could
  not test (missing `gevent`), decided the work was done, and stopped.
  Two fail-to-pass tests failed on the merits of the edit.

## Task 3 — copier-2646 (runs/A/2026-12-12__16-07-37)

- Reward 0. Calls 19. Tools: ls 2, read 6, grep 4, bash 3, edit 1.
- Edits: 1 call, replaced text, in `/testbed/copier/_vcs.py`.
- Stopped by: the model itself. Last message stop reason `stop`.
- Rejected: 2 (grep schema: missing `pattern`). Both recovered.
  Budget exhausted: 0. Cap: 0. Provider errors: 0.
- Last thinking: "We referenced shutil but didn't import. Need to add
  import." followed by edit JSON written as plain text, not a tool call.
- Verdict: **MODEL LIMIT.** The model planned a second edit (add the
  import) but never sent it as a tool call, then stopped. The one
  fail-to-pass test failed. The harness recovered from both rejections.
  Note: 4 grep calls failed; the model worked around this with bash grep.

## Task 4 — fusesoc-776 (runs/A/2026-12-12__16-18-33)

- Reward 0. Calls 34. Tools: ls 2, read 11, edit 9, grep 6.
- Edits: 9 calls; 8 replaced text, 1 failed (overlapping edits).
  Files: `fusesoc/coremanager.py` (6), `fusesoc/fusesoc.py` (3).
- Stopped by: the model itself. Last message stop reason `stop`.
  Bash calls: 0 — the model never ran any test.
- Rejected: 5 (4 bad JSON, 1 `commentary` channel leak). All recovered.
  Budget exhausted: 0. Cap: 0. Provider errors: 0.
- Last thinking: "Search manually near top after modifications..."
- Verdict: **MODEL LIMIT.** The model edited 8 times, broke a method,
  restored it, never ran the tests, and stopped on its own. The
  fail-to-pass test failed with an attribute error. The harness
  recovered from every rejection. Note: 6 grep calls failed.

## Task 5 — ytmusicapi-909 (runs/A/2026-12-12__16-36-05)

- Reward 0. Calls 30. Tools: ls 1, grep 11, find 1, read 8, edit 1.
- Edits: 1 call, replaced text, in `ytmusicapi/mixins/playlists.py`.
- Stopped by: recovery budget. Trace: `recovery:budget_exhausted`
  twice. Last messages stop reason `error`, repeated 4 times.
- Rejected: 7 (4 bad JSON, 2 `commentary`, 1 edit schema missing
  `edits`). Budget exhausted: 2. Cap: 0. Provider errors: 0.
- Last thinking: "The edit succeeded earlier. Now we need to run tests
  to see failures." — but every attempt to run tests was rejected as
  bad JSON. The model never ran a test.
- Verdict: **HARNESS BUG.** Same shape as task 1: one good edit, then
  repeated bad-JSON replies used the whole recovery budget and the run
  stopped before any test. The verifier then failed at collection
  (`ImportError: cannot import name 'PlaylistSortOrder'`), so the edit
  was also incomplete — but the run stopped because of the budget,
  not because the model finished. Note: the first 3 grep calls failed.

## Common harness-bug cause

**The grep tool we enabled (E20) does not work in these containers.**
Every grep result in tasks 1–4, and the first grep calls in task 5, say:
`ripgrep (rg) is not available and could not be downloaded`.
Counts: task 1: 7, task 2: 1, task 3: 4, task 4: 6, task 5: 3 failed
grep results (21 in total). We turned the tool on; the container has no
ripgrep and cannot download it. The model wasted calls on it in all
5 tasks, and in tasks 3 and 5 had to fall back to bash grep.

This cause is present in **5 of 5** tasks. It explains the wasted calls
everywhere, but on its own it explains the failure in none of them:
task 2 failed with a working harness, and tasks 3 and 4 failed after
the model stopped itself.

The second harness cause is the recovery budget: bad-JSON replies
count toward one run-wide budget of 6, and good tool calls do not
reset it. That stopped tasks 1 and 5 outright (**2 of 5**). Task 4 had
5 rejections and survived only because they were spread out.

Verdicts: HARNESS BUG 2 (tasks 1, 5), MODEL LIMIT 3 (tasks 2, 3, 4).
