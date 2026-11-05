# CV2-16b1a — Surface apply path, minimal provenance and credits, generic paint palette

Status: SPEC rev 3 (2026-11-02); §10 order corrected after the code review (rehearsal after G-R1). Rev 2 + architect re-review (6 changes, §12b). Rev 1 + architect review (APPROVE WITH CHANGES: 2 blockers, 11 required, nits; all folded in and
re-checked against the code) + owner answers of 2026-11-02 (§0). Docs only. Resolution table: §13.
Slice 1a of track 16b plus the minimal 16h of `CV2-16-catalogue-completion-plan.md` (rev 2, 0b/0b2). ClickUp z8tj1hu16q, z8tj1hpghm.
Base `origin/main` dee0643a. **Depends on CV2-16a W0a** (overlays, `sources-cv216.json`, `boya` rule, visibility rule). Wave W1a of 16i.
Size M. Result: 60 paint colours sold by Renoda Stüdyo: listed, priced per litre as "tahmini", in the design cost, quote request on.

## 0. Decisions in force
- Owner 0a/0b: generic HEX palette on one shared CC0 plaster map; no brand colour codes; sellable = listing + quote request, price
  "tahmini", in the design cost; no cart or payment.
- Owner 2026-11-02 (after rev 1): **quote requests for Renoda Stüdyo are answered by the owner (Ulaş)**: his access is bound to the
  vendor and `inquiry` is switched on as a runbook step after W1a is live (no migration, no user id in the repo); "Tahmini" for every
  importer-bound vendor; plaster relief on all LITRE products (vendor paints too, normalScale ≈ 0.15, one screenshot); `RS-001…RS-060`
  are our own palette codes, documented as not brand codes; band 250–550 TRY/L accepted, the owner signs the sample sheet.
- Plan 16b: separate SURFACE record schema and apply module on the 05f primitives; shared `surfaceSpecSchema`/`surfaceReadiness`; one
  transaction for product + spec + images + provenance; keys `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`; URL from the target's
  public base; the 05f strict-profile inputs untouched.

## 1. Verified facts (dee0643a)
| Fact | Where |
|---|---|
| `surfaceSpecSchema` (zod 4.6.1): targets 1–3 unique; M2/LITRE; repeat 0.05–5 m; LITRE needs `paintHex` and coverage 1–30, no map URL; `paintCode` ≤ 40; coats 1–3 | `apps/api/src/catalog/surface-spec.ts:11-60` |
| `surfaceReadiness` is pure; `surfaceCategoryEligibleSql` has **three** interpolations (category id twice, `SURFACE_ROOT_SLUG` once) | `surface-readiness.ts` |
| API, worker, catalog-manifest all pin zod 4.6.1; API and worker depend on `@keyif/catalog-manifest` (tsup subpaths) | `package.json` files |
| SURFACE DB guards: deferred spec-consistency trigger, `products_surface_commercial`, `surface_spec_paint_shape`, `surface_spec_ranges`, object-only parents | `20261027213000_surface_integrity_on_specs` |
| `catalog_source_products` has `CHECK (source IN ('abo','renoda-fixture','renoda-sam3d'))` and `CHECK (product_key ~ ('^' \|\| source \|\| ':family:[a-f0-9]{32}$'))` (Postgres default names) | `20261028090000_catalog_import_provenance:19-22` |
| Batch kind CHECK = `SEED, BULK_ABO, FAMILY_ATTACH, DEACTIVATE, REACTIVATE`, replaced with an exactly-one `pg_constraint` assertion; batch sha columns NOT NULL | `20261030090000_catalog_family_provenance:11-19` |
| `referencingColumns` throws `reference_scan_unsupported` for any composite FK; `catalog_source_families` references `catalog_source_products` by a composite FK | `rollback.ts:48-68`, `schema.prisma` (`catalog_source_families_source_key_anchor_fkey`) |
| `rollback()` calls `batch(client, input)` with the default `SEED_BATCH_KINDS`; `changeStatus` finds bound products through `catalog_source_models`; `childReferenced` ignores only `catalog_source_models`/`catalog_source_images`; `PURGE_KEY` accepts only `products/<uuid>/…` | `rollback.ts:113-128, 148-245, 96-112, 271` |
| 05f primitives: `transaction()`, `insert()` with column contracts, `uploadObjects`/`putVerified` (`CACHE_CONTROL` immutable), public HEAD preflight (no key-shape rule in `publicVerifier`), halt latch in `system_settings` | `apply.ts`, `upload.ts`, `bulk.ts:236-272`, `public-http.ts:122-145`, `bulk-latch.ts` |
| Profiles: `e2e` = `keyif_catalog_e2e`, `local-catalog` = `keyif_catalog`, live-class `keyif`/`keyif_restore_rehearsal`; `REHEARSAL_KINDS = bulk, attach` | `profile.ts:44-160` |
| Importer vendors: placeholder user (unusable password), `contact_prefs {"inquiry": false}`; the profile PATCH (description, contact prefs) is `ownerOnly`; password reset and team invites exist | `apply.ts:15-30, 310-336`, `vendor-profile.controller.ts`, `auth.controller.ts:154`, `vendor-team.controller.ts` |
| Paint render: LITRE → colour `paintHex`, no maps; cost litres = ⌈area × coats / coverage, 0.1⌉ | `RoomShell.tsx:88-104`, `cost.ts:162` |
| Public list: an absent `kind` lists both kinds; no web or mobile client sends `kind` today | `products.service.ts:89-90`, `web/src/catalog/catalog.api.ts:41` |
| Credits read only models/images; `CREDIT_SOURCES` = 3 legacy sources; `?source=` validated against it | `credits{,.service}.ts`, `credits.controller.ts` |

