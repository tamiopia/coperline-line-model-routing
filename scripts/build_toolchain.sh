#!/usr/bin/env bash
# Build the mounted toolchain once on the host, so no task container ever
# installs anything at run time.
#
# Harbor's pi adapter otherwise does apt-get + nvm + Node 22 + a global npm
# install inside every task container, under a fixed 360 s timeout that this
# connection cannot meet (KNOWN_GAPS G9, observations/E5-harbor-load.md).
#
# Produces:
#   vendor/linux-x64/           Node 22 + Pi, mounted read-only at /opt/copperline
#   vendor/plugin/              the extension as a package, mounted at
#                               /root/.pi/agent/extensions/copperline
#   vendor/nvm/nvm.sh           stub that puts the mounted node on PATH, because
#                               Harbor unconditionally runs `. ~/.nvm/nvm.sh`
#
# Target verified from Harbor's own hello-world image: root, HOME=/root,
# x86_64, glibc 2.39. The official linux-x64 Node build is correct for that.
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-22.23.5}"
PI_VERSION="${PI_VERSION:-1.8.0}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="${ROOT}/vendor"

echo "building toolchain: node ${NODE_VERSION}, pi ${PI_VERSION}"
rm -rf "${VENDOR}/linux-x64" "${VENDOR}/plugin" "${VENDOR}/nvm"
mkdir -p "${VENDOR}/linux-x64" "${VENDOR}/plugin" "${VENDOR}/nvm"

# .tar.gz, not .tar.xz: the build container is node:*-slim with no xz binary,
# which failed with "xz: Cannot exec: No such file or directory".
TARBALL="node-v${NODE_VERSION}-linux-x64.tar.gz"
echo "downloading https://nodejs.org/dist/v${NODE_VERSION}/${TARBALL}"
curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${TARBALL}" \
  | tar -xz --strip-components=1 -C "${VENDOR}/linux-x64"

echo "node in toolchain: $("${VENDOR}/linux-x64/bin/node" --version 2>/dev/null || echo '(cannot run here; linux binary)')"

echo "installing pi@${PI_VERSION} into the toolchain"
PATH="${VENDOR}/linux-x64/bin:${PATH}" \
  "${VENDOR}/linux-x64/bin/node" "${VENDOR}/linux-x64/bin/npm" install \
  --global --ignore-scripts --prefix "${VENDOR}/linux-x64" \
  "@earendil-works/pi-coding-agent@${PI_VERSION}"

# The plugin as a package directory. Pi discovers
# <agent-dir>/extensions/*/package.json with a pi.extensions field.
# policy/ ships with it because src/index.ts resolves the policy relative to
# itself, and a router that cannot read its policy must fail rather than invent
# one.
cp -r "${ROOT}/src" "${VENDOR}/plugin/src"
mkdir -p "${VENDOR}/plugin/policy"
cp "${ROOT}/policy/policy.yaml" "${VENDOR}/plugin/policy/policy.yaml"
cat > "${VENDOR}/plugin/package.json" <<'PKG'
{
  "name": "copperline-router",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "pi": {
    "extensions": ["src/index.ts"]
  }
}
PKG

# Harbor runs `. ~/.nvm/nvm.sh` before pi, unconditionally. This stub satisfies
# that line without nvm being installed, and is all it needs to do.
cat > "${VENDOR}/nvm/nvm.sh" <<'NVM'
# Stub. Harbor's pi adapter sources ~/.nvm/nvm.sh before invoking pi; the real
# nvm is not installed because the toolchain is mounted read-only at
# /opt/copperline instead. Putting that on PATH is the whole job.
export PATH="/opt/copperline/bin:${PATH}"
NVM

echo
echo "=== built ==="
du -sh "${VENDOR}/linux-x64" "${VENDOR}/plugin" 2>/dev/null || true
ls "${VENDOR}/linux-x64/bin" | head
echo "pi present: $([ -e "${VENDOR}/linux-x64/bin/pi" ] && echo yes || echo NO)"
echo "plugin files: $(find "${VENDOR}/plugin" -type f | wc -l)"
