# CV3-01b-1 — independent code and database review

Reviewer: Code Reviewer sub-agent (independent), 2026-10-30. Scope: `git diff acffacf..2c62225` on `feature/cv3-01a`
(4 commits: 5664146c scene contracts, 5f6501a2 DB, 9ad62668 admin API + platform owner, 2c62225c hardening, leaf
exclusivity, `CONFIG_REQUIRED`) against [CV3-01b-config-tables.md](CV3-01b-config-tables.md) rev 2, 01b-1 scope (§1, §3,
§3.1–3.4, §4, §6.2, §9).

## Verdict: APPROVE WITH CHANGES

The DB layer is well done and matches the house patterns. It has native FKs for the revision pointer, the
surface-spec delete-guard shape (revisions and templates can be deleted only through the product cascade), and
`23514` errors with stable constraint names. The deferred consistency trigger reads the product `FOR SHARE` to close
write skew. The platform owner fails closed, enforced both in the DB and in the API. The rollback works (proven
below). The admin API does compare-and-set, `baseRev` races, audit in the same transaction and moderation at write.
The test coverage is good: S3 has 62 cases and the e2e public-surface matrix is complete. No finding blocks.

One MAJOR change is required before 01b-2 builds on this. Every exclusivity rule depends on the slug
`mutfak-modulu`, and nothing protects the category row. My answer to the open question is **yes, protect it**
(finding 1). The MINOR findings can be fixed together.

## Findings

### 1. MAJOR — the `mutfak-modulu` category can be renamed, moved, given children, deleted or have its rule changed, which breaks the exclusivity both ways
`config_template_consistency` (`20261030120000…/migration.sql:185,199,208`), the vendor API check
(`vendor-products.controller.ts:534`), the CSV import filter (`vendor-imports.service.ts:331`), the importer guard
and `createTemplate` (`config-lines.service.ts`, the lookup by `CONFIG_MODULE_CATEGORY_SLUG`) all key on the slug.
The admin category API changes the slug, parent and status freely and deletes empty categories
(`admin-categories.controller.ts:222,224,275`). It also lets a child be added under any category (`:168`), and the
placement API can delete or overwrite the leaf's rule (`admin-placement.controller.ts:159,188`).
I ran each of these on a scratch DB with the chain-head fixture. Each probe fired the deferred checks
(`SET CONSTRAINTS ALL IMMEDIATE`) and then rolled back:
- renaming the slug to `mutfak-modulu-x`: **accepted**. After that, an ordinary vendor product filed into the
  renamed leaf is **accepted**, so the exclusivity fails open. Appending and moving a template revision is
  **refused** (`config_template_category`), so the admin `createRevision` path is bricked (fail-closed, as a 500).
- adding a child under the leaf, moving the leaf under another root, setting it ACTIVE before 05a, and deleting its
  placement rule: all **accepted**.

**Fix:**
- (a) Add a guard trigger on `categories` in a new forward migration: `BEFORE UPDATE OF slug, parent_id OR DELETE`
  refuses when `OLD.slug = 'mutfak-modulu'`. It also refuses `NEW.slug = 'mutfak-modulu'` for any other row, and
  refuses an INSERT, or an UPDATE of `parent_id`, whose parent is the leaf. Use a `23514` error with a stable name
  such as `config_module_category_reserved`.
- (b) In the API, return 409 `CATEGORY_RESERVED` from admin category PATCH (slug or parent), DELETE and child
  creation, and from placement `PUT`/`DELETE rules/:categoryId` for the leaf. That avoids a 500, and stops the PUT
  from forcing a non-empty `allowedAnchors`, which would make WALL modules floor-placeable (see 4).
- (c) Status: refuse the HIDDEN→ACTIVE change until 05a, or leave it as an explicit owner decision. Either way,
  record it in the spec.
- (d) Add S3 cases for each refusal, plus one e2e per API 409.