## 2. Scope
In: shared surface rules; surface record schema, frozen set and plan; migration M4; worker `--kind surface`; hardened `scratch` profile;
16h-min (texture provenance, credits); paint palette, thumbnails, shared plaster map; "tahmini"; default-listing change; wrapper.
Out: textured maps and the encoding decision (1b), colourway variants (1b), 16f hide/search, NVIDIA/Poly Haven (16c/1c), the 16-0 script.

## 3. Shared surface rules — `packages/catalog-manifest/src/surface-spec.ts` (subpath `./surface-spec`)
- Moved verbatim from the API: `surfaceSpecSchema`, `surfaceSpecProblem`, `surfaceReadiness`, `SurfaceFailure`, `SurfaceReadinessInput`,
  `SURFACE_ROOT_SLUG`. New: `SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS`, four strings around **three** slots (id, id, root slug), so the root
  slug stays a bound parameter in both users.
- API `surface-spec.ts`/`surface-readiness.ts` re-export them and keep the Nest/Prisma parts; `surfaceCategoryEligibleSql(id)` =
  `Prisma.sql(PARTS, id, id, SURFACE_ROOT_SLUG)`. Existing specs and `surface-parity.e2e.ts` unchanged and green.
- Worker joins the parts with `$1, $1, $2`.
- Tests: API exports `===` shared objects; API and worker verdicts identical for every category of the S3 chain fixture
  (`test/fixtures/chain-head.sql`); one zod instance (`pnpm why zod` shows only 4.6.1; a test parses a shared schema result with the API's
  `z` and checks `instanceof z.ZodType`).

## 4. Surface records — `packages/catalog-manifest/src/surface-import.ts` (subpath `./surface-import`)
- `SurfaceSetSchema` (strict): `{schemaVersion 1, setId "cv216-w1a-paint", vendorSlug "renoda-studyo", records[]}`.
- `SurfaceRecordSchema` (strict): `source` (a row of `sources-cv216.json`), `assetId` `^[a-z0-9-]{1,64}$`, `productKey =
  <source>:<assetId>`, `categorySlug` (material leaf of `mergedCanonicalLeaves()`), `nameTr` ≤ 120, `descriptionTr` ≤ 600, `materials`,
  `colours`, `styleTags` (fixed lists, §7), `spec` (input of the shared schema), `price` (TRY, multiple of 50), `images` (one
  `{role thumbnail, sha256, bytes, 512, 512, webp}`), `textures` (`{slot, shared, sha256, bytes?, ext?, source, assetId, licence}`),
  `licence`. `recordSha256 = sha256(stableJson(record))`.
