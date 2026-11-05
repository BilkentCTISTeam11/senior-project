# CV3-04c web review (ab461a70, b5ec1709, 5338b5e2)

Independent web/editor and API review, 2026-11-04. Read-only. Reviewed against
[CV3-04-run-parts.md](CV3-04-run-parts.md) rev 2.1 §8 and "As implemented (04c)", with
[CV3-03c-web-review.md](CV3-03c-web-review.md) as context (fade transparent flip, touch gesture, Lights view-only skip).

Checks run here:
- web `vitest run`: 121 files, 1166 passed, 1 skipped. Focused: `runParts.test.ts`, `CostSheet.runs.test.tsx`,
  `ConfiguredItemMesh.test.tsx`, `EditorPage.capability.test.tsx`, `editor.api.save.test.tsx`: 30/30.
- web `tsc --noEmit`: clean. eslint on the changed web files: clean.
- api `vitest run src/rooms`: 7 files, 96 passed. api `tsc --noEmit`: clean. eslint on `rooms.service.ts` and the two
  e2e files: clean.
- Not run: Playwright, API e2e, servers or DB. The 04c Playwright and the e2e results are the author's.

## Verdict

**Approve with minor changes.** No Blocking or Major findings.

What holds:
- The selector feeds all four consumers from one computation: layer, `inRun`, W issues and CostSheet.
- `inRun` matches exactly what the layer draws.
- Fade matches the modules.
- Materials and geometry are disposed.
- The v2 declaration is correct.
- The room cap sits in the one function that every polygon write goes through.

The Minor findings are a desktop picking gap (dishwasher), error text, a test that is weaker than it looks, and
pre-deploy and performance follow-ups.

## Verified (no finding)

### Selector key and memo (`apps/web/src/editor/runs.ts:286-331`, `editor.store.ts:616-648`)

**Caching levels.**
- The fast path is per scene object (`partsByScene`), checked against room, catalogue, dims and memory identity.
- Every subscriber gets the same object for the same scene: the layer, each module's `inRun`, each run group's
  `selected`, and `useCostSummary`. Per store change that costs one `WeakMap` lookup per subscriber.
- On a new scene object, `runPartsKey` is serialised once (members plus their direct slot/SURFACE guests).
- A free item's move leaves the key unchanged, so nothing is recomputed. A unit test asserts this.

**Inputs are stable.**
- `dimsOf` is memoised on `products`.
- `customFurnitureBaseline.templates` is the same object as `s.templates`: both are set only by `load`, and the save
  path rebuilds the baseline with `s.templates`.
- The layer's catalogue and the selector's are therefore the same.

**Each change path recomputes correctly.**

| Change | What changes | Result |
| --- | --- | --- |
| Config edit | A member's `config` | Key changes; recompute |
| Undo / redo | New scene object | Key compared; recompute if run inputs differ |
| Room edit | New room object | Recompute (needed: parts depend on the room) |
| Save | `runMemoryOf(saved)` gives a new memory | One recompute, as on the server |
| Products load | New `dims` | One recompute; `geometryKey` is unchanged, so no GPU rebuild |
| Template refresh | Only on `load` | Recompute on the next load |

**Key coverage.**
- `recessCutoutsByHost` uses only the direct SURFACE relation (`surfaceHostOf`), so a one-level guest key covers the
  cutouts.
- `deriveRuns` carries guests transitively, but those carried poses do not feed the parts.
- `layoutRuns` ignores `dims`. Memory only matters for the interior-face `face-swapped` vote, and it is identical on
  both sides.

**Run content is locked until 05a** (`commit` → `changesRunContent`). A per-frame recompute during a drag can only come
from a recess-guest drag (see Minor 5).

### `inRun` parity

- The engine (`runs/parts.ts:597-625`) adds a member to `inRun` only when all of these hold:
  - the run has a frame (detached runs are skipped);
  - the member is derived, has a pose and a config;
  - `moduleCarcassInput` is non-null (unknown template, missing revision, rejected config or unread line carcass are
    proxies);
  - the standalone and run-recess layouts have no issues;
  - it produced at least one zone cell.
- The web builds the module from the same `moduleCarcassPlan`. A proxy or unknown template never reaches `inRun`
  (plan null → fallback), and the engine never adds them either.
- So there is no double or missing draw.
- Wall members are never `inRun`. A cornice is an addition, not a replacement, so nothing is lost.
- `ConfiguredItemMesh` puts `inRun` in the plan's `geometryKey`, so the module rebuilds when membership flips.

**Dishwasher.**
- The dishwasher's `standalone()` carcass is only plinth plus worktop stub. In a run its carcass slot is therefore
  empty, and only door and handle remain.
- That is visually right: run plinth plus run worktop look like a real integrated dishwasher.
- The only side effect is picking (Minor 1). Shadow loss is negligible: the run worktop casts.

