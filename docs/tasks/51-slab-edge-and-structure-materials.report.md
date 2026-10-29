# 51 — Report: floor slab edge and interior wall/column materials

Implemented by Claude (Codex was at its usage limit). Branch `feature/catalog-surfaces`, on
top of 50.

## A. Slab edge (z8tj1hgktx)

- `extrudeRoom` splits the slab pieces by colour:
  - `FloorBand` has `mesh` (top and bottom, in the floor's colour) and a new `side` (the outer
    edge and both end faces).
  - `CornerMesh.floor` is now top and bottom only, with `floorPrevSide`/`floorNextSide` for its
    two outer edges.
- **Corner rule:** each half of a corner's slab edge continues one wall's outer plane and takes
  that wall's colour. This is the rule the corner wall wedges (`prev`/`next`) already follow, so
  the slab and the wall above it always agree.
- **Colour:** the slab sides use the same colour as the wall's body (outer face, top, ends,
  reveals, corner half), from the new `wallBodyColorOf`.
  - Deviation from the brief: the brief said vendor surface products with real-scale repeat.
    But the wall's own outer face is a solid colour, and that is what the slab edge sits under.
    Texturing only the slab strip would make the two differ. So the slab follows the outer face.
  - A vendor **paint** now gives its own colour to the body and the slab edge. Before this, the
    outer face showed the fallback library colour even with a paint product.
  - A textured product (wallpaper, tile) keeps its fallback library colour outside, as before.
- A wall colour change updates the slab live, and undo/redo works: the slab is drawn from the
  scene each render.
- The slab's top keeps the floor colour and its bottom is unchanged. The ceiling counterpart is
  not done.
- **Cost:** slab edges are not counted as surface area (no change to `cost.ts` for this part).
  To revisit if vendors price edge trim.

## B. Interior wall and column material (z8tj1hgku6)

- **Schema (deviation from the brief, noted):** the material goes in the **scene**, not on the
  room's structure: `SceneDocument.structureFinishes?: { structureId, material: MaterialRef }[]`,
  optional, additive only.
  - Outer-wall materials already live in the scene (`walls[]`), and a room can have several
    designs, each with its own colours.
  - Undo/redo and the save-time cost and validation then work exactly as for walls.
  - Absent means `defaultWall`, so older scenes are unchanged.
- **Picker:** in each saved card of "Kolon & duvar" ("Renk / malzeme"), the same
  `SurfacePicker` + `WallMaterialPicker` the wall panel uses, handed in by StyleSheets to avoid
  an import cycle. "Varsayılana dön" clears it. An interior wall gets one material for both
  faces, a column one for all its faces.
- **Render:** a structure's sides and top use its own material (with product textures and
  variant), else the default wall.
- **Cost:**
  - `surfaceReferences` now includes structure finishes (target WALL, with `structureId`) and
    skips structures the room no longer has.
  - `structureArea` counts both faces of an interior wall less its doors/windows (from 50-E),
    the perimeter × height of a rectangular column, and π·d·h for a round one. An interior
    wall's narrow ends are left out.
  - A structure painted like some walls joins their line, which gets a `structureIds`. The cost
    panel shows "Duvar 1 · 1 kolon/iç duvar".
- **API:** save-time validation covers these refs through `surfaceReferences`
  (`SURFACE_PRODUCT_INVALID` for a product that cannot go on a wall). The changed-ref diff now
  also matches by `structureId`.

## Also fixed

- `apps/api/test/catalog-surfaces.e2e.ts` failed in `beforeAll` since the 49 merge: main's admin
  vendor list is paged, and the test still called `.find` on the old array. It now approves the
  vendor by its own id (`/vendor/me`), as `admin-vendors.e2e.ts` does. 9/9 pass.

## Tests and checks

- `pnpm lint && pnpm typecheck && pnpm test`: pass.
  - Vitest: engine 263, web 251, schema 19, API 18, jobs 13, worker 8.
  - Mobile Jest: 469/469.
- New or updated unit tests:
  - `extrude.test.ts`: the slab split and corner sides, area and winding.
  - `surfaces.test.ts`: structure areas, cost line with `structureIds`, orphaned finish ignored.
  - `surfaceProducts.test.ts`: `wallBodyColorOf`.
  - `editor.store.test.ts`: `setStructureMaterial` with undo and reset.
- API e2e: `structure-openings.e2e.ts` now also prices a vendor paint on an interior wall (area
  2·(3·2.6 − 0.8·2)) and rejects a floor-only product there.
  - Full API e2e suite: 193/198. The 5 failures are in `assets.e2e.ts` and one
    `admin-moderation` case. They wait 30 s on the 3D asset **worker**, which is not running
    in this environment. This branch does not touch them.
- Browser: new `structure-materials.spec.ts` (paint an interior wall from its card, Kaydet,
  check the cost area, reload, reset).

Browser run (`--workers=1`, mobile + desktop, own API :3011 / Vite :5183): `structure-materials`,
`surface-products`, `opening-products` and `vendor-surface-product` all passed, **10/10**.

## Manual test steps

1. Paint wall 1 with a vendor paint. In the dollhouse/orbit view, look at the slab's outer edge
   and the corner pieces at that wall's ends: they show the same colour as the wall's outer face.
   Undo restores both.
2. In Kolon & duvar, open a saved interior wall's "Renk / malzeme" and pick a library paint, then
   a catalog paint. Both faces change. The cost summary lists it under the wall line or its own
   line. Reload: it stays. "Varsayılana dön" returns it to the room's default wall.
3. Same for a column (all faces).

## Not done / open

- The ceiling-slab counterpart, the automatic skirting board on interior walls, and dragging
  interior walls (separate tickets).
- Slab edges are not priced.
