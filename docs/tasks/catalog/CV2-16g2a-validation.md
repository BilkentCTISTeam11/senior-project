# CV2-16g2a validation (PVC window and balcony door import, editor note and engine checks)

Branch `feat/cv2-16g2a-imp`, worktree `wt-16g2a-imp` (based on `origin/main` 5a5c3982, which already carries the G3a registry). Spec: `CV2-16g2a-windows.md` rev 2 (section 8 overrides sections 2-5).
This is the **import, editor and engine side only**. The Blender generator (`gen_opening.py` kinds `window` and `balcony`) lives in another worktree, so the g2a freeze pins are **null**
(`opening_delta_unpinned`) and every test uses synthetic GLBs and receipts. Real receipts, the Mac freeze and the freeze pins are the next step.

## What was built

1. **Registry entry** `OPENING_SETS.g2a` (`packages/catalog-manifest/src/opening-sets.ts`, tables in `opening-g2a.ts`): kind `opening`, categories `pencere` and `kapi`, 33 products (27 windows, 6 balcony
   doors), 132 objects (33 primary + 33 mobile + 66 images), canary `pencere-vasistas-beyaz-90x120`, `--delta openings --set g2a` in the importer CLI and `infra/catalog-import.sh`.
   - Mapping: window -> `pencere` with FIXED (sabit), TILT_TURN (tek kanat vasistas) or DOUBLE_LEAF (cift kanat); balcony -> `kapi` (row `kind: door`) with SINGLE_LEAF; all `glazed` true.
     `sillHeight` is a table value carried in the row `params` (0.90 for windows, 0 for the balcony door).
   - Asset ids: `pencere-<sabit|vasistas|cift-kanat>-<beyaz|antrasit|altin-mese>-<W>x<H>` and `kapi-balkon-<colour>-<W>x<H>` (cm). The generator worktree has to emit these ids.
   - Sizes (section 8.1): outer width = nominal, outer height = nominal + 0.02, depth about 0.16 (denizlik z in [-0.08, +0.08]). The receipt reader (`g2aSourceRowsFromReceipts`) reads `measured.outer`
     like the g3a reader and refuses an outer width off the nominal (the rev 1 6 cm overhang), an outer height without the 2 cm slab, a z reach beyond +-0.10, an off-centre x, min y not 0 and the
     triangle budgets (window 15,000, balcony 20,000), and refuses dry-run receipts. The sources rows carry table values only (`g2aSourcesDrift` recomputes the bytes).
   - 12 SIZE families, shared key `sha256("g2a:" + type + ":" + colour)[:32]` (type in `sabit|vasistas|cift-kanat|balkon`, colour in `beyaz|antrasit|altin-mese`), members ordered by area, labels
     "W x H cm", default member: sabit 90x120, vasistas 90x120 (the canary), cift kanat 150x140, balkon 90x220 (the anchor).
   - Turkish copy: `PVC Pencere, Tek Kanat Vasistas, Beyaz — 90 × 120 cm`, `PVC Balkon Kapısı, Altın Meşe — 90 × 220 cm`. Descriptions carry profile, 4+16+4 ısıcam, the operation, "İç denizlik dahil"
     (windows) or "Eşik profili dahil" (balcony), and for windows "açılım yönü sabittir (menteşe solda)" (sabit says "açılmaz"). A balcony door never promises tilt-turn: "Kilitli kol; editörde kanat olarak açılır."
2. **Per-set defaults files** (section 8.3): every registry entry has `defaultsFile` and `defaultsSha256` (g1a `seed-import-defaults-openings.json`, g3a `seed-import-defaults-curtains-g3a.json`, g2a the new
   `seed-import-defaults-openings-g2a.json` with pencere 3,000-12,000, kapi 4,000-12,000, rounding 50). The price rule is generalised per family: strictly increasing **by area**
   (`g2aPriceViolations`), and the band is checked per leaf. Prices are the section 2 table (beyaz base, antrasit +15 %, altin mese +20 %, rounded to 50). The g1a loader path, its default overlay bytes and
   `OPENING_DELTA_PINS` are untouched; a test asserts the literal g1a and g3a pins, files and sources.
