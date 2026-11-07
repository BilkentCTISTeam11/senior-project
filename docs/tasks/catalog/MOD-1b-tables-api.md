# MOD-1b: Modular systems tables, triggers, admin API, public reads, DB catalogue provider

ClickUp: `z8tj1hu2e3`. Parent: [MOD-00](MOD-00-modular-configurator.md) rev 2.4 (§3.1, §7, §8). Builds on:
[MOD-1a](MOD-1a-contracts.md) rev 2, which provides the payload schema, `validateModularRevPayload`,
`ModularCatalog` and `ModularCatalogProvider`.
- **Status:** spec rev 2.2, 2026-11-04 (§6.2 from the MOD-1b implementation reviews); rev 2.1 (§6.1 from the MOD-1a security review); rev 2, 2026-11-02, docs only. Rev 1 had an independent architect/security review (APPROVE WITH
  CHANGES: 1 blocking, 5 major, 9 minor/nit), all applied (§11). The owner gave the go on 2026-11-02 ("devam et").
- **Precedent:** CV3-01b on `feature/cv3-01a` (HEAD 686c5ed3): the `config-lines` module and the migration
  `20261030120000_cv3_config_templates`. Line references are from that HEAD and from main 7ff80a19, and are
  re-verified when the branch is cut.
- **Dependency:** MOD-1a is merged, which in turn needs CV3-01a and 01b on `main`.

## 1. Scope and non-goals
MOD-1b covers four things:
- **Tables:** `modular_systems`, `modular_system_revs` and `modular_system_products`, with their CHECKs, triggers and a reviewed rollback.
- **Admin API:** the routes from MOD-00 §7, plus list and detail reads.
- **Public reads:** the reads from MOD-00 §7.
- **DB catalogue provider:** `DbModularCatalogProvider`, which replaces MOD-1a's empty provider.

**Systems are vendor-owned rows.** For ABO that is the import vendor.
- MOD does **not** mirror CV3's platform line owner: no `platform_vendors` binding, no suspended owner, no allow-lists.
- Visibility uses the normal `PUBLIC_PRODUCT_INPUT` (main `apps/api/src/catalog/public-where.ts`).

**Not in MOD-1b:**
- authoring UI (MOD-2);
- configurator (MOD-3);
- product badge field (MOD-4);
- live seed (MOD-5);
- vendor self-service (MOD-6).

## 2. Prisma models (`apps/api/prisma/schema.prisma`)
All id and FK columns are plain `String` (TEXT), as on main and in CV3's ConfigLine/ProductConfigTemplate; main has
no `@db.Uuid`. Every field and model gets snake_case `@map`/`@@map` (`modular_systems`, `modular_system_revs`,
`modular_system_products`, `vendor_id`, `current_rev`, …), which the raw SQL in §3 relies on. The snippet omits them
for brevity.
```prisma
enum ModularSystemKind   { SOFA WARDROBE }        // WARDROBE reserved; refused by CHECK in v1
enum ModularSystemStatus { DRAFT ACTIVE HIDDEN }

model ModularSystem {
  id               String   @id @default(uuid(7))
  vendorId         String                // → VendorProfile, Restrict, immutable
  slug             String   @unique
  name             String
  kind             ModularSystemKind @default(SOFA)
  categoryId       String                // → Category, Restrict, immutable
  status           ModularSystemStatus @default(DRAFT)
  currentRev       Int?                           // NULL only while DRAFT and before the first revision
  contentVersion   Int      @default(1)           // CAS token
  moderatedVersion Int?
  createdAt, updatedAt
  currentRevision  ModularSystemRev? @relation("current", fields: [id, currentRev], references: [systemId, rev],
                                     onDelete: NoAction, onUpdate: NoAction)
  revisions ModularSystemRev[]; products ModularSystemProduct[]
  @@index([vendorId]) @@index([categoryId])
}
model ModularSystemRev {
  systemId String                         // → ModularSystem, Cascade
  rev Int; payloadVersion Int; payload Json; createdById String; createdAt DateTime @default(now())
  @@id([systemId, rev])
}
model ModularSystemProduct {
  id String @id @default(uuid(7))
  systemId String                         // Cascade
  moduleKey String; finishKey String
  productId String                        // → Product, Cascade (a hard delete drops the mapping; designs keep productId)
  variantId String?                       // → ProductVariant, Cascade
  createdAt, updatedAt
  @@unique([systemId, moduleKey, finishKey]) @@index([productId])
}
```
- **Product uniqueness** (raw SQL; Prisma cannot express partial indexes):
  - `modular_system_products_product_uniq ON (product_id) WHERE variant_id IS NULL`;
  - `modular_system_products_variant_uniq ON (product_id, variant_id) WHERE variant_id IS NOT NULL`;
  - trigger `modular_mapping_one_system` (§3): every row of a product belongs to one system, whatever its variant;
  - trigger `modular_mapping_variant_mix` (§3): within a system, a product has either one NULL-variant row or
    variant rows only.
