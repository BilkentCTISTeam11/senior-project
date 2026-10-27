# CV2-05a5 — Validation: A-09 final-manifest adapter

## Implementation pass (Claude implementation agent, 2026-10-26)

Implemented by a Claude implementation sub-agent under the orchestrator, against
`CV2-05a5-final-manifest-adapter.md` (§3 C1–C10 binding) and the owner decisions of §4 (60012a1, f03b8ef),
plus three relayed owner follow-ups (C1 equivalence-drop rule, no ABO worker-mobile, equivalent-product
references). A's mapping (`A-09-final-manifest-mapping.md`) and the builder
`keyif-mobile-m8/tools/catalog-assets/build-a09-final-manifest.py` were read only; nothing in that worktree was
changed. All tests use **synthetic** records; no real A data, server, DB, Redis, storage, network or fal.ai
access. Not committed.

### Files

New (package `@keyif/catalog-manifest`):
- `src/a09-final.ts` — strict zod schemas for `keyif.a09-final/1` records, `SUMMARY.json`, `COMPLETED.json`,
  `INPUTS.json`; `parseA09Final` (COMPLETED binds exactly A's six output files with matching digests; the
  manifest digest must equal the reviewed literal pin; unknown schema → `a09_schema_unknown`; duplicate
  `sourceId` → `a09_duplicate_source_id`; canonical order; per-field SUMMARY/INPUTS/scale-export
  consistency; output-root record artifacts bound to COMPLETED, all other record artifacts pinned in
  INPUTS); `a09RecordRefs`/`a09ExpectedRefs` (one path pinned to two digests → `conflicting_hash_pin`);
  fixed alias allowlist `validateA09Aliases` and component-wise `a09InspectorPath`.
- `src/a09-adapter.ts` — pure `adaptA09Final(bundle, ctx)` → the three per-source CatalogManifest v1
  manifests + report; tested status vocabulary (`mapA09Status`), flag disposition table
  (`A09_FLAG_DISPOSITION`), `effectiveFixtureKinds`, `proposeDeviationDrops`.
- `src/selection-r3.ts` — `createSelectionRevision3`, `loadSelectionRevision3`, `selectionCounts`.
- `src/reference-dimensions.ts` — `generatorParamAxes` (moved unchanged from the worker converter),
  `roundHalfUpMm`/`roundDimensionsMm`, `referenceDeviation`.
- `src/testing/a09-synthetic.ts` — test-only synthetic bundle builder mirroring A's builder (not exported
  from the package entry, not shipped: tsup builds `index.ts` only).
- `src/a09.test.ts` — 25 tests.

New (worker `apps/worker/src/catalog`): `a09-io.ts` (fail-closed verification + descriptor builder),
`a09-cli.ts` (`a09-descriptors`, `a09-dry-run`), `a09-cli.test.ts` (6 tests).

Changed: `schema.ts` (additive optional fields), `gate.ts`, `index.ts`, worker `cli.ts` (dispatch only),
worker `descriptors.ts` (uses the moved `generatorParamAxes`; behaviour unchanged).

### What each clarification became

- **§1.1 / C7 origin** — record field `originPolicy { policy: 'editor_bbox_bottom_center', a04ReceiptSha256 }`,
  emitted only when A's record has an A-04 receipt. The gate uses `bottom-centre` for every mount only when
  that receipt is bound (same digest, re-hashed artifact); otherwise `origin_policy_unbound`. Records without
  the field keep the M3 role table. `category_role_mismatch` unchanged.
- **§1.2 / C1 scale** — SAM/fixture `approved_nominal` with A's verbatim `basisNote`; the adapter requires
  A's `dimensions` = `scaleBasis.values` = the parsed export row, `evidenceSha256` = the A-06 receipt digest
  (else `scale_evidence_record_mismatch`), and recomputes A's 1 mm decimal half-up rounding from B's own
  inspector bounds (else `scale_rounding_mismatch`). The gate still compares raw bounds with the basis
  (5 %/5 mm), reports `scaleEvidence: owner-approved-measured-not-independent`, and allows `approved_nominal`
  for fixtures only with the measured basis note. The A-06 receipt is a manifest artifact of kind
  `approved_nominal` (only after B re-hashed it). ABO keeps `source_model_extent`, cross-checked against B's
  own `abo-mapped.json` row and digest.
