# E5 — Does our extension load inside Harbor's Pi container?

**Question:** Phase 2's goal and the biggest technical risk in the plan. If the
plugin cannot load inside a Harbor run, there are no Best runs on Friday.

**Date:** 2026-12-08

## Versions and adapter

| Thing | Value | How established |
|---|---|---|
| Harbor | **0.28.0** | `harbor --version` |
| Harbor install | `uv tool install --system-certs "harbor==0.28.0"` | owner approved uv; see "Host obstacles" |
| uv | 0.13.13 | `winget install astral-sh.uv --source winget` |
| Adapter | `harbor/agents/installed/pi.py`, class `Pi(BaseInstalledAgent)` | read from the installed package |
| Pi inside Harbor | pinned with `--ak version=1.8.0` to match our sandbox | `InstalledAgentOptions.version` |
| Task | `hello-world/hello-world` | as instructed |
| Model | `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` | strong tier, E6-clean |

Harbor runs **on the host**, not inside our container, and no `docker.sock` is
mounted into any container — Harbor talks to the Docker daemon from the host
and launches task containers itself.

## How the Pi adapter actually invokes Pi

Read from `pi.py` rather than assumed. Reduced to essentials:

```
. ~/.nvm/nvm.sh;
[PI_CODING_AGENT_DIR=/tmp/harbor-pi-agent] pi --print --mode json
  --session-dir <dir> [--provider P] --model M
  [--extension <path> ...] [cli flags] "<instruction>"
```

Facts that decide which loading mechanism can work:

1. `_PI_CONFIG_DIR_ENV = "PI_CODING_AGENT_DIR"`,
   `_REMOTE_PI_CONFIG_DIR = /tmp/harbor-pi-agent`. Harbor relocates Pi's agent
   directory, **but only when `use_isolated_config` is true** — that is, when it
   writes a custom `models.json` or when MCP servers are configured. Otherwise
   Pi keeps its default agent dir and discovers from `~/.pi/agent/extensions/`.
2. `extension_paths` is built from exactly two sources: Harbor's own
   `pi-mcp-adapter` (when MCP servers are set) and a generated `max-turns.ts`
   (when `--ak max_turns=` is set). **There is no user-facing way to append an
   `--extension` path.**
3. `PiOptions` accepts only `thinking`/`reasoning_effort`, `model_api`,
   `max_turns`, `max_output_tokens`, `context_window`, plus the base
   `version`, `skip_install`, `prompt_template_path`, `config`.

## The three mechanisms, in the instructed order

### 1. Bake into the path Pi auto-discovers — **the viable route**

Pi's own docs (`docs/extensions.md` in the installed package) give the
discovery table:

| Location | Scope |
|---|---|
| `~/.pi/agent/extensions/*.ts` or `*.js` | global |
| `~/.pi/agent/extensions/*/index.ts` | global, subdirectory |
| `~/.pi/agent/extensions/*/package.json` with a `pi.extensions` field | global, manifest |
| `.pi/extensions/...` | project-local, **loads only after the project is trusted** |

So a file at `<agent-dir>/extensions/copperline.ts` is picked up with no flag
at all. Two ways to place it, neither needing a rebuilt task image:

- `--mounts` takes a JSON array of volume mounts in Docker Compose service
  volume format, so the extension can be mounted read-only into the container.
- `--ae PI_CODING_AGENT_DIR=<dir>` can point the agent dir at a mounted
  directory. Note Harbor's inline `PI_CODING_AGENT_DIR=` prefix would win over
  an `--ae` value when `use_isolated_config` is true, so the mount should cover
  both `~/.pi/agent/extensions/` and `/tmp/harbor-pi-agent/extensions/`.

Project-local `.pi/extensions` was **not** chosen: it loads only after the
project is trusted, and a non-interactive Harbor run has nobody to grant trust.

### 2. `settings.json` extensions — **closed in 0.28.0**

