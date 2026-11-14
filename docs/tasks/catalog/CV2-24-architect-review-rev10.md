# CV2-24 rev 10: architect re-review (real sizes, derived drape, folded state, engine and migration)

- Reviewed: `docs/tasks/catalog/CV2-24-bedding-guests.md` rev 10 (HEAD 31b71712, branch `feat/cv2-24-b2-gen-bedding`).
- Code: `origin/main` 534f7591 (read with `git show`), and the 66-D branch `feature/editor-bedding-fit` 2dafc26e at `/Users/ulasctmac/projects/renoda-editor-light-66`. B1 numbers from `tools/catalog-cv216/blender/params-24b1.json` and `gen_bed.py` in the B2 worktree.
- Reviewer: independent architect sub-agent, read-only on code. Date 2026-11-14. Nothing was run (no tests, no Blender, no DB).
- Owner decisions (drops 0.30/0.42 as maxima, the two real-size lists, second GLB plus per-item `fold`, too-large shown folded, duvet head to foot with pillows on it, clipping accepted) are taken as given.

## Verdict: APPROVE WITH CHANGES

- The asset side (§4.2a) is arithmetically correct. **Steps 4b (generator) and 4c (migration and importer) may start now.**
- The engine side (§5a) fixes the rev 9 blockers, but rev 10 adds three gaps that must be closed in a short rev 11 **before 4e starts** (F1, F2, F3 below). None needs a redesign. Two of them are places where the spec text does not implement an owner decision (F2), or implements it with a claim that is false for the owner's own example (a 220x240 duvet on a 90 bed).
- Blockers: none for 4b and 4c. Gates for 4e: F1, F2, F3, F4.

## 1. Rev 9 findings F1-F12: really resolved?

| Rev 9 | Status in rev 10 | Check |
|---|---|---|
| F1 floating drape guest passes the seat-range rule | **Resolved in the spec** | §5a.4 requires `abs(restPlaneY - support.topY) <= 0.01` for a drape or fold guest, on both soft-path branches, helper `restPlaneY`; test 4 asserts the BLOCK at `y = seat`. On main the equality goes where `validation.ts:1172-1183` has the range and the fallback. Right. |
| F2 re-support undoes sink and layer lift on load | **Resolved in the spec** | `reseatSurfaceGuests` replaces `resupportGuests` (`ceilingCheck.ts:41-71`), layer-aware, includes layer 0, runs in editor load, `relevelForRoom` and `adaptForLoad`; test 10. Note: it now also writes `fold`, which has a consequence (F1 below). |
| F3 drape rotation unconstrained | **Resolved** | `drape-rotation` within 1 degree, WARNING when `sameBinding`, solver skips `+pi/2` (`layout/candidates.ts:450`), test 11. |
| F4 do not redefine `footprintOf` | **Resolved** | `footprintOf` unchanged, `supportFootprintOf` at seven choke points, `outerFootprintOf` dropped, test 2. The list matches my rev 9 inventory (placedEntryOf, `itemSurfaceSupport`, `clampSurfaceGuest`, `onTopSpot` list and probe, `beddingLayerItemOf`, `beddingOnTopSpot`, `fitsHost`). |
| F5 `drapeOf` too loose | **Resolved in intent, weak in detail** | Option (b) per-asset metadata was chosen. The engine consistency check is too weak and the web can read bounds from a different asset than the drape (F4 below). |
| F6 openings and structures rows | **Resolved** | Both rows are in the §5a.6 table, support footprint, clipping accepted. |
| F7 gate `drape-floor`, UI copy | **Partly resolved** | Gate by `drapeOf !== null` is stated. `softSeatSupport(host, bottomY, height, fraction, guest)` receives only footprints, so it cannot know `down`; the signature change is not specified (F10). `drape-floor` and `drape-host` have no en/tr key. |
| F8 order, compile-time rename, rollback | **Resolved, with one overstatement** | Order and rollback are in §5b items 1 and 11. The "fails to compile" claim covers only imports of `surfaceGuestBase`; the AI solver assigns `support.topY` directly (F7 below). |
| F9 drape on a non-bed host | **Resolved** | `drape-host` BLOCK. |
| F10 stacked guests | **Resolved** | §5a.8 says "do not fix twice". |
| F11 version, no migration | **Superseded** | A migration now exists (F5, F6 below). The frozen `drape-v1.json` carries a version. |
| F12 non-circular fixture | **Resolved** | Python derives support from `drape-v1.json`; TS gets outer dims plus the drape and derives support itself. |

