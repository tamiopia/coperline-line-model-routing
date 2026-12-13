# E3 — Does the cache expire, and is our TTL right?

**Question:** `policy.yaml` assumes a 300-second cache TTL for openrouter,
taken from the published Anthropic figure rather than measured. Is it right for
our pool?

**Method:** one byte-identical 9,000-character prefix (1,597 tokens) sent to
liquid three times — immediately, after 20 s, and after a further 310 s, which
is just past the assumed 300 s TTL. Raw HTTPS, so the usage object is
unmodified. Script: `../scripts/exp/cache_sequence.py`.
Raw: `raw/E3-cache-ttl.json`.

    docker/run.sh python3 scripts/exp/cache_sequence.py \
      --models liquid,liquid,liquid --wait-before 0,20,310 --tag E3-cache-ttl

**Date:** 2026-12-08 · **Requests spent:** 3 (cap was 3)

## Result

| Call | Waited before | `prompt_tokens` | `cached_tokens` | Reading |
|---|---|---|---|---|
| 1 | — | 1597 | **0** | cold: the prefix is written |
| 2 | 20 s | 1597 | **1536** | warm: read from cache |
| 3 | 310 s | 1597 | **0** | expired: written again |

## Conclusion

1. **The cache does expire, and 300 s is the right order of magnitude.** A
   20-second gap kept it; a 310-second gap lost it. The TTL in
   `policy/policy.yaml` (`cache_ttl_s: 300`) is consistent with what liquid
   actually does, so the estimator's warmth test is not resting on an
   assumption any more.
2. **The bound is one-sided.** This shows the TTL lies somewhere between 20 s
   and 310 s. It does not show it is exactly 300 s — pinning that down would
   need a bisection, which would cost more requests than the answer is worth
   while the figure only has to be good enough to classify warm vs cold.
3. The read was again 1536 of 1597 tokens, matching E2 — so the partial read is
   a stable property, not noise.
4. `cache_write_tokens` stayed 0 on every call including the two cold ones, so
   writes remain unobservable on this gateway (same finding as E2).

## What this validates

Together with E2 this makes the cost model's two cache inputs evidence-backed
rather than assumed, for liquid at least:

- **warmth by elapsed time** — confirmed here, with the TTL in the right range;
- **warmth measured from request start** — unchanged assumption, still not
  directly tested (G14 territory, and the 20 s vs 310 s gap is far from the
  boundary where start-vs-end would matter);
- **a switch does not lose the cache** — E2.

So `cacheWarmth()` in `cost.ts` is behaving the way the provider behaves, for
this model. nvidia remains a model where none of this applies, because it
reports no caching at all (E1, E7).

## Limits

- One model (liquid), one prefix size, one gateway, free tier, single trial per
  point. No repetition, so a one-off provider hiccup at call 3 cannot be fully
  excluded — though the clean warm read at call 2 makes a coincidence unlikely.
- Only one side of the TTL boundary was probed. A value between 20 s and 310 s
  is all that is established.
- Nothing here says whether the TTL is refreshed on use. Anthropic's published
  behaviour says it is, and `cost.ts` assumes so by measuring from the last
  call rather than the first, but that is untested (added to G20's note).
