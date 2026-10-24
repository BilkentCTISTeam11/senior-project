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

## R3 implementation notes (2026-10-24; root review not recorded here)

Implemented only the allowed generator exception and its tests/README. Recipe is
`a04-editor-origin-v2`; immutable worker pins are unchanged.

- Added a named `WRITER_GENERATOR='glTF-Transform v4.5.0'` beside the pin, and an
  independent decoded-source runtime check (`RUNTIME_GENERATOR_MISMATCH`).
- Present generator/copyright must be non-empty strings before decoding on either
  path. This intentionally tightens unchanged inputs as well as translated inputs.
- Translation compares raw asset copies with only generator removed, requires the
  output's exact pinned writer string and preserves every other key/value exactly.
  Byte-preserved inputs retain exact raw metadata. No Root.equals/canonical
  neutralization or semantic skip-set change was added: the SDK never reads the
  source generator, so those comparisons already use its own default identity.
- Proof/result/receipt record source and output generator strings (null for absent
  source). Staged receipt verification checks valid provenance fields and action;
  translation requires the constant, byte preservation requires source equality.
  Old v1 receipts intentionally fail INCOMPLETE_RECEIPT and identity hashes change.
- The old R1 raw generator-loss negative became a declared-replacement positive,
  since it now describes the explicitly allowed difference. Common-mode metadata
  loss is still covered by a reader deleting Root copyright on all decodes, which
  fails the independent raw asset check. Written-raw copyright change/drop and
  extras changes also fail; extra asset keys/minVersion remain pre-schema failures.

Actual local verification:

- `node --test tools/catalog-assets/test_normalize_origin.mjs`: **29 passed**.
- `node --test tools/catalog-assets/test_*.mjs`: **74 passed, 0 failed/skipped**.
- `python3 -B -m unittest discover -s tools/catalog-assets -p 'test_*.py'`:
  **21 passed**.
- Node syntax checks for the tool/tests and `git diff --check`: passed.
- Tests assert the resolved glTF-Transform core package version **4.5.0**, its actual
  writer's exact generator, translated MI2glTF/Blender/absent source provenance,
  unchanged raw/byte identity, writer/runtime mismatches, pre-decoder invalid
  strings and v2 receipt field/action/version rejection.

These are local synthetic checks with the local compiled worker, whose hash differs
from the pinned `0efd1e…` worker. They do not establish pinned-runtime success.
No server job, private data, DB/R2, dependency, deployment, commit or push operation.
Root owns the review record and any later separately authorized pinned pilot.

## R4 implementation plan (2026-10-24; A1–A4 binding)

Scope is only normalize-origin.mjs, its test, README R4 note and this append.
No A05b changes, server access/counting, Docker or commits. Recipe becomes v3.

- Raw accessor uses are exactly primitive sorted attributes and indices under the
  existing static/no-target/no-sparse gates. Require valid references and complete
  coverage; reject unreferenced accessors as UNREFERENCED_RAW_ACCESSOR on both
  paths. Pair source/output uses consistently in both directions (shared accessors
  legal), compare min/max presence and values plus type/componentType/count and
  effective normalized (omitted equals false). POSITION must carry min/max; ranges
  on accessors with no POSITION use fail closed, including preserve_bytes.
- Typed accessor evidence follows mesh/primitive/sorted semantics/indices rather
  than root accessor order. Root.equals skips only buffers and accessor root lists;
  explicitly require equal accessor counts and complete Document reference coverage.
  Mesh/primitive recursive equality still deeply compares accessors. Canonical
  source/output comparison remains unchanged; no source rewrite before comparison.
- Allow only non-empty string texture.name, reject every previously unsupported
  texture field. Recursively collect *Texture/index slots under each material,
  extension slots included. Require every texture be referenced; reject unused
  named/unnamed textures as UNREFERENCED_RAW_TEXTURE. Translation forbids output
  names and checks image source at each corresponding slot; no texture bijection
  or raw sampler/index equality. Preserve_bytes retains exact bytes and records [].