3. **Fixture expectation types** widen to every `OpeningOperation` valid for the kind (`DoorFixtureOperation`, `WindowFixtureOperation`, a discriminated union in `fixture-policy.ts`). The gate is unchanged
   (a test still sees `opening_operation_invalid` for TILT_TURN or FIXED on a door).
4. **Picker note (superseded by section 9):** the sill-change note was door-only. A window note ("Denizlik yüksekliği N cm olacak") was added under §8.4 and then **removed** by the owner decision of
   2026-11-09 (spec §9): a picked window keeps the opening's sill, so a window pick never changes it. The door note is unchanged; the `sillSetWindow` i18n keys are gone.
5. **Mobile glass merge** (section 8.6): a per-set mode `mobileGlass` (`identical` for g1a and g3a, `merged` for g2a). `apps/worker/src/catalog/opening-mobile.ts` merges the `Glass` primitives of a mesh into one
   primitive (`joinPrimitives`) and drops `Spacer` before the generic derivation; `openingMobileGlassMismatch` (pure, in `opening-sets.ts`, used by the loader and by `verifyOpeningDelta`) accepts the merged
   mobile GLB (glass names equal, one glass primitive per glass material, no new material) and keeps the strict rule for g1a and g3a. A frozen mobile derivative supplied with `--mobile-dir` is checked, not rebuilt.
