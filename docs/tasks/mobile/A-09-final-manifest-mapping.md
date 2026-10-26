# A-09b final manifest: input contract, field mapping and verification

Implementation specification and B 05a5 mapping, 2026-10-26. Applies Part 2, M1–M6 and the
**Owner directives (2026-10-26 14:50)** and **Owner decision on scale basis (2026-10-26 15:25)**, with the latest owner decisions taking precedence.
Only the new builder, its synthetic tests and this document are delivered. No Part 1 fetcher,
asset edit, A-05c/A-09c implementation edit, deployment, commit or server write is part of this task.

## Decision model

The builder emits all **285** A-08a identities (216 ABO, 36 fixtures, 33 SAM), exactly once,
using `schema: "keyif.a09-final/1"`. Unknown/duplicate input identities, an incomplete universe,
invalid top-level pins and inconsistent selection snapshots are structural failures: exit 1 and
no complete output. A record-level asset/evidence failure quarantines that record, preserving its ID.
Owner drops are rejected even when they also have missing assets.

Policy conflicts are flags, not quarantine reasons: curtain exclusion, reviewed category vs sparse
metadata, B mapped category, B selection, mount policy, missing mobile, and missing exact-hash root
visual review. A missing SAM room render is also a flag when a valid studio image exists.
No SAM source photo is downloaded, opened or placed in `images`. Its original URL/licence/author
remain verbatim in `photoProvenance`, with `changes: "brand logos painted out of the model input"`
and `paintedInputRetained:false`.

