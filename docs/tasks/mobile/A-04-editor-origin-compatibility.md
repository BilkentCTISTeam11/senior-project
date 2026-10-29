# A-04 — translation-only editor origin compatibility

2026-10-23. DRAFT for independent architect review, not execution approval.

## Evidence and problem

Architect read-only placement audit found current editor renders the cloned GLB with item
position/yaw, without correcting arbitrary pivots. Worker normalizeGlb centres bboxX/Z and
places minY=0. FLOOR, WALL, CEILING and SURFACE ordinary products share this model convention:
wall placement offsets centre by depth/2, ceiling places bottom at ceiling-modelHeight.
Front is assumed local+Z and must be established from actual reviewed model/source views.
Bounds cannot establish semantic front. OpeningMesh uses a separate opening-centre/wall-plane
procedural frame; a door/window GLB is not automatically bound to that system.

Source: worker glb.ts normalizeGlb; PlacedItemMesh.tsx asset clone/parent position and yaw;
buildPlacedItem.ts/scene-engine geometry placement; OpeningMesh.tsx. Architect audit retained
in A-04-placement-audit.md. Inventory266 before shelf substitution:128 residuals>1cm,
163>1mm for (cx,minY,cz). These are diagnostics, not acceptance tolerances or malformed assets.
Examples: ceiling pendant Y=-1.764..0; tall mirror vertically centred; floor lamp off-centre;
fixtures authored bottom-back rather than bbox-bottom-centre. No source rewrite authorised.

## Scope, ownership and input

After architect GO, dedicated implementation may own only new
`tools/catalog-assets/normalize-origin.mjs`, focused tests and README A04 section. Root owns
spec/contracts/actual jobs. No app/worker/library/package/lockfile changes, paid calls, live
DB/R2, private training access or source overwrite. Existing A01/A02/A03 modules stay frozen.

One explicit hashed static embedded GLB,<=128MiB, exactly one unambiguous default scene.
Pin exact A01 image/module/exports; same runtime receipt checks. Input schema includes safe
source_id, absolute source_path, input_sha256, expected_bounds/expected_dimensions from the
actual A01 primary, anchor FLOOR|WALL|CEILING|SURFACE, binding_class ordinary_product,
origin_policy editor_bbox_bottom_center, and explicit root placement/front evidence tied to
this exact primary hash (reviewer, view-receipt hash, rationale, front_basis +Z).
No category-derived default mount, inferred yaw, target rescaling or guessed installation.
Missing/unsupported contract is quarantined; bad hash/runtime/path refuses output.

Openings and built-ins with unresolved product-GLB installation binding stay quarantined.
Do not silently call an opening ordinary_product. Fixed cupboards/radiators may be explicitly
approved ordinary FLOOR/WALL products; oven/hob installation is not established merely by a
permitted anchor enum. Root supplies candidate decisions, not the implementation tool.

## Only permitted geometry change

From fresh world bounds compute cx=(minX+maxX)/2, cz=(minZ+maxZ)/2, dy=minY.
If every residual<=1e-6m, preserve source bytes. Otherwise wrap every scene root exactly once
with one new parent translation (-cx,-dy,-cz) at original coordinates. No local child edits,
rotation, scaling, flatten/prune/normal/mesh/material/texture repair or target changes.
Record original anchor convention as history; output is specifically compatible with today's
editor bottom-centred convention for the approved ordinary placement class.

Retain quantization, material, image and other supported semantic extensions. If pinned writer
requires lossless transport decode, removing only EXT_meshopt_compression is allowed with
explicit receipt lineage, as in reviewed A03. No dequantization or image conversion. All other
unsupported/lost features fail closed. No shared-module refactor for this bounded stage.

## Serialized proof

Freshly decode original and output independently. Check all vertex values/node matrices finite,
source bounds/dimensions match the hashed A01 receipt, and extents unchanged (abs1e-6m or rel1e-6).
Output cx/minY/cz must be within1e-6m; larger numeric residual quarantines rather than relaxes.
Check full expected translated bounds, not just final dimensions. Scene must contain exactly the
single declared wrapper with identity rotation/scale, exact translation and original ordered
roots; no extra semantic properties or extensions. Already-valid byte-preserve has no new wrapper.

Verify unchanged typed attribute/index arrays including component/normalization metadata,
materials/samplers/images and retained extension payloads, original node local transforms,
scene metadata/default scene and every other property/reference. A safe comparison can undo
only the verified wrapper on an independent output Document and compare against fresh original
(ignoring transport storage only), plus deterministic canonical write and data hashes. Never
compare two copies of an already-mutated source Document or ignore arbitrary properties.
Source SHA rechecked before terminal publication. No output exists as accepted merely because
world bounds passed. Preserve full pre/post lineage and proof hashes.

Exclusive fresh disjoint output, atomic `receipt.json` completion after staged.glb re-read/hash
verification. status staged|quarantined; import_ready/visual_pass/provenance_pass=false.
Record source/raw origin residuals, translation, final bounds/extent, approved anchor/front
reference, runtime/tool hashes and removed transport extensions. Keep failed/partial runs.

