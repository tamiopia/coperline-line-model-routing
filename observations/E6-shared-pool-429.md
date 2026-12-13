# E6 — Upstream shared-pool 429s

**Question:** can a model become unavailable mid-run for reasons that have
nothing to do with our router or our quota, and if so, what does that look like
in the data?

**Method:** no new requests. This is written from the 11 requests already spent
on Phase 0 model verification (2026-12-08). Raw provider bodies, verbatim:
`raw/E6-429-bodies.txt`. Commands are in `models.md`.

**Date:** 2026-12-08

## Result

4 of 11 requests failed with HTTP 429. Every one carried
`"limit_source":"upstream_provider_shared_pool"`.

| Model | 429s / attempts | `provider_error_code` | `Retry-After` | Character |
|---|---|---|---|---|
| `google/gemma-4-31b-it:free` | 2 / 2 | `429` | absent | persistent — never once succeeded |
| `particle-ai/particle-1:free` | 2 / 4 | `admission_queue_timeout` | `1` | intermittent — succeeded on retry |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 0 / 2 | — | — | clean |
| `liquid/lfm-3-1.7b:free` | 0 / 2 | — | — | clean |
| `recursive/flint-v1.1:free` | 0 / 1 | — | — | clean |

A representative body, trimmed only of the repeated `remedy_hint` URL:

```json
{"message":"Provider returned error","code":429,
 "metadata":{"raw":"particle-ai/particle-1:free is temporarily rate-limited upstream...",
 "provider_name":"Particle AI","is_byok":false,
 "provider_error_code":"admission_queue_timeout",
 "limit_source":"upstream_provider_shared_pool",
 "retry_after_seconds":1,"headers":{"Retry-After":"1"}}}
```

## Conclusion

1. **The failure is upstream, not ours.** `limit_source` is explicitly
   `upstream_provider_shared_pool`, and `is_byok:false` says we are sharing a
   pool with every other free user of that vendor. Our own OpenRouter quota
   (20/min, 50/day) was nowhere near exhausted — 11 requests all day.
2. **Two distinct shapes, needing different handling.** `gemma` was
   *persistent* (2/2, no `Retry-After`) and the right response is to stop using
   the model. `particle-1` was *intermittent* (`admission_queue_timeout`,
   `Retry-After: 1`) and the right response is to retry, which worked on the
   second attempt. A router cannot treat these the same way.
3. **The provider tells us which it is.** `provider_error_code` and the presence
   of `retry_after_seconds` are enough to separate the two cases
   programmatically, so the plugin does not have to guess.
4. This cost us a tier. `google/gemma-4-31b-it:free` was the owner's chosen
   cheap tier and had to be dropped; `liquid/lfm-3-1.7b:free` replaced it.

## Why this matters to the router

- **Measurement integrity.** A retry on another model is indistinguishable from
  a routing switch unless the trace records the provider error. Four of eleven
  requests is a high enough rate to visibly distort any switch count or cost
  attribution over a held-out run. This is why `provider_error` and
  `retry_count` were added to the trace schema, with the rule that
  `decision.switched` stays `false` for a provider-forced retry and that switch
  counts exclude records with a non-null `provider_error`.
- **The cost estimator can be wrong through no fault of its own.** A 429 after
  the estimator has priced a stay-vs-switch decision means the priced call never
  happened. The estimate must not be counted as if it had.
- **Phase 7 risk.** A persistent 429 on a pool model during held-out runs would
  stall them. The run script needs a retry policy, and a model that fails
  persistently needs to be reported rather than silently substituted — silent
  substitution would make RESULTS.md describe a configuration we did not run.

## Interim scenario value

This is a real, first-hand, provider-caused failure, which INTERIM_SCENARIOS
needs at least one of. It is close to candidate S9 (gateway moves the session)
but better evidenced, because we have the bodies. The decoy is attractive and
genuine: the symptom "the router keeps changing models" looks like router
thrashing (S1), and the thing that rules it out is in the data — the switches
are preceded by `provider_error` records with `limit_source:
upstream_provider_shared_pool`, and they stop when the pool recovers.

## Limits of this observation

- One day, one gateway (OpenRouter), free tier only, 11 requests. The per-model
  rates above are from 1–4 attempts each and are far too small to be treated as
  probabilities. They say *that* this happens and what it looks like, not how
  often it happens.
- Paid endpoints are not shared pools, so these rates say nothing about the
  behaviour of the paid models any real deployment would use.
