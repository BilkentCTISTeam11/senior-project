# 46a — Surface and opening products: implementation report

Implemented the data/API/engine/vendor-form scope of `46a-surface-and-opening-products-data.md`. No commit was made. No editor or mobile UI was added. No `CategoryPlacementRule`, `Category.nameEn`, or admin moderation work was introduced.

## Verification result

| Required check | Result |
| --- | --- |
| Package, API and web builds | PASS, exit 0 |
| `pnpm lint && pnpm typecheck && pnpm test` | PASS, exit 0; 513 unit tests across Vitest/Jest after review fixes |
| API e2e, every suite | PASS, exit 0; 7 suites / 50 tests after review fixes |
| Web e2e, mobile and desktop projects | SKIPPED as instructed: both required ports are occupied |
| Live curl smoke on :3001 | PASS; create/upload/activate/batch/save/read all succeeded |
| Manual test steps | Provided below for the reviewer; browser walkthrough was not performed |
| Seed idempotence | PASS after review fixes; product/category counts unchanged across two runs (74 / 59); original password rehashing and child replacement restored |
| Migration status | Schema up to date; edited applied migration has the local checksum caveat described below |

## Migration and database review follow-up

Migration: `20261011173430_surface_and_opening_products`.

Added `ProductKind`, `SurfaceTarget`, `SurfacePriceUnit`, `OpeningProductType`, `OpeningOperation`, the defaulted `Product.kind`, and the two cascade-delete one-to-one spec tables. Existing enum values and columns were preserved. `pnpm db:generate` succeeded.

The migration generator included two unwanted drops of raw-SQL indexes. Only the two `DROP INDEX` statements were removed; all other migration contents remain. The corrected migration preserves the indexes on a fresh database.

Following the user's final instruction, **no database reset was performed, and no `_prisma_migrations` metadata or checksums were edited**. The initial reset attempts stopped at CLI/consent guards before executing a reset. The user then withdrew reset authorization and directed index restoration instead.

Executed:

```sh
pnpm --filter @keyif/api exec prisma db execute --file ../../tmp/restore-indexes.sql
```

The worktree SQL contains exactly:

```sql
CREATE INDEX IF NOT EXISTS products_search_vector_idx ON products USING GIN ("searchVector");
CREATE INDEX IF NOT EXISTS store_locations_geom_idx ON store_locations USING GIST (geom);
```

Output:

```text
Loaded Prisma config from prisma.config.ts.
Script executed successfully.
```

**Index existence was independently verified by the reviewer (Claude) using `psql` in `keyif_surfaces`.** The assistant's redundant index check was explicitly skipped at the reviewer's request. Both `products_search_vector_idx` and `store_locations_geom_idx` exist with the original GIN/GIST definitions.

Executed the read-only status check:

```sh
pnpm --filter @keyif/api exec prisma migrate status
```

Output:

```text
Datasource "db": PostgreSQL database "keyif_surfaces", schema "public" at "localhost:5432"
7 migrations found in prisma/migrations
Database schema is up to date!
```

The applied migration's stored checksum intentionally remains the pre-edit checksum. Consequently this local DB has a **modified-after-apply migration**; `migrate dev` can flag that modification even though `migrate status` reports no pending migrations. No reset or checksum repair should be inferred from the clean status output.

Only `keyif_surfaces` and the task's Valkey db 1 were used. The task API on :3001 and the task worker were stopped at completion. The pre-existing :3000 and :5173 listeners were left running; :3002 was not used.

## What changed

- Surface specs have service-level validation, activation checks and tenant-scoped, re-encoded texture uploads/deletions.
- Public detail, editor batch and vendor reads expose product kind and nullable surface/opening specs. Catalog filtering supports kind and surface target.
- Material and opening finish references accept optional UUID product/variant IDs without changing schema version 1 or old room documents.
- The engine computes surface areas and grouped costs, including variants, rounding, vendor totals and missing-product keys.
- Design saves reject an inactive, missing, wrong-kind or wrong-target material product with HTTP 422. Server design reads and inquiry snapshots include surface costs and room geometry.
- The vendor form supports object/surface selection, target checkboxes, price units, repeat sizes in cm, three texture previews/uploads/deletions, paint controls and door/window operation/frame-size guidance. Surface listings hide the model section. New form parts are separate components; translations use the same new key order in Turkish and English.
- Added 10 surface demos, 8 patterned colour textures and 2 paint preview images, covering all eight categories. Seeded doors/windows have opening specs. Wallpaper objects moved to the building-elements root.
- Existing seed routines retain their original updates, password rehashing and child replacement. Surface demos upsert a stable end state without duplicates.

## Final API shapes

All paths below are relative to `/api/v1`.

### Product writes

`POST /vendor/products` and `PATCH /vendor/products/:id` retain existing fields and dimensions/ranges. The additive fields are:

```ts
kind?: 'OBJECT' | 'SURFACE'; // omitted on create => OBJECT
surface?: {
  targets: ('FLOOR' | 'WALL' | 'CEILING')[]; // at least one
  priceUnit: 'M2' | 'LITRE';
  repeatWidth: number;  // metres, 0.05–5
  repeatHeight: number; // metres, 0.05–5
  paintHex?: string;    // #RRGGBB, required for LITRE
  paintCode?: string;   // <= 40 characters
  coverageM2PerLitre?: number; // 1–30, required for LITRE
  coats?: number;      // 1–3; default 2
};
opening?: {
  openingType: 'DOOR' | 'WINDOW';
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
} | null; // null clears an existing opening spec on update
```

Map URLs are excluded from write DTOs. A SURFACE must have a spec; an OBJECT cannot receive a surface spec; SURFACE bundles are rejected. Opening specs require an OBJECT with WALL anchoring. LITRE products cannot carry textures. M2 activation requires `colorMapUrl`. The existing product photograph requirement remains in effect for activation.

Validation errors use the project's existing error envelope:

```json
{
  "statusCode": 400,
  "code": "SURFACE_SPEC_INVALID",
  "message": "Paint colour is required.",
  "details": { "field": "paintHex" }
}
```

### Texture routes

```text
POST   /vendor/products/:id/surface-textures/:slot
DELETE /vendor/products/:id/surface-textures/:slot
slot = color | normal | roughness
```