`InstalledAgentOptions.config` exists and is documented as "Native config file
path or inline JSON", which is the settings.json route. But `base.py` guards it:

```python
if config is not None and not self.capabilities.native_config:
    raise ValueError(f"Agent '{self.name()}' does not support config. You can implement it.")
```

`AgentCapabilities.native_config` defaults to `False`, and `Pi.capabilities`
declares only `base_url`, `reasoning_effort`, `atif`, `resume`, `skills`,
`mcp_servers`. So `--ak config=` is rejected for `pi`. Not a bug in our setup —
the adapter simply has not implemented it. The error message even says so.

### 3. `--ak` / `--ae` — **cannot inject an extension by itself**

`--ak` is confined to the `PiOptions` fields above; none loads an extension.
`--ae` only sets environment variables, and Pi exposes no `PI_EXTENSIONS`-style
variable (the full `PI_*` list in `docs/environment-variables.md` has none).
`--ae` is still useful, but only in support of mechanism 1, by pointing
`PI_CODING_AGENT_DIR` at a mounted directory.

## Host obstacles hit on the way (all real, all recorded)

These cost most of the phase's time and are worth knowing before Friday:

1. **Harbor needs Python >= 3.12**; the host had 3.11.9. The registered 3.13
   (`py -0p` showed `C:\intern\python.exe`) is a stale entry pointing at a
   missing file, and WSL Ubuntu fails to start (`ext4.vhdx` cannot be
   attached). Resolved with owner approval by installing `uv`, which manages
   its own Python.
2. **TLS interception on this machine.** `pip`, `uv` and Harbor's own API
   client all failed certificate verification —
   `invalid peer certificate: UnknownIssuer` and
   `[SSL: CERTIFICATE_VERIFY_FAILED] unable to get local issuer certificate`.
   The proxy's root CA is in the Windows store but not in `certifi`. Fixed by
   exporting 81 Windows root CAs to a PEM and setting `SSL_CERT_FILE`,
   `REQUESTS_CA_BUNDLE` and `CURL_CA_BUNDLE`. `uv` additionally needs
   `--system-certs`. **This also explains the Phase 0 `pip index` failure**,
   which was recorded as G1.
3. **`winget`'s `msstore` source** fails with
   `0x8a15005e : The server certificate did not match any of the expected values`;
   `--source winget` works.
4. Harbor's Docker preflight is `docker info` with a 10 s timeout. It reported
   "Docker daemon is not running" once while Docker was busy, then passed —
   `docker info` measures 2.4 s when idle. Worth remembering if a Friday run
   fails spuriously at preflight.

## Result (2026-12-08 attempt — SUPERSEDED, see "RESULT" at the end of this file)

**Not proven at the time. The extension never got the chance to load — Harbor's agent
setup timed out before Pi existed in the container.** One run was spent, as
instructed, and it produced `AgentSetupTimeoutError`.

```
Trials | Exceptions
     0 |          1
AgentSetupTimeoutError: Agent setup timed out after 360.0 seconds
```

`traces/harbor/e5.jsonl` is absent, which is consistent: Pi never started.

### Why it timed out — the exact command Harbor must finish in 360 s

From `trial.log`, verbatim, run **inside** the task container:

```
apt-get update && apt-get install -y curl
set -euo pipefail; curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.2/install.sh
  | env -u NODE_VERSION bash && export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh"
  && nvm install 22 && nvm alias default 22 && npm -v
  && npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.8.0
  && pi --version
```

That is an apt update, an nvm download, a full Node 22 install and a global npm
install of Pi — all on first use, inside the container, in under six minutes.
On this connection it cannot finish: the equivalent `apt-get` layer in our own
`docker/Dockerfile` took roughly **25 minutes**, and the `node:22-bookworm`
base pull stalled entirely (recorded in `00-env.md`). **The blocker is network
throughput against a fixed 360 s budget, not the extension mechanism.**

