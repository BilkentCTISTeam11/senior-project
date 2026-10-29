# CV2-05v-6b validation: pure family-attach planner, classes, chunking, upload plan (and the 05v-5 review carry-overs)

Date 2026-10-29. Branch `feature/cv2-05v-6b` from `origin/main` 631350b (PR #37, 05v-5; 05v-6a and 05v-1b are in it). Spec:
`CV2-05v-2-6-wave2-spec.md` rev 3 / 3a (rev 3b adds two sentences, see "Spec edits"), section 9.2-9.3, section 8 (photo chip), architect items A1-A3 (6c,
not here), B3, B5, B6, owner answers Q1 and Q9. No push, no live action, no catalogue database touched. Scratch resources only: database `keyif_v6b_e2e`,
Redis DB 4, bucket `keyif-v6b`, all dropped (see "Scratch resources").

## What was built

All new code is pure (no file system, network, process or environment access; a test asserts it) and lives in `packages/catalog-manifest`, exported through the
new subpath `@keyif/catalog-manifest/family-attach` (importer-only, like `seed-import`: it embeds the seed data, so `index.ts` never re-exports it).

| item                                                                                                                                                                                                                                                                                                                                                            | where                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `planFamilyAttach(input)`: classes, codes, family rows, price, names, identities, chunks, canary, upload plan, `planSha256`                                                                                                                                                                                                                                     | `src/family-attach.ts`                                                               |
| shared types, constants, plan/labels/member schemas, snapshot types, `FAMILY_ATTACH_PINS` (all `null`, fail closed `bulk_pins_unset`)                                                                                                                                                                                                                           | `src/family-attach-types.ts`                                                         |
| `verifyAttachInputs` (pins, strict parses, bulk gate recompute with `bulkGateOptions(report.bulk)`, selection r4 loaders with exact coverage and the anchor rule, labels file, per member admitted + `identity.productKey` + registry + licence), `attachMemberSources`, `loadVariantLabels`, `buildVariantLabelsFile`, `familySortOrder`, `embeddedAttachData` | `src/family-attach-inputs.ts`                                                        |
| synthetic builder (families of any size/axis/mount, healthy snapshot, knobs to break one thing at a time)                                                                                                                                                                                                                                                       | `src/testing/attach-synthetic.ts`                                                    |
| golden plan                                                                                                                                                                                                                                                                                                                                                     | `src/fixtures/family-attach-golden-v1/plan.json` (regenerate with `UPDATE_GOLDEN=1`) |
| tests                                                                                                                                                                                                                                                                                                                                                           | `src/family-attach.test.ts` (51), `src/family-attach-inputs.test.ts` (16)            |

### The plan (spec 9.3)

- **Member classes** `CREATE | NOOP | CONFLICT | STAGED | BLOCK`, **family classes** `ATTACH | NOOP | STAGED | CONFLICT | BLOCK`. The spec lists four family classes; `BLOCK` is added so a
  family with a BLOCK member is never packed into a chunk (deviation, recorded here).
- **Codes** (all tested): NOOP (bound, equal `record_sha256`, manual edits kept; also for a retained standalone sibling and for a published sibling under an INACTIVE anchor);
  CONFLICT `member_changed`, `member_foreign_binding`, `id_taken`, `slug_taken`, plus `family_id_taken`, `family_vendor_mismatch`, `family_anchor_not_member` (family rows);
  STAGED `family_not_bound` (no snapshot row, no source product, no or several anchor models, no anchor product), `anchor_withdrawn` (deleted, taken down, vendor not APPROVED),
  `anchor_inactive` (OD-3, with the withheld count in `counts.withheldAnchorInactive`), `family_category_diverged`, member-level `label_indistinguishable` (the rest of the family attaches);
  BLOCK `family_too_large`, `variant_label_collision`, `price_area_invalid`, `placement_anchor_not_allowed`, `placement_rule_missing`, `category_unusable`, `plan_vendor_free_missing`,
  `mobile_derivation_pending`, and `label_mount_missing` (a mount-differing member whose label does not name its mount: the labels file and the manifest disagree).
- **STOP** (a thrown stable code, exit 2, nothing written because the planner is pure): `anchor_mismatch:<productKey>` (the families file anchor differs from the provenance anchor; checked for
  every family before anything is classified), `attach_member_source_missing`, `attach_labels_missing`, `attach_input_invalid`. The anchor is never re-ranked: a sibling that would out-rank it changes nothing (tested).
- **`family_too_large` counts members after the attach** (existing member rows of the family, the anchor, and the CREATE members, each product once): 40 passes, 41 blocks every CREATE member
  (tested at 40/41 with existing rows, and for a 40-member family from nothing). The real registry has no family above 21 members (max 21, 0 over 40, read from `assets/abo-families.json`), so this is a safety net.
- **Owner Q9**: a mount-differing sibling is a normal CREATE with its own `anchor_type`/`fixture_type`, the label's mount phrase and the anchor's UNSCALED import price (tested: twice the width, other mount, same price;
  same mount, twice the width, scaled). `counts.mountDiffers` counts them; the BLOCK `placement_anchor_not_allowed` still applies to its own mount; the canary contains a mount-differing family when the wave has one.
- **Identities** as spec 9.3: product `uuid5(modelKey + ':product')`, family `uuid5(productKey + ':family')`, asset `uuid5(modelKey + ':asset:1')`, image `uuid5(modelKey + ':image:' + sha256)`; a bound row takes its ids
  from provenance; a deterministic id held by an unrelated row is `id_taken`, never adopted. Created siblings copy the anchor's vendor and category from the SNAPSHOT; name `deriveSiblingName(anchor live name, label)`,
  slug `deriveSiblingSlug(name, modelKey)`, price `deriveFamilyPrice` over `seedProductDefaults(familyProductKey, expectedCategory)` (the frozen import price) with the category band; object keys per sibling product via `seedObjectKeys`.
- **Waves and chunks** (B5): `wave = seeded | new` per family (anchor in the r3 selection or not); chunks never mix waves, `seeded` first; chunk 0 is the stratified canary of the first wave that has work
  (at most 25 families and 100 new products): greedy cover of the strata present in that wave (axis class of the family, `photo` for a family with a photo-chip member to create, the import mount of the anchor
  and of every member to create, `mountDiffers`), ties and the fill-up in `sha256(productKey)` order; the plan reports `canary.covered` and `canary.uncovered` (strata the caps could not fit). The rest are packed greedily in whole
  families up to 500 new products per chunk, sorted by `productKey`. Only ATTACH families are packed. Tested: no family split, no chunk over its cap, seeded before new, canary only chunk 0, the six strata-carrying
  families among 200 fillers all in chunk 0, the 25-family fill-up equals the first 25 in hash order, the 100-product cap with a reported uncovered stratum.
- **Upload plan**: the objects (primary, mobile, images) of the CREATE members of ATTACH families only, sorted by key, with `uploadPlanSha256`; a member whose mobile file the worker still derives is BLOCK `mobile_derivation_pending` until
  `derivedMobile` names it (then the derived facts are uploaded).
- **Exit code** helper `attachPlanExitCode`: BLOCK 2, CONFLICT 3, else 0 (STAGED is reported, not an error).
- **`planSha256`** covers the input digests, every family and member with classes and desired rows, counts, chunks, canary and upload plan. Tested: independent of input order, sensitive to each of the nine input digests,
  to a bound sibling, a changed record sha, a label, the anchor name, the vendor id, the defaults and the wave.
- **Labels stable under a partial attach** (tested): `sortOrder`/ordinals come from `familySortOrder` over the WHOLE frozen family (anchor 0, others by model key), so the remaining members of a partly attached family keep
  label, id and rows; `loadVariantLabels` re-checks the file against the families file (derivation sha, exact coverage, sort order, unique valid labels, chip flag iff ordinal label, held only for a chip, the anchor neither chip nor held,
  one axis for the word-label members, colour only on a colour axis, known facet tokens and material keys).
- **Member-level hold** replaces the rev-2 family-level "any ordinal member holds the whole family" (superseded by rev 3 / Q1); the corresponding row of the section-10 test list is covered by the member-level tests.

### What 6b deliberately leaves to 6c

`attachSnapshot` (worker, read-only session, `FOR SHARE`), apply, R2 upload, per-chunk HEAD preflight (B3), rollback/deactivate kind and `--wave`, report, wrapper capability probe and runbook. The snapshot is an argument of the planner
(`AttachSnapshot` in `family-attach-types.ts` is the contract 6c's query must fill). `verifyAttachInputs` does not reject a sibling's mount; the planner BLOCKs it (spec 9.2 says verify checks the role table, but spec 9.3 and the section-10
test list require a BLOCK for a forbidden mount, which a thrown verify error would make unreachable).

### Review carry-overs applied

1. **Photo chip with a mount phrase** (05v-5 review, decision (a)): label `Seçenek n · <mount phrase>`. `ordinalLabel(n, phrase)` and `isOrdinalOptionLabel` (labels module) and the API's `isOrdinalLabel`
   (`apps/api/src/catalog/product-families.ts`, with the exported `ORDINAL_MOUNT_PHRASES`) accept exactly `Seçenek <n>` plus an optional ` · Zemin|Duvara monte|Tavana monte|Yüzey üstü`. The parity test compares both
   sides on every mount phrase and on ten refusal cases; the API spec gained the positive/negative cases. A chip with a mount phrase keeps `photoChip: true`, axis `OTHER` and its photo. **UI chip detection:** there is none on `main`
   yet (3a/4 are not merged); the open branches that use `isOrdinalLabel` (2a/2b, `product-families.query.ts`) pick the new regex up automatically and 3a/4 must use the API's `chip` field instead of matching the label.
2. **Size parser**: `(?![a-wyz])` after the letter units (05v-5 review). `Panel 10cmx20cm` gives `10 × 20 cm` (also `10cmx20cmx30cm`, `12inx16in`, `60mmx90mm`); `Ink`, `Individual`, `inside`, `Inky`, `incher`, `cmy` stay refused.
   The earlier test row `7 cmx` ("not a size") is removed on purpose: with the reviewer's pattern it reads as `7 cm`.
3. **Waves and canary**: `wave` label and stratified canary as above (B5). A1-A3 and B3 belong to 6c.

### Spec edits (docs only)

`CV2-05v-2-6-wave2-spec.md`: section 8 photo-chip paragraph gains the "Rev 3b" sentence (label with mount phrase; UI uses the API's `chip` field); the `family_too_large` row of 9.3 says "counted after the attach" and
"non-finite". Nothing else changed.

## Package wiring

`package.json` exports `./family-attach`; `tsup.config.ts` adds the entry and sets `splitting: false`. Reason: with ESM code splitting the seed data shared by `seed-import` and `family-attach` moved into a chunk and the existing size
test "the seed-import entry carries the data" failed. Every entry is now self-contained (the CJS output always was). Consequence: `dist/index.js` (ESM) grows from 68 KB to 148 KB (it inlines shared modules); the cap tests (170 KB) pass
(`index.cjs` 161,099 bytes unchanged, `index.js` 147,911). `family-attach.cjs` 243,847 bytes.

## Commands and results

| check                                                                    | command                                                                                                        | result                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| install                                                                  | `pnpm install --frozen-lockfile`                                                                               | up to date                                                                                                                                                                                                                           |
| build                                                                    | `pnpm --filter './packages/*' build`                                                                           | 0 errors                                                                                                                                                                                                                             |
| prisma                                                                   | `pnpm db:generate`, `pnpm db:deploy` on `keyif_v6b_e2e`                                                        | ok, all 45 migrations                                                                                                                                                                                                                |
| lint                                                                     | `pnpm lint`                                                                                                    | clean (`--max-warnings 0`)                                                                                                                                                                                                           |
| typecheck                                                                | `pnpm typecheck`                                                                                               | 0 errors in all workspaces                                                                                                                                                                                                           |
| format                                                                   | `prettier --check` on the new files                                                                            | clean (`apps/api/src/catalog/product-families*.ts` were not prettier-clean on `main` either and are left as they are)                                                                                                                |
| unit                                                                     | `pnpm test` (scratch env)                                                                                      | jobs 13, scene-schema 137, scene-engine 622, catalog-manifest 451 (+4 skipped; 51 family-attach, 16 family-attach-inputs, 92 variant-labels), web 943 (+1), worker 500, api 407 (+3 skipped), mobile (jest) 1173 (+1 todo): all pass |
| seed data                                                                | `pnpm --filter @keyif/catalog-manifest seed-data:check`                                                        | clean                                                                                                                                                                                                                                |
| api-client                                                               | `pnpm --filter @keyif/api-client check` (scratch env)                                                          | no diff                                                                                                                                                                                                                              |
| scene packages                                                           | `git diff --stat origin/main -- packages/scene-schema packages/scene-engine`                                   | empty                                                                                                                                                                                                                                |
| API e2e (touched: `product-family-guards`, `catalog`, `catalog-credits`) | `vitest run --config vitest.e2e.config.ts <3 files>` on `keyif_v6b_e2e`, Redis DB 4, bucket `keyif-v6b`        | 3 files, 31 tests passed                                                                                                                                                                                                             |
| API e2e, whole suite                                                     | same config, worker (`pnpm --filter @keyif/worker dev`) running on the scratch resources, `MAIL_PROVIDER=noop` | **46 files passed, 410 tests passed, 1 skipped**                                                                                                                                                                                     |

Note on a first full API e2e run: it was started without the worker and with the shell's `MAIL_PROVIDER=smtp` and showed 11 failing files (capture/asset worker waits, `t.mail.sent` undefined). Those 11 files all pass with the worker
running and `MAIL_PROVIDER=noop` (87 tests), and the final whole-suite run above is clean. The change in `apps/api` is one exported regex that no runtime code on `main` calls, so the e2e result does not depend on it; the run is
evidence that the tree still works, not a test of the regex (that is `product-families.spec.ts`, 18 tests).

Real-data sanity read (private, untracked inputs, nothing written): `docs/tasks/catalog/assets/abo-families.json` has 4,779 families (1,342 with more than one model, max 21 models), 215 of them contain one of the 215
curated seed anchors of `seed-curated-abo.json` with 730 siblings before any gate (the spec's 717 is after the gate); no family is near the 40-member cap.

## Scratch resources

Created and dropped by this work: database `keyif_v6b_e2e` (drop printed "scratch dbs now: []"), Redis DB 4 (`FLUSHDB` on DB 4 only, 157 keys before, 0 after), bucket `keyif-v6b` (emptied and deleted), the local worker process
(stopped). The helper scripts live in the session scratchpad, not in the repository. Ports used: only random loopback ports of the supertest app; none of 3000, 5173, 8081, 3100, 5273, 8082 was bound.

## Open risks and follow-ups

1. **Real inputs are not frozen.** `FAMILY_ATTACH_PINS` is all `null`; `variant-labels-r1.json` does not exist yet (needs the frozen `selection-r4-families.json` and the private listing facts; `buildVariantLabelsFile` + `loadVariantLabels` are ready and
   `tools/catalog-cv2/report-variant-labels.mjs` still has to call the builder). `verifyAttachInputs` was exercised on a synthetic bulk scenario (adapter + bulk gate + r4 files), not on the real run-2 bundle: the real report may differ in
   details (e.g. the `bulk` block field set, which the schema takes `passthrough()` except for the four fields it uses).
2. **Snapshot contract.** 6c's `attachSnapshot` must produce `AttachSnapshot` exactly as documented (family row = the family that contains the anchor; `anchorModelKeys` = models whose `product_id` is the source product's product;
   `boundModels` for every batch kind; scoped `productIds`/`productSlugs`/`familyIds`). A wrong snapshot is the one input the planner cannot check.
3. **Spec/test-list mismatch resolved in favour of 9.3:** forbidden sibling mount is a BLOCK in the planner, not a verify error (above); the family-level "ordinal member holds the family" test row is obsolete (rev 3).
4. **Bundle size.** Disabling ESM splitting raised `dist/index.js` to 148 KB (cap 170 KB). If the API/web bundle size matters, the alternative is to keep splitting and change the `seed-import` size test to follow the data into its chunk; not done here to keep the existing guard unchanged.
5. **UI chip detection** (3a/4/2a): must use the API's `chip` field; label matching on the client would have to learn the mount suffix.
6. The sibling name for a chip is `<anchor>, Seçenek n · <mount phrase>` (the name tail is the label), as for every label; owners may want a nicer public name later (admin label edit does not rename the product, spec 7).
7. Canary strata are computed from `labels`/`mount` only. A stratum the 25-family/100-product caps cannot fit is reported in `canary.uncovered` but does not fail the plan; the owner decides at G-A1.