## 2. Arithmetic: every row recomputed

Method: formulas of §4.2a.3 applied to the two size lists, B1 `topY` 0.48 (`dosemeli-cerceve`), 0.49 (`metal-karyola`), 0.50 (`ahsap-karyola`), 0.52 (`baza-kapitone`) from `params-24b1.json`, B1 `sideT` 0.02 (0.025 for `dosemeli-cerceve`, validated up to 0.03), `footGapM` 0.008, `headT` 0.06.

- **Table 4.2a.3 (Ds, Df, down, outer w x l x h, hems): all 36 cells correct** for both leaves and all six reference beds.
  - Duvet `down` 0.285, 0.260, 0.260, 0.235, 0.160, 0.360; bedspread 0.280, 0.380, 0.380, 0.380, 0.380, 0.380.
  - Outer w = Wm + 0.135 (duvet) and Wm + 0.095 (bedspread); outer l = Lm + 0.063 / Lm + 0.043; outer h = thickness + down. All match.
  - Hems on the lowest (0.48) and highest (0.52) bed: all match. The lowest hem anywhere is 0.100 (bedspread) and 0.120 (duvet 180). Seat error up to 1 cm (B1 contract) moves each hem by 1 cm and changes no conclusion.
- **Frame clearance, all six widths and all four styles.** The frame outer face is `hx = W/2 + sideT` (`gen_bed.py:505`); the base box fills `x <= hx` to `zmax`.
  - Duvet side skirt inner face = W/2 + 0.0125 + 0.055 - 0.03 = **W/2 + 0.0375**: clearance 17.5 mm (`sideT` 0.02), 12.5 mm (0.025), 7.5 mm (0.03). Bedspread W/2 + 0.0355: 15.5, 10.5, 5.5 mm.
  - Foot skirt inner face at `zmax + 0.025` (duvet) and `zmax + 0.023` (bedspread): at least 2.3 cm clear of the foot box and of the metal foot post (which ends at `zmax`).
  - The "at least 5 mm" claim holds for every B1 style at the design values, and for the validated worst case. The bedspread at `sideT` 0.03 has only 0.5 mm of margin over the 5 mm assertion; keep it as a hard receipt assertion.
- **Pick (§4.2a.5).** Host w = W + 2 sideT, depth = L + 0.068. Matching member: support w = W + 0.025 <= host.w + 0.04, margin 0.055 (at `sideT` 0.02). Next wider member: support w >= W + 0.125 against a limit of W + 0.10 at worst: never fits, margin >= 0.025. Depth: support l = L + 0.008 <= host.d + 0.04. All correct.
- **Foot spot geometry.** `z = host.depth/2 - guest.depth/2 + foot` puts the support foot edge at host `zmax` and the head edge at `z0` (= zmin + 0.06), for every member (checked on the 200 and 190 beds). Correct.
- **Synthetic hosts.** Seat 0.9 x 0.46 = 0.414 and 0.9 x 0.31 = 0.279 (the 0.9 low-model rule of `softHost.ts:20-21`). At 0.414 the largest `down` 0.38 leaves 0.034: admitted. At 0.279 the 160 duvet 0.119 (draped), 160 bedspread -0.101, 90 duvet -0.006, 90 bedspread -0.001 (folded): all correct. Note for the unit tests: the 100 duvet at seat 0.279 gives 0.019, one millimetre from the 0.02 limit (the fixture avoids it because no 100-wide host is in it; any later row with that pair needs a different seat).
- **Folded table.** All twelve `Wp/2 x Lp/4` cells correct, heights 0.24 and 0.064 correct.
- **Counts.** `params-24b2.json` has 98 assets (48 duvets, 24 bedspreads, 16 pillows, 10 throws): 72 draped plus 72 folded GLBs is right; 25 families x 48 beds = 1 200 plus 4 x 25 = 100 gives 1 300 rows.

