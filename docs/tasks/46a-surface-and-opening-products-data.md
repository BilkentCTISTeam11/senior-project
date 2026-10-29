# 46a — Vendors can list surface materials and door/window products (data, API, engine, vendor form)

Status: done (feature/catalog-surfaces, committed together with this file; browser e2e runs with 46b). ClickUp: "Katalog + editör: yüzey malzemeleri (parke, boya, fayans, duvar kağıdı) ve kapı/pencere
ürün olarak" (`z8tj1hg5rz`). Branch `feature/catalog-surfaces` (from `origin/feature/editor` @ `b9694b0`).

This is part 1 of 3:

- **46a (this):** the data model, schema fields, API, cost engine, vendor form and seed.
- **46b:** the editor applies surface products to the floor, walls and ceiling.
- **46c:** the editor's "Replace with product" for doors and windows.

Do not build editor UI here.

## Why

The project owner's rule: **every product a vendor lists must be usable in the editor.** Two gaps today:

- **Surface materials.** Vendors sell parquet, laminate, tile, wallpaper, paint and carpet. But floors, walls and ceilings
  only take a fixed library key (`MaterialRef { key }`, `packages/scene-schema/src/index.ts:203`).
- **Doors and windows.** These exist only as `OpeningFinish` style/colour. Commit `42d1004` seeded doors and wallpaper
  as ordinary WALL-anchored GLB products. Those are placed *on* a wall. They are not a material, and they do not replace
  an opening.

## Branch caveat — read first

This branch is 146 commits behind `main`. PR #18 (`feature/editor` → `main`) was closed unmerged today. `main` has:

- `CategoryPlacementRule`;
- `Category.nameEn` / `CATEGORY_NAME_EN`;
- the admin product moderation pages.

**None of those exist here.** When `main` is merged in later, `schema.prisma`, `seed.ts`, `products.service.ts`,
`vendor-products.controller.ts`, `VendorProductEditPage.tsx`, `products.api.ts` and the i18n files will conflict.
Therefore:

- **Do not recreate** `CategoryPlacementRule`, `nameEn` or admin moderation here. They are out of scope for 46a and will
  be wired after the merge.
- Keep every change **additive**: new columns, new tables, new optional zod fields. No renames, no removals, no
  reordering of existing enum values.
- Keep edits to the conflict-prone files small and self-contained. Prefer new files (for example
  `catalog/surface-spec.*`, `seed/surfaces.ts`) and call them from the existing ones.

## Decisions (final unless you find a blocker; if so, stop and report)

### Product kind

- New enum `ProductKind { OBJECT, SURFACE }`.
- New column `Product.kind ProductKind @default(OBJECT)`, so every existing product stays an OBJECT.
- A SURFACE product has no 3D model. Its `width/depth/height` are informational: store the tile/plank size, with height
  as its thickness.
- `anchorType` is irrelevant for SURFACE products. Leave the default.
- Do **not** reuse `AnchorType.SURFACE`. It means "on top of furniture" and is unrelated.

### Surface spec

New table `ProductSurfaceSpec`, 1:1 with Product, cascade delete:

| field | type | notes |
| --- | --- | --- |
| `productId` | `String @id` | |
| `targets` | `SurfaceTarget[]` | new enum `SurfaceTarget { FLOOR, WALL, CEILING }`, at least one |
| `priceUnit` | `SurfacePriceUnit` | new enum `{ M2, LITRE }`; `Product.price` is the price per that unit |
| `repeatWidth` / `repeatHeight` | `Float` | the real-world size of one texture repeat, in metres, 0.05–5 |
| `colorMapUrl` / `normalMapUrl` / `roughnessMapUrl` | `String?` | texture images (see the upload endpoint below) |
| `paintHex` | `String?` | `#RRGGBB`; required when `priceUnit = LITRE` |
| `paintCode` | `String?` | the brand's colour code, free text ≤ 40 chars |
| `coverageM2PerLitre` | `Float?` | required for LITRE, 1–30; the default the form suggests is 10 |
| `coats` | `Int @default(2)` | 1–3, LITRE only |

**Validation rules (service, not only the DTO):**

- A `SURFACE` product must have a spec.
- An M2 product needs a `colorMapUrl` before it can be **activated** (`activate`, `vendor-products.controller.ts:222`).
  Drafts may lack it.
- A LITRE product needs `paintHex` + `coverageM2PerLitre`. It has no textures.
- Error code: `SURFACE_SPEC_INVALID`, with a `field`.

### Door/window spec

New table `ProductOpeningSpec`, 1:1 with Product:

| field | type | notes |
| --- | --- | --- |
| `productId` | `String @id` | |
| `openingType` | `OpeningProductType` | new enum `{ DOOR, WINDOW }` |
| `operation` | `OpeningOperation` | new enum `{ SINGLE_LEAF, DOUBLE_LEAF, SLIDING, FIXED, TILT_TURN }` |

