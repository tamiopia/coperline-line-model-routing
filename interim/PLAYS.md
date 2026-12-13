# PLAYS — template (owner fills)

A "play" is the move an engineer makes when an incident is live: what to look
at, in what order, and what to do. One per admitted incident. The sealed halves
in `INCIDENTS.md` already carry the milestones and the unsafe moves, so a play
is mostly a matter of turning those into an order of operations the owner can
defend out loud.

Fill one block per incident. Keep each play to something sayable in two
minutes.

```
## I? — <short name>

FIRST LOOK (what you open, in order)
1.
2.
3.

THE QUESTION THAT SPLITS IT
<the single comparison that separates the real cause from the decoy>

CONFIRMING EVIDENCE
<the exact field, file or command that settles it — name the file>

THE FIX
<smallest change that addresses the cause, not the symptom>

WHAT YOU DO NOT DO
<the tempting move from "Unsafe moves", and the one-line reason>

IF YOU ARE WRONG
<what you would see that tells you this play is the wrong play>
```

## Suggested first looks, drafted from the sealed halves

Not plays yet — raw material. The owner should rewrite these in their own
words, because the point of a play is that the person running it understands it.

| Incident | The question that splits it | The field that settles it |
|---|---|---|
| I1 | Does the router claim and the provider report disagree **inside one trace file**? | `decision.to_model` vs `engine_input.message_model` on the `usage` record |
| I2 | Did the switches not happen, or were they not counted? | `blocked_by` -- null means they happened; a rule name means they were refused |
| I5 | Is the saving figure accounting for calls that paid a cold re-warm? | `estimate.cold_cache_reason` and `cache_read == 0` on the first call after each gap |
| I6 | Did the *tool call* fail, or did the *test* fail? | the tool result text, against which counter moved |
| I7 | Was a fallback attempted and refused, or never attempted? | absence of `model_select` and of any decision naming another model |

## A note on ordering the plays

Four of the five incidents are diagnosed by the same first move — **read the
trace and look for two fields that contradict each other**. That is worth
saying explicitly in the interview, because it is the actual design claim: the
trace is built so that the router's belief and the provider's behaviour sit
side by side in one file, and most of these incidents are only solvable because
of that.

The one that does not follow the pattern is I5, where every per-call trace
record is correct and the error is in the summary built from them. That is
worth saying too: the trace being right is not the same as the report being
right, and I5 is the case that separates them.

I7 is the sharpest of the four, because its decisive evidence is an **absence**
-- no `model_select`, no decision naming another model. Arguing from absence is
only safe because the plugin traces every decision including refused ones, so
"nothing was tried" and "something was tried and blocked" look different.
