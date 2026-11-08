# CV2-19: fitted-opening size lock, camera reset fix, catalogue defaults for new rooms

Status: rev 2 (orchestrator, 2026-11-08). Architect review (REVISE FIRST) is applied in §F, which overrides §A–§C where they conflict.

Owner feedback (2026-11-08, after the G1a doors went live):

1. After "Ürünle değiştir", the door's width and height can still be edited. Raising the height to 2.50 left a large gap above the 2.106 m model.
2. Left/right works and the handle is right. But the 3D view resets its camera on every toolbar change.
3. The old built-in defaults for floor, wall and door can be hidden. New rooms should get the most basic catalogue product as a fixed default.

All file:line references are on origin/main d8fbfa9e.

## A. Lock the size of a fitted opening

- **Facts.**
  - The size fields live in `apps/web/src/editor/sheets/StyleSheets.tsx:920-953`, with the save button at `:959-969` and the save handler `commitSize` at `:737-781`.
  - `fitted = resolveOpeningProduct(...) !== null` (`:873`) only hides the shape and colour chips.
  - The product is stored as `scene.openings[].productId/variantId` (`withOpeningProduct`, `editor.store.ts:~855`).
  - `OPENING_PRODUCT_MISFIT` (WARNING) exists (`scene-engine/src/validation.ts:1375-1382`) but blocks nothing.
- **Change.**
  - While `fitted`:
    - Width and height become read-only and show the product's outer size, with the hint "Ölçü ürüne bağlı. Başka ölçü için aynı ailenin 76/86/96 seçeneğini ya da başka bir ürün seçin, veya ürünü kaldırın."
    - The sill stays editable for windows only, because the window spec sets it. For doors it is 0 and already hidden.
    - The opening's **position** (offset) stays editable.
  - `commitSize` refuses a size change on a fitted opening (defence in depth). The AI resize (`ai/useOpeningResize.ts`) already re-fits via `fitOpeningScene`, so it is unaffected.
  - When a SIZE family exists, a size picker for the family members (the existing editor-only family picker) is shown in the sheet. Choosing a member re-applies `effectiveFit`. If wiring the picker here is more than small, the hint alone ships and the picker is a follow-up.
  - Existing designs with a misfit keep the MISFIT warning. Its tr text becomes "Ürünü yeniden seçin ya da ürünü kaldırıp ölçüyü değiştirin."
- **Tests (web).** Fields are disabled when fitted and enabled when not; `commitSize` refuses on a fitted opening; offset is still editable.

## B. Stop the camera reset on server round-trips

- **Cause.** `apps/web/src/editor/three/CameraRig.tsx:362-384` runs `frame('reset')` whenever `bounds` changes.
  - `bounds` is a `useMemo` over `[room.floorPolygon, room.ceilingHeight]` (`:62-82`), compared by reference.
  - Every persisted edit (swing, product, size, remove, structures, dimensions, AI) ends in `store.setRoom(serverDocument)` with a fresh `floorPolygon` array (`useOpeningsPersist.ts:122,171,246`, `refreshRoom.ts:51`, …), so the camera re-frames.
- **Change.**
  - Memoise `bounds` on the polygon's values: a stable string key of the rounded coordinates plus `ceilingHeight`.
  - Also guard in the effect: if the new bounds are numerically equal to the last framed bounds (ε 1e-6) and `mode`/`elevationWall`/`lightingMode` did not change, do nothing.
  - No change to `setRoom`. The structural-sharing idea is noted but not needed.
- **Tests (web).**
  - `setRoom` with a deep-equal document does not call `frame`.
  - A real polygon change does call it.
  - A mode change still calls it.

## C. Catalogue defaults for new rooms; hide the built-in presets

- **Facts.**
  - The scene schema defaults are `floor: { key: 'floor/oak-light' }` and `defaultWall: { key: 'wall/paint-white' }` (`packages/scene-schema/src/index.ts:613,615`). `MaterialRefSchema` already carries an optional `productId/variantId` (`:395-400`).
  - Doors default to procedural PANEL white (`apps/web/src/editor/openings.ts:26-28`).
  - Precedent: the default spot product.
    - `DEFAULT_SPOT_PRODUCT_ID` (`scene-engine/src/defaultSpotProduct.ts:11`) is mirrored from catalog-manifest and guarded by `apps/api/src/catalog/default-spot-product.spec.ts`.
    - It is placed client-side once, behind the gate `defaultSpotsEligible` (`usePlaceProduct.ts:28-53`: `?newRoom=1`, version 1, no items, sources TEMPLATE / CONFIGURATOR_RECT / CONFIGURATOR_POLYGON).
