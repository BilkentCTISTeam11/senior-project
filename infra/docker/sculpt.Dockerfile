# The `sculpt` sidecar (OC-17 part B2): runs forma (Sculta 0.4.6) and the DETAILED engine's model-written Python for the
# worker, one step at a time, over a Unix socket. infra/docker/sculpt-runner.py is PID 1; see its header and the `sculpt`
# service of infra/docker-compose.prod.yml for the isolation (no network, no credentials, read-only root, three uids).
#
# The base is the blender image's (debian bookworm-slim, by digest). Debian's python3 (standard library only, PSF licence)
# runs the runner and the agent's Python. forma is the unmodified upstream binary from the vendored release tarball, checked
# by sha256 twice (the tarball, then the member), installed root-owned 0555 at /opt/forma/forma; its GPL licence, source
# tarball and language text are beside it (infra/vendor/forma/SOURCE.md). Nothing is downloaded for forma at build time.
#
# Build (context: infra/, so the vendored files are in reach):
#   docker build --platform linux/amd64 -t keyif-sculpt -f infra/docker/sculpt.Dockerfile infra
FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc

ARG FORMA_TARBALL=forma-linux-x86_64-musl-0.4.6.tar.gz
ARG FORMA_TARBALL_SHA256=28716daf052b2cbb61773b75af420fb7f5ccf04e3617fb230baa583d2966fcd4
ARG FORMA_SHA256=e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends python3; \
    rm -rf /var/lib/apt/lists/*; \
    /usr/bin/python3 -I -c 'import sys, ctypes, resource, selectors; assert sys.version_info >= (3, 9)'

# The vendored files, root-owned and read-only.
COPY --chown=root:root --chmod=0444 vendor/forma/ /opt/forma/
RUN set -eux; \
    cd /opt/forma; \
    echo "${FORMA_TARBALL_SHA256}  ${FORMA_TARBALL}" | sha256sum -c -; \
    tar -xzf "${FORMA_TARBALL}" --no-same-owner --no-same-permissions forma; \
    echo "${FORMA_SHA256}  forma" | sha256sum -c -; \
    chown root:root forma; chmod 0555 forma; chmod 0555 /opt/forma; \
    test "$(./forma spec | sha256sum | cut -c1-64)" = "$(tail -n +2 spec-0.4.6.txt | sha256sum | cut -c1-64)"

# uid 10003: the runner (it starts as root only to leave it, see sculpt-runner.py). uid 10031: every step and the sweep.
# Neither has a home, a shell or a password. /work is the step's tmpfs mount point (compose: uid 10003, gid 10031, 0770).
# The socket's mount point /run/keyif-sculpt is not made here: the volume's own options (uid 10003, gid 10001, 0750) decide.
RUN set -eux; \
    groupadd -g 10003 sculpt; useradd -M -d /nonexistent -s /usr/sbin/nologin -u 10003 -g 10003 sculpt; \
    groupadd -g 10031 sculpt-step; useradd -M -d /nonexistent -s /usr/sbin/nologin -u 10031 -g 10031 sculpt-step; \
    install -d -o root -g root -m 0755 /opt/keyif /work

COPY --chown=root:root --chmod=0444 docker/sculpt-runner.py /opt/keyif/sculpt-runner.py

# No ENTRYPOINT; compose gives the command and `user: '0:0'` with only CAP_SETUID, CAP_SETGID and CAP_KILL.
CMD ["/usr/bin/python3", "-I", "-S", "-B", "/opt/keyif/sculpt-runner.py", "--socket", "/run/keyif-sculpt/sculpt.sock", "--work", "/work"]
