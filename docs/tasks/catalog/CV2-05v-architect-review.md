# CV2-05v — Independent architect review

Reviewed: `docs/tasks/catalog/CV2-05v-product-variants.md` (466 lines, 2026-10-27). The review was read-only and checked the
spec against the working tree on `feature/catalog-v2` (base `53de945`, with the uncommitted CV2-03c WIP present but not modified).
Related docs read: CV2-05b seed import plan rev 3, CV2-05f bulk ABO spec, CV2-00 plan. The local `assets/abo-*.json` files were
opened read-only to check the family key shape.

## Verdict: **APPROVE WITH CHANGES**

D1 (option B: each family member stays its own `Product`, grouped by a membership table) is the right call. I checked the claim
that it leaves the engine, the scene schema, the asset-version domain and the asset writers untouched, and it holds:
`PlacedItemSchema` (`packages/scene-schema/src/index.ts:186-200`), `validateScene`/`dimsOf` keyed by `productId`
(`editor.store.ts:376-414`), `catalogFor` per `productId` (`designs.service.ts:253-305`), and `replaceItem`
(`editor.store.ts:1516-1600`) already keeps the pose, re-flushes wall items, re-pins items held at a fixed height, re-supports
surface and recess guests, refuses the whole swap if a guest fails, sets `variantId: null` and the new `assetVersion`, and
commits once. The approach is reversible and additive.

There are no blockers. The seven majors below must go into the spec before 05v-1 starts. Most of them affect the 05v-2 API
contract (M1, M2, M5, M6) or the 05v-6 importer contract (M3, M4). They are cheap to fix in the spec and expensive to fix after
the importer has written live rows.

## Verified (no finding)

- `ProductVariant` is a tint-only variant with no asset, image or size (`schema.prisma:675-697`). The `Product.width` comment
  says "variants share them (FR-VND-06)" (`schema.prisma:552`). The spec's vocabulary section is accurate.
- `Asset3D` has no unique constraint on version or current (`schema.prisma:743-780`). Option A's cost estimate is fair.
- Public predicate: `PUBLIC_WHERE` (`products.service.ts:48`). The raw-SQL listing, `count(*)` and facet queries are at
  `products.service.ts:125-147`. "Other from vendor" is a Prisma `findMany` sorted by `placeCount`, `take 6`
  (`products.service.ts:405-411`). `NEW_ARRIVALS` is at `home.service.ts:165-175`. The vendor page shows the 48 newest
  (`vendors-public.controller.ts:29-34`). Category counts use `groupBy` plus a roll-up (`categories.controller.ts:35-39, 89`).
- No server-side cache, ETag or `Cache-Control` exists on the catalogue endpoints. On the client, React Query uses
  `staleTime 60_000` for the product and `Infinity` for the design and room. Adding nullable fields is therefore safe for old
  clients. OpenAPI regenerates through `pnpm --filter @keyif/api-client check`.
- `products_kind_immutable` exists (`20261023080000_product_kind_foundation`). The deferred constraint-trigger style matches 03c
  (`20261027213000_surface_draft_admission/migration.sql:212-218`).
- Within one family, all members share the source category: the ABO family keys carry the category slug as a prefix
  (`"sehpa|..."` in `abo-families.json`). The invariant "all members share one category" is therefore satisfiable at import.
  Members that 05f's category screens quarantine fall into `staged`.
- Ordering: 05v-1/05v-2 touch `schema.prisma`, `products.service.ts` and `openapi.json`, which carry 03c diffs today
  (`git diff --stat`: schema +39, products.service ±18, vendor-products.controller −60 net). The spec's gate "after the 03c
  commit" is correct. Timestamp `20261028090000` sorts after 03c's `20261027213000`.

## Findings

### M1 (major): `ProductBatch.family` with full member rows makes every design load pay for every family

**Evidence.** Spec §4.3 puts `family.members[]` on `GET /products/batch` (up to 40 members per family). Each member carries
`has3d` (needs the asset rows), `allowedAnchors` (needs the category `placementRule`), price, dimensions and thumbnail.
`editorBatch` serves every design load in chunks of 100 (`editor.api.ts:113-125`; the latest commit `53de945` is exactly about
designs with more than 100 products). A design with 100 imported items from 21-member families hydrates about 2,100 extra
product rows, each with its category and assets, before the editor can render. Bundle members go through `toEditorProduct`
too. The spec's "one additional query" holds only for the query count, not for the cost.

**Fix.** The batch should carry only `familyId: string | null` and `familyMemberCount: number`. That is enough for the
`swapFamilyMember` precondition and for the toolbar button. Add a separate lazy read, e.g.
`GET /products/:id/family → ProductFamilyDetail`: public, members visible to the public plus the requested id, capped at 40.
`VariantSheet` fetches it when it opens (React Query, short `staleTime`). `GET /products/:slug` can keep the full
`family` block, since there is one product per request. Update the 05v-2 and 05v-3 file and test lists to match.

