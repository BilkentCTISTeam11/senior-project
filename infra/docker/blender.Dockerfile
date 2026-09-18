# Blender headless for FBX → GLB (FR-AST-02) and, later, USDZ + thumbnails (FR-AST-05/06).
# x86_64 only: Blender publishes Linux builds for that architecture. On the arm64 dev
# laptop set BLENDER_MODE=off (FBX uploads are rejected with a clear message) or
# BLENDER_MODE=local with a community arm64 build on PATH.
#
# Build:  docker build -t keyif-blender -f infra/docker/blender.Dockerfile infra/docker
# Usage:  docker run --rm -v "$PWD/work:/work" keyif-blender blender --background --python /work/convert.py -- /work/in.fbx /work/out.glb
FROM debian:bookworm-slim

ARG BLENDER_VERSION=4.2.3
ARG BLENDER_SERIES=4.2

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
      libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libgl1 libegl1 libxkbcommon0 libsm6 libice6; \
    curl -fsSL "https://download.blender.org/release/Blender${BLENDER_SERIES}/blender-${BLENDER_VERSION}-linux-x64.tar.xz" -o /tmp/blender.tar.xz; \
    mkdir -p /opt/blender; \
    tar -xJf /tmp/blender.tar.xz -C /opt/blender --strip-components=1; \
    rm /tmp/blender.tar.xz; \
    ln -s /opt/blender/blender /usr/local/bin/blender; \
    apt-get purge -y --auto-remove curl xz-utils; \
    rm -rf /var/lib/apt/lists/*

# Never runs as root inside the sandboxed conversion container.
RUN useradd -m -u 10001 blender
USER blender
WORKDIR /work
