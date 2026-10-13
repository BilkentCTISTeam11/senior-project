# 35 — Collision, snapping and overlays use the model's measured size, not the catalog size

Status: open. Source: manual test step 5 (2026-09-29, after task 34). The user saved a design where the seeded bed's
headboard visibly goes ~1 cm into a window's sill ledge, with no collision error.

## Root cause (verified with the saved design `01a0ec52-fcc2-749b-ab2b-7f6ee9538b73`, v10)

- Room 5.4 × 4.2 m; window on wall 2 (inner face z = 4.2, inward normal −z), sill 0.9 m. Bed "Yalın Çift Kişilik Yatak",
  `rotationY` 0, centre z = 3.0095; its headboard is at the model's local +z (height map rows 14–15 = 1.08 m).
- Every check uses the **catalog** size (`products.width/depth/height` = 1.72 × 2.14 × 1.05): back face at
  3.0095 + 2.14/2 = **4.0795**, sill ledge inner edge at 4.2 − 0.12 = **4.08** → 0.5 mm clear → no error (the task-34
  magnet parked it exactly there).
- The model that is **drawn** is 1.74 × **2.16** × 1.08 (`assets_3d.bounds_*`, measured by the worker; models are
  rendered at scale 1, FR-VND-07, centred on X/Z and resting on y = 0 by `normalizeGlb`, `apps/worker/src/glb.ts:263-270`).
  Drawn back face = 3.0095 + 1.08 = **4.0895** → ~1 cm inside the ledge. That is what the user sees.
- It is systemic: the seeded catalog sizes differ from their models by up to tens of cm (e.g. "Ege Modüler Kanepe"
  catalog 2.28 m wide vs model 1.90 m; "Rota Açık Kitaplık" 0.92 m vs 1.15 m — both bookcases share one GLB). All
  collision (walls, items, openings, door swing, walkway), the wall magnet, placement heights and the task-34 height map
  (which is rasterised over the **model** bounds but mapped onto the **catalog** footprint) are off by that difference.

## Decision (user, 2026-09-29)

Use the model's measured bounds for everything geometric; keep the catalog size only for display (product page,
catalog cards, cost summary). Products without a model (or an asset with no bounds) fall back to the catalog size.

## What to build

1. **One source for the geometric size.** Where `ProductDims` is built — web `apps/web/src/editor/editor.store.ts`
   `dimsOf` (~263) and API `apps/api/src/rooms/designs.service.ts` `catalogFor` (~200-240) — take width/depth/height from
   the product's **current asset bounds** (`boundsWidth/Depth/Height`) when present, else the catalog. Expose the bounds
   through the same API responses the editor already uses for the asset (like task 34 did for `heightMap`), and add them
   to `EditorProduct.asset`.
2. **Everything that places or measures items in the editor uses that same size:** `addItem` / `addBundle` /
   `replaceItem` default heights (`ceiling − height`, wall-item 1.4 m clamp), `setItemHeight`, the drag clamping and the
   wall/opening magnet in `PlacedItemMesh.tsx` (`product.depth/2` from the wall, `product.width/2` along it, etc.), the
   selection ring / outline / suspension rod / measurement badge sizes, and `FloorPlanView` footprints. Grep every use of
   `product.width|depth|height` and `p.dims.*` in `apps/web/src/editor` and `packages/scene-engine/src` and make them go
   through one helper (e.g. `geometricSize(product)`), so they can't drift again. Leave price/cost/catalog display alone.
3. **Height map mapping:** with the footprint now equal to the model bounds, the task-34 cells map 1:1; add a unit test
   that proves it (the bed flush with the headboard 0.5 cm into the ledge → BLOCK; 1 cm clear → no BLOCK), using the
   real 2.16 depth.
4. **Saved designs:** existing items keep their stored positions. Some may now be flagged (they were really overlapping
   all along) — that is intended; do not auto-move anything. Report how many of the seed/e2e fixtures change outcome.
5. The worker's existing "scale sanity vs product dimensions" check (if any) stays as it is; mention its tolerance.

## Tests

- Engine/unit: `geometricSize` prefers bounds, falls back to catalog; validation with bounds-sized dims; the bed case
  above (both directions); a bundle member and a wall item (pick a seeded wall product whose model bounds differ from its
  catalog size — query `assets_3d`) place and validate with the model size.
- API: `POST /api/v1/designs/:id/check` on the saved design `01a0ec52-…` returns `OPENING_FRAME_COLLISION` for the bed
  (read-only check — do **not** save or modify that design; it belongs to the manual tester).
- e2e: existing suites stay green or are updated only where a fixture relied on the catalog size (list them).
- `pnpm lint && pnpm typecheck && pnpm test`; `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e
  --project=desktop --project=mobile` (known intermittent under long/parallel runs: `editor.spec.ts`,
  `walkthrough.spec.ts` mobile, `first-increment.spec.ts`, `render.spec.ts` / `replace-item.spec.ts` /
  `room-openings.spec.ts` mobile — rerun single-worker before chasing them).

## Environment

`/Users/ulasctmac/projects/keyif-editor`, web :5174 → API :3001 (do **not** kill/start API processes — if API code or
Prisma output changes need a restart, ask me and I will restart the whole process group), leave the local
`apps/web/vite.config.ts` port change alone, always `E2E_BASE_URL=http://localhost:5174`, don't edit designs/rooms you did
not create.

## Verify

Do **not** commit. Report the helper, every call site you moved to it, fixtures whose outcome changed, and the
before/after of the bed check on the saved design.
