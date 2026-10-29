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

## R5 implementation plan (2026-10-25; architect amendments 1–4 binding)

Only the six allowed tool/test/README/append files change. Existing architect
review supplies the binding design; perform at most one independent final review.
Translation-only float32 POSITION range equivalence counts distinct accessors;
all other raw/type/coverage/typed/canonical gates remain. Match retained extension
entries one-to-one by location/name and permit only newly emitted top-level
clearcoatFactor:0 / clearcoatRoughnessFactor:0, recording each addition. Keep raw
GLB buffer[0] names exactly, reject names on fallback/other buffers, no drop branch.
Use one 1e-4m preserve-decision constant per language; translated checkBounds and
1e-6 residual remain unchanged. v4 receipts/proof carry count, additions and
preserved_residual (null on translation), with strict shape/action/equality checks
in both tool and wrapper. Diagnose the six original micro-translation failures
locally from existing public sweep copies if available; retain measured errors.
No approved bounds/contracts, Docker, server writes or commits.

## R5 — sweep classes and binding amendments (2026-10-25)

Recipe `a04-editor-origin-v4` implements architect amendments 1–4, which override
the earlier buffer-drop and residual wording. Scope is the six allowed files;
no contract/approved bound change, Docker, server access/write or commit.

- Translation-only POSITION min/max differences are accepted only with equal
  presence/length and finite source/output components satisfying Math.fround(s)===o.
  `position_range_float32_normalized` counts distinct accessors, not components.
  Exact ranges, all non-POSITION rules and accessor metadata/typed proofs remain;
  stale finite ranges not equal to data extents fail. Byte preservation stays exact.
- Retained extension entries match one-to-one by (location, extension name).
  Whole added/removed entries and nested TextureInfo changes fail. The only
  permitted added top-level fields are KHR_materials_clearcoat.clearcoatFactor:0
  and clearcoatRoughnessFactor:0, exactly. Source keys/values stay exact. Each
  allowance is recorded as location/extension/key in spec_default_fields_added.
- SDK 4.5.0 keeps names on referenced buffers and accessor equality follows buffer
  edges even though Root skips the buffer list. Only a non-empty buffers[0].name
  on the non-fallback GLB buffer is accepted; fallback/other buffer names fail
  before decoding. Translation requires a single output buffer and exact raw name
  presence/value. There is no dropped_buffer_names field or loss branch.
- JS/Python PRESERVE_TOLERANCE constants are both 1e-4m. Residual components within
  this take preserve_bytes and are recorded as preserved_residual, equal to the
  proof original residual. Real translations retain the existing checkBounds and
  1e-6 final residual gate; translated receipts require an original residual above
  1e-4 and preserved_residual:null. Scaled/quantized micro-translations can still
  fail closed; measured error is now retained in translated_bounds_error.
- v4 staged receipt and proof count/addition/residual fields have strict shape,
  equality and action checks in both languages. Preservation requires count 0 and
  no added-default records. Old recipe receipts are refused by the wrapper.

Actual verification:

- Normalize focused: **48/48**; wrapper focused: **28/28**.
- Full Node: **108 passed, 0 failed/skipped**.
- Full Python via `/Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p 'test_*.py'`:
  **60 passed, 0 failed/skipped**. A05 tests ran, not skipped.
- Node syntax, Python AST and git diff whitespace checks passed.
- One independent bounded review (no extra architect/reviewer passes, as requested)
  found missing string checks on added-default extension/key fields. Corrected and
  added array-shaped negative probes with identical proof/receipt copies; the
  final full suites above include the correction. No second review was requested.
- Only the supplied architect design and existing local public sweep files were
  used. No full 263-item rerun or pinned R5 pilot is claimed.

Literal SHA-256:

- normalize-origin.mjs: `6b1397fbd7c0f3355682b4a833c8659da1354952aeb461ce2ada5982c5a9b807`
- run-a04-pilot.py: `631fafa879a75b1b79cd166c20f7d8aab374f7c402d79310d63d6a3cafa451d4`

### Six original class-4 files: measured bounds errors

Reproduced the old forced micro-translation using existing hash-verified public
local GLB copies and the local worker, keeping temporary GLBs in memory only.
Named-buffer cases (original class 3) are excluded from this class-4 table. Each
old check fails TRANSLATED_BOUNDS_MISMATCH; R5 takes preserve_bytes with original
source hashes unchanged and measured bounds delta 0. Diagnostic rows are transient
numeric probes, not new production approvals/contracts.

