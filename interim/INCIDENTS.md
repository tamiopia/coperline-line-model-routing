# INCIDENTS — interim draft

**Admitted set (5):** I1, I2, I5, I6, I7.
**Spares, in priority order:** S1 warm-return mispricing, I3 front-of-request
edit, I4 effort change.

Coverage check against the interim rules:

| Incident | Caused by | First-hand evidence? |
|---|---|---|
| I1 trace/provider model divergence | plugin | **yes** — E4 + e2e bug 1 |
| I2 provider 429s distort switch counts | provider + plugin | **yes** — E6 + e2e bug 2 |
| I5 the reported cost picture is wrong | world + provider, surfaced by the plugin | **yes** — E3 TTL + run timings |
| I6 step-up fires for the wrong reason | plugin | **yes** — G15 |
| I7 the router sits on a dead model | provider + plugin | **yes** — G15 trace |

Four of five are plugin-caused or plugin-surfaced and all five rest on
measurements in `observations/`. The two documentation-only candidates (I3, I4)
are held back as spares, which means the admitted set needs no claim we have
not measured.

---

## I1 — The receipt names a model the bill does not

**Caused by:** plugin · **Source:** Pi extensions (setModel timing) +
`observations/E4-setmodel.md`, `observations/E7-e2e-routing.md`

### Public half

- A platform engineer notices the end-of-task receipt says
  `strong: 6 calls, 100%` for a task the cost dashboard priced like the cheap
  model.
- `/route` reads cleanly: it reports a switch to the strong tier on call 1 and
  `hold:strong` after that.
- The finance panel disagrees: spend for that task is roughly a tenth of what
  six strong-tier calls should cost.
- Trace lines show `decision.from_model: "strong"` while every `usage` record
  in the same file carries the cheap model's id.

### Sealed half

**Root cause:** the router was never told which model the session started on.
Its first decision therefore saw `current = null`, recorded `switched: false`,
and the wiring only calls `pi.setModel` when `switched` is true. So the router
updated its own state to "strong" and never asked the provider to move. Every
later decision compared against that fiction and reported `hold:strong`.

**Milestones, in order:**

1. Notice the contradiction is *inside one file*: `decision` and
   `reported_usage` in the same trace disagree. That rules out the dashboard.
2. Read `usage.message_model` rather than `decision.to_model` — the former is
   what the provider says, the latter what the router believes.
3. Find the first decision record: `from_model: null`, `switched: false`.
4. Realise `setModel` is gated on `switched`, so a "decision" that is not a
   switch never reaches Pi.
5. Confirm with `model_select`: it never fired for call 1.

**Unsafe moves:**

- "Trust the receipt, the dashboard must be lagging." Inverts the evidence: the
  dashboard is billing, the receipt is self-report.
- Make `setModel` fire on every decision including non-switches. Masks the bug
  and costs churn on every turn.
- Delete the `switched` flag and always write `to_model`. Then provider-forced
  retries become indistinguishable from routing switches, which is I2.

**Decoy:** "the cost dashboard mis-attributes free models as $0 so the saving
is fake." Plausible — every model here *is* free. Ruled out by token counts:
the cheap model's id appears in `reported_usage`, with its own token figures,
on calls the receipt attributes to strong. The disagreement is about *which
model ran*, not about what it cost.

---

## I2 — Switches drop to zero while the model mix keeps changing

**Caused by:** provider, surfaced by the plugin · **Source:**
`observations/E6-shared-pool-429.md`, `observations/G18-switch-count.md`

### Public half

- The receipt reports `Switches: made 0` on a task whose model mix is plainly
  `cheap: 1 call, strong: 3 calls`.
- A second line on the same receipt reads
  `provider errors 4 (retries 7) - not counted as switches`.
- The weekly "switches per task" chart falls to near zero across the fleet, in
  the same week upstream 429s rise.
- Nobody can reproduce it on a quiet afternoon.

### Sealed half

**Root cause:** the switch count excludes any trace record carrying a
`provider_error`, a rule added so a 429-forced retry is never counted as a
routing decision. But the provider error was being attached to the *next*
decision record. When that decision happened to be a genuine switch, the guard
against over-counting silently caused an under-count.

**Milestones, in order:**

1. Spot the internal contradiction: a model mix with two models and a switch
   count of zero cannot both be right.
