# POLICY

**Generated from `policy/policy.yaml` by `scripts/gen_policy_md.ts`. Do not edit by hand.**

Policy version: `0.26.1`

This is the readable view of the rules the running plugin obeys. The code
reads the YAML at runtime, so if this document and the router ever disagree,
the YAML is what ran and this file is stale.

## Tiers

Cheapest to strongest: `cheap` -> `strong`

## Models

| Tier | Name | Model id | Effort? | Context | Input $/Mtok | Output $/Mtok | Price basis | Cache observed? |
|---|---|---|---|---|---|---|---|---|
| cheap | cheap | `openai/gpt-oss-20b` | no | 131,072 | 0.17 | 0.36 | stand-in (for `openai/gpt-oss-20b`) | no |
| strong | strong | `openai/gpt-oss-120b` | no | 131,072 | 0.33 | 0.71 | stand-in (for `openai/gpt-oss-120b`) | no |

2 of 2 models price as **stand-in**: the model we actually run is free, so the paid listing of the same model is used for estimates. Every figure derived from these is an estimate, never money spent.

## Providers and caching

| Provider | Cache TTL | TTL measured from | Read mult | Write mult | Cache observed? |
|---|---|---|---|---|---|
| groq | 300s | request_start | 0.5x | 1x | **no** |
| openrouter | 300s | request_start | 0.1x | 1.25x | **no** |

## When a decision is made

- Between calls: yes
- Takes effect on: the next call
- Decide inside `before_provider_request`: **no**

## Floors

Applied **after** the engine, so no engine output and no task text can go below them.

| Path | Minimum tier | Why |
|---|---|---|
| `payments/**` | strong | Money movement. A wrong edit here is a financial incident, not a failed test. |
| `auth/**` | strong | Authentication and session handling. Mistakes become security holes. |

## How hard a floor is

A floor-mandated upgrade bypasses the switch gates: **yes**.

If this were off, a spent switch budget or a warm-cache break-even test could block a floor-mandated upgrade, and the session would keep running below a floor — making the floor advisory rather than a floor.

## What counts as progress

Progress means a code change (the edit or write tool, or a write through bash: in-place sed, a redirect, tee, patch) or a test run. Reading a file or grepping is investigation, not progress.

So `turns_without_progress` counts a turn that only read files, and a clean turn for step-down does not start counting until the task has changed code or run the tests. Before that, nothing shows the task is going well, so a cheap model has not earned a step-down. Measured 2026-12-12 (KNOWN_GAPS G42, observations/E15): with the old rule the router stepped strong -> cheap after three read-only turns, and `turns_without_progress` never fired in a run that made no edit in 20 calls.

## Step up

Immediate, on first occurrence: `invalid_tool_call`, `broken_output_format`

With hysteresis, only once the threshold is met:

| Signal | Threshold |
|---|---|
| failed commands in a row | 2 |
| failing test runs in a row | 2 |
| same file edits | 3 |
| turns without progress | 4 |

At most 1 tier(s) per step.

## Step down

- Needs 3 clean turns in a row (no failures, progress made)
- Moves at most 1 tier(s) at a time
- Never below a floor: yes

## Switching

- At most 3 switches per task
- At least 2 calls between switches
- Blocked when the cache is warm and expected remaining calls are below break-even: yes (applies to cost-saving downgrades only; an upgrade is justified by a signal or a floor, never by cost)
- Prefers switching when the cache is cold: yes
- Cold-cache triggers: `idle_exceeds_ttl`, `after_compaction`, `new_subtask`
- Every blocked switch is logged with its rule: yes
- Break-even prior: 30 calls per task, 500 output tokens per call
- Break-even may veto: `downgrades_only`. A dearer model never repays its cache re-warm on cost, so with `downgrades_only` an upgrade is never vetoed on cost grounds — it is justified by a signal or a floor. Cost is still priced and traced for it.

## Per-task limits

