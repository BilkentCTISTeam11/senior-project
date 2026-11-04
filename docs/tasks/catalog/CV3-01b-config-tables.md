# CV3-01b — Configurable templates: tables, platform line owner, admin API, save-path checks, configured cost lines

ClickUp: `z8tj1hrvfc` (parent `z8tj1hrvfa`). Status: spec rev 2.2, 2026-10-30 (rev 2.2 records the accepted 01b-2
implementation deviations and the decisions on its code and API/security reviews, §14; rev 2.1 the 01b-1 ones, §13). Rev 1 had an independent architect
review ([CV3-01b-architect-review.md](CV3-01b-architect-review.md), APPROVE WITH CHANGES, F1–F11); all findings
are accepted and applied (§12).
Plan: [CV3-00](CV3-00-custom-furniture-plan.md) §4.1, §5.1, §5.2, D8 (Q8), D9. Builds on
[CV3-01a](CV3-01a-contracts.md) rev 2.2 (§5, §9, §9a). Branch `feature/cv3-01a` (HEAD c2fdedd).

## 1. Scope
In: lines, template products and immutable revisions; a fail-closed platform owner for the Renoda line; an exclusive
kitchen-module category leaf; the admin authoring API; editor reads of templates and pinned revisions; save/check
validation against pinned revisions; the §9 restrictions; `configuredLines` in the cost summary.
Out: Renoda line seed data and geometry (02); runs (03); public palette/search/favourites visibility (05a, behind the
flag); rate cards and ranges (05b/07); admin UI; appliance profiles (06).
Flag `CUSTOM_FURNITURE_ENABLED` stays off by default; authoring works regardless of the flag.

**Q8 sequencing note:** Q8 chose `Product` rows "so search and favourites work". 01b keeps them as `Product` rows
but hides them everywhere public; search/favourites visibility arrives with 05a behind the flag. No decision changes.

**Split:** **01b-1** DB, platform owner (fail-closed), category leaf, revision payload schema, admin API, the
`CONFIG_REQUIRED` rule (§6.2); **01b-2** editor reads, the engine template catalogue, save/check validation, §9
restrictions, `configuredLines`, web display.

## 2. Verified current state (HEAD c2fdedd)
| Fact | Source |
|---|---|
| 1:1 spec tables (`ProductSurfaceSpec`, `ProductOpeningSpec`): `productId @id`, cascade; kind enforced by triggers incl. a delete-guard pattern and `surface_spec_content_touch`. | `schema.prisma:563-584`; `20261027213000_surface_integrity_on_specs` |
| Migration house style: forward-only, `SET LOCAL lock_timeout = '10s'`, named CHECKs, `23514` immutability triggers, reviewed rollbacks in `prisma/rollbacks/`, migration-chain tests (S3/S6 fixtures). | `20261029110000_product_families`; `apps/api/test/run-migration-chain.cjs` |
| Public visibility is repeated inline (vendor `APPROVED` checks) across detail, home, reviews, product questions, store reviews, favourites, store page, map, product inquiry, share and category counts, besides `PUBLIC_WHERE`. | architect review F1 |
| Platform vendors exist only via the importer; deploy runs migrations only; bootstrap is manual and seeds no vendors; `plan_id` needs a bootstrap-seeded plan. | `apps/worker/src/catalog-import/apply.ts:289-321`; `apps/api/src/bootstrap/bootstrap.ts` |
| Admin product routes are moderation only; areas: MODERATOR and VENDOR_OPS have `catalog`; audit `record(entry, tx)`. | `admin-products.controller.ts:102-106`; `admin-access.ts`; `audit.service.ts` |
| `catalogFor` builds dims regardless of visibility; `changedCustomFurniture` ignores items without `config` (`customFurniture.ts:211`); `summarizeCost` would price a template product at 0 under its vendor (`cost.ts:73-118`), reaching `withInquiryFlags`, inquiry snapshots and the web CostSheet. | `designs.service.ts:443-535`; scene-engine |
| `resolveConfig(revision, config, productId)`; `ConfigRevisionPayload` includes `finishes`. | `scene-engine/src/config.ts:23-29`, `:67` |

