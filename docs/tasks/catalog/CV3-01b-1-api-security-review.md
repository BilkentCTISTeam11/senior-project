# CV3-01b-1 — independent API and security review

Reviewer: Application Security Engineer sub-agent (independent), 2026-10-30. Scope: the API/security side of
`git diff acffacf..2c62225` on `feature/cv3-01a`, against [CV3-01b-config-tables.md](CV3-01b-config-tables.md) rev 2:
§3.3 fail-closed platform owner, §3.4 leaf exclusivity, §4 admin API, §6.2 `CONFIG_REQUIRED`. I read the code, ran the
suites on the local cv3 e2e DB, and ran throw-away probes from the session scratchpad. The probes are not committed.
Every probe cleaned up after itself. I checked the e2e DB afterwards: no platform rows, no config lines, and the leaf
slug was restored.

## Verdict: APPROVE WITH CHANGES

The fail-closed design holds. On every public surface I traced, the SUSPENDED owner hides the platform product. Every
existing token-issuing path refuses the platform account. Template products never reach cost lines, vendor
subtotals, inquiry flags or inquiry snapshots. The admin API has correct authz, compare-and-set (CAS), a `baseRev`
race, and audit inside the same transaction.

There are two MAJOR findings. Both are cheap to fix, and both should be fixed before 01b-2 builds on this code:

- (1) The leaf exclusivity is keyed on a slug. A staff role **outside** the catalogue area can rename that slug.
- (2) The lazy platform owner's fixed slug and e-mail can be claimed by anyone through public registration before
  the owner exists.

Nothing blocks.

## Findings

### 1. MAJOR — a CONTENT_EDITOR can defeat leaf exclusivity by renaming `mutfak-modulu`, and a vendor can then file products into the reserved leaf
Every exclusivity check keys on the mutable slug:
- the DB trigger (`migrations/20261030120000_cv3_config_templates/migration.sql:199,208`)
- the vendor API (`catalog/vendor-products.controller.ts:534`)
- CSV import (`vendor/vendor-imports.service.ts:331`)
- the worker (`catalog-import/reserved-categories.ts:9`)
- `createTemplate` (`config-lines/config-lines.service.ts:213`)

The category API runs under `@AdminAreas('content')` (`admin/admin-categories.controller.ts:121`), which
CONTENT_EDITOR holds (`admin-access.ts:18`). That is exactly the role the §4 decision and the e2e deny config-line
authoring. So the "catalogue area only" boundary can be bypassed for this invariant. The probe P3 ran against the real
app with an approved vendor:
`PATCH /admin/categories/{leaf} {slug:"mutfak-modulu-x"}` → **200**; then `POST /vendor/products {categoryId: leaf}` →
**201** (an ordinary vendor product sits in the reserved leaf; the DB trigger no longer recognises it);
`POST /admin/categories {parentId: leaf}` → **201** (the leaf stops being a leaf).
The code review's finding 1 reports the same root cause from the DB side. This finding adds the privilege-boundary
angle and the API-level reproduction.
**Fix:**
- (a) Add a forward migration with a `categories` guard trigger. `BEFORE UPDATE OF slug, parent_id OR DELETE` refuses
  when `OLD.slug = 'mutfak-modulu'`. It also refuses `NEW.slug = 'mutfak-modulu'` on any other row, and refuses an
  INSERT or `parent_id` update whose parent is the leaf. Raise `23514`, constraint `config_module_category_reserved`.
- (b) In `admin-categories.controller.ts` (`create` :168, `update` :191, delete) and in the placement rule PUT/DELETE,
  return 409 `CATEGORY_RESERVED` for the leaf.
- (c) Add S3 cases and e2e cases, including CONTENT_EDITOR → 409.

### 2. MAJOR — the platform owner's fixed slug and e-mail can be squatted through public registration, which blocks authoring permanently (and allows impersonation of the platform brand)
`ensurePlatformLineOwner` (`config-lines/platform-owner.ts:75-83`) refuses with `PLATFORM_OWNER_CONFLICT` when
`renoda-standart-seri` or `platform-lines@renoda.invalid` already belongs to someone else. Both can be claimed by
anyone before the first `POST /admin/config-lines`:
- `registerVendor` derives the slug from the company name (`auth/auth.service.ts:115,580`).
- `IsEmail` accepts the `.invalid` TLD.