| Source ID | Old translation max absolute bounds error (m) | R5 action | R5 bounds error (m) |
|---|---:|---|---:|
| abo-B07GFRKNBK | 5.1811716027805321e-06 | preserve_bytes | 0 |
| abo-B07J1YW3YT | 2.2867677505478134e-06 | preserve_bytes | 0 |
| abo-B07QHL4LQQ | 6.4340259408692847e-06 | preserve_bytes | 0 |
| abo-B07YBHC881 | 4.9168538518995497e-06 | preserve_bytes | 0 |
| abo-B083YFR99M | 2.6582283183806954e-06 | preserve_bytes | 0 |
| abo-B0842L95PD | 5.570974218133129e-06 | preserve_bytes | 0 |

Evidence: `/private/tmp/keyif-a04-r5/micro-bounds.json`; full logs `node-suite.log`
and `python-suite.log` in the same scratch directory. No GLB output files kept.
A fresh separately approved pinned pilot/full diagnostic sweep remains external;
no existing run label or old immutable pilot directory is reused here.

## R6 implementation plan (2026-10-25; binding amendments 1–6)

Only six allowed files; preserve uncommitted R5. Existing architect amendments
supply reviewed design. Export one strict raw-node comparator, reused by proof
and verifyStage; implement equivalent Python recomputation for the pilot wrapper.
Only translated missing exact-identity TRS keys (numeric === for -0) or scale
within 2^-23 of 1 can pass; SDK 1e-5 constant predicts omissions only. Other fields,
added/changed TRS, matrices and out-of-bound drops remain exact/fail closed.
After measuring source bounds, normalize only recorded near-scale entries on fresh
source document a, then retain unchanged Root.equals/canonical checks. Receipt
verification re-reads/hash-checks source and output and recomputes both records;
proof equality alone never authorizes changes. Preserve path requires 0/[] and
identical bytes. v5 and wrapper fields updated; regression tests pin SDK epsilon,
cover signed-zero identities, bounds hard gate, unrecorded document drift, matrix
rejection and independently forged-but-proof-equal records. No approved bound or
contract changes; no Docker/server writes/commit.

## R6 — node TRS drop proof and verification (2026-10-25)

Implemented binding amendments 1–6 over the uncommitted R5 work; recipe is
`a04-editor-origin-v5`. Only the six permitted files changed; no approved bound,
contract, Docker, server access/write, deployment or commit change.

- Exported strict raw-node comparison permits translated missing TRS only when
  predicted by SDK_IDENTITY_TOLERANCE=1e-5 and separately accepted: exact numeric
  identity for translation/rotation/scale (`-0 === 0`), or scale within 2^-23 of 1.
  SDK tolerance does not authorize translation/rotation drift or larger scales.
  All remaining node properties and present TRS stay exact; added TRS and matrix
  rewrites (including an identity matrix) fail. Byte-preserved nodes stay exact.
- Proof/result/receipt record dropped_identity_trs (property count) and
  dropped_near_identity_trs (node/key/original-value entries). After source metrics
  are computed, only recorded scale entries on fresh source Document a are set to
  [1,1,1]. No comparison tolerance/skip/mask was added; Root.equals and canonical
  comparison remain exact. Unrecorded near-scale Document differences still fail
  FULL_DOCUMENT_MISMATCH. Existing bounds/extents hard gates remain unchanged.
- verifyStage requires accessible source.path, checks its SHA and the staged SHA,
  recomputes records from both raw JSONs and compares both receipt and proof with
  that result. The pilot wrapper independently recomputes from its verified source
  and staged file; bool/float node indices and non-finite values are refused.
  Self-consistent fabricated counts/near lists fail. Preservation requires 0/[]
  and identical bytes; receipt-only agreement cannot authorize a transform drop.
- Wrapper node translation cannot be omitted: changed implies a residual >1e-4m,
  greater than SDK omission tolerance. Existing exact wrapper checks remain; its
  default rotation/scale may already be omitted as before.

Actual verification: **53 normalize / 29 wrapper focused**, **113 Node / 61 Python
full**, 0 failures/skips. Python used the detector-data venv. Syntax and diff checks
passed. The one independent review found no new implementation blocker and
confirmed the strict-bound finding below; no extra review pass was requested.
Tests cover SDK epsilon pin, each identity key, both signed-zero cases,
near-scale recording, rejected near translation/rotation/out-of-bound scale,
writer-added TRS, identity matrix, bounds failure despite an accepted small scale,
unrecorded Root.equals drift and proof-consistent receipt forgery in both languages.
Temporary test source files now provide genuine source evidence for verifyStage.
No full/pinned cohort or server pilot was executed. R5 allowances/tests remain.

