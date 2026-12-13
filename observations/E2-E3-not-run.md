# E2 and E3 — not run, and why

**E2:** does a model switch lose the cache?
**E3:** does the cache expire after the TTL?

**Status:** deliberately not run on 2026-12-08. Zero requests spent.

## Reason

Both experiments measure a *change* in a cache-hit signal: E2 compares
cached-token counts before and after a switch, E3 compares them before and
after waiting past the TTL. E1 established that on our free pool the signal is
permanently zero — `prompt_tokens_details.cached_tokens` stayed `0` across two
byte-identical 1,598-token prompts sent two seconds apart, and Pi's own
normalised `cacheRead` / `cacheWrite` were `0` on every call in E4 as well, via
a second independent path.

With no non-zero baseline there is nothing for a switch to lose or for a TTL to
expire. Running E2 and E3 as designed would spend requests to produce further
zeros that could not distinguish "the switch cost us the cache" from "there was
never a cache". This follows the owner's instruction to run them only if E1
showed cache fields.

## What this costs us

The cache-economics half of Req 3 is unverified on the free tier. Specifically
unmeasured:

- the real penalty of a switch against a warm cache,
- whether idle time is measured from request start or response end,
- whether an effort change invalidates the message cache the way
  REFERENCES.md reports for Anthropic.

The `cost.ts` estimator can still be built and unit-tested as arithmetic over
prefix tokens, elapsed seconds, TTL and prices from `policy.yaml` — what is
missing is validating its predictions against reported usage.

## When to run them

Unchanged in design; they need an endpoint that actually caches. Run both as
soon as paid credits exist, against a provider documented to report cache
fields (REFERENCES.md: Anthropic `cache_read_input_tokens` /
`cache_creation_input_tokens`; OpenAI `prompt_tokens_details.cached_tokens`).
E3 additionally needs the per-provider TTL, which belongs in `policy.yaml`
rather than code.

Tracked as KNOWN_GAPS G5.