- **C1 reference deviation (owner)** — never blocks. Per SAM/fixture record the adapter reports
  `reference_deviation` / `reference_deviation_gross` (default ratio 0.25, `--reference-deviation-ratio`) per
  reference, and the report lists `equivalents` (other accepted, selected records in the same canonical leaf
  that are not gross-deviant). `proposeDeviationDrops(report)` proposes a revision-3 drop only when an
  equivalent exists, else keeps the record; it is never applied at seed time.
  `referenceDimensions.references[].kind` ∈ `a02_target | generator_params | equivalent_product |
  retired_market_average`; an `equivalent_product` (name, url, sourceKind, dimensions) record is never gross
  and never proposed for a drop.
- **§1.3 / C4 mobile** — `{ derivation: 'worker', reason }` only for `BOUNDS_DRIFT` /
  `MOBILE_DERIVATIVE_FAILED` on fixtures/SAM; `NOT_PRODUCED` → `mobile_not_produced`; no mobile and no reason →
  `mobile_reason_missing`; an A-09 marker without a reason → `mobile_derivation_reason_missing` in the gate.
  ABO is **not** allowed the marker (owner, f03b8ef): the source list is the constant
  `WORKER_MOBILE_SOURCES = [renoda-fixture, renoda-sam3d]`, so an ABO record with `mobile: null` blocks with
  `mobile_missing` as before. The 05a3 descriptor refinement is unchanged.
- **§1.4 / C5 licences** — SAM images = studio + room renders; every `studio_render`/`room_render` must be
  `CC0-1.0` (all sources). A-09 SAM models must carry `LicenseRef-Meta-SAM` (else `model_licence_invalid`) and a
  complete `photoProvenance` with a CC-BY photo licence (else `photo_provenance_invalid`); the photo is credit
  only, never an image.
- **§1.5 / C6 category** — A's slug wins when it is a canonical leaf (mount = A's A-04 anchor); otherwise B's
  mapping (ABO mapped slug, fixture kind table from A's pinned fixture manifests fix2 > fix > base, SAM
  `sam3d-sources` category; `eviye → evye`). With B's mapping, an anchor the role does not allow becomes the
  role default with `mount_overridden`. Every A/B difference is `category_precedence` information. Neither →
  the gate's `category_not_canonical_leaf` (no new code). No anchor → `mount_anchor_missing`.
- **C3 flags / attestations** — tested table: information = `selection_difference`,
  `category_review_vs_sparse_metadata_conflict`, `b_curtain_exclusion_conflict`, `category_missing_from_b`,
  `b_mapped_category_difference`, `b_photo_crosswalk_incomplete`, `mount_policy_conflict`; block =
  `front_not_attested`, `visual_not_checked`, `sam_room_render_pending` and `image_set_pending`
  (→ `images_not_distinct`); `mobile_missing` follows the C4 reason rule (detail must equal
  `mobileMissingReason`); any other flag → `source_flag_unknown`. Front attestation binds to the A-04 receipt
  (`lineageSha256`) and the re-hashed front-view receipt; appearance binds to the re-hashed visual ledger
  (state `pass`, same final primary digest), not the CV2-03 handoff. New record fields: `originPolicy`,
  `referenceDimensions`, `modifications`, `receipts`, `sourceArtifacts`, `photoProvenance`,
  `mobileMissingReason`, `sourceReasons`, `blockers`; `information` accepts the new codes.
- **§1.7 / C9 status** — accepted → `ok`; rejected → `review` + `owner_drop` blocker; quarantined →
  `unknown` if any code is outside the explicit vocabulary (reported under `unrecognisedReasons`), else
  `budget_failed` if a budget code, else `review` if a reviewable code, else `unknown` (evidence gaps only).
- **§1.8 family** — opaque `abo:family:<32hex>` from the frozen registry; A's raw key (NFC) must resolve to the
  same registry entry as the model (`family_key_mismatch`, structural). Non-ABO records must have
  `familyKey: null`.