- Identity (`uuid5`): product `surface:<productKey>:product`, image `…:image:<sha>`, texture `…:texture:<slot>`, source product
  `…:source`; slug `seedSlug(nameTr, productKey)`; keys `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`; URL `publicUrl/key`.
- **Frozen set**: `generate` writes `packages/catalog-manifest/data/surface-set-cv216-w1a.json` (records incl. thumbnail shas), committed and
  pinned in code (`SURFACE_SET_PINS.w1a = {setSha256, verifyReportSha256}`; the `generate` mode rewrites exactly that line, like
  `SEED_METADATA_PIN`). `verify` refuses an unpinned set; thumbnails are rebuilt by `generate` only.
- `planSurfaceImport(snapshot, set)` (pure), per record:
  - NOOP: a `catalog_source_products` row for `(source, product_key)` exists, is bound to the expected product id, and its
    `record_sha256` equals the record's. Live product columns are **never** compared (owner/admin edits win).
  - CONFLICT (skipped, reported): bound with another `record_sha256` (`source_revision_changed`) or another product (`binding_inconsistent`);
    `id_taken`, `slug_taken`.
  - BLOCK: `source_not_allowed`, `licence_mismatch`, `category_not_material_leaf`, `category_ineligible`, `spec_invalid:<field>`,
    `price_invalid`, `vendor_unbound`.
  - CREATE otherwise. `planSha256 = sha256(stableJson(plan))`.

## 5. Migration M4 `20261102130000_catalog_surface_provenance` (additive; `SET LOCAL lock_timeout = '10s'`; inverse in `--|` lines)
1. Batch kinds: drop/re-add `catalog_import_batches_kind_check` with `'BULK_SURFACE'` added + the exactly-one assertion (pattern
   `20261030090000`).
2. `catalog_source_products` (one `DO $$` block, no guessed names):
   - Look up the existing CHECKs in `pg_constraint` (`conrelid = 'catalog_source_products'::regclass`, `contype = 'c'`) by `conkey`: the
     one on `{source}` and the one on `{source, product_key}`. RAISE unless there is exactly one of each and their names are the Postgres
     defaults `catalog_source_products_source_check` and `catalog_source_products_check`; then `EXECUTE format('ALTER TABLE … DROP
     CONSTRAINT %I', <found name>)` for each. (Postgres deparses `IN` as `= ANY (ARRAY[…])`, so no assertion matches on the text.)
   - Add `catalog_source_products_source_check CHECK (source IN ('abo','renoda-fixture','renoda-sam3d','renoda-paint','ambientcg',
     'polyhaven'))`. Only the three surface sources of 1a/1b/1c; 16c widens for its object sources (`renoda-blender`, `nvidia-simready`).
   - Add `catalog_source_products_key_check CHECK ((source IN ('abo','renoda-fixture','renoda-sam3d') AND product_key ~ ('^' || source ||
     ':family:[a-f0-9]{32}$')) OR (source IN ('renoda-paint','ambientcg','polyhaven') AND product_key ~ ('^' || source ||
     ':[a-z0-9-]{1,64}$')))`.
   - `ADD COLUMN record_sha256 TEXT CONSTRAINT catalog_source_products_record_sha256_check CHECK (record_sha256 IS NULL OR record_sha256 ~
     '^[a-f0-9]{64}$')` (NULL for all existing rows).
   - Postcondition (by name and `conkey`): exactly `catalog_source_products_source_check` (conkey `{source}`),
     `catalog_source_products_key_check` (conkey `{source, product_key}`) and `catalog_source_products_record_sha256_check` (conkey
     `{record_sha256}`); no other CHECK whose `conkey` touches `source` or `product_key`. Else RAISE.
