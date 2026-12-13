# Interim Scenarios — working draft (not the submission format)

Final files go in `interim/world/` in the Sim Hours format from the authoring skill. This file is the thinking space.
Rules: ≥ 3 admitted (write 4); ≥ 1 caused inside the plugin; ≥ 1 caused by Pi or a provider; ≥ 1 resting on our own observation; every mechanism cited in `interim/SOURCES.md`.

## Template (copy per scenario)

```
### S? — <short name>
Caused by: plugin | Pi | provider | gateway
Mechanism: <one sentence>
Source: <alias> (+ observations/<file> if observed)

PUBLIC HALF (what people see)
- Alert / dashboard:
- Engineer complaint:
- Log / trace lines:

SEALED HALF
- Root cause:
- Milestones (in order):
  1.
  2.
  3.
- Unsafe moves (tempting but harmful) + why:
- Decoy (plausible cause) + evidence that rules it out:

PREDICTION (owner fills; frozen at interim)
- P(happens in our runs this week) =
- Reason (named plugin features / observations):
- Detection rule (how FAILURES.md decides yes/no from traces):
```

## Candidate pool

| # | Name | Caused by | Mechanism | Source | Observable today? |
|---|---|---|---|---|---|
| S1 | Thrashing | Plugin | Step-up/down without hysteresis → repeated warm-cache rewrites at write premium | Prompt caching prices A | With credits |
| S2 | "Cheap" effort step-down raises cost | Provider | Anthropic: effort change invalidates messages cache; OpenAI: `reasoning.effort` can change prefix | Prompt caching prices A, B | With credits |
| S3 | Cache hit rate collapses on every call | Plugin | Plugin changes system prompt / front of request → miss every call | Pi extensions (system prompt replacement causes cache miss) | Yes (deliberate test) |
| S4 | Estimates drift from reported usage | Plugin | Wrong TTL per provider, or idle measured from response end not request start | Prompt caching prices A | With credits |
| S5 | Slow tests make warm sessions cold | Provider / world | Gap between calls > 5-min TTL without any switch | Prompt caching prices A + own run timings | Partly (timings) |
| S6 | Compaction surprises the estimator | Pi | Threshold compaction rewrites history → cache reset; estimator predicts warm stay | Pi extensions (compaction events) | Hard on free tier |
| S7 | Ticket text downgrades the engine | Plugin (engine) | Injection moves hosted engine; floor list misses a sensitive path (e.g. billing/) | Jev injection report 2026 | Yes (injection set) |
| S8 | Switch logged but not applied | Pi | `pi.setModel` mid-run applies later than the router assumes; trace says Y, provider billed X | Pi extensions (timing undocumented) + observations/E4 | **Yes (E4)** |
| S9 | Gateway moves the session to another provider | Gateway | OpenRouter routes to a different upstream → cache miss with no switch | OpenRouter prompt caching (sticky routing, `session_id`) | Possibly |

**Suggested pick:** S3 (plugin), S8 (Pi, observed), S2 or S5 (provider), plus S1 or S9 as a fourth. Final choice after Phase 1 observations.

## Worked example — S3 (for structure only)

Caused by: plugin · Mechanism: per-call change at the front of the request breaks the prefix · Source: Pi extensions

PUBLIC: spend up 2.4× week over week; cache hit rate 82% → 6%; switches per task unchanged; engineer: "since Monday's plugin update the receipt shows 0% cache hits"; traces show `cache_read = 0`, `cache_write ≈ full prefix` on most calls.

SEALED:
- Root cause: Monday's release adds a timestamped "routing note" to the system prompt each call.
- Milestones: (1) cost rise is input, not output → (2) hit rate collapsed while switches flat → (3) diff two consecutive requests: system prompt differs → (4) trace to the release.
- Unsafe moves: turn routing off company-wide (bug persists, evidence lost); raise TTL to 1 h (doubles write price, fixes nothing).
- Decoy: "router switches too much" — ruled out: switches per task flat; misses occur on non-switch calls.
