# CV2-05a — owner-run offline ai-server inspection

Orchestrator: Claude. Owner execution only, through Ulaş's own SSH pane. Codex builds/tests locally;
it never connects to the server. This is inspection and a local admission report, not import/apply.
No source assets are modified. No checkout of this branch is needed on the server.

**The historical committed build provenance at the end predates descriptors.** Orchestrator Claude
must review/commit this converter and build a new tracked-clean bundle before owner execution.
A's untracked inputs remain untouched; no server action is part of Codex implementation.

## 1. Required inputs and descriptor stop gate

The inspector accepts normalized descriptor JSONL. CV2-05a3 records the raw manifest layout observed
on 2026-10-25; run the reviewed `descriptors` subcommand before `inspect`. Never rename a raw manifest
and pass it to inspection. Review the generated exact fixture exclusions and counts before scanning.

Stage these unchanged control inputs under `~/catalog-inspect/inputs/`:

- A's `abo-mapped.json`, `abo-families.json`, `seed-curated-abo.json` and `sam3d-sources.json`.
- The reviewed `category-roles.json` and `CV2-03-assets-handoff.md`.
- `approved-nominal.json`: exact bytes of
  `packages/catalog-manifest/data/sam3d-nominal-dimensions.json`, not A's processing targets.
- `inputs.sha256`: the locally computed digests of all of the above (section 3). The server verifies
  it against the locally printed digest and runs `sha256sum -c` before `descriptors`.

Section 4 reads only the six listed raw manifests through individual read-only mounts under
`/data/control/manifests`. It creates `abo-descriptors.jsonl`, `fixtures-descriptors.jsonl`,
`sam3d-descriptors.jsonl`, `fixture-sources.json`, `fixture-fixes.json`, `generator-params.json` in a
fresh private `descriptors-$INSPECT_RUN` directory. All six outputs are 0600 and refuse overwrite.
That directory becomes a read-only input to the separate inspection containers; only their distinct
`out-$INSPECT_RUN` directory is writable. No source asset or manifest is copied or modified.

Fixture fix2 wins over fix over base, by exact name. Fix2 files use `fixtures/out-fix2/`; other fixture
files use `fixtures/out/`. SAM fixes use `sam3d/out/`. Conflicting duplicates abort conversion.
The converter prints counts by source/status, `generatorDefaultRecords`, `generatorOuterSizeRecords`
and `handoffSha256`, never source names. The same handoff bytes must later be passed to `dry-run
--handoff`; every attestation references that hash.
Unknown fixture kinds/styles, unmapped size-like generator parameters, unsafe paths, missing manifests
or unexpected fixture-selection counts are stop conditions. The converter always requires the observed
full fixture set: 36 effective rows, eight door/window opening exclusions and the two named
exclusions `builtin-oven-60` and `range-hood-island-steel-900` (ceiling origin not attested), leaving
26 selected (any other composition fails with `fixture_selection_mismatch`). The generated artifacts
list the exact excluded names with their CV2-04/CV2-09c/ceiling-origin reasons and bind them to the
processed facts. Those generated names still require owner/orchestrator review against the manifests;
no absent names are invented.

Fixture kind mapping (CV2-05a3 §5): panel_radiator `petek` wall, towel_radiator `havlupan` wall,
combi_boiler `kombi` wall, water_heater `termosifon` wall, shower `dusakabin` floor, range_hood
`davlumbaz` wall (`style: island` → ceiling; the island hood is reported but not selected), hob
`ocak` (manifest `floor` → role default `surface`, reported as `mount_overridden`), kitchen_unit
`mutfak-dolabi` (`base`/`tall` → floor, `wall` → wall), door/window `kapi`/`pencere` opening role,
oven `firin` floor (excluded, CV2-09c).

Generator evidence (`generator-params.json`, kind `generator_params`): each axis comes from the numeric
size parameters (metres `width`/`depth`/`height`, or explicit `width_mm`/`length_mm`/`w_mm`,
`depth_mm`/`d_mm`, `height_mm`/`h_mm`); conflicting or implausible values stop conversion. An axis
without a size parameter (for example the radiator depth, or every axis of a size-less kind such as the
combi boiler) uses gen_fixture.py's fixed nominal size as declared in the manifest `dims_m`, and the
record carries `defaults: [{"provenance":"gen_fixture.py defaults","axes":[...]}]`. For
`panel_radiator`/`towel_radiator` the width parameter (`length_mm`/`width_mm`) is the panel body, so
the width basis is the declared outer `dims_m` width with provenance
`gen_fixture.py outer size (body param excludes fittings)` (no allowance is added). Raw parameters and
declared `dims_m` are retained in the evidence and in the fixture source/fix files. Measured model
bounds are never used as a basis; the gate still compares the inspected bounds against both the
declared dimensions and this basis. A's SAM `target_m` is source metadata only; the approved nominal
basis references the exact dedicated evidence file bytes.

Each descriptor line has this contract (angle-bracket values are placeholders, not commands):

```json
{
  "source": "abo",
  "modelId": "<exact ABO 3D id, not upstream item_id>",
  "status": "<actual processed status token>",
  "metadata": {},
  "primary": { "path": "abo/glb/<id>.glb" },
  "mobile": { "path": "abo/mobile/<id>.glb" },
  "images": [{ "path": "abo/img/<id>-1.jpg", "role": "catalogue_photo" }]
}
```

Paths must be normalized POSIX paths relative to `/data`: `abo/...`, `fixtures/...`, `sam3d/...`.
Do not put `~/...`, URLs, host absolute paths, traversal, backslashes or symlinks in descriptors.
Verify each image filename rather than assuming all four photos exist. Missing files are recorded as
blocking errors. Do not reuse a primary as a fictional mobile derivative or duplicate a photo to meet
image counts. ABO still requires its own measured mobile file; an absent ABO mobile role uses an explicit
`abo/missing-mobile/<id>.glb` path and blocks. Owner decision CV2-05a3 §6: fixtures/SAM instead use
`mobile: {"derivation":"worker"}`. The inspector preserves that plan without opening a mobile file;
the gate permits it only for those two sources, while every primary/image/provenance/scale check
remains enforced. During 05d the worker must build, measure and validate the derivative and block any
seed write on failure. No derivative is built by this inspection run.

Provenance (CV2-05a3 orchestrator decision 2): the converter writes `modelProvenance` for every
record and `front: {"value":"+Z","artifactSha256":"<handoff sha256>"}` on every model role it emits.
ABO: CC BY 4.0, attribution "Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi", changes
"optimised; mobile derivative"; fixtures: the manifest `licence` string (only the observed CC0 value is
accepted), generator `gen_fixture.py (renoda/blender:4.2.3)`; SAM: input photo licence/author/URL from
`sam3d-sources.json`, generator `fal-ai/sam-3/3d-objects` (SAM rows without a source row get none and
block). The appearance attestation quotes the handoff's "Conventions verified" bullet (front +Z and
mount origin) for the record's source. Image licences: ABO photos CC BY 4.0 Amazon.com; fixture/SAM
renders CC0 Renoda. A handoff without both convention bullets stops conversion.

`metadata` may include mount, dimensions, axisMapping, scaleBasis, modelProvenance, nameTr,
descriptionTr, indicativePrice. Each model role may include
`front: {value:"+Z",artifactSha256:"<exact handoff byte hash>"}`. Image rows may include licence
`{id,termsUrl,attribution,changes,author,sourceUrl}`. These are reviewed attestations, never measurements
or facts invented by this runbook. Missing provenance/scale/front remains missing and blocks admission.
Only processed tokens `ok`, `review`, `budget_failed` are recognized; other tokens remain unknown.
Keep all actual processed rows, including failures. Never fetch remote SAM source photos.

Dedicated evidence JSON shape, metres, glTF x=width/y=height/z=depth:

```json
{
  "schemaVersion": 1,
  "kind": "approved_nominal",
  "records": [
    {
      "source": "renoda-sam3d",
      "modelId": "<exact SAM name>",
      "values": { "width": 0.6, "depth": 0.58, "height": 0.85 }
    }
  ]
}
```

Those numbers illustrate the shape only, not an approval for any unnamed model. Fixture evidence uses
kind `generator_params` and source `renoda-fixture`. Descriptor scaleBasis is
`{kind,values,axisOrder:"glTF:x=width,y=height,z=depth",evidenceSha256}` referencing that exact dedicated
file and matching model/values. ABO basis comes from the original mapped extent input. Do not derive
SAM/fixture basis from the same measured bounds being checked. Do not edit A's lists to repair blockers.

## 2. Owner server pane: workspace and read-only pre-checks

Run only in the owner's existing SSH pane. No sudo, no new connection from an agent. The workspace
is the only host write location; the three asset trees stay read-only.

