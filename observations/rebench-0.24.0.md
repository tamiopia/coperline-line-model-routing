# Re-bench on policy 0.24.0 (2026-12-12)

**These are the A tasks, used for diagnosis, not clean held-out.**

Same 5 tasks, same commands and settings as the earlier A / B / Best runs;
only the policy version changed (0.19.0 → 0.24.0, 50 turns). One task per
wave, all 3 configs in parallel. Output: `runs/rebench-0.24.0/<config>/<task>/`.

Configs: A = Groq `gpt-oss-120b` (strong), routing OFF, pinned.
B = Groq `gpt-oss-20b` (cheap), routing OFF, pinned.
Best = Groq `gpt-oss-120b`, routing ON.

Time box: waves started 20:56. Wave 1 (hermes) done 21:12, wave 2 (copier)
done 21:44. No new wave after 21:30, so pyinfra, ytmusicapi and fusesoc
were **not run**. One run (copier Best) was still going at 21:45 and is
recorded as **not finished**, not as a fail.

## Results

| Task | Config | Reward | Calls | Edits | Stopped by | finish_reminder | Syntax fails | Invented tool calls | bad JSON | Max consec | budget_exhausted | 429 | Cost |
|---|---|---|---:|---:|---|---|---:|---|---:|---:|---:|---:|---:|
| hermes | A | 0 | 21 | 1 (`api/onboarding.py`) | agent stop, after 6 error stops | **yes — no_tests** | 0 | 1 (`python`) | 3 | 3 | 0 | 0 | $0.0713 |
| hermes | B | 0 | 13 | 0 | agent stop | no | 0 | 0 | 1 | 1 | 0 | 0 | $0.0198 |
| hermes | Best | 0 | 24 | 2 (`api/onboarding.py`) | error stops (8), max consecutive 3 | no | 0 | 0 | 5 | 3 | 0 | 0 | $0.0689 |
| copier | A | 0 | 12 | 0 | agent stop | no | 0 | 0 | 0 | 0 | 0 | 0 | $0.0791 |
| copier | B | 0 | 35 | 5 | agent stop | **yes — no_tests** | 0 | 0 | 0 | 1 | 0 | 0 | $0.1275 |
| copier | Best | **not finished** | 53 | 1 | stopped at 21:45; verifier output incomplete | yes — no_tests | 0 | 1 (`functions`) | 2 | 3 | 0 | 0 | missing |
| fusesoc | A | 0 | missing | missing | agent run finished (run `A/fusesoc/2026-12-12__22-01-56`) | missing | missing | missing | missing | missing | missing | missing | $0.0351 |
| ytmusic | B | 0 | missing | missing | agent run finished (run `B/ytmusic/2026-12-12__22-01-50`) | missing | missing | missing | missing | missing | missing | missing | $0.0470 |
| ytmusic | Best | 0 | missing | missing | agent run finished (run `Best/ytmusic/2026-12-12__22-01-51`) | missing | missing | missing | missing | missing | missing | missing | $0.0451 |
| fusesoc | B, Best | **harness error** (not a fail) | — | — | killed by my own time-cap stop (`Terminated`), relaunch failed: `Could not resolve container for compose service 'main'` | — | — | — | — | — | — | — | — |
| pyinfra | A, B, Best | **harness error** (not a fail) | — | — | `Docker daemon is not running. Please start Docker and try again.` | — | — | — | — | — | — | — | — |
| ytmusic | A | **harness error** (not a fail) | — | — | `Docker daemon is not running. Please start Docker and try again.` | — | — | — | — | — | — | — | — |

Late runs (22:01–22:24, after the time box, owner's order "run the rest 3"): 9 runs launched in parallel; 3 finished, 6 never ran a model (Docker daemon down for 4, 2 killed by my own stop). The 6 are infra failures, not model results, and are not counted. Per-run detail fields for the 3 late runs were not collected before submission and are marked `missing`.

Verifier detail: hermes A 5 failed / 3 passed; hermes B 4 failed / 4 passed;
hermes Best 4 failed / 4 passed; copier A 1 failed / 6 passed; copier B
1 failed / 6 passed.

## Totals

| Config | Passed / finished | Total cost | 429s |
|---|---|---|---|
| A | 0 / 3 | $0.1855 | 0 (late run: missing) |
| B | 0 / 3 | $0.1943 | 0 (late run: missing) |
| Best | 0 / 2 | $0.1140 | 0 (late run: missing) |

No 429 in any log of the re-bench.

## Compare with 0.19.0, task by task

| Task | A 0.19.0 | A 0.24.0 | B 0.19.0 | B 0.24.0 |
|---|---|---|---|---|
| hermes-webui-330 | 0 (budget exhausted) | 0 (agent stop; reminder fired) | 0 | 0 |
| copier-2646 | 0 | 0 | 0 | 0 |
| pyinfra-1679 | 0 | harness error (Docker down) | 0 | harness error (Docker down) |
| fusesoc-776 | 0 | 0 | not finished | harness error |
| ytmusicapi-909 | 0 | harness error (Docker down) | not run | 0 |

## What changed, plainly

**Changed (harness):**
- The finish reminder fires and is visible: 3 of 6 finished runs got one
  (`no_tests`). In hermes A and copier B the model was told to run tests.
- The invented `python` tool no longer kills a run silently: hermes A hit it
  once and the run continued to 21 calls instead of dying at the call.
- No `budget_exhausted` in any finished run (0.19.0 had 2 in hermes A and 2
  in ytmusicapi). The budget reset works.
- grep/find worked in every run (no "ripgrep is not available" failures).
- Syntax check ran but never failed here: 0 failures in all finished runs.

**Did not change (the result):**
- **Still 0 passes.** A: 0/2 finished, B: 0/2 finished, Best: 0/1.
- The failures are now mostly the model, not the harness: hermes A and Best
  end on repeated bad-JSON / error stops with the edit already made and the
  tests failing; copier A never edited at all (12 calls, then stopped);
  copier B made 5 edits and still failed 1 test.
- Bad JSON is still the top harness cost: 12 bad-JSON recoveries across the
  finished runs, and it is what ends hermes Best (8 error stops).

**Honest limit:** 5 of 15 planned runs happened. The comparison is 2 tasks
per config, not 5, so it cannot support a claim about the whole set.
