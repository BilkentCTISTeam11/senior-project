# A-01 offline catalogue tools

Node ESM (built-in modules), Python 3 stdlib. No installation. Only a fresh
output directory is allowed. No application/DB/R2 writes. Outputs are preparation
receipts, never implicit acceptance. Local integration uses a synthetic box and
local compiled worker; it does **not** prove pinned-server behaviour.

## Input v1 JSONL

One candidate per line. `schema_version: 1`, safe unique `source_id`, and either
absolute `source_path` or `abo_relative_path` (`3dmodels/original/...glb` only).
All candidate metadata is retained verbatim. Missing acceptance fields are reported
by manifest assembly, independently of numeric preparation:

- `name`, `source_kind` (`abo`, `fixture`, `sam`), `family_id`, `variant_id`,
  `category_slug`, `input_sha256`, `source_path` (actual staged file for assembly).
- Named metre objects `declared_dimensions`, `target_dimensions` (SAM),
  `source_dimensions`; preserve `nominal_variant`, `functional_opening_dimensions`
  and their evidence separately. Historical arrays must be converted explicitly:
  `[width,depth,height]`; glTF axes X/Y/Z are width/height/depth.
- `mount`, `front`, `origin`, `unit_evidence`, `licence`, `author`,
  `source_url`, `licence_url`. Unresolved contracts stay rejected.
- `photos`: at least two objects with `source_id`, `path`, `sha256`, `width`,
  `height`, `author`, `licence`, `source_url`, `licence_url`. Both dimensions >=800.
  Root must supply real measured image dimensions and same-product evidence;
  this tool checks file hashes but does not decode image dimensions or adjudicate
  licences. Root must supply source/studio/room roles as appropriate.

Never put signed URLs, credentials or environment files in inputs. Only public
provenance URLs are allowed by the input contract. ABO fetching is streamed,
128 MiB / 90 seconds / three attempts, with same-origin relative redirects only.
Source mounts must be read-only. All source roots must be disjoint from output.

## Preparation / four-item pilot (root executes after review)

Prepare exactly four explicit rows: ABO byte failure, ABO mobile-only failure,
ABO primary-topology failure, SAM `toaster-oven`. The reference metadata does not
supply full provenance or paths; root constructs these rows, without guessing.
Copy runtime receipt to the read-only task mount. On the server use:

```sh
docker run --rm --cpus=4 --memory=4g --pids-limit=128 --network=none \
  --read-only --tmpfs /tmp:rw,size=256m --entrypoint node \
  --mount type=bind,src="$A01_TOOLS",dst=/task,readonly \
  --mount type=bind,src="$A01_INPUT",dst=/input,readonly \
  --mount type=bind,src="$A01_OUTPUT",dst=/output \
  sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac \
  /task/prepare.mjs --input /input/pilot.jsonl --output /output/pilot-01 \
  --worker-module /app/worker/dist/glb.js \
  --expected-worker-sha256 0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9 \
  --runtime-receipt /input/runtime.json --concurrency 2 --mode repair
```

All local paths inside JSONL must use `/input/...`. Host output mount is an empty,
dedicated directory; child run directory must not exist. No private root mount,
restart policy, credentials or env forwarding. This command uses pre-staged local
GLBs; public download mode requires root to authorize network separately.

`--mode inspect` preserves source bytes and emits a validated primary copy; mobile
is null. `--previous FILE --failures-only true` retries failures in a new run,
reusing only terminal successes with matching mode/recipe/runtime/tool/input/output
hashes and complete nullable-mobile contract. Interrupted/partial runs cannot be
reused as complete receipts. Inputs omitted from the new explicit manifest are
not carried forward. An orphan child directory never counts as a success.

## Receipt v1 and assembly

`results.jsonl` and per-id `receipt.json` are immutable exclusive publications;
`runtime.json` records pin and exports. Identity hashes source id, input SHA,
recipe version, inspect/repair mode, tool SHA, worker SHA and image id. Parent alone publishes receipts.
Scene/default-scene presence and missing NORMAL counts are measured directly
from each decoded Document, independent of optional inspector report fields.
Mandatory numeric report fields are structurally validated before use; malformed
reports fail closed. `source_stats` records the original scene/normal evidence
before an inspection-only scene can be added for baseline bounds; primary/mobile
stats describe their separately decoded serialized outputs.

Outputs include mode, metadata, terminal status, primary actual bytes/hash/stats/path,
nullable mobile, recipe, warnings. Children have 768 MiB heap / 180s wall limit;
concurrency <=4. Numeric passing receipts always have `import_ready:false`.
Topology quarantine, decode failure, timeout, OOM-or-kill and download failure
remain explicit. Output validation re-reads serialized GLB and scans all positions.

```sh
python3 tools/catalog-assets/manifest.py \
  --candidates candidates.jsonl --corrections corrections.jsonl \
  --receipts ordered-results.jsonl --visual visual.jsonl \
  --selection selection.jsonl --output manifest-run-01
```

Candidates use the contract above. Corrections replace existing name/id pairs;
root supplies exactly the four reviewed corrections and final-file hashes.
Receipts are chronological observations; latest terminal failure invalidates old
success. Visual rows: `source_id`, `decision:"pass"`, `primary_sha256`, `reviewer`,
optional explicit `clears_prior_hold:true`. Selection rows: `source_id`,
`category_slug`; no automatic substitution. Outputs: accepted, rejected,
prepared_unverified, curated JSONL and report with selected failures, coverage,
category gaps, shortfall. A selection category must match the accepted candidate's
category. A mismatch excludes that id from curated and records
`SELECTED_CATEGORY_MISMATCH` with requested/actual categories, even when another
curated asset already covers the requested category. The full accepted catalogue
is retained. Legacy/failed numeric rows cannot become import-ready.
Root must inspect provenance/image evidence and final renders before approval.

## Manifest completion contract (required for consumers)

All five deliverables are strictly serialized with non-finite numbers rejected
before output creation. The output directory is exclusive. Only after every file
is written and flushed does an atomic exclusive `COMPLETE.json` publication commit
the bundle. This version-1 marker lists SHA-256 and byte length for
`accepted.jsonl`, `rejected.jsonl`, `prepared_unverified.jsonl`, `curated.jsonl`,
and `report.json`. An interrupted directory is not a bundle and cannot be retried
in place; use a fresh directory.

Before reading or handing off any manifests, consumers **must** verify completion:

```sh
python3 tools/catalog-assets/manifest.py --verify-bundle manifest-run-01
```

Nonzero exit means no handoff/import. For a Python consumer, use
`manifest.verify_bundle(path)` and consume its returned verified in-memory snapshot;
it refuses missing completion/deliverables, wrong hashes/sizes, symlink files,
invalid marker file sets and non-finite JSON. The marker provides integrity and
completion, not authentication against a party rewriting both data and marker.
Standalone JSONL files from partial directories are never accepted handoff inputs.

Child settlement is once-only for startup failure, IPC send failure, timeout,
exit and close. Timers are cleared on settlement; only live children are killed.
A message without successful process completion does not count as a success.
An inspect receipt cannot be reused as a repair receipt; legacy receipts missing
mode are reprocessed.

## Local checks

```sh
node --test tools/catalog-assets/test_*.mjs
python3 -m unittest discover -s tools/catalog-assets -p 'test_*.py'
node --check tools/catalog-assets/prepare.mjs
```

Residual limitations: Node heap cap is not total RSS (container enforces total
memory); SIGKILL cannot distinguish kernel OOM from external kill. Receipt/image
metadata is trusted root-authored evidence, not cryptographically signed. No
actual pinned server pilot or real asset acceptance has been performed locally.

## A-02: one-candidate nominal uniform fit

`fit-nominal.mjs` is independent of the frozen A-01 tools. It does not invoke
prepare/manifest or grant any acceptance. There is no network operation or batch
runner. Root owns the 180-second hard kill of the actual per-candidate container,
2 CPU / 2 GiB memory limits and maximum two concurrent containers.

