# Model pool

Phase 0 requires **2 free models from different vendors that both support tool
calling**. Pi's `--list-models` shows context/thinking/images but not tool
calling or price, so the table below comes from OpenRouter's own model
endpoint.

Evidence, captured 2026-12-08 inside the container:

    curl -s https://openrouter.ai/api/v1/models \
      -H "Authorization: Bearer $OPENROUTER_API_KEY"

filtered to `:free` models whose `supported_parameters` contains `tools`.
Full raw records: `E0-openrouter-free-models.json`.

Key readiness, no LLM call spent:

    $ pi auth check --provider openrouter --json
    {"status":"ready","provider":"openrouter","authType":"api_key"}

## Free models that support tool calling (all 11)

Prices are OpenRouter's `pricing.prompt` / `pricing.completion`, USD per token.

| Model id | Vendor | Context | Max out | `reasoning_effort` | Price in / out |
|---|---|---|---|---|---|
| `nvidia/nemotron-3-ultra-550b-a55b:free` | nvidia | 1,000,000 | 65,536 | **yes** | 0 / 0 |
| `particle-ai/particle-1:free` | particle-ai | 1,048,576 | 943,718 | **yes** | 0 / 0 |
| `nvidia/nemotron-3.5-super-vl:free` | nvidia | 1,000,000 | 131,072 | no | 0 / 0 |
| `nvidia/nemotron-3.5-lightning:free` | nvidia | 1,000,000 | 65,536 | no | 0 / 0 |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | nvidia | 256,000 | 65,536 | no | 0 / 0 |
| `google/gemma-4-31b-it:free` | google | 262,144 | 32,768 | no | 0 / 0 |
| `google/gemma-4-26b-a4b-it:free` | google | 262,144 | 32,768 | no | 0 / 0 |
| `recursive/flint-v1.1:free` | recursive | 262,144 | 235,929 | no | 0 / 0 |
| `liquid/lfm-3-1.7b:free` | liquid | 262,144 | 8,192 | no | 0 / 0 |
| `scaledown/toolcall:free` | scaledown | 1,000,000 | 900,000 | no | 0 / 0 |

Notes drawn from the raw records, not from reputation:

- **Only two free models accept `reasoning_effort`**: the nvidia 550B and
  `particle-ai/particle-1`. Since the engine must suggest a *(model, effort)*
  pair, effort routing can only be exercised on those two.
- `scaledown/toolcall:free` advertises exactly two parameters, `tools` and
  `tool_choice`. That is not a general chat model; treat it as a tool-call
  stub, not a routing tier.
- `liquid/lfm-3-1.7b:free` caps output at 8,192 tokens and is a 1.7B model —
  likely too weak to complete SWE-rebench tasks or emit reliable tool calls.
- Pi's list also shows `~recursive/flint-latest:free`; the leading `~` marks an
  alias rather than a pinned id, so the pinned `recursive/flint-v1.1:free` is
  preferable for reproducibility.

## Verification — one tiny prompt per model (2026-12-08)

Invocation that works (the `:free` suffix is **not** misread as a thinking
level when `--provider` is given separately):

    pi --provider openrouter --model "<id>" --no-session --no-tools        -p "Reply with exactly: OK"

| Model id | Result | Evidence |
|---|---|---|
| `nvidia/nemotron-3-ultra-550b-a55b:free` | **works** | replied `OK` |
| `particle-ai/particle-1:free` | **works** | replied `OK` |
| `recursive/flint-v1.1:free` | **works** | replied `OK` |
| `liquid/lfm-3-1.7b:free` | **works** | replied `OK` |
| `google/gemma-4-31b-it:free` | **fails, 429** | tried twice; both times `"google/gemma-4-31b-it:free is temporarily rate-limited upstream"`, `provider_name: "Google AI Studio"`, `limit_source: "upstream_provider_shared_pool"` |

The gemma 429 is **not** our key's daily quota — it is contention on Google AI
Studio's shared free pool, which OpenRouter exposes as
`limit_source: upstream_provider_shared_pool`. The remedy OpenRouter suggests
is a BYOK provider key or provider routing, neither of which is free.

### Tool calling verified end-to-end, not just advertised

`supported_parameters` listing `tools` only says the endpoint accepts the
parameter. Each pool model was made to actually use Pi's `read` tool:

    pi --provider openrouter --model "<id>" --no-session        -p "Use your read tool on the file KNOWN_GAPS.md and reply with only        the first line of that file."

| Model id | Tool call | Attempts needed |
|---|---|---|
| `nvidia/nemotron-3-ultra-550b-a55b:free` | **yes**, returned `# Known gaps` | 1 |
| `liquid/lfm-3-1.7b:free` | **yes**, returned `# Known gaps` | 1 |
| `particle-ai/particle-1:free` | **yes**, returned `# Known gaps` | 2 (one transient 429) |

`# Known gaps` is the real first line of `KNOWN_GAPS.md`, so in each case the
model issued a tool call, Pi executed it against the bind-mounted repo, and the
result re-entered the conversation. Notably the 1.7B cheap-tier model tool-calls
correctly, which was the main doubt about using it.

## Pool — locked

| Role | Model id | Vendor | Context | Max out | `reasoning_effort` | Verified |
|---|---|---|---|---|---|---|
| strong | `nvidia/nemotron-3-ultra-550b-a55b:free` | nvidia | 1,000,000 | 65,536 | yes | prompt + tool call |
| mid | `particle-ai/particle-1:free` | particle-ai | 1,048,576 | 943,718 | yes | prompt + tool call |
| cheap | `liquid/lfm-3-1.7b:free` | liquid | 262,144 | 8,192 | no | prompt + tool call |

Three vendors, so the "2 providers" requirement is met with one to spare.
`google/gemma-4-31b-it:free` was the original cheap-tier choice but is
unusable (429, see below); `liquid/lfm-3-1.7b:free` replaced it and gives a
larger capability gap against the 550B strong tier — 550B vs 1.7B — which is
what makes a routing decision visible in results at all.

Phase 3 needs a **price ratio >= 3x** between tiers. That is **not achievable
with free models** — every one is 0 / 0. See KNOWN_GAPS G6.

## Shared-pool 429s are the main operational risk

Every free model is served from the upstream vendor's *shared* pool, so a 429
can arrive regardless of our own quota. Observed over 11 requests on
2026-12-08:

| Model | 429s / attempts | Character |
|---|---|---|
| `google/gemma-4-31b-it:free` | 2 / 2 | persistent — never succeeded |
| `particle-ai/particle-1:free` | 2 / 4 | intermittent, `admission_queue_timeout`, `Retry-After: 1`; succeeded on retry |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | 0 / 2 | clean |
| `liquid/lfm-3-1.7b:free` | 0 / 2 | clean |
| `recursive/flint-v1.1:free` | 0 / 1 | clean |

All carried `limit_source: upstream_provider_shared_pool`. Consequences we
should design for, tracked as G8:

1. A model can vanish mid-run through no fault of the router. The trace schema
   must distinguish a provider 429 from a router decision, or FAILURES.md will
   credit the router with failures it did not cause.
2. Any held-out run needs a retry policy, and the retry count belongs in the
   trace so it cannot be mistaken for a routing switch.

## Request budget

Free tier is 20 req/min and 50/day under 10 credits purchased. Spent on all
Phase 0 verification: **11 requests**, 4 of which were upstream 429s.
`pi auth check` and the `/api/v1/models` catalog fetch cost none.
