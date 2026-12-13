# E21 — the "corrupted file" claim (read-only check, 2026-12-12)

Source: E20 run `runs/tuning/Best/2026-12-12__14-40-12`
(session `2026-12-12T11-41-38-681Z_01a26a0f-...jsonl`, 78 lines).
File checked in the task image
`swerebench/sweb.eval.x86_64.macbre_1776_sql-metadata-553:latest`
(read-only `docker run --rm ... cat`; nothing changed, no task run).

## 1. The model's words

Session line 73 (`thinking`, about `/testbed/sql_metadata/parser.py`):

> "Again not containing tables method. Something is wrong: the file
> repeats same content many times; maybe the rest of the file after line
> ~350 is missing due to duplication but the earlier lines we saw with
> "def tables" at line 348; but reading line 340-380 didn't show tables
> method; maybe the file is corrupted and the tables method lines are
> after that but due to repeated header we didn't see. Let's open line
> 340-420 to see if after that we get tables."

Session line 75:

> "It still repeats. It appears the file is corrupted with repeated
> content and missing actual implementation beyond tokenization and
> query_type."

What made it decide that: every `read` of parser.py came back as the
same text — the file head plus the file tail (see §3). `def tables` at
line 348 sits in the middle, which it never received. The repeated
head looked like the file repeating itself, so it called the file
corrupted and stopped.

## 2. The real file

`/testbed/sql_metadata/parser.py` in the task image:

- Size: 44,061 bytes, 1,118 lines.
- Encoding: UTF-8, clean decode (no error).
- Line endings: LF only — CRLF 0, bare CR 0.
- Tabs: 0. NUL bytes: 0. Bytes ≥128: none.
- Longest line: 88 characters (line 219).

The file is fine. `def tables` is at line 348 (real). The fix the task
needs is one line: `"KEY"` is absent from `RELEVANT_KEYWORDS` in
`sql_metadata/keywords_lists.py` (the task's own solution patch adds
exactly that).

## 3. What the read tool showed vs the real file

Pi's read tool takes `offset`/`limit`. The model called it with
`line_start`/`line_end` (11 of 16 parser.py reads) and once with only
`limit: 2000`. Those names are not read's arguments, so Pi ignored them
and read from line 1 every time. Pi then cut the result at its own
defaults (200 lines / 50 KB): the 1,118-line file came back as 180
lines. Then our context guard cut it again (see below).

- 15 of the 16 parser.py reads returned byte-identical text (the 16th
  was `keywords_lists.py`, a different file). Each was 6,000 characters:
  real lines 1–~81, then the guard note, then the real file's last
  ~2,931 characters. Head == real file head (exact match); tail == real
  file tail (exact match). Nothing was garbled or changed — the middle
  was cut out.
- The cut note the model saw: `[... tool result truncated by the
  context guard: about 14687 tokens requested, limit 2000. Run a
  narrower command to see the middle. ...]`
- The trace has 15 `cap_tool_result` records for these reads, each
  `before_tokens_est: 14687, limit_tokens: 2000`.

The exact fault is ours, in two parts:

1. `src/index.ts` `tool_result` handler caps every text result at
   `context_guard.tool_result_limit_tokens` (2,000 tokens,
   `estimate_chars_per_token: 3.0`) — unconditionally, even when the
   model has a 250,000 tokens-per-minute limit and the estimate is
   ~14,687 tokens for a 44 KB file (44,061 bytes / 3 ≈ 14,687). The cap
   exists for the 8,000/min free models; on Groq strong it turns every
   read of a file over ~6 KB into head+tail. Same fault hit E17's bash
   reads too: E17's `sed -n '520,660p'` result (4,975 chars) was capped
   to the same 6,000-char head+tail shape, so `def tables` was hidden
   there as well.
2. The note says "Run a narrower command to see the middle" — but the
   read tool's range arguments are `offset`/`limit`, and the model
   never used them (it used `line_start`/`line_end`). The note does not
   name the right arguments, so the model kept re-reading the same
   head+tail and concluded the file repeats itself.

## 4. Answer in one line

Our read path showed it wrong: the file is fine; our 2,000-token cap
(first 81 lines + last ~2,931 chars, middle cut) hid `def tables` at
line 348, and the model read the repeated head as corruption.

Per the agreed branch: read-path fault found. Recorded here; the fix
and the next run are next. No run was made for this check, nothing was
committed, `HELDOUT.md` untouched.
