# PREDICTIONS

**Frozen at the interim commit.** The three `P` values were set on 9 Dec from
the reasons and detection rules below. The owner may change any of them; each
one carries a note saying how it was set, so a reviewer can argue with the
number rather than guess where it came from.

Admitted scenarios (see `interim/ADMISSION.md`):

| Scenario | Root cause | Hash |
|---|---|---|
| `review-tasks-came-back-cheap` | `model-router` / `policy_field_renamed` | `sha256:62619c8f0bd69338ed2db96b061ad2f248a06ca3ecccecbd6d8609e876118ba3` |
| `cache-hits-say-zero` | `llm-premium` / `usage_fields_renamed` | `sha256:f2fee3bce20eea1b0a1b21caa803ae0ffbdcf58d4618a69c90ca2394d63d0aa1` |
| `cheap-tier-spend-vanished` | `llm-economy` / `usage_fields_renamed` | `sha256:be3f1061e0e3fe46511d50e7f2c7911dba680f76ba4a4f65aeb394edafe19af6` |

## What is being predicted

Each `P` is the probability that **the class of failure defined by that
scenario's detection rule occurs at least once inside the window**.

This is a claim about the *class*, not about the one instance the scenario
describes. The detection rule is the definition: if a new, different defect
trips the same rule, the prediction resolves yes. A fixed bug recurring would
also trip it, but is not what the number is mainly about. The rules are written
to be mechanical, so "did this class occur" is decided by a script over trace
files rather than by judgement.

## Window

- **Opens:** the commit tagged `interim`.
- **Closes:** the final submission (Sat 12 Dec, 23:00 EAT).
- **Counted:** every Harbor run under `runs/`, and every local routed run whose
  trace lands in `traces/` or `observations/raw/`, where the run *started*
  after the interim commit.
- **Excluded:** replays via `scripts/replay.ts`. Replay makes no provider calls
  and re-evaluates old traces, so it cannot produce a new occurrence; counting
  it would let us manufacture confirmations.
- **Excluded:** everything listed under "Earlier occurrences" below.

## Earlier occurrences — recorded, not scored

No earlier occurrence of these three classes is recorded in `observations/`.
The nearest measurements are about other classes and are listed only so the
priors can be argued from something real:

| Measurement | What it shows | Where |
|---|---|---|
| cache TTL | the prompt cache expires at about 300 s | `observations/E3-cache-ttl.md` |
| shared-pool 429s | provider refusals happen often and are not our quota | `observations/E6-shared-pool-429.md` |

Neither counts towards any `P`. They are the reason the priors are not near
zero, which is a different thing from being evidence that a prediction came
true.

## How FAILURES.md will score these

For each class: did it occur (yes/no) by the detection rule, judged from trace
files and run artefacts only. Brier score computed per prediction and averaged,
with the resolved outcome and the deciding file named for every row. Any
prediction whose rule never became checkable (for example because too few runs
happened) is reported as **unresolved** and excluded from the average, with the
exclusion stated rather than quietly dropped.

---

## P1 — The router reads a policy value under a name the file no longer carries

Scenario: `review-tasks-came-back-cheap`.

**P = 0.25**

*How the number was set.* We rename keys in `policy.yaml` ourselves, and the
router has no check that the key it reads exists — but the file changed only
once in the last four days. A rename that drops a floor, inside a two-day
window, is possible and not likely, so a quarter.

**Class.** The router looks a policy value up under one field name. The policy
file stops carrying that name, so the lookup finds nothing, the router uses its
default, and a rule that the file still states is never applied. The visible
result is work running below the tier floor while the policy says it must not.

**Reason (draft).** The scenario shows one instance: a cleanup rewrote the file
under another name. The class is wider than that instance. Any rename, any
schema change, any hand edit that drops a key produces the same silent default,
and the router has no check that the field it reads exists. The default is a
valid tier, so nothing errors. Arguing up: the policy file is a plain file that
people edit, and the router's only guard is the lookup itself. Arguing down: the
file changes rarely, and a change that removes a key is usually noticed in
review.

**Detection rule.** Over every window trace, take each `call` record. For every
path in `engine_input.touched_paths` (the trace keeps at most 10 per record)
that matches a `path_glob` in `policy.floors`, read that floor's `min_tier`.
Resolve the tier of `decision.to_model` from `policy.models[].tier`. Any record
where that tier is below `min_tier` is an occurrence. Separately report any such
record where `decision.mandatory` is false and `rule_fired` does not start with
`floor:` — the floor was stated and was not applied.

---

## P2 — A provider renames a usage field and our reader fills zero

Scenario: `cache-hits-say-zero`.

**P = 0.10**

*How the number was set.* This needs the vendor to change a usage field name
first, and both accounts can be pinned to an API version. Nothing in the last
four days moved. The window is two days, so this is the lowest of the three.

