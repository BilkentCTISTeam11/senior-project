# CV2-05v — Product variants (ABO sibling models as variants of one product)

ClickUp z8tj1hpghp (subtask 4). **Revision 2 — 2026-10-27.** Spec only, incorporating the independent architect's
APPROVE WITH CHANGES (M1–M7, m1–m10) and the updated 05f §4.4/§6 contract. Code claims below were rechecked against the
working tree at HEAD `53de945`; concurrent uncommitted 03c/importer work is not a completed dependency. No implementation,
DB, server or test execution is claimed by this revision. Only this spec and the review's appended Resolution note are edited.

**Owner decision (2026-10-27, end of CV2-05f):** "varyant desteğinin de specini yazalım. Buna göre ürünlerin varyantlarını da
ekleyelim." Remaining ABO catalogue: ~4,560 new families and ~720 siblings of already-seeded families; siblings are imported as
variants, not dropped and not shown as ~7,000 separate cards.

Related source specifications (current code evidence rechecked separately in Appendix B): `CV2-05f-bulk-abo-pipeline.md`,
`CV2-05b-seed-import-plan.md`, `CV2-05-seed-import.md` (§2, §5), `CV2-00-catalog-plan.md` §3 and §5b-5,
`CV2-03-surface-products.md`, `CV2-07b-mount-editor.md`, and the code listed in Appendix B.

## 0. Summary

1. **Vocabulary trap.** `CV2-00` §3 "Categories and variants" uses "variant" for *category sub-types* (a tree leaf), not product
   variants. In code, `ProductVariant` (Prisma, `VariantType` MATERIAL/COLOUR/FINISH) is a **tint**: name, hex/texture value,
   `priceDelta`, stock; it owns no asset, image or size, and the web only recolours the one shared mesh
   (`PlacedItemMesh.tsx variantColour`). Dimensions are "fixed per product; variants share them (FR-VND-06)" (schema comment on
   `Product.width`). So today **no product variant concept exists that can carry a different 3D model or size.** This spec adds
   it and keeps the tint variants untouched.
2. **Recommendation (decision D1): a variant is a *family member product*, not a row on `ProductVariant`.** Each ABO sibling stays
   an ordinary `Product` (own `Asset3D`, images, dimensions, price, stock, moderation, slug), and a new one-to-one membership table
   groups the products of one family and carries the option data (label, axis, swatch colour, default flag). The catalogue shows
   the family once, the product page and the editor offer a picker, and **a placed item references the sibling by its own
   `productId`**. Swapping variants in the editor is the existing, reviewed `replaceItem` path (pose kept, dims re-validated).
   Consequences that matter: no scene schema change (`SCHEMA_VERSION` stays 1), no change to `PlacedItem`, `ProductDims` keys,
   `summarizeCost`, `validateScene`, the version/`isCurrent` domain, any of the six asset writers, or the R2 key layout; the
   feature DDL is additive (two domain tables; importer provenance is separate), with zero rewritten existing product rows. Rollback follows §3.3 and §7.5.
3. The "obvious" design (variants own assets/images/dims on `ProductVariant`, tuple `(productId, variantId, assetVersion)`
   everywhere) is evaluated in §2 and Appendix A. It is the contract the owner-facing text of `CV2-05-seed-import.md` §5 describes,
   and it works, but it reopens the engine's `Map<productId, ProductDims>` contract (about 25 call sites), the asset version
   domain, `setCurrent` (which clears *all* other assets of a product) and every asset writer. It is recommended only if the owner
   wants **one URL / one review pool per family** more than the cost.
4. Importer: ids of bound rows come from provenance. At CREATE the family's **anchor** (the seed or representative model) gets
   `productId = uuid5(NS, productKey)`, so the 267 seed products and any 05f representative-first import stay valid; non-anchor
   members use `uuid5(NS, modelKey + ':product')`. Siblings arrive later in a `FAMILY_ATTACH` batch that creates new rows and one
   family row and **rewrites nothing that exists**. 05f can therefore go live representatives-first with zero rework (owner Q2).
5. Delivery: eight parts (05v-0 … 05v-7, §9). Only 05v-1/05v-2 depend on the 03c commit (`schema.prisma`, `products.service.ts`,
   `openapi.json`/`schema.d.ts` are modified in the tree today).

## 1. Verified current state (what the design must fit)