Literal SHA-256:
- normalize-origin.mjs: `305600501059292aad286110ffbdb62c33b142001f829346b9fb864ba25a5804`
- run-a04-pilot.py: `56ff5a4dcf28f0c1719c13ea3decc49171e97059a9d9fbd548e6d94c7e3ce717`

### Remaining architect-bound discrepancy (not silently widened)

The task says the 2^-23 bound covers all six observed scales. Actual local public
metadata instead has five entries containing literal **1.00000011920929**, whose
absolute delta is **1.1920928999487046e-7**. The approved bound is
**1.1920928955078125e-7**, smaller by **4.440892098500626e-16**. These five entries
(two on abo-B07B4SC2KW, three on abo-B07B4Z9BS4) are rejected by the literal
inequality. Only the remaining 0.999999940395355 entry fits. Negative regressions
pin this exact decimal case in JS/Python. No fround-on-scale or extra epsilon was
introduced without root confirmation. This is a policy/spec discrepancy, not an
assertion that all 69 sweep failures are resolved.

Evidence: `/private/tmp/keyif-a04-r6/near-scale-literals.json`. Existing local
catalogue JSON metadata only was inspected; no pixels or private roots. Any bound
or representation-normalization change remains a root decision.

Logs: `/private/tmp/keyif-a04-r6/node-suite.log`, `python-suite.log`. Current
literal-hash preparation command is in the README; it requires new upload-v3 and
run-label v3 and was not executed. Existing run directories remain immutable.

## R6 root float32-step decision applied (2026-10-25 00:35)

Supersedes the strict-real-bound finding above. Root explicitly defined acceptance
in float32 space: Math.fround(v) must be exactly one of {1-2^-24,1,1+2^-23}.
Implemented that membership rule in JS and equivalent IEEE-754 float32 pack/unpack
in Python. No other epsilon or relaxation was added. Scale only; exact-identity
translation/rotation requirements, SDK prediction, bounds/Root.equals/canonical
checks, receipt recomputation and original-value recording remain unchanged.
Version remains a04-editor-origin-v5 per the root's narrow R6 continuation.

Regression positives use both decimal neighbours 1.00000011920929 and
0.999999940395355 through normalization, receipt verification and Python raw-node
recomputation. Negatives reject two adjacent float32 steps above AND below 1;
near translation/rotation remain rejected. All six existing local scale records
also passed JS/Python recomputation with their original decimal values retained.
No full/pinned sweep or server execution was performed.

Actual final tests: **54 normalize + 30 wrapper focused** included in
**114 Node + 62 Python full**, zero failures/skips. Python uses the requested
detector-data venv. Syntax/diff checks passed. Current logs are in
/private/tmp/keyif-a04-r6-f32/{node-suite.log,python-suite.log}.

Literal SHA-256:
- normalize-origin.mjs: `3f1d9bdc9263b4fca39b124a5599b6f0ce13f340d4da387b9382b8976aa77c8e`
- run-a04-pilot.py: `8faeeb79a697f295706ce364c84cb502b33f5fc6eae33e26059b4da5f7470906`

README current run command was refreshed with these exact hashes. Only the six
allowed files changed over existing R5/R6 work; no contracts/approved bounds,
Docker, server writes or commit. The earlier unresolved representation issue is
closed by the root decision; real pinned validation remains separately authorized.

## R6 root re-sweep finding: retained TRS -0 (2026-10-25 00:50)

Applied the exact root fix to compareRawNodes: clone both nodes, compare retained
translation/rotation/scale arrays with finite numeric === components, then retain
isDeepStrictEqual for every remaining property. This allows signed-zero formatting
changes inside non-identity TRS only; no epsilon or numeric drift is permitted.
Matrix rewriting is still rejected and all existing bounds/document gates remain.
Drop records and their source/output recomputation are unchanged.

Added a literal-JSON -0 integration fixture for non-identity translation and
rotation and numeric-difference negatives. Direct tests cover retained scale,
strict extras -0/0 rejection and the existing Python comparator's matching retained
TRS behavior. No Python wrapper implementation edit was needed.

Actual verification: **55 normalize / 31 wrapper focused**, full **115 Node /
63 Python**, zero failures/skips; Python used the detector-data venv. Syntax and
diff checks passed. Logs: /private/tmp/keyif-a04-r6-zero/{node-suite.log,python-suite.log}.
The earlier 261/263 result belongs to root's re-sweep; no new full/pinned sweep is
claimed here. No contract/bounds edits, Docker, server access/write or commit.