6. **Engine** (`windowG2a.test.ts`): tests only, no engine change.
7. **Review round (two independent reviews applied)**
   - **Section 8.1 on the measured record:** the registry's optional `recordCheck` (g2a: `g2aRecordViolation`) is run by `verifyOpeningDelta` (next to `assertOpeningRecordMatchesSet`) and by the loader
     (`convertOpeningFixtures`). It refuses, with `opening_dimensions_mismatch`, an outer width off the nominal (+-0.003), a height off nominal + 0.02, outer size different from the bounds, min y over 0.001, an
     x-centre over 0.002, z beyond +-0.10, depth over the cap and the triangle caps. g1a and g3a have no `recordCheck`. Tested: a model 6 cm wider is refused by the loader and by the verifier (frozen data built
     with the loader's copy of the check switched off).
   - **Merged mobile rule:** the sorted non-glass mobile names must equal the primary's non-glass names minus the spacer (`Spacer`, `Spacer.001` ...: `isMobileDroppedMaterial`); a dropped `Handle` or `Frame`, or a
     leftover `Spacer`, is refused.
   - **Receipt reader:** a missing or malformed `measured` is `opening_receipt_mismatch`; `outer` must equal `max - min` per axis (+-0.003), which also ties `outer.depth` to z.
   - **`mergeGlassPanes`:** `Spacer` matched as `/^Spacer(\.\d+)?$/`; two distinct `Glass` material objects that differ in any parameter (base colour, transmission, ior, volume, attenuation ...) throw
     `opening_mobile_glass_merge_failed` (equal ones are unified and keep their extensions); panes of one glass material in different meshes throw `opening_mobile_glass_split`.
   - **Picker:** the door sill note follows the rounded centimetres the user reads (`cm(patch) !== cm(opening)`); the window note this round added is gone again (section 9 below).
   - **Owner decision 2026-11-09, spec §9 (a picked window keeps the opening's sill):** `effectiveFit` (`packages/scene-engine/src/openingProducts.ts`) uses the opening's current `sillHeight` for a
     WINDOW and ignores `spec.sillHeight`; doors keep the spec rule (balcony door 0). A kept sill that leaves no room under the ceiling is `blocked: TOO_TALL` (the sill is never lowered). The product's
     `sill_height` 0.90 stays in `product_opening_specs` (the gate requires it) as the recommended sill. Tests: `openingProducts.test.ts` (sill 1.5 kept; default 1.2 x 1.2 at 0.9 picking a 1.5 x 1.42 window
     keeps 0.9; TOO_TALL with the kept sill; door rule unchanged), `windowG2a.test.ts` (the opening sill is set explicitly for the collision test; a window at 0.6 or 1.1 keeps it), web picker (no window note, the
     patch carries the opening sill). Callers checked: `newRoomDefaults.ts` and `useOpeningsPersist.ts` (web), `validation.ts` (`OPENING_PRODUCT_MISFIT`, size only), the API DTO comment; no worker, API or other
     test assumed a window takes the spec sill.
   - **Mobile material identities (generator review blocker):** the generic derivation's `dedup()` merged distinct materials with identical factors (beyaz `Frame`, `Sash`, `Panel`, `Hinge`)
     into one and the strict merged rule then refused all 11 beyaz products. `buildMobileDerivative` takes `{ keepMaterials }` (dedup without `MATERIAL`); the g2a `merged` mode sets it, g1a and g3a
     (`identical`) run exactly the old `dedup()`. Test: four distinct white materials keep their names and the merged rule passes; identical mode still merges them. Local, non-committed check on the 12
     real preview GLBs (`scratchpad/g2a-preview`, reviewer's `check.mts`): `opening_mobile_glass_mismatch` false for all 12, one merged Glass primitive each, no record violation.
   - **Cleanup:** the dead `openingNameTr` export is removed; the prettier reflow hunks in `generate-seed-data.mjs` are reverted, keeping only the g2a overlay lines.

## Known gaps (accepted, recorded)

- **Collision ledge beyond the visible denizlik (section 8.2).** The engine keeps its own sill ledge (3 cm under the sill, 4 cm wider on each side, `WINDOW_SILL_INWARD_REACH` 0.12 m into the room from the room
  face) as the collision volume of a window with a sill of 3 cm or more. The PVC GLB's visible denizlik reaches z = +0.08 from the wall centre, which is 0.03 m into the room, so the collision ledge reaches about
  9 cm beyond the visible denizlik. The GLB is not a collision source, so nothing is counted twice (test: `openingCollisionVolumes` returns exactly [frame, sill]); the engine is not changed in G2a.
- **No curtain rail for a balcony door (section 8.5).** The editor creates a curtain rail over windows only, so a balcony door cannot get a curtain yet. This belongs to the ClickUp item
  [Editörde sürgülü ve farklı açılan kapılar](https://app.clickup.com/t/z8tj1hwdwz); no ClickUp post was made from this branch (the note still has to be added by the orchestrator).
- The balcony door renders as a hinged swing (no sliding render, section 8.5) and a window renders in one hand only (hinge left); left-handed windows are out of scope.
- The receipt reader's exact shape (field names beyond `measured.outer`, `min`, `max`, `triangles`, and the `blender`, `imageDigest`, `scriptSha256`, `paramsSha256`, `outputs` fields it shares with g3a) and
  the asset ids are this branch's assumption until the generator's real receipts arrive; the plausibility limits are in `G2A_RECEIPT_LIMITS`.

## Evidence (commands and counts)

Run in `/Users/ulasctmac/projects/wt-16g2a-imp` after `pnpm install --frozen-lockfile --offline` and building `@keyif/jobs`, `@keyif/scene-schema`, `@keyif/catalog-manifest`, `@keyif/scene-engine`.

| package | command | result |
|---|---|---|
| catalog-manifest | `pnpm exec vitest run`, `tsc --noEmit`, `pnpm seed-data:check` | 30 files, 893 passed / 4 skipped (new `opening-g2a.test.ts` 30: tables, 12 families, prices and mutations per code, defaults file and shas, sources drift, receipts, registry, mobile glass modes, gate cases incl. section 8.9); `tsc` clean; `seed-data:check` clean; `dist/index.cjs` size cap still passes |
| worker | `pnpm exec vitest run` (whole package), `tsc --noEmit` | 69 files passed, 1006 tests passed / 18 skipped; only `pipeline.test.ts` and `usdz.integration.test.ts` fail (worker environment variables, identical without this change). New: `opening-g2a-delta.test.ts` 13, `opening-mobile.test.ts` 14, descriptors +2, importer CLI +9, wrapper +1, convert CLI x3 sets; `tsc` clean |
| worker scratch DB | `CV216_SCRATCH_DB=1 CV216_SCRATCH_ENV=/private/tmp/claude-501/ci.env pnpm exec vitest run src/catalog-import/opening-g2a-db.test.ts` (creates `keyif_cv216_scratch_<hex>`, applies all migrations, drops it; none left) | 2 passed: canary 1 hidden WINDOW/TILT_TURN row (sill 0.9, clear 0.9 x 1.2, stored height 1.22), rest 32 hidden, 33 spec rows (6 DOOR/SINGLE_LEAF sill 0, 9 each FIXED/TILT_TURN/DOUBLE_LEAF sill 0.9), 66 images, 33 assets, 12 families (3 of 2 members, 9 of 3, ordered by area, one default = anchor), 33 NOOP re-apply, reactivate, rest-first rollback; side by side with g1a: 48 spec rows, 17 families, rolling g2a back leaves g1a whole |
| web | `vitest run src/editor` and `src/i18n`, `tsc --noEmit` | 145 files, 1786 passed / 1 skipped (whole web package: 207 files, 2418 passed / 1 skipped) (`OpeningProductPicker.test.tsx` 11: window pick keeps the sill, RESIZE pick, no note when unchanged); typecheck clean |
| scene-engine | `vitest run`, `tsc --noEmit` | 95 files, 1728 passed (new `windowG2a.test.ts` 7 and a §9 test in `openingProducts.test.ts`, including a negative control: an opening 0.9 m wide for a 1.5 m window is an `OPENING_PRODUCT_MISFIT`; the default 1.2 x 1.2 opening is inside the 5 cm fit tolerance of a 1.2 x 1.22 window, so it is no misfit); typecheck clean. One earlier full run had a single failing test that did not reproduce in reruns; not related to this change |
| worker timeouts | the heavy loader tests (33 synthetic GLBs each) timed out at the 5 s default when the whole package ran in parallel; `opening-g2a-delta.test.ts` and `opening-descriptors.test.ts` now set a 60 s test timeout |
| lint | `eslint --max-warnings 0` over every changed `.ts`, `.tsx`, `.mjs` file; `prettier --check` over the changed non-web files | clean |

## Pins and shas added

- `OPENING_SETS.g2a.defaultsSha256` and `OPENING_DELTA_PINS_G2A.defaultsSha256`: `dc3f9907f8c6bf8916836268de6bd71c2e895791e2405be0b1a5784332cb3ad8` (`seed-import-defaults-openings-g2a.json`).
- `OPENING_SETS.g2a.sourcesSha256` and `OPENING_DELTA_PINS_G2A.openingsSourcesSha256`: `12e2b6d668d70267b2a421acc0b625037230d832897beea71fe65b13ca70b434` (`opening-sources-g2a.json`, generated from the tables).
- `OPENING_DELTA_PINS_G2A` freeze slots (`selectionSha256`, `manifestSha256`, `freezeReportSha256`, `fixReceiptsSha256`, `handoffSha256`, `uploadPlanSha256`): `null` until the real receipts exist.
- Registry defaults pins of the existing sets, recorded without change: g1a `b393b6012198c537f1226e843c4624b512e6777e6ba2decacabbc9ba72ceb63b`, g3a `b0ada0d15cfc9410454d9fe5e6bc83c199bd1e364b108a3eaafaacd7868832ec`.

## Left after this branch

Generator receipts for the 33 assets, the Mac freeze (fills the null pins in one commit, as for g1a and g3a), owner approval of the prices on the render sheet (section 8.8: "low for large sizes"),
PR/merge, rehearsal and the live canary `pencere-vasistas-beyaz-90x120` (each gate an owner go).
