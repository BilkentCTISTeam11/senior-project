# CV3-01b — Independent architect review (spec rev 1)

Reviewer: independent architect sub-agent, 2026-10-30. Branch `feature/cv3-01a` at c2fdedd. Read-only review; the code
was checked directly. Parent plan CV3-00 rev 3 and CV3-01a rev 2.2 were taken as fixed. This review does not reopen
their decisions; where the spec departs from them, the finding says so.

## Verdict: APPROVE WITH CHANGES

The model is sound and fits the plan: 1:1 template on an OBJECT `Product`, immutable pinned revisions, a platform owner
row, admin-only authoring and C1 for unchanged items. Two BLOCKING gaps must be closed in the spec before
implementation:
- the platform-line products leak in a fail-open way, and the proposed split ships authoring before the suppression;
- a template product placed without `config` slips past both the flag rule and the "never summed" rule.

The MAJOR findings are mostly underspecified contracts. Each needs a decision in the spec, otherwise the implementer
will make it ad hoc.

## Findings

### F1 — BLOCKING — Platform-line suppression is a fail-open deny-list, it ships after authoring, and it diverges silently from Q8

**Evidence**
- §3.3 (spec :80-87) hides the platform vendor's products by adding exclusions keyed on a new binding table. The
  current visibility predicate is not one place. Shared helpers: `PUBLIC_WHERE`/`PUBLIC_PRODUCT_INPUT`
  (`catalog/public-where.ts:8-17`), used by search/list (`products.service.ts:74`), `cardsByIds` (`:169`), families
  (`product-families.query.ts` ×12) and credits. Inline copies, which a shared-helper change would miss:
  - `detailBySlug` (`products.service.ts:382`);
  - home feed `PUBLIC_PRODUCT` (`home.service.ts:34`) and featured vendors (`:135`);
  - reviews `livePublicProduct`, which also gates **product questions** (`reviews.service.ts:69-71`, `:233-234`);
    questions are not mentioned in the spec;
  - store reviews `approvedVendor` (`:94`, `:163`);
  - favourites add (`favorites.service.ts:30`);
  - store page and map (`vendors-public.controller.ts:27`, `:64`);
  - product inquiry (`messaging.service.ts:73`);
  - share (`sharing.service.ts:117`).
  The category tree also counts products per leaf (`categories.controller.ts:37`).
- §1 split (:17-18): 01b-1 delivers the admin API, and authoring "works regardless of the flag" (:15). The search,
  detail and family exclusions are in §5, which is 01b-2. Between the two, any authored template is a public 0 TRY
  product under "Renoda Standart Seri". Plan §9 (risk table) lists exactly this as a risk: "Renoda seen as selling".
- A code rollback to a pre-01b API exposes the same rows, because older code does not know the binding table. The
  01a rollback floor (01a §9a) protects only designs that use CV3 keys, not authored products.
- Plan Q8 (`CV3-00:136-139`, `:333`) keeps template products as `Product` rows "so search and favourites work". §3.3
  hides them from search, while §5 keeps them in favourites. Hiding them while the flag is off is correct, but the
  spec never states this as a timing deviation from Q8.

**Change**
1. Make suppression fail-closed. Preferred: create the platform vendor with `VendorProfile.status = SUSPENDED` (an
   existing value, so no enum change). The existing `APPROVED` checks (39 occurrences in `apps/api/src`) then hide its store, products, reviews,
   questions, favourites, home, search, map and inquiries, including in older code after a rollback. Add explicit,
   narrow exceptions keyed on `platform_vendors` in four places only:
   - `catalogFor` visibility;
   - `editorBatch.available`;
   - the share `publishedIds` filter;
   - the new config-line reads.
   Guard the admin vendor status routes so the platform vendor cannot be approved, rejected or appealed.
   If you keep `APPROVED` plus the binding table instead, then: put the exclusion into `PUBLIC_WHERE`,
   `PUBLIC_PRODUCT_INPUT` and `publicWhere`; replace every inline copy listed above with them; add a table-driven e2e
   over every public route; and add "a platform-line product exists" to the rollback floor in the deploy doc.
