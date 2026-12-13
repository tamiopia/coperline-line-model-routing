# E10 — tokens-per-minute block and the context guard (2026-12-11)

Live tuning run: `scripts/run_config.sh Best runs/tuning/livetest-ids.txt`
(task `swe-rebench/macbre__sql-metadata-553`, folder
`runs/tuning/Best/2026-12-11__19-44-29`).

What happened:
- Call 1 worked: 1,196 input tokens, 111 output tokens (trace `usage` record).
- The agent ran `ls -R` from `/`. The observation held the whole tree.
- Call 2: code 413, "Request too large for model `openai/gpt-oss-120b` ...
  on tokens per minute (TPM): Limit 8000, Requested 19249". Retry-After 85 s.
- Pi ended the turn. No code fix was made. Reward 0.

Why a wait cannot fix it: the request itself is 19,249 tokens, above the
8,000-per-minute limit. Waiting only helps many small calls in one minute.

Fix (policy 0.9.0):
- `tool_result` cap: one tool result may add at most 2,000 estimated tokens.
  Head and tail stay; the middle is replaced by a note that says so.
- Compaction between calls past 6,000 estimated context tokens.
- Pacing of call starts against the 8,000 tokens-per-minute window.
- Per-model `tokens_per_minute: 8000` in policy.yaml; guard actions traced
  as `context_guard` records.

Verified: unit tests 171/171 pass (`node --experimental-strip-types --test
test/*.test.ts`), including new context-guard tests. Live rerun pending.

## Live rerun (2026-12-11, folder runs/tuning/Best/2026-12-11__19-58-26)

- Policy 0.9.0 loaded in Harbor (`extension_loaded`, providers cheap/strong).
- Call 1: 200, usage 1,196 input / 114 output.
- The agent listed the filesystem root again. The guard fired:
  `context_guard:cap_tool_result`, before_tokens_est 10,925, limit 2,000.
- Call 2: 200 (not 413). Usage 3,978 input / 59 output.
- The agent then ran `grep -R "func Parser" -n . | head` from `/`. That search
  was still running after 41 minutes inside the task container, so the run was
  stopped by hand. It had consumed 2 successful calls in total. No verifier
  result exists for this run; do not count it as a task result.
- Note: `session_id` is null in these trace lines. The Harbor Pi adapter runs
  with `--print --mode json`; the trace writer keys off session events. Not a
  guard issue, recorded here so nobody reads it as a missing session error.

## Second rerun with command timeout (2026-12-11, policy 0.10.0, folder runs/tuning/Best/2026-12-11__20-50-02)

Full completion, no hand stop:
- 54 trace lines for this run; 10 provider responses, all HTTP 200.
- Guard actions: cap_tool_result 3, command_timeout 8, wait_for_window 4,
  compact 1. No 413. No 41-minute hang.
- 8 calls, 1 switch (step_down:clean_turns=3, strong -> cheap), models used
  [strong, cheap]. Receipt: switches 1, calls 8.
- Runtime 12m 10s. Verifier completed and scored reward 0: 1 of 2 tests
  passed (`test_alter_table_indices_index PASSED`,
  `test_alter_table_indices_key FAILED`: expected ['foo_table'], got
  ['foo_table', 'bar']). This is a task result, not a harness failure.
- Groq key check after the run: models endpoint 200 (value never printed).