- Raw retained-extension evidence must follow the same texture-slot references:
  material TextureInfo indices are projected to the bound image source, and raw
  texture-definition extension payloads are compared at slot paths, not array
  positions. This narrowly permits texture reorder/dedup and slot index rewrite,
  while retained payload contents/unknown-field loss still fail. TextureInfo
  KHR_texture_transform payloads stay exact. All Document/image/canonical checks
  remain; no blanket extension masking.
- Proof and staged receipt contain dropped_texture_names per source_index with
  slot_refs JSON pointers and exact name. verifyStage requires shaped lists and
  forbids non-empty lists on preserve_bytes; old v1/v2 receipts fail.
- Regressions cover Blender-like 4-primitive accessor reordering/shared references,
  range/type/count/component changes, unused/alias-changing accessors, named MI2glTF
  textures, reordering/dedup, extension slots, invalid names/extra keys, retained or
  changed output names, bound source swaps and malformed/new-version receipts.

Root-provided counts (263 main-cohort primaries; not recounted): MI2glTF named
single-primitive 85; Blender multi-primitive 34 and single 10; glTF-Transform
multi-primitive 1 and single 133. Up to 85 + 35 primaries may benefit if translation
is needed. The groups are disjoint; 143 are unnamed single-primitive primaries.

Policy audit and actual verification results will be appended after implementation.

## R4 implementation and independent review results (2026-10-24)

Implemented A1–A4; recipe is `a04-editor-origin-v3`. The earlier R3/raw metadata,
source/runtime/hash, wrapper, bounds, typed/image/extension and canonical gates
remain. Explicit primitive-reference pairing replaces raw accessor ordinal
comparison; accessors are deeply compared through mesh/primitive uses even though
Root's accessor list ordering is skipped. Complete accessor count/coverage and
bidirectional alias consistency are independently required. Shared accessors work;
unreferenced raw accessors/textures now fail closed before decoding. POSITION
without min/max and min/max on accessors with no POSITION use are refused on
both translated and byte-preserved paths.

The only newly allowed raw metadata loss is a valid texture-object name during
translation, recorded per source texture with every material slot pointer in
`dropped_texture_names` in proof/result/receipt. Preserve_bytes keeps the exact
source bytes/names and records []. Generic recursive material slots include
extension TextureInfos. Their bound image sources (including EXT_texture_webp)
are checked without requiring texture/sampler ordinal equality or a texture
bijection. Raw retained-extension evidence uses the same slot projection; all
non-reference payload data stays exact, including transforms and unknown fields.
Empty/non-string names and extra texture keys remain rejected. v3 staged receipts
require shaped integer indices, non-empty pointer arrays and non-empty names;
non-empty lists on preserve_bytes and old v1/v2 receipts are rejected.

Actual local verification, current code SHA-256
`539e5f7a6ab2422c5846feeac2bae59cfeb599abeca96f87b0a1b813dd7bdf60`:

- `node --test tools/catalog-assets/test_normalize_origin.mjs`: **40 passed**.
  Includes 11 new R4 regressions for Blender-like 4-primitive P/N/UV/I order,
  effective normalized defaults, shared/split/merged references, range and
  count/componentType swaps, unreferenced resources, named texture reorder/dedup,
  extension slots/TextureTransform, WebP source resolution, invalid/retained output
  names, source swaps, common-mode unknown extension loss and v3 receipt failures.
- `node --test tools/catalog-assets/test_*.mjs`: **100 passed, 0 failed/skipped**.
  Full output: `/private/tmp/keyif-a04-r4/node-suite.log`.
- `/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p 'test_*.py'`:
  **50 passed, 0 failed/skipped**; A05/A05b tests actually ran. Full output:
  `/private/tmp/keyif-a04-r4/python-suite.log`.
- Node syntax checks for tool/tests and `git diff --check`: passed.
- Architect approved the concrete plan and narrow slot projection before code.
  Independent code reviewer found **no blocking finding**, independently ran
  **40/40** focused tests and checked SDK equality implementation: Root list skip
  does not skip deep mesh→primitive accessor equality. Canonical comparison code
  is unchanged; no canonical-source replacement was introduced.

