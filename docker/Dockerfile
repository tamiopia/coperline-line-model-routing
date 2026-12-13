# Copperline Router — Pi sandbox.
# Hard rule (CLAUDE.md #1): Pi runs ONLY inside this container. Pi has no
# permission system and extensions run with full OS access, so the host home
# directory is never mounted.
#
# Base: node:22-bookworm-slim, pinned by digest so a later rebuild is the same
# image (KNOWN_GAPS G3). Ships Node v22.23.5, above Pi's >= 22.19.0 floor.
# Slim rather than full bookworm: the full tag is ~1.1 GB and its pull did not
# complete here, while slim is ~80 MB. Same Debian bookworm userland; every
# tool we actually need is installed explicitly below.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# Pinned Pi version. Bump deliberately and record the change in README.md.
ARG PI_VERSION=1.8.0

# Tools the agent needs inside the sandbox: git for repo work, python3 for the
# results scripts, curl/ca-certificates for the raw-API cache experiments.
RUN apt-get update && apt-get install -y --no-install-recommends \
        git \
        python3 \
        python3-pip \
        curl \
        ca-certificates \
        jq \
    && rm -rf /var/lib/apt/lists/*

# --ignore-scripts: do not run package lifecycle scripts (CLAUDE.md, README cmd).
RUN npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}"

# Record what actually got installed so the image can be audited later.
RUN pi --version > /opt/pi-version.txt 2>&1 || true \
    && node --version > /opt/node-version.txt

# Non-root. The node image ships uid/gid 1000 as `node`.
# /work is scratch (task checkouts); /repo is the bind-mounted project.
RUN mkdir -p /work /repo /home/node/.pi/agent/extensions \
    && chown -R node:node /work /repo /home/node/.pi
USER node

ENV HOME=/home/node \
    PI_VERSION=${PI_VERSION} \
    NODE_OPTIONS=--enable-source-maps

WORKDIR /repo

COPY --chown=node:node docker/entrypoint.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/bin/bash", "/usr/local/bin/entrypoint.sh"]
CMD ["bash"]