- So every `(product, variant)` target maps to exactly one `(system, moduleKey, finishKey)`, `by-product` has one
  answer, and the MOD-00 §4.6 tie rule cannot fire in v1. It stays only as a defensive rule.

## 3. Migration `<ts>_mod_modular_systems`
- **Header:** the header comment names the rollback file. It is followed by `SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '120s';` (the CV3 pattern).
- **Named CHECKs:**
  - `modular_systems_slug_valid`: `^[a-z0-9-]{2,80}$` and not in (`revisions`, `by-product`), so slugs cannot
    shadow the public routes (§5).
  - `modular_systems_name_valid`: 1..120 chars, trimmed.
  - `modular_systems_kind_v1`: `kind = 'SOFA'`.
  - `modular_systems_content_version_positive`.
  - `modular_systems_rev_state`: `status = 'DRAFT' OR current_rev IS NOT NULL`, so ACTIVE and HIDDEN need a revision.
  - `modular_system_revs_rev_positive` and `_payload_version_positive`.
  - `modular_system_revs_payload_shape`: `jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 40000`, a backstop for the 32 kB zod limit.
  - `modular_system_products_keys_valid`: both keys match `^[a-z0-9_-]{1,40}$`.
- **Current-revision FK:** `modular_systems_id_current_rev_fkey (id, current_rev) → modular_system_revs (system_id, rev)`, MATCH SIMPLE, so NULL passes. The service inserts the revision before it moves the pointer.
- **`modular_system_revs_guard()`**, BEFORE UPDATE OR DELETE. It is a new function: CV3's
  `product_config_template_revs_guard()` is hard-wired to `products`, so MOD-00 §3.1's "shared CV3-01b trigger
  function" becomes "same pattern".
  - an UPDATE raises 23514 `modular_system_revs_immutable`;
  - a DELETE while the system row still exists raises 23514 `modular_system_revs_delete_guard`, so deletion only comes through the cascade.
- **`modular_systems_guard()`**, BEFORE UPDATE OR DELETE:
  - `modular_systems_identity_immutable`: `vendor_id`, `kind` and `category_id` cannot change.
  - `modular_systems_rev_forward`: `current_rev` only increases and never returns to NULL.
  - `modular_systems_status_path`: the allowed transitions are DRAFT→ACTIVE and ACTIVE↔HIDDEN only. DRAFT→HIDDEN is
    refused, and ACTIVE or HIDDEN never goes back to DRAFT. This keeps every revision a saved design may pin
    readable (§6).
  - `modular_systems_delete_guard`: DELETE only while DRAFT.
- **`modular_system_mapping_consistency()`:** deferrable, initially deferred constraint triggers.
  - **Triggered on:**
    - mapping INSERT and UPDATE;
    - `products` UPDATE OF `vendor_id, category_id, kind, is_bundle` when the product is mapped (an early
      `EXISTS` exit keeps unmapped products cheap; see the perf smoke in §8);
    - `product_variants` UPDATE OF `product_id` when the variant is mapped;
    - `categories` UPDATE OF `parent_id`: the subtree check is re-run for mapped products under the moved node.
  - **Locking:** on mapping writes it first takes `SELECT … FROM products WHERE id = pid FOR NO KEY UPDATE`, then
    runs its queries in a fresh statement, so two concurrent writers of the same product serialise and the second
    sees the committed row. `FOR SHARE` is not enough here, because two shared locks don't conflict.
  - **Constraints it raises:**
    - `modular_mapping_product_shape`: the product is `kind = 'OBJECT'` and `NOT is_bundle`.
    - `modular_mapping_vendor_match`: the product's `vendor_id` equals the system's.
    - `modular_mapping_category_subtree`: the product's category is the system category or one of its descendants. The check is a bounded `WITH RECURSIVE` walk up `parent_id`, at most 3 levels (`depth` 0..2).
    - `modular_mapping_variant_owner`: `variant_id` belongs to `product_id`.
    - `modular_mapping_one_system` and `modular_mapping_variant_mix` (§2).
    - `modular_mapping_product_live`: a new or changed mapping row may not point to a product with `deleted_at` set
      (MOD-00 §3.1).
  - **Not refused:** soft-deleting, deactivating or taking down an *already mapped* product. Saved designs handle
    these through `COMPOSITION_MEMBER_MISSING`, and the public reads filter them out.