## 3. Pick rule: each size against each bed

- **Matching size (the only draped fit by width):** correct, see above.
- **Wider than the bed (explicit size or bundle):** the draped support fails width. By the owner's decision it is "shown folded". **Rev 10 does not do that** (F2).
- **Narrower than the bed:** nothing refuses it (F3).
- **Folded fit by width (host.w + 0.04 limit; host.w 0.94-0.96 on the 90 bed):** the matrix of explicit sizes that fold successfully is not "any size on any bed":

| Folded width (duvet) | 90 bed (limit 0.98-0.99) | 100 bed (limit 1.08-1.09) | 120 bed and wider |
|---|---|---|---|
| ref 90 to 140 (0.775 to 0.975) | fits (the 140 by 5 mm) | fits | fits |
| ref 160 (1.00) | **refused** | fits | fits |
| ref 180, the 220x240 (1.10) | **refused** | **refused** (by 1-2 cm) | fits |

  The bedspread folds are 0.75, 0.80, 0.90, 1.00, 1.00, 1.10 wide: the same pattern (140 and 160 refused on the 90 bed, 180 refused on the 100 bed). So **a 220x240 duvet on a 90 bed is refused with `fold-fit`, not shown folded**, and §10 Q6 option (c) ("fits any bed it fits because the folded model does not depend on the bed") is false as written.

## 4. Findings

### F1. MAJOR (gate for 4e): `fold` on `PlacedItemSchema` needs a scene capability, the spec assumes a silent strip
Evidence. Main already has the mechanism for exactly this: `packages/scene-schema/src/capabilities.ts` (`SCENE_CAPABILITIES`, `SCENE_CAPABILITY_FLAGS`, `requiredSceneCapabilities`), the `X-Scene-Capabilities` request header, `assertSceneCapabilities` in `designs.service.ts:707` (409 `SCENE_CAPABILITY_REQUIRED`, stored or submitted scene), the web `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:263`), and `assertCopyFeatures` in `sharing.service.ts:195` (a `Record<SceneCapability, ...>`, so a new key without an entry does not compile). Every optional scene addition since CV3 uses it (`item-params-v1`, `item-host-v1`, `curtain-layers-v1`, `skirting-v1`). Rev 10 instead says "`z.object` strips unknown keys... the guest reads as draped" (§5a.1, §5c risks 11 and 13, test 15) and never mentions the capability. An old web bundle would save a scene with `fold: true` and silently turn a folded duvet into a draped one, which on a low bed is a `base-height` BLOCK or a floating duvet. Because `reseatSurfaceGuests` writes `fold` on load, this reaches users who never touched the duvet.
Required change.
- Add a capability key (suggest `bedding-fold-v1`) to `SCENE_CAPABILITIES`, a feature flag in `SCENE_CAPABILITY_FLAGS` and `FeatureFlagKey` (the existing test asserts every key has a flag), the `env.schema.ts` flag (default false), the `requiredSceneCapabilities` clause (`items.some(i => i.fold !== undefined)`), the `assertCopyFeatures` entry, and the web `SUPPORTED_SCENE_CAPABILITIES` plus its API-client header docs.
- Decide the draped duvet too. A scene holding a draped duvet is also unsafe for an old client (load re-support floats it). `requiredSceneCapabilities` already takes product-derived ids from the caller (`recessedCeilingItemIds`, `designs.service.ts:765`); the same pattern can add `bedding-drape-v1` for items whose product has drape metadata. Either do that, or state that B2 stays HIDDEN until old web bundles are gone (they cannot be recalled, so this is weaker).
- Rewrite §5c risks 11 and 13 and test 15 accordingly (409 for an old client, not a silent strip). The old-server case stays the rollback rule of §5b item 11.

