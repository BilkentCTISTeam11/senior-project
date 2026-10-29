# CV2-05f1b validation: gate profile adapter and golden 3-record fixture

Date 2026-10-28, branch `feature/catalog-v2-next` (stacked on `feature/catalog-v2`, PR #27). Spec: `CV2-05f-bulk-abo-pipeline.md`
(rev with F1-F19), row 05f1b, §4.1, §4.2, §4.4; `CV2-05f-architect-review.md` F1, F7, F16; `CV2-05v-product-variants.md` §7.
Scope: `packages/catalog-manifest` (gate, schema, adapter, additions merge, selection r4 loaders, tests, golden fixture) and the worker
a09 CLI wiring (`apps/worker/src/catalog/a09-{cli,io}.ts`). Not touched: the 05f1 Python tools, `apps/api`, `docs/tasks/catalog/assets/`,
`CV2-03-assets-handoff.md`, dev servers, tmux panes, the `keyif-catalog` bucket. No DB write, no network, no ai-server, no R2, no
`prisma generate`, no commit. `packages/catalog-manifest/dist` was **not** rebuilt (see "How the worker was checked").

## 1. What was built

| item | where |
|---|---|
| `evaluateGate(..., options?: {profile, bulkIds, policySha256})`: `'strict'` default, `'bulk-abo-1'` only for the ids in `bulkIds`, unknown profile / inconsistent options throw (`gate_profile_unknown`, `gate_profile_options_invalid`, `gate_bulk_source_invalid`, `gate_bulk_record_missing`) | `src/gate.ts` |
| Bulk rules: appearance must be absent, `numeric_gate_only` information with the pinned policy digest must be present (`numeric_gate_marker_missing`); front bound to a `front_screen_receipt` artifact with `basis: numeric_front_screen_v1`; any visual ledger / render receipt / appearance is `profile_evidence_mixed`. Strict refuses numeric evidence (`front.basis`, receipt kind `front_screen_receipt`, `numeric_gate_only` information) with `profile_evidence_mixed`. Report: `evidencePolicy.bulkProfile` only when a bulk id exists | `src/gate.ts` |
| `FRONT_SCREEN_RECEIPT_KIND`, `FRONT_SCREEN_BASIS`, optional `basis` on `AttestationSchema`, information code `numeric_gate_only` | `src/schema.ts` |
| A09 record: optional `attestations.front.basis` + `reviewer` (both or neither; reviewer must match `NUMERIC_GATE_REVIEWER_PATTERN` = `^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$`, so no human-looking reviewer can be carried) | `src/a09-final.ts` |
| `mergeA09Additions`, `BULK_REVIEWED_PINS`, `BulkReviewedPins`, `parseSiblingOfSeeded`, `BULK_INPUT_KINDS`, `bulkReportBlock`, `additionsArtifacts` | `src/a09-additions.ts` (new), `parseA09Bundles(bundle, supplement?, additions?)` in `src/a09-supplement.ts` |
| Adapter: profile per additions record; `A09_BULK_FLAG_DISPOSITION` (`visual_not_checked`, `numeric_gate_only`, `front_unscreened`, `category_pt_conflict` are information only under bulk); `numeric_gate_flag_invalid`, `profile_evidence_mixed` blockers; front evidence from `front_screen_receipt`; `report.bulk` (absent in strict-only runs) with the per-bundle `numericGateOnly` line | `src/a09-adapter.ts` |
| Vocabulary additions (C9 lists, tested): review `category_cap_exceeded category_not_canonical_leaf front_suspect_flipped images_near_duplicate mount_default_conflict mount_geometry_suspect owner_drop_family role_unsupported scale_basis_mismatch scale_outlier`; budget `budget_failed`; evidence `file_missing`; `category_pt_conflict` as information flag | `src/a09-adapter.ts` |
| `loadSelectionR4Bulk` (existing `SelectionSchema`, no `policy`, r3 unchanged + anchors, cites r3 file sha, siblings never anchors), `loadSelectionR4Families` (`families[{productKey, anchor, members}]`, `staged`, pinned rule text, derivation digests, anchor re-derivation from gate rows), `compareAnchorRows`, `deriveBulkAnchor`, `anchorRows`, `bulkGateOptions` | `src/selection-r4.ts` (new) |
| Worker CLI: `--additions DIR --profile bulk-abo-1 --additions-manifest-sha256 --additions-completed-sha256 --additions-sibling-of-seeded` (all modes), `--selection-r4 --selection-r4-sha256 --selection-r4-families --selection-r4-families-sha256 --dry-run-report` (dry-run). `--profile` is required with `--additions`, forbidden without (`strict` allowed); the additions bundle is read with a 256 MiB cap | `apps/worker/src/catalog/a09-cli.ts`, `a09-io.ts` |
| Golden 3-record fixture and its generator | `src/fixtures/bulk-golden-v1/*`, `src/testing/bulk-synthetic.ts`, `src/bulk.test.ts` |
| Tests | `src/bulk.test.ts` (32 tests incl. the scale test), `apps/worker/src/catalog/a09-cli.test.ts` (+4) |
| `.prettierignore` entry for the golden directory (files are pinned by sha256) | `.prettierignore` |

`manifest.test.ts`, `a09.test.ts`, `r3-freeze.test.ts` are byte-unchanged (`git diff HEAD` over the three files is empty) and pass.

## 2. The shared contract (golden fixture, owned by 05f1b, consumed by 05f1)

Directory `packages/catalog-manifest/src/fixtures/bulk-golden-v1/` is a complete, `parseA09Final`-valid additions bundle of three ABO
records (`B0000000A1` accepted; `B0000000A2` quarantined with **all eight** new reason classes, a vocabulary-coverage record rather than a
realistic single-reason one; `B0000000A3` accepted with the information flags `front_unscreened` and `category_pt_conflict`) plus
`sibling_of_seeded.json` and `GOLDEN.json` (names, pins, referenced files, expected outcomes). It is generated by `src/bulk.test.ts`
(`UPDATE_BULK_GOLDEN=1 pnpm vitest run src/bulk.test.ts` rewrites it; the default run compares byte for byte). Names fixed there:

- every bulk record: `selectedSeed:false`, `visual:{state:'not_checked',ledger:null}`, no `attestations.appearance`, `receipts.a03:[]`;
  flags `numeric_gate_only` (detail `{profile:'bulk-abo-1', policySha256}`) and `visual_not_checked` (detail `null`);
- `attestations.front` = `{value:'+Z', evidenceSha256 (= sha256 of the front-screen receipt file), sourceSha256, finalPrimarySha256, lineageSha256 (= A-04 receipt sha), basis:'numeric_front_screen_v1', reviewer:'numeric-gate:cv2-05f-front-features-<12 hex>'}`;
- `sourceArtifacts` of kind `front_screen_receipt` (root `catalog`, one file per id whose exact bytes are the S1f feature row, so its sha equals the A-04 contract's `view_receipt_sha256`);
- `INPUTS.json` of the additions bundle: one entry each of kind `bulk_profile` (policy file sha), `bulk_candidates` (`candidates-v1.jsonl` sha), `bulk_sibling_of_seeded`, none in the `output` root; the three fixture manifests and every non-output record artifact must also be pinned (`parseA09Final` rule). Entries shared with final-v1 (fixtures, `abo_mapped`, `abo_families`, ...) must repeat the **identical** root/path/sha/kind, otherwise the union holds two entries of a kind and `a09InputSha256` returns `undefined` (`a09_input_pin_mismatch`);
- `sibling_of_seeded.json` = `{"schema":"keyif.cv2-05f-sibling-of-seeded/1","modelIds":[sorted unique ids]}`;
- `selection-r4-bulk.json`: plain `SelectionSchema` (no `policy`), `sourceArtifacts` cites the r3 file (kind `selection`, path = the path passed as `--selection`, sha = the r3 pin), `records` sorted; `selection-r4-families.json`: see `SelectionR4FamiliesSchema` (`productKey` = `abo:family:<32 hex>` registry key, `anchor`/`members`/`staged[].modelKey` = `abo:model:<id>`, members sorted, ≤ 40).

## 3. Strict path byte-identical (acceptance)

Script: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/strict-proof.ts`
(run with `apps/worker/node_modules/.bin/tsx` from `packages/catalog-manifest`, imports the working-tree `src/index.ts`). Real inputs:
S-run `report.json` (`.../scratchpad/05a7d-S2/back/report.json`, identical to `~/catalog-scratch/cv2-05b-3/in/report.json`), the S-run
`manifests.json` (`~/catalog-scratch/cv2-05b-3/in/manifests.json`), `selection.json` r3 + `selection-r2.json` base, `category-roles.json`,
`catalog.json` (`.../05a7d-S2/inputs/`). The gate is recomputed with the current code and the S report is rebuilt as
`stableJson({gate, adapter, inputPins, processedFacts})`:

```
realReportSha256            7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9
manifestsSha256             2d1b38d1ba0c937a4b6d85bb49b8de68f2b9465c77da8a24b3e168c8ce2eb749
selectionSha256             7e78ed6c3c40a8099bcc819c6781084a37376637a0f4fd3210faaa17b05dc9fc
rolesSha256                 2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9
default options  : gateBytesEqualReportGate true, gateSha256 b157702469abf2d35f393ce79f54bf754b199a6b11687bbf02f9fbaa79eb5d7a,
                   rebuiltReportSha256 7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9, equalsPin true,
                   totalRecords 285, admitted 267, selectedCount 267, seedAdmissible true, hasBulkKeys false
{profile:'strict'}: identical to the line above
storedReportReserialisedSha256 7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9
```

The recomputed gate sha equals `gateSha256` embedded in `src/seed-data.ts` and `pnpm seed-data:check` exits 0. (`CV2-05h-validation.md`
abbreviates the gate sha as `b1577024…7d5a`; the full value ends `…5d7a`, a typo in that abbreviation.)

Limit of this proof: the adapter half of the S run (`adaptA09Final` over A's final-v1 bundle, supplement and the server facts) cannot be
re-run locally because A's bundle and the inspector facts live on the server. The adapter's strict path is covered instead by the untouched
`a09.test.ts` (197 tests across the three files pass), and the new mixed-run test: gate record, adapter row **and** manifest record of every
seed-style record are byte-identical (`stableJson`) between a strict-only run and a mixed run (strict base + bulk additions); a strict-only
report carries no `bulk` key and its `evidencePolicy` keys are exactly the old four.

## 4. Checks (exact)

```
packages/catalog-manifest  pnpm typecheck                         exit 0
packages/catalog-manifest  vitest run                             Test Files 8 passed (8); Tests 286 passed (286)
packages/catalog-manifest  vitest run manifest/a09/r3-freeze      Test Files 3 passed (3); Tests 197 passed (197)   (files untouched)
packages/catalog-manifest  node scripts/generate-seed-data.mjs --check   exit 0
eslint packages/catalog-manifest apps/worker/src/catalog --max-warnings 0   exit 0
prettier --check (all changed/new .ts files)                      All matched files use Prettier code style!
git diff --check                                                  exit 0
apps/worker typecheck (scratch tsconfig, see below)               exit 0
apps/worker vitest run (all)                                      Test Files 24 passed (24); Tests 297 passed (297)
apps/worker vitest run src/catalog/a09-cli.test.ts                21 passed (17 existing + 4 new)
```

### How the worker was checked

The worker resolves `@keyif/catalog-manifest` through `packages/catalog-manifest/dist`, which is git-ignored and may be watched by the
running dev API. To obey "do not touch the dev servers" `dist` was **not** rebuilt (its mtime is still `Oct 28 10:28`). Instead
`npx tsup --out-dir <scratchpad>/cm-dist` built the package (ESM, CJS and d.ts; the build itself succeeded, which also exercises the
tsup/DTS config) into the scratchpad, and
`<scratchpad>/tsconfig.worker-scratch.json` (path mapping to those d.ts) and `<scratchpad>/vitest.worker-scratch.config.mjs` (alias to
that build) were used for the worker typecheck and tests. Anyone running the worker normally needs `pnpm --filter @keyif/catalog-manifest build` first.

## 5. Scale test (synthetic 7,300 additions, F7)

Part of the default suite (`bulk.test.ts`, 10 % of them quarantined with `scale_outlier`, 2 records per family, no real assets);
`BULK_SCALE_REPORT=<file>` writes the figures. Measured on this Mac (Node under vitest):

```
records 7300   adaptA09Final (parse bundle + merge + adapt) 1211 ms   evaluateGate 292 ms   stableJson of manifests + report 444 ms
manifests.json 75,244,032 bytes   report.json (gate + adapter) 30,502,128 bytes   RSS 1205 MB (growth 809 MB)
gate: 6,570 + 3 admitted, 730 + 2 blocked; unrecognisedReasons {}
```

One synthetic record is about 5 KB of JSONL (golden records: 5,089 / 5,233 / 5,224 bytes), so `final-manifest-v1.jsonl` for 7,299 records is
about 37 MB, above A's 32 MiB per-file read cap (`A09_READ_CAP`). That would have broken the real bundle read; additions are therefore read
with `A09_ADDITIONS_READ_CAP` = 256 MiB (final-v1 and supplement keep 32 MiB). No chunking is needed at this size; real records may be larger
(spec extrapolation 136 MB for manifests), the measured time and memory leave a wide margin. The three real-file reads must still be re-measured at 05f2c.

## 6. Deviations from the spec text

1. **Run 1 uses r3, not an "empty selection".** The pinned loader cannot produce an empty selection and per-record `admitted` does not depend on
   the selection; run 1 therefore runs `--selection` (pinned r3, the 267 stay selected and strict) without `--selection-r4`. Run 2 adds
   `--selection-r4*`. Say so in 05f2c if an empty selection is wanted.
2. **`BULK_REVIEWED_PINS` is all `null`** and every consumer fails closed (`bulk_pins_unset`): the real policy, candidates, sibling and bundle
   shas do not exist before 05f2a/05f2c, and r4 shas not before 05f2d. A reviewed commit fills them in; tests inject synthetic pins.
   Extra pin fields beyond the spec: `additionsManifestSha256`, `siblingOfSeededSha256`, `selectionR4BulkSha256`, `selectionR4FamiliesSha256`.
3. **Family disjointness has one more exception.** Besides `sibling_of_seeded.json`, a **quarantined** addition with reason `owner_drop_family` may
   share a base family (F10: siblings of the owner-dropped, non-seeded families `B07B4Z9BS4`, `B0857JPHNF`, `B07WBYQQ8F` collide with those base
   records by construction). An accepted record in such a family still fails `additions_family_collision`. Pinned siblings must collide with a base family
   (`additions_sibling_not_of_seeded`) and be present in the bundle (`additions_sibling_unknown`).
4. **Marker as flag plus information, reviewer in the record.** The marker is an A flag `numeric_gate_only` next to `visual_not_checked` (so the strict adapter
   reports `source_flag_unknown` / `visual_not_checked` as the spec's tests require); the adapter turns it into the `numeric_gate_only` information entry
   the gate checks. The numeric-gate reviewer string is carried in `attestations.front.reviewer` so that B can enforce the pattern (the spec only places it in
   the A-04 contract rows, which B merely hashes).
5. **More CLI flags than the row names**: `--additions-completed-sha256`, `--additions-sibling-of-seeded`, `--selection-r4-sha256`, `--selection-r4-families`,
   `--selection-r4-families-sha256`, `--dry-run-report` (the families file is derived from run 1's `report.json`; its sha is checked against the file's `derivation`).
   The r4 shas must equal the pinned values (a flag cannot set a pin).
6. **Golden quarantined record carries every new reason at once** (coverage of the vocabulary), and `expectedUnderSyntheticStrictBase` in `GOLDEN.json`
   is the outcome against the synthetic strict base of `testing/a09-synthetic.ts`, not a fixture-only gate run.
7. **Vocabulary**: the spec's list was implemented, plus `budget_failed`, `role_unsupported`, `scale_basis_mismatch`, `category_not_canonical_leaf` from §1.2/§2. `file_missing`
   is an evidence reason (status `unknown`), the others are review reasons (status `review`) except `budget_failed` (status `budget_failed`).
8. The worker was verified against a scratch build (section 4), not a rebuilt `dist`.

## 7. Open questions for the orchestrator / 05f1

1. The reason codes of S1/S3/S4 (A's `INVALID_GEOMETRY`, `TRIANGLES`, `TEXTURE`, `BYTES`, `SCENE_NORMALS`, A-04 proof codes) are produced by the 05f1 Python tools and are
   **not** in the vocabularies (A09 reasons are lowercase `[a-z][a-z0-9_]*`). Any code outside the lists maps the record to status `unknown` and appears in
   `report.unrecognisedReasons`; 05f1 should send the exact set so it can be added with a test before 05f2c.
2. Who fills `BULK_REVIEWED_PINS` and when (05f2a policy sha, 05f2c bundle sha and count, 05f2d r4 shas)? Each fill is a reviewed commit.
3. One `front_screen_receipt` file per id (7,299 pins in the additions `INPUTS.json`, plus 7,299 more worker re-hash reads) is what the contract implies; a
   shard-level receipt file would need the artifact to be a row slice, which B cannot re-hash. Confirm per-id files.
4. The additions INPUTS must repeat final-v1's shared pins identically (section 2). The 05f1 builder, which imports A's `Store`/`publish` helpers, should assert it.
5. `selection-r4-bulk.json` must cite the r3 path exactly as passed to `--selection` (the CLI loads cited artifacts by path and the gate matches them by path).
6. Real-size check: the additions bundle read cap (256 MiB) and the 75 MB / 30 MB synthetic outputs should be re-measured on the real 7,299 records at 05f2c; if the real
   manifests approach the spec's 136 MB, a chunked adapter run is the follow-up already named in §4.2.

## 8. Review fixes (CV2-05f1b-review.md, CHANGES REQUIRED small)

Section 4's "worker checked against a scratch build" no longer applies: the review confirmed no dev server imports `catalog-manifest/dist`, so
`pnpm build` was run in the package and the worker typecheck and tests ran normally (`apps/worker`: `tsc --noEmit` exit 0, 24 files / 298 tests pass).

| finding | fix |
|---|---|
| F1 | `cli.load` takes an optional `readCap`; the run-1 report (`--dry-run-report`) and all `--facts-*` files are read with `A09_LARGE_READ_CAP` (256 MiB). CLI test feeds a 33 MiB report (above the 32 MiB cap and above the 30.5 MB synthetic 7,300-record report) through the full run-2 path. Facts at 7.3k scale are covered by the cap only, not by a CLI-level test of that size. |
| F10 | the report is also bound by content: `adapter.bulk.manifestSha256` and `policySha256` must equal this run's (`selection_r4_report_mismatch`; test with a report of another bundle). |
| F2 | with `rows`, `members` must equal the admitted rows and `staged` the blocked ones exactly (`selection_r4_coverage_incomplete`; tests for a missing member and a missing staged model). The CLI passes rows of the families universe = every additions model plus the selected r3 ABO models, so the non-admitted base ABO records outside r3 are not represented. |
| F3, F5 | when the selection is known (adapter path) "seeded family" = families of base records in B's selection (not A's `selectedSeed` flag): a pinned sibling must collide with a seeded family, and the `owner_drop_family` exemption only covers non-seeded base families. Negative tests for both. Parse-only modes (`a09-parse`, `a09-descriptors`) have no selection and keep the old rule (sibling: any base family; `owner_drop_family`: any base family allowed, so they do not fail on the real bundle); the dry-run is the authority (covered by a test). |
| F4 | `report.bulk.ownerDropFamilyCollisions {count, modelIds}`. |
| F6 | the strict gate refuses any `front_screen_receipt` in `sourceArtifacts`, like the adapter (test). |
| F7 | `loadSelectionR4Bulk` binds r3 by the raw-bytes sha256 (`selectionFile.artifact.sha256`); the canonical-JSON comparison is removed. |
| F8 | every additions record must carry the same reviewer string (`additions_reviewer_inconsistent`), reported as `report.bulk.frontReviewer`. **What the 12 hex digits bind:** the S1f tool + calibration receipt of the whole bundle; B cannot verify them (it never sees that receipt), it only enforces the pattern and one value per bundle. |
| F9 | `assertBulkPinsSet` runs in the CLI before any bundle file is read (unset pins fail before the directory is listed; test uses a nonexistent directory) and again in `parseA09Bundles`. |
| nits | unused imports and `void` lines removed; scale test comment names what it omits (verifyAll/facts, per-id INPUTS pins); comment on `FRONT_FLAGS`. |
| pin shape | `assertBulkPinShape`: the five run-1 pins are all null or all set and well-formed; the two r4 shas are set together and only after the first five; test now (current `BULK_REVIEWED_PINS` passes as all-null). |

Q-decisions recorded:
- One `front_screen_receipt` file per id (decided).
- Pins are filled in separate small reviewed commits (policy/candidates/sibling at 05f2a/05f2b, bundle sha + count at 05f2c, r4 shas at 05f2d); the pin-shape test guards each commit; `dist` must be rebuilt after each fill.
- Unknown reason codes stay fail-closed (status `unknown`, non-empty `unrecognisedReasons`, no wildcard). **05f1 must export a committed `reason-codes.json` (tool code to lowercase A09 reason)**; B adds a test that every mapped reason is in the three vocabularies, and the lists only grow in a commit that also adds that test row.
- **05f3 must call `bulkGateOptions(report.bulk)` when it re-runs the gate and reject an adapter report without `bulk`**: the default (strict) gate marks every bulk record `profile_evidence_mixed` by design.

Scope note on the strict proof (per the review): the proof recomputes only the gate on real data; `adapter`, `inputPins` and `processedFacts` are copied from the stored report. The global (not profile-scoped) reason vocabularies mean a strict record carrying e.g. `scale_outlier` would now map to `review` instead of `unknown`; real S-run data carries none of these.

One existing test changed: `seed-import.test.ts` size cap for `dist/index.*` raised from 160,000 to 170,000 bytes (`dist/index.cjs` is now 160,942 bytes after a real rebuild; the growth is the gate profile, additions merge and r4 loaders, and the marker checks in the same test still prove no seed data is embedded).

Re-run results: manifest typecheck exit 0, vitest 8 files / 290 tests pass; `seed-data:check` exit 0; strict proof `gateBytesEqualReportGate true`, `equalsPin true` (`7c15cbcd…dde9`) for default and `{profile:'strict'}`; eslint (manifest + worker catalog) exit 0; prettier and `git diff --check` clean; golden fixture bytes unchanged.
