# FAILURES

Every number here comes from a file in `runs/` or `traces/`. No run is
hidden because it embarrasses us. Held-out runs A/B/Best finished on
2026-12-12 about 00:57 EAT. See `RESULTS.md` for the generated tables.

## Held-out task results (final)

From each valid trial's `verifier/reward.txt` and `verifier/test-stdout.txt`.
Score 1 means all tests passed. Score 0 means not all tests passed.

| Config | Task | Valid trial folder | Reward |
|---|---|---|---|
| A | nesquena__hermes-webui-330_interface | runs/A/2026-12-11__21-06-07/nesquena__hermes-webui-330_inter__p98AwUD | 0 |
| B | nesquena__hermes-webui-330_interface | runs/B/2026-12-11__21-33-51/nesquena__hermes-webui-330_inter__3MJRjPb | 0 |
| Best | nesquena__hermes-webui-330_interface | runs/Best/2026-12-11__23-34-05/nesquena__hermes-webui-330_inter__oZQwJpu | 0 |
| A | pyinfra-dev__pyinfra-1679_interface | runs/A/2026-12-11__21-30-21/pyinfra-dev__pyinfra-1679_interf__gEQDtoj | 0 |
| B | pyinfra-dev__pyinfra-1679_interface | runs/B/2026-12-11__21-37-53/pyinfra-dev__pyinfra-1679_interf__r4zngva | 0 |
| Best | pyinfra-dev__pyinfra-1679_interface | runs/Best/2026-12-11__23-37-42/pyinfra-dev__pyinfra-1679_interf__yGjQMtd | 0 |
| A | copier-org__copier-2646 | runs/A/2026-12-12__00-00-23/copier-org__copier-2646__wnsvspk | 0 |
| B | copier-org__copier-2646 | runs/B/2026-12-12__00-07-50/copier-org__copier-2646__J5k3JCp | 0 |
| Best | copier-org__copier-2646 | runs/Best/2026-12-11__23-40-02/copier-org__copier-2646__7W3KsHW | 0 |
| A | olofk__fusesoc-776_interface | runs/A/2026-12-12__00-14-37/olofk__fusesoc-776_interface__HfnfvGg | 0 |
| B | olofk__fusesoc-776_interface | runs/B/2026-12-12__00-23-41/olofk__fusesoc-776_interface__WQ87hEB | 0 |
| Best | olofk__fusesoc-776_interface | runs/Best/2026-12-12__00-51-20/olofk__fusesoc-776_interface__Jv32UEj | 0 |
| A | sigma67__ytmusicapi-909_interface | runs/A/2026-12-12__00-45-34/sigma67__ytmusicapi-909_interfac__BNYGv6V | 0 |
| B | sigma67__ytmusicapi-909_interface | runs/B/2026-12-12__00-34-54/sigma67__ytmusicapi-909_interfac__zeNWA2k | 0 |
| Best | sigma67__ytmusicapi-909_interface | runs/Best/2026-12-11__23-55-21/sigma67__ytmusicapi-909_interfac__VK28eic | 0 |

Total: A 0/5, B 0/5, Best 0/5. Each verifier tail ends with
`SWE-rebench results: FAILED`.

Notes on two first tasks (from verifier files):

- A task 1: first call was thinking only, then a bad tool call
  (`missing properties: 'command'`). No code changed. 4 of 8 tests failed.
- B task 1: agent worked, same 4 tests failed.

## Why each run stopped (root-cause scan)

Scan script: `scripts/diagnose_runs.py`. Evidence: `observations/E12-heldout-run-failure-causes.md`.
Every run ended on an error, not on a finished task. Four causes:

| Cause | Runs | Provider's own words | Gap |
|---|---|---|---|
| Tokens per minute, code 413 | 5 | `Request too large ... Limit 8000, Requested 8073` | G34 |
| Bad tool call, JSON parse | 5 | `Failed to parse tool call arguments as JSON` | G35 |
| Bad tool call, schema | 7 | `parameters for tool bash did not match schema: missing properties: 'command'` | G35 |
| Network drop or abort | 4 (all Best) | `other side closed (UND_ERR_SOCKET)`, `This operation was aborted` | G36 |

