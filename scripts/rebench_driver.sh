#!/usr/bin/env bash
# Re-bench driver: 5 waves, 3 configs in parallel per wave, policy 0.24.0.
# One task per wave. Stops starting new waves at 21:30.
set -uo pipefail
export PATH="$HOME/.local/bin:$PATH"
export PYTHONUTF8=1
cd "$(dirname "${BASH_SOURCE[0]}")/.."

OUT=runs/rebench-0.24.0
mkdir -p "$OUT" /tmp/rb

TASKS=(
  "hermes|swe-rebench/nesquena__hermes-webui-330_interface"
  "copier|swe-rebench/copier-org__copier-2646"
  "pyinfra|swe-rebench/pyinfra-dev__pyinfra-1679_interface"
  "ytmusic|swe-rebench/sigma67__ytmusicapi-909_interface"
  "fusesoc|swe-rebench/olofk__fusesoc-776_interface"
)
CONFIGS=(A B Best)
PARALLEL=3

for entry in "${TASKS[@]}"; do
  name="${entry%%|*}"
  id="${entry##*|}"
  now=$(date +%H%M)
  if [ "$now" -ge 2130 ]; then
    echo "STOP: not starting wave $name after 21:30 (now $(date +%H:%M))"
    continue
  fi
  echo "=== WAVE $name ($id) at $(date +%H:%M) ==="
  printf '%s\n' "$id" > "/tmp/rb/$name.txt"

  # remember existing run dirs so the new one can be found
  for cfg in "${CONFIGS[@]}"; do
    ls -d "runs/$cfg"/*/ 2>/dev/null > "/tmp/rb/before-$name-$cfg.txt" || true
  done

  pids=()
  for cfg in "${CONFIGS[@]}"; do
    MAX_TURNS=50 scripts/run_config.sh "$cfg" "/tmp/rb/$name.txt" > "/tmp/rb/$name-$cfg.log" 2>&1 &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p"; done
  echo "wave $name done at $(date +%H:%M)"

  for cfg in "${CONFIGS[@]}"; do
    newdir=""
    for d in $(ls -d "runs/$cfg"/*/ 2>/dev/null); do
      if ! grep -qxF "$d" "/tmp/rb/before-$name-$cfg.txt" 2>/dev/null; then newdir="$d"; fi
    done
    if [ -n "$newdir" ]; then
      mkdir -p "$OUT/$cfg/$name"
      mv "$newdir" "$OUT/$cfg/$name/"
      echo "saved $cfg/$name <- $newdir"
    else
      echo "MISSING output for $cfg/$name"
    fi
  done

  # 429 check: if any log of this wave shows a 429, drop to 2 at a time
  if grep -l "429" /tmp/rb/$name-*.log >/dev/null 2>&1; then
    echo "NOTE: 429 seen in wave $name; remaining waves run 2 at a time"
    PARALLEL=2
  fi
done
echo "ALL WAVES DONE at $(date +%H:%M)"
