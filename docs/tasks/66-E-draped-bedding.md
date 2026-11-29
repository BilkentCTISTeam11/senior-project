# Task 66-E: draped bedding in the engine and the editor (CV2-24 step 4k; ClickUp z8tj1j079v)

Assigned to the editor-light window by the catalog-v2 orchestrator after #107 (relayed owner decision 2026-11-16). Contract and
numbers: `docs/tasks/catalog/CV2-24-bedding-guests.md` rev 15 on `origin/feat/cv2-24-b2-gen-bedding` (§4.2b.4 support rule,
§4.2b.5 fitted sheet `carsaf`, §4.2b.6 slots, §4.2b.7 rules table, §5a engine and editor, §5a.10 acceptance tests, §7 step 4k).
That document stays the authority for geometry and numbers; this plan says how the editor window builds it, in which order, what
differs from what is already built (66-D, #107) and what must be decided first. Nothing here is built yet.

Branch `feature/editor-bedding-drape`, stacked on `feature/editor-bedding-fit` (#107, 71143227). Products stay HIDDEN until this and
the capability-aware web are live; everything is behind `BEDDING_DRAPE_ENABLED` (default false).

## 1. What exists today (read from code, not run)

- The API already carries the drape and fold metadata of an asset (CV2-24 4c, migration `20261114120000_catalog_asset_drape`): the
  `assets_3d` columns `drape_version/side/foot/down/ref_w/ref_l` and `fold_*`, mapped by `apps/api/src/catalog/drape.ts`
  (`drapeFieldsOf`, `drapeOf`, `foldOf`) into the product DTO as `drape` and `fold`, only for the current validated asset
  (`products.service.ts`, `recess.ts`). The scene-engine does not read them: `productDims.ts` has no drape or fold, there is no
  `fold` on `PlacedItem`, no `bedding-fold-v1` / `bedding-drape-v1` scene capability, no `BEDDING_DRAPE_ENABLED` flag.
- 66-D (#107) has: SIZE-axis `pickFittingMember` (match / fitDown), `beddingSpot` (pillow head edge bbox.zmin + 0.10, duvet foot
  edge bbox.zmax), layers (`beddingLayersDiffer`, `beddingLayerY` capped by the seat range), bedding accepted only through
  soft-host lists, a member cache keyed by familyId, re-fit on bed replace.
- Soft-host v2 (main): `yatak` and `cocuk-karyolasi` list kirlent, yastik, yorgan-nevresim, yatak-ortusu, battaniye; the leaf
  `carsaf` and its rule are not there yet (catalogue step 4i0).

## 2. Scope and order (each item one reviewable commit; every commit green on typecheck, lint and tests)

E0 Contract and data. `packages/scene-engine/src/drape.ts`: `DRAPE_RULES_BY_VERSION` (version 4: per leaf `headOffsetM`, support
   margin, consistency checks of §4.2b.7), `drapeOf`, `supportDimsOf`, `DRAPE_UNDERSIZE_MAX` (0.12), `DRAPE_FLOOR_CLEARANCE`
   (0.02); unknown version fails closed (flat product). Parity test against the generated `drape-v1.json`: the JSON lives with the
   catalogue (frozen manifest, not on main yet), so the test reads a copy committed under `packages/scene-engine/src/__fixtures__`
   until the orchestrator names the canonical path. `ProductDims` gets `drape?` and `fold?`; `productDimsOf` sets them only from the
   strict-current validated asset, only in the drape leaves, only when the metadata describes the bounds in use (rules table), only
   with the flag on.
E1 Scene schema and capabilities. `fold?: boolean` on `PlacedItem`; scene capabilities `bedding-fold-v1` (an item has `fold`) and
   `bedding-drape-v1` (a scene holds a draped duvet or bedspread; `drapedBeddingItemIds(scene, dims)`), both mapped to
   `BEDDING_DRAPE_ENABLED` in `SCENE_CAPABILITY_FLAGS` and the API `env.schema.ts`; `assertSceneCapabilities`, `assertCopyFeatures`
   (sharing), the web `SUPPORTED_SCENE_CAPABILITIES`. An old client must never strip `fold` silently.
E2 Footprint and base height. `supportFootprintOf` (SURFACE guest with drape: support width and depth, centre shifted by `-foot/2`
   along +Z; every other case equals `footprintOf`); `itemDims` returns the folded bounds for `fold === true`; `guestBaseY(topY,
   dims, item)` = `topY - down` for a draped guest; `surfaceGuestBase` is renamed so no call site compiles unchanged; the seven
   choke points of §5a.3 switch to the support footprint; a guard test (like `itemDims.guard.test.ts`) fails when a guest `position.y`
   is assigned from `.topY` anywhere else.
E3 State, pick and spots. `beddingStateOf(host, member)` (`draped` / `folded` / `null`), reasons (`fold-fit`, `fold-required`,
   `drape-undersize`, `drape-offset`, `drape-rotation`, `drape-host`, `fold-invalid`), the depth undersize check with the head offset,
   the draped spot (support foot edge at the host bbox zmax) and the folded spot, `pickFittingMember` order of §5a.5, the
   derived-position snap on drag (offset > 0.01 m is a BLOCK, a WARNING when `sameBinding`), rotation locked to the host's.
E4 Validation. Rest plane equals the seat plane for a layer-0 guest with drape or fold (`base-height` BLOCK otherwise, WARNING under
   `sameBinding`); the collision table of §5a.6 (support footprint against boundary, frames, structures; vertical counted).
   Validation is shared with the server: parity tests with `catalogFor` / `productDimsOf` for every B2 product.
E5 Load and server. `reseatSurfaceGuests` (moves `resupportGuests` into the engine, layer-aware, fold-aware, layer 0 included; runs
   on load, `relevelForRoom` and the server's `adaptForLoad`); server wiring of the new asset columns and capabilities; deployment
   order of §5a.9 (migration is already on main, then API and importer, then web).
E6 Editor UI and slots. Notices (tr and en) for every reason, the info toast `editor.bedding.folded`, the "Katlı göster" toggle in
   the guest sheet (66-A), `slotKind` (`pillow` / `sheet` / `top`) in the soft-host rule entry with the exclusive top slot
   (duvet or blanket), swapping a slot = replacing that guest (66-A/66-D flow); the `carsaf` leaf in the bedding layer table (layer
   0, no lift). The bundle "nevresim takımı" is the catalogue's step 4l; the editor only needs `addBundle` to place its members.
E7 Tests and evidence. §5a.10 acceptance tests 1-13; Playwright (desktop, mobile) on the fixture family the orchestrator prepares
   (`*_e2e` database); owner checklist for the phone.

## 3. Differences and conflicts to decide before code

D1. **Seat range versus lift.** The shared validation keeps a soft-host guest's `y` inside 5-95 % of the host height; 66-D's layer lift
    is capped by it (a pillow over a 4 cm layer sinks ~1.75 cm on a 0.45 m bed). §5a.8 and acceptance tests 9-10 expect a pillow over
    a draped duvet at `seat + 0.055` and a throw over it at `seat + 0.055`, and the duvet is ~0.13 m high above its rest plane: with the
    cap a throw on the duvet would sink ~10 cm into it. Rev 15 removed the pillow-over-duvet case (the duvet starts 0.55 m after the
    head end, §4.2b.8), but a throw over the duvet remains. Proposal: for a layer > 0 guest, extend the allowed range by the height
    of the lower-layer sibling it overlaps, in validation and the lift, behind the flag (a shared change; parity test with the
    server). Decision needed from the owner/orchestrator; the alternative is to accept the sink and drop the throw-on-duvet case.
D2. **§5a.8 / §5a.10 tests 9-10 are stale** against rev 15 (they assume a draped duvet reaching the pillows). The plan rewrites them:
    pillow and duvet are disjoint, throw over duvet per D1.
D3. **66-D's `fitsHost` and spot use the outer bbox** (2 cm overhang rule on the guest's bbox); they switch to the support footprint
    (E2/E3); 66-D tests that assert bbox-based foot edges for duvet and bedspread must be rewritten for drape assets and kept for
    flat products (vendor models, assets without metadata).
D4. **Rotation exception (§5a.5, owner question 6):** is a folded duvet allowed in its 90 degree orientation? Default in this plan:
    no (rotation locked to the host's for both states).
D5. **Folded duvet over a bedspread (layer 0 twice):** accepted v1 limit, one test row asserts the ITEM_OVERLAP WARNING (§5a.5).
D6. **Mobile.** The WebView follows the web capability; native shows product viewers from `mobileGlbUrl`; no folded USDZ in v1.
    The importer asserts the mobile GLB bounds within 2 mm of the primary; the editor relies on that.

## 4. Inputs I need from the catalogue window

- the canonical path and a stable copy of `drape-v1.json` v4 (and the regenerated fit matrix and explicit-size table);
- the SIZE-family fixture on a scratch `*_e2e` database with drape columns set (already promised);
- the `carsaf` leaf and its soft-host rule (step 4i0) before E6 ships;
- confirmation that products stay HIDDEN and nothing is imported live until E1-E6 are deployed behind `BEDDING_DRAPE_ENABLED`.

## 5. Risks

- Validation is shared with the API; every engine change here changes saved-design behaviour: all new rules are gated by drape
  metadata plus the flag, so non-drape guests, flat vendor models and existing saved scenes keep today's behaviour (tests assert
  byte-identical results for them).
- `editor.store.ts` and `validation.ts` are also touched by LV, P3 and kitchen work: rebase often and tell those windows before E2/E4.
- The change is large (L in the catalogue plan). Each commit keeps the flag off and the suite green so it can ship early.

## 6. Decisions and inputs received (2026-11-16, from the catalog-v2 orchestrator)

- **D1 accepted by the catalogue window (owner decision relayed):** extend the allowed y-range for layer > 0 guests by the height of the
  lower-layer sibling they overlap, in validation and in the lift (shared with the server, parity-tested). Conditions: strictly behind
  `BEDDING_DRAPE_ENABLED` (flag off = today's behaviour byte for byte); only for a guest whose declared layer is above an overlapped
  lower-layer sibling; the lift never exceeds that sibling's top; a unit and an e2e case for the sink scenario. Rev 15 §5a.8 and
  acceptance tests 9-10 will be amended by the catalogue window (pillow over duvet removed, throw over duvet stays).
- **drape-v1.json:** canonical path `tools/catalog-cv216/blender/drape-v1.json` on `feat/cv2-24-b2-gen-bedding`; today it is still version 3.
  Version 4 (rules table, regenerated fit matrix and explicit-size table) is the catalogue's step 4j and does not exist yet. E0 writes the
  parity test against the table shape of §4.2b.7 and plugs the real file in when the stable copy and commit id arrive.
- **SIZE-family fixture:** with step 4j. **`carsaf` leaf and soft-host rule:** step 4i0, before E6.

## 7. Revision 2 (architect review 2026-11-16); overrides sections 1 to 6 where they differ

Verified corrections to section 1: the server wiring is not done either (`designs.service.ts` select ~1261 has no drape or fold
columns) and the web `EditorProduct` type (`editor.api.ts` ~97-103) has no `drape` or `fold`. `beddingSpotLocal` also needs the foot
shift (it uses `guestDims.depth`), though it is not in the seven choke points; `outerFootprintOf` no longer exists; the other six
names are right (new lines: `placedEntryOf` validation.ts ~966, `itemSurfaceSupport` surfacePlacement.ts ~25, `clampSurfaceGuest` ~127,
`onTopSpot` guests.ts ~131, `beddingLayerItemOf` bedding.ts ~160, `beddingOnTopSpot` beddingFit.ts ~119, `fitsHost`).

1. **Existing 66-D defect, fixed first on #107 (not in 66-E).** `load` (editor.store.ts ~1500) calls only `resupportGuests`
   (ceilingCheck.ts ~41-71), which is not layer-aware and puts any guest more than `SURFACE_BASE_TOLERANCE` (0.01) off the seat plane
   back to the seat: a pillow lifted by a bedspread or throw sinks back on every reload. `designZoneEdit.ts` ~323 also calls it, and
   `relevelForRoom` uses `carryGuests` (not `resupportGuests`), so "runs on relevelForRoom" in E5 is new behaviour, not a move. Fix
   on #107 (bedding is hidden, so no live behaviour changes): load and the zone edit use the layer-aware reseat; test: lifted pillow
   survives save and reload.
2. **Flag plumbing (E0).** `productDimsOf` is pure with ~15 callers (web `dimsOf` editor.store.ts ~1461, `designs.service.ts` ~1292, AI
   `candidate-query.service.ts` ~305): add an explicit `drapeEnabled` field to `ProductDimsSource`; a caller that does not set it gets
   flat dims (which is what the AI solver needs). The server select and `catalogFor` wiring and the web `EditorProduct` fields move
   into E0 (additive), because E4's parity tests need them.
3. **Renderer (E2).** `PlacedItemMesh.tsx` ~148 and `modelUrlOf` (~802-807) choose the model URL from `assetVersions[item.assetVersion] ??
   asset`: `modelUrlOf` must take `fold` and pick the strict-current fold URL (`fold.mobileGlbUrl` on the mobile tier, editor.api.ts
   ~225-252); `effectiveProduct` still carries the folded bounds for `FloorPlanView` and `MeasurementOverlay`. A pinned older
   `assetVersion` has no drape or fold: it is treated as a flat product by the engine and the renderer alike.
4. **`carsaf` is not a plain layer-0 entry (E6).** `beddingLayersDiffer` exempts only different layers, and a duvet and a sheet are both
   layer 0, so the overlap check and `onTopSpot` would warn or block, and a pillow over a layer-0 sheet would be lifted +7 mm,
   against §4.2b.4 ("no guest lifts for the sheet"): add an explicit pair exemption (sheet with duvet, bedspread, pillow, throw) and
   a zero-lift rule for `carsaf`.
5. **Capability path (E1).** `assertSceneCapabilities` calls `requiredSceneCapabilities(scene)` with no product ids; recess uses a
   separate catalogue-aware `assertRecessCeilingCapability` (`designs.service.ts` ~828): `drapedBeddingItemIds` needs the same
   separate path, `sharing.service.ts` ~206 needs `Record` entries, and the web `SUPPORTED_SCENE_CAPABILITIES` needs a
   `/features`-based declaration.
6. **D1, simpler form.** Numbers: B1 beds H 0.46 (seat 0.414) and 0.31 (seat 0.279): headroom above the seat is 0.023 and 0.0155 m, so
   a throw over a ~0.13 m duvet sinks ~0.107 and ~0.115 m today (validation accepts it: any y inside the range passes). The sibling
   lookup inside the validator is avoided: for a layer > 0 guest on a host that holds a draped or folded layer-0 child, validation
   allows `range.max + BEDDING_STACK_ALLOWANCE` (about 0.25 m, flag on), and `layeredBase` passes the same cap. The allowance is
   conditional on a draped child (no flat duvet plus throw above the old range, which no capability would guard), so the old accepted
   range is a subset: saved designs, `sameBinding` and old clients are safe. Lift part in E3, validation part in E4.
7. **Order and risk.** E3 (reasons) and E4 (validation) ship together under the flag (E4 alone would BLOCK a draped guest at y = seat);
   every commit is green with the flag off. The E2 rename of `surfaceGuestBase` breaks any branch that imports it (LV, P3, kitchen):
   tell those windows before E2. Of the seven `reseatGuestHosts` call sites in editor.store.ts, only some run on host edits; putting
   layer 0 into the reseat also changes drag, delete and replace: tests per site. The AI solver (`layout/candidates.ts` ~462 writes
   `y = support.topY` for any guest) skips drape guests.
8. **Tests.** Need the catalogue fixture or the real `drape-v1.json`: acceptance tests 4, 6, 7 (48 B1 beds, 1 329-row parity, the
   explicit-size table). Engine fixtures from the receipts suffice for 1, 2, 3, 5, 8, 9, 10, 11, 12 (test 4 can use synthetic beds with
   H 0.46 and 0.31); test 13 uses `apps/web/src/editor/bedding.fixtures.ts`. Tests 9 and 10 are rewritten (D2) and a D1 test
   (throw over a draped duvet, flag on and off) is added.

## 8. Review fixes (E0-E4)

- **Flag coupling.** The web (`beddingDrapeDeclared()`, build-time `VITE_DECLARE_BEDDING_DRAPE=1`) and the API (`BEDDING_DRAPE_ENABLED`) are two independent switches and the web learns no server flag (no `/features` endpoint carries one), so the coupling is operational, stated in `.env.example` and `infra/.env.production.example`: switch both together, API first, then the web build; roll back in reverse. A web build that declares draping against a flag-off API places a draped duvet the server validates flat and refuses (422).
- **Saved items** (`sameBinding`): `fold-invalid` is a WARNING (a stored fold survives the flag going off) and `base-height` of a draped guest is a WARNING only while its rest plane is inside the wide soft seat range `[0.05 H, 0.95 H]`; outside it (y of metres, or y = seat on a low bed) it is a BLOCK.
- **Renderer = engine.** `foldedAssetOf` draws the folded model only for a product stamped `drapeEnabled` (at load, from the build flag) whose strict-current asset the engine accepts (rule, bounds, fold); `itemDims` treats a pinned older `assetVersion` as flat.
- `carsaf` stays pending (with `yatak-ortusu`) until E6 adds the leaf to the layer table; the upper-layer cap is one helper (`beddingStackCap`) for the editor and the server re-seat.


## 9. Slot kinds and the carsaf data (catalogue decision 2026-11-17)

- **Slots by leaf slug (engine constant next to the layer table, no DB column, no migration):** `pillow` = yastik, kirlent (several
  allowed); `sheet` = carsaf (at most one); `top` = yorgan-nevresim and yatak-ortusu (the full-bed cover: at most one per bed,
  mutually exclusive, a new one replaces the old); `throw` = battaniye (layer 1): NOT exclusive with `top`, it may lie over a duvet
  (D1) or a bare sheet; several throws allowed. "Duvet OR blanket" in rev 15 §4.2b.6 means duvet versus bedspread; the catalogue
  corrects the wording. The baza is not a slot (it is the bed).
- **Parity:** the constant is parity-tested against the frozen carsaf data (`apps/api/prisma/seed/catalog-cv224-carsaf-v1.json`
  carries `slotKinds` for carsaf; local head of `feat/cv2-24-b2-gen-bedding`, step 4i0) and against `drape-v1.json` v4 when it exists.
- **Step 4i0 data (read-only, another window's worktree):** carsaf leaf, migration `20261119120000_catalog_carsaf_leaf`, soft-host
  widening on yatak/cocuk-karyolasi, sheet geometry in `tools/catalog-cv216/blender/params-24i.json` (skin 0.007, down 0.233,
  support margin 0.014, built to the 0.235 mattress, bounds height 0.240). The carsaf category is created HIDDEN.
- **Rollout:** `BEDDING_DRAPE_ENABLED` on the API first, then `VITE_DECLARE_BEDDING_DRAPE=1` in the web build; rollback in reverse.