### M2 (major): card swatches ignore the list filters, and the editor catalogue sheet can add or replace with an ineligible member

**Evidence.** Spec §4.2 filters members, then collapses to one representative. The swatches in §4.1, however, cover all members
visible to the public. `FamilySwatch` has no `has3d` and no `allowedAnchors`. The editor's `CatalogSheet` relies on the list
filters: `has3d: true`, the `allowsAnchor` filter in replace mode (`CatalogSheet.tsx:19-46`), and `mountable`/`anchorType`.
Spec §5 lets a swatch tap do `fetchProductsBatch([swatch.productId])` and then `addItem`. In add mode that can place a member
with no validated model. In replace mode, `replaceItem` refuses with `editor.replaceAnchorRefused` only after the tap. The same
mismatch shows in Discover when a user filters by colour or price.

**Fix.** Pick one rule and write it down:
- Preferred: each swatch carries `matches: boolean`, true when that member passed the request's `where`. The sheet and the card
  disable or dim swatches that do not match.
- Alternatively: compute the swatches over the matched set only, and keep `memberCount`/`priceMin`/`priceMax` over the members
  visible to the public.

In both cases `swatch.has3d` is needed. 05v-3 needs a test where a swatch of a member without 3D, or with an anchor the
filter rejects, is not actionable in the editor sheet.

### M3 (major): FAMILY_ATTACH is not insert-only as written, and the family rows have no batch provenance, so rollback and deactivate are undefined

**Evidence.**
- Spec §7 adds `catalog_source_products.family_id` and says attach "rewrites nothing that exists". For an anchor that is already
  bound, setting `family_id` at the first attach is an UPDATE of an existing provenance row.
- `product_families` and `product_family_members` have no `batch_id`. The 05b rollback is batch-scoped (05b §2.x: delete in FK
  order, keep the batch row as `ROLLED_BACK`, keep referenced products). Rolling back a FAMILY_ATTACH batch therefore cannot
  tell which family rows and which anchor member rows that batch created.
- The spec never says what rollback does to a sibling that a design references. A rule is needed: keep the product, and either
  keep its member row or drop it.
- With `ProductFamilyMember → Product onDelete Cascade`, a 05b-style rollback can leave a family with 0 or 1 members.

**Fix.** Drop `catalog_source_products.family_id`. Add an insert-only
`catalog_source_families(id, batch_id → batches RESTRICT, source, product_key UNIQUE, family_id UNIQUE → product_families
RESTRICT, anchor_product_id → products RESTRICT, created_at)`, and record each member's provenance through
`catalog_source_models.product_id` (already proposed). Then specify the FAMILY_ATTACH rollback:

1. Delete the member rows of products created by the batch.
2. Delete the sibling products unless they are referenced; referenced ones stay standalone, without a member row.
3. If the batch created the family, delete the family row and the anchor's member row once at most one member remains.
4. Keep the batch row as `ROLLED_BACK`.

Also specify `DEACTIVATE` for siblings: it works per product, no change. Add both to the 05v-6 DB-check list.

### M4 (major): the anchor must come from provenance for families already bound, never be recomputed

**Evidence.** §7 sets `anchor(productKey)` to the r3 model for seeded families, and for new families to the result of 05f §4.4's
ordering `(admitted desc, distinct images desc, bytes asc, id asc)`. That ordering depends on gate results and image counts.
05f's own `images_not_distinct` quarantines, a later 05f5 image recovery, or a gate re-run can change it between
`selection-r4-bulk.json` and the 05v selection file. A recomputed anchor that differs from the live representative would derive
`uuid5(productKey)` for a model that already lives under `uuid5(modelKey+':product')` or is unbound, which produces `id_taken`.
It would also break the promise of zero rework for "representatives first" (Q2).

**Fix.** Write the rule into the spec: for a `productKey` that is already in `catalog_source_products`, the anchor is the model
bound to that row's `product_id` (via `catalog_source_models`). The selection file must state the same anchor, and the plan
STOPs with `anchor_mismatch` otherwise. The uuid formulas apply only at CREATE; every bound row takes its id from provenance.
Add a 05v-6 test: change the representative ordering inputs after a representative-first import, and the plan must still
yield the original anchor, or else STOP.

### M5 (major): turning a family member into a bundle surfaces as a raw database error (500), and `vendor_id` is not immutable

