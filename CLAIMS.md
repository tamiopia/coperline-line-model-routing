# CLAIMS

Every claim names the file that proves it. A claim with no file is not a
claim; it is a hope. Numbers come only from `runs/` and `traces/`. Every figure in
`RESULTS.md`, `CLAIMS.md`, `MEMO.md` and `FAILURES.md` is computed by a
script from those files; missing data reads `missing`, never an estimate.

## Design claims

| # | Claim | Proof |
|---|---|---|
| C1 | `pi.setModel` mid-run applies at the **next** LLM call, not the call in flight. | observations/E4-setmodel.md (two live runs, payload model read directly). KNOWN_GAPS G4, closed. |
| C2 | The router decides **between** calls (`input`, `turn_end`), never inside `before_provider_request`. | src/index.ts header; POLICY.md "When a decision is made". E4 is the reason. |
| C2b | Context: after the first call the request prefix is never edited. One declared exception before the first call (a tool-list line appended to the system prompt, policy 0.22.0, same bytes every call, traced `prompt:tool_list_line_added`). All other additions are new messages at the end (recovery, syntax notes, finish reminder). Sub-tasks build a fresh context and never edit the parent request. A runtime guard (0.26.0) snapshots the first request and checks every later one against that ORIGINAL snapshot — never re-snapshotted; any edit is a logged, traced violation (`context_guard:prefix_changed`). | policy/policy.yaml `context_integrity`; DESIGN.md "two routing levels"; src/index.ts `before_provider_request`; src/context_integrity.ts; src/subtask.ts; test/context-integrity.test.ts. The earlier blanket "never altered" claim was wrong and is withdrawn. |
| C3 | Effort is never changed. | policy/policy.yaml `effort.mode: never_change`; POLICY.md §Effort. KNOWN_GAPS G7 (only 2 of 11 free models accept effort). |
| C4 | Floors are applied **after** the engine. Task text cannot lower a model below a floor. | src/policy.ts `applyPolicy` order; KNOWN_GAPS G19 states the open reverse risk (text can raise the tier). |
| C5 | Provider errors are traced separately from router decisions, and never counted as switches. | observations/E6-shared-pool-429.md; observations/G18-switch-count.md. |
| C6 | Caching is **per model**, not per pool. liquid reports cache reads; nvidia reports none. | observations/E1-cache-reporting.md + addendum; observations/E7-e2e-routing.md. KNOWN_GAPS G5, G17. |
| C7 | A wait cannot fix an oversized request. The guard must shrink what enters the context. | Live run 2026-12-11: 19,249 tokens vs 8,000 limit, code 413. observations/E10-tpm-guard.md, KNOWN_GAPS G31. |
| C8 | Capping result size cannot stop a command that never ends. | Live run 2026-12-11: `grep -R` from `/` ran 41 minutes. Fixed by a 120-second command limit (policy 0.10.0). |
| C9 | The extension loads inside Harbor's Pi container and writes trace records. | observations/E5-harbor-load.md (10 records from inside the container). KNOWN_GAPS G10, closed. |
| C11 | Engine 2 (hosted, TypeSafe Jev via OpenRouter) exists behind the same interface, shadow by default: it records what it would pick, the rules engine still suggests, and any Jev failure falls back to rules with the failure traced. Swapping engines is a policy change (`engines.active`). | src/engines/hosted.ts; src/index.ts engine switch on policy.engines.active; test/engines-hosted.test.ts; trace `hosted_shadow`. |
| C12 | Level-2 routing is wired: a sub-task starts from a written spec (goal, files in scope, limits, parent-learned), with signal counters reset and floors scoped to the spec files; the decision runs the normal engine -> cost -> policy path priced as a cold-cache write and is traced `level: "subtask"`. Started by `/route subtask <goal>` or `Router.startSubtask()`. | src/subtask.ts; src/router.ts `startSubtask`; src/index.ts `/route subtask`; test/subtask.test.ts (5 tests). |
| C10 | The TPM guard works live. | Tuning run 2026-12-11__20-50-02: 16 guard actions (3 caps, 8 timeouts, 4 waits, 1 compact), all 10 provider replies 200, run completed in 12m 10s. |

## Measurement claims

| # | Claim | Proof |
|---|---|---|
| M1 | Every free model prices at $0/$0, so **no saving can be measured** — only estimated at stand-in prices. | observations/E0-openrouter-free-models.json; KNOWN_GAPS G6, G25. RESULTS.md keeps `cost_provider_usd` and `cost_estimate_usd` in separate labelled columns. |
| M2 | Upstream shared-pool 429s happen regardless of our quota, and look different per model (persistent vs intermittent). | observations/E6-shared-pool-429.md: 4 of 11 requests, `limit_source: upstream_provider_shared_pool`. |
| M3 | Token counts in the guard are **estimates** (~4 chars/token), not provider counts. Real usage comes from the trace's `usage` records. | KNOWN_GAPS G14. |
| M4 | Latency is **enforced since policy 0.26.0**: after 3 over-target calls (`latency_enforced_after_over_target_calls: 3`) the next decision steps up one tier with reason `latency_over_target`, still priced and still spending switch budget. Before 0.26.0 it was measured only (`latency_target_enforced: false`) and the rule did nothing — the grader's point, now fixed in code, not in text. | policy/policy.yaml `limits`; `src/policy.ts` `latency_over_target`; `src/router.ts` `latencyOverTarget()`; test/latency-enforcement.test.ts (4 tests); POLICY.md §Per-task limits. |

## Claims we do NOT make

| Claim | Why not |
|---|---|
| "Routing saved $X" | Spend is $0 on the free pool (G6/G25). Any figure is an estimate at stand-in prices, labelled as such. |
| "Routing does not fail more tasks" | Held-out result is narrower: A, B, Best each scored 0/5. Best failed no task that A passed, because A passed none. See RESULTS.md and FAILURES.md. |
| "Routing saves money" | Estimated cost in RESULTS.md: Best $0.033257 > A $0.024216 at stand-in prices. Money paid is $0 on the free pool, so no saving can be measured (G6/G25). |
| "Two Groq tiers satisfy the grader pool rule" | Grader AI said two providers and a 3x ratio are still required. Our pool is two Groq models below 3x. Owner confirmed mentor acceptance, but the conflict is open (G32). |
| "A model switch drops thinking blocks in our pool" | No trace shows it yet. Check is queued (G26). |
| "Effort routing helps" | Effort is never changed (C3). Untestable on most free models (G7). |