### RunPartsLayer (`apps/web/src/editor/three/RunPartsLayer.tsx`)

**Materials and geometry.**
- Materials are per run and created by `createCabinetMaterial`. Grain textures stay shared, and `material.dispose()`
  does not dispose them.
- Geometry and materials are disposed in effect cleanups on change and on unmount.
- The `Group` is rebuilt in the same render, so a disposed resource is never drawn.

**Fade.**
- It uses the same code as `PlacedItemMesh:1206-1215`: `itemFadeAlpha` with the run's `roomWallIndex`, ≥ 0.5 while a
  member or a guest's root is selected, and the same early return.
- `useFrame` priority 0 runs after `SHELL_FADE_PRIORITY = -0.5`.
- A rebuild while faded is re-applied on the next frame, before it is drawn.
- `applyItemFade` does the transparent flip with `needsUpdate` (the 03c fix applies) and calls
  `requestLampShadowRefresh` when visibility flips. That covers the selection raise, which is a view-only store key.
- Face runs: `roomWallIndex` is null, so alpha is always 1.
- Modules take their wall from `runFade` (no memory) and the layer from the selector (with memory). Memory only
  changes the interior-face vote, and those runs have no room wall, so the two always agree.

**Raycast and shadows.**
- `noRaycast` survives `applyItemFade`: it saves and restores whatever raycast it finds.
- Shadows: the worktop casts; all three parts receive.
- Geometry changes call `requestLampShadowRefresh`, and the store change also redraws the sun.

### Validation and CostSheet

- `validateEditorScene` passes `runPartsFor(...).result` with the same templates, dims and `runPoses` as
  `selectRunParts`.
- After a save, the baseline and the validation are rebuilt together.
- `useCostSummary` takes `runLines` from the same selector, so there is no second engine run (resolves 04b mn-2).
- The run rows are flag-gated and read as `cost.runLines ?? []`.
- Formatting uses `Intl.NumberFormat(i18n.language)`, which gives a decimal comma in tr. The test asserts `2,15 m`.
- tr/en strings are present. "Tezgâh" matches the existing tr glossary. tr has no `_one`/`_other` distinction, which
  is harmless.

### v2 capability

- The editor never rebuilds a `KitchenRun` field by field: `filterSceneItems` spreads `run`. So `worktop`
  round-trips, and declaring v2 is truthful.
- Old v1-only designs are unaffected.
- Designs with `worktop` stop opening read-only, which is intended.
- The share page is read-only, so the declaration is irrelevant there.

### Room cap (`apps/api/src/rooms/rooms.service.ts:590-601`)

**Placement.**
- The check sits in `buildDocument` after rounding and `validatePolygon`, and before `wallIdsFor` and the origin
  shift. That is the right place: the extent does not change under translation, and NaN fails `!(x <= MAX)`.

**Write paths covered.** All of these go through `create` → `buildDocument` or through `update` → `buildDocument`:
- `createRect`, `createPolygon`, `createFromTemplate` (templates ≤ 5.6 m), `createCapture` (RoomPlan);
- every non-name-only PATCH.

**Intentionally not covered.**
- A name-only PATCH: it does not touch geometry.
- `copyDocument` (design copy, copy-invite) copies an already-stored document.
- `retypeCapturedObject` and `ensureWallIds` leave the polygon unchanged.
- There is no P3 room write path in this branch.

**Tests.** The unit and e2e tests assert the code, the detail code, and that nothing was written.

## Minor

1. **Desktop: an in-run dishwasher cannot be picked from above.**
   - Where: `RunPartsLayer.tsx:91` (`noRaycast`), together with `carcass/parts.ts:466` (`standalone`) and the
     dishwasher generator.
   - Scenario: on desktop (no touch hit box, `PlacedItemMesh.tsx:1453`), click the worktop over a dishwasher in a run.
     The ray passes the non-raycastable worktop and finds no carcass top: the dishwasher has none in a run. It
     reaches the floor, so the dishwasher is not selected and hover shows nothing.
   - Every other base module is selected this way (the m11 test uses the sink, `perf-03`). Touch is fine thanks to
     the full-box hit box. Desktop hover and selection-outline bounds also shrink to the door.
   - Fix (choose one):
     - give in-run modules whose carcass slot is empty an invisible raycast box over their envelope (or reuse the
       touch hit box for configured `inRun` modules on desktop);
     - or record it as an accepted look next to m11 in the spec.

2. **`POLYGON_TOO_LARGE` has no localised text.**
   - Where: `RoomConfiguratorPage.tsx:213` (`mapPolygonError`) and `lib/errorText.ts`. The keys
     `apiErrors.POLYGON_INVALID` and `rooms.errors.POLYGON_INVALID` exist in neither tr nor en.
   - Scenario: a polygon wider than 1000 m. The page shows the generic `common.error`, not English (the server's
     message is never shown), and highlights no edge because the detail has no `edgeIndex`. The user gets no hint
     why.
   - This also applies to the existing polygon issues. Practically unreachable from the UI.
   - Fix: add `rooms.errors.POLYGON_INVALID` (tr/en), or a detail-code text such as "Oda en fazla 1000 m olabilir",
     and look up `details[0].code` in `mapPolygonError`. Otherwise record it as accepted.

