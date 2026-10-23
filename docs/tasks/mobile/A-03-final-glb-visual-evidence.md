# A-03 — final public GLB visual evidence

2026-10-23. A-01 numeric inspection passed all 214 available curated ABO and 36 fixture
primaries. A-02 can stage nominally compatible SAM models, but source photos and old
pre-transform renders do not approve final serialized assets. Generate review evidence
from the exact final GLB without changing any catalogue/source/application asset.

## Ownership and boundary

Implementation owns only `tools/catalog-assets/render-evidence.py` and its README section.
Root owns this spec, server wrappers and final human visual decisions. Architect reviews
before implementation; independent code reviewer before the bounded real pilot. No app,
package, dependency, live DB, R2, paid endpoint or private training input access.

## Input and output

One explicit candidate JSON: schema_version=1, safe source_id, absolute source_path,
input_sha256. Require source file <=128 MiB, actual SHA match, existing file; no external
URI/buffer/image dependencies. Output is an exclusive fresh dedicated directory.
Blender image is already installed, pinned:
`sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`.
Use Blender 4.2.3 built-in Python, no installations. Wrapper runs one candidate/container,
network none, read-only root and explicit source/tool/input mounts, output only writable,
2 CPUs/2 GiB/128 pids, tmpfs <=256 MiB, hard deadline180s with container stop on timeout;
max two concurrent. CPU rendering, no GPU service interruption. Wrapper handles deadlines.

Renderer imports the specified GLB into an empty scene and never exports/saves a model.
Check hash before and after. Reject no-mesh/nonfinite/zero bounds. Compute evaluated world
bounds after Blender's glTF coordinate conversion. Preserve imported object transforms,
materials, textures, mesh, hierarchy; only add cameras/lights and neutral world. Avoid
floor/backdrop occluding or implying a fabricated contact plane. Do not join/scale/rotate
or recolour imported content. No automatic material repair. Render actual decoded content.

Three orthographic views: semantic-front convention glTF +Z (=Blender -Y), front-right
three-quarter (+X,-Y,+Z Blender), rear-left (-X,+Y,+Z Blender). Labels identify these as
coordinate views; semantic front remains a human decision. Frame full evaluated bounds
with margin, including narrow tall/wide objects. Neutral world, balanced area lights;
Cycles CPU or tested headless renderer, bounded samples. Each PNG at least1000x1000.

Publish terminal `receipt.json` only after all three PNG files exist, decode/readback
pixel dimensions, bytes and SHA checks and source hash recheck succeed. Include input
hash/path, renderer script hash, Blender version, view positions/target/projection,
world bounds, PNG paths/hash/width/height. `visual_pass:false`, `import_ready:false`;
images are evidence, never automatic approval. Partial/failed output is not consumable.
No overwrite/resume within an existing directory. No arbitrary source roots scanning.

## Pilot and review

After review, root runs at most three actual public inputs: one curated ABO chair/cabinet,
one corrected fixture, one A-02 transformed SAM washer. New directory per attempt.
Verify source hashes unchanged, outputs framed correctly and usable for visual QA. Then
bounded explicit cohort250 plus only SAM outputs passing A-01 numeric gates. Existing
unresolved category, mount, prior visual hold and provenance remain unresolved unless
root supplies explicit evidence. Contact sheets may be generated from these PNGs with
hash-labelled rows; source-photo review is a separate decision.

No low-impact unit tests mirroring camera formulas. Syntax check plus real bounded pilot
and independent review provide meaningful validation; importer never consumes render
receipts as accepted assets.

## Architect-required safeguards

Architect GO with two required clarifications, adopted before implementation:
- Prove actual pinned Blender decoder support. Final worker GLBs may carry meshopt/WebP
  extensions; explicit source extension inventory plus pilot coverage is required. Unsupported
  required/used extensions, missing textures or partial import must fail closed. No silent
  material substitution, stripping extensions or alternate conversion path without review.
- Input includes exact image digest and A01 `expected_triangle_count` and glTF
  `expected_bounds` (min/max arrays). Record actual imported triangle count and evaluated
  world bounds; check mapping glTF(X,Y,Z)->Blender(X,-Z,Y) within numerical tolerance
  max(1e-5m,extent*1e-4), exact triangle count. Exclude any imported cameras/lights from
  render and record their presence. Frame from all eight world bounds corners projected
  onto each camera basis; choose clipping planes covering their full depth range.

If all public final primaries are compressed beyond decoder support, report the concrete
compatibility issue and escalate a separate explicit evidence-only decode design; never
claim a source-model render approves a different final primary hash.

## Approved evidence-only meshopt decoder bridge

Actual final inventory:129 compressed primaries,115 with no extensions,22 with material
extensions. Pinned Blender importer explicitly supports KHR_mesh_quantization,
EXT_texture_webp and the used material extensions, but not EXT_meshopt_compression.
Architect reviewed this amendment and gave GO with these requirements:

Implementation may additionally own `decode-evidence.mjs` and focused meaningful tests.
Read exact hashed final GLB with pinned A01 worker, dispose **only** transport extension
EXT_meshopt_compression, write to fresh evidence-only intermediate. Keep quantization,
WebP/material/other supported extensions. No other transforms, optimisation, prune,
normal repair, image conversion or export into catalogue paths.
Freshly decode original and intermediate; compare canonical scene/default-scene graph,
node transforms, mesh attribute/index typed arrays (component type/normalization too),
material/sampler/texture references and properties, image bytes and retained extension
properties. Compare bounds and triangle count. Only compression declaration and physical
packing may differ; fail closed on any other mismatch. Do not derive both sides from the
same already-mutated Document. Original final source SHA must be checked again.
Evidence decoder receipt contains original final path/hash -> intermediate path/hash,
worker/image/tool hashes, exact removed-extension list and canonical comparison digest.
Renderer verifies decoder receipt/file hashes and includes both source and intermediate
hashes. Both receipts keep import_ready=false and visual_pass=false; no accepted manifest
may use intermediate paths. Source meshes remain original final catalogue GLBs.

Keep unsupported required/used extensions a rejection. A compressed/WebP/quantized ABO
pilot is mandatory; fail closed if decoded textures cannot load. All imported images
must have pixels and expected sizes; record image evidence. Retained material extensions
must be checked, no silent import warnings ignored. No public network/dependency install.
