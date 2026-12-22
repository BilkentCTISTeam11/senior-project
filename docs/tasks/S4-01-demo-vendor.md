# S4-01 — Panel demo vendor (partner.renoda.app)

ClickUp: z8tj1j71zt. Handoff: `~/projects/handoffs/04-satici-demo/HANDOFF.md` (2026-12-08). Branch
`feature/s4-vendor-host`, based on local `origin/main` `0f1eebb4d` (a fresh `git fetch` was not possible: no SSH key on
this host).

## Goal

A Renoda-owned demo store for the landing shots V3 (product form) and V5 (inbox with a design attached):

- signs in on the partner surface only, also under `NODE_ENV=production`;
- is invisible in every public listing (catalogue, search, discover, map, sitemap, SEO pages, AI tools, editor
  availability), exactly like the seed demo vendors;
- holds 18 products with clean licences (owner decision 2026-12-08: the repo's Kenney CC0 models and our generated CC0
  models; no ABO / Açık Katalog item);
- has 3 sample inquiry threads from invented customers, each with a design attached, clearly marked "Örnek";
- shows no plan name and no price in the panel;
- is created by a reviewed, idempotent script, run in this window only against `keyif_s4`.

Out of scope: running the script against staging or live (needs the owner's go, a backup and a later spec), the partner
host cut-over (z8tj1j60fj), the pre-existing gaps listed at the end.

## 1. Rule: "panel demo vendor" (API)

`apps/api/src/common/demo-vendors.ts` today has one class, the seed demo vendors, which in production are both hidden
and refused a token. Add a second class, additive, without changing the first:

```ts
/** S4-01: Renoda's own demo store for the landing shots. Hidden like a seed demo vendor, but may sign in on `partner`. */
export const PANEL_DEMO_VENDOR_SLUGS: readonly string[] = Object.freeze(['renoda-ornek-magaza']);
/** The invented customers of its sample inquiries. Never get a token in production (like the seed demo e-mails). */
export const PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX = '@ornek.renoda.invalid';
export const isPanelDemoVendorSlug = (slug: string) => PANEL_DEMO_VENDOR_SLUGS.includes(slug);
```

Constants in code (not env), because `PUBLIC_WHERE` / `PUBLIC_*_INPUT` are evaluated at module load and a code
constant keeps every reader identical. The store slug is immutable in the product (no vendor or admin path updates
`VendorProfile.slug`; verified by grep, re-check during implementation); a unit test pins that no update DTO accepts
`slug`.

### 1a. Hiding

- `notDemoVendorInput` / `notDemoVendorSql`: the slug list they exclude becomes
  `[...DEMO_VENDOR_SLUGS, ...PANEL_DEMO_VENDOR_SLUGS]` (still empty outside production).
- `products.service.ts:431` (`editorBatch` `available`): use a helper `isHiddenDemoVendorSlug(slug)` = seed or panel
  demo slug. No other change to that line.
- `demo-vendors.e2e.ts`: add a fourth vendor using the panel slug; with `blockDemo=true` it is excluded, with `false`
  included.

### 1b. Sign-in (tokens) — partner only

`mayUseDemoGatedAccount` gains an optional `strictSurface: Surface | null` input and returns, when `blocked`:

| account | result |
| --- | --- |
| e-mail ends in `@vendor.keyif.local` or `PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX` | false |
| vendor slug or owner e-mail of a seed demo vendor | false |
| vendor slug is a panel demo slug | `strictSurface === 'partner'` |
| anything else | true |

`all`, `null` (missing/unknown header), `consumer`, `app`, `admin` all refuse the panel demo vendor in production.
Only Caddy produces `partner`, and only on `PARTNER_HOST` (`infra/Caddyfile.tunnel` `map`). Consequence, to tell the
owner: until `PARTNER_HOST` is set on live, the demo account cannot sign in there at all (fail closed).

Call sites:

- `auth.service.ts` `isBlockedDemoAccount(user, ctx)` passes `ctx.strictSurface` through. It already runs first in
  `issueTokens`, so it covers sign-in, refresh, invite accept, password change and MFA completion. For refresh, check
  that a refusal for the panel demo vendor happens before the refresh token is rotated/consumed (mirror the P3a
  ordering at `auth.service.ts:465`); if `issueTokens` runs after rotation, add the check to the refresh path before
  rotation as P3a does.
- `tenant.guard.ts:84`: pass the request's strict surface (`strictRequestSurface(req)`). A panel demo vendor token used
  from another host is refused by the panel (`VENDOR_NOT_APPROVED`), independent of `SURFACE_ENFORCEMENT`.
- Any other caller of `mayUseDemoGatedAccount` (grep) passes its surface or keeps today's behaviour for the seed class.

### 1c. Sample customers

Customer accounts end in `@ornek.renoda.invalid` (undeliverable by RFC 2606), role `END_USER`, `emailVerified`
true, a random password whose hash is stored but never printed. Production refuses them a token (table above). Their
designs are private and have no share links.

## 2. Plan name and price hidden (API + web)

The store uses plan `vendor_pro_monthly` (listing quota 200, so no quota notice in shot V3; looked up by code, the
script fails clearly if missing; S6 may rename plans later, the script then needs a one-line change).

- API: the vendor plan/entitlements answer (`/vendor/plan` → `PlanOverview`, and the `entitlements.plan` the vendor
  home and products pages read) gains `planHidden: boolean` = the vendor is a panel demo vendor (any environment, so dev
  screenshots match live).
- Web, minimal conditionals only (S6 is rewriting these screens):
  - `VendorHomePage.tsx:72-75` plan card: hidden when `planHidden` (same branch as `isApplicationPlan`).
  - `VendorProductsPage.tsx:240` quota notice: not shown when `planHidden`.
  - `VendorSettingsPage.tsx:58-63` plan link: hidden when `planHidden`.
  - `VendorPlanPage.tsx`: when `planHidden`, render the page's existing neutral/empty state (or redirect to
    `/vendor`), never the name or price.
  - `VendorListingAssistant.tsx` AI quota: shows counts only, no plan name; verify, change only if it names the plan.