3. Table `catalog_source_textures` (`id` PK; `batch_id` FK batches RESTRICT; `source_product_id` FK `catalog_source_products` RESTRICT;
   `slot` CHECK color|normal|roughness|thumbnail; `variant_key` NULL in 1a; `shared` bool; `sha256` CHECK hex64; `object_key`;
   `product_image_id` UNIQUE FK `product_images` ON DELETE CASCADE; `source` CHECK in the three surface sources; `asset_id`, `licence_id`,
   `licence_url`, `author`, `source_url`, `changes` NOT NULL; `created_at`; CHECK `shared = (object_key IS NULL)`; CHECK thumbnail ⇒
   image id), unique index `(source_product_id, slot, COALESCE(variant_key,''))`, index on `batch_id`. Prisma model `CatalogSourceTexture`,
   `CatalogSourceProduct.recordSha256`.
Inverse (only when no surface row exists; asserted): drop the table and the column; drop the two new CHECKs by name and re-add the old
source and key CHECKs under their default names; re-add the old kind CHECK. The S3 row contract (`run-migration-chain.cjs`, `chain-head.sql`) gains: unknown source refused; `renoda-paint:x` accepted;
`abo:abc` refused; `renoda-paint:family:…` refused.

## 6. Worker: `apps/worker/src/catalog-import/surface.ts` + `surface-cli.ts` (`--kind surface`)
- Modes as `bulk-cli.ts`: `generate` (offline, paint only; refused with any live-class profile and by the wrapper), `verify` (offline:
  pins, schema, allow-list, every object's bytes; writes `out/verify.json`, whose sha must equal the pinned `verifyReportSha256`),
  `snapshot`, `plan`, `upload`, `apply`, `report`, `deactivate | reactivate | rollback (--batch ID | --wave)`.
- **Batch row** (`kind 'BULK_SURFACE'`), columns repurposed for this kind (documented in `surface.ts` and the runbook):
  `selection_sha256` = frozen set sha and `report_sha256` = its verify-report sha (together the **wave identity**; they do not move when
  `sources-cv216.json` grows); `manifests_sha256` = `sources-cv216.json` sha; `registry_sha256` = `seed-import-defaults-cv216.json` sha;
  `upload_plan_sha256` = object-list sha; `metadata_sha256` = palette file sha; `counts` `{create, noop, conflict, canary}`.
- **Reuse, generalised**: `transaction`; `insert` with a per-kind contract map: the global `INSERT_COLUMNS` gains only
  `product_surface_specs` and `catalog_source_textures`; the surface path writes `catalog_source_products` through its own contract key
  `catalog_source_products:surface` (`id, batch_id, source, product_key, product_id, record_sha256`), so seed/bulk/attach inserts
  without `record_sha256` keep passing (`insert_columns_changed` stays meaningful for them); `uploadObjects` + probe; `preflightObjects(keys)` extracted from
  `preflightBulkChunk`; latch with a prefix parameter (`catalog_import.surface_halted.<selection>.<report>`); the vendor-creation helper of
  `apply.ts` (only when the vendor is absent, e.g. a scratch DB).
- **Apply**: `--yes`, plan sha, tool commit; chunks of 25, chunk 0 = canary, later chunks need `--after-canary` of an APPLIED canary of the
  same wave; HEAD preflight before BEGIN; in each chunk transaction: latch, locked re-plan of the chunk keys (`plan_stale`), then per
  CREATE record: `products` (ACTIVE, SURFACE, TRY, price, 1 × 1 × 0.01, anchor = first target, fixture NONE, stock/min/lead NULL),
  `product_surface_specs`, `product_images`, `catalog_source_products` (with `record_sha256`), `catalog_source_textures`; readiness by the
  shared `surfaceReadiness` + eligibility SQL (fail → chunk rolls back, `surface_not_ready`); `moderated_version = content_version`
  (pre-reviewed by the signed sample sheet, as `apply.ts:497`). The deferred trigger checks product + spec at COMMIT.
- **Kill switch / rollback** (`rollback.ts`):
  - `SURFACE_BATCH_KINDS = ['BULK_SURFACE']`; `rollback()` and `changeStatus()` take `kinds` and pass them to `batch()` on every call
    (no default use for this kind).
  - `changeStatus` for this kind binds products through `catalog_source_products` (models for the others, unchanged).
  - `rollback` for this kind: first `DELETE FROM catalog_source_textures WHERE source_product_id = $1` explicitly (no FK scan of
    `catalog_source_products`, which stays **out** of `MINIMUM_REFERENCES`: its composite FK from `catalog_source_families` would make
    `referencingColumns` throw for every rollback); then the source product, images, product. Ignore lists: `products` +
    `product_surface_specs` (also added to `MINIMUM_REFERENCES.products`); `childReferenced(product_images)` + `catalog_source_textures`.
    Any other reference (design, favourite, inquiry, variant) retains the product, batch stays APPLIED.
  - `product_surface_specs` is never deleted explicitly: it goes by `ON DELETE CASCADE` with the product, and the delete guard and the
    deferred consistency trigger then pass (`20261027213000_surface_integrity_on_specs:128-181`).
  - `--purge-objects`: refused for this kind (its keys are content-addressed and may be shared by later waves; 1b decides object
    deletion separately from image-row deletion) and refused on the `scratch` profile.
- **Profile `scratch`** (`profile.ts`): database from `CATALOG_IMPORT_SCRATCH_DB`, must match `^keyif_cv216_scratch_[a-f0-9]{8}$`;
  loopback, 5432, bucket `keyif-catalog`, local public-URL rules; not live-class; refused when `CATALOG_IMPORT_LIVE`,
  `CATALOG_IMPORT_REHEARSAL` or `NODE_ENV=production` is set. A pinned test: the regex never accepts `keyif`, `keyif_catalog`,
  `keyif_catalog_e2e`, `keyif_mobile*`, `keyif_editor`, `keyif_restore_rehearsal`, `cv216_<hex>` (16a runner names).
- `REHEARSAL_KINDS` + `surface`. Wrapper `infra/catalog-import.sh`: `--kind surface` with the bulk rules; refuses `--profile scratch`,
  `generate` and `--purge-objects`.

## 7. Paint palette (data + generate)
- `packages/catalog-manifest/data/paint-palette-cv216.json` (pinned): `{schemaVersion 1, revision, sharedMap {source "ambientcg",
  assetId, normalSha256, roughnessSha256, licence}, codeNote: "RS-NNN are Renoda Stüdyo palette numbers, not a manufacturer's colour
  code", colours [{key, code "RS-001"…"RS-060", hex, nameTr, family, styleTags}]}`. 60 colours: whites/off-whites 10, beige/earth 10,
  greys 10, blues 8, greens 8, warm 10, deep 4. Tested rules: unique key, code, hex; CIEDE2000 ΔE ≥ 4 pairwise; generic Turkish names,
  `hasBrandToken` false, no manufacturer name or code; `family` from: beyaz, kırık beyaz, krem, bej, kahverengi, gri, antrasit, siyah,
  mavi, lacivert, yeşil, haki, sarı, hardal, turuncu, kiremit, kırmızı, bordo, pembe, mor.
- Shared map: one ambientCG `PaintedPlaster*` asset chosen in step 0, downloaded by hand (1K), normal + roughness as PNG ≤ 1024 px;
  shas pinned; committed under `apps/web/public/textures/paint/` with a licence note.
- Record per colour (`source renoda-paint`, `assetId = key`): name "İç Cephe Boyası – <nameTr>"; description "Su bazlı, mat iç cephe
  boyası. Yaklaşık 10 m²/L, 2 kat. Fiyat tahminidir; kesin fiyat için teklif isteyin. Renk kodu Renoda Stüdyo paletine aittir."; materials
  ["boya", "su bazlı boya"]; colours [family]; ≤ 3 style tags (modern, minimal, iskandinav, sıcak, doğal, klasik, çağdaş, endüstriyel);
  spec `{targets [WALL, CEILING], LITRE, repeat 1 × 1, paintHex, paintCode = code, coverage 10, coats 2}`; category `boya`.
- Price: `round50(min + (max − min)·(1 − L*/100))`, clamped to `unitBands.boya` (LITRE 250–550), L* = CIELAB lightness. Sample sheet
  (60 swatches, names, codes, prices on one page) signed by the owner before G-R1.
- Thumbnail 512 × 512 WebP q85 (`sharp`): hex × `(0.85 + 0.15·max(0, n·l))` with the shared normal map and a fixed light. Determinism:
  `generate` run twice on the same machine gives identical bytes (test); the committed set pins the shas; no cross-architecture pin.
- Texture rows: `normal`, `roughness` (`shared`, ambientcg, CC0, "resized to 1024 px"); `thumbnail` (object, image id, `renoda-paint`,
  `LicenseRef-Renoda`, licence_url = `https://renoda.app/credits`, "rendered from the hex and the shared map").

## 8. API, web and mobile
- **Renderer** (`RoomShell.tsx`): every LITRE product uses the shared normal (normalScale 0.15) and roughness maps from `/textures/paint/`,
  repeated per metre; colour stays `paintHex`. One before/after screenshot of a vendor paint in the validation doc.
- **Credits (16h-min), backward compatible**: `forProduct` keeps `models` and adds `textures: TextureCredit[]`; `catalog()` keeps
  `groups` (models only, unchanged) and adds `textureGroups` (`{source, licenceId, licenceName, licenceUrl, attribution, productCount}`);
  `?source=` enum unchanged. Credited texture sources: `ambientcg` (later `polyhaven`); `renoda-*` rows are not credited. DTOs, api-client,
  web credits page and mobile `app/credits.tsx` ("Dokular ve malzemeler") updated; same whitelist and safe-URL rules as models.
- **"Tahmini"**: list/detail responses gain `priceIndicative` = vendor is importer-bound (`EXISTS catalog_import_vendors`), so also the
  ABO products of Renoda Açık Katalog. Web card, product page, editor cost lines; mobile card and page. SURFACE units ("/L", "/m²") shown
  where a view lacks them (each view checked first).
- **Default listing**: the web catalogue grid and the mobile catalogue list send `kind=OBJECT` when no category and no search text is set.
  Paints are reached through Yüzey Malzemeleri → Boya (`boya` is an existing leaf, not gated by the 16a visibility rule), the
  wall/ceiling picker, search, or `kind=SURFACE`.
- **Owner binding endpoint** (for the quote request, owner answer): `POST /admin/vendors/:id/bind-owner {email}` in
  `admin-vendors.controller.ts`.
  - Superadmin only: `@AdminAreas('admins')` on a POST (only `SUPER_ADMIN` holds `admins` with write; `ANALYST` is read-only,
    `admin-access.ts:14-36`); a test also refuses `VENDOR_OPS` and `MODERATOR`.
  - Allowed only for an importer-bound vendor (`catalog_import_vendors.vendor_profile_id = :id`, else 409 `VENDOR_NOT_IMPORTED`) whose
    owner user still has the pinned placeholder e-mail of that vendor (`seed-import-defaults.json` `vendors[].email`, e.g.
    `renoda-studyo@renoda.invalid`; else 409 `VENDOR_ALREADY_BOUND`).
  - `email` normalised `lower(trim())`; a case-insensitive collision with any user (incl. soft-deleted) → 409 `EMAIL_TAKEN`.
  - One transaction: update the owner user's e-mail (`emailVerified` false; the reset sets it true, `auth.service.ts:433`), audit row (`AuditService.record`, action
    `vendor.bind_owner`, before/after e-mail), then the existing `forgotPassword(email)` flow sends the reset mail.
  - No user id in the repo; the vendor id comes from the admin vendor page.
