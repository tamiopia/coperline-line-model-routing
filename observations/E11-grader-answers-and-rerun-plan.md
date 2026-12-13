# E11 — Grader answers and rerun plan (2026-12-11, night)

Source: owner relayed the grader AI answers in chat on 2026-12-11.

## Answers received

1. Failed runs: do not rerun a genuine model/task failure to improve the
   score. Keep its Harbor output and error evidence, report it failed.
   If clearly machine/infrastructure failure: preserve that attempt,
   document why invalid, rerun same task/config under same conditions.
   Do not silently replace results.
2. Machine failures in reports: in RESULTS.md identify affected run and
   how resolved; report valid rerun if exists. In FAILURES.md include
   plugin failures, not ordinary infrastructure failures, unless they
   reveal a plugin issue. Keep infrastructure incidents with run files.
3. 30-minute limit: brief gives typical duration, not a limit we may
   extend. Check Harbor timeout config; ask program team before changing;
   record approved setting, apply consistently.
4. Completeness: must run A, B, Best for every held-out ID. Missing runs
   do not satisfy requirement; do not present as complete.
5. Free models: report $0 actually paid if true, but also show published-
   price estimate, clearly label basis. Do not imply free usage has no
   economic cost.
6. Policy/docs: pool still needs two models from two providers, priciest
   at least 3x cheapest. Keep DESIGN.md to two pages. Use exact
   KNOWNGAPS.md (alias fine if it contains full content).
7. Layout/submission: Harbor output paths can vary if clearly organized
   and reproducible. Interim submitted in Sim Hours; final is repository
   link and commit. Deadline Saturday 20:00 UTC; brief gives no calendar
   date.

## Application to this repo

- Tasks 1-2 completed with score 0 (genuine task results). No rerun.
- Task 3 copier A/B: environment start 1800s timeout during image build,
  before agent started. Machine failure. Images now cached
  (copier-org__copier-2646__mzdvxgf__env-main, __6gsi52g__). Rerun is
  justified only as machine-failure rerun, same conditions, original
  attempt preserved. NOT to improve score.
- Task 4 fusesoc A: agent ran, then Harbor/pi adapter encoding error in
  populate_context_post_run (`codecs.charmap_decode`). Machine/Harbor
  failure, not model score. Image now cached. Rerun justified same way.
  PYTHONUTF8=1 may fix host encoding error; record if used.
- Task 4 fusesoc B: environment start 1800s timeout. Machine failure.
  Image cached. Rerun justified same way.
- Task 5 B: environment start timeout. Machine failure. Rerun justified.
- Task 5 A: still running at last check (image build).
- Best: started 23:34, task 1 running. Let it run to completion.

Timeout: Harbor has --environment-build-timeout-multiplier. NOT changed
(answers say ask program team first). Cached images avoid needing it.

Pool conflict (answer 6 vs owner/mentor confirmation of two Groq tiers):
prices 0.17/0.36 input, cheap/strong ratio ~1.9x, below 3x; one provider.
This conflicts with grader answer. Do NOT change policy tonight without
owner decision. Document as open gap. Owner must ask program team /
mentor: is two-tier Groq-only accepted, or must pool change?

DESIGN.md: over 2 pages (G27). Grader says keep to two pages. Owner
decision needed; do not cut tonight without owner saying so? Cutting is
docs work, safe. But owner sleeping; cut can wait for owner review.
Leave as gap with grader answer recorded.

KNOWNGAPS.md: grader says alias fine if contains full content. Current
KNOWNGAPS.md is short alias pointing to KNOWN_GAPS.md. To comply, make
KNOWNGAPS.md a full copy OR keep pointer? Safer: copy full content into
KNOWNGAPS.md and keep both identical, note in README. Do after runs.

Deadline: Saturday 20:00 UTC. Today is Friday 2026-12-11 EAT
(UTC+3), so Saturday 2026-12-12 23:00 EAT. Confirm with owner.

## Rerun list (machine failures only)

- A task3 copier, B task3 copier
- A task4 fusesoc, B task4 fusesoc
- B task5 ytmusicapi (A task5 pending result)

Method: scripts/rerun_machine_failures.sh using runs/heldout-ids.txt
filtered per task, same run_config.sh, PYTHONUTF8=1 for fusesoc A host
error. Original folders preserved untouched. RESULTS.md must list both
attempts and point to valid rerun.