- **`modular_systems_content_touch()`** is not needed. Products are not changed by MOD. The `contentVersion` of a system is bumped by the service.

### Rollback `apps/api/prisma/rollbacks/<ts>_mod_modular_systems.sql`
It follows the CV3 shape and runs manually in one psql session.
1. **Export:** `\copy` exports of the three tables.
2. **Hide first:** `UPDATE modular_systems SET status='HIDDEN'`.
3. **Orphan refusal:** count the designs whose scene has `compositions` or any item with `compositionId` (jsonb `?` and `jsonb_path_exists`), over every table that stores a scene (designs and any design version or share
   snapshot tables found at implementation time). Refuse unless `SET keyif.mod_force_orphan='yes'` is set. This matters because a rollback below MOD-1a is not allowed once compositions are in use (MOD-00 §10).
4. **Drop:** drop the triggers, functions, tables and enums, in reverse order. The triggers on `products`,
   `product_variants` and `categories` are dropped by name **before** their function. A leftover constraint trigger
   would break every product update.
5. **Order:** revert the code (deploy) first, then run the SQL.
6. **Review:** the rollback is reviewed, not automated, as in CV3. The migration-chain test (§8) covers the forward path.

## 4. Admin API (`apps/api/src/modular-systems/`)
**Controller conventions**
- **Class decorators:** `@ApiTags('admin') @ApiBearerAuth() @Roles(Role.ADMIN) @AdminAreas('catalog')`.
- **Ids:** `ParseUUIDPipe` on every id.
- **DTOs:** class-validator, with JSON passed through as `raw()` and parsed with the MOD-1a zod schemas. A parse failure returns 422 `MODULAR_PAYLOAD_INVALID {details}`.

**Write rules**
Every write:
1. Runs in a single `$transaction`.
2. Takes `SELECT 1 FROM modular_systems WHERE id=$1 FOR UPDATE`.
3. Checks `contentVersion`. On a mismatch it returns 409 `MODULAR_SYSTEM_VERSION_CONFLICT {contentVersion}`.
   Revisions use `baseRev` as their CAS instead, under the same `FOR UPDATE`, and still bump `contentVersion`.
4. Writes and bumps `contentVersion`. A no-op change writes nothing.
5. Writes `AuditService.record(…, tx)` with actions `modular.system.create|update|status`, `modular.revision.create` and `modular.mapping.update`.
6. Sets `moderated_version = content_version`, because admin authoring counts as moderated. The vendor queue comes with MOD-6.

| Route | Body / effect | Errors |
|---|---|---|
| `GET /admin/modular-systems?vendorId&status` | List, newest first, ≤ 100 per page. | — |
| `GET /admin/modular-systems/:id` | System, current payload, revision list (rev, createdAt), mapping with product name/dims/status. | 404 |
| `POST /admin/modular-systems` | `{vendorId, name, slug, categoryId}`. Vendor must exist; the category must be a descendant of `moduler-kanepe` or that category itself. | 409 `MODULAR_SLUG_TAKEN`; 422 `MODULAR_CATEGORY_INVALID` |
| `PATCH /admin/modular-systems/:id` | `{contentVersion, name?, status?}` | 409 version; 422 `MODULAR_STATUS_INVALID` (path rule, or ACTIVE preconditions below) |
| `POST /admin/modular-systems/:id/revisions` | `{baseRev \| null, payload}`. Zod parse, then `validateModularRevPayload`. Insert `rev = (baseRev ?? 0) + 1`, then move the pointer with `updateMany where currentRev = baseRev`. | 422 `MODULAR_PAYLOAD_INVALID {reasons}`; 409 `MODULAR_REVISION_CONFLICT {currentRev}` (also on P2002) |
| `PUT /admin/modular-systems/:id/mapping` | `{contentVersion, set: [{moduleKey, finishKey, productId, variantId \| null}] ≤ 800, remove: [{moduleKey, finishKey}] ≤ 800}`. Upsert and delete happen in one transaction. | 422 `MODULAR_MAPPING_INVALID {entries: [{index, reason}]}` |
| `POST /admin/modular-systems/:id/validate` | No writes. It is a POST, so ANALYST (read-only) is refused by `adminMay`; this is accepted. Returns the payload issues, each preset laid out (`layoutComposition` transforms and `compositionBounds`), and a coverage matrix: module × finish → mapped / missing / footprint delta (cm). | — |