## 3. Data model (migrations `…_cv3_config_templates`, `…_cv3_kitchen_module_leaf`)
```prisma
model PlatformVendor  { vendorId String @id /* FK vendor_profiles RESTRICT */, purpose PlatformVendorPurpose /* CONFIG_LINE */, createdAt }
model ConfigLine      { id, slug @unique, ownerVendorId /* FK RESTRICT */, ownerKind (PLATFORM|VENDOR), name,
                        kind (KITCHEN|STORAGE), status (DRAFT|ACTIVE|HIDDEN), carcassDefaults Json, options Json,
                        contentVersion Int @default(1), createdAt, updatedAt }
model ProductConfigTemplate    { productId @id /* FK products CASCADE */, lineId /* FK RESTRICT */,
                                 moduleType ConfigModuleType, currentRev Int, createdAt, updatedAt }
model ProductConfigTemplateRev { productId /* FK products CASCADE */, rev Int, payloadVersion Int, payload Json,
                                 createdById, createdAt   @@id([productId, rev]) }
```
- Native FK `(product_config_templates.product_id, current_rev) → product_config_template_revs(product_id, rev)`;
  revisions reference `products` directly (no cycle, no deferral).
- **Triggers:** `require_object_product_parent` on templates; revisions refuse UPDATE always and DELETE unless the
  parent product row is being deleted (the existing delete-guard pattern, so product cascades and e2e cleanup work);
  `current_rev` only moves forward; `line_id`, `module_type` immutable; deferred consistency: a template product has
  `price = 0`, `vendor_id = line.owner_vendor_id`, category `mutfak-modulu`; a PLATFORM line's owner exists in
  `platform_vendors`. Moving `current_rev` (including the template insert) bumps `products.content_version` once; a revision insert alone
does not, because it is invisible until the pointer names it (rev 2.1); every admin
  write then sets `moderated_version = content_version` in the same transaction (§4).
- **Payload** has no `productId`/`rev` (they are the key); `payloadVersion = 1`.
- **Rollback script** (`prisma/rollbacks/`): first sets the template products to INACTIVE and keeps the platform
  vendor SUSPENDED, refuses if any design references a template product unless `--force-orphan` is given, then drops
  triggers, tables and enums. Migration-chain fixtures S3/S6 extended.

### 3.1 Revision payload (`ConfigRevisionPayloadSchema` in scene-schema; engine type derived)
`{params: {width, height, depth: {min, max, step?, standard?}}, options: {key: {values, default?} | {min, max,
step?, default?}}, finishKinds: ('frontFinish'|'handle'|'carcass'|'worktop')[], slots?: [{key, kind:
SlotKind, acceptsCategoryIds: string[]}], layout?: unknown}`. `SlotKind` = OVEN_TALL | OVEN_UNDER | DISHWASHER |
FRIDGE_INT | MICRO | SINK | HOB. Validation on insert: `min ≤ max`; `standard` inside the range and on step; the
product's w/d/h resolve as the default configuration; slot keys unique (`OptionId`); `acceptsCategoryIds` name
existing leaf categories; payload ≤ 32 kB.
**Finishes are not in the revision:** the allowed ids come from the line option catalogue at read time, filtered by
`finishKinds` (one source of truth; adding a finish never makes templates stale).

### 3.2 Line option catalogue
`options: {frontFinish|handle|carcass|worktop: [{id, labelTr, labelEn, colourHex?, materialKey?, tier?, hidden?}]}`,
≤ 64 entries per kind, ≤ 32 kB. Add, hide or relabel only (rev 2.1: `labelTr`/`labelEn` stay editable;
`colourHex`, `materialKey` and `tier` are immutable); never remove or re-key (validated against the stored catalogue).
New or changed configs may use only non-hidden options; unchanged items keep hidden ones (C1).

