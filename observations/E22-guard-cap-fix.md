# E22 — context-guard cap fix and the first pass (policy 0.19.0, 2026-12-12)

Fix for the E21 fault. One change in kind, three parts:

1. The cap is now a share of the model's per-minute token limit.
   `context_guard.tool_result_limit_share: 0.25` — one result may use at
   most a quarter of the current model's `tokens_per_minute`. On the
   250,000/min Groq models that is 62,500 tokens, so a 44 KB file
   (~14,687 tokens at 3.0 chars/token) passes whole. On the old 8,000/min
   free limit it is exactly the old 2,000 cap, so the case the cap was
   built for is unchanged. No declared model limit = never cut. The
   E12 room check (`toolResultBudget`) can still tighten the share when
   the context already built has little room left; it can never loosen
   past the share. The old fixed key `tool_result_limit_tokens` is gone
   from policy and code (no code path reads it).
2. The cut note names the read tool's real range arguments. Policy key
   `context_guard.tool_result_truncated_note` (with `{before}`/`{limit}`
   filled at runtime): "For the read tool, ask again with offset and
   limit to see the middle; for other tools, run a narrower command."
   The built-in fallback note in `capText` says the same when no
   template is configured.
3. The trace now records `share`, `model_limit_tokens`, and
   `model_limit_is_cap` (true when the share cap binds, false when the
   room check binds) on every `cap_tool_result` record, so the next
   "was it cut, and by which rule" question is answerable from the
   trace alone.

Tests: 208 pass, 0 fail (6 new in `test/context-guard.test.ts`: the
share values, the 44 KB file whole on 250,000/min, the same file still
cut on 8,000/min, the note naming offset/limit with both placeholders
filled, the built-in note, the real policy keys). POLICY.md regenerated
and `--check` clean. Vendor synced. Version 0.19.0.

## Run

`runs/tuning/Best/2026-12-12__15-15-51` (`macbre__sql-metadata-553` only,
Best, `groq/openai/gpt-oss-120b`, `max_turns: 50`). No held-out task ran.

- Did it make at least 1 edit? **Yes — 4 edit calls**, all to
  `sql_metadata/keywords_lists.py` (session lines 19, 25, 29, 35),
  putting `"KEY"` into the relevant-keywords set. That is the fix the
  task needs.
- Reward: **1**. Both tests pass: `test_alter_table_indices_key`
  PASSED, `test_alter_table_indices_index` PASSED (`resolved: true`).
  First reward 1 on this task after E15–E20 all scored 0.
- Calls: 28 (receipt `{"switches":0,"calls":28,"models_used":["strong"]}`).
- Calls per tool: read 7, bash 5, ls 4, edit 4, grep 0, find 0, write 0.
  Good tool calls: 20.
- First read of parser.py (session line 14): 44,061 characters, whole
  file, contains `def tables`, no guard note. In E20 the same read was
  6,000 characters (head + tail) with the middle cut. Trace: 0
  `cap_tool_result` records in this run. The cap never fired.
- Rejected calls: 1 `commentary` (session line 9) and 7 bad-JSON
  restarts. Recoveries fired 9 times; 2 hit `budget_exhausted`. The
  run still finished: the last assistant message (line 59) is an
  `error` stop whose thinking says "Now run full test suite." Pi
  settled normally (`{"type":"agent_settled","aborted":false}`) and
  the verifier then passed both tests. The budget exhaustion cost the
  model its final test run, not the task.
- Model switches: 0. Provider errors: 0 (28 replies, all 200, all
  strong). Free requests used: 0.
- Cost: $0.0653 (`result.json`). Tokens: 315,237 in, 3,476 out,
  257,280 cache. Runtime 5m 52s.

## Meaning

E20's model never edited because our cap hid the file's middle from
it 15 times; with the middle visible, the same model on the same task
found the one-line fix in 4 edits and passed. The binding limit was
ours, not the model's. The remaining friction in this run is the
bad-JSON restarts (7) that spent the recovery budget — worth its own
look, but it no longer blocks the edit.

Evidence: `observations/E21-corrupted-claim.md`,
`runs/tuning/Best/2026-12-12__15-15-51/agent/pi.txt`, the session file
in `agent/pi/sessions/`, `verifier/report.json`, trace lines 3764–6351
of `traces/harbor/Best/decisions.jsonl`.