Literal SHA-256:
- normalize-origin.mjs: `0da96499e5153b5bbd16b2abcf81c8285d3e67c125053c83777d8450fff337c4`
- run-a04-pilot.py (unchanged): `8faeeb79a697f295706ce364c84cb502b33f5fc6eae33e26059b4da5f7470906`

Only permitted files were edited; all existing R5/R6 work was retained. README
current command has the new tool hash and unchanged wrapper hash; not executed.

## R7 hardening plan (2026-10-25)

Only eight listed files; v5 stays because accepted transformations do not change.
Placement origin/floor contact uses imported PRESERVE_TOLERANCE for preserve_bytes,
1e-6 for translation; other placement/bounds checks stay exact. JS verification
reuses existing raw accessor/extension comparators after source-contract hash
binding and source/output hashing. Python mirrors the same reference traversal,
float32 count and retained-extension slot projection/default comparison without
adding host Node/Docker dependencies. Test metadata supplies real contract source
hashes. Reject zero buffers before schema/decoder processing. Pin Python defaults
and three float32 values to actual JS constants. Add forged-but-proof-equal
empty-field negatives, per-action placement tests and pre-read source binding.
No contracts/bounds/server writes/Docker/commit. Run both full suites and one
bounded independent final review.


## R7 implementation and verification (2026-10-25)

Implemented only the eight permitted files. VERSION remains a04-editor-origin-v5;
no accepted transform/bound/contract changes. Placement origin/FLOOR contacts use
the shared 1e-4 only for preserve_bytes, and 1e-6 for translation. verifyStage
rejects mismatched/missing contract input hash before source-path reads, hashes
the source, and reuses compareAccessorUses/compareExtensionPayloads to recompute
R5 records. Python mirrors reference traversal, POSITION float32 normalization,
material slot/image projection (including WebP), and allowed top-level default
additions. Receipt/proof shape and exact equality checks remain. Python compares
recomputed addition records as a multiset (duplicates counted), independent of
JS localeCompare ordering. Zero-buffer sources fail MISSING_GLB_BUFFER before
schema/decoder access. Both Python constant tables are pinned to JS source text.

One independent read-only code review found two P2 parity issues: Python rejected
integral 0.0/0e0 references and lost the sign of literal JSON -0. Both were fixed:
finite integral raw references are converted before indexing (bool still fails),
and strict JSON preserves -0. Regression tests cover accessor/material/texture
and WebP source indices, signed-zero range counts, and invalid numeric references.
No unresolved review findings; no second independent review was requested.

Actual final checks (exit 0):
- node --test tools/catalog-assets/test_*.mjs: 118 passed, 0 failed/skipped.
- /Users/ulasctmac/projects/keyif-mobile/ml/detector-data/.venv/bin/python -B -m unittest discover -s tools/catalog-assets -p 'test_*.py': 66 passed, no failures/skips (A05 included).
- Node syntax checks for the four edited mjs files; Python AST checks for the
  edited wrapper/test; git diff --check.
Logs: /private/tmp/keyif-a04-r7/node-full.log and python-full.log.

Evidence includes positive 50um preserved FLOOR placement, a translated 5um
residual rejection with self-consistent copied output hash/proof, separately
forged-but-proof-equal emptied default records and zeroed range counts in both
verifiers, pre-read contract hash failure with a nonexistent source path, and
zero buffers with decoder read count zero. The initial new placement test used
an incorrect wrapper name; fixed to the actual scene root before final suite.

Final SHA-256:
- normalize-origin.mjs: bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3
- run-a04-pilot.py: 319e987f5f92c9b7a6171a1fbab6d40583843b3c22039e059d72f5aa6ce7e2a3
- check-a04-pilot-placement.mjs: da5d6293ce664c67a84641cad806937aa6c65472358b60dea565261f272a3693
- pending contracts (unchanged): 134cc2df153787cb5ba27d8298d172bf7783577ace98671f0492d12cda1af66a
- approved contracts (unchanged): 614fa37d634958840dfe3bafa8cd1903d68cae7857845735dd12a69ed7ee8b7d

README prepared v3 command updated with current hashes; never executed. No server
access/write, Docker, asset change, commit or push. Existing unrelated untracked
work was retained. The actual pinned server cohort run and numerical/visual QA
remain external gates. An automatic approval check rejected an ambiguous multi-
source copy command before execution; source/target regular-file checks and two
explicit same-name copies resolved it without changing scope or losing files.
