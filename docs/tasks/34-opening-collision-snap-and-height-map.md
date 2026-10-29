# 34 — Door/window frame collision: magnet stops at the frame, collision matches what is drawn, and a per-product height map

Status: done (local commit on feature/editor-test, not pushed). Source: manual test step 5 of PR #6 (2026-09-29), two user reports:
1. A tall bookcase pushed toward a window: it barely touches, then the wall magnet (task 21 snap) pulls it flush to
   the wall → now inside the window frame → "This item collides with a door or window frame." The magnet must not pull
   an item into a frame.
2. A bed against the window wall with its **headboard far from the window** and only its low foot end under the window
   is flagged as colliding with the window frame, although nothing touches the frame. It must not be flagged.

## Today (verified)

- Collision (`packages/scene-engine/src/validation.ts` ~356-398, `OPENING_FRAME_COLLISION`, BLOCK, any anchor): the frame
  footprint is `openingFrameFootprint` (`packages/scene-engine/src/geometry.ts:206-236`) = the opening's full width ×
  `OPENING_FRAME_DEPTH = 0.06` m into the room, vertical band `[sillHeight, sillHeight + height]` (door: from 0). The item
  is its **whole footprint rectangle × its whole bounding-box height** `[position.y, position.y + dims.height]`
  (`validation.ts:386-388`).
- Reproduced through `POST /api/v1/designs/:id/check` (4×4 m rect room, window on wall 3: width 1.6, height 1.3,
  sill 0.9, offset 1.0; product "Yalın Çift Kişilik Yatak" 1.72×2.14×1.05 m, rotationY 0, headboard against wall 0 at
  z=0, foot end at z=2.14 so only the foot end is along the window span z∈[1.4, 3.0]):
  - bed's left side flush with the window wall (centre x=0.86): `OPENING_FRAME_COLLISION` BLOCK;
  - the same bed 9 cm into the room (x=0.95): no issues.
  The block comes from the 1.05 m bounding-box height (the headboard) being compared with the 0.9 m sill, although the
  part of the bed in front of the window is the low mattress/foot end.
- Magnet: `snapFootprintToWalls` (`packages/scene-engine/src/snap.ts:22-40`, called from `editor.store.ts` `moveItem`
  ~621) snaps any footprint within `SNAP_THRESHOLD` of a wall to that wall (gap ≈ `SNAP_INSET`), ignoring openings.
- What is drawn vs what is checked: `apps/web/src/editor/three/OpeningMesh.tsx` draws the window frame `D = 0.06` deep,
  but also an **interior sill ledge** `size [w + 0.08, 0.03, 0.14]` at `z = 0.05` (so ~0.12 m into the room) just below
  the sill (`OpeningMesh.tsx:168`). The collision footprint ignores the ledge (0.06 m, opening width only). Doors draw a
  frame of the same depth.
- Data flow for product dimensions: web `editor.store.ts:263` `dimsOf(products)` → `ProductDims`
  (`validation.ts:31-39`: width/depth/height/anchorType/categorySlug); API `apps/api/src/rooms/designs.service.ts`
  `catalogFor` → `validateScene(roomDoc, scene, dims)` (~246-248) — the API check is authoritative on save
  (`PLACEMENT_BLOCKED`).
- Models: the worker normalises GLBs and measures bounds (`apps/worker/src/glb.ts:192` `computeBounds`, stored as
  `Asset3D.boundsWidth/Depth/Height`, `apps/api/prisma/schema.prisma:423`). Seed assets are uploaded by
  `apps/api/prisma/seed.ts` (check whether they go through the worker or bypass it); `apps/worker/src/mobile-backfill.ts`
  is an existing example of a backfill over stored assets.

## What to build