### 3.3 Platform owner (fail-closed)
- Created **lazily and idempotently** by the first `POST /admin/config-lines` (unique on `platform_vendors.purpose`;
  concurrent creation → one row, the other retries the read). A `VENDOR_USER` with an unusable password and
  `platform-lines@renoda.invalid`; `VendorProfile` slug `renoda-standart-seri`, name "Renoda Standart Seri",
  **status `SUSPENDED`**, `contactPrefs {"inquiry": false}`, plan = the default vendor plan (refuse with a clear
  error if bootstrap plans are missing); plus the `PlatformVendor(CONFIG_LINE)` row.
- `SUSPENDED` makes every existing `APPROVED` check hide the vendor and its products in current and older code
  (detail, search, home, reviews, questions, store page and reviews, favourites, map, inquiry, share, category
  counts). It is let back in at exactly these places, keyed on the binding row: `catalogFor` visibility, the editor
  batch `available` flag, the public share item filter, and the config-line/revision reads (§5).
- Hardening: sign-in and password reset refuse that user; admin `request-changes`/`take-down` on its products is
  refused (authoring goes through §4); admin vendor lists label it "platform" and hide suspend/reinstate actions.
- Favourites: adding a platform product is refused in 01b as not found (`404 NOT_FOUND`, the existing `APPROVED`
  predicate; no distinct code, so no existence oracle); an existing favourite is not listed. 05a chooses the code when
  it opens favourites behind the flag (rev 2.1, review S8).
- Vendor block (rev 2.2, 01b-2 review S6): the batch and the public share keep `vendor {id, slug, companyName}` for
  platform products. The id and slug are fixed reserved values, and every surface keyed on them refuses or 404s. The
  web never links them: cost groups and lines exclude template products (a web test pins it). 03/05a add an explicit
  marker (e.g. `vendor.platform: true`) when a product panel or palette first shows template products.

### 3.4 Category leaf
`mutfak-modulu` under `mutfak`, guarded additive migration, created **HIDDEN** (shown from 05a). Placement rule:
`allowedAnchors []` (product `anchorType` decides), `carriesItems true`, `acceptsRecessed true` (still gated by
`RECESS_ENABLED`). Exclusive to template products: vendor create/edit, CSV import and the catalogue importer refuse
the leaf. Rev 2.1: the leaf and its rule exist only through the migration; `catalog-v2-tree.json` (frozen, regenerates
an old migration) and the sha-pinned `category-roles.json` / `canonical-leaves.json` (seed import pins) are not
changed, and a test keeps the slug out of them and `seed/catalog.json`. The slug is in `RECESS_WALL_NON_HOSTS` and
`DEFAULT_WALL_MOUNT` (1.45 m bottom, like `mutfak-dolabi`). 05a adds the role/rail entry when the leaf becomes visible.

## 4. Admin API (01b-1)
`@Roles(ADMIN) @AdminAreas('catalog')` — **decision:** MODERATOR and VENDOR_OPS may author the platform line;
authored content is published as moderated at write time (staff-authored). Every write audited in its transaction
(`config.line.create|update` with before/after option catalogue, `config.template.create`,
`config.revision.create`).
| Route | Effect |
|---|---|
| `GET /admin/config-lines[/:id]` | lines, templates, current revisions |
| `POST /admin/config-lines` | ensures the platform owner (§3.3), creates a PLATFORM line (DRAFT) |
| `PATCH /admin/config-lines/:id` | name, status, carcass defaults, options (add/hide); compare-and-set on `contentVersion` → 409 |
| `POST /admin/config-lines/:id/templates` | one transaction: `Product` (platform vendor, `mutfak-modulu`, name, slug, `anchorType` from `moduleType`, w/d/h = default config, price 0, ACTIVE) + template + revision 1; `moderated_version` set |
| `POST /admin/config-templates/:productId/revisions` | body `{baseRev, payload}`; appends `baseRev + 1` and moves `current_rev`; a lost race (P2002 or `baseRev` ≠ current) → 409 |
| `GET /admin/config-templates/:productId/revisions` | history |
Regenerate OpenAPI and the client with the repo scripts.