2. Move all suppression into **01b-1**, the same part that makes authoring possible.
3. Open point 2: hide the products from favourites in 01b, and record in the spec that the Q8 search and favourite
   visibility arrives with the palette (05a) behind the flag. This changes timing only, not the decision.

### F2 — BLOCKING — A template product without `config` bypasses the flag and is priced at 0 under the platform vendor

**Evidence**
- `changedCustomFurniture` considers only items with `config`, `runId` or `slot` (`customFurniture.ts:211-213`). A
  plain item whose `productId` is a template is therefore never "CV3 content". It passes `FEATURE_DISABLED` with the
  flag off and every §6 check with the flag on.
- `summarizeCost` prices every unconfigured item and groups it by vendor (`cost.ts:73-88`, `:111-118`). The result is
  a 0 TRY line plus a "Renoda Standart Seri" vendor subtotal, which then feeds three consumers:
  - `withInquiryFlags` (`designs.service.ts:148-156`);
  - the inquiry snapshot (`messaging.service.ts:367-372`);
  - the web `CostSheet` (`apps/web/src/editor/sheets/CostSheet.tsx:37`).
- §6.4 adds `RUN_MODULE_NOT_TEMPLATE` (a run item must be a template), but not the converse.

**Change**
- Add the converse rule: an item whose product has a template must carry `config`.
  - New or changed item without it: 422 `CONFIG_REQUIRED`.
  - With the flag off, treat such an item as CV3 content, so `FEATURE_DISABLED` applies. "Changed" then needs the
    catalogue, see F5.
- In `summarizeCost`, treat a template product without `config` like a configured item: no `lines` or `vendors`
  entry; put it in `unpriced`, or in `configuredLines` with an `invalid` marker.
- Add tests for:
  - a crafted save with the flag off;
  - a crafted save with the flag on;
  - cost and `withInquiryFlags`, asserting that the platform vendor never appears.

### F3 — MAJOR — The platform owner is never created on the live database

**Evidence**
- §3.3 (:81-83) puts `ensurePlatformLineOwner` in bootstrap. But `infra/deploy.sh:7-8` only applies migrations and
  restarts; bootstrap is a manual one-off (`apps/api/package.json:21`). Its contract also says "seeds no catalogue,
  vendors, products" (`bootstrap/bootstrap.ts:19`).
- A migration cannot create the row either: `vendor_profiles.plan_id` needs a plan, and plans are seeded by bootstrap
  (`bootstrap.ts:84`). The importer looks up `vendor_free` at run time (`worker/.../apply.ts:310-311`).

**Change** Create the owner lazily and idempotently inside the `POST /admin/config-lines` transaction. Use the same
`ensurePlatformLineOwner(tx)`, with deterministic ids (uuid5, as the importer does), `ON CONFLICT DO NOTHING` and an
audit row. Bootstrap may call it too, optionally. Further requirements:
- The user must be unable to sign in: refuse the login, refresh and password-reset paths for a user whose vendor is
  in `platform_vendors`, not just an unusable hash. Otherwise an admin `users` reset of the e-mail or password hands
  over the vendor portal, and vendor product edits would bypass the template rules.
- Refuse `request-changes` for platform products (`admin-products.controller.ts` request-changes e-mails the vendor,
  which here is a `.invalid` address).

### F4 — MAJOR — The trigger set conflicts with cascades, moderation and rollback; tighten it

**Evidence and changes**
- **Revision deletes.** "Revisions are insert-only, BEFORE UPDATE/DELETE raises" (:59) blocks every product hard
  delete through the cascade. The e2e suites clean up with `product.deleteMany` and `user.deleteMany`
  (`test/product-family-collapse.e2e.ts:125-127`, `vendor-model-requests.e2e.ts:57-58`, `catalog-credits.e2e.ts:311`).
  Use the house delete-guard shape (`surface_integrity_on_specs` `product_surface_specs_delete_guard`): refuse a
  DELETE only while the parent product still exists. Refuse UPDATE always.
