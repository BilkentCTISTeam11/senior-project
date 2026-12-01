# 01 — Demo catalog seed data (vendors, categories, products, 3D assets, room templates)

Status: done

Summary: Added a realistic 29-product Turkish catalog across three vendors, 16 normalized
CC0 GLBs, 29 product placeholders, six validated room templates, and an idempotent
PostgreSQL/RustFS seed module with asset metadata and public delivery.

## Goal

Produce realistic Turkish demo data for the First Increment demo (SRS §10.1 needs
products from **at least two vendors** placed in one room) and a seed script that loads
it. No API code, no UI — data files + one seed module only.

## Context you need

- Prisma schema: `apps/api/prisma/schema.prisma` (read it fully; use the exact enum
  values: `AnchorType`, `FixtureType`, `VariantType`, `AssetTier`, `AssetSourceFormat`,
  `AssetStatus`, `RoomSource`, `CapabilityClass`, `OpeningType`, `SwingDirection`).
- Room document contract: `packages/scene-schema/src/index.ts` (`RoomDocumentSchema`).
  Room templates MUST validate against it. Units are metres, polygon has positive signed
  area in (x, z) — see `rectangularRoomPolygon` for the winding.
- Existing seed entry point: `apps/api/prisma/seed.ts` (plans + admin). Keep it working;
  add a new module and call it from `main()` after `seedAdmin()`.