## 3. The script

`apps/api/prisma/dev/seed-panel-demo-vendor.ts`, package script `seed:panel-demo` in `apps/api/package.json`.

Guards (before any write):

- Refuses `NODE_ENV=production` (this version is dev/test only).
- Required `--expect-database <name>`; connects, reads `current_database()` and refuses on mismatch. Prints the
  resolved database, host (password masked) and bucket first.
- Required `--expect-bucket <name>` equal to `S3_BUCKET`; refuses otherwise.
- `--dry-run`: reads everything, prints the planned upserts and uploads, writes nothing.

Data (all deterministic; fixed UUIDs as constants in the script where no natural key exists):

- Vendor owner: e-mail from `PANEL_DEMO_VENDOR_EMAIL` (default `ornek-magaza@renoda.invalid` in dev), password from
  `PANEL_DEMO_VENDOR_PASSWORD` or `seedPassword()` (existing helper, prints once like the seed). Upsert by e-mail;
  `VENDOR_USER`, `emailVerified`.
- `VendorProfile` upsert by slug `renoda-ornek-magaza`: `companyName` "Renoda Örnek Mağaza", `status APPROVED`, plan
  `vendor_pro_monthly`, `taxId` an obviously fake placeholder, contact e-mail = owner e-mail; one `StoreLocation`
  (Istanbul, found by vendorId + name) so the map path is exercised by the hiding test. `VendorMember` OWNER.
- 15 products, upsert by slug (prefix `ornek-`), `ACTIVE`, names/descriptions/prices of the demo store's own (not the
  seed vendors' copy), categories looked up by slug (fail if missing, never created). Models: Kenney CC0 seed files
  and the generated CC0 files listed in `seed/assets/LICENSES.md`. Product images: reuse `seed/assets/images` only after
  confirming their licence in the register (else no image; the panel shows the model thumbnail/placeholder). Upload
  with the same `uploadIfChanged` logic as `prisma/seed/catalog.ts` (export and reuse it, do not copy) to
  `products/<slug>/<file>`; `Asset3D` version 1 found by (productId, version) as in the seed.