## 5. Reads (01b-2)
- `GET /config-templates/revisions?pairs=productId:rev,…` — **flag-independent**, authenticated, ≤ 100 pairs with
  `rev` ≤ 999 999 999; returns the found pairs, never those of a DRAFT line. `Cache-Control: private,
  max-age=31536000, immutable` only when at least one pair was asked and all were found, otherwise `private,
  no-store` (rev 2.2). `pairs` is optional (missing or empty → `[]`); a repeated or non-string `pairs` is 400
  `PAIRS_INVALID` (rev 2.2; the same for `/products/batch` `ids`, 400 `IDS_INVALID`). Used by the editor.
- `GET /config-lines/:id/options` — flag-independent option catalogue (incl. hidden, flagged) for rendering stored
  designs; 404 for a DRAFT or unknown line.
- `GET /products/batch` adds only the small mutable `configTemplate {lineId, lineStatus, moduleType, currentRev}` and
  `categoryId`; `available` is true for platform products of ACTIVE lines. Rev 2.2 (review S5): a template of a
  DRAFT line has `configTemplate: null` (its line id and revision are not served).
- `GET /config-lines/:slug` (palette) — flag on only, ACTIVE lines, non-hidden options, templates with current
  revisions (used from 05a).
- Public share responses include what the read-only shared scene needs (rev 2.2, review S4): only the revisions the
  shown items pin, and per line its non-hidden options plus the hidden ones the shown configs use; plus
  `features {customFurniture}` (review C2), so the share lists configured modules only while the flag is on.