### 2. MINOR — the admin placement overview counts every template product as "mismatched"
`admin-placement.controller.ts:106` uses `NOT (p.anchor_type = ANY (r.allowed_anchors))`. With the leaf's empty list
this is true for every template product. On the scratch DB the leaf showed `{"mismatched":1,"n":1}`. The moderation
query was updated (`admin-product-moderation.service.ts:104`, `cardinality(...) = 0 OR …`), but this second consumer
of the relaxed CHECK was missed.
**Fix:** use the same predicate, i.e. `FILTER (WHERE cardinality(r.allowed_anchors) > 0 AND NOT (…))`. Also make
`AdminPlacementPage` show an empty list as "product decides" instead of offering a save that `PLACEMENT_DEFAULT`
would reject. This is covered by 1(b).

### 3. MINOR — the leaf migration has no fail-closed preflight for a pre-existing leaf
`20261030120100…/migration.sql:34-36`: `ON CONFLICT (slug) DO NOTHING` keeps an existing `mutfak-modulu` (same parent)
as it is. That row could be ACTIVE, or hold ordinary products. Existing rows are never checked by the new triggers, so
those products would sit in the "exclusive" leaf, and the next price or category update on them would fail at commit.
The house pattern (`20261027213000_surface_integrity_on_specs`) stops at a read-only preflight and never repairs.
**Fix:** after `SELECT id INTO leaf_id`, `RAISE` when products exist in the leaf, and (optionally) when its status is
not HIDDEN. Add `SET LOCAL statement_timeout` as the house migrations do. This is a nit for migration 1 as well.

### 4. MINOR — deviation (1), the relaxed CHECK, is accepted, but its scope needs documenting and testing
`CHECK (default_anchor = ANY (allowed_anchors) OR cardinality(allowed_anchors) = 0)` (`…leaf/migration.sql:11-13`)
applies to the whole table. I checked the consumers:
- `effectiveAnchors` (`scene-engine/src/anchors.ts:31`) handles an empty list correctly: the product anchor only,
  which is exactly "the product decides".
- `allowsAnchorSql` (`catalog/placement.ts:20`) is the same.
- The importer snapshot excludes the leaf.
- The admin `PUT` still requires default ∈ allowed.

The rest of the impact is covered by findings 1 and 2. The relaxation is justified: the alternatives were `[FLOOR,
WALL]`, which makes base units wall-mountable and wall units floor-placeable, or no rule, which loses
`carriesItems`/`acceptsRecessed`.
**Fix:** record it in the spec (see 9). Add one engine or API unit test that pins it: a WALL module in the leaf gets
`allowedAnchors = ['WALL']` and `mountable = false`.

### 5. MINOR — deviation (7): refusing label edits is stricter than §3.2 and leaves a typo permanent
`configTemplates.ts:232-250` (`sameEntry`) refuses any change except `hidden`. §3.2 forbids removal and re-keying;
it does not forbid editing labels. As it stands, the only way to fix a typo is to hide the entry and add a new id,
and stored designs keep showing the typo.
**Fix:** allow `labelTr`/`labelEn` edits, which are already audited before/after. Keep `colourHex`, `materialKey`
and `tier` immutable, because they change how stored designs look or are priced. Update the test and the DTO
description.

### 6. MINOR — a revision can never change the module's default size
`config-lines.service.ts` (`createRevision`) checks each new payload against the product's stored w/d/h. Those are
fixed at template creation, and no route updates them. A later revision whose ranges no longer contain the original
default (e.g. a narrower width range) is refused for good.
**Fix (01b-2 or later, owner/architect decision):** either accept optional `{width, height, depth}` on the revision
route and update the product in the same transaction (the pointer move already bumps `content_version`, and
`markModerated` follows), or record in the spec that the default size is immutable per template.