- Licence record: a `PANEL_DEMO_PRODUCTS` table in the script carries source file, upstream, author and licence per
  product, and `seed/assets/LICENSES.md` gets a short section listing the demo products and their source files.
- 3 customers `ornek-musteri-{1,2,3}@ornek.renoda.invalid`, names "Örnek Müşteri – Ayşe K." etc.
- Per customer: a room (fixed id, simple rectangular room using the same room-document builder the seed or tests use)
  and a design (fixed id, name starting "Örnek –") whose scene places 3–5 of the demo store's products.
- Per customer: an `InquiryThread` (fixed id, `OPEN`, productId = one placed product) and 2–4 `Message`s (fixed ids)
  with Turkish sample text starting "Örnek:"; the customer's first message has `attachedDesignId` and
  `attachedSummary` built by the real snapshot code (extract the body of `MessagingService.designAttachment` into a
  reusable function that the service and the script both call; no hand-written JSON). One vendor reply per thread, one
  thread left unread. Direct Prisma inserts (no messaging service call, so no mail or notification is sent).
- Idempotency: rerun produces identical rows (upserts by fixed id / slug / e-mail; variants/images replaced as in the
  seed). Evidence: row counts and a hash of the demo rows before and after a second run.

## 4. Tests

- Unit (`demo-vendors.spec.ts`): full matrix account class (normal vendor, seed demo e-mail, seed demo slug, seed demo
  owner e-mail, panel demo vendor owner, panel demo team member, panel demo customer) × strict surface (`partner`,
  `all`, `null`, `consumer`, `app`, `admin`) × blocked (true/false). Hiding predicates include the panel slug only
  when blocked.
- Unit: auth service — panel demo vendor sign-in on `partner` gets tokens and on `all` is refused, with blocked
  injected; refresh refused off-partner does not consume the token. TenantGuard with blocked + surfaces.
- Unit: the script's guard functions (database mismatch, bucket mismatch, production refusal) without a database.
- API e2e: extended `demo-vendors.e2e.ts` (hiding). Target `keyif_s4_e2e` per `test/helpers/e2e-guard.ts` rules
  (read it first; never `keyif_s4`).
- Web: unit tests for the `planHidden` branches.
- Manual smoke (evidence in `S4-01-validation.md`): run the API built with `NODE_ENV=production` against `keyif_s4`
  on port 3204 and curl with explicit `X-Renoda-Surface` headers: sign-in on `partner` OK, on `all`/none/`consumer`
  refused; `/vendor/*` with the token on `partner` OK, on `all` refused; catalogue, search, map, vendor page, sitemap
  without any demo product/store; a sample customer sign-in refused.

## 5. Pre-existing gaps (not fixed here, listed for the record)

`config-lines/template-visibility.ts` `placeable()` has no demo check; `vendors-public.controller.ts:68` map category
subfilter's product side; `ai/propose/style-vocabulary.service.ts:48-50` category vocabulary. Same exposure for seed demo
vendors today.

## 6. Coordination

S5 (Açık Katalog = gösterim ürünü) may edit `public-where.ts` / `demo-vendors.ts`; our change is additive, whoever
merges second rebases. S6 rewrites the plan screens; our web diff is a few conditionals on `planHidden`.

## 7. Architect review (2026-12-08): approve with changes — binding amendments

These override the sections above where they differ.

1. **Refresh before rotation.** `isBlockedDemoAccount(user, blocked = demoVendorsBlocked(), strictSurface?)` (keep
   `blocked` injectable). In `refresh` call it on `await this.principal(row.userId)` with `ctx.strictSurface` *before*
   `refreshToken.update` (rotation, `auth.service.ts:470`), unconditionally (not tied to `SURFACE_ENFORCEMENT`), so an
   off-partner refresh does not burn the token or trigger reuse revocation. `issueTokens` keeps its check too.
