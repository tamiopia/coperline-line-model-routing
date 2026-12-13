# E18 — split recovery message (policy 0.17.0, 2026-12-12)

One change: an unknown-tool error now gets its own message. Everything else
is the same as E17 (same tuning task, Groq strong, `max_turns` 50, recovery
budget 6, bash description unchanged).

## The change

- `policy/policy.yaml` (0.17.0): new `recovery.unknown_tool_prompt`:
  `Tool "{tool}" does not exist. Do not call it again.\nAvailable tools: {tools}.\nTo search files, use bash, for example: grep -rn PATTERN PATH\n`
- `src/recovery.ts`: `unknownToolName()` (a plain invented name; a channel
  leak keeps its own kind), `toolNamesFromPayload()` (real names from
  `request.tools`, never a typed-in list), `recoveryMessage()` (pure split:
  unknown tool → new message; bad JSON/args → old message unchanged;
  channel leak → its own message).
- `src/index.ts`: reads the tool names from each `before_provider_request`
  payload; saves raw provider stream events (`raw_provider_event` trace
  lines, plus one `rejected_call_raw` block per rejected call) so a
  rejected call keeps its raw response body as evidence. E17 lost this.
- Tests: 5 new in `test/recovery.test.ts` (unknown tool gets new message
  with the real list; bad args keep the old message; channel leak keeps its
  own). Policy version asserts updated to 0.17.0 (owner rule: the message
  and version change were ordered in chat). POLICY.md regenerated; vendor
  copy synced.

## Run

`runs/tuning/Best/2026-12-12__14-22-54` (`macbre__sql-metadata-553` only,
Best, `groq/openai/gpt-oss-120b`, `max_turns: 50`). No held-out task ran.

- Did it make at least 1 edit? **No.** 0 edit calls, 0 write calls.
- Calls: 24 (receipt). Tool calls: 17 good (bash 10, read 7); 7 rejected
  (6 unknown-tool, 1 bad JSON).
- Grep calls after the first new message: **4** (plus 1 `sed` call, same
  error kind). Before the first new message: 1 `grep`. The new message was
  sent 5 times (4× grep, 1× sed); the bad-JSON one kept the old message.
  The model did use real `grep -n` bash commands between failures — it
  knows the command, but keeps also calling it as a tool.
- Recoveries: 6 retry records + 2 `recovery:budget_exhausted` at call 24
  (`tool_call_errors: 6`). The run ended on the budget again, not on turns
  (24 < 50), not on a provider error. 0 model switches, 0 provider errors
  (all 24 replies 200, all strong).
- Reward: 0. Tests: `test_alter_table_indices_key` FAILED,
  `test_alter_table_indices_index` PASSED (1 of 2). No edit, so the failed
  test is the task's original bug.
- Cost: $0.0261 (`result.json`). Tokens: 128568 in, 737 out, 105216 cache.
  Free requests used: 0 (no `:free` model in the usage records).

Message the model actually received (session `custom_message`, verbatim):

```
Tool "grep" does not exist. Do not call it again.
Available tools: read, bash, edit, write.
To search files, use bash, for example: grep -rn PATTERN PATH
Reason: Tool call validation failed: tool call validation failed: attempted to call tool 'grep' which was not in request.tools
```

## Meaning

The split works as built (right message, real tool list, old message kept
for bad args, raw bodies now saved — 425 `raw_provider_event` lines and 6
`rejected_call_raw` blocks in the trace). But the model still loops on
invented tool names after being told plainly. E17's cause is confirmed;
this fix does not stop it. Next case applies on the decision list:
**still loops on grep**.

Evidence: `runs/tuning/Best/2026-12-12__14-22-54/agent/pi.txt`, session
`.../pi/sessions/2026-12-12T11-26-*.jsonl`, `verifier/report.json`, trace
lines 1389–1920 of `traces/harbor/Best/decisions.jsonl`,
`observations/E18-diagnosis.md`.
