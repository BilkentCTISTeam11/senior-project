# A-03 actual-cohort compatibility fixes

2026-10-23. First immutable cohort:266 explicit candidates,3 verified pilots reused,
220 additional renders,43 execution failures. Every original hash unchanged.
Failures:21 IMPORTED_TRIANGLES_MISMATCH,22 MATERIAL_EXTENSION_DATA_LOSS.
Do not relabel these as corrupt source assets or accepted products.

## E2 — Blender material-extension runtime caches

Exact pinned4.2.3 read-only diagnostics in `diagnostics-v2/probe.log` confirmed that
BlenderGlTF.create adds these runtime objects under material extension payloads:

- `blender_mat`: actual `bpy.types.Material`.
- `blender_nodetree`: actual `bpy.types.ShaderNodeTree`.

For builtin-oven-60 and panel-radiator-t22-600x600, these were the only changed keys.
They are implementation caches, not lost JSON/material semantics. Before/after factor
and source payloads were otherwise unchanged, with correct shader construction.
The post-import raw dictionary comparison conservatively failed due to these extras.

Fix only this compatibility issue. No material, scene, mesh or catalogue-source edits.
Freeze and compare each parsed source extension dictionary against raw GLB JSON **before**
BlenderGlTF.create. Afterwards compare all source keys/values exactly, allowing only the
above two newly added runtime keys at the explicit material-extension payload level,
with actual Blender RNA type validation. Reject a source already declaring either reserved
key, wrong runtime value/type, any other extra/missing key, changed factor/texture payload
or arbitrary nested key masking. Preserve extension allowlist, importer warnings, image
bytes/dimensions, shader construction/evidence and post-render immutability checks.
Record cache types/keys as evidence without putting non-JSON RNA objects into receipts.
Renderer recipe version must identify E2. Decoder/source hashes are unaffected.

Add a behavior regression for these valid caches and negative source-factor, missing
extension, unexpected extra key, wrong cache type and reserved-source-key mutations.
Keep existing tests. Scope renderer, focused test/README and this verification only;
A01/A02/decoder/app/server/commit unchanged. Root gets independent review, then pinned
oven+radiator/glazed-door pilot in a fresh directory; only then retry these22 explicit
material failures with the same immutable primary inputs. Preserve all first-run receipts.

## E3 — triangle mismatch is not yet explained or waived

Read-only exact-runtime samples:

- B073WRLNS9: source49999, Blender49995.
- B07P8SV5P5: source49999, Blender49996.

Both have one mesh/node and zero repeated-index triangles; this is not instancing.
Pinned importer calls mesh.validate() before update/normals. Further source-position /
zero-area diagnostics are ongoing. No blanket triangle tolerance, count substitution,
mesh cleanup, SDK patch or E3 acceptance is authorised by E2.

## E2 implementation verification (2026-10-23)

Renderer recipe is now `a03-render-evidence-e2-v1`. Parsed material extensions are
compared exactly with raw JSON and deep-frozen before `BlenderGlTF.create`.
Post-create comparison preserves every original source key/value and allows only
new `blender_mat`/`blender_nodetree` cache keys at the known material-extension
payload boundary, validated by actual `bpy.types` classes and RNA identifiers.
Source-authored reserved keys, unexpected/missing keys, wrong runtime types and
nested cache masking fail closed. Caches themselves are not mutated; receipts
record only JSON-safe extension/key/RNA-type evidence per material.

Checks: `node --test tools/catalog-assets/test_decode_evidence.mjs` — 14/14 passed
(10 existing plus four E2 behavior tests); Python AST syntax and `git diff --check`
passed. E2 positives cover both/single/no cache, immutable pre-create source
snapshot and JSON-safe evidence. Negatives cover pre-create mismatch, reserved
source keys, changed/missing factor/extension, texture index and array changes,
unknown extras, nested RNA caches, null/wrong classes and identifier-only spoofing.
RNA classes are test doubles locally; actual pinned 4.2.3 execution is for root.

Changes are limited to renderer, its focused test file, README E2 section and
these verification notes. Decoder/A01/A02/app/model/source files and exact
IMPORTED_TRIANGLES_MISMATCH logic are unchanged. No dependency, server, database,
commit or push operation. Independent review and fresh oven/radiator/glazed-door
pilot precede the root-owned 22-item E2 retry. E3 remains out of scope; original
cohort outputs and failures are preserved.