POST accepts multipart `file`, max 8 MB, enforces ownership and M2/SURFACE type, decodes raster content, resizes inside 2048 × 2048 without enlargement, and re-encodes colour as JPEG and normal/roughness as PNG. Objects live under `products/<id>/surface/`. POST returns HTTP 201; DELETE returns HTTP 200 with the updated spec. DELETE clears the selected URL; deleting the colour map of an ACTIVE product is refused to preserve the activation invariant.

### Product reads and search

`GET /products/batch?ids=...`, `GET /products/:slug`, and vendor product reads add:

```ts
kind: 'OBJECT' | 'SURFACE';
surface: null | {
  productId: string;
  targets: ('FLOOR' | 'WALL' | 'CEILING')[];
  priceUnit: 'M2' | 'LITRE';
  repeatWidth: number;
  repeatHeight: number;
  colorMapUrl: string | null;
  normalMapUrl: string | null;
  roughnessMapUrl: string | null;
  paintHex: string | null;
  paintCode: string | null;
  coverageM2PerLitre: number | null;
  coats: number;
};
opening: null | {
  productId: string;
  openingType: 'DOOR' | 'WINDOW';
  operation: 'SINGLE_LEAF' | 'DOUBLE_LEAF' | 'SLIDING' | 'FIXED' | 'TILT_TURN';
};
```

Surface batch/detail responses have no current model; surfaces are not advertised as `has3d`. Existing unavailable/deleted batch semantics are retained.

`GET /products?kind=SURFACE&surfaceTarget=FLOOR` combines the new enum filters with the existing search filters. API-client OpenAPI and generated TypeScript definitions were regenerated with:

```sh
pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate
```

Both commands succeeded.

### Scene and server cost

`MaterialRef` still requires its library fallback `key`, with optional UUID `productId` and `variantId`. `OpeningFinish` adds the same optional UUID fields. `RoomOpening` and `SCHEMA_VERSION` are unchanged.

`PUT /designs/:id` rejects invalid surface product selections with HTTP 422, code `SURFACE_PRODUCT_INVALID` and `details.field` identifying the target. Design GET/save/check cost output and inquiry snapshots add:

```ts
surfaceLines: {
  target: 'FLOOR' | 'WALL' | 'CEILING';
  wallIndexes: number[];
  productId: string;
  name: string;
  variantName: string | null;
  area: number;
  quantity: number;
  unit: 'M2' | 'LITRE';
  unitPrice: number;
  total: number;
  vendorId: string;
}[];
```

One line groups each `(productId, variantId, target)`. Wall-specific materials override `defaultWall`. M2 quantity rounds upward to 0.01 m²; LITRE quantity uses coats/coverage and rounds upward to 0.1 litre. Surface totals contribute to vendor subtotals and the grand total without increasing existing placed-item counts. Missing products use `surface:FLOOR`, `surface:CEILING`, or `surface:WALL:<index>` in `unpriced`.

Engine API remains backward compatible:

```ts
summarizeCost(scene, products, room?: RoomDocument)
PricedProduct.surface?: {
  priceUnit: 'M2' | 'LITRE';
  coverageM2PerLitre?: number | null;
  coats?: number;
}
```

## Verification commands and outputs

### Build

Executed the required build chain after schema/package changes and the final API-client regeneration:

```sh
pnpm --filter './packages/*' build && pnpm --filter @keyif/api build && pnpm --filter @keyif/web build
```

Exit 0. Output excerpt:

```text
>  TSC  Found 0 issues.
Successfully compiled: 114 files with swc (229.45ms)
packages/jobs build: DTS ⚡️ Build success in 1195ms
packages/jobs build: Done
packages/api-client build: DTS ⚡️ Build success in 1629ms
packages/api-client build: Done
packages/scene-schema build: DTS ⚡️ Build success in 1716ms
packages/scene-schema build: Done
packages/scene-engine build: DTS ⚡️ Build success in 1652ms
packages/scene-engine build: Done
>  TSC  Found 0 issues.
Successfully compiled: 114 files with swc (210.6ms)
vite v8.3.0 building client environment for production...
✓ 2762 modules transformed.
dist/index.html                     0.46 kB │ gzip:   0.29 kB
dist/assets/index-BB-7L1kV.css    139.08 kB │ gzip:  21.21 kB
dist/assets/index-DEUNNAE9.js   3,554.85 kB │ gzip: 972.92 kB │ map: 11,445.16 kB
(!) Some chunks are larger than 1500 kB after minification. Consider:
✓ built in 3.79s
```

The web build reports its existing large-bundle advisory (>1500 kB); it exits successfully. Full build/generation output: `/tmp/46a-build-final.log`.

### Static and unit checks

```sh
pnpm lint && pnpm typecheck && pnpm test
```

Exit 0. Full final output:

