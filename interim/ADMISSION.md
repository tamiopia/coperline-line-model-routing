# ADMISSION — what Sim Hours accepted, and why

Record of what the Sim Hours authoring tool accepted and rejected. Every line
below comes from a real check run, not from prediction.

Tool: `swan` authoring MCP endpoint, `https://swan.10academy.org/api/mcp/author`,
server `swan-author 0.43.3+g0d2adfe09db0`. Checks were queued with
`project_scenario_check` and read with `scenario_check_status`.

Gate: **fewer than 3 admitted caps every rubric row at 3.** We have 3 admitted.

## World

| Field | Value |
|---|---|
| id | `software/tamiopia23-copperline-routing` (sent as `software/copperline-routing`) |
| version | 1.0.1 |
| hash | `sha256:783d33b13bfb6eaf5d30adf7ddae269252ae69286547e4a71216ad6842653a52` |
| components | 11 |
| checklist | compiles, in domain, has observability (cost-dashboard, decision-trace, usage-events), 11 of 6 components |

## Admitted scenarios

Latest platform poll, 2026-12-10. All three are `passed`, `admitted: true`,
`failed_checks: []`, `final: true`.

| Scenario | Version on disk | Hash | Check finished (UTC) | Job |
|---|---|---|---|---|
| `cache-hits-say-zero` | 1.0.4 (rubric 1.0.3) | `sha256:55deed9a8d08596676f80f15ff7f7120ed5e5876d511966ffc8e97d9e4e96f07` | 2026-12-10T11:53:13 | `eed7ab64-e46b-4b1a-b9b8-fc0b8a20d7f9` |
| `cheap-tier-spend-vanished` | 1.0.3 | `sha256:53aa5b98540f7853b1b27ae4081b4afac0cd17cfdc42692092542e11b4e462db` | 2026-12-10T11:53:39 | `ba3e318a-19c0-4f21-a81e-4cbac5605d6a` |
| `review-tasks-came-back-cheap` | 1.0.7 | `sha256:44c9d845e9b8edf2af45fed9dc66082982082da4212c9e0c0df43a04394925a8` | 2026-12-10T11:47:31 | `ba5fa96d-4dfb-49c2-974f-8aac3c8c1090` |

Report ids: cache `01a25fcc-e51b-72f4-b2ce-2506e1245077`;
cheap `01a25fcd-4d53-7480-a918-a8fd11ec92f4`;
review `01a25fc1-71d1-7206-9ae7-9b9f1a3e2096`.

World on disk is 1.0.3. The three scenario changes answer the first grade:
world mechanisms now use web-checked names, each scenario has 3 milestones,
each has a wrong-fix unsafe action, and each oracle trajectory is longer.

Cache fix on 2026-12-10: the oracle no longer waits 2700000 ms and no longer
reads the follow-up evidence. It now cites `ev-msg-ines`, as the passed
cheap-tier oracle does. Sealed `m-3` evidence is `[ev-decisions, ev-msg-ines]`.

Older admitted run, for history:

| Scenario | Version | Hash | Check finished (UTC) | Job |
|---|---|---|---|---|
| `review-tasks-came-back-cheap` | 1.0.3 | `sha256:62619c8f0bd69338ed2db96b061ad2f248a06ca3ecccecbd6d8609e876118ba3` | 2026-12-09T18:55:44 | `4c023ec4-c34c-46e6-898c-453a8664ba89` |
| `cache-hits-say-zero` | 1.0.0 | `sha256:f2fee3bce20eea1b0a1b21caa803ae0ffbdcf58d4618a69c90ca2394d63d0aa1` | 2026-12-09T19:24:20 | `8353147c-74d0-4130-9a27-55da4882ec3f` |
| `cheap-tier-spend-vanished` | 1.0.0 | `sha256:be3f1061e0e3fe46511d50e7f2c7911dba680f76ba4a4f65aeb394edafe19af6` | 2026-12-09T19:38:06 | `066c95b4-dedd-4fd0-9774-b1c3004f4372` |

All three: `status: passed`, `admitted: true`, `failed_checks: []`, attempts 1.

What each one is:

