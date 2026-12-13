# G18 — Is a real switch still counted when a provider error happens nearby?

**Question:** the E7 fix moved provider errors onto their own trace records so
that the filter excluding them from switch counts could not also hide a genuine
switch. That fix was unit-tested but unverified against a live run.

**Method:** no dedicated requests. The G15 run (2026-12-08) happened to contain
both conditions — two real routing switches and four upstream 429s — so it is a
valid end-to-end check. Trace: `raw/G15-signal-trace.jsonl`.

**Date:** 2026-12-08 · **Requests spent:** 0 (cap was 5; satisfied from data
already collected)

## Result

| Check | Outcome |
|---|---|
| provider_error records | 4 |
| each carries `decision: null` | yes |
| `retry_count` progression | 1, 2, 3, then 1 after recovery |
| records with `switched: true` | 2 |
| each of those carries `provider_error: null` | yes |
| switches counted by the receipt filter | **2** |

The receipt printed `made 2 | blocked 0` and, separately,
`provider errors 4 (retries 7) - not counted as switches`.

## Conclusion

**G18 closes.** Both facts survive independently: the 429s are recorded with
their retry counts, and the two real switches
(`step_up:failed_commands_in_a_row` and `step_down:clean_turns=3`) are still
counted. Under the old layout the switch sharing a record with a 429 was
silently dropped, giving `made 0` while the model mix plainly showed a switch.

Worth noting what this does **not** mean: one of those two counted switches was
itself spurious — the `step_down:clean_turns=3` caused by clean turns
accumulating during the outage (G15, now fixed, G21). G18 only establishes that
switches are *counted* correctly, not that every counted switch was *justified*.