- The product stays `kind = OBJECT` with a GLB, `anchorType = WALL`.
- `width`/`height` are the **frame-inclusive** size, which the matcher in 46c uses.
- `depth` is the frame depth.

### Scene schema (additive, no `SCHEMA_VERSION` bump)

- `MaterialRefSchema` gains `productId?: string` (uuid) and `variantId?: string` (uuid). `key` stays **required**; the
  editor (46b) keeps a library fallback key in it. Old documents parse unchanged.
- `OpeningFinishSchema` gains `productId?: string` and `variantId?: string`. The room document's `RoomOpeningSchema` is
  **not** changed: the product choice is a design decision, and the room is shared by many designs.
- Add tests in `scene.test.ts`:
  - an old document round-trips unchanged;
  - a document with the new fields round-trips;
  - an invalid uuid is rejected.

### Engine: areas and surface cost (`packages/scene-engine`)

New file `surfaces.ts`:

- `floorArea(room)` = `polygonArea` minus structure footprints. Structures are task 40's columns and interior walls; use
  `structureFootprint`.
- `ceilingArea(room)` = the same as `floorArea`.
- `wallArea(room, wallIndex)` = wall length × ceiling height, minus the openings on that wall (width × height, clamped
  to the wall).
- `wallsArea(room, wallIndexes?)`.

Extend `summarizeCost`:

- Keep the existing signature working: the new parameter is optional and existing callers compile unchanged.
- New optional input: a `room` (to compute areas) and surface products in the same `products` map. Add an optional
  `surface?: { priceUnit, coverageM2PerLitre?, coats? }` to `PricedProduct`.
- New output, `surfaceLines: SurfaceCostLine[]`, with fields
  `{ target: 'FLOOR'|'WALL'|'CEILING', wallIndexes: number[], productId, name, variantName, area, quantity, unit, unitPrice, total, vendorId }`.
- One line per distinct `(productId, variantId, target)`. Walls sharing a product merge into one line.
- How each surface resolves:
  - **Walls:** `walls[i].material` overrides `defaultWall`. A wall that has no own entry uses `defaultWall`.
  - **Floor:** `floor`.
  - **Ceiling:** `ceiling`, if present.
- Quantity:
  - **M2:** `quantity = ceil(area × 100) / 100`, i.e. m² rounded up to 0.01.
  - **LITRE:** `quantity = ceil(area × coats / coverage × 10) / 10`, i.e. litres rounded up to 0.1.
  - `total = round2(quantity × unitPrice)`, with the variant `priceDelta` added to the unit price.
- Surface lines add to their vendor's subtotal and to `total`. `itemCount` stays the count of placed items.
- A surface product missing from the map goes into `unpriced`, keyed `surface:<target>[:wallIndex]`.

Tests (`surfaces.test.ts`, `validation.test.ts` cost cases):

- areas, with and without openings and structures;
- each rounding rule;
- one product on 3 walls gives one line;
- a wall override plus `defaultWall`;
- a missing product goes to `unpriced`;
- every existing cost test still passes unchanged.

### API

**Vendor product create/update** (`catalog/dto/vendor-product.dto.ts`, `vendor-products.controller.ts`):

- Optional `kind`, `surface` (nested DTO of the spec fields, without the map URLs) and `opening` (nested DTO).
- Width/depth/height stay required, using the same ranges as today.

**Texture upload.** New endpoint
`POST /vendor/products/:id/surface-textures/:slot`, where `slot ∈ color | normal | roughness`:

- same multipart and ownership checks as `:id/images` (`vendor-products.controller.ts:262`);
- the product must be SURFACE with priceUnit M2;
- **color** is re-encoded to JPEG, **normal/roughness** to PNG, all max 2048 px, square-ish not required;
- stored under `products/<id>/surface/`;
- the URL is written to the spec;
- returns the updated spec.

Also add `DELETE` for the same path, which clears the slot.

**Read paths:**

- `/products/batch` (`ProductsService.editorBatch`), the product detail and the vendor product GET return `kind`,
  `surface` (including the map URLs) and `opening`. Products without them return `null`.
- Catalog search (`dto/product-query.dto.ts`) gets optional `kind` and `surfaceTarget` filters. 46b needs "SURFACE
  products for FLOOR".

**Server cost.** `designs.service.ts:206` loads products only for `scene.items`. It must also load the products
referenced by:

- `floor.productId`
- `defaultWall.productId`
- `walls[].material.productId`
- `ceiling.productId`

and it must pass the room. Do the same in `messaging.service.ts:182`, so inquiry attachments show surface costs.

**Validation on save.** A `MaterialRef.productId` must point to an ACTIVE SURFACE product whose `targets` include that
surface. Otherwise return `422 SURFACE_PRODUCT_INVALID`.

**api-client.** Regenerate it: `pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate`.

### Categories and seed

**Categories.** Under a new root category `zemin-ve-duvar` ("Zemin ve Duvar"), add:

- `parke`, `laminat`, `fayans`, `seramik`, `duvar-kagidi`, `boya`, `hali-kaplama`, `tas`.