```text
$ eslint . --max-warnings 0
$ pnpm -r typecheck
packages/scene-schema typecheck$ tsc --noEmit -p tsconfig.json
packages/api-client typecheck$ tsc --noEmit -p tsconfig.json
packages/jobs typecheck$ tsc --noEmit -p tsconfig.json
packages/jobs typecheck: Done
packages/api-client typecheck: Done
packages/scene-schema typecheck: Done
packages/scene-engine typecheck$ tsc --noEmit -p tsconfig.json
apps/worker typecheck$ tsc --noEmit -p tsconfig.json
packages/scene-engine typecheck: Done
apps/web typecheck$ tsc -b --noEmit
apps/api typecheck$ tsc --noEmit -p tsconfig.json
apps/mobile typecheck$ tsc --noEmit
apps/worker typecheck: Done
apps/mobile typecheck: Done
apps/web typecheck: Done
apps/api typecheck: Done
$ pnpm -r --filter '!@keyif/mobile' exec vitest run --passWithNoTests --exclude 'e2e/**' && pnpm --filter @keyif/mobile test

 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/packages/jobs


 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/packages/scene-schema


 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/packages/api-client

No test files found, exiting with code 0

include: **/*.{test,spec}.?(c|m)[jt]s?(x)
exclude:  **/node_modules/**, **/.git/**, e2e/**


 Test Files  1 passed (1)
      Tests  13 passed (13)
   Start at  21:01:24
   Duration  361ms (tests 43%, transform 39%, import 13%, worker 5%)


 Test Files  2 passed (2)
      Tests  19 passed (19)
   Start at  21:01:24
   Duration  451ms (import 60%, transform 29%, tests 8%, worker 3%)


 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/apps/worker


 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/packages/scene-engine


 Test Files  2 passed (2)
      Tests  8 passed (8)
   Start at  21:01:25
   Duration  1.30s (import 58%, tests 25%, transform 17%, worker 1%)


 Test Files  16 passed (16)
      Tests  233 passed (233)
   Start at  21:01:25
   Duration  1.72s (transform 39%, import 38%, tests 20%, worker 3%)

    Isolate  16 workers spawned · ~361ms startup each (spawn + environment, per file)
             at least ~465ms faster with isolate: false — reuses workers across files instead of one per file

(!) Your Vite config uses features that are unsupported by `configLoader: 'native'`, which is planned to become the default in a future major version of Vite:
  - ESM syntax in a file loaded as CommonJS (vitest.config.ts:1:1). Use a `.mjs` extension or set `"type": "module"` in the closest package.json
Set `VITE_CONFIG_NATIVE_IGNORE_WARNING=true` to suppress this warning.

 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/apps/api


 RUN  v5.0.0 /Users/dilara/Desktop/Senior Project-worktrees/catalog-surfaces/apps/web


 Test Files  1 passed (1)
      Tests  3 passed (3)
   Start at  21:01:27
   Duration  970ms (import 86%, transform 8%, tests 5%, worker 1%)


 Test Files  19 passed (19)
      Tests  188 passed (188)
   Start at  21:01:27
   Duration  2.46s (import 36%, environment 30%, transform 26%, tests 6%, worker 2%)

  Transform  transforming modules took 2.26s · 26% of tracked time, re-done on every run
             persist transforms across runs with fsModuleCache: true
             learn more: https://vitest.dev/guide/improving-performance#caching-between-reruns

$ jest
PASS src/__tests__/tokenStorageWeb.test.ts
PASS src/__tests__/session.test.ts
PASS src/__tests__/editorBridge.test.ts
PASS src/__tests__/i18n.test.ts
PASS src/__tests__/editorBridgeSecurity.test.tsx
PASS src/__tests__/authScreens.test.tsx
PASS src/__tests__/ui.test.tsx
PASS src/__tests__/tabs.test.tsx

Test Suites: 8 passed, 8 total
Tests:       47 passed, 47 total
Snapshots:   0 total
Time:        5.805 s, estimated 50 s
Ran all test suites.
```

An earlier run had a single 5-second mobile login-screen timeout while heavy jobs ran concurrently. The final full chain passed all 8 mobile suites / 47 tests without changing mobile code. A temporary snapshot script initially triggered lint; it was moved out of the worktree before the passing final run.

### API e2e

```sh
pnpm --filter @keyif/api test:e2e > /tmp/46a-e2e.log 2>&1
```

Exit 0. Final output (request logs omitted because they contain test authentication cookies):

```text
 Test Files  7 passed (7)
      Tests  47 passed (47)
   Start at  21:00:19
   Duration  27.84s (tests 53%, import 43%, transform 3%)
```

All suites ran: `assets`, `auth`, `catalog`, `catalog-surfaces`, `messaging`, `rooms`, `tenancy`. The first full run had three asset timeouts because the required worker was absent. A task worker was then started on Valkey db 1, and both subsequent full runs passed. The new surface suite covers spec rejection, draft colour-map requirements, a rectangular texture upload, publication, batch/detail/filter reads, saved/read floor cost, wrong-target HTTP 422, unchanged legacy cost and paint texture rejection.

### Web e2e port check

```sh
lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN
```

Output at start and again before completion:

```text
COMMAND  PID   USER   FD   TYPE  ...  NAME
node    6852 dilara   35u  IPv6  ...  TCP [::1]:5173 (LISTEN)
node    6877 dilara   21u  IPv4  ...  TCP *:3000 (LISTEN)
```

Skipped both Playwright projects as explicitly required. No existing listener was stopped. Added `vendor-surface-product.spec.ts` to run in both configured projects when ports are free. The existing vendor-products/catalog/curtain browser specs were also not run in this occupied-port environment; they must be included in the reviewer's later full run:

```sh
pnpm --filter @keyif/web test:e2e
```

### Seed idempotence

**Historical result before review:** the byte-identical seed rewrite described here was reverted by review fix 1. The current count-based verification is in **Review fixes** below; stable passwords, timestamps and child IDs are no longer promised.

Generated the 1024-pixel tileable textures and paint preview images, then ran `pnpm seed` successfully twice after the idempotence fixes. The snapshot compares every field of seed-owned plan, user, vendor, store, category, product, variant, image, asset, template, opening, bundle and spec rows.

Both snapshots produced:

```text
keyif_surfaces: seed snapshot sha256 8f2b2a8ff27f10c7286b49dd6a1162c006b530e44056b731fa9fea69897bfc0e
```

`cmp /tmp/46a-seed-before.json /tmp/46a-seed-after.json` exited 0 with no output. This includes stable child IDs, timestamps and password hashes. Representative successful seed output:

```text
plans: 6 upserted
admin: admin@keyif.local
categories: 40 upserted
vendors: 3 users and profiles upserted
store locations: 4 upserted
products: 45 upserted
product variants: 31 replaced
product images: 45 replaced
3D assets: 40 upserted
S3 objects: 0 uploaded; unchanged objects skipped
surface demos: 10; root: zemin-ve-duvar
bundle members: 4 replaced
room templates: 6 upserted
room openings: 12 replaced
```

The pre-existing count messages still say “replaced”; the comparison guards now skip replacement when row data already matches, as the identical snapshots verify.

### Curl smoke on :3001

Started with:

```sh
API_PORT=3001 pnpm --filter @keyif/api dev
```

`lsof` confirmed the listener on **3001**. The app's log prints its configured public URL (`localhost:3000`), but the actual listener and all smoke requests used 3001.

The first attempt used the seeded Odak account and received `403 VENDOR_NOT_APPROVED`: that demo vendor intentionally remains PENDING. The successful run used approved Lâl Ev. Its existing seeded listings exceed the free-plan quota, so the smoke run temporarily selected the existing demo Pro plan through `/vendor/me/plan` (the existing endpoint explicitly has no payment), then restored the original plan after deactivating the smoke-only product.

The following are the executed curl requests, with runtime bearer tokens and UUIDs represented by shell variables. Each command used `-w '%{http_code}'`; the observed status is in the comment. JSON files are the actual successful-run response artifacts under `/tmp/46a-smoke/`.

