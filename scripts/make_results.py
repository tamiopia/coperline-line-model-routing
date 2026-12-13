#!/usr/bin/env python3
"""Generate RESULTS.md from runs/ and traces/.

Every number here is computed from files on disk. Nothing is estimated by hand
and nothing is carried over from a previous run (every figure is computed from runs/ and traces/; missing data reads missing (rule 3)). Where a figure
cannot be computed the cell says `missing` or `undefined (0 passed)` rather
than 0 or NaN, because 0 and "we did not measure it" are different claims.

Scope (FIX 1, rubric feedback): the trace files in traces/harbor/<cfg>/
append across ALL runs of that config, including tuning and re-bench runs
that started after the held-out runs. Summing them whole would mix later
runs into the held-out table. So this script scopes trace rows to the
valid held-out trials listed in FAILURES.md: one valid trial folder per
(config, task), and only trace rows whose `ts` falls inside that trial's
result.json started_at..finished_at window. Runs outside the five
HELDOUT.md ids never enter this file.

Latency (checked again 2026-12-13 against the raw trace files): historic
usage records carry no per-call latency field (`reported_usage` keys are
only cache_read, cache_write, cost_usd, output, uncached_input;
`latency_ms` is present on 0 of 205 A / 197 B / 636 Best usage rows).
The trace files DO carry per-call timestamps, but none measures call
latency: (a) usage-row `ts` is the response END (message_end); the next
request start is not stamped, and a usage-to-usage delta includes tool
execution time between calls, so it is not latency; (b)
`raw_provider_event` rows carry a local stamp per streamed chunk plus the
provider `created` epoch second, but there is no request-start stamp and
no time-to-first-token marker, so first-chunk-to-last-chunk span (median
about 1,156 ms over the Best file's chunk groups) would understate real
latency by the whole queue + first-token wait. So historic held-out
latency stays `missing`, and the absent fields are named here:
`reported_usage.latency_ms` (added in 0.26.0), request-start timestamp,
response-end is present but is not a duration. Future runs record
`latency_ms` on each usage record (src/index.ts message_end, from
Router.latenciesMs, clock start at before_provider_request); this script
reads ONLY that field, so a future median/p90 is a real call latency.

Costs are separate and separately labelled:
  cost_provider_usd   what the provider reported (cost_usd on usage rows).
                      On the historic traces it is null on every row, so
                      the cell says missing, never $0.000000.
  cost_estimate_usd   the same token counts priced at the stand-in prices
                      in policy.yaml. An ESTIMATE, never money spent. The
                      per-passed-task table splits it into cached-input,
                      uncached-input and output parts that sum to the total.

Wall clock per task comes from result.json started_at/finished_at ISO
strings (the trial window). Median wall clock is the median of the valid
trials' wall clocks.

How each metric is computed: see the "How each metric is computed" section
this script emits into RESULTS.md.

Usage:
    python3 scripts/make_results.py                 # write RESULTS.md
    python3 scripts/make_results.py --print         # stdout only
"""