### 7. MINOR — leaf consistency gap in the engine: the wall-mount default height
Deviation (2), keeping the leaf out of the frozen or sha-pinned JSONs, is otherwise consistent:
- the placement rule comes only from the migration, and S6 fresh = upgraded;
- `RECESS_WALL_NON_HOSTS` includes the leaf;
- the importer cannot reach it (canonical leaves are pinned, plus `assertImportableCategory`);
- vendor/CSV refuse it, and seeding neither prunes nor re-creates it;
- the public tree hides it as HIDDEN.

One slug-keyed table was missed: `DEFAULT_WALL_MOUNT` (`scene-engine/src/mountRules.ts:139`) has `mutfak-dolabi`
(1.45 m bottom) but not `mutfak-modulu`. The editor (`editor.store.ts:712,2021`) would drop a WALL module at the 1.4 m
fallback.
**Fix (01b-2/02):** add `'mutfak-modulu': { reference: 'bottom', heightM: 1.45 }`, or take it from the line's
`carcassDefaults.wallUnitBottom`. Also record in the spec that 05a has to add a role or rail entry for the leaf
when it becomes visible.

### 8. MINOR — slots may accept the reserved leaf
`config-lines.service.ts:328-335` checks only that `acceptsCategoryIds` are existing leaves. A slot could therefore
name `mutfak-modulu` itself (a template as a slot guest of a template), or a HIDDEN category.
**Fix:** refuse the reserved leaf with `category-reserved`. Decide whether HIDDEN appliance categories are allowed.

### 9. MINOR — the spec no longer matches the code on the accepted deviations
§3.4 still says to update `catalog-v2-tree.json`, the placement seed JSON and `category-roles.json`. §3 says that
"inserting a revision or moving current_rev bumps" the content version. Neither describes the relaxed CHECK, the
label-edit rule, the payload rules or the rollback keeping the leaf.
**Fix:** a short rev 2.1 note in §3/§3.2/§3.4/§12 that records the deviations below as accepted.

### 10. NIT
- `updateLine` with values equal to the stored ones still bumps `contentVersion` and writes an audit row with empty
  before/after. Consider answering `NOTHING_TO_UPDATE` when `data` is empty.
- `ConfigRevisionPayloadSchema` is the same object as `ConfigRevisionPayloadV1Schema`, the read schema. Add a comment
  or test so that a later tightening of the "write" schema never silently tightens v1 reads.
- The deferred products trigger now runs one indexed query per inserted product at commit. That is fine for the
  ~7,500-row import, but worth one line in the importer runbook. `templateProductIds` adds one indexed query per
  design save; acceptable.
- There is no web test for the platform chip or for hiding the actions (`AdminVendorsPage.tsx`,
  `AdminVendorDetailPage.tsx`). Neither page had tests before this change; a small RTL test would pin it.

## Judgement on the listed deviations
| # | Deviation | Judgement |
|---|---|---|
| 1 | Relaxed placement CHECK (empty list valid) | **Accept.** Necessary and semantically right; fix the missed consumer (2) and protect the leaf's rule (1). |
| 2 | Leaf not in the frozen/sha-pinned JSONs | **Accept.** Consistent across placement rules, recess hosts, importer, vendor/CSV and the seed. Gaps: wall-mount table (7), spec text (9), and 05a must add a role. |
| 6 | One `content_version` bump per `current_rev` move | **Accept.** It is more correct than the spec text, because a revision is invisible until the pointer names it. Each append counts once; S3 asserts insert +0 and move +1. |
| 7 | Option entries may only toggle `hidden` | **Change (5):** allow label edits; keep the visual and tier fields immutable. |
| 8 | All options need defaults, ≤ 4 slots, ranges capped 6/3.2/1.2 | **Accept.** Defaults follow from "the product's w/d/h resolve as the default configuration". Slots match `SLOT_GUESTS_PER_HOST` (test). The caps match `PlacedItemConfigSchema`. The read schema stays lenient (16 slots), which is right. |
| 10 | Rollback leaves the leaf | **Accept.** Hidden template products still reference it. Proven below: the rollback runs and the migration re-applies cleanly after it. |
| Open | Protect `mutfak-modulu` from rename/delete | **Yes:** DB trigger plus API 409s (finding 1). |