- **Defaults (orchestrator proposal, owner may change):**

  | Surface | Product | Key | Price |
  |---|---|---|---|
  | Wall (`defaultWall`) | İç Cephe Boyası – Kar Beyazı | `renoda-paint:kar-beyazi`, w1a | 250 TRY/L |
  | Floor | Lamine Görünüm Parke – Açık Meşe Tonu | `polyhaven:laminate-floor-02`, w1b | 1150 TRY/m² |
  | Door (each DOOR opening without a product) | Amerikan Panel Kapı 6 Panel, Beyaz Saten — 86 cm | `renoda-fixture:model:kapi-amerikan6-beyaz-86` | 5500 TRY |

  - Windows keep their procedural default until G2a ships.
  - The ceiling keeps `DEFAULT_CEILING_KEY` (the owner did not mention it).
- **Mechanism (client-side, following the default-spots pattern; no schema default change, so old documents parse unchanged).**
  - New constants `DEFAULT_WALL_SURFACE_PRODUCT_ID`, `DEFAULT_FLOOR_SURFACE_PRODUCT_ID` and `DEFAULT_DOOR_PRODUCT_ID` in `packages/scene-engine`.
    - They are mirrored from their catalog-manifest derivations: `uuid5` of the surface product key, and the opening identity of the door.
    - An API spec checks each constant equals the derivation and that the product exists in the seed or test catalogue, as `default-spot-product.spec.ts` does.
  - The same gate as default spots.
    - **Question for the owner:** should scan rooms also get these defaults? Proposal: walls and floor yes, because the owner said "yeni üretilecek odalar"; the door yes as well. Scans keep their captured-texture layer as a separate toggle (M9), so the surface default only sets the scene finish.
    - Until the owner answers, scans are excluded, as for spots.
  - Applied in one store action, `applyNewRoomDefaults`, after load. It is one undo step and persisted like default spots:
    - `setWall` for `defaultWall` = `{ key: <surface key>, productId }`;
    - `setFloor` likewise;
    - for each DOOR opening with no product: `effectiveFit` with the default door, applied only when `validateOpeningResize` accepts the resulting size (it resizes the hole to 1.016 × 2.106). Otherwise that opening keeps its procedural door and the skip is logged.
  - The products are fetched with `fetchProductsBatch`. If any is unavailable (inactive or missing), that default is skipped and the built-in one stays. Default spots behave the same.
- **Hide the built-in presets** for floor, wall and door in the pickers:
  - Floor and wall: the `SurfacePicker` opens on the Katalog tab, and the Kütüphane (built-in) tab for floor and wall is hidden behind `SHOW_BUILTIN_FINISHES`, default **off**. A design that already uses a built-in key still renders it, and the picker shows it as the "Mevcut" selection so it can be replaced.
  - Doors: the procedural shape and colour chips (`StyleSheets.tsx:979-1016`) are hidden for DOOR openings when the flag is off. The sheet shows the product picker ("Ürün seç") instead. Windows keep their chips.
  - Ceiling: unchanged.
  - The flag is a web build constant, with no server change. Mobile shares the web editor through the WebView.
- **Tests.**
  - Web store: the new-room defaults are applied once; skipped when not eligible; an unavailable product is skipped; a door that doesn't fit stays procedural; undo restores everything.
  - Picker: the built-in tab is hidden; an existing built-in selection is shown.
  - API spec: the default ids match their derivations.
  - Scene-engine: the door fit on a 0.90 template opening resizes to 1.016 and passes validation.

## D. Delivery

- One branch `fix/cv2-19-editor-defaults` from main. A, B and C are separate commits.
- Reviewed by an architect, a code reviewer and a web reviewer (all Sonnet). One PR.
- The deploy is code-only, with no migration.

## E. Open questions

1. Do scan rooms also get the defaults? (See §C.)
2. Are the default products right? Kar Beyazı for walls, Açık Meşe laminat for floors, Amerikan 6 panel beyaz 86 for doors.

## F. Rev 2: architect review applied (overrides A–C)

