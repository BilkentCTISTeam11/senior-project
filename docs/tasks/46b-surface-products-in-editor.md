# 46b — The editor applies vendors' surface materials to floor, walls and ceiling

Status: done (feature/catalog-surfaces, committed together with this file). ClickUp: "Katalog + editör: yüzey malzemeleri (parke, boya, fayans, duvar kağıdı) ve kapı/pencere
ürün olarak" (`z8tj1hg5rz`). Branch `feature/catalog-surfaces`.

This is part 2 of 3. Part 1 (46a) delivered the data model, API, cost engine and seed. Read
`docs/tasks/46a-surface-and-opening-products-data.md` and its report, especially "Final API shapes" and "Review fixes".
Part 3 (46c) is "Replace with product" for doors and windows. Do not build it here.

## Acceptance criterion from ClickUp

A vendor's approved parquet product can be applied to the floor in the editor. It looks right at real scale, and it is
added to the design cost at its m² price. Old designs open exactly as before.

## Today

- Floors, walls and ceilings pick only a library key: `setFloor` / `setWall` / `setCeiling` (`editor.store.ts:761-774`),
  through the panels in `sheets/StyleSheets.tsx` (`FloorTab` :151, `WallTab` :200, `CeilingTab` :329).
- Textures are painted procedurally per key (`three/surfaceTextures.ts` `surfaceMaps`, `repeat = 1 / tile`, with UVs
  in metres).
- `materialByKey` (`materials.ts:556`) silently falls back to oak for unknown keys.
- The web `CostSheet` calls `summarizeCost` without a room, so surface lines are missing client-side.

## Decisions (final)

### Store and scene

- **Actions take a material ref.** `setFloor`, `setWall` and `setCeiling` accept a `MaterialRef`
  (`{ key, productId?, variantId? }`) as well as a plain key. Keep the old signature working for existing callers;
  overloads or a union both work.
- **Library pick.** Choosing a library swatch stores `{ key }` and clears any product.
- **Product pick.** Choosing a product stores `{ key: <fallback library key>, productId, variantId? }`. The fallback
  key is the target's current library key, so older clients that ignore `productId` keep a sensible look.
- **One undo entry.** Each pick is a single undo entry, as today.
- **Product data.** The editor keeps surface products in the same product map it uses for placed items
  (`EditorProduct`). Extend `EditorProduct` in `editor.api.ts` with `kind`, `surface` and `opening`, matching the 46a
  read shapes.
- **Loading.** When a design loads, fetch every referenced surface product through the existing `/products/batch` path,
  together with item products.

### Panel: "Katalog" next to the library

