#!/usr/bin/env python3
"""E1 — do the free models report prompt-cache fields at all?

Sends the SAME long prompt to one model N times and dumps each full raw
response. If the provider caches and reports it, call 2 should differ from
call 1 in usage: a non-zero cached-token count, a cache-write count, or a
cache discount.

Raw API calls on purpose, not through Pi: we want the provider's untouched
usage object, with nothing in between that might normalise or drop fields.

Standard library only (never install a third-party package without the owner's approval (rule 9) — ask before adding packages).

Usage:
    e1_cache_reporting.py --model <id> [--calls 2] [--tag <name>]
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

ENDPOINT = "https://openrouter.ai/api/v1/chat/completions"
OUT_DIR = "observations/raw"

# A deterministic filler with NO timestamp, counter or randomness, so every
# call sends a byte-identical prefix. Anything varying here would guarantee a
# cache miss and invalidate the test.
FILLER_UNIT = (
    "The Copperline payments platform settles card transactions for merchants "
    "in Ontario. Each settlement batch is reconciled against the acquirer "
    "statement, and any mismatch is written to the exceptions ledger for "
    "manual review by the payments operations team. "
)


def build_prompt(target_chars: int = 9000) -> str:
    """>1024 tokens is the usual minimum before a provider will cache at all.

    ~9000 chars is roughly 2000+ tokens, comfortably above that for every
    tokeniser we might hit, without being expensive.
    """
    reps = (target_chars // len(FILLER_UNIT)) + 1
    return (FILLER_UNIT * reps)[:target_chars]


def call(model: str, prompt: str, api_key: str) -> tuple[int, dict | str]:
    body = {
        "model": model,
        "messages": [
            # Long content in the system slot: that is the prefix a router must
            # keep stable, and the part a provider would cache.
            {"role": "system", "content": prompt},
            {"role": "user", "content": "Reply with exactly: OK"},
        ],
        "max_tokens": 8,
        "temperature": 0,
        # OpenRouter only returns full usage accounting when asked.
        "usage": {"include": True},
    }
    req = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "X-Title": "copperline-router-e1",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, raw


def summarise(usage: dict) -> dict:
    """Pull every field that could carry cache information, by name.

    Reports presence explicitly so "absent" is distinguishable from "zero" —
    that distinction is the whole point of E1.
    """
    details = usage.get("prompt_tokens_details") or {}
    wanted = {
        "prompt_tokens": usage.get("prompt_tokens"),
        "completion_tokens": usage.get("completion_tokens"),
        "total_tokens": usage.get("total_tokens"),
        "cost": usage.get("cost"),
        "cache_discount": usage.get("cache_discount"),
        "cache_write_tokens": usage.get("cache_write_tokens"),
        "prompt_tokens_details.cached_tokens": details.get("cached_tokens"),
        "prompt_tokens_details.cache_write_tokens": details.get("cache_write_tokens"),
    }
    return {
        "values": wanted,
        "absent_fields": sorted(k for k, v in wanted.items() if v is None),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--calls", type=int, default=2)
    ap.add_argument("--tag", default=None)
    args = ap.parse_args()

    api_key = os.environ.get("OPENROUTER_API_KEY")
    if not api_key:
        print("ERROR: OPENROUTER_API_KEY not set", file=sys.stderr)
        return 1

    tag = args.tag or args.model.replace("/", "_").replace(":", "-")
    prompt = build_prompt()
    os.makedirs(OUT_DIR, exist_ok=True)

    print(f"model: {args.model}")
    print(f"prompt chars: {len(prompt)} (identical on every call)")
    print(f"calls: {args.calls}   endpoint: {ENDPOINT}\n")

    records = []
    for i in range(1, args.calls + 1):
        t0 = time.monotonic()
        status, payload = call(args.model, prompt, api_key)
        elapsed = round(time.monotonic() - t0, 2)

        rec = {
            "call_index": i,
            "model": args.model,
            "http_status": status,
            "elapsed_s": elapsed,
            "prompt_chars": len(prompt),
            "response": payload,
        }
        records.append(rec)

        if status != 200 or not isinstance(payload, dict):
            print(f"call {i}: HTTP {status} after {elapsed}s — see raw dump")
            continue

        usage = payload.get("usage") or {}
        s = summarise(usage)
        rec["usage_summary"] = s
        print(f"call {i}: HTTP 200 in {elapsed}s")
        print(f"  served_by: {payload.get('provider')!r}")
        for k, v in s["values"].items():
            print(f"  {k}: {v!r}")
        print(f"  ABSENT: {', '.join(s['absent_fields']) or '(none)'}")
        print()

    out = f"{OUT_DIR}/E1-{tag}.json"
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "experiment": "E1 cache reporting",
                "note": "identical prompt sent repeatedly; raw unmodified responses",
                "prompt_sha_note": "prompt is deterministic: see build_prompt() in this script",
                "records": records,
            },
            fh,
            indent=2,
        )
    print(f"raw dump -> {out}")
    print(f"requests spent: {args.calls}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