- **Key structure.** Use native keys instead of a trigger where Prisma can express them; S4 drift (`test/run-migration-chain.cjs:22`)
  then covers them:
  - `product_config_template_revs.product_id` → `products(id) ON DELETE CASCADE`;
  - `product_config_templates (product_id, current_rev)` → `revs (product_id, rev)`, `NO ACTION`.
  This has no cycle and needs no deferral: insert the revision, then insert or update the template. Keep triggers for
  "current_rev only moves forward", "a revision requires a template at commit" (deferred), and the immutables.
- **Moderation.** The content-version touch (:63) runs after the product insert, so `moderatedVersion =
  contentVersion` (§4 :103) goes stale within the same transaction. Every new template and revision then lands in
  the A10 queue (`admin-product-moderation.service.ts:118`). Bump only on a `current_rev` change, not on both the
  revision insert and the pointer change. End each admin write with
  `UPDATE products SET moderated_version = content_version, moderated_at = now(), moderated_by_id = $admin`, which
  does not touch content.
- **Payload consistency.** `payload.productId` and `payload.rev` duplicate the key columns. Do not store them: build
  `ConfigRevisionPayload` from the columns on read. Otherwise add `CHECK (payload->>'productId' = product_id AND
  (payload->>'rev')::int = rev)`.
- **Payload versioning.** 02 will add `slots[].frame` and `layout` (plan `CV3-00:112`). Add
  `payloadVersion: 1` and parse stored revisions with the schema of their own version, so later tightening never
  makes a pinned revision unreadable.
- **Owner consistency.** Enforce `ownerKind = PLATFORM ⇔ owner_vendor_id ∈ platform_vendors` (trigger), or derive
  `ownerKind` instead of storing it.
- **Rollback.** Dropping `platform_vendors` while the platform products remain republishes them (see F1). The
  rollback script must first:
  - set the template products to `INACTIVE` with `deleted_at`;
  - set the vendor to `SUSPENDED`;
  - refuse when any design references them (as specified).
- **Tests.** Extend S3 (`chain-head.sql`) with every new guard, including the cascade delete and the deferred commit
  check. S6 parity must include the new leaf and its placement rule.

### F5 — MAJOR — The engine contract for template data is unspecified (client/server parity, 01a ordering, C1)

**Evidence** Template data is a catalogue concern, yet it now feeds three pure engine functions:
- `RUN_MODULE_NOT_TEMPLATE`, `SLOT_KEY_UNKNOWN`, `SLOT_GUEST_NOT_ACCEPTED` and the `CONFIG_REVISION_RETIRED` warning
  are specified as `validateScene` issues (§6.3-6.4 :124-128);
- `configuredLines` needs `lineId`, `moduleType` and the name in `summarizeCost` (§7);
- the baseline for the C1 downgrade, `customFurnitureBaselineOf(stored)` (`customFurniture.ts:162`), has no
  catalogue today.

The web runs the same engine client-side: `CostSheet.tsx:37` and editor validation (01a C-F5). §6.1 says only that
"catalogFor loads". The spec also does not say where in 01a's order (`designs.service.ts:209-280`: parse → capability
→ flag → item cap → quota → evaluate) the 422s are raised, or whether `check` raises them.

**Change** Define the shapes in the spec:
- `ProductDims` and `PricedProduct` gain `configTemplate?: {lineId, moduleType, currentRev, lineStatus}`;
- add a `ConfigRevisions` map `(productId, rev) → payload` and a line-options map;
- `validateScene`, `summarizeCost` and `customFurnitureBaselineOf` take them as inputs;
- the editor builds the same maps from F7's reads.

