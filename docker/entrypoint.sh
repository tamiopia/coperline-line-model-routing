#!/usr/bin/env bash
# Entrypoint for the Pi sandbox.
# Fails loudly rather than silently running Pi without a key, and never echoes
# the key itself (project rule 2).
set -euo pipefail

if [[ -z "${OPENROUTER_API_KEY:-}" ]]; then
  echo "WARN: OPENROUTER_API_KEY is empty. Pi will list no OpenRouter models." >&2
  echo "      Copy .env.example to .env and fill it in, then re-run docker/run.sh." >&2
else
  # Length only — never the value.
  echo "OPENROUTER_API_KEY present (${#OPENROUTER_API_KEY} chars)." >&2
fi

exec "$@"