- **C8 CLI** — `a09-descriptors`: lists the final directory (exactly the six bound files + COMPLETED, else
  `a09_unbound_file`), reads them under the root without symlinks, runs `parseA09Final` with the reviewed
  `--manifest-sha256`, then re-hashes every distinct record reference through the aliases (`--alias-catalog`,
  `--alias-abo`, `--alias-fixtures`, `--alias-sam`, validated before any read; component-wise, so `sam` and an
  existing `sam3d/` never collide). Writes `a09-{abo,fixtures,sam3d}-descriptors.jsonl` and
  `a09-verification.json` (0600, exclusive); exit 2 when any reference failed. `a09-dry-run` repeats the same
  verification, requires B's `abo-mapped`/`abo-families`/`sam3d-sources` to equal A's pinned copies
  (`a09_input_pin_mismatch`; the role table is only reported as `categoryRolesMatchesA`), requires a pinned
  selection (`--selection-sha256`; revision 3 also `--base-selection`), runs the adapter and the existing gate
  and writes registry/manifests/report.
- **C2 selection** — `SelectionSchema.policy` accepts revision 3 (`base {revision, sha256}`, `expectedCounts`,
  `changes[{source, modelId, change, reason}]`). `loadSelectionRevision3` enforces the byte pin, the base
  digest, add/drop validity, exact records and per-source counts from the file. Revision 2 keeps working. No
  `selection-r3.json` was created.

### Decisions where the spec was silent

1. Reason precedence for quarantined records: a reviewable reason wins over pure evidence gaps (e.g. the
   never-prepared SAM items with `a02_fit_failed` + `final_a01_missing` map to `review`, not `unknown`).
2. Hash/bytes mismatch between A's expectation and B's measurement blocks (`hash_mismatch`); triangle,
   texture or bounds differences are information (`source_fact_difference`) because the gate already uses
   B's own numbers and the rounding check covers bounds.
3. Without B inspector facts no A number becomes a fact: no primary/mobile/images, `facts: missing`.
4. A per-record reference that B cannot read is an inspection error (`inspection_<code>`); one never
   re-hashed is `evidence_unverified`; only re-hashed references become manifest artifacts.
5. The mobile record shares the primary's front attestation (the A-06 mobile is derived from the normalised
   primary; A has no separate mobile attestation).
6. Retired market averages (`--retired-nominal`) are reported but never make a record gross.
7. A's ABO `scaleBasis` is replaced by B's own `abo-mapped` values and digest after an equality check.
8. The selection file's own `sourceArtifacts` are carried into the manifests so the existing gate binding
   holds; the selection itself is hash-pinned on the command line.
