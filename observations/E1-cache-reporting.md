# E1 — Do the free models report prompt caching?

**Question:** do our free models report prompt-cache fields at all, and does a
repeated identical prefix actually get cached?

**Method:** raw HTTPS calls to `https://openrouter.ai/api/v1/chat/completions`,
deliberately *not* through Pi, so the provider's usage object arrives
unmodified. The same byte-identical 9,000-character system prompt is sent
twice, back to back, with `"usage": {"include": true}` (OpenRouter returns full
usage accounting only when asked). The prompt is built from a fixed filler
string with no timestamp, counter or randomness — any variation would force a
miss and invalidate the test.

Script: `../scripts/exp/e1_cache_reporting.py` (standard library only).
Raw responses: `raw/E1-nvidia_nemotron-3-ultra-550b-a55b-free.json`,
`raw/E1-particle-ai_particle-1-free.json`.

    docker/run.sh python3 scripts/exp/e1_cache_reporting.py \
      --model "nvidia/nemotron-3-ultra-550b-a55b:free" --calls 2

**Date:** 2026-12-08 · **Requests spent:** 4 (2 on nvidia, 2 lost to 429 on particle)

## Result — `nvidia/nemotron-3-ultra-550b-a55b:free`, served by `Nvidia`

Both calls returned HTTP 200. The usage object is **identical** between them:

| Field | Call 1 | Call 2 |
|---|---|---|
| `prompt_tokens` | 1598 | 1598 |
| `completion_tokens` | 8 | 8 |
| `prompt_tokens_details.cached_tokens` | **0** | **0** |
| `prompt_tokens_details.cache_write_tokens` | **0** | **0** |
| `cost` | 0 | 0 |
| `cost_details.upstream_inference_cost` | 0 | 0 |
| wall clock | 2.84 s | 1.33 s |

The complete usage object, verbatim from call 2:

```json
{"prompt_tokens":1598,"completion_tokens":8,"total_tokens":1606,"cost":0,
 "is_byok":false,
 "prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0,
                          "audio_tokens":0,"video_tokens":0},
 "cost_details":{"upstream_inference_cost":0,"upstream_inference_prompt_cost":0,
                 "upstream_inference_completions_cost":0},
 "completion_tokens_details":{"reasoning_tokens":8,"image_tokens":0,"audio_tokens":0}}
```

Different `id` on each call (`gen-1796725222-…`, `gen-1796725224-…`), so these
were genuinely two separate generations and not a deduplicated response.

## Result — `particle-ai/particle-1:free`

Both calls HTTP 429, `limit_source: upstream_provider_shared_pool`,
`provider_error_code: admission_queue_timeout`, `retry_after_seconds: 1`.
No usage data obtained. This is further E6 evidence, not an E1 result.

## Conclusion

1. **The field names exist and are safe to read.** `cached_tokens` and
   `cache_write_tokens` are both present, nested under
   `prompt_tokens_details`. The plugin can populate
   `reported_usage.cache_read` and `.cache_write` from them without
   defensive guessing. Note they are *nested*: the top-level
   `cache_write_tokens` and `cache_discount` named in REFERENCES.md are
   **absent** on this endpoint, so code must read the nested path.
2. **No caching actually happens.** `cached_tokens` stayed `0` on the second
   call even though the prefix was byte-identical, was 1,598 tokens — above the
   usual 1,024-token minimum — and the calls were ~2 s apart, far inside any
   TTL. "Present but zero" is the answer, which is different from "field
   missing" and different from "cache working".
3. **Therefore the free tier cannot measure cache economics.** There is no
   cache-hit signal to lose on a switch or to expire with time.
4. **Latency is not a cache proxy.** Call 2 was less than half the wall clock of
   call 1 (1.33 s vs 2.84 s) with `cached_tokens: 0` both times. Anyone reading
   the speed-up as evidence of caching would be wrong. Any claim about caching
   must cite the token fields, never timing.

## Effect on the plan

- **E2 (does a switch lose the cache) and E3 (does the cache expire) are not
  runnable as designed** and were skipped. Both measure a change in a
  cache-hit signal that is permanently zero here; running them would spend
  requests to produce two more zeros. This follows the owner's instruction to
  run them only if E1 showed cache fields.
- The **cost estimator can still be built and unit-tested** — it is arithmetic
  over prefix tokens, elapsed seconds, TTL and prices from `policy.yaml`. What
  cannot be done on the free tier is *validating its predictions against
  reported usage*, which is the second half of Req 3.
- `cost: 0` and `upstream_inference_cost: 0` confirm G6 from the usage side as
  well as the price list: there is no money signal here at all.

## Limits of this observation

- **Only one model was actually measured.** `particle-1` was lost to 429s and
  `liquid/lfm-3-1.7b:free` was not tested, because E1's budget was capped at 4
  requests. The conclusion "free models do not cache" is firm for the nvidia
  endpoint and *inferred*, not measured, for the rest of the pool. Two more
  requests on liquid would close that.
- One gateway (OpenRouter), free tier, one 2-call pair per model. This says
  nothing about paid endpoints, where caching is the normal case and where
  these fields are expected to become non-zero.
- Absence of a reported cache is not proof the upstream did no caching; it is
  proof we **cannot observe** it. For our purposes those are the same thing,
  since the router can only price what it can read.

---

## Addendum (2026-12-08, after E7) — this conclusion was too broad

E1 concluded that the free models do not cache. That generalised from **one**
model: nvidia was the only endpoint measured here, because particle-1 was lost
to 429s and liquid was never tested (E1's budget was capped at 4 requests, and
the "Limits" section above says so).

The first end-to-end routing run (`E7-e2e-routing.md`) measured liquid by
accident — a wiring bug kept every call on it — and liquid **does** report
cache reads through Pi: 1280 tokens, then 1536, a 74% hit rate across six
calls. Run 2, which spent 3 of 4 calls on nvidia, reported `cache_read: 0`
throughout, matching E1.

Corrected conclusion: **caching on this pool is model-specific.**
`liquid/lfm-3-1.7b:free` caches and reports it; `nvidia/nemotron-3-ultra-550b-a55b:free`
does not. Everything E1 says about nvidia stands; the sentence "the free tier
cannot measure cache economics" does not — it can, on liquid.

Follow-on: E2 (does a switch lose the cache) and E3 (does it expire) are
runnable after all, against liquid rather than nvidia. See G5, G17.
