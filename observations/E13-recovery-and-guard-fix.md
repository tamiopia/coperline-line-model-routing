# E13 — Guard and recovery fix, proved on the T2 tuning task

Date: 2026-12-12. Policy 0.11.0. Task: `swe-rebench/macbre__sql-metadata-553`
(T2 in `runs/tuning/TUNING_IDS.md`, self-chosen before any run). No id from
`HELDOUT.md` was run, debugged or inspected for this work (never tune, test or debug on held-out ids; tuning in runs/tuning/ only (rule 4)).

Every number below is read from files under `runs/tuning/Best/`. Nothing is
estimated.

## What changed

1. **Request estimate (G34).** `estimate_chars_per_token: 3.0` and
   `headroom_tokens: 400` replace the flat `chars / 4`. The held-out 413 was a
   request the provider counted as 8,073 tokens that the old estimate read as
   5,816 (28% low).
2. **Adaptive tool-result cap (G34).** A result may only add the room the
   context has left (`limit - headroom - context estimate`), with a floor of
   `tool_result_min_tokens: 200`. When even the floor does not fit, the record
   says `cap_tool_result_over_budget`, and a request estimated above the limit
   is traced as `over_limit`.
3. **Recovery (G35, G36).** After a tool call with invalid JSON or a bad
   schema, the plugin appends one message with the provider's own error text
   and asks for another attempt. After a network stop (`other side closed`,
   `Connect Timeout Error`, `ECONNRESET`, and similar) it asks one more time
   from `agent_settled`. Both are bounded by `recovery.max_retries_per_task: 2`
   and traced as `recovery` records. A stop with no error text is never
   recovered.
4. **Provider failure plan wired (G23).** A persistent 429 now follows
   `provider_errors.on_persistent_failure`: a temporary downgrade off a floored
   path, traced as `provider_forced_downgrade`, and a climb back when the
   preferred model answers again. Before this, `providerFallback()` returned
   `null` for the top tier and the run simply ended.
5. **Pacing uses measured tokens.** When a call returns usage, its measured
   count replaces the estimate for that request in the per-minute window.
6. **No more `ctx.compact()`.** See the finding below.

## Finding: `ctx.compact()` ends the agent run

Run `2026-12-12__07-01-26` called `ctx.compact()` at turn 3 when the estimate
passed 4,000 tokens. The run then ended with `This operation was aborted`, and
Pi reported `Compaction failed: Nothing to compact (session too small)`. The
guard does not call it. Pi's own threshold compaction is set against the
131k context window, not the 8k per-minute limit, so it does not fire for
this problem either.

The first cut of the fix wrote a `compact_recommended` record at 4,000
tokens. That record drove no action, so the owner asked for dead code to be
cut on 2026-12-12; the record and its trigger key are gone. The tool-result
cap is the only lever. Run 4 below still lists the record because that run
happened before the cut.

The same run also proved that `This operation was aborted` cannot be treated
as a network failure: Pi uses that text for a deliberate abort as well. It was
removed from the recovery class.

## Runs

### Run 1 — `runs/tuning/Best/2026-12-12__06-41-37`

| Measure | Value |
|---|---|
| Calls (usage records) | 10 |
| 413 responses | 0 |
| Tool-result caps | 14 guard records |
| Recovery actions | 2 (1 stream abort, 1 invalid tool call) |
| Guard `over_limit` records | 1 |
| Final stop | 429, tokens per minute (4 attempts) |
| Reward | 0 (1 of 2 tests passed) |

The guard no longer let a request over the limit through: 0 × 413 against 5
in the held-out set. Both recovery kinds fired and the run continued past the
first of each.

### Run 2 — `runs/tuning/Best/2026-12-12__07-01-26`

| Measure | Value |
|---|---|
| Calls (usage records) | 23 |
| 413 responses | 0 |
| Guard actions | 1 cap, 8 cap-over-budget, 20 command timeouts, 7 waits, 7 over_limit, 1 compact |
| Recovery actions | 2 (both `This operation was aborted`) |
| Turns by agent run | 3, then 18, then 2 |
| Final stop | harness turn limit (20) |
| Reward | 0 (1 of 2 tests passed) |

Two defects became visible here, and both are fixed above: `ctx.compact()`
ended the first run, and the generic abort text was recovered as if it were a
network drop.

### Run 3 — `runs/tuning/Best/2026-12-12__07-35-32` (machine failure)