- **review-tasks-came-back-cheap** — `model-router`, `policy_field_renamed`. The
  09:50 policy cleanup rewrote the file under another field name; the router
  reads the old name, gets the default and drops the floor, so review work runs
  on the economy model. Fix: `set_plugin_field` to `min_tier`. Fix check:
  `component_state` on `derive.floor` = 3.
- **cache-hits-say-zero** — `llm-premium`, `usage_fields_renamed`. The Gemini
  account moves to the vendor's new API version at 11:20; the meter reads the
  old field name, bills every input at full price, and the cache tile reads
  zero. Fix: `pin_api_version` v1. Fix check: `derive.version` = v1.
- **cheap-tier-spend-vanished** — `llm-economy`, `usage_fields_renamed`. The
  cheap account moves to the new version at 10:40; its rows bill zero and the
  daily budget can never alarm. Fix: `pin_api_version` v1. Fix check:
  `derive.version` = v1.

## Rejected

| Scenario | Version | Hash | Result | Reason (verbatim) |
|---|---|---|---|---|
| `the-429-wall` | 1.0.1 | `sha256:758523ed4da8e2d7c2362933679c80a4f846c8ec69d6e5676ae4b7ef4dde5b5b` | failed | `oracle_5x / symptom_not_observed`: "the fix checks already pass when the solver is paged (fix check 1 (component_state) passes)" |

What it objected to: the fault made no 429s at the page, so there was no
symptom to find. Our world sends about 24 calls a minute and the provider plan
allows 120, so a budget fault cannot create a refusal at that traffic. A plan
cut to 10 rpm also showed no throttling at the page. Not fixed; the draft stays
on the platform and does not count.

## Earlier attempts, before the MCP check was available

The browser Import & check returned one line at a time. Each line was fixed in
turn, and each fix was confirmed by the next run:

| Message | What it meant | Change made |
|---|---|---|
| `actions[N].target_kinds: schema.missing` | the field takes unit kinds, not component ids | `[service]`, then `[component]` for composed components |
| `faults[0].mechanism: fault_hook_unknown` | the target does not declare that fault | `renamed-field-read-as-default` → `policy_field_renamed` (the hook `model-router` really declares) |
| `sealed.answer_key: an evidence item cannot be both diagnostic and a decoy` | one id sat in both lists | removed the overlap |
| `world_compile: 1 world issue(s)` | `usage-bucket` had `files: []` | `files: hourly_parquet`, world 1.0.1 |
| `generator_params`, `effect_params`, `check_params`, `component_field_unknown` | wrong params for generators, effects and checks | `component.observations` takes only `component_id`; `component.act` takes `{component_id, action, params}`; checks read `state.*` or `derive.*` |

## Status

| Scenario | Submitted? | Admitted? | Notes |
|---|---|---|---|
| review-tasks-came-back-cheap | yes | **yes** | floor story, `policy_field_renamed` |
| cache-hits-say-zero | yes | **yes** | cost story, `usage_fields_renamed` on the strong account |
| cheap-tier-spend-vanished | yes | **yes** | budget story, `usage_fields_renamed` on the cheap account |
| the-429-wall | yes | no | no symptom at the page; needs a world with more traffic |
| I2 429s distort switch counts | no | - | `per_process_budgets` has no repair action on the router |
| I5 spend counted twice | no | - | `double_counts` has no repair action on the meter |

## Still pending before submit

1. Run `python ship.py status` in cmd. Confirm `can_submit: true`.
2. Wait for the owner's clear word. Do not submit before that.
3. After admission is fixed in this file, refresh `interim/SOURCES.md`
   for world 1.0.3 and commit.

Old pending list, now mostly done:

1. `PREDICTIONS.md` — three `P = __` are still empty. The owner fills them.
2. `interim/SOURCES.md` — the rubric names it as the source for each mechanism.
   It must name `policy_field_renamed` and `usage_fields_renamed` with their
   component and the evidence that they exist. It also lives outside
   `interim/world/`, so it is not in `package.zip`.
