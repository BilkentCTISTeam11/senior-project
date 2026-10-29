# CV2-05a ai-server runbook — security review fixes (2026-10-24)

Independent security review: bundle contents/build clean (48/48 catalog tests, reproducible
`0fee20b4…`, externals only sharp/@gltf-transform/meshoptimizer + node builtins, no env/DB/S3/network).
CHANGES REQUIRED in the runbook before the owner runs it:

R1 (high). Mounts: never mount ~/catalog-inspect read-write. Per run: `mkdir -m 700
   "$HOME/catalog-inspect/out-$INSPECT_RUN"`; mount `inputs` → `/data/control/inputs:ro`, the bundle
   file → `/opt/catalog-inspector.cjs:ro`, `out-$INSPECT_RUN` → `/work` (only writable mount); run
   `node /opt/catalog-inspector.cjs inspect …`. Host-side python runs as `python3 -I -` from `$HOME`,
   reading the out directory. §5 scp paths follow the new layout.
R2. `docker run` adds `--cap-drop ALL --security-opt no-new-privileges`; refuse to run as root
   (`test "$(id -u)" -ne 0`).
R3. Pin the image by ID (`INSPECT_IMAGE=$(docker image inspect --format '{{.Id}}' <tag>)`); the
   pre-check prints the library versions.
R4. Compare the server-side bundle hash directly with the locally printed hash (not only the
   co-transferred .sha256).
R5. Build provenance: build only from a clean, committed tree (`git status --porcelain` empty);
   record the commit hash next to the bundle digest; update the cited commit.
R6. `--env VIPS_CONCURRENCY=1 --env UV_THREADPOOL_SIZE=2` (pids-limit vs sharp threads).
R7. Run the long scan inside tmux; add `--init`.
R8. Local side: build output and bundle under a `mktemp -d` scratch directory (not fixed /tmp paths);
   repeat INSPECT_HOST/INSPECT_BUNDLE placeholder guards in §5; merge script with `python3 -I`.

Open dependency (owner): the server manifest schema sample is needed to write the descriptor converter;
the runbook's descriptor step stays a stop gate until that converter exists and is reviewed.
