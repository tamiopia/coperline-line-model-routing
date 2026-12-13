# E4 — Does `pi.setModel` mid-run apply at the next LLM call?

**Question:** the entire per-call routing design depends on this. If a model
change made during a run does not take effect at the next LLM call, routing has
to happen at turn or sub-task boundaries instead (KNOWN_GAPS G4).

**Method:** a read-only probe extension,
`../scripts/exp/e4_setmodel_probe.ts`, loaded with `pi -e`. It counts LLM calls
in `before_provider_request` (which fires with the fully built payload right
before each request) and calls `pi.setModel(target)` during call N. The
authority for "which model did this call use" is `event.payload.model` — the
value actually being sent to the provider — cross-checked against
`message_end`'s `message.model`.

The probe never alters the request: every `before_provider_request` handler
returns `undefined`, which the Pi docs define as keeping the payload unchanged.
Editing the front of the request would miss the cache on every call
(request prefix never edited after the first call (rule 6)).

Raw logs: `raw/E4-setmodel.jsonl` (run 1), `raw/E4-setmodel-run2.jsonl` (run 2).

**Date:** 2026-12-08 · **Requests spent:** 6 (2 + 4)

## Run 1 — `setModel` during call 1, nvidia -> liquid

| Call | `payload.model` sent | `message.model` reported |
|---|---|---|
| 1 | `nvidia/nemotron-3-ultra-550b-a55b:free` | `nvidia/nemotron-3-ultra-550b-a55b:free` |
| 2 | **`liquid/lfm-3-1.7b:free`** | **`liquid/lfm-3-1.7b:free`** |

`setModel` returned `true`; `model_select` fired immediately with
`source: "set"`; `ctx.model` read back as liquid straight after the call.

## Run 2 — `setModel` during call 2, to rule out a first-call artefact

| Call | `payload.model` sent |
|---|---|
| 1 | `nvidia/nemotron-3-ultra-550b-a55b:free` |
| 2 | `nvidia/nemotron-3-ultra-550b-a55b:free` |
| 3 | **`liquid/lfm-3-1.7b:free`** |
| 4 | `liquid/lfm-3-1.7b:free` |

## Conclusion

1. **Yes — `pi.setModel` applies at the next LLM call.** Confirmed twice, at two
   different switch points, with the model named in the outgoing payload and
   again in the finalized assistant message.
2. **It does not affect the call in flight.** The call during which `setModel`
   is invoked still goes out on the old model, because
   `before_provider_request` fires *after* the payload is built. So the router
   must decide *before* the call it wants to influence — a decision made at
   call N lands on call N+1. For a real router this means the decision point
   must sit earlier than `before_provider_request` (for example `turn_start`,
   or acting on the previous call's outcome), or it must accept a one-call lag.
3. **The change persists** for subsequent calls (run 2, calls 3 and 4) until
   changed again. It is a session-level setting, not a per-call override.
4. **`model_select` is a reliable switch signal**, firing synchronously with
   `source: "set"` and carrying both `previousModel` and `model`.
5. **`setModel` returns a boolean** — `false` when the provider has no
   credentials — so a failed switch is detectable rather than silent.

**Consequence: per-call routing is viable, and G4 closes positive.** The
fallback of routing only at turn boundaries is not needed.

## Secondary finding: the per-call usage hook

The project notes listed "which hook exposes provider-reported usage per call" as
unknown. It is `message_end` on assistant messages. Pi hands over a normalised
usage object, verbatim from run 1 call 1:

```json
{"input":3827,"output":89,"cacheRead":0,"cacheWrite":0,"reasoning":32,
 "totalTokens":3916,
 "cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0,
         "totalFromProvider":true}}
```

This matters for the trace schema:

- `cacheRead` / `cacheWrite` map straight onto `reported_usage.cache_read` /
  `.cache_write`, and Pi has already normalised them across providers — so the
  plugin does not need the provider-specific field names in REFERENCES.md.
- `cost.totalFromProvider: true` distinguishes a provider-supplied cost from
  one Pi computed locally. That flag is exactly what keeps a real figure
  separable from an estimate in RESULTS.md.
- `cacheRead: 0` and `cacheWrite: 0` here agree with E1, now measured through a
  second independent path (Pi's normalisation rather than the raw API).

## Secondary finding: where 429s and retries become visible

`after_provider_response` fired with `status: 200` and
`retry_after: null` on every call here. The Pi docs state it fires for 4xx/5xx
responses **and for retried attempts, so one request can fire it more than
once**. That makes it the correct source for the `provider_error` and
`retry_count` trace fields added to the schema, and it is how a provider 429
(E6) can be kept distinct from a routing decision.

## Limits of this observation

- Two runs, one direction (strong -> cheap), one provider (OpenRouter), free
  tier. The reverse direction and mid-stream switching were not tested.
- Total calls observed: 2 and 4. Nothing here says how `setModel` interacts
  with compaction, sub-agents, or a switch requested while a stream is already
  open.
- The probe counts calls in `before_provider_request`; if Pi ever issued a
  provider request without firing that hook, the indices would be wrong. Call
  counts matched the assistant messages in both runs, so no evidence of that.