1. **The door default goes through the server path, not a store action.**
   - Fitting resizes the hole, and the hole is room data. The door is therefore applied with the existing pick-product path and hook (`StyleSheets.tsx` `pickProduct` ~:785 → `POST /designs/:id/opening-product`, with `baseVersion`/`baseUpdatedAt`), one door at a time. There is no parallel path.
   - One shared **new-room-defaults gate** is evaluated once, before any step: `?newRoom=1`, version 1, no items, sources TEMPLATE/CONFIGURATOR_*. This is the same gate default spots use.
   - Order:
     1. wall + floor + spots in one store step (one undo step; autosave);
     2. wait until that save settles (`markSaved`);
     3. apply the doors sequentially.
   - Room mutations stay outside design undo (`editor.api.ts:297`), so undo covers wall, floor and spots only.
   - Accepted partial states:
     - surfaces applied but some or all doors skipped (logged, procedural door kept);
     - a 409 on a door POST stops further doors, with no retry.
   - The version becoming 2 after the first door is expected. The gate is not re-evaluated, so nothing re-applies on the next load.
   - Structure (interior) door openings get the default too, under the same skip rule.
   - Scene-engine tests cover each failure mode: short wall (TOO_WIDE), adjacent window (OVERLAP), 2.0 m ceiling (TOO_TALL), plus the happy path from 0.90.
2. **No lock-out from hiding the built-ins.**
   - The flag is per target. The Kütüphane tab is hidden only for floor and wall targets, and only while the catalogue query for that target returns at least one product. On error, offline, or zero products it is shown.
   - A current built-in selection is always shown and replaceable.
   - Ceiling, structures and every other `SurfacePicker` user keep the library.
   - The remembered segment (`readSurfaceNav`, `SurfaceCatalog.tsx:43`) never opens a hidden tab.
   - All `SurfacePicker` call sites are listed in the validation doc.
3. **Door chips.**
   - The procedural shape and colour chips are hidden only for a DOOR opening whose product picker has at least one fitting candidate. A door with no fitting product keeps its chips.
   - After "Ürünü kaldır" the opening returns to the procedural door at the same hole size. The chips follow the same rule.
4. **A stale default must never block autosave.**
   - On save, `assertProductRules` (`designs.service.ts:433-466`) returns 422 `SURFACE_PRODUCT_INVALID` for an inactive or wrong-target product.
   - On that 422 for a default ref, the client restores the built-in keys and retries the save once.
   - API spec: both default surface products exist in the seed or test catalogue with `surface.targets` including WALL and FLOOR respectively. The constants equal their derivations, as `default-spot-product.spec.ts` does.
5. **Cost baseline.**
   - New rooms now start with a priced estimate: paint by wall area, floor by m², the door, plus the default spots. The summary keeps its "tahmini" (`IndicativeBadge`) label.
   - The owner confirms this baseline together with the default products (§E).
6. **Size lock details.**
   - `commitSize` refuses a fitted opening before the draft branch (`:758`).
   - Fitting a product clears `sizeDrafts[o.id]`.
   - The server room PATCH can still resize a fitted opening. This is accepted, because the result is only the MISFIT warning.
   - "Ürünü kaldır" restores the procedural door at the current hole size.
7. **Camera.**
   - One mechanism: `bounds` is memoised on a key of the polygon coordinates rounded to 1e-4, plus `ceilingHeight` and the `roomId`. Including the room id keeps reframing on a room or design switch, even when the polygon is the same.
   - There is no ε guard in the effect.
   - Before sign-off, confirm that `poseForFrame`, `top3dDistance` and `targetBox` read only the polygon and `ceilingHeight`.
   - A same polygon with a different ceiling reframes, because the ceiling is in the key.

## G. Owner answers (2026-11-08)

1. Scan rooms also get the new-room defaults, for both surfaces and doors.
   - The new-room-defaults gate therefore accepts the scan sources as well as TEMPLATE/CONFIGURATOR_*. The other conditions are unchanged: `?newRoom=1`, version 1, no items.
   - **Default spots keep their own gate unchanged** (scans excluded).
   - For a scan, the surface default sets only the scene finish. The M9 captured-texture layer stays a separate toggle.
2. Products approved:
   - wall: Kar Beyazı (`renoda-paint:kar-beyazi`);
   - floor: Lamine Görünüm Parke – Açık Meşe Tonu (`polyhaven:laminate-floor-02`);
   - door: `kapi-amerikan6-beyaz-86`.
3. Priced baseline for new rooms approved, keeping the indicative ("tahmini") label.
