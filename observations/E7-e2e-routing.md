# E7 — First end-to-end runs with routing on

**Question:** does the whole chain work against a real provider — engine ->
cost -> policy -> `pi.setModel` -> trace -> receipt — and does the trace match
what the provider actually did?

**Method:** `pi -e /repo/src/index.ts` inside the container, routing on, a tiny
task phrased to mention `auth` so the rules engine escalates. Starting model
`liquid/lfm-3-1.7b:free` (cheap tier).

**Date:** 2026-12-08 · **Requests spent:** 12 (7 in run 1, 5 in run 2)
Raw trace of run 2: `raw/E7-e2e-trace.jsonl`.

## Result: the chain works, and two real bugs surfaced

Both runs produced trace lines, usage records, a receipt, and a correctly
priced decision on every call. Neither bug was in the policy logic — both were
in how state and records were wired, and both are the kind that only a real run
exposes.

### Bug 1 — the trace claimed a model the provider never used

Run 1's decision records said `from_model: strong` from call 2 onward, while
every `usage` record said `liquid/lfm-3-1.7b:free` and the receipt reported
`cheap: 6 calls, 100%`.

Cause: `session_start` wrote a trace line but never told the router its
starting model. The first decision therefore saw `current = null`, recorded
`switched: false`, and `index.ts` only calls `pi.setModel` when
`switched === true`. So the router believed it had moved to strong while the
provider stayed on cheap for all six calls.

This is the exact failure DESIGN.md calls worse than being slow: a trace that
does not describe what ran. Fixed by seeding `router.setCurrentModel()` from
`ctx.model` in `session_start`. Run 2 then produced
`cheap: 1 call, strong: 3 calls` — the switch reached the provider.

### Bug 2 — an overcount guard caused an undercount

Run 2's receipt said `Switches: made 0` while the model mix plainly showed a
switch. From the trace:

```
[call] call=1 cheap->strong switched=True rule=engine:strong provider_error=429 retry=1
```

The genuine switch and a provider 429 landed on the **same** record, and
`switches()` excludes any record carrying a `provider_error` — the rule added
after E6 to stop provider retries being counted as routing switches. Meant to
prevent an overcount, it produced an undercount instead.

Fixed by giving provider errors their own trace record with `decision: null`,
so both facts survive independently. Unit-tested as a regression
(`test/router.test.ts`), but **not yet re-verified end-to-end**: a third run
would have exceeded the 15-request budget for this phase.

## Correction to E1: caching is model-specific, not absent

E1 concluded that the free pool does not cache. That generalised from one model.

| Run | Models used | `cache_read` observed |
|---|---|---|
| 1 | liquid only (because of bug 1) | **1280, then 1536 tokens — a 74% hit rate** |
| 2 | 1 call liquid, 3 calls nvidia | 0 on every call |

So `liquid/lfm-3-1.7b:free` **does** report cache reads through Pi, while
`nvidia/nemotron-3-ultra-550b-a55b:free` reports none — matching E1, which only
ever measured nvidia successfully.

Bug 1 is why we know this: by keeping every call on liquid, it produced the
cache evidence a correctly-routed run would have split across two models.

Consequences:
- G5 is **partly resolved**: cache reporting works on at least one pool model,
  so cache economics are measurable there. E2 (does a switch lose the cache)
  and E3 (does it expire) are now runnable on liquid.
- The receipt no longer claims "no cache hit has ever been observed"; it says
  caching is model-specific and names which model showed what.
- `policy.yaml` still carries `cache_observed: false` at the **provider** level
  for openrouter, which is now too coarse. Left as-is pending a deliberate
  policy version bump rather than changed quietly mid-session (G17).

## What the run confirms working

- Decisions are priced before they happen: every `call` record carries
  `estimate` with prefix tokens, TTL, warmth, stay vs switch cost and
  break-even.
- `pi.setModel` applies at the next call, as E4 predicted, and `model_select`
  fires with `source: set`.
- Provider errors are recorded with `retry_count` and are not switches.
- Effort is `null` on every record, as `effort.mode: never_change` requires.
- The receipt separates provider-reported cost ($0, real) from estimated cost
  at stand-in prices, and labels the counterfactual as an estimate.

## Limits

- Two runs, one task, one starting model, no deliberate failures — so the
  step-up signals (failed commands, failing tests, repeated edits, no progress)
  have **not** been observed firing against real Pi output (G15).
- `break_even_calls` was `MAX_SAFE_INTEGER` on every record in run 1 because
  the engine kept asking for an upgrade, which never repays on cost. Now
  serialized as `null` with `never_breaks_even: true` instead of a number that
  reads as computed.