## 6. Engine and save/check (01b-2, except §6.2 in 01b-1)
### 6.1 Engine template catalogue
`TemplateCatalog = Map<productId, {lineId, lineStatus, moduleType, currentRev, available, revisions: Map<rev,
payload>, lineOptions}>` is a new input to `validateScene`, `summarizeCost` and `customFurnitureBaselineOf` (web and API
pass the same structure, both built by the engine's `templateCatalogOf`; the web builds it from §5 reads).
`resolveConfig` gets the allowed finishes from `lineOptions` filtered by `finishKinds` and by hidden-ness
(new/changed vs unchanged).
Rev 2.2:
- `available` (01b-2 deviation 1) is the product's placeability by the §3.3 rule (`placeable`, the batch `available`).
  A template whose line is not ACTIVE is never placeable, whoever owns the line (review S7).
- `customFurnitureBaselineOf(stored, templates: TemplateCatalog | null)`: the catalogue argument is required.
  Structural callers pass `null` on purpose and the template rules are then not run. The editor always runs them,
  with an empty catalogue when a design has none (review C3).
- DRAFT lines contribute no revisions and no options (review C6). The server leaves DRAFT templates out of its
  catalogue, as the batch does (S5).
- The editor tolerates failed revisions or options reads. The catalogue then lacks them, kept modules only warn,
  new ones block, and the server re-checks every save (review C4).
- **05a (review C8):** the editor catalogue is built at load; `addProducts` must refresh it for template products
  added in-session (palette), otherwise the editor flags them `CONFIG_TEMPLATE_UNKNOWN` while the server accepts them.

### 6.2 `CONFIG_REQUIRED` (01b-1)
A template product placed without `config` → 422 `CONFIG_REQUIRED` for new/changed items; `changedCustomFurniture`
treats template products as CV3 content (flag rule applies); such items never enter `lines`/`vendors`.

### 6.3 Order in save and check
safeParse → capability guard → flag rule → item cap → **one** `catalogFor` load (products + templates + pinned
revisions + line options) → `CONFIG_*` checks for new/changed configured items → quota → `validateScene` → write.
`CONFIG_*` 422s: `CONFIG_TEMPLATE_UNKNOWN`; `CONFIG_LINE_UNAVAILABLE` (line DRAFT/HIDDEN); `CONFIG_REVISION_STALE
{currentRev}`; `CONFIG_INVALID {itemId, reasons}` (incl. hidden options). Unchanged items on retired revisions,
hidden options or now-hidden lines → WARNING `CONFIG_REVISION_RETIRED` (C1).
**Visibility:** a template product that is INACTIVE or whose line is HIDDEN blocks new/changed placements
(`CONFIG_LINE_UNAVAILABLE`) and warns for unchanged ones (explicit, since `catalogFor` builds dims regardless).
Rev 2.2:
- **DRAFT lines (review S5):** a template of a DRAFT line is unknown to both sides, so `CONFIG_TEMPLATE_UNKNOWN`
  (and `RUN_MODULE_NOT_TEMPLATE` in a run). `CONFIG_LINE_UNAVAILABLE` covers HIDDEN lines and unplaceable products.
- **Unchanged = same CV3 identity** (01b-2 deviation 5): id, product, variant, config, run and slot. A copy of a stored
  broken item blocks, and a slot downgrade needs guest and host unchanged. Consequence: changing only `variantId` of a
  stored module on a retired revision turns its warning into a BLOCK (it must be reconfigured to the current revision).
- **422 details:** every code carries `itemIds`; STALE adds `itemId` and `currentRev`, INVALID adds `itemId` and
  `reasons [{field, reason}]`. They are built from the refused issue itself, never from another item sharing its id
  (C5/S9).
- **Revision query:** the server reads exactly the `(productId, rev)` pairs it uses (S3).
- **`config.templateRev` bound:** at most 999 999 999 in the schema, so an oversized value is 400 `SCENE_INVALID`,
  never a database error (S1).

### 6.4 §9 restrictions (`validateScene` BLOCKs with the unchanged downgrade)
`RUN_MODULE_NOT_TEMPLATE`; `SLOT_KEY_UNKNOWN` (key not in the host's pinned revision); `SLOT_GUEST_NOT_ACCEPTED`
(guest category id not in `acceptsCategoryIds`).

## 7. Cost `configuredLines` (01b-2)
Built only from the catalogue snapshot: `[{itemId, productId, name, lineId, moduleType, width, height, depth,
templateRev, runId?}]`, no price, no vendor. Totals, vendor subtotals, `withInquiryFlags` and inquiry snapshots are
unchanged and never carry `configuredLines` (test). `itemCount` keeps `items.length` (decision). The web cost panel
lists them as "Ölçüye özel (fiyat teklifle)" when the flag is on; its "no products placed" text shows only when
there are neither vendor groups nor configured lines (rev 2.2, review C1). The reserved `mutfak-modulu` leaf marks a
template product for the web cost even when the batch serves `configTemplate: null` (DRAFT line), so it is never
priced under the platform owner.

## 8. Files (expected)
Prisma schema, two migrations, rollback script, migration-chain fixtures; new `apps/api/src/config-lines/` (admin and
public controllers, service, DTOs, platform owner); auth (sign-in/reset refusal), favourites, admin products and
vendors (platform hardening), vendor products/CSV import and `apps/worker` importer (leaf exclusivity);
`catalog/products.service.ts`; `rooms/designs.service.ts`; `sharing`; `packages/scene-schema`
(`ConfigRevisionPayloadSchema`, line options schema, `SlotKind`); `packages/scene-engine` (`config.ts`, `cost.ts`,
`validation.ts`, `customFurniture.ts`, `recessPlacement.ts`); `catalog-manifest` data and seed JSON; `api-client`;
web editor data loading and cost panel.

## 9. Tests and acceptance
- Migration on the e2e DB; triggers (revision update refused; delete refused except via product cascade; cascade
  delete of a template product works; `current_rev` forward-only via FK + trigger; price/vendor/category/owner
  consistency; immutable line/moduleType); content-version touch and moderation queue unchanged after admin writes;
  migration-chain S3/S6.
- Platform owner: lazy creation once under concurrency; SUSPENDED hides it on a **matrix of every public surface**
  listed in §3.3 with a platform product present; the four allow-list places work; sign-in/reset refused;
  favourites refused; vendor product in `mutfak-modulu` refused (vendor API, CSV, importer).
- Admin API: authz (catalog areas only; others 403), payload and option-catalogue validation (no removal/re-key,
  size caps), audit before/after, `baseRev` race → one 409, line CAS → 409.
- Engine/save: `CONFIG_REQUIRED`; each `CONFIG_*` code; C1 warnings; §6.4 codes; web/API parity for the new codes
  and `configuredLines`; a stored kitchen saves with the flag off; inquiry snapshot never carries configured lines.
- `pnpm -r typecheck`, lint, touched unit suites, full API e2e on `keyif_cv3_e2e` / Redis DB 10 (01a used the same
  e2e DB and Redis DB; run suites sequentially, not alongside another run).

## 10. Open points
None blocking. 05a decides public palette/search/favourites visibility behind the flag.

## 11. Review routing
Implement 01b-1 → code and API/security reviews → fixes → 01b-2 → code, web and API/security reviews → fixes →
local commits.

## 12. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| F1 BLOCKING fail-open leak | §3.3 SUSPENDED owner + 4-place allow-list; hiding in 01b-1; favourites refused; Q8 note §1 |
| F2 BLOCKING template without config | §6.2 `CONFIG_REQUIRED` in 01b-1 |
| F3 owner never created live | §3.3 lazy creation in admin API; sign-in/reset/request-changes refused |
| F4 triggers, cascade, moderation, rollback | §3 native FKs, delete-guard, moderated at write, payloadVersion, owner check, rollback order, S3/S6 |
| F5 engine contract and order | §6.1 `TemplateCatalog`, §6.3 order, `CONFIG_LINE_UNAVAILABLE`, `currentRev` in STALE |
| F6 finish source of truth | §3.1 `finishKinds`, finishes from line catalogue |
| F7 revision delivery | §5 dedicated immutable revisions endpoint, options read, share includes revisions |
| F8 slot accepts by slug | §3.1 `kind` + category ids; §3.4 exclusive HIDDEN leaf, seed JSON updates |
| F9 admin details | §4 area decision, `baseRev`, CAS, caps, audit before/after; §6.3 visibility rule |
| F10 configuredLines | §7 snapshot-only, inquiry test, `itemCount` decision |
| F11 split and tests | §1 split, §9 tests |

## 13. Rev 2.1 — accepted 01b-1 deviations and review decisions (2026-10-30)
Reviews: [CV3-01b-1-code-review.md](CV3-01b-1-code-review.md) (C1–C10), [CV3-01b-1-api-security-review.md](CV3-01b-1-api-security-review.md) (S1–S8).
| Item | Decision as implemented |
|---|---|
| Relaxed placement CHECK (deviation 1, C4) | `category_placement_rules_default_allowed_check` is `default_anchor = ANY(allowed_anchors) OR cardinality(allowed_anchors) = 0` for the whole table; only the `mutfak-modulu` rule uses the empty list ("the product's anchor decides": a WALL module gets `['WALL']`, not mountable). The admin placement editor still requires default ∈ allowed; A10/A11 and the placement overview treat an empty list as "no mismatch". |
| Leaf outside the frozen/pinned JSONs (deviation 2) | §3.4 above. |
| Reserved leaf (C1/S1) | Migration `…_cv3_reserved_guards`: the leaf's slug, parent and HIDDEN status are fixed, it gets no children, cannot be deleted, no other row takes its slug, and its placement rule cannot change or go away (`23514 config_module_category_reserved`). Admin category create/update/delete and placement PUT/DELETE answer 409 `CATEGORY_RESERVED`. Opening the leaf (05a) is a migration. The leaf migration fails closed on a pre-existing leaf that is not HIDDEN or holds products (C3). |
| Content-version bump (deviation 6) | §3 above: one bump per pointer move. |
| Option catalogue edits (deviation 7, C5) | §3.2 above. |
| Payload rules (deviation 8) | Every option needs a default (the product size resolves as the default configuration); ≤ 4 slots (= `SLOT_GUESTS_PER_HOST`); ranges capped at the placed-config maxima 6 / 3.2 / 1.2 m; `standard` sizes inside the range and on step; slot `acceptsCategoryIds` must be existing, visible leaves and never the reserved leaf (C8); `layout` is refused until 02 defines it. The read schema of version 1 stays lenient and equals the write schema; stricter write rules live in the write-time checks (C10). |
| Default size (C6) | A revision may carry `width`/`height`/`depth`; when they differ, the product's size moves in the same transaction (content version bumps, moderated at write, audit before/after). |
| No-op line PATCH (C10) | Values equal to the stored ones change nothing: no version bump, no audit row. |
| Rollback keeps the leaf (deviation 10) | The reviewed rollback covers the templates migration only; the HIDDEN leaf, its rule and the reserved guards stay. |
| Reserved platform identity (S2) | `*.invalid` addresses are refused at sign-up, vendor sign-up and both invite flows (`EMAIL_RESERVED`); registrations never get a reserved store slug (`renoda-standart-seri`, `renoda-acik-katalog`, `renoda-studyo`); the DB reserves the platform owner's address and slug for its fixed ids. |
| Token paths (S3) | The platform refusal lives in the single token-minting function, so every present and future sign-in path inherits it; reset and forgot-password keep their own refusal. |
| Admin users (S6) | warn/suspend/unsuspend on the platform account answer 409 `PLATFORM_ACCOUNT_LOCKED`. |
| Copy invites (S7) | With the flag off, a copy of a design that holds a template product is refused (`FEATURE_DISABLED`). |
| Favourites (S8) | §3.3 above. |
| Request bodies | A JSON body nested deeper than 64 levels is 400 `PAYLOAD_TOO_DEEP` on every route (`configureBodyParsers`). |

## 14. Rev 2.2 — accepted 01b-2 deviations and review decisions (2026-10-30)
Reviews: [CV3-01b-2-code-review.md](CV3-01b-2-code-review.md) (C1–C8), [CV3-01b-2-api-security-review.md](CV3-01b-2-api-security-review.md) (S1–S9), both APPROVE WITH CHANGES.
| Item | Decision as implemented |
|---|---|
| Deviation 1 (`available` on the catalogue entry) | Accepted; in the §6.1 type. |
| Deviation 2 (DRAFT never served) | Accepted; extended by S5 (batch `configTemplate: null`) and C6. |
| Deviation 3 (immutable only when complete) | Accepted; empty questions `no-store` too (S8). |
| Deviation 5 (unchanged = same CV3 identity) | Accepted; variant-only consequence recorded in §6.3. |
| Deviation 6 (rules skipped without a catalogue) | Accepted with C3: required `TemplateCatalog \| null`; the editor always runs the rules; `cancelDrag` validates through the editor entry. |
| Deviation 8 (`itemCount`) | Accepted: the design column stays `items.length`; `CostSummary.itemCount` stays the priced-line count. |
| S1 (MAJOR) | `templateRev ≤ 999 999 999` in the schema; `templateRevisionPairs` drops anything outside 1..999 999 999. |
| S2 | Repeated or non-string `pairs` → 400 `PAIRS_INVALID`; `/products/batch` `ids` → 400 `IDS_INVALID`. |
| S3 | Exact-pair revision query in `catalogFor`. |
| S4 | Share: pinned revisions only; non-hidden options plus the hidden ones its configs use. |
| S5 | Batch `configTemplate: null` for a DRAFT line; DRAFT templates are `CONFIG_TEMPLATE_UNKNOWN` on both sides. |
| S6 | Vendor block kept (§3.3); web test: no store or product link for a platform product. |
| S7 | `placeable` refuses a template whose line is not ACTIVE before the vendor check. |
| S8 | `pairs` optional in OpenAPI; empty → `[]` with `no-store`. |
| C1 | Cost panel empty text only without vendor groups and configured lines. |
| C2 | `PublicShareResponse.features`; the share page passes it to the store. |
| C4 | Revisions/options reads settled individually; the design always opens. |
| C5/S9 | 422 details from the refused issue (`configReasonsOf`). |
| C7 | The web asks no DRAFT pairs. |
| C8 | 05a note in §6.1 (refresh the catalogue in `addProducts`). |