9. JS `JSON.parse` does not reject duplicate keys (A's parser does); accepted because COMPLETED, the reviewed
   manifest pin and the strict schemas bind A's exact bytes.
10. Runbook update (§2) is not part of this part: the orchestrator should add the `a09-descriptors` /
    `a09-dry-run` commands and the four alias mounts.

### Open hooks (owner decisions, defaulted safe)

- Gross reference ratio: `REFERENCE_DEVIATION_GROSS_RATIO = 0.25` (CLI `--reference-deviation-ratio`);
  information only.
- Revision-3 selection: loader/builder only; the orchestrator writes `selection-r3.json` from the
  authoritative manifest (23 differences, `proposeDeviationDrops`) and pins it.
- ABO worker mobile: closed by the owner (not allowed); kept as a fixed constant, not configuration.

### Bug found during testing

`verifyA09Final` initially stored a digest mismatch in the verification map but not in the report rows, so
`a09-descriptors` exited 0 on a tampered receipt. Fixed (the row now carries `error: hash_mismatch`); the CLI
test covers it.

### Checks (2026-10-26, local)

- `pnpm --filter './packages/*' build` — pass.
- `pnpm -r typecheck` — pass (all packages and apps).
- `pnpm lint` — pass (`eslint . --max-warnings 0`).
- `pnpm -r test` — exit 0: api-client 13, scene-schema 16, catalog-manifest 156 (131 existing unchanged +
  25 new), scene-engine 330, api 279, web 325, worker 165 (6 new), mobile 473 (40 suites); jobs has no tests.

## Review fixes (Claude implementation agent, 2026-10-26)

This section applies every item of `CV2-05a5-review-fixes.md` (security: SAFE WITH FIXES; code: ACCEPT WITH FIXES).
It supersedes the earlier statements on `referenceDimensions.equivalentProduct` in A's schema and on the
selection artifacts being copied into the manifests. Package tests live in
`packages/catalog-manifest/src/a09.test.ts`, under the "review fixes" describe block unless another block is named.
Worker tests live in `apps/worker/src/catalog/a09-cli.test.ts`.

| Item | Code | Tests |
|---|---|---|
| S1 | `A09FinalBundle.completedSha256` is a reviewed literal, checked first (`a09_completed_pin_missing`/`_mismatch`); CLI `--completed-sha256`. Record `sourceArtifacts` must match INPUTS on root, path, digest and kind, and on bytes when both carry it. The one exception is A's `approved_nominal` re-citation of the record's own final A-01 receipt. INPUTS pins `fixtures_base`/`fixtures_fix`/`fixtures_fix2` once each, and every fixture record cites all three (`a09_input_pin_missing`). | "fails closed on COMPLETED…"; "S1: INPUTS pins…"; CLI "refuses the wrong COMPLETED pin…" |
| S2 | The adapter emits `front` only when its evidence digest equals one of the record's own re-hashed render receipts. That receipt is stored as `receipts.frontView`; otherwise the record gets `front_evidence_unbound`. Per-record `sourceArtifacts` now hold only references B re-hashed. The gate's `bound()` requires the reference to be in that list (path and digest) as well as in the run's artifacts. The gate binds front to `receipts.frontView` + `receipts.a04` and appearance to `receipts.visualLedger`. | "S2: front evidence…" (front evidence = primary digest blocks; another record's receipt blocks; lineage, primary and ledger mismatches) |
| S3 | `WebUrlSchema` (http/https) for `LicenceSchema.termsUrl`/`sourceUrl`, generator `termsUrl` and equivalent URLs. | "S3/S9…" (`ftp:` terms rejected) |
| S4 | Null-prototype `dictionary()` accumulators for summary reasons/flags/counts, `unrecognisedReasons`, `flagDispositions`, tallies and `effectiveFixtureKinds`; `Object.hasOwn` for fixture-kind lookup. | "S4: reason and flag codes named like Object members" (`constructor`, `hasownproperty`) |
| S5 | New `strict-json.ts` `parseStrictJson`: `duplicate_json_key` (compared after escape decoding) and `json_too_deep`. Used for manifest lines, COMPLETED, SUMMARY, INPUTS, the scale exports, fixture manifests, both selection loaders (`loadSelectionRevision3`, a09 CLI, and the 05a3 dry-run selection) and the override/equivalent inputs. | "fails closed on COMPLETED…" (duplicate key); "S5/S8…" |
| S6 | `a09-dry-run` adds the facts files (`processed_facts`) and the three pinned fixture manifests (`fixtures:<path>`) to `sourceArtifacts`, and lists the facts artifacts in the report. | CLI "records facts and fixture inputs as evidence…" |
| S7 | `A09_RESERVED_PREFIXES` = `abo`, `control`, `fixtures`, `sam3d`, `a09-missing` → `a09_alias_reserved`. An alias equal to or inside the final directory → `a09_alias_final_dir`; the final directory may still sit inside `catalog`, where A publishes it. A record reference resolving into the final directory → `a09_ref_in_final_dir`. | "root aliases"; CLI "refuses the wrong COMPLETED pin and references into the final directory" |
| S8 | Structural cap of 10,000 per A array, and line depth ≤ 64 (both structural). Output-size caps (`A09_RECORD_CAPS`: images 100, information 64, reasons 64, modifications 32, a03 32, sourceArtifacts 1024) block the record (`a09_record_too_large`) and truncate what is copied. Free JSON fields (flag details, reference dimensions) deeper than 8 block the record (`a09_json_too_deep`) and are not copied. | "S5/S8…" |
| S9 | A path allowlist `^[A-Za-z0-9._/-]+$` (`A09_PATH_PATTERN`) on every A path and alias. The hardlink check of A's tree is the orchestrator's, as a runbook §6 pre-check; the inspector also refuses hardlinks and symlinks on read. | "S3/S9…"; "root aliases" (`c+d`) |
| K1 | `a09-inputs.ts` `loadCategoryOverrides(bytes, sha256)` (hash-pinned, unique ids); CLI `--category-overrides` + `--category-overrides-sha256`. A's leaf replaces B's mapping only for a listed id with the same slug. Any other A leaf that differs from B → `category_override_unreviewed`, and B's leaf is used. A listed slug that differs → `category_override_mismatch`. An unknown listed id → `category_override_unknown` (structural). The real `category-overrides-r3.json` is still to be built from the authoritative manifest (orchestrator). | "uses A's reviewed leaf…"; "K1…" |
| K2 | Gate, A-09 SAM: exactly one `studio_render` and one `room_render` (`sam_image_set_invalid`); any `source_photo` → `source_photo_published`. | "K2…" |
| K3 | An ABO model outside the frozen registry throws `family_unknown` only when accepted. Quarantined/rejected ones are left out of the manifests and listed in `report.excluded`. | "K3…" |
| K4 | The adapter requires every selection artifact to be among `ctx.sourceArtifacts` (path + digest), else `selection_artifact_unloaded`; it no longer copies selection artifacts. The CLI loads each cited file by its recorded path and compares the digest (`selection_artifact_mismatch`). | "K4…"; CLI "binds facts to regenerated descriptors and loads the selection provenance" |
| K5 | Facts files must carry `inputArtifact.sha256` equal to the descriptor JSONL that B regenerates from the verified manifest (`facts_descriptor_mismatch`). Records must be of the file's source (`facts_source_mismatch`). Facts files are `processed_facts` artifacts. | same CLI test |
| K6 | Waived. Tracked note: after revision 3 is frozen (it depends on CV2-05a7: the 13 SAM items and the 2 hobs), pin the revision-3 counts in `selection-policy.ts`/`fixture-policy.ts` and drop revision-2 acceptance in `a09-dry-run`. | — |
| K7 | Specific-code tests replace the vacuous export test. Added: `a09_scale_export_invalid`, `a09_scale_export_unknown_model`, `a09_input_pin_missing`; front lineage and final-primary mismatch; appearance ledger mismatch; ABO with `approved_nominal` (`scale_evidence_record_mismatch` + `scale_basis_invalid`); SAM with `source_model_extent` (+ `scale_basis_missing`); ABO `id ≠ item_id`. The last one comes with a new blocker `upstream_item_mismatch` when A's upstream item differs from B's mapped `item_id`. | "validates the two scale exports…"; "S2…"; "K7…" |
| K8 | `referenceDimensions.equivalentProduct` is removed from A's record schema, which is back to A's exact contract. `loadSamEquivalents(bytes, sha256)` reads the committed `CV2-05a6-sam-equivalents.json` shape (strict, `units: metres`, unique ids). CLI `--equivalents` + `--equivalents-sha256`. The B record carries `referenceDimensions.equivalentProduct` with `evidenceSha256`, plus an `equivalent_product` reference. An id that is not a SAM record → `equivalent_unknown_model`. An equivalent suppresses "gross" for **all** references of that record. | "never marks an equivalent-product…"; "K8…" (the real committed file loads 13 items and pins) |
| K9 | Orchestrator: run `parseA09Final` read-only against the real final-v1 before closing. Risk to watch: S1's kind equality assumes A labels each shared file with one kind across records. | — |
| K10 | `FIXTURE_GENERATOR` moved to `fixture-policy.ts` and re-exported by the worker; photo provenance is https-only; `canonicalLeaves` is shared by `cli.ts` and `a09-cli.ts`; CLI tests use `mkdtemp(join(tmpdir(), …))`. | existing + CLI tests |
| K11 | Runbook `CV2-05a-ai-server-runbook.md` §6: pins, the alias mount table, the hardlink/symlink pre-check, the `a09-descriptors` container command, inspect with the alias mounts, and `a09-dry-run` inputs and stops. | doc |