```sh
umask 077
test "$(id -u)" -ne 0 || { echo 'STOP: do not run as root'; exit 1; }
mkdir -p "$HOME/catalog-inspect/inputs"
docker images | grep -i renoda
df -h "$HOME/catalog-inspect"
for inspect_dir in "$HOME/seed-abo/out" "$HOME/seed-fixtures/out" "$HOME/seed-fixtures/out-fix2" "$HOME/seed-sam3d/out"; do
  test -d "$inspect_dir" || { echo 'STOP: asset directory missing'; exit 1; }
done
for inspect_manifest in "$HOME/seed-abo/out/manifest.jsonl" \
  "$HOME/seed-fixtures/manifest.jsonl" "$HOME/seed-fixtures/manifest-fix.jsonl" \
  "$HOME/seed-fixtures/manifest-fix2.jsonl" \
  "$HOME/seed-sam3d/manifest.jsonl" "$HOME/seed-sam3d/manifest-fix.jsonl"; do
  test -f "$inspect_manifest" && test -r "$inspect_manifest" || { echo 'STOP: processed manifest missing'; exit 1; }
done
command -v timeout >/dev/null || { echo 'STOP: GNU timeout unavailable'; exit 1; }
```

Select the **already installed** image ID/tag containing worker dependencies from the displayed list.
Do not pull/build an image, start its API/worker service, or use an image with only API dependencies.
The repository Dockerfile deploys worker dependencies at `/app/worker/node_modules` (also search
`/app/node_modules`). If this existing image differs, stop and review its dependency location.

```sh
INSPECT_IMAGE_TAG='REPLACE_WITH_EXISTING_WORKER_IMAGE_TAG_OR_ID'
test "$INSPECT_IMAGE_TAG" != 'REPLACE_WITH_EXISTING_WORKER_IMAGE_TAG_OR_ID' || { echo 'STOP: choose image'; exit 1; }
INSPECT_IMAGE=$(docker image inspect --format '{{.Id}}' "$INSPECT_IMAGE_TAG") || exit 1
case "$INSPECT_IMAGE" in sha256:*) ;; *) echo 'STOP: image ID not resolved'; exit 1 ;; esac
printf 'Pinned image: %s\n' "$INSPECT_IMAGE"
docker run --rm --pull never --network none --read-only --init \
  --cap-drop ALL --security-opt no-new-privileges \
  -u "$(id -u):$(id -g)" --workdir /app/worker \
  --env NODE_PATH=/app/worker/node_modules:/app/node_modules \
  --env VIPS_CONCURRENCY=1 --env UV_THREADPOOL_SIZE=2 \
  --entrypoint node "$INSPECT_IMAGE" -e '
    const fs = require("node:fs"), path = require("node:path");
    if (Number(process.versions.node.split(".")[0]) !== 22) throw Error("Node 22 required");
    console.log("Node " + process.versions.node);
    for (const name of ["sharp", "@gltf-transform/core", "@gltf-transform/extensions", "@gltf-transform/functions", "meshoptimizer"]) {
      const entry = require.resolve(name);
      require(name);
      let dir = path.dirname(entry), version;
      while (true) {
        const file = path.join(dir, "package.json");
        if (fs.existsSync(file)) {
          const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
          if (pkg.name === name) { version = pkg.version; break; }
        }
        const parent = path.dirname(dir);
        if (parent === dir) throw Error("Package version unavailable");
        dir = parent;
      }
      console.log(name + " " + version);
    }
    console.log("Node 22 dependencies load successfully");' || exit 1
```

Stop on dependency/native ABI/require-ESM failure. Do not install dependencies or enable network to
work around it. Confirm sufficient free space for descriptor/facts JSON and logs; no 22GB asset copy
is needed. The pre-check only inspects/loads modules, not assets or application configuration.

## 3. Local pane: build, digest and upload (owner runs scp)

Build only from the reviewed, **committed** catalog worktree with no tracked changes. A's untracked
inputs may remain: use `git status --porcelain --untracked-files=no`, not a check that removes them.
No install is needed; the build uses pinned local tsup/esbuild. It bundles the CLI, catalogue package,
Zod and jobs budget; only Node builtins and the five libraries checked above remain external.
The single CJS file re-enters itself for bounded per-file children. Build output, bundle and provenance
all stay inside one fresh mktemp scratch directory; do not use the builder's legacy default output path.

```sh
cd /Users/ulasctmac/projects/keyif-catalog-v2
umask 077
test -z "$(git status --porcelain --untracked-files=no)" || { echo 'STOP: tracked changes; commit/review first'; exit 1; }
INSPECT_COMMIT=$(git rev-parse HEAD)
INSPECT_SCRATCH=$(mktemp -d /tmp/cv2-05a-owner-build-XXXXXX)
INSPECT_BUILD_JSON="$INSPECT_SCRATCH/build.json"
node apps/worker/scripts/build-catalog-inspector.mjs --out-dir "$INSPECT_SCRATCH/bundle" > "$INSPECT_BUILD_JSON" || exit 1
test "$(git rev-parse HEAD)" = "$INSPECT_COMMIT" || { echo 'STOP: HEAD changed during build'; exit 1; }
test -z "$(git status --porcelain --untracked-files=no)" || { echo 'STOP: tracked changes during build'; exit 1; }
INSPECT_BUNDLE=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).bundle' "$INSPECT_BUILD_JSON")
INSPECT_SHA256=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).sha256' "$INSPECT_BUILD_JSON")
node -e 'const fs=require("node:fs"); const build=JSON.parse(fs.readFileSync(process.argv[2],"utf8")); fs.writeFileSync(process.argv[3],JSON.stringify({commit:process.argv[1],...build},null,2)+"\n",{flag:"wx",mode:0o600});' "$INSPECT_COMMIT" "$INSPECT_BUILD_JSON" "$INSPECT_SCRATCH/provenance.json"
cat "$INSPECT_SCRATCH/provenance.json"
shasum -a 256 "$INSPECT_BUNDLE"
printf 'Trusted local commit: %s\nTrusted local SHA-256: %s\n' "$INSPECT_COMMIT" "$INSPECT_SHA256"
INSPECT_HOST='REPLACE_WITH_OWNERS_EXISTING_SSH_HOST_ALIAS'
test "$INSPECT_HOST" != 'REPLACE_WITH_OWNERS_EXISTING_SSH_HOST_ALIAS' || { echo 'STOP: choose owner host'; exit 1; }
scp "$INSPECT_BUNDLE" "$INSPECT_BUNDLE.sha256" "$INSPECT_HOST:catalog-inspect/" || exit 1
INSPECT_INPUTS="$INSPECT_SCRATCH/inputs"
mkdir -m 700 "$INSPECT_INPUTS" || exit 1
cp docs/tasks/catalog/assets/abo-mapped.json docs/tasks/catalog/assets/abo-families.json \
  docs/tasks/catalog/assets/seed-curated-abo.json docs/tasks/catalog/assets/sam3d-sources.json \
  docs/tasks/catalog/CV2-03-assets-handoff.md packages/catalog-manifest/data/category-roles.json \
  "$INSPECT_INPUTS/" || exit 1
cp packages/catalog-manifest/data/sam3d-nominal-dimensions.json "$INSPECT_INPUTS/approved-nominal.json" || exit 1
(cd "$INSPECT_INPUTS" && shasum -a 256 abo-mapped.json abo-families.json seed-curated-abo.json \
  sam3d-sources.json CV2-03-assets-handoff.md category-roles.json approved-nominal.json > inputs.sha256) || exit 1
cat "$INSPECT_INPUTS/inputs.sha256"
INSPECT_INPUTS_LIST_SHA256=$(shasum -a 256 "$INSPECT_INPUTS/inputs.sha256" | cut -d ' ' -f 1)
INSPECT_HANDOFF_SHA256=$(shasum -a 256 "$INSPECT_INPUTS/CV2-03-assets-handoff.md" | cut -d ' ' -f 1)
printf 'Trusted inputs list SHA-256: %s\nTrusted handoff SHA-256: %s\n' "$INSPECT_INPUTS_LIST_SHA256" "$INSPECT_HANDOFF_SHA256"
scp "$INSPECT_INPUTS"/abo-mapped.json "$INSPECT_INPUTS"/abo-families.json \
  "$INSPECT_INPUTS"/seed-curated-abo.json "$INSPECT_INPUTS"/sam3d-sources.json \
  "$INSPECT_INPUTS"/CV2-03-assets-handoff.md "$INSPECT_INPUTS"/category-roles.json \
  "$INSPECT_INPUTS"/approved-nominal.json "$INSPECT_INPUTS"/inputs.sha256 \
  "$INSPECT_HOST:catalog-inspect/inputs/" || exit 1
```

