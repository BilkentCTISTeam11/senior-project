# CV2-19 C: validation (catalogue defaults for new rooms, built-ins hidden per target)

Branch `fix/cv2-19-editor-defaults`. Spec: `CV2-19-editor-defaults.md` section C, with F (rev 2) and G (owner answers) overriding it.

## Constants (`packages/scene-engine/src/newRoomDefaults.ts`, mirrored from `@keyif/catalog-manifest/new-room-defaults`)

| Constant | Value | Derivation |
|---|---|---|
| `DEFAULT_WALL_SURFACE_PRODUCT_ID` | `c51ed28f-2b14-50e0-998b-78704c18e4e9` | `uuid5("surface:renoda-paint:kar-beyazi:product")` (w1a, targets WALL+CEILING, 250 TRY/L) |
| `DEFAULT_FLOOR_SURFACE_PRODUCT_ID` | `cf98bd48-181e-5328-85e8-e6d207f7cbc8` | `uuid5("surface:polyhaven:laminate-floor-02:product")` (w1b, targets FLOOR, 1150 TRY/m2) |
| `DEFAULT_DOOR_PRODUCT_ID` | `96f4bae6-0b43-584c-a91e-ff899b3ddc14` | `uuid5(planIdentity(record).productKey)`, key `renoda-fixture:family:<sha256("kapi-amerikan6-beyaz-86")[:32]>` (g1a, 5500 TRY) |

The MaterialRef `key` stored next to the product id is the scene built-in (`wall/paint-white`, `floor/oak-light`), exactly what a picker pick keeps (`productSurfaceRef`) and what the autosave fallback restores. The catalogue `productKey` (`renoda-paint:kar-beyazi`, `polyhaven:laminate-floor-02`) is stored beside it (`DEFAULT_WALL_SURFACE`, `DEFAULT_FLOOR_SURFACE`).

## Flow

1. `?newRoom=1` read once; two gates evaluated once: `defaultSpotsEligible` (unchanged, scans excluded) and `newRoomDefaultsEligible` (version 1, no items, sources TEMPLATE, CONFIGURATOR_RECT, CONFIGURATOR_POLYGON, CAPTURE).
2. One `fetchProductsBatch` for wall, floor, door (and the spot when its gate passes). An unavailable/inactive/wrong-target product is skipped.
3. `applyNewRoomDefaults`: wall + floor + spots in one commit (one undo step).
4. The `place` product (if any) as before.
5. `flushDesignSave` (autosave would wait 2 min) until the save settled; no door starts when it did not.
6. Each DOOR opening (outer and interior) without a product, sequentially through `useApplyOpeningProduct` (POST `/designs/:id/opening-product`, `baseVersion`/`baseUpdatedAt`). Skipped when `effectiveFit` refuses (it includes `validateOpeningResize`); logged in dev. A 409 stops the rest, no retry.
7. Autosave: 422 `SURFACE_PRODUCT_INVALID` restores the built-in keys of default refs (`restoreBuiltinSurfaces`, outside history) and retries once.

## Built-ins hidden

- `SHOW_BUILTIN_FINISHES = false` in `apps/web/src/editor/builtinFinishes.ts` (master switch). The mobile app opens the same web build in its WebView (`WEB_URL` + `editorUrl` in `apps/mobile/src/editor/bridge.ts`), so no separate switch.
- `SurfacePicker` call sites (all in `apps/web/src/editor/sheets/StyleSheets.tsx`):

| Line | Target | memoryKey | Library tab |
|---|---|---|---|
| 192 (FloorTab) | FLOOR | FLOOR | hidden while the catalogue returns >= 1 product |
| 432 (WallSurfacePicker) | WALL | WALL | hidden while the catalogue returns >= 1 product |
| 449 (CeilingPicker) | CEILING | CEILING | kept |
| 1636 (structure finishes) | WALL | STRUCTURE | kept (no `hideLibrary`) |

  On error, offline, zero products (or while unanswered and not fetching) the tab is shown. A built-in current selection shows "Mevcut: <name>" and can be replaced; the remembered segment never opens a hidden tab.