**Class.** A provider changes the name of a field in its usage report. Our
reader looks for the old name, finds nothing, and records 0 for that quantity
instead of failing. A number shown to a human — cache hit rate, cost per task —
is then wrong, and the router prices its own switches from that wrong number.

**Reason (draft).** The scenario shows one instance: an account moved to the
provider's new API version. The class is wider: any provider change to a field
name, a nesting level or a unit produces the same silent zero, because a missing
key and a real zero look the same to the reader. Arguing up: providers do change
their usage shapes, and we read two of them with different field names already.
Arguing down: the account can be pinned to a version, and a change is usually
announced.

**Detection rule.** Restricted to policy models with `cache_observed: true`
(only `cheap` today). The trace splits one call over two records: a `call`
record carries `estimate.cache_warm` and no usage, and a `usage` record carries
`reported_usage` plus `engine_input.message_model` (the provider id). Join them
on `call_index`. An occurrence is a joined pair where
`reported_usage.cache_read == 0`, `reported_usage.uncached_input > 0`, and
`estimate.cache_warm` is true. Report the count of such pairs. For the second
count, read the receipt text file: the `receipt` trace record carries only
`switches`, `calls` and `models_used`, not the hit rate.

---

## P3 — A cost row reads zero and no alarm fires

Scenario: `cheap-tier-spend-vanished`.

**P = 0.15**

*How the number was set.* Same vendor condition as P2, plus one more way in:
a usage record that never reaches the meter also reads as a zero row. Two paths
into the class, so slightly above P2.

**Class.** An account serves tokens and its cost rows record zero, so the spend
total is too low and a budget alarm that watches that total never fires. The
failure is silent in both directions: the number is wrong, and the guard that
would have caught a wrong number is fed by the same wrong number.

**Reason (draft).** The scenario shows one instance: the cheap account moved to
the provider's new API version and its rows billed nothing. The class is wider
than the version change. Any path that drops a usage record, bills it at zero,
or writes it to a partition nobody reads produces the same silence, and the
alarm cannot tell "no spend" from "no data". Arguing up: the cheap account
carries most of the day's calls, so one broken reader hides most of the spend
line, and the alarm is the only guard. Arguing down: the vendor's own page still
shows the calls, so a person comparing the two pages can see the gap.

**Detection rule.** Over every window run: any `usage` record where
`reported_usage.output > 0` and `reported_usage.cost_usd` is null. Resolve the
model from `engine_input.message_model` against `policy.models[].id`, and
require a non-zero `input_usd_per_mtok` or `output_usd_per_mtok`. A literal
`cost_usd: 0` is **not** an occurrence: every model on this pool is free, so the
provider reports 0 truthfully (E7). Null means the provider sent no cost, which
is the silent zero. Separately, any hour in which a model served calls and its
spend row stayed 0 while the budget alarm stayed quiet. That second count needs
the dashboard or alarm artefact, not the trace; report it unresolved if no such
artefact exists.

---

## Field names, checked against the code

Every field above is written by `src/trace.ts` or `src/router.ts`. Three names
in an earlier draft did not exist and are now gone: `floor_paths` (the trace
carries `engine_input.touched_paths`; the globs live in `policy.floors`), a
router "floor value" (the trace carries `decision.mandatory` and a `floor:`
`rule_fired`), and a hit rate on the receipt record (it is in the receipt text
file only).

## Honest notes for the owner before filling in numbers

1. **The numbers are about classes, not about the three scenarios.** Each
   scenario is one instance of its class. Resist letting "we wrote it down"
   drag every `P` towards zero: the scenario names one path into the class, and
   the detection rule covers a family.
2. **P1 is the one our own code can cause.** The router is the reader, so a
   change on our side can produce it. P2 and P3 need a provider to change
   something first, so they depend on the vendor as well as on us.
3. **P3 is the hardest to see.** A zero row looks like a quiet account, so the
   rule may resolve only if someone compares our rows with the vendor page. If
   the window has no such comparison, report the row as unresolved.
4. **The window may be thin.** Free tier is 50 requests/day, and held-out ids
   do not arrive until Friday. Few runs means several rules may be
   unresolvable; the scoring note above says such rows are excluded and
   declared, not silently dropped.
5. **All three rules can fire on a single trace**, which is deliberate — with a
   small window, a rule needing many runs to resolve is a rule that will not
   resolve.
6. **The three values add up to 0.50, not to 1.0.** That is deliberate: they are
   three separate probabilities, not three slices of one pie. Nothing forces
   them to sum to anything.
7. **The values are the agent's, not the owner's.** Raise them if you think a
   rename or a usage change is likelier than I do; the reasons above are the
   argument, so change the argument too, not only the number.
