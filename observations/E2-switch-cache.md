# E2 — Does a model switch lose the cache?

**Question:** the cost estimator assumes a switch pays to write the prefix
again on the new model. Is that true, and what happens when you switch *back*?

**Method:** one byte-identical 9,000-character prefix (1,597 tokens) sent
through the sequence **liquid -> liquid -> nvidia -> liquid** by raw HTTPS, so
the provider's usage object arrives unmodified. Script:
`../scripts/exp/cache_sequence.py`. Raw: `raw/E2-switch-cache.json`.

    docker/run.sh python3 scripts/exp/cache_sequence.py \
      --models liquid,liquid,nvidia,liquid --tag E2-switch-cache

**Date:** 2026-12-08 · **Requests spent:** 4 (cap was 6)

## Result

| Call | Model | HTTP | `prompt_tokens` | `cached_tokens` | `cache_write_tokens` |
|---|---|---|---|---|---|
| 1 | liquid | 200 | 1597 | **0** | 0 |
| 2 | liquid | **429** | — | — | — |
| 3 | nvidia | 200 | 1598 | **0** | 0 |
| 4 | liquid | 200 | 1597 | **1536** | 0 |

Call 2 was lost to `limit_source: upstream_provider_shared_pool`,
`provider_error_code: model_rate_limit_exceeded` — more G8 evidence, and the
first time we have seen that specific code (earlier ones were plain `429` and
`admission_queue_timeout`).

## Conclusion

1. **A model switch does NOT lose the cache.** Call 4 read 1536 of 1597 tokens
   from cache on liquid *after* an intervening nvidia call. The cached prefix is
   held per model and survives being switched away from and back to.
2. **The cache is per model, not shared across models.** nvidia saw
   `cached_tokens: 0` on exactly the prefix liquid had already cached. A switch
   to a model that has never seen the prefix does pay full price for it.
3. **`cache_write_tokens` is never reported**, not even on call 1 where a write
   must have happened. So on this gateway we can observe cache *reads* but not
   cache *writes*, and the write premium cannot be measured directly — only
   inferred from the published multipliers.
4. nvidia again reported `cached_tokens: 0` on a repeat prefix, consistent with
   E1 and E7: caching is model-specific and nvidia does not do it.

## This contradicts an assumption in cost.ts

`cost.ts` prices every switch as "the target model pays a cache write on its
first call". That is right for a model meeting the prefix for the first time
(call 3), and **wrong for a model being returned to** (call 4), which read from
cache instead.

Consequence: the estimator **overstates the cost of switching back** to a model
used earlier in the task. Since the estimator is what blocks switches via the
break-even test, it is currently too reluctant to return to a previously warm
model. Logged as G20, with the fix sketched there: track per-model warmth and
elapsed-since-last-use for each pool member, rather than one session-wide
"seconds since last call".

Not changed in this commit: it alters the estimator's shape and deserves its
own change with its own tests, rather than being slipped into an experiment
write-up.

## Limits

- One sequence, one prefix size (1,597 tokens), one gateway, free tier. The
  switch-back gap was a single nvidia call (~2 s), far inside any TTL — this
  says nothing about whether a longer absence loses it. That is E3's question.
- `cached_tokens` was 1536, not the full 1597. Caches commonly round to block
  boundaries, so a partial read is expected, but the exact granularity is
  unmeasured.
- Call 2's 429 means we never saw a back-to-back liquid read; the warm baseline
  comes from call 4 instead.
