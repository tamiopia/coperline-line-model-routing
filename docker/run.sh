#!/usr/bin/env bash
# Run the Pi sandbox. Mounts ONLY this repo plus an anonymous scratch volume.
# The host home directory is never mounted (Pi runs only inside Docker, never on the host (rule 1)).
#
#   docker/run.sh                 # interactive bash in the sandbox
#   docker/run.sh pi --version    # run one command and exit
set -euo pipefail

# Git Bash on Windows rewrites /repo-style args into host paths; disable that.
export MSYS_NO_PATHCONV=1

# REPO_ROOT is for shell-side tests; REPO_HOST is what Docker is given.
# Under Git Bash `pwd` returns /c/Users/..., which the Windows Docker daemon
# cannot resolve, so translate to C:/Users/... there. `cygpath -m` yields
# forward slashes, which Docker accepts on every platform.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) REPO_HOST="$(cygpath -m "${REPO_ROOT}")" ;;
  *)                    REPO_HOST="${REPO_ROOT}" ;;
esac

IMAGE="${COPPERLINE_IMAGE:-copperline-pi:1.8.0}"

if [[ ! -f "${REPO_ROOT}/.env" ]]; then
  echo "ERROR: ${REPO_ROOT}/.env not found. Copy .env.example to .env and fill it in." >&2
  exit 1
fi

if ! docker image inspect "${IMAGE}" >/dev/null 2>&1; then
  echo "Image ${IMAGE} not found; building..." >&2
  docker build -f "${REPO_ROOT}/docker/Dockerfile" -t "${IMAGE}" "${REPO_ROOT}"
fi

# -it only when attached to a terminal, so CI / scripted use still works.
TTY_FLAGS=()
if [[ -t 0 && -t 1 ]]; then TTY_FLAGS=(-it); fi

exec docker run --rm "${TTY_FLAGS[@]}" \
  --env-file "${REPO_HOST}/.env" \
  --mount "type=bind,src=${REPO_HOST},dst=/repo" \
  --mount "type=volume,dst=/work" \
  --workdir /repo \
  --memory 4g \
  "${IMAGE}" "$@"
