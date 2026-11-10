# MOD-3: Modular sofa configurator (3a) and editor group rules (3b)

ClickUp: `z8tj1hu2e3`. Parent: [MOD-00](MOD-00-modular-configurator.md) rev 2.5 (§4.2, §4.6, §5, D2–D9). Contracts:
[MOD-1a](MOD-1a-contracts.md) rev 2.2 (live, d941b504) and [MOD-1b](MOD-1b-tables-api.md) rev 2.2 (PR #71).
- **Status:** spec rev 2, 2026-11-04, docs only. Rev 1 had an independent architect review (APPROVE WITH CHANGES,
  7 major, 7 minor, 2 nits), all applied (§6). The owner gave the go on 2026-11-04 ("geç").
- **Depends on:** MOD-1b merged. 3b depends on 3a. Entry points (product page, catalogue badge, native button) are
  MOD-4. Seeding Bagley is MOD-5.
- **Reviews:** each part gets its own architect check of the final diff, plus code, web/editor and security reviews.

## 0. Verified state (main d941b504 + MOD-1b, 2026-11-04)
- There is **no ghost placement** in the editor. `usePlaceProduct` → `store.addItem(product)` places directly; CV2-12
  `requestPlacement` is not on main. MOD-3 places groups the same way (§2.4). The composite ghost in MOD-00 §5.3 is
  deferred to CV2-12.
- There is no CV3 configurator UI to reuse. The precedents are the sheet components (`sheets/Sheet.tsx`, three snaps,
  safe areas, 44 px handles; `VariantSheet` in `StyleSheets.tsx:1605`) and the product viewer
  (`components/catalog/ProductViewerCanvas.tsx`: Canvas dpr [1, 1.5], OrbitControls, Bounds, ContactShadows,
  `useGLTF` + clone, context-loss handling, disposal).
- **Editor store** (`editor.store.ts`, zustand):
  - one undo step = one `commit(mutate)`, and a drag = one step via `setDragging`;
  - guards follow the `isCustomFurnitureItem` and `isRunLocked` precedent (`moveItem` :3076, `setRotation` :3320,
    `setItemAnchor` :3206, `replaceItem` :2899, `setVariant` :3395, toolbar :407);
  - the `Sheet` union is at :164-174;
  - the Viewport is mounted in `EditorShell.tsx:135`.
- **Today:** a design with compositions opens read-only (`modular-v1` is not declared).
- **Flag:** the public reads return 404 when `MODULAR_ENABLED` is off, so every entry hides itself without a separate web flag.

## Part 3a: the configurator (no editor change)

### 2.1 Data and state
- **Load:** `GET /modular-systems/by-product/:productId` or `/:slug` → `{system, payload, mapping[]}`.
  - The web builds a `ModularCatalog` with `modularCatalogOf` (one system, the current revision) and a mapping lookup
    `(moduleKey, finishKey) → {product, variant}` with prices.
  - The web interfaces are hand-written, with a key-match test against the generated schema, as in MOD-2.
- **State:** `useModularConfigurator(system, initial?)` is a local zustand store. It holds:
  - `draft: Composition` (no `systemId` yet for a new one, `CompositionDraft`);
  - `selectedModuleItemId | null`;
  - its own `past`/`future` (depth 30).
- **Every edit goes through an engine helper.** The configurator never computes transforms itself:
  - `presetToComposition` for "Hazır düzen";
  - `appendModule` at either end;
  - `removeModule`;
  - `swapFinish` (group, partial coverage → toast "N modülde yok");
  - `setModuleFinish` (selected tile, or null = "Grupla aynı");
  - the result is always `normaliseComposition`.
- **Issues:** `compositionIssues(draftScene, catalog)` runs on a scene that holds only the draft. It covers layout,
  self-overlap, open end and finish mapping. A BLOCK disables "Odaya yerleştir". Room rules run only after placing (3b).
- **Price:** Σ `price + variant.priceDelta` over members, through the same function `summarizeCost` uses for one
  item, plus "toplam N modül". There is no discount (D5); prices are as listed (D10).

### 2.2 Screen (`ModularConfigurator` component; phone first)
- **Layout:**
  - top 55 % (phone portrait) or left 60 % (desktop): `ModularPreviewCanvas`;
  - below or right: preset chips → finish swatches → module strip → total and the primary button.
- **`ModularPreviewCanvas`** (new, lazy). It is built from `ProductViewerCanvas` parts (context loss, disposal, dpr,
  OrbitControls, ContactShadows) with:
  - one `useGLTF` per **unique** URL (`mobileGlbUrl` first, CV2-15), cloned per member and placed with
    `layoutComposition` transforms;
  - `Bounds` fit to `compositionBounds`;
  - dimension lines: overall W × D, and each leg for an L (from the member boxes);
  - a tap on a member selects its tile;
  - a grey box of the nominal footprint while a GLB loads, or when a mapping is missing.
- **Preset chips:** "Düz", "L sol", "L sağ" from `payload.presets` (labels TR/EN). Changing preset replaces the draft
  (after a confirmation when the user has edited).
- **Swatches:** with no tile selected they set the group finish (`swapFinish`; a partial one shows "N modülde yok").
  With a tile selected they set that module's finish, with "Grupla aynı". Swatches are 44 px with the colour and a
  label.
- **Module strip:** 2D top-view tiles in chain order.
  - Each tile has the module label, its colour dot (when overridden) and ×.
  - "+" at each end opens a picker of modules whose connectors fit there. The candidates are computed with
    `appendModule` dry-runs; a candidate that would self-overlap is shown disabled with the reason.
  - Reorder in the middle, mirror and free modules are not offered (MOD-00 §8, Later).
- **Validity:** Turkish messages (the `editor.issues.COMPOSITION_*` texts) under the strip.
- **Primary button:** "Odaya yerleştir". Its behaviour depends on where the configurator is open (§2.4).
- **Accessibility:**
  - chips, swatches and tiles are buttons with names, and the strip is a list;
  - the canvas has a text alternative with the dimensions and module list;
  - price, dimensions and issues are `aria-live="polite"`;
  - the sheet and its confirmations trap focus and return it on close;
  - in the editor, the group toolbar offers Döndür ±15° and arrow-key nudges of 5 cm as non-drag alternatives
    (WCAG 2.5.7).
- **Phone memory** (MOD-00 §5.2): only one WebGL context is alive. Inside the editor the Viewport is unmounted while
  the configurator is open (3b). The configurator canvas disposes on close.

### 2.3 Standalone route (product page and native)
- **Route:** `/configure/:systemSlug` (web) and `/embed/configure/:systemSlug` (WebView, the `ProductPreviewPage`
  pattern: `?lng=`, `?host=`, `ready`/`error` posts).
- **Query:** `?from=<productId>` preselects a preset containing that module; `?compose=` restores a draft.
- **`?compose=` codec** (`packages/scene-schema/src/modular.ts`, new export):
  - `{s, r, f, m: [[moduleKey, finishKey?]]}` in chain order, base64url;
  - ≤ 1.5 kB, with a unit test at 8 modules and 40-char keys (MOD-00 §5.3);
  - **Trust boundary:**
    - the raw parameter is capped at 2,048 chars before decoding;
    - the decoder is `.strict()` zod, with keys checked as `OptionId`;
    - `s` is resolved only through the ACTIVE public read.
  - **One rebuild path:** same-revision and mismatched drafts both go through one engine helper,
    `compositionFromChain(rev, keys, finish)`. Unknown keys are dropped with a notice, and an ambiguous corner
    orientation is rejected with a notice.
- **"Odaya yerleştir" (outside the editor):** navigate to the existing `/rooms?place=` flow, with `?compose=` carried along.
  - `RoomsPage` passes it to `/editor/:id?compose=…`.
  - `useEditorIntents` handles `compose` next to `place` (§3.4).
  - The native app uses `editorUrl()` with a new `compose` parameter (`apps/mobile/src/editor/bridge.ts:87-94`).
- **PerfMeter:** `?perf=1` mounts the meter on the configurator routes too. Today it is only mounted by `EmbedHost`.

### 2.4 Tests (3a)
- **Unit:**
  - store transitions (preset, append both ends, remove the anchor, group/module finish, undo);
  - the "+" candidate filter;
  - price sum;
  - the `?compose=` codec size and round-trip;
  - revision-mismatch rebuild.
- **Component:** `createRoot` + `act`, with the R3F stand-in `src/test-r3f-viewer.tsx`.
- **Playwright** (mobile + desktop, Bagley-like SQL fixture, flag on):
  1. open `/configure/<slug>`;
  2. pick "L sağ";
  3. add an armless chair at the left end;
  4. set the group finish to Linen (partial → notice);
  5. override one module;
  6. check the price and the dimensions;
  7. "Odaya yerleştir" reaches the room chooser with `compose` in the URL.

## Part 3b: editor integration

### 3.1 Capability and loading
- `SUPPORTED_SCENE_CAPABILITIES` += `modular-v1`. Designs with compositions open for editing; the server still checks
  the flag on change.
- **Editor catalogue (design-scoped):** a new read, `GET /designs/:id/modular-catalogue`.
  - **Auth:** the same owner auth as `/check`.
  - **Content:** exactly what `DbModularCatalogProvider` loads for this design's **stored** scene: pinned non-ACTIVE
    systems only up to `published_rev`, plus ACTIVE systems (MOD-1b §6.1/§6.2).
  - **Response:** `{systems: [{id, status, currentRev, revisions: {rev: payload}, mapping}], visibleProductIds}`.
  - **Field rules:**
    - the mapping uses the explicit select and `PUBLIC_PRODUCT_INPUT` filter of `by-product`, never
      `sku`/`stock`/`leadTimeDays`;
    - `Cache-Control: private, no-store`;
    - throttled like the other modular reads;
    - 404 when the flag is off.
  - **Refresh:** ACTIVE systems needed for a **new** group (configurator) come from the public read and are merged in.
    The catalogue is refreshed after each save.
- **Baseline:** the store keeps `modularBaseline = modularBaselineOf(storedScene, catalog, {room, visibleProductIds})`.
  - It is built on `load` and refreshed on `markSaved`, mirroring `customFurnitureBaseline`.
  - `validateEditorScene` passes `modular`, `previousModular` and `visibleProductIds` into `validateScene`. The editor
    and server then compute the same issues.
- **A system that is not ACTIVE:**
  - a new or changed composition is BLOCK (`COMPOSITION_SYSTEM_UNAVAILABLE`) locally, as on the server;
  - Yeniden yapılandır and finish picks are disabled for that group;
  - Dağıt and Kanepeyi sil stay available.
- **Flag off** (`features.modular=false`):
  - the guard still applies;
  - the configurator, Yeniden yapılandır and `?compose` are hidden;
  - Dağıt and Kanepeyi sil stay allowed, and the server saves them without `FEATURE_DISABLED`, because removing
    content is not a change that needs the flag. A test covers this.

### 3.2 One guard: `compositionOf(itemId)`
`compositionOf(itemId) → Composition | null` is a store selector, and every mutator listed in MOD-00 §4.6 consults it.
Each path gets a store test.

| Path (store line) | Behaviour for a member |
|---|---|
| `select` | Selects the group: `selectedCompositionId` is added to the store, and `selectedId` stays on the tapped member. The selection toolbar shows group actions: Yeniden yapılandır, Döndür, Dağıt, Sil. |
| `moveItem`, viewport drag (`PlacedItemMesh` pointer handlers), `rotateItem`/`setRotation` | Routed to `moveComposition` / `rotateComposition` (new engine helpers, §3.3). A drag writes transient group moves with `commit(…, {transient: true})` through `applyCompositionLayout` and commits once on drop (`setDragging`); `cancelDrag` restores the whole group, guests included. |
| `setItemHeight`, `setItemDrop`, `duplicateItem` (incl. Cmd/Ctrl+D) | Refused with "Grubu yapılandır". Duplicating a whole group is deferred. |
| `addBundle`, `placeSurface`, `moveSurfaceGuest` with a member host | Allowed. The guests follow the rules below. |
| `setVariant`, `swapFamilyMember`, `remountForSwap` | The picker is filtered to the module's mapped targets. A pick → `setModuleFinish` for that member (MOD-00 §4.6 rev 2.3). Anything else → `placementNotice` "Grubu yapılandır". |
| `startReplace` / `replaceItem`, `setItemAnchor`, `MountSwitch` | Refused with "Grubu yapılandır". MountSwitch is hidden for members. |
| `requestRemoveItem` / `confirmRemoveItem` / `removeItem` | One confirmation offers **"Modülü çıkar"** (`removeModule`, re-chain; refused when it would leave 0 modules) or **"Kanepeyi sil"** (all members). Surface guests of the removed members go through the existing `removalPlan` under the same confirmation. |
| `settleOnFloor` (already skips members), `load` repair | Members are skipped per item. **On `load` only `y` is re-derived** (`floorElevationAt`); x/z/rotation never change, so an unchanged design stays clean and its layout codes keep the unchanged severity. |
| `setRoom` (`relevelForRoom`) | The group is re-clamped once on its bounding rectangle (`clampComposition`) and each member's `y` is re-derived. If the clamp fails, the transform is kept and the issue is shown. |
| Surface guests on members | Each guest gets its host's rigid transform (rotation about the group centre plus translation), on group move, on rotate and on re-layout. This includes members that shift when `removeModule` re-chains. |
| `commit` | Unchanged. Every group operation is one `commit`, so one undo step. |

**Additional rules:**
- **"Dağıt"** drops the record and `compositionId` from the members in one commit (D6). The members become loose items and count individually towards the quota; an `entitlements` pre-check refuses it with the existing limit notice if that would exceed the limit.
- **Read-only fallbacks:** the group outline is red and only "Dağıt" and "Kanepeyi sil" are offered when either:
  - the composition has a structural issue (`structuralCompositionIssues`); or
  - its pinned revision payload is unavailable (a pairs miss, or a system the design catalogue omits).
- **Selection:** `keptSelection` and `selectionPatch` carry `selectedCompositionId`. It is cleared when the group is
  gone after undo, Dağıt or Kanepeyi sil.
- **Dağıt and quota:** Dağıt is refused, with the existing limit notice, when `countedPlacements(after) > limit`.
  `LIMIT_UNKNOWN` refuses quietly, as `duplicateItem` does.

### 3.3 Engine helpers (pure, `compositions.ts`; unit-tested)
- `moveComposition(comp, rev, {dx, dz})` and `rotateComposition(comp, rev, angle)`: rotate around the bounds centre and
  return the new group transform. Members are recomputed with `layoutComposition`.
- `clampComposition(comp, rev, room)`: `snapFootprintToWalls` / `clampFootprintToPolygon` on the bounding rectangle.
  It returns the corrected transform or a reason.
- `applyCompositionLayout(scene, compId, rev)`: writes the member transforms and a per-member `y` from
  `floorElevationAt` into the scene. This is the only writer of member transforms, and it is used by every path above.

### 3.4 Placing and reopening
- **Inside the editor:**
  - A new sheet, `'modular'`, is added to the `Sheet` union.
  - It is opened from the catalogue (MOD-4) or from "Yeniden yapılandır".
  - While it is open, `EditorShell` unmounts `<Viewport/>`, so only the configurator canvas holds WebGL.
  - **Before unmount:**
    - the camera pose (OrbitControls target and position) is saved to the store and restored on remount;
    - hover state and the toolbar position are cleared;
    - any drag, surface pick, wall pick, structure move or walkthrough is ended first;
    - the R3F unmount disposes the renderer.
  - **Shortcuts while the sheet is open:**
    - editor shortcuts (`editorShortcuts.ts`: undo/redo, Delete, R, Cmd+D) are suspended;
    - Cmd/Ctrl+Z goes to the configurator's own history;
    - Escape closes the sheet, after a discard confirmation when the draft is dirty.
- **"Odaya yerleştir" (new group):** `addComposition(draft, system)`.
  - It mints item ids and pins `systemId`/`systemRev`.
  - It searches for a **free** bounding rectangle with the `findDuplicatePlacement` approach on `compositionBounds`,
    starting from the room centre or in front of the camera. If nothing is free, it shows the notice
    `editor.duplicateNoSpace` and places nothing.
  - It runs `clampComposition`; a reason refuses with a notice.
  - It then runs `applyCompositionLayout`.
  - All of this is one commit.
  - Any local catalogue BLOCK refuses **before** the quota check (the security note in `compositions.ts`), on add and on
    reconfigure.
  - Quota: `placementDecision` counts the group as **1** (D2), using `countedPlacements` on the would-be scene.
  - Caps: at most 4 groups and 8 modules (schema); at the cap, "Odaya yerleştir" is disabled with a reason.
- **`?compose=` in the editor URL** (from 3a or native) goes through `useEditorIntents`.
  - It is decoded (§2.3) and opens the configurator sheet **prefilled**. It is never auto-added, so a crafted link
    cannot spend quota or trigger an autosave.
  - The parameter is stripped with the existing replace.
- **Yeniden yapılandır** opens the sheet with the stored composition. Apply uses `diffForReconfigure`:
  - surviving modules keep their ids and guests;
  - added modules get new ids;
  - removed modules' guests go through the confirmation;
  - the anchor keeps its transform;
  - the whole apply is one commit.
- **Save:** the normal save path. `/check` issues for compositions are shown in the existing issue list. A save 422
  `COMPOSITION_*` shows its Turkish text, and the group is outlined.

### 3.5 Tests (3b)
- **Store:** one test per §3.2 row, plus:
  - Dağıt with the quota;
  - "Modülü çıkar" re-chaining with the anchor;
  - guests following a group move and a reconfigure;
  - `setRoom` re-clamp;
  - undo after each group operation.
- **Engine:**
  - `moveComposition`/`rotateComposition` keep `layoutComposition` consistent (no `LAYOUT_MISMATCH` afterwards);
  - `clampComposition` against a wall and a column;
  - a group on a raised-area edge gets `COMPOSITION_UNEVEN_FLOOR`.
- **API** (`GET /designs/:id/modular-catalogue`):
  - owner-only;
  - matches the provider's load for the stored scene, including HIDDEN systems only up to `published_rev`;
  - field allowlist;
  - flag-off 404.
- **Extra cases:**
  - flag-off Dağıt and Kanepeyi sil save;
  - duplicate refused;
  - shortcuts suspended while configuring;
  - `load` leaves x/z unchanged;
  - `?compose` over the 2 kB cap is rejected;
  - the camera is restored after closing;
  - one undo step after a group drag, guests included;
  - no free space → no placement.
- **Perf gate:** 5 configurator open/close cycles with no rising memory and no context-loss warnings.
- **Playwright** (mobile + desktop, flag on, fixture system ACTIVE):
  1. open a room;
  2. open the configurator from the catalogue stub (MOD-4 adds the real entry);
  3. place an L;
  4. drag the group;
  5. rotate it;
  6. save;
  7. reload;
  8. Yeniden yapılandır adds a module;
  9. remove one module;
  10. Dağıt;
  11. undo.
- **Phone test** (owner, reference iPhone, after 3b): the steps are written into the phone test list.
  - **Perf gate:** an 8-module L reaches 30 fps without memory warnings (`?perf=1`).
  - **Handoff:** the native → editor `compose` handoff.

## 4. Deviations from MOD-00, recorded
1. **No composite ghost in v1 (owner D11, 2026-11-04: accepted).** MOD-00 §5.3 says MOD-3 ships its own minimal
   ghost when CV2-12 is missing. The editor has no ghost for any product today, so groups place directly in a
   searched free spot (§3.4) and can then be dragged. A ghost is added with CV2-12. MOD-00 is revised to rev 2.6 once
   the owner agrees.
2. **New design-scoped read `GET /designs/:id/modular-catalogue`** for editor parity, with exactly the provider's load
   for the stored scene.
3. **New engine helpers** `moveComposition`, `rotateComposition`, `clampComposition`, `applyCompositionLayout` and
   `defaultConnectors` (the last one in MOD-2).

## 4a. Implementation notes from the 3a reviews (2026-11-07)
- **Native app (MOD-4).** The app has no screen that opens `/embed/configure/…`.
  - Its bridge sends any `/rooms…` path to `close`, and the product viewer accepts only `ready`/`error`.
  - MOD-4 must add three things:
    - a configurator WebView screen (`?host=app&lng=`);
    - handling of `{type: 'nav'}` from it;
    - a native `/rooms?place=…&compose=…` target that keeps `compose` and passes it to `editorUrl()`.
  - Until then, "Odaya yerleştir" does nothing inside the app. The web flow works.
- **Chain convention.** A chain is listed left to right, and the rebuild prefers attaching at the parent's RIGHT
  connector. Any other tie is refused as `ambiguous`.
- **Legs.** L legs are reported only for a two-run L. Other shapes show only the overall W × D.
- **Playwright and CI.** Playwright is not run in CI (`ci.yml` runs only the API e2e). The modular specs fail instead
  of skipping when `E2E_REQUIRE_MODULAR=1` is set, and they retry on login rate limits.

## 5. Risks
| Risk | Mitigation |
|---|---|
| Editor store is large (4k lines); guard misses a path | One selector, one test per path, review checklist from §3.2; AI apply (not on main) must call the same guard. |
| Phone memory with two canvases | Viewport unmounted while configuring; one context; dedupe by URL; 1024 derivatives; perf gate. |
| Parity gaps (HIDDEN systems) | Server authoritative; editor shows `/check` issues; no local BLOCK on unchanged groups. |
| Users expect free per-module move | Group by default; explicit Dağıt (D6). |
| `?compose=` from an older revision | Rebuild from keys; unknown keys dropped with a notice. |

## 6. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| 1 guard misses duplicate/drop | §3.2 rows for `duplicateItem`, `setItemDrop`, guests' host paths |
| 2 shortcuts while configuring | §3.4 suspended; own undo; Escape |
| 3 Viewport unmount state | §3.4 camera pose, hover/toolbar reset, ends picks; perf cycles |
| 4 validation parity | §3.1 baseline on load/markSaved, catalog into `validateScene`; non-ACTIVE BLOCK when changed |
| 5 catalogue read vs §6.1 | §3.1 design-scoped `GET /designs/:id/modular-catalogue` |
| 6 load must not move groups | §3.2 load re-derives y only; setRoom re-clamps; read-only fallback widened |
| 7 ghost deviation + overlap | §3.4 free-spot search; §4.1 owner acknowledgement, MOD-00 rev 2.6 |
| 8 guests on rotate | §3.2 rigid transform |
| 9 flag off | §3.1 hidden entries; Dağıt/Sil allowed; server test |
| 10 quota order | §3.4 local BLOCK before quota; Dağıt pre-check |
| 11 `?compose` trust | §2.3 cap, strict, one rebuild helper; §3.4 opens prefilled, never auto-adds |
| 12 selection on undo | §3.2 `selectedCompositionId` in kept selection |
| 13 drag transient | §3.2 transient commits, `cancelDrag` |
| 14 accessibility | §2.2 aria-live, focus trap, rotate/nudge buttons |
| 15 tests | §3.5 additions |
| 16 line numbers | function names only in §3.2 |