Actual budget, origin, scale/dimension, hash, lineage, model/image licence and explicit appearance
failures quarantine. Missing or invalid final A-01 receipt/bounds remains fail-closed. SAM/fixture measured dimensions
are the owner-approved nominal basis under the 15:25 decision; washer needs no A-02 target. Openings, ovens and hobs
remain excluded bindings, including the omitted oak door regardless of its A-08a partition.
The baseline 76 `visual_not_checked` records is printed before assembly and recorded in the summary;
it is not a target output quarantine count. Category-conflict IDs come from A-08a rows, not a literal
count (the current JSON has 10 issue-bearing IDs despite the amendment's parenthetical 9).

`selectedSeed` describes A's proposed selection, independently of acceptance. Owner drops,
replaced/failed predecessors, A-02 numerical failures and excluded bindings are unselected.
An otherwise selected product can be quarantined. B and the owner reconcile the reported selection
difference; the builder never silently changes B's frozen 267.

## Plan and review boundaries

Stages: authenticate the input pack and raw snapshots; index the complete universe; select final
A-06/A-08b receipts and explicitly pinned clock/vanity replacements; verify lineage/assets/renders;
apply source evidence and gates; serialize reports and scale evidence; recheck all read files;
exclusively publish a new directory and completion marker. The architect reviewed Part 2 and the
owner override before implementation. A separate code reviewer reviewed implementation and tests;
its findings on output placement, supplemental render evidence, the omitted door, A-09c linkage,
mandatory texture lineage and per-record malformed scale handling were addressed.

## Paths and input pack

The script uses Python's standard library only. No import-time I/O, network, SSH, subprocess,
Docker, paid API, database, image fetching or model editing exists in it.

Each file reference is `{root, path, sha256}`. `path` is POSIX relative to its declared root; no
traversal, control characters, symlink components or ambiguous overlapping input roots. Incoming
**raw existing receipts** may contain absolute server paths; they must resolve into one of the
explicit roots and are converted to relative references in every emitted record. Do not rewrite raw
receipts to remove their historical paths, because that changes their pinned bytes.

`SUMMARY.json.declaredRoots` lists the aliases; B supplies its own filesystem bindings. `output`
is the new output directory and holds generated scale evidence. The command declares the physical
input-root bindings; no absolute root directory is serialized in the manifest. A new output directory
may be under `catalog`; it cannot already exist, contain an input, or be an ancestor of an input root.
`COMPLETED.json` binds every generated file. A directory without that marker is incomplete and must
not be consumed or resumed.

The root prepares and reviews **one input pack** (`keyif.a09-build-inputs/1`) and pins its SHA256
before execution. This is intentionally explicit: no `latest`, glob discovery, trusting an unpinned
receipt directory, or automatic adoption of concurrent A-05c output. Raw control snapshots may be
staged byte-identically under a new `catalog-assets/a09-20261026/control-v1/` directory by the root.
This implementation task does not stage or create that directory on the server.

Pack shape (all `REF` objects below have `root`, relative `path`, and lowercase 64-hex `sha256`):

```json
{
  "schema": "keyif.a09-build-inputs/1",
  "inputs": {
    "reconciliation": "REF",
    "final_a01": "REF",
    "supplemental_a01": "REF",
    "category_roles": "REF",
    "abo_mapped": "REF",
    "abo_families": "REF",
    "abo_manifest": "REF",
    "sam_sources": "REF",
    "a02": "REF",
    "fixtures_base": "REF",
    "fixtures_fix": "REF",
    "fixtures_fix2": "REF",
    "b_selection": "REF",
    "b_photo_failures": "REF"
  },
  "visualLedgers": [],
  "rootReviewCoverage": [],
  "renderReceipts": {},
  "images": {},
  "a09cReceipts": {},
  "modifications": {},
  "overrides": {},
  "samModelLicence": {},
  "samTermsEvidence": "REF",
  "metaLicenceUrl": "https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE",
  "falTermsUrl": "https://fal.ai/legal/terms-of-service"
}
```

The string `REF` is explanatory, not a valid runtime value. The required input names map to:

| Input | Existing raw artifact / format |
|---|---|
| reconciliation | A-08a evidence-reconciliation JSON; `rows`, `summary` |
| final_a01 | `catalog:a06-20261025/results-v1/run-01/results.jsonl` |
| supplemental_a01 | `catalog:a08b-20261025/final-a01-v1/results/run-01/results.jsonl` (verify actual wrapper output path before pinning) |
| category_roles | B's frozen `category-roles.json`, category-keyed object |
| abo_mapped | B's `abo-mapped.json` array, keyed by `id` |
| abo_families | B's `abo-families.json`, raw family key → upstream item IDs |
| abo_manifest | `abo:out/manifest.jsonl`, keyed by `id`; all listed `images` are B's photo list |
| sam_sources | B's exact `sam3d-sources.json`, keyed by `name` |
| a02 | `catalog:a02-20261023/batch33-results-e1/results.jsonl` |
| fixtures_base | `fixtures:manifest.jsonl` |
| fixtures_fix | `fixtures:manifest-fix.jsonl` |
| fixtures_fix2 | `fixtures:manifest-fix2.jsonl` |
| b_selection | Root-reviewed projection `{"sourceIds":[...]}` of the frozen B selection; exactly 267 unique IDs (212/29/26) |
| b_photo_failures | Root-reviewed projection `{"sourceIds":[...]}` of B's rehearsal failure list; preserve all reported IDs, even those outside A |

B selection identities use A's `sourceId` form: `abo-<model id>`, `fixture-<name>`, SAM `<name>`.
Pin the source B artifacts used for projections in the reviewed control package. Do not replace B's
list with A's proposed selection or fabricate its 43 photo-failure IDs. The summary gives the actual
failure-list count and unmatched IDs.

`visualLedgers` accepts the actual A-03/A-07 JSON ledger shape: `{rows:[{source_id,
primary_sha256,appearance_decision,...}]}`. Decisions `pass` / `pass_contact_sheet` count as pass
only at the chosen final primary SHA256. An explicit same-hash `hold` / `fail` wins over a pass.

The 2026-10-24 root Markdown review can be bound without inventing a new review. Each
`rootReviewCoverage` entry is `{review:REF, renders:[REF,...], holdSourceIds:[...]}`. The root
explicitly enumerates the actual render receipts covered by that review and its unresolved holds;
the script derives per-item primary hashes from those authenticated receipts. This is a projection
of the reviewed coverage, not a blanket pass inferred from a date. Include the later fix/E3 sections
only with their actual receipts and exceptions. An old reviewed primary hash is not a pass for a
translated/repacked/new primary. Keep A-07 and the A-08d decision evidence as appropriate.

`renderReceipts` maps source ID to `[REF,...]` and overrides the stale A-08a render references when
needed. In particular provide the exact-hash receipts for `abo-B00BBDF500` and `washer-front-white`,
whose A-08a facts predate A-08b. Each receipt must identify the item and selected primary SHA256;
all view files are rehashed. Receipts remain evidence-only, not implicit visual passes.

`images` maps source ID to image objects with `path`, `sha256`, `bytes`, `width`, `height`, `role`
and a complete licence object. The existing raw image path may be absolute within a declared root.
Fixture images are the effective manifest's studio and room outputs (fix2 > fix > base).
SAM `images` contains only its studio render. Render licences must be `CC0-1.0` / `Renoda`.
Only PNG/JPEG are supported; sizes are read from file headers and compared with metadata, files are
hashed, image bytes are capped at 32 MiB and dimensions at 100 million pixels.

`a09cReceipts` maps SAM source ID to the pinned A-09c `receipt.json`. The builder reads the current
A-09c fields (`source_sha256`, `image_path`, `image_sha256`, dimensions, licence, author,
`source_hash_unchanged`, `model_unchanged`, `status: rendered_pending_review`) and requires the
source hash to equal its final primary. The room image is assembled automatically from that receipt.
A room image supplied directly in SAM `images` fails closed. An omitted A-09c entry yields
`sam_room_render_pending`; a present but corrupted/mismatched receipt is a genuine failure.

`samModelLicence` is a complete model-licence object; use SPDX-compatible
`LicenseRef-Meta-SAM` for the custom terms, not CC0 or the input-photo licence. The object carries
`id`, `termsUrl`, `author`, `sourceUrl`, `changes`, `attribution`. `samTermsEvidence` pins
`A-SAM-provenance-sources-2026-10-26.md`; preserve the endpoint, Meta licence, fal service terms
and API supplement links in the reviewed provenance. The builder does not infer individual legal
clearance from the endpoint's commercial-use label. Missing provenance/terms fails closed.
Other licences use `CC-BY-4.0`, `CC-BY-2.0` and `CC0-1.0`.

`modifications` maps source ID to `[{kind,receipt:REF,note}]`. A-05 is mandatory for
`abo-B07Y2C57KD` and `abo-B082MY2MX3`; A-05b for `fridge-combi`. The modification receipt's output
hash must tie to the pre-A-04 A-01 primary. Every normal record also includes the authenticated
A-04 translation/preservation receipt. Preserve original licence attribution and describe edits.

`overrides` accepts only the actual clock `abo-B076VG6LF3` and vanity `abo-B07B4SC2KW`:

- Clock: `{a01:REF, render:REF, modification:REF}`. Requires new A-05c primary, distinct new mobile,
  new exact-hash render, the A-05c edit-receipt digest in A-01 metadata, raw/typed-data proof, source
  tie to A-06 and explicit exact-new-hash visual pass. Otherwise `visible_brand_mark`.
- Vanity: `{a01:REF, render:REF, modification:REF, marker:REF}`. Requires the literal experimental
  primary `0f1c8ba80679ec5d4ac0b68d89996ae1cfd67c721ffdbd57503a2b7941faa06b`, experiment completion
  marker, summary, snapshot/tool pins, A-06 parent, A-01 lineage, exact-hash render and visual pass.
  Raw primary comparison allows only lexical MASK→BLEND changes consuming JSON padding, with
  identical file/chunk headers and BIN. The promoted mobile must also contain BLEND materials.
  The two experiment products are not confused with two materials in one product: actual vanity
  has one material. Verification accepts the changed-material set and proves every other byte.
  On any failed promotion gate, A-06 remains selected with `glass_invisible`/specific failure reason.

## Scale and photo evidence

ABO dimensions remain unrounded final primary bounds: x → width, z → depth, y → height in metres.
ABO `scaleBasis` remains `source_model_extent` from `abo-mapped.ext` [x,y,z], with the same source
snapshot hash and 5% / 5 mm tolerance behavior.

For SAM and fixtures, `dimensions` is the final primary's measured A-01 bounds extent rounded to
1 mm (decimal half-up, per axis; x → width, z → depth, y → height). Raw bounds are retained.
`scaleBasis` is exactly `kind: approved_nominal`, `values: <the same rounded dimensions>`,
`evidenceSha256: <the verified individual final A-01 receipt hash>`, and
`basisNote: "owner-approved 2026-10-26: product dimensions = final model measured size"`.
The tolerance gate compares **raw bounds** with the basis values, retaining 5% / 5 mm. It is not a
comparison of two copies of rounded output. Invalid/nonfinite/degenerate dimensions, including
positive extents that round to zero, remain genuine failures; no clamping or upscaling occurs.

A-02 `target_dimensions` is preserved verbatim as `referenceDimensions.a02Target` when present.
Effective generator `params` is preserved as `referenceDimensions.generatorParams`, retaining
fix2 > fix > base precedence. Neither old nominal-target mismatch nor body/bracket/frame differences
are active scale failures. No A-02 target is required for washer-front-white. A missing/broken final
receipt or primary still blocks a measured basis; existing hash/lineage/asset gates are retained.

The builder emits `sam-approved-nominal.json` and `fixture-approved-nominal.json`, both in B's
`ScaleEvidenceInputSchema` **approved_nominal** shape, with source/modelId/values and owner-decision
provenance. The former generator-params export is no longer emitted as active scale evidence.
Each record cites its final A-01 receipt as a source artifact with `kind: approved_nominal`, and also
cites the corresponding generated export by its own hash. The record's `evidenceSha256` is the
**receipt** hash, not the export hash. Reference targets/params remain in the main manifest.

`SUMMARY.json.information.ownerApprovedMeasuredScaleBasis` and the human report enumerate the
changed SAM/fixture IDs and counts as information, not flags or quarantine reasons. These dimensions
are model measurements approved by the owner, not manufacturer measurements.

**Exact photo-list rule:** A uses only the photos enumerated for that ID in the pinned A-08a
inspected photo contract; B uses every `images[].file` in the pinned `seed-abo/out/manifest.jsonl`.
These lists are compared, never merged. A photos are rehashed against their inspected pins and
validated for size and licence. For B's comparison-only list, the first observed file digest is
labelled `b_photo_crosswalk_observation`, retained and rechecked; it is not promoted to acceptance
evidence. The per-ID crosswalk reports both lists, B photo hashes/dimensions, distinct eligible
counts, list equality and B's rehearsal-failure membership. Unknown B IDs remain explicit.
Distinct means distinct SHA256, with short edge >=800. No upscaling or substitution occurs.

## B 05a5 field mapping

| A field | B mapping / owner responsibility |
|---|---|
| `schema` | A-owned schema, not `CatalogManifest`; adapter validates then constructs B schema |
| `sourceId`, `source`, `modelId`, `upstreamItemId` | Stable source identity; preserve actual upstream ABO item ID |
| `status: accepted` | B `sourceStatus:ok`; carry flags, run B gates; does not authorize import |
| `status: quarantined` | B `review` for reviewable failure, `budget_failed` for numeric budget failure, `unknown` for incomplete/corrupt evidence; preserve reason codes |
| `status: rejected` | Unselected; B `review` or `unknown` with owner-drop exclusion, never `ok` |
| `flags[]` | Report all codes/details; policy conflicts do not demote A acceptance |
| `selectedSeed` | Proposed A selection, independent of status; compare with B's frozen selection; B/owner revise explicitly |
| `familyKey` | Raw family key, NFC only; B derives/looks up opaque `abo:family:<32hex>`; never use raw as B registry key |
| `categorySlug`, `mount`, `role` | Reviewed category and A-04 anchor; SURFACE only if category role mounts includes surface; B policy conflicts reported |
| `originPolicy` | `editor_bbox_bottom_center` with pinned A-04 receipt; B adapter dispatches explicit origin policy |
| `primary`, `mobile` | Relative root/path plus verified hash, bytes, triangles, texture and bounds; never copy primary into mobile |
| `mobileMissingReason` | `BOUNDS_DRIFT`, `MOBILE_DERIVATIVE_FAILED` or `NOT_PRODUCED`; B chooses derivation/admission, no fake path |
| `images` | Roles exactly catalogue_photo/source_photo/studio_render/room_render; bytes/licence/attribution retained; no SAM source photo |
| `dimensions`, `scaleBasis` | Values in metres; SAM/fixture basis cites the final individual A-01 receipt; B may adopt the separately hash-pinned approved_nominal exports |
| `licence`, `photoProvenance`, `generator` | Keep model terms separate from original-photo rights and generated render CC0 |
| `attestations.front`, `attestations.appearance` | Evidence SHA, source/final primary SHA and A-04 lineage retained; a coordinate-view filename alone is not semantic approval |
| `modifications`, `receipts`, `sourceArtifacts` | Preserve full pinned provenance and change attribution |

## Run command — prepared, not executed against production

After the root stages/reviews the tool and input pack, set `A09_INPUTS_SHA256` to the **reviewed
literal pack digest**, not a fresh digest silently calculated at execution time. The input pack and
its control snapshots must already exist. New output parent `a09-20261026` must exist; `final-v1`
must not exist. Physical paths below are server command arguments only.

```sh
python3 -B /home/ulas/catalog-assets/a09-20261026/tools-reviewed-v1/build-a09-final-manifest.py \
  --root catalog=/home/ulas/catalog-assets \
  --root abo=/home/ulas/seed-abo \
  --root fixtures=/home/ulas/seed-fixtures \
  --root sam=/home/ulas/seed-sam3d \
  --inputs /home/ulas/catalog-assets/a09-20261026/control-v1/build-inputs.json \
  --inputs-sha256 "${A09_INPUTS_SHA256:?Set the reviewed literal input-pack SHA256}" \
  --output-root /home/ulas/catalog-assets/a09-20261026/final-v1
```

Replace `--output-root ...` with `--check` for a fully read-only server preflight. No server command
in this document was executed as a builder run. This preparation does not supply a fabricated live
input-pack digest or claim that production records passed. The final files are:
`final-manifest-v1.jsonl`, `SUMMARY.json`, `INPUTS.json`, the two scale evidence JSON files,
`A-09-final-manifest-report.md`, and `COMPLETED.json`. The summary contains the manifest digest for
subsequent authorized recording under `docs/tasks/mobile/`; this task makes no commit.

Local verification:

```sh
python3 -B -m unittest discover -s tools/catalog-assets -p 'test_a09_final_manifest.py' -v
```

57 synthetic tests pass: complete 285-ID assembly and CLI read-only mode, uniqueness, budget/hash/
lineage/dimension/scale gates, effective fixture-reference precedence and owner-approved measured scale, policy flags, pending SAM
room image and bad A-09c linkage, missing mobile, owner drops, bindings, prior exact-hash review,
clock and vanity successful chains and failure cases, photo crosswalk, path confinement/symlinks,
late mutation, exclusive output and completion hashes. Production manifest assembly and manual
visual/phone QA have not been run.

## Independent review follow-up — 2026-10-26 15:20

Fixes 1–4 remain implemented. The subsequent 15:25 owner decision supersedes the old scale-basis
rules and resolves target/body-size mismatches through measured nominal evidence, as specified
in the scale section above. All unrelated asset, licence, lineage and clock gates remain active.

- `attempt` catches `AttributeError` as a record-level `evidence_invalid`; `main` returns a concise
  exit-1 failure instead of a traceback for an invalid top-level object.
- A-05/A-05b/A-05c texture receipts must have the actual successful producer status
  `edited_evidence_only`, `terminal:true`, `raw_comparison.pass:true`, and `typed_data.pass:true`.
  A correct output hash alone does not establish a successful modification receipt.
- Every present mobile must have a different SHA256 from its primary. This also applies to promoted
  clock/vanity candidates; violations carry `mobile_equals_primary`.
- Clock paths must start with the exact component `a05c-20261026/` under the same declared root as
  their A-06 parent. Prefix lookalikes and nested substring matches are rejected. Primary, mobile,
  inspection, render and edit receipt paths are checked.

When the `catalog` root is declared, the clock defaults to the landed v2 evidence in `CLOCK_V2`.
An explicit clock override in the input pack still takes precedence and must pass the same gates.
The v2 pin values were read from public catalogue metadata only; no builder run or server write
was performed for this follow-up.

| Artifact relative to `catalog` | SHA256 |
|---|---|
| `a05c-20261026/render-v2/final-manifest-v2.jsonl` | `1c1130108d1df99b605017bd3222cee927618e44ffbb61b0147870e15f294afd` |
| `a05c-20261026/inspection-v2/run-01/abo-B076VG6LF3/receipt.json` | `aff783b777a457cd1e0cefe31a1f9a2575d7b6bb43d83b34240b332d64c1755e` |
| `a05c-20261026/edit-v2/abo-B076VG6LF3/receipt.json` | `f418bcfa49858eec20ebd59b1d33d39a032e742e9816bbb217c5cce1bf620ed8` |
| `a05c-20261026/render-v2/abo-B076VG6LF3/receipt.json` | `e06128101dacee1381fea305cf06a6c1679cafb14e3f2f7374faeaba068bee6b` |
| `a05c-20261026/inspection-v2/run-01/abo-B076VG6LF3/primary.glb` | `81b1649bd7770bce9ea1bc1f492a6b00d4e1b91b170dade4e71ffdef8c10bbd7` |
| `a05c-20261026/inspection-v2/run-01/abo-B076VG6LF3/mobile.glb` | `808aae3cbc2c11dd7963e5eb6e6c03499dcfc20b98a5104a1073a72ffd8baa88` |

The manifest's source, inspection/edit/render references and exact primary/mobile objects must
match the pinned v2 receipts. Its `visual_pass:false` is an execution flag; the subsequent root
review is a separate authenticated attestation. Stage the byte-identical
`A-05c-clock-brand-task.md`, including **Root run v2 result and visual decision**, under
`catalog:a09-20261026/control-v1/A-05c-clock-brand-task.md`. Its reviewed SHA256 is
`9d87d2e709946ac441ce3cf8661bffc4c07bf41fe611b89f825afded860243a0`.
The pack may specify `clockRootReview:REF` at a different declared location, but the reviewed digest
must match. No blanket pass or mutable current document is silently substituted.

The landed A-05c inspection metadata has `a05c_lineage` but no `a04_lineage`. The verified edit
source ties it to A-06; the builder inherits the existing A-06 A-04 reference without editing either
receipt. The root pass is attached specifically to the new v2 primary hash and cited in `visual`
and the appearance attestation. The run command above is unchanged.

Local verification after the 15:25 follow-up: **57/57 synthetic tests passed**. Added malformed-object handling,
terminal/status/raw/typed-proof failures, same-bytes mobile rejection, misleading clock prefixes,
the real v2 metadata shape without A-04, default v2 pins and the root visual-review digest binding.
No production assembly or commit occurred.


## Owner scale decision implementation — 2026-10-26 15:25

The architect reviewed the measured-basis specification before implementation. Tests now cover
washer without targets, old SAM target mismatches retained only as reference, effective fixture
params retained despite outer-size mismatch, decimal half-mm boundaries and xyz mapping, raw bounds
preservation, final receipt SHA binding, degenerate bounds rejection, deliberately mismatched basis
failing the raw-bounds tolerance gate, corrupt final receipt rejection, unchanged ABO basis, and
both schema-compatible nominal exports with hash-linked receipt/export artifacts and informational
report entries. The former unused generator scale converter and its obsolete gate tests were removed.
No server execution or commit occurred.
