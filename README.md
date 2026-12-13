# Copperline Router

A plugin for the [Pi coding agent](https://pi.dev) harness, tuned for
SWE-rebench tasks on Harbor with Groq `gpt-oss-120b`.

Before each LLM call and for each sub-task, an **engine** suggests a model,
a **policy** decides and enforces floors, and every switch is **priced
against the warm prompt cache** before it happens. Every decision is one
JSONL line, explained by `/route`, summarized in an end-of-task receipt,
and routing turns off with one command.

**Version: policy 0.26.1.** 0.26.0 enforces the latency target in code (step up after 3 over-target calls) and adds the append-only context guard; 0.26.1 only clarifies the latency log reason when there is no higher tier. 0.25.0 changed no routing rule: it wires the two
items the Week Final review found missing (sub-task routing, `src/subtask.ts`)
and corrects the context-integrity claim (below). The last policy with a
held-out re-bench is 0.24.0; the tuning task passed at both 0.24.0 and
0.19.0/0.20.0. See `SUBMISSION.md` for the evidence and the freeze table.

## What the harness adds

Beyond routing, the plugin fixes harness failures measured on real runs:

| Addition | What it does |
|---|---|
| Recovery | One more attempt after an invalid tool call, a channel leak or a dropped stream, within per-kind caps (6) and a consecutive cap (3). A good tool call resets the counters. |
| grep / find fallback | Pi's built-in grep needs ripgrep and find needs fd; the task containers have neither. The plugin registers its own `grep`/`find` with the same names and schemas and runs system `grep -rn` / `find`. The backend is traced per call. |
| Unknown-tool classifier | `Model called <name> tool which was not enabled` and `attempted to call tool '<name>' which was not in request.tools` are recoverable, answered with the real tool list. Before this, such a stop silently ended a run. |
| Tool list line | One system-prompt line naming the real request tools, so the model stops inventing `python`/`sed`/`search`. Built from the request, never hard-coded. |
| Syntax check | `python -m py_compile <file>` (argv, no shell) after every successful `.py` edit; a failure is appended to the tool result with the compiler's error line. |
| Finish reminder | One message before a normal stop when a file's last syntax check failed, or when edits had no bash call after them. |
| Read cap | A tool result is capped to a share of the model's per-minute limit (0.25), not a fixed 2,000 tokens. The old fixed cap hid the middle of every file (G42, closed). |

## Install

    cp .env.example .env     # fill in GROQ_API_KEY (both tiers run on Groq)
    docker build -f docker/Dockerfile -t copperline-pi:1.8.0 .

Each user creates their own key: Groq at https://console.groq.com. Never
share a key, and never proxy another user's key.

## Run

Local routed run inside the sandbox. Pi runs **only** in Docker, never on
the host: Pi has no permission system and extensions run with full OS
access, so a key on the host must never be reachable from it.

    docker/run.sh pi -e /repo/src/index.ts --provider groq --model "openai/gpt-oss-120b" -p "<your task>"

Harbor run. The ids file needs the `swe-rebench/` prefix (see
`runs/heldout-ids.txt`); `HELDOUT.md` itself is unchanged:

    scripts/run_config.sh A     runs/heldout-ids.txt
    scripts/run_config.sh B     runs/heldout-ids.txt
    scripts/run_config.sh Best  runs/heldout-ids.txt

Configs:

| Config | Model | Routing |
|---|---|---|
| `A` | `groq/openai/gpt-oss-120b` (strong) | OFF, pinned |
| `B` | `groq/openai/gpt-oss-20b` (cheap) | OFF, pinned |
| `Best` | `groq/openai/gpt-oss-120b` (strong) | ON |
| `BestCheap` | `groq/openai/gpt-oss-20b` (cheap) | ON (tuning proof only) |

In `A` and `B` the plugin still loads and logs; it only stops deciding.
Turns are set with `MAX_TURNS` (default 20; the re-bench used 50):

    MAX_TURNS=50 scripts/run_config.sh Best runs/heldout-ids.txt

Other entry points:

    docker/run.sh                                        # shell in the sandbox
    docker/run.sh sh -c 'node --experimental-strip-types --test test/*.test.ts'
    docker/run.sh node --experimental-strip-types scripts/gen_policy_md.ts
    node --experimental-strip-types scripts/gen_policy_md.ts --check   # POLICY.md up to date?
    py -3 scripts/count_requests.py --all              # provider requests per run
    py -3 scripts/make_results.py                      # RESULTS.md from runs/ + traces/

## Pinned versions

| Thing | Version | Where it is checked |
|---|---|---|
| Pi | 1.8.0 | `scripts/run_config.sh` (`PI_VERSION`) |
| Harbor | 0.28.0 | `scripts/run_config.sh` (`HARBOR_EXPECTED`) |
| Policy | 0.26.1 | `policy/policy.yaml`, `POLICY.md` |

## Layout

    policy/policy.yaml   single source of truth for every rule
    POLICY.md            generated from it (never edit by hand)
    src/                 the Pi extension and its core modules
    test/                unit tests (node --test)
    scripts/             run_config.sh, gen_policy_md.ts, make_results.py
    observations/        raw evidence, one file per experiment
    runs/, traces/       Harbor outputs and JSONL decision records

`vendor/` holds the mounted toolchain (Node + Pi). It is not tracked: it is
built on the host by `scripts/build_toolchain.sh` and mounted read-only into
each task container.
