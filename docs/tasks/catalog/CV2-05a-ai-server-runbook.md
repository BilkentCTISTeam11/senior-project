# CV2-05a — owner-run offline ai-server inspection

Orchestrator: Claude. Owner execution only, through Ulaş's own SSH pane. Codex builds/tests locally;
it never connects to the server. This is inspection and a local admission report, not import/apply.
No source assets are modified. No checkout of this branch is needed on the server.

**Committed build provenance is recorded at the end of this runbook.** The descriptor-converter
stop gate remains open: do not scan until the server schema sample and reviewed converter/descriptors
are available. A's untracked inputs are preserved; a clean tree means no tracked changes.

## 1. Required inputs and stop gate

The CLI accepts **normalized inspection descriptor JSONL**, not the server's raw manifest.jsonl.
Its server schema has not been inspected in this task. Do not rename the raw manifest and pass it to
inspect, infer success from A's source lists, or invent a converter for unknown fields.

Before the bulk scan, the owner/orchestrator must prepare/review these files under
`~/catalog-inspect/inputs/`, based on the actual processed manifests and their verified fields:

- `abo-descriptors.jsonl`, `fixtures-descriptors.jsonl`, `sam3d-descriptors.jsonl`.
- `fixture-sources.json`, `fixture-fixes.json`: normalized fixture source/fix arrays accepted by the
  adapters (`name`, `category`, optional `mount`, plus actual metadata). Apply the manifest-fix override
  by name once, matching the same normalized fixture identity used in the descriptors. No invented IDs.
- `approved-nominal.json`, `generator-params.json`: dedicated evidence inputs (below), with values
  approved by the owner/from the actual generator parameters. Keep the exact evidence bytes used when
  assigning their SHA-256 references in descriptor metadata.

**Stop before scanning if these descriptors are unavailable or their raw-field mappings are unknown.**
This runbook provides the executable scan/transfer/report commands, not an unverified server-manifest
adapter. Owner decisions in CV2-05a2 are a separate implementation; do not assume a planned selection,
taxonomy, or nominal-dimension change is already shipped. Use the reviewed checkout and input revision.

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
image counts. If no mobile role exists, retain an explicitly missing role path (for example
`sam3d/missing-mobile/<exact-id>.glb`) so the record blocks; do not claim that file exists.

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
for inspect_dir in "$HOME/seed-abo/out" "$HOME/seed-fixtures/out" "$HOME/seed-sam3d/out"; do
  test -d "$inspect_dir" || { echo 'STOP: asset directory missing'; exit 1; }
  test -r "$inspect_dir/manifest.jsonl" || { echo 'STOP: processed manifest missing'; exit 1; }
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
```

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
for inspect_source in abo fixtures sam3d; do
  test -r "inputs/$inspect_source-descriptors.jsonl" || { echo 'STOP: descriptors missing'; exit 1; }
  test "$(stat -c %s "inputs/$inspect_source-descriptors.jsonl")" -le 33554432 || { echo 'STOP: descriptor exceeds 32MiB input cap'; exit 1; }
done
for inspect_input in fixture-sources.json fixture-fixes.json approved-nominal.json generator-params.json; do
  test -r "inputs/$inspect_input" || { echo 'STOP: normalized source/evidence input missing'; exit 1; }
done
```

Only the inputs directory is exposed under `/data/control/inputs:ro`; only the verified bundle file
is mounted at `/opt/catalog-inspector.cjs:ro`. A fresh private `out-$INSPECT_RUN` directory is mounted
at `/work` as the **only writable mount**. Never mount all of `~/catalog-inspect` read-write: container
code must not be able to change the bundle, descriptors or unrelated host-side files.
No Docker socket, env file, port publishing, training path or repository is mounted.

Run the long scan inside the owner's tmux session (start `tmux new-session -s catalog-inspect` in that
owner SSH pane if needed, then restore the reviewed variables/pre-checks in that session). Do not
restart an existing shared session/service. The command block below refuses execution outside tmux.

```sh
test -n "${TMUX:-}" || { echo 'STOP: run inside owner tmux'; exit 1; }
test "$(id -u)" -ne 0 || { echo 'STOP: do not run as root'; exit 1; }
INSPECT_RUN=$(date -u +%Y%m%dT%H%M%SZ)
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
      -v "$HOME/seed-fixtures/out:/data/fixtures:ro" \
      -v "$HOME/seed-sam3d/out:/data/sam3d:ro" \
      -v "$HOME/catalog-inspect/inputs:/data/control/inputs:ro" \
      -v "$HOME/catalog-inspect/$INSPECT_BUNDLE_NAME:/opt/catalog-inspector.cjs:ro" \
      -v "$HOME/catalog-inspect/out-$INSPECT_RUN:/work" \
      --entrypoint node "$INSPECT_IMAGE" /opt/catalog-inspector.cjs inspect \
        --root /data --input "control/inputs/$inspect_source-descriptors.jsonl" \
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
for inspect_input in fixture-sources.json fixture-fixes.json approved-nominal.json generator-params.json; do
  scp "$INSPECT_HOST:catalog-inspect/inputs/$inspect_input" "$INSPECT_LOCAL/"
done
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
stop gate remains open until a server schema sample is available and the converter is reviewed.

Pre-commit checks (2026-10-24, development tests only, not final artifact provenance): worker build
and typecheck PASS; scoped builder/test ESLint PASS; worker unit tests **80 passed / 8 files**,
including custom --out-dir, identical output across independent scratch directories, 0700/0600 modes,
invalid arguments, default-mode smoke and bundle inspect/dry-run. All 10 shell blocks pass `sh -n`;
both isolated Python heredocs parse. These owner commands were not executed. Logs:
`/tmp/cv2-05a-runbook-rfix-worker-build.log`, `/tmp/cv2-05a-runbook-rfix-worker-typecheck.log`,
`/tmp/cv2-05a-runbook-rfix-worker-tests.log`, `/tmp/cv2-05a-runbook-rfix-lint.log`.
No source asset, server, network, DB or commit operation; A's input hashes remain unchanged.
Those development checks preceded the orchestrator commit and are separate from the final build provenance.


### Final committed build provenance (2026-10-24)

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