### Checks after the review fixes (2026-10-26, local)

- `pnpm --filter './packages/*' build`: pass.
- `pnpm -r typecheck`: pass.
- `pnpm lint`: pass.
- `pnpm -r test`: exit 0.
  - catalog-manifest 167 (131 pre-existing + 36 A-09)
  - worker 168 (9 A-09 CLI)
  - api-client 13, scene-schema 16, scene-engine 330, api 279, web 325
  - mobile 473 across 40 suites

## Follow-ups after commit 41a835d (Claude implementation agent, 2026-10-27)

- **K9 read-only parse:** a new CLI mode, `a09-parse` (`--root --final --manifest-sha256 --completed-sha256`).
  It lists the final directory, reads only the bound files, runs `parseA09Final` with both pins and prints
  counts: records, sources, statuses, flag and reason code counts, input pins and distinct references. On a
  structural error it prints one code and exits 1. It takes no aliases, opens no asset and writes nothing.
  `verifyA09Final` now reuses the same `parseA09FinalDir`.
  - Tests (`a09-cli.test.ts`, "a09-parse"): it succeeds with the asset trees removed and the output
    directory left empty; a wrong COMPLETED pin gives `a09_completed_pin_mismatch`; an extra alias flag gives
    `unknown_cli_flags`.
