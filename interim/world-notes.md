# World notes — Copperline (interim draft)

Working notes for the Sim Hours world. Not the submission format; the owner
transfers these into the authoring tool.

## The company

**Copperline** — payments company, Toronto, 220 engineers. Settles card
transactions for Canadian merchants. Money moves, so a wrong edit in the wrong
directory is a financial incident rather than a failed test.

Engineering is organised around a monorepo. The directories that matter for
this world:

| Path | What lives there | Why the router cares |
|---|---|---|
| `payments/` | settlement, ledger posting, acquirer reconciliation | floored to the strong tier |
| `auth/` | session handling, token checks, API keys | floored to the strong tier |
| `billing/` | invoices, statements | **not** floored — deliberate gap, see I-decoys |
| `web/`, `docs/` | front end, documentation | routinely cheap-tier work |

## The agent and the plugin

Engineers run the **Pi coding agent** (pinned 1.8.0) inside Docker. Pi has no
permission system and extensions run with full OS access, which is why nobody
runs it on a host with real credentials.

The **Copperline Router** is a Pi extension. Parts, as an engineer would name
them:

- **engine** — suggests a (model, effort). Engine 1 is `rules`: no LLM, reads
  ticket keywords, touched paths and in-run signals. Engine 2 is `hosted`: a
  cheap model asked to judge. Swapping engines changes no rule.
- **policy** (`policy/policy.yaml`) — one readable file. Decides, and enforces
  **floors** after the engine has spoken. `POLICY.md` is generated from it.
- **signals** — failed commands, failing test runs, repeated edits to one file,
  turns without progress, invalid tool calls, broken output format.
- **cost** — prices stay-vs-switch against the warm prompt cache before any
  switch happens.
- **trace** — one JSONL line per decision, including `provider_error` and
  `retry_count`.
- **commands** — `/route` explains the last decisions in plain words,
  `/route off` pins one model, and an end-of-task **receipt** reports model mix,
  cache hit rate and an estimated counterfactual.

## Providers and the gateway

All model traffic goes through **OpenRouter**. Three tiers in the pool, though
the mid tier is currently disabled for unreliability:

| Tier | Model | Notes |
|---|---|---|
| strong | `nvidia/nemotron-3-ultra-550b-a55b:free` | reports **no** prompt caching |
| mid | `particle-ai/particle-1:free` | **disabled**: 429 on 8 of ~10 attempts |
| cheap | `liquid/lfm-3-1.7b:free` | reports real cache reads; 300 s TTL |

Facts that generate incidents:

- Free models sit on **shared upstream pools** and return 429 regardless of our
  own quota. Measured 4 of 11 requests on one day, with three distinct
  `provider_error_code` values (`429`, `admission_queue_timeout`,
  `model_rate_limit_exceeded`).
- Prompt caching is **per model, not per gateway**: liquid caches, nvidia does
  not. A cached prefix **survives** switching away and back.
- Cache TTL is ~300 s, measured: held at +20 s, gone at +310 s.
- Prices are stand-ins. Every runnable model is free, so a measured saving is
  $0 vs $0 and every cost figure is an estimate.

## The CI and the dashboards

- **CI** runs the settlement test suite. It is slow — minutes, not seconds —
  which matters because an agent waiting on CI goes idle past the cache TTL.
- **Cost dashboard** shows spend per task per team, and a cache-hit-rate panel.
  Finance reads the first; nobody reads the second until something breaks.
- **Traces** land in `traces/*.jsonl`, one line per decision. This is the only
  place where "what the router decided" and "what the provider did" can be
  compared, which is what makes several incidents solvable at all.

## Who gets paged

Ownership is not the same as being woken up. The page routes by symptom, which
is why several incidents land on the wrong person first.

| Part | Owner | Who is PAGED when it misbehaves | First symptom they see |
|---|---|---|---|
| the plugin (engine, policy, cost, trace) | platform engineer | **platform on-call** | a spend alert or a complaint about model choice |
| `policy.yaml` floors | payments team lead (approves changes) | **payments on-call** | a `payments/` change ran below the floor — alerted off the trace, not the dashboard |
| cost ceiling breaches | platform engineer | **nobody** — it is a receipt line, not an alert | surfaces late, in a weekly cost review |
| cache hit rate collapse | platform engineer | **finance analyst notices first**, then pages platform | spend up week over week with flat task volume |
| provider 429s / shared-pool outages | nobody owns the upstream | **platform on-call**, who cannot fix it | tasks stall; the page says "agent not progressing" |
| Harbor / eval runs | platform engineer | **whoever is running the eval** | a run that never produces results |
| CI slowness (the cause behind I5) | build team | **build on-call** | slow pipeline complaints — never connected to routing cost |

Two deliberate mismatches, because they are what makes the incidents hard:

1. **Cost-picture failures page nobody.** The savings line on a receipt has no
   alert behind it. I5 is discovered by a VP asking why the finance number has
   not moved, weeks after the receipts started overstating.
2. **Provider outages page the person who cannot fix them.** Platform on-call
   gets woken for an upstream shared pool they have no control over, which is
   exactly the pressure that makes "just retry harder" or "pin everyone to one
   model" attractive — both listed as unsafe moves.

## The people

- **A VP of Engineering** who asked for a router that can be read, switched
  off, explains itself, and gets an honest answer even if routing does not pay.
- **A payments team lead** who cares only that `payments/` never runs on a
  small model.
- **A platform engineer** who owns the plugin and reads traces.
- **Finance**, who sees the bill and not the reasons.

The useful tension: the VP wants savings, the payments lead wants floors, and
the floors are what stop the savings. Any incident that quietly weakens a floor
looks like a win on the dashboard.