### F2. MAJOR (gate for 4e): too-large size is not shown folded, and the folded-fit claim is false
Evidence. §5a.5 `beddingStateOf`: "`'draped'` when the draped member fits (`seat - down >= host bottom + 0.02`)". That tests the vertical only. A 220x240 duvet (support 1.825 wide) on a 140 bed (host 1.44) fails `surfaceSupport` (`footprint`), so under the text it is neither draped (width) nor given a fold decision; the folded model (1.10 wide) would fit that bed. The owner decided "a too-large size is shown folded". §10 Q6 (c) and §4.2a.6 state the folded model "fits any bed" / "every host that takes the draped member"; the second is true only for the member built for that bed, the first is false (section 3 table: 1.10 > 0.98-1.09 on the 90 and 100 beds).
Required change.
- `beddingStateOf` = draped iff the draped footprint fits (both axes, §5a.7) **and** `seat - down >= bottom + 0.02` **and** the narrower-bound of F3 holds; else folded iff the folded footprint fits the host at the foot-zone spot; else `null` (`fold-fit`).
- Validation: a draped guest that fails footprint on a host where the folded model would fit is a BLOCK with a reason that the editor resolves by setting `fold` (not a bare `footprint`); a stored one with `sameBinding` stays a WARNING.
- Correct §4.2a.6 and Q6 (c) to "fits any host at least as wide as `Wp/2 - 0.04`". Name the honest outcome: 220x240 and 200x220 on the 90 bed, and 220x240 on the 100 bed, are refused with `fold-fit`. If the owner wants those shown, the cheap option is to allow the folded model in a second orientation (rotated 90 degrees, 0.60 x 1.10, lying along the bed), with an explicit exception in the F3 rotation rule of rev 9. Present this as an owner question; the default is the refusal with a clear notice.
- Add test rows: each of the 12 sizes on 90, 100, 140, 180 B1 beds with the expected state (draped, folded, refused).

### F3. MAJOR (gate for 4e): no lower bound, an undersized member drapes inside the mattress
Evidence. Nothing in §5a refuses a member that is **smaller** than the bed. `surfaceSupport` only bounds the guest by the host. 66-D `pickFittingMember` in `match` mode picks "the largest fitting member by footprint area" (`bedding.ts:93-116`). On a 140 bed (host 1.44) the 90 duvet (support 0.925) fits; if the 140 member is HIDDEN, out of stock, or the user picks the 90 explicitly, the engine accepts a duvet whose side skirt hangs at x = +-0.5175 with `down` 0.285 below the seat, which is **inside the mattress** (mattress half width 0.70). The same holds for the AI solver and for a bed replace. Rev 10 §4.2a.5 shows only that wider members never fit.
Required change.
- Add a lower bound to the draped state: the support must cover the host's top to within a tolerance, for example `host.w - supportW <= 0.12` and `host.d - supportL <= 0.12` (B1 gives 0.015-0.035 and 0.06). Beyond it the state is folded (F2), otherwise refused. Make the tolerance a named constant (`DRAPE_UNDERSIZE_MAX`), exposed to 66-D `fitsHost` and to validation (BLOCK, WARNING when `sameBinding`).
- ABO beds with other widths (documented limit §5b item 10) then get the folded duvet instead of a skirt through the mattress. Say so.
- The stored `drape_ref_w/l` columns are otherwise unused by the engine; they are the natural source for this check and for the F4 consistency test.
- Add a test: the 90 duvet on the 140 and 160 beds is not draped; with the matching member removed from the family, the pick does not fall to a smaller draped member.

### F4. MAJOR (gate for 4e): `productDimsOf` consistency and source-of-bounds mismatch
Evidence. §5a.1 sets `drape` "only from the strict-current VALIDATED asset" and checks `2 x side < width, foot < depth, down < height`. But `productDimsOf` takes geometry from `source.asset` (`geometricSize(source)`, `productDims.ts`), and on the web `asset` is the **displayed** asset (`editor.api.ts:94-99`, `productDims.ts` doc comment), while `currentValidatedAsset` is the strict-current one. After a re-import or a version change they can differ: drape from version N, bounds from version N-1. The three `<` checks accept a wrong pair (for example a drape built for a 1.735-wide bbox used on a 1.035-wide model).
Required change.
- Require the drape to describe the bounds in use: `abs(width - 2*side - (refW + 0.025)) <= 0.005`, `abs(depth - foot - (refL + 0.008))  <= 0.005`, `abs(height - down - topThickness) <= 0.005` where the thickness is by leaf (0.055 or 0.010), using `geometricSize(source)`. A mismatch means no drape and the product behaves flat (fail closed, same as for a vendor model).
- Add the `drape` and `fold` fields to `CurrentValidatedSource` and to `currentValidatedAssetOf` (`recess.ts:47`), and compare `asset` and `currentValidatedAsset` by id in `productDimsOf`.
- The parity test of §5a.10 test 14 should include a "web shows an older version" case.