Fix the order as: parse → capability → flag (template-aware, F2) → item cap → **one** catalogue load including
templates and revisions → 422 `CONFIG_*` for new or changed items → quota → `validateScene` with the same catalogue →
write. Apply the same order to `check`.

Make revision loading opt-in in `catalogFor`. `designAttachment` (`messaging.service.ts:366`) and the share do not
need payloads.

Add the line status to the "new or changed" check: a DRAFT or HIDDEN line → 422 `CONFIG_LINE_UNAVAILABLE`.
Currently `catalogFor` checks only product and vendor (`designs.service.ts:478`), so a template in a DRAFT line can
be placed through the API.

Put the current revision in the details of `CONFIG_REVISION_STALE`, so the editor can re-resolve without a reload.

### F6 — MAJOR — Finish ids have two sources of truth (revision `finishes` and the line catalogue)

**Evidence** `ConfigRevisionPayload.finishes` lists the finish ids per revision (`scene-engine/src/config.ts:28`, :89-92).
§3.1 stores it in the immutable payload, while §3.2 lets the line add options later and hide them. As a result, a new
front colour reaches no template until **every** template gets a new revision. Each such revision makes all existing
modules "stale" for their next edit (§6.2). Meanwhile "hidden" lives in the line and not in the revision.

**Change** Store no finish list in the revision. Optionally store a restriction instead, for example
`finishTiers` or an exclude list. Build the engine's `finishes` at read time from the line catalogue:
- for validation: all ids, hidden ones included;
- for new or changed configs: hidden ids are rejected separately.

This is safe because ids are never removed (§3.2). Enforce "never removed or re-keyed" with a CAS on the line's
`contentVersion` and a unit test. Document who bumps the line's `contentVersion`.

### F7 — MAJOR — Revision delivery (open point 1): use a dedicated immutable read, and serve line options for stored designs too

**Evidence**
- `/products/batch` is `@Public`, capped at 100 ids and returns mutable data: price, `available`
  (`products.controller.ts:42-53`, `products.service.ts:330-343`).
- Revisions are immutable and up to 32 kB each.
- `GET /config-lines/:slug` is 404 while the flag is off (§5 :110). Stored designs would then have no option labels
  or hidden flags, even though F5/F6 need them.
- The public share returns `editorBatch` products (`sharing.service.ts:128`) and also has to render configured items.

**Change**
- Add `GET /config-templates/revisions?pairs=pid:rev,…` (at most 100 pairs, the response at most about 1 MB). It
  serves a pair whenever the template exists and its line is not DRAFT, regardless of the flag. Send
  `Cache-Control: public, max-age=31536000, immutable` and an ETag.
- `/products/batch` adds only the small mutable `configTemplate {lineId, moduleType, currentRev}`.
- Add `GET /config-lines/:id/options`, flag-independent for non-DRAFT lines, short cache. Keep the flag-gated palette
  read for adding new modules.
- The share response includes the pinned pairs it needs.

### F8 — MAJOR — Slot `accepts` by category slug does not hold in an immutable payload; the leaf must be exclusive

**Evidence**
- Admins can rename a category's slug, move it, and delete it when it is empty (`admin-categories.controller.ts:189-224`,
  `:272-286`). A pinned revision that says `accepts: ['firin']` then silently stops matching, or later matches a
  different category that reuses the slug.
- The plan's slot shape is `{key, kind, frame}`, matched to `ApplianceProfile.slotKind` (`CV3-00:112-114`). Category
  is coarse: freestanding ovens and dishwashers share the leaves `firin` and `bulasik-makinesi`
  (`seed/catalog-v2-tree.json:1103`, `:1160`).
- §3.4 checks only "template ⇒ `mutfak-modulu`". Nothing stops a vendor, the CSV import or the importer from filing an
  ordinary product in that leaf. The public tree would also show an empty "Mutfak Modülü" leaf while the flag is off.

