# SOURCES — interim draft

Every mechanism cited in the world and incidents, by alias, with the full
reference at the end. Our own measurements are cited by file so a reader can
check the raw data rather than take the claim.

## Mechanisms cited, and where each claim comes from

| # | Claim used in the world/incidents | Alias or file | Measured by us? |
|---|---|---|---|
| 1 | `pi.setModel` applies at the **next** LLM call, not the call in flight; `before_provider_request` fires after the payload is built | `observations/E4-setmodel.md` | **yes**, twice at two switch points |
| 2 | Per-call provider usage arrives on `message_end`, normalised as `{input, output, cacheRead, cacheWrite, cost{totalFromProvider}}` | `observations/E4-setmodel.md` | **yes** |
| 3 | `after_provider_response` fires for 4xx/5xx **and** retried attempts | Pi extensions | no (doc) |
| 4 | Tool arguments are carried on `tool_execution_start`; `tool_execution_end` carries only `toolCallId`, `toolName`, `result`, `isError` | Pi extensions + `observations/G15-signal-test.md` | **yes** — reading the wrong one broke I6 |
| 5 | Pi auto-discovers extensions at `<agent-dir>/extensions/*.ts`; project-local `.pi/extensions` loads only after the project is trusted | Pi extensions | no (doc) |
| 6 | Free OpenRouter models sit on shared upstream pools and 429 regardless of our own quota; `limit_source: upstream_provider_shared_pool` | `observations/E6-shared-pool-429.md` | **yes**, 4 of 11 requests |
| 7 | Three distinct `provider_error_code` values seen: `429`, `admission_queue_timeout`, `model_rate_limit_exceeded` | `observations/E6-shared-pool-429.md`, `observations/E2-switch-cache.md` | **yes** |
| 8 | Prompt caching is **per model**, not per gateway: liquid reports cache reads, nvidia reports none | `observations/E1-cache-reporting.md` (+ addendum), `observations/E7-e2e-routing.md` | **yes** |
| 9 | A cached prefix **survives** switching away to another model and back | `observations/E2-switch-cache.md` | **yes** |
| 10 | Caches are not shared between models: a model meeting the prefix first time reads 0 | `observations/E2-switch-cache.md` | **yes** |
| 11 | Cache entries expire: held at +20 s, gone at +310 s, so TTL is ~300 s | `observations/E3-cache-ttl.md` | **yes** |
| 12 | `cache_write_tokens` is never reported on this gateway, so the write premium cannot be measured directly | `observations/E2-switch-cache.md`, `observations/E3-cache-ttl.md` | **yes** (negative result) |
| 13 | Cache read 0.1x, write 1.25x at a 5-minute TTL; TTL measured from request **start**; effort/thinking changes invalidate the messages level | Prompt caching prices A | no (doc) — our multipliers come from here and are unvalidated |
| 14 | `reasoning.effort` can change the prefix on OpenAI; read 0.1x, write 1.25x/2.5x | Prompt caching prices B | no (doc) |
| 15 | Replacing the system prompt per call is a cache miss on every call | Pi extensions + Prompt caching prices A | no (doc) — basis for I3, not reproduced |
| 16 | Free tier is 20 req/min and 50/day under 10 credits purchased | Gateway free-tier limits | partly — `GET /api/v1/key` confirms `limit: 50`, `is_free_tier: true` |
| 17 | `GET /api/v1/key` reports credit spend, **not** request count: `usage: 0` after ~19 real requests | `observations/request-ledger.md`, KNOWN_GAPS G22 | **yes** |
| 18 | Harbor's Pi adapter installs Pi inside each task container at run time under a fixed 360 s timeout | `observations/E5-harbor-load.md` | **yes** (read from adapter source + observed timeout) |
| 19 | Harbor only exports `PI_CODING_AGENT_DIR` when it writes a custom `models.json` or MCP servers are set | `observations/E5-harbor-load.md` | **yes** (adapter source) |
| 20 | Harbor's `pi` agent does not support `--ak config=` (`native_config` defaults false) | `observations/E5-harbor-load.md` | **yes** (adapter source + error) |
| 21 | Prices: every runnable model is 0/0, so a measured saving is $0 vs $0; paid listings of the same models are used as stand-ins | `observations/models.md`, `policy/policy.yaml` | **yes** |
| 22 | A TLS-intercepting antivirus root CA re-signed every leaf on the dev machine | KNOWN_GAPS G12 | **yes** (now disabled) |

## The three admitted scenarios, mechanism by mechanism

The rubric reads each mechanism against a source. This table is the answer for
the three scenarios that are admitted. The scenario ids carry our handle on the
platform (`tamiopia23-`).