```sh
BASE=http://localhost:3001/api/v1

curl -sS -o /tmp/46a-smoke/vendor-login.json -w '%{http_code}' -X POST "$BASE/auth/login" \
  -H 'Content-Type: application/json' \
  --data '{"email":"lal-ev@vendor.keyif.local","password":"'"$SEED_VENDOR_PASSWORD"'"}' # 200
VENDOR_TOKEN=$(python3 -c 'import json; print(json.load(open("/tmp/46a-smoke/vendor-login.json"))["accessToken"])')

curl -sS -o /tmp/46a-smoke/vendor-profile.json -w '%{http_code}' -X GET "$BASE/vendor/me" \
  -H "Authorization: Bearer $VENDOR_TOKEN" # 200
ORIGINAL_PLAN=$(python3 -c 'import json; print(json.load(open("/tmp/46a-smoke/vendor-profile.json"))["entitlements"]["plan"]["code"])')

curl -sS -o /tmp/46a-smoke/temporary-demo-plan.json -w '%{http_code}' -X POST "$BASE/vendor/me/plan" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -H 'Content-Type: application/json' \
  --data '{"planCode":"vendor_pro_monthly"}' # 201

curl -sS -o /tmp/46a-smoke/categories.json -w '%{http_code}' -X GET "$BASE/categories" # 200
CATEGORY_ID=$(python3 -c 'import json; c=json.load(open("/tmp/46a-smoke/categories.json")); print(next(x["id"] for r in c if r["slug"]=="zemin-ve-duvar" for x in r["children"] if x["slug"]=="parke"))')

curl -sS -o /tmp/46a-smoke/create.json -w '%{http_code}' -X POST "$BASE/vendor/products" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -H 'Content-Type: application/json' \
  --data "{\"name\":\"46a Curl Parke 1791741524\",\"kind\":\"SURFACE\",\"categoryId\":\"$CATEGORY_ID\",\"price\":200,\"width\":1,\"depth\":1,\"height\":0.01,\"anchorType\":\"FLOOR\",\"surface\":{\"targets\":[\"FLOOR\"],\"priceUnit\":\"M2\",\"repeatWidth\":1,\"repeatHeight\":1}}" # 201
PRODUCT_ID=$(python3 -c 'import json; print(json.load(open("/tmp/46a-smoke/create.json"))["id"])')

curl -sS -o /tmp/46a-smoke/photo.json -w '%{http_code}' -X POST "$BASE/vendor/products/$PRODUCT_ID/images" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -F 'file=@seed/assets/surfaces/oak.jpg' # 201

curl -sS -o /tmp/46a-smoke/texture.json -w '%{http_code}' -X POST "$BASE/vendor/products/$PRODUCT_ID/surface-textures/color" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -F 'file=@seed/assets/surfaces/oak.jpg' # 201

curl -sS -o /tmp/46a-smoke/activate.json -w '%{http_code}' -X POST "$BASE/vendor/products/$PRODUCT_ID/activate" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -H 'Content-Type: application/json' --data '{}' # 201

curl -sS -o /tmp/46a-smoke/batch.json -w '%{http_code}' -X GET "$BASE/products/batch?ids=$PRODUCT_ID" # 200

curl -sS -o /tmp/46a-smoke/register-user.json -w '%{http_code}' -X POST "$BASE/auth/register" \
  -H 'Content-Type: application/json' \
  --data '{"name":"46a Smoke User","email":"smoke-46a-1791741524@test.local","password":"password123","privacyConsent":true}' # 201
USER_TOKEN=$(python3 -c 'import json; print(json.load(open("/tmp/46a-smoke/register-user.json"))["accessToken"])')

curl -sS -o /tmp/46a-smoke/room.json -w '%{http_code}' -X POST "$BASE/rooms/rect" \
  -H "Authorization: Bearer $USER_TOKEN" -H 'Content-Type: application/json' \
  --data '{"name":"46a Smoke Room","width":4,"depth":3,"ceilingHeight":2.5}' # 201
ROOM_ID=$(python3 -c 'import json; print(json.load(open("/tmp/46a-smoke/room.json"))["id"])')

curl -sS -o /tmp/46a-smoke/design.json -w '%{http_code}' -X POST "$BASE/designs" \
  -H "Authorization: Bearer $USER_TOKEN" -H 'Content-Type: application/json' \
  --data "{\"roomId\":\"$ROOM_ID\",\"name\":\"46a Smoke Design\"}" # 201
DESIGN_ID=$(python3 -c 'import json; print(json.load(open("/tmp/46a-smoke/design.json"))["id"])')

# The executed PUT body was the returned scene, with floor.productId set to PRODUCT_ID.
SAVE_BODY=$(python3 -c 'import json; d=json.load(open("/tmp/46a-smoke/design.json")); d["scene"]["floor"]["productId"]=json.load(open("/tmp/46a-smoke/create.json"))["id"]; print(json.dumps({"baseVersion":d["version"],"scene":d["scene"]}))')
curl -sS -o /tmp/46a-smoke/save.json -w '%{http_code}' -X PUT "$BASE/designs/$DESIGN_ID" \
  -H "Authorization: Bearer $USER_TOKEN" -H 'Content-Type: application/json' --data "$SAVE_BODY" # 200

curl -sS -o /tmp/46a-smoke/read-design.json -w '%{http_code}' -X GET "$BASE/designs/$DESIGN_ID" \
  -H "Authorization: Bearer $USER_TOKEN" # 200

curl -sS -o /tmp/46a-smoke/deactivate-smoke-product.json -w '%{http_code}' -X POST "$BASE/vendor/products/$PRODUCT_ID/deactivate" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -H 'Content-Type: application/json' --data '{}' # 201

curl -sS -o /tmp/46a-smoke/restore-demo-plan.json -w '%{http_code}' -X POST "$BASE/vendor/me/plan" \
  -H "Authorization: Bearer $VENDOR_TOKEN" -H 'Content-Type: application/json' \
  --data "{\"planCode\":\"$ORIGINAL_PLAN\"}" # 201
```

For replay, use a fresh smoke product name and user email. The required design GET returned this exact surface line, which the smoke script asserted:

```json
{
  "target": "FLOOR",
  "wallIndexes": [],
  "productId": "01a12c1d-fa31-7618-9efb-7fac4a9da922",
  "name": "46a Curl Parke 1791741524",
  "variantName": null,
  "area": 12,
  "quantity": 12,
  "unit": "M2",
  "unitPrice": 200,
  "total": 2400,
  "vendorId": "01a12bfa-8a85-768d-ae1f-ed9e9fa14910"
}
```