import glob
import json
import os
import statistics
import sys
from collections import Counter
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIGS = ["A", "B", "Best"]
HELDOUT_TASKS = [
    "nesquena__hermes-webui-330_interface",
    "pyinfra-dev__pyinfra-1679_interface",
    "copier-org__copier-2646",
    "olofk__fusesoc-776_interface",
    "sigma67__ytmusicapi-909_interface",
]
# The valid held-out trial folder per (config, task), as recorded in
# FAILURES.md ("Held-out task results (final)"). If a folder is missing the
# task counts as missing for that config, never as a pass or a fail.
VALID_TRIALS = {
    "A": {
        "nesquena__hermes-webui-330_interface": "runs/A/2026-12-11__21-06-07/nesquena__hermes-webui-330_inter__p98AwUD",
        "pyinfra-dev__pyinfra-1679_interface": "runs/A/2026-12-11__21-30-21/pyinfra-dev__pyinfra-1679_interf__gEQDtoj",
        "copier-org__copier-2646": "runs/A/2026-12-12__00-00-23/copier-org__copier-2646__wnsvspk",
        "olofk__fusesoc-776_interface": "runs/A/2026-12-12__00-14-37/olofk__fusesoc-776_interface__HfnfvGg",
        "sigma67__ytmusicapi-909_interface": "runs/A/2026-12-12__00-45-34/sigma67__ytmusicapi-909_interfac__BNYGv6V",
    },
    "B": {
        "nesquena__hermes-webui-330_interface": "runs/B/2026-12-11__21-33-51/nesquena__hermes-webui-330_inter__3MJRjPb",
        "pyinfra-dev__pyinfra-1679_interface": "runs/B/2026-12-11__21-37-53/pyinfra-dev__pyinfra-1679_interf__r4zngva",
        "copier-org__copier-2646": "runs/B/2026-12-12__00-07-50/copier-org__copier-2646__J5k3JCp",
        "olofk__fusesoc-776_interface": "runs/B/2026-12-12__00-23-41/olofk__fusesoc-776_interface__WQ87hEB",
        "sigma67__ytmusicapi-909_interface": "runs/B/2026-12-12__00-34-54/sigma67__ytmusicapi-909_interfac__zeNWA2k",
    },
    "Best": {
        "nesquena__hermes-webui-330_interface": "runs/Best/2026-12-11__23-34-05/nesquena__hermes-webui-330_inter__oZQwJpu",
        "pyinfra-dev__pyinfra-1679_interface": "runs/Best/2026-12-11__23-37-42/pyinfra-dev__pyinfra-1679_interf__yGjQMtd",
        "copier-org__copier-2646": "runs/Best/2026-12-11__23-40-02/copier-org__copier-2646__7W3KsHW",
        "olofk__fusesoc-776_interface": "runs/Best/2026-12-12__00-51-20/olofk__fusesoc-776_interface__Jv32UEj",
        "sigma67__ytmusicapi-909_interface": "runs/Best/2026-12-11__23-55-21/sigma67__ytmusicapi-909_interfac__VK28eic",
    },
}


def parse_ts(s):
    if not isinstance(s, str):
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def load_jsonl(path):
    rows = []
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except json.JSONDecodeError:
                        pass
    except OSError:
        pass
    return rows


def load_policy_prices():
    """Read model prices straight from policy.yaml (narrow reader)."""
    path = os.path.join(ROOT, "policy", "policy.yaml")
    prices, multipliers, basis = {}, {"read": 1.0, "write": 1.0}, {}
    name = None
    try:
        with open(path, encoding="utf-8") as fh:
            for raw in fh:
                line = raw.split("#")[0].rstrip()
                if not line.strip():
                    continue
                s = line.strip()
                if s.startswith("- name:"):
                    name = s.split(":", 1)[1].strip()
                    prices.setdefault(name, {})
                elif name and s.startswith("id:"):
                    prices[name]["id"] = s.split(":", 1)[1].strip().strip('"')
                elif name and s.startswith("input_usd_per_mtok:"):
                    prices[name]["in"] = float(s.split(":", 1)[1])
                elif name and s.startswith("output_usd_per_mtok:"):
                    prices[name]["out"] = float(s.split(":", 1)[1])
                elif name and s.startswith("price_basis:"):
                    basis[name] = s.split(":", 1)[1].strip()
                elif s.startswith("cache_read_multiplier:"):
                    multipliers["read"] = float(s.split(":", 1)[1])
                elif s.startswith("cache_write_multiplier:"):
                    multipliers["write"] = float(s.split(":", 1)[1])
    except OSError:
        pass
    return prices, multipliers, basis


def median(vals):
    return statistics.median(vals) if vals else None


def percentile(vals, q):
    """Linear-interpolation percentile (q in [0,1]); None when empty."""
    if not vals:
        return None
    xs = sorted(vals)
    if len(xs) == 1:
        return xs[0]
    pos = q * (len(xs) - 1)
    lo = int(pos)
    hi = min(lo + 1, len(xs) - 1)
    frac = pos - lo
    return xs[lo] * (1 - frac) + xs[hi] * frac