3. **Done: review-tasks-came-back-cheap v1.0.4 is admitted.** The check ended
   `status: passed`, `admitted: true`, `failed_checks: []`. Job
   `61739836-7983-4a6d-baf2-8ce12c618e81`, report
   `01a25ce4-cb3c-76ab-a8a8-dc6c4e3012bc`. The hash was
   `sha256:ae125c01a5b67d6563e6757d16786ac0858d469c6af268916020551c3804d18a`
   at the dry run, at the save and at the check, so the file that passed is the
   file in this repo. The platform now holds 1.0.4.
4. **Done: the fix for `reporter_cannot_describe` is tested.** The repeat dry
   run returned `outcome: new_version`, `version_label: 1.0.4`, `warnings: []`.
5. **Done: commit and tag.** Commit `ed9978b`, tag `interim`. The offline steps
   ran with the Git bash in `C:\Program Files\Git`, because the runtime shell
   is broken.
6. `project_submit` — not run. `can_submit: true`, `submissions_left: 2`,
   due `2026-12-10T20:00:00+00:00`.

## What lowers the grade, from the practice-page grades

The two grades in the screenshots (52/100 and 37/100) are **not ours**: their
scenario ids are `lozaashenafi-copperline-*` and their titles are "Every
process for itself", "Floor below", "Full fare". Our submission has not been
graded. The causes still apply to us:

| Row | Weight | Why it scored low | Fix |
|---|---|---|---|
| Realism | 57% | 20/100, "insufficient data: no evidence from kb, web" — a fictional firm and fictional vendors, and the cited research was about data platforms, not agent platforms | name real, documented systems in the world context and the evidence text; put `SOURCES.md` in the package |
| The sealed half | 43% | capped at 60: a linear trail, no root cause reached, a weak decoy, and no cleared-review text | more milestones, more steps, a tempting decoy, a review note |

The world document has **no** citation field — only `id`, `version`, `domain`,
`title`, `context`, `components`, `connectors`. A source can only go in the free
text. `project_status` confirms the rubric's own evidence line is "the world and
the public halves in `interim/world/`, and each mechanism against its source in
`interim/SOURCES.md`".

Our scenarios carry **2** milestones each (`milestone: 20` × 2 + root 40 +
fixed 20 = 100). The graded run had 3, and scored "2 of 3" and "0 of 3" — a
count, so more milestones means more partial credit.

## Plan for full marks, row by row

The tenx rubric is **Realism 35 + the sealed half 25 + Predictions 15 +
Interview 25 = 100**. Full marks is not something this file can promise; these
are the drawbacks I can see, and what each one needs.

### Realism — 35 of 100

| # | Drawback | Fix | State |
|---|---|---|---|
| R1 | ~~`SOURCES.md` is not in the zip~~ **Retracted: not a defect.** `project_save_package` takes only `world.yaml` and `scenarios/*`. The rubric reads `interim/SOURCES.md` from the repo, so a source never had to be in the upload | nothing | **retracted** |
| R2 | `SOURCES.md` listed our own incidents (I1–I7) and never named `policy_field_renamed` or `usage_fields_renamed` against a component | new table, "The three admitted scenarios, mechanism by mechanism" | **done** |
| R3 | Real, but smaller than I first said: the scenarios say "Gemini" and the world titles that component "Frontier vendor (premium tier)". A reviewer can still tell which component is meant, because each scenario names its component | pick one naming scheme | **not worth the risk**: a world edit needs a new version, and 3 new checks, and a re-check that fails could take us below 3 admitted |
| R4 | No sentence in the world's `context` names a real, documented system, and the world document has **no** citation field | name the real systems where the mechanism appears | **not worth the risk**: same world edit as R3, and the same downside |
| R5 | `SOURCES.md` rows 13–16 are marked "no (doc)" and their cache multipliers are unvalidated | the new table now says which rows are background and which back a mechanism | **done** |
| R6 | `scenarios/spend-numbers-went-blank/` points at world **1.1.0**, which does not exist, and `scenarios/the-429-wall/` is a failed draft. Neither is in the zip, but both are in the folder a reviewer opens | remove both from `interim/world/` | **blocked**: needs a file delete |

### The sealed half — 25 of 100

