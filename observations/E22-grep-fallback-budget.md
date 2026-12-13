# E22 — grep/find fallback and consecutive-error budget (policy 0.20.0)

Date: 2026-12-12. Step 2 fixes after the Step 1 diagnosis in
`observations/heldout-A.md`. Both fixes are general harness fixes. Neither
names a task, a file, or an expected answer.

B was still running on the same code when this work started, so all of it was
done and tested on a separate copy (`/tmp/workcopy`). The shared `vendor/`
folder was not changed while B ran. B had not finished at the time of this
record, so the shared `vendor/` sync is still pending; the copy's `vendor/`
is synced and was used for both Step 3 runs.

## Fix A: grep / find without ripgrep / fd

Pi's built-in `grep` needs ripgrep and its built-in `find` needs fd. Neither
is in the task containers and neither can be downloaded there, so in held-out
A every grep call failed with "ripgrep (rg) is not available and could not be
downloaded" (21 failed grep results across 5 tasks).

What changed:

- New `src/search_tools.ts`. `runGrep` runs ripgrep when it is present and
  the system `grep -rn` when it is missing, with the same tool arguments
  (pattern, path, glob, ignoreCase, literal, context, limit). `runFind`
  runs fd when it is present and the system `find` when it is missing.
- The extension registers its own `grep` and `find` tools at load time with
  the same names and the same schemas Pi ships (Pi's own definitions are
  reused when Pi exposes them; plain JSON Schema fallbacks are in
  `src/index.ts`). `ls` stays Pi's built-in.
- Every model-supplied value is data, never shell code: the programs are
  spawned with an argument array and no shell, and the quoting helper
  (`shellQuote`) wraps every value in single quotes with `'\''` escaping.
  Tests cover a pattern with a quote, a command substitution, a separator
  and a newline.
- Each call traces one `search_tool` record naming the backend that ran
  (`rg` or `grep`, `fd` or `find`), plus a `search_tools_registered` record
  once per run. Output matches Pi's own tools: `path:line:content` lines
  capped at the match limit and at 50 KB; directory results relative to the
  search path.
- Policy key `recovery.search_fallback_enabled` (default on).

B finding: the `find` tool does need fd (`ensureTool("fd")` in Pi's
`find.js`, the same download path as rg). The `ls` tool needs neither.

## Fix B: recovery budget counts consecutive errors

What changed:

- New `noteSuccessfulToolCall` in `src/recovery.ts` zeroes the per-kind
  counters and the consecutive run. `tool_execution_end` calls it on every
  tool result that returned without an error, so any successful tool call
  resets the counter to 0.
- The cap stays 6 per kind. Errors are now counted only since the last
  success: 5 errors, 1 success, 5 errors no longer exhausts the budget;
  6 errors in a row still stop the run with `budget_exhausted`.
- The older `noteGoodCall` on output tokens (`message_end`) is unchanged.

## Tests

- New `test/search-tools.test.ts` (16 tests): quoting safety, the fallback
  running with real matches when rg/fd are missing, the preferred program
  being used when present, pattern/path passed as separate argv entries,
  literal/ignoreCase/limit behaviour, and missing-path errors.
- New tests in `test/recovery.test.ts`: 5 errors, 1 success, 5 errors ->
  no `budget_exhausted`; 6 errors in a row -> stopped; a success resets
  every kind.
- Full suite: **227 pass, 0 fail**. `POLICY.md` regenerated; `--check`
  clean. Policy version 0.20.0.

## Step 3, check 1: tuning task

Command (on the separate copy): `MAX_TURNS=50 scripts/run_config.sh Best
runs/tuning/stepE-ids.txt`, task `swe-rebench/macbre__sql-metadata-553`.

**Reward 1.** The trace shows two `search_tool` records, both with backend
`grep` (rg not found in the container, fallback used, matches returned).
Two bad-JSON recoveries, each at consecutive 1: the success between them
reset the counter, exactly as Fix B intends.

## Step 3, check 2: one held-out task (task 1, hermes-webui-330)

Command (on the separate copy): `MAX_TURNS=50 scripts/run_config.sh A` with
only `swe-rebench/nesquena__hermes-webui-330_interface`. Config A pins the
strong model (`groq/openai/gpt-oss-120b`), routing off. Runtime 4m 17s.

| Measure | Value |
|---|---|
| Reward | 0 |
| Provider calls | 18 |
| Tool calls in session | edit 2, grep 5, ls 1, read 4 = 12 |
| Edits | 2 to `/testbed/api/onboarding.py` (one introduced a syntax error: verifier fails at collection with `SyntaxError` at line 428) |
| Search backend | `grep` (system) on all 5 grep calls; rg missing, fallback used |
| Failed grep calls | 0 |
| Recoveries | 5 (unknown tool `repo_browser.open_file` 1, bad JSON 3, missing `command` 1) |
| Max consecutive errors | 3 |
| `budget_exhausted` | 2 records at the end (consecutive 3 = `max_consecutive_retries`, not the Fix B cap of 6) |
| Context guard cuts | 0 (`wait` pacing only) |
| Provider errors | 0 |
| Cost (provider-reported) | $0.0000 in the trace usage records (uncached input 129,042, output 3,387, cache read 111,360) |
| What stopped the run | `recovery:budget_exhausted` on the consecutive cap (3 bad-JSON errors in a row at the end, while the model was trying to run tests through bash); the edit had already broken the file's syntax |

Reading of the result:

- Fix A works: grep returned real matches on every call and none failed.
  The model no longer wastes calls on a missing ripgrep.
- Fix B changed the stop, but did not remove it: the first three errors,
  spread over the run with successes between them, were each absorbed
  (consecutive never passed 1 early on, and the per-kind counter reset on
  each success). The run then hit 3 bad-JSON errors in a row at the end and
  stopped on the separate consecutive cap of 3 (`max_consecutive_retries`)
  in policy — that cap is unchanged by Fix B. So the run still ends the
  same way as in A, one step later and for the narrower reason.
- The task itself is still failed for a model reason: the edit left a
  syntax error in the file, and the model could not get a test run through
  the harness (every attempt was a bad-JSON rejection).

No other held-out task was run. No commit, push, or submit.