**Change**
- Revision slots: `{key, kind: ApplianceSlotKind, accepts?: categoryId[]}`. Category ids are stable. Until 06 lands,
  enforce `kind` through the category ids, and from 06 through `ApplianceProfile`.
- Make the leaf exclusive in both directions: a deferred trigger, or service checks in vendor create/update, CSV
  import and the importer category map.
- Create the leaf `HIDDEN` until 05a.
- Besides the migration, update `catalog-v2-tree.json`, the placement seed JSON and the leaf test (pattern:
  `catalog-kirlent.test.ts`), so S6 parity holds.

### F9 — MINOR — Admin API details

- **Area.** `@AdminAreas('catalog')` lets MODERATOR and VENDOR_OPS publish platform content "moderated at write"
  with no second check (`admin-access.ts:14-18`). Acceptable for platform lines; record it as a decision. Consider
  SUPER_ADMIN-only for `status → ACTIVE` on a line.
- **Revision append.** Take `baseRev` and map P2002 on `(product_id, rev)` to 409 `REVISION_CONFLICT`. Line PATCH:
  compare-and-set on `contentVersion`.
- **Size caps and audit.** Cap the line `options` JSON (count per kind and total bytes), like the 32 kB revision cap.
  Audit rows carry before/after for the option catalogue and status.
- **Template products.** Template `anchorType` and dimensions have no edit path; say so. Keep take-down and restore
  working for templates. Takedown makes new placements fail, but note that object takedown is **not** enforced on
  save today: `catalogFor` builds dims regardless of `visible`, `designs.service.ts:476-519`. So §6.5's "as today" is
  inaccurate; F5's line and product availability check has to cover it.

### F10 — MINOR — `configuredLines` details

- Build `configuredLines` only for items whose product is in the catalogue snapshot; any other item goes to
  `unpriced`. The public share calls `evaluate` with the **unfiltered** scene and a product filter
  (`sharing.service.ts:121`), so unpublished modules would otherwise be listed.
- `DesignSnapshot` is an explicit allow-list (`messaging.service.ts:367-386`). Add a test that it never carries
  `configuredLines` and that `otherVendorCount` ignores configured items.
- Decide whether `CostSummary.itemCount` counts configured items, and keep the web and API in step.

### F11 — MINOR — Split and test plan gaps

- **Split.** 01b-1 = DB, owner, leaf, admin API, **all suppression (F1)**, and the F2 cost/flag rule, plus
  `ConfigRevisionPayloadSchema` (the admin API validates with it). 01b-2 = reads (F7), the engine contract (F5),
  save/check, §9 and `configuredLines`, web.
- **Missing tests:**
  - cascade delete of a template product (the e2e cleanup path);
  - concurrent revision append → one 409;
  - moderation queue unchanged after admin writes;
  - a public-surface matrix with a platform product present (search, facets, category counts, home, families, detail,
    store page, both kinds of review, questions, favourites add and list, map, credits, product inquiry);
  - web/API parity for the new issue codes and `configuredLines`;
  - a stored kitchen with the flag off: GET, revisions read, autosave of unchanged content, share render;
  - a vendor creating a product in `mutfak-modulu` → refused;
  - lazy owner creation being idempotent under two concurrent `POST /admin/config-lines`;
  - S3/S6 chain fixtures.
- **Local test environment.** §9 names `keyif_cv3_e2e` / Redis 10. Confirm that it does not collide with the 01a
  local stack (`keyif_cv3`, Redis DB 10, 01a §11).

## Open points (spec §10)

1. Use a dedicated immutable revisions endpoint, plus a flag-independent line-options read (F7).
2. Hide the products from favourites in 01b; Q8 visibility comes with 05a behind the flag (F1).
3. `acceptsRecessed` on `mutfak-modulu`: yes, as proposed. The CV2-09 window should confirm it in the 06 spec. No
   change; `RECESS_WALL_NON_HOSTS` (`recessPlacement.ts:37`) still needs the new slug, or category ids per F8.
