# CV2-05v-2 … 05v-6 — Wave 2: ABO siblings attached to their anchor as family variants

ClickUp z8tj1hpghp (subtask 4). Date 2026-10-29. **Revision 3** (rev 2 applied the architect review appended at the end; rev 3 records the owner answers of 2026-10-29: see "Owner answers" and "Rev 2 changes"). Base: `origin/main` at
`f014441` (PR #33 merged, so catalog-next, the CV2-03r surface integrity, CV2-12 mount rules and the CV2-14a re-pin are in; the later Renoda logo PR #32 touches no file named here; rev 1 was written on `8bd26d5`). Spec only: no code, DB, server or R2 action was performed
for it. Every code claim below was read in that tree (anchors in Appendix A); planned files are marked **new**.

Owner decisions this spec builds on: OD-1 = variants (siblings are members of the anchor's family, not separate cards), OD-2 = anchors
first / siblings later, OD-3 = new siblings wait while the anchor is INACTIVE (all 2026-10-28), waves 1 and 2 approved 2026-10-29.
Live writes remain owner-gated (backup, `migrate deploy`, R2 upload, apply).

**Relation to `CV2-05v-product-variants.md` rev 2.** Rev 2 stays the background (option analysis A/B/C, D1, DTO prose, risks). This
document is the executable plan for wave 2 on the real tree. Where the two differ, **this one wins**; section 1.2 lists every
difference and why. Rev 2's unchanged contracts are restated in short form so an implementer does not need to cross-read.

## 0. Summary

1. **Wave 2** = about 2,700 sibling models (717 siblings of the 212 seeded families + about 2,009 siblings of the new families;
   minus gate failures) become ordinary `Product` rows that are **members of the anchor's `ProductFamily`** (D1 of rev 2). A placed
   item references the sibling by its own `productId`; swapping variants in the editor is a guarded `replaceItem`. No scene schema
   change, no engine change, no change to the asset version domain, no rewritten existing row.
2. **05v-1 (tables) is done**; the work left is six things: the public read contract that collapses a family to one card
   (05v-2, with the write-side guards split out as 05v-2c), web (05v-3), mobile (05v-4), option labels/prices/names (05v-5), importer provenance + planner + apply/rollback
   (05v-6), and the live operation (05v-7, owner-gated, outside this spec's implementation scope).
3. **The hard invariant is "no duplicate cards".** Siblings are ACTIVE products and appear in every listing the moment they are
   inserted. Therefore the collapse code (05v-2a + 2b) must be live **before** the first attach, proved mechanically by a capability probe of the *running* API (A1, section 11), and the API image must never be rolled
   back below 05v-2 while attached members are ACTIVE.
4. **Three defects in the tree that rev 2 did not see** (section 1.2) are fixed inside this plan because wave 2 would otherwise
   break them: the public credits join (CC BY attribution would show the wrong product), the seed importer's re-plan (would report
   `family_has_unseen_child` for every anchor), and the importer rollback/kill switch (assume one model per product and one
   `SEED` kind).
5. Delivery: **twelve reviewable implementation parts** (05v-1b, 2c, 2a, 2b, 3a, 3b, 3c, 4, 5, 6a, 6b, 6c), then the owner-gated live operation 05v-7, as a stacked set of PRs on
   `integrate/catalog-next` or its successor on `main` (section 2).
6. The ten owner questions are all answered (section "Owner answers"); the one open question is Q-S1 in the follow-up spec `CV2-05v-8-canonical-urls.md`. Nothing blocks starting 05v-1b, 05v-2c, 05v-5 or 05v-6a.

## 1. Verified state

### 1.1 What exists and what does not

| Area | Fact in the tree |
|---|---|
| Families (05v-1, done) | Migration `20261029110000_product_families`: `product_families(id, vendor_id)`, `product_family_members(product_id PK, family_id, label, axis, colour_hex, is_default, sort_order)`, enum `FamilyAxis {COLOUR SIZE COLOUR_SIZE OTHER}`, CHECKs, `product_family_members_one_default` partial unique index, deferred trigger `product_family_members_object_only` (OBJECT, not bundle, vendor equals family vendor), `products_vendor_immutable_trg`. Pure helpers in `apps/api/src/catalog/product-families.ts` (`isAcceptableFamilyLabel`, `familyMemberProblem`, `FAMILY_CONSTRAINTS`, `FAMILY_MAX_MEMBERS = 40`). Runner `apps/api/test/run-product-family.cjs`, db-check `apps/api/test/product-family.db-check.ts`. **No API, web, mobile, importer or seed code reads or writes these tables.** `FamilyAxis` has no `MOUNT` yet (CV2-12g adds it by forward migration). |
| Public catalogue | `ProductsService.list` (raw SQL, `PUBLIC_WHERE`), `cardsByIds` (no `takenDownAt` predicate, no `kind` predicate), `editorBatch`/`toEditorProduct`, `detailBySlug`; cards also from `HomeService` (`NEW_ARRIVALS` at `home.service.ts:164-174`), `VendorsPublicController` (48 newest), `FavoritesService.list`, "other from vendor" (`products.service.ts:430-434`). `CategoriesController.tree` rolls scalar counts up (`categories.controller.ts:86-93`). Routes `GET products`, `GET products/batch`, `GET products/:slug` (`products.controller.ts`). |
| Editor | `replaceItem` (`editor.store.ts:1990-2084`): keeps pose, `allowedAnchorsOf` check, wall re-flush, `pinnedHeight`, surface/recess re-support, guests carried or refused as a whole, one `commit`, `variantId: null`, `assetVersion` from the product. It does **not** call `wallMountRefusal` (CV2-12a) although `addItem` (`:1810`) and `capturedReplaceRefusal` (`:762`) do. Tint `VariantSheet` at `StyleSheets.tsx:1480`, opened from `EditorShell.tsx:281`. |
| Importer | Only the **SEED** kind exists. `catalog_import_batches.kind CHECK IN ('SEED','DEACTIVATE','REACTIVATE')`. `catalog_source_models` has `source_product_id → catalog_source_products` and **no `product_id`**. `catalog_source_products` is UNIQUE `(source, product_key)` and UNIQUE `product_id`. `apply.ts` is one transaction under `pg_advisory_xact_lock(hashtext('catalog-import'))`; `rollback.ts`/`changeStatus` only accept `kind = 'SEED'` and walk `catalog_source_products`. `planSeedImport` requires one model per productKey (`multi_model_family_unsupported`, `seed-import.ts:497-501`). `selection-r4.ts` already holds the loaders for `selection-r4-bulk.json` and `selection-r4-families.json` (`loadSelectionR4Families`, `compareAnchorRows`, `MAX_FAMILY_MEMBERS = 40`). **No BULK_ABO (05f3) importer code is in the tree**, and neither is `variant-labels.ts`. |
| Wrapper | `infra/catalog-import.sh` has a fixed mode list (`DB_MODES`, `MUTATING_MODES`, lines 29-30) and a flag allowlist (lines 66-79); it refuses a dirty tree, an image not built for HEAD, a running `api` on another image, and a HEAD outside `origin/main`. |
| Wave 1 | 05f3 (anchors, `BULK_ABO`) is not part of this spec. This spec only requires that anchors are **bound in provenance** (`catalog_source_products` + a model row) before their siblings attach. |

### 1.2 Findings and differences from rev 2

| # | Finding in the tree | Consequence in this plan |
|---|---|---|
| F1 | `credits.service.ts` `PUBLIC_PROVENANCE_FROM` joins `catalog_source_models sm → catalog_source_products sp → products p ON p.id = sp.product_id`. A sibling model row points at its **anchor's** source product, so the sibling page would show no credit and the anchor page would show every sibling's credit. This is the CC BY attribution surface (05b2). | Add `catalog_source_models.product_id` and join on `p.id = sm.product_id` (05v-6a). Test: each member shows exactly its own credit. |
| F2 | `snapshot.ts` loads **all** `catalog_source_models` joined to `product_key`; `planSeedImport` turns any bound model it does not plan into `family_has_unseen_child` (`seed-import.ts:1380-1431`). After an attach, every later seed/bulk `plan`, `report` or `self-check` would CONFLICT. | The seed/bulk snapshot reads only **anchor** models (`m.product_id = sp.product_id`); attach rows are read by a separate attach snapshot (05v-6a). |
| F3 | `rollback.ts` `batch()` requires `kind === 'SEED'`; `changeStatus` selects `catalog_source_products` by batch; `referenced()` scans every FK to `products`, which now includes `product_family_members` and (new) `catalog_source_families`; deleting an anchor whose source product still has sibling models fails on the RESTRICT FK. | Kind-parameterised `batch()`, `changeStatus` driven by `catalog_source_models.product_id`, a dedicated attach rollback that deletes membership rows first, and an anchor-has-siblings retain rule in the seed/bulk rollback (05v-6a/6c). |
| F4 | `replaceItem` has no wall-mount guard. A bigger sibling of a rule-granted wall item can become too deep or too tall for a wall. | `swapFamilyMember` calls `wallMountRefusal` before delegating (05v-3b). The gap in plain `replaceItem` is reported, not fixed here. |
| F5 | CV2-12g will add `FamilyAxis.MOUNT` members (stand-less TV) that must **not** appear in pickers/cards. | Every picker/card/swatch code path filters through one **allow-list** helper `isPickerMember(axis)` = axis in the eight non-MOUNT values `COLOUR, SIZE, COLOUR_SIZE, MATERIAL, COLOUR_MATERIAL, MATERIAL_SIZE, COLOUR_MATERIAL_SIZE, OTHER` (API TS, SQL and client; the four material values arrive with 05v-1b, section 3.0), never `<> 'MOUNT'` (that literal raises an invalid enum value in Postgres and a TS2367 error until 12g's migration lands, and an allow-list also fails closed for any future axis). ABO siblings are never MOUNT. |
| F6 | `hasRequiredGeometry` exists (`apps/api/src/catalog/object-product.ts`, with `isObjectProduct`, `hasRequiredDimensions`, `hasRequiredPlacement`), but it is a TypeScript type guard over columns that are NOT NULL, not a database predicate. | "Visible member" in SQL = `PUBLIC_WHERE` only (kind/bundle are guaranteed by the 05v-1 triggers); the family DTO assembly narrows each member row through `isObjectProduct` + `hasRequiredPlacement`, like the rest of the 03b3b boundary. |
| F7 | The wrapper refuses only a *definite* image mismatch (`infra/catalog-import.sh` ~169: "api down is not one"), so an attach could run with the API stopped, and a `family: null` card proves only that 2a is deployed (with zero memberships both builds return it). | The gate is made mechanical by a **capability probe** (A1): `GET /health` reports `capabilities` (`family-read@1` from 2a, `family-collapse@1` from 2b); the wrapper requires a *running* `api` on the checkout's image that reports both, failing closed, before `apply --kind attach`. 6c also depends on 2a and 2b by merge rule. |
| F8 | Rev 2 §7.5 rollback and the 05f1b review (`bulkGateOptions` must be used by any consumer that re-runs the gate). | Both carried into 05v-6b/6c. |

Other deltas from rev 2: (a) part split 2c/2a/2b, 3a/3b/3c, 6a/6b/6c; (b) apply is **chunked** with a canary chunk and a wave- and sub-wave-level kill
switch (sections 9.4, 9.6), where rev 2 only said "whole families per transaction"; (c) sibling price uses the anchor's frozen import price
and record dimensions, not live rows (9.3), except that a sibling with another mount keeps the anchor's price (8); (d) material is a third option axis and members that no word label can tell apart show a photo chip instead of "Seçenek n" (owner Q1, 2026-10-29); (e) an admin-only label/default
edit is added (3c, §13 Q2).

## 2. Parts, order and PRs

Each part follows the working agreement: concrete part spec, independent architect review, implementation, code review (+ API-security
for 2a, 2b, 2c, 3c, 6a; web/editor review for 3a, 3b, 3c; importer review for 6b, 6c), fixes, scoped checks, `CV2-05v-<part>-validation.md`,
local commit. One PR per part, stacked in the order below. No part authorises the next, and nothing here pushes or deploys.

| part | scope (section) | depends on | size |
|---|---|---|---|
| **05v-1b** | axis values for material: forward migration `20261030100000_family_axis_material`, Prisma enum, `product-families.ts` axis helpers, db-check extension (3.0) | 05v-1 (done) | S |
| **05v-2c** | write-side guards: vendor PATCH 409 preflight, exception-filter mapping of the family constraints, PLACE `(id, productId)` accounting (4.7) | 05v-1 (done) | S |
| **05v-2a** | API read contract: cards, detail, lazy family route, editor batch, capability `family-read@1` (4.1-4.4, 4.6) | 05v-1b | M |
| **05v-2b** | API collapse in listings, home, vendor page, counts, capability `family-collapse@1` (4.5); **ships in the same deploy as 2a** | 2a | M |
| **05v-3a** | web customer: picker (colour/material/size headings, photo chips), cards, product page (6.1) | 2a, 2b | M |
| **05v-3b** | web editor: `swapFamilyMember` incl. cross-mount re-mount, `familySwapPlan`, `VariantSheet`, catalogue sheet (5) | 3a (types), 2a | M-L |
| **05v-3c** | admin and vendor views, audited admin PATCH (7) | 2a | M |
| **05v-4** | mobile: picker with material headings and photo chips (6.2) | 2a, 2b | S-M |
| **05v-5** | labels (colour, material, size, mount phrase), photo-chip rule, price, names, colour and material vocabularies, listing-facts input, pure (8) | 05v-1b (axis names) | M-L |
| **05v-6a** | provenance migration and the `insertRecord`/credits/snapshot/rollback/kill-switch changes, one PR (3, 9.1); **merges before 05f3, or 05f3 rebases onto it** | 05v-1 tables (done) | M |
| **05v-6b** | pure planner `family-attach.ts` (9.2-9.3) | 5, 6a (types) | L |
| **05v-6c** | worker apply, upload, rollback, report, CLI, wrapper capability probe, runbook (9.4-9.7) | 6a, 6b, **2a and 2b (hard merge rule)** | L |
| **05v-8** | follow-up, separate spec `CV2-05v-8-canonical-urls.md`: canonical URLs, sitemap, SEO meta (owner Q10) | 3a; not a wave-2 gate | M |
| **05v-7** | live operation and verification (11); G-A2 additionally needs 3a, 3b and 4 deployed | all above; wave 1 live for the new-family part | owner-gated |

Order: `1b` and `2c` first and independent; `2a → 2b → (3a ‖ 4) → 3b`; `3c` after 2a; `5` (after 1b) and `6a` can start at once; `6b` after 5 and 6a; `6c` after 6b **and** 2b. Parallel lanes:
**web/API lane** (2a…4) and **importer lane** (5, 6a…6c) touch disjoint files except `schema.prisma` (1b adds enum values, 6a adds three models; 2a adds
nothing) and `openapi.json`/`schema.d.ts` (2a/2b/2c/3c only). The 267 seed and wave 1 never wait for any of this.

## 3. Data model (05v-1b axis values, 05v-6a provenance; the only schema changes)

### 3.0 Axis values for material (05v-1b)

Owner answer Q1 (2026-10-29): **material** becomes an option axis next to colour and size. `FamilyAxis` is a per-member enum describing what the member's label expresses.
Options considered: (A) add enum values for the material combinations (chosen); (B) replace the enum by a set of dimension flags (a new column, a new CHECK, a Prisma/DTO reshuffle of the already merged 05v-1) which buys nothing now.
Trade-off named: with three independent dimensions the flat enum needs seven values; a fourth dimension would double that, which is why a mount difference is **not** an axis (it is a label phrase on an `OTHER`/combined label, 8) and why 12g's `MOUNT` stays its own value with its own hide-from-picker rule.

Forward-only migration `apps/api/prisma/migrations/20261030100000_family_axis_material/migration.sql` (05v-1's migration is not edited):

```sql
SET LOCAL lock_timeout = '10s';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'MATERIAL';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'COLOUR_MATERIAL';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'MATERIAL_SIZE';
ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS 'COLOUR_MATERIAL_SIZE';
-- PostgreSQL forbids using a value added in the same transaction, so the CHECK compares as text
ALTER TABLE product_family_members DROP CONSTRAINT product_family_members_colour_axis;
ALTER TABLE product_family_members ADD CONSTRAINT product_family_members_colour_axis
  CHECK (colour_hex IS NULL OR axis::text IN ('COLOUR','COLOUR_SIZE','COLOUR_MATERIAL','COLOUR_MATERIAL_SIZE'));
```

No row is touched (checksums asserted). An enum value cannot be dropped in PostgreSQL: the operator reset restores the CHECK to the 05v-1 definition only when no row uses a new value and leaves the harmless extra values in place (documented in the db-check runner `apps/api/test/run-product-family.cjs`, which gets the extended expectations).

`apps/api/src/catalog/product-families.ts` (pure): `FAMILY_AXES` gains the four values; `familyAxisFlags(axis) → {colour, material, size}` and `familyAxisFromFlags(flags)` (no flag → `OTHER`); `familyAxisAllowsColour` becomes `flags.colour`; `isPickerMember(axis)` is the allow-list of F5; `familyUnionAxis(axes)` ORs the flags of a family's picker members (used for the card/detail `axis` and the picker heading: `Renk`, `Malzeme`, `Boyut`, combinations joined with ` · `, no flag → `Seçenekler`); `isOrdinalLabel(label)` recognises `Seçenek <n>` (used for the photo chip, 8). Tests: `product-families.spec.ts` (flag round trip for all eight values, allow-list, union), db-check: new values accepted, `colour_hex` accepted on `COLOUR_MATERIAL`/`COLOUR_MATERIAL_SIZE`, refused on `MATERIAL`, `MATERIAL_SIZE`, `SIZE`, `OTHER`, fresh apply and apply on a populated DB with equal checksums, `prisma validate`.

### 3.1 Provenance (05v-6a)

No change to `product_families`/`product_family_members` (05v-1 stays untouched; a later 12g `ALTER TYPE "FamilyAxis" ADD VALUE 'MOUNT'`
is its own migration). New forward-only migration **`apps/api/prisma/migrations/20261030090000_catalog_family_provenance/migration.sql`**
(a later timestamp than `20261029110000`; rename if another migration lands first). It touches provenance tables only and rewrites no
`products`, `assets_3d`, `product_images`, `designs` or `product_family*` row.

```sql
SET LOCAL lock_timeout = '10s';   -- house pattern (20261027213000_surface_integrity_on_specs); the FKs below take SHARE ROW EXCLUSIVE on products
-- 1. batch kinds (05f3 adds BULK_ABO; this migration states the full union so the order of the two migrations does not matter)
ALTER TABLE catalog_import_batches DROP CONSTRAINT IF EXISTS catalog_import_batches_kind_check;
ALTER TABLE catalog_import_batches ADD CONSTRAINT catalog_import_batches_kind_check
  CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','DEACTIVATE','REACTIVATE'));
DO $$ BEGIN   -- the inline CHECK name was the Postgres default; if it differed, DROP IF EXISTS would have been a silent no-op
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'catalog_import_batches'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%kind%') <> 1 THEN RAISE EXCEPTION 'expected exactly one kind CHECK on catalog_import_batches'; END IF;
END $$;

-- 2. a model row names its own product (the anchor model: its source product's product; a sibling model: the sibling)
ALTER TABLE catalog_source_models ADD COLUMN product_id TEXT;
UPDATE catalog_source_models m SET product_id = a.product_id FROM assets_3d a WHERE a.id = m.asset_id;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM catalog_source_models WHERE product_id IS NULL) THEN
    RAISE EXCEPTION 'catalog_source_models.product_id backfill incomplete'; END IF;
  IF EXISTS (SELECT 1 FROM catalog_source_models m JOIN catalog_source_products p ON p.id = m.source_product_id
              WHERE p.product_id <> m.product_id) THEN
    RAISE EXCEPTION 'a pre-existing model is not the model of its source product'; END IF;   -- today: one model per product
END $$;
ALTER TABLE catalog_source_models ALTER COLUMN product_id SET NOT NULL;
ALTER TABLE catalog_source_models ADD CONSTRAINT catalog_source_models_product_id_key UNIQUE (product_id);
ALTER TABLE catalog_source_models ADD CONSTRAINT catalog_source_models_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX catalog_source_models_source_product_idx ON catalog_source_models(source_product_id);   -- retain rule, FK checks, attach snapshot
CREATE UNIQUE INDEX catalog_source_products_key_product_idx ON catalog_source_products(source, product_key, product_id);

-- 3. which batch created which family (insert-only; the anchor is the source product's product)
CREATE TABLE catalog_source_families (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES catalog_import_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('abo')),
  product_key TEXT NOT NULL,
  family_id TEXT NOT NULL UNIQUE REFERENCES product_families(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anchor_product_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- one composite FK: the key and the anchor must name the SAME source product
  FOREIGN KEY (source, product_key, anchor_product_id) REFERENCES catalog_source_products(source, product_key, product_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE (source, product_key)
);
CREATE INDEX catalog_source_families_batch_idx ON catalog_source_families(batch_id);
```

Prisma: `CatalogSourceModel.productId` (+ `product Product @relation`, back-relation `Product.catalogSourceModel`),
`CatalogSourceFamily` (+ relations on `CatalogImportBatch`, `ProductFamily`, `CatalogSourceProduct`). The `UPDATE` touches only the
provenance table; on live it runs over the existing anchor rows (267 seed models, plus wave 1 if it is already applied) in one short transaction, each with exactly one model. Deploy under the 05h §1
procedure (backup first). The migration sets its own `lock_timeout` (above): its `SET LOCAL 10s` runs after any session-level setting and wins, so `PGOPTIONS='-c lock_timeout=...'` has no effect on it (it only bounds the 05v-1 migration, which sets none, while that one is still pending). **A lock timeout leaves a started-but-unfinished `_prisma_migrations` row** (nothing else is applied; the old stack keeps serving) and every later `migrate deploy` is refused until the operator runs `prisma migrate resolve --rolled-back 20261030090000_catalog_family_provenance` through the migrate container, then redeploys off-peak (runbook CV2-05h section 2). At G-D1 confirm whether `20261029110000` is already applied before wording step 0 of section 11.

Operator reset (rehearsed on scratch by `apps/api/test/run-catalog-family-provenance.cjs`, **new**, modelled on `run-product-family.cjs`):
refuses while any `catalog_source_families` row or any model with `product_id <> source product's product_id` exists; otherwise drops the
new table, constraints and column, restores the three-kind CHECK only if no `BULK_ABO` batch exists, and deletes the `_prisma_migrations`
row. After attaches have run, schema rollback is never the first step: batch rollback (9.6) comes first.

DB-check (`apps/api/test/catalog-family-provenance.db-check.ts`, **new**, on `keyif_catalog_e2e` with own data): fresh apply and apply on a
DB holding seed provenance (per-table checksums of `products`, `assets_3d`, `product_images`, `designs`, `product_family*` equal before and
after; every old model row gets the product of its asset); kind CHECK accepts the five kinds and refuses another; `product_id` UNIQUE/FK
RESTRICT; exactly one kind CHECK remains (assertion also negative-tested with a renamed constraint); the new indexes exist; `catalog_source_families` refuses a second row per key, a key and anchor that name different source products, a family or anchor reused, a key whose `(source, product_key)` has no
source product; deleting a product that has a model row or family row is refused; reset script refuses with data and succeeds without.

## 4. API and public catalogue (05v-2a, 05v-2b, 05v-2c)

All response changes are additive and nullable; old clients ignore them. Shared module **`apps/api/src/catalog/product-families.ts`**
(existing pure helpers stay; add the DB-facing part in a second file `product-families.query.ts`, **new**, so the pure module keeps no
Prisma import).

### 4.1 Visibility and vocabulary (2a)

- `FAMILY_VISIBLE = PUBLIC_WHERE` (`status ACTIVE`, not deleted, not taken down, vendor APPROVED). A family member is shown only when it
  is visible. `isPickerMember(axis)` is the allow-list of F5 (the eight non-MOUNT values listed there); every query below filters on it and a future `MOUNT` or unknown axis is excluded.
- A family is *effective* when it has **at least two visible picker members**. Otherwise every surface behaves as if the product has no
  family (`family: null`, no picker, no swatches). A lone survivor is an ordinary product.
- DTO assembly narrows every member row through `isObjectProduct` + `hasRequiredPlacement` (F6); a row that fails is dropped from the family, never rendered half-filled.
- Default member = the row with `is_default`; if that member is not visible, the visible member with the lowest `sort_order`, then `id`.

### 4.2 Cards (2a)

`ProductCard` (`dto/product.response.ts`, `ProductCardResponse`) gains `family: ProductCardFamily | null`:

```ts
ProductCardFamily { id: string; memberCount: number;            // visible picker members incl. this card's product
                    axis: FamilyAxis;                           // familyUnionAxis over visible picker members (flags colour|material|size, else OTHER)
                    priceMin: number; priceMax: number;         // over visible members
                    swatches: FamilySwatch[] }                  // this card's product first, then sort_order, at most 6
FamilySwatch      { productId: string; slug: string; label: string; axis: FamilyAxis; colourHex: string | null;
                    chip: 'colour' | 'text' | 'photo';          // colour dot, text chip, or the member's own photo (axis OTHER with an ordinal label)
                    thumbnailUrl: string | null; matches: boolean; has3d: boolean }
```

`cardsByIds(ids, ctx?)` gets **one extra batched query per page** (members of the page's family ids, joined to `PUBLIC_WHERE`, ordered
`family_id, sort_order, product_id`), never per card. Rules:

- `matches` = the member satisfies the whole current list predicate. `list()` passes `ctx = { where }` (the same `Prisma.Sql` it built);
  the helper runs `SELECT p.id FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id WHERE <where> AND p.id = ANY(<member ids>)`
  and marks those ids. Callers without a request predicate (home, favourites, vendor page, other-from-vendor) get `matches = visible`.
- `has3d` = a current VALIDATED asset exists (same predicate as the card's own `has3d`; bundles cannot be members).
- A card never carries another member's asset, recess or image data.
- `cardsByIds` adds `takenDownAt: null` and `vendor.status APPROVED` to its `where` (today it omits `takenDownAt`; this also fixes
  favourites). SURFACE cards have no membership and are unaffected.

### 4.3 Detail and the lazy family read (2a)

- `GET /products/:slug` (`detailBySlug`) gains `family: ProductFamilyDetail | null`.
- **New `GET /products/:id/family`** in `products.controller.ts` (UUID param, `@Public()`, a `@Throttle` like `list`; the two-segment path does not collide with `GET :slug` or `GET batch`). Returns `ProductFamilyDetail | null`, at most 40 rows,
  `null` for no/ineffective family. A corrupt family above 40 members returns `null` and logs, never a truncated different set.

```ts
ProductFamilyDetail { id: string; axis: FamilyAxis; members: FamilyMember[] }
FamilyMember        = FamilySwatch & { selected: boolean; available: boolean; price: number; currency: string;
                                       width: number; depth: number; height: number; anchorType: AnchorType; allowedAnchors: AnchorType[] }
```

`selected` is the requested product (never an asset's `isCurrent`). Hidden siblings are never revealed. The requested row itself is
included when it is withdrawn only on the by-id route and only as `available: false` with the already-public shape (same policy as
`editorBatch`), and **only for `INACTIVE` or taken-down rows**: a requested DRAFT or deleted product yields `null` and never the family of its public siblings. No source names, provenance or licence data appear here.

### 4.4 Editor batch (2a)

`GET /products/batch` / `EditorProduct`/`ProductBatchResponse` gain only `familyId: string | null`, `familyAxis: FamilyAxis | null` (the member's own axis, for the swap guard) and `familyMemberCount: number` (visible
picker members; 0 without a family). One grouped query for the ≤100 requested ids; no sibling hydration on design load. `familyId` is returned **also for a withdrawn placed sibling** (INACTIVE/taken down), so a design that holds one still shows the picker and can swap out of it; only `familyMemberCount` is limited to visible picker members. Bundle members carry
`null`/`0`. `currentValidatedAsset`, `assetVersions` and the recess fields stay per requested product (`toEditorProduct`, `assembleRecess`).
Capability: 2a adds `apps/api/src/health/capabilities.ts` (**new**, `CATALOG_CAPABILITIES`) and `GET /health` returns `capabilities` (`HealthResponse` DTO); 2a contributes `family-read@1`, 2b `family-collapse@1`.

### 4.5 Collapse: one card per family (2b)

Filters run per member first (search, category subtree, price, colour, material, style, `has3d`, `mountable`, `allowsAnchor`, `anchorType`,
`kind`, vendor, city), then the result collapses to one representative per `gid = coalesce(m.family_id, p.id)`. Helper functions in
`product-families.query.ts`:

```ts
collapsedIdsSql({ where, sort, query, orderBy, limit, offset }): Prisma.Sql   // ids of the page
collapsedCountSql(where): Prisma.Sql                                          // count(DISTINCT gid)
```

```sql
WITH matched AS (
  SELECT p.id, coalesce(m.family_id, p.id) AS gid, coalesce(m.is_default,false) AS is_default, coalesce(m.sort_order,0) AS member_order,
         p.price, <fa.family_created_at, else p.created_at AS family_created_at>, <rank projection when q is set>
    FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
    LEFT JOIN product_family_members m ON m.product_id = p.id
    LEFT JOIN (SELECT m2.family_id, min(p2.created_at) AS family_created_at
                 FROM product_family_members m2 JOIN products p2 ON p2.id = m2.product_id
                 JOIN vendor_profiles v2 ON v2.id = p2.vendor_id
                WHERE <PUBLIC_WHERE on p2,v2> AND <isPickerMember(m2.axis)> GROUP BY m2.family_id) fa ON fa.family_id = m.family_id
   WHERE ${where} AND (m.product_id IS NULL OR <isPickerMember(m.axis)>)),
reps AS (SELECT DISTINCT ON (gid) id FROM matched ORDER BY gid, <repOrder>, id)
SELECT reps.id FROM reps JOIN matched ON matched.id = reps.id ORDER BY ${orderByOverMatched}, reps.id LIMIT … OFFSET …
```

`family_created_at` = `min(created_at)` over **all** visible picker members of the family, computed independently of the request filters. `newest` orders by it, then `gid`, then `id`, so a colour or size filter that selects a later sibling never makes an old family jump to the top. The final ordering reads the `matched` columns of the representative (`family_created_at`, `price`, rank); the other sorts keep the existing expressions over `p`.

A non-picker member (a future `MOUNT` member, F5) is excluded from `matched` altogether: it is never a card and never a representative, while its family still collapses around the picker members.
`<repOrder>`: relevance with `q`: `rank DESC, is_default DESC, member_order, id`; relevance without `q` and newest: `is_default DESC,
member_order, id`; `price_asc|desc`: price asc|desc, then default, order, id. Consequences: a colour filter shows the family through the member
that matches; the unfiltered representative is the anchor. `facets` are computed over matched members (unchanged query). `total` =
`collapsedCountSql`. Final order always ends in the member `id` (stable OFFSET paging). Relevance without `q` ranks the family by the representative's `place_count`; a popular sibling does not lift the family (accepted in v1, C2).

Every other card surface, with the rule:

| Surface | Rule |
|---|---|
| Discover, search, category pages, room-type filter, editor catalogue sheet add-mode | `list()` collapse above |
| Home `NEW_ARRIVALS` (`home.service.ts:164`) | group by `gid`, age = `min(created_at)` over **all visible members** of the family, window and order by that, then `gid`; then `cardsByIds(representatives)` |
| General `newest` sort, vendor page 48 newest (`vendors-public.controller.ts:34-40`) | same family-age rule (attaching fresh siblings never makes an old family new) |
| "Other from vendor" (`products.service.ts:430`) | collapse and exclude the product's own family |
| Editors' picks, favourites, recently viewed | **not** collapsed (explicit ids) |
| `vendors/:slug` `productCount` and map `vendor.productCount` | `count(DISTINCT gid)` over visible products, independent of the 48 limit (`vendors-public.controller.ts:45,79`) |
| `CategoriesController.tree` | replace `groupBy` + scalar roll-up by one query of distinct `(category_id, gid)` pairs over visible products, then a JS set union up the tree: a node counts the distinct gids of its subtree including itself, never the sum of children. Parent count equals an unfiltered subtree listing's `total`. Hidden-subtree and room-tag logic unchanged. |
| Admin/vendor product lists | not collapsed (members are separate rows) |
| **Unchanged on purpose** (they count rows, not cards, or take explicit ids) | `favorites`, editors' picks, `sharing.service.ts` published-product filter, vendor analytics, `entitlements` active-listing counts; the map `category` filter (`vendors-public.controller.ts:79`) only decides vendor visibility |

A shared test helper `expectNoDuplicateFamilies(cards)` asserts that no two cards of any response share `family.id` and that a non-representative member never appears in a collapsed surface.

### 4.6 API summary of files (2a/2b)

`product-families.ts` (add `isPickerMember`), `product-families.query.ts` (**new**: visibility SQL, swatch/summary assembly, `collapsedIdsSql`,
`collapsedCountSql`, `assertFamilyMemberNotBundle`, family-age helpers), `products.service.ts` (`list`, `cardsByIds`, `toEditorProduct`/`editorBatch`,
`detailBySlug`, other-from-vendor), `products.controller.ts` (family route), `home.service.ts`, `vendors-public.controller.ts`,
`categories.controller.ts`, `health/health.controller.ts`, `health/capabilities.ts` (**new**), `health/dto/health.response.ts`, `dto/product.response.ts` (`FamilySwatchResponse`, `ProductCardFamilyResponse`, `FamilyMemberResponse`,
`ProductFamilyDetailResponse`; register `FamilyAxis`), `vendor-products.controller.ts`, `common/http-exception.filter.ts` and `rooms/designs.service.ts` (these three are part 2c), regenerated `packages/api-client/openapi.json` and `src/schema.d.ts`. No change to `catalogFor`, `assembleRecess`, `recess.ts`.

### 4.7 Write-side guards (05v-2c, independent of the read contract; may land first)

- **Vendor PATCH guard.** `catalog/vendor-products.controller.ts` `update` (`@Patch(':id')`) calls a service preflight
  `assertFamilyMemberNotBundle` (in `product-families.query.ts`) **before** bundle validation or any write: a member with prospective
  `isBundle: true` returns 409 `FAMILY_MEMBER_NOT_BUNDLE`. `common/http-exception.filter.ts` maps the named DB constraints
  (`FAMILY_CONSTRAINTS.notBundle|vendorMatch|objectOnly|productVendorImmutable|familyVendorImmutable`, SQLSTATE 23514, including Prisma-wrapped
  commit failures) to that 409 / a 409 `FAMILY_CONSTRAINT`; unnamed 23514s are untouched; no SQL text in the body.
- **PLACE accounting** (`rooms/designs.service.ts:261`; a swap A→B→A across autosaves counts B repeatedly, accepted): `newlyPlaced` = items whose `(id, productId)` pair is absent from the previous scene and
  whose product is in `dims` (use a `Set` of `` `${id}\u0000${productId}` `` pairs). A same-id swap to a sibling emits PLACE for the new product;
  identical re-save, movement or tint change emits none. `catalogFor`, `validateScene`, `summarizeCost` are unchanged.

## 5. Editor: swapping a placed item between siblings (05v-3b)

Reference model: the item keeps `id`, pose and anchor; `productId` becomes the sibling's, `assetVersion` the sibling's asset version, `variantId`
becomes `null` (tint variants are per product; ABO siblings have none). `PlacedItemSchema`, `SCHEMA_VERSION`, engine and server save path are unchanged.

**Store.** `editor.store.ts` adds `swapFamilyMember(itemId, product): PlacementResult` and a pure exported `familySwapRefusal(state, itemId, product, current)`
(like `capturedReplaceRefusal`, `:750`). Sequence, all before any mutation:

1. The item exists, `product.id !== item.productId`, and the freshly fetched `current` (the item's present product) and candidate `product` have the same
   non-null `familyId` (`editor.family.notSibling` otherwise; a cache miss refetches via `fetchProductsBatch([item.productId, product.id])`).
2. Candidate checks (fresh data is authoritative, not the picker's stale flags): `available`, `currentValidatedAsset != null`
   (`editor.no3dModel`), `!product.isBundle`, the mount decision of `familySwapPlan` (below; replaces the plain `allowedAnchorsOf(product).includes(item.anchor)` test), and `isPickerMember(product.familyAxis)` (a non-picker axis, e.g. a future MOUNT member, is refused: 12g owns that path through `setItemAnchor`; the batch therefore also carries the member's `familyAxis`).
3. **Mount guard (F4).** For an in-place swap of a `WALL` item, and for the target of a re-mount onto a wall: `wallMountRefusal(product, product.categorySlug, geometricSize(product),
   ceilingElevationAt(room, item.position.x, item.position.z), { walls: wallsOf(room.floorPolygon) })`; a refusal returns `editor.mount.<reason>`
   (`tooDeep`, `tooTall`, `noWall`, `needsVariant`). This is the rule `addItem` applies to the same product; a sibling that could not be hung may not be swapped in.
4. In-place swap: delegate to `replaceItem(itemId, product)`. (Re-mount swap: section 5.1.) It already keeps the pose, re-flushes a wall item for the new width/depth, pins fixed-height items, settles
   floor items, re-supports surface and recessed items, carries or refuses hosted guests as a whole, commits once (**one undo step**) and caches the product.
   Specific `replaceItem` reasons (`editor.surface.*`, recess keys) are passed through; `editor.family.swapFailed` is reserved for transport/unknown errors.
5. Compare `validateScene` issues for the item before and after (same call the store uses, `:587`): a new BLOCK sets `placementNotice = 'editor.family.sizeBlocked'`,
   a new WARNING `'editor.family.sizeChanged'`. The swap stays committed (as every other placement edit; save is blocked while a BLOCK remains); undo reverts it.
   No automatic nudging in v1 (§13 Q5). If the previous item carried a tint `variantId`, the existing variant-reset notice is shown (the swap drops it).

**Differences between siblings, case by case.**

| Difference | Behaviour |
|---|---|
| Different size | pose kept, footprint recomputed from the sibling's own dims (`productDimsOf` over its asset/bounds); BLOCKs (`ROOM_BOUNDARY`, collisions) surface as issues and the notice; undo |
| Different mount/anchor (owner Q9: such siblings **are** variants) | decided by `familySwapPlan` (5.1): in place when the sibling allows the item's current anchor; otherwise a FLOOR↔WALL re-mount in one undo step; anything involving SURFACE or CEILING is refused with a clear reason |
| Wall size rules (CV2-12a) | refused by (3) |
| Fixed-height or fixture items (in-place swap) | `pinnedHeight`/`fixtureType` handled by `replaceItem`; siblings share the category so the fixture type is the same |
| Recess/surface host with guests | `replaceItem` carries or refuses as a whole; the host's `carriesItems`/`acceptsRecessed` come from the category rule and are the same for siblings |
| Sibling withdrawn, taken down or without a validated model | disabled in the picker; refused by (2); a later withdrawal of a placed sibling follows the existing `available: false` path |
| Price | the cost sheet re-prices from the sibling's own price (`summarizeCost` unchanged) |
| Two sizes of one family in one scene | allowed (two products), each validated with its own footprint |

### 5.1 Swapping across mount types (owner Q9, 2026-10-29)

Siblings whose mount differs from their family's (for example a wall model and a floor model of the same article) are ordinary picker members. The decision is one pure
function, exported from `editor.store.ts` next to `familySwapRefusal` and used by both the picker (to show the state of each option) and the store:

```ts
familySwapPlan(state, item, current, candidate):
  | { kind: 'inPlace' }                                   // allowedAnchorsOf(candidate).includes(item.anchor): the item keeps its anchor
  | { kind: 'remount'; target: 'WALL' | 'FLOOR' }         // the item changes anchor to candidate.anchorType
  | { kind: 'refused'; reason: string }                   // translation key
```

1. If the candidate allows the item's current anchor, it is an in-place swap even when the candidate's default anchor differs (the item stays where the user put it).
2. Otherwise the target anchor is `candidate.anchorType`. If it is not in `allowedAnchorsOf(candidate)` the plan is refused (`editor.replaceAnchorRefused`). If the item's anchor and the target are both `FLOOR` or `WALL`
   the plan is `remount`; if either side is `SURFACE` or `CEILING` it is refused with `editor.family.mountSwapUnsupported` ("bu seçeneğe konum türü değiştirilerek geçilemez; kataloğdan ekleyin"), because those moves need the interactive surface pick or ceiling logic of `setItemAnchor`.
3. `remount` runs `proposeMountSwap` (**new**, store-private, no change to `replaceItem` or `setItemAnchor`): the item is rewritten with the candidate's `productId`/`assetVersion`/`variantId: null`, then placed with the existing helpers
   `mountOnWall(room, item, candidate)` (null → `editor.mount.noWall`) or `standOnFloor(room, item, candidate)`, after the same CV2-12a guard `setItemAnchor` applies for a wall target
   (`wallMountRefusal(candidate, candidate.categorySlug, geometricSize(candidate), ceilingElevationAt(...), { walls })` → `editor.mount.<tooDeep|tooTall|noWall|needsVariant>`). Hosted guests go through `carryAndRelevel(room, products-with-candidate, scene, proposed, true)`;
   a failure refuses the swap as a whole (`moved.failure` or `editor.recess.reasons.support`) with nothing committed. The success path is one `commit` (**one undo step**) that also caches the candidate product, then the same BLOCK/WARNING notice comparison as in step 5.
4. No automatic nudging (owner Q5 confirmed 2026-10-29): swap, show the notice, one-tap undo.
5. The server needs nothing new: the saved item has the sibling's `productId` and the new anchor, which `catalogFor` and `validateScene` judge by the sibling's category rule and the C1 baseline.

**Picker data and UI.** `editor.api.ts` `EditorProduct` gets `familyId`, `familyMemberCount`; `fetchFamily(productId)` calls the lazy route through React Query
`['productFamily', productId]` (staleTime 30 s, refetch on open, no sibling fetch at design load). `editor/variants.ts` adds `hasFamily(product)`
(`familyMemberCount >= 2`); the selection toolbar's "Varyant" button shows for `availableVariants(product).length > 0 || hasFamily(product)`
(`PlacedItemMesh.tsx` toolbar condition only). `VariantSheet` (`StyleSheets.tsx:1480`) gets a top section "Model seçenekleri" (radiogroup per 6.1) above the
unchanged tint section; one tap fetches `fetchProductsBatch([item.productId, id])`, runs `familySwapRefusal`, then `swapFamilyMember`. Each option shows its state from `familySwapPlan`: normal, "yerinde değişir" (in place), "duvara taşınır"/"yere iner" (re-mount, with the mount phrase of the label), or disabled with an announced reason. Loading/retry/empty states
are explicit. `CatalogSheet.tsx` add-mode shows collapsed cards with swatches; tapping an eligible swatch fetches that member, rechecks and adds it; replace-mode
hides the current item's family cards (`card.family?.id === current.familyId`) and keeps the siblings reachable through `VariantSheet`. `isPickerMember` is
mirrored client-side by the same allow-list (never `axis !== 'MOUNT'`) so 12g needs no editor change.
i18n keys (tr/en): `editor.family.title|swapFailed|notSibling|sizeChanged|sizeBlocked|anchorRefused|noModel|mountSwapUnsupported|remountWall|remountFloor|inPlace`; reuse `editor.mount.*`.

## 6. Customer web and mobile (05v-3a, 05v-4)

### 6.1 Web

Shared UX rules: group heading from the family's union axis (`Renk`, `Malzeme`, `Boyut`, combinations such as `Renk · Malzeme`, else `Seçenekler`); chip kind from the API (`chip`): `colour` renders a swatch whose label is available as text and
`aria-label`, `text` a text chip, `photo` the member's own first photo (56 px square, accessible name `Seçenek <n>`, never colour or image alone as the only cue: the label stays in the accessible name); selected = ring + check (never colour alone); touch targets ≥ 44 px; the picker is `role="radiogroup"` with
roving focus; unavailable options are announced, not silently dropped in the editor; no picker when the family is not effective.

- `apps/web/src/catalog/catalog.api.ts`: types for `family` on cards/detail, `useProduct` with `placeholderData: keepPreviousData`.
- `components/catalog/FamilyPicker.tsx` (**new**): options with label, dimensions in cm for any axis with a size flag, price delta against the current member
  ("+₺1.500", nothing when equal). Used by `ProductPage.tsx` (above the unchanged tint chips) and, with different wiring, by the editor sheet.
  Choosing an option `navigate('/p/' + slug, { replace: true })`, resets the gallery index; the member's own images, 3D model, dimensions, price,
  vendor block, reviews and credit lines (F1) are shown by construction.
- `components/catalog/ProductCard.tsx`: up to 6 swatch dots (24 px visual, 44 px hit area; `photo` chips render as 24 px round thumbnails) + "+N", "₺min'den" when `priceMin < priceMax`;
  swatch tap navigates to that member's page, card tap to the card's own product; dimmed and non-actionable when `matches` is false.
- Locales `apps/web/src/i18n/locales/{tr,en}.json`: `catalog.family.colour|material|size|options|more|priceFrom|selected|photoOption` and the combined headings.

### 6.2 Mobile

Same semantics, native components (material headings and `photo` chips included; the card swatch row shows round thumbnails for `photo`): `apps/mobile/src/catalog/ProductCard.tsx` (swatch row), `src/catalog/queries.ts` and `searchState.ts`
(`cardFromDetail` maps `detail.family`), `src/app/product/[slug].tsx` (picker as `Pressable` chips with `accessibilityRole="radio"`, `router.replace` to the
sibling slug, tint `selectedVariant` resets on slug change), `src/app/product/[slug]/media.tsx` (no change, asserted), locales
`src/i18n/locales/{tr,en}.json`. The mobile editor is the web editor in a WebView; no separate native work.

## 7. Vendor and admin views (05v-3c, size M)

The ABO products belong to the import placeholder vendor (`renoda-acik-katalog`, nobody logs in), so wave 2 needs no vendor family *management*.

- **Vendor** (read-only context): `GET vendor/products` and `GET vendor/products/:id` (`vendor-products.controller.ts:93,196`) add
  `family: { id, label, memberCount } | null`; `VendorProductsPage.tsx`/`VendorProductEditPage.tsx` show a small "Aile: <label> (n seçenek)" line. The 4.4 guard
  explains itself in the UI ("bir ürün ailesinin üyesi paket olamaz"). Vendor delete (`@Delete(':id')`) of a member only hides it; the family stays
  effective if two visible members remain.
- **Admin** (`admin/admin-products.controller.ts`, `AdminProductDetailPage.tsx`, `AdminProductsPage.tsx`):
  - `GET admin/products/:id` adds `family: { id, axis, members: [{ id, slug, label, axis, colourHex, isDefault, sortOrder, status, takenDown, visible }] } | null` (admin sees hidden
    members too) so moderation of one colour has family context; the moderation queue is unchanged (imported siblings are inserted already moderated, like the seed:
    `moderated_version = content_version`).
  - **New `PATCH admin/products/:id/family-member`** (admin roles, audited with `AuditService.record` in the same transaction as in `takeDown`, action
    `product.family_member_update`): body `{ label?, colourHex?, axis?, sortOrder?, isDefault? }`. Validation with `familyMemberProblem`/`isAcceptableFamilyLabel`; unique label
    conflict → 409; switching the default is two statements in one transaction (clear the old default, then set the new one, because the partial unique index is not
    deferrable). `axis` is validated against the allow-list (`MOUNT` and unknown values → 400); a `colourHex`/axis combination that violates the CHECKs, or a bad label, maps to **400**, never 500. **The product `name` is a creation-time snapshot ("Anchor, Label") and is not rewritten by a label edit**, so title and chip can diverge; accepted and shown in the admin UI (a rename goes through the normal admin product tools). **No** create/detach/move-between-families endpoint in v1 (importer rollback is the only detach). Reason: wrong or ordinal labels are the expected defect
    class (R2) and otherwise need SQL. A mis-grouped member is handled by the existing take-down (it disappears from the card and the picker).
  - i18n keys (tr/en) `admin.family.*` and `vendor.family.*` in the web locales.
  - Take-down/restore (`:id/take-down`, `:id/restore`) already work per member; their audit rows get `metadata.familyId`.
- Admin lists stay uncollapsed; the import report (9.7) carries family id and member count per product.

## 8. Labels, prices, names, colour vocabulary (05v-5; pure, no I/O)

New in `packages/catalog-manifest/src/`: `variant-labels.ts` (+ `variant-labels.test.ts`), `data/colour-dictionary-tr.json`,
`testing/colour-facet-vocabulary.json`; export from `index.ts`; read-only report tool `tools/catalog-cv2/report-variant-labels.py`
(or a worker CLI subcommand). Inputs: the frozen registry, `abo-mapped.json` names (private: never committed or published), measured final bounds.

```ts
deriveFamilyOptions(members: {modelId, privateName, listing: ListingFacts, dims, mount, firstImageSha256}[], anchorModelId): Map<modelId, {label, axis, colourHex, facetToken, materialKeys[], photoChip, held, notes[]}>
deriveFamilyPrice(anchor: {importPrice, dims}, member: {dims}, mount): number
deriveSiblingName(anchorName: string, label: string): string          // `${anchorName}, ${label}`, ≤ 120 chars, no source text
deriveSiblingSlug = (name, modelKey) => seedSlug(name, modelKey)       // existing function, suffix = sha256(modelKey)[:8]
```

- **Sources (private inputs, never published).** For each member: (1) the comma fragments of the ABO name that differ within the family; (2) the ABO listing's structured fields `color`, `color_code`, `material`, `fabric_type`, `finish_type`,
  `pattern`, `style`, `item_shape` (the English-tagged value, else the first), extracted by a read-only tool from the ABO listings archive (`docs/tasks/catalog/assets/abo-listings.tar`, same CC BY dataset) into a pinned
  `abo-listing-facts-r1.json` that holds only those eight fields per model id; (3) measured final bounds. `item_keywords` and bullet points are **not** used: they are seller search text shared across a listing's variants
  (measured: they would separate only 4 of the 27 families that remain ambiguous).
- **Three dimensions, labels show only those that vary.** For each family the planner computes which of colour, material, size vary among the members; the label is the varying parts in the fixed order colour · material · size
  (`"Gri · Deri · 221 cm"`), the axis is `familyAxisFromFlags` of the varying dimensions, the same for every member of the family (the anchor gets `"Standart"` when its own tail is empty and nothing else distinguishes it; never a photo chip).
  - **Colour:** the colour sources are the listing `color` field, the name-tail dictionary word(s), and the nearest dictionary colour of the listing `color_code` (each through the same dictionary: Turkish label, lowercase `#rrggbb`, facet token). The source that separates the members best wins (most distinct colours among the members); **ties go to the listing colour first, then the name tail, then the colour code** (`COLOUR_SOURCE_ORDER`), and a member without a colour in the chosen source falls back to the others. *Rev 3a (2026-10-29, coordinator instruction): this replaces "prefer the name tail". Reason: in the Q1 data analysis the listing colour separated the most families (the name tail often holds only part of the colour, or none), and the listing field is the seller's structured value.*
  - **Material:** the listing `material` field, else `fabric_type`, else the name tail, matched against the material vocabulary below. A member with an unknown material while others are known contributes no material part (it is caught by the collision rule). Wood species and finish words (walnut, oak, espresso, teak) are colours/finishes in the colour dictionary, not materials.
  - **Size:** inch/cm/"Set of N"/"N-pack"/seat-count patterns (inches converted to whole cm, never an English unit), and a measured size (`"87 × 77 × 90 cm"`) for a member whose extents differ from the anchor's by more than 5% on any axis.
  - **Mount phrase (owner Q9):** a member whose import mount differs from the anchor's gets the dictionary phrase `Zemin | Duvara monte | Tavana monte | Yüzey üstü` as an extra part (alone → axis `OTHER`, a text chip, not a photo chip).
  - Length: parts are joined with ` · `; over 40 characters the size and material parts use their short forms, still too long → photo chip.
- **Material vocabulary** (`data/material-dictionary.json`, **new**; Turkish label / English label / detection words in the listing or name, case-insensitive whole-word prefix match; a member keeps at most the two first matches of its `material` field):
  Deri / Leather (leather, genuine leather, bonded leather) · Suni deri / Faux leather (faux leather, pu leather, leatherette, vegan leather) · Kadife / Velvet (velvet, velour) · Keten / Linen · Pamuk / Cotton · Yün / Wool ·
  Jüt / Jute (jute, sisal, seagrass, hemp) · Polyester / Polyester · Mikrofiber / Microfibre (microfiber, microfibre, suede) · Şönil / Chenille · Kumaş / Fabric (fabric, upholstery, tweed; dropped when a specific textile matched) ·
  Polipropilen / Polypropylene (polypropylene, olefin) · Akrilik / Acrylic · Naylon / Nylon · Metal / Metal (metal, steel, iron, aluminium, brass, chrome, zinc) · Ahşap / Wood (wood, solid wood, mdf, plywood, veneer, rubberwood, acacia, pine) ·
  Bambu / Bamboo · Rattan / Rattan (rattan, wicker, cane) · Cam / Glass · Mermer / Marble · Taş / Stone (stone, granite, concrete) · Seramik / Ceramic (ceramic, porcelain) · Plastik / Plastic (plastic, pvc, abs) · Reçine / Resin ·
  Kâğıt / Paper · Tuval / Canvas · Köpük / Foam (only as a material part when nothing else matches). About 25 entries; non-English listing values (about 15% of the ambiguous members, e.g. `holz`, `tissu`, `lichtbruin`) are not matched until a
  second round adds the top DE/FR/NL/IT/ES synonyms from the private unmapped-token report. The labels render in the UI language (tr default, en from the English column).
- **Photo chip fallback.** A member that no colour, material, size or mount part separates from its siblings, or whose parts collide with another member's (deterministically: all members of the colliding group), gets `axis OTHER`, `colourHex null`, label
  `"Seçenek <n>"` (n = `sort_order`), and the API marks it `chip: 'photo'` (`isOrdinalLabel`); the UI shows that member's own first photo as the option. No new column. *Rev 3b (05v-6b, review decision 2026-10-29):* a photo-chip member whose mount differs from its anchor's gets `"Seçenek <n> · <mount phrase>"` (the mount phrase is part of the label, owner Q9); `isOrdinalLabel` (API), `isOrdinalOptionLabel` (labels module) and their parity test accept exactly `Seçenek <n>` with an optional ` · Zemin|Duvara monte|Tavana monte|Yüzey üstü`, and the UI must use the API's `chip` field, never its own label match. 
- **Hold rule (restated).** Nothing is held for a missing word. A member is **held** (`label_indistinguishable`, STAGED, member level, not family level) only when even a photo cannot tell it apart: its first image sha256 equals another member's first image sha256 (a true duplicate listing).
  The other members of the family attach normally; a held member waits for a later run. A bug-level duplicate among the final labels (after the photo fallback) is the member BLOCK `variant_label_collision` in the planner (9.3; rev 3b), not a STOP. Unmapped source tokens are counted in a **private** report (`variant_text_unmapped`), never published.
- **Stability across batches.** `sort_order` and ordinal numbering are computed over the **whole frozen family** (`selection-r4-families.json` members, anchor 0, others by
  `byteCompare(modelId)`), never over "the members of this run", so a later partial attach yields the same labels and cannot collide with earlier ones.
- **Facet vocabulary.** Every dictionary `facetToken` must equal a token of `seed/catalog.json` (31 tokens, exact case/accents, e.g. `gri`, `açık gri`, `beyaz`), pinned in the fixture with the source
  sha. `Product.colours = [facetToken]` for resolved colours, `[]` otherwise. 05v-2b's e2e proves `?colour=<token>` finds the family through the matching member.
- **Price.** `importPrice(anchor)` = `seedProductDefaults(productKey, categorySlug, defaults).price` (the function wave 1 uses; frozen, independent of live edits). Same-size members (all three
  extents within 5% of the anchor) share it; others `importPrice × clamp(memberFaceArea / anchorFaceArea, 0.5, 2.5)`; **a member whose import mount differs from the anchor's keeps the anchor's import price** (face areas of different faces are not comparable); rounded to the defaults' `priceRoundingTry`, clamped to the category band.
  Face area by the **pinned import mount**: WALL `w·h`, FLOOR/SURFACE/CEILING `w·d`; non-positive or non-finite areas STOP the plan.
- **Output** `variant-labels-r1.json` (committed, sha pinned like the other selection files): per family `{productKey, members:[{modelKey, label, axis, colourHex, facetToken, materialKeys, sortOrder, photoChip, held}]}`; no source text.
  The coverage report (families by axis class, families with photo chips, held members, every unmapped colour/material token with counts) goes to the owner at gate G-L.
- Tests: determinism (shuffled input, same output); golden labels for 10 real families (fixtures, no private names beyond the fixture); identical-name families; inch→cm; material detection from `material`, `fabric_type` and tail (including generic `fabric` dropped when specific); varying-dimension-only labels and the resulting axis for all eight combinations; photo-chip fallback and collision handling; member-level hold for duplicate first images; mount phrase; unchanged price for a mount-differing sibling;
  `variant_label_collision`; all facet tokens in the vocabulary; price goldens for WALL/FLOOR/CEILING/SURFACE; stability under a partial member set.

## 9. Importer extension (05v-6a, 6b, 6c)

Design rule: **attach is a separate plan/apply path** (`family-attach`), not a flag on `planSeedImport`. The seed planner's 1-model-per-productKey invariant stays intact and wave 1 is
not re-opened. Shared primitives are reused unchanged: `uuid5`, `seedSlug`, `seedProductDefaults`, `insert`, `transaction`, `uploadObjects`, `connectTarget`, `resolveProfile`.

**Assumption AS-1.** 05f3 generalises `verify`, `stage`, `generate`, bundle and `upload` beyond the 267 records. 05v-6c freezes the names it reuses at the start of 6c; if 05f3 has not landed,
6b stays pure (it consumes an already-verified struct, 9.2) and only the CLI glue waits.

### 9.1 Provenance and the existing code (6a)

- Migration (section 3). Prisma models updated.
- `snapshot.ts`: the seed/bulk `boundModels` query becomes `... FROM catalog_source_models m JOIN catalog_source_products p ON p.id = m.source_product_id WHERE m.product_id = p.product_id`
  (anchor models only, F2). Test: after a synthetic attach, the seed `plan` is all NOOP and `report` is `ok:true`.
- `credits.service.ts`: `PUBLIC_PROVENANCE_FROM` joins `products p ON p.id = sm.product_id` (F1); `catalog-credits.e2e.ts` gains a family case: member page shows exactly its own model/image credits,
  anchor page only its own, the credits page `productCount` counts distinct products.
- `rollback.ts`: `batch()` takes the allowed kinds (`['SEED','BULK_ABO']` for the existing path, `['FAMILY_ATTACH']` for attach); `changeStatus` selects its bound ids from
  `catalog_source_models WHERE batch_id = $1` (`product_id`), identical for SEED (1:1) and correct for attach; `MINIMUM_REFERENCES.products` gains `product_family_members` and
  `catalog_source_families`; the existing seed/bulk `rollback` **retains** an anchor whose source product still has a model from another batch or a `catalog_source_families` row
  (`retained: anchor_has_siblings`), so an anchor batch can never be rolled back under live siblings.
- **`apply.ts` `insertRecord` (seed and, later, BULK_ABO) writes `product_id: m.ids.productId` into `catalog_source_models`** (the column is NOT NULL and `catalog_source_models` has no `INSERT_COLUMNS` entry, so nothing else would catch it). 6a adds that contract entry, updates every test fixture and direct insert (`catalog-import.db-check.ts`, `catalog-credits.e2e.ts`, worker unit fixtures), and ships migration and code in **one PR**; it merges before 05f3, or 05f3 rebases onto it, so wave-1 anchors write the column.
- The retain rule of the seed/bulk `rollback` runs **before** its `DELETE FROM catalog_source_models WHERE source_product_id` (`rollback.ts:157`), which would otherwise silently delete sibling provenance.
- `apply.ts` `ImportTable` gains `product_families`, `product_family_members`, `catalog_source_families`; `INSERT_COLUMNS` entries for the first two (the column-contract guard).

### 9.2 Inputs and verification (6b)

Pinned inputs (constants `FAMILY_ATTACH_PINS`, unset pins fail closed with `bulk_pins_unset`, like `selection-r4.ts`): the run-2 `manifests`, `registry`, `report` (the gate recompute uses
`bulkGateOptions(report.bulk)`; a report without `bulk` is rejected, per the 05f1b review), `selection-r4-bulk.json`, `selection-r4-families.json`, `variant-labels-r1.json`, the r3 selection,
`seed-import-defaults.json`, the category role table. `verifyAttachInputs()` runs `loadSelectionR4Families(..., rows)` (exact coverage, anchor rule re-derived, staged consistent) and checks that
every sibling is `admitted` and its `identity.productKey` equals the family's. A sibling's mount is **not** checked here: the planner checks it against the database rule and the role table and turns a forbidden mount into the member BLOCK `placement_anchor_not_allowed` (rev 3b; owner Q9 makes a mount-differing sibling a normal CREATE, and a verify error would make that BLOCK unreachable). It returns a plain struct
`{gate, manifests, records, families, labels, defaults, roles}` that the planner consumes (so 6b has no file I/O).

**Anchor authority (unchanged from rev 2 §7.1).** For an already bound productKey the anchor is the model of that source product
(`catalog_source_models.product_id = catalog_source_products.product_id`); it must equal the families file's anchor, else the whole plan STOPs `anchor_mismatch` with zero writes. Ranking inputs
are never re-evaluated at apply. A missing or ambiguous binding makes the family STAGED `family_not_bound` (the siblings of a not yet imported anchor wait for wave 1).

### 9.3 Plan (6b)

`planFamilyAttach(input: AttachPlanInput): FamilyAttachPlan` (pure, `packages/catalog-manifest/src/family-attach.ts`, **new**; `./family-attach` added to the package `exports`). `AttachSnapshot` is produced by
`attachSnapshot(client, locked, scope)` in the worker (**new** `apps/worker/src/catalog-import/attach-snapshot.ts`; same read-only-session and `FOR SHARE` conventions as `snapshot.ts`) and holds, per family key:
bound source product, anchor product (`status`, `deleted_at`, `taken_down_at`, vendor id/status, category slug, live name), the family row and its member rows (product id, label, `record_sha256` of each bound model), plus the
scoped product ids/slugs/labels that could collide.

Per member `{modelKey, modelId, productId, assetId, imageIds, slug, name, label, axis, colourHex, colours, sortOrder, isDefault:false, price, categorySlug, anchorType, fixtureType, width, depth, height,
recordSha256, objectKeys{primary, mobile, images[]}, class, code}`; per family `{productKey, familyId, anchorModelKey, anchorProductId, vendorId, createdFamily, class, code, members[], chunk}`.

Identity (rev 2 §7.2, restated): sibling product `uuid5(modelKey + ':product')`, family `uuid5(productKey + ':family')`, asset `uuid5(modelKey + ':asset:1')`, image `uuid5(modelKey + ':image:' + sha256)`.
Bound rows always take their ids from provenance; a deterministic id already held by an unrelated row is CONFLICT `id_taken`, never adopted. Created siblings copy the anchor's **vendor and category as they are in the snapshot**; name
`deriveSiblingName(anchor live name, label)`, slug `seedSlug(name, modelKey)`, `description ''`, `materials []`, `style_tags []`, `status ACTIVE`, `is_bundle false`, `kind OBJECT`, `fixture_type`/`anchor_type` from the same defaults function as
the seed (category leaf row, `categoryRemap` keyed by the **family** productKey), asset `TIER1_TEAM` v1 VALIDATED current with staged height map and mobile facts, images as in `apply.ts insertRecord`, and
`moderated_version = content_version` (no moderation queue flood).

Classes (member): `CREATE | NOOP | CONFLICT(code) | STAGED(code) | BLOCK(code)`. Family class: `ATTACH` (≥1 CREATE), `NOOP`, `STAGED`, `CONFLICT`.

| code | class | rule |
|---|---|---|
| bound model, equal `record_sha256`, already a member | NOOP | manual edits are kept |
| bound model, different `record_sha256` | CONFLICT `member_changed` | |
| model bound but to another product/family, or sibling product row present without binding | CONFLICT `member_foreign_binding` / `id_taken` / `slug_taken` | |
| `anchor_mismatch` | STOP (exit 2) | side-file anchor ≠ provenance anchor |
| `family_not_bound` | STAGED | anchor not imported yet (wave 1 pending) |
| `anchor_withdrawn` | STAGED | anchor deleted or taken down, or vendor not APPROVED |
| `anchor_inactive` | STAGED | OD-3: new siblings wait while the anchor is INACTIVE; reported with the withheld count; already published siblings are untouched |
| `anchor_not_object` | STAGED | the anchor is not an OBJECT product or is a bundle (05v-6c): the deferred 05v-1 trigger would fail the chunk at COMMIT |
| `family_category_diverged` | STAGED | the anchor's live category differs from the expected one |
| `label_indistinguishable` | STAGED | member level: even its first photo equals another member's (true duplicate listing); the rest of the family attaches (8) |
| `mount_differs` | information, not an issue | owner Q9: a sibling whose import mount differs from the anchor's is a normal CREATE; the plan counts these members. The label must carry exactly the sibling's own mount phrase and a same-mount sibling none: a missing, extra or wrong phrase is the member BLOCK `label_mount_missing` / `label_mount_wrong` (rev 3b). The sibling keeps its own `anchor_type`/`fixture_type` (category defaults) and the BLOCK `placement_anchor_not_allowed` below still applies to its own mount |
| `family_too_large` / `variant_label_collision` / `price_area_invalid` | BLOCK | >40 members **counted after the attach** (existing member rows, the anchor and the CREATE members, each product once), duplicate label (including existing members' labels), non-positive or non-finite face area |
| `placement_anchor_not_allowed`, `category_unusable`, `plan_vendor_free_missing`, `mobile_derivation_pending` | BLOCK | same checks as the seed planner, applied to the sibling's own record |

**Member cap (2ab review L2).** `family_too_large` counts the family's members **after** the attach (existing visible and staged members plus the new CREATE members) and refuses the whole family at 40; the API is the second line of defence only: a family above 40 visible picker members is treated as no family everywhere (no `family` block, no lazy read) and its members list as ordinary cards (the collapse SQL excludes it), so corrupt data shows duplicates rather than hiding products. The planner must never rely on that fallback.

Outputs: `counts` (families and members per class and per code), `chunks`, `uploadPlan` (objects of CREATE members only, sorted by key) and its sha, `inputs` digests, and `planSha256 = sha256(stableJson(body))` over everything
including classes (like `planSeedImport`). Exit codes as 05h: 0 ok (STAGED is reported, not an error), 2 gate/pin/BLOCK/`anchor_mismatch`, 3 CONFLICT, 4 stale, 5 target.
**Waves and packing.** Each family carries `wave = 'seeded'` (anchor in selection r3, the 717-sibling sub-wave) or `'new'`; chunks never mix waves, `seeded` chunks come first. Within a wave families are sorted by `productKey`. Chunk 0 is a **stratified canary** of at most 25 families and ≤ 100 new products of the first wave: it must contain at least one family for every axis class present in that wave (COLOUR, MATERIAL combinations, SIZE, COLOUR_SIZE, a photo-chip family), every import mount (floor, wall, ceiling, surface) present, and **at least one mount-differing family when the wave has any**, filled up in `sha256(productKey)` order; the rest are packed greedily in whole families up to 500 new products per chunk; a family is never split. The plan reports which strata the canary covers. A resume plan (some sibling is already attached, so the canary has been applied) carves no new canary: `canary.alreadyRun` is true and the remaining families are packed in ordinary chunks (rev 3b). `counts.members.CREATE` counts only the CREATE members of packed (ATTACH) families; CREATE members of a BLOCK/CONFLICT family are counted in `counts.createInUnpackedFamilies` and are never applied.

### 9.4 Apply (6c)

`apply --kind attach` (new `apps/worker/src/catalog-import/attach.ts`) mirrors `apply.ts`:

1. Requires `--yes`, the plan sha, the tool commit; recomputes the plan with a fresh read-only snapshot and compares `planSha256` (`plan_stale`), refuses any BLOCK/CONFLICT, and, **before each chunk's `BEGIN`** (outside the lock), HEADs the primary and the mobile GLB of **every CREATE member of that chunk** through the public URL (about 1,000 HEADs per chunk; any miss or length mismatch stops the run before a write, `public_object_preflight_failed`). A persisted upload receipt bound to `uploadPlanSha256` may replace this only if 6c's review accepts it.
   `apply --kind attach` on the live profile is reachable only through the wrapper's capability probe (9.7).
2. Processes chunks in order, **one transaction per chunk** under the same advisory lock, `lock_timeout 10s`, `statement_timeout 300s`, database re-asserted. Inside the transaction the plan is recomputed with `FOR SHARE` on the anchor product, family and member rows,
   and **the chunk's slice must equal the approved slice** (class and desired rows of its families); any drift aborts that chunk with no write and stops the run (`plan_stale`); earlier chunks stay committed.
3. For each ATTACH family: INSERT the family row when absent (`createdFamily`), the anchor's membership (label/axis/colour from the labels file, `is_default = true`, `sort_order 0`) when absent, a `catalog_source_families` row only when this batch created the family;
   then per CREATE sibling: product, asset, images, `product_family_members` row (`is_default false`), `catalog_source_models` (with `product_id`, `source_product_id` = the anchor's source product, `private_name NULL`, licence/attribution fields as `insertRecord`), `catalog_source_images`, and the moderation touch.
   All INSERTs; **no UPDATE of any existing product, source-product or membership row**. Each chunk writes one `catalog_import_batches` row (`kind FAMILY_ATTACH`, `plan_sha256` = the approved digest, `selection_sha256` = families-file sha, `counts` = per-class counts + `{wave, chunk:{index,of,families,created}}`).
4. `--max-chunks N` stops after N chunks (the canary is `--max-chunks 1`). A crashed or stopped run is resumed by planning again: completed families are NOOP, so the new plan has a new digest and is approved again (counts show what remains).
5. The deferred 05v-1 trigger revalidates OBJECT/not bundle/vendor at COMMIT; a failure rolls the chunk back.

### 9.5 R2 keys, upload, objects (6c)

Keys are per member, same layout as the seed (D5): `products/<siblingProductId>/assets/<assetId>.glb`, `…/<assetId>.mobile.glb`, `products/<siblingProductId>/images/<imageId>.<ext>`; nothing is shared across members and no seed/anchor object is touched.
`upload --kind attach` runs the existing `uploadObjects` over the plan's `uploadPlan` (If-None-Match, HEAD verify, equal object skipped, different object = STOP `object_exists_different`, sharded, rate-capped). The objects/bytes figure is **printed at G-R1 as the formula**
`Σ(1 + (mobile ? 1 : 0) + images)` over CREATE members; planning estimate for about 2,700 members: roughly 12,000-16,000 objects and 6-8 GB (anchors were estimated at about 5.5 objects and 2.5 MB per product), to be replaced by the printed value. The sibling bytes arrive in a second bundle
(`tools/catalog-cv2/export-cv2-05b.py` extended with a members selector, or a thin wrapper, plus its test) built from the same ai-server outputs and copied by the owner's scp; `verify`/`stage` run on the Mac exactly as for the seed (AS-1).

### 9.6 Kill switch, rollback and deactivate (6c)

`deactivate | reactivate | rollback` gain `--kind attach`:

- With `--batch B --plan-sha256 P` they act on one chunk's batch (digest = that batch's `plan_sha256`).
- Without `--batch`, the digest is the **families-file sha256** and the command walks every non-`ROLLED_BACK` `FAMILY_ATTACH` batch with that `selection_sha256`, newest first, one transaction each, idempotent: **this is the wave-level kill switch**. `--wave seeded|new` restricts it to the batches whose `counts.wave` matches (the 717 and 2,009 sub-waves share the same families sha), so only the second sub-wave can be undone.
- `deactivate`/`reactivate` change only `status` of provenance-bound sibling products of the batch (the existing mechanism: only `ACTIVE`→`INACTIVE`, content version restored, REACTIVATE only for products a DEACTIVATE changed). Anchors, family and member rows are untouched. A family with fewer than two visible members disappears as a picker/card family; the default falls back dynamically (4.1).
- `rollback --kind attach` (single transaction per batch, under the importer lock, ownership from persisted batch rows only, never by name/UUID guesses):
  1. delete `catalog_source_images` of the batch's sibling models;
  2. delete `product_family_members` of the sibling products **created by this batch**, including the ones that will remain as standalone products;
  3. for each sibling: if anything else references the product (the full FK scan with `catalog_source_*`, `assets_3d`, `product_images` and `product_family_members` ignored, a saved design scene via `scenesReferencing`, model requests, favourites, reviews, inquiries, bundles) it is **retained** as a standalone product, reported, and its `catalog_source_models` row stays; otherwise delete model → images → assets → product in FK order. **In the same transaction every retained sibling is set `INACTIVE`** (only if `ACTIVE` and not deleted, restoring `content_version`/`content_updated_at` exactly as `changeStatus` does), so rollback can never leave a standalone ACTIVE card: it never relies on a prior `deactivate`. The retained ids are written to the batch `counts.rollback.retained` and to the printed report for hand reconciliation;
  4. if this batch created the family and no member other than the anchor remains: delete the `catalog_source_families` row, the anchor membership and the family row; if the creating batch is already `ROLLED_BACK` and a later batch's rollback leaves ≤ 1 member, do the same locked cleanup; never delete a family owned by an otherwise active batch because a member became invisible; assert no zero-member family remains;
  5. the batch row is kept; status `ROLLED_BACK` only when nothing is retained (as the seed rollback), counts record `removed`/`retained`; a repeat is a NOOP. A retained product is never re-attached by a later plan (it stays NOOP/standalone and INACTIVE; a reconciliation operation is out of scope, the retained ids are listed for the operator).
- The anchors' own batch cannot be rolled back under live siblings (9.1 retain rule).
- Objects are never deleted by DB rollback. `--purge-objects` stays local-profile only and may remove only the keys of that batch's upload plan whose product no longer exists (existing `purgeObjects`); live R2 purge follows 05h §6.3 (owner approval, plan-listed keys only).

### 9.7 Report and wrapper (6c)

- `report --kind attach` (read-only): per approved family the family row exists, member count equals the plan, labels unique, exactly one default, anchor `sort_order 0`, every created sibling ACTIVE and moderated, every object HEAD equal, 25-sample public re-hash, `problems: []`; prints per product `familyId` and member count for the operations log.
- `infra/catalog-import.sh`: add `--kind` (values `seed|attach`), `--max-chunks` and `--wave` (`seeded|new`) to the flag allowlist (66-79), validate them, pass them through; modes are unchanged. **Capability probe (A1):** for `apply --kind attach` on the live profile the wrapper requires the `api` container to be *running* on the checkout's image (api down or `compose ps` failing is a refusal here, unlike for other modes) and runs `"${compose[@]}" exec -T api node -e <GET http://127.0.0.1:<port>/health>`; the JSON `capabilities` must contain `family-read@1` and `family-collapse@1`, otherwise it dies. Shell test covers: api down, other image, missing capability, both present. Importer CLI (`cli.ts` MODES) reads `--kind`; unknown kind exits 2.
- Runbook: `CV2-05h-ops-runbook.md` gets a section "Wave 2: attach" (order of events, the commands in section 11, the new kill switch) in 6c; the existing seed text is unchanged. It also gives one remedy line each for the CONFLICT classes `member_changed` and `member_foreign_binding` (investigate, then roll back that batch or an owner-approved re-pin) and notes that an admin restore of 7,000+ listings through a quota-checked path (`entitlements.service.ts` `listing.activate`) can fail for the placeholder vendor, which the importer bypasses.

## 10. Tests and evidence

Every part adds `docs/tasks/catalog/CV2-05v-<part>-validation.md` with exact commands and outputs; nothing is claimed passed without them. `git diff --stat packages/scene-schema packages/scene-engine` is empty for all parts (asserted).

| part | tests (all in addition to the existing suites, which must pass unchanged) |
|---|---|
| 2c | vendor PATCH to bundle → 409 `FAMILY_MEMBER_NOT_BUNDLE` with zero writes, trigger race and each named constraint mapped, unnamed 23514 untouched, no SQL in the body; rooms: same-id sibling swap logs PLACE once and increments the target once, identical re-save neither, review eligibility names the new member; swap A→B→A counted (documented) |
| 2a | unit (`product-families.spec.ts`, **new** `product-families.query.spec.ts`): swatch order/cap/`priceMin/Max`, fewer than two visible → `family: null`, `isPickerMember`, member cap 40 fails closed. e2e (**new** `apps/api/test/product-family.e2e.ts`, isolated stack, own fixtures: a 6-member family with one INACTIVE, one taken-down, one without validated asset): cards carry `family`; `matches` follows the request predicate; lazy route lists members with `selected`; withdrawn requested row follows only the by-id exception; hidden siblings never leak; batch has only `familyId`/`familyMemberCount` and stays bounded for 100 ids × 40-member families; each member's asset/recess is its own; bundle members null/0; `cardsByIds` omits taken-down (favourites regression); `GET /health` reports `capabilities` containing `family-read@1`; requested DRAFT/deleted product → `null` on the lazy route (no sibling leak), INACTIVE/taken-down requested row → `available:false`; `editorBatch` returns `familyId`/`familyAxis` for a withdrawn placed sibling with `familyMemberCount` counting visible members only; a non-picker axis never appears in cards, detail or lazy route; OpenAPI and `schema.d.ts` regeneration check (`pnpm --filter @keyif/api-client check`) is clean; `chip` is `photo` exactly for ordinal labels; union axis heading flags for the eight values; `FamilyMember.anchorType` present |
| 2b | e2e: list shows a family once and `total` counts it once; every sort (`relevance` with and without `q`, `newest`, `price_asc|desc`) picks the documented representative and is stable across pages; colour filter returns the matching member using exact vocabulary tokens; `has3d` skips a member without a model; `NEW_ARRIVALS` uses family age (attaching a fresh sibling to an old anchor does not enter the window); vendor 48-newest and counts collapse; category tree parent == subtree listing `total`, family split across leaves counted once at the parent; other-from-vendor excludes own family; `expectNoDuplicateFamilies` on every surface; with zero memberships the responses of `GET products` (5 fixed queries, 3 pages) are byte-equal to the pre-change golden; list latency on a local DB with ≈ 7,500 products measured and reported; `newest` with a colour filter that selects a later sibling does not move an old family to the top (`family_created_at`); a non-picker axis member is never a card or representative; `GET /health` reports `family-collapse@1`; **latency budget as a gate**: list p95 under 150 ms and category tree under 100 ms on a local DB with ≈ 7,700 products, otherwise the part is not accepted |
| 3a/3b | unit/UI: `FamilyPicker` roles/roving focus/price delta/disabled states; card swatches; `swapFamilyMember` keeps pose for floor, wall (re-flushed for a deeper sibling), ceiling and surface items, hosted guests carried or refused as a whole, not-sibling refused, one undo step, `variantId` null, `wallMountRefusal` cases (`tooDeep`, `tooTall`, `noWall`), new BLOCK → `sizeBlocked`, stale picker vs fresh unavailable → refused without mutation; lazy fetch only on open. Web e2e `apps/web/e2e/family-variants.spec.ts` (API 3101 / web 5274, `keyif_catalog_e2e`, mobile and desktop viewports): card once, swatch → page, picker → URL/price/3D change, editor swap + undo + save/reload keeps the sibling id. Old `replace-item.spec.ts`, `variants.test.ts`, `catalog.spec.ts` pass; `familySwapRefusal` refuses a non-picker axis; saved-design reload test with a withdrawn sibling and a retained sibling (picker still offered, swap out works); `₺min'den` appears wherever `priceMin < priceMax`; `familySwapPlan` matrix: in place when the sibling allows the current anchor; FLOOR item → wall-only sibling re-mounts (success on a room with a long enough wall, one undo step, `variantId` null, product cached); WALL item → floor-only sibling stands on the floor (collision BLOCK → notice + undo); wall target refused with `tooDeep`/`tooTall`/`noWall`/`needsVariant` using the CV2-12a rule; SURFACE or CEILING on either side → `editor.family.mountSwapUnsupported`, nothing committed; hosted guests refused as a whole on re-mount; picker shows in place / re-mount / disabled with reasons; material and photo-chip rendering, headings `Renk · Malzeme`; web e2e re-mounts a floor item to its wall sibling and undoes it |
| 1b | see 3.0 (extended db-check, runner expectations, unit tests) |
| 3c | API: admin detail family block incl. hidden members; PATCH family-member validation, unique-label 409, default switch atomic, audit row, role gate, non-member 404; vendor read-only family line; web tests for the admin line and the vendor chip; `axis` whitelist (no `MOUNT`, 400), `colourHex`/axis CHECK and bad label map to 400 not 500; `admin.family.*` and `vendor.family.*` keys exist in tr and en (locale parity test); name/label divergence shown |
| 4 | jest: card swatches, picker select → `router.replace`, tint state reset, `cardFromDetail`; mobile web e2e smoke; material headings and photo chips (`accessibilityLabel` carries `Seçenek n`), round thumbnails on the card swatch row |
| 5 | section 8 tests; coverage report over the pinned 4,779 families |
| 6a | DB-check (section 3); credits e2e family case; seed `plan`/`report` still green after a synthetic attach; rollback retains an anchor with siblings; `changeStatus` for SEED unchanged (existing `catalog-import.db-check.ts` passes); `insertRecord` writes `product_id` (seed apply db-check, credits e2e, worker fixtures all updated; a direct insert without it fails); retain rule runs before the model delete (anchor with siblings keeps its models); single-CHECK assertion, new indexes and composite FK negative cases (section 3) |
| 6b | pure tests on the synthetic set (extend `testing/bulk-synthetic.ts`): ≥ 1,200 families incl. 30 multi-member and 5 attach-to-existing; every class/code of 9.3; `planSha256` stable and sensitive to each input; anchor_mismatch STOP with zero writes; ranking-input change keeps the provenance anchor; same-named siblings get distinct slugs; labels stable under a partial attach; canary and 500-cap chunking never split a family; report without `bulk` rejected; canary stratification covers each axis class and mount present in the first wave and reports it; waves never mixed in a chunk; any-ordinal-member family held as a whole; empty-tail anchor label; a mount-differing sibling is CREATE (not STAGED) with its own `anchor_type`, unscaled price and mount phrase label, BLOCK when the role table forbids its mount, the plan counts mount-differing members; member-level `label_indistinguishable`; canary contains a mount-differing family when the wave has one |
| 6c | DB-check on `keyif_catalog_e2e` with the synthetic bundle: exact rows, NOOP rerun writes nothing, an anchor's manual rename/price/status edit survives an attach, anchor INACTIVE/deleted/taken-down → STAGED with counts, crash between chunks then resume, concurrent applies safe, drift between plan and chunk aborts, no UPDATE of existing rows (checksums), `content_version`/`moderated_version` of anchors unchanged; rollback: retained referenced sibling stays standalone, owned memberships/provenance removed in FK order, no zero-member family, rerun NOOP, later-batch cleanup; deactivate/reactivate exclude anchors; wave-level kill switch; wrapper flag tests (`infra` shell test); per-chunk HEAD of primary+mobile GLB of every CREATE member (a missing object stops before any write); **rollback without a prior deactivate and with one design-referenced sibling leaves zero visible standalone cards** (retained sibling INACTIVE, versions restored, ids in `counts.rollback.retained`); `--wave seeded|new` undoes only that sub-wave; wrapper shell test for the capability probe (api down, other image, capability missing, both present) |
| 7 | section 11 |

## 11. Rollout order, gates, kill switch

Live order (each live step is owner-gated; all local steps first):

| # | step | gate |
|---|---|---|
| 0 | parts 2c…6c merged to `main` via PRs (2a and 2b in one deploy) (owner decides push/PR timing); migrations `20261029110000` and `20261030090000` ship with the next normal deploy, tables empty/backfilled | PR approval |
| 1 | 05h §1: backup, restore rehearsal, `migrate deploy` rehearsal on the restored copy (it now includes both family migrations), surface-integrity precheck | none (read-only) |
| 2 | `infra/deploy.sh origin/main` | **G-D1** |
| 3 | post-deploy checks: zero rows in `product_families`/`catalog_source_families`; **capability probe** `GET /health` on the running API lists `family-read@1` and `family-collapse@1` (proves 2a and 2b are live; a `family: null` card would prove only 2a); `GET /api/products` total and ids for the 5 golden queries equal the pre-deploy capture; credits page unchanged | none |
| 4 | owner reviews the label coverage report and a sample of labels | **G-L** (labels) |
| 5 | sibling smoke sheet (05f §5, private artifact) approved for the sibling set | **G-S** |
| 6 | scratch directory (families file, labels, run-2 inputs, sibling bundle sha-checked) → `verify`, `plan --kind attach` (read-only live); STAGED/CONFLICT list reviewed | none |
| 7 | R2 upload of the plan's objects (probe, upload, report) with the printed objects/bytes | **G-R1** |
| 8 | fresh dump + restore rehearsal | **G-B1** |
| 9 | canary: `apply --kind attach --max-chunks 1`, then `report --kind attach`, then a manual check on a phone (a size family and a colour family: card once, picker, editor swap + undo, credits) | **G-A1** |
| 10 | remaining chunks: `apply --kind attach` (re-plan, new digest, approval), `report`, 05f4 verification extended with card count == family count, every member URL HEAD 200, credit line per member | **G-A2** (additionally: 3a, 3b and 4 are deployed, so pickers and the editor swap exist before the bulk of siblings appears) |

Wrapper rule: `apply --kind attach` re-runs the capability probe immediately before writing (9.7). Sequencing note: the 717 siblings of the **seeded** families need only the seed to be live and can run steps 6-10 before wave 1; the new-family siblings follow wave 1. The planner makes both the same operation (`family_not_bound` stages the rest).

**Kill switch (fastest first):** `deactivate --kind attach --plan-sha256 <families sha> --ack <12> --yes` (all siblings vanish, anchors stay, reversible); then, only if they must go, `rollback --kind attach` (same digest; referenced siblings are retained as standalone **INACTIVE** products and listed, never left ACTIVE); schema rollback is the last resort and only after the batch rollback.
**Never roll the API image back below 05v-2 while attached siblings are ACTIVE** (the old API would list them as separate cards): deactivate the attach batches first, then redeploy the old tag. The 05h break-glass path (6.1) gets the same sentence. R2 objects are left in place (immutable, unreferenced); purge only per 05h §6.3 with the owner.

## 12. Risks

| # | risk | mitigation |
|---|---|---|
| R1 | ABO families are grouped by normalised name and can mix different shapes (693 of 1,342 differ by > 5% in size) | per-member gates unchanged; measured size in the label; a bad member is `INACTIVE` alone (reversible); sibling smoke sheet G-S |
| R2 | labels fall back to ordinals where the dictionaries miss | colour, material and size parts first; photo chip fallback; member-level hold only for true duplicate photos; coverage report at G-L; admin label edit (3c) |
| R3 | collapse SQL changes list semantics for ~7,500 products | single helper, deterministic ordering ending in `id`, byte-equal golden with zero memberships, latency budget as a gate (p95 150 ms list, 100 ms tree) |
| R4 | reviews, favourites, inquiries and place count are per member, not pooled | accepted v1 (§13 Q7); the family id is on the card for a later aggregate |
| R5 | attaching before the collapse code is live floods listings with 2,700 cards | capability probe of the running API in the wrapper (F7/A1), 6c depends on 2a+2b, 2a+2b one deploy, kill switch |
| R6 | provenance consumers assuming 1 model per product (credits, snapshot, rollback) | F1-F3 fixed in 6a with tests before any attach exists |
| R7 | editor swap to a bigger sibling creates a BLOCK or a mount-rule violation | mount guard (5.3), BLOCK notice + undo, optional nudge (§13 Q5) |
| R8 | anchor renames/edits and sibling snapshot names | creation-time snapshot (name, slug); verified that rename-then-attach leaves old siblings unchanged |
| R9 | 05f3 (wave 1) is not in the tree; API of `verify`/`stage` may differ | AS-1: 6b pure; 6c glue re-pinned at its start |
| R10 | per-member URLs duplicate content (SEO) | accepted v1 trade-off (§13 Q10); canonical to the default member is a later route-head task |
| R11 | `FamilyAxis.MOUNT` (12g) must stay out of pickers | `isPickerMember` in API and client from the start |
| R15 | a cross-mount swap lands the item somewhere invalid | `familySwapPlan` + existing `mountOnWall`/`standOnFloor`/`wallMountRefusal`, refusal with a clear reason, SURFACE/CEILING unsupported in v1, notice + one-tap undo |
| R13 | a partly failed upload leaves products whose GLBs are missing | per-chunk HEAD of every CREATE member's primary and mobile GLB before `BEGIN` (9.4) |
| R14 | retained rolled-back siblings are a permanent family hole | they are INACTIVE and listed for the operator (9.6) |
| R12 | long chunk transactions on live | ≤ 500 products per chunk, lock/statement timeouts, importer idle during deploy, canary first |

## 13. Owner questions: status

All ten questions are answered on 2026-10-29 (record and consequences in "Owner answers" below). Q1 (material axis, photo chips), Q9 (mount-differing siblings are variants) and Q10 (canonical URLs as a follow-up) changed the design; the others
confirmed the recommendations. The only open question is **Q-S1** (link previews for bots) in `CV2-05v-8-canonical-urls.md`.

## Appendix A — code anchors read for this spec

- Families: `apps/api/prisma/schema.prisma` (`FamilyAxis`, `ProductFamily`, `ProductFamilyMember`, `Product.familyMember`, `VendorProfile.families`; provenance models `CatalogImportBatch` ... `CatalogSourceImage` near line 1660), `apps/api/prisma/migrations/20261029110000_product_families/`, `apps/api/src/catalog/product-families.ts`, `apps/api/test/run-product-family.cjs`.
- Catalogue: `apps/api/src/catalog/products.service.ts` (`PUBLIC_WHERE` :49, `list` :59, `cardsByIds` :167, `toEditorProduct` ~:190, `editorBatch` :326, `detailBySlug` :366, other-from-vendor :430), `products.controller.ts`, `home.service.ts:164-185`, `vendors-public.controller.ts:26-84`, `categories.controller.ts:28-95`, `favorites.service.ts:25`, `credits.service.ts` (`PUBLIC_PROVENANCE_FROM`, `forProduct`, `catalog`), `dto/product.response.ts`, `vendor-products.controller.ts:84-329`, `admin/admin-products.controller.ts:104-279`, `rooms/designs.service.ts:253-285`, `common/http-exception.filter.ts`.
- Editor/web: `apps/web/src/editor/editor.store.ts` (`allowedAnchorsOf` :740, `capturedReplaceRefusal` :750, `addItem` mount guard :1810, `startReplace` :1666, `replaceItem` :1990, `setVariant` :2315, `validateScene` use :587), `editor.api.ts`, `variants.ts`, `sheets/StyleSheets.tsx:1480`, `sheets/CatalogSheet.tsx`, `EditorShell.tsx:281`, `packages/scene-engine/src/wallMount.ts` (`wallMountRefusal`, `WALL_VARIANT_CATEGORIES`), `components/catalog/ProductCard.tsx`, `pages/ProductPage.tsx`.
- Mobile: `apps/mobile/src/catalog/{ProductCard,queries,searchState}.ts(x)`, `src/app/product/[slug].tsx`, `src/app/product/[slug]/media.tsx`.
- Importer: `apps/worker/src/catalog-import/{cli,apply,rollback,snapshot,report,upload,profile,target}.ts`, `packages/catalog-manifest/src/{seed-import,selection-r4,identity,names}.ts`, `apps/api/prisma/migrations/20261028090000_catalog_import_provenance/`, `infra/catalog-import.sh`, docs `CV2-05f-bulk-abo-pipeline.md` §1.2/§4.4/§6, `CV2-05h-ops-runbook.md` §0/§3-§6, `CV2-05f1b-review.md`, `CV2-12-mount-placement-ux.md` §4.3 (12g).
- Rev 2 additions read: `apps/api/src/catalog/object-product.ts` (`isObjectProduct`, `hasRequiredGeometry`, `hasRequiredPlacement`), `apps/api/src/health/health.controller.ts`, `infra/catalog-import.sh` (~160-178, image check and "api down is not a mismatch"), `20261027213000_surface_integrity_on_specs` (`SET LOCAL lock_timeout` pattern), `rollback.ts:157`.
- Not verified here: live row counts, real dictionary coverage (measured in 05v-5), list latency at ~7,500 products (measured in 05v-2b), the shape of the 05f3 importer (AS-1).

## Owner answers (2026-10-29)

| Q | answer | effect on the spec |
|---|---|---|
| 1 | Not "hold / ordinals": add **material** as a variant axis next to colour and size; keep image swatches as the fallback when colour and material are both missing | enum values + helpers (3.0, part 05v-1b); labels, material vocabulary, photo chip, member-level hold (8); parts 3a, 3b, 4, 5; tests |
| 2 | yes | admin label/default PATCH stays in 3c |
| 3 | yes | `seeded` sub-wave (717 siblings) first |
| 4 | yes | stratified canary (G-A1) |
| 5 | swap, notice, one-tap undo, no auto-nudge (confirmed after explanation) | 5, 5.1 step 4 |
| 6 | yes | price rule (8) |
| 7 | reviews, favourites and inquiries stay per variant | R4 |
| 8 | R2 cost accepted, no cap | G-R1 still prints the figures |
| 9 | **changed**: siblings whose mount type differs from their family **do** become variants | `mount_differs` is information, not STAGED (9.3); label mount phrase and unscaled price (8); `familySwapPlan` and cross-mount re-mount (5.1); picker states (5); canary and tests |
| 10 | canonical URLs become a follow-up | separate spec `CV2-05v-8-canonical-urls.md` |

### Q1 finding: how the families are grouped and what the members differ by

How they are grouped: the ABO families are made by the pipeline from the product category plus the normalised product name (`abo-families.json`, key `category|normalised name`), so members are the same named article in another colour, material or size.
Measured on the 1,342 families that have more than one 3D model (4,078 models, 2,736 siblings), with an approximate colour list of about 190 English words, the listing's structured fields and the measured model sizes (the real 05v-5 report will give exact numbers; anchors are approximated as the seeded model, else the lowest id):

| step | families that still cannot be told apart by a word label ("Seçenek n") | members in them |
|---|---|---|
| names and measured size only (the rule before this answer) | 185 (13.8%) | 406 |
| + material (listing `material`/`fabric_type`/name) only | 150 | 334 |
| + listing colour/colour code only | 27 | 61 |
| + colour and material | **27 (2.0%)** | **61 (68 siblings)** |

What differs inside the 185: in most of them the **colour** is in the listing's structured data but not in the name or not in our word list ("Smoky Teal", "Sandstone", "Ink Blue", "Saddle", "Dark Grey"); material alone separates 35 of the 185 and adds
a real second dimension in 306 of the 1,342 families (colour+material 136, colour+material+size 141, material+size 29; material alone never occurs in ABO). Of the 27 that remain, the members differ by an internal model number in 26 (13 of the 27 have identical names), 12 of them also by a size below our 5% tolerance (one family only by that);
every one of them has a different set of photos and 26 of the 27 a different first photo per member. Photos always differ (all 185), so a photo chip works. The vocabulary needed: the ambiguous members carry 128 distinct English colour values (the 25 commonest cover 61% of
members, 50 cover 77%, 100 cover 92%) and the material field maps to about 25 words. 626 of the 735 ambiguous members have an English-tagged colour; the rest (French, Dutch, German) wait for the second synonym round.
Final axis mix over all 1,342 families (varying dimensions only): colour 493, colour+size 272, size 264, colour+material+size 141, colour+material 136, material+size 29, none 7 (those 7 are among the 27 residual families).
Mount differences: the bulk pipeline gives one mount per category, so today essentially no family mixes mounts; at most 140 families (272 siblings) lie in categories whose role table allows two mounts (kirlent, bitki, yatak-basligi, ayakkabilik-portmanto, kutu-sepet, lavabo-dolabi).

Recommendation (adopted by the owner's decision): material axis and listing-based labels first, photo chip for what remains (about 27 families, 68 siblings, 26 of them with a distinct first photo per member), and a member-level hold only for true duplicate photos (about 1 family). No family is held for a missing word.

## Rev 2 changes (2026-10-29, applies the architect review below)

- **A1** Collapse gate made mechanical: part 6c depends on 2a and 2b (hard merge rule), 2a+2b ship in one deploy, `GET /health` reports `capabilities` (`family-read@1`, `family-collapse@1`), the wrapper requires a running API on the checkout's image that reports both before `apply --kind attach` and fails closed; rollout step 3 uses the probe; G-A2 also needs 3a, 3b, 4 deployed. (F7, 4.6, 9.7, 11, R5.)
- **A2** 6a lists `insertRecord` writing `catalog_source_models.product_id`, the new `INSERT_COLUMNS` contract entry, all test fixtures, one PR with the migration, merge before 05f3 or 05f3 rebases onto it; the retain rule runs before `rollback.ts:157`. (9.1.)
- **A3** `rollback --kind attach` sets every retained sibling `INACTIVE` in the same transaction (versions restored), records retained ids in `counts.rollback.retained`, with the no-prior-deactivate test. (9.6, 10.)
- **B1** `isPickerMember` is an allow-list in API, SQL and client; `familySwapRefusal` refuses a non-picker axis; the batch carries `familyAxis`. (F5, 4.1, 4.5, 5.)
- **B2** `family_created_at` (min over visible picker members, filter-independent) orders `newest` in the SQL sketch, with the colour-filtered test. (4.5, 10.)
- **B3** Per-chunk HEAD of primary and mobile GLB of every CREATE member before `BEGIN`. (9.4.)
- **B4** Migration: `SET LOCAL lock_timeout`, single-CHECK assertion, `catalog_source_models_source_product_idx`, composite FK `(source, product_key, anchor_product_id)` with its unique index, confirm `20261029110000` at G-D1. (3.)
- **B5** Stratified canary and a `wave` label (`seeded|new`) with `--wave` on the kill switch. (9.3, 9.6, 9.7.)
- **B6** Empty-tail label rule, family-level ordinal hold, admin label edit does not rename the product (accepted, shown in UI). (7, 8, 9.3.)
- **B7** Lazy family route limited to INACTIVE/taken-down requested rows; `editorBatch` returns `familyId` for a withdrawn placed sibling. (4.3, 4.4.)
- **B8** New part 05v-2c (vendor PATCH guard, filter mapping, PLACE accounting); 3c is size M; test matrix adds OpenAPI regeneration, `admin.family.*`/`vendor.family.*` i18n, PATCH `axis` whitelist and 400 mapping, saved-design reload with withdrawn and retained siblings. (2, 4.7, 7, 10.)
- **F6** reworded: `hasRequiredGeometry` exists (type guard); SQL visibility stays `PUBLIC_WHERE`, DTO assembly uses `isObjectProduct` + `hasRequiredPlacement`.
- **C1-C5** latency budget as a gate; relevance-by-representative and PLACE A→B→A accepted and stated; unchanged-on-purpose surfaces listed; quota note and CONFLICT remedies in the runbook; retained ids listed.
- **Base** set to `origin/main` f014441. **Owner questions** Q8 (R2 cost at G-R1), Q9 (STAGED siblings), Q10 (SEO canonical) added; Q1, Q2, Q6 amended as the review asked.
- Rev 3 (owner answers) is the section above; Q8-Q10 and the earlier questions are closed there.
- Assumption renamed AS-1 (05f3 not in tree) so it no longer collides with finding A1.

## Architect review (2026-10-29, independent, against `origin/main` f014441)

Read from `origin/main` (f014441). It differs from the spec's stated base 8bd26d5 only by the Renoda logo PR (#32, 30 UI files, no overlap with any file named here), so every
anchor below holds on main; change the header line "Base" to `origin/main f014441`. Nothing was run; every claim is from reading code.

**Verdict: APPROVE WITH CHANGES.** The design is sound (variants as family members, separate attach path, whole-family transactions, deactivate before rollback). Seven of the eight
claimed tree defects are real and the fixes are right; one is wrong in its wording (F6). Three findings (A1-A3) break stated invariants and must be fixed in the spec before 05v-2a starts;
the rest can be folded into the part specs.

### Claims checked

| Claim | Result |
|---|---|
| F1 credits join | **Real.** `credits.service.ts:57-61` joins `p ON p.id = sp.product_id`; used by `forProduct` (:81), the catalog count and the list (:128-138). Fix (`sm.product_id`) is right; the unique index on `product_id` also makes the per-product lookup an index read. |
| F2 snapshot | **Real.** `snapshot.ts:68-70` loads every model; `seed-import.ts:1377-1431` turns any unplanned bound model into `family_has_unseen_child`. Anchor-only filter (`m.product_id = p.product_id`) is right. |
| F3 rollback / changeStatus | **Real.** `batch()` (`rollback.ts:111`) and `.249` require `SEED`; `changeStatus` (:334) walks `catalog_source_products`; seed rollback deletes `catalog_source_models WHERE source_product_id` (:157), which would silently delete sibling provenance if an anchor were rolled back, so the retain rule must run before that line. `referenced()` already treats `product_family_members` (CASCADE FK) as a reference and so retains such an anchor, which is safe but only by accident; adding it to `MINIMUM_REFERENCES` is right. |
| F4 replaceItem wall gap | **Real.** `editor.store.ts:1990-2084` has no `wallMountRefusal`; `addItem` (:1810) and `capturedReplaceRefusal` (:762) do. Calling it in `swapFamilyMember` is right. Reporting (not fixing) the gap for plain `replaceItem` is fine. |
| F5 `FamilyAxis.MOUNT` | **Real, absent from schema and migration; CV2-12 12g adds it.** The proposed `isPickerMember` is unsafe as written, see B2. |
| F6 `hasRequiredGeometry` | **Wrong wording.** The function exists: `apps/api/src/catalog/object-product.ts:14` (with `hasRequiredDimensions`, `hasRequiredPlacement`), used by `admin-assets`/`admin-costs`. It is a TS type guard over columns that are NOT NULL, not a DB predicate, so the conclusion "member visibility = `PUBLIC_WHERE`" is still right. Reword F6 and map family members through `isObjectProduct` + `hasRequiredPlacement` like the rest of the 03b3b boundary. |
| Duplicate cards | **Real and the main risk.** `list()` has no grouping; `cardsByIds` has no `takenDownAt`/`kind` predicate (:167-173). The ordering gate is weaker than the spec says, see A1. |
| 05f3 not in tree | **True for the importer.** There is no `BULK_ABO` kind, apply or CLI mode and no `variant-labels.ts`. Bulk manifest tooling exists (`a09-cli.ts`, `bulk.test.ts`, `testing/bulk-synthetic.ts`, `selection-r4.ts` loaders), as the spec assumes. |

### Findings

Severity: **A** = breaks a stated invariant or live safety, fix before spec approval; **B** = real defect, fix in the named part; **C** = improvement.

**A1. The "collapse live before attach" gate is not mechanical (spec F7, section 11, R5).**
(a) The dependency table says 6c depends on 6a, 6b only. F7's argument ("the importer commit that contains FAMILY_ATTACH also contains 05v-2") holds only if 6c is stacked on 2b.
(b) Post-deploy check 3 (`family: null` on cards) proves 2a is deployed, not 2b: with zero memberships both builds return `family: null`.
(c) `infra/catalog-import.sh` refuses only a *definite* image mismatch; "api down is not one" (script comment, ~line 169). An attach can therefore run with the API stopped, and the API that later starts is whatever is deployed.
*Fix:* (1) dependency table: 6c depends on 2a and 2b (hard, merge rule), and G-A2 additionally on 3a, 3b, 4; (2) add a build-time constant `CATALOG_CAPABILITIES = ['family-collapse@1']` exposed by the existing health/version endpoint and have `apply --kind attach` (and the wrapper) require a *running* api on the same image that reports it, failing closed; (3) replace check 3 with this probe; (4) merge 2a+2b into one deploy unit if separate deploys are possible.

**A2. 9.1 never says `apply.ts insertRecord` must write `catalog_source_models.product_id`.**
The migration makes the column NOT NULL. `insertRecord` (`apply.ts:395-416`) inserts the model row without it, and `catalog_source_models` has no entry in `INSERT_COLUMNS`, so no contract guard would catch it. Seed and BULK_ABO apply, the `catalog-import.db-check.ts` fixtures and any test that inserts model rows directly would all fail after the migration.
*Fix:* 6a lists `insertRecord` (`product_id: m.ids.productId`), every test fixture and the new `catalog_source_models` INSERT contract entry; the migration and this change ship in one part and one PR. Also state that 6a must merge before 05f3 (or 05f3 rebases onto it) so wave 1 anchors write the column.

**A3. Rollback of an attach batch can leave retained siblings as standalone ACTIVE cards (violates the hard invariant).**
9.6 step 2 deletes the membership rows of every sibling, including those retained because a saved design or favourite references them (step 3). A retained sibling is then an ordinary ACTIVE product listed as its own card. The runbook says "deactivate first", but `rollback --kind attach` does not enforce it.
*Fix:* in the same transaction, `rollback` sets every retained sibling `INACTIVE` (restoring `content_version`/`moderated_version` exactly as `changeStatus` does), or refuses unless all batch siblings are already INACTIVE or removable. Test: rollback without a prior deactivate with one design-referenced sibling leaves zero visible standalone cards. Record retained ids in the batch `counts` so a later reconciliation is possible.

**B1. `isPickerMember` / SQL filter against an enum value that does not exist yet (2a, 2b).**
`m.axis <> 'MOUNT'` makes Postgres raise `invalid input value for enum "FamilyAxis"` until 12g's migration lands, and `axis !== 'MOUNT'` is a TS2367 error on the generated Prisma union. Use an allow-list everywhere (API TS, SQL, client): `axis IN ('COLOUR','SIZE','COLOUR_SIZE','OTHER')`. It also fails closed for any future axis. `familySwapRefusal` must refuse a non-picker axis, otherwise a direct call could swap into a MOUNT member (12g owns that path via `setItemAnchor`).

**B2. `newest` ordering and family age are not in the SQL (2b, 4.5).**
The sketch orders reps by `p.created_at` of the representative. When a colour/size filter selects a later sibling, the family jumps to the top of `newest`, contradicting "attaching fresh siblings never makes an old family new". Carry `family_created_at = min(created_at) over all visible members` (computed from `product_family_members` joined to `PUBLIC_WHERE`, independent of the request filters) in `matched`, and order `newest` by it, then `gid`. Add a test for the colour-filtered case. Same for the vendor page and `NEW_ARRIVALS`.

**B3. Apply preflight HEADs one object only (9.4, mirrors `apply.ts:196-207`).**
For 267 products that was accepted; for 2,700 products in chunks a partly failed or mismatched upload would insert products whose GLBs are missing and only `report` (after commit) notices. *Fix:* before each chunk's `BEGIN` (outside the lock) HEAD the primary and mobile GLB of every CREATE member of that chunk through the public URL (about 1,000 HEADs per chunk), or require a persisted upload receipt bound to `uploadPlanSha`; any miss stops the run before writes.

**B4. Migration hardening (6a, section 3).**
(1) The spec relies on a "05v-1 deploy note" for `lock_timeout`, but `20261029110000_product_families` does not set one; `20261027213000_surface_integrity_on_specs` shows the house pattern: start the migration with `SET LOCAL lock_timeout = '10s'`. The FK on `products` takes SHARE ROW EXCLUSIVE, so a bounded wait matters even at 267 rows. (2) Assert in the DO block that exactly one CHECK on `catalog_import_batches.kind` remains after the swap (the inline name `catalog_import_batches_kind_check` is the Postgres default; if it differed, `DROP ... IF EXISTS` would be a silent no-op and `FAMILY_ATTACH` inserts would fail). (3) Add `CREATE INDEX catalog_source_models_source_product_idx ON catalog_source_models(source_product_id)` (the retain rule, FK checks and the attach snapshot filter on it). (4) `catalog_source_families` has two independent FKs (`anchor_product_id`, `(source, product_key)`) that can name different source products; use one composite FK `(source, product_key, anchor_product_id) -> catalog_source_products` backed by a unique index on those three columns. (5) The pre-existing models backfill is safe on live (267 rows, one model each); keep the DO-block guards, they are the right ones. Live count of 43 migrations equals the tree count, so confirm at G-D1 whether `20261029110000` is already applied before wording step 0.

**B5. Canary and kill-switch granularity (9.3, 9.6).**
(1) A canary chosen only by lowest `sha256(productKey)` can miss every wall, ceiling, surface and size/colour class. Stratify: require at least one family per axis class and mount present in the plan, filling the rest by hash. (2) `selection_sha256` is the same for the 717 and 2,009 sub-waves, so the "wave-level" kill switch cannot undo only the second sub-wave. Store a `wave` label (e.g. `seeded|new`) in `counts`, and let `deactivate|rollback --kind attach` take `--wave`.

**B6. Labels (05v-5).**
The rule is undefined for an anchor whose name equals the common prefix (empty tail): define it (e.g. the measured size, else "Standart"). `ordinalOnly` is decided per member; define the family-level hold rule (hold the whole family if any member is ordinal-only, as Q1 says "the family waits"). Admin label edits do not rename the product (`name` is a creation-time snapshot "Anchor, Label"), so title and chip can diverge; either regenerate the name in the same PATCH or state it as accepted.

**B7. Lazy family route and batch (2a).**
`GET /products/:id/family` for a requested DRAFT/deleted product returns the family of public siblings; restrict the "withdrawn requested row" exception to `INACTIVE`/taken-down rows (not DRAFT or deleted). `editorBatch` must return `familyId` for a withdrawn placed sibling too (otherwise a design holding a withdrawn sibling shows no picker and cannot swap out of it); `familyMemberCount` still counts visible picker members only.

**B8. Part split (section 2).**
2a bundles three unrelated things: the read contract, the vendor PATCH guard plus exception-filter mapping, and PLACE accounting. Split the write-side guards (vendor PATCH + filter + PLACE) into `05v-2c` that can land first and independently (the guard is already needed by the 05v-1 triggers). 3c is marked S but contains a new audited PATCH endpoint, UI and two views; mark it M. Add to the test matrix: OpenAPI/`schema.d.ts` regeneration check, admin/vendor i18n keys (`admin.family.*`, `vendor.family.*` are not listed; section 6 lists only catalogue keys), the PATCH `axis` whitelist (no `MOUNT`) and `colourHex`/axis CHECK mapped to 400 not 500, and a saved-design reload test with a withdrawn and a retained sibling.

**C1.** Performance is plausible. At about 7,700 products the CTE plus `DISTINCT ON` is a sort of a few thousand rows per query, no worse than today's unindexed `ORDER BY place_count...`. Existing indexes (`product_family_members` PK on `product_id`, `(family_id, sort_order)`, `searchVector` GIN, category recursion) suffice; no new index for the read path. Only the provenance index in B4 is new. Keep the stated latency measurement in 2b and fix a budget (list p95 under 150 ms locally, category tree under 100 ms) so it is a gate and not a report.
**C2.** Relevance without `q` ranks the family by the representative's `place_count`; a popular sibling does not lift the family. Accept in v1 and say so, or rank by `max(place_count)` over visible members.
**C3.** `PLACE` is counted per `(id, productId)` pair, so swapping A to B to A across autosaves counts B repeatedly. Acceptable; note it.
**C4.** The placeholder vendor's active listing quota (`entitlements.service.ts:139`, `listing.activate`) is checked on normal activation; the importer bypasses it, but an admin restore through a quota-checked path would fail for 7,000+ listings. Wave 1 already has this; mention in the runbook.
**C5.** Retained, never-re-attached siblings (9.6 step 5) are a permanent family hole. Fine for v1; add the retained ids to the post-rollback report so they can be handled by hand.

### Area notes

- **Read contract and collapse.** One card per family is achieved on list, search, category, room-type, home, vendor page and other-from-vendor; counts are correct if the tree uses distinct `(category_id, gid)` as specified (the current `groupBy` roll-up would double count). Missed surfaces to list explicitly as "unchanged on purpose": `favorites`, editors' picks, `sharing.service.ts` published-product filter, admin lists, vendor analytics and `entitlements` active counts (they count rows, not cards). The map `category` filter (`vendors-public.controller.ts:79`) only decides vendor visibility and needs no collapse.
- **Editor swap.** Placement validity across size, mount and anchor is covered by steps 1-5 once B1 and the F4 guard are in. Undo is one step because `replaceItem` commits once; saved designs keep working because a swapped item stores the sibling's own `productId` and server `catalogFor` resolves INACTIVE products (visibility only affects pricing). The server's "stored item stays saveable" compat baseline is per `(productId, anchor)`, so a swapped item is judged by current rules, which is the correct behaviour. Tint `variantId` is dropped on swap; show the existing notice if the previous item had one.
- **Importer attach.** Plan/apply idempotency is sound: deterministic ids, NOOP on equal `record_sha256`, no UPDATE of existing rows, per-chunk in-transaction recompute under `FOR SHARE`, and a rerun after a crash plans only the remainder. A half-applied wave is repairable by re-plan; a half-uploaded R2 set is repairable because keys are immutable and per member (`If-None-Match`, HEAD verify). The gaps are B3 (preflight breadth), A3 (rollback), and CONFLICT classes (`member_changed`, `member_foreign_binding`) that have no documented operator remedy: add one line each to the runbook (investigate, then rollback of that batch or an owner-approved re-pin).
- **Live gates.** Order is right (deploy, labels, smoke, plan, R2, backup, canary, rest). Un-gated risk: the API capability probe (A1) and the per-chunk object check (B3). The 6-8 GB bundle transfer and R2 storage/class-A cost are not stated as an owner decision (see Q8).

### Owner questions

1. Hold ordinal-only families: **sensible**. Add that held siblings are simply not imported (see Q8) and that the count is part of the G-L report.
2. Admin label/default editing: **sensible**; keep "no detach" but say a mis-grouped member is handled by take-down (it disappears from the card and picker).
3. Seeded-family siblings first: **sensible and low risk** (seed is live; anchors are reviewed). Needs 6a migration live first, which is already in step 0.
4. Canary of 25 families: **sensible** with the stratification in B5.
5. Notice plus undo: **sensible**; save is already blocked while a BLOCK remains, so the user cannot persist a broken swap.
6. Sibling price rule: **sensible**; all ABO prices are indicative. The "₺min'den" label must appear wherever `priceMin < priceMax`, including the mobile card.
7. Per-member reviews and favourites: **sensible** for new imports with no history.

**Missing questions to add:**
- **Q8 (cost and data).** The sibling bundle is about 6-8 GB and 12,000-16,000 R2 objects (anchors already add a larger set in wave 1). Cost is small (storage at R2 list price, one-time PUTs), but AGENTS.md requires cost decisions to be surfaced: state the figure at G-R1 and ask for acknowledgement.
- **Q9 (held siblings).** Siblings that are STAGED for `mount_differs`, `label_ordinal_only` or `anchor_inactive` stay unimported. Should `mount_differs` siblings instead become standalone products later? Recommend: no for wave 2, list them in the report.
- **Q10 (SEO).** Per-member URLs duplicate content (R10); confirm canonical-to-default as a follow-up, not part of wave 2. Recommend: accept now.

### Required edits before approval

1. A1: dependency table, capability probe, wrapper rule, replace check 3.
2. A2: add `insertRecord`/fixtures/INSERT contract and the merge-order sentence to 6a.
3. A3: rollback sets retained siblings INACTIVE (or refuses), with a test.
4. B1-B8 folded into the named parts; reword F6; set the header base to f014441; add Q8-Q10.

**APPROVE WITH CHANGES**