### F5. MAJOR (for 4c planning): importer, worker and mirror touchpoints are not listed
The spec says "path B `object` kind, step 5 extended". On main the object import is a typed pipeline, and every layer needs the folded GLB and the six plus seven columns:
- `packages/catalog-manifest/src/object-import.ts`: the record shape (primary plus mobile plus images), `objectObjectKey`, the upload plan (`mobileKey` at :519, :547, :567). A `fold` record (primary and mobile) must be added with its own keys and sha256, and the plan counts change.
- `apps/worker/src/catalog-import/object.ts`: the measure and verify step re-derives the mobile GLB from the primary (:253-262); the insert at :1190-1210 is a **named column contract** (`'assets_3d:object-recess'`). Add a contract (`assets_3d:object-drape`) so the `INSERT_COLUMNS` drift guard in `apps/worker/test/catalog-import.db-check.ts:467-483` ("the contract may only list real columns") keeps working.
- `rollback.ts`, `report.ts`: delete and verify the fold objects too (the object key list at `object.ts:998`).
- **`live-mirror-sql.ts` `SPECS.assets_3d`** (:160-185), `live-mirror-input.ts` (:31), `live-mirror-plan.ts` (:311) and `live-mirror-write.ts`: the mirror copies an explicit column list. Without the new columns a mirrored catalogue loses every drape and fold, silently, and the B2 products behave flat there. Also `tools/ops/owner-import/snapshot.sql`.
- Derivative backfills: `mobile-backfill.ts` keys on `mobile_glb_url IS NULL`; decide that `fold_mobile_glb_url` is produced at import and may not be null (the CHECK of §5a.1 already says all-or-none), and that no backfill touches it.
- `packages/api-client`: the repo gate is `pnpm --filter @keyif/api-client check` (export, generate, `git diff --exit-code`). The DTO change (`BatchAssetResponse` at `product.response.ts:151-165`, `currentValidatedAssetOf`) changes `openapi.json` and `schema.d.ts`; both must be regenerated and committed in 4c. The change is additive and nullable: old mobile and web clients ignore it.
- Per-row bump: `object-promotion.ts` and `vendor-assets.controller.ts` create or promote asset rows without these columns. A new version of a drape product made through those routes silently becomes flat and its placed duvets turn into `base-height` BLOCKs. For v1 refuse vendor uploads and promotions into the two drape leaves, or copy the columns on promotion. (`admin-assets.controller.ts:225` strips raw keys from the response; fine.)

### F6. MINOR: migration conventions (4c)
- Main's convention (`apps/api/prisma/rollbacks/20261027190000_catalog_recess_metadata.sql`, `20261113120000_capture_evidence.sql`): a reviewed manual rollback file, outside `migrations/`, with a "Step 0 export" and a guard that refuses to drop stored data until acknowledged. Rev 10 gives a one-line inverse. Specify `apps/api/prisma/rollbacks/20261114120000_catalog_asset_drape.sql` with the guard "refuse while any `assets_3d` row has drape columns set, or any stored scene holds `fold`".
- CHECK gaps: the recess migration rejects NaN and Infinity explicitly; the range checks in rev 10 happen to reject them in PostgreSQL (NaN sorts above every number), but say so or reuse the same `FINITE` helper (`genCategoryRecess.ts`). Add `0 < fold_bounds_* <= 2.5`, `fold_triangle_count > 0`, `fold_file_size > 0`, `drape_version >= 1`, and `drape_down < bounds_height` when bounds are set (`bounds_height IS NULL OR drape_down < bounds_height`).
- Prisma shape: `drapeVersion Int? @map("drape_version") @db.SmallInt`, the double columns `Float?`, the integer columns `Int?`, with the CHECKs documented in a `///` comment (as `recessDepth`); CHECKs are not expressible in `schema.prisma`.
- Existing columns, constraints and triggers on `assets_3d` (`assets_3d_object_parent_*` triggers, the `repair_*` unique index) are untouched by nullable additive columns. The name `20261114120000` sorts after the newest on main (`20261113120000`); confirm at merge as the spec says.
- The migration must run before the API image that selects the new columns (explicit `select` lists at `designs.service.ts:993`, `products.service.ts:327,382,613`): standard `migrate deploy` ordering; say it once in §5a.9.

