# CV2-16g1b-2 validation (sliding-door import set g1b, generator review fixes)

Branch `feat/cv2-16g1b-2-gen`, worktree `wt-16g1b2`. Spec: `CV2-16g1b-sliding-doors.md` (section 9 overrides; 9.7 registry, 9.14 and 9.15 as built, 11 owner decisions and prices).
This is the **import set** (registry, tables, receipts reader, record check, importer, mobile derivative, scratch-DB proof) on top of the generator, engine, render and UI parts already on the branch.
The set stays **unfrozen**: `OPENING_DELTA_PINS_G1B` has every freeze slot `null`, so `verify --set g1b` fails closed (`opening_delta_unpinned`) until the Mac freeze with the pinned
`renoda/blender:4.2.3` image (done on the owner's machine, as g2a began).

## What was built

1. **Registry entry** `OPENING_SETS.g1b` (`packages/catalog-manifest/src/opening-sets.ts`, tables in `opening-g1b.ts`): kind `opening`, category `kapi`, 21 products (9 barn, 3 pocket, 9 sürme), 84 objects, canary `kapi-barn-lake-90`,
   `defaultsFile` `seed-import-defaults-openings-g1b.json` (kapi 9,000-35,000, rounding 50) with `defaultsSha256`, `mobileGlass: 'merged'` + `mobileGlassPerNode: true`, `recordCheck: g1bRecordViolation`.
2. **Rows:** category `kapi`, `kind` door, operation SLIDING, `slideMode` SURFACE / POCKET / IN_FRAME, `slideDepth` 0.095 / 0.01 / 0.025, `stackHint` LEFT, `clear_*` = the hole for SURFACE (80/90/100 x 210) and the outer size
   otherwise, `sillHeight` 0, glazed for the camli barn and every sürme. The expectation types (`fixture-policy.ts`) gained the optional `slideMode`, `slideDepth`, `stackHint`; `buildOpeningBlock` copies them into the record, so the
   existing worker spec writer (`apply.ts`, 1a-i) writes `product_opening_specs.slide_mode`. `assertOpeningRecordMatchesSet` compares the three columns (all undefined for g1a and g2a).
3. **Families and copy:** 7 SIZE families with the shared key `sha256("g1b:" + type + ":" + look)[:32]` (type `barn|cep|surme`), members ordered by width, default 90 / 90 / 180, labels "90 cm açıklık (kanat 100 cm)" (barn, named by the hole),
   "90 cm" (pocket), "180 x 220 cm" (sürme). Names: `Barn Sürgülü Kapı, Ahşap Çıtalı — 90 cm açıklık (kanat 100 cm)`, `Cep Kapı, Beyaz Lake — 90 cm`, `PVC Sürme Balkon Kapısı, Antrasit — 180 × 220 cm`. The pocket description says
   "Kaset dahil" and "yalnız en az 12,5 cm iç duvar"; the barn "Siyah ray ve montaj seti dahil" and the free wall needed; no tilt claim for the sürme. Prices are the spec section 3 / owner decision table, equal to `params-16g-g1b.json`.
4. **Receipts reader** (`g1bSourceRowsFromReceipts`, `g1bOpeningReceipts`): refuses dry-run receipts (`opening_receipt_dry_run`); reads `measured.outer`, `clear` (and `nominal`), `min`, `max`, `triangles`, `nodes`, `slide` (mode, stack side, travel against the
   section 2.1 formula within 5 mm, moving-node bounds equal to `measured.nodes`) and the top-level `slideMode`, `stackHint`, `slideDepth`, `operation`, `category`, `priceTry`. Anything off the table is `opening_receipt_mismatch`: outer size (barn leaf = hole + 0.10 wide, 2.20 high), bounds, x centring,
   min y, the type's z extent, triangle cap (barn 10k, pocket 8k, sürme 20k), node names (exactly `Body` + `Slide_Leaf` / `Slide_Panel`), union of node bounds = model bounds, the barn leaf = outer width.
5. **Record check** (`g1bRecordViolation`, run by `verifyOpeningDelta` and the loader): the same outer size, bounds, z extent and triangle numbers on the measured record, `nominal` = the hole, slide depth, stack side and mode (`opening_dimensions_mismatch`), and the node
   contract on the measured mesh names (`opening_slide_nodes_mismatch`: a GLB without a `Slide_*` node would never slide in the engine). The travel cannot be read from a record, so it is pinned in the receipts reader.
6. **Mobile derivative:** the sürme's single `Glass` material sits in both nodes (fixed and moving pane), which `mergeGlassPanes` refused as `opening_mobile_glass_split`. With `perNode` it merges within each mesh only, drops `Spacer`, and never joins across nodes; the rule
   `openingMobileGlassMismatch(..., perNode)` then demands the mobile glass primitive count equal the primary's (a lost pane is refused). `buildMobileDerivative` (simplify only above the budget, WebP, dedup without materials, prune, meshopt) needed **no change**: tests on a
   meshopt-quantised file show every node, its name, its place under the scene and its world bounds survive (within 1 mm), the quantisation is a scale + translation on the node (extension `KHR_mesh_quantization` on, node scale not 1), and translating the `Slide_*` node by delta in its parent space
   moves exactly that node's vertices by delta (Body unchanged), equal to the same move in the primary.
7. **Sources and pins:** `generate-opening-sources-g1b.mjs` (`--receipts DIR | --from-tables`, `--receipts-out`, `--check`), `opening-sources-g1b.json` (generated from the tables), `OPENING_DELTA_PINS_G1B`, `OPENING_SET_PINS` / `OPENING_SET_DEFAULTS_BYTES` entries, the embedded `OPENING_DEFAULTS_G1B_BYTES`
   (`generate-seed-data.mjs`), the `opening-g1b` entry in `tsup.config.ts` and `package.json`, `.prettierignore`.
8. **Importer:** `infra/catalog-import.sh --set g1b` (canary `kapi-barn-lake-90`; `--only` must equal it), the importer CLI reads the registry generically (`--set g1b`, canary from `canaryModelIds`).

## Generator review fixes (same branch, `tools/catalog-cv216/blender/`)

1. **Pocket pull hidden when open:** `geometry.cep.pullInset` 0.05 -> 0.02, so the 35 mm plate lies wholly on the 4 cm strip of the open leaf; validator range widened to 0.015-0.08 and a rule `pullWidth/2 <= pullInset` and `pullInset + pullWidth/2 <= pocketPullKeep`; a generator test reads the pull's bounds from the GLB.
2. **Tautological overlap test:** `test_fixed_panel_overlaps_the_open_and_the_shut_panel_without_a_gap` reads the fixed `Sash` max x from the `Body` node and the `Slide_Panel` min x from the GLB (overlap 0.03 within 0.6 mm), the open position from `measured.slide.travel`, and the jamb gaps.
3. **Real gate:** `apps/worker/src/catalog-import/opening-g1b-delta.test.ts` runs the real loader (real `evaluateGate` and `openingBlockViolations`, the real record check, the real mobile derivative and the full freeze-mode verify) over four generator GLBs committed as test fixtures (`apps/worker/src/catalog/testing/g1b-generator-output/`: barn lake, barn camli,
   pocket, sürme beyaz; Blender 5.2.2 preview output with their receipts, dry-run). Also run once locally (not committed) over **all 21** final generator GLBs: admissible, no gate reason on any record, `seedBlockers` empty. The receipts reader accepted all 21 final receipts (with `dryRun` and `imageDigest` flipped in a temp copy) and the regenerated sources file was byte-identical to the committed one (`e38dd34b...`).
4. **Validator:** `_validate` checks `leafBottom + leafHeight + hangerRise - hole height` in [0.05, 0.20] for every barn asset (mutation tests both sides).
5. **Wheel top:** the `outer.height`, node max y and hanger/wheel assertions use a 1 mm delta (20-segment cylinder); the gate measures `outer.height` anyway. The sürme panel widths are unchanged; spec 9.14 records that the open-sürme daylight `cleared = travel / width` overestimates the clear strip by about 8 % of W (accepted).

## Review round (independent review of the set, no blockers; applied after the first report)

1. **Glass primitive count** is in the table (`g1bGlassPrimitiveCount`: sürme 2, camli barn 1, others 0) and compared by `g1bRecordViolation` (`opening_dimensions_mismatch`); g1a, g2a and g3a have no such check.
2. **Node contract on real glTF nodes:** the inspector (`inspectModelBuffer` option `nodes`, asked for only by a set with `nodeContract: true`, so every other set's facts stay byte-identical) writes `nodeFacts` (real node names in file order,
   mesh name, `identity` = scene root without a transform, world bounds) for the primary and the mobile GLB (new optional field of `AssetFactsSchema`). The record check uses these, not the de-duplicated mesh names: a node `Cube`
   holding a mesh `Slide_Leaf` is refused. The loader and `verifyOpeningDelta` both run it, and it requires the mobile node names to equal the primary's (and the mobile world bounds within 2 mm); a mobile GLB without `Slide_*` is refused
   (`opening_slide_nodes_mismatch`).
3. **Per-node bounds:** every primary node must be an identity scene root (a transformed node is refused, not compensated), the union of the node bounds equals the model bounds, and the moving node's width and travel computed from its own
   bounds are checked against the formula (`g1bSlideNodeMatches`, constant `G1B_SURME_INNER_EDGE_M` = frameFace + panelGap, pinned to the params by a test). The receipts reader applies the same rule to `measured.nodes`.
4. **Copy:** the barn description says "açıklığın iki yanını 5 cm kapatır".
5. **Receipts reader:** `type` and `look` must equal the asset id's; a missing `outputs` is `opening_receipt_mismatch` (also in `g1bOpeningReceipts`), no TypeError.
6. **Test hygiene:** the tautology in `opening-g1b-delta.test.ts` is now a real assertion on the measured node names of the primary and mobile GLB; `skipUnless(BLENDER)` is back on `GenerationTest` and `GuardAndRenderTest` (it had landed on the helper);
   the four committed `g1b-generator-output` fixtures are regenerated with the current generator, so all four receipts carry the same `paramsSha256` (`c54b331c...`), `scriptSha256` (`43a8497b...`) and Blender 5.2.2 (the GLB bytes did not change). Synthetic `Body` / `Slide_*`
   fixtures were aligned with the sürme panel rule (moving panel starts at x 0.06).
The sources file did not change (`e38dd34b...`; the table additions are not sources fields), and the freeze slots stay `null`. The receipts reader still accepts all 21 final generator receipts and the real gate/loader admits all 21 final GLBs (rechecked after the change).

## Evidence (commands and counts)

Run in `/Users/ulasctmac/projects/wt-16g1b2` after `pnpm install` (reused store, lockfile unchanged) and building `@keyif/jobs`, `@keyif/scene-schema`, `@keyif/catalog-manifest`, `@keyif/scene-engine`. One package at a time.

| package | command | result |
|---|---|---|
| catalog-manifest | `pnpm exec vitest run`, `tsc --noEmit`, `pnpm seed-data:check`, `generate-opening-sources-g{1a,1b,2a,3a}.mjs --check` | 31 files, 937 passed / 4 skipped (new `opening-g1b.test.ts` 36: tables, 7 families, prices and a mutation per code, defaults file and shas, sources drift, the null freeze slots and `opening_delta_unpinned`, receipts reader with a mutation per field, node contract, registry, per-node glass rule, record check, gate codes per slide mode, spec row from record); `tsc` clean; `seed-data:check` clean; all four sources `--check` ok |
| worker | `pnpm exec vitest run` (whole package), `tsc --noEmit` | 70 files passed, 1049 tests passed / 20 skipped; only `pipeline.test.ts` and `usdz.integration.test.ts` fail (worker environment variables, identical without this change); `tsc` clean. New: `opening-g1b-delta.test.ts` 16, `opening-mobile.test.ts` +11 (node survival, translation, per-node glass), importer CLI, wrapper (`--set g1b`, canary shapes), `opening-cli` and descriptors `g1b` cases |
| worker scratch DB | `CV216_SCRATCH_DB=1 CV216_SCRATCH_ENV=<catalog worktree .env> pnpm exec vitest run src/catalog-import/opening-g1b-db.test.ts` (creates `keyif_cv216_scratch_<hex>`, applies all migrations, drops it; none left, checked) | 2 passed: canary 1 hidden barn (DOOR / SLIDING / SURFACE, clear 0.9 x 2.1, slide depth 0.095, stack LEFT, stored size 1.0 x 2.2), rest 20 hidden, 21 spec rows (9 SURFACE 0.095, 3 POCKET 0.01, 9 IN_FRAME 0.025, all with `slide_mode` set), 42 images, 21 assets, 7 families (3 members each, ordered by width, one default = anchor), 21 NOOP re-apply, reactivate, rest-first rollback; side by side with g1a and g2a: 69 products, 24 families, 69 spec rows (21 with `slide_mode`), rolling g1b back leaves g1a and g2a whole. `opening-g2a-db.test.ts` still passes (2) |
| generator (python) | `python3 -m unittest discover -s tools/catalog-cv216/blender -p '<file>'` one at a time (local Blender 5.2.2, `--allow-other-blender`) | `test_gen_sliding.py` 33 OK; `test_gen_16g.py` 21 OK (1 skipped); `test_gen_window.py` 28 OK; `test_gen_textile.py` 27 OK (2 skipped) |
| lint | `pnpm lint` (root, `eslint . --max-warnings 0`), `prettier --check` over the changed files | clean (the spec .md, `generate-seed-data.mjs` and `params-16g-g1b.json` were already unformatted before this branch) |
| web, scene-engine | not touched | not rerun |

## Pins and shas added

- `OPENING_SETS.g1b.defaultsSha256` and `OPENING_DELTA_PINS_G1B.defaultsSha256`: `8e88ca6ebcc4762364a90871f3a88bb0aa729dc16b8fdf7e706bc1f3ffde34c3` (`seed-import-defaults-openings-g1b.json`).
- `OPENING_SETS.g1b.sourcesSha256` and `OPENING_DELTA_PINS_G1B.openingsSourcesSha256`: `e38dd34bc0abfdf1d73f8f634154c0804ffaea3687ea77700ff2e04382186e47` (`opening-sources-g1b.json`, generated from the tables).
- `OPENING_DELTA_PINS_G1B` freeze slots `selectionSha256`, `manifestSha256`, `freezeReportSha256`, `fixReceiptsSha256`, `handoffSha256`, `uploadPlanSha256`: `null` until the freeze.
- Unchanged, asserted by tests: g1a uploadPlan `60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db`, g2a `0bdbbe1e03e3e1ccd574a2aa957aaa0eaddd86d08f31a6ad332c9cd1c607fbe0`, g3a `2a9e09f36289986d535425103b6ca3c6888f8bc81ba29606e2df78d64e4933be`; no g1a, g2a or g3a data file, table module or script changed (diff since the branch's generator commit is additions only).

## Deviations and notes

- **Overlay leaves:** the loader requires an overlay to name both `kapi` and `pencere`; the g1b file carries the g1a `pencere` band (3,000-9,000) unused, like the g1a file (which also has no window).
- **Band:** spec 4.2 said 9,000-30,000, section 11 (owner decision, later) says up to 35,000; 35,000 is used.
- **Travel in the record check:** the spec asked the record check to pin the travel; a record carries no travel, so it is pinned in the receipts reader (and the table); the record check pins outer, clear, slide depth, bounds and the node names.
- **New code `opening_slide_nodes_mismatch`** and the `mobileGlassPerNode` flag are additions the spec did not list (needed for the node contract and the sürme's two-node glass). The g2a rule (`merged` without the flag) is unchanged and still refuses a glass material that spans two nodes.
- **Expectation union:** widened with optional fields (`SlidingFixtureFacts`), not a discriminated union, so `opening-g2a.ts` stays byte-identical (it types its operation from the union).
- **Existing test text updated:** `OPENING_SET_NAMES` expectation in `opening-g2a.test.ts` and the wrapper's `--set must be g1a, g1b, g2a or g3a` message.
- **Scratch DB server:** the CI service database (port 55432) was not running; the scratch-DB tests used the local docker Postgres (credentials of the catalog worktree `.env`), which only ever received the scratch database that the test creates and drops. `slide_mode` is a Postgres enum (`OpeningSlideMode`), not TEXT.
- **Fixtures:** the four committed generator GLBs are local Blender 5.2.2 dry-run output, not the pinned 4.2.3 image; they exercise the real code, not the frozen bytes.

## Freeze evidence (Mac, 2026-11-10)

Branch state: `feat/cv2-16g1b-2-gen` with `feat/cv2-16g1b-1c-face1` merged (merge commit, fork point `8d219730`) and `origin/main` `167ab54c` merged (no conflicts). Generator output: pinned image `renoda/blender:4.2.3`,
`imageDigest` `sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163` in all 21 receipts, double run byte-identical (147 files). Frozen source (read-only):
`/private/tmp/claude-501/g1b-frozen-src/<assetId>/{<assetId>.glb, studio.webp, studio-3q.webp, studio-open.webp, room.webp, room-open.webp, receipt.json}`.

1. Receipts: 21 of 21 blender 4.2.3, `dryRun` false, one imageDigest; `scriptSha256` `43a8497b89138cc7d5da43070ced4a77ff8780c8667098204851e28b21cd22bd` (= sha256 of `gen_opening.py` + `gen_common.py` + `gen_window.py` +
   `gen_sliding.py`, recomputed from the committed files) and `paramsSha256` `c54b331cf978f692d2b49d6c9fa367e2da71bc96bc421c7f281d67b4f86cb35c` (= `params-16g-g1b.json`) equal the committed files; all 126 output files
   (glb, studio, studio-3q, studio-open, room, room-open per asset) equal their receipt sha and byte count; each directory holds exactly its receipt's outputs plus `receipt.json`.
2. `node packages/catalog-manifest/scripts/generate-opening-sources-g1b.mjs --receipts <frozen-src> --out ... --receipts-out ...`: every real receipt passed the reader unchanged (`measured.outer`, `clear`, `nominal`, `min`, `max`,
   `nodes`, `slide`, `triangles`; no reader fix was needed) and the written sources file is byte-identical to the committed `opening-sources-g1b.json` (sha `e38dd34b...`, so `sourcesSha256` did not change). Receipts file sha `985ee312dadc...`.
3. `convert-openings --root /private/tmp/claude-501/g1b-freeze --openings in/opening-sources-g1b.json --glb-dir in/glb --image-dir in/img --receipts in/fix-openings-receipts.json --handoff in/handoff.md --roles in/roles.json --leaves in/leaves.json --out-dir out --revision cv2-16g1b-sliding-1 --set g1b`
   (`roles.json` = `category-roles.json`, `leaves.json` = `canonical-leaves.json`, `handoff.md` = `CV2-03-assets-handoff.md` sha `e789b7ad...` (read-only copy), renders copied as `<id>-studio.webp` / `<id>-room.webp`; the importer
   reads only those two, so `studio-3q`, `studio-open` and `room-open` are not upload objects (as `studio-3q` in g2a); no `--mobile-dir`: mobile GLBs derived in merged-per-node mode): admissible, 0 blockers,
   all 21 admitted by the real loader and gate (node contract, glass counts, per-node bounds, travel), `mobileDerivationPending` 0, **84 objects (21 primary + 21 mobile + 42 images), uploadBytes 18,951,752**
   (primary 11,309,376, mobile 1,679,148, images 5,963,228). The 42 GLBs in `objects/` all carry the `Body` and `Slide_*` nodes (24 with `Slide_Leaf`, 18 with `Slide_Panel`; mobile derivatives included).
4. `verify --kind seed --delta openings --delta-dir out --set g1b --freeze` (run once the five other pins were filled; `--freeze` only lets the uploadPlan slot stay unfilled) printed `uploadPlan`
   `1670e4c3ef8e9a1782b63907b41dda84aad20e85e224f4f752f9d1acaf3dc673` (21 selected, 18,951,752 bytes). Pins filled in `OPENING_DELTA_PINS_G1B` in one commit: sources `e38dd34b...`, defaults `8e88ca6e...`,
   selection `8b2b83236eb25de97ab114c01d028a9b5e7db4fbfe081370b43246205635c9ab`, manifest `1e89bdac8cf13ebe7a37fab122e97fe8628e8276cccfb0e47fffc9e5b4371ad8`,
   freezeReport `d5a2bd18d09ebd82a80f51b4db51fd7ed3411ed96525d0c9033c4172ce655de8`, receipts `985ee312dadccf31fca9f2db359dcef2ec87e9100a417a9c2094bf62725d7518`, handoff `e789b7ad...`, uploadPlan above.
   `verify` without `--freeze` passes for g1b; g1a (uploadPlan `60110f7f...`, 15 selected, 24,242,262 bytes), g2a (`0bdbbe1e...`, 33, 28,769,408) and g3a (`2a9e09f3...`, 33, 46,382,256) verify outputs are unchanged.
   The "pins unfilled" tests (`opening-g1b.test.ts`, `opening-g1b-delta.test.ts`, `opening-delta-cli.test.ts`) now assert filled pins and `input_pin_mismatch:*` for non-frozen data.
5. Delta tar for the server: `/private/tmp/claude-501/g1b-delta.tar` (19,431,424 bytes; `COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --format ustar`; members: the five delta files `openings-manifest.json`,
   `openings-selection.json`, `openings-freeze-report.json`, `opening-sources-g1b.json`, `fix-openings-receipts.json` and `objects/` with 84 objects), sha256
   `70b170b26a838648e1dbc8092f0977278de90fdc378fa83aac1dba33ebc69207` (`g1b-delta.tar.sha256`), 90 entries, 0 AppleDouble entries. The frozen working directory `/private/tmp/claude-501/g1b-freeze/out` is kept.
6. Checks after the freeze (one package at a time): catalog-manifest 31 files, 937 passed / 4 skipped, `tsc` and `seed-data:check` clean; worker 70 files passed, 1049 tests passed / 20 skipped (only `pipeline.test.ts` and
   `usdz.integration.test.ts` fail: worker environment, as before), `tsc` clean; scratch DB `opening-g1b-db.test.ts` 2 passed (`keyif_cv216_scratch_<hex>` created and dropped, none left); scene-engine 105 files, 2107 passed, `tsc` clean;
   web 227 files, 2679 passed / 1 skipped, `tsc` clean (after rebuilding the git-ignored `packages/scene-engine/dist`, which was stale and made `slideFaceOf` undefined in 9 web tests); api `src/rooms` + `src/ai` 71 files, 1371 passed
   (the git-ignored Prisma client was generated first), api `tsc` clean; root `pnpm lint` clean; python generator tests from the merged tree (`python3 -m unittest discover -s tools/catalog-cv216/blender -p 'test_gen_*.py'`): 130 tests OK (3 skipped).

## Left after this branch

PR/merge, rehearsal and the live canary `kapi-barn-lake-90` (each gate an owner go); owner approval of the render sheet for the open-state renders.