**New finding, G34.** The guard is active but not sufficient. In these runs it
recorded estimated request sizes of 8,608, 9,333, 9,354, 9,479 and 10,645
tokens against the 8,000 limit, then sent the request. In one run it waited
54 s on a 5,816-token estimate while the provider counted 8,073. A wait
cannot fix a request that is over the limit. So G31 was only partly closed:
the 19,249-token case is gone, but the guard still sends requests it knows
are too large.

**Runs are short.** Calls per run were 1 to 10. The best run in the set
(`Best copier`) made 10 calls and passed 6 of 7 tests. `Best fusesoc` rerun
passed 14 of 15. No run got a second test-fix cycle after an error, because
Pi ends the agent at the error.

**What a score of 1 needs.** A guard that never sends an oversized request;
a retry on an invalid tool call instead of an end; a resume after an aborted
stream; and more than 8,000 tokens per minute. The first three are code
changes and cannot be proved on the held-out ids. Held-out discipline:
never tune, test or debug on the ids in `HELDOUT.md`.

## Machine failures and reruns (not task scores)

Grader rule: keep invalid attempts, rerun the same task/config, report
the valid rerun. Original folders stay in `runs/`. Proof:
`observations/E11-grader-answers-and-rerun-plan.md`.

| Config | Task | Invalid attempt | Cause | Valid rerun |
|---|---|---|---|---|
| A | copier-org__copier-2646 | runs/A/2026-12-11__22-02-00/copier-org__copier-2646__MZDVXgf | Environment start 1800 s timeout in image build | runs/A/2026-12-12__00-00-23/copier-org__copier-2646__wnsvspk |
| B | copier-org__copier-2646 | runs/B/2026-12-11__22-00-50/copier-org__copier-2646__6gSi52g | Environment start 1800 s timeout in image build | runs/B/2026-12-12__00-07-50/copier-org__copier-2646__J5k3JCp |
| A | olofk__fusesoc-776_interface | runs/A/2026-12-11__22-32-41/olofk__fusesoc-776_interface__wWpWRHp | Host text coding error in Harbor after agent run (`charmap_decode`) | runs/A/2026-12-12__00-14-37/olofk__fusesoc-776_interface__HfnfvGg |
| B | olofk__fusesoc-776_interface | runs/B/2026-12-11__22-31-40/olofk__fusesoc-776_interface__m5uD9fc | Environment start 1800 s timeout | runs/B/2026-12-12__00-23-41/olofk__fusesoc-776_interface__WQ87hEB |
| Best | olofk__fusesoc-776_interface | runs/Best/2026-12-11__23-48-47/olofk__fusesoc-776_interface__uWxNFyG | Host text coding error (`UnicodeDecodeError: charmap ... 0x9d`) | runs/Best/2026-12-12__00-51-20/olofk__fusesoc-776_interface__Jv32UEj |
| A | sigma67__ytmusicapi-909_interface | runs/A/2026-12-11__23-07-48/sigma67__ytmusicapi-909_interfac__hSkFRWD | Environment start timeout | runs/A/2026-12-12__00-45-34/sigma67__ytmusicapi-909_interfac__BNYGv6V |
| B | sigma67__ytmusicapi-909_interface | runs/B/2026-12-11__23-02-47/sigma67__ytmusicapi-909_interfac__dSJZLN6 | Environment start timeout | runs/B/2026-12-12__00-34-54/sigma67__ytmusicapi-909_interfac__zeNWA2k |

Reruns used the same tasks and configs. Reruns set `PYTHONUTF8=1` on the
host. That fixes the host coding error. No timeout setting changed.
Script: `scripts/rerun_machine_failures.sh`. Log: `runs/rerun-queue.log`.

Per grader rule, ordinary infrastructure failures are not plugin
failures. They stay here only as a rerun record. RESULTS.md lists them
in "Machine failures and reruns".

## Plugin failures (real)