- **Category overrides `winner`:** each entry may set `winner: 'a' | 'b'` (default `'a'`).
  - `'b'` keeps B's mapped leaf and admits the reviewed difference without `category_override_unreviewed`.
    The mount follows the B-mapping rule: the role default, recorded as `mount_overridden`.
  - `'b'` without a B leaf gives `category_override_mismatch`.
  - Tests (`a09.test.ts`, "uses A's reviewed leaf…"): the record keeps `sehpa`, has no unreviewed or
    mismatch blocker and is admitted; the no-B-leaf case blocks.
- **Runbook §6 rewritten for RB1–RB4:**
  - 6.0 session guard (RB1, RB4): repeats §4's image, bundle and digest checks and `command -v timeout`;
    checks each pin separately against `{64}`; requires the `catalog-inspect` tmux session; uses
    `--mount …,readonly` throughout.
  - 6.1 K9 parse of the real final-v1: only `final-v1` is mounted.
  - 6.2 RB3 pre-checks on exactly the four mounted declared roots: symlinks and hardlinks, plus
    credential-name checks that print names only.
  - 6.3 verify + descriptors; 6.4 inspect with the alias mounts.
  - 6.5 (RB2) full hardened `docker run` for `a09-dry-run`:
    - the only writable mount is a fresh `mkdir -m 700` directory;
    - control inputs, facts and each file the selection cites are read-only;
    - `timeout`, with the log written to `$A09_OUT`.
  - All bash blocks pass `bash -n`. Nothing has been run on the server.
  - Not done: RB4's "later" item, tightening `RecordSchema.sourcePhotos[].sourceUrl` (05a3 path), is still
    open.
- **Checks:** packages build, `pnpm -r typecheck` and `pnpm lint` pass. `pnpm -r test` exits 0:
  catalog-manifest 167, worker 170, api-client 13, scene-schema 16, scene-engine 330, api 279, web 325,
  mobile 473.

## K9 — read-only parse of the real final-v1 (orchestrator, ai-server, 2026-10-27 08:02Z)

Bundle `catalog-inspector-97861069c2161d38.cjs` (commit 9244e34, sha256 `97861069…3828`) copied with scp; runbook
6.0+6.1 extracted verbatim into `a09-k9-20261027.sh` (sha256 `488baa17…95d3`) and run in the server's
`catalog-inspect` tmux session (`A09_RUN=20261027T080224Z`). Image `sha256:84202a62…7ac`; pins manifest
`0ae2cb32…1f0f`, COMPLETED `acd6ee7d…379b` (= A's committed HASHES.txt). Result: `a09-parse exit 0`;
records 285 (abo 216, renoda-fixture 36, renoda-sam3d 33); accepted 254, quarantined 27, rejected 4; input pins
4546, distinct references 4526; reasons a02_fit_failed 14, excluded_binding 11, final_a01_missing 30,
scale_basis_missing 28, image_set_insufficient 5, owner_drop_visual_hold 4, legacy/visual/replaced 1 each. The S1
kind-equality risk did not occur. Output `~/catalog-inspect/k9-20261027.out`.