- **Cost ceiling: 2 per task** (basis: `stand-in-estimate`). **Enforced**: once estimated spend reaches it, non-mandatory upgrades are refused and traced as `cost_ceiling_exceeded`. A floor can still exceed it, because a payments change does not get cheaper when the budget runs out — and the trace records it when that happens.
- **Latency target: 20000 ms per call.** **Enforced when latency_target_enforced is true** (policy 0.26.0). Every call is timed against it and the receipt reports how many exceeded it. When latency_enforced_after_over_target_calls (default 3) calls in this task have exceeded the target, the next decision steps up one tier (never down; floored paths stay floored) with reason latency_over_target, still priced and still spending switch budget. One slow call alone does not trigger it, and fast calls never add the reason. If latency is the only step-up reason and the current model is already on the top tier (0.26.1), the log reason is latency_over_target_no_higher_tier and no switch happens.

Both figures are in stand-in-price dollars, so the ceiling binds on the ESTIMATE rather than on money spent — every model in this pool is free (KNOWN_GAPS G6).

## Effort

Mode: `never_change`. The router changes the model only. On some providers an effort change invalidates the message cache, and there is no measurement here to justify paying that.

## Context integrity

- edit request prefix: **no**
- edit request prefix after first call: **no**
- edit system prompt once before first call: **yes**
- edit tool list: **no**
- edit tool list after first call: **no**
- append messages at end only: **yes**
- edit earlier messages: **no**
- subtask fresh context allowed: **yes**
- prefix guard enabled: **yes**

## Provider errors

- Retry up to 2 times, honouring `Retry-After`: yes
- On persistent failure, fall back to a model at tier `same` or higher (never a downgrade)
- Counts as a routing switch: **no**
- Traced as: `provider_error`, `retry_count`

## Context guard (tokens-per-minute limit)

Enabled: yes. One tool result may add at most undefined tokens to the context, and at least 200 when the context is already near the limit (that case is traced as over_budget); the guard never calls `ctx.compact()` (a live run proved that ends the agent run); it waits out the oldest window entry when the per-minute limit would be exceeded: yes.

A request is estimated at `chars / 3` plus 400 headroom tokens for the system prompt and tool schemas. A request estimated above the limit is traced as `over_limit`, because a wait cannot shrink the request itself.

A wait alone cannot fix an oversized request, so the guard shrinks a tool result before it enters the context. It never edits the request prefix (see Context integrity). Per-model free-plan caps:

| Name | Tokens per minute | Requests per minute |
|---|---|---|
| cheap | 250000 | 1000 |
| strong | 250000 | 1000 |

## System prompt tool list line

Enabled: yes.

One line is added to the system prompt, built from the real tool list of the request (`{tools}` is replaced at runtime):

> Only these tools exist: {tools}. Run any other command (python, sed, pytest, etc.) through bash.


## Recovery from harness stops

Enabled: yes. At most 2 recovery attempts per task.

- Per-kind caps: tool-call errors 6, stream aborts 2, channel leaks 6.
- At most 3 recoveries in a row with no good call between (0 = no limit).

- Retry an invalid tool call (bad JSON or schema): **yes**
- Retry a dropped or aborted stream: **yes**

A recovery appends one new message with the provider's own error text and asks for one more attempt. It never edits the request prefix, and it is bounded per task. A stop with no error text (for example a user abort) is never recovered.

## Engines

Active: `hosted`. Available: `rules`, `hosted`.

The engine suggests; this policy decides. Swapping the engine does not change any rule above.

- `rules` (no LLM): default tier `cheap`.
  - reads as high-risk: `payment`, `billing`, `auth`, `security`, `migration`, `concurrency`, `race condition`
  - reads as low-risk: `typo`, `rename`, `comment`, `docstring`, `formatting`
- `hosted` (Jev via OpenRouter decisions API): enabled yes, model typesafe/jev-1.14, provider `openrouter`, mode `shadow`, timeout 5000 ms, state max 2000 chars, sensitive threshold 0.5, multi-step threshold 0.5. In shadow mode Jev only records what it would pick and the rules engine still suggests; on any Jev failure the rules engine covers and the failure is traced.