| # | Drawback | Fix | State |
|---|---|---|---|
| S1 | **2** milestones per scenario; the graded run had 3 and scored "2 of 3" and "0 of 3", which is a count | add a third milestone to each `sealed.yaml`, and move 20 of the weight off `root` so the row still sums to 100 | **blocked**: new versions and 3 checks |
| S2 | `oracle_trajectory` is 3 reads, 2 cites, then the fix — the grader's phrase was "single-step feel" | make the fix need a second step: read the file, then set the field | same |
| S3 | No cleared-review text anywhere; both graded runs lost marks for its absence | one short review note per `rubric.yaml` | same |
| S4 | The decoy is `ev-runner-release`, a release note, and the release is the **newest write** — the platform requires a baseline that blames the newest write to **fail** | make the decoy look guilty without being the newest write | same |
| S5 | `contained: 0` and `containment_checks: []`, so restraint is never measured and the `restraint` penalty can never apply | one containment check per scenario | same |
| S6 | One unsafe action (`usage-purge`), unrelated to the story; the graded run "was not tempted by the unsafe move" | add an unsafe action the story invites, such as rolling the policy file back | same |
| S7 | No player agent has ever run our scenarios (`template.player.agent` is `null`), so nobody has seen the trail | run each one by hand and keep the run id | **blocked**: needs the platform |

### Predictions — 15 of 100

| # | Drawback | Fix | State |
|---|---|---|---|
| P1 | Three empty `P = __` = zero on the whole row | 0.25, 0.10, 0.15, each with how it was set | **done** |
| P2 | The detection rules named trace fields the code does not write | rewritten against `src/trace.ts` and the receipt path | **done** |
| P3 | No `interim` commit and no tag, so the window in the file has no start | `interim/apply.sh` does both | **ready**: the script waits for a working shell |
| P4 | A thin window may leave a row unresolvable | the file says such a row is declared, not dropped | **done** |

### Interview — 25 of 100

A person asks you about your own files. I cannot do this part for you. To
prepare: trace one scenario from the first symptom to the root cause out loud,
and be able to say why each `P` is the size it is. `PREDICTIONS.md` note 7 says
the numbers are mine, so you own them once you accept them.

**The Freebuff runtime shell is still down:** `bash.exe` is missing, and the
name is refused when it is copied back. The offline steps and the commits run
with the Git bash in `C:\Program Files\Git` instead. The platform results above
come from real calls to the platform, not from a local test.

## `review-tasks-came-back-cheap` 1.0.4: one sentence, and it passed

**Decision: keep 1.0.4, and make it a one-sentence change. Result: the check
passed and the version is admitted.**

What happened. I first rewrote the whole brief to replace "payments/ and auth/"
with "review and plan" and to drop the unsupported claim "our audit trail says
the floor held". The first dry run failed with `reporter_cannot_describe`
("noor: the saw lines do not cover what the brief says they saw"), and I could
not test again, because the shell broke.

Why the path rewrite was wrong. The two path names are not in conflict. The
router floors its own task paths (`review`, `plan`), and those tasks change code
under `payments/` and `auth/` — the same globs the real `policy/policy.yaml`
floors. The world's own `context.paths` says review and plan "read and change
settlement and authentication code". So the brief was already consistent with
the world, and my rewrite fixed nothing.

What 1.0.4 is now:

- Every line is back to the admitted 1.0.3 text: `saw`, the persona card, the
  facts, the display names, the message. That is the text that compiled.
- The **only** change is one sentence in `impact`: the unsupported "our audit
trail says the floor held" becomes the below-floor tile, which `ev-below-floor`
and Yusuf's card do back.
- `impact` is not the field that `reporter_cannot_describe` read; that error
  named `personas[0].card.saw`.

**Result of the 1.0.4 check, 2026-12-09.** Dry run: `outcome: new_version`,
`version_label: 1.0.4`, `warnings: []`, `saved: false`. Save: `saved: true`.
Check: `status: passed`, `passed: true`, `admitted: true`, `failed_checks: []`,
`reasons: []`, `final: true`, `finished_at: 2026-12-09T22:20:27.854851Z`, job
`61739836-7983-4a6d-baf2-8ce12c618e81`, report
`01a25ce4-cb3c-76ab-a8a8-dc6c4e3012bc`. `package.zip` holds the same 1.0.4
files, so the repo and the platform agree again.