- Door chips (`OpeningLook` in `StyleSheets.tsx`): hidden only for a DOOR with >= 1 catalogue product that is not refused by `effectiveFit`; windows, drafts and doors without a fitting product keep them.

## Commands and counts

| Command | Result |
|---|---|
| `pnpm lint` (eslint --max-warnings 0) | clean |
| `cd apps/web && npx tsc --noEmit -p tsconfig.app.json && npx vitest run` | typecheck ok; 205 files, 2394 passed, 1 skipped |
| `cd packages/scene-engine && npx tsc --noEmit && npx vitest run` | ok; 93 files, 1716 passed (new: `newRoomDefaults.test.ts`, 5) |
| `cd packages/catalog-manifest && npx tsc --noEmit && npx vitest run` | ok; 28 files, 843 passed, 4 skipped |
| `cd apps/api && npx vitest run src/catalog/new-room-defaults.spec.ts src/catalog/default-spot-product.spec.ts` | 9 passed (new spec: 5) |

New web tests: `editor.newRoomDefaults.test.ts` (6), `usePlaceProduct.test.tsx` (+7 flow tests), `sheets/SurfaceCatalog.builtin.test.tsx` (7), `sheets/StyleSheets.doorChips.test.tsx` (4), `EditorPage.capability.test.tsx` (+3 for the 422 fallback).

Not run: the rest of `apps/api` specs (they need the generated Prisma client / a database; none was touched). No API response or OpenAPI changed, so the client was not regenerated.

## Open points

- The ceiling default and windows are unchanged (G2a).
- A design saved at version 1 with the surfaces applied but the flush failing keeps the defaults dirty in the editor; the doors are then not attempted.

## Review round (FIX FIRST) changes

- Default doors apply outside undo history (`history: false` -> `setOpeningProductQuiet`, also patched into every undo/redo entry); one Undo reverts wall, floor and spots only.
- `useApplyOpeningProduct` writes nothing to the store when the design or room changed during the call (cache only).
- `autosaveHold` store flag held during the door sequence (released in finally); a busy/failed `flushDesignSave` is retried up to 3 times with 150/450/1350 ms pauses, then the doors stay procedural.
- Scans: the mobile capture-review screen opens the editor with `?newRoom=1` on the first open (web has no scan creation path). For CAPTURE rooms the 76/86/96 members are fetched and the closest outer width within 5 cm with EXACT/FIT is used, else the door is skipped (`chooseDefaultDoor`). Templates and configurator rooms keep the 86 with resize. Constants `DEFAULT_DOOR_76_PRODUCT_ID` = `81009dab-c850-51aa-b4e6-6437aa0ca740`, `DEFAULT_DOOR_96_PRODUCT_ID` = `5aad5b21-5fb1-597c-bc7b-52adafacd20a`.
- 422 fallback is cause-specific: `ApiError.field` is now read from the response; only the named target (FLOOR or WALL) is reverted, once each.
- Locked size fields show the hole size; a product differing by more than 1 mm adds "(ürün: W×H cm)" with the misfit hint.
- API spec checks the three leaf doors with the importer's `seedIds` and the committed opening-delta price overlay (5250 / 5500 / 5900).
- `applyNewRoomDefaults` replaces only untouched built-ins (no per-wall overrides, built-in keys).
- Camera (owner): the lighting sheet (`lightingMode`) is no longer a reframe trigger in `CameraRig`, and the phone snap reframe is disabled while lighting is open unless the camera was untouched by it. Trade-off: the sun-handle framing is no longer applied on open, so a handle outside the current view is reached by orbiting; the zoom-out limit (`maxDistance`) is unchanged.
- Counts: web 206 files / 2411 passed; scene-engine 1716; catalog-manifest 843; API new-room-defaults + default-spot specs 12; mobile captureFlow 123; root lint clean.