### F7. MINOR: the "fails to compile" safeguard has a hole
Main assigns `y = support.topY` directly in `layout/candidates.ts:461` and compares `support.topY` in `validation.ts:1182`. Neither imports `surfaceGuestBase`, so the rename does not force them. Add a guard test in the style of `itemDims.guard.test.ts`: no file outside `guestBaseY` and `restPlaneY` may assign a guest `position.y` from `.topY`. The spec's call-site list names `candidates.ts:461`, so it is a one-line addition to the checklist.

### F8. MINOR: a dragged drape guest can push the skirt into its own frame
`clampSurfaceGuest` allows the support rectangle to move until it overhangs the host by 0.02 (`SURFACE_OVERHANG`): +-2.75 cm across and +-5 cm along (support 1.625 wide on a 1.64 host, 2.008 long on a 2.068 host). At 2.75 cm across the side skirt moves to W/2 + 0.01 and intersects the frame (hx = W/2 + 0.02-0.03); at -5 cm along the foot skirt moves inside the foot box. The frame test of §4.2a.8 only covers the default spot. A drape guest has one correct position (the foot flush, centred across). Make its position derived: snap to `beddingSpotLocal` on drag, and in validation treat an offset above 0.01 m from the spot as `drape-offset` (WARNING when `sameBinding`), or set its clamp reach to 0.005. Add a test.

