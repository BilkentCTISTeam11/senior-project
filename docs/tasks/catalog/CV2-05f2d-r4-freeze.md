# CV2-05f2d: r4 freeze tool, pin filling and run 2

ClickUp z8tj1hpghp. Date 2026-10-31. **Rev 2**: independent architect review (APPROVE WITH CHANGES, F1-F12) folded in; resolution table at the end.
Status: **spec; nothing here has run; no code, no push.**
Parent: `CV2-05f-bulk-abo-pipeline.md` §4.4 and the 05f2d row of §6. Consumers: `CV2-05f3-bulk-importer.md` (wave 1), `CV2-05v-2-6-wave2-spec.md` (wave 2).
Run log: `CV2-05f2-server-run.md` ("Round 2 on the server", "Correction after review"). Base: `origin/main` c4fe7037 (PR #46 merged).
Scope: freeze tool, release step, pin commits, run 2 and its acceptance. **Out of scope** (later 05f2d parts, separate specs): owner sample draw from the run-2 anchors, S7 renders, sheets, owner decisions JSON (§5 of the pipeline spec).

## 0. Verified starting point and the one correction to the brief

Verified in code on c4fe7037:

- Loaders exist and stay unchanged: `packages/catalog-manifest/src/selection-r4.ts` (`loadSelectionR4Bulk`, `loadSelectionR4Families`, `familiesUniverseRows`, `anchorRows`, `compareAnchorRows`, `deriveBulkAnchor`, `BULK_ANCHOR_RULE_TEXT`, `MAX_FAMILY_MEMBERS` 40). CLI consumer `apps/worker/src/catalog/a09-cli.ts` (r4 branch ~L329-368, families check ~L468-481); importer consumer `packages/catalog-manifest/src/bulk-import.ts` (`verifyBulkImportInputs` L386-540); wave-2 consumer `family-attach-inputs.ts` ~L354-385.
- Pins: `BULK_REVIEWED_PINS` (`a09-additions.ts:79`) has `selectionR4BulkSha256` and `selectionR4FamiliesSha256` = `null`. `BULK_RUN2_PINS` (`a09-additions.ts:109`) is all `null`. `BULK_IMPORT_PINS` (`bulk-import.ts:127`) takes the run-2 shas from `BULK_RUN2_PINS`, the r4 shas from `BULK_REVIEWED_PINS`, and has its own literal `anchorCount: null` (L143). `assertBulkImportPinsSet` (L146) fails closed (`bulk_pins_unset`) until every hash and `anchorCount` are set. `FAMILY_ATTACH_PINS` (`family-attach-types.ts:98-107`) shares only the four run-2 shas; its r4, sibling and variant-label pins are separate `null` literals.
- `assertBulkPinShape` (`a09-additions.ts:384`): the two r4 shas are null together or set together, and only when the five run-1 pins are set.

**Correction to the brief (blocking, found in code).** The run-1 report in the run log (`s6-v3/dry-run-2`, produced 2026-10-30 about 16:00) predates CV2-05f3-0b (commit 36e93e22, 2026-10-30 22:10). That commit made `bulkReportBlock` write `adapter.bulk.familiesSha256` and `publicNameOverridesSha256` (`a09-additions.ts:364-365`). The run-1 report in the log has neither key (05f3 spec §5.0c says so). Consequences: run 2 would stop with `selection_r4_families_source_mismatch` (`a09-cli.ts:361`), `loadSelectionR4Families` needs `reportFamiliesSha256`, and the importer needs `bulk.familiesSha256` (`bulk-import.ts:403-406`). So the freeze input is **run 1b: the same run-1 dry run repeated with the current main code** (05f3 spec §5.0c "B4", §8 step 0 "G-0"), about 2 minutes because the inspection facts depend only on the descriptors and are kept. The old `dry-run-2` report is not a valid freeze input; the tool refuses it by the identity check in §5. "Run 1" below always means run 1b.

## 1. The tool: command, inputs, where it runs

**Files.**
- `packages/catalog-manifest/src/r4-freeze.ts`: pure rules, no fs. Signature style `deriveR4Freeze(input, pins = BULK_REVIEWED_PINS, data = embeddedBulkData())` (F5): pins and reviewed data are injectable so tests use synthetic ones. Own tsup entry `src/r4-freeze.ts` **and** `package.json` `exports["./r4-freeze"]` (same pattern as `./bulk-import`, `package.json:34`), so the freeze code stays out of `dist/index.*` and the size cap of `seed-import.test.ts:944`.
- `apps/worker/src/catalog/freeze-r4.ts`: thin fs wrapper, local only, not imported by `cli.ts`, so not in the inspector bundle (as `freeze-r3.ts`). Exports `runFreezeR4(argv, io)` for tests; `main` runs only as a script (same `pathToFileURL` guard). It reads **only the flagged input files**; the reviewed repository data (r3, widened roles, leaves) comes from `embeddedBulkData()`, the same pinned bytes the importer verifies against (the leaves are the generated copy of `data/canonical-leaves.json`; the wrapper never reads `seed/catalog.json`).
- `tools/catalog-cv2/r4-twin.py` (promoted and corrected from `helpers/r4_draft.py.txt`) with `tools/catalog-cv2/test_r4_twin.py`.

**Where it runs: on the Mac, after scp. Recommended.** Reasons: (1) `freeze-r3` is local-only (`node --import tsx`) and is reviewed that way; (2) the tool needs tsx and the embedded reviewed data, neither in the worker image or the inspector bundle; (3) reviewers must reproduce the freeze byte for byte from the same scp'd inputs without owner SSH; (4) 105 MB + 38 MB scp is routine. The alternative (a second `.cjs` bundle in the hardened container beside `a09-dry-run`) is rejected: a new unreviewed server-side artifact, memory flags again (the dry run needed `--memory 10g`), no benefit because the freeze touches no media. Memory on the Mac: `print`/`write` use `NODE_OPTIONS=--max-old-space-size=6144`; the manifests are parsed once with `ManifestSchema` (as `verifyBulkImportInputs` does) and dropped after `anchorRows`. `verify-run2` parses run 1b and run 2 once each (plus the importer's own transient copy of run 2), so it uses `--max-old-space-size=8192`.

