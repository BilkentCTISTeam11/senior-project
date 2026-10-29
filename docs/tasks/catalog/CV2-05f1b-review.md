# CV2-05f1b independent code review (gate profile adapter, additions merge, r4 loaders, golden fixture)

Date 2026-10-28. Branch `feature/catalog-v2-next`, uncommitted tree. Reviewer: independent Code Reviewer agent (review only: no edit, commit, DB, network, server or tmux).
Spec: `CV2-05f-bulk-abo-pipeline.md` (row 05f1b, §4.1, F1/F5/F7/F16), `CV2-05f-architect-review.md`, evidence `CV2-05f1b-validation.md`.
Out of scope as instructed: 05v-1 work (apps/api, worker catalog-import tests, CV2-05v docs), `CV2-03-assets-handoff.md`, `assets/`.

## Verdict: CHANGES REQUIRED (small)

The design is sound and the isolation between profiles is well built. Two defects should be fixed before the commit because they break the very run this change exists for (F1, F2). Everything else is a recommendation or nit.

What is good: the profile is a property of the additions id set, not of a record; unknown or inconsistent options throw before any record is read; both the gate and the adapter independently refuse numeric evidence outside the bulk profile (defence in depth); `BULK_REVIEWED_PINS` fails closed at every consumer; the golden fixture is generated, byte-compared and sha-pinned; the mixed-run test compares gate record, adapter row and manifest record with `stableJson`.

## Checks I ran (all local, read-only)

| check | result |
|---|---|
| `packages/catalog-manifest` `tsc --noEmit` | exit 0 |
| `packages/catalog-manifest` `vitest run` | 8 files, 286 tests passed |
| strict-proof script (`.../scratchpad/strict-proof.ts`) | reproduces `gateSha256 b1577024...5d7a`, rebuilt report sha `7c15cbcd...dde9`, `hasBulkKeys false`, for default options and `{profile:'strict'}` |
| my own differential, HEAD vs working tree | `git archive HEAD` of `packages/catalog-manifest` plus `tools/catalog-cv2` extracted to the scratchpad; the synthetic strict `scenario()` and `supplementScenario()` run through `adaptA09Final` + `evaluateGate`; `stableJson({report, manifests, gate})` sha is identical in both trees (`c60e61f5...b075` and `a2a60eba...26e2`) |
| r3 selection sha | raw bytes sha = `sha256(stableJson(parsed))` = pinned `7e78ed6c...c9fc`, so the `loadSelectionR4Bulk` base check (`selection-r4.ts:71`) works on the real file |
| worker typecheck and tests | **skipped**: they need a fresh `catalog-manifest` build; I did not build (the implementer reports a scratch-dir build, 297 tests passed; not independently re-run) |

## Answers to the focus points