**Evidence.** Spec §3.1 adds a trigger on `products UPDATE OF is_bundle`. The vendor PATCH path can turn a product into a bundle
(`vendor-products.controller.ts:195-239`, `turningOn = isBundle === true && !product.isBundle`). The CSV import may also write
these fields. With the new trigger, those requests fail as Prisma errors, so the vendor sees a 500 instead of a 4xx.
Separately, no trigger guards `products.vendor_id` (grep of the migrations finds none), and `product_families.vendor_id`
has no immutability guard either. Vendor equality is checked only when a member row is inserted.

**Fix.**
- In 05v-1/05v-2, add a service-level pre-check in `vendor-products.controller.ts`. If the product has a member row, return
  409 `FAMILY_MEMBER_NOT_BUNDLE`. Map the trigger's SQLSTATE in the global Prisma error filter as a backstop.
- Add `vendor-products.controller.ts` to the 05v-2 file list. It is also 03c-modified, which is one more reason to wait for the
  03c commit.
- Extend the deferred constraint trigger to fire on `products UPDATE OF vendor_id, is_bundle, kind` and on
  `product_families UPDATE OF vendor_id`.
- Tests: a vendor e2e (PATCH `isBundle: true` on a member returns 409, and nothing is written) plus DB-check cases.

### M6 (major): the collapse misbehaves on the `NEW_ARRIVALS` window right after an attach

**Evidence.** `NEW_ARRIVALS` filters `createdAt >= now - days` before it orders (`home.service.ts:168-172`). With §4.2's collapse,
the old anchor drops out of `matched` after a FAMILY_ATTACH, so the representative becomes a freshly inserted non-default
sibling, e.g. "…, Seçenek 3". The home module then shows a row of old articles labelled as new, through their non-default
options. With about 1,154 families attached in one run, this fills the module.

**Fix.** Define a family's age as `min(created_at)` over its members visible to the public, and apply the window to that
(compute it in the CTE). Alternatively, exclude members whose family has a visible member older than the window. Add an e2e test:
attach siblings to an old anchor, and `NEW_ARRIVALS` must not show the family.

Related, should be fixed in the same pass (minor):
- (a) For relevance ranking with a query `q`, the representative should be the member with the highest `ts_rank_cd` (the
  `<repOrder>` for a query should be `rank DESC, is_default DESC, member_order`). Otherwise a multi-word search shows the
  default colour even when another member's name matches better.
- (b) The vendor page `productCount` and the map's `vendor.productCount` (`vendors-public.controller.ts:26, 44, 81`) still count
  members, while the vendor page lists collapsed cards. Either collapse these counts too or document that they count products.
- (c) The category roll-up (`categories.controller.ts:89`) adds up child counts. A family that an admin has split across two
  sibling categories is then counted twice in the parent, which no longer equals the list `total` for that subtree. Accept and
  document this, or compute subtree counts with `count(DISTINCT gid)` over the descendant set.

### M7 (major): swapping to a sibling never records a PLACE, so review eligibility and `place_count` are wrong per member

**Evidence.** `designs.service.ts:177` builds `newlyPlaced` from item ids that are new, and only those items get a PLACE
interaction and a `placeCount` increment (`:189-201`). Review eligibility (CON-14, `admin-reviews.controller.ts:287`) reads
those PLACE events. `swapFamilyMember` and `replaceItem` keep the item id. A user who places the blue member and swaps it to
grey can therefore review blue but not grey. Grey's `place_count` (the default relevance sort key, `products.service.ts:121`)
also never grows. The spec's own R4 says reviews and favourites are per member. The spec also says `DesignsService` needs no
change; that does not hold.

**Fix.** In 05v-2, change `newlyPlaced` to items whose `(id, productId)` pair is not in the previous scene. This also corrects
today's `replaceItem`. Add it to the 05v-2 scope with a rooms e2e case (swap, save, then a PLACE event and a `placeCount`
increment for the new member, and no second increment on re-save). Remove "no change to `DesignsService`" from §4.3 and §10,
or narrow it to `catalogFor`.

### m1 (minor): `cardsByIds` does not filter `takenDownAt`

`products.service.ts:157-158` filters kind, status, deletedAt and vendor status, but not `takenDownAt`. Favourites
(`favorites.service.ts:26`) can therefore show a product that was taken down. The issue predates 05v, but §4.1's swatch and
summary query must use the full public predicate and must not be built on `cardsByIds`. Fixing `cardsByIds` in 05v-2 is
recommended (one line plus an e2e assertion).

### m2 (minor): `swapFamilyMember` trusts stale picker data

The sheet disables members based on `has3d` and anchors from data that may be minutes old. After
`fetchProductsBatch([id])`, re-check on the fresh product that `available === true` and `currentValidatedAsset != null`
(`editorBatch` returns unavailable products, `products.service.ts:300-305`). If the swap fails, show the specific reason that
`replaceItem` returned (recess reasons, `editor.replaceAnchorRefused`, `editor.surface.*`) instead of the generic
`editor.family.swapFailed`.

