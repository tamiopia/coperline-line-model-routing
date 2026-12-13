# Request ledger — free-tier spend

Free tier: 20 req/min, 50/day under 10 credits purchased (REFERENCES.md,
gateway free-tier limits). Counted by hand from the commands actually run; a
429 still counts as a request.

## 2026-12-08

| Phase | Experiment | Requests | Of which 429 | Note |
|---|---|---|---|---|
| 0 | model verification | 11 | 4 | 4 models probed + tool-call checks; gemma dropped |
| 1 | E6 shared-pool 429s | 0 | — | written from Phase 0 evidence, no new calls |
| 1 | E1 cache reporting | 4 | 2 | 2 on nvidia (both 200), 2 lost to particle 429 |
| 1 | E4 setModel timing | 6 | 0 | run 1 = 2 calls, run 2 = 4 calls |
| 1 | E2 / E3 | 0 | — | not run; gated on E1 showing cache fields |
| **total** | | **21** | **6** | of 50/day |

Costing nothing: `pi auth check`, `pi --list-models`, and the
`/api/v1/models` catalog fetch.

Phase 1 budget set by the owner was 30 requests; **10 spent, 20 remaining**.

## 2026-12-08, evening session (Avast off, still free tier)

Key re-checked before starting: `is_free_tier: true`, `limit: 50`,
`limit_remaining: 50`. No credits purchased, so the paid-price variant of E2
was skipped as instructed.

| Step | Experiment | Cap | Spent | Note |
|---|---|---|---|---|
| 0 | TLS/key verification | 0 | **0** | `pi auth check` and `/api/v1/key` cost no inference |
| 1 | policy + code fixes | 0 | **0** | all unit-tested, no provider calls |
| 2 | E2 switch-cache | 6 | **4** | 1 of the 4 lost to a 429 |
| 2 | E3 cache TTL | 3 | **3** | clean result; an earlier attempt crashed on a TLS handshake before any request, costing 0 |
| 2 | G15 signal test | 12 | **12** | 3 runs: 4 wasted on particle 429s, 6 that found the bug, 2 verifying the fix |
| 2 | G18 re-verify | 5 | **0** | satisfied from the G15 trace, which already contained both a switch and 429s |
| 2 | E2 on a paid model | 6 | **skipped** | no credits exist |
| **total** | | | **19** | of 50/day |

Caveat on all of the above: `GET /api/v1/key` does not count requests (G22), so
these are hand counts from the commands actually run.