The probe P6 confirmed both:
- registering a vendor named "Renoda Standart Seri" gives slug `renoda-standart-seri`, and the first config line then
  fails with **409 PLATFORM_OWNER_CONFLICT**;
- registering a user with `platform-lines@renoda.invalid` gives the same **409**.

This fails closed, so nothing leaks. But on the live site a stranger can block CV3 authoring until someone cleans up
by hand. A store called "Renoda Standart Seri" is also an impersonation vector for the moderators who approve vendors.
**Fix:**
- Reserve both values at every entry point. Refuse `*.invalid` addresses (RFC 2606) in register, register-vendor,
  vendor-invite and admin-invite, and in any e-mail change.
- Add a `RESERVED_VENDOR_SLUGS` set (`renoda-standart-seri`, and ideally any `renoda-*` / `keyif-*`).
  `uniqueVendorSlug` should skip those as a base. Admin/vendor slug edits, if any, should refuse them.
- Optionally add a DB backstop: a CHECK or trigger so that only the fixed id may hold that slug or e-mail.
- Add e2e cases for both squats.

### 3. MINOR — the refresh-token refusal is correct but untested; centralise the platform check
`auth.service.ts:362`: `refresh()` revokes the presented token and then returns `REFRESH_INVALID` for a platform
account. The probe P1 minted a real pair with `issueTokens(principal(platformUser))` and called `POST /auth/refresh`.
It got **401 REFRESH_INVALID**, and **401** again with the user row set ACTIVE. So the binding is what refuses it,
not the user status. A freshly minted access token also gets **403 ACCOUNT_SUSPENDED** on `/vendor/me` (probe P2).
**Fix:**
- Add that e2e. The suite can obtain the pair the same way, through `t.app.get(AuthService)`.
- Move the `isPlatformAccount` refusal into `issueTokens()`, or into `principal()`. Then every present and future
  token path (invite accept, change-password, a later OAuth/magic link) inherits it, instead of three hand-placed
  checks.

### 4. MINOR — one public-matrix assertion passes vacuously
`test/config-lines.e2e.ts:270-271`: `{ pageSize: 100, sort: 'newest' }` returns **400**, because `ProductQueryDto`
caps `pageSize` at 60 (`dto/product-query.dto.ts:142`). The `not.toContain(templateId)` check then runs against an
error body.
**Fix:** use `pageSize: 60`, and add `.expect(200)` to every query in that loop, so a 4xx can never pass as "hidden".

### 5. MINOR — OpenAPI has no success responses for the new routes
`packages/api-client/openapi.json`:
- POST/PATCH `/admin/config-lines…` and POST `/admin/config-templates/{id}/revisions` list only 409/422.
- The GETs have an empty 200 with no schema.

The generated client therefore has no typed `data`, so the 01b-2/admin UI will need casts.
**Fix:**
- Add response DTOs with `@ApiCreatedResponse` / `@ApiOkResponse` on every route. Document the 404s.
- Regenerate with the repo scripts. I did not run `api-client check`, because it rewrites tracked files.

### 6. MINOR — the platform user can still be warned, suspended or unsuspended through the admin users API
`admin/admin-users.controller.ts:233,245,272` act on the platform account like on any user. This is harmless today:
every token path refuses it on the binding, and the vendor stays SUSPENDED in the DB. It is inconsistent with the
vendor-side lock, though.
**Fix:** refuse with a 409 `PLATFORM_ACCOUNT_LOCKED` when `isPlatformAccount` is true, and hide the actions in the
admin user UI.

### 7. MINOR (01b-2) — the copy-invite flag guard ignores plain template items
`sharing/sharing.service.ts:230` decides "custom furniture" from `requiredSceneCapabilities(scene)` only. §6.2 says
that template products are CV3 content even without CV3 fields. Today the save path refuses plain template items, so
only a hand-written scene can hold one. The risk is therefore low.
**Fix:** when 01b-2 builds the `TemplateCatalog`, apply the same template-product set in the copy guard as well.

### 8. MINOR (spec) — favourites return 404 instead of `FAVOURITE_UNAVAILABLE`; accept 404
`catalog/favorites.service.ts:29` refuses through the existing `APPROVED` predicate with `404 NOT_FOUND`, the same
answer as any unpublished or unknown product. A distinct `FAVOURITE_UNAVAILABLE` would be an existence oracle for
template product ids. Those ids are public anyway through `products/batch`, but the oracle is still unnecessary. It
would also need a new code path, which 05a would then have to unwind.
**Decision:** accept 404. Amend §3.3 ("refused as not found until 05a"), and let 05a choose the code when it opens
favourites behind the flag. `GET /favorites` also hides an existing favourite (the e2e covers this).