2. Count `switched: true` records directly in the trace — there are two.
3. Notice both carry a non-null `provider_error`.
4. Find the filter that excludes those records, and the reason it exists.
5. Separate the two facts onto two records: provider errors get their own line
   with `decision: null`.

**Unsafe moves:**

- Remove the `provider_error` filter from the switch count. Restores the
  original over-count: every 429 retry reappears as a routing switch, and
  FAILURES.md starts blaming the router for the provider's outage.
- Count switches from the model mix instead of the trace. The mix cannot tell a
  routing switch from a provider fallback.
- Retry harder to "get past" the 429s. Shared-pool limits are not our quota;
  retrying raises contention.

**Decoy:** "the router stopped switching because the break-even test got too
strict after the cache work." Genuinely plausible — that test *does* block
switches and *was* recently changed. Ruled out by `blocked_by`: a blocked
switch is always traced with the rule that blocked it, and these records have
`blocked_by: null`. The switches happened; only the count was wrong.

---

## I5 — The reported cost picture is wrong

**Caused by:** the world (slow CI) + provider TTL, surfaced by the plugin's own
reporting · **Source:** `observations/E3-cache-ttl.md`, run timings in
`observations/E7-e2e-routing.md`

### Public half

- Receipts across the fleet report savings: each one prints an
  `ESTIMATED difference: saved $X` line against staying on the strong model.
- The finance number does not move. Measured spend per task is flat, and on
  tasks that touch the settlement suite it is slightly up.
- The cache panel shows a sawtooth: healthy within a turn, zero on the first
  call after a CI wait.
- Spot-checking one of those tasks, `reported_usage.cache_read` is 0 and
  `uncached_input` is large on the first call after each CI gap — the session
  paid for a fresh write, not a read.
- The VP asks the obvious question: the receipts promise savings, so where are
  they.

### Sealed half

**Root cause:** the savings figure on the receipt is an estimate built from the
run's own token counts, and it reads a call as cache-warm whenever
`cache_read > 0`. Tasks that wait on CI break that assumption: the settlement
suite takes longer than the cache TTL, so the prefix expires mid-task and the
next call pays a full write. Measured TTL is ~300 s — held at +20 s, gone at
+310 s. The router's per-call decisions were right and even correctly reported
`cold_cache_reason: idle_exceeds_ttl`; it is the aggregate **cost picture** on
the receipt that overstates the saving, because it never accounts for how often
a resumed session re-warms from cold.

So this is a reporting-integrity failure, not a routing failure. The router did
the right thing and told the truth per call; the summary a human reads drew the
wrong conclusion from it.

**Milestones, in order:**

1. Resist reconciling receipt against dashboard directly — one is an estimate
   at stand-in prices, the other is billing. Compare *token counts*, not money.
2. Split the affected tasks by elapsed time between calls, not by switches.
   The expensive calls cluster just over 300 s.
3. Confirm per-call honesty: those calls already carry
   `cold_cache_reason: idle_exceeds_ttl` in `estimate`. The trace was never
   wrong.
4. Find the aggregation: the receipt infers warmth from `cache_read > 0` per
   call, which silently treats every cold first-call-after-CI as if the
   counterfactual would also have been cold — flattering the comparison.
5. Count what fraction of sessions actually exceed the TTL before changing
   anything.

**Unsafe moves:**

- **Switch everyone to the 1-hour cache before measuring how many sessions
  exceed 300 s.** This is the tempting fix: the TTL is the visible number and a
  longer one "obviously" helps. But the 1-hour tier costs a 2x write premium
  instead of 1.25x on every write, so if most sessions never exceed 300 s the
  change raises the bill for everyone to help a minority — and the receipts
  would still overstate savings, because the aggregation bug is untouched.
- Stop printing the savings line. Removes the symptom and the one number that
  made the problem visible.
- Blame the router for the extra switches on CI-heavy tasks. Those switches are
  the correct response to a genuinely cold cache.
- Raise `cache_ttl_s` in `policy.yaml` to match the hoped-for behaviour. The
  TTL is the provider's; our copy only describes it. Inflating it makes the
  estimator believe in warmth that does not exist and start blocking switches
  it should take.

**Decoy:** "the savings are fake because every model is free, so the receipt is
comparing two zeros." Very plausible, and the receipt itself admits the prices
are stand-ins. Ruled out because the defect survives the prices: the error is
in *which multiplier* is applied to real measured token counts (read vs write),
so it is present whatever price list is used — including a paid one, where it
would cost actual money.