**Inputs** (scp from the server's run-1b directory into one new local directory `<scratch>/r4-freeze-in/`):

| flag | file | check |
|---|---|---|
| `--report` + `--report-sha256` | run-1b `report.json` (~38.7 MB) | raw sha must equal the flag (server `sha256sum`); this sha is `derivation.dryRunReportSha256` |
| `--manifests` + `--manifests-sha256` | run-1b `manifests.json` (~105.6 MB) | flag = transport check only; the real binding to the report is the gate recompute (§5) |
| `--registry` + `--registry-sha256` | run-1b `registry.json` (1.3 MB) | flag = transport check only; the real binding is `registry.artifact.sha256 === BULK_REVIEWED_PINS.familiesSha256` and `indexRegistry` family of every ABO model equals the manifest `familyKey` |
| `--sibling-of-seeded` | `control-v1/sibling_of_seeded.json` | `parseSiblingOfSeeded(bytes, BULK_REVIEWED_PINS.siblingOfSeededSha256)` |
| `--r3-cite-path` (optional assertion) | a string | normally **derived** (F4, §2); if given it must equal the derived path |
| `--out-dir` | output directory | required for `write` |

**Modes** (positional first argument, then `--key value` pairs as in `freeze-r3.ts` `flags()`):

```
cd apps/worker
node --import tsx src/catalog/freeze-r4.ts print  <input flags>
node --import tsx src/catalog/freeze-r4.ts write  <input flags> --out-dir <dir> \
     --expect-bulk-sha256 <sha> --expect-families-sha256 <sha>
node --import tsx src/catalog/freeze-r4.ts verify-run2 <run-1b and run-2 files + committed r4 files, §10> \
     --run2-cli-exit-code 0 --run1b-report-sha256 <server sha>      # both required; P1 pins must be committed (bulk_pins_unset otherwise)
```

`print` runs every check, writes nothing, prints the summary of §6. `write` runs the same, then requires the shas of the two files it is about to write to equal `--expect-bulk-sha256` and `--expect-families-sha256`, taken from the owner-released `print` packet (F6; mismatch is `r4_expected_sha_mismatch`). It writes `selection-r4-bulk.json`, `selection-r4-families.json` and `r4-freeze-summary.json` (stableJson, not committed, not pinned) with the `writeOnce` rule of `freeze-r3.ts` (`r4_output_exists_with_other_bytes:<path>`). Nothing is written unless every check holds.

## 2. Output shapes (written to satisfy the existing loaders; **no loader change**)

Both files are `stableJson` bytes (`identity.ts:9`: keys sorted by `byteCompare`, 2-space indent, LF, trailing newline). Revision strings are compiled constants (`R4_BULK_REVISION = 'r4-bulk-abo-1'`, `R4_FAMILIES_REVISION = 'r4-bulk-abo-1-families'`), never a date or a run's `--revision`, so a rerun is byte-identical.

**`selection-r4-bulk.json`** (`SelectionSchema`, no `policy`, checked by `loadSelectionR4Bulk`):
- `schemaVersion: 1`, `revision: R4_BULK_REVISION`.
- `sourceArtifacts`: exactly one entry `{ kind: 'selection', path: R3_PATH, sha256: <raw sha of r3 = A09_REVIEWED_PINS.selection.sha256 = 7e78ed6c...> }`. `loadSelectionR4Bulk` requires a `selection` artifact with that sha (`selection-r4.ts:72`); the CLI additionally loads every cited path under `--root` (`a09-cli.ts:347` `loadCited`), which is why the path is the run-2 container path. The importer path (`bulk-import.ts:433`) never reads the path.
- **`R3_PATH` is derived, not typed (F4).** The run-1b `report.gate.sourceArtifacts` (`gate.ts:549`, the merged artifacts of the manifests, which include every file the CLI loaded) must contain exactly one entry with `kind: 'selection'` and sha `7e78ed6c...` (the r2 base is the other `selection` entry with a different sha). Its `path` (expected `control/inputs/selection.json`) is `R3_PATH`. Zero or several matches, or a `--r3-cite-path` that differs: `r4_r3_cite_path_mismatch`. The run-2 script must use this same value for `--selection` (§10); the server guard compares them.
- `records`: the 267 r3 records unchanged plus one `{source:'abo', modelId}` per new anchor, sorted by `byteCompare("source:modelId")` (`selection_r4_records_unsorted` otherwise). Expected length 267 + new anchors.

**`selection-r4-families.json`** (`SelectionR4FamiliesSchema`, checked by `loadSelectionR4Families`):
- `schemaVersion: 1`, `revision: R4_FAMILIES_REVISION`, `rule: { text: BULK_ANCHOR_RULE_TEXT }`.
- `derivation: { dryRunReportSha256, candidatesSha256, familiesSha256 }`, all required (`selection-r4.ts:38-42`); values in §5.
- `families`: one row per product family with at least one admitted model in the universe: `{productKey, anchor, members}`; `productKey` = manifest `familyKey` (`abo:family:<32 hex>`), rows strictly ascending; `anchor` and `members` are `abo:model:<modelId>`, `members` ascending, containing `anchor`, 1..40 entries, each model in at most one family.
- `staged`: one `{modelKey, reasons}` per **blocked** model of the universe, ascending by `modelKey` (the loader does not require the order; the tool does, for determinism); `reasons` = the gate row's sorted `reasons` (1..64 codes matching `^[a-z][a-z0-9_]{0,79}$`, `selection-r4.ts:29,51`).

**Why no loader change.** Every rule is expressible with the current shapes. The one candidate was the universe mismatch between `r4_draft.py` and the loader (the draft staged the 4 unselected base ABO models, which `loadSelectionR4Families` rejects as `selection_r4_staged_invalid`); the tool follows the loader (`familiesUniverseRows`). A family with more than 40 admitted members would need a decision (open question 1); the tool stops, it never truncates.

## 3. The anchor rule and the coverage check

**Rule (single source).** Text: `BULK_ANCHOR_RULE_TEXT` in `selection-r4.ts` (`anchor = (admitted desc, no front flag/information first, distinct images desc, triangles desc within limits, id asc)`), copied verbatim into `rule.text` and enforced by `z.literal` in the schema. Ordering tuple: `compareAnchorRows` = `(admitted desc, frontFlagged asc, distinctImages desc, triangles desc, byteCompare(modelId))`; `distinctImages` = sha-distinct images with shorter edge at least `DEFAULT_LIMITS.minImageShortEdge` (800); `frontFlagged` = `information` has `source_flag` with `front_unscreened` or `front_not_attested`; `triangles` = `primary.triangles ?? 0` (`anchorRows`). The tool **imports** these; the Python twin restates them and is compared (§9).

**Per family** (family = manifest `familyKey` of the ABO rows of the universe `U = familiesUniverseRows(manifests, gate, bulk.gateIds, r3)`: every additions model plus the 212 selected r3 ABO models; the 4 unselected base ABO models are outside U and only counted):
1. members = admitted rows of the family; no admitted row: no entry, all its rows go to `staged`.
2. A family containing an r3 ABO model: that model is the anchor. More than one r3 model in a family is `r4_family_multiple_seeded` (the draft silently took `seeded[0]`); an r3 model not admitted is `r4_seed_not_admitted`.
3. Otherwise anchor = `deriveBulkAnchor` over admitted rows not in `sibling_of_seeded`. A family whose admitted rows are only siblings but with no seeded model is `r4_sibling_without_seeded_family` (the draft skipped it silently).
4. `members.length > 40` is `r4_family_too_large`.

**Exact coverage check** (computed independently from U, then `loadSelectionR4Families(..., rows)` re-checks it as the final gate):
- `A = {m in U: admitted}`, `S = {m in U: not admitted}`; `|U| = |A| + |S|`; every `modelId` appears once in U (`r4_duplicate_model_row`).
- Union of all `members` equals A exactly, each model once; keys of `staged` equal S exactly, each once; `members` and `staged` disjoint.
- Every member row has `productKey` equal to its family's key; one family row per distinct `productKey` of A.
- Anchor set = r3 ABO models (212) plus the new anchors, equals the ABO records of `selection-r4-bulk.json`; no anchor is in `sibling_of_seeded`.
- `selection-r4-bulk.json` has 267 + new anchors records and every r3 record is present unchanged.

## 4. Determinism

- Canonical bytes: `stableJson` only. No `Date`, no random, no locale (`byteCompare`, never `localeCompare`), every list explicitly sorted before serialising.
- **Two shas, both recorded** (review F7 of `CV2-05f1b-review.md:70`, parameter `r3FileSha256` at `selection-r4.ts:72`): the **raw-byte sha** of each file is the pin (the loaders compare `sha256(bytes)`); the **canonical sha** is `sha256(stableJson(JSON.parse(bytes)))` (what `gate.selectionSha256` and the top-level `selectionR4.bulkSha256` hold, `gate.ts:550`, `a09-cli.ts:487-495`). The tool asserts both are equal for both files (`r4_file_not_canonical`) and prints both. The data files go into `.prettierignore` next to `category-roles-bulk-r1.json`; a test re-hashes the committed bytes.
- Reproducibility: `write` twice into two directories gives equal bytes; the same inputs scp'd elsewhere give the same shas.
- The Python twin writes the two files with `json.dumps(obj, sort_keys=True, indent=2, ensure_ascii=False) + "\n"`; keys and values are ASCII, so the bytes equal `stableJson` output. The twin check compares **shas**.

## 5. Derivation binding (what the tool proves before it writes)

`derivation.dryRunReportSha256` = raw sha of the run-1b `report.json`. `derivation.candidatesSha256` = `report.adapter.bulk.candidatesSha256`, required equal to `BULK_REVIEWED_PINS.candidatesSha256` (`5264511d...`). `derivation.familiesSha256` = `report.adapter.bulk.familiesSha256`, required equal to `BULK_REVIEWED_PINS.familiesSha256` (`bb3419e5...`) **and** to `registry.artifact.sha256`. Public names are not in the families schema; they are an identity check only.

`verifyR4ReportIdentity(report, pins)` (mirror of `verifyR3ReportIdentity`, `r3-freeze.ts:179-197`; all errors `r4_report_<field>_mismatch`). It binds, in this order:
- **Base bundle (F3):** `adapter.manifestSha256` and `completedSha256` equal `R3_REPORT_PINS.manifestSha256` / `completedSha256`; `adapter.supplement` manifest/completed shas equal the supplement pins and `replaced` equals `CV2_05A7_IDS`; `adapter.samEquivalentsSha256` equals `R3_REPORT_PINS.samEquivalentsSha256`. Reuse the r3 constants (they are the same base inputs); the r3 `baseSelectionSha256` field is replaced by `A09_REVIEWED_PINS.selection.sha256` because run 1b used r3 (implemented as a thin wrapper that re-prefixes the r3 error codes to `r4_report_*`, or as its own function; either way with these codes).
- **Additions bundle:** `adapter.bulk.manifestSha256 === additionsManifestSha256` (`6a3f7b82...`), `completedSha256` is present, `policySha256`, `siblingOfSeededSha256`, `familiesSha256` (present and equal), `publicNameOverridesSha256` (present and equal `6bd8f5ed...`), `adapter.bulk.numericGateOnly.records === candidateCount` (7,299).
- **Reviewed lists:** `adapter.bulkCategoryOverrides.sha256 === categoryOverridesBulkSha256` (`08c23558...`); `adapter.categoryOverrides.sha256 === A09_REVIEWED_PINS.categoryOverridesSha256` (`7729cfe7...`, rejects the superseded merged-r4 overrides run).
- **Selection and run kind:** `adapter.selection.sha256 === A09_REVIEWED_PINS.selection.sha256` (run 1b used r3); no unrecognised reasons; top-level `selectionR4` **absent** (it is a run-1 report). The report carries no run revision (`--revision` is only in the manifests), so none is checked here.

Binding of `manifests.json` to the report: the tool recomputes the gate exactly as `verifyBulkImportInputs` does (`bulk-import.ts:422-445`): the `category_role_keys_mismatch` check (`data.leaves` and the role table keys agree), `report.gate.categoryRolesSha256 === sha256(stableJson(bulkRoles))`, then `evaluateGate(manifests, r3, DEFAULT_LIMITS, bulkRoles, leaves, report.adapter.manifestSha256, bulkGateOptions(report.adapter.bulk))` with `stableJson(gate) === stableJson(report.gate)` (`r4_gate_recompute_mismatch`) and `gate.seedAdmissible`.

## 6. Tripwire counts

Authoritative run: **run 1b (current main code, bundle-v3, selection r3, widened roles)**. **Hard failures are only pins (§5) and invariants (§3, plus arithmetic `|U| = |A| + |S|` and anchors = 212 + new).** The figures below are *expected values* shown in the release packet next to the actual ones; a difference does not abort `print` but blocks the release until explained (F11). Older figures belong to older bundles and must not be used: 4,261 anchors = bundle-v1 (`CV2-05f2-server-run.md:362-363`; `r4_draft.py` ran on `s6-v1`); 4,273 = bundle-v2 (same file, "New Part A sample"). The v3 per-category list at `CV2-05f2-server-run.md:426` sums to **4,306** (verified by summing its 44 categories), matching L425 and the 05f3 spec.

| quantity | expected (from the log) | note |
|---|---|---|
| gate totals | 7,584 records, admitted 7,107, blocked 477, selected 267, `seedAdmissible` true (hard: importer invariant `seed_not_admissible`), `seedBlockers` [] | packet |
| additions | 7,299; admitted 6,840; blocked 459 | |
| r3 records | 267 = abo 212 + renoda-fixture 27 + renoda-sam3d 28 | r3 file is the authority |
| universe U | 7,299 + 212 = 7,511 ABO rows | the 18 unselected base records (4 ABO, 14 non-ABO) are outside U |
| admitted in U (members) | 6,840 + 212 = 7,052 | cross-check: 7,052 + 55 non-ABO r3 = 7,107 admitted overall |
| staged in U | **exactly 459** = the 459 blocked additions | the 18 outside-U base records are not staged |
| new anchors | **4,306**; total anchors 4,518; `selection-r4-bulk.json` records 4,573 | `BULK_IMPORT_PINS.anchorCount` = new anchors only (4,306): `deriveBulkAnchorSet` skips r3 records, `bulk-import.ts:479` |
| non-anchor admitted members (wave 2) | 7,052 - 4,518 = 2,534 | v2 analogue 2,520 of 6,793 |
| families without any admitted member | printed | log: 4,481 of 4,753 additions families have an accepted member |

`print` outputs (`stableJson` on stdout and in `r4-freeze-summary.json`): identity block (input shas, pin matches); the counts above with actual vs expected; **new anchors per category** (vs the log's list, delta shown); non-anchor members per category; **staged per reason code** (a model counts once per code) and per primary category; families without an admitted member (count and per category); new anchors that carry the `front_unscreened` information flag (1,869 in the released run: `front_unscreened` means no front verdict was possible, information only, not a finding; for the owner sample draw the truly flagged items are the ~28 `frontFlaggedAccepted` of the bundle-v3 report); family-size histogram, maximum and the 12 largest; and **a list of reason codes that fail the families `Code` regex or models with more than 64 reasons** (`selection-r4.ts:29,51`), reported instead of aborting `print` so the release sees them; `write` fails on any such entry through the schema self-check.

## 7. Release step (owner and architect) before commit

1. Orchestrator runs `print` on the Mac and the twin on the same inputs (§9), and builds the **release packet** (`CV2-05f2d-validation.md` section "r4 release"): input shas, the identity checks passed, the counts table actual vs expected, new anchors per category, staged per reason and category, families without an admitted member, front-flagged anchors, max family size, regex/64 findings, twin sha equality, and **the two file shas** that `write` will be held to.
2. An **independent architect sub-agent** reviews the packet against §3 and §6 and re-runs `print` from the same scp'd inputs (sha-equal outputs required). Not the tool's author.
3. The **owner** is shown the packet in Turkish (counts per category and per reason, the anchor total, how it differs from the log's 4,306) and answers "release" explicitly (pipeline spec §4.4.2). No release, no `write`, no commit.
4. `write --expect-bulk-sha256 ... --expect-families-sha256 ...` with the released shas; the files are committed (Part 4). A change after release (a category removed, a family dropped) is selection **r4b**: a new frozen file and new pins, never an edit.

## 8. Pin filling (separate small reviewed commits, `dist` rebuilt in this worktree)

- **P1, "pins: r4 shas and anchor count"** (after the files are committed): `BULK_REVIEWED_PINS.selectionR4BulkSha256` and `selectionR4FamiliesSha256` (raw shas, together; `assertBulkPinShape` guards) and `BULK_IMPORT_PINS.anchorCount` = new-anchor count (4,306 if confirmed). Update the stale comments at `a09-additions.ts:75-78` and `bulk-import.ts:141`.
  **`FAMILY_ATTACH_PINS` (F7):** in P1 point `selectionR4BulkSha256`, `selectionR4FamiliesSha256` and `siblingOfSeededSha256` at `BULK_REVIEWED_PINS` (one place each, as `BULK_IMPORT_PINS` does); `variantLabelsSha256` stays `null` as an explicit wave-2 deliverable, so `assertAttachPinsSet` still fails closed. Tests that flip, to be updated in the same commits: `family-attach-inputs.test.ts:223` ("ships with every pin unset": after P1 only `variantLabelsSha256` is null; after P2 the run-2 four are set too, and the test then asserts exactly that one null) and `:256` (run-2 pins "ship unset": flips at P2); `bulk-import.test.ts:81` (`anchorCount` and r4 pins null: flips at P1, run-2 pins at P2; after P2 `assertBulkImportPinsSet()` no longer throws, so that test is rewritten to assert the set values and keep the per-key `bulk_pins_unset` negatives through `s.pins`).
  Frozen-data test (`r4-freeze.test.ts`, last describe, modelled on `r3-freeze.test.ts:348+`): committed bytes hash to the pins, canonical = raw, r3 records preserved, 212 + n anchors, sorted, schema-valid, `rule.text` equals the constant, derivation `candidatesSha256`/`familiesSha256` equal `BULK_REVIEWED_PINS`. **The frozen-data test does not cover the sibling rule** (the sibling list is a server file; the test runs with an empty sibling set): that rule is checked at the freeze (`parseSiblingOfSeeded`, `r4_coverage_anchor_sibling`) and again by `verifyBulkImportInputs` at run 2.
  **After P1 (F8):** the inspector bundle **IB-2** (`node apps/worker/scripts/build-catalog-inspector.mjs`) aliases `packages/catalog-manifest/src/index.ts` (`build-catalog-inspector.mjs:51-52`), so its rebuild does not depend on `dist`. IB-2 = IB-1 + the P1 pins and nothing else: prove it with a reproducibility rebuild (same source, same sha; and the diff of the two bundles is the two pin lines and two comment lines only, in `a09-additions.ts`). `dist` (`pnpm -C packages/catalog-manifest build`) is needed because the worker resolves `@keyif/catalog-manifest` through it: before the Part 2 tests, before the Part 4 `print`, and after P1/P2 for the worker tests; rebuilt only in this worktree, never in another checkout.
- **P2, "pins: run-2 shas"** (after run 2 is accepted, §10): `BULK_RUN2_PINS` all four: `manifestsSha256`, `registrySha256`, `reportSha256` of **run 2**, and `dryRunReportSha256` = the run-1b `report.json` sha (equal to `derivation.dryRunReportSha256`; a test asserts the equality against the committed families file). Add a shape guard analogous to `assertBulkPinShape`: the four are all null or all hex. This commit lets `assertBulkImportPinsSet` pass.
- Tests that relied on null defaults inject explicit constants (precedent `a09-cli.test.ts:900`, `bulk.test.ts`); nothing else changes.

## 9. Tests

All unit tests use synthetic data; no test reads the real 105 MB inputs and **no report/manifests/registry JSON fixtures are committed** (F5).

`packages/catalog-manifest/src/r4-freeze.test.ts` (pure), built on `testing/bulk-import-synthetic.ts` `bulkImportScenario` (L113-245):
- **Round trip (F5):** extend the scenario with a run-1 variant (same bundle, selection r3, `--revision a09-bulk-r4-run1b`, gate and report from r3). 1) feed the run-1 variant bytes to `deriveR4Freeze(input, scenarioPins, scenarioData)`; 2) the produced bytes **equal** the scenario's hand-built `selectionR4Bulk` / `selectionR4Families` (to make this hold, the scenario uses the exported `R4_BULK_REVISION` / `R4_FAMILIES_REVISION` instead of `r4-synthetic` strings, and its `BULK_SYN_HASHES.runOneReport` becomes the sha of the run-1 variant report bytes; `pinsOf` computes shas from bytes, so existing tests are unaffected, to be confirmed by running them); 3) build run 2 from the scenario (selection r4, `--revision a09-bulk-r4-run2`); 4) `verifyBulkImportInputs` passes on it.
- **Golden:** the literal sha256 of both produced files for that scenario are asserted as constants in the test, so any change to the rule, sorting or serialisation fails loudly.
- Positive details: seeded family keeps the r3 model even when its sibling has more images; tie-breaks one at a time (front flag loses, more images wins, more triangles wins, lower id wins); staged holds only blocked models of U; siblings are members, never anchors; the unselected base ABO record is outside U.
- Negatives, one code each: run-1 report without `familiesSha256`; wrong candidates, policy, manifest, completed, supplement, sam-equivalents, overrides shas; the old merged-r4 overrides sha; a run-2 report given as run 1; manifests that do not belong to the report (`r4_gate_recompute_mismatch`); registry artifact sha differs from the pin; r3 cited twice or at another path (`r4_r3_cite_path_mismatch`); a model both member and staged; an admitted model missing from members; a staged entry outside U; two r3 models in one family; an r3 model not admitted; a family with 41 members; admitted-only-siblings family; duplicate model row; output not canonical; `--expect-*-sha256` mismatch (`r4_expected_sha_mismatch`).
- **Run-pair diff (F1):** `diffRun1bRun2` is tested on the scenario pair (§10 item 4): the allowed diff passes; each extra difference (an admitted flip, a changed non-anchor record, a missing artifact, an unexpected revision) fails.
- **Citation-path test (review note 5):** `apps/worker/src/catalog/freeze-r4.test.ts` builds r4 with a derived `R3_PATH P`, then runs the real `a09-dry-run` test harness (as `a09-cli.test.ts:1282-1370`) with `--selection P` (passes) and with the same r3 bytes at another path (fails closed: file missing or `selection_artifact_mismatch`).
- Wrapper tests (`freeze-r4.test.ts`): `print` writes nothing; `write` refuses without `--expect-*-sha256`; `writeOnce` refuses other bytes; flag errors; wrong input sha flag.
- **Python twin (F10):** `r4-twin.py` re-implements the rule from manifests and report (the corrected `r4_draft.py`: parameterised paths, the same universe U, hard stops instead of `seeded[0]` and silent `continue`, canonical `json.dumps`). `test_r4_twin.py` (unittest style like `test_export_cv2_05f3.py`, pytest-compatible; command: `python3 -I -B -m unittest discover -s tools/catalog-cv2 -p 'test_r4_twin.py'`) runs it on a small fixture and compares to the expected files of the golden scenario. **No cross-language vitest and no random fixtures.** At release time the orchestrator runs the twin on the real scp'd inputs and compares both file shas with `print` (part of the packet); a difference stops the release.
- Existing tests untouched: `r3-freeze.test.ts`, `a09.test.ts`, `manifest.test.ts`, strict proof `7c15cbcd...` (the tool adds nothing to `gate.ts`).

## 10. Run 2 and its acceptance

**Fixed revisions (F1, F9):** run 1b is made with `--revision a09-bulk-r4-run1b`, run 2 with `--revision a09-bulk-r4-run2` (no timestamps), so the diff between the two runs is exactly specifiable. (The old `dry-run-2` had a timestamp revision; it is compared only on the gate, G-0 below.)

**Command shape** (server, owner's SSH pane `%31`, hardened container exactly like `s6v3b.sh.txt` `dryrun`; new helper `s6v3c.sh.txt` with phases `restage-r4` and `dryrun-r4`, `set -o noclobber`, output into a new `mkdir -m 700` directory `dry-run-r4/`; `MEM=10g NODEFLAGS=--max-old-space-size=8192`; inspection facts reused):

```
... a09-dry-run <same flags as run 1b, with --revision a09-bulk-r4-run2:
    --final, pins, --supplement*, --additions*, --profile bulk-abo-1, aliases, --mapped,
    --families <amended>, --public-name-overrides[-sha256], --sam, --roles <widened>, --categories,
    --selection "$R3_PATH" --selection-sha256 7e78ed6c... --base-selection ..., --category-overrides[-sha256] (r3 list),
    --category-overrides-bulk[-sha256], --equivalents[-sha256], --facts-* ...>
  --selection-r4 control/inputs/selection-r4-bulk.json          --selection-r4-sha256 <P1 pin>
  --selection-r4-families control/inputs/selection-r4-families.json --selection-r4-families-sha256 <P1 pin>
  --dry-run-report control/inputs/run1/report.json
  --manifest-out /work/manifests.json --report-out /work/report.json --registry-out /work/registry.json
```

`R3_PATH` is the path the freeze derived (F4); the script reads it from the committed `selection-r4-bulk.json` `sourceArtifacts[0].path` and uses it for `--selection`, so there is one source. The binary is **IB-2**. **Server guard (F9):** `dryrun-r4` first checks the sha256 of IB-2, of both r4 files, of the run-1b report, and that `R3_PATH` resolves to the staged r3 file with sha `7e78ed6c...`; any mismatch is `STOP` before the container starts.

**Acceptance.** `freeze-r4.ts verify-run2` runs on the Mac after scp and must pass before P2; the CLI exit code is checked too.
1. Exit 0 and no `unrecognisedReasons`.
2. **`verifyBulkImportInputs` passes (F2):** `verifyBulkImportInputs(run2Bytes, { ...BULK_IMPORT_PINS, manifestsSha256, registrySha256, reportSha256: <computed from the run-2 files>, dryRunReportSha256: <run-1b report sha>, selectionR4BulkSha256, selectionR4FamiliesSha256: <committed P1 values>, anchorCount: <new anchors> }, embeddedBulkData())` (`bulk-import.ts:386-540`). This replaces hand-written checks of `seedAdmissible`, `selectedCount`, `report.selectionR4`, gate recompute, the families coverage, the anchor set and the licence/image/asset-revision checks, all of which it already does. In addition `verify-run2` checks the top-level `selectionR4` block (not `adapter.selectionR4`; `a09-cli.ts:487-495`) equals `{bulkSha256: bulk pin, familiesSha256: families pin, families: <n>, staged: 459}` and `gate.selectionSha256` equals the bulk pin.
3. **Admission equality with run 1b:** per record `{id, admitted, reasons}` identical for all 7,584 ids (admitted 7,107, blocked 477, expected values). Decomposition: admitted ABO models in U (7,052) = anchors (4,518, all selected) + non-anchor members (2,534, admitted but not selected: wave 2). The brief's "admitted set equals the r4 selection" is true only as: selected is a subset of admitted and equals anchors plus the 55 non-ABO r3 records.
4. **Exact allowed diff between run 1b and run 2 (F1)**, implemented as `diffRun1bRun2(run1, run2, {newAnchors, r4Files, run1bReportSha, revisions})`; anything else is a stop:
   - **Manifests** (all three source manifests): `revision` is `a09-bulk-r4-run1b` vs `a09-bulk-r4-run2`; `sourceArtifacts` of run 2 = run 1b's plus exactly three entries (the r4 bulk file and the r4 families file, kind `selection`, at their `--root`-relative paths with the pinned shas; the run-1b report at its path with its raw sha, default kind `source_list` since `a09-cli.ts:351` passes no kind), sorted by path; records identical except for each new anchor: `selectedSeed` false to true and one added information entry `{code:'selection_difference', aSelected:false, bSelected:true}` (`a09-adapter.ts:537-543`, `:891-913`); the 267 r3 records and all other records are byte-identical.
   - **Gate:** `gate.sourceArtifacts` gains the same three entries (`gate.ts:549`); per row only the new anchors differ, with `selected` false to true and the same added information entry (`gate.ts:490` copies `record.information`); `admitted`, `blocked`, `totalRecords` equal; `selectedCount` = 267 + new anchors; `selectionSha256` = the bulk pin. All aggregate fields are covered by the gate recompute of item 2.
   - **Adapter report:** the `selection` block changes to `{revision: R4_BULK_REVISION, policyRevision: null, sha256: bulk pin, aOnly: unchanged, bOnly: run 1b's plus the new anchor ids (sorted), missingFromA: unchanged}`; per-record rows differ only for the new anchors (`selected`, `information` as above); the only other allowed difference is `equivalents` of a gross-deviant row (the adapter recomputes it from the selection, `assignEquivalents`): it must equal the exact recomputed value in each run (accepted, selected, non-gross rows of its leaf, id order), so it can only gain new anchors; `adapter.bulk` (including `familiesSha256`, `publicNameOverridesSha256`) identical; `categoryOverrides`, `bulkCategoryOverrides` identical.
   - Tested on a synthetic run pair built from the scenario (§9).
5. **The run-2 `report.json` sha is the import authority**: recorded with run-2 `manifests.json` and `registry.json` shas (server `sha256sum`, Mac `shasum -a 256`, equal) and entered by P2. `BULK_RUN2_PINS.dryRunReportSha256` stays the run-1b sha.
6. After P2: `assertBulkImportPinsSet()` passes; the importer's own `verify --kind bulk` (05f3, no network, no DB) is the next consumer and a separate gate.

## 11. Parts, gates, procedure

| part | content | where | gate / reviewers |
|---|---|---|---|
| **05f2d-1** | `r4-freeze.ts` pure rules (identity, derive, coverage, loader self-check, summary, `diffRun1bRun2`), tsup entry and `exports["./r4-freeze"]`, scenario extension, `r4-freeze.test.ts`; **amend the stale docs (§12.6: pipeline §4.4.3, 05f3 §3 facts 12-13, comment at `a09-additions.ts:75-78`) in this commit** | repo | code reviewer + architect; manifest vitest, typecheck, eslint, prettier; `dist` rebuilt here |
| **05f2d-2** | `freeze-r4.ts` wrapper (`print`/`write`/`verify-run2`), `r4-twin.py` + pytest, citation-path test, `.prettierignore` entries, helpers `s6v3c.sh.txt` and `cmp_run1.py.txt` | repo | code reviewer; worker `src/catalog` tests |
| **05f2d-3 (G-0)** | build IB-1 from merged main (`build-catalog-inspector.mjs`, null r4 pins), scp; rerun run 1 (stage, parse, dry run only, ~2 min, facts kept, `--revision a09-bulk-r4-run1b`) into a **new** directory; compare with old `dry-run-2`: `stableJson(report.gate)` must be byte-equal and `adapter` equal except **three** keys: the two new `bulk` keys (`familiesSha256`, `publicNameOverridesSha256`) and `adapter.bulkCategoryOverrides`, which must be at its reviewed pin `{bulk-r1-05f-category-corrections, 08c23558...}`. (Amended after G-0: dry-run-2 (2026-10-30 13:05Z) ran after ec430a2e, which made the bulk list a pinned input, so it applied the list, but the report key naming it was added later by c5b1deac (2026-10-30 16:11 +0300); the importer requires the key, `bulk-import.ts:413`. Run 1b first stopped at cmp-1b on this key; fixed in e3be3f43.) **If the gate is not byte-equal: STOP, explain the difference (new code, inputs, or a drifted staging) in the run log, and do not freeze.** Record shas in `CV2-05f2-server-run.md`. Parallel with 1-2 (needs only main) | ai-server | owner's SSH pane |
| **05f2d-4** | scp run-1b report/manifests/registry/sibling to the Mac, `print`, twin, packet, architect review, **owner release**, `write`, commit the two data files + frozen-data test + `.prettierignore` | Mac, repo | owner release (§7) |
| **05f2d-5** | commit P1 (incl. `FAMILY_ATTACH_PINS` and flipped tests), `dist`, IB-2 + reproducibility check, scp IB-2 + r4 files | repo, then ai-server | small reviewed commit |
| **05f2d-6** | run 2 (`s6v3c.sh dryrun-r4`), scp back, `verify-run2`, commit P2, validation doc `CV2-05f2d-validation.md` | ai-server, repo | acceptance §10 |

**No live write in any part**: no R2, no live or e2e database, no migration, no deploy, no ClickUp post beyond the allowed subtask status notes, **no push or PR** (timing confirmed with the owner separately; branch `feature/cv2-05f2d` is cut from `origin/main`).

**ai-server rules.** Reached only through the owner's SSH pane (`renoda:catalog %31`); never sudo; never unlock the encrypted container; never view training videos or frames; nothing under `~/renoda-veri`. Transport is scp only (Mac to server: IB-1/IB-2, r4 files, scripts; server to Mac: run-1b and run-2 outputs). Pattern: write the script locally, scp it to `~/catalog-assets/cv2-05f-incoming-v1/`, check its sha on the server, run `nohup bash <script> <phase> > <log> 2>&1 &` in the pane, wait for `*_DONE`, read the log; every phase starts with a `guard` (image id, bundle sha, additions manifest sha, plus the §10 checks) and refuses to overwrite earlier runs (`noclobber`, new directory per run). `df` before each phase (87 GiB free after round 2). Dry-run exit codes: 0 admissible, 2 not admissible; anything else stops.

## 12. Contradictions found (docs vs code, docs vs docs)

1. Run-1 report lacks `familiesSha256`: `CV2-05f2-server-run.md:432-438` (run recorded as final) vs `a09-additions.ts:364`, `a09-cli.ts:361`, `selection-r4.ts:38-42`; 05f3 spec §5.0c prescribes the re-run. Hence §0 and part 05f2d-3.
2. Anchor counts: brief says 4,273 for the v3 list; the log has **4,306** for v3 (`CV2-05f2-server-run.md:425-426`), 4,273 is v2 and 4,261 is v1 (`:362-363`). `r4_draft.py.txt:4` hard-codes `s6-v1` (the first dry run, 7,047 admitted), so its numbers are stale.
3. "Admitted set equals the r4 selection": 7,107 admitted vs 4,573 selected; see §10.3.
4. `r4_draft.py.txt` is not a faithful twin of the loader: it stages the 4 unselected base ABO models (L28; the loader rejects them, `selection-r4.ts:278`, since `ctx.rows` is the universe, `:155`), takes `seeded[0]` (L31), skips an anchorless family silently (L34).
5. Review citation: the brief's "F6 / `selection-r4.ts:71`" is **F7** in `CV2-05f1b-review.md:70`. Already fixed in code (`r3FileSha256`, `selection-r4.ts:72`), but `loadSelectionR4Bulk` checks only the cited sha, not the path; only the CLI verifies the path (`a09-cli.ts:347`), never the importer.
6. Stale text: pipeline spec §4.4.3 (`CV2-05f-bulk-abo-pipeline.md:441`) and 05f3 spec §3 facts 12-13 say `derivation` is `{dryRunReportSha256, candidatesSha256}` and the report has no families sha; code has `familiesSha256` in both (05f3-0). `a09-additions.ts:75-78` still says the pins "do not exist yet". Amended in Part 1.
7. `anchorCount` counts new anchors only (`bulk-import.ts:479`, 4,306), not all anchors (4,518) nor `selection.records.length` (4,573).
8. Rev 2 (review F1): the first draft said run 2 differs from run 1 only by `selectedSeed`; the adapter also adds `selection_difference` information, the report's `selection` block changes and three source artifacts are added (§10.4).

## 13. Open questions for the owner

1. **Family size cap.** `MAX_FAMILY_MEMBERS` is 40 (CV2-05v §7.4). The tool stops on a family with more admitted members; we do not know yet whether one exists. If it does: raise the cap in a reviewed loader change, or move the surplus to `staged` with a new reason `family_member_cap_exceeded`? (Default: stop and ask; only needed if `print` shows one.)
2. **A sibling that outranks the anchor.** In a family without a seeded model, the loader re-derives the anchor over all admitted members (`selection-r4.ts:271-274`), siblings of seeded families included. If a sibling would outrank the best non-sibling, the freeze stops with `r4_sibling_outranks_anchor` (fail closed, the loader is not changed; decided by the orchestrator). Whether one exists is only known after `print`; if so the options are to exclude the sibling from the families file or to relax the loader rule (a reviewed change).
3. No other owner decision is needed for the tool. The release in §7 is the owner's go on the numbers. This spec has no live write and no push.

## 14. Review resolution (architect review of rev 1: APPROVE WITH CHANGES)

Every finding was checked against the code before being written in.

| # | Finding | Verified | Resolution |
|---|---|---|---|
| F1 | §10.5 wrong: run 2 differs by more than `selectedSeed` | yes: `a09-adapter.ts:537-543` adds `selection_difference`, `:891-913` puts it in record information, `gate.ts:490` copies it, `selection.bOnly` and `sourceArtifacts` (`a09-cli.ts` loads r4 files and the report through `load`) change | §10.4 exact allowed diff, `diffRun1bRun2`, tested on a scenario pair; fixed revisions `a09-bulk-r4-run1b` / `a09-bulk-r4-run2` (§10) |
| F2 | `verify-run2` must call `verifyBulkImportInputs` | yes (`bulk-import.ts:386-540`) | §10.2 replaces the hand-written items; admission equality and the F1 diff kept |
| F3 | bind the base bundle in the identity check | yes (`r3-freeze.ts:179-197`; the adapter report holds the same fields) | §5 base-bundle bullet, codes `r4_report_*_mismatch` |
| F4 | derive or prove `--r3-cite-path` from `gate.sourceArtifacts` | yes (`gate.ts:549`, merged manifest artifacts incl. loaded files) | §2: derived, one `selection` entry with sha `7e78ed6c...`, `r4_r3_cite_path_mismatch`; the flag is only an optional assertion; server guard in §10 |
| F5 | injectable pins/data; round trip on `bulkImportScenario`; drop JSON fixtures | yes (`testing/bulk-import-synthetic.ts:113-245`) | §1 signature, §9 round trip and literal-sha golden; two scenario adjustments noted (revision constants, `runOneReport` hash from the run-1 variant bytes) to be confirmed when implemented |
| F6 | `--expect-bulk-sha256` / `--expect-families-sha256` | yes | §1, §7, `r4_expected_sha_mismatch`; count flags removed |
| F7 | `FAMILY_ATTACH_PINS` and the flipping tests | yes (`family-attach-types.ts:98-107`; tests at `:223`, `:256`, `bulk-import.test.ts:81`) | §8: r4 and sibling pins point at `BULK_REVIEWED_PINS` in P1, `variantLabelsSha256` stays null (wave 2); tests listed with the commit at which each flips |
| F8 | inspector aliases `src/index.ts`; `dist` scope; exports entry | yes (`build-catalog-inspector.mjs:51-52`; `package.json:34` pattern) | §1 `exports["./r4-freeze"]`, §8 IB-2 reproducibility and `dist` scope |
| F9 | G-0 failure handling; guard checks | yes | §11 05f2d-3 STOP rule, §10 server guard, fixed revisions |
| F10 | cut the cross-language vitest and random fixtures | accepted | §9 twin = pytest on the golden plus the release-time sha comparison |
| F11 | tripwire wording | yes (`selection-r4.ts:29,51`; staged in U = 459, the 18 outside) | §6 rewritten: hard failures only pins and invariants; `print` lists regex/64 violations |
| F12 | nits | yes (`a09-cli.ts:487-495`; adapter report has `selection.revision` but no run revision; `bulk-import.ts:422-447`) | top-level `selectionR4`, no report revision check, `category_role_keys_mismatch` added, manifests/registry flags are transport checks, stale docs amended in Part 1. **Modified, not rejected:** the wrapper reads leaves via `embeddedBulkData()` (the generated copy of `data/canonical-leaves.json`, the same bytes the importer verifies) rather than opening `canonical-leaves.json` directly; this follows F5 and keeps one data source |

No finding was rejected.