The local terminal prints every input digest, the digest of `inputs.sha256` itself and the handoff
digest. Copy those two trusted values into the server block below by hand; the transferred
`inputs.sha256` is only trusted after its own digest matches the locally printed value.

Only the owner runs that transfer. Copy the trusted commit and digest from the local terminal into
the server check below independently of the transferred bundle/checksum files. If the
reviewed descriptors/evidence were prepared locally, owner scp copies only those explicit input files
into the already-created `catalog-inspect/inputs/`; never upload `.env` or a repository/archive.

## 4. Owner server pane: verify and scan three sources

Set the basename from the local build summary (hash is in the filename). Do not guess an older bundle.
Copy the full trusted commit and SHA-256 from the **local terminal**, not the co-transferred .sha256.

```sh
cd "$HOME/catalog-inspect"
umask 077
test "$(id -u)" -ne 0 || { echo 'STOP: do not run as root'; exit 1; }
INSPECT_BUNDLE_NAME='REPLACE_WITH_PRINTED_catalog-inspector_HASH.cjs'
INSPECT_TRUSTED_COMMIT='REPLACE_WITH_LOCALLY_PRINTED_COMMIT'
INSPECT_EXPECTED_SHA256='REPLACE_WITH_LOCALLY_PRINTED_SHA256'
test "$INSPECT_BUNDLE_NAME" != 'REPLACE_WITH_PRINTED_catalog-inspector_HASH.cjs' || { echo 'STOP: choose reviewed bundle'; exit 1; }
printf '%s' "$INSPECT_TRUSTED_COMMIT" | grep -Eq '^[0-9a-f]{40}$' || { echo 'STOP: copy trusted local commit'; exit 1; }
printf '%s' "$INSPECT_EXPECTED_SHA256" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: copy trusted local digest'; exit 1; }
INSPECT_ACTUAL_SHA256=$(sha256sum "$INSPECT_BUNDLE_NAME" | cut -d ' ' -f 1)
test "$INSPECT_ACTUAL_SHA256" = "$INSPECT_EXPECTED_SHA256" || { echo 'STOP: bundle differs from trusted local digest'; exit 1; }
sha256sum -c "$INSPECT_BUNDLE_NAME.sha256" || exit 1
INSPECT_INPUTS_LIST_SHA256='REPLACE_WITH_LOCALLY_PRINTED_INPUTS_LIST_SHA256'
INSPECT_HANDOFF_SHA256='REPLACE_WITH_LOCALLY_PRINTED_HANDOFF_SHA256'
printf '%s' "$INSPECT_INPUTS_LIST_SHA256" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: copy trusted inputs list digest'; exit 1; }
printf '%s' "$INSPECT_HANDOFF_SHA256" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: copy trusted handoff digest'; exit 1; }
test "$(sha256sum inputs/inputs.sha256 | cut -d ' ' -f 1)" = "$INSPECT_INPUTS_LIST_SHA256" || { echo 'STOP: inputs list differs from trusted local digest'; exit 1; }
(cd inputs && sha256sum -c inputs.sha256) || { echo 'STOP: control input differs from trusted local digest'; exit 1; }
grep -q "^$INSPECT_HANDOFF_SHA256  CV2-03-assets-handoff.md\$" inputs/inputs.sha256 || { echo 'STOP: handoff digest not in inputs list'; exit 1; }
```

The bundle and control inputs are read-only mounts. Assets are read-only; raw manifests are mounted
individually, never their parent home directories. The descriptors step uses `--mount type=bind,…,readonly`
(a missing source fails instead of being created) and mounts only the manifests, the control inputs and
`/data/abo`; the inspection step below mounts the asset trees it measures. No Docker socket, env file, port publishing,
training path or checkout is mounted. Use only a newly rebuilt reviewed bundle containing descriptors.

Run the long scan inside the owner's tmux session (start `tmux new-session -s catalog-inspect` in that
owner SSH pane if needed, then restore the reviewed variables/pre-checks in that session). Do not
restart an existing shared session/service. The command block below refuses execution outside tmux.

```sh
test -n "${TMUX:-}" || { echo 'STOP: run inside owner tmux'; exit 1; }
test "$(id -u)" -ne 0 || { echo 'STOP: do not run as root'; exit 1; }
test -n "${INSPECT_IMAGE:-}" && test -n "${INSPECT_BUNDLE_NAME:-}" || { echo 'STOP: reviewed image/bundle variables missing'; exit 1; }
printf '%s' "${INSPECT_EXPECTED_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: trusted digest missing'; exit 1; }
test "$(sha256sum "$HOME/catalog-inspect/$INSPECT_BUNDLE_NAME" | cut -d ' ' -f 1)" = "$INSPECT_EXPECTED_SHA256" || { echo 'STOP: bundle differs from trusted local digest'; exit 1; }
printf '%s' "${INSPECT_HANDOFF_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: trusted handoff digest missing'; exit 1; }
for inspect_manifest in "$HOME/seed-abo/out/manifest.jsonl" \
  "$HOME/seed-fixtures/manifest.jsonl" "$HOME/seed-fixtures/manifest-fix.jsonl" \
  "$HOME/seed-fixtures/manifest-fix2.jsonl" \
  "$HOME/seed-sam3d/manifest.jsonl" "$HOME/seed-sam3d/manifest-fix.jsonl"; do
  test -f "$inspect_manifest" || { echo 'STOP: processed manifest missing'; exit 1; }
done
INSPECT_RUN=$(date -u +%Y%m%dT%H%M%SZ)
INSPECT_DESCRIPTORS="$HOME/catalog-inspect/descriptors-$INSPECT_RUN"
mkdir -m 700 "$INSPECT_DESCRIPTORS" || exit 1
DESCRIPTOR_CONTAINER="catalog-descriptors-$INSPECT_RUN"
# --mount type=bind fails on a missing source instead of creating a root-owned host path.
# Only what the converter reads is mounted: the six manifests, the control inputs and /data/abo
# (lstat of abo/mobile files only). Fixture and SAM asset trees are not needed in this step.
if timeout --signal=TERM --kill-after=30s 10m \
  docker run --rm --pull never --name "$DESCRIPTOR_CONTAINER" --network none --read-only --init \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 1g --memory-swap 1g --cpus 2 --pids-limit 64 --stop-timeout 10 \
    -u "$(id -u):$(id -g)" --workdir /app/worker \
    --env NODE_PATH=/app/worker/node_modules:/app/node_modules \
    --env VIPS_CONCURRENCY=1 --env UV_THREADPOOL_SIZE=2 \
    --mount "type=bind,src=$HOME/seed-abo/out,dst=/data/abo,readonly" \
    --mount "type=bind,src=$HOME/seed-abo/out/manifest.jsonl,dst=/data/control/manifests/abo/manifest.jsonl,readonly" \
    --mount "type=bind,src=$HOME/seed-fixtures/manifest.jsonl,dst=/data/control/manifests/fixtures/manifest.jsonl,readonly" \
    --mount "type=bind,src=$HOME/seed-fixtures/manifest-fix.jsonl,dst=/data/control/manifests/fixtures/manifest-fix.jsonl,readonly" \
    --mount "type=bind,src=$HOME/seed-fixtures/manifest-fix2.jsonl,dst=/data/control/manifests/fixtures/manifest-fix2.jsonl,readonly" \
    --mount "type=bind,src=$HOME/seed-sam3d/manifest.jsonl,dst=/data/control/manifests/sam3d/manifest.jsonl,readonly" \
    --mount "type=bind,src=$HOME/seed-sam3d/manifest-fix.jsonl,dst=/data/control/manifests/sam3d/manifest-fix.jsonl,readonly" \
    --mount "type=bind,src=$HOME/catalog-inspect/inputs,dst=/data/control/inputs,readonly" \
    --mount "type=bind,src=$HOME/catalog-inspect/$INSPECT_BUNDLE_NAME,dst=/opt/catalog-inspector.cjs,readonly" \
    --mount "type=bind,src=$INSPECT_DESCRIPTORS,dst=/work" \
    --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs descriptors \
      --root /data --manifests control/manifests \
      --mapped control/inputs/abo-mapped.json --sam control/inputs/sam3d-sources.json \
      --roles control/inputs/category-roles.json --nominal-evidence control/inputs/approved-nominal.json \
      --handoff control/inputs/CV2-03-assets-handoff.md --out-dir /work \
    > "$INSPECT_DESCRIPTORS/descriptors-$INSPECT_RUN.log" 2>&1; then
  printf 'descriptors: exit 0; review counts and exact exclusion names before inspection\n'
else
  descriptor_rc=$?
  docker stop "$DESCRIPTOR_CONTAINER" >/dev/null 2>&1 || true
  printf 'STOP: descriptors exit %s\n' "$descriptor_rc"
  exit 1
fi
for inspect_output in abo-descriptors.jsonl fixtures-descriptors.jsonl sam3d-descriptors.jsonl \
  fixture-sources.json fixture-fixes.json generator-params.json; do
  test -f "$INSPECT_DESCRIPTORS/$inspect_output" && test -s "$INSPECT_DESCRIPTORS/$inspect_output" || { echo 'STOP: descriptor output missing or empty'; exit 1; }
  test "$(stat -c %a "$INSPECT_DESCRIPTORS/$inspect_output")" = 600 || { echo 'STOP: descriptor output not 0600'; exit 1; }
  test "$(stat -c %s "$INSPECT_DESCRIPTORS/$inspect_output")" -le 33554432 || { echo 'STOP: descriptor output exceeds 32MiB input cap'; exit 1; }
done
INSPECT_LOGGED_HANDOFF=$(grep -Eo '"handoffSha256": ?"[0-9a-f]{64}"' "$INSPECT_DESCRIPTORS/descriptors-$INSPECT_RUN.log" | grep -Eo '[0-9a-f]{64}')
test "$INSPECT_LOGGED_HANDOFF" = "$INSPECT_HANDOFF_SHA256" || { echo 'STOP: converter handoff digest differs from trusted handoff'; exit 1; }
cat "$INSPECT_DESCRIPTORS/descriptors-$INSPECT_RUN.log"
printf 'Run timestamp: %s\n' "$INSPECT_RUN"
```