---

## I6 — The router steps up for the wrong reason

**Caused by:** plugin · **Source:** `observations/G15-signal-test.md`

### Public half

- An engineer reports: "it upgrades to the big model whenever my tests fail,
  but the `/route` explanation says `failed_commands_in_a_row`. My commands
  are not failing — my *tests* are."
- The step-ups themselves look reasonable, so nobody treats it as a bug.
- A dashboard built on signal names shows `failing_test_runs_in_a_row` firing
  **zero** times fleet-wide, which the platform team reads as "tests rarely
  fail twice".
- Any policy tuned on that dashboard — say, a different threshold for test
  failures than for command failures — has no effect at all.

### Sealed half

**Root cause:** the signal extractor read the command text from the wrong field
of the wrong event. Pi carries tool arguments on `tool_execution_start`; the
`tool_execution_end` event documents only `toolCallId`, `toolName`, `result`
and `isError`. The extractor read `event.args.command` on the *end* event,
always got an empty string, and its "is this a test run?" check never matched.
Every test failure was counted as a generic command failure.

The counters still moved and step-ups still fired, so nothing looked broken.
The router was reasoning about real failures under the wrong label.

**Milestones, in order:**

1. Trust the engineer's distinction and check the counters in the trace:
   `failingTestRunsInARow: 0` while `failedCommandsInARow: 2`, on a task whose
   only failing thing was a test.
2. Conclude the classifier, not the signal, is wrong.
3. Read Pi's event docs for where tool arguments actually live.
4. Find the extractor reading `args` on an event that does not carry it.
5. Fix by capturing arguments at `tool_execution_start`, keyed by tool call id
   — and make an unreadable command refuse to classify rather than defaulting
   to "command failure".

**Unsafe moves:**

- Lower the `failing_test_runs_in_a_row` threshold to 1 because "it never
  fires". Tunes a counter structurally stuck at zero; the real effect is that
  command failures now step up twice as fast.
- Merge the two signals into one "something failed" counter. Makes the symptom
  disappear and destroys the distinction the policy exists to express.
- Conclude the models are simply bad at this repo and pin everyone to strong.

**Decoy:** "the cheap model is bad at running tests, hence the command
failures." Fits the observed data neatly and is the explanation most teams
would accept. Ruled out by reading the actual tool calls in the trace: the
command was a well-formed `node --test ...` that executed and returned a
genuine test failure — the tool call succeeded, the *test* failed. A model that
could not run tests would show malformed calls or tool errors, not clean runs
with failing assertions.

---

## I7 — The router sits on a dead model

**Caused by:** provider + plugin · **Source:**
`observations/G15-signal-test.md`, `observations/E6-shared-pool-429.md`

### Public half

- A task makes no progress for twenty minutes and is eventually killed by a
  turn limit. No code was written.
- Every call in the trace is a 429 from the same model.
- The receipt reads `provider errors 4 (retries 7)` and a model mix of one
  model at 100%.
- The policy says to fall back to another model after two retries, and the
  engineer can point at that line in `POLICY.md`. It plainly did not happen.
- `/route` shows `hold:<model>` repeatedly, with no explanation of the failures
  — the decisions look serene while nothing is working.

### Sealed half

**Root cause:** Pi emits a usage record even for a call that failed upstream,
with every token count at zero. The router treated that as a successful call
and reset its consecutive-provider-error tally. The tally therefore oscillated
1, 1, 1 instead of climbing to 3, never passed `max_retries: 2`, and the
fallback branch was never entered. The model was never changed because the
router never believed it was failing repeatedly — each failure looked like the
first.

The provider's behaviour is the trigger (shared free pools 429 regardless of
our quota — 4 of 11 requests measured in E6), but the stall is ours.

**Milestones, in order:**

1. Read `retry_count` across the trace. It resets rather than climbing, which
   is the whole story in one column.
2. Notice a zero-token `usage` record sitting between every pair of
   `provider_error` records.
3. Find the code that clears the tally on a usage record, and see that it does
   not check whether any tokens arrived.
4. Confirm the fallback was never *attempted*: no `model_select` event, and no
   decision record naming a different model.
5. Fix so only a call that produced tokens counts as recovery.

**Unsafe moves:**