- **Quote request**: no other code; inquiry is switched on by the owner (§10 step 7).

## 9. Tests (writes only to `keyif_cv216_scratch_<hex>`; never to `keyif_catalog_e2e`, `keyif_catalog`, `keyif_mobile*`, `keyif_editor`)
1. Unit: §3 parity and verdict tests; record schema, identity, frozen-set pins, plan classes (fixture per code, NOOP by record sha with an
   edited live price still NOOP); palette rules; thumbnail double-run; `scratch` profile accept/refuse; insert contracts; latch prefix;
   `rollback`/`changeStatus` per kind with explicit `kinds`; M4 source list = legacy sources + the `renoda-paint`/`ambientcg`/`polyhaven` rows of `sources-cv216.json`; seed/bulk/attach inserts
   still pass the global contract; existing seed/bulk/
   attach tests unchanged.
2. Runner `apps/worker/test/run-catalog-surface.cjs` (pattern `run-catalog-bulk.cjs`): creates the scratch DB with `prisma migrate deploy`
   + bootstrap, MinIO bucket `keyif-catalog`; drops the DB at the end. Before the surface phases it applies a **seed fixture batch and a
   bulk batch with a family** (so `catalog_source_families` exists) and later rolls the surface batch back with it present (no
   `reference_scan_unsupported`). Phases: verify → plan (60 CREATE) → upload → canary → `--after-canary` → report → plan (60 NOOP) →
   `deactivate --wave` (60 INACTIVE; apply refused `surface_halted`) → `reactivate --wave` → `rollback --batch` canary (rows gone; a
   design-referenced product retained) → re-apply. Faults (rolled back): spec missing (COMMIT refused), `boya` HIDDEN (`surface_not_ready`),
   unknown source insert (CHECK refused), latch mid-run. M4: fingerprint of all pre-existing rows equal before/after on a read-only clone
   of `keyif_catalog`; the 05h rehearsal copy is the authoritative gate.