**Mapping write checks** run under the system `FOR UPDATE`. The revision insert takes the same lock, so a key check
cannot race a new revision.
- **Pre-validation:** the service checks every entry in the transaction (`key_unknown`, footprint, `product_shape`,
  `vendor`, `category`, `variant_owner`, `taken`, `deleted`) and returns all `{index, reason}`. The deferred
  triggers are the backstop: a commit-time 23514 or 23505 maps to 422 `MODULAR_MAPPING_INVALID` without an index.
- **Order:** removes, and rows whose target changes, are deleted before the inserts, so swapping a product between
  two finishes does not hit the immediate partial unique. A key in both `set` and `remove` → 422.
- The system has a current revision.
- `moduleKey` and `finishKey` exist in it.
- **Footprint check:** the product's `width`/`depth` (metres) match the module's nominal `{w, d}`, with
  `|Δ| ≤ 0.01 m + 1e-9` on each axis.
  - v1 modules have no declared rotation, and MOD-0 confirmed the normalised frame. MOD-00 §3.1's "after the declared rotation" therefore reduces to a direct compare.
  - A missing dim is a failure.
- Reasons are `key_unknown`, `footprint {dw, dd}`, `product_shape`, `vendor`, `category`, `variant_owner`, `taken`
  and `deleted`. The trigger constraint names map to these codes.
- **Removing keys:** a later revision that drops a key leaves its mapping rows in place. They are readable but ignored by the palette (MOD-00 §3.1).

**ACTIVE preconditions** (`PATCH status=ACTIVE`):
- a current revision exists;
- `validateModularRevPayload` is clean;
- every preset is fully mapped for the first (default) finish;
- every mapped product of those presets is publicly visible;
- every existing mapping row passes the footprint check against the current payload.

HIDDEN→ACTIVE runs the full set again.

**Invariants kept while ACTIVE or HIDDEN:**
- `POST revisions` re-checks the footprints of existing mapping rows against the new payload. A failure returns 422
  `MODULAR_PAYLOAD_INVALID {reasons: [footprint…]}`.
- On an ACTIVE system, revision and mapping writes re-run the default-finish preset coverage. A gap returns 422
  `MODULAR_ACTIVE_COVERAGE {presets}`.

**OpenAPI and client**
- `@ApiOperation` and response classes go in `modular-systems.responses.ts`, with `@ApiConflictResponse` / `@ApiUnprocessableEntityResponse` descriptions listing the codes.
- Regenerate with `pnpm --filter @keyif/api openapi:export` and `pnpm --filter @keyif/api-client generate`, then commit `schema.d.ts`.

## 5. Public reads (`modular-systems.controller.ts`)
Throttling: `@Throttle({ default: { limit: 120, ttl: 60_000 } })` on each route (precedent: products.controller.ts :26).
Route order: `revisions` and `by-product` are declared before `:slug` (plus the reserved slugs in §3), and a test
covers it.

| Route | Gate | Response |
|---|---|---|
| `GET /modular-systems/by-product/:productId` | `MODULAR_ENABLED` on (otherwise 404). The system is ACTIVE and the product is mapped and publicly visible. | `{system {id, slug, name, kind, currentRev}, payload, mapping[]}`. The mapping is filtered to `PUBLIC_PRODUCT_INPUT`. Each entry uses an explicit `select`: product `{id, name, price, thumbnail, glb, mobileGlb}` from the public product DTO and variant `{id, name, priceDelta, available}`. Never `sku`, `stock`, `minStock` or `leadTimeDays`. `available = false` variants are returned (the configurator shows them disabled). `Cache-Control: private, max-age=60`, so no shared cache serves a takedown (CV3 options precedent). |
| `GET /modular-systems/:slug` | as above | same |
| `GET /modular-systems/revisions?pairs=uuid:rev,…` | Authenticated, independent of the flag (as CV3). At most **16** pairs (a scene pins ≤ 4; MOD-00 §7 is synced from 50), deduplicated; malformed or repeated pairs return 400 `PAIRS_INVALID`. DRAFT systems are excluded, which equals "never published" under the status-path rule. | `[{systemId, rev, payload}]`. `private, max-age=31536000, immutable` only when every pair is found; otherwise `private, no-store`. |

- **No anonymous revision read in 1b.** The public share view ignores `compositions` until MOD-3 (MOD-1a §4.2), and MOD-3 decides how shares render groups.