Stop here for owner/orchestrator review of converter counts and the exact generated fixture exclusion
names/reasons. `generatorDefaultRecords` / `generatorOuterSizeRecords` count fixtures whose basis uses
the declared `dims_m` on at least one axis; review them against the manifests. The block above already
compared the logged `handoffSha256` with the trusted handoff digest. Exit 0 means metadata conversion completed; it never means seed admission. In the same owner
tmux shell, with the reviewed variables retained, continue only after that review:

```sh
test -n "${TMUX:-}" && test -n "$INSPECT_RUN" || exit 1
mkdir -m 700 "$HOME/catalog-inspect/out-$INSPECT_RUN" || exit 1
run_catalog_inspect() {
  inspect_source=$1
  inspect_limit=$2
  inspect_container="catalog-inspect-$inspect_source-$INSPECT_RUN"
  if timeout --signal=TERM --kill-after=30s "$inspect_limit" \
    docker run --rm --pull never --name "$inspect_container" --network none --read-only --init \
      --cap-drop ALL --security-opt no-new-privileges \
      --memory 1g --memory-swap 1g --cpus 2 --pids-limit 64 --stop-timeout 10 \
      -u "$(id -u):$(id -g)" --workdir /app/worker \
      --env NODE_PATH=/app/worker/node_modules:/app/node_modules \
      --env VIPS_CONCURRENCY=1 --env UV_THREADPOOL_SIZE=2 \
      -v "$HOME/seed-abo/out:/data/abo:ro" \
      -v "$HOME/seed-fixtures/out:/data/fixtures/out:ro" \
      -v "$HOME/seed-fixtures/out-fix2:/data/fixtures/out-fix2:ro" \
      -v "$HOME/seed-sam3d/out:/data/sam3d/out:ro" \
      -v "$HOME/catalog-inspect/inputs:/data/control/inputs:ro" \
      -v "$HOME/catalog-inspect/descriptors-$INSPECT_RUN:/data/control/generated:ro" \
      -v "$HOME/catalog-inspect/$INSPECT_BUNDLE_NAME:/opt/catalog-inspector.cjs:ro" \
      -v "$HOME/catalog-inspect/out-$INSPECT_RUN:/work" \
      --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs inspect \
        --root /data --input "control/generated/$inspect_source-descriptors.jsonl" \
        --out "/work/facts-$inspect_source-$INSPECT_RUN.json" \
      > "$HOME/catalog-inspect/out-$INSPECT_RUN/inspect-$inspect_source-$INSPECT_RUN.log" 2>&1; then
    inspect_rc=0
  else
    inspect_rc=$?
  fi
  case "$inspect_rc" in
    0|2) printf '%s: inspect exit %s\n' "$inspect_source" "$inspect_rc" ;;
    *)
      # Only this named temporary container, never shared API/worker services.
      docker stop "$inspect_container" >/dev/null 2>&1 || true
      printf 'STOP: %s inspect exit %s\n' "$inspect_source" "$inspect_rc"
      return 1 ;;
  esac
}
run_catalog_inspect fixtures 2h && \
run_catalog_inspect sam3d 2h && \
run_catalog_inspect abo 24h
```

Exit 0 means files were measured, **not that products passed admission**. Exit 2 means captured file
or descriptor errors; keep the facts and review counts. Exit 1, timeout 124/137, OOM/container failure
or missing output is a stop, never a successful partial scan. Do not automatically resume or overwrite
facts. A new owner-reviewed run uses a new INSPECT_RUN. Per-file children retain 256MiB V8 old-space
and a 10s deadline, plus decoded GLB budgets and 40M image pixel cap; the container supplies a 1GiB
aggregate limit. The default 6MiB file read cap is deliberate: larger files are blocked, not silently
accepted by raising limits. FIFO/hardlink/symlink/format failures stay reported; do not rewrite assets.

After all three outputs exist, generate private checksums and a counts-only summary. Send only the
printed summary, exit codes, bundle SHA-256 and any stop code to Claude. Do not send descriptor bodies,
model/source names, raw paths, source URLs, logs or secrets.

```sh
cd "$HOME"
python3 -I - "$HOME/catalog-inspect/out-$INSPECT_RUN" "$INSPECT_RUN" <<'PY'
import hashlib, json, os, pathlib, sys
root, run = pathlib.Path(sys.argv[1]), sys.argv[2]
summary, checksums = {}, []
for source in ('fixtures', 'sam3d', 'abo'):
    path = root / f'facts-{source}-{run}.json'
    if path.stat().st_mode & 0o777 != 0o600:
        raise SystemExit('STOP: facts mode must be 0600')
    data = path.read_bytes()
    facts = json.loads(data)
    records = facts['records']
    summary[source] = {
        'records': len(records),
        'primaryMeasured': sum('primary' in r['facts'] for r in records),
        'mobileMeasured': sum('mobile' in r['facts'] for r in records),
        'imagesMeasured': sum(len(r['facts'].get('images', [])) for r in records),
        'descriptorErrors': len(facts.get('descriptorErrors', [])),
        'fileErrors': sum(len(r['facts'].get('errors', [])) for r in records),
    }
    checksums.append(hashlib.sha256(data).hexdigest() + '  ' + path.name)
for name, text in ((f'facts-{run}.sha256', '\n'.join(checksums)+'\n'),
                   (f'summary-{run}.json', json.dumps(summary, sort_keys=True)+'\n')):
    with (root / name).open('x') as out: out.write(text)
    os.chmod(root / name, 0o600)
print(json.dumps(summary, sort_keys=True))
PY
```

## 5. Local pane: retrieve and dry-run (no DB/storage)

Set INSPECT_RUN to the value printed/stored in the owner server pane; INSPECT_HOST is the owner alias
from step 3. Re-enter and validate both the owner host and the reviewed local bundle path in this
pane; do not rely on variables left in a different shell. Copy only these explicit facts/checksum/input
files, never an asset directory.