## What is good
- Revision pointer: a native composite FK, `(product_id, current_rev) → revs`, with no deferral and no cycle. The
  insertion order (revision, then template) is right, and the S3 "pointer onto a missing revision" case uses the FK
  name.
- The delete-guards reuse the `product_surface_specs_delete_guard` shape. The product cascade, including the e2e
  hard delete, is proven by S3.
- `config_template_consistency` reads `FOR SHARE OF p` and covers the leaf both ways. The products trigger is limited
  to `UPDATE OF price, vendor_id, category_id, kind, is_bundle`, so the content-touch `UPDATE` does not re-enter it.
- Platform owner:
  - fixed uuid5 ids and a transaction-scoped advisory lock (concurrency e2e passes);
  - the SUSPENDED status enforced at commit;
  - sign-in, refresh and reset refused with the same answer as a wrong password, so the account is not revealed;
  - the appeal reinstatement path excludes it as defence in depth.
- Admin writes: `markModerated` runs after the trigger bump in the same transaction. `updateMany` is used for the
  line compare-and-set and the pointer move. Audit is written in the transaction.
- Cost: a template product without a config goes to `unpriced` and never into lines or vendors (unit test). The
  `changedCustomFurniture` default parameter keeps 01a callers unchanged.

## Test evidence (local; scratch DBs and `keyif_cv3_e2e` / Redis DB 10 only)
- `packages/scene-schema` vitest: `Test Files 13 passed (13) · Tests 196 passed (196)`.
- `packages/scene-engine` vitest: `Test Files 41 passed (41) · Tests 686 passed (686)`.
- `apps/api` unit vitest: `Test Files 56 passed (56) · Tests 647 passed (647)`.
  `prisma/seed/catalog-mutfak-modulu.test.ts`: 4/4.
- `apps/worker` `reserved-categories.test.ts`: 1/1.
- `tsc --noEmit`: api, scene-engine and scene-schema all exit 0. ESLint on the changed sources: exit 0, no output.
- Migration chain (`node test/run-migration-chain.cjs`; DATABASE_URL pointed at the `keyif_cv3_e2e` server for
  credentials only, scratch `chain_*` DBs):
  `PASS S1 (47 migrations) · PASS S3 row-level contract - 62 cases · PASS S2 base 5db35a3c0, 45 -> 47 · PASS S6 209
  categories and rules identical · SKIP S2b (retired) · PASS S4 no drift · PASS S5 45 base directories untouched`.
- E2E on `keyif_cv3_e2e`:
  - `config-lines.e2e.ts` 14/14 (authz, lazy owner under concurrency, catalogue and payload validation, compare-and-set
    and `baseRev` races, moderated at write, hardening, leaf exclusivity, public-surface matrix, share, `CONFIG_REQUIRED`
    flag-off path).
  - `recess-metadata.e2e.ts` and `catalog-placement.e2e.ts`: passed.
  - `custom-furniture-guard.e2e.ts`: 3 failures with `429 Too Many Requests` when run in a batch. This is the known
    in-memory throttle issue from the 01a-2 review and is unrelated to this diff. Alone with `RATE_LIMIT_ENABLED=false`:
    13/13.
- Reviewer probes on disposable `cv3rev_*` / `cv3rb_*` scratch DBs (created and dropped by the scripts):
  - Leaf-protection probes for finding 1.
  - Placement overview count for finding 2.
  - Rollback script: (a) refused with 1 referencing design; (b) with `keyif.config_force_orphan = 'yes'`, tables gone,
    `chain-tpl` `INACTIVE` and soft-deleted, owner `SUSPENDED`, migration row removed, leaf still HIDDEN;
    (c) `prisma migrate deploy` then re-applied `20261030120000_cv3_config_templates` with exit 0.