## 6. `DbModularCatalogProvider`
`forScene(scene, stored?, productFilter?)` builds the `ModularCatalog` in three queries.
1. **Systems.** Load the systems named by the pinned `(systemId, rev)` pairs of `scene ∪ stored`: status, vendor and `currentRev`.
2. **Revisions.** Load exactly those revisions, plus each system's current revision, which `REVISION_STALE` needs. The status is ignored, so revisions of HIDDEN systems still load (MOD-1a §5).
3. **Mapping.** Load the mapping rows of those systems, filtered with the same predicate `catalogFor` uses
   (public visibility; main `rooms/designs.service.ts` :376) and narrowed by `productFilter` when sharing (published
   ids). There is no vendor-owner exception, matching MOD-00 §7.

`modularCatalogOf` builds the map. The provider replaces the MOD-1a binding in the rooms module, and `catalogFor` (designs.service.ts :510) is unchanged apart from that.

## 7. What 1b changes for saving
With the DB provider, a composition built in tests from an ACTIVE system validates fully: layout, finish and mapping checks.
- The flag stays off by default.
- The web still opens these designs read-only, because the capability is declared in MOD-3.
- Seeding live data is MOD-5.

## 8. Tests
**Migration chain** (`apps/api/test/run-migration-chain.cjs`, stage S3 additions; fixture `chain-head.sql` guarded by `to_regclass('public.modular_systems')`). Every named constraint in §3 has one failing case, using `r(name, sqls, constraint)`:
- revision UPDATE and DELETE;
- identity change, rev rollback, ACTIVE→DRAFT, delete of a non-DRAFT system;
- each mapping consistency rule, including a product category change out of the subtree, a vendor change and `is_bundle`;
- a product in two systems (NULL row and variant row), the NULL/variant mix inside one system, the partial
  uniques, key format, a reserved slug;
- a new mapping to a soft-deleted product; a category reparent out of the subtree; a variant moved to another
  product;
- a DRAFT system with revisions deleted by cascade (the circular FK); `current_rev` set while DRAFT; DRAFT→HIDDEN
  refused.

S4 drift and S5 immutability also cover the new tables.

**API e2e** (`apps/api/test/modular-systems.e2e.ts`, plus a provider case in the designs e2e):
- **Auth:** admin authz and areas. MODERATOR/VENDOR_OPS with `catalog` are allowed; ANALYST gets 200 on GET and 403
  on writes and `validate`; CONTENT_EDITOR gets 403; SUPER_ADMIN gets 200; a vendor gets 403; an anonymous caller
  gets 401.
- **Concurrency:**
  - a CAS race on PATCH;
  - a revision race (two `baseRev` posts, one gets 409);
  - a mapping write racing a revision that removes the key;
  - two concurrent mapping writes of the same product to two different systems (one fails).
- **Mapping:**
  - the footprint check at 0.9 cm passes and at 1.1 cm fails;
  - each reason in `MODULAR_MAPPING_INVALID`, with indexes; a product swap between two finishes in one PUT;
  - ACTIVE invariants: a revision that breaks a mapped footprint, and a remove that breaks preset coverage;
  - a no-op write leaves the version unchanged and writes no audit row;
  - audit rows are written in the transaction (rolled back with it).
- **ACTIVE:** each failing precondition is refused, and a passing system becomes ACTIVE.
- **Public reads:**
  - flag off gives 404;
  - DRAFT and HIDDEN are hidden;
  - non-visible products are filtered out;
  - `pairs` bounds and cache headers;
  - HIDDEN revisions stay readable through `pairs`.
- **Designs with the DB provider:**
  - a valid Bagley-shaped fixture composition saves with the flag on;
  - a wrong per-module product gives `COMPOSITION_FINISH_MISMATCH`;
  - a HIDDEN system plus an unchanged composition still saves (WARNING);
  - a mapping removed later gives a WARNING when unchanged.

**Perf smoke:** a bulk UPDATE of `price, category_id` over ~7.5k unmapped products runs within 2× of the run
without the trigger.

**Fixture:** a "bagley-like" system built from the MOD-0 Dove footprints (`MOD-0-survey.json`), with synthetic products in the e2e DB. No ABO assets are needed.

**Checks:**
- `pnpm -r typecheck`;
- the API e2e on `keyif_catalog_e2e` with Redis DB 6;
- `test:migration-chain`;
- the api-client `check`.