Policy audit actually executed:

```sh
rg -n 'getName\(|getObjectByName\(|texture\.name|tex\.name|textures\[|textures\.get' \
  tools/catalog-assets/prepare.mjs tools/catalog-assets/manifest.py apps packages \
  --glob '*.{ts,tsx,js,mjs,py}' --glob '!**/dist/**' --glob '!**/node_modules/**'
rg -n 'getName\(|texture\.name|tex\.name|textures\[|textures\.get' apps/worker/dist/glb.js
```

No glTF texture-object-name lookup found in A01 or app/worker code. The first
command returned only material.getName in convertProxyMeshes.ts and scene
getObjectByName('captured-objects') in the mobile capture test; the compiled worker
command returned no hits. Inspected worker conversion/inspection loops operate on
image bytes and material texture references. This does not remove image names or
material names; SDK Texture.getName is image metadata, distinct from raw
textures[i].name.

Root counts were reused, without server counting: 263 total; **85** named MI2glTF
single-primitive; **34** Blender multi + **1** glTF-Transform multi = **35**
multi-primitive primaries; remaining unnamed singles **10 + 133 = 143**. Up to
**120** can benefit if translation is needed; no actual cohort outcome is inferred.

Changed only the four allowed files: normalize-origin.mjs, its test, README R4
note and this append. Unrelated changes and A05b files were preserved. No server
access/counting/writes, Docker, private data, deployment, commit or push operation.
Tests are local synthetic checks against compiled worker/core 4.5.0; its module
hash differs from the pinned server worker. **Real pinned R4 pilot has not run**
and is the remaining external validation, separately authorized by root.

## R4 review-fix plan (2026-10-24, before pilot v2 preparation)

Apply the task's five review fixes only: exclude every extras subtree from texture
slot discovery; use distinct per-primitive POSITION arrays in the synthetic
Blender-order fixture while retaining its original bounds; add a POSITION-reference
swap rejection and distinct-image texture-order positive; require staged receipt
name-loss evidence to equal its proof; document stricter preserve_bytes preflight.
No approved bound or input contract changes. Run focused checks and independent
review before freezing the tool hash for the separate pilot-v2 wrapper update.

## R4 review fixes implemented and re-reviewed (2026-10-24)

Closed all five items in the task's new Review fixes section. Texture-slot
traversal skips every `extras` subtree without dropping/rejecting valid metadata;
three nested-extras orphan probes reject before decoding. The Blender fixture's
four POSITION arrays now have distinct hashes, remain inside primitive 0's original
bounds and stage correctly; a POSITION-reference swap is rejected. Two distinct
images now positively prove raw texture reorder preserves each material binding.
Staged receipt/proof dropped-name lists must deep-equal, including missing/changed
proof and valid-shaped mismatches. README explicitly documents stricter
preserve_bytes and its upcoming re-pilot check. No approved bounds/contracts changed.

Actual checks before starting the separate pilot-v2 wrapper task:

- Focused normalize suite: **43/43 passed**; independent reviewer also ran **43/43**.
- Full catalog-assets Node suite: **103 passed, 0 failed/skipped**.
- Full Python suite using the detector-data venv: **50 passed, 0 failed/skipped**.
- Syntax/diff checks passed; independent review found no blocker.
- Frozen normalize-origin.mjs SHA-256:
  `43ff198754e5cc724fd857382dfe8acbf45aaf4022791e7fe1a31fbcfa40ed8f`.
- Logs: `/private/tmp/keyif-a04-followup/step1-node.log` and `step1-python.log`.

The same already-approved contracts SHA was read-only verified in both existing
public server copies:
`614fa37d634958840dfe3bafa8cd1903d68cae7857845735dd12a69ed7ee8b7d`.
The pending repo contract file was not edited or substituted. No Docker, server
writes or commit. Pilot-v2 preparation follows separately with this tool frozen.