```sh
cd /Users/ulasctmac/projects/keyif-catalog-v2
umask 077
INSPECT_HOST='REPLACE_WITH_OWNERS_EXISTING_SSH_HOST_ALIAS'
INSPECT_BUNDLE='REPLACE_WITH_REVIEWED_LOCAL_SCRATCH_BUNDLE_PATH'
INSPECT_LOCAL_SHA256='REPLACE_WITH_LOCALLY_PRINTED_SHA256'
test -n "$INSPECT_HOST" && test "$INSPECT_HOST" != 'REPLACE_WITH_OWNERS_EXISTING_SSH_HOST_ALIAS' || { echo 'STOP: choose owner host'; exit 1; }
test -n "$INSPECT_BUNDLE" && test "$INSPECT_BUNDLE" != 'REPLACE_WITH_REVIEWED_LOCAL_SCRATCH_BUNDLE_PATH' && test -f "$INSPECT_BUNDLE" || { echo 'STOP: choose reviewed local bundle'; exit 1; }
printf '%s' "$INSPECT_LOCAL_SHA256" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: copy trusted local digest'; exit 1; }
test "$(shasum -a 256 "$INSPECT_BUNDLE" | cut -d ' ' -f 1)" = "$INSPECT_LOCAL_SHA256" || { echo 'STOP: local bundle digest mismatch'; exit 1; }
INSPECT_RUN='REPLACE_WITH_SERVER_RUN_TIMESTAMP'
test "$INSPECT_RUN" != 'REPLACE_WITH_SERVER_RUN_TIMESTAMP' || { echo 'STOP: choose server run'; exit 1; }
INSPECT_LOCAL=$(mktemp -d /tmp/cv2-05a-owner-dryrun-XXXXXX)
for inspect_source in abo fixtures sam3d; do
  scp "$INSPECT_HOST:catalog-inspect/out-$INSPECT_RUN/facts-$inspect_source-$INSPECT_RUN.json" "$INSPECT_LOCAL/"
done
scp "$INSPECT_HOST:catalog-inspect/out-$INSPECT_RUN/facts-$INSPECT_RUN.sha256" "$INSPECT_LOCAL/"
for inspect_input in fixture-sources.json fixture-fixes.json generator-params.json; do
  scp "$INSPECT_HOST:catalog-inspect/descriptors-$INSPECT_RUN/$inspect_input" "$INSPECT_LOCAL/"
done
scp "$INSPECT_HOST:catalog-inspect/inputs/approved-nominal.json" "$INSPECT_LOCAL/"
(cd "$INSPECT_LOCAL" && shasum -a 256 -c "facts-$INSPECT_RUN.sha256") || exit 1
cp docs/tasks/catalog/assets/abo-mapped.json "$INSPECT_LOCAL/"
cp docs/tasks/catalog/assets/abo-families.json "$INSPECT_LOCAL/"
cp docs/tasks/catalog/assets/seed-curated-abo.json "$INSPECT_LOCAL/"
cp docs/tasks/catalog/assets/sam3d-sources.json "$INSPECT_LOCAL/"
cp seed/catalog.json "$INSPECT_LOCAL/catalog.json"
cp packages/catalog-manifest/data/category-roles.json "$INSPECT_LOCAL/"
cp docs/tasks/catalog/CV2-03-assets-handoff.md "$INSPECT_LOCAL/"
chmod 600 "$INSPECT_LOCAL"/*
```

Merge facts without inventing metadata/identities. Reject incomplete descriptor scans; per-record
file errors remain intact for the admission gate. Keep the individual source files and their hashes.

```sh
python3 -I - "$INSPECT_LOCAL" "$INSPECT_RUN" <<'PY'
import json, os, pathlib, sys
root, run = pathlib.Path(sys.argv[1]), sys.argv[2]
records, artifacts, seen = [], [], set()
for source in ('abo', 'fixtures', 'sam3d'):
    data = json.loads((root / f'facts-{source}-{run}.json').read_text())
    if data.get('descriptorErrors'): raise SystemExit('STOP: descriptor errors need reviewed mapping')
    artifacts.append(data['inputArtifact'])
    for row in data['records']:
        identity = (row['source'], row['modelId'])
        if identity in seen: raise SystemExit('STOP: duplicate facts identity')
        seen.add(identity); records.append(row)
path = root / 'facts-merged.json'
with path.open('x') as out:
    json.dump({'schemaVersion':1,'inputArtifacts':artifacts,'records':records}, out, sort_keys=True)
    out.write('\n')
os.chmod(path, 0o600)
print(json.dumps({'mergedRecords':len(records)}))
PY
```

Use the same reviewed bundle locally, resolving libraries from this checkout (no install). A selection
revision must be reviewed; this bootstrap shows the code's current candidate selection, not an approval
to silently change it. If a separately reviewed selection exists, copy its exact bytes under
INSPECT_LOCAL/selection.json and skip emit-selection. It must reference the staged source/taxonomy bytes.

```sh
export NODE_PATH="$PWD/apps/worker/node_modules"
INSPECT_REVISION="owner-inspection-$INSPECT_RUN"
node "$INSPECT_BUNDLE" emit-selection \
  --root "$INSPECT_LOCAL" --mapped abo-mapped.json --families abo-families.json \
  --curated seed-curated-abo.json --sam sam3d-sources.json \
  --fixtures fixture-sources.json --fixture-fixes fixture-fixes.json \
  --categories catalog.json --roles category-roles.json \
  --handoff CV2-03-assets-handoff.md --revision "$INSPECT_REVISION" \
  --selection-out "$INSPECT_LOCAL/selection.json"
node "$INSPECT_BUNDLE" dry-run \
  --root "$INSPECT_LOCAL" --mapped abo-mapped.json --families abo-families.json \
  --curated seed-curated-abo.json --sam sam3d-sources.json \
  --fixtures fixture-sources.json --fixture-fixes fixture-fixes.json \
  --categories catalog.json --roles category-roles.json \
  --handoff CV2-03-assets-handoff.md --revision "$INSPECT_REVISION" \
  --facts facts-merged.json --nominal-evidence approved-nominal.json \
  --generator-evidence generator-params.json --selection selection.json \
  --manifest-out "$INSPECT_LOCAL/manifests.json" \
  --report-out "$INSPECT_LOCAL/report.json" --registry-out "$INSPECT_LOCAL/registry.json"
```

Dry-run exit 0 means the selected bundle passed its coded checks; exit 2 means selected blockers remain
(unselected quarantine is normal); exit 1 is an input/output error and must be corrected before using
any report. Every output is 0600 and refuses overwrite. No geometry is rescaled, no photo downloaded,
no seed/import/apply/Prisma/storage command is invoked. The gate's public-copy, taxonomy/selection,
nominal-scale, missing mobile/photo and default ABO mount blockers remain findings, not scan fixes.

Counts-only local summary for Claude (do not paste the full report/manifests):

```sh
node -e 'const fs=require("node:fs"); const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); console.log(JSON.stringify({total:r.totalRecords,admitted:r.admitted,blocked:r.blocked,selected:r.selectedCount,selectedBlockers:r.seedBlockers.length,quarantine:r.quarantine.length,seedAdmissible:r.seedAdmissible}));' "$INSPECT_LOCAL/report.json"
```

## Stop conditions and boundaries

- Stop on digest mismatch, missing/unreviewed descriptors, wrong image/Node/dependencies, unknown
  raw schema, insufficient space, duplicate identities, mismatched evidence or unexpected counts.
- No sudo, encrypted-container unlock, access to `~/renoda-veri`, `.env`, training videos/frames,
  DB/Redis/S3/R2, remote URLs, new paid endpoints, migrations, seeds, import/apply, deploy or services.
- Scp is the owner's explicit transport step only. Every inspection container has `--network none`
  and `--pull never`; never remove these flags or relax mounts/limits to force a pass.
- Never write outside `~/catalog-inspect` on the server. Asset trees are mounted `:ro`; root filesystem
  is read-only. Only the per-run output directory is writable inside the container; bundle and inputs
  are separate read-only mounts. Stop only the temporary container named by this run; do not touch shared services.
- Do not delete or overwrite earlier facts. Review counts and blocking codes with Claude before any
  follow-up asset remediation. No automated remediation is part of this runbook.

## Local validation

The distribution smoke test builds twice and verifies identical bundle digest/bytes, then runs the
bundle on a tiny existing parametric-box fixture and a sharp-generated image. It checks measurements,
hashes, 0600 facts, unchanged source bytes, overwrite refusal, explicit selection bootstrap and a
blocked synthetic dry-run. Children execute the same CJS file; no adjacent worker source/child file or
Zod/catalog package installation is needed. Only the explicitly external installed libraries resolve
via NODE_PATH. The transitive source guard includes the bundle entrypoint; the build also audits its
resolved input/output import graph. No server/Docker/SSH/network/real asset was tested here.

### Review-fix validation and committed rebuild

R1–R8 are applied to the instructions above. Per orchestrator clarification, clean means
`git status --porcelain --untracked-files=no` is empty; A's untracked inputs stay untouched.
The builder now accepts `--out-dir` (default remains unchanged), with a dedicated scratch-directory,
reproducibility, permissions and invalid-argument test. No inspector runtime/CLI flag change is needed.

The orchestrator committed the builder/test change before the final rebuild below. The earlier
`68bc4c3` / fixed `/tmp/cv2-05a-bundle` artifact is not the provenance for these revised instructions.
The final artifact was freshly built from the committed HEAD using section 3's tracked-clean checks
and a new private scratch directory. No server/network operation was performed. The descriptor-converter
stop gate was open at that historical build. Raw fields are now recorded; converter review and a new committed-tree rebuild remain required.

Pre-commit checks (2026-10-24, development tests only, not final artifact provenance): worker build
and typecheck PASS; scoped builder/test ESLint PASS; worker unit tests **80 passed / 8 files**,
including custom --out-dir, identical output across independent scratch directories, 0700/0600 modes,
invalid arguments, default-mode smoke and bundle inspect/dry-run. All 10 shell blocks pass `sh -n`;
both isolated Python heredocs parse. These owner commands were not executed. Logs:
`/tmp/cv2-05a-runbook-rfix-worker-build.log`, `/tmp/cv2-05a-runbook-rfix-worker-typecheck.log`,
`/tmp/cv2-05a-runbook-rfix-worker-tests.log`, `/tmp/cv2-05a-runbook-rfix-lint.log`.
No source asset, server, network, DB or commit operation; A's input hashes remain unchanged.
Those development checks preceded the orchestrator commit and are separate from the final build provenance.