| Scenario | Component | Mechanism | What the source backs |
|---|---|---|---|
| `review-tasks-came-back-cheap` | `model-router` | `policy_field_renamed` | **Our own measurement.** `observations/G15-signal-test.md` records the I6 bug: a field read on the wrong event returned the default, and the step-up fired for the wrong reason. That is the same mechanism — a lookup that misses and silently takes the default. External backing is the general practice of schema validation on config, which we do **not** cite, so this row rests on our own run. |
| `cache-hits-say-zero` | `llm-premium` | `usage_fields_renamed` | The cache-token field has a **different name on each provider we use**: Anthropic reports `cache_read_input_tokens`, OpenRouter and OpenAI report `prompt_tokens_details.cached_tokens` (rows 13 and 14; measured in `observations/E1-cache-reporting.md` and `observations/E7-e2e-routing.md`). A rename is therefore not hypothetical here — we already read two shapes, and an account that changes API version changes which one it sends. |
| `cheap-tier-spend-vanished` | `llm-economy` | `usage_fields_renamed` | Same sources as the row above, on the second account. The extra claim in this scenario is that a missing field reads as a zero cost rather than an error, which is what our own reader does: `src/index.ts` writes `cost_usd: null` when `cost.totalFromProvider` is falsy, and null and zero look the same to a spend total. Measured: `observations/raw/E7-e2e-trace.jsonl` has both a `null` row and a `0` row. |

Two things this table does **not** claim. Nobody documents an incident exactly
like Copperline's, because Copperline is fictional. And the 300 s
cache TTL and the shared-pool 429s are background for the priors in
`PREDICTIONS.md`, not sources for any of the three mechanisms.

## Where the plugin's own behaviour is defined

Cited in the incidents as plugin features rather than as external mechanisms:

| Feature | File | Note |
|---|---|---|
| floors applied after the engine | `policy/policy.yaml` -> `floors`, `src/policy.ts` | applied after the engine, never below by engine or task text |
| floor-mandated switch bypasses gating | `policy.yaml` -> `floors_enforcement` | behavioural test in `test/policy-coverage.test.ts` |
| break-even vetoes downgrades only | `policy.yaml` -> `switching.breakeven_applies_to` | same |
| step-up signals and thresholds | `policy.yaml` -> `step_up`, `src/signals.ts` | hysteresis = counters reset after a step-up |
| `provider_error` / `retry_count` on their own trace records | `src/trace.ts`, `src/router.ts` | the fix behind I2 |
| request prefix never edited | `policy.yaml` -> `context_integrity`, `src/index.ts` | the rule I3 violates |
| effort never changed | `policy.yaml` -> `effort.mode` | the rule I4 would violate |
| `/route`, `/route off`, receipt | `src/commands.ts` | the surfaces engineers read in every incident |

## Commits that produced the evidence

| Commit | What it established |
|---|---|
| `0fbfec3` | sandbox, Pi 1.8.0 pinned, non-root container |
| `a45f44d` | pool chosen on evidence; tool calling verified per model |
| `40a1ed4` | E4 setModel timing; E1 cache reporting; E6 429s; trace schema gains `provider_error`/`retry_count` |
| `be85b1d` | Harbor 0.28.0 on host; adapter read; extension load still unproven |
| `76edc62` | policy, engines, signals, cost, trace, commands; the two e2e bugs behind I1 and I2 |
| `0449944` | derived rules moved into policy v0.2.0; coverage test; TLS workaround removed |
| `e846200` | E2 switch-cache, E3 TTL, G15 signal test, G18 re-verify; three more bugs fixed |

## Full references

- **Pi extensions** — https://docs.pi.dev/latest/extensions (and the copy
  bundled in `@earendil-works/pi-coding-agent@1.8.0` at `docs/extensions.md`,
  which is what we actually read)
- **Pi providers** — https://docs.pi.dev/latest/providers
- **Pi model catalog** — https://pi.dev/models
- **Prompt caching prices A (Anthropic)** —
  https://platform.claude.com/en/docs/build-with-claude/prompt-caching
- **Prompt caching prices B (OpenAI)** —
  https://developers.openai.com/api/docs/guides/prompt-caching.md
- **OpenRouter prompt caching** —
  https://openrouter.ai/docs/guides/features/prompt-caching
- **Gateway free-tier limits** — https://openrouter.ai/docs/api-reference/limits
- **Harbor agents** —
  https://docs.harborframework.com/agents/pre-integrated-agents
- **Harbor installation** —
  https://docs.harborframework.com/getting-started/installation
- **Jev injection report 2026** —
  https://www.pulumi.com/blog/route-every-claude-code-message-to-the-right-model-with-jev/
- **Routing in the harness 2026 (Factory)** —
  https://factory.com/news/model-routing-belongs-in-the-harness

Our own raw data lives in `observations/raw/` — API responses, trace files and
the verbatim 429 bodies — so every "measured by us: yes" above can be checked
against the bytes rather than the summary.
