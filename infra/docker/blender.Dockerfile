# Blender 5.2.2 headless for the worker (FBX/USDZ → GLB, GLB → USDZ, scan analysis, repair and previews).
# x86_64 only: Blender publishes Linux builds for that architecture (on an arm64 Mac it runs under emulation).
#
# Two ways it is used:
#  - the `blender` service of infra/docker-compose.prod.yml (BLENDER_MODE=runner, OC-02): the compose file sets
#    infra/docker/blender-runner.py as the command, runs it as uid 10002 with no network, a read-only root and no
#    capabilities; the runner connects to the worker's socket and runs one job at a time;
#  - BLENDER_MODE=docker on a host with Docker: the worker passes `blender …` as the command (no ENTRYPOINT here).
#
# Build:  docker build --platform linux/amd64 -t keyif-blender -f infra/docker/blender.Dockerfile infra/docker
FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc

ARG BLENDER_VERSION=5.2.2
ARG BLENDER_SERIES=5.2
# From https://download.blender.org/release/Blender5.2/blender-5.2.2.sha256
ARG BLENDER_SHA256=84098912789dc450e95697c4184fb8a90acbe5111c2ba4aede3fecb57806a168

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
      libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libgl1 libegl1 libxkbcommon0 libsm6 libice6; \
    curl -fsSL "https://download.blender.org/release/Blender${BLENDER_SERIES}/blender-${BLENDER_VERSION}-linux-x64.tar.xz" -o /tmp/blender.tar.xz; \
    echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c -; \
    mkdir -p /opt/blender; \
    tar -xJf /tmp/blender.tar.xz -C /opt/blender --strip-components=1 --no-same-owner; \
    rm /tmp/blender.tar.xz; \
    ln -s /opt/blender/blender /usr/local/bin/blender; \
    # A stable name for the Python bundled with Blender (it runs the runner; no system Python is installed).
    ln -s "/opt/blender/${BLENDER_SERIES}/python/bin/python3.13" /usr/local/bin/blender-python; \
    /usr/local/bin/blender-python -I -c 'import sys; assert sys.version_info >= (3, 9)'; \
    apt-get purge -y --auto-remove curl xz-utils; \
    rm -rf /var/lib/apt/lists/*

# uid 10001: the `docker` mode's default user. uid 10002: the runner and the Blender it starts (the worker is 10001,
# so the runner can connect to the worker's socket but cannot replace it).
RUN useradd -m -u 10001 blender && useradd -M -d /nonexistent -s /usr/sbin/nologin -u 10002 runner \
 && install -d -o root -g root -m 0755 /opt/keyif

# Root-owned and read-only: a job's Blender (uid 10002) cannot rewrite the runner.
COPY --chown=root:root --chmod=0444 blender-runner.py /opt/keyif/blender-runner.py

USER blender
WORKDIR /work