- **Two segments.** In `FloorTab`, `WallTab` (single wall and all walls, as today) and `CeilingTab`, add a segmented
  control: **Kütüphane** (today's swatches) | **Katalog**.
- **What Katalog shows.** `GET /products?kind=SURFACE&surfaceTarget=<FLOOR|WALL|CEILING>`, paged like `CatalogSheet`
  with "Daha fazla göster". Each card shows:
  - the colour-map thumbnail, or the paint colour for LITRE products;
  - the name and vendor;
  - the price with its unit (`₺/m²` or `₺/L`);
  - the variant chips, if any.
- **Active state.** The active product shows as selected. "Kütüphaneye dön" switches the surface back to the fallback
  key.
- **Search.** A small search box filters the list with the existing catalog `q` parameter.
- **Accessibility.** Cards are buttons with `aria-pressed`. The segmented control is a proper tablist.

### Rendering

**New module `three/productSurfaceTextures.ts`.** It loads image textures for a surface product and caches them by URL:

- `TextureLoader` for the colour, normal and roughness maps;
- `SRGBColorSpace` for the colour map only;
- `RepeatWrapping` and anisotropy 8;
- repeat = `1 / repeatWidth` along U and `1 / repeatHeight` along V, because UVs are already in metres;
- dispose on cache eviction.

**`SurfaceMaterial` in `RoomShell.tsx`.** It gains an optional product input:

- **M2 product:** use its maps (`normalMap` / `roughnessMap` when present, otherwise today's bump / roughness defaults).
- **LITRE (paint) product:** a flat `color = paintHex`, with the library paint's roughness.
- **While loading or on error:** render the fallback library key, so there is never a black or missing surface.
- **Variants:** a `COLOUR` variant tints the colour map (`material.color`). A `MATERIAL` variant whose `value` is a
  texture URL replaces the colour map. Anything else is ignored.
- **Affected surfaces:** the floor, each wall (per-wall override over `defaultWall`, the same resolution as the engine),
  the ceiling, and dropped-ceiling / raised-floor tops wherever they use the floor/ceiling material today.
- **Out of scope:** baseboards stay library-only.

**Missing product.** A product that is missing or unavailable renders its fallback key. The panel shows a small
"Ürün artık satışta değil" note on that surface. The 46a server change saves it fine and lists it in cost `unpriced`.

### Cost

- **`CostSheet` and `useCostSummary`:** pass the room document to `summarizeCost` and render `surfaceLines` in their own
  group, "Zemin, duvar ve tavan". Each line shows:
  - the target, for example "Duvar 1, 3, 4";
  - the product and variant;
  - the area or quantity with its unit, for example `12,40 m²` or `3,6 L`;
  - the unit price and the total.
- **Vendor subtotals and the grand total** include these lines, as the engine already does.
- **Formatting:** Turkish locale, using the same helpers as the existing lines.
- **Read-only share page:** check that it still renders. That page lives on another branch, so just keep `CostSheet`'s
  props backward compatible.

### i18n

Every new string goes in tr and en, in the same key order.

## Tests

**Unit**

- Store: a product pick and a library pick each give one undo entry. A product pick keeps the fallback key. Library
  after product clears the `productId`. A per-wall pick does not touch other walls.
- The repeat computation from `repeatWidth` / `repeatHeight`.
- The resolution helper for which product or key each surface renders, including a missing product → fallback.
- The `CostSheet` surface group renders the lines, units and totals (jsdom).

**Playwright** (`apps/web/e2e/surface-products.spec.ts`, both projects)

1. Open a design.
2. Floor → Katalog: the seeded parquet (`surface-demo-oak-parquet`) is listed with ₺/m². Pick it.
3. The cost sheet shows a floor line whose area equals the room's floor area (320 × 360 cm → 11,52 m²) and whose total
   is area × price.
4. Save and reload: still applied. `GET /designs/:id` has `floor.productId` and a matching `cost.surfaceLines` entry.
5. Wall → single wall → Katalog → a paint product: one wall line in litres.
6. "Kütüphaneye dön" on the floor removes the floor line.
7. An old design without refs opens with an unchanged cost.

Existing specs (`ceiling`, `baseboard`, `wall-selection`, `editor`) stay green, or fail only where they also fail on
the baseline. See Environment.

## Out of scope

- Door/window products (46c).
- Baseboard products.
- Mobile.
- Admin moderation.
- Waste factor.
- Texture rotation and offset controls.

## Environment

- Worktree `/Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces`, DB `keyif_surfaces`, Valkey 1. Do not
  touch other worktrees or databases.
- **Playwright** needs 3000/5173. Right now they run the *sharing* worktree's stack.
  - Check with `lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN` and never stop a listener you did not start.
  - If the ports are busy, skip Playwright and say so; I will run it.
- **Known baseline failures** in this environment (they fail without any change): `editor.spec.ts:60`, the
  `walkthrough.spec.ts:80` and `:131` tests, and occasional timeouts under parallel load. Run with `--workers=1`.
- **API on :3001** for smoke tests, using the fixed command `API_PORT=3001 pnpm --filter @keyif/api dev > /tmp/46a-api.log 2>&1`.
- **Fixed e2e command:** `pnpm --filter @keyif/api test:e2e > /tmp/46a-e2e.log 2>&1`. Start the worker first with
  `pnpm --filter @keyif/worker dev > /tmp/46a-worker.log 2>&1`.
- **Minimal diffs** in pre-existing files: no formatting-only hunks. Put new UI in new files, for example
  `sheets/SurfaceCatalog.tsx`.

## Verify — report each with its output

1. **Build:** `pnpm --filter './packages/*' build && pnpm --filter @keyif/web build`.
2. **Static + unit:** `pnpm lint && pnpm typecheck && pnpm test`.
3. **API e2e** stays green (fixed command).
4. **Playwright:** the new spec plus `ceiling`, `baseboard` and `wall-selection`, both projects, `--workers=1`, if the
   ports are free. Otherwise say it was skipped.
5. **Smoke test:** on :3001, `curl` a design save with `floor.productId` and show its cost line. Then show the store
   resolves the same product in a unit test.
6. **Manual test steps** for me: a numbered list covering:
   - the floor, a single wall, all walls and the ceiling with M2 and paint products;
   - a variant;
   - the real-scale look (a 1 m repeat on a 4 m wall → 4 repeats);
   - "Kütüphaneye dön";
   - undo/redo;
   - save/reload;
   - a deactivated product's fallback and its note;
   - cost lines;
   - phone width.

Do **not** commit. Write the report to `docs/tasks/46b-surface-products-in-editor.report.md`.