### F9. MINOR: `fold` semantics that are not yet written down
- `fold` on a product without fold metadata, or on a layer > 0 item (pillow, throw): specify a BLOCK or a strip on load; today it would be ignored by `itemDims` and persist invisibly.
- `itemDims` takes `Pick<PlacedItem, 'productId' | 'config' | 'params'>` (`itemDims.ts:61`). Add `'fold'` to the pick; because the key is optional, a caller passing a narrower object would compile and silently ignore the fold. Extend `itemDims.guard.test.ts` rather than trusting the type. `effectiveProduct` (the renderer's path) must also swap the folded URLs and drop `heightMap`, as the stretch branch does.
- The AI solver (`layout/*`) reads `input.products.get(...)` directly, not `itemDims`; the folded state is invisible to it. Acceptable, because it never places a folded guest, but say so, and say that it must skip a placed folded guest's host check.
- Mobile: the embed host is a WebView on the web bundle (`apps/mobile/src/embed`), so it follows the web capability; native mobile code only shows product viewers and AR from `mobileGlbUrl`, `glbUrl` and `usdzUrl` (the draped model; no folded USDZ, as the spec says). I did not find a native scene writer.

### F10. MINOR: notices and the `softSeatSupport` signature
- `drape-floor` (a BLOCK on a stored `fold = false` guest) and `drape-host` have no en/tr key; the spec lists keys only for `drape-rotation` and `fold-fit`. The validation panel needs all four, plus `drape-undersize` (F3) and `drape-offset` (F8).
- `softSeatSupport` and `softSeatFraction` are exported and called by 66-D `fitsHost`. To keep the "no-op without drape" gate, add an optional trailing parameter (`drape?: {down: number}`) rather than a new positional argument, and say that 4e adapts the one 66-D call.

### F11. MINOR: a folded duvet over a bedspread
Both are layer 0 (`BEDDING_LAYERS` in 66-D `softHost.ts`). Validation's `beddingLayersDiffer` exempts only different layers, so a folded duvet at the foot zone lying on a draped bedspread is an `ITEM_OVERLAP` WARNING and both rest at the seat plane (they interpenetrate). Either accept it as a documented v1 limit, or let the folded duvet take layer 0.5 above the bedspread. Add one test row.

### F12. MINOR: documentation consistency to fix in rev 11
- Q6 text and §4.2a.5 "Real sizes" bullet: say what happens for a size too large, too small and equal (F2, F3).
- §5c risk 11 and 13: capability instead of silent strip (F1).
- The fixture (§4.2a.5) covers only the matching member; add the explicit-size rows (12 sizes x 4 bed widths x 2 leaves) as a separate engine test, not in the 1 300-row parity matrix.
- §4.1 says B1 tops are 0.48-0.55; the params are 0.48-0.52. Align the text with the params so the "lowest 0.48, highest 0.52" tables have a source.

## 5. Stored scenes, old servers, `fold` and the other consumers

- **Stored scenes.** No stored scene holds a drape product or `fold` before B2 is ACTIVE, so no migration of scenes is needed. After ACTIVE, stored `y` encodes `down` (the `drape-v1` version rule in §4.2a.8 covers it).
- **Unknown keys.** `PlacedItemSchema` is a plain `z.object` (strips unknown keys). An old server that parses and re-stores the scene drops `fold`; an old web client can no longer do so once F1 is applied. Rolling back the API only while B2 is HIDDEN, as §5b item 11 states.
- **`itemDims` and `geometricSize`.** Fold dims through `itemDims` is the right choke point (the same place as `config` and `params`). `geometricSize` only supplies the listing-size fallback; fold dims must come from `fold_bounds_*` and never from the listing (as the spec says). Placing fold inside `itemDims` keeps `placedEntryOf` (`validation.ts:914-921`), the support checks, the clamp, and the server's `catalogFor` consistent.
- **Server validator.** It uses the same engine through `productDimsOf`; the added `fold` on the parsed item flows through `itemDims`. The one risk is the web/server source difference of F4.
- **AR and USDZ.** The draped model is what `usdzUrl` and the Android viewers show; acceptable for a product page. `usdz-backfill.ts` and `mobile-backfill.ts` act on the primary asset only.
- **Mobile derivative.** The importer's mobile GLB is a simplified copy. Assert that its bounds match the primary within 2 mm (the editor may load it by tier, `modelTier.ts`), otherwise the hem or the rest plane moves relative to the engine's numbers.

## 6. Which steps can start now

| Step | Start now? | Conditions |
|---|---|---|
| **4b generator** (real sizes, drape, folded models, `drape-v1.json`, fixture v2, prototype) | **Yes** | Nothing in F1-F12 changes the geometry or the 1 300 rows. Keep the fold model orientation as specified (0.5 Wp x 0.25 Lp); the optional rotated-fold exception of F2 is an engine rule, not a model change. Add the explicit-size rows as a separate pytest or vitest table. Keep the bedspread frame-clearance assertion at 5 mm (0.5 mm of margin at `sideT` 0.03). |
| **4c migration and importer** | **Yes** | Apply F5 and F6 in the plan. The migration, Prisma fields, selects, DTO and api-client regeneration are independent of the engine. Do not set any B2 product ACTIVE. |
| **4e engine** | **Not yet** | Needs rev 11 with F1 (capability), F2 (state resolution), F3 (lower bound), F4 (consistency and source). Also lands inside or after the 66-D PR (§5b item 1, unchanged). |
| **4f 66-D adaptation** | **Not yet** | After 4e. 66-D spec rev 3 must include F1-F4, F8-F11. |

## 7. What I could not verify

- Nothing was run: no vitest, pytest, Blender, prisma or DB. The arithmetic is recomputed by hand from the spec formulas and the B1 params.
- The generator and importer code of step 4b/4c do not exist yet in that form; I reviewed only the spec and the main-side contracts they must extend.
- Whether any B2 asset (rev 8 or rev 9) was imported into a scratch, e2e or live DB; whether other in-flight branches add migrations after `20261113120000` that would collide with the chosen name.
- The AI layout files line by line (`solve.ts`, `scoring.ts`, `cohesion.ts` and the rest) and whether the propose pipeline can emit bedding guests at all.
- Native mobile code beyond the product viewer, AR and the embed bridge; I found no native scene writer but did not read every screen.
- 66-D branch behaviour beyond `bedding.ts` and `softHost.ts` (store paths, `beddingLayers.ts`, `beddingFit.ts`): the line numbers quoted by the spec for 66-D store code were not re-read.
- Texture and mesh budgets (triangle counts, UV continuity) and the rendered look of the skirt: only the receipts will show them.