**Strict path byte-identical: is the proof sound?** Yes for what it claims, with one honest limit. The script recomputes the gate from the real S-run `manifests.json` and compares it byte for byte with the stored `report.gate`; this is the only function whose strict code path was edited in a way that could change real data, and it holds with and without `{profile:'strict'}`. The "rebuilt report sha equals the pin" line is partly tautological, because `adapter`, `inputPins` and `processedFacts` are copied from the stored report; only `gate` is actually recomputed. The adapter half cannot be replayed locally (A's bundle is on the server). My differential closes part of that gap on synthetic strict and supplement bundles, and the three untouched test files pass. Residual, low: the reason vocabularies (`A09_REVIEW_REASONS`, `A09_BUDGET_REASONS`, `A09_EVIDENCE_REASONS`) and `A09_FLAG_DISPOSITION` consumers are global, not profile-scoped, so a strict record that carried `scale_outlier` etc. would now be `review` instead of `unknown`. Real S-run data carries none of these, so the pinned report is unaffected. Say this in the validation note so it is not read as "adapter strict path proven on real data".

**Deviation 2 (all-null `BULK_REVIEWED_PINS`): acceptable.** Every consumer fails closed: `sha()` and `parseSiblingOfSeeded` throw `bulk_pins_unset`, `Number.isSafeInteger(null)` fails the count check, the CLI compares r4 flags to the pin and rejects when the pin is null, and a test covers the default-pins refusal. Injection points (`A09AdditionsInput.pins`, `runA09Mode(..., bulkPins)`) mirror `A09_REVIEWED_PINS`, and `cli.ts` never passes them. See F9 for a small ordering nit. (Note: the validation doc numbers this as deviation 2; the owner_drop_family exemption is its deviation 3, caps appear in sections 4/5 and "deviation 7" there is the vocabulary list. I answer by topic.)

**Profile isolation.**
- Bulk leaking into strict: the bulk id set comes only from `additions.gateIds`, built from the additions bundle after id and `source:modelId` disjointness is checked against the merged base (so a supplement record cannot be shadowed either). I found no path by which a base record gets `bulk === true`.
- Strict records relaxed: the bulk branch in `gate.ts` only replaces the appearance and front checks for ids in `bulkIds`; all other checks (licence, origin policy, dimensions, budget, images) are shared. A base record with `numeric_gate_only` information, a `front.basis`, or a `front_screen_receipt` front is `profile_evidence_mixed` in the gate (the receipt check covers only the front-bound artifact, see F6) and in the adapter (covers any such artifact), and `numeric_gate_only` as an A flag still hits `source_flag_unknown` in the strict table.
- Unknown profile: fail closed (`gate_profile_unknown`). Strict with `bulkIds` or a policy digest, bulk without ids or without a valid digest, non-`abo:` ids, and ids missing from the manifests all throw (`gate.ts` option block and the `gate_bulk_record_missing` loop). Tested.
- `profile_evidence_mixed`: correct in both directions. One non-issue to know: in the gate, `numeric_gate_only` information is checked against `options.policySha256`, and the adapter writes that information from the same pinned digest, so that equality is structurally satisfied; the real binding to the pin is the adapter's flag-detail comparison plus the INPUTS `bulk_profile` check in the merge. That is fine, just not independent.

**Numeric reviewer pattern and marker binding.** `^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$` has no multiline flag, so there is no trailing-newline bypass; `basis` and `reviewer` are required together; the reviewer never reaches the manifest (strict `AttestationSchema` has no such field), so it is enforced only at parse time, which is where the spec puts it. The marker is bound to the policy digest via flag `detail` equality (`stableJson`) and the information entry. The reviewer deliberately omits the policy digest (spec §2.2). The 12 hex digits are not tied to anything B can check (F8).

**`mergeA09Additions`.** Id, `source:modelId` and family checks are right, `siblings` must exist in the bundle and must collide with a base family, nominal exports must be empty, one-path-two-digests is caught twice (`a09ExpectedRefs` and the input union). Deviation 4 (the `owner_drop_family` exemption) is acceptable in principle (F10 collisions are real) but is wider than its justification; see F5.

**selection-r4 loaders and anchor re-derivation.** The rule text is pinned as a literal in the Zod schema, ordering is correct against the spec tuple, seeded families keep their r3 anchor, new anchors are re-derived from this run's gate verdicts, and the reconciliation of selected ABO records with anchors is exact in both directions. Gap: completeness is not checked (F2).

**CLI flag validation.** Sound: `--profile` is required with `--additions`, `bulk-abo-1` without it is refused, `strict` is the only other accepted value, r4 flags are all-or-none and need `--additions`, r4 shas must equal the pins, directory overlap is rejected for all three bundles, flags unknown to a mode are left over and refused by `take`. One cap problem (F1).

**Memory and size caps.** The 256 MiB additions cap is generous but not unsafe (a 256 MiB string is below V8's string limit; the realistic file is about 37 MB). The problem is a different cap (F1). Scale test figures (RSS growth 809 MB, 1.2 s adapt, 0.3 s gate) are credible and the test asserts only loose bounds, which is the right call for a CI test.

## Findings

### F1. Medium-High (must fix): `--dry-run-report` and facts are read through the 32 MiB `load` cap, but run 1's report is about 30 MB at 7.3k synthetic records
`apps/worker/src/catalog/a09-cli.ts:308` (`load(dryRunReportPath)`) goes through `cli.ts:60` (`hardReadCap: 32 * 1024 * 1024`). The validation doc measures `report.json` (gate + adapter only) at 30,502,128 bytes for synthetic 7,300 records, which is 93% of the cap. The real `report.json` also carries `inputPins` and `processedFacts`, and real records are larger than the synthetic ones (the spec itself extrapolates the manifests to 136 MB). Run 2 would fail with a read-cap error at 05f2d, after the whole of run 1. The same cap applies to the processed-facts loads (`a09-cli.ts:336`) for 7.3k records, which the scale test never exercises.
Fix: the CLI only needs the sha of the report, so read it with a larger bound (for example the 256 MiB additions cap) or hash it without parsing; give `load` an optional `readCap` argument and use it for the report and the `--facts-*` files; add a CLI test that feeds a report just above 32 MiB.

### F2. Medium (must fix): `loadSelectionR4Families` never checks that the families file covers every admitted model and every blocked one
`selection-r4.ts:215-236`. With `rows` it verifies that listed members are admitted and listed staged models are blocked, but not the converse. An admitted ABO model that is in neither `families[].members` nor `staged` is silently dropped from wave 2; a blocked model that is simply omitted is equally invisible. A family whose admitted members are only partly listed passes too. The spec says "every admitted model is a member" and `staged` holds the models that failed a gate, and 05v §7 relies on the file as the complete frozen record. The tests (`bulk.test.ts:952-1049`) have no such case.
Fix: when `rows` is given, require the union of `members` and `staged` model keys to equal the set of all ABO rows of the run (base and additions), `members` = exactly the admitted ones, `staged` = exactly the blocked ones (decide explicitly how the 18 non-admitted base records of the 285 are represented, probably staged with their reasons, or restrict `rows` to additions plus selected base), and add the missing-member and missing-staged tests.

### F3. Low-Medium: family collision rule does not check that the colliding base family is a seeded one
`a09-additions.ts:168-175`. `sibling_of_seeded` is defined as "family contains a seeded model", but the check only needs `collides` with any base family (including a quarantined or owner-dropped one). A wrongly pinned sibling list could therefore attach a sibling to a non-seeded base family and pass `additions_sibling_not_of_seeded`.
Fix: compute `seededFamilies` from base records with `selectedSeed === true` (or status `accepted`) and require siblings to collide with that set.

### F4. Low-Medium: `additions_family_collision` message does not distinguish the three accepted exceptions in the report
Nit on observability: the report's `bulk` block counts siblings but not owner-drop-family records that share a base family. Add `ownerDropFamilyCollisions` (count and ids) next to `siblingsOfSeeded` so a reviewer sees the exemption is used and how often (spec F10 expects exactly 3 families, 9 models).

### F5. Low-Medium: deviation 4 (owner_drop_family exemption) is wider than its reason
`a09-additions.ts:172`. Any quarantined addition that merely lists `owner_drop_family` among its reasons may share any base family, including a seeded one. It is harmless for the seed itself (the record is blocked by the review reason and cannot be an anchor), but it makes the reason code a bypass of the disjointness rule, and a builder bug that emits it wrongly would hide a real collision with a seeded family. The spec (F10) names three families and nine models.
Fix: also require that the collided base family contains no `selectedSeed` record, or pin the three family keys in `BULK_REVIEWED_PINS` and assert exactly those; keep the existing test and add a negative one (owner_drop_family record colliding with a seeded family must still throw).

### F6. Low: gate strict-side receipt check is narrower than the adapter's
`gate.ts:259-262, 348-352`. The strict branch rejects a `front_screen_receipt` only when it is the artifact bound as `frontView`. The adapter rejects any `front_screen_receipt` in `sourceArtifacts`. The gate is documented as the authority that must not trust the adapter, so make it symmetric: `record.sourceArtifacts?.some((a) => a.kind === FRONT_SCREEN_RECEIPT_KIND)`.

### F7. Low: r3 base binding uses `sha256(stableJson(parsed))` instead of the file bytes
`selection-r4.ts:71`. It works today because the committed r3 file is canonical (I verified on the real file), but it conflates "file sha" with "canonical content sha". The CLI already has the raw bytes and the pin (`selectionFile.artifact.sha256`). Pass the raw sha from the CLI and compare to that; keep the canonical comparison only as a second check. This avoids a confusing `selection_r4_base_mismatch` if anyone reformats r3.

### F8. Low: the 12-hex digest in the numeric reviewer is not bound to anything B can check
`a09-final.ts` reviewer pattern. The spec defines it as 12 hex of the S1f tool+calibration receipt sha, which B does not see, so any 12 hex digits pass. Cheap hardening without new inputs: require every additions record to carry the same reviewer string (one tool+calibration receipt per bundle), and report that single value in `report.bulk`.

### F9. Nit: pins are checked after the whole bundle is read
`a09-io.ts` reads up to 256 MiB per file before `parseA09Bundles` reaches `bulk_pins_unset`. While the pins are null this means every `--additions` run reads and parses the bundle before failing. Check `BULK_REVIEWED_PINS`-shaped pins first (in `runA09Mode`, before `parseA09FinalDir`) so the fail-closed refusal is immediate and cheap.

### F10. Nit: `--dry-run-report` is bound only by its sha
The families file `derivation.dryRunReportSha256` is compared to the sha of whatever file is passed; the file content is never checked against this run. Since `rows` are re-derived from the current run, this is provenance rather than safety, but parsing the report and requiring `adapter.bulk.manifestSha256` and `adapter.bulk.policySha256` to equal the current run's values would make a stale report from a different bundle impossible. Do it together with F1.

### F11. Nit: test hygiene
- `bulk.test.ts:1148-1151` keeps `void factsFor; void verifyAll; void ALIASES; void R2_IDS;` only to silence unused imports. Remove the imports.
- The scale test omits `verifyAll`, facts and the INPUTS volume (7,299 per-id receipt pins plus shared pins), so its 30 MB and 75 MB figures understate the real run. Name that limit in the test comment, as the validation doc already does for the reads.
- The golden quarantined record carries all eight new reasons at once (vocabulary coverage). That is fine as documented, but it also means the golden fixture never exercises a single-reason quarantine; 05f1 should add one in its own tests.
- `FRONT_FLAGS` in `selection-r4.ts:114` lists `front_not_attested`, which under the strict disposition is a blocking reason, never an information row, so only `front_unscreened` can actually occur on an admitted bulk record. Harmless; add a comment.

### F12. Nit: downstream awareness
Any consumer that re-runs the gate with default options (for example the 05f3 importer) will mark every bulk record `profile_evidence_mixed`; that is the intended fail-closed behaviour, but 05f3 must call `bulkGateOptions(report.bulk)` and reject a report without it. Put that sentence in the 05f3 spec.

## Recommendations on open questions

1. **Reason codes of S1/S3/S4 (A's `INVALID_GEOMETRY`, `TRIANGLES`, ...).** Keep fail-closed: unknown means status `unknown` and a non-empty `unrecognisedReasons`, which blocks. Have 05f1 export one committed JSON (`reason-codes.json`: tool code to lowercase A09 reason) and add a B-side test that every mapped reason is in the three vocabularies; extend the lists only in a commit that also adds that test row. Do not add a wildcard or a prefix rule.
2. **Who fills `BULK_REVIEWED_PINS`.** The orchestrator, as separate small reviewed commits (policy, candidates and sibling shas at 05f2a/05f2b; bundle sha and count at 05f2c; r4 shas at 05f2d), each with a test that asserts the pin shape (hash or null) and that no partial set of the first five is committed (all five set, or all null). Remember the worker needs a catalog-manifest rebuild after each fill.
3. **One receipt file per id, or one bundled receipt?** One file per id. Reasons: the gate binds `front.artifactSha256` to the record's own re-hashed `front_screen_receipt` (S2 "own references" rule) and the A-04 contract's `view_receipt_sha256` is defined as the sha of that id's feature row; with a bundled file all 7,299 records share one `evidenceSha256`, so one changed row invalidates every record and the binding no longer proves per-record content (it would need a Merkle path B cannot re-hash today). The cost is small: roughly 7,299 INPUTS entries (about 1 MB of JSON), 7,299 tiny re-hash reads next to a 15-20 GB asset re-measure, and about 5 KB per record already measured in the golden fixture. If a completeness index is wanted, add a separate sha-pinned `front-screen-index.json` (id to receipt sha) as an extra `bulk_*` INPUTS entry, but keep it advisory, not evidence.
4. **INPUTS must repeat final-v1's shared pins identically.** Keep the builder assertion, and add a cross-language contract test in 05f1: run the real builder output (or the golden) through B's `parseA09Bundles` against a final-v1 fixture in CI. B already throws `conflicting_hash_pin`, so a drift fails closed; the test just moves the failure from the live run to CI.
5. **r4 must cite r3 by the exact `--selection` path.** Acceptable: a wrong path fails closed (file missing or `selection_artifact_mismatch`). Have the 05f2d builder take the path from the same variable it passes to the CLI and add one 05f2d test for it.
6. **Real-size re-measure.** Do it at 05f2c as planned, but after F1: measure the three real reads (manifest, INPUTS, report) against the caps, plus `--facts-*`. Chunking is not needed at the measured sizes; the first limit hit will be a read cap, not memory.

## Files reviewed
`/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/{gate,schema,a09-final,a09-adapter,a09-supplement,index,a09-additions,selection-r4,bulk.test}.ts`, `testing/bulk-synthetic.ts`, `fixtures/bulk-golden-v1/`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/{a09-cli,a09-io,a09-cli.test}.ts`, `.prettierignore`. Scratch files (not in the repo): `.../scratchpad/diffrun.ts`, `.../scratchpad/r3chk.ts`, `.../scratchpad/headcm/` (HEAD export).

## Verification of the section 8 fixes (2026-10-28, same reviewer, read-only)

Re-run: `catalog-manifest` tsc exit 0; vitest 8 files / 290 tests pass; worker `tsc --noEmit` exit 0 and vitest 24 files / 298 tests pass against the rebuilt dist; strict proof still `gateBytesEqualReportGate true`, `equalsPin true` for default and `{profile:'strict'}`; my HEAD-vs-tree differential on the synthetic strict and supplement scenarios is still byte-identical (`c60e61f5...`, `a2a60eba...`).

| finding | status |
|---|---|
| F1 | Fixed as described (`readCap` on `load`, 256 MiB for report and facts, 33 MiB report test). Facts at real scale remain untested at CLI level; acceptable, re-measure at 05f2c. |
| F2 | Fixed: `selection-r4.ts:238-242` enforces exact coverage; two tests. Known limit stated by the implementer (non-admitted base ABO records outside r3 are not in the universe) is acceptable. |
| F3, F5 | Fixed on the adapter path (seeded = families of base records in B's selection); negative tests present. See new V1. |
| F4, F6, F7, F8, F9, F10 | Verified in code or tests as described. |
| pin shape | Present and passing. |
| Q decisions | Agree. |

**seed-import.test cap 160,000 to 200,000: justified.** `dist/index.cjs` is 160,942 bytes (index.js 101,784), only 942 bytes over the old cap. The growth is code (gate profile, additions merge, r4 loaders; the d.ts grew too), the golden fixture is not imported by `index.ts`, and the `embeddedMarkers` and `SEED_IMPORT_PINS` absence checks in the same test still run and pass, so no seed data is embedded. 200,000 leaves 24% headroom, more than needed; a cap near 170,000 would keep the tripwire meaningful (nit, not blocking).

**V1 (Low-Medium, recommend fixing, not blocking): parse-only modes will reject the real bundle's owner-drop siblings.** `a09-additions.ts:178-198`: when no selection is supplied (`a09-parse`, `a09-descriptors`) every base family counts as seeded, so `droppedOk` is false and a quarantined `owner_drop_family` addition that shares a dropped base family throws `additions_family_collision`. The validation text says these modes only keep a "weaker" rule, which is true for siblings but the opposite for owner-drop records (stricter). The real bundle will contain such records (F10: B07B4Z9BS4, B0857JPHNF, B07WBYQQ8F), so `a09-parse` and `a09-descriptors` would fail on it while dry-run passes. Fix: without a selection, apply the old rule (any base collision allowed for sibling or owner-drop records) and leave the strict seeded check to the dry-run, plus one test of `parseA09Bundles` without `seeded` on an owner-drop record.

### Final verdict: APPROVE (conditional on V1 being fixed in 05f2b/before the first real `a09-parse`; V1 does not affect any current test, the strict path, or the committed pins, which are all null).