### Pre-existing, outside this branch (for a ClickUp task, not a fix here)
- **A deeply nested JSON body returns 500 on any route.** Probes P4 and P7 used about 4,000 levels, well under the
  100 kB limit. They got 500 `INTERNAL_ERROR` on `POST /admin/config-templates/…/revisions` (`layout`), on
  `PATCH /admin/config-lines/…` (`carcassDefaults.x`), and also on `PATCH /users/me` with an unknown property. So the
  stack overflow happens in the global pipe or serialisation, not in this diff. The diff only adds free-form JSON
  (`layout: z.unknown()`, `configTemplates.ts:113`).
  **Fix:** add a nesting-depth limit (for example 64) in `configureBodyParsers` that answers 400. Separately, give
  `layout` a schema, or refuse it, until 02 defines it.

## Verified (no finding)
- **Authz.** Both controllers carry `@Roles(ADMIN) @AdminAreas('catalog')`. The e2e confirms: 401 unauthenticated;
  403 end user; 403 CONTENT_EDITOR; ANALYST read-only (GET 200, POST 403); MODERATOR and VENDOR_OPS write. All ids go
  through `ParseUUIDPipe`.
- **DTO validation.** The global pipe has whitelist and forbidNonWhitelisted. `@raw()` keeps free JSON intact, and
  zod (`.strict()`) validates it. Caps: options ≤ 64 per kind and ≤ 32 kB; payload ≤ 32 kB (`jsonByteLength`);
  DB CHECK backstops of 128 kB; ranges within `CONFIG_DIMENSION_MAX`. Option keys refuse `__proto__`, `constructor`
  and `prototype` on the raw input. Ids, colours and material keys are regex-bounded. At most 20 issues are echoed.
  `contentVersion` and `baseRev` have no upper bound, but any mismatch returns 409 before a write.
- **CAS.** `updateLine` checks in the transaction and then runs
  `updateMany({where:{id, contentVersion}})` → `count !== 1` → 409. The e2e race gives `[200, 409]`.
- **`baseRev` race.** The pre-check gives 409 with `currentRev`. In the transaction, the `(product_id, rev)` key gives
  P2002 → 409, plus a guarded pointer move. The e2e race gives `[201, 409]`. Stale → 409
  `{currentRev: 2}`.
- **Audit.** Each write records in its own transaction (`config.platform_owner.create`, `config.line.create` with
  `after`, `config.line.update` with before/after of the changed fields only, `config.template.create`,
  `config.revision.create`). `markModerated` runs in the same transaction after the content-touch trigger, so the
  moderation queue stays empty (e2e).
- **Platform owner.** It uses fixed uuid5 ids and a transaction-scoped advisory lock with a re-read. The e2e shows
  one row and one audit entry under concurrency. The password is argon2 of 32 random bytes and is never returned or
  logged. User and vendor are both SUSPENDED, with `contactPrefs {"inquiry": false}`. A missing default plan gives a
  clear 409 `PLATFORM_OWNER_PLAN_MISSING`. The DB keeps the vendor SUSPENDED whatever writes the status (deferred
  `platform_vendor_suspended`, e2e).
- **Hardening.**
  - Login: refused after the password check, with the same `INVALID_CREDENTIALS` answer, so nothing is revealed.
  - Forgot-password: silent and creates no token (e2e).
  - Reset: refused even with a valid token, and the token stays unused (e2e).
  - Refresh: refused (probe P1).
  - Invite flows cannot take over the account (rejoin needs the account's password; admin invites refuse existing
    e-mails).
  - Admin vendor approve, reinstate, suspend, reject and reopen all return 409 `PLATFORM_VENDOR_LOCKED`.
  - Appeal accept excludes the platform vendor (`platform: {is: null}`).
  - Product `request-changes` and `take-down` return 409 `PLATFORM_PRODUCT_LOCKED`.