### 6.1 Security (MOD-1a security review, 2026-11-04)
- **No probing of other systems:** a system that is not ACTIVE (DRAFT, HIDDEN) is loaded only when the **stored**
  scene already pins it. Otherwise it is treated as missing (`COMPOSITION_SYSTEM_UNKNOWN`), and issue details never
  carry `status`, `currentRev`, module keys, connector reasons or mapping details for a system the caller cannot see.
  Test: `/check` with a guessed DRAFT/HIDDEN `systemId` is indistinguishable from a random uuid.
- **Share view:** the public share filter also drops composition records whose system is not ACTIVE (members stay as
  plain items), so anonymous viewers never see non-public system ids. Until MOD-3 renders groups, the share view may
  simply strip `compositions`.

### 6.2 Implementation review additions (2026-11-04)
- **`published_rev`** on `modular_systems`: raised to `current_rev` whenever a revision becomes current while ACTIVE.
  For non-ACTIVE systems, the pairs read serves only revs ≤ `published_rev`, and the provider loads only stored pins
  ≤ `published_rev` and never reports a higher `currentRev`. This closes the leak of revisions written while HIDDEN.
- **Copy invite and HIDDEN systems (accepted):** copying a shared design also copies its pins to a HIDDEN system into
  the recipient's account. The owner chose to share the design, and `published_rev` bounds what the pin reveals.
- **Product writes refused by a mapping trigger** (category move, `isBundle`) return 409 `PRODUCT_MODULAR_MAPPED`
  `{constraint}`, not 500. The mapping check also takes `FOR SHARE` on ancestor categories and on the variant row
  against reparent/move races. Inserts are sorted by product; a deadlock maps to 409 `MODULAR_MAPPING_CONFLICT`.
- **Unchanged rows** in a mapping PUT are not re-validated. Trigger functions use `SET search_path = public, pg_temp`.
- **ANALYST** cannot call `POST :id/validate`, because it is a POST. This is accepted.

## 9. Risks
| Risk | Mitigation |
|---|---|
| Category reparent moves a mapped product outside the subtree | Deferred trigger on `categories UPDATE OF parent_id` (§3); `validate` also reports it. |
| Product dims edited after mapping (catalogue fixes) | Layout never reads dims (MOD-00 F1); `validate` reports footprint drift; MOD-2 shows it. A dims trigger is not added (dims edits are legitimate). |
| Mapping cascade on hard product delete | Designs keep `productId`; `COMPOSITION_MEMBER_MISSING` WARNING when unchanged. Hard deletes are rare (soft delete is normal). |
| Rollback after use | Hide first, orphan refusal, exports; no rollback below MOD-1a once compositions exist. |
| ABO import vendor status changes | Public reads and ACTIVE precondition use `PUBLIC_PRODUCT_INPUT`; unchanged designs keep WARNING paths. |

## 10. Delivery
- **Branch:** `feature/mod-1b`, created from `main` after MOD-1a is merged.
- **Implementation:** by Codex or a Claude implementation agent.
- **Reviews:** code, API, security (authz, SQL triggers, raw queries), then an architect check.
- **Record:** `MOD-1b-validation.md`. Commits are local only; no push, PR, live DB or R2 without the owner's go.

## 11. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| 1 BLOCKING `@db.Uuid` vs TEXT ids | §2: plain `String`, snake_case maps |
| 2 one product, one system | §2/§3 `one_system`, `variant_mix`, `FOR NO KEY UPDATE`; concurrency e2e |
| 3 provider vendor exception | §6 `catalogFor` predicate only |
| 4 ACTIVE invariants decay | §4 footprint re-check on revisions, coverage re-run, HIDDEN→ACTIVE full set |
| 5 trigger gaps | §3 soft-deleted target refused, category reparent and variant move triggers |
| 6 deferred error mapping | §4 pre-validation, delete-before-insert, set/remove clash |
| 7 CAS wording | §4 `baseRev` as CAS for revisions |
| 8 route collision | §3 reserved slugs, §5 route order + test |
| 9 public field leakage, cache | §5 explicit select, unavailable variants returned, `private` cache |
| 10 pairs limit drift | §5 16; MOD-00 §7 synced |
| 11 authz | §4 ANALYST refused on `validate`; §8 role matrix |
| 12 rollback | §3 named trigger drops first, all scene tables, code before SQL |
| 13 shared guard wording | §3 new function, same pattern |
| 14 footprint units | §4 metres, epsilon |
| 15 tests | §8 cascade, DRAFT `current_rev`, DRAFT→HIDDEN, perf smoke |