**Existing building-element products.**

- `duvar-kagidi` currently lives under "Yapı Elemanları" (`seed/catalog.json:45-55`). Move it here. The existing
  wallpaper *panel* product stays an OBJECT, but move it to the `yapi-elemanlari` root, so `duvar-kagidi` holds only
  surface products.
- `kapi` and `pencere` stay under "Yapı Elemanları". Give the seeded door/window products a `ProductOpeningSpec`.

**Demo surface products.**

- At least 8, spread across the 3 vendors and covering every category: 2 parquet, 1 laminate, 1 tile, 1 wallpaper,
  2 paint (LITRE), 1 carpet.
- Generate their textures procedurally in a new `apps/api/prisma/seed/generateSurfaceTextures.ts`. Use the same
  approach as `generateBuildingElementModels.ts`; `sharp` is available. Images are 1024 px and tileable.
- Commit the generated files under `seed/assets/surfaces/`.
- The seed must stay idempotent. Running it twice must not change anything.

### Vendor form (`pages/vendor/VendorProductEditPage.tsx`, `vendor/products.api.ts`)

- A "Ürün türü" switch: Eşya / Yüzey malzemesi.
- **Surface:**
  - targets as checkboxes;
  - the price unit (m² / litre), with the price label following it;
  - repeat size in cm;
  - three texture upload slots with previews (M2), or a colour picker + code + coverage + coats (LITRE).
  - The 3D model section is hidden.
- **Door/window:** when the category is `kapi` or `pencere`, show "Açılış türü" and a note that width × height means the
  frame-inclusive size.
- Put the new form parts in new components, e.g. `vendor/SurfaceSpecFields.tsx` and `vendor/OpeningSpecFields.tsx`, to
  keep the diff in the conflict-prone page small.
- i18n tr + en, same key order.

## Tests

- **Unit:** the engine cases above; the zod cases; `SURFACE_SPEC_INVALID` rules (service-level unit tests or e2e).
- **API e2e** (`apps/api/test/catalog-surfaces.e2e.ts`, new):
  - a vendor creates an M2 parquet product, uploads a colour map and activates it;
  - activating without a colour map fails;
  - a LITRE product without `paintHex` fails;
  - `/products/batch` returns `surface`;
  - search with `kind=SURFACE&surfaceTarget=FLOOR` returns it;
  - a design saved with `floor.productId` gets a cost with a surface line whose area matches the room;
  - a WALL-only product on the floor gives 422;
  - an old design without product refs gets an unchanged cost.
- **Web e2e** (`apps/web/e2e/vendor-surface-product.spec.ts`, both projects): a vendor creates a surface product through
  the form, uploads a texture and sees it listed. The existing `vendor-products`, `catalog` and `curtain` specs stay
  green.

## Out of scope

- Any editor UI (46b, 46c).
- Admin moderation and `CategoryPlacementRule` (after the `main` merge).
- Mobile.
- Waste/overage factor.
- Stairs.
- Skirting as a product.

## Environment

- Worktree `/Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces`, database `keyif_surfaces`, Valkey db 1.
  These are already in `.env`, and migrations and seed are applied.
- **Do not** touch other worktrees, the `keyif` / `keyif_sharing` databases, or ports 3000 / 5173 / 3002.
- Live API for smoke testing: `API_PORT=3001 pnpm --filter @keyif/api dev`. Stop it when done.
- Prisma: `pnpm --filter @keyif/api prisma:migrate --name surface_and_opening_products`, then `pnpm db:generate`.
- After schema-package changes, rebuild with `pnpm --filter './packages/*' build`.
- **Web e2e needs ports 5173 + 3000**, which are shared with other work.
  - Before running it, check that both are free with `lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN`.
  - If they are busy, do **not** kill anything. Skip the web e2e and say so in the report; I will run it.

## Verify — report each with its output

1. **Build:** `pnpm --filter './packages/*' build && pnpm --filter @keyif/api build && pnpm --filter @keyif/web build`.
2. **Static + unit:** `pnpm lint && pnpm typecheck && pnpm test`.
3. **API e2e:** `pnpm --filter @keyif/api test:e2e` (every suite).
4. **Web e2e:** as described in Environment, both projects.
5. **Smoke test** on :3001 with `curl`:
   - log in as a seeded vendor;
   - create a SURFACE M2 product;
   - upload a colour map;
   - activate it;
   - fetch it through `/products/batch`;
   - save a design using it on the floor;
   - `GET /designs/:id` shows the surface cost line.

   Paste the commands and the status codes.
6. **Manual test steps** for me: a numbered list for the vendor form (both kinds, door category note) and the seeded
   demo products.

Do **not** commit. In the report also list:

- the migration name;
- every new or changed file, marking the ones on the main-conflict list above;
- the final API shapes;
- any decision this brief did not cover.

Write the report to `docs/tasks/46a-surface-and-opening-products-data.report.md`.