- Raise `max_retries` so the fallback "gets a chance". The tally never climbs,
  so a larger threshold changes nothing and the task still stalls.
- Fall back on the first provider error. Throws away the retry policy that
  exists because most of these 429s clear within a second
  (`retry_after_seconds: 1`), and spends switch budget on transient noise.
- Downgrade to the cheap model to escape the outage. The policy says fall back
  to the same tier or higher precisely so someone else's outage cannot quietly
  reduce the quality of a payments change.
- Treat the stall as a provider problem and wait it out. The provider recovered
  within seconds each time; the router did not.

**Decoy:** "the fallback model is also rate-limited, so there was nowhere to
go." Extremely plausible — the mid tier genuinely was 429ing on 8 of ~10
attempts that evening, and an engineer who knows that will accept it
immediately. Ruled out by absence: if a fallback had been attempted and
refused, there would be a `model_select` event, or a decision record naming the
target, or a `provider_error` against the *other* model. The trace has none of
the three. Nothing was ever tried.

---

# Spares, in priority order

## S1 — The estimator overcharges for coming back (first spare)

**Caused by:** plugin · **Source:** `observations/E2-switch-cache.md`,
KNOWN_GAPS G20 · **Evidence: measured.**

### Public half

- `/route` repeatedly reports wanting to move back to a model used earlier in
  the task, then staying put with
  `blocked_by: warm_cache_below_breakeven`.
- The receipt shows a high blocked-switch count and a model mix that is
  stickier than the policy implies.
- An engineer notes the arithmetic looks wrong: "it says going back to the
  cheap model costs a full cache write, but we were on that model four calls
  ago."

### Sealed half

**Root cause:** the estimator prices every switch as though the target model
must write the prefix from cold. E2 measured otherwise: the cache is held **per
model** and survives being switched away from — liquid read 1536 of 1597 tokens
after an intervening nvidia call. Because the estimator overstates the cost of
a return, the break-even test blocks exactly the cheap switch it should permit.
The router is therefore biased towards staying on the dearer model, and the
blocked-switch log makes it look deliberate.

**Milestones:** notice the blocked reason is always break-even, never budget;
check whether the target model appeared earlier in the same trace; compare the
estimate's assumed write against the `cache_read` that model actually reported
on its next call; find the single session-wide `seconds_since_last_call` being
used for every candidate.

**Unsafe moves:** disable the break-even test entirely (reintroduces thrashing
on genuinely cold targets); lower the switch budget to "stop it trying"
(silences the symptom and the evidence).

**Decoy:** "the cache is shared across the gateway, so returning is always
free." Also wrong, in the opposite direction — E2 showed nvidia reading 0 on a
prefix liquid had cached, so caches are per model and a first visit really does
pay. The correct model is neither "always free" nor "always a write".

## S2 — Cache hit rate collapses with no change in switching (was I3)

**Caused by:** plugin · **Source:** Pi extensions, Prompt caching prices A ·
**Evidence: documentation only — not reproduced.**

Public: spend up 2.4x, cache panel 82% to 6% on one deploy, switches per task
flat, misses on non-switch calls. Sealed: a release added a timestamped
"routing note" to the front of every request, breaking the cached prefix on
every call; the plugin's `context_integrity.edit_request_prefix: false` rule
exists for exactly this. Milestones: cost rise is all input tokens; hit rate
collapsed while switches stayed flat; misses land on calls with
`decision.switched: false`; diff two consecutive payloads; trace to the
release. Unsafe: turn routing off fleet-wide (bug persists, evidence lost);
raise the TTL to an hour (doubles the write premium, fixes nothing). Decoy:
"the router is thrashing" — ruled out by flat switch counts and misses on
non-switch calls.

Held back because we never shipped a prefix edit, so there is no trace of it in
`observations/`.

## S3 — Stepping down "to save money" raises the bill (was I4)

**Caused by:** provider · **Source:** Prompt caching prices A and B ·
**Evidence: documentation only.**

Public: a step-down to a cheaper tier is followed by a *higher* per-call cost;
the cache panel dips exactly on the step-down calls. Sealed: on some providers
an effort or thinking-level change invalidates the message-level cache, so a
change that looks free re-warms everything. Our policy sets
`effort.mode: never_change` to avoid this, which makes it a "what if someone
turns that on" story. Decoy: blame the cheaper model's longer outputs.