3. API e2e: the runner starts the API on 3101 (Redis DB 6) with the scratch `DATABASE_URL` and **asserts it is not
   `keyif_catalog_e2e`**; list/detail (`kind`, `priceUnit LITRE`, `priceIndicative`), default list without `kind` from the web client
   shows no paint, `kind=SURFACE` shows 60, credits `textureGroups` + per-product `textures`, `groups` unchanged, INACTIVE paint absent.
4. Bind-owner e2e on the scratch DB (API 3101): success (e-mail changed, audit row, reset token created); collision (case-insensitive)
   refused; non-importer vendor refused; already-bound vendor refused; non-superadmin roles refused.
5. Playwright web 5274 → API 3101, desktop and mobile viewport: wall picker Catalog tab lists paints with swatch, "/L", "Tahmini"; applied
   paint shows the relief; cost = ⌈area × 2 / 10, 0.1⌉ × price; quote button visible once inquiry is on; after `deactivate` a saved design
   falls back to its library preset. Mobile unit tests for the label; one phone check on the LAN dev build.

## 10. Live wave W1a (16i, `CV2-05h-ops-runbook.md`)
1. G-D1: this PR (M4, API, web, worker image) after 16a W0a **and** W0b are live; backup, restore rehearsal, `migrate deploy` rehearsal
   with the M4 fingerprint check; deploy.
