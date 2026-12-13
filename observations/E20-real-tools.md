# E20 — real grep/find/ls tools (policy 0.18.0, 2026-12-12)

E19 finding (owner decision): the alias is not possible. A call to a tool
that is not in `request.tools` is stopped by the provider (Groq) before
its arguments reach any extension code — E19's 6 saved blocks held the
thinking text only, never the arguments. So the names must be real tools.

## Path taken: built-ins exist. No new tool code.

Pi ships built-in read-only `grep`, `find`, `ls` tools (docs: `cli.md`
`--tools` table; `settings.md`: "Available built-in tools are read, bash,
powershell, edit, write, grep, find, and ls"; `extensions.md`: "Extensions
can override built-in tools (read, bash, powershell, edit, write, grep,
find, ls)"). They are inactive by default (`defaultTools` = read, bash,
edit, write). Grep runs ripgrep inside Pi.

Change (one): at `session_start` the plugin adds `grep`, `find`, `ls` to
the active tools via `pi.setActiveTools()` — before the first provider
request, so the list is stable for the whole task. The list is a policy
key (`recovery.extra_builtin_tools`, policy and code must match; policy/policy.yaml is the single source of truth (rule 8)), policy 0.18.0. `sed`
was not added. E18 split, budget 6, bash description: unchanged.

Tests: 4 new in `test/extra-tools.test.ts` (extras are exactly
grep/find/ls; the list logic; the 7 names through the payload parser;
the policy key). Suite: **202 pass, 0 fail**. POLICY.md regenerated;
vendor synced. The tools themselves are Pi built-ins; the run below is
the proof they execute and return output.

## Run

`runs/tuning/Best/2026-12-12__14-40-12` (`macbre__sql-metadata-553` only,
Best, `groq/openai/gpt-oss-120b`, `max_turns: 50`). No held-out task ran.

- Did it make at least 1 edit? **No.** 0 edit calls, 0 write calls.
- Calls: 37 (receipt `{"switches":0,"calls":37,"models_used":["strong"]}`).
- Calls per tool: read 16, grep 10, bash 6, ls 3, find 0, edit 0, write 0.
  Total good tool calls: 35.
- Rejected calls: 1, name `assistant<|channel|>commentary` (a channel
  leak, session line 57). No `grep` rejections. Bad JSON: 0.
- budget_exhausted records: **0**. Recovery records total: 1 (that leak).
- Model switches: 0. Provider errors: 0 (37 replies, all 200, all strong).
- Reward: 0. Tests: `test_alter_table_indices_key` FAILED,
  `test_alter_table_indices_index` PASSED (1 of 2). No edit, so the failed
  test is the task's original bug.
- Cost: $0.0955 (`result.json`). Tokens: 462922 in, 2796 out, 370432 cache.
  Free requests used: 0.

Tool list proof: session line 3 `toolsAdded` =
`read,bash,edit,write,grep,find,ls`; system tools section lists all 7.
Trace proof: `tools_enabled` record
`{"added":["grep","find","ls"],"active_after":["read","bash","edit","write","grep","find","ls"]}`.
Grep ran as a real tool, e.g. session toolCall
`{"name":"grep","arguments":{"path":"/testbed/sql_metadata/parser.py","pattern":"ALTER"}}`
(pi.txt line 2139).

## What stopped the run: the agent finished on its own.

Last assistant message (session line 77): `stopReason: "stop"`, thinking
only (`"Use bash."`), no tool call, no refusal. Pi then settled normally:
`{"type":"agent_settled","aborted":false}` (pi.txt line 2140), then the
receipt at call 37. Not the turn limit (37 completed turns < 50, no abort),
not the budget (0 exhausted records). The model simply stopped calling
tools after 37 calls of reading and searching.

## Meaning

The grep loop is fixed for real: 10 grep calls ran, none rejected, the
budget never emptied, and the run lasted 37 calls instead of dying at 20
or 24. But the result is still reward 0 with 0 edits: given working
search tools, the model read the file 16 times, searched 19 times across
tools, concluded the file "is corrupted", and gave up. The binding limit
is now plainly the model's willingness/capability to make an edit — G42
moves from "tool discipline" to "no edit attempts at all". Evidence:
`runs/tuning/Best/2026-12-12__14-40-12/agent/pi.txt`, the session file in
`agent/pi/sessions/`, `verifier/report.json`, trace lines 1921–3763 of
`traces/harbor/Best/decisions.jsonl`, `observations/E19-shell-alias.md`.
