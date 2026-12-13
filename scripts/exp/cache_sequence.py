#!/usr/bin/env python3
"""E2 / E3 — does a model switch lose the cache, and does the cache expire?

Sends a byte-identical prefix through a SEQUENCE of models, optionally waiting
between calls, and records the cache fields reported for every call. Serves
both experiments because both ask the same question of the same data:

  E2: liquid, liquid, nvidia, liquid   -> does switching away and back lose it?
  E3: liquid, <wait > TTL>, liquid     -> does it expire?

Raw HTTPS on purpose, not through Pi, so the provider's usage object arrives
unmodified. Standard library only (never install a third-party package without the owner's approval (rule 9)).

Usage:
  cache_sequence.py --models liquid,liquid,nvidia,liquid --tag E2
  cache_sequence.py --models liquid,liquid --wait-before 0,310 --tag E3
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

# Short names -> ids, matching policy/policy.yaml.
MODELS = {
    "cheap": "liquid/lfm-3-1.7b:free",
    "liquid": "liquid/lfm-3-1.7b:free",
    "mid": "particle-ai/particle-1:free",
    "particle": "particle-ai/particle-1:free",
    "strong": "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia": "nvidia/nemotron-3-ultra-550b-a55b:free",
}

# Deterministic: no timestamp, counter or randomness, so every call sends an
# identical prefix. Any variation would force a miss and prove nothing.
FILLER = (
    "The Copperline payments platform settles card transactions for merchants "
    "in Ontario. Each settlement batch is reconciled against the acquirer "
    "statement, and any mismatch is written to the exceptions ledger for "
    "manual review by the payments operations team. "
)


def build_prompt(target_chars: int = 9000) -> str:
    reps = (target_chars // len(FILLER)) + 1
    return (FILLER * reps)[:target_chars]


def call(model_id: str, prompt: str, api_key: str):
    body = {
        "model": model_id,
        "messages": [
            {"role": "system", "content": prompt},
            {"role": "user", "content": "Reply with exactly: OK"},
        ],
        "max_tokens": 8,
        "temperature": 0,
        "usage": {"include": True},
    }
    req = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "X-Title": "copperline-router-cache-seq",
        },
        method="POST",
    )
    # Transport failures (TLS EOF, DNS, reset) are retried: they never reached
    # the API, so they cost no provider quota and must not be mistaken for a
    # result. HTTP errors are NOT retried here -- a 429 is data, not a glitch.
    last_err = None
    for attempt in range(1, 4):
        try:
            with urllib.request.urlopen(req, timeout=240) as resp:
                return resp.status, json.loads(resp.read().decode())
        except urllib.error.HTTPError as e:
            raw = e.read().decode()
            try:
                return e.code, json.loads(raw)
            except json.JSONDecodeError:
                return e.code, raw
        except (urllib.error.URLError, OSError) as e:
            last_err = e
            print(f"    transport error on attempt {attempt}: {e}; retrying", flush=True)
            time.sleep(2 * attempt)
    return 0, {"transport_error": str(last_err), "note": "no HTTP response; cost no provider quota"}


def cache_fields(usage: dict) -> dict:
    d = usage.get("prompt_tokens_details") or {}
    return {
        "prompt_tokens": usage.get("prompt_tokens"),
        "cached_tokens": d.get("cached_tokens"),
        "cache_write_tokens": d.get("cache_write_tokens"),
        "cost": usage.get("cost"),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", required=True, help="comma-separated short names, in order")
    ap.add_argument("--wait-before", default="", help="comma-separated seconds to wait before each call")
    ap.add_argument("--tag", required=True)
    args = ap.parse_args()

    api_key = os.environ.get("OPENROUTER_API_KEY")
    if not api_key:
        print("ERROR: OPENROUTER_API_KEY not set", file=sys.stderr)
        return 1

    names = [n.strip() for n in args.models.split(",") if n.strip()]
    for n in names:
        if n not in MODELS:
            print(f"ERROR: unknown model name {n!r}; known: {sorted(MODELS)}", file=sys.stderr)
            return 1
    waits = [int(w) for w in args.wait_before.split(",") if w.strip()] if args.wait_before else []
    waits += [0] * (len(names) - len(waits))

    prompt = build_prompt()
    os.makedirs(OUT_DIR, exist_ok=True)
    print(f"sequence: {' -> '.join(names)}")
    print(f"prompt chars: {len(prompt)} (identical on every call)")
    print(f"requests this run: {len(names)}\n")

    records = []
    for i, name in enumerate(names, start=1):
        if waits[i - 1] > 0:
            print(f"waiting {waits[i-1]}s before call {i} ...", flush=True)
            time.sleep(waits[i - 1])
        t0 = time.monotonic()
        status, payload = call(MODELS[name], prompt, api_key)
        elapsed = round(time.monotonic() - t0, 2)
        rec = {
            "call_index": i,
            "model_name": name,
            "model_id": MODELS[name],
            "waited_s": waits[i - 1],
            "http_status": status,
            "elapsed_s": elapsed,
            "response": payload,
        }
        if status == 200 and isinstance(payload, dict):
            cf = cache_fields(payload.get("usage") or {})
            rec["cache"] = cf
            print(f"call {i} [{name}] HTTP 200 in {elapsed}s  prompt_tokens={cf['prompt_tokens']} cached={cf['cached_tokens']} cache_write={cf['cache_write_tokens']} cost={cf['cost']}")
        else:
            md = (payload or {}).get("error", {}).get("metadata", {}) if isinstance(payload, dict) else {}
            print(f"call {i} [{name}] HTTP {status} in {elapsed}s  limit_source={md.get('limit_source')} code={md.get('provider_error_code')}")
        records.append(rec)

    out = f"{OUT_DIR}/{args.tag}.json"
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"experiment": args.tag, "sequence": names, "records": records}, fh, indent=2)
    print(f"\nraw -> {out}")
    print(f"requests spent: {len(names)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