3. **The live DB was not checked for rooms over 1000 m.**
   - Where: commit message of b5ec1709 ("dev and e2e DBs: max 8 m").
   - Scenario: a legacy live room wider than 1000 m (unlikely) would become impossible to edit, except by renaming:
     every geometry or opening PATCH would return 400.
   - Fix: before deploying, run a read-only extent query on the live DB as part of the manual backup step, for
     example `max(x) - min(x)` over `floorPolygon`. Report the maximum in the validation doc.

4. **The share Playwright case does not test the share data path.**
   - Where: `apps/web/e2e/kitchen-runs.spec.ts:366-375`.
   - Scenario: after `/share/<token>` loads, the test replaces the store with the test kit's scene, catalogue and an
     empty `publicCost` (`loadPerfKitchen(page, true)`).
   - It proves the share route mounts `RunPartsLayer`. It does not prove what actually reaches the store, so a
     regression there would pass:
     - the server's share scene (published members only);
     - `templateCatalogOf(configRevisions, configLines)`;
     - `cost.runLines`.
   - Fix: either seed a published line and assert the meshes and the CostSheet rows from the real share payload, or
     rename the case and note that the share payload is covered by the API share e2e, if it is.

5. **Dragging a recess guest recomputes all run parts on every frame.**
   - Where: `runs.ts:292` (the key includes a guest's `position`) and `RunPartsLayer.tsx:62/98`.
   - Scenario: dragging a sink or hob along a worktop. On every frame:
     - `deriveRuns`, `runParts` and `runCostLinesOf` run for every run;
     - the affected run's geometry is rebuilt and disposed;
     - `requestLampShadowRefresh` fires, which is redundant: `Lights` already redraws every frame while dragging;
     - `summarizeCost` runs again through `useCostSummary`.
   - It is functionally right: the hole follows the guest. But it was not measured on a phone, and the 04 phone gate
     is "typical use".
   - Fix:
     - include a recess-guest drag in the next phone perf pass;
     - skip `requestLampShadowRefresh` while `dragging`;
     - optionally key the guest only when it is a recess guest (`isRecessGuest(itemDims(...))`), so a non-recess
       vase on the worktop does not recompute anything.

6. **The memo test covers part of the key.**
   - Where: `apps/web/src/editor/runParts.test.ts`.
   - Covered: free move, finish, run field, SURFACE guest move, room identity.
   - Not covered:
     - a slot guest;
     - a memory change (save);
     - a dims identity change that keeps `geometryKey`, which should give no GPU rebuild;
     - undo back to an earlier scene object.
   - Fix: add two or three assertions. Cheap, and it protects the M1 contract.

7. **The e2e quota pin changes shared global state.**
   - Where: `apps/api/test/kitchen-runs.e2e.ts:228-235`.
   - Pinning `user_free.placementQuota` makes this case deterministic. But on a DB that another runner uses at the
     same time (the reason for the commit), it changes that runner's quota for the duration, and the `finally`
     restores whatever value it read.
   - That is acceptable as a stopgap. The real fix is isolation: a DB, Redis DB and bucket per worktree, as AGENTS.md
     prescribes (`keyif_catalog_e2e`, Redis DB 6).
   - Fix: record in the validation doc which runner shared `keyif_cv3_e2e`, and give this worktree its own e2e DB.

8. **Nit: a worktop with no joints shows "0 ek".**
   - Where: `CostSheet.tsx:184`.
   - Joints are always listed, but cutouts only when present. "Tezgâh · Meşe laminat · 1,20 m · 0 ek" is noise.
   - Fix: list joints only when there is at least one, as for cutouts.

## Notes (accepted as documented)

- **Share layer vs the server's share run lines.**
  - The share store holds only published modules and their line catalogues. The server's share lines count published
    members at poses derived with the whole catalogue.
  - Layout ignores dims, and members are placed by `runOffset`. So the poses agree, and only an unpublished member's
    cells (plinth and worktop under it) differ: the drawn worktop can be shorter than the listed length.
  - This is the documented 04b share rule and is acceptable. If that member is unpublished, its own module is missing
    from the share as well.
- **Finish labels in the share CostSheet.** They fall back to the raw finish id when the share catalogue lacks the
  line. This only happens with an older API.
- **Run parts with custom furniture off.** They are drawn whenever runs exist, not gated by `customFurnitureEnabled`.
  This matches the modules: runs only exist when the flag was on. Only the CostSheet rows are gated, per spec §8.9.