Retained smoke design: `01a12c1d-fca5-709d-8390-1f4ca220dc4a`. Its smoke-only product is INACTIVE after cleanup; catalog pricing still resolves existing saved designs. The temporary vendor plan was restored. The task API and worker were stopped; `lsof -nP -iTCP:3001 -sTCP:LISTEN` produced no listener afterward.

## Manual test steps for the reviewer

1. Start the task stack when the shared web e2e ports are available. Use an approved vendor with listing capacity; Lâl Ev and Mera's seed listings already exceed the free-plan quota, so use the existing demo Pro plan or a fresh approved test vendor when testing publication.
2. Open **Ürünler → Yeni ürün**. Keep **Eşya**, choose an ordinary leaf category, enter name/price/dimensions and save a draft. Confirm the existing photograph and 3D-model sections remain available. Upload a photograph and publish; reopen the product and verify its existing fields persist.
3. Create another product and choose **Yüzey malzemesi**. Confirm the 3D-model section disappears. Select **Zemin ve Duvar → Parke**, tick **Zemin** (optionally other targets), choose **m²**, and verify the price label changes to price per m². Enter repeat dimensions such as 50 × 50 cm and product dimensions/thickness within the existing ranges. Save the draft.
4. Upload a listing photograph but leave the colour-map slot empty. Try publishing: expect the surface colour-map validation message. Upload `seed/assets/surfaces/oak.jpg` into **Renk haritası**; verify the preview appears. Test the normal and roughness slots with PNG images, then remove them and verify their previews disappear. Rectangular images should be accepted.
5. Publish the M2 product and verify it appears as active in the vendor list and public catalog. Reopen it and verify targets, unit, repeat dimensions and colour preview persist. Attempting to remove its active colour map should fail; deactivate before removing a required map or changing units into an incomplete spec. In particular, an **ACTIVE LITRE → M2** switch requires deactivation first, then saving M2, uploading the colour map and reactivating.
6. Create a separate **Yüzey malzemesi → Boya** product, select **Duvar/Tavan**, and choose **litre**. Confirm texture slots are replaced by colour, brand code, coverage and coat controls, with suggested coverage 10 and coats 2. Choose a colour/code, save, add a listing photograph and publish. Reopen and verify paint fields persist; the model section stays hidden.
7. Choose **Eşya → Yapı Elemanları → Kapı**. Confirm **Açılış türü** and the frame-inclusive width × height / frame-depth note appear. Choose an operation, save, reopen and confirm it persists. Repeat for **Pencere** and another operation. The normal model-upload section should be available for both.
8. Inspect **Zemin ve Duvar** and the seeded demo products listed below. Open both paints and confirm LITRE, paint colours, coverage 10 and coats 2; open patterned products and confirm their colour maps and repeat sizes. Door/window seed products should show opening specs. The old wallpaper panels should be OBJECTs in the **Duvar paneli** leaf under **Yapı Elemanları**, while **Duvar Kağıdı** contains the surface demo.
9. The existing Odak Nesne vendor intentionally remains PENDING, so its laminate, wallpaper and carpet demos are hidden from public catalog discovery and its portal is approval-gated. Inspect them through batch/database data, or approve that demo vendor in the existing admin vendor flow if you want to browse/edit all demo products interactively. This task did not alter seeded vendor approval states.
10. Switch the interface to English and repeat the kind/unit/target/texture/paint/opening checks. New English and Turkish translation keys have the same order.
11. When the ports are free, run the full Playwright command shown above. It runs the new surface-form flow in both **mobile** and **desktop** projects and includes the existing vendor-products/catalog/curtain specs.

| Demo | Category | Vendor | Unit / target |
| --- | --- | --- | --- |
| Meşe parke | parke | Lâl Ev | M2 / FLOOR |
| Ceviz parke | parke | Mera Form | M2 / FLOOR |
| Doğal laminat | laminat | Odak Nesne | M2 / FLOOR |
| Gri fayans | fayans | Lâl Ev | M2 / FLOOR, WALL |
| Krem seramik | seramik | Mera Form | M2 / FLOOR, WALL |
| Adaçayı duvar kağıdı | duvar-kagidi | Odak Nesne | M2 / WALL |
| Beyaz iç cephe boya | boya | Lâl Ev | LITRE / WALL, CEILING |
| Adaçayı boya | boya | Mera Form | LITRE / WALL, CEILING |
| Yün halı kaplama | hali-kaplama | Odak Nesne | M2 / FLOOR |
| Doğal taş | tas | Lâl Ev | M2 / FLOOR, WALL |

## Decisions not specified by the brief

- Added ceramic and stone demos beyond the minimum eight so every requested category is populated; there are ten surface demos total.
- Preserved the existing photograph requirement for publication. Paint preview assets are listing photographs, not texture maps.
- Kept existing vendor approval states; the pending third vendor remains pending.
- Prevented model mutations and bundle use for SURFACE products. Converting an old object to a surface hides historical asset metadata from public/batch model responses; historical asset rows are retained rather than destroyed.
- Allowed `opening: null` to clear an existing opening spec when switching away from a door/window category, and documented that nullable input in OpenAPI.
- Review fix 5 replaces the building-root exception with the **Duvar paneli** leaf. Every product still requires a leaf category.
- Refused deletion of an ACTIVE M2 colour map and incomplete active-spec edits to preserve the activation invariant.
- Round-column area uses its circular area (`πr²`); rectangular columns/interior walls use their `structureFootprint` dimensions. Floor/ceiling calculations subtract structure footprint areas and clamp the result to zero; wall opening dimensions are clamped to wall length and ceiling height.
- Seed reruns preserve unchanged existing password hashes, timestamps and child-row identities instead of recreating them.
- The successful smoke flow used a separate fresh end-user account for room/design ownership, and temporarily selected/restored Lâl Ev's existing demo Pro plan to satisfy its listing quota.

## New and changed files

**MAIN-CONFLICT** marks files named in the brief's main-merge conflict list. The new report is included below. The user-supplied task brief was already untracked at session start and was not modified.