## Downstream gates and bounded verification

Every changed output is a new A01 input by its actual hash. Rebuild/validate mobile derivative;
never reuse an old-pivot mobile file. Recompute any origin-dependent height map from final hash;
there are no accepted height-map files in the current source staging, so do not invent a path or
reuse old API metadata. If not generated here, record pending downstream generation explicitly.
Final A01 primary gets new A03 hash-linked render evidence; old-source render is only history.

Use synthetic off-centre floor, rear-plane wall, source ceiling-top, nested/scaled hierarchy,
already-valid preserve, semantic/material/array-loss negatives, source/runtime/path/partial and
unsupported-binding checks. Independent code review precedes root's real bounded pilot: an
actual ceiling pendant, centred/misaligned wall item, off-centre floor lamp, already-valid SAM,
and an excluded opening/built-in proving quarantine. Then representative existing placement
fixture math must confirm floor contact, wall back-plane and ceiling reach before acceptance.
No claim of interactive app/phone QA without evidence.

One candidate/container:network none, sources/tools/runtime/input read-only, new output only;
2CPU/2GiB/128pids,tmpfs256MiB,Node heap768MiB,hard180s with named-container stop,max2concurrent.
Root executes only explicit approved contracts; no arbitrary root scan or all-inventory auto-fix.

## Architect closure — GO for implementation and bounded pilot

Independent architect reviewed this concrete spec and required two explicit clarifications,
adopted before implementation:

1. Inspect raw GLB used/required/nested extension declarations **before** decoder entry; reject
   unsupported semantic features so loss from both decoded Documents cannot pass comparison.
   Only meshopt transport may be removed; retain exact raw semantic extension payload evidence.
2. Mandatory representative placement checks include SURFACE: normalized bottom rests on the
   approved support/parent top, and the correct parent reference is preserved. Record math-only
   versus actual interactive QA accurately. No extra geometry normalisation/yaw/app change.

## Implementation verification (2026-10-24)

Added only new `normalize-origin.mjs`, `test_normalize_origin.mjs`, README A04
append and these verification notes. Existing A01/A02/A03/decoder/helper/app/
package/lock files were not changed by this task; concurrent E2 WIP is preserved.

Recipe `a04-editor-origin-v1` requires root-approved exact-hash ordinary placement
and +Z front evidence; SURFACE also requires the same explicit support parent
reference in placement evidence and candidate metadata. Excluded/unresolved
binding/evidence contracts quarantine. CLI checks the exact A01 immutable image,
module SHA/path/export pin; local newer worker is intentionally refused. Fresh
bounds drive only a single translation wrapper, or exact byte preservation when
already within 1e-6m. Full raw node/scene/range and retained extension checks plus
independent wrapper undo, bidirectional Document equality, typed/image hashes and
canonical JSON/BIN compare prevent common-mode SDK loss. Opaque unsupported raw
features and sparse/storage/sampler metadata are conservatively quarantined.

`node --test tools/catalog-assets/test_normalize_origin.mjs` — 15/15 passed;
`node --check tools/catalog-assets/normalize-origin.mjs` and `git diff --check`
passed. Tests cover ordinary floor/wall/ceiling/surface, off-centre/nested/scaled/
rotated hierarchy and multiple roots, byte preservation, compressed WebP/quantized
material retention, unknown/lost raw extensions, common-mode matrix/min/max loss,
material/sampler/image/accessor corruption, wrapper forgery, finite and expected
metrics, unsupported bindings/evidence and parent references, exclusive/partial/
tampered output, hash/runtime/symlink/ancestor isolation and interrupted terminal
publication. Source/runtime/tool hashes are rechecked immediately before receipt
commit. Mobile/height-map/render generation remains explicitly pending by new SHA;
no old-pivot derivative reuse or fabricated files.

Representative placement test runs actual existing editor source transpiled into
only temporary ESM plus existing compiled scene-engine validation. It proves floor
contact, wall rear-plane, ceiling reach, SURFACE host top and correct parent
reference (wrong parent rejected). This is synthetic math-only validation, not
interactive application/phone QA. Pure geometry integration uses the local worker;
no successful pinned-runtime execution, real source processing, source mutation,
server/DB operation, dependency install, commit or push was performed.

Exact SHA-256 at delivery:

- normalize-origin.mjs: `825ccd012ebbd108d122ea4bbfed2e5880a2efbc4a2cefe649fca00bbcc959ce`
- test_normalize_origin.mjs: `56cd56bfcceb4400159d97371ebd6ac6510be4d45aa48e6a6a9cb335f2a02d93`

Independent code review precedes root's new-directory ordinary ceiling/wall/floor/
already-valid SAM plus excluded-binding pilot. Final A01/A03/placement/provenance
and human approval gates remain open; staged receipts never grant acceptance.
