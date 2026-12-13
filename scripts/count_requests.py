#!/usr/bin/env python3
"""Count provider requests from trace files.

Replaces hand counting. OpenRouter's `GET /api/v1/key` reports credit spend,
not request count, and reads 0 on a free pool, so there is no server-side
counter to audit against (KNOWN_GAPS G22). The plugin therefore writes one
`provider_response` record per provider response -- successes, errors, and
retried attempts alike -- and this script totals them.

Usage:
    python3 scripts/count_requests.py traces/decisions.jsonl
    python3 scripts/count_requests.py observations/raw/*.jsonl
    python3 scripts/count_requests.py --all        # every trace in the repo

Exit code is 0 unless a file could not be read or parsed.
"""

import glob
import json
import sys
from collections import Counter

CANDIDATE_GLOBS = ["traces/**/*.jsonl", "observations/raw/*.jsonl", "runs/**/*.jsonl"]


def load(path: str):
    rows, bad = [], 0
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                bad += 1
    return rows, bad


def summarise(path: str) -> dict:
    rows, bad = load(path)

    responses = [r for r in rows if r.get("level") == "provider_response"]
    statuses = Counter(
        (r.get("engine_input") or {}).get("status") for r in responses
    )
    ok = sum(n for s, n in statuses.items() if isinstance(s, int) and s < 400)
    errors = sum(n for s, n in statuses.items() if isinstance(s, int) and s >= 400)
    unknown = sum(n for s, n in statuses.items() if not isinstance(s, int))

    # Fallback for traces written before the counter existed: a usage record
    # means one successful call, a provider_error record means one failed one.
    # Flagged as derived so it is never confused with a direct count.
    derived = None
    if not responses:
        usage = sum(1 for r in rows if r.get("level") == "usage")
        perr = sum(1 for r in rows if r.get("level") == "provider_error")
        derived = {"usage_records": usage, "provider_error_records": perr, "total": usage + perr}

    switches = [
        r for r in rows
        if (r.get("decision") or {}).get("switched") is True and r.get("provider_error") is None
    ]
    blocked = [r for r in rows if ((r.get("decision") or {}).get("blocked_by") or None) is not None]
    models = Counter(
        (r.get("engine_input") or {}).get("message_model")
        for r in rows
        if r.get("level") == "usage"
    )
    versions = sorted({r.get("policy_version") for r in rows if r.get("policy_version")})
    tasks = sorted({r.get("task_id") for r in rows if r.get("task_id")})

    return {
        "path": path,
        "lines": len(rows),
        "unparsable_lines": bad,
        "counted_directly": bool(responses),
        "requests": len(responses) if responses else (derived or {}).get("total", 0),
        "ok": ok,
        "errors": errors,
        "unknown_status": unknown,
        "derived": derived,
        "switches": len(switches),
        "blocked_switches": len(blocked),
        "models": dict(models),
        "policy_versions": versions,
        "task_ids": tasks,
    }


def main(argv: list[str]) -> int:
    args = argv[1:]
    if not args:
        print(__doc__)
        return 1

    if args == ["--all"]:
        paths: list[str] = []
        for g in CANDIDATE_GLOBS:
            paths.extend(glob.glob(g, recursive=True))
        paths = sorted(set(paths))
        if not paths:
            print("no trace files found")
            return 1
    else:
        paths = args

    total = 0
    total_errors = 0
    failed = False
    for path in paths:
        try:
            s = summarise(path)
        except OSError as e:
            print(f"ERROR reading {path}: {e}")
            failed = True
            continue

        total += s["requests"]
        total_errors += s["errors"]
        print(f"\n{s['path']}")
        print(f"  trace lines        : {s['lines']}" + (f"  (UNPARSABLE: {s['unparsable_lines']})" if s["unparsable_lines"] else ""))
        if s["counted_directly"]:
            print(f"  provider requests  : {s['requests']}  (ok {s['ok']}, errors {s['errors']}" + (f", unknown {s['unknown_status']}" if s["unknown_status"] else "") + ")")
        else:
            d = s["derived"] or {}
            print(f"  provider requests  : {s['requests']}  DERIVED, not counted directly")
            print(f"     from {d.get('usage_records', 0)} usage + {d.get('provider_error_records', 0)} provider_error records")
            print("     (trace predates the provider_response counter; treat as a lower bound)")
        print(f"  routing switches   : {s['switches']}  (blocked {s['blocked_switches']})")
        if s["models"]:
            print(f"  models used        : {s['models']}")
        if s["policy_versions"]:
            print(f"  policy version(s)  : {', '.join(s['policy_versions'])}")
        if s["task_ids"]:
            print(f"  task id(s)         : {', '.join(str(t) for t in s['task_ids'])}")

    if len(paths) > 1:
        print(f"\n=== TOTAL across {len(paths)} file(s): {total} provider requests, {total_errors} of them errors ===")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