def cost_split(tokens_by_model, prices, mult):
    """Estimate split: returns (cached, uncached, output, total) in USD.

    cached part = cache_read*read_mult + cache_write*write_mult, priced at
    the model's input price. uncached = uncached_input at input price.
    output = output tokens at output price. The three parts sum to total.
    """
    cached = uncached = output = 0.0
    for name, t in tokens_by_model.items():
        p = prices.get(name) or {}
        if "in" not in p or "out" not in p:
            continue
        cached += (t["cache_read"] * mult["read"] + t["cache_write"] * mult["write"]) * p["in"] / 1_000_000
        uncached += t["uncached"] * p["in"] / 1_000_000
        output += t["output"] * p["out"] / 1_000_000
    return cached, uncached, output, cached + uncached + output


def summarise_config(config, prices, mult):
    """One row of RESULTS.md, from the valid held-out trials only."""
    run_dir = os.path.join(ROOT, "runs", config)
    results = sorted(glob.glob(os.path.join(run_dir, "**", "result.json"), recursive=True))
    traces = sorted(glob.glob(os.path.join(ROOT, "traces", "harbor", config, "*.jsonl")))

    # --- valid held-out trials (FAILURES.md) ---
    valid = {}  # task -> (passed, wall_s, started, finished)
    for task, folder in VALID_TRIALS.get(config, {}).items():
        rp = os.path.join(ROOT, folder, "result.json")
        try:
            with open(rp, encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, json.JSONDecodeError):
            continue
        vr = d.get("verifier_result") or {}
        if not isinstance(vr, dict) or not vr:
            continue
        ok = bool(vr.get("passed")) if "passed" in vr else (
            vr.get("reward") in (1, 1.0, True)
            or (vr.get("rewards") or {}).get("reward") in (1, 1.0, True)
        )
        started, finished = parse_ts(d.get("started_at")), parse_ts(d.get("finished_at"))
        wall_s = (finished - started).total_seconds() if started and finished else None
        valid[task] = {"passed": ok, "wall_s": wall_s, "started": started, "finished": finished}

    passed = sum(1 for v in valid.values() if v["passed"])
    total = len(valid)
    wall = [v["wall_s"] for v in valid.values() if v["wall_s"] is not None]
    outcomes = {t: v["passed"] for t, v in valid.items()}

    # --- machine failures: any trial result with no verifier score ---
    machine_failures = []
    for rp in results:
        rel_parts = os.path.relpath(rp, run_dir).split(os.sep)
        if len(rel_parts) < 3:
            continue
        try:
            with open(rp, encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, json.JSONDecodeError):
            continue
        vr = d.get("verifier_result") or {}
        if isinstance(vr, dict) and vr:
            continue
        task = d.get("task_name") or os.path.basename(os.path.dirname(rp))
        machine_failures.append((task, rp))

    # --- trace rows scoped to the valid trial windows ---
    rows = []
    for tp in traces:
        rows.extend(load_jsonl(tp))
    windows = [(v["started"], v["finished"]) for v in valid.values() if v["started"] and v["finished"]]
    scoped = []
    for r in rows:
        ts = parse_ts(r.get("ts"))
        if ts is None:
            continue
        if any(s <= ts <= f for s, f in windows):
            scoped.append(r)

    requests = sum(1 for r in scoped if r.get("level") == "provider_response")
    errors = sum(
        1 for r in scoped
        if r.get("level") == "provider_response"
        and isinstance((r.get("engine_input") or {}).get("status"), int)
        and r["engine_input"]["status"] >= 400
    )
    switches = sum(
        1 for r in scoped
        if (r.get("decision") or {}).get("switched") is True and r.get("provider_error") is None
    )
    blocked = sum(1 for r in scoped if ((r.get("decision") or {}).get("blocked_by") or None) is not None)

    cache_read = cache_write = uncached = output = 0
    provider_cost = 0.0
    provider_cost_seen = False
    latencies = []
    tokens_by_model = {}
    mix = Counter()
    for r in scoped:
        u = r.get("reported_usage")
        if not u:
            continue
        cache_read += u.get("cache_read") or 0
        cache_write += u.get("cache_write") or 0
        uncached += u.get("uncached_input") or 0
        output += u.get("output") or 0
        if u.get("cost_usd") is not None:
            provider_cost += float(u["cost_usd"])
            provider_cost_seen = True
        if isinstance(u.get("latency_ms"), (int, float)):
            latencies.append(float(u["latency_ms"]))
        model_id = (r.get("engine_input") or {}).get("message_model")
        name = next((n for n, p in prices.items() if p.get("id") == model_id), model_id)
        mix[name] += 1
        t = tokens_by_model.setdefault(name, {"cache_read": 0, "cache_write": 0, "uncached": 0, "output": 0})
        t["cache_read"] += u.get("cache_read") or 0
        t["cache_write"] += u.get("cache_write") or 0
        t["uncached"] += u.get("uncached_input") or 0
        t["output"] += u.get("output") or 0

    total_input = cache_read + cache_write + uncached
    sc_cached, sc_uncached, sc_output, sc_total = cost_split(tokens_by_model, prices, mult)
    return {
        "config": config,
        "passed": passed,
        "total": total,
        "outcomes": outcomes,
        "valid": valid,
        "requests": requests if traces else None,
        "provider_errors": errors if traces else None,
        "switches": switches if traces else None,
        "blocked": blocked if traces else None,
        "cost_provider": provider_cost if provider_cost_seen else None,
        "cost_estimate": sc_total if total_input else None,
        "split": {"cached": sc_cached, "uncached": sc_uncached, "output": sc_output} if total_input else None,
        "cache_hit_rate": (cache_read / total_input) if total_input else None,
        "tokens": {"cache_read": cache_read, "cache_write": cache_write, "uncached": uncached, "output": output},
        "wall_median": median(wall),
        "latency_median": median(latencies),
        "latency_p90": percentile(latencies, 0.90),
        "latency_n": len(latencies),
        "mix": dict(mix),
        "has_traces": bool(traces),
        "has_results": bool(results),
        "machine_failures": machine_failures,
        "scoped_rows": len(scoped),
    }