| File | Change | Merge marker |
| --- | --- | --- |
| `apps/api/prisma/migrations/20261011173430_surface_and_opening_products/migration.sql` | New | — |
| `apps/api/prisma/schema.prisma` | Changed | **MAIN-CONFLICT** |
| `apps/api/prisma/seed.ts` | Restored exactly to HEAD in review fix 1 | **MAIN-CONFLICT** |
| `apps/api/prisma/seed/catalog.ts` | Changed | — |
| `apps/api/prisma/seed/generateSurfaceTextures.ts` | New | — |
| `apps/api/prisma/seed/surfaces.ts` | New | — |
| `apps/api/prisma/seed/unchanged.ts` | Removed in review fix 1 (never committed) | — |
| `apps/api/src/assets/vendor-assets.controller.ts` | Changed | — |
| `apps/api/src/catalog/dto/product-query.dto.ts` | Changed | — |
| `apps/api/src/catalog/dto/product.response.ts` | Changed | — |
| `apps/api/src/catalog/dto/surface-spec.dto.ts` | New | — |
| `apps/api/src/catalog/dto/vendor-product.dto.ts` | Changed | — |
| `apps/api/src/catalog/products.service.ts` | Changed | **MAIN-CONFLICT** |
| `apps/api/src/catalog/surface-spec.spec.ts` | New | — |
| `apps/api/src/catalog/surface-spec.ts` | New | — |
| `apps/api/src/catalog/vendor-products.controller.ts` | Changed | **MAIN-CONFLICT** |
| `apps/api/src/messaging/messaging.service.ts` | Changed | — |
| `apps/api/src/rooms/designs.service.ts` | Changed | — |
| `apps/api/test/catalog-surfaces.e2e.ts` | New | — |
| `apps/web/e2e/vendor-surface-product.spec.ts` | New | — |
| `apps/web/src/i18n/locales/en.json` | Changed | **MAIN-CONFLICT** |
| `apps/web/src/i18n/locales/tr.json` | Changed | **MAIN-CONFLICT** |
| `apps/web/src/pages/vendor/VendorProductEditPage.tsx` | Changed | **MAIN-CONFLICT** |
| `apps/web/src/vendor/OpeningSpecFields.tsx` | New | — |
| `apps/web/src/vendor/SurfaceSpecFields.tsx` | New | — |
| `apps/web/src/vendor/products.api.ts` | Changed | **MAIN-CONFLICT** |
| `docs/tasks/46a-surface-and-opening-products-data.report.md` | New | — |
| `packages/api-client/openapi.json` | Changed | — |
| `packages/api-client/src/schema.d.ts` | Changed | — |
| `packages/scene-engine/src/cost.ts` | Changed | — |
| `packages/scene-engine/src/index.ts` | Changed | — |
| `packages/scene-engine/src/surfaces.test.ts` | New | — |
| `packages/scene-engine/src/surfaces.ts` | New | — |
| `packages/scene-schema/src/index.ts` | Changed | — |
| `packages/scene-schema/src/scene.test.ts` | Changed | — |
| `seed/assets/surfaces/carpet.jpg` | New | — |
| `seed/assets/surfaces/ceramic.jpg` | New | — |
| `seed/assets/surfaces/laminate.jpg` | New | — |
| `seed/assets/surfaces/oak.jpg` | New | — |
| `seed/assets/surfaces/paint-sage.jpg` | New | — |
| `seed/assets/surfaces/paint-white.jpg` | New | — |
| `seed/assets/surfaces/stone.jpg` | New | — |
| `seed/assets/surfaces/tile.jpg` | New | — |
| `seed/assets/surfaces/wallpaper.jpg` | New | — |
| `seed/assets/surfaces/walnut.jpg` | New | — |
| `seed/catalog.json` | Changed | — |

Temporary worktree files, **do not commit**:

- `tmp/restore-indexes.sql`: user-requested index-restoration SQL.
- `tmp/46a-smoke.py`: disposable curl smoke harness; no actual bearer tokens are stored in its source.

The private seed snapshot harness was moved to `/tmp/46a-seed-snapshot.cjs`; snapshots and curl authentication responses remain under `/tmp`, outside the repository. Generated Prisma client/build output is ignored and was not committed. No `.env` changes were made.

Additional final checks: `git diff --check` passed; :3001 has no listener; the original :3000 and :5173 listeners were unchanged. The only verification deferred to the reviewer is browser/manual execution and web e2e on the occupied shared ports.


## Review fixes

Applied all 13 items in `docs/tasks/46a-review-fixes.md`. This section supersedes the original implementation's broad idempotence rewrite, root-category exception, unconditional surface-ref save validation and previous verification totals. No commit was made.

### Changes by review item

1. Restored `seed.ts` exactly to HEAD and restored the original `seed/catalog.ts` logic for all pre-existing entities: plans/admin/vendors (including password rehashing each run), locations, products, variants, images, assets, room templates/openings and bundles. Deleted `seed/unchanged.ts`. The catalog seed only adds the surface helper import and call.
2. Surface demos now use fixed keys and stable slugs such as `surface-demo-oak-parquet`, with fixed vendor/price assignments. Product and spec upserts restore the same fields on create/update, including ACTIVE status and `deletedAt: null`. Opening upserts update their type/operation. Old demo slugs are renamed in place to preserve product IDs and saved references.
3. Seeded maps use `products/<productId>/surface/color.jpg`; each product photograph uses `products/<productId>/images/preview.jpg`. They never share an object key. Existing demo photo rows are updated to the separate image key.
4. Opening specs are attached only to the door/window slugs listed in `seed/catalog.json`. Panel recategorization is performed by the original catalog product upserts, only for those seed-owned slugs. Removed the global wallpaper-product recategorization and category-wide opening queries.
5. Added `duvar-paneli` (Duvar paneli) under `yapi-elemanlari` and moved both seeded wallpaper panels there. Removed the seed validation and vendor category exceptions; non-leaf categories are rejected uniformly.
6. Design saves compare effective material refs against the stored scene using the room's polygon. Only new/changed refs require an active, undeleted SURFACE with a matching target. Previously saved inactive/deleted refs save successfully and appear in `cost.unpriced`. Out-of-range wall entries are ignored for validation and cost. Added e2e coverage for stale inactive/deleted refs, changed stale refs and invalid wall indexes.
7. Both M2 and LITRE quantity calculations subtract `1e-9` before `Math.ceil`. Added the 1.1 m wall × 3 m height regression (3.30 m²) and a corresponding exact litre-boundary assertion.
8. Surface grouping uses the resolved variant ID. Unknown variant IDs use the base price, have `variantName: null`, and merge with the no-variant line. Added a unit regression.
9. Texture replacement/deletion removes the previous storage object after updating the spec, only when its URL maps to this product's `products/<id>/surface/` namespace. Added e2e assertions that replaced/deleted map objects disappear and a photograph referenced by a malformed map URL is retained.
10. Removed both ineffective SURFACE guards from vendor asset GET handlers; the three mutation/upload guards remain.
11. Reverted formatting-only changes throughout pre-existing files. Texture routes are now in the new `apps/api/src/catalog/vendor-surface-textures.controller.ts`, registered by `catalog.module.ts`. Create/update spec rules are in `surface-spec.ts`; the main controller adds small call sites. No whole-file formatter was run on existing files. Generated OpenAPI/client files were regenerated after moving the controller; endpoint paths and response shapes are retained.
12. Removed the two empty `-- DropIndex` migration comments. Neither unwanted DROP INDEX statement is present.
13. Corrected the report: reviewer **Claude** verified both raw indexes with psql; the redundant check was skipped at the reviewer's request.

