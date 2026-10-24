# A-04 independent review findings

2026-10-24. Initial independent Code Reviewer NO-GO for real pilot.
Tool825ccd012ebbd108d122ea4bbfed2e5880a2efbc4a2cefe649fca00bbcc959ce;
focused tests15/15 and syntax pass, but preservation regression is mandatory.

## R1 — raw core metadata without an SDK owner

Raw schema allowed pbrMetallicRoughness.extras, textures[*].name and textures[*].extras.
The SDK drops these, and the existing raw comparisons do not cover them. Independent reviewer
reproduced valid off-centre GLBs returning staged while these fields silently disappeared.
Both independently decoded Documents/canonical writes lose them identically; that is not proof
of preservation. No real A04 asset/pilot has been run under this version.

Close with an explicit conservative pre-decoder rejection for these unsupported raw fields,
including empty/source-authored values, or an actual raw preservation proof. Audit other
accepted raw fields without direct SDK owners under the same fail-closed rule. Do not remove
properties, mask extra dictionaries or weaken full-content equality. Minimum correction keeps
translation only; no shared A03/decoder/app/source/runtime edits.

Add independent regression inputs for both PBR extras and texture name/extras; assert rejection
before any decoder call (or exact preserved raw payload if implementing preservation). Keep the
existing source/runtime/hash/partial/type/material/image/placement and15tests. Re-review required
before seven-item actual pilot; never count earlier tests as actual pinned-runtime success.

## R1 re-review (2026-10-24) — R1 closed, new blocker R2

Independent re-review: the three R1 fields and other ownerless metadata now reject before decoding
(19/19 tests). NO-GO on R2: glTF-Transform core 4.5.0 skips falsy `extras` on read, drops `{}` extras
and empty names on write and spreads non-object extras, identically in both decodes, so empty/falsy
owned metadata (materials, accessors, meshes, primitives, root, images, cameras, TextureInfo) staged
with the value gone. Morph `targets` make the writer add `mesh.extras.targetNames`.

Fix (root, Codex quota exhausted): `assertRawSchema` now rejects, before decoding, any `extras` that
is not a non-empty plain object and any `name` that is not a non-empty string on root, asset,
accessors, scenes, nodes, images, meshes, primitives, materials, cameras and every TextureInfo; and
rejects primitive `targets`. Regressions for 15 sites × falsy/non-object values and morph targets
assert `UNSUPPORTED_RAW_PROPERTY` with zero decoder calls. Suite 21/21. Pilot note: changed inputs are
quarantined unless `asset.generator` round-trips; check the A01 primaries' generator in the pilot.