### Historical committed build provenance (2026-10-24, predates descriptors)

- Commit: `11a793a1d7f7ee78dba592dcb11e343b0c85241b`.
- SHA-256: `0fee20b459348fc056baf92a60770e3b589f9709b8466c99e151d1b152aac905`.
- Bundle: `/tmp/cv2-05a-owner-build-zlJcku/bundle/catalog-inspector-0fee20b459348fc0.cjs`.
- Size: 820,259 bytes; bundle mode 0600, bundle directory mode 0700.
- Build summary: `/tmp/cv2-05a-owner-build-zlJcku/build.json`.
- Provenance: `/tmp/cv2-05a-owner-build-zlJcku/provenance.json` (0600).

`git status --porcelain --untracked-files=no` was empty before and after the build, and HEAD stayed
unchanged. The build used `--out-dir` inside a fresh `mktemp -d` directory. SHA-256 was independently
recomputed from the resulting bytes and matched both the build summary and adjacent `.sha256` file.
The digest matches the previous payload because the committed change adds a builder output-directory
option without changing bundled inspector source; the artifact above was nevertheless freshly rebuilt.
No tests beyond the recorded development checks were rerun in this final provenance step. No server,
network, DB, transfer or commit operation was performed; only this runbook was updated after the build.

### CV2-05a3 development status

The descriptor-converter update requires a new reviewed committed-tree bundle. The historical
2026-10-24 digest above does **not** contain the descriptors subcommand and must not be reused for
that step. Orchestrator Claude will rebuild and record new provenance after review/commit. Codex
performs only local synthetic development checks; no owner server commands are run here.

## 6. A-09 final manifest (CV2-05a5): parse, verify, descriptors, inspect, dry-run

Added by the CV2-05a5 review fixes (K11, RB1–RB4); not yet executed. It needs a **newly rebuilt** bundle from
the reviewed commit that contains `a09-parse`, `a09-descriptors` and `a09-dry-run` (built and recorded as in
§3: the trusted commit, `INSPECT_EXPECTED_SHA256` and the bundle name come from the local terminal; earlier
digests do not contain these modes). Every block below runs in **bash** inside the owner's
`catalog-inspect` tmux session (§4), never as root, with `--network none`, read-only `--mount …,readonly`
sources and one fresh `mkdir -m 700` output directory as the only writable mount. No DB, storage or network;
no resume or overwrite (a new run uses a new `A09_RUN`).

**Pins (reviewed literals, never computed at run time).** `A09_MANIFEST_SHA256` = digest of
`final-manifest-v1.jsonl` from A's `HASHES.txt`; `A09_COMPLETED_SHA256` = digest of `COMPLETED.json` that
the orchestrator reviewed. The CLI refuses a mismatch of either (`a09_manifest_pin_mismatch`,
`a09_completed_pin_mismatch`), any file in `final-v1/` that COMPLETED does not bind (`a09_unbound_file`) and
any record reference resolving into `final-v1/` (`a09_ref_in_final_dir`).

**Roots (RB3).** Each alias mounts exactly A's declared root, the narrowest directory A's relative paths are
defined against (A-09 mapping, run command), read-only at a fixed container path. The CLI rejects aliases
that overlap each other, B's reserved prefixes (`abo`, `fixtures`, `sam3d`, `control`, `a09-missing`) or the
final directory:

| A root | Host source (A's declared root) | Container | `--alias-*` |
|---|---|---|---|
| catalog | `$HOME/catalog-assets` | `/data/a09/catalog` | `a09/catalog` |
| abo | `$HOME/seed-abo` | `/data/a09/abo` | `a09/abo` |
| fixtures | `$HOME/seed-fixtures` | `/data/a09/fixtures` | `a09/fixtures` |
| sam | `$HOME/seed-sam3d` | `/data/a09/sam` | `a09/sam` |

### 6.0 Session variables and guard function (paste once per shell)

Every later block is a `( … )` subshell that starts with `a09_guard || exit 1`, so a STOP ends only that
subshell and never closes the tmux shell (R5–R7, C12 of CV2-05a7). Set these in the `catalog-inspect` shell
by hand (reviewed literals): `INSPECT_IMAGE` (the **resolved image ID** `sha256:<64 hex>`, not a tag),
`INSPECT_BUNDLE_NAME`, `INSPECT_EXPECTED_SHA256`, `A09_MANIFEST_SHA256`, `A09_COMPLETED_SHA256`; after 6.1
also `A09_RUN`. With the CV2-05a7 supplement (§7 of CV2-05a7) also `A09_SUPPLEMENT_MANIFEST_SHA256` and
`A09_SUPPLEMENT_COMPLETED_SHA256`; both supplement variables are required for the proposal pass P and the
authoritative pass S of CV2-05a7d (final-v1 alone no longer describes the 285 merged records). Order for P and
S (CV2-05a7d §2.3): variables and bundle, 6.1 (creates `A09_RUN`), then `mkdir -m 700
~/catalog-inspect/a09-inputs-$A09_RUN` with the owner scp of the inputs and `A09_INPUTS_LIST_SHA256`, then
6.2, 6.3, 6.4, 6.5.

```bash
a09_guard() {
  test -n "${TMUX:-}" && test "$(tmux display-message -p '#S')" = catalog-inspect || { echo 'STOP: run inside the catalog-inspect tmux session'; return 1; }
  test "$(id -u)" -ne 0 || { echo 'STOP: do not run as root'; return 1; }
  command -v timeout >/dev/null || { echo 'STOP: GNU timeout unavailable'; return 1; }
  cd "$HOME/catalog-inspect" || return 1
  umask 077
  set -o noclobber
  printf '%s' "${INSPECT_IMAGE:-}" | grep -Eq '^sha256:[0-9a-f]{64}$' || { echo 'STOP: INSPECT_IMAGE must be a sha256: image ID'; return 1; }
  test "$(docker image inspect -f '{{.Id}}' "$INSPECT_IMAGE" 2>/dev/null)" = "$INSPECT_IMAGE" || { echo 'STOP: INSPECT_IMAGE does not resolve to itself'; return 1; }
  test -n "${INSPECT_BUNDLE_NAME:-}" || { echo 'STOP: INSPECT_BUNDLE_NAME missing'; return 1; }
  printf '%s' "${INSPECT_EXPECTED_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: INSPECT_EXPECTED_SHA256'; return 1; }
  test "$(sha256sum "$INSPECT_BUNDLE_NAME" | cut -d ' ' -f 1)" = "$INSPECT_EXPECTED_SHA256" || { echo 'STOP: bundle differs from trusted local digest'; return 1; }
  printf '%s' "${A09_MANIFEST_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: A09_MANIFEST_SHA256'; return 1; }
  printf '%s' "${A09_COMPLETED_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: A09_COMPLETED_SHA256'; return 1; }
  A09_FINAL_HOST="$HOME/catalog-assets/a09-20261026/final-v1"
  test -d "$A09_FINAL_HOST" && test -f "$A09_FINAL_HOST/COMPLETED.json" || { echo 'STOP: final-v1 or its COMPLETED marker missing'; return 1; }
  A09_SUPP=()
  A09_SUPP_HOST="$HOME/catalog-assets/cv2-05a7-20261026"
  if test -n "${A09_SUPPLEMENT_MANIFEST_SHA256:-}"; then
    printf '%s' "$A09_SUPPLEMENT_MANIFEST_SHA256" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: A09_SUPPLEMENT_MANIFEST_SHA256'; return 1; }
    printf '%s' "${A09_SUPPLEMENT_COMPLETED_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: A09_SUPPLEMENT_COMPLETED_SHA256'; return 1; }
    test -f "$A09_SUPP_HOST/supplement-v1/COMPLETED.json" && test -f "$A09_SUPP_HOST/control-v1/cv2-05a7-base-expectations.json" || { echo 'STOP: supplement or expectations missing'; return 1; }
    A09_SUPP=(--supplement a09/catalog/cv2-05a7-20261026/supplement-v1
      --supplement-manifest-sha256 "$A09_SUPPLEMENT_MANIFEST_SHA256"
      --supplement-completed-sha256 "$A09_SUPPLEMENT_COMPLETED_SHA256"
      --supplement-expectations a09/catalog/cv2-05a7-20261026/control-v1/cv2-05a7-base-expectations.json)
  fi
  A09_OUT=""
  if test -n "${A09_RUN:-}"; then A09_OUT="$HOME/catalog-inspect/a09-$A09_RUN"; fi
  A09_DOCKER=(docker run --rm --pull never --network none --read-only --init --cap-drop ALL
    --security-opt no-new-privileges --memory 1g --memory-swap 1g --cpus 2 --pids-limit 64 --stop-timeout 10
    -u "$(id -u):$(id -g)" --workdir /app/worker
    --env NODE_PATH=/app/worker/node_modules:/app/node_modules --env VIPS_CONCURRENCY=1 --env UV_THREADPOOL_SIZE=2
    --mount "type=bind,src=$HOME/catalog-inspect/$INSPECT_BUNDLE_NAME,dst=/opt/catalog-inspector.cjs,readonly")
  A09_ROOT_MOUNTS=(--mount "type=bind,src=$HOME/catalog-assets,dst=/data/a09/catalog,readonly"
    --mount "type=bind,src=$HOME/seed-abo,dst=/data/a09/abo,readonly"
    --mount "type=bind,src=$HOME/seed-fixtures,dst=/data/a09/fixtures,readonly"
    --mount "type=bind,src=$HOME/seed-sam3d,dst=/data/a09/sam,readonly")
  A09_ALIASES=(--alias-catalog a09/catalog --alias-abo a09/abo --alias-fixtures a09/fixtures --alias-sam a09/sam)
  A09_PINS=(--manifest-sha256 "$A09_MANIFEST_SHA256" --completed-sha256 "$A09_COMPLETED_SHA256")
}
```

### 6.1 Read-only parse of the real final-v1 (K9; run first, before anything else)

Mounts **only** `final-v1` (and, with a supplement, `supplement-v1` plus the committed expectations file),
read-only, and writes nothing but its log; it stops after `parseA09Final` (per bundle, then the CV2-05a7
merge) and prints counts (records, sources, statuses, flag/reason code counts, pins, distinct references,
supplement summary) or one error code. Send the printed line (or the code) to the orchestrator and stop until
it is reviewed. Then set `A09_RUN` in the shell to the printed value.

```bash
( a09_guard || exit 1
  A09_RUN=$(date -u +%Y%m%dT%H%M%SZ); A09_OUT="$HOME/catalog-inspect/a09-$A09_RUN"
  mkdir -m 700 "$A09_OUT" || exit 1
  A09_PARSE_MOUNTS=(--mount "type=bind,src=$A09_FINAL_HOST,dst=/data/final,readonly")
  A09_PARSE_SUPP=()
  if test "${#A09_SUPP[@]}" -gt 0; then
    A09_PARSE_MOUNTS+=(--mount "type=bind,src=$A09_SUPP_HOST/supplement-v1,dst=/data/supplement,readonly"
      --mount "type=bind,src=$A09_SUPP_HOST/control-v1/cv2-05a7-base-expectations.json,dst=/data/expectations.json,readonly")
    A09_PARSE_SUPP=(--supplement supplement --supplement-manifest-sha256 "$A09_SUPPLEMENT_MANIFEST_SHA256"
      --supplement-completed-sha256 "$A09_SUPPLEMENT_COMPLETED_SHA256" --supplement-expectations expectations.json)
  fi
  timeout --signal=TERM --kill-after=30s 10m "${A09_DOCKER[@]}" --name "catalog-a09-parse-$A09_RUN" \
    "${A09_PARSE_MOUNTS[@]}" --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs a09-parse \
      --root /data --final final "${A09_PINS[@]}" "${A09_PARSE_SUPP[@]}" \
    > "$A09_OUT/a09-parse.log" 2>&1
  printf 'a09-parse exit %s (0 = parsed; 1 = structural error code below)\n' "$?"
  cat "$A09_OUT/a09-parse.log"
  printf 'Next: run  A09_RUN=%s  in this shell\n' "$A09_RUN" )
```

### 6.2 Pre-checks on exactly the mounted sources (S9, RB3)

Pass means every `find` exited 0 and printed nothing on stdout **and** stderr (a permission error counts). The
block captures each result and its exit code, so a failed or killed `find` is a hit, never silence, and the closing
line proves the block ran. Any `HIT` line is a stop to report (names only, no rename or delete; the owner decides).
The first list covers the four mounted roots (symlinks and multiply linked files; the inspector also refuses both
on read). The second confirms no credentials sit under them (the fal key lives only in
`~/.config/renoda/fal.env`, which is never mounted); it prints names only, never contents. This is the same
logic as step P's `run-P.sh`.

```bash
( a09_guard || exit 1
  bad=0
  for src in "$HOME/catalog-assets" "$HOME/seed-abo" "$HOME/seed-fixtures" "$HOME/seed-sam3d"; do
    hits=$(find "$src" -xdev \( -type l -o \( -type f -links +1 \) \) -print 2>&1); frc=$?
    if test "$frc" -ne 0 || test -n "$hits"; then bad=1; printf 'HIT(link/multilink) %s find-exit=%s:\n' "$src" "$frc"; printf '%s\n' "$hits" | head -20; fi
  done
  for src in "$HOME/catalog-assets" "$HOME/seed-abo" "$HOME/seed-fixtures" "$HOME/seed-sam3d"; do
    hits=$(find "$src" -xdev \( -name '*.env' -o -name '.env*' -o -name 'fal*' -o -name '*.pem' -o -name '*.key' \
      -o -name 'id_*' -o -name '.netrc' -o -name 'credentials*' -o -name '.ssh' \) -print 2>&1); frc=$?
    if test "$frc" -ne 0 || test -n "$hits"; then bad=1; printf 'HIT(credential-like names) %s find-exit=%s:\n' "$src" "$frc"; printf '%s\n' "$hits" | head -20; fi
  done
  if test "$bad" -eq 0; then echo '6.2 clean: no output on stdout or stderr, every find exited 0'; fi
  exit "$bad" )
```

### 6.3 Verify + descriptors

Exit 0 = every reference re-hashed equal; exit 2 = some references failed (listed by code in
`a09-verification.json`); any other exit is a stop.

```bash
( a09_guard || exit 1
  test -n "${A09_RUN:-}" && test -d "${A09_OUT:-}" || { echo 'STOP: A09_RUN/A09_OUT from 6.1'; exit 1; }
  mkdir -m 700 "$A09_OUT/descriptors" || exit 1
  timeout --signal=TERM --kill-after=30s 2h "${A09_DOCKER[@]}" --name "catalog-a09-desc-$A09_RUN" \
    "${A09_ROOT_MOUNTS[@]}" --mount "type=bind,src=$A09_OUT/descriptors,dst=/work" \
    --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs a09-descriptors \
      --root /data --final a09/catalog/a09-20261026/final-v1 "${A09_PINS[@]}" "${A09_SUPP[@]}" \
      "${A09_ALIASES[@]}" --out-dir /work \
    > "$A09_OUT/a09-descriptors.log" 2>&1
  printf 'a09-descriptors exit %s\n' "$?"
  cat "$A09_OUT/a09-descriptors.log" )
```

### 6.4 Inspect

```bash
( a09_guard || exit 1
  test -n "${A09_RUN:-}" && test -d "${A09_OUT:-}" || { echo 'STOP: A09_RUN/A09_OUT from 6.1'; exit 1; }
  mkdir -m 700 "$A09_OUT/facts" || exit 1
  run_a09_inspect() {
    a09_source=$1
    a09_limit=$2
    if timeout --signal=TERM --kill-after=30s "$a09_limit" "${A09_DOCKER[@]}" \
      --name "catalog-a09-inspect-$a09_source-$A09_RUN" "${A09_ROOT_MOUNTS[@]}" \
      --mount "type=bind,src=$A09_OUT/descriptors,dst=/data/control/generated,readonly" \
      --mount "type=bind,src=$A09_OUT/facts,dst=/work" \
      --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs inspect \
        --root /data --input "control/generated/a09-$a09_source-descriptors.jsonl" \
        --out "/work/facts-a09-$a09_source.json" \
      > "$A09_OUT/inspect-$a09_source.log" 2>&1; then a09_rc=0; else a09_rc=$?; fi
    case "$a09_rc" in
      0|2) printf '%s: inspect exit %s\n' "$a09_source" "$a09_rc" ;;
      *) docker stop "catalog-a09-inspect-$a09_source-$A09_RUN" >/dev/null 2>&1 || true
         printf 'STOP: %s inspect exit %s\n' "$a09_source" "$a09_rc"; return 1 ;;
    esac
  }
  run_a09_inspect fixtures 2h && run_a09_inspect sam3d 2h && run_a09_inspect abo 24h )
```

### 6.5 Dry-run (full hardened command, RB2)

Local pane (as in §3): stage B's inputs in a fresh scratch directory, print one digest list, owner scp to
`$HOME/catalog-inspect/a09-inputs-$A09_RUN/` (created on the server with `mkdir -m 700` first) and copy the
printed list digest by hand. Since CV2-05a7d the dry-run accepts only the pinned revision-3 selection and needs
every reviewed input; nothing is optional. Files: `abo-mapped.json`, `abo-families.json`, `sam3d-sources.json`
(`docs/tasks/catalog/assets/`), the **current** `category-roles.json` (`packages/catalog-manifest/data/`),
`catalog.json` (`seed/catalog.json`), `selection.json` (= `packages/catalog-manifest/data/selection-r3.json`),
the revision-2 base as `selection-r2.json` (`data/selection-r2.json`), `category-overrides-r3.json`
(`data/`) and `CV2-05a6-sam-equivalents.json` (`docs/tasks/catalog/`), plus every file the selection cites in
its `sourceArtifacts`, staged under `cited/<recorded path>` (K4). The cited files must be the **cited-version
bytes**, not the current ones: `category-roles.json`, `fixture-sources.json` and `fixture-fixes.json` come from
`packages/catalog-manifest/data/selection-r2-sources/`, `catalog.json` from `seed/catalog.json`, and the four
asset files from `docs/tasks/catalog/assets/`; the current role table appears only as
`control/inputs/category-roles.json` (`inputPins.categoryRolesMatchesA` is then expected to be `false`).
The 2026-10-27 owner widening (`yatak-basligi` wall+floor; `ayakkabilik-portmanto` floor+wall)
changes only that current role input. Restage it and regenerate `inputs.sha256` for a new S run;
A09_REVIEWED_PINS, A's historical role pin and frozen selection/citation files stay unchanged.
The report's `categoryRolesMatchesA == false` remains informational, not a stop.
`inputs.sha256` (`sha256sum` format, relative names) must list **exactly** the files present, `cited/…`
included. Set `A09_INPUTS_LIST_SHA256`, `SELECTION_SHA256`, `OVERRIDES_SHA256` and `EQUIVALENTS_SHA256` in the
shell first; each must equal the pin compiled into the bundle (`A09_REVIEWED_PINS`), which the dry-run checks
before reading any of the review inputs.

```bash
( a09_guard || exit 1
  test -n "${A09_RUN:-}" && test -d "${A09_OUT:-}" || { echo 'STOP: A09_RUN/A09_OUT from 6.1'; exit 1; }
  A09_INPUTS="$HOME/catalog-inspect/a09-inputs-$A09_RUN"
  test -d "$A09_INPUTS" && test ! -L "$A09_INPUTS" || { echo 'STOP: inputs directory'; exit 1; }
  test -z "$(find "$A09_INPUTS" -type l -print -quit)" || { echo 'STOP: symlink under inputs'; exit 1; }
  printf '%s' "${A09_INPUTS_LIST_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: A09_INPUTS_LIST_SHA256'; exit 1; }
  test "$(sha256sum "$A09_INPUTS/inputs.sha256" | cut -d ' ' -f 1)" = "$A09_INPUTS_LIST_SHA256" || { echo 'STOP: inputs list differs'; exit 1; }
  A09_LISTED=$(sed -E 's/^[0-9a-f]{64} [ *]//' "$A09_INPUTS/inputs.sha256" | LC_ALL=C sort)
  A09_PRESENT=$(cd "$A09_INPUTS" && find . -type f ! -name inputs.sha256 -printf '%P\n' | LC_ALL=C sort)
  test "$A09_LISTED" = "$A09_PRESENT" || { echo 'STOP: inputs.sha256 does not list exactly the files present'; exit 1; }
  (cd "$A09_INPUTS" && sha256sum --strict -c inputs.sha256) || { echo 'STOP: input differs from trusted digest'; exit 1; }
  printf '%s' "${SELECTION_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: SELECTION_SHA256'; exit 1; }
  test "$(sha256sum "$A09_INPUTS/selection.json" | cut -d ' ' -f 1)" = "$SELECTION_SHA256" || { echo 'STOP: selection.json differs from SELECTION_SHA256'; exit 1; }
  for a09_required in selection-r2.json category-overrides-r3.json CV2-05a6-sam-equivalents.json category-roles.json catalog.json; do
    test -f "$A09_INPUTS/$a09_required" || { echo "STOP: $a09_required missing from the inputs directory"; exit 1; }
  done
  printf '%s' "${OVERRIDES_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: OVERRIDES_SHA256'; exit 1; }
  test "$(sha256sum "$A09_INPUTS/category-overrides-r3.json" | cut -d ' ' -f 1)" = "$OVERRIDES_SHA256" || { echo 'STOP: category-overrides-r3.json differs from OVERRIDES_SHA256'; exit 1; }
  printf '%s' "${EQUIVALENTS_SHA256:-}" | grep -Eq '^[0-9a-f]{64}$' || { echo 'STOP: EQUIVALENTS_SHA256'; exit 1; }
  test "$(sha256sum "$A09_INPUTS/CV2-05a6-sam-equivalents.json" | cut -d ' ' -f 1)" = "$EQUIVALENTS_SHA256" || { echo 'STOP: CV2-05a6-sam-equivalents.json differs from EQUIVALENTS_SHA256'; exit 1; }
  # K4: each file the selection cites is mounted read-only at exactly its recorded relative path.
  A09_CITED_MOUNTS=()
  while IFS= read -r cited; do
    printf '%s' "$cited" | grep -Eq '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$' || { echo 'STOP: cited path'; exit 1; }
    case "/$cited/" in */../*|*/./*|/a09/*|/control/*|/final/*|/work/*) echo 'STOP: cited path'; exit 1 ;; esac
    test -f "$A09_INPUTS/cited/$cited" && test ! -L "$A09_INPUTS/cited/$cited" || { echo 'STOP: cited file missing or a symlink'; exit 1; }
    A09_CITED_MOUNTS+=(--mount "type=bind,src=$A09_INPUTS/cited/$cited,dst=/data/$cited,readonly")
  done < <(python3 -I -B -c 'import json,sys; [print(a["path"]) for a in json.load(open(sys.argv[1]))["sourceArtifacts"]]' "$A09_INPUTS/selection.json")
  mkdir -m 700 "$A09_OUT/dry-run" || exit 1
  timeout --signal=TERM --kill-after=30s 2h "${A09_DOCKER[@]}" --name "catalog-a09-dryrun-$A09_RUN" \
    "${A09_ROOT_MOUNTS[@]}" "${A09_CITED_MOUNTS[@]}" \
    --mount "type=bind,src=$A09_INPUTS,dst=/data/control/inputs,readonly" \
    --mount "type=bind,src=$A09_OUT/facts,dst=/data/control/facts,readonly" \
    --mount "type=bind,src=$A09_OUT/dry-run,dst=/work" \
    --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs a09-dry-run \
      --root /data --final a09/catalog/a09-20261026/final-v1 "${A09_PINS[@]}" "${A09_SUPP[@]}" "${A09_ALIASES[@]}" \
      --mapped control/inputs/abo-mapped.json --families control/inputs/abo-families.json \
      --sam control/inputs/sam3d-sources.json --roles control/inputs/category-roles.json \
      --categories control/inputs/catalog.json \
      --selection control/inputs/selection.json --selection-sha256 "$SELECTION_SHA256" \
      --base-selection control/inputs/selection-r2.json \
      --category-overrides control/inputs/category-overrides-r3.json --category-overrides-sha256 "$OVERRIDES_SHA256" \
      --equivalents control/inputs/CV2-05a6-sam-equivalents.json --equivalents-sha256 "$EQUIVALENTS_SHA256" \
      --facts-abo control/facts/facts-a09-abo.json --facts-fixtures control/facts/facts-a09-fixtures.json \
      --facts-sam control/facts/facts-a09-sam3d.json --revision "a09-$A09_RUN" \
      --manifest-out /work/manifests.json --report-out /work/report.json --registry-out /work/registry.json \
    > "$A09_OUT/a09-dry-run.log" 2>&1
  printf 'a09-dry-run exit %s (0 = admissible, 2 = not admissible, other = stop)\n' "$?"
  cat "$A09_OUT/a09-dry-run.log" )
```

The dry-run also stops on: B's `abo-mapped`/`abo-families`/`sam3d-sources` differing from A's pinned copies
(`a09_input_pin_mismatch`), facts not produced from the descriptors B regenerates (`facts_descriptor_mismatch`),
an unpinned or changed selection, override list or equivalents file (`selection_pin_mismatch`,
`selection_artifact_mismatch`, `category_overrides_pin_mismatch`, `sam_equivalents_pin_mismatch`), and with a
supplement on its pins, the expectations pin, a base-expectation mismatch or an id-set change
(`cv2_05a7_expectations_pin_mismatch`, `cv2_05a7_base_expectation_mismatch`, `cv2_05a7_supplement_ids_invalid`).
Send back only the printed summary line, exit codes and stop codes, as in §4; the report stays on the server
until reviewed.