### m3 (minor): rename `isCurrent` on `FamilyMember`

`isCurrent` already means "current asset version" across the API and the editor. Use `selected` (or `isRequested`) for "this is
the product the page or batch was requested for".

### m4 (minor): the price rule uses `w·d` for every anchor

`tablo` has 152 multi-model families, and for wall items `depth` is frame thickness, which is noisy. Use the face area by
anchor: `w·h` for WALL, `w·d` for FLOOR and SURFACE. Golden-test one family per axis.

### m5 (minor): non-anchor names do not follow anchor renames

`"<anchor name>, <label>"` is frozen at creation. If an admin or vendor later renames the anchor, the siblings keep the old
prefix. Acceptable for v1, but list it in R-table and in the 05v-7 verification (a rename followed by an attach must not rewrite
siblings).

### m6 (minor): `Product.colours` must use the existing facet vocabulary

§3.2 writes `Product.colours = [canonical colour name]`. The colour dictionary (§8) must map to the exact values the facet and
filter UI already uses, otherwise `?colour=` will not find the member. Add a 05v-5 test that every dictionary colour exists in
that vocabulary.

### m7 (minor): an INACTIVE anchor blocks the whole family

§7 stages every sibling as `anchor_withdrawn` when the anchor is not live. 05f's kill switch for a defective model sets
`INACTIVE`, so one bad representative would hold back up to 20 good siblings. The dynamic default fallback in §3.2 already
copes with a hidden anchor. Consider staging only for `DELETED` or taken-down anchors (and `family_category_diverged`), and
creating the siblings when the anchor is merely `INACTIVE`. This is the owner's choice; record the decision.

### m8 (minor): admin and vendor surfaces have no view of the family

Admin moderation and takedown, and the vendor product list, show members as unrelated products. A read-only "Aile: N üye"
line on the admin product detail would make takedown decisions informed. This is small API and admin-web scope, or an
explicit non-goal.

### m9 (minor): orphan families

After a member's product is deleted (hard deletes happen only in importer rollback or a vendor cascade), a family can be left
with fewer than two members. Cards already handle this (`family: null` when fewer than two members are visible). Add a
cleanup step to the importer rollback (M3) and a DB-check assertion that no family has zero members after a rollback.

### m10 (minor): near-duplicate member pages

Each colour gets its own URL with near-identical content. If the web app ever renders `<head>` per route, emit
`rel=canonical` to the default member. Otherwise note this as a known SEO trade-off of D1.

## Changes required before 05v-1 starts

1. M1: change the batch contract to `familyId`/`familyMemberCount` plus a lazy family endpoint (§4.3, §5, §9 for 05v-2 and 05v-3).
2. M2: add `matches` and `has3d` to swatches; define how the editor sheet behaves (§4.1, §5).
3. M3: add the `catalog_source_families` provenance and the FAMILY_ATTACH rollback rules; drop the update of
   `catalog_source_products.family_id` (§7, 05v-6 tests).
4. M4: anchor taken from provenance, with `anchor_mismatch` STOP (§7).
5. M5: 409 pre-check in `vendor-products.controller.ts`, and immutability triggers on `vendor_id` and `is_bundle`
   (§3.1, 05v-1/05v-2 file lists).
6. M6: family age for `NEW_ARRIVALS`; resolve the representative ordering and the count items (a)–(c) (§4.2).
7. M7: fix `newlyPlaced` per `(id, productId)` pair in `designs.service.ts` (05v-2 scope; correct the §4.3/§10 "no change" claims).

The minor findings can be folded into the part specs (m1, m2, m3 into 05v-2/05v-3; m4, m6 into 05v-5; m5, m7, m9 into 05v-6;
m8, m10 as explicit decisions).


## Resolution — 2026-10-27

`CV2-05v-product-variants.md` revision 2 incorporates M1–M7, related M6(a–c), and m1–m10; its final
Findings resolution table maps every item to the normative section and acceptance checks. Current code was independently
read again for the revised contracts (evidence in Appendix B). §7 now follows updated 05f's existing-schema
`selection-r4-bulk.json` plus `selection-r4-families.json` and separate FAMILY_ATTACH wave. m7 is explicitly an unanswered
Turkish owner question Q3 with a conservative pending rule, not an inferred approval. This note records specification
resolution only; the historical verdict above is unchanged. An independent read-only architect pass on revision 2 returned
**APPROVE (spec only)** after the retained-standalone reattach path was explicitly deferred outside v1 (§7.5.4). No code, DB
operation, implementation acceptance or test execution is claimed.