### A. The magnet stops in front of a frame (report 1)
When a snap would place a footprint against a wall **where the item would collide with an opening frame on that wall**
(along-wall overlap with the opening + the item's vertical extent — see C — reaching the frame band), snap it to the
front of the frame instead (the collision depth of that opening from B, plus the normal snap inset), not to the wall.
Items that don't reach the frame (e.g. a low chair under a window sill) still snap flush to the wall. Keep the magnet
feel otherwise unchanged (threshold, Alt disables snapping).

### B. Collision matches what is drawn
Make the collision volume of a window = frame (`OPENING_FRAME_DEPTH`, opening width, `[sill, sill+height]`) **plus** the
interior sill ledge (its drawn depth ~0.12 m, width `w + 0.08`, band `[sill - 0.03, sill]`); door = frame as drawn.
Keep one source of truth for these numbers shared by `OpeningMesh` and the engine (export them from the engine and have
`OpeningMesh` import them) so they can't drift again. Curtains keep their exemption from their own window.

### C. Per-product height map (report 2 — the user chose this option)
1. **Compute** (worker, where bounds are measured): a coarse top-view height map of the normalised model — e.g. an
   `N × N` grid over the model's footprint in its local frame (x across width, z across depth, same frame as
   `ProductDims`), each cell = the max y of any triangle covering that cell (conservative: a triangle marks every cell
   its xz-bounds touch). Pick N (8–16) and say why; store as a compact array (e.g. `number[]`, row-major, metres,
   rounded to mm) plus N on `Asset3D` (new nullable JSON column + Prisma migration). Also a per-cell **min** y is useful
   for wall/ceiling items (a sconce's arm) — include it if cheap, or explain why not.
2. **Backfill**: existing assets (seed and any uploaded) get their map — extend seeding or add a backfill script modelled
   on `mobile-backfill.ts`; say how to run it and run it against the local dev DB/storage (`keyif_editor`, bucket
   `keyif-editor`).
3. **Expose**: API product/catalog responses used by the editor and `catalogFor` in `designs.service.ts` carry the map of
   the product's current asset; web `EditorProduct.asset` gets it; `ProductDims` gets an optional `heightMap`.
4. **Use** in `OPENING_FRAME_COLLISION` (and the snap decision in A): instead of the whole bounding-box height, take the
   max height (and min, for vertical start) over the cells whose world-space footprint overlaps the frame/ledge
   footprint — transform cells with the item's position and `placedItemRotationY`. No map (older asset, processing
   failed) → fall back to the current bounding-box behaviour, so nothing becomes more permissive by accident.
5. Do not change other checks (item overlap, walkway, door swing) in this task; mention if they would benefit.

## Tests

- Engine unit: frame+ledge footprint numbers; the bed case above with a synthetic height map (tall headboard cells at
  z∈[0, 0.1], 0.55 m elsewhere) → no collision flush against the window wall; the same bed rotated so the headboard is
  under the window → collision; no map → current behaviour; snap stops at the frame front for a tall item and flush for a
  low one; rotated items (90°).
- Worker unit: height map of a simple synthetic GLB (a box + a taller block on one side) has the expected cells.
- API: `POST /designs/:id/check` reproduces the two cases above with the real seeded bed after backfill (flush bed →
  no issue; bookcase pushed into the window → BLOCK), plus a save round-trip.
- e2e (desktop): drag a tall bookcase toward a window wall → it snaps to the frame front and shows no error; drag a bed
  along the window wall with the headboard away from the window → no error.
- `pnpm lint && pnpm typecheck && pnpm test`; `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e
  --project=desktop --project=mobile` (known flaky on the unchanged branch: `editor.spec.ts`, `walkthrough.spec.ts`
  mobile, `first-increment.spec.ts`; `render.spec.ts`/`replace-item.spec.ts` mobile only under parallel load).

## Environment

`/Users/ulasctmac/projects/keyif-editor`, web :5174 → API :3001 (do **not** kill/start API processes; a Prisma migration
and new API fields need an API restart — tell me when, I'll restart it), leave the local `apps/web/vite.config.ts` port
change alone, always `E2E_BASE_URL=http://localhost:5174`, don't edit designs/rooms you did not create. The worker is not
running as a service here; run any backfill as a one-off command and say which.

## Verify

Do **not** commit. Report: N and why, storage format, how the backfill ran, before/after of the two reproductions, and
anything that got stricter (e.g. ledge depth) — list any seed layout or e2e fixture that now flags because the ledge is
deeper than the old 6 cm.