2. Read-only facts: both images live; the CHECK names and `conkey` of `catalog_source_products` (expected
   `catalog_source_products_source_check`, `catalog_source_products_check`; on the rehearsal copy before M4, on live after M4 the three
   new names); `boya` ACTIVE with rule WALL+CEILING; `renoda-studyo` bound in `catalog_import_vendors`; no
   collision with the 60 ids/slugs.
3. Mac: `generate` (set committed and pinned in the PR), `verify`; owner signs the sample sheet. scp the scratch directory via the
   owner's SSH pane (sha-verified).
4. Server: `verify`, `plan --kind surface` (60 CREATE). **Plan only**: nothing is in R2 yet, and every apply (rehearsal included) HEADs the
   thumbnails through `https://assets.renoda.app` first.
5. G-R1: `upload` (60 thumbnails, < 3 MB); `curl -I https://assets.renoda.app/catalog/surfaces/…` (200 + length) and the report's HEAD check.
6. G-B1: rehearsal on `keyif_restore_rehearsal` (after G-R1): plan, apply canary + `--after-canary`, report, `deactivate --wave`, `reactivate --wave`,
   `rollback --wave`; drop the copy.
7a. G-A1: fresh dump; canary; phone check; `--after-canary`; `report`; 16-0 audit. Commands: `CV2-05h-ops-runbook.md` §10.
7. **Owner binding** (owner go recorded in the validation doc): a superadmin calls `POST /admin/vendors/<renoda-studyo id>/bind-owner`
   with the owner's mailbox; the owner sets a password from the reset mail, then in his own vendor profile switches **inquiry on** and
   sets the description (16a §10). Optionally he invites his main account to the team (V19). Consequence: the vendor/user fingerprint
   changes, so a rollback of the 05b SEED batch keeps the vendor and user (`rollback.ts:210-228`); products follow the normal rules.
   Verify: a quote request from a test user reaches the owner.