| Failure | What happened | Fix or status | Record |
|---|---|---|---|
| Bad tool call, no `command` | A task 1: model sent a bash call without `command`. Turn ended. Usage output 0. | In Best, `invalid_tool_call` is a step-up signal. Trace shows Best made 4 switches. | runs/A task 1 above; traces/harbor/*/decisions.jsonl |
| Groq 413, request too large | Tuning run: one request needed 19,249 tokens; limit 8,000. | Context guard, policy 0.9.0. | KNOWN_GAPS G31; observations/E10-tpm-guard.md |
| Groq 413 in the held-out runs | 5 held-out runs died with `Limit 8000, Requested 8073`; the guard had estimated 5,816 and sent it. | Policy 0.11.0: estimate `chars / 3` + 400 headroom, adaptive tool-result cap, `over_limit` traced. Proved on T2: 36 calls, 0 × 413. | KNOWN_GAPS G34; observations/E12, E13 |
| Manual compaction ended a run | T2 run 2026-12-12: `ctx.compact()` at turn 3, then `This operation was aborted` and `Nothing to compact (session too small)`. | Policy 0.11.0: the guard never calls `ctx.compact()`; the tool-result cap holds the request down. | KNOWN_GAPS G37; observations/E13 |
| Model stopped without editing | T2 run 2026-12-12: 3 turns, `stopReason: stop`, correct explanation of the parser bug, no file changed, reward 0 (1 of 2 tests). | Open. Run-to-run model behaviour, not a routing rule. Not rerun (E11). | KNOWN_GAPS G38; observations/E13 |
| Command never ends | Tuning run: `grep -R` from `/` ran 41 minutes. | 120-second command limit, policy 0.10.0. Proved live: guard fired 16 times, run completed. | KNOWN_GAPS G31; observations/E10-tpm-guard.md; runs/tuning/Best/2026-12-11__20-50-02 |
| Provider errors in held-out traces | RESULTS.md counts provider errors: A 3, B 2, Best 2. | Traces keep provider failures apart from router decisions. Switch counts exclude provider errors. | traces/harbor/*/decisions.jsonl; RESULTS.md |
| Trace lied about model (old bug) | Claim switch never reached provider. | Seed router from `ctx.model`. | PRESENTATION_PROBLEMS_AND_FIXES.md |
| Test runs filed as command failures (old bug) | Command text empty; wrong signal. | Capture at `tool_execution_start`. | KNOWN_GAPS G15 |
| Clean turns counted in outage (old bug) | Spurious step-down. | Turn counts only if tokens returned. | KNOWN_GAPS G15/G21 |

## Prediction scoring (PREDICTIONS.md)

Scored from trace files `traces/harbor/A/decisions.jsonl`,
`traces/harbor/B/decisions.jsonl`, `traces/harbor/Best/decisions.jsonl`
(109 `usage` records in the merged check).

| Prediction | P | Outcome | Brier | Deciding file / reason |
|---|---|---|---|---|
| P1 policy key renamed, router uses default, work below floor | 0.25 | no (0 occurrences) | 0.0625 | All call records checked: no traced path under `payments/**` or `auth/**` ran below `strong`. |
| P2 provider renames a usage field, reader fills zero | 0.10 | unresolved | missing | Rule needs a model with `cache_observed: true`. Both Groq models have `cache_observed: false` in `policy/policy.yaml`, so the rule never became checkable. Excluded from average, stated here. |
| P3 cost row reads zero, no alarm fires | 0.15 | yes | 0.7225 | 86 of 109 usage records have `output > 0` and `reported_usage.cost_usd` null. Both models have non-zero stand-in prices, so the rule fires. Note: provider is free, so a literal $0 would be truthful; null is the silent zero the rule names. |