| Area | Fact | Where |
|---|---|---|
| Scene | `PlacedItemSchema` has `productId`, `variantId: nullable default null`, `assetVersion` (positive int). `SCHEMA_VERSION = 1`; "additive optional fields are allowed without a bump". | `packages/scene-schema/src/index.ts:16,186-200` |
| Tint variants | `ProductVariant {name, type VariantType, value, priceDelta, available, sortOrder, sku, stock, minStock, leadTimeDays}`, no asset/image/size relation. Cost uses `variant.priceDelta`; web tints the mesh. | `schema.prisma:642-697`, `packages/scene-engine/src/cost.ts:55-61`, `PlacedItemMesh.tsx:724-826` |
| Assets | `Asset3D {productId, version Int @default(1), isCurrent, status, glbUrl, mobileGlbUrl, bounds*, heightMap, recessDepth, recessShape}`; index `(productId,isCurrent)`, **no unique on version or on current**. Version allocation is `count + 1` in `vendor-assets.controller.ts:114,155` and `admin-model-requests.controller.ts:215`. `setCurrent` sets `isCurrent=false` for every other asset of the product. | `schema.prisma:743-780`, `assets/object-promotion.ts:16-20` |
| Engine keying | `validateScene(room, scene, products: ReadonlyMap<string, ProductDims>)` looks up `products.get(item.productId)`; the same key is used in `anchors.ts:62-72` (compat baseline), `cost.ts:49`, `lighting.ts:287`, `mountRules.ts:67`, `recessPlacement.ts:118,216-321`, `surfacePlacement.ts:170`, `surfaceBindings.ts`. Server `catalogFor` and web `dimsOf` build that map with the shared `productDimsOf`. | `packages/scene-engine/src/*` , `designs.service.ts:253-305`, `editor.store.ts:376-381` |
| Recess/09a | Per product: `assembleRecess` + `pickCurrentValidated(assets)` (strict `isCurrent && VALIDATED`), exposed as `currentValidatedAsset`, `resolvedRecessDepth`, `recessEligible`, `recessPlacementReason`. | `catalog/recess.ts`, `recessMetadata.ts:34` |
| Catalogue API | `ProductsService.list` (raw SQL over ids, `PUBLIC_WHERE`), `cardsByIds`, `toEditorProduct`/`editorBatch` (`GET /products/batch`, ≤100 ids), `detailBySlug` (`GET /products/:slug`). Cards also come from `HomeService` (`NEW_ARRIVALS`, editors' picks), `VendorsPublicController` (48 newest of a vendor), `FavoritesService`, and "other from vendor" in `detailBySlug`. `CategoriesController.tree` counts products per category. | `catalog/*.ts` |
| Editor | `replaceItem(itemId, product)` keeps the item in place, requires `allowedAnchorsOf(product).includes(item.anchor)`, re-levels wall/ceiling/floor position for the new size, re-supports surface guests incl. recess, sets `variantId: null`, `assetVersion: product.asset?.version ?? 1`, one undo step, refuses as a whole on guest failure. `CatalogSheet` has `mode: 'replace'`. | `editor.store.ts:1516-1600`, `CatalogSheet.tsx` |
| Web/mobile | Web `ProductPage` and mobile `product/[slug].tsx` render tint chips and `variantPrice`; mobile `media.tsx` takes `slug` + `variant` params; mobile editing is the web editor in a WebView. Cards: `ProductCardView` (web), `catalog/ProductCard.tsx` (mobile). | paths in Appendix B |
| Importer | 05b: Product/Asset/Image/vendor ids UUIDv5 (D1), keys `products/<productId>/assets/<assetId>.glb`, `…/images/<imageId>.<ext>` (D5), tables `catalog_source_products` (UNIQUE(source, product_key) → product_id), `catalog_source_models` (UNIQUE model_key, asset_id), invariant `multi_model_family_unsupported`, siblings `family_has_unseen_child`. 05f §4.4 freezes anchors by `(admitted desc, no front flag first, distinct images desc, triangles desc within limits, id asc)`; its existing-schema bulk selection and families side file feed separate `BULK_ABO` and `FAMILY_ATTACH` waves. These are planned contracts; in-progress importer work is not assumed complete. | 05b §2.1-2.5, 05f §4.4 |
| Registry | `createAboRegistry` → `familyKey = abo:family:<sha256(NFC key)[:32]>`, `indexRegistry`, `planIdentity(record)` → `{productKey: familyKey, modelKey: '<source>:model:<modelId>', imageKeys}`. | `catalog-manifest/src/identity.ts` |

**Inherited read-only measurements from revision 1 (not recomputed in revision 2; planning context only) on the pinned local inputs (read only, `abo-families.json` + `abo-mapped.json`):** 4,779 families, 3,437 singletons,
**1,342 families with ≥2 models (4,078 models)**, largest 21. Of the 1,342, **693 differ by more than 5% in some extent
(size variants)** and 649 are same-size (colour/fabric variants). 105 families contain models with identical names. 726 distinct
trailing name fragments ("Grey", "12\" x 12\"", "Set of 2", "2-pack"); the top-40 are colours, finishes and sizes. Top categories
of multi-model families: hali 179, tablo 152, kanepe 137, koltuk 107, sandalye 93, puf 89. (05f's own counts for the remaining
set, ~1,154 new multi-model families / ≈2,012 new siblings and ≈720 siblings of seeded families, are used as given; the plan
recomputes everything from the pinned registry.)

## 2. Options and decision

| | **A. Variant owns asset/images/dims** (`ProductVariant` extended, tuple everywhere) | **B. Family of member products (recommended)** | C. One product per model, no grouping |
|---|---|---|---|
| Matches owner decision | yes | yes (picker, one card, one family) | no (7,000 cards) |
| Scene reference | `(productId, variantId, assetVersion)`; needs a variant-aware dims key | `productId` of the sibling; `variantId` stays the legacy tint | `productId` |
| Engine / validation / cost / lighting / recess | every `products.get(item.productId)` site becomes tuple-aware (≈25 sites + web `dimsOf` consumers ≈15) | **unchanged** | unchanged |
| Version/current domain | per-variant or global with collision-free allocation; unique-index audit of old data; `setCurrent` must scope by variant | **unchanged** (per product) | unchanged |
| Asset writers (vendor ×2, admin approve/reject, model-requests, worker `db.ts`, promotion locks) | all need scope + lock order change (03b3c reopened) | **unchanged** | unchanged |
| Per-variant defect handling (05f: defective ids go `INACTIVE`, reversible) | needs a variant availability state beyond `ProductVariant.available` (which is tint-level) | **free**: member product is `INACTIVE`/taken down individually; picker and card hide it | free |
| Moderation | per product only; a bad variant is hidden inside an approved product | **per member** | per product |
| Reviews / favourites / inquiries / place count | shared at family level | per member (a colour is favourited, an inquiry names the exact colour) — see R4 | per product |
| URL / SEO | one page; variant is page state | one page **per member**, picker navigates between them | one per model |
| Cards | needs variant swatches on a product | needs a server-side collapse (SQL) | none |
| Old scenes | must preserve `variantId=null` + pins; compatibility rule for legacy variants | **untouched** (no old scene references a family) | untouched |
| Reversibility | hard (variant rows own assets) | **remove family provenance first (§3.3), then two domain tables → standalone products remain valid** | n/a |
| Size | ≈2× B, touches engine + all writers + mobile derivative selection | additive, API/web/mobile read paths + importer | none |

**D1 decision: B.** Reason in one line: it moves the "which model" question to the one place the system already answers it (the
product), instead of adding a second axis to every consumer. The costs B accepts are (i) reviews/favourites/inquiries are not
pooled across a family (R4), (ii) a family needs a server-side collapse in listings, (iii) the anchor product's name has no
variant suffix (§7). If the owner prefers A, Appendix A lists the exact additional scope; the importer identity and label work
(§7, §8) is reusable.

## 3. Data model

### 3.1 Tables (additive migration `apps/api/prisma/migrations/20261028120000_product_families/`)

```prisma
enum FamilyAxis { COLOUR  SIZE  COLOUR_SIZE  OTHER }

/// A set of OBJECT products that are the same article in different colours/sizes. Exists only for families
/// of two or more products (a lone product has no family; the importer creates the row on the first attach).
model ProductFamily {
  id        String   @id                       // uuid5 for imported families; application-supplied uuidv7 otherwise
  vendorId  String   @map("vendor_id")
  createdAt DateTime @default(now()) @map("created_at")
  vendor    VendorProfile         @relation(fields: [vendorId], references: [id], onDelete: Cascade)
  members   ProductFamilyMember[]
  @@map("product_families")
}

model ProductFamilyMember {
  productId String     @id @map("product_id")
  familyId  String     @map("family_id")
  /// Public Turkish option label, 1..40 chars, unique within the family ("Lacivert", "87 inç", "40 × 60 cm").
  label     String
  axis      FamilyAxis
  /// Swatch colour, only for axis COLOUR/COLOUR_SIZE, from the curated colour dictionary; null renders a text chip.
  colourHex String?    @map("colour_hex")
  isDefault Boolean    @default(false) @map("is_default")
  sortOrder Int        @default(0) @map("sort_order")
  createdAt DateTime   @default(now()) @map("created_at")
  product   Product       @relation(fields: [productId], references: [id], onDelete: Cascade)
  family    ProductFamily @relation(fields: [familyId], references: [id], onDelete: Cascade)
  @@unique([familyId, label])
  @@index([familyId, sortOrder])
  @@map("product_family_members")
}
```

`Product` gains `familyMember ProductFamilyMember?`; `VendorProfile` gains `families ProductFamily[]`. **No column on `products`**
(no content-touch trigger fires, existing rows are not updated, the table stays lean).

Raw SQL in the migration (same style as 03c, asserted by the DB-check):

- `CHECK (char_length(btrim(label)) BETWEEN 1 AND 40 AND label = btrim(label) AND label IS NFC NORMALIZED AND label !~ <Cc, Cf, U+2028/2029, Zs-except-space class>)` (as built in 05v-1; the app validator `isAcceptableFamilyLabel` mirrors it);
  `CHECK (colour_hex IS NULL OR colour_hex ~ '^#[0-9a-f]{6}$')`;
  `CHECK (colour_hex IS NULL OR axis IN ('COLOUR','COLOUR_SIZE'))`.
- `CREATE UNIQUE INDEX product_family_members_one_default ON product_family_members (family_id) WHERE is_default` (at most one
  default; the importer always writes exactly one; reads fall back dynamically, §4.1).
- Constraint trigger `product_family_members_object_only` (deferred, like 03c's): the member product is `kind = 'OBJECT'`,
  `is_bundle = false`, and `products.vendor_id = product_families.vendor_id`. Recheck the final committed state on
  membership INSERT/UPDATE and `products UPDATE OF vendor_id, is_bundle, kind`, plus `product_families UPDATE OF vendor_id`.
  Immediate BEFORE triggers `products_vendor_immutable` and `product_families_vendor_immutable` reject any actual vendor change
  (`NEW.vendor_id IS DISTINCT FROM OLD.vendor_id`), including on standalone products; setting the same value is allowed.
  `kind` stays guarded by existing `products_kind_immutable`. Use SQLSTATE `23514` with stable constraint names; membership/bundle
  failure is `product_family_members_not_bundle`, vendor failures use the respective immutable constraint names; a cross-vendor member (INSERT/UPDATE) fails with `product_family_members_vendor_match`, a non-OBJECT member with `product_family_members_object_only` (the 05v-2 filter maps the not-bundle, vendor-match and immutable names). The deferred membership lookup takes `FOR SHARE OF p` (write-skew race on `is_bundle`).
- **Service guard / HTTP contract (05v-2):** the existing vendor PATCH handler is `VendorProductsController.update`, with no separate
  vendor-product service today. Put the reusable service-level membership preflight in `catalog/product-families.ts` and call it
  from `catalog/vendor-products.controller.ts` **before** bundle validation, variants deletion or any write: a member with prospective
  `isBundle: true` returns HTTP 409 `FAMILY_MEMBER_NOT_BUNDLE`. All bundle-changing import paths must use it or map the DB backstop.
  In `common/http-exception.filter.ts`, map the known family constraint failure (including Prisma-wrapped commit failures) to this
  409; match the named constraint plus SQLSTATE, never turn arbitrary `23514`/Prisma errors into that code. Keep internal SQL out
  of the response. DB triggers remain authoritative under races/direct SQL.
- **No category equality is enforced** (an admin may recategorise one member; the family then still groups, the picker hides members
  that do not allow the placed item's anchor, §5).

### 3.2 What a variant is, per concern

| Concern | Rule |
|---|---|
| 3D asset, images, dims | the member's own `Asset3D` rows, `ProductImage` rows and `Product.width/depth/height` — exactly as for any product; the importer's measured-bounds gate runs per member (05a/05b gate unchanged) |
| Option attributes | `label`, `axis`, `colourHex` on the member row; for facets also `Product.colours = [canonical facet token from §8]` when a colour was resolved (so `?colour=` finds the family through the member that matches) |
| Price | each member's own `Product.price`. Imported siblings: same-size siblings (all extents within 5% of the anchor) share the anchor's price; size siblings get `anchorPrice × clamp(memberFaceArea/anchorFaceArea, 0.5, 2.5)` rounded to 50 TRY. Face area uses the pinned import mount: WALL `w·h`, FLOOR/SURFACE `w·d`, CEILING `w·d`; never the editor's transient mount. Both areas must be positive/finite; otherwise STOP the plan. Deterministic, indicative, no owner approval needed (05b already treats ABO prices as indicative) |
| Stock | per member `Product.stock` (null = untracked; imported members null). Tint `ProductVariant.stock` is unchanged and unrelated |
| Default | the anchor (`isDefault = true`); fallback when the default is not publicly visible: the lowest `sortOrder` visible member. No admin default-switch endpoint in v1 (non-goal; takedown of the anchor already promotes the next member) |
| Order | anchor `sortOrder 0`, then members by `byteCompare(modelId)` (stable across runs) |
| Name / slug | anchor keeps its 05b name/slug. A non-anchor's `name = "<anchor name>, <label>"` (so search and the cost sheet tell members apart), `slug = slugify(name) + '-' + 8 hex of sha256(modelKey)`. 05b's slug suffix is `sha256(productKey)`, which would **collide for same-named siblings**, hence the model-key suffix. Names/slugs are creation-time snapshots: anchor renames never rewrite existing siblings |
| Category, vendor, kind | members copy the anchor's category and vendor at creation (importer rule; the DB enforces vendor and OBJECT only) |
| Licence/provenance | per member, unchanged (05b `catalog_source_models`) |

### 3.3 Migration and rollout

- 05v-1 domain DDL only; **no backfill, no UPDATE of any existing row** (must be verified by the migration-check: row-count and per-table checksum of
  `products`, `assets_3d`, `product_images`, `designs`, `bundle_members` equal before and after). The later provenance-only
  follow-up/backfill, if needed, belongs to 05v-6 (§7.3) and must not rewrite products.
- Local only: planned application on `keyif_catalog_e2e` (test) and `keyif_catalog` (operator step); never `keyif_mobile*`/`keyif_editor`.
- Live: the tables arrive with the normal `main` + `infra/deploy.sh origin/main` migration, empty. **Live data writes (family and member rows) happen only through the importer under the existing G-B1/G-A1 gates** (manual backup + restore rehearsal, plan sha, owner go). A backup is taken before the deploy that carries the DDL as for any migration.
- Schema rollback before import: remove family-specific triggers/functions, member/family tables and enum; existing product data
  stays intact. After 05v-6 exists, export the batch audit, remove dependent `catalog_source_families` rows/table first (RESTRICT),
  then the domain DDL and family-only API code. Do not use CASCADE to bypass provenance. Per-batch data rollback is §7.5, not DDL DROP;
  all surviving products/scenes/assets remain valid standalone. Live rollback requires the same backup/owner gates.

## 4. API contract

All response changes are **additive**: family references/details are nullable; added counts and flags have explicit numeric/boolean defaults. Old clients receive collapsed listings and ignore the new fields.

### 4.1 Cards (`ProductCard`, `ProductsService.cardsByIds`)

New field `family: ProductCardFamily | null` (null for a product with no family or with fewer than 2 visible members):

```ts
ProductCardFamily  { id: string; memberCount: number;            // visible members, incl. this card's product
                     axis: FamilyAxis;                           // COLOUR | SIZE | COLOUR_SIZE | OTHER (union over visible members)
                     priceMin: number; priceMax: number;
                     swatches: FamilySwatch[] }                   // card's own product first, then sortOrder, max 6
FamilySwatch       { productId: string; slug: string; label: string; axis: FamilyAxis; colourHex: string | null;
                     thumbnailUrl: string | null; matches: boolean; has3d: boolean }
```

One extra batched query per page (`product_family_members` for the page's family ids joined to the public-visibility predicate),
no per-card query. `matches` means this member satisfies **the entire current request predicate**, including search, price,
colour, category and mount/anchor/3D filters; public visibility alone does not imply a match. `has3d` means that member has a
strict current VALIDATED asset (bundles cannot be family members). Compute match flags in the same batched query/CTE;
summary `memberCount`/`priceMin`/`priceMax` remain over all publicly visible family members, not just matches. Swatches retain
nonmatching visible members as disabled/dimmed options; neither page navigation nor editor insertion/replacement is actionable
when `matches` is false. In the editor `!has3d` also disables the option. Unfiltered cards set `matches` to public visibility.
`cardsByIds` must add `takenDownAt: null` to its existing predicate (05v-2), including favourites callers. "Visible" = the existing public predicate (`kind OBJECT`, `ACTIVE`, not deleted, not taken down, vendor
`APPROVED`) **and** `hasRequiredGeometry`. A card never carries another member's asset or recess fields.

### 4.2 Listing (`ProductsService.list`) — collapse

Rows are filtered per member first (`where` unchanged: search, category subtree, price, colour, material, style, `has3d`,
`mountable`, `allowsAnchor`, `anchorType`…), **then collapsed to one representative per `coalesce(family_id, product_id)`**:

```sql
WITH matched AS (
  SELECT p.id, coalesce(m.family_id, p.id) AS gid, coalesce(m.is_default,false) AS is_default,
         coalesce(m.sort_order,0) AS member_order, p.price
  FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
  LEFT JOIN product_family_members m ON m.product_id = p.id
  WHERE ${where}),
reps AS (SELECT DISTINCT ON (gid) id FROM matched ORDER BY gid, <repOrder>, id)
SELECT p.id FROM reps JOIN products p ON p.id = reps.id ORDER BY ${orderBy} LIMIT … OFFSET …
```

- `<repOrder>`: when sorting relevance with nonempty `q`, `rank DESC, is_default DESC, member_order ASC`, where `rank` is
  `ts_rank_cd(p."searchVector", keyif_search_query(q))` projected into `matched`. For relevance without `q` or newest,
  `is_default DESC, member_order ASC`; for `price_asc`/`price_desc`, price ascending/descending then default and member order.
  Every representative ordering ends with member `id`. Final relevance order uses the chosen member's rank; price uses its price. A colour filter therefore shows the family through the member that **matches**
  (a grey filter shows the grey sibling even if the default is blue).
- Final `ORDER BY` always ends with `p.id` (stable pagination across ties). `total` = `count(DISTINCT coalesce(family_id, id))`;
  `facets` stay computed over matched members (unchanged query).
- Same collapse (one representative per family) for: `HomeService` `NEW_ARRIVALS` (otherwise a 10-colour import floods the
  module), the vendor page's 48 newest (`vendors-public.controller.ts`), and "other from vendor" in `detailBySlug` (which also
  excludes the product's own family). **Not** collapsed: favourites, editors' picks (explicit ids), vendor/admin product lists.
- **Family age:** compute `familyCreatedAt = min(created_at)` across all publicly visible members **before** request filters or
  limits. `NEW_ARRIVALS` applies its age window to that value and orders families by it DESC, then id. General newest and vendor
  newest likewise use family age; attaching fresh siblings cannot make an old visible family new. Hidden members do not set age.
- Vendor profile `productCount` and map `vendor.productCount` both count distinct visible family/standalone group ids, independently
  of the profile's 48-card limit. Map counts retain their current vendor-wide scope (city/category select vendors, not count scope).
- `CategoriesController.tree` computes each node's `count(DISTINCT gid)` over its actual visible descendant category set **including
  itself**, with the full public predicate. Never add child scalar counts: a family split by an admin across sibling leaves counts
  once at the parent and once in each relevant leaf. Parent count must equal an otherwise-unfiltered subtree listing's `total`.
  Keep hidden-subtree and room-tag behavior intact.
- A shared helper `apps/api/src/catalog/product-families.ts` owns the predicates, the collapse SQL fragment and the swatch/summary
  assembly; `ProductsService`, `HomeService` and `VendorsPublicController` call it (no duplicated SQL).

### 4.3 Detail, lazy family read and compact editor batch

```ts
ProductFamilyDetail { id: string; axis: FamilyAxis; members: FamilyMember[] }
FamilyMember        = FamilySwatch & { selected: boolean; available: boolean;
                                       price: number; currency: string;
                                       width: number; depth: number; height: number;
                                       allowedAnchors: AnchorType[] }
// ProductBatch (and EditorProduct): only family metadata, never family.members:
{ familyId: string | null; familyMemberCount: number }
```

- `GET /products/:slug` keeps `family: ProductFamilyDetail | null` for this single-product request. `selected` identifies the
  requested member, never an asset's `isCurrent`. `matches` on this unfiltered detail is true only for public members.
- **New lazy public `GET /products/:id/family`:** UUID id, bounded ≤40 rows, returns `ProductFamilyDetail | null` (no membership
  or fewer than two public members → null). Register in `catalog/products.controller.ts` without changing `:slug` resolution.
  `VariantSheet` fetches only on open through React Query `['productFamily', productId]`, staleTime 30 seconds, refetch on open.
  Limit family creation to 40 members; oversized/corrupt families fail closed, never silently truncate/select a different family.
- Visibility: use the full public predicate and geometry guard for siblings. The requested row may be included when nonpublic
  only in the lazy editor-by-id response under the existing batch compatibility policy: `available:false`, and only the
  public-shaped fields already exposed for that requested id. The slug detail retains its existing authorisation rules; no new
  nonpublic preview access is introduced. Never expand other
  hidden siblings or unapproved-vendor/private information; no family means no new sibling information. Test requested withdrawn
  vs non-requested withdrawn rows separately. All members' `has3d`, anchors, dimensions and price are their own.
- `GET /products/batch` carries **only** `familyId` (nullable) and `familyMemberCount` (public members, zero for no family), using
  one grouped membership/count query returning ≤100 aggregate rows for ≤100 requested ids. No sibling image/asset/category hydration on design load;
  even a singleton-visible membership keeps its familyId so fresh same-family validation remains possible. Picker shows only
  when public count ≥2. `bundleMembers[].product` carries null/0, never a full family block.
- Each actual requested product still passes through `toEditorProduct`, `assembleRecess`, `pickCurrentValidated` and
  `currentValidatedAssetOf`. Batch's `currentValidatedAsset`, recess and `assetVersions` contracts stay unchanged. No member
  borrows another's mesh, bounds or recess fields; a missing validated asset produces `has3d:false` in family detail.
- DTOs: `FamilySwatchResponse`, `ProductCardFamilyResponse`, `FamilyMemberResponse`, `ProductFamilyDetailResponse` in
  `catalog/dto/product.response.ts`; register `FamilyAxis` enum; regenerate OpenAPI/schema. Nullable family detail is safe for
  old clients; compact batch metadata is additive. Do not expose source names/provenance on public family endpoints.
- `DesignsService.catalogFor`, `summarizeCost`, `validateScene` stay per-product and unchanged. **`DesignsService.save` changes:**
  `newlyPlaced` contains items whose `(id, productId)` pair is absent from the previous scene and whose product is in `dims`.
  Keep existing transaction/PLACE event shape and once-per-distinct-product increment per save; do not encode tuple keys with
  ambiguous delimiters. A same-id sibling swap emits PLACE for the new product; identical re-save, movement or tint-only change
  emits none. Rooms e2e (§9) verifies review eligibility and placeCount for the sibling.

## 5. Scene and editor

- **Reference.** A placed item references a variant by the variant's own `productId` (and that product's own `assetVersion`).
  `PlacedItem.variantId` keeps meaning "tint variant" and is `null` for family members. **`SCHEMA_VERSION` is not bumped and no
  field is added to `PlacedItemSchema`.** Justification: nothing about the stored item changes shape; the schema's rule is that
  only breaking changes bump the version, and this is not one.
- **Old scenes.** Every existing scene references a standalone product; those ids are never rewritten (anchors keep
  `uuid5(productKey)`, §7). Scene serialization, loading, duplicating, cost and inquiries stay compatible; saving a replacement intentionally corrects PLACE accounting (§4.3). A later withdrawal of a
  member behaves as any withdrawn product today (`available: false`, existing rendering path, FR-VND-02).
- **Swap in place.** New store action `swapFamilyMember(itemId, product): PlacementResult` in `editor.store.ts`:
  1. preconditions: the item exists, `product.id !== item.productId`, and `products[item.productId].familyId` is non-null and
     equals the freshly fetched `product.familyId` (a cache miss or a different family returns `{ok:false, reason:'editor.family.notSibling'}`);
  2. Before mutation recheck the freshly fetched candidate: `available === true`, `currentValidatedAsset != null`, same familyId,
     and effective `allowedAnchors` includes the item's anchor. If the source metadata changed, refresh it too; fail closed when
     identity cannot be confirmed. Refuse without changing scene/cache/history on failure. Then delegate to the existing `replaceItem(itemId, product)`, which already keeps the pose and anchor (wall item stays on its wall
     and is re-flushed for the new depth/width, ceiling/fixed-height items are re-pinned, floor items re-settle on the floor
     elevation, a surface item is re-supported including the recess variants, hosted guests are carried or the swap is refused as a
     whole), resets `variantId` to `null`, sets `assetVersion` from the new product and makes **one undo step**;
  3. after a successful swap, compare the engine issues involving the item before and after (the same `validateScene` call the
     store uses, `editor.store.ts:409`): a new `BLOCK` sets `placementNotice = 'editor.family.sizeBlocked'`, a new `WARNING`
     `'editor.family.sizeChanged'`. The swap stays committed (consistent with every other placement: `ROOM_BOUNDARY`,
     `WALL_PENETRATION`, collisions are surfaced as issues; save is blocked while a `BLOCK` remains); undo reverts it.
- **Re-validation of dimensions.** The swapped item is validated by the engine with the new product's `ProductDims`
  (`productDimsOf` over the sibling's own `asset` and `currentValidatedAsset`) on the client at once and by the server on save
  (`catalogFor` builds the same entry); the S-02 parity matrix needs no new column because no function signature changes.
- **Picker data.** `VariantSheet` opens the lazy family query (§4.3), shows loading/retry/empty states and no sibling fetch on
  normal design load. It disables `!has3d`, `!available` or anchor-disallowed members with an announced reason. Tap fetches that
  candidate and current member via `fetchProductsBatch([item.productId, id])`; recheck both fresh family ids before swap,
  and use the fresh candidate for the checks above. The fresh checks are authoritative. Preserve the specific `replaceItem` reason
  (recess, `editor.replaceAnchorRefused`, `editor.surface.*`), reserving `editor.family.swapFailed` for transport/unknown failures.
- **Catalogue sheet.** Add mode shows collapsed cards/swatches with `matches` and `has3d` eligibility. Disabled options never fetch
  or mutate. Tapping an eligible option fetches **that member**, rechecks available/currentValidatedAsset/active anchor filters,
  then adds or replaces it. The representative follows the same fresh checks. Replace mode hides the current item's family by
  card `family.id === current.familyId`; siblings remain accessible through VariantSheet.
- **Surface/mount/recess interactions** (CV2-07b/08b/09b1) need no new code: they run inside `replaceItem`.

## 6. Web and mobile UX

Shared rules: group heading by `axis` (`Renk` / `Boyut` / `Seçenekler`); a colour member with `colourHex` renders a swatch with its
label available as text and `aria-label`; others a text chip; selected state = ring + check mark (never colour alone); touch
targets ≥44 px; the picker is a `role="radiogroup"` with roving focus on web and `accessibilityRole="radio"`/`selected` on mobile;
disabled members are announced, not hidden, in the editor; a family with fewer than 2 visible members shows no picker.

**Web product page (`ProductPage.tsx`).** New `FamilyPicker` component under the title (above the tint chips, which are unchanged and
rendered in their own labelled section when a product has them; imported products have none). Each option shows the label, for
size/colour-size axes the dimensions in cm, and the price delta against the current member ("+₺1.500", nothing when equal).
Choosing an option does `navigate('/p/' + slug, { replace: true })`; `useProduct` gets `placeholderData: keepPreviousData` and the
gallery index resets, so the page does not flash empty. The member's own images, 3D model, dimensions, price, vendor block and
reviews are shown by construction.
**Web cards (`ProductCardView`).** Up to 6 swatch dots (24 px visual, 44 px hit area) under the image plus "+N" and, when
`priceMin < priceMax`, "₺min'den"; swatch tap navigates to that member's page; card tap opens the card's own product. Used by
Discover, Search, Home modules and the editor catalogue sheet.
**Web editor.** The selection toolbar's "Varyant" button shows when the product has tint variants **or** a family
(`availableVariants(product).length > 0 || product.familyMemberCount >= 2`). `VariantSheet` gets a top section "Model seçenekleri" (the picker above, one
tap = `swapFamilyMember`) and keeps the existing "Renk tonu" section for tint variants.
**Mobile product page (`product/[slug].tsx`).** Same `FamilyPicker` semantics as `Pressable` chips with `router.replace` to the
sibling slug; the tint `selectedVariant` state resets on slug change; `media.tsx` already takes `slug` so the 3D/photo viewer follows.
**Mobile cards (`catalog/ProductCard.tsx`).** Same swatch row; swatch `onPress` pushes the member's product. `searchState.ts`
`cardFromDetail` maps `detail.family` into `ProductCardFamily` for the recently-viewed list.
**Mobile editor.** It is the web editor in a WebView; no separate native work beyond the strings it already shares.
**i18n (tr/en, web and mobile locales):** `catalog.family.colour|size|options`, `catalog.family.more` (`+{{count}}`),
`catalog.family.priceFrom`, `catalog.family.selected`, `editor.family.title|swapFailed|noModel|anchorRefused|sizeChanged|sizeBlocked|notSibling`.

## 7. Importer integration (aligned with 05f rev 2, §4.4 and §6)

05b/05f describe future importer contracts; do not assume concurrent WIP implements them. This revision edits neither document.
The 267 seed goes first, 05f3 imports representatives, 05f3b attaches siblings after 05v-1/2/5/6. Never relax wave 1's
`multi_model_family_unsupported` guard: only FAMILY_ATTACH supports multiple models for a family.

### 7.1 Frozen inputs and anchor authority

- **`selection-r4-bulk.json`** uses the existing `SelectionSchema`: `records` = unchanged r3 267 + admitted new anchors,
  existing revision shape, base r3 sha; no `families` field or new policy revision. Siblings are not imported by this file.
- **`selection-r4-families.json`** is a separate committed, SHA-pinned side file:
  `families:[{productKey, anchor, members:[…]}]` (every admitted member, including anchor and siblings of seeded families),
  `staged` only for gate failures, pinned rule text, `derivation:{dryRunReportSha256,candidatesSha256}`. Pin both selections,
  labels, registry and report in the attach plan; verify before plan and apply. Model keys/ids must be unique; sets and anchor
  references must reconcile with bulk selection/provenance and run-2 report. Gate-failed models cannot CREATE in wave 2.
- **Already bound productKey:** resolve `catalog_source_products.product_id`, then its bound model via
  `catalog_source_models.product_id`. This model **is the anchor**. Never reselect by images, gate flags, triangles, names or
  source ordering. A missing/ambiguous binding or side-file anchor disagreement STOPs the entire plan with `anchor_mismatch`,
  zero writes. For seeded families this preserves the r3 model; a later frozen revision cannot silently replace a bound anchor.
- **Unbound productKey, CREATE only:** use the frozen 05f ordering
  `(admitted desc, no front flag/information first, distinct images desc, triangles desc within limits, id asc)` exactly as
  pinned by 05f. Apply never recomputes it. A revision after owner sampling needs a fresh frozen revision and gates, per 05f.

### 7.2 Identity and storage

Bound products/assets/images always take ids from provenance. UUID formulas apply only when creating an unbound row:
anchor product `uuid5(NS, productKey)`; sibling product `uuid5(NS, modelKey + ':product')`;
family `uuid5(NS, productKey + ':family')`; asset `uuid5(NS, modelKey + ':asset:1')`;
image `uuid5(NS, modelKey + ':image:' + sha256)`. A preexisting unrelated id is CONFLICT, never adopted by its deterministic id alone.

R2 layout remains per member product: `products/<productId>/assets/<assetId>.glb`, `…/<assetId>.mobile.glb`,
`products/<productId>/images/<imageId>.<ext>`. No cross-member object sharing. Print **per-wave** exact objects/bytes at G-R1:
`Σ(1 + (mobile ? 1 : 0) + images)` over that wave's created records. 05f's anchors-only planning estimate is 22–27k objects,
10–13 GB; siblings are additional, never assumed included in an old 25–35k estimate. Uploads stay sharded/idempotent,
If-None-Match guarded with HEAD verification, rate caps and rollback by plan sha; never touch seed objects.

### 7.3 Insert-only provenance

- `catalog_source_products` remains UNIQUE(source, product_key) → anchor product; **no `family_id` column and no UPDATE on attach**.
- `catalog_source_models` adds `product_id TEXT NOT NULL UNIQUE → products(id) RESTRICT`, retaining its existing batch_id,
  source_product_id and asset/record binding. Before importer deployment amend its migration; if 05b-2 lands first, a follow-up
  migration backfills from `assets_3d.product_id` with uniqueness/orphan checks and a STOP before DDL on inconsistent rows.
- Add **`catalog_source_families`**: `id`, `batch_id → catalog_import_batches RESTRICT`, `source`, `product_key UNIQUE`,
  `family_id UNIQUE → product_families RESTRICT`, `anchor_product_id → products RESTRICT`, `created_at`.
  Keys are source-prefixed (same canonical productKey as source_products); CHECK source/key compatibility; batch kind FAMILY_ATTACH.
  Insert this row only when the batch creates the family; it identifies the anchor member created by that same transaction.
  Existing families reuse the row, never update it; model batch provenance identifies each newly added sibling member.
- Batch kinds add BULK_ABO (05f) and FAMILY_ATTACH. All attach writes are INSERTs of new rows; no product/provenance content,
  moderation/version, manual name or price is rewritten. Rollback may delete owned bindings under §7.5; this does not permit
  ordinary UPDATE/upsert of bindings. Retained batch/audit reports record deleted bindings and retained rows.

### 7.4 Plan and apply

- Per-family plan:
  `{productKey,familyId,anchorModelId,members:[{modelId,modelKey,productId,assetId,imageIds,slug,name,label,axis,colourHex,sortOrder,isDefault,class}]}`;
  classes CREATE / NOOP / CONFLICT(reason) / STAGED(reason). Exactly one anchor, anchor in members, ≤40 members, unique labels,
  same vendor/category at creation. Existing admin category divergence yields `family_category_diverged`, not a forced rewrite.
- Bound model with equal record sha → NOOP (retain manual edits); different sha → CONFLICT `member_changed`. Unbound sibling
  CREATE only when its provenance-bound anchor is eligible and the pinned gates pass. Missing binding → STAGED `family_not_bound`.
  Deleted/taken-down anchor → STAGED `anchor_withdrawn`; recategorised anchor → STAGED `family_category_diverged`.
  **Until Q3 is answered, an INACTIVE anchor also stages siblings as `anchor_withdrawn`**; report this separately as
  `anchor_inactive` detail with count of withheld siblings. This is a pending publication policy, not an approved permanent rule.
- One admitted member needs no family row. First eligible attach INSERTs family, anchor membership and source-family provenance
  together; exactly one default, anchor sortOrder 0, siblings by byteCompare(modelId). Existing anchor product/version untouched.
- Create sibling Product/Asset3D v1/images/moderation/price/stock through 05b/05f gates. Name uses the anchor's current name at
  CREATE; later rename/attach never rewrites existing sibling names or slugs (known v1 snapshot behavior).
- Whole families per transaction/batch, ≤500 newly created products, ≤40 per family; advisory lock, recheck provenance and plan
  digest in transaction, deterministic NOOP reruns, concurrency-safe unique constraints. Never split a family across batches.

### 7.5 FAMILY_ATTACH rollback and deactivate

Single transaction under importer locks, using persisted batch ownership (never inferred by matching names or UUID prefixes):

1. Delete membership rows **only** for sibling products created by this batch, including referenced products that will remain.
2. Use all 05b §2.12 reference checks (including designs, model_requests and non-import interactions). Delete unreferenced sibling
   provenance/images/assets/products in FK order; referenced siblings stay intact as standalone products and are reported, with
   their model provenance retained. Never delete/update the preexisting anchor product or its source-product/model bindings.
3. If this batch created the family and at most the anchor member remains, delete its `catalog_source_families` binding first,
   anchor membership and family row. If later attach batches still have members, keep family, anchor membership and original
   provenance (its creation batch may now be ROLLED_BACK; surviving model batches prove why). If rolling back that later batch
   leaves an orphan with ≤1 member and its creating batch is already ROLLED_BACK, do the same locked cleanup. Never delete a
   family/provenance owned by an otherwise active batch merely because a member became invisible. Assert no zero-member family
   after rollback; retained single-member exceptions must be reported and cannot expose a picker.
4. Keep the batch row, status `ROLLED_BACK`, counts/deleted bindings/retained products in the audit. Repeated rollback is a NOOP.
   Product NOOP on reapply does not recreate membership for a retained referenced standalone product: require a separately specified future reconciliation operation to reattach it (out of scope in v1). A new FAMILY_ATTACH plan
   must keep that bound retained product NOOP/standalone; it cannot claim old product provenance as new membership ownership.
   Schema rollback must account for these provenance RESTRICT FKs (§3.3).

`DEACTIVATE`/`REACTIVATE` of FAMILY_ATTACH works **per provenance-bound sibling product of that batch**, as 05b: only status,
no deletion or changes to family/member/anchor rows. Anchor was not created by attach and is excluded. Dynamic public default
fallback applies to existing visible siblings even if the anchor is INACTIVE; Q3 governs **new sibling creation/publication**,
not removal of already published siblings. Objects are not deleted by DB rollback; only local-profile purge may remove exactly
that batch's upload-plan-created keys (05b), while upload rollback must never remove objects still used by retained products.

## 8. Option labels (deterministic, reviewed, no guessing)

Pure module `packages/catalog-manifest/src/variant-labels.ts` (`deriveFamilyPrice(anchor, member, pinnedMount)` for §3.2 pricing; `deriveFamilyOptions(members) → {modelId → {label, axis, colourHex, canonicalFacetToken: string|null}}`)
plus `data/colour-dictionary-tr.json` (≈100 English colour/finish words → Turkish label + hex + canonicalFacetToken) and a tool report. Inputs are the frozen
registry, `abo-mapped.json` names (private provenance only, never published) and measured final bounds.

**Facet vocabulary (m6).** The current API has no closed colour enum: `Product.colours String[]`, exact `text[]` overlap in
`products.service.ts:88`, facet values from `unnest(p.colours)` at `:133-145`; web `SearchPage.tsx:249-254` displays those tokens
verbatim, and the vendor form accepts chips (`VendorProductEditPage.tsx:854-861`). Freeze the existing tokens from checked-in
`seed/catalog.json` into the 05v-5 fixture `packages/catalog-manifest/src/testing/colour-facet-vocabulary.json` (source sha recorded).
Every dictionary `canonicalFacetToken` must exactly equal a fixture token (case, accents, spacing); display labels may differ.
No synonym silently invents a facet token; unknown colours produce no Product.colours entry until vocabulary expansion is reviewed.
The read-only seed contains 31 tokens, including lowercase `gri`, `açık gri`, `beyaz`; these exact strings, not UI labels
`Gri`/`Beyaz`, go into Product.colours. 05v-5 tests dictionary membership; 05v-2 e2e tests
`?colour=<token>` roundtrip matching the generated member (05v-5 itself remains pure/no API).

1. Split each member's source name on commas; remove the longest common leading fragment of the family; the differing tail is the
   **option text**.
2. Classify: a match in the colour dictionary → `COLOUR` (Turkish label, hex, `Product.colours`); inch/cm dimension patterns, "Set of N",
   "N-pack" → `SIZE` (inches converted to whole cm; "N'li set"); both present → `COLOUR_SIZE` (`"Gri · 221 cm"` form; inches converted, not published as an English unit); anything else → no
   public text.
3. If the member differs from the anchor by more than 5% on any extent, the label gets the measured size `"87 × 77 × 90 cm"` (axis `SIZE`).
4. Untranslatable or colliding labels (105 families have identical names) fall back to `"Seçenek <n>"` (n by `sortOrder`) plus the measured size
   when it differs; uniqueness within the family is guaranteed by construction (`UNIQUE(family_id,label)` is the backstop, a collision stops
   the plan with `variant_label_collision`).
5. Unmapped source-language option words are never published: an unmapped token is reported (`variant_text_unmapped`), counted per token, and yields the ordinal
   fallback. The dictionary grows from the report, not from guesses. Output is frozen as `variant-labels-r1.json` (sha pinned like the other
   selection files). The owner phone sample of 05f §5 gets check (7): "is this option label right for this model" on sampled family members.

## 9. Delivery parts

Each part: concrete spec if not fully given here, independent architect review of the part, implementation (Codex pane with task-fitting model/effort; Claude agents only finish already-started work), Code review (+ API-security for API parts, web/editor for web), fixes, scoped checks,
local commit when authorised for implementation (this revision performs none). No part is permission for the next. 05v-1/2 begin only after the CV2-03c commit (shared files).

Paths in the 05v-2 row are relative to `apps/api/src/catalog/` unless prefixed; 05v-3 paths are relative to `apps/web/src/`
and 05v-4 paths after its first entry are relative to `apps/mobile/`. New files are proposals, not existing-code claims.

| part | scope and exact files | tests | acceptance |
|---|---|---|---|
| **05v-0** | this spec + architect review | — | architect APPROVE; D1 confirmed by the owner (Q1) |
| **05v-1 data model** | `apps/api/prisma/schema.prisma` (enum `FamilyAxis`, `ProductFamily`, `ProductFamilyMember`, relations on `Product`, `VendorProfile`), migration `20261028120000_product_families/migration.sql` (tables, CHECKs, partial unique index, constraint triggers), `apps/api/src/catalog/product-families.ts` (types, label/hex constants, pure helpers only), `apps/api/test/product-family.db-check.ts`, `apps/api/vitest.product-family.config.ts`, script `test:product-family:reviewed` in `apps/api/package.json` | DB-check on `keyif_catalog_e2e` (own data, no reseed): fresh apply; apply on a DB with products/assets/images/designs: per-table checksum and counts equal before/after; label length/blank/duplicate refused; bad hex and hex with axis `SIZE`/`OTHER` refused; second default refused; bundle, SURFACE and cross-vendor member refused at commit; turning a member into a bundle refused; changing products.vendor_id (standalone and member) or product_families.vendor_id refused, same-value update allowed; deleting one member's product leaves siblings and the family; deleting an unbound fixture vendor cascades (imported provenance intentionally RESTRICTs deletion); `DROP` rollback restores the previous schema | migrations apply cleanly; zero rewritten existing product rows proven; all negative cases fail with the named constraint; `pnpm --filter @keyif/api prisma validate` and typecheck pass |
| **05v-2 API read contract** | `apps/api/src/catalog/product-families.ts` (visibility predicate, collapse SQL, swatch/summary/detail assembly), `products.controller.ts` (lazy family route), `products.service.ts` (`list`, `cardsByIds`, `toEditorProduct`, `editorBatch`, `detailBySlug`, other-from-vendor), `home.service.ts` (`NEW_ARRIVALS`), `vendors-public.controller.ts`, `categories.controller.ts` (`productCount`), `dto/product.response.ts` (+ new response classes), `vendor-products.controller.ts` (service preflight), `../common/http-exception.filter.ts` (named constraint mapping), `../rooms/designs.service.ts` (pair diff), `apps/api/test/rooms.e2e.ts`, `catalog.module.ts` if a provider is added, regenerated `packages/api-client/openapi.json` + `packages/api-client/src/schema.d.ts`, `apps/api/src/catalog/product-families.spec.ts`, `apps/api/test/product-family.e2e.ts` | unit: swatch order/cap/`priceMin/Max`, fewer-than-2-visible → `family: null`; e2e (isolated stack, own fixtures: one 6-member family incl. one `INACTIVE`, one taken-down, one without validated asset): list shows the family once and `total` counts it once; colour filter returns the matching member as representative using exact dictionary facet tokens; `price_asc`/`price_desc` representative = cheapest/dearest and stable across pages; `has3d` filter skips a member without a model; category `productCount` counts families; old-anchor attach does not enter NEW_ARRIVALS; rank chooses the better matching non-default; vendor and map counts collapse; split-category parent counts deduplicate; taken-down favourite omitted; vendor PATCH bundle returns 409 with zero writes incl. trigger race/error mapping; rooms same-id sibling swap/save logs PLACE and increments target once, identical re-save neither repeats event nor increment, review eligibility names new member; detail/lazy route lists members with `selected`; batch has only familyId/familyMemberCount, no sibling hydration (100 requested products ×40-member families stays bounded); withdrawn requested row never leaks hidden siblings; `editorBatch` returns each requested product's own `currentValidatedAsset` and recess fields; family detail has3d is independent of siblings; a member with no validated asset shows no sibling's `glbUrl`; bundle members familyId null/count 0; non-requested hidden members never leak; requested withdrawn row follows only the editor compatibility exception; no change to `DesignsService.catalogFor` output | existing catalog/placement/recess e2e and unit suites pass unchanged; `pnpm --filter @keyif/api-client check` clean; API-security review (visibility leakage, member caps, raw-SQL parameterisation); list latency on a local DB with ≈7,000 products measured and reported (`CV2-05v-validation.md`) |
| **05v-3 web** | `apps/web/src/catalog/catalog.api.ts` (types, `useProduct` `keepPreviousData`), `components/catalog/FamilyPicker.tsx` (new), `components/catalog/ProductCard.tsx`, `pages/ProductPage.tsx`, `editor/editor.api.ts` (compact EditorProduct metadata + lazy query), `editor/editor.store.ts` (`swapFamilyMember`), `editor/sheets/StyleSheets.tsx` (`VariantSheet`), `editor/three/PlacedItemMesh.tsx` (toolbar condition only), `editor/variants.ts` (`hasFamily`), `editor/sheets/CatalogSheet.tsx` (swatch add, replace-mode family hide), `i18n/locales/{tr,en}.json` | unit: `swapFamilyMember` keeps pose for floor/wall/ceiling/surface, wall item re-flushed for a deeper sibling, hosted guests carried or refused as a whole, not-sibling refused, one undo step, `variantId` null, new BLOCK → `sizeBlocked` notice; lazy fetch only on open, not load; swatches disable !matches/!has3d/anchor-disallowed; fresh batch now unavailable/no-current-asset refuses despite stale picker, exact replace refusal shown, no mutation; card swatch rendering and a11y roles; web e2e `apps/web/e2e/family-variants.spec.ts` (API 3101 / web 5274, `keyif_catalog_e2e`, mobile + desktop): card once, swatch → page, picker → URL change and price/3D change, editor swap with undo and save/reload keeping the sibling id | old `replace-item.spec.ts`, `variants.test.ts`, `catalog.spec.ts` pass; web/editor review; scoped lint/typecheck/unit |
| **05v-4 mobile** (parallel to 05v-3) | `apps/mobile/src/catalog/ProductCard.tsx`, `src/catalog/queries.ts`/`src/catalog/searchState.ts` (`cardFromDetail`), `src/app/product/[slug].tsx` (picker, state reset), `src/app/product/[slug]/media.tsx` (no change expected, asserted), `src/i18n/locales/{tr,en}.json`, tests in `src/__tests__/` and `apps/mobile/e2e/web` | jest: card swatch row, picker select → `router.replace`, tint state reset, recently-viewed mapping; mobile web e2e smoke | scoped lint/typecheck/jest; mobile review |
| **05v-5 labels** (parallel, pure) | `packages/catalog-manifest/src/variant-labels.ts`, `data/colour-dictionary-tr.json`, `src/testing/colour-facet-vocabulary.json`, `src/variant-labels.test.ts`, `src/index.ts` export, tool `tools/catalog-cv2/report-variant-labels.py` or a worker CLI subcommand (read-only) | determinism, ordering, colour/size/ordinal classification, inch→cm, identical-name families get unique labels, English leftovers reported not published, `variant_label_collision`, canonical colour tokens all in pinned facet vocabulary (API roundtrip in 05v-2); price golden families for WALL w·h, FLOOR/SURFACE w·d and CEILING w·d; golden labels for 10 real families (checked-in fixtures, no private names beyond the fixture) | the report over the pinned 4,779 families lists coverage (families fully labelled by dictionary vs ordinal fallback) and every unmapped token; frozen `variant-labels-r1.json` with sha |
| **05v-6 importer family extension** (after 05b-2 or folded into it, and 05v-1, 05v-5) | in the 05b/05f3 importer code: id derivation, family plan and classes (§7), `FAMILY_ATTACH` batch, insert-only catalog_source_families migration and model product_id, price/stock rule, whole-family packing, selection-r4-families.json side-file loader (bulk file unchanged); exact importer paths must be frozen in the 05v-6 part spec after 05b-2 lands; docs updated by their owners | local DB-check on `keyif_catalog_e2e` with a synthetic bundle of ≥1,200 families incl. 30 multi-member ones and 5 attach-to-existing: exact rows, NOOP rerun, a manual rename/price edit of an anchor survives an attach, anchor inactive policy Q3 recorded; deleted/taken-down anchor → siblings STAGED; changed ranking inputs keep provenance anchor or STOP anchor_mismatch with zero writes; no source-product UPDATE; anchor recategorised → `family_category_diverged`, same-named siblings get distinct slugs, family never split across batches, concurrent applies safe, rollback keeps referenced siblings standalone, removes owned memberships/provenance in FK order, no zero-member orphans, rerollback NOOP, later-batch cleanup, deactivate siblings excludes anchor; rename then attach never rewrites existing siblings; no existing row's `content_version`/`moderated_version` changes | all classes covered; `planSha256` stable; anchors' ids equal the 05b golden values |
| **05v-7 operation and verification** | planned local operation on `keyif_catalog` with the real bundle; extend 05f4 verification (card count vs family count, every member URL HEAD 200, picker smoke on a real size family and a real colour family, editor swap smoke, rename then attach leaves old sibling names unchanged); `CV2-05v-validation.md`; ClickUp note on z8tj1hpghp | evidence per claim | owner phone check; live only via the existing R2/DB gates (backup, plan sha, owner go) |

Order: 05v-1 → 05v-2 → (05v-3 ‖ 05v-4); 05v-5 any time; 05v-6 after 05b-2, 05v-1, 05v-5; 05v-7 last. The 267 seed and the 05f
representative import never wait for 05v.

## 10. Cross-cutting evidence

- Engine and scene packages unchanged: `git diff --stat packages/scene-schema packages/scene-engine` is empty for 05v-1…4 (asserted in
  each validation doc); `pnpm --filter @keyif/scene-schema test`, `@keyif/scene-engine test` run as a regression gate.
- Old-scene compatibility: a saved design fixture from before 05v loads, evaluates and saves identically (server + web), including one
  with a tint `variantId`.
- Two sizes of one family placed together in one scene validate with their own footprints on both server and client (they are two
  products), and a design that swaps one of them saves and reloads the sibling id.
- No GPL/AGPL dependency is added; no new paid endpoint; no R2/live action before the 05b/05f gates.

## 11. Risks

| # | risk | mitigation |
|---|---|---|
| R1 | **ABO grouping is by normalised name, so a "family" can mix genuinely different shapes** (a "Set of 2", a differently proportioned model under one name); 693 of 1,342 multi-model families differ by >5% in size | per-member gates unchanged; label unique within family; size shown in the picker; the owner sample adds an option-label check; a bad member is `INACTIVE` individually (reversible) and the picker/card hide it |
| R2 | Option labels fall back to "Seçenek n" where the dictionary misses (726 distinct trailing fragments) | dictionary is grown from the report, coverage is measured in 05v-5 and shown to the owner before import; English text is never published |
| R3 | The collapse SQL changes `list` semantics for ~7,000 products (counts, pagination, ranking) | single helper, deterministic ordering ending in `id`, e2e for every sort/filter, latency measured (also 05f R6) |
| R4 | Reviews, favourites, inquiries and `place_count` are per member, not pooled across a family | accepted for v1: new imports have none; a family aggregate (rating over members) is additive later (family id is already in the card). Flagged for the owner in the report, not a question |
| R5 | Name/slug collisions among same-named siblings | slug suffix from `modelKey`, unique `slug` constraint remains the backstop; plan reports `slug_conflict` |
| R6 | 03c is modifying `schema.prisma`, `products.service.ts`, `openapi.json`, `schema.d.ts` | 05v-1/2 start after the 03c commit; 05v-5 and read-only prep run meanwhile |
| R7 | 05b/05f are unimplemented specs; the provenance amendments (§7) must be adopted before 05b-2 writes its migration | the follow-up-migration fallback with a trivial backfill is specified; no data exists yet |
| R8 | Editor swap to a bigger sibling creates a new collision/boundary BLOCK | surfaced immediately via notice + issue chips, one-tap undo; consistent with all other placement changes |
| R9 | Two pickers (family options and tint variants) could confuse | imported products have no tint variants; when both exist they are separate labelled sections |
| R10 | An admin recategorises one member | allowed; each member appears in the category it is in; picker hides members that cannot take the placed item's anchor |
| R12 | Anchor renames leave creation-time sibling names/slugs unchanged | accepted v1 snapshot rule; rename + later attach preserves existing names, verification required in 05v-6/7 |
| R13 | Per-member URLs have near-duplicate content | accepted v1 SEO trade-off; no route-head/canonical work in this delivery. If route-specific head support is added later, canonical targets the visible default member |
| R14 | Admin/vendor tools show members separately without family context | explicit v1 non-goal: no admin family management/read-only family line or vendor family UI; per-member moderation remains, operational report includes family id/count |
| R15 | INACTIVE anchor can withhold good new siblings | Q3 pending; report withheld count and conservative staging, keep existing public fallback independent |
| R11 | Additive DDL reaches live with the next deploy | backup before deploy as for any migration; tables empty until the importer runs; `DROP` is a complete rollback |

## 12. Owner questions (minimal; everything else is decided above)

- **Q1 Varyant mimarisi.** Her renk/boyut, kendi sayfası ve linki olan ayrı bir ürün olarak kalsın, aynı "aile"de gruplansın mı?
  Katalogda aile tek kart (renk noktalarıyla) görünür; ürün sayfasında ve editörde renk/boyut seçici olur; seçince o rengin/boyutun
  kendi modeli, fotoğrafı, fiyatı gelir; editörde yerleştirilmiş ürünün rengi/boyutu yerinde değişir (konum korunur, sığıyor mu
  kontrol edilir). Yorum, favori ve soru renk bazında ayrı kalır. **Öneri: evet** (az riskli, eklenti niteliğinde, geri alınabilir).
  Alternatif: tek ürün sayfası, varyant seçilince model değişir; yorum/favori ortak olur ama iş yaklaşık iki katı, sahne motoru ve tüm
  3D yükleme yolları yeniden açılır. [evet]
  → **Owner answered 2026-10-28:** aynı aile altında gruplansın (option B, D1).
- **Q2 Yayın sırası.** 05f'in temsilci ürünleri (aile başına bir tane) varyant işi bitmeden canlıya gidebilir; kardeşler sonra, hiçbir
  canlı kayıt değişmeden eklenir. Mi, yoksa tüm aileler tek seferde 05v bitince mi? [temsilciler önce]
  → **Owner answered 2026-10-28:** evet, temsilciler önce.
- **Q3 Pasif temsilci.** Ailenin temsilcisi `INACTIVE` olduğunda iyi durumdaki yeni kardeşleri de bekletelim mi, yoksa onları
  yayımlayıp görünen ilk kardeşi temsilci olarak gösterelim mi? Silinmiş/yayından kaldırılmış temsilcide ekleme yine durur.
  Cevap gelene kadar yeni kardeşler bekletilir; mevcut yayımlanmış kardeşler görünmeye devam eder. [karar bekleniyor] → **Owner answered 2026-10-28:** bekletilsin (new siblings wait while the anchor is INACTIVE).

## Appendix A — If the owner chooses option A (variant-owned assets)

Additional scope beyond §9 (not designed in detail here): `Asset3D.variantId` and `ProductImage.variantId` nullable FKs, dimension columns
on `ProductVariant` (null = inherit), option columns; a **variant-aware dims key** (`dimsKey(productId, variantId)` with an explicit
inherit rule for legacy tint variants) at every site in Appendix B's engine list and in `productDimsOf`, `catalogFor`, `dimsOf` and its ≈15 store
consumers, `PlacedItemMesh` GLB selection, `summarizeCost`; a decided version domain (product-global versions with collision-free
allocation, or variant-local tuples) and an audit before any unique index (`count + 1` allocators exist today); `setCurrent` scoped by
variant; lock order product → variant → asset in `lockObjectProduct`/`lockAsset` and all writers (`vendor-assets` ×2, `admin-assets`,
`admin-model-requests`, worker `db.ts`, promotion locks; 03b3c all-writer proof repeated); variant-level availability/takedown;
mobile derivative selection per tuple; old-scene preservation tests for `variantId=null`; the importer then maps siblings to variant rows
and R2 keys `products/<productId>/variants/<variantId>/…`. Size estimate ≈2× this spec's parts 05v-1…05v-4. §7 identity rules and §8 labels carry over.

## Appendix B — Current-code verification (2026-10-27, revision 2)

- Prisma (`apps/api/prisma/schema.prisma`): `Product` (width/depth/height nullable, `isBundle`, `colours String[]`, `stock`, `vendorId`,
  `categoryId`, `slug @unique`), `ProductVariant`, enum `VariantType {MATERIAL COLOUR FINISH}`, `ProductImage`, `Asset3D`
  (`version`, `isCurrent`, `status`, `recessDepth`, `recessShape`, `@@index([productId, isCurrent])`), `BundleMember`, `ProductKind
  {OBJECT SURFACE}`, `ProductSurfaceProfile`, `Design.scene`. No `ProductFamily`/`FamilyAxis` exist yet; 03c migration
  `20261027213000_surface_draft_admission` is present as concurrent WIP; it must be committed before shared-file work.
- `packages/scene-schema/src/index.ts`: `SCHEMA_VERSION`, `PlacedItemSchema` (`productId`, `variantId`, `assetVersion`, `anchor`,
  `wallIndex`, `parentItemId`, `origin`), `SceneDocumentSchema`.
- `packages/scene-engine/src`: `pickCurrentValidated` (`recessMetadata.ts`), `productDimsOf`, `recessRootGeometryOf`, `recessFieldsOf`
  (`productDims.ts`), `ProductDims` and `validateScene` (`validation.ts`), `summarizeCost`, `PricedProduct` (`cost.ts`),
  `previousAnchorsOf` (`anchors.ts`), `lighting.ts`, `mountRules.ts`, `recessPlacement.ts`, `surfacePlacement.ts`, `surfaceBindings.ts`.
- API: `ProductsService.{list, cardsByIds, toEditorProduct, editorBatch, detailBySlug}`, `PUBLIC_WHERE`, `assembleRecess`,
  `currentValidatedAssetOf` (`catalog/recess.ts`), `ProductsController` (`GET products`, `GET products/batch`, `GET products/:slug`),
  `DesignsService.{save,catalogFor}`, `CategoriesController.tree`, `HomeService` (`NEW_ARRIVALS`, `publicCards`), `VendorsPublicController`,
  `FavoritesService.list`, `setCurrent`/`lockObjectProduct`/`lockAsset` (`assets/object-promotion.ts`), version allocation in
  `apps/api/src/assets/vendor-assets.controller.ts` and `admin-model-requests.controller.ts`, DTOs `ProductCardResponse`, `ProductBatchResponse`,
  `ProductDetailResponse`, `BatchVariantResponse` (`catalog/dto/product.response.ts`).
- Web: `ProductCardView`/`ProductGrid` (`components/catalog/ProductCard.tsx`), `ProductPage.tsx`, `catalog.api.ts` (`ProductCard`,
  `ProductDetail`, `useProduct`, `useInfiniteProducts`), `editor/editor.api.ts` (`EditorProduct`, `fetchProductsBatch`),
  `editor/editor.store.ts` (`replaceItem`, `startReplace`, `setVariant`, `dimsOf`, `placementNotice`), `editor/variants.ts`
  (`availableVariants`), `editor/sheets/{CatalogSheet,StyleSheets (VariantSheet)}.tsx`, `editor/three/PlacedItemMesh.tsx`,
  `apps/web/e2e/replace-item.spec.ts`, locales `apps/web/src/i18n/locales/{tr,en}.json`.
- Mobile: `src/catalog/ProductCard.tsx`, `src/catalog/searchState.ts` (`cardFromDetail`), `src/app/product/[slug].tsx`,
  `src/app/product/[slug]/media.tsx`, `src/product/viewer.ts`, `src/editor/*` (WebView bridge), locales `src/i18n/locales/{tr,en}.json`.
- Manifest: `createAboRegistry`, `indexRegistry`, `planIdentity`, `byteCompare`, `sha256` (`packages/catalog-manifest/src/identity.ts`);
  `familyKey` on records (`a09-adapter.ts`, `adapters.ts`).
- Not verified: live row counts, ABO per-model terms beyond A's records, real dictionary coverage (measured in 05v-5), list latency at
  ~7,000 products (measured in 05v-2).


### Revision-2 evidence anchors

These are current-code observations, not claims the planned feature exists:

| Observation verified by reading | Current file:line |
|---|---|
| Batch chunks 100 ids; scene retains productId/tint/assetVersion | `apps/web/src/editor/editor.api.ts:113-125`; `packages/scene-schema/src/index.ts:186-200` |
| Public predicate vs missing takedown in cardsByIds; exact facet tokens, rank and count paths | `apps/api/src/catalog/products.service.ts:48,88,121-145,155-170` |
| Strict current/recess batch mapping; unavailable retained items | `apps/api/src/catalog/products.service.ts:275-305,306-343` |
| Controller routes to extend, no existing family endpoint | `apps/api/src/catalog/products.controller.ts:48-73` |
| Vendor PATCH owns bundle mutation; exception filter lacks Prisma-family mapping | `apps/api/src/catalog/vendor-products.controller.ts:185-245`; `apps/api/src/common/http-exception.filter.ts:35-72` |
| PLACE currently compares item ids only; catalogFor stays per product | `apps/api/src/rooms/designs.service.ts:175-201,253-305` |
| Review eligibility reads member PLACE events | `apps/api/src/reviews/admin-reviews.controller.ts:274-287`; `apps/api/src/reviews/reviews.service.ts:43` |
| New arrivals window runs per createdAt before limit | `apps/api/src/catalog/home.service.ts:165-175` |
| Vendor/map member counts; category scalar roll-up | `apps/api/src/catalog/vendors-public.controller.ts:26-44,70-81`; `apps/api/src/catalog/categories.controller.ts:35-39,86-93` |
| Existing replaceItem checks anchors, carries/re-supports guests, commits once | `apps/web/src/editor/editor.store.ts:1516-1600`; `apps/web/src/editor/sheets/CatalogSheet.tsx:63-64,95-107` |
| Tint dimensions/assets; deferred consistency pattern; kind immutability | `apps/api/prisma/schema.prisma:553,675-697,743-780`; `apps/api/prisma/migrations/20261027213000_surface_draft_admission/migration.sql:212-218`; `apps/api/prisma/migrations/20261023080000_product_kind_foundation/migration.sql:10-22` |

## Findings resolution (revision 2)

| Finding | Section | Resolution |
|---|---|---|
| M1 | §4.3, §5, §9 05v-2/3 | Compact batch familyId/count only; lazy ≤40-member family GET on picker open, bounded batch test |
| M2 | §4.1, §5, §9 05v-2/3 | Request-specific matches plus has3d; disabled nonmatching swatches, fresh eligibility checks |
| M3 | §7.3–7.5, §3.3, §9 05v-6 | Insert-only source-family batch provenance; no source-products.family_id UPDATE; owned rollback/deactivate rules |
| M4 | §7.1–7.2, §9 05v-6 | Bound provenance is anchor authority; anchor_mismatch STOP; UUID only at CREATE; ordering-change regression |
| M5 | §3.1, §9 05v-1/2 | Shared service preflight called by vendor PATCH returns 409; named DB backstop mapping; both vendor ids immutable |
| M6 | §4.2, §9 05v-2 | Oldest visible member age; rank-selected representative, collapsed vendor/map counts, distinct subtree roll-up |
| M6(a) | §4.2 | Search rank DESC before default/order, stable id ties |
| M6(b) | §4.2 | Vendor and map productCount count visible group ids |
| M6(c) | §4.2 | Count distinct group ids over descendants, never sum children |
| M7 | §4.3, §9 05v-2, §10 | DesignsService.save pair diff; rooms swap/save/re-save/eligibility e2e required; catalogFor unchanged |
| m1 | §4.1, §9 05v-2 | takenDownAt predicate in cardsByIds, favourites regression |
| m2 | §5, §9 05v-3 | Fresh available/currentValidatedAsset/family/anchor checks, specific refusal reason |
| m3 | §4.3, §9 05v-2 | selected names requested family member; isCurrent reserved for assets |
| m4 | §3.2, §9 05v-5 | Mount-specific face area with axis golden tests |
| m5 | §3.2, §7.4, §11 R12, §9 05v-6/7 | Explicit frozen sibling names; rename/attach never rewrites existing siblings |
| m6 | §8, §9 05v-5 | Existing API is free-text facets; pin seed token vocabulary, dictionary membership and exact-filter roundtrip |
| m7 | §7.4–7.5, §12 Q3 | Owner question added; conservative pending rule stages new siblings, existing published siblings retain fallback |
| m8 | §11 R14 | Admin/vendor family context UI explicitly deferred, report retains family context |
| m9 | §7.5, §9 05v-6 | Locked provenance-aware orphan cleanup, no zero-member family assertion |
| m10 | §11 R13 | Explicit per-member SEO trade-off; canonical reserved for future route-head support |
| 05f alignment | §7.1–7.5, §9 05v-6 | Existing-schema bulk file plus pinned families side file; wave 1 anchors, wave 2 FAMILY_ATTACH, per-wave storage figures |