Input is one JSON object (not JSONL), schema version 1:

```json
{
  "schema_version": 1,
  "source_id": "washer-front-white",
  "source_path": "/input/sam/washer-front-white.glb",
  "input_sha256": "<actual 64-character lowercase SHA-256>",
  "target_dimensions": {"width": 0.60, "depth": 0.55, "height": 0.85},
  "mount": "floor",
  "prior_visual_hold": false
}
```

Root supplies the original fixed nominal target and current source checksum.
`mount` is exactly `floor` or `wall`; missing fields are refused. Optional source
metadata is retained verbatim, without supplying fictional provenance. Dimensions
are metres, glTF X/Y/Z maps to width/height/depth. Targets describe generated
nominal variants, never manufacturer measurements. Source files <=128 MiB only.

Direct CLI (within root's bounded container):

```sh
node --max-old-space-size=768 /task/fit-nominal.mjs \
  --input /input/washer-fit.json --output /output/washer-fit-01 \
  --worker-module /app/worker/dist/glb.js \
  --runtime-receipt /input/runtime.json
```

Use the existing runtime receipt (`/private/tmp/keyif-a01-runtime.json` on the
orchestration machine, copied read-only to `/input/runtime.json`). Module bytes and
export set must match it; image execution is pinned by root's Docker invocation:

```sh
docker run --rm --name "$A02_CONTAINER" --cpus=2 --memory=2g --pids-limit=128 \
  --network=none --read-only --tmpfs /tmp:rw,size=256m --entrypoint node \
  --mount type=bind,src="$A02_TOOLS",dst=/task,readonly \
  --mount type=bind,src="$A02_INPUT",dst=/input,readonly \
  --mount type=bind,src="$A02_OUTPUT",dst=/output \
  sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac \
  --max-old-space-size=768 /task/fit-nominal.mjs \
  --input /input/washer-fit.json --output /output/washer-fit-01 \
  --worker-module /app/worker/dist/glb.js --runtime-receipt /input/runtime.json
```

This command requires root's watchdog to kill the named container at 180 seconds;
killing only the attached Docker CLI does not enforce a container deadline. No
restart policy, private-root mounts, credentials or environment forwarding. Repeat
with an explicit impossible candidate and a distinct output directory after review.
No real asset/server invocation was performed in implementation tests.

The minimax scale uses fresh unrounded bounds: `s=2/(min(a/t)+max(a/t))`.
Already-valid three-axis <=10% models preserve original bytes. Otherwise a single
uniform parent at original origin wraps every root once. No axis swaps,
recentering, anisotropic transforms, target changes or prior-hold clearance.
All three actual serialized output axes must independently remain <=10%.

Supported subset is deliberately conservative: exactly one default scene, no
shared/multiply-parented/unreachable nodes, static unskinned/unanimated triangles,
embedded buffers/images, ordinary non-sparse SCALAR/VEC2/VEC3/VEC4/MAT4 accessors.
**All glTF extensions are currently quarantined**, including otherwise common
compression/material extensions. This avoids silently dropping features through
the pinned reader/writer. Opaque buffer-view metadata and unreferenced buffer views
are also refused. Conservative comparison may quarantine a harmless writer
normalization/reordering rather than guessing equivalence.

Floor attachment requires existing min-Y at origin within 1e-4m. Wall attachment
requires exactly one min-Z/max-Z plane at origin within 1e-4m. Otherwise mount
remains unresolved and the model is quarantined. The original front coordinate
basis is retained; this does not infer which authored side is semantically front.
Readback checks the same attachment side and uniformly scaled bounds (absolute
1e-7m or relative 1e-6 tolerance), all original local node transforms/parents,
scene roots, mesh/material properties, accessor logical-byte hashes and embedded
image hashes. Binary packing and asset-generator strings may change; other
serialized semantic changes are refused. Source/output evidence is separate.

Output schema v1: exclusive `staged.glb` only for `status:"staged"`, followed by
atomic exclusive `receipt.json` as the completion point. A lone GLB or temp file
is incomplete. Quarantine yields terminal receipt with reason and `output:null`.
Invalid input contract/hash/runtime pin fails before output creation. An interrupted
run requires a fresh disjoint output directory. Receipt includes recipe/tool/runtime
hashes and identity, unchanged source hash, original/final bounds and named
dimensions, original targets, scale, per-axis and maximum relative errors,
anchor/front evidence, node hierarchy and preservation hashes. Prior holds are
retained; numeric/provenance/visual/import-ready flags remain false.

Consumers must call exported `verifyReceipt(directory)` before using the staged
path: it refuses incomplete receipts and missing/tampered/symlink output. Then
construct a **new A-01 input row** from `receipt.output.path` and
`receipt.output.sha256`, retain pre-fit source lineage, and run the unchanged A-01
budget/provenance/visual gates. A-01 bounds preservation is relative to this staged
input. Final renders must be reviewed after transformations.

A-02 checks only:

```sh
node --test tools/catalog-assets/test_fit_nominal.mjs
node --check tools/catalog-assets/fit-nominal.mjs
```

Local tests use synthetic GLBs and a local compiled-worker receipt, not the pinned
server runtime. Root reviews before washer-front-white/impossible-candidate pilot
and any bounded batch. Output counts cannot override quarantine.

### A-02 E1: narrowly equivalent omitted glTF defaults

`contentSnapshot` treats only omitted primitive `mode` as `4` (TRIANGLES) and
omitted sampler `wrapS`/`wrapT` as `10497` (REPEAT), on both comparison sides.
Explicit values, including CLAMP_TO_EDGE/MIRRORED_REPEAT and distinct primitive
modes, remain exact. Only these three keys are placed in a consistent order in
the cloned snapshot so equivalent snapshots have matching content hashes. Actual
source/output JSON is not modified by snapshot normalization. No sampler, topology,
index/image/accessor bounds, other property or arbitrary default is discarded.

The focused suite now includes a real local-worker read/write roundtrip of a
Blender-like embedded-texture GLB omitting exactly these fields, plus negative
mode/wrap mutation and unrelated-default checks. Existing numeric, material/image,
anchor/source-hash and prior-hold checks remain in place. Independent re-review
precedes root's new pilot in a fresh versioned output directory; keep the first
pilot quarantine receipts unchanged. This implementation did not run a server job.

## A-03: evidence from the exact final public GLB

New tools: `decode-evidence.mjs`, `render-evidence.py`, and focused
`test_decode_evidence.mjs`. Frozen A-01/A-02 tools are not changed. These tools
never save/export catalogue models, import assets to a database, or grant visual
approval. Intermediate GLBs are **evidence-only** and must never replace final
catalogue/source paths or enter accepted asset manifests.

Root owns wrappers, exact container-image execution, source mounts, per-file
180-second kill deadline (stop the actual container), 2 CPU / 2 GiB / 128 PID
limits, network-none, read-only root, <=256 MiB tmpfs, and max-two concurrency.
No source/tool/input mount is writable; only the dedicated output mount is.
A directory must be new and disjoint from all source/config/tool/receipt roots.
There is no scan, overwrite or resume. An interrupted directory is incomplete;
use a new versioned directory and retain old evidence.

### Meshopt-only bridge

Inventory is 266 numeric-passing final primaries: 129 meshopt-compressed and 137
without meshopt (115 without extensions, 22 with material extensions). Render
uncompressed inputs directly. For compressed inputs use the pinned worker first:
image `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac`,
module `/app/worker/dist/glb.js`, module SHA
`0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9`.
Pass the read-only runtime receipt; tool verifies its module hash and export set
and awaits the existing meshoptimizer decoder readiness, without installing code.

Decode input JSON v1 (one explicit final primary):

```json
{
  "schema_version": 1,
  "source_id": "explicit-final-id",
  "source_path": "/input/final.glb",
  "input_sha256": "<actual final primary SHA-256>"
}
```

Bounded worker-container CLI:

```sh
node --max-old-space-size=768 /task/decode-evidence.mjs \
  --input /input/candidate.decode.json --output /evidence/candidate.decode.v1 \
  --worker-module /app/worker/dist/glb.js --runtime-receipt /input/runtime.json
```

Input <=128 MiB, embedded resources only, one default scene, static models only.
Only `EXT_meshopt_compression` is disposed. Quantization, WebP and supported
material/texture/light extensions remain. Unknown/undeclared extensions fail.
Raw retained extension payloads are compared too; a reader silently ignoring an
unknown field cannot authorize its loss. No normalize, optimize, prune, repair,
texture conversion, axis transformation or material replacement occurs.

Verification independently fresh-decodes original and intermediate. Public general
`Root.equals()` comparisons in both directions cover decoded property content,
scenes/nodes, meshes, material/TextureInfo samplers, images and retained extension
properties. Only the root's physical buffer-container list is skipped; accessor
component type/normalized flag/typed-array bytes and image bytes are separately
hashed, and retained extension names/required flags are exact. Then the two fresh
documents are separately serialized into deterministic canonical GLBs with only
source meshopt transport removed. Complete canonical JSON and BIN bytes must match,
checking graph/reference identity as well as property equivalence. Bounds and
triangle counts must be identical. Any mismatch fails closed. Non-deterministic
packing/reordering that cannot be proved equivalent is conservatively rejected.

Exclusive output `evidence-only.glb` is followed by atomic `receipt.json` as
completion point. Receipt v1 includes `kind:"meshopt_evidence_bridge"`, recipe,
source id, `source:{path,sha256,bytes}`, `intermediate:{path,sha256,bytes}`,
runtime image/module/exports, tool SHA, `removed_extensions` (exactly meshopt),
source/retained extension inventory, canonical digest and comparison stats/data.
Terminal status is `evidence_only`; `visual_pass`/`import_ready` are false.
Failed/partial runs do not publish consumable completion receipts.

### Pinned Blender render

Use exactly Blender 4.2.3 image
`sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`.
Renderer checks version and configured image digest; root's wrapper must verify
actual image execution (a config field alone cannot attest the host/container).
One-candidate input JSON v1:

```json
{
  "schema_version": 1,
  "source_id": "explicit-final-id",
  "source_path": "/input/final.glb",
  "input_sha256": "<actual final primary SHA-256>",
  "blender_image_digest": "sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163",
  "expected_triangle_count": 12,
  "expected_bounds": {"min": [-0.5, 0, -1], "max": [0.5, 3, 1]},
  "decoder_receipt": {
    "path": "/evidence/candidate.decode.v1/receipt.json",
    "sha256": "<actual decoder receipt file SHA-256>"
  }
}
```

Numbers above are illustrative synthetic geometry; root supplies exact A-01
stats from the **final** primary, never source-photo/old pre-transform metrics.
Omit `decoder_receipt` entirely for a direct non-meshopt GLB. For a bridge, preserve
identical in-container `/input` and `/evidence` paths between decoder and renderer;
do not rewrite immutable receipts. Mount decoder output read-only at `/evidence`
and mount a separate writable `/renders` directory for rendering.

Bounded Blender-container CLI:

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
  --python /task/render-evidence.py -- \
  --input /input/candidate.render.json --output /renders/candidate.render.v1
```

The renderer verifies original final hash, decoder receipt hash/runtime/removal
contract, intermediate hash, expected bounds/triangle chain, retained extension
inventory and disjoint paths. No compressed input can bypass the bridge. Both
original and render-input hashes appear in the final render receipt. The source
and full bridge chain are rechecked after all three renders.

The built-in glTF importer must explicitly list every retained used/required
extension as supported. Import warning/error or diagnostic failures quarantine
the attempt. Source material-extension dictionaries must survive importer parsing;
all material variants must map to real node shaders. Full shader defaults/links,
images and nested groups are recorded and rechecked after rendering. Every
embedded image is independently image-decoded and compared with the imported
image's actual dimensions/packed bytes; finite pixel data is required. Referenced
texture images must occur in the imported material shaders. Missing/unused images,
unsupported shader data or absent mapping fail conservatively, without repair.
Image/color/material appearance remains a human decision, not a numerical approval.

Import starts in an empty scene. Imported model geometry/transforms/materials are
not changed. Imported cameras/lights are recorded and excluded; only neutral world,
balanced area lights and evidence cameras are added. No backdrop/floor or model
save/export. Evaluated mesh world bounds and actual triangles must match exact
A-01 metrics, mapping glTF X/Y/Z -> Blender X/-Z/Y, tolerance
`max(1e-5m, axis_extent*1e-4)`, exact triangle count. Models with importer duplication,
unsupported instances or missing content are rejected, never budget-adjusted.

Three square 1000px orthographic coordinate views: +Z/front (Blender -Y),
front-right (+X,-Y,+Z), rear-left (-X,+Y,+Z). Semantic front is not inferred.
All eight evaluated world-box corners are projected to each camera basis;
15% framing margin, independently verified normalized-frame and full depth/clip
coverage. Cycles CPU, 24 samples, two render threads, no GPU activity.

Three PNGs are published only after actual image decode, dimensions, finite pixel
readback and file SHA checks. Atomic terminal `receipt.json` follows only after
all views and source/bridge rechecks. Receipt v1 records source/render-input hashes,
renderer hash, exact configured Blender image/version, extension/import/image/
shader evidence, world bounds/triangles, excluded cameras/lights, and each view's
position/target/projection/clipping/eight projected corners plus PNG path/hash/
bytes/dimensions. `status:"evidence_only"`, `visual_pass:false`, `import_ready:false`.
Consumers must require that terminal receipt and recheck all three PNG hashes;
partial directories or loose PNGs are not completed evidence. Category, mounting,
provenance, opening dimensions and prior visual holds stay unresolved.

### A-03 verification and remaining external gates

```sh
node --test tools/catalog-assets/test_decode_evidence.mjs
node --check tools/catalog-assets/decode-evidence.mjs
python3 -c "import ast,pathlib; ast.parse(pathlib.Path('tools/catalog-assets/render-evidence.py').read_text())"
```

Local focused suite: 10 passing tests, including genuine local-worker
meshopt+WebP+quantization+clearcoat serialization, independent decode/readback,
material/sampler/extension/node/accessor/image mutation rejection, quantization
retention, unknown extension/payload loss, external URI refusal, exclusive/partial
output semantics, CLI initialization and renderer bridge-chain tampering. The
stdlib bridge test substitutes synthetic local-runtime pins **only in its test
process**; it does not validate production worker/Blender compatibility.

Renderer syntax passed. Local Blender is 5.2.2, not pinned 4.2.3; its headless
startup attempt exited natively with code 139 before renderer validation, so no
local render/pixel/framing success is claimed. No real assets or server jobs ran.
Pinned Linux Blender importer compatibility, image/material appearance and actual
PNG framing remain for independent review and root's bounded three-item pilot:
mandatory compressed/WebP/quantized ABO, corrected fixture, transformed SAM washer.
Root inspects resulting PNGs before the explicit approved cohort. Keep all prior
quarantine/evidence receipts; neither numeric counts nor rendering grants approval.

### A-03 E2: material-extension runtime caches

Renderer recipe `a03-render-evidence-e2-v1` freezes each parsed material-extension
dictionary against the raw GLB JSON **before** `BlenderGlTF.create`. Source-authored
`blender_mat`/`blender_nodetree` keys are rejected, including nested occurrences.
After creation every original extension, factor, texture and nested JSON value
must still match. Only newly added keys at the explicit known `KHR_materials_*`
payload boundary may be runtime caches:

- `blender_mat`: `isinstance(value, bpy.types.Material)` and RNA id `Material`.
- `blender_nodetree`: `isinstance(value, bpy.types.ShaderNodeTree)` and RNA id
  `ShaderNodeTree`.

No recursive key masking or string/type-name-only acceptance occurs. Extra keys,
wrong/null types and altered/missing source content remain failures. The importer
cache objects are never removed or modified. Per-material `runtime_cache_evidence`
contains only JSON-safe extension/key/RNA-type strings, not RNA objects.

Existing source/bridge/image/shader and post-render immutability checks remain.
The exact triangle-count gate is unchanged; the 21 E3 mismatches are not waived.
Local A03 focused suite: 14/14 tests passed, including four E2 behavior regressions
with explicit RNA-class test doubles. Python syntax/diff checks passed. These are
not proof of pinned Blender execution. Root obtains independent review, then a
fresh oven/radiator/glazed-door 4.2.3 pilot before retrying only the 22 explicit E2
material failures. Preserve first-run receipts, source hashes and unresolved
visual/provenance/category/placement decisions. No server job ran in implementation.

## A-04: explicit editor-origin compatibility (translation only)

New independent tool `normalize-origin.mjs`; no A01/A02/A03 module/helper changes.
One explicitly approved static ordinary product per invocation. It does not infer
mounts/categories/front, rotate, rescale, repair or overwrite models. Missing
placement contracts and excluded/unresolved opening or built-in bindings yield
`status:"quarantined"`, `output:null`; bad source/hash/path/runtime refuses output.
Root remains responsible for the correctness of the explicit ordinary-product
approval. A permitted anchor alone never establishes an oven/hob/opening binding.

Input JSON v1 (illustrative synthetic metrics, not real-source approval):

```json
{
  "schema_version": 1,
  "source_id": "explicit-ordinary-id",
  "source_path": "/input/final.glb",
  "input_sha256": "<actual final A01 primary SHA-256>",
  "expected_bounds": {"min": [1.5, -3, 3], "max": [2.5, 0, 5]},
  "expected_dimensions": {"width": 1, "depth": 2, "height": 3},
  "anchor": "FLOOR",
  "binding_class": "ordinary_product",
  "origin_policy": "editor_bbox_bottom_center",
  "placement_evidence": {
    "approved": true,
    "anchor": "FLOOR",
    "source_sha256": "<same actual final primary SHA-256>",
    "reviewer": "<root reviewer>",
    "view_receipt_sha256": "<reviewed final-model view receipt SHA-256>",
    "rationale": "<explicit installation/ordinary binding decision>"
  },
  "front_evidence": {
    "approved": true,
    "front_basis": "+Z",
    "source_sha256": "<same actual final primary SHA-256>",
    "reviewer": "<root reviewer>",
    "view_receipt_sha256": "<reviewed final-model view receipt SHA-256>",
    "rationale": "<explicit front review; no guessed yaw>"
  },
  "prior_visual_hold": true
}
```

Allowed anchors: FLOOR/WALL/CEILING/SURFACE. SURFACE additionally requires
`support_parent_reference` (explicit safe reference) both at the top level and in
`placement_evidence`, with exactly equal values. This reference is retained in
receipt metadata; no host or parent is inferred or assigned in the application.
Unresolved/missing parent references quarantine. Expected bounds/dimensions are
fresh exact A01 metrics in metres, with glTF X/Y/Z = width/height/depth. Retain
source provenance, previous anchor convention and holds as input metadata.

Root executes this CLI in the unchanged pinned worker container:

```sh
node --max-old-space-size=768 /task/normalize-origin.mjs \
  --input /input/candidate.origin.json --output /output/candidate.origin.v1 \
  --worker-module /app/worker/dist/glb.js --runtime-receipt /input/runtime.json
```

The CLI enforces the exact immutable worker image id, module SHA, original module
path in the runtime receipt and full export list from the A01 runtime pin. The
local newer worker is intentionally rejected by CLI. Root's named-container
watchdog enforces 180s actual container stop, network none, 2 CPU/2 GiB/128 PIDs,
<=256 MiB tmpfs, heap768 MiB, max2 concurrent. Source/input/tool/runtime mounts are
read-only and only the dedicated new output mount is writable. No arbitrary scan.

Source <=128 MiB, embedded resources, one default scene, ordered unambiguous roots,
static unskinned/unanimated triangles only. Raw used/required/nested extension
inventory is checked before decoding. Unknown semantic extension/core properties,
sparse accessors and opaque buffer/bufferView or independently named/annotated
sampler metadata are conservatively rejected. Supported quantization/WebP/material
extensions and their exact raw payloads are retained. For a translated compressed
source, only meshopt transport is removed losslessly and recorded; there is no
image conversion/dequantization/optimization. Source bytes never change.

Fresh world bounds determine `(cx,minY,cz)`. All residuals <=1e-6m preserve exact
bytes with no wrapper. Otherwise a single new parent translates all original
ordered roots by `(-cx,-minY,-cz)` at the original coordinates. Child local
transforms/parents, source yaw/front, scene metadata, mesh/material/sampler/image
content remain unchanged. Output residuals must be <=1e-6m; full translated bounds
and extents must agree within abs1e-6m or rel1e-6. No threshold relaxation.

Proof independently re-decodes original and output, validates all accessor values
and local/world matrices finite, and checks exact raw original node properties,
scene metadata and accessor min/max. It verifies the sole wrapper's exact
translation/identity rotation+scale/ordered roots/absence of other properties,
then undoes only that wrapper on the fresh output Document. Full bidirectional
public-property equality, typed-array component/normalization/bytes, images,
retained extension payloads/flags and separately serialized canonical full JSON+
BIN equality must pass. Only physical buffer containers are ignored, after opaque
raw storage metadata was refused. Harmless writer re-expression that cannot meet
this proof also quarantines; source transforms are never silently repaired.

Exclusive `staged.glb` is re-read and checked before atomic `receipt.json`.
Source/runtime/tool hashes are checked again immediately before terminal receipt
publication; failure leaves an incomplete directory requiring a new attempt.
Receipt v1 (`a04-editor-origin-v1`) includes source metadata/hash, runtime/tool
hashes/identity, approved evidence references, translation, original/final bounds,
residuals/extents, content proof digest and removed transport list. All acceptance
flags remain false. `verifyStage(directory)` verifies completion and staged-file
path/size/hash (not human approval or cryptographic authenticity).

Downstream `mobile`, `height_map`, `visual_evidence` entries are explicitly pending
against the new staged SHA, with null paths. Pretranslation mobile and height-map
reuse is false. Root constructs new A01 inputs with full origin lineage, rebuilds
mobile/recomputes origin-dependent height maps and rechecks the final A01 primary's
origin. New A03 evidence must refer to that actual final primary hash. No old render
is silently promoted and no output height-map path is invented.

Focused verification:

```sh
node --test tools/catalog-assets/test_normalize_origin.mjs
node --check tools/catalog-assets/normalize-origin.mjs
```

15 synthetic tests passed: ordinary anchors, exact preservation, translated nested/
scaled hierarchy, meshopt+WebP+quantization/material retention, raw unknown/lost
features, typed/material/sampler/image corruption, wrapper forgery, finite/expected
metrics, excluded bindings/evidence, source/runtime/path/partial/tamper refusal,
and interrupted completion. Representative placement uses actual existing editor
source transpiled only into temporary files with installed TypeScript and existing
compiled scene-engine math. Floor contact, wall back-plane, ceiling reach and
SURFACE support top plus correct/wrong parent validation are tested. No app/build
files are written and no interactive/mobile QA is claimed. Pure transforms use the
local compiled worker; exact pinned CLI success awaits root's reviewed pilot.

Root's explicit pilot: ceiling pendant, ordinary wall item, off-centre floor lamp,
already-valid SAM, plus excluded opening/built-in proving quarantine. New directory
per attempt; review before any bounded batch. No server/DB/commit ran here.


### A-03 E3: source-derived duplicate-index face evidence

`a03-render-evidence-e3-v1` preserves the exact-count path. A mismatch is accepted
only for a single reachable mesh node, single mesh/primitive, indexed TRIANGLES,
valid uncompressed uint index accessor and no morph/skin/instancing/repeated-index
triangles. Sparse, malformed, misaligned and out-of-bounds layouts fail closed.
Source duplicate counts come from raw, hash-verified source-derived index bytes
(or the already independently verified meshopt-only bridge), never from observed loss.

Canonical unordered vertex-index triples identify duplicate faces, including reversed
winding. Independently computed source count must equal the worker count; source count
minus duplicates must exactly equal Blender's evaluated count. Additionally, sorted-used
index ranks reproduce the pinned importer's vertex indexing and require exact unique-source
versus evaluated triangle topology equality and matching vertex counts. This prevents
retained duplicates masking a lost unique face. Zero-area, coincident-position and
near-degenerate triangles never create an allowance. No model repair, tolerance,
importer/SDK change or worker change is made.

Receipts retain the original expected/actual count fields and add `triangle_count_evidence`
with policy, canonicalization, source/worker/duplicate/predicted/evaluated counts and
independently hashed source/evaluated topology. Exact-count results do not claim that
source duplicates were counted. Existing material-extension, importer diagnostic,
image/shader, bounds, camera and source/bridge hash checks remain unchanged.

`diagnose-import-triangles.py` is a numerical-only probe for the existing pinned E2
importer; it imports/reads evaluated meshes but never renders, saves or exports a model.
The 21 public-candidate diagnosis and minimal specification are in
`docs/tasks/mobile/A-03-E3-diagnosis.md`. Original source, inputs, decoder bridges and
receipts remain immutable; diagnostic artifacts live in a fresh directory only.

```sh
python3 -B -m unittest discover -s tools/catalog-assets -p 'test_*.py' -v
node --test tools/catalog-assets/test_*.mjs
```

Root must review E3 before any fresh pinned render pilot/cohort. These local tests
exercise synthetic topology and fake evaluated meshes; they do not claim a pinned
E3 render or visual pass. All evidence/import acceptance flags remain false.

### A-04 R3: declared writer identity, receipt v2

Recipe `a04-editor-origin-v2` permits exactly one raw asset difference on
`translate_parent`: `asset.generator` may become the named constant
`WRITER_GENERATOR='glTF-Transform v4.5.0'`, documented next to the immutable worker
pin. The expected string is never inferred from output or `getAsset()` alone.
`normalize` separately checks that the decoded source Root asset generator equals
that constant; a mismatch fails `RUNTIME_GENERATOR_MISMATCH` before writing.

Before any decoder call, present `asset.generator` and `asset.copyright` must be
non-empty strings or the input fails `UNSUPPORTED_RAW_PROPERTY`. This deliberately
also tightens `preserve_bytes`. Absent source generator is represented as null.
On translation, output must have the exact constant; raw asset copies with only
`generator` removed must be deep-equal. Copyright, extras and all other allowed
asset keys retain exact values and key sets. Extra keys/minVersion remain refused
by the existing raw schema. On `preserve_bytes`, raw asset dictionaries and source
bytes remain exact, including an arbitrary or absent valid generator.

No neutralization is added to `Root.equals`, canonical rewriting or any skip set:
core 4.5.0 does not copy the raw source generator on read, so these comparisons
already see the same SDK identity. Every other property/byte/content gate is unchanged.
The staged GLB truthfully records its current writer; the receipt is the only record
of a replaced source generator. Later A-01 rebuilds must carry that provenance from
this receipt, not infer it from the new GLB.

Proof and staged receipts record `source_asset_generator` (non-empty string or
null) and `output_asset_generator`. `verifyStage` requires the constant for
`translate_parent`, exact source/output generator equality for `preserve_bytes`,
and a known action with both fields present. v1 receipts now fail
`INCOMPLETE_RECEIPT`; the recipe/tool identity hash also changes. No old receipt is
silently promoted.

The old R1 generator-loss assertion is now a positive declared-replacement test.
Its common-mode preservation intent is retained by a reader deleting Root copyright
on all three decodes: the raw check still fails `RAW_ASSET_METADATA_MISMATCH` even
though the SDK Documents lost the same metadata. Written-raw mutations separately
prove unexpected generator, copyright change/drop and extras change still fail;
extra asset keys fail `UNSUPPORTED_RAW_PROPERTY`.

Local checks: 29/29 focused A04 tests, 74/74 catalogue Node tests and 21/21 Python
tests passed; Node syntax and diff checks passed. The resolved core package version
is explicitly asserted as 4.5.0 and its actual writer output is checked against the
constant. This uses the local compiled worker, **not** the pinned worker module;
no server job, real source asset or pinned-runtime success is claimed.


### A-04 R4: reference-based preservation, receipt v3

`normalize-origin.mjs` now emits `a04-editor-origin-v3`. Accessor ordinals may
change when the pinned glTF-Transform 4.5.0 writer groups primitive attributes and
indices. Raw comparisons therefore pair accessors by mesh/primitive/attribute
semantic or indices reference, with a consistent two-way bijection (shared
accessors remain legal), exact min/max presence/values, type/componentType/count
and effective normalized flag (omitted means false). Typed evidence uses the same
reference traversal. Root equality skips only buffer containers and accessor-list
ordering; equal accessor counts and complete reference coverage are explicit,
and recursive mesh/primitive equality still deeply compares the accessors.
Canonical comparison is unchanged; the source is never rewritten before the
independent comparison. Unreferenced accessors now fail
`UNREFERENCED_RAW_ACCESSOR`. POSITION without min/max and ranges on accessors
without POSITION uses fail `RAW_ACCESSOR_RANGE_MISMATCH` on either action.

Only valid non-empty `textures[i].name` strings are newly accepted. On translation,
all output texture names must be absent, and the bound image source must match at
every material `*Texture` slot JSON pointer, including extension slots and WebP
extension sources. Texture order/dedup and sampler defaults may change; Document
and canonical checks still prove their semantics. Unreferenced textures, named
or unnamed, fail `UNREFERENCED_RAW_TEXTURE`; other unsupported texture keys and
invalid names still fail `UNSUPPORTED_RAW_PROPERTY` before decoding. Retained raw
extension comparison projects only TextureInfo reference ordinals to their bound
image source and compares texture-definition extension payloads at their material
slot paths. All other payload keys/values, including KHR_texture_transform and
unknown fields, stay exact; reader/writer loss still fails.

Proof and receipt record `dropped_texture_names` as
`[{source_index, slot_refs, name}]`, one entry per named source texture definition.
`slot_refs` are JSON pointers to TextureInfo objects. `verifyStage` requires the
new shape and permits a non-empty list only for `translate_parent`.
`preserve_bytes` retains exact bytes/names and records `[]`; v1/v2 receipts are
refused. Existing generator provenance checks and immutable runtime pins remain.

Policy grep of A01 prepare/manifest and app/package code (including the compiled
worker GLB helper) found no lookup keyed on glTF texture-object names. Worker
texture conversion/inspection uses image bytes and material references; the
other name matches refer to materials or scene objects. SDK `Texture.getName()`
means image metadata and is not the unsupported raw texture-object name.

Root-provided counts, **not recounted**: 263 main-cohort A01 primaries; MI2glTF
named single-primitive **85**; Blender multi **34**, single **10**;
glTF-Transform multi **1**, single **133**. Up to **85 + 35 = 120** primaries may
benefit when translation is required. This is scope evidence, not a new pilot
result. No server access, Docker or real-asset/pinned pilot rerun in R4.

R4 review fixes: slot discovery never descends into an `extras` subtree; extras
remain preserved metadata and cannot rescue an orphan texture from rejection.
Receipt `dropped_texture_names` must exactly equal the proof's list. The Blender
fixture now has four distinct POSITION arrays inside the same original bounds;
separate regressions swap POSITION references and reorder two distinct images.
`preserve_bytes` is stricter than pre-R4: it must also pass the complete raw
reference/range gates (no unreferenced accessor/texture, POSITION min/max required,
non-POSITION ranges refused). The unchanged fridge-mini preserve action and its
approved bounds will be re-checked by the v2 pilot, without modifying contracts.

Local R4 review-fix verification: **43/43** focused Node tests, **103/103** full
catalog-assets Node tests and **50/50** Python tests (the detector-data venv, zero skips). Syntax
and diff checks passed; independent code review found no blocking finding and
independently ran 43/43 focused tests. These are synthetic local-worker checks;
real pinned R4 pilot remains unrun and requires separate root authorization.

### A-04 historical R4 pilot v2 preparation

The same seven root-approved contracts are reused unchanged: six staged with their
original actions (including fridge-mini preserve_bytes) and one excluded built-in
oven quarantine. No bound, anchor, binding, source or expectation was changed.
The repo's `A-04-pilot-contracts.jsonl` remains the original pending reference;
**do not substitute it for the approved server file**. The existing approved file
is `/home/ulas/catalog-assets/a04-pilot-upload-r3/A-04-pilot-contracts.jsonl`, SHA-256
`614fa37d634958840dfe3bafa8cd1903d68cae7857845735dd12a69ed7ee8b7d`.
Read-only hash verification matched the existing upload and immutable pilot-v1
copy. No server writes or jobs were performed.

`run-a04-pilot.py` now requires `--run-label` fully matching `v[0-9]{1,3}` and
rejects literal `v1`. The normal existing `a04-20261024` parent is allowed; a symlink
or non-directory parent is refused. Only selected-label targets are checked for
absence, then each is created with `exist_ok=False`. For v2 they are:

- `~/catalog-assets/a04-20261024/tools-reviewed-v2/`
- `~/catalog-assets/a04-20261024/pilot-inputs-v2/`
- `~/catalog-assets/a04-20261024/pilot-v2/`

Existing `tools-reviewed-r3`, `pilot-inputs-v1` and `pilot-v1` contents/modes stay
untouched. New/partial label trees are never overwritten or resumed. Reviewed
incoming files cannot overlap the new label's run trees. All source/evidence/hash,
root approval, fixed runtime and read-only mount gates remain; concurrency 2,
180s named-container watchdog/kill fallback and resource budgets are unchanged.

Result validation requires recipe `a04-editor-origin-v3`, matching the frozen R4
tool. Staged `dropped_texture_names` and proof lists must both have valid A4 shape
and match; each copy separately rejects Python bool/float indices, preventing
`0 == False == 0.0` from hiding an invalid proof. Non-empty lists are allowed only
for MI2glTF translate_parent rows; every other staged row requires []. Existing
excluded contract-quarantine receipts omit this field/proof; omission is treated
as [] in observations only, and any present list must be []. Receipts are never
rewritten. Optional accessor_mapping is validated wherever present (receipt,
proof or both): exact integer-index bijection 0..N-1, raw source/staged accessor
counts equal, both copies equal when both exist. Duplicates, omissions, out-of-range
indices and bool/float indices fail. Absence in both locations remains allowed.

After root review, copy only the frozen R4 tool and new wrapper into a **new**
`/home/ulas/catalog-assets/a04-pilot-upload-v2/` directory. Reuse the existing
approved contracts and runtime paths below without modifying them. Run as `ulas`
on ai-server; this exact command is **prepared, not executed**:

```sh
A04_UPLOAD=/home/ulas/catalog-assets/a04-pilot-upload-v2
set -C
nohup python3 -B -u "$A04_UPLOAD/run-a04-pilot.py" \
  --run-label v2 \
  --contracts /home/ulas/catalog-assets/a04-pilot-upload-r3/A-04-pilot-contracts.jsonl \
  --contracts-sha256 614fa37d634958840dfe3bafa8cd1903d68cae7857845735dd12a69ed7ee8b7d \
  --tool "$A04_UPLOAD/normalize-origin.mjs" \
  --tool-sha256 43ff198754e5cc724fd857382dfe8acbf45aaf4022791e7fe1a31fbcfa40ed8f \
  --runtime-receipt /home/ulas/catalog-assets/a03-20261023/tools-reviewed-e2/keyif-a01-runtime.json \
  --runtime-sha256 5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84 \
  --wrapper-sha256 202dc6e4e3265168b4e51f5512719224fd05a51b4bf0ef08a08627deb173c71b \
  > "$A04_UPLOAD/pilot-v2-launch.log" 2>&1 < /dev/null &
```

Literal SHA-256 values:

| File | SHA-256 |
|---|---|
| Approved contracts (unchanged) | `614fa37d634958840dfe3bafa8cd1903d68cae7857845735dd12a69ed7ee8b7d` |
| Frozen normalize-origin.mjs | `43ff198754e5cc724fd857382dfe8acbf45aaf4022791e7fe1a31fbcfa40ed8f` |
| run-a04-pilot.py | `202dc6e4e3265168b4e51f5512719224fd05a51b4bf0ef08a08627deb173c71b` |
| Runtime receipt (existing pin) | `5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84` |

After the separately authorized pilot, root may copy six staged candidate
directories and the unchanged approved contracts locally and use the existing
placement checker (unchanged in this task):

```sh
node tools/catalog-assets/check-a04-pilot-placement.mjs \
  --directory /private/tmp/a04-pilot-v2 \
  --contracts /private/tmp/a04-pilot-v2-approved-contracts.jsonl
```

Actual preparation checks: **43/43** normalize tests, **26/26** pure wrapper tests,
**103/103** full catalog-assets Node and **58/58** Python tests via the detector-data
venv, **0 failures/skips**. Node syntax, Python AST and diff checks passed.
Independent reviews closed both tasks; the wrapper proof-type finding was fixed
and re-reviewed with 26/26 tests. Tests use temporary synthetic public trees and
mock jobs only; v1 bytes/modes, labels, fixed expectations, v3/name-policy and
optional bijection failures are covered. Logs are in
`/private/tmp/keyif-a04-followup/final-node.log` and `final-python.log`.
No Docker, server writes, contract/bound changes, commit or push. No actual v2
pilot, placement result, A01/A03 rebuild or import is claimed; those remain for
root's separately authorized execution.

### A-04 R5: float32 ranges, explicit defaults, kept buffer names, v4 receipts

`a04-editor-origin-v4` applies the binding R5 amendments. Only translate_parent
may normalize POSITION min/max to Math.fround(source); proof/receipt counts the
accessors actually affected. Presence/length/finite values and all other raw,
reference, metadata, typed and canonical checks remain strict. Stale source ranges
still fail. Retained extension entries match one-to-one; only missing top-level
KHR_materials_clearcoat clearcoatFactor:0 and clearcoatRoughnessFactor:0 additions
are permitted and individually recorded. No entry/nested key/source value loss or
other added field is allowed.

Referenced buffer names are preserved by SDK/accessor edges. Only a non-empty
buffers[0].name on the non-fallback GLB buffer is allowed; translation requires
one output buffer and exact raw name equality. Fallback/other buffer names fail;
no dropped-buffer-name branch exists.

PRESERVE_TOLERANCE=1e-4m in both languages selects preserve_bytes, whose recorded
preserved_residual must equal proof.original_residual and remain within tolerance.
Translation records null and requires an original component above tolerance.
checkBounds stays unchanged; final residual tolerances are 1e-4m for preservation
and 1e-6m for translation. Micro-translations on scaled/quantized hierarchies remain
a known fail-closed limit; error evidence records measured bounds differences.
All new v4 staged receipt fields match their proof and are validated by wrapper.

The six original class-4 failures were checked locally: old measured max bounds
errors ranged 2.2867677505478134e-6 to 6.434025940869285e-6m. R5 preserved all six
byte-for-byte with zero measured bounds delta; per-file measurements are in the
R5 review-fixes append and `/private/tmp/keyif-a04-r5/micro-bounds.json`. This is
local numeric evidence, not a pinned/full-cohort R5 pilot.

Final checks: **48 normalize / 28 wrapper focused**, **108 Node / 60 Python full**,
zero failures/skips, detector-data venv used. Syntax/diff checks passed. The one
independent review's extension/key-type issue was fixed with array negatives.

R5 interim fingerprints are superseded by the R6 fingerprints below.

The v2 command above is historical R4 preparation (root subsequently ran v2).
Do not reuse its existing directories, old hashes or label for R5. No R5 server
run command was executed; a fresh label and new tool/wrapper hashes need root's
separate execution authorization. Approved contracts/bounds remain unchanged.

### A-04 R6: recorded node TRS drops and v5 receipts

SDK_IDENTITY_TOLERANCE=1e-5 only predicts omission. Translated exact-identity
translation/rotation/scale omissions are accepted using numeric equality (-0=0).
Near-identity omissions are accepted **only for scale whose Math.fround(value) is
one of {1-2^-24, 1, 1+2^-23}**, per root decision 2026-10-25 00:35. Other
node properties/present TRS remain exact; matrix rewrites including identity,
writer-added keys and all other omissions fail. Before metrics are measured from
the original source; then only recorded source near-scale entries are set to
[1,1,1] before unchanged exact Root.equals/canonical checks. Unrecorded differences
still fail. Bounds/extents gates are unchanged; accepted near-scale drift can
still quarantine on those gates. The wrapper translation cannot disappear because
its original residual exceeds 1e-4, while SDK omission tolerance is 1e-5. Wrapper
rotation/scale defaults were already allowed to be absent.

Proof and receipt carry dropped_identity_trs and dropped_near_identity_trs.
Both verifiers recompute from source/output raw JSON; verifyStage now requires an
accessible hash-matching source.path, and copied receipts without original sources
cannot establish this proof. The wrapper uses its already-verified public source.
Self-consistent forged records fail; preserve_bytes requires 0/[] and exact bytes.

**Root decision resolved the strict-bound discrepancy:** evaluate in float32
space, not with the earlier real-number absolute-delta inequality. JS uses
Math.fround; Python uses IEEE-754 float32 pack/unpack, then exact membership in
the same three-value set. Decimal-written 1.00000011920929 and 0.999999940395355
are accepted and their original values stay in the proof. Two float32 steps
above or below 1 are refused. No generic epsilon was added; translation/rotation,
SDK prediction, bounds, exact document checks and record recomputation are unchanged.
All six existing local decimal scale records pass the recomputed policy in both
languages. No full/pinned cohort outcome is inferred.

Final verification after the root decisions: **55/31 focused**, **115 Node / 63 Python full**, zero failures
or skips; detector-data venv used. Syntax/diff checks passed. The earlier independent
review confirmed the discrepancy; root explicitly authorized this exact float32
policy. No optional additional review pass was performed for this small correction.

| Current file | SHA-256 |
|---|---|
| normalize-origin.mjs | `bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3` |
| run-a04-pilot.py | `319e987f5f92c9b7a6171a1fbab6d40583843b3c22039e059d72f5aa6ce7e2a3` |

The R4/v2 command above is historical. After root review, copy the current tool
and wrapper into new upload-v3 and use this **prepared, unexecuted** command as
ulas on ai-server. The approved contracts/runtime are reused unchanged. Existing
v2 directories are never reused; v3 must also be absent or preflight refuses it.

```sh
A04_UPLOAD=/home/ulas/catalog-assets/a04-pilot-upload-v3
set -C
nohup python3 -B -u "$A04_UPLOAD/run-a04-pilot.py" \
  --run-label v3 \
  --contracts /home/ulas/catalog-assets/a04-pilot-upload-r3/A-04-pilot-contracts.jsonl \
  --contracts-sha256 614fa37d634958840dfe3bafa8cd1903d68cae7857845735dd12a69ed7ee8b7d \
  --tool "$A04_UPLOAD/normalize-origin.mjs" \
  --tool-sha256 bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3 \
  --runtime-receipt /home/ulas/catalog-assets/a03-20261023/tools-reviewed-e2/keyif-a01-runtime.json \
  --runtime-sha256 5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84 \
  --wrapper-sha256 319e987f5f92c9b7a6171a1fbab6d40583843b3c22039e059d72f5aa6ce7e2a3 \
  > "$A04_UPLOAD/pilot-v3-launch.log" 2>&1 < /dev/null &
```

No Docker, server writes or commit in this task. The numerical boundary discrepancy is resolved by the root decision;
the actual pinned re-pilot remains an external gate.

### R6 retained-TRS signed zero (root re-sweep finding 00:50)

Retained translation/rotation/scale arrays are finite, correctly sized numeric
arrays compared component-wise with ===, so -0 equals 0 even in non-identity
transforms. All other node keys still use isDeepStrictEqual; matrix omission,
writer-added TRS and actual numeric differences remain refused. Drop records are
unchanged and recomputed as before. Python already used numeric equality and is
covered by the same retained-TRS regression; no wrapper implementation change.

The integration fixture contains literal -0 in retained non-identity translation
and rotation, stages, and rejects a real 1e-9 change. An extras -0/0 difference is
still rejected by strict comparison. Final full tests: 115 Node / 63 Python,
zero failures/skips; detector-data venv used. Current README command carries the
updated tool SHA; wrapper SHA is unchanged. No server job, write or commit.


### A-04 R7: verification hardening (v5 unchanged)

The local placement checker imports PRESERVE_TOLERANCE from normalize-origin:
preserve_bytes origin and FLOOR contact use 1e-4; translate_parent keeps 1e-6.
Proof bounds, extents, WALL and CEILING checks retain their existing tolerances.
Stage verification binds source.sha256 to metadata.input_sha256 before reading
the source path, then hashes the source and recomputes the R5 float32 range count
and allowed default-addition records with the existing raw comparators. Python
recomputes the same evidence from source/staged JSON without host Node or Docker;
material slots bind texture payloads to images, and extras never create slots.
Self-consistent but emptied receipt/proof evidence fails. A zero-buffer source
fails MISSING_GLB_BUFFER before decoder access. Python default/float32 constants
are pinned against the JS source text. Raw JSON preserves literal -0 and accepts
integral numeric references such as 0.0, matching JS while rejecting booleans.
Accepted transforms, bounds, contracts
and recipe VERSION remain unchanged.

Both full suites passed: 118 Node, 66 Python, zero failures/skips. Python used
`/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B`.
The prepared v3 command above now carries the current tool/wrapper SHA values;
it was not executed. No server access, Docker, asset edits or commit. The pinned
server cohort run and its numerical/visual gates remain outstanding.

Current SHA-256:

- `normalize-origin.mjs`: `bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3`
- `run-a04-pilot.py`: `319e987f5f92c9b7a6171a1fbab6d40583843b3c22039e059d72f5aa6ce7e2a3`
- `check-a04-pilot-placement.mjs`: `da5d6293ce664c67a84641cad806937aa6c65472358b60dea565261f272a3693`

### A-08b: omitted pilots, bounded supplemental execution

`build-a08b-pilot-contracts.py` creates only three **pending** contracts from the
literal A08b task pins (including fix3 door). It verifies original A01/render
receipts, source bytes, GLB generator, bounds/dimensions and all three image
hashes with the existing A04 evidence validator. `run-a08b-final-a01.py` accepts
only supplemental `pilot-v5`: two preserved products and one opening quarantine.
It reuses the frozen A04 proof verifier and pinned A01 repair worker. Outputs
remain diagnostic with `import_ready:0`; nullable mobile requires a warning.
Both scripts have no import-time execution. Existing and interrupted output
roots are refused. No current 253-item rerun is involved.

Root execution package and concrete commands (prepared only; **not run**):
place the two new scripts beside the unchanged `run-a04-pilot.py` and
`normalize-origin.mjs` in the explicit public tools directory below. Supply the
pinned `pilot-completion-inputs.json` there separately; its SHA256 must be
`82b2d8658074427e8b3c22aee58c36cda1502cde75611cede818cf90a476ee9c`.
The base directory and reviewed tools must already exist. Root independently
verifies all package bytes before execution; new-file digests are in the A08b
verification report.

```sh
A08B=/home/ulas/catalog-assets/a08b-20261025
A08B_TOOLS="$A08B/tools-reviewed-v1"
python3 -B "$A08B_TOOLS/build-a08b-pilot-contracts.py" \
  --catalog-root /home/ulas/catalog-assets \
  --inputs "$A08B/pilot-completion-inputs.json" \
  --output "$A08B/pilot-contracts-pending-v1.jsonl"
```

Only root, after inspection, may create a separate approved contract file at
`$A08B/pilot-contracts-approved-v1.jsonl` by changing each `root_approval` to
`approved`. Keep evidence `approved:false`: the unchanged A04 activation step
sets these in its execution copies. No approval is produced by these new tools.
Set `A08B_CONTRACTS_SHA` to that independently reviewed file's exact SHA256.

```sh
: "${A08B_CONTRACTS_SHA:?root must supply the reviewed approved-contract digest}"
python3 -B -u "$A08B_TOOLS/run-a04-pilot.py" --cohort --run-label v5 \
  --contracts "$A08B/pilot-contracts-approved-v1.jsonl" \
  --contracts-sha256 "$A08B_CONTRACTS_SHA" \
  --tool "$A08B_TOOLS/normalize-origin.mjs" \
  --tool-sha256 bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3 \
  --runtime-receipt /home/ulas/catalog-assets/a03-20261023/tools-reviewed-e2/keyif-a01-runtime.json \
  --runtime-sha256 5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84 \
  --wrapper-sha256 88a1afd104282596e9777fdf54fec2a1390a7fb82a5ccbd69652bc7b6629e55a
```

After independently reviewing supplemental A04, set `A08B_SUMMARY_SHA` and
`A08B_OBSERVATIONS_SHA` to the exact reviewed `pilot-v5/SUMMARY.json` and
`pilot-v5/observations.jsonl` digests. They cannot be known before that execution.
The following final command validates those pins before creating anything:

```sh
: "${A08B_SUMMARY_SHA:?root must pin the reviewed supplemental summary}"
: "${A08B_OBSERVATIONS_SHA:?root must pin the reviewed supplemental observations}"
python3 -B -u "$A08B_TOOLS/run-a08b-final-a01.py" \
  --catalog-root /home/ulas/catalog-assets \
  --a04-run /home/ulas/catalog-assets/a04-20261024/pilot-v5 \
  --tools /home/ulas/catalog-assets/a01-20261023/tools-reviewed-r5 \
  --inputs "$A08B/pilot-completion-inputs.json" \
  --contracts "$A08B/pilot-contracts-approved-v1.jsonl" \
  --contracts-sha256 "$A08B_CONTRACTS_SHA" \
  --summary-sha256 "$A08B_SUMMARY_SHA" \
  --observations-sha256 "$A08B_OBSERVATIONS_SHA" \
  --output-root "$A08B/final-a01-v1"
```

Final Docker uses the pinned image ID, network none, read-only root and three
read-only mounts (tools, two-row inputs, supplemental A04); only the dedicated
results mount is writable. Budget: 2 CPU, 3 GiB, 128 PIDs, 256 MiB tmpfs,
concurrency 2, frozen child timeout 180s, overall timeout 1200s. Summary is written
only after checks, with explicit failure status on command/postflight failure.
Expected hashes are retained from literal pins, explicit CLI digests and authenticated
parent receipts; metadata is parsed from the same hash-validated bytes. Checks before
output creation and after execution retain these expectations without adopting a
later observed baseline. This covers original sources, receipts, renders/images,
tools, contracts and supplemental staged bytes. Non-preserved primaries fail and require new
render review; byte-identical pilot renders can be reused by root.

For placement math, run the existing checker **locally** on independently copied
supplemental A04 outputs and approved contracts in the repository checkout:

```sh
node tools/catalog-assets/check-a04-pilot-placement.mjs \
  --directory /private/tmp/keyif-a08b-review/pilot-v5 \
  --contracts /private/tmp/keyif-a08b-review/pilot-contracts-approved-v1.jsonl \
  --mode cohort
```

This checker consumes A04 `staged.glb` and A04 receipts; it cannot consume final
A01 `primary.glb` receipts directly. Final A01 enforces exact primary byte
identity, retaining the checked placement. Actual pilot math remains a root
execution gate until those supplemental bytes exist locally.

### A-08d: two pinned glass-alpha experiments

`experiment-glass-alpha.py` is a stdlib-only, experiment-only byte patcher.
It authenticates the fixed snapshot and selects exactly B07B4SC2KW/B07B4Z9BS4
using each row's `primary.path` beneath the explicit input root. It never opens
`local_path`, source photos or the excluded clock. Literal source hashes/sizes,
material0/texture0/image2-or-3, MASK/cutoff0.5/alpha1, and JSON padding are enforced.

The sole lexical `"alphaMode":"MASK"` token becomes `"alphaMode":"BLEND"`,
consuming one final JSON padding space. File/chunk lengths, headers, BIN offset,
all BIN bytes including padding, image payloads, geometry and other JSON literals
stay unchanged. No SDK export, image decoding, subprocess or import-time job runs.

The whole batch is validated and serialized before exclusive output creation.
After written GLB verification and original-pin rechecks, terminal experimental
receipts and SUMMARY.json are written. Written GLBs/receipts/summary and the
prepared marker are read back; both sources, the snapshot and tool are rechecked
against retained expected hashes immediately before exclusive atomic hard-link
publication of `COMPLETED.json`. Only a valid marker binding both GLBs, both
receipts and the summary identifies a completed experiment. Partial directories
cannot resume; receipts alone are insufficient. All admission flags remain false.

Root-only example after independent package review and staging (not executed):

```sh
python3 -B /home/ulas/catalog-assets/a08d-20261026/tools-reviewed-v1/experiment-glass-alpha.py \
  --snapshot /home/ulas/catalog-assets/a08d-20261026/inputs.json \
  --snapshot-sha256 6366d6280ee7bc64a96ff26ea8bf9c5e535efdc33f83c2b1a8706d3b8ffe9b6b \
  --input-root /home/ulas/catalog-assets/a06-20261025/results-v1/run-01 \
  --output-root /home/ulas/catalog-assets/a08d-20261026/experiment-v1
```

Root must preserve the snapshot bytes when staging it and independently verify
the tool hash in `A-08d-implementation-verification.md`. Output's parent must
already exist; the output root must be fresh and separate from the input root.
BLEND appearance is unproven: numeric/mobile, new-hash renders, photo comparison,
placement, licence-change evidence and both visual holds remain pending. Do not
reuse old render approvals or change alpha values after a poor visual result.

Local synthetic checks only:

```sh
python3 -B -m unittest discover -s tools/catalog-assets -p test_glass_alpha.py -v
```

### Server Python environment for texture tools (2026-10-26)

The ai-server's system `python3` (3.14) has no OpenCV, NumPy or Pillow. The texture tools
(`remove-brand-textures.py`, `inpaint-fridge-magnet.py`, `clock-brand-texture.py` and their wrappers)
run with the dedicated venv `~/renoda-tools/catalog-assets-py`. That venv is built from
`requirements-server.txt`, a pinned list: OpenCV 5.0.0.93, NumPy 2.5.4, Pillow 12.3.0, the same versions
as the local detector venv. Launch wrappers with `~/renoda-tools/catalog-assets-py/bin/python -B -u …`.
The temporary `~/catalog-assets/a05c-venv-20261026` used for A-05c v2 was removed on 2026-10-26; the
recorded receipts are unaffected.