**Metric named:** the per-prediction column is the **Brier score** —
`(forecast − outcome)^2` with outcome 1 for yes and 0 for no. P1: (0.25−0)^2 =
**0.0625**. P3: (0.15−1)^2 = **0.7225**. (These are the numbers the grader
asked about; 0.7225 is P3's Brier score, not a rate.) A Brier score of 0 is a
perfect forecast; a constant “always say the base rate” forecast scores
`p(1−p)` for its own `p`. Lower is better; with only 3 predictions the
average is dominated by the single largest term, so read each row, not just
the mean.

Brier average over resolved predictions (P1, P3): (0.0625 + 0.7225) / 2 = **0.3925** (the Brier mean, n=2).
That mean is worse than the always-0.5 baseline (0.25). With n=2 the sample
is too small to claim calibration. Next step: more predictions, each with
its resolution rule stated before the run.
If P2 is forced to "no": (0.0625 + 0.0100 + 0.7225) / 3 = 0.2650. We report
0.3925 and state the exclusion.

Why, per prediction, with evidence:

- **P1 (0.25 → no, Brier 0.0625): hit on direction, miss on magnitude.** The
  class did not occur: the detection rule over all window `call` records
  found no record under a `payments/**`/`auth/**` floor below `strong`
  (scoring table above). Evidence: policy floors are applied after the
  engine in `src/policy.ts`, and no traced path tripped the rule in the
  15 valid trials (0/15). Future claim stated with range: on a sample this
  small the true rate is only bounded (observed 0/15; a 95% upper bound is
  roughly 0–20%), so we claim “did not occur here”, not “never”.
- **P2 (0.10 → unresolved): neither hit nor miss.** The detection rule needs
  a model with `cache_observed: true`; both pool models are `false` in
  `policy/policy.yaml`, so the rule could never become checkable (n=0).
  Excluded from the average and stated, per PREDICTIONS.md. Restated future
  claim: P ≈ 0.10 with a wide range (0.02–0.25) until an observed-cache
  model is in the pool.
- **P3 (0.15 → yes, Brier 0.7225): MISS. The event happened. Forecast 0.15, Brier 0.7225.**
  86 of 109 usage records have `output > 0` and `reported_usage.cost_usd`
  null, and both models carry non-zero stand-in prices, so the rule fires.
  But the provider pool is free, so a literal $0 would be truthful; the
  silent `null` is what fired. Restated: on this free pool a null provider
  cost is expected on about 79% of calls (86/109); on a paid pool expect P
  much lower. The large Brier term (0.7225) is the cost of forecasting 0.15
  for an event that then happened. The probability was far too low, so this
  counts as a miss.

## Other harness failures (not task failures)

| Failure | Count | Record |
|---|---|---|
| `ValidationError` on bare task names (needed `swe-rebench/` prefix) | 5 tasks, 0 requests spent | PRESENTATION_PROBLEMS_AND_FIXES.md #55 |
| Verifier timeout 120 s (hello-world, G28) | 1 | KNOWN_GAPS G28 — still open |
| Image pull looked like a hang for ~25 min | 1 job | PRESENTATION_PROBLEMS_AND_FIXES.md #56 |
| Stale fusesoc B container from failed attempt stayed `Up` | 1 container | `docker ps` check 2026-12-12; image from invalid attempt, not a valid run |

## Predictions vs actual, restated with evidence (FIX 5)

Frozen at interim (`PREDICTIONS.md`): P1 = 0.25, P2 = 0.10, P3 = 0.15. One
probability per failure class; they are not required to sum to 1. Sample
sizes are tiny (15 valid held-out trials total), so every restated claim
below carries its range/sample size instead of a point estimate.

| Pred | P (frozen) | Actual | Evidence | Why it missed / hit |
|---|---|---|---|---|
| P1: policy key renamed → router uses default → work runs below a floor | 0.25 | **no** (0 occurrences) | All call records checked: no traced path under `payments/**`/`auth/**` ran below `strong` (see scoring table above). Brier 0.0625. | Miss (good kind): with 15 trials the observed rate is 0/15; a 95% upper bound for the true rate is roughly 0–20%, so "never happens" is **not** claimed — only "did not occur in this sample". |
| P2: provider renames a usage field → reader fills zero | 0.10 | **unresolved** | Detection rule needs a model with `cache_observed: true`; both Groq models are `false` in `policy.yaml`, so the rule could never fire. Brier: missing (excluded from average). | Not a miss or a hit — **uncheckable on this pool**. Future claim: with an observed-cache model, P ≈ 0.10 (range 0.02–0.25, no sample yet; n=0). |
| P3: cost row reads zero, no alarm fires | 0.15 | **yes** | 86 of 109 usage records (79%) have `output > 0` and `reported_usage.cost_usd` null. Brier 0.7225. | **MISS.** The event happened (86/109). The mechanism differs from the wording: the provider is free, so `$0` is truthful; the silent `null` is what fired. Restated: on this free pool a null provider cost is expected on ~79% of calls (86/109 in held-out traces); on a paid pool expect P much lower. |

Brier average over resolved predictions (P1, P3): **0.3925 (n=2)** — dominated by
P3. That mean is worse than the always-0.5 baseline (0.25). The sample is
too small to claim calibration. Next step: more predictions, each with its
resolution rule stated before the run. **Not clean:** held-out task ids were later re-run for diagnosis, so the
A/B/Best numbers in `RESULTS.md` are a diagnosis set, not a clean held-out
test. Any future claim from these 15 trials should be read as
"in this diagnosed sample of 15 (0 passes)", with wide ranges.