Inquiry snapshot vendor subtotals continue to include surface totals. ACTIVE LITRE → M2 still requires deactivation first, as requested; the manual steps above now state that sequence explicitly. Browser/manual execution remains for the reviewer when shared ports are available.

### Verification after fixes

All commands ran in this worktree. Database work stayed on `keyif_surfaces`, and the task worker used Valkey database 1.

**Builds — PASS, exit 0:**

```sh
pnpm --filter './packages/*' build && pnpm --filter @keyif/api build && pnpm --filter @keyif/web build
pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate
```

The package/API/web build was rerun after client regeneration. Output:

```text
packages/jobs: ESM/CJS/DTS build success
packages/scene-schema: ESM/CJS/DTS build success
packages/scene-engine: ESM/CJS/DTS build success
packages/api-client: ESM/CJS/DTS build success
TSC Found 0 issues.
Successfully compiled: 115 files with swc
web: 2762 modules transformed; built successfully
openapi.json → src/schema.d.ts
```

The existing web bundle-size warning remains. Web build logs: `/tmp/46a-review-web-build.log` and `/tmp/46a-review-web-build-final.log`; client generation log: `/tmp/46a-review-client.log`.

**Static checks and units — PASS, exit 0:**

```sh
pnpm lint && pnpm typecheck && pnpm test
```

```text
eslint . --max-warnings 0: passed
pnpm -r typecheck: all packages/apps passed
jobs: 13 tests passed
scene-schema: 19 tests passed
scene-engine: 235 tests passed
worker: 8 tests passed
API unit: 3 tests passed
web unit: 188 tests passed
mobile: 8 suites / 47 tests passed
Total: 513 unit tests passed
```

Unit output: `/tmp/46a-review-tests.log`. An initial lint attempt caught the temporary CJS verification helper's import-style rule; the helper received a narrowly scoped CJS lint annotation and the full command then passed. No application lint rule was changed.

**API e2e — PASS, exit 0:**

Started this worktree's worker with the approved command, confirmed `worker ready`, then ran exactly:

```sh
pnpm --filter @keyif/api test:e2e > /tmp/46a-e2e.log 2>&1
```

```text
Test Files  7 passed (7)
Tests       50 passed (50)
```

The surface suite now has 9 tests. The worker was stopped after verification. Existing pg deprecation warnings remain; no suite failed.

**Web e2e — SKIPPED at the instructed port gate:**

```sh
lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN
```

```text
node 6852  [::1]:5173 (LISTEN)
node 6877  *:3000 (LISTEN)
```

Both ports remain occupied by the pre-existing listeners. Neither was stopped or modified; port 3002 was not used. Desktop/mobile Playwright runs remain deferred to the reviewer.

**Seed twice — PASS, no duplicates:**

```sh
pnpm seed
pnpm --filter @keyif/api exec node ../../tmp/seed-snapshot.cjs /tmp/46a-seed-before.json
pnpm seed
pnpm --filter @keyif/api exec node ../../tmp/seed-snapshot.cjs /tmp/46a-seed-after.json
```

Both seed runs exited 0, with the same output:

```text
plans: 6 upserted
admin: admin@keyif.local
categories: 41 upserted
vendors: 3 users and profiles upserted
store locations: 4 upserted
products: 45 upserted
product variants: 31 replaced
product images: 45 replaced
3D assets: 40 upserted
S3 objects: 0 uploaded; unchanged objects skipped
surface demos: 10
bundle members: 4 replaced
room templates: 6 upserted
room openings: 12 replaced
```

```text
keyif_surfaces count comparison:
products:   74 → 74
categories: 59 → 59
surface demos/photos: 10 → 10 (same product IDs)
seed-owned opening specs: 6 → 6
seed-owned panels in duvar-paneli: 2 → 2
```

Counts include earlier local test/smoke fixtures; they were compared before the new e2e/smoke run. The helper also verified ACTIVE/undeleted demos, distinct photo/map keys, and map keys in the per-product surface namespace. Timestamps, password hashes and recreated child-row IDs are intentionally not compared. Scratch helper/snapshots are verification artifacts, not files to commit.

**Migration/index status:**

```sh
pnpm --filter @keyif/api exec prisma migrate status
```

```text
Datasource: PostgreSQL keyif_surfaces, public, localhost:5432
7 migrations found in prisma/migrations
Database schema is up to date!
```

Reviewer **Claude** verified `products_search_vector_idx` (GIN) and `store_locations_geom_idx` (GIST) via psql in `keyif_surfaces`; the redundant check was skipped at the reviewer's request. No reset or `_prisma_migrations`/checksum modification was performed. This locally applied migration remains modified-after-apply because its SQL was edited after application; the clean status indicates no pending migrations and does not remove that caveat. Removing the empty comment headers does not change this handling.

**Curl smoke on :3001 — PASS:**

Started the task API on :3001 with its approved command, then ran the fixed command:

```sh
python3 tmp/46a-smoke.py
```

This harness executes the curl sequence already printed in the original smoke section above. Current statuses:

| Step | Method | Path | Status |
| --- | --- | --- | --- |
| vendor-login | POST | `/auth/login` | 200 |
| vendor-profile | GET | `/vendor/me` | 200 |
| temporary-demo-plan | POST | `/vendor/me/plan` | 201 |
| categories | GET | `/categories` | 200 |
| create | POST | `/vendor/products` | 201 |
| photo | POST | `/vendor/products/01a12c30-d11c-7379-80c8-766e7e13be1e/images` | 201 |
| texture | POST | `/vendor/products/01a12c30-d11c-7379-80c8-766e7e13be1e/surface-textures/color` | 201 |
| activate | POST | `/vendor/products/01a12c30-d11c-7379-80c8-766e7e13be1e/activate` | 201 |
| batch | GET | `/products/batch?ids=01a12c30-d11c-7379-80c8-766e7e13be1e` | 200 |
| register-user | POST | `/auth/register` | 201 |
| room | POST | `/rooms/rect` | 201 |
| design | POST | `/designs` | 201 |
| save | PUT | `/designs/01a12c30-d630-747d-b76d-2ab83b548aaa` | 200 |
| read-design | GET | `/designs/01a12c30-d630-747d-b76d-2ab83b548aaa` | 200 |
| deactivate-smoke-product | POST | `/vendor/products/01a12c30-d11c-7379-80c8-766e7e13be1e/deactivate` | 201 |
| restore-demo-plan | POST | `/vendor/me/plan` | 201 |

`GET /designs/:id` returned:

```json
{
  "target": "FLOOR",
  "wallIndexes": [],
  "productId": "01a12c30-d11c-7379-80c8-766e7e13be1e",
  "name": "46a Curl Parke 1791742759",
  "variantName": null,
  "area": 12,
  "quantity": 12,
  "unit": "M2",
  "unitPrice": 200,
  "total": 2400,
  "vendorId": "01a12bfa-8a85-768d-ae1f-ed9e9fa14910"
}
```

The saved/read floor line has area 12, quantity 12, unit M2, unit price 200 and total 2400 TRY. Responses/statuses are under `/tmp/46a-smoke/`. The smoke product was deactivated and the vendor's original plan restored. The retained smoke design is `01a12c30-d630-747d-b76d-2ab83b548aaa`. The task API and worker are stopped; :3001 has no listener.

**Manual regression steps for the reviewer:**

1. Follow the original numbered vendor-form steps above for OBJECT and SURFACE products, both price units, texture previews, and the door/window frame-size note.
2. With an ACTIVE LITRE product, attempt to switch to M2: expect validation to require deactivation first. Deactivate, save M2, upload the colour map, and reactivate.
3. Replace a normal/roughness map and delete it; confirm the preview updates, photographs remain available, and the removed map object is no longer available. An active M2 colour map cannot be deleted.
4. Open seeded surface demos and both wallpaper panels: demos have separate photograph and texture URLs; panels are OBJECTs under Yapı Elemanları → Duvar paneli. Door/window demos retain their opening specs.
5. Save a floor surface ref, deactivate or delete its product, then edit the saved design without changing that ref: save succeeds and the floor is unpriced. A new/changed stale ref is rejected. An out-of-range wall entry creates neither a validation error nor a cost line.

### Pre-existing file diff statistics

These are the literal `git diff --stat` outputs relative to HEAD. Untracked new files (including the new texture controller and report) are excluded from both. New source files are listed in the changes above and the original file inventory.

Before review fixes:

```text
 apps/api/prisma/schema.prisma                      |  51 +++
 apps/api/prisma/seed.ts                            |  10 +-
 apps/api/prisma/seed/catalog.ts                    | 135 +++++--
 apps/api/src/assets/vendor-assets.controller.ts    |   5 +
 apps/api/src/catalog/dto/product-query.dto.ts      |  35 +-
 apps/api/src/catalog/dto/product.response.ts       |  28 +-
 apps/api/src/catalog/dto/vendor-product.dto.ts     |  15 +-
 apps/api/src/catalog/products.service.ts           |  43 ++-
 apps/api/src/catalog/vendor-products.controller.ts | 387 +++++++++++++++++---
 apps/api/src/messaging/messaging.service.ts        |   7 +-
 apps/api/src/rooms/designs.service.ts              |  42 ++-
 apps/web/src/i18n/locales/en.json                  |  31 ++
 apps/web/src/i18n/locales/tr.json                  |  31 ++
 .../web/src/pages/vendor/VendorProductEditPage.tsx | 187 +++++++---
 apps/web/src/vendor/products.api.ts                |  46 ++-
 packages/api-client/openapi.json                   | 397 +++++++++++++++++++++
 packages/api-client/src/schema.d.ts                | 122 +++++++
 packages/scene-engine/src/cost.ts                  |  89 ++++-
 packages/scene-engine/src/index.ts                 |   1 +
 packages/scene-schema/src/index.ts                 |   4 +
 packages/scene-schema/src/scene.test.ts            |  28 ++
 seed/catalog.json                                  |  16 +-
 22 files changed, 1549 insertions(+), 161 deletions(-)
```

After review fixes:

```text
 apps/api/prisma/schema.prisma                      |  51 +++
 apps/api/prisma/seed/catalog.ts                    |   5 +
 apps/api/src/assets/vendor-assets.controller.ts    |   3 +
 apps/api/src/catalog/catalog.module.ts             |   2 +
 apps/api/src/catalog/dto/product-query.dto.ts      |   8 +-
 apps/api/src/catalog/dto/product.response.ts       |  22 +-
 apps/api/src/catalog/dto/vendor-product.dto.ts     |  15 +-
 apps/api/src/catalog/products.service.ts           |  33 +-
 apps/api/src/catalog/vendor-products.controller.ts |  27 +-
 apps/api/src/messaging/messaging.service.ts        |   7 +-
 apps/api/src/rooms/designs.service.ts              |  36 +-
 apps/web/src/i18n/locales/en.json                  |  31 ++
 apps/web/src/i18n/locales/tr.json                  |  31 ++
 .../web/src/pages/vendor/VendorProductEditPage.tsx |  73 +++-
 apps/web/src/vendor/products.api.ts                |  40 +++
 packages/api-client/openapi.json                   | 397 +++++++++++++++++++++
 packages/api-client/src/schema.d.ts                | 122 +++++++
 packages/scene-engine/src/cost.ts                  |  76 +++-
 packages/scene-engine/src/index.ts                 |   1 +
 packages/scene-schema/src/index.ts                 |   4 +
 packages/scene-schema/src/scene.test.ts            |  28 ++
 seed/catalog.json                                  |  17 +-
 22 files changed, 1003 insertions(+), 26 deletions(-)
```

The main controller decreased from 387 changed lines to 27; the vendor page from 187 to 73; the catalog seed from 135 to 5. `seed.ts` has no remaining diff. `git diff --check` passed. No commit was made.