Evidence that the parts under our control were correct:

- `--ak version=1.8.0` was honoured — the pinned version appears in the
  install command, matching our sandbox and Req 9.
- `--mounts` was accepted once given Compose **long** syntax. The first attempt
  with `"src:dst:ro"` strings failed pydantic validation
  (`Input should be a valid dictionary`) before any container started, so it
  cost no requests. The working form is
  `[{"type":"bind","source":"...","target":"...","read_only":true}]`.
- `--ae` values were accepted and `PI_CODING_AGENT_DIR=/opt/copperline` was set
  for the agent.
- Harbor resolved model auth by itself: `openrouter` -> `OPENROUTER_API_KEY`,
  base URL `https://openrouter.ai/api/v1`.

What remains unproven is only the final link: whether Pi, once installed,
auto-discovers `/opt/copperline/extensions/copperline.ts` and writes a trace
line. Mechanisms 2 and 3 are settled as unusable regardless.

## Options, cheapest first

1. **Raise the setup timeout.** Harbor exposes `setup_timeout_multiplier` (and
   `--timeout-multiplier`). A multiplier around 6-10 would give 36-60 minutes.
   One flag, no new artefacts; but it pays the full install cost *per task
   container*, which does not scale to a held-out set on Friday.
2. **Pre-bake an agent image and skip the install — recommended.**
   `InstalledAgentOptions.skip_install` exists precisely for this: "Skip
   installing the agent; the environment must already provide it." Build an
   image with Node 22, Pi 1.8.0 and `extensions/copperline.ts` already at the
   auto-discovery path, then run with `--ak skip_install=true`. Setup becomes
   near-instant, the network is used once rather than per task, and it removes
   the dependency on nvm/npm/apt reachability during a scored run. We already
   have most of this image in `docker/Dockerfile`. Note Harbor invokes
   `. ~/.nvm/nvm.sh; pi ...`, so the image must satisfy that path or provide a
   stub `~/.nvm/nvm.sh`.
3. **Run Harbor on a faster network or a cloud sandbox.** `harbor[modal]` and
   the other pre-integrated sandboxes move the container off this connection
   entirely. Biggest change, and it needs credits.

Options 1 and 2 are independent of the credits question; option 2 is also the
one that makes Friday's held-out runs practical at all.

## Request budget

**1 request** spent in Phase 2 total, on the local non-Harbor smoke test of the
stub extension (4 trace lines, `traces/decisions.jsonl`). The Harbor run itself
spent **zero** model requests, because setup failed before Pi ran. The
`--install-only` recon and the rejected-config attempt also cost nothing.

---

## Addendum (2026-12-08, after the first attempt) — path correction

**`/tmp/harbor-pi-agent/extensions/` would NOT have been discovered in our
configuration.** Confirmed from `harbor/agents/installed/pi.py`:

```python
models_json = self._build_custom_models_json(access, model_id)
use_isolated_config = models_json is not None or bool(self.mcp_servers)
pi_env_prefix = ""
...
if use_isolated_config:
    pi_env_prefix = f"{_PI_CONFIG_DIR_ENV}={shlex.quote(_REMOTE_PI_CONFIG_DIR.as_posix())} "
```

`_REMOTE_PI_CONFIG_DIR` is indeed `/tmp/harbor-pi-agent`, but Harbor only
exports `PI_CODING_AGENT_DIR` when `use_isolated_config` is true — that is,
when it writes a custom `models.json` **or** when MCP servers are configured.

Our run is plain OpenRouter with no MCP servers, and the job log confirms
Harbor did not inject a model config: `base URL=https://openrouter.ai/api/v1
(best guess; not injected)`. So `models_json is None`, `use_isolated_config` is
false, and **Pi keeps its default agent directory** — discovery happens at
`$HOME/.pi/agent/extensions/`, not under `/tmp/harbor-pi-agent/`.