2. **Every authenticated request, not only `@VendorScoped`.** In production, `JwtAuthGuard` refuses a token whose
   `payload.vendorId` belongs to a panel demo vendor unless the strict surface is `partner` (401, same answer as an
   invalid token). Panel demo vendor ids are resolved by slug and cached in memory (small TTL, e.g. 5 min). TenantGuard
   keeps its check (defence in depth).
3. **Header trust.** `partner` is unforgeable only behind `infra/Caddyfile.tunnel` (`header_up` overwrites). Add
   `header_up X-Renoda-Surface all` to the proxies in the unused `infra/Caddyfile`, so no Caddy config in the repo
   passes a client value through.
4. **Reserve the slug.** Add `renoda-ornek-magaza` to `RESERVED_VENDOR_SLUGS` (`common/reserved-identity.ts`). The script
   refuses when a row with that slug exists with a different owner e-mail.
5. **Slug immutability** confirmed; a unit test pins that the vendor profile update DTO has no `slug`.
6. **planHidden (API):** `EntitlementsService.forVendor` (covers `/vendor/products`), `vendor-me.controller.ts` mapping,
   `vendor-plan.controller.ts`. When `planHidden`, `/vendor/plan` returns `plans: []` and no name/price for the current
   plan; `POST /vendor/me/plan` is refused (403 `PLAN_CHANGE_NOT_ALLOWED`) for a panel demo vendor. **Web:**
   `VendorPlanPage` redirects to `/vendor` when `planHidden` (no `ApplicationState`). `VendorListingAssistant` needs no
   change. Mobile `VendorOverview` shows the plan, but the account is refused on `app`/`all` in production.
   *Amended (review 2026-12-08):* the API still returns the plan name and code to the demo store elsewhere
   (`/vendor/me`, `/vendor/products`, `currentPlanCode`); only the panel hides it. Accepted for the screenshots; S6
   (and any later screen that shows a plan) must keep honouring `planHidden`.
7. **Plan:** `vendor_pro_monthly` (quota 200, no payment path, price display only). Side effects accepted for dev:
   `aiAllowance 30`, `modelQuota 5`, counted in admin plan stats. Before any live run, a later spec decides whether
   AI drafts / model requests / team invites are refused for the demo store in production.
8. **Snapshot:** extract a pure `buildDesignSnapshot({ design, roomName, scene, room, priced, recipientVendorId,
   capturedAt })` from `messaging.service.ts:360-392` into `apps/api/src/messaging/design-snapshot.ts`; the service
   passes `catalogFor(scene).priced` and `new Date()`. The script builds `priced` with the same row→entry mapping as
   `DesignsService.loadCatalogue`: extract that mapping into an exported pure function if it is pure (preferred); if it
   is not separable, stop and report instead of hand-writing the shape. `catalogFor` applies no demo filter, so the
   snapshot is the same in production.
9. **Idempotency rules:** fixed `sentAt`, `lastMessageAt`, `capturedAt`; `readAt` rewritten every run (null on the
   unread thread, fixed time otherwise) so a rerun restores the screenshot state; passwords create-only (never re-hashed
   on rerun); the evidence hash covers content columns, excluding `updatedAt`, `InquiryThread.number` and ids of
   delete+recreate rows (variants, images).
10. **Required fields:** Room (`source`, `floorPolygon`, `ceilingHeight` consistent with `document`, `schemaVersion`;
    a no-opening rectangular document from an exported/shared builder or a copy of an existing template document —
    name it in the code), Design (`itemCount`, `version`, `schemaVersion`, scene passes `SceneDocumentSchema`),
    Product (`width`/`depth`/`height`/`anchorType`/`price`, categories with a `placementRule`), StoreLocation
    (`address`, `city`, lat/lng), VendorProfile (`taxId`, `planId`), Asset3D (`inspectModel` metrics). Move
    `createStorage`, `uploadIfChanged`, `inspectModel` from `prisma/seed/catalog.ts` into `prisma/seed/storage.ts`
    (catalog.ts imports them; importing catalog.ts reads catalog.json at load). `--dry-run` never calls
    `uploadIfChanged`.