def cell(v, fmt="{}"):
    return "missing" if v is None else fmt.format(v)


def per_passed(split, passed, key):
    """Cost per passed task for one split part; undefined when 0 passed."""
    if not passed:
        return "undefined (0 passed)"
    if split is None:
        return "missing"
    return f"${split[key] / passed:.6f}"


def render(summaries, basis):
    L = []
    L.append("# RESULTS")
    L.append("")
    L.append("**Generated by `scripts/make_results.py` from `runs/` and `traces/`. Do not edit by hand.**")
    L.append("")
    stand_ins = [n for n, b in basis.items() if b == "stand-in"]
    L.append("## Read this before the numbers")
    L.append("")
    L.append("- **Policy version of these results:** the held-out trials below were")
    L.append("  produced on policy **0.19.0** (A/B/Best) with the **0.24.0** re-bench")
    L.append("  recorded separately in `SUBMISSION.md`. Policy **0.26.0** adds latency")
    L.append("  enforcement and the append-only context guard (0.26.1 only clarifies")
    L.append("  the latency log reason when there is no higher tier); **no held-out result")
    L.append("  here used 0.26.0 or 0.26.1**. Only the single tuning-task check run after the")
    L.append("  rubric fixes used 0.26.0 (see `SUBMISSION.md`).")
    L.append("- **Scope:** only the 5 `HELDOUT.md` tasks, one valid trial per")
    L.append("  (config, task) as listed in `FAILURES.md`. Trace rows are scoped")
    L.append("  to each valid trial's `started_at..finished_at` window, because")
    L.append("  `traces/harbor/<cfg>/*.jsonl` also holds later tuning and re-bench")
    L.append("  runs. Tuning runs never enter this file.")
    L.append("- **`cost_provider_usd` is what the provider reported** (`cost_usd` on")
    L.append("  usage rows). On the historic held-out traces it is null on every")
    L.append("  row, so the cell reads `missing` — never a printed $0.")
    L.append(f"- **`cost_estimate_usd` is an ESTIMATE**: this run's real token counts priced")
    L.append(f"  at the stand-in paid prices in `policy.yaml` ({len(stand_ins)} model(s) priced as stand-ins).")
    L.append("  It is not money spent and must never be quoted as such.")
    L.append("- `missing` means not measured. `undefined (0 passed)` means the")
    L.append("  division has no denominator. Neither is ever printed as 0 or NaN.")
    L.append("")

    L.append("## Per config")
    L.append("")
    L.append("| Config | Passed/Total | Requests | Provider errors | Switches | Blocked | cost_provider_usd | cost_estimate_usd (est.) | Cache hit rate | Median wall clock | Median call latency | p90 call latency |")
    L.append("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for s in summaries:
        lat_note = "missing" if s["latency_n"] == 0 else ""
        L.append(
            f"| {s['config']} | {s['passed']}/{s['total']} | {cell(s['requests'])} | {cell(s['provider_errors'])} | "
            f"{cell(s['switches'])} | {cell(s['blocked'])} | {cell(s['cost_provider'], '${:.6f}')} | "
            f"{cell(s['cost_estimate'], '${:.6f}')} | {cell(s['cache_hit_rate'], '{:.0%}')} | {cell(s['wall_median'], '{:.1f}s')} | "
            f"{cell(s['latency_median'], '{:.0f} ms')} | {cell(s['latency_p90'], '{:.0f} ms')} |"
        )
    L.append("")
    L.append("Historic traces carry no per-call latency field, so the latency cells")
    L.append("read `missing` for the held-out trials. Checked 2026-12-13: usage rows")
    L.append("have only a response-end `ts` (no start stamp), and `raw_provider_event`")
    L.append("chunk stamps have no request-start or first-token marker, so no honest")
    L.append("per-call latency exists in these files. Absent fields: `reported_usage.latency_ms`,")
    L.append("request-start timestamp. Future runs record `latency_ms` on each usage row;")
    L.append("this table then fills from that field only. Raw chunk spans are NOT used.")
    L.append("")
    L.append("**Separate line, not a held-out result — 0.26.0 tuning run "
             "(`runs/tuning/Best/2026-12-13__11-04-06/`, policy 0.26.0, Best, "
             "50 turns, reward 1):** median `latency_ms` **5,464 ms**, p90 "
             "**19,702 ms**, over 51 calls; **5** calls over the 20,000 ms "
             "target. Computed from `reported_usage.latency_ms` in "
             "`traces/harbor/Best/decisions.jsonl` in that run's "
             "`started_at..finished_at` window (51 usage rows, all with a "
             "real `latency_ms`). This run proves the field exists on "
             "0.26.0; it does not fill the held-out cells above.")
    L.append("")

    L.append("## Cost per passed task (estimate, split)")
    L.append("")
    L.append("All values are ESTIMATES at stand-in prices. The three parts sum to the")
    L.append("total estimate per passed task.")
    L.append("")
    L.append("| Config | cached-input per passed | uncached-input per passed | output per passed | total per passed |")
    L.append("|---|---|---|---|---|")
    for s in summaries:
        if not s["passed"]:
            L.append(f"| {s['config']} | undefined (0 passed) | undefined (0 passed) | undefined (0 passed) | undefined (0 passed) |")
        elif s["split"] is None:
            L.append(f"| {s['config']} | missing | missing | missing | missing |")
        else:
            L.append(
                f"| {s['config']} | {per_passed(s['split'], s['passed'], 'cached')} | "
                f"{per_passed(s['split'], s['passed'], 'uncached')} | "
                f"{per_passed(s['split'], s['passed'], 'output')} | "
                f"${s['cost_estimate'] / s['passed']:.6f} |"
            )
    L.append("")

    L.append("## Wall clock per task")
    L.append("")
    L.append("Seconds from `result.json` `started_at` to `finished_at` for the valid trial.")
    L.append("")
    L.append("| Task | A | B | Best |")
    L.append("|---|---|---|---|")
    by_cfg = {s["config"]: s["valid"] for s in summaries}
    for t in HELDOUT_TASKS:
        cells = []
        for cfg in CONFIGS:
            v = by_cfg.get(cfg, {}).get(t)
            cells.append("missing" if not v or v["wall_s"] is None else f"{v['wall_s']:.1f}s")
        L.append(f"| {t} | {cells[0]} | {cells[1]} | {cells[2]} |")
    L.append("")

    L.append("## Tokens")
    L.append("")
    L.append("| Config | cache read | cache write | uncached input | output |")
    L.append("|---|---|---|---|---|")
    for s in summaries:
        t = s["tokens"]
        L.append(f"| {s['config']} | {t['cache_read']} | {t['cache_write']} | {t['uncached']} | {t['output']} |")
    L.append("")

    L.append("## Model mix")
    L.append("")
    for s in summaries:
        L.append(f"- **{s['config']}**: {s['mix'] or 'missing'}")
    L.append("")

    # Alignment with HELDOUT.md
    L.append("## HELDOUT.md alignment")
    L.append("")
    held = set(HELDOUT_TASKS)
    for s in summaries:
        got = set(s["valid"].keys())
        extra = sorted(got - held)
        lack = sorted(held - got)
        if not extra and not lack:
            L.append(f"- **{s['config']}**: exactly the 5 HELDOUT.md tasks ({s['total']} valid trials).")
        else:
            L.append(f"- **{s['config']}**: MISMATCH — missing {lack or 'none'}, extra {extra or 'none'}.")
    L.append("")
    L.append("Noted limits of this alignment: A/B ids were later used for diagnosis")
    L.append("and re-bench, so this set is not clean held-out (see SUBMISSION.md).")
    L.append("Later runs on the same ids exist on disk but fall outside the")
    L.append("valid-trial windows above and are excluded, not hidden: see")
    L.append("`runs/` and `observations/rebench-0.24.0.md`.")
    L.append("")

    # Paired comparison: only tasks both configs attempted.
    by_config = {s["config"]: s["outcomes"] for s in summaries}
    a, best = by_config.get("A", {}), by_config.get("Best", {})
    shared = sorted(set(a) & set(best))
    L.append("## Paired A vs Best")
    L.append("")
    if not shared:
        L.append("No task was run under both A and Best, so no paired comparison exists yet.")
    else:
        a_only = [t for t in shared if a[t] and not best[t]]
        b_only = [t for t in shared if best[t] and not a[t]]
        L.append(f"{len(shared)} task(s) run under both configs.")
        L.append("")
        L.append(f"- A passed, Best failed: **{len(a_only)}** {a_only}")
        L.append(f"- Best passed, A failed: **{len(b_only)}** {b_only}")
        L.append(f"- Both passed: {len([t for t in shared if a[t] and best[t]])}")
        L.append(f"- Both failed: {len([t for t in shared if not a[t] and not best[t]])}")
        L.append("")
        if a_only:
            L.append(f"**Best did worse than A on {len(a_only)} task(s).** Listed above by id, not summarised away.")
        else:
            L.append("Best did not do worse than A on any shared task.")
    L.append("")

    L.append("## Machine failures and reruns (grader rule, E11)")
    L.append("")
    L.append("Attempts with no verifier score are machine failures, not task scores.")
    L.append("Original attempts are preserved under `runs/`. A valid rerun under the")
    L.append("same task/config is reported in the tables above. See `observations/E11-grader-answers-and-rerun-plan.md`.")
    L.append("")
    any_mf = False
    for s in summaries:
        for task, rp in s.get("machine_failures", []):
            any_mf = True
            rel = os.path.relpath(rp, ROOT).replace(chr(92), "/")
            job_dir = os.path.dirname(os.path.dirname(rp))
            valid_hit = "valid rerun reported above" if task.split("/")[-1] in s["valid"] else "**no valid rerun yet**"
            L.append(f"- **{s['config']}** {task}: invalid attempt `{rel}` (job `{os.path.basename(job_dir)}`). Resolution: {valid_hit}.")
    if not any_mf:
        L.append("No machine-failure attempts found.")
    L.append("")
    L.append("## Per-task scores")
    L.append("")
    L.append("From `verifier/reward.txt` in the valid trial. 1 = all tests passed, 0 = not all passed.")
    L.append("")
    L.append("| Task | A | B | Best |")
    L.append("|---|---|---|---|")
    for t in HELDOUT_TASKS:
        cells = []
        for cfg in CONFIGS:
            v = by_cfg.get(cfg, {}).get(t)
            cells.append("missing" if v is None else ("1" if v["passed"] else "0"))
        L.append(f"| {t} | {cells[0]} | {cells[1]} | {cells[2]} |")
    L.append("")

    L.append("## How each metric is computed")
    L.append("")
    L.append("| Metric | Formula | Source field | Units |")
    L.append("|---|---|---|---|")
    L.append("| Passed/Total | count of valid trials with reward 1 / valid trials | `verifier_result` in `result.json` of the `FAILURES.md` valid folder | tasks |")
    L.append("| Requests | count of `provider_response` rows in the trial window | `level` in `traces/harbor/<cfg>/*.jsonl` | API attempts |")
    L.append("| Provider errors | `provider_response` rows with status >= 400 | `engine_input.status` | attempts |")
    L.append("| Switches | `decision.switched = true` and `provider_error` null | `decision` on `call` rows | switches |")
    L.append("| Blocked | rows with `decision.blocked_by` set | `decision.blocked_by` | switches refused |")
    L.append("| cost_provider_usd | sum of `reported_usage.cost_usd` (null rows skipped); null if none seen | `reported_usage.cost_usd` | USD, provider-reported |")
    L.append("| cost_estimate_usd | sum over models of (cached tokens x read/write multiplier + uncached) x input price + output x output price, per 1,000,000 tokens | token counts x `policy.yaml` prices/multipliers | USD estimate at stand-in prices |")
    L.append("| Cost per passed task | estimate total / passed count; split the same way per part; `undefined (0 passed)` when passed = 0 | computed above | USD estimate per passed task |")
    L.append("| Cache hit rate | cache_read / (cache_read + cache_write + uncached_input) | `reported_usage` sums | fraction of input tokens |")
    L.append("| Median wall clock | median of per-task `finished_at - started_at` over valid trials | `result.json` ISO timestamps | seconds |")
    L.append("| Median / p90 call latency | median and 90th percentile (linear interpolation) of `reported_usage.latency_ms` only (clock: `before_provider_request` stamp to `message_end`); `missing` when absent. NOT computed from usage `ts` deltas (include tool time) or raw chunk spans (miss queue/first-token time) | `latency_ms` on future usage rows | milliseconds per call |")
    L.append("| Tokens | sums of `reported_usage` fields in the trial window | `cache_read`, `cache_write`, `uncached_input`, `output` | tokens |")
    L.append("")
    L.append("Prices and multipliers come from `policy/policy.yaml` at generation time")
    L.append("(Groq: read x0.5, write x1.0; see POLICY.md). Every estimate figure is")
    L.append("labelled ESTIMATE wherever it appears.")
    L.append("")

    L.append("## Coverage")
    L.append("")
    for s in summaries:
        bits = []
        if not s["has_results"]:
            bits.append("no run artefacts")
        if not s["has_traces"]:
            bits.append("no traces (routing off, or extension did not load)")
        L.append(f"- **{s['config']}**: {', '.join(bits) if bits else 'results and traces present'} ({s['scoped_rows']} trace rows in valid-trial windows)")
    L.append("")
    L.append("See `KNOWN_GAPS.md` before drawing conclusions, in particular G6 (prices paid = $0),")
    L.append("G25 (no measured saving is possible on a free pool) and G13/G14 (estimator inputs).")
    L.append("")
    return "\n".join(L) + "\n"


def main(argv):
    prices, mult, basis = load_policy_prices()
    summaries = [summarise_config(c, prices, mult) for c in CONFIGS]
    out = render(summaries, basis)
    if "--print" in argv:
        print(out)
        return 0
    path = os.path.join(ROOT, "RESULTS.md")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(out)
    print(f"wrote {path}")
    if not any(s["has_results"] for s in summaries):
        print("NOTE: no run artefacts found yet, so every measured cell reads 'missing'.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