Consequence for the mount: the target must be `$HOME/.pi/agent/extensions/` for
the agent user, or both paths should be mounted to cover either case. `$HOME`
for the agent user inside the task container is still unconfirmed — the setup
timeout (G9) meant no container survived long enough to inspect. Determining it
is a prerequisite for the plan below.

## Next step — the "mounted toolchain" plan (owner-approved, NOT done today)

Deferred to Wed night / Thu. The point is to install the toolchain **once** on
the host and mount it, so no task container ever pays install cost or needs
network during a scored run. This removes G9 rather than working around it.

1. **Build the toolchain once into a host folder**, for example
   `vendor/linux-x64/`: Node 22 (official linux-x64 tarball), Pi 1.8.0
   installed into it with `npm install -g --ignore-scripts
   @earendil-works/pi-coding-agent@1.8.0`, plus our extension as a package
   directory with a `package.json` carrying a `pi.extensions` field.
2. **Check the binary actually runs in the task container first.** The
   `hello-world` image must be linux **x86_64** and **glibc** (not musl, which
   would need a different Node build). Verify with `node --version` and
   `pi --version` inside that image **before** wiring any of the rest — a
   mismatched libc fails in a way that looks like a Harbor problem.
3. **Mount it read-only** into each task container with `--mounts`, using the
   long Compose syntax that is already known to validate:
   `[{"type":"bind","source":"<host>/vendor/linux-x64","target":"/opt/copperline","read_only":true}]`
4. **Add a stub `~/.nvm/nvm.sh`** that puts the mounted Node on `PATH`, because
   Harbor unconditionally runs `. ~/.nvm/nvm.sh;` before `pi`. A stub that
   simply exports `PATH=/opt/copperline/bin:$PATH` satisfies that line without
   nvm being present. This file must be writable, so it cannot live in the
   read-only mount.