11. **Images (owner decision 2026-12-08, second answer):** the `seed/assets/images` files are flat placeholder fills
    from the repo's start, not product photos, so they are **not** used. Each demo product gets an image rendered
    from its own GLB model (three.js in headless Chromium via Playwright; Blender is not installed on this host). The
    renders are committed under `seed/assets/panel-demo-images/` with a deterministic generator script, and
    `LICENSES.md` records them as derived from the CC0 / generated models (same licence). Product mix: the owner
    allows everything made by the owner's code and Blender work (generated curtains, windows, doors, etc.) plus the
    Kenney CC0 furniture. Vendor-supplied products (image-to-3D) are out for now. ABO stays out (CC BY-NC 4.0).
    *Amended (review 2026-12-08):* the products of the earlier placeholder-image list are retired by a fixed list,
    `PANEL_DEMO_RETIRED_SLUGS` in `panel-demo-data.ts`; a rerun soft-deletes only those slugs on the demo store (never by
    the `ornek-` prefix, so a product the demo user creates in the panel, e.g. `ornek-masa`, is never touched). Their
    placeholder image objects (`products/<retired slug>/…`) may remain in the dev bucket: the script does not delete
    objects.
12. **E2E command** (the guard is opt-in; plain `test:e2e` would hit `keyif_s4`):
    `KEYIF_E2E_REQUIRE_ISOLATED=1 DATABASE_URL=…/keyif_s4_e2e REDIS_URL=redis://localhost:6379/12 S3_BUCKET=keyif-s4-e2e
    S3_PRIVATE_BUCKET=keyif-s4-e2e-private ASSET_PUBLIC_URL=http://localhost:9010/keyif-s4-e2e API_PORT=3254
    pnpm exec vitest run --config vitest.e2e.config.ts <files>` after `prisma migrate deploy` with the same URL. Redis DB
    12 is shared with M9 e2e: never concurrently. `demo-vendors.e2e.ts` uses the existing take/restore pattern.
13. **Production smoke** on port 3255 (not 3204), with the overrides `NODE_ENV=production` needs (https public URLs,
    `CONSENT_EVIDENCE_HMAC_KEY`, private bucket token: see `env.schema.ts`), against a **copy** `keyif_s4_smoke` of
    `keyif_s4` (so production boot jobs never alter the dev DB), dropped afterwards.
14. **Mail:** `MailService` drops (logs, does not send) any recipient whose domain ends in `.invalid` (reuse
    `isReservedEmail` if it fits), so a panel reply to a sample thread never mails `@ornek.renoda.invalid`.
15. Pre-existing, recorded only: the seed slugs `lal-ev`, `mera-form`, `odak-nesne` are not reserved either.
16. **S5 test catalogue flags:** `renoda-ornek-magaza` is seeded with `isTest: true` so the public predicates hide it,
    including outside production. Demo products use `isTestListing: false` and have no non-commercial source links.
    The seed refuses a display-only vendor slug or an existing display-only product before writing and rechecks all
    seeded products before creating design snapshots. The messaging service checks the snapshot's item and surface
    rows with S5's `displayOnlyIds`. The panel continues to serve the store's existing products, conversations and
    attachments. Existing sample threads accept customer replies with a matching design.
17. **Kenney model orientation:** nine demo furniture GLBs have a demo-specific copy in `seed/assets/panel-demo-models/`.
    A parent node rotates the existing geometry 180° about Y so its front faces +Z. The `-forward.glb` basenames give
    the seed new object keys while it keeps the product and asset IDs. The renderer uses the same oriented models.
    The nine new renders match the checked-in JPEGs at the pixel level. The licence register records each CC0 derivative.
18. **S4 post-S5 validation on this host:** use local dev ports 3204/5304, e2e DB `keyif_s4_e2e` with
    `keyif-s4-e2e` and `keyif-s4-e2e-private` buckets, local Valkey DB 10, and the CI quota, mail and rate-limit
    settings listed in the validation notes. The earlier opt-in M9 runner requires Redis DB 12. Verify the exact S4
    destinations before invoking the four S4 suites directly.
