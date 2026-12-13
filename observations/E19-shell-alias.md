# E19 Step 1 — read-only: the 6 rejected_call_raw blocks from E18

Instruction: report each block's tool name, exact arguments JSON, and raw
format; say if the shape is the same every time; stop if no simple mapping
works. Fast mode requested by the owner. **Stopped. Nothing was built.**

## What is in the blocks

Trace lines 1389–1920 of `traces/harbor/Best/decisions.jsonl` hold 6
`rejected_call_raw` blocks (written by the E18 fix). Every block contains
only OpenAI-style stream chunks with `delta.reasoning` (channel
`analysis`) — the model's thinking text, token by token. Per block:

| # | Error (tool) | Raw events | Tool call in raw data? |
|---|---|---|---|
| 1 | `grep` not in request.tools | 6 | **No** |
| 2 | Failed to parse tool call arguments as JSON | 53 | **No** |
| 3 | `grep` not in request.tools | 7 | **No** |
| 4 | `grep` not in request.tools | 19 | **No** |
| 5 | `sed` not in request.tools | 13 | **No** |
| 6 | `grep` not in request.tools | 40 | **No** |

- Tool name: known only from the error text (`'grep'` ×4 in blocks 1,3,4,6;
  `'sed'` in block 5; block 2 has no name — bad JSON).
- Exact arguments JSON: **not present in any block.** No `tool_calls`, no
  `function`, no arguments string, no finish chunk. The stream stops
  mid-reasoning (last chunk is a reasoning fragment, `finish_reason: null`).
- Raw format: none visible. The tool call part of the stream was never
  recorded — for good calls it is (34 of 425 `raw_provider_event` lines
  carry `delta.tool_calls`, e.g. a `read` call with
  `"arguments":"{\"line_end\":400,...}"`).

Why: `provider_stream_event` fires per parsed stream event, but our
buffer is cleared at each `before_provider_request` and the
`rejected_call_raw` block is a snapshot taken at recovery time — after the
agent settled. For a rejected call, Pi's validation fails inside the
stream, so the tool-call chunks never reach the event hook (or arrive
after the snapshot). Net effect: the E18 saving proves the thinking text
and the error, but **not the arguments of a rejected call**. The exact
argument shape for `grep`/`sed` calls is **unknown**.

## Answer to the Step 1 question

- Same shape every time? **Unknown** — the arguments are not in the
  evidence. The reasoning shape is the same (analysis channel fragments),
  but that is not the tool call.
- Two examples to quote: there are none to quote. Block 1 ends with
  `{"reasoning":".","channel":"analysis"}`; block 6 ends the same way.
  Neither contains a tool name or arguments.
- Can a simple mapping be built from this evidence? **No.** Step 2's
  "build `<name> <args>` from the shape found in Step 1" has no shape to
  build from. Building anyway would mean guessing the argument shape.

## What would unblock it (not built, needs a decision)

Pi validates the tool name against `request.tools` before the call
reaches any extension hook we have (`tool_call` fires only for valid
names). Two honest routes:

1. **Register the shell names as real tools** in the plugin
   (`pi.registerTool` for grep/rg/sed/find/ls/cat/head/tail/wc), each one
   running bash and returning the note line. Then every call — name and
   arguments — arrives through the normal tool path, is logged, and can
   be mapped safely. This changes the tool list the model sees, so it is
   a bigger change than an alias and must be decided as such.
2. **Save the full stream for rejected calls first** (keep buffering
   until the stream truly ends, not a snapshot at settle), run one cheap
   tuning run to capture the argument shape, then build the alias from
   real evidence.

Until one of these is chosen, E19 stops here per the instruction. No run
was made for E19. Tests unchanged: 198 pass, 0 fail (E18 state).
