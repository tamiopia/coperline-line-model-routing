# E18 diagnosis — why E17 stopped at 20 calls with 0 edits (read-only)

Run: `runs/tuning/Best/2026-12-12__14-04-24` (`macbre__sql-metadata-553` only,
Best, Groq `openai/gpt-oss-120b`, `max_turns: 50`). No held-out task ran.
Nothing was changed for this diagnosis.

Session log: `agent/pi/sessions/2026-12-12T11-05-51-629Z_01a269ee-...jsonl`
(44 lines). Trace: lines 1304–1388 of `traces/harbor/Best/decisions.jsonl`.
Raw provider response bodies are **not stored** in this run. Unknown where
that is stated below.

## 1. Source of "grep"

Tool names sent to the model (`toolsAdded` in session line 3, the exact tool
schema objects): **`read`, `bash`, `edit`, `write`**. No `grep` tool exists
in the schema.

Where the model could see the word "grep" before its first loop — exact line
(Pi system prompt, `sections.tools`):

> `- bash: Execute bash commands (ls, grep, find, etc.)`

That is the only mention in the system prompt. Rules repeat the idea in
other words: `Use bash for file operations like ls, rg, find`. The task
text has no "grep". `config.json` has `"skills": []`, so no skill text was
sent. No example with a `grep` tool was sent (examples on disk register
other names).

Answer: **Yes**, "grep" is mentioned to the model once, as an example bash
command inside bash's description. **No**, it is not in the tool schema.
The model turned the example command into a tool name.

## 2. The 7 calls that were not tool calls

20 provider calls. 13 parsed as tool calls. The other 7 are the 7 error
responses (session lines 11, 17, 23, 27, 35, 39, 43). All 7 are the same
shape. Stored form, verbatim (first one; the rest differ only in reasoning):

```
stopReason: "error", usage all zero, content: [thinking only]
thinking: "We need behavior for ALTER TABLE ADD KEY vs ADD INDEX regarding
tables detection.\n\nSearch for handling of TABLE_ADJUSTMENT_KEYWORDS."
errorMessage: "Tool call validation failed: tool call validation failed:
attempted to call tool 'grep' which was not in request.tools"
```

Answer: **No.** None of the 7 is a tool call in plain text, XML, or special
tokens that a parser missed. Each one carried a real structured tool call
named `grep`; the harness rejected it before Pi stored it, so the stored
record holds only the reasoning text and the error. The raw response body
from Groq was not saved, so its exact wire form is **unknown** — but the
error text proves a structured `grep` call arrived and was rejected.

Note: the model itself used `grep` correctly once, as a bash command
(session line 29: `bash {"command":"grep -n \"tables\" -R testbed/..."}`).

## 3. Recovery message after each failed "grep" call

The model received this exact message (session `custom_message` lines 12,
18, 24, 28, 36, 40 — byte-identical every time, only timestamps differ):

> `Your last tool call was rejected by the harness. Call the same tool again with valid JSON arguments that match its schema. Reason: Tool call validation failed: tool call validation failed: attempted to call tool 'grep' which was not in request.tools`

(Before the first injection, after 6 more good calls, the next failure got
the same message but with "same tool" logic applied after a good call —
all 6 injections above are identical text.)

- Lists the valid tool names? **No.**
- Says how to grep with another tool? **No.** It says "call the same tool
  again" — the one tool that does not exist.
- Same every time? **Yes**, verbatim. Source: `policy/policy.yaml` line 395
  (`tool_call_error_prompt`), appended with the raw error.

## 4. What stopped the run at 20

`max_turns: 50` trace: `scripts/run_config.sh` line 62
(`MAX_TURNS="${MAX_TURNS:-20}"`, env `MAX_TURNS=50` for E17) → line 119
`--ak max_turns=50` → run `config.json` / trial `config.json`:
`"max_turns": 50` → Harbor pi agent writes `/tmp/harbor-pi-agent/max-turns.ts`
(Harbor source, `_build_max_turns_extension`):

```ts
const maxTurns = 50;
let completedTurns = 0;
pi.on("turn_end", (_event, ctx) => {
  completedTurns += 1;
  if (completedTurns >= maxTurns) ctx.abort();
});
```

The extension was loaded — the pi command in `job.log`/`trial.log` carries
`--extension /tmp/harbor-pi-agent/max-turns.ts`, and the system prompt block
the extension appends ends with `You have a hard budget of 50 model turns`
(no copy is stored in the session `sections`; presence proven by the
command line). No hidden default of 20 exists in Harbor: `max_turns`
default is `None`, extension added only when set. The only "20" in our
scripts is the `MAX_TURNS` fallback default we overrode.

**The limit that fired was the recovery budget, not turns.** Proof:

- The 7th `grep` failure lands at call 20. Trace lines 1382–1388 read
  `recovery:budget_exhausted` with `"tool_call_errors": 6` (policy:
  `tool_call_error_max_retries: 6`, `policy.yaml` line 379), then
  `{"type":"agent_settled","aborted":false}` and the receipt
  `{"switches":0,"calls":20,...}`.
- Counting: 13 good tool calls + 7 rejected `grep` calls = 20 calls. The 6
  recovery retries were spent (1st failure + 6 retries all failed... the
  trace counts 6 tool-call errors at exhaustion: recovery fired at calls 4,
  7, 10, 12, 16, 18, and the 7th failure at call 20 exhausted the budget
  with no message injected after it — session has 6 recovery messages, not
  7).
- Aborted is `false`: the max-turns abort never fired. 20 turns < 50.

So the run stopped at 20 because **6 recovery retries ran out**, after
wiggling between good `read`/`bash` calls (which reset the consecutive
counter) and repeated `grep` calls. Coincidence with the number 20 only.

## Conclusion for Part 2

A fix in the error message is well-aimed: the message never named the real
tools and told the model to retry the non-existent tool. Unknowns that
remain: the raw Groq wire form of the rejected calls (not stored). Proceed
to Part 2 as ordered (this diagnosis shows no hidden limit of 20, so the
stop-and-report rule does not trigger).