Harbor failed after the agent stopped, while it read the agent output:
`UnicodeDecodeError: 'charmap' codec can't decode byte 0x9d` in
`harbor/agents/installed/pi.py`. The verifier never ran and there is no
reward. This is the host encoding failure already recorded as G33, not a task
result. It is kept in place and rerun under the same conditions with
`PYTHONUTF8=1`.

### Run 4 — `runs/tuning/Best/2026-12-12__07-46-32` (rerun with `PYTHONUTF8=1`)

| Measure | Value |
|---|---|
| Calls (usage records) | 3 |
| 413 responses | 0 |
| Recovery actions | 0 |
| Guard actions | 1 cap, 2 command timeouts, 1 `compact_recommended` |
| Turns | 3 |
| Final stop | `stopReason: stop` — the model wrote an explanation and made no edit |
| Reward | 0 (1 of 2 tests passed) |

The harness worked: no encoding error, no 413, no abort. The run failed for
another reason, and it is a task result, not a harness fault. The model
described the parser bug in three turns and ended with `stopReason: stop`
without changing a file. An earlier run of the same task and model spent 18
turns on the same work, so this is run-to-run model behaviour, not a rule in
the router. It is not rerun: rerunning a genuine failure to improve a score is
the thing E11 forbids.

One part of this run is a setup gap, not model behaviour. The agent starts in
`/`, and nothing tells it that the repository is at `/testbed`. Its first
command was `ls -R .` from `/`. That listed the whole image, and the guard cut
the result from 10,925 estimated tokens to 2,000. Its second command was
`grep -R "ADD KEY" -n ..`, also from `/`; it hit the 120 s command timeout and
timed out. After that the model had no view of the code and answered from
general knowledge. The path is never named in the instructions.

### Run 5 — `runs/tuning/Best/2026-12-12__08-37-31` (path line added)

`scripts/run_config.sh` now passes one extra instruction to every run:
`The code for this task is at /testbed. Start there.` This is the first run
with that line, and the first run of the trimmed guard and recovery code.

| Measure | Value |
|---|---|
| Calls (usage records) | 5 |
| 413 responses | 0 |
| Guard actions | 1 cap, 1 `over_limit` |
| Provider errors | 1 × 429 |
| Turns with an edit | 0 |
| Final stop | `stopReason: error` after the 429 |
| Reward | 0 (1 of 2 tests passed) |
| Cost (estimate) | $0.004367 |

The path line worked. The model still opened with `ls -R`, but its second
command was `ls -R . | grep -i testbed -n`, and its fourth was
`read testbed/sql_metadata/parser.py`. So it found the code in four calls
instead of never.

Then the run ended. At call 5 the guard wrote `context_guard:over_limit`, the
request still went out, and Groq replied, verbatim:
`Rate limit reached for model openai/gpt-oss-20b ... on tokens per minute
(TPM): Limit 8000, Used 5614, Requested 6696. Please try again in 32.3s.`
The router had moved to the cheap model, and recovery recorded `retry_count: 1`.
The agent run then ended with `stopReason: error` and no file was changed.

The router also switched to cheap on this run: 3 calls strong, 2 calls cheap,
0% cache reads. That mix is not a failure; it is the router working. The run
is short, so it says nothing about cost.

## What the four runs prove, and what they do not

| Cause in E12 | Before (held-out) | After (T2 runs 1, 2, 4) |
|---|---|---|
| 413 on tokens per minute | 5 runs | **0** in 36 calls across three runs |
| Invalid tool call ends the run | 12 runs (JSON + schema) | Recovered live once; the run continued |
| Dropped stream ends the run | 4 runs | Recovered live once; the run continued |
| Persistent provider error ends the run | 5 runs (429/other) | Plan now wired: temporary downgrade off a floored path |

They do not prove a passing score. On this task the model still leaves one of
its two tests failing, and in one run it stopped without an edit. That is a
model result, not something the router can fix by routing.

## What is still needed for a score of 1

- More tokens per minute than 8,000 on the free plan, or a slower task, so the
  model can finish a test-fix-test loop.
- A model that reliably edits instead of answering. `gpt-oss-120b` did both on
  the same task on the same day.

Neither is a policy change. Both are outside the router's control. Changing
routing after seeing a held-out score would be tuning on held-out ids, which
never tune, test or debug on held-out ids; tuning in runs/tuning/ only (rule 4) forbids.