- Env: `.env` at repo root (S3 settings: `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `ASSET_PUBLIC_URL`). Local S3 is RustFS
  at http://localhost:9000 (S3-compatible, path-style). Use `@aws-sdk/client-s3` (already a
  dependency of `@keyif/api`).

## Deliverables

1. `seed/catalog.json`
   - `categories`: 3-level tree, slugs unique. Top level: `mobilya`, `aydinlatma`,
     `dekorasyon`. Second level e.g. `oturma-grubu`, `yatak-odasi`, `masa-sandalye`,
     `depolama`, `avize-sarkit`, `lambader`, `masa-lambasi`, `duvar-aplik`, `hali`,
     `ayna`, `tablo`. Third level where natural (e.g. `koltuk`, `kanepe`, `berjer`,
     `yatak`, `komodin`, `gardirop`, `yemek-masasi`, `sandalye`, `sehpa`, `kitaplik`).
     Each product belongs to exactly one **leaf** category.
   - `vendors`: exactly 3. Each: `email` (`<slug>@vendor.keyif.local`), `password`
     (the former dev vendor default), `name` (contact person), `companyName` (fictional Turkish furniture
     brands — do NOT use real company names), `slug`, `taxId` (10 digits), `description`,
     `contactPhone`, `websiteUrl` (fictional), `locations`: 1–2 each with `name`,
     `address`, `city`, `district`, `latitude`, `longitude` (real Istanbul / Ankara / İzmir
     coordinates for the district, e.g. Kadıköy, Çankaya, Bornova). Two vendors
     `status: APPROVED`, one `status: PENDING` (so the admin approval flow has something to
     show).
   - `products`: 24–30 total, spread across the two approved vendors (10–15 each) plus
     2–3 for the pending vendor. Fields: `vendorSlug`, `categorySlug` (leaf), `name`,
     `slug`, `description` (2–3 Turkish sentences), `price` (TRY, realistic 2026 prices),
     `width`/`depth`/`height` (metres, realistic — a two-seat sofa is ~1.6×0.9×0.85),
     `anchorType`, `fixtureType` (only for lighting), `materials` (Turkish words, e.g.
     `["kadife","ahşap"]`), `colours` (e.g. `["antrasit"]`), `styleTags` (e.g.
     `["modern","iskandinav"]`), `externalUrl` (fictional), `status: ACTIVE`,
     `variants`: 0–3 per product (`name`, `type`, `value` hex colour or texture key,
     `priceDelta`, `available`), `asset`: `{ "file": "<name>.glb" }` or `null` (when null
     the product gets a Tier 2 parametric placeholder later — leave ~4 products without a
     file), `images`: 1–3 entries `{ "file": "<name>.jpg" }`.
     Must include: at least 2 CEILING-anchored fixtures (`CHANDELIER`/`PENDANT`), 1 WALL
     `SCONCE`, 1 `TABLE_LAMP` with `anchorType: SURFACE`, 1 `FLOOR_LAMP`, several FLOOR
     items of each bedroom/living category, and at least one product per leaf category
     you define.
2. `seed/assets/models/*.glb` — CC0 furniture models, **≤ 50,000 triangles, ≤ 5 MB,
   textures ≤ 2048px each** (CON-06). Sources allowed: Kenney (kenney.nl, CC0), Poly Haven
   (CC0), Khronos glTF-Sample-Assets (check each licence), Quaternius (CC0). Prefer
   Kenney "Furniture Kit" (GLB/GLTF exports). Normalise every file so that: +Y is up, the
   model sits on y=0, centred on x/z, and its real size in metres roughly matches the
   product's `width/depth/height` (scale the node if needed; note the scale factor in
   `LICENSES.md`). Use `@gltf-transform/cli` (`npx @gltf-transform/cli inspect`,
   `resize`, `prune`, `dedup`) — it is not a dependency yet, use `npx` or add it to
   `apps/worker` devDependencies. Aim for 12–16 distinct models; reuse a model for several
   products only when the products are visually similar.
3. `seed/assets/images/*.jpg` — product photos. Use the model's rendered thumbnail is NOT
   possible here; instead generate simple placeholder JPEGs with `sharp` (solid warm
   background, product name text is not required) at 1200×900, ≤ 200 KB each, one per
   product minimum. Name them `<product-slug>-1.jpg`.
4. `seed/assets/LICENSES.md` — every model: file, source URL, author, licence, scale
   factor applied. NFR-LEG-02 requires this register.
5. `seed/rooms/*.json` — 6 room templates as `RoomDocument` v1 (`source: "TEMPLATE"`,
   `originClass: "C"`), including **two bedrooms** (FR-ROOM-05): e.g.
   `bedroom-small.json` (3.2×3.6, one door with swing, one window),
   `bedroom-large.json` (4.2×4.5, L-shaped polygon with 6 vertices),
   `living-room.json`, `studio.json`, `dining-room.json`, `home-office.json`. Every room:
   `ceilingHeight` 2.6–2.9, at least one `DOOR` with a non-NONE `swing`, at least one
   `WINDOW` with `sillHeight` 0.9. Also `seed/rooms/index.json`: `[{ "key", "name"
   (Turkish), "file" }]`.
6. `apps/api/prisma/seed/catalog.ts` exporting `seedCatalog(prisma: PrismaClient)`:
   - Upserts categories (by slug), vendors (user by email + vendorProfile by slug + store
     locations by `vendorId+name`), products (by slug) with variants (replace all) and
     images, room templates (by `templateKey`, `isTemplate: true`, `userId: null`,
     `floorPolygon` and `ceilingHeight` copied from the document, `openings` rows created
     from the document).
   - Uploads each referenced model/image to S3 under `products/<product-slug>/…` (create
     the bucket if missing; skip upload when the object already exists with the same
     size). Sets `ProductImage.url` and `Asset3D.glbUrl` to `${ASSET_PUBLIC_URL}/<key>`.
   - Creates one `Asset3D` per product with a model: `tier: TIER3_VENDOR_SCAN`,
     `sourceFormat: GLB`, `status: VALIDATED`, `isCurrent: true`, `version: 1`,
     `triangleCount` and `fileSize` read from the file (use `@gltf-transform/core` to
     count triangles; add it to `apps/api` devDependencies), and `boundsWidth/Depth/Height`
     from the model's bounding box.
   - Vendor users get `role: VENDOR_USER`, `emailVerified: true`, argon2 password hash,
     and the default vendor plan (`code: vendor_free`). Vendor profile `status` from JSON.
   - Idempotent. Logs one summary line per entity type.
   - Wire it into `apps/api/prisma/seed.ts` `main()`.

## Acceptance

- `pnpm seed` from the repo root runs end-to-end against the local stack (`pnpm infra:up`
  first) and is re-runnable without errors or duplicates.
- `SELECT count(*) FROM products WHERE status='ACTIVE'` ≥ 24; every product has ≥1 image;
  ≥ 20 products have a `VALIDATED` current asset; 6 rooms with `is_template = true`.
- `curl $ASSET_PUBLIC_URL/<some key>` returns the GLB (200).
- Every room file passes `RoomDocumentSchema.parse` (add
  `packages/scene-schema/src/templates.test.ts` that loads `seed/rooms/*.json` and
  asserts they parse — vitest is configured).
- `pnpm lint && pnpm typecheck && pnpm test` pass.
- Do not modify anything under `apps/api/src`, `apps/web`, or the Prisma schema. Do not
  commit; leave changes in the working tree for review.