- **Public-surface matrix.** A grep of every `@Public()` controller and every product/vendor query outside admin and
  vendor-scoped code found that each surface inherits the vendor `APPROVED` check:
  - search: `PUBLIC_WHERE`
  - detail: `products.service.ts:382`
  - family: `publicWhere`
  - credits: `PUBLIC_WHERE`
  - category counts: `categoryGroupCounts` → `PUBLIC_WHERE`
  - home: `PUBLIC_PRODUCT`, `cardsByIds`, featured vendors `APPROVED`
  - store page and map: `vendors-public.controller.ts`
  - product and store reviews and questions: `livePublicProduct`, `approvedVendor`
  - favourites: add check and `cardsByIds`
  - inquiry: `messaging.service.ts:73,84`
  - share: `sharing.service.ts:117`

  The only place that returns the product is the id-keyed `GET /products/batch`, with `available:false`. That is the
  existing behaviour for any unpublished product, and 01b-2 is meant to allow-list it there. Public product reviews
  do not check the vendor, but they cannot exist for a product that refuses reviews. The e2e matrix passes.
- **`CONFIG_REQUIRED`.**
  - With the flag on, a new plain template item gives 422 `CONFIG_REQUIRED {itemIds:["tpl"]}` (probe P5).
  - With the flag off, it gives `FEATURE_DISABLED`, and an unchanged stored item still autosaves (e2e).
  - `summarizeCost` puts template items without config into `unpriced` (`cost.ts:80`). Configured items `continue`.
    Neither enters `lines`, `vendors` or totals, so `withInquiryFlags` (vendor ids from `cost.vendors`) and the
    inquiry snapshot (`messaging.service.ts:366-386`, filtered `cost.vendors` and `cost.lines`) never see the
    platform owner. The e2e confirms `lines: [], vendors: [], unpriced: ['tpl']` for both the owner and the public
    share.
- **Leaf exclusivity, other than the slug.**
  - Vendor create and update return `CATEGORY_RESERVED`.
  - CSV import excludes the leaf by slug and by name (`E_CATEGORY_UNKNOWN`).
  - Worker `apply` and `attach` call `assertImportableCategory` before the lookup.
  - The deferred trigger refuses a direct write (e2e).
  - Vendor bundles are scoped to the vendor's own products, so they cannot pull in a template product.

## Test evidence (local only: DB `keyif_cv3_e2e`, Redis DB 10, `RATE_LIMIT_ENABLED=false`, run one after another)
- E2E `test/config-lines.e2e.ts`: `Test Files 1 passed (1) · Tests 14 passed (14)`.
- Other E2E suites:

  | Suite | Result |
  |---|---|
  | `custom-furniture-guard` | 13/13 |
  | `auth` | 13/13 |
  | `password` | 6/6 |
  | `admin-vendors` | 9/9 |
  | `admin-users` | 9/9 |
  | `messaging` | 8/8 |
  | `sharing` | 14/14 |
  | `catalog` | 8/8 |
  | `catalog-placement` | 4/4 |
  | `recess-metadata` | 36/36 |
  | `reviews-customer` | 5/5 |
  | `admin-moderation` | 9/10 |

  The one `admin-moderation` failure is the A20 test ("delivers a team-made GLB…"), which timed out at 30 s. It waits
  for the worker to process a GLB (`test/admin-moderation.e2e.ts:284`, "is it running?"), and no worker was running.
  The test does not touch the changed code.
- Unit tests:

  | Package | Tests | Result |
  |---|---|---|
  | `apps/api` | `designs-capabilities`, `designs-placement`, `recess-gate` | 57/57 |
  | `scene-engine` | `customFurniture`, `config` | 28/28 |
  | `scene-schema` | `configTemplates` | 14/14 |
  | `worker` | `reserved-categories` | 1/1 |
- Probes (scratchpad vitest files that boot the real `AppModule` on the e2e DB):

  | Probe | What it did | Result |
  |---|---|---|
  | P1 | refresh with a platform account's token | 401 `REFRESH_INVALID`, twice |
  | P2 | a minted access token on `/vendor/me` | 403 `ACCOUNT_SUSPENDED` |
  | P3 | rename the leaf slug, then a vendor product into the leaf, then a child category under it | 200, then 201, then 201 |
  | P4 | deep `layout` | 500 |
  | P5 | a plain template item with the flag on | 422 `CONFIG_REQUIRED` |
  | P6 | slug squat and e-mail squat | 409 `PLATFORM_OWNER_CONFLICT` each time |
  | P7 | deep body on the config-lines PATCH and on `/users/me` | 500 on both |
- Not run: the full API e2e suite, `pnpm -r typecheck` and lint, migration-chain S3/S6, and the OpenAPI drift check
  (it rewrites tracked files).
