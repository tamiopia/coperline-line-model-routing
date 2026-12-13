# MEMO — Should Copperline adopt this router?

**Recommendation: not yet. On held-out tasks, routing did not win, and no saving can be measured.**

## Evidence (from `runs/` and `traces/`, via `RESULTS.md`)

- All 15 valid runs finished: A 0/5, B 0/5, Best 0/5.
- Best did not fail any task that A passed. A passed none. Both failed all 5.
- Estimated cost at stand-in paid prices: A $0.024216, B $0.016535, Best $0.033257.
  Best cost more than A in this estimate. Best made 4 switches.
- Money actually paid: $0 reported by the provider on the free pool
  (`cost_provider_usd` reads missing in the script output because trace
  cost fields are null; see KNOWN_GAPS G6/G25). Free use still has a
  published-price estimate above. Do not read the estimate as money spent.

So the honest answer to "does routing cost less without failing more
tasks?" is: no task was lost by routing, because no config passed any
task; and the cost estimate for Best was higher than A. A saving cannot
be measured on free models.

## What the router provably does

- It picks a model per call and per fresh-context sub-task, from
  `policy/policy.yaml`, the single source of truth.
- Floors are applied after the engine. Task text cannot pull a model
  below a floor on `payments/**` or `auth/**` (prediction P1: no occurrence).
- Every switch is priced against the warm prompt cache before it happens.
- Every decision is one trace record. `/route` explains decisions.
  `/route off` pins one model and stops deciding. `/route subtask <goal>`
  starts a fresh-context sub-task from a written spec (0.25.0).
- Context: after the first call the request prefix is never edited. The one
  exception is a tool-list line in the system prompt before the first call;
  all other additions are new messages at the end. (Corrected 0.25.0 — the
  earlier "never altered" claim was too broad.)
- Provider failures are traced apart from router decisions.

## Risks before adoption

- Pool conflict: grader AI said two providers and a 3x price ratio are
  still required. Our pool is two Groq models, ratio below 3x, confirmed
  with mentor by the owner. Owner must resolve this (KNOWN_GAPS G32).
- No fallback above strong in a two-model pool (G23).
- Token counts are estimates, not provider counts (G14).
- Cost fields in traces are null on this pool (P3 fired). A budget alarm
  fed by those fields would stay quiet.

## Check these files before believing any claim

1. `RESULTS.md` — script-generated from `runs/` and `traces/`.
2. `FAILURES.md` — all failures, reruns, and prediction scores.
3. `CLAIMS.md` — each claim with its proof file.
4. `KNOWN_GAPS.md` — G6, G25, G32, G33 first.

## Bottom line

Adopt the discipline: readable policy, floors last, traced decisions,
one-command off switch. Do not adopt live routing on this evidence.
Fix the pool question, test on paid models where a saving can be
measured, then compare again.