5. **Run with `--ak skip_install=true`** so Harbor does not try to install Pi
   at all (`InstalledAgentOptions.skip_install`: "Skip installing the agent;
   the environment must already provide it").
6. Keep `/harbor-traces` mounted **writable** for the trace output, and mount
   the CA PEM with `--ae NODE_EXTRA_CA_CERTS=<path>` so Node inside the
   container trusts the intercepting root CA (see G12). Note `curl` and `apt`
   use different trust stores, so if either is still needed at run time they
   require `CURL_CA_BUNDLE` / `SSL_CERT_FILE` as well — with
   `skip_install=true` neither should be needed.
7. Only then re-test extension discovery, and prove the trace line.

Open question to resolve in step 2: the agent user's `$HOME` inside the task
container, which decides the discovery target in step 3.

---

# RESULT — 2026-12-09: the extension loads inside Harbor and traces

**G10 closes.** A trace line was produced from inside the Harbor task
container. Requests spent: **2**.

## The exact command

```bash
export MSYS_NO_PATHCONV=1          # see "the one bug this exposed" below
export PATH="$HOME/.local/bin:$PATH"
set -a; . ./.env; set +a

V="$(cygpath -m "$(pwd)")/vendor"
T="$(cygpath -m "$(pwd)")/traces/harbor/D"

harbor run -t hello-world/hello-world -a pi \
  -m "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free" \
  --ak skip_install=true --ak max_turns=5 \
  --ae COPPERLINE_TRACE_DIR=/harbor-traces \
  --ae COPPERLINE_TASK_ID=hello-world \
  --mounts "[
    {\"type\":\"bind\",\"source\":\"${V}/linux-x64\",\"target\":\"/opt/copperline\",\"read_only\":true},
    {\"type\":\"bind\",\"source\":\"${V}/plugin\",\"target\":\"/root/.pi/agent/extensions/copperline\",\"read_only\":true},
    {\"type\":\"bind\",\"source\":\"${V}/nvm/nvm.sh\",\"target\":\"/root/.nvm/nvm.sh\",\"read_only\":true},
    {\"type\":\"bind\",\"source\":\"${T}\",\"target\":\"/harbor-traces\"}
  ]" \
  -o runs/tuning/stepD
```

Toolchain built by `scripts/build_toolchain.sh` (Node 22.23.5 + Pi 1.8.0 +
the plugin as a package + the `nvm.sh` stub).

## The trace line, from inside the container

First line of `runs/tuning/stepD/2026-12-09__05-56-24/hello-world__GcWQyjr/agent/pi.txt`,
verbatim apart from wrapping:

```json
{"ts":"2026-12-09T02:57:28.336Z","task_id":"hello-world","session_id":null,
 "call_index":0,"level":"extension_loaded","policy_version":"0.5.0",
 "engine":null,
 "engine_input":{"policy_version":"0.5.0","engine_active":"rules",
   "models":["cheap","strong"],
   "trace_file":"C:/Program Files/Git/harbor-traces/decisions.jsonl",
   "cwd":"/app","pid":53},
 "engine_output":null,"rule_fired":null,"decision":null,"estimate":null,
 "reported_usage":null,"provider_error":null,"retry_count":0,
 "task_outcome":null}
```

Ten records in all, recovered to `raw/E5-harbor-stepD-trace.jsonl`:

| Level | Count |
|---|---|
| `extension_loaded` | 1 |
| `session_start` | 1 |
| `call` (priced decisions) | 3 |
| `provider_response` | 2, both HTTP 200 |
| `usage` | 2 |
| `receipt` | 1 |

The decisions read `start:strong` then `hold:strong` three times. That is
correct rather than a stuck router: with no signals firing the engine may
escalate but never cheapen without earned clean turns, and the session started
on strong.

The receipt printed inside the container, including the sections added during
the spec audit:

```
  median 2946 ms | slowest 7246 ms | target 20000 ms
  calls over target: 0 of 2 (reported only; latency never gates a decision)
Cost ceiling: $0.001061 of $0.5000 used (0%), basis stand-in-estimate.
```

## What made it work

`--ak skip_install=true` plus the mounted toolchain. The failure moved from
`AgentSetupTimeoutError` (G9: Harbor's 360 s in-container install of apt + nvm
+ Node + npm, impossible on this connection) to a verifier problem, which means
setup now completes.

The toolchain was verified against Harbor's own task image **before** spending
a request: agent user **root**, `HOME=/root`, **x86_64**, **glibc 2.39**, and
the image ships **no node, no pi and no `~/.nvm`**. That last point is why the
`nvm.sh` stub is load-bearing — Harbor's adapter unconditionally runs
`. ~/.nvm/nvm.sh` before `pi`.

## The one bug this exposed

```
"trace_file":"C:/Program Files/Git/harbor-traces/decisions.jsonl"
```

Git Bash rewrote the `--ae COPPERLINE_TRACE_DIR=/harbor-traces` value into a
Windows path, so the plugin wrote its JSONL somewhere nothing was mounted and
**no file reached the writable mount**. The same MSYS path conversion
`docker/run.sh` already guards against, hit again on a different command
(KNOWN_GAPS G29).

The run is still fully evidenced because every record is mirrored to stdout
behind the `COPPERLINE_TRACE` marker and Harbor captures agent stdout to
`pi.txt`. That mirror exists because a sandbox filesystem might not be readable
afterwards; this is the first time it was the only copy.

Fix: `export MSYS_NO_PATHCONV=1` before `harbor run`, now also set at the top
of `scripts/run_config.sh`.

## Still open after this run

- The task failed with `VerifierTimeoutError: Verifier execution timed out
  after 120.0 seconds`. That is Harbor's verifier for `hello-world`, downstream
  of the agent and unrelated to routing: the agent had already finished and its
  trajectory was written. Recorded as **G28**, because it will affect any
  scored run.
- The writable trace mount is still not demonstrated end to end, because of the
  path bug above. STEP E will show it.