- **Rollback**: `deactivate --kind surface --wave` (INACTIVE + latch; designs fall back), verify, `rollback --wave` only if the rows must go;
  R2 objects stay (listed, deleted only on the owner's go); INACTIVE products leave `/credits`; code rollback: deactivate first, M4 stays.

## 11. Acceptance
- On live: 60 ACTIVE SURFACE products in `boya` by Renoda Stüdyo; each with one LITRE spec (hex, `RS-NNN`, coverage 10, coats 2, no maps),
  one 512 px WebP under `catalog/surfaces/renoda-paint/…`, a source product with `record_sha256`, three texture rows, BULK_SURFACE batches;
  prices multiples of 50 in 250–550 TRY/L per the formula.
- **Sellable** (owner definition): listed (Yüzey Malzemeleri → Boya, search, wall/ceiling picker; not in the default object grid), priced
  "tahmini" per litre and in the design cost, and a quote request reaches the owner.
- `/credits` shows the ambientCG texture group, model groups unchanged; relief renders on desktop and touch.
- Re-plan all NOOP; kill switch and rollback as §9 with seed/bulk/family batches present; no 05b/05f/attach row or input changed.
- Evidence in `CV2-16b1a-validation.md`.

## 12. Open questions
None blocking. The owner provides the mailbox for step 7 at that time.

## 12b. Architect re-review (rev 2 → rev 3)
| # | Finding | Resolution |
|---|---|---|
| 1 | Text assertion cannot match deparsed `IN` | §5.2 postcondition by name and `conkey` |
| 2 | No guessed names | §5.2 lookup by `conkey`, RAISE on unexpected names, drop by found name; §10 step 2 facts |
| 3 | Insert contract per kind | §6 `catalog_source_products:surface` contract |
| 4 | Surface key branch limited | §5.2 `renoda-paint`, `ambientcg`, `polyhaven`; 16c widens |
| 5 | Owner binding by endpoint | §8 bind-owner endpoint, §9.4 e2e, §10 step 7 |
| 6 | Spec row deletion | §6 cascade sentence |

## 13. Architect review (rev 1 → rev 2)
| # | Finding | Resolution |
|---|---|---|
| B1 | `catalog_source_products` source/key CHECKs | §5.2 (union lists, exactly-one assertion, inverse, S3 cases) |
| B2 | composite FK breaks the reference scan; ignore lists; `batch()` kinds | §6 kill switch / rollback; runner with families (§9.2) |
| 3 | stable wave identity | §6 batch row (frozen set + verify report; column repurposing stated) |
| 4 | NOOP by record sha, never live columns | §4 plan, §5.2 `record_sha256` |
| 5 | scratch profile hardening, wrapper, purge, rehearsal kind | §6 profile and wrapper |
| 6 | three SQL slots, verdict parity, one zod | §3 |
| 7 | committed, pinned set; thumbnail determinism | §4 frozen set, §7 |
| 8 | listing impact | §8 default listing, §9.3 |
| 9 | credits back-compat, Renoda licence URL | §8 credits, §7 texture rows |
| 10 | sellable per owner answer | §0, §10 step 7, §11 |
| 11 | tests: families present, CHECK refusal, API DB assertion | §9.2, §9.3 |
| Nits | source CHECK on textures; shared R2 objects vs image delete; HEAD/bucket key rules; `generate` never live | §5.3, §6 purge, §1, §6 modes |
