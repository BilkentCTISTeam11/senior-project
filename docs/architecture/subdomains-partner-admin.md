# Three web origins: renoda.app, partner.renoda.app, admin.renoda.app

Status: **Accepted by the founder on 2026-11-30**, except the parts that depend on D1 (admin and vendor sign-in
inside the phone app), which follow [mobile-admin-vendor-access.md](mobile-admin-vendor-access.md). Plan only,
nothing implemented. Written 2026-11-30 against `origin/main` b69319210;
all file and line references are to that commit. While this was written, `main` moved to 51a610d1b (PR #193,
`fix/remove-default-admin-password`). Of the lines cited here only those in `.github/workflows/ci.yml` shift
(`:165` is `:164` there, the API integration job is `:166-264`).
Founder summary in Turkish: [subdomains-kurucu-ozeti.md](subdomains-kurucu-ozeti.md).

Founder decisions already taken (inputs to this plan):

- `renoda.app` stays the consumer app.
- A "Satıcı ol" button on the register screen opens `partner.renoda.app`: vendor sign-up, vendor login and the vendor panel live there.
- The admin console moves to `admin.renoda.app`, behind Cloudflare Access in addition to the app's own login.
- `m.renoda.app` already serves the mobile app (API and WebViews); its hardening is planned separately.
- Vendors get no free plan and no trial; paid plans start when the company is incorporated.

Every "today" statement below cites the file and line it was checked against. Where the code contradicts a
decision above, section 1.6 says so.

## Founder decisions (2026-11-30)

| # | Question | Answer |
| --- | --- | --- |
| D1 | Admin console inside the phone app | **Neither of the two options offered.** "Telefonda da admin ve vendor girişleri olabilecek, burayı nasıl yapacağız ayrı bir iş olarak araştır." Admin and vendor sign-in stay in the app; how to make that safe is separate work: [mobile-admin-vendor-access.md](mobile-admin-vendor-access.md) |
| D2 | Is `partner.renoda.app` public from day one? | Invite-only behind Access until launch |
| D3 | Vendor sign-up before incorporation | Application only: the account waits for approval, no plan is promised, zero listings |
| D4 | Same e-mail for a consumer and a vendor account | No; a vendor uses a separate business address |
| D5 | Staging | Local tests plus dark launch behind Access |
| D6 | How long old addresses redirect | Vendor 90 days; admin 14 days, then 404 |
| D7 | Admin Access login | One-time code by e-mail, 12-hour session, only people who administer |
| D8 | Analytics | None until launch, then cookieless; never on admin |
| D9 | Vendor legal texts | A lawyer drafts them before vendor sign-up opens to the public |
| D10 | "Satıcı ol" opens in | The same tab |

**What D1 changes in this plan.** The admin origin is **not** the only door: the mobile host keeps serving the
admin panel (embedded) and the admin API. Access on `admin.renoda.app` protects the browser door only. The
compensating controls for the phone (a smaller admin toolbox on the mobile surface, a second factor, short
sessions, device binding, attestation) are designed and phased in the mobile document. **Until its phases M1
and M2 are live, the admin API on `m.renoda.app` is protected by the password alone, exactly as today.** The
switch-over (S1) therefore waits for M1 and all of M2 (M2a, M2b and M2c); M2c needs an app build on the admins' phones.

---

## ADR-001: one web build, surface chosen per host, API stays same-origin on every host

**Context.** Today one SPA and one API serve consumers, vendors and admins on one origin, separated only by
route prefix and role (`apps/web/src/router.tsx:105-110`). The founder wants three origins. The team is small,
deploys one image set to one machine through one script (`infra/deploy.sh:39-42`), and the installed mobile app
loads `/vendor/*` and `/admin/*` from `m.renoda.app` in a WebView.

**Options.**

| Option | Gains | Costs |
| --- | --- | --- |
| A. One build, one entry, **surface resolved per host** at runtime; route tables split per surface and lazy-loaded (recommended) | One image, one deploy, one Caddy. "Flag off" is literally today's router. Mobile host keeps working unchanged. Smaller consumer bundle (panel code is no longer in the entry chunk). | Admin/vendor JS chunks are still downloadable by URL from any host (they are code, not data). Host list is baked into the web build like the other `VITE_*` flags. |
| B. One Vite project, three HTML entries (`index.html`, `partner.html`, `admin.html`) | Real bundle separation per entry; no host logic in JS. | Legacy mode needs hard page loads between entries on one host; the SEO page renderer and the mobile panel contract assume one shell (`SEO_SPA_INDEX_URL`, `apps/api/src/config/env.schema.ts:43`); dev server needs host-to-HTML middleware. More moving parts for the same security outcome. |
| C. Three apps/packages (`apps/web`, `apps/partner`, `apps/admin`) with a shared UI package | Strongest isolation, independent release cadence. | ~270 path literals, shared pages (messaging thread, change password, auth pages), i18n and the design system must be extracted first; three builds, three images; no team to own them. Premature. |

**Decision.** Option A. Security does not come from which JavaScript a host serves; it comes from (1) the edge
refusing admin and vendor **API** paths on the wrong host, (2) the API refusing a role on the wrong surface, and
(3) Cloudflare Access in front of the admin host. Those three controls are identical under A, B and C, so the
cheapest client structure wins. Option A is also reversible: moving to B or C later reuses the per-surface route
modules created in phase P1.

**Sub-decisions.**

- **Keep the `/vendor/...` and `/admin/...` path prefixes on the new hosts** (`partner.renoda.app/vendor/products`).
  There are about 92 `/vendor` and 181 `/admin` path literals in `apps/web/src`, the mobile app hard-codes the
  same prefixes (`apps/mobile/src/panel/model.ts:3`, `apps/mobile/src/panel/tools.ts:8-36`) and every vendor
  mail link uses them (`apps/api/src/mail/mail.service.ts:56,75,84,97,106`). Stripping the prefix is cosmetic
  and can be a later, optional change.
- **The API is reached same-origin on each host** (`/api/v1` relative, `apps/web/src/api/client.ts:13`). No
  `api.renoda.app`. This is what makes session isolation free (section 3.1).
- **The API learns the surface from a header Caddy sets**, never from `Host` (the dev proxy rewrites it:
  `apps/web/vite.config.ts:25`).

**Consequences.** Easier: one deploy, staged rollout by environment variables, rollback by unsetting them.
Harder: three hosts must be kept consistent in four places (Caddy, web build flag, API env, Cloudflare); section 4
and the P4 matrix test exist for that. By D1 the admin origin is not the only door: the phone keeps admin
sign-in, and its protection is the subject of [mobile-admin-vendor-access.md](mobile-admin-vendor-access.md).

---

## 1. Today's state

### 1.1 One deployable, three experiences

- One router holds everything: consumer under `/` (`apps/web/src/router.tsx:155-304`), the editor
  (`:305-317`), shared auth pages (`:318-333`), the vendor portal under `/vendor` (`:334-473`) and the admin
  console under `/admin` (`:474-532`). All vendor and admin pages are statically imported at the top of the
  file (`:16-101`), so the consumer entry chunk contains them.
- Client-side separation is by role: `RequireRole` sends a wrong role to `/` and a guest to `/login`
  (`apps/web/src/auth/RequireAuth.tsx:29-35`); `CommerceOnly` sends vendor and admin accounts away from the
  storefront (`:21-26`). Login redirects by role (`apps/web/src/pages/auth/LoginPage.tsx:41`).
- The register screen offers two cards, "Kullanıcı" and "Satıcı", both internal links
  (`apps/web/src/pages/auth/RegisterChoicePage.tsx:9-22`); the vendor form is
  `apps/web/src/pages/auth/RegisterVendorPage.tsx`, followed by `VendorSubmittedPage.tsx` (links to `/vendor`
  at `:18` and `/` at `:24`).
- Panel logout navigates to `/` (`apps/web/src/layouts/VendorLayout.tsx:104`,
  `apps/web/src/layouts/AdminLayout.tsx:56`). The shared message thread links to consumer pages from inside
  the vendor inbox (`apps/web/src/pages/messages/ThreadPage.tsx:68,89,333`).

### 1.2 Auth, sessions, roles

- **Tokens.** Login, register, invite-accept and refresh return an access/refresh pair
  (`apps/api/src/auth/auth.service.ts:537-575`). The access JWT carries `role`, `vendorId`, `vendorStatus`,
  `vendorRole` (`apps/api/src/auth/auth.types.ts`, `AccessTokenPayload`). TTLs come from env (15 min / 30 days in
  `infra/.env.production.example:82-83`).
- **Where the browser keeps them.** The access token is in `localStorage` under `keyif.auth`
  (`apps/web/src/auth/auth.store.ts:56-80`), sent as `Authorization: Bearer` (`apps/web/src/api/client.ts:101-107`).
  The refresh token is an httpOnly cookie `keyif_rt`, **no `Domain` attribute (host-only)**, `Path=/api/v1/auth`,
  `SameSite=Lax`, `Secure` in production (`apps/api/src/auth/auth.controller.ts:15-17,223-231`). Refresh and
  logout read the body token first, then the cookie (`:133,149`).
- **One e-mail, one account, one role.** `assertEmailFree` refuses a second account for an address
  (`apps/api/src/auth/auth.service.ts:590-596`); roles are `END_USER`, `VENDOR_USER`, `ADMIN`. An admin invite
  never converts an existing account (`:256-263`).
- **Server-side role checks.** `JwtAuthGuard` re-reads the account on every request
  (`apps/api/src/auth/guards/jwt-auth.guard.ts:26-75`); `RolesGuard` enforces `@Roles` and, for admins, the live
  admin membership and area (`apps/api/src/auth/guards/roles.guard.ts:31-52`); `TenantGuard` resolves the vendor
  from live membership (`apps/api/src/tenancy/tenant.guard.ts:53-80`); customer routes are `@CustomerOnly`
  (`apps/api/src/common/decorators/roles.decorator.ts:14`).
- **API route prefixes are clean.** Every admin controller is under `admin/...` and every vendor controller under
  `vendor/...` (for example `apps/api/src/admin/admin-users.controller.ts:129`,
  `apps/api/src/vendor/vendor-me.controller.ts:26`); the global prefix is `/api/v1`
  (`apps/api/src/openapi.ts:4-7`). The six controllers without a class prefix (credits, vendors-public,
  config-lines, home-designs, reviews-public, sharing) declare no method path starting with `vendor/` or
  `admin/`. In the web client, no file outside the vendor folders calls a `/vendor/` API except the shared
  inbox hook in its vendor mode (`apps/web/src/messaging/messaging.api.ts:54`), and no file outside the admin
  folders calls an `/admin/` API. This is what lets the edge filter by path. One trap: the **public** store
  routes are `vendors/...` in the plural (`apps/api/src/catalog/vendors-public.controller.ts:22`,
  `apps/api/src/reviews/reviews-public.controller.ts:75`), so path filters must match the segment
  `/api/v1/vendor/` exactly, never the bare prefix `/api/v1/vendor`.
- **Rate limits.** Global 300 requests/minute per address, in memory, one replica
  (`apps/api/src/rate-limit/rate-limit.module.ts:20-23`); auth routes are tighter, e.g. login 10/min,
  register-vendor 5/min, forgot-password 3/min (`apps/api/src/auth/auth.controller.ts:29,46,107,154`). Caddy
  passes the visitor address from `Cf-Connecting-Ip` (`infra/Caddyfile.tunnel:12-13`), `trust proxy` is 1
  (`apps/api/src/main.ts:24`).
- **Not present today:** OAuth, Sign in with Apple/Google, SSO, 2FA/TOTP (no such code in `apps/api`,
  `apps/web`, `apps/mobile`); CSRF tokens (not needed while every state-changing call uses the bearer header).

### 1.3 What assumes one origin

| Assumption | Where |
| --- | --- |
| One public web URL for every link in every e-mail | `WEB_PUBLIC_URL` (`apps/api/src/config/env.schema.ts:31`, `app-config.service.ts:108-110`), used at `apps/api/src/mail/mail.service.ts:19,40,56,66,75,84,97,106,129,139,199,211-213` |
| The same URL for share links, invite codes, canonical URLs, sitemap | `apps/api/src/sharing/sharing.service.ts:83,335`, `apps/api/src/catalog/seo.controller.ts:72`, `seo-pages.controller.ts:121` |
| One CORS list for the API, with credentials | `apps/api/src/main.ts:28`, `CORS_ORIGINS` (`env.schema.ts:32`) |
| The same list is written to the asset bucket as its CORS rule | `apps/api/src/storage/storage.service.ts:55-77` |
| Role redirects are in-app navigations (`/vendor`, `/admin`, `/`) | `LoginPage.tsx:41`, `RequireAuth.tsx:23-24,32-33`, `VendorInvitePage.tsx:28`, `VendorSubmittedPage.tsx:18` |
| robots.txt and sitemap describe one site and list `/admin`, `/vendor` as private prefixes | `apps/api/src/catalog/seo.controller.ts:8-9` |
| Caddy has one site block; host is used only to restrict the mobile host | `infra/Caddyfile.tunnel:27-129` (matchers at `:33-38,45,56,67`) |
| Swagger UI is served on the browser host | `apps/api/src/main.ts:38`, `infra/Caddyfile.tunnel:44-51` |
| The mobile app has one web origin for every WebView | `apps/mobile/src/config.ts:3-6`, `apps/mobile/src/panel/PanelWebView.tsx:20` |

### 1.4 Infrastructure

- The live environment is the "demo" stack on the ai-server behind a Cloudflare Tunnel
  (`docs/ops/deploy-ai-server.md:1-30`). The tunnel is remotely managed (token only,
  `infra/docker-compose.tunnel.yml:84-89`), so public hostnames are added in the Cloudflare dashboard, not in
  the repo. Both existing hostnames point at `web:80` (`docs/ops/deploy-ai-server.md:79-82`).
- **`renoda.app` is behind Cloudflare Access today** (invited e-mail addresses, one-time PIN:
  `docs/ops/deploy-ai-server.md:18-27,83-86`). `m.renoda.app` is not, because a native app cannot pass Access;
  sign-up and `/docs` answer 404 there (`infra/Caddyfile.tunnel:33-38,44-46`).
- Caddy serves the SPA and proxies `/api/*` and `/docs*` to the API (`infra/Caddyfile.tunnel:32-51,105-112`);
  the API has no published port (`infra/docker-compose.prod.yml:212-236`) and the web container's ports are
  reset in the tunnel file (`infra/docker-compose.tunnel.yml:76`). So the API is reachable only through Caddy.
- There are two Caddyfiles: `infra/Caddyfile` (VPS with its own TLS, baked into the image at
  `infra/docker/web.Dockerfile:30`, not in use) and `infra/Caddyfile.tunnel` (mounted over it, live).
- Web build flags are baked at image build (`infra/docker/web.Dockerfile:15-26`,
  `infra/docker-compose.tunnel.yml:69-73`).
- **There is no staging environment** anywhere in `infra/`, `docs/ops/` or the CI workflow. Section 4.6 proposes one.
- Playwright browser tests are **not run in CI** (`.github/workflows/ci.yml:165`); they run against a local dev
  stack (`apps/web/playwright.config.ts:6-7,22`). The API integration suite does run in CI
  (`.github/workflows/ci.yml:167-256`).

### 1.5 Mobile

- The app talks to one API URL and one web URL (`apps/mobile/src/config.ts:3-6`); on the demo both are
  `m.renoda.app` (`docs/ops/deploy-ai-server.md:283-292`).
- Vendor and admin accounts sign in to the app. Native tabs exist for both
  (`apps/mobile/src/app/(vendor)`, `apps/mobile/src/app/(admin)`); the detailed tools open the **web** panels in a
  WebView at `WEB_URL + /vendor/...` or `/admin/...` (`apps/mobile/src/app/vendor-panel.tsx:2`,
  `admin-panel.tsx:2`, `apps/mobile/src/panel/tools.ts:8-36`), and the native admin tab calls
  `GET /api/v1/admin/me` (`apps/mobile/src/panel/panel.api.ts:12`).
- The WebView treats any navigation to another origin as external and blocks paths outside its prefix
  (`apps/mobile/src/panel/model.ts:38-47`). The web side cooperates through `EmbedPanel`
  (`apps/web/src/embed/EmbedPanel.tsx:7-9,32-35`).
- The app has a native vendor sign-up screen (`apps/mobile/src/app/auth/register/vendor.tsx`), but Caddy
  answers 404 to `/api/v1/auth/register*` on the mobile host (`infra/Caddyfile.tunnel:33-38`).
- Deep links: custom schemes only, `renoda://` and `keyif://` (`apps/mobile/app.config.ts:13`). No
  `associatedDomains`, no Android intent filters, no `apple-app-site-association` or `assetlinks.json` in
  `apps/web/public`. **Universal links / App Links do not exist today.**

### 1.6 Where the code contradicts the decisions

1. **"No free plan, no trial."** The default vendor plan is `vendor_free` ("Satıcı Başlangıç", price 0, 10
   listings: `apps/api/src/bootstrap/plans.ts:100-111`). Vendor registration attaches the default vendor plan
   (`apps/api/src/auth/auth.service.ts:109,130`) and fails without one (`:598-605`); the catalogue importer
   requires `vendor_free` to exist (`plans.ts:157-158`). There is no payment integration in the repo. This needs
   its own decision and phase (D3, P7); this document does not design billing.
2. **"Admin only on admin.renoda.app, behind Access."** As long as `m.renoda.app` serves the admin panel and the
   admin API with app login only (section 1.5), Access on the admin host is a second door next to an unlocked
   first one. D1 keeps the phone door; the mobile document says how it gets its own locks.
3. **"renoda.app is the consumer app" is not public yet.** It is an invite-only demo behind Access. A public
   `partner.renoda.app` would be the first public sign-up surface of the product. See D2.
4. **A logged-in consumer cannot become a vendor with the same e-mail** (`auth.service.ts:590-596`). See D4.
5. **Legal texts.** Only the consumer privacy notice and four consent texts exist, all marked `draft`
   (`packages/legal/index.json`); there are no terms of use and nothing for vendors. See section 6.

---

## 2. Target

### 2.1 Surfaces

A **surface** is the experience a host serves. Four values, plus `all` for the legacy/flag-off behaviour:

| Surface | Host (prod) | Serves | Roles that may hold a session |
| --- | --- | --- | --- |
| `consumer` | `renoda.app` | storefront, rooms, editor, consumer auth, `/share`, `/privacy`, embeds | `END_USER` |
| `partner` | `partner.renoda.app` | vendor landing ("Satıcı ol"), vendor sign-up, vendor login, password/verify pages, `/vendor-invite`, the vendor panel `/vendor/**`, vendor legal pages | `VENDOR_USER` |
| `admin` | `admin.renoda.app` | admin login, password pages, `/admin-invite`, the admin console `/admin/**`, API docs | `ADMIN` |
| `app` | `m.renoda.app` (from switch-over; `all` until then) | what the mobile app needs: API, embeds, the vendor panel and the admin panel **when embedded** (D1; admin with the reduced toolbox of the mobile document) | `END_USER`, `VENDOR_USER`, `ADMIN` (D1) |
| `all` | any host while the split is off; localhost in development | everything, as today | all |

### 2.2 Page map

| Path | consumer | partner | admin | app |
| --- | --- | --- | --- | --- |
| `/`, `/search`, `/p/:slug`, `/v/:slug`, `/map`, rooms, homes, buildings, editor, messages, settings | yes | no (404) | no (404) | yes (as today) |
| `/` on the host itself | storefront | vendor landing with "Başvur" and "Giriş yap" | redirect to `/admin` | storefront |
| `/login`, `/forgot-password*`, `/reset-password`, `/verify-email` | yes (consumer copy) | yes (vendor copy) | yes (admin copy, no register link; no `/verify-email`) | yes |
| `/register` | consumer sign-up with a "Satıcı ol" link to the partner host | vendor application form (alias `/register/vendor`) | no | per the separate m. plan |
| `/register/vendor*`, `/vendor-invite` | redirect to partner (transition), later 404 | yes | no | as today |
| `/admin-invite` | redirect to admin (transition), later 404 | no | yes | no |
| `/vendor/**` | redirect to partner (transition), later 404 | **yes** | no | only when embedded |
| `/admin/**` | redirect to admin for a short window, then **404** | no (404) | **yes** | only when embedded (D1) |
| `/embed/**`, `/configure/**`, `/share/:token`, `/privacy` | yes | `/privacy` and `/terms` in their vendor versions only | no | yes |
| `/docs` (Swagger) | 404 | 404 | yes (behind Access) | 404 (as today) |
| `/robots.txt`, `/sitemap.xml` | API-driven (as today) | static: landing allowed after launch, panel disallowed; no sitemap | `Disallow: /`, no sitemap | `Disallow: /` (as today) |

"404" for a path means **Caddy answers 404 before the SPA shell is served**, not a client-side "not found"
rendered with status 200. The client router also has no such route on that surface, so both layers agree.

### 2.3 API map (enforced twice: at Caddy by path, in the API by role and surface)

| API paths | consumer | partner | admin | app |
| --- | --- | --- | --- | --- |
| `/api/v1/admin/**` | 404 | 404 | yes | yes (D1), limited to the areas allowed on the phone |
| `/api/v1/vendor/**` | 404 | yes | 404 | yes |
| `/api/v1/auth/register` | yes | 404 | 404 | as today (404) |
| `/api/v1/auth/register-vendor`, `/api/v1/auth/vendor-invites/**` | 404 | yes | 404 | as today (register 404) |
| `/api/v1/auth/admin-invites/**` | 404 | 404 | yes | 404 |
| `/api/v1/auth/login`, `refresh`, `logout`, `forgot-password`, `reset-password`, `verify-email`, `change-password`, `session` | yes | yes | yes | yes |
| public catalogue, plans, geo, health, categories | yes | yes | yes | yes |
| customer routes (rooms, designs, favorites, inquiries, chat, ...) | yes | refused by the role rule | refused by the role rule | yes |
| **anything not listed** (`/users/me`, consents, shares, ...) | yes | yes | yes | yes |

The last row is the default: a path that is not named above is **not** filtered by host. Caddy blocks only the
listed prefixes; for everything else the role rule in section 3.2 decides. Implementers must not turn the table
into a default-deny list.

### 2.4 How the client picks its surface

- New module `apps/web/src/surface/surface.ts`: `resolveSurface(hostname, config)` returns one of the five values
  from a build-time map `VITE_SURFACE_HOSTS`, for example
  `partner=partner.renoda.app;admin=admin.renoda.app;app=m.renoda.app;consumer=renoda.app;default=consumer`.
  Unset means `default=all`, i.e. exactly today's behaviour. An unlisted host gets `default`.
- `router.tsx` is split into `routes/consumer.tsx`, `routes/partner.tsx`, `routes/admin.tsx`, `routes/auth.tsx`
  and `routes/embed.tsx`. The router is composed from the modules the surface needs; panel modules are loaded
  with `import()` so the consumer entry no longer carries them. `all` composes every module and must produce
  the same route table as today (asserted by a test).
- `surfaceUrl(surface, path)` builds absolute links to another surface (from `VITE_SURFACE_HOSTS`); in `all`
  mode it returns the path unchanged. Every cross-surface link goes through it: "Satıcı ol", product links in
  the vendor inbox, "view my store", post-logout destinations, wrong-surface hints.
- On the `app` surface, panel routes render only when `isEmbedded()` is true
  (`apps/web/src/embed/host.ts:46-54`); a plain browser gets the not-found page. This is presentation, not
  security: the API rules in section 3 are the control.

---

## 3. Auth and sessions

### 3.1 Isolation: already there if the API stays same-origin

Because the refresh cookie has no `Domain` attribute and the access token lives in `localStorage`, each host
gets its **own** cookie jar entry and its own storage. Logging in on `partner.renoda.app` creates nothing that
`renoda.app` or `admin.renoda.app` can read or send. **Do not add `Domain=.renoda.app` to any cookie, and do
not introduce a shared `api.renoda.app`**; either would join the sessions. No single sign-on between surfaces
is planned: a person with a consumer account and a vendor account signs in twice, in two places.

The three hosts are still the **same site** to the browser (same registrable domain), so `SameSite=Lax` gives no
protection between them. Three additions close that gap.

### 3.2 Role is bound to surface (API)

- Caddy sets `X-Renoda-Surface` on every proxied request from its own host map and overwrites any value the
  client sent (section 4.2). The Vite dev proxy sets the same header from the dev hostname so local tests and
  Playwright exercise the same code path (`apps/web/vite.config.ts:23-27` gains a `configure` hook).
- New API setting `SURFACE_ENFORCEMENT=off|log|enforce`, default `off`. `off`: the header is ignored. `log`: a
  violation is logged with route, role and surface but allowed. `enforce`: refused. In `enforce`, a missing or
  unknown header is the most restrictive case (public routes only), so a path that bypasses Caddy fails closed.
- The rule, applied in one place after authentication (`JwtAuthGuard`, right after `req.user` is set at
  `apps/api/src/auth/guards/jwt-auth.guard.ts:66-73`): the request's surface must allow the token's role
  (table 2.1). `ADMIN` is accepted only on `admin` and, by D1, on `app`; `VENDOR_USER` only on `partner`
  and `app`; `END_USER` only on `consumer` and `app`. Public routes with a wrong-surface token behave as for a
  guest (the guard already has that branch for invalid tokens, `:46`).
- The same rule at **token issue**, inside `issueTokens` (`apps/api/src/auth/auth.service.ts:537-542`), so every
  path is covered: login, refresh, invite accept, password change. For login the answer depends on the role:
  - a vendor on the consumer surface, or a consumer on the partner surface, gets `403 WRONG_SURFACE` with
    `details.surface`, **only after the password was verified** (same ordering as the suspension check at
    `:320-323`), so the page can say "Bu bir satıcı hesabı, satıcı girişi şurada" with a link;
  - an admin on the consumer or partner surface gets the ordinary `INVALID_CREDENTIALS`, so neither the admin
    host nor the fact that the address is an admin is revealed (on the `app` surface admins sign in, by D1).
- Registration endpoints are bound by path at Caddy (table 2.3) and by surface in the API (`register` only on
  `consumer`/`app`, `register-vendor` and vendor invites only on `partner`/`app`, admin invites only on `admin`).
- Net effect: "a consumer account cannot use partner" and "admin only on the admin origin" hold even if the
  client is modified, a token is copied between hosts, or a redirect is misconfigured.

### 3.3 CORS allow-list per surface

- Today one list with `credentials: true` applies to every host (`apps/api/src/main.ts:28`). With sibling hosts
  that would let a script running on one origin call another host's `/api/v1/auth/refresh` with that host's
  cookie and **read the new tokens**. That exposure already exists between `renoda.app` and `m.renoda.app`
  (`infra/.env.production.example:32`).
- Target: `enableCors` takes a function of the request. The allow-list is per surface and, for the three
  browser surfaces in production, **empty**: same-origin requests need no CORS, and nothing else is welcome.
  `app` and development keep the Expo web and localhost origins (`.env.example:13`).
- Split the second use of the list: new `ASSET_CORS_ORIGINS` (default: `CORS_ORIGINS`, so nothing changes until
  set) feeds the bucket rule at `apps/api/src/storage/storage.service.ts:55-77`. It must contain **all four**
  web origins, because the vendor and admin panels load GLB files by XHR. On the live bucket the rule is
  maintained by hand when the asset token is object-scoped (`docs/ops/deploy-ai-server.md:42-47`): that is a
  founder step (section 4.7).

### 3.4 CSRF

- Everything except refresh and logout authenticates with the bearer header, which another site cannot attach.
  Keep it that way: **no endpoint may start accepting the cookie as authentication.**
- For the two cookie-reading endpoints (`apps/api/src/auth/auth.controller.ts:133,149`): when the token comes
  from the cookie (no body token), require an `Origin` header equal to the public origin of the request's own
  surface (fall back to `Sec-Fetch-Site: same-origin`). The native app sends the token in the body and is
  unaffected. Same `off|log|enforce` switch.
- Optional hardening (P10): rename the cookie to `__Host-keyif_rt`. The `__Host-` prefix forbids a `Domain`
  attribute, so no sibling subdomain can plant a cookie that this host would then send ("cookie tossing").
  This matters because `assets.renoda.app` serves uploaded files from a sibling subdomain
  (`docs/ops/deploy-ai-server.md:22`). Trade-off: the prefix requires `Path=/`, so the cookie accompanies every
  same-origin request instead of only `/api/v1/auth`. Migrate with dual read (accept both names, set the new,
  clear the old) so nobody is signed out. Not yet verified: which content types the bucket serves; if it can
  serve HTML or SVG as active content, treat this item as required, and consider moving assets to a separate
  registrable domain in the long run.

### 3.5 The "Satıcı ol" hand-off

- On `renoda.app/register` the vendor card becomes a plain link to the partner host
  (`surfaceUrl('partner', '/')`), opened in the **same tab** (D10). In `all` mode it stays today's internal link.
- **Carried in the URL:** `lng` (the visitor's UI language) and a fixed `src=register` marker for counting.
- **Not carried:** e-mail, name, any form field, any token or session, `returnTo` (it names a consumer page).
  The partner page starts clean. A visitor who is logged in as a consumer stays logged in on `renoda.app` and is
  simply a guest on the partner host.
- If the visitor types an address that already has a consumer account, sign-up answers `EMAIL_TAKEN` as today
  (`auth.service.ts:590-596`); the partner form's copy should say that a vendor account needs its own (business)
  address (D4).
- The partner sign-up copy must not promise a free plan or a trial (D3). Today's texts speak of entering the
  panel while pending (`apps/web/src/i18n/locales/tr.json:175,181`); they are rewritten in P5.

### 3.6 E-mail links per origin

New API settings `PARTNER_PUBLIC_URL` and `ADMIN_PUBLIC_URL`, both defaulting to `WEB_PUBLIC_URL` (flag off =
no change). `MailService` picks the base by audience:

| Mail | Today | Target base |
| --- | --- | --- |
| verify e-mail (`mail.service.ts:19`), password reset (`:199`) | web | by the **recipient's role**: consumer, partner or admin |
| vendor decision, suspension, re-review, documents, product fix (`:56,75,84,97,106`), vendor team invite (`:129`), inquiry notification to a vendor (`:211-213`) | web | partner |
| new application and appeal notices to the admin (`:40,66`), admin invite (`:139`) | web | admin |
| inquiry notification to a customer (`:211-213`), share and invite links (`sharing.service.ts:83,335`), canonical and sitemap | web | web (unchanged) |

- `reset-password` and `verify-email` accept a token only on a surface that allows the token owner's role
  (generic "invalid link" otherwise). `forgot-password` keeps answering 204 for every address on every surface;
  the mail, if any, links to the owner's own surface.
- **Links already in inboxes** keep working: `renoda.app/verify-email` and `/reset-password` stay consumer
  pages, and the transition redirects in section 4.3 forward `/vendor-invite`, `/admin-invite`, `/vendor/**` and
  `/register/vendor*` with their query strings. Longest-lived link is an invite (7 days,
  `mail.service.ts:127,137`), so invite redirects can go after 30 days.
- An invited admin must be on the Access list **before** opening the invite link (section 4.4).

### 3.7 OAuth / Sign in with Apple / Google

None exists. If added later: one redirect URI per surface host, registered separately
(`https://renoda.app/...`, `https://partner.renoda.app/...`); never on the admin surface (Access is the
identity layer there); the `state` parameter carries the surface and the callback refuses a mismatch. Apple's
"Services ID" return URLs and Google's authorized origins are per exact host, so partner and consumer are two
entries.

### 3.8 Cloudflare Access and the admin SPA

- Access sets its own host-only cookie on `admin.renoda.app`; same-origin API calls carry it automatically.
- When the Access session expires, API calls are answered with a redirect to the Access login that `fetch`
  cannot follow. The admin surface needs one handler in `apps/web/src/api/client.ts`: an opaque redirect or an
  HTML answer where JSON was expected triggers a full page reload, which shows the Access prompt.
- Calls made with `auth: false` omit cookies (`apps/web/src/api/client.ts:104`) and therefore fail on any
  Access-protected host. Today that affects `apps/web/src/configurator/modular.api.ts:50-57` and
  `apps/web/src/editor/share/share.api.ts:24` (consumer pages; already true on `renoda.app` while it is behind
  Access). No file under the admin or vendor folders imports them; keep it that way, and add a note in P6.

---

## 4. Cloudflare and infrastructure

### 4.1 DNS and tunnel

- Adding a public hostname to the existing tunnel creates its proxied DNS record. Two new routes, same service
  as today: `partner.renoda.app` → `HTTP web:80`, `admin.renoda.app` → `HTTP web:80`.
- **Order matters:** create the Access application for a host first, then the tunnel route. In the other order
  the host is public for the minutes in between.
- No new container and no new port. `cloudflared` passes the public `Host` through, which the current Caddy
  matchers already rely on (`infra/Caddyfile.tunnel:33-38`).

### 4.2 Caddy (`infra/Caddyfile.tunnel`, the live file)

New optional settings on the `web` service next to `MOBILE_HOST` (`infra/docker-compose.tunnel.yml:74-75`):
`PARTNER_HOST`, `ADMIN_HOST`, `SURFACE_DEFAULT` (default `all`), `MOBILE_SURFACE` (default `all`),
`APP_ADMIN` (default `on`), `LEGACY_PANEL_REDIRECTS` (default off). Unset hosts fall back to names that never
match (`{$PARTNER_HOST:partner.invalid}`), so an environment without them behaves exactly as now, **on the
mobile host too**. By D1 the admin panel and admin API stay reachable there after the switch-over as well;
`APP_ADMIN` stays `on` and remains only as a kill switch (turning it off removes admin from the phone at once
if something goes wrong). The existing mobile-host rules (sign-up and
`/docs` 404, robots: `infra/Caddyfile.tunnel:33-38,44-46,55-60`) keep their host matchers and do not change.

- A `map {host} {surface}`: partner host → `partner`, admin host → `admin`, mobile host →
  `{$MOBILE_SURFACE:all}`, anything else → `{$SURFACE_DEFAULT:all}`. On the `all` surface no new rule applies.
- Every `reverse_proxy` adds `header_up X-Renoda-Surface {surface}` (this replaces a client-supplied value).
- Path rules keyed on the surface, exactly tables 2.2 and 2.3: 404 for the admin API and admin pages outside
  `admin` (and outside `app` while `APP_ADMIN` is `on`); 404 for the vendor API outside `partner`/`app`;
  registration and invite endpoints per surface; `/docs` only on `admin`; SEO pages `/p/*`, `/v/*` only on
  `consumer`/`app`/`all`. The API has the matching setting `APP_SURFACE_ADMIN` (default `true`, kept `true`
  by D1; a kill switch like `APP_ADMIN`) for the role rule of section 3.2.
- Transition redirects, only when `LEGACY_PANEL_REDIRECTS` is on and only on the `consumer` surface:
  `/vendor/**`, `/register/vendor*`, `/vendor-invite` → partner host, `/admin/**`, `/admin-invite` → admin host,
  302, path and query preserved. **Never on the mobile host**: the app's WebView treats a cross-origin hop as an
  external link and the panel would break (`apps/mobile/src/panel/model.ts:45`).
- Headers per surface: `admin` gets `X-Frame-Options DENY`, `Cache-Control: no-store` on HTML and
  `X-Robots-Tag: noindex, nofollow` permanently; `partner` keeps `noindex` until its landing page is launched;
  `consumer` keeps today's headers (`infra/Caddyfile.tunnel:122-128`).
- `robots.txt`: static `Disallow: /` on `admin` (like the mobile host today, `:55-60`); on `partner` a static
  file that allows `/` and disallows `/vendor`, `/login`, `/register`, and the API.
- `infra/Caddyfile` (VPS, unused) gets a comment that it serves the single-host `all` surface; it is not
  extended until a VPS deployment is real. A note in `docs/ops/deploy.md` says so.
- **Trust of the header.** In production the API is reachable only through Caddy (section 1.4). Other
  containers on the Docker network could forge it, but they are already inside the trust boundary. No shared
  secret is added.

### 4.3 Staged rollout by settings (no code path switches without a redeploy of the env file)

| Stage | Settings | Result |
| --- | --- | --- |
| 0. Today | nothing set | unchanged |
| 1. Dark launch | `PARTNER_HOST`, `ADMIN_HOST` set; `VITE_SURFACE_HOSTS` lists partner and admin with `default=all`; `SURFACE_ENFORCEMENT=log`; mail URLs unset | New hosts work, behind Access, restricted to their surface. `renoda.app` and `m.renoda.app` still serve everything, as today. Logs show what `enforce` would refuse. |
| 2. Switch-over | `SURFACE_DEFAULT=consumer`; `MOBILE_SURFACE=app` (`APP_ADMIN` stays `on`, D1); phases M1 and all of M2 (M2a, M2b and M2c) of the mobile document live; `VITE_SURFACE_HOSTS` adds `consumer`, `app`, `default=consumer`; `PARTNER_PUBLIC_URL`, `ADMIN_PUBLIC_URL` set; `LEGACY_PANEL_REDIRECTS=on`; then `SURFACE_ENFORCEMENT=enforce` | Three origins. Old URLs redirect. Vendors and admins sign in once more on their new host. The phone keeps its vendor panel and its admin panel, the latter with a second factor, a short session and the reduced toolbox. |
| 3. Clean-up | redirects off for admin (14 days) and vendor (90 days, D6); legacy code removed | Final state. |

Rollback at any stage is the previous row: restore the env file lines and run `infra/deploy.sh <same ref>`
(the web image is rebuilt because `VITE_*` values are baked). Cloudflare hostnames can stay; without the
settings they serve the `all` surface behind their Access apps.

### 4.4 Access policies

| Host | Now (closed demo) | At public launch |
| --- | --- | --- |
| `renoda.app` | Access, invited list (exists) | remove Access (separate launch decision) |
| `partner.renoda.app` | Access, invited list (D2) | remove Access when vendor sign-up opens |
| `admin.renoda.app` | **Access, admin list only, permanently** | unchanged |
| `m.renoda.app` | none possible | unchanged |

Admin application: self-hosted, domain `admin.renoda.app`, no path; policy "Allow" for the listed admin
addresses only (not the investor/advisor list); session 12 to 24 hours (D7); one-time PIN as today or Google
login. In the tunnel route for `admin.renoda.app`, turn on **Protect with Access** (the `access` origin setting:
`cloudflared` then validates the Access token itself before forwarding), so a mistake in the Access app's
hostname cannot silently expose the origin. Optional later (P10): the API also validates the
`Cf-Access-Jwt-Assertion` header on `/api/v1/admin/**`.

Access protects **only the hostname it is attached to**. The admin API is the same process behind every host.
The Caddy rule "admin API answers 404 outside the admin and mobile surfaces" and the role rule in 3.2 are
therefore part of the Access design, not extras. By D1 the mobile host remains a second way in that Access
cannot cover; what protects it is in [mobile-admin-vendor-access.md](mobile-admin-vendor-access.md).

### 4.5 WAF, rate limits, cache, TLS

- **Rate limiting.** The application limits in section 1.2 stay the main control. Cloudflare's Free plan
  allows one rate limiting rule, per IP, 10-second window and 10-second block (Cloudflare docs, checked
  2026-11-30; confirm the zone's plan). Spend it on `/api/v1/auth/*` across all hosts. If the partner host
  becomes public, add a Turnstile check to vendor sign-up rather than more edge rules.
- **WAF custom rules** (the number allowed depends on the zone's plan; confirm it). Suggested, in priority order: (1) block `/api/v1/admin` and `/admin` on hosts other than
  the admin host and `m.renoda.app` (edge copy of the Caddy rule; by D1 the mobile host is an exception, with its own rules in the mobile document);
  (2) block `/docs` on hosts other than admin; (3) managed challenge on `POST /api/v1/auth/register-vendor`
  once partner is public; (4) optional: admin host only from Türkiye. Keep one spare.
- **Cache rules.** (1) Hostname `admin.renoda.app` → bypass cache for everything. (2) Any host, path starts with
  `/api/` or `/docs` → bypass cache. Admin exports end in `.csv` under `/api/`
  (`apps/web/src/pages/admin/AdminAuditLogPage.tsx:69`, `AdminVendorsPage.tsx:97`), a file type Cloudflare
  treats as static, so the explicit bypass removes any doubt. `/assets/*` keeps its immutable caching
  (`infra/Caddyfile.tunnel:110-111`); cache keys include the host, so surfaces do not share entries.
- **TLS.** Universal SSL covers the apex and first-level names, so `partner.` and `admin.` need nothing
  (mode Full (strict) and Always Use HTTPS are already on, `docs/ops/deploy-ai-server.md:36`). Minimum TLS 1.2.
  HSTS with `includeSubDomains` can be enabled once the founder confirms every `*.renoda.app` name is HTTPS-only;
  no preload yet.

### 4.6 Staging

None exists today. Two options (D5):

- **A (recommended now): no separate stack.** Phases are tested locally on `localhost`, `partner.localhost` and
  `admin.localhost` (Chromium and Firefox resolve `*.localhost` to the local machine; Playwright runs Chromium), and stage 1 of 4.3 is the dark launch
  on the real hosts behind Access.
- **B: a second Compose project on the ai-server** (own database, own volumes, own tunnel routes), all hosts
  behind Access. Use **first-level names**: `staging.renoda.app`, `partner-staging.renoda.app`,
  `admin-staging.renoda.app`, `m-staging.renoda.app`. Names like `partner.staging.renoda.app` are not covered by
  Universal SSL and would need the paid Advanced Certificate Manager (Cloudflare docs, checked 2026-11-30). The
  surface map grammar already takes any host names. Cost: memory and disk on a machine that also trains models.

### 4.7 What the founder clicks (in this order)

1. **Access → Applications:** create "Renoda Admin" for `admin.renoda.app` (admin e-mails only); create
   "Renoda Partner" for `partner.renoda.app` (invited list) unless D2 says public.
2. **Tunnel → public hostnames:** add `partner.renoda.app` → `HTTP web:80` and `admin.renoda.app` →
   `HTTP web:80`; on the admin route turn on Protect with Access.
3. **R2 → bucket `renoda-demo` → CORS:** add `https://partner.renoda.app` and `https://admin.renoda.app` to the
   allowed origins (methods `GET`, `HEAD`), next to the two existing ones.
4. **Caching → Cache Rules** and **Security → WAF**: the rules in 4.5.
5. On the server: add the new lines to `infra/.env.production` (the example file lists them after P4) and run
   the deploy. This step can be done by whoever deploys.
6. Before inviting a new admin: add their address to the "Renoda Admin" Access policy.
7. Check: open each host in a private window; the admin host must show the Access prompt first.

Resend and e-mail routing need no change (links change, sender does not).

---

## 5. Mobile

- **Deep links.** Only custom schemes exist, so nothing breaks. When universal links are introduced, serve
  `apple-app-site-association` and `assetlinks.json` on `renoda.app` only, for consumer paths (`/p/*`, `/v/*`,
  `/share/*`). Never on the partner or admin host.
- **The app keeps one origin, `m.renoda.app`.** The vendor tabs, the vendor panel WebView and the editor
  continue to work with no app release, provided the mobile host is the `app` surface and gets no redirects
  (section 4.2). Pointing the WebView at `partner.renoda.app` instead was considered and rejected: it needs a
  second origin in the app's trust model (`apps/mobile/src/panel/PanelWebView.tsx:20`), an app release, and it
  cannot pass Access while the partner host is invite-only.
- **Vendor sign-up in the app.** The native screen stays closed by Caddy as today. A "Satıcı ol" entry in the
  app that opens `partner.renoda.app` in the system browser (`expo-web-browser` is already a plugin,
  `apps/mobile/app.config.ts:41`) is phase P9. Keeping plan purchase out of the app also avoids the app stores'
  in-app purchase rules; re-check those rules before paid plans go live.
- **Admin and vendor sign-in in the app (D1).** Both stay. The admin tabs, the admin panel WebView and the
  native `GET /api/v1/admin/me` call keep working on the `app` surface. How that door is protected without
  Access is designed in [mobile-admin-vendor-access.md](mobile-admin-vendor-access.md) (phases M1 to M7).
  Until M1 and all of M2 (M2a, M2b and M2c) are live it is protected by the password alone.
- **E-mail links** for vendors open the partner site in the phone's browser, not the app. Acceptable.

---

## 6. SEO, analytics, legal pages per origin

| | consumer | partner | admin |
| --- | --- | --- | --- |
| Indexing | by `SEO_INDEXING` at launch (`env.schema.ts:36`) | landing page indexable at vendor launch; panel and auth pages never | never (`noindex` header, `Disallow: /`, behind Access) |
| Canonical / sitemap | `WEB_PUBLIC_URL` (unchanged) | canonical = partner landing; no sitemap needed for one page | none |
| Title / description | as today | own title and description for the landing and auth pages (set per surface in the client; `apps/web/index.html` stays one file) | "Renoda Admin", no description |
| Analytics | none today | none today | **never** |

- **Duplicate content.** All hosts serve the same SPA shell. The `noindex` header on partner (until launch) and
  admin, the per-surface 404s for consumer paths, and consumer canonicals prevent the storefront from being
  indexed under another host.
- **Analytics.** The web app loads no analytics script today. If one is added (D8): cookieless, separate site
  entries for consumer and partner, never on admin, and added to the privacy notice first.
- **Legal texts.** Exists: consumer KVKK notice and four consent texts, all drafts
  (`packages/legal/index.json`, source draft `docs/legal/kvkk-aydinlatma-metni-taslak.md`), shown at `/privacy`
  (`apps/web/src/router.tsx:123-124`). Vendor sign-up records the same `PRIVACY` consent as a consumer
  (`apps/api/src/auth/auth.service.ts:119`). Missing:

  | Origin | Needed | Status |
  | --- | --- | --- |
  | consumer | KVKK notice (final), terms of use, cookie notice (only strictly necessary cookies today) | notice is a draft; others missing |
  | partner | vendor KVKK notice (company representatives' data), vendor agreement (listing rules, fees, suspension, appeal), commercial e-message consent for marketing mail, company identity block (name, registry, address) once incorporated | all missing |
  | admin | none public; an internal acceptable-use note is enough | n/a |

  The versioned legal package already supports several document types with hashes and effective dates; P8 adds
  `VENDOR_PRIVACY` and `VENDOR_TERMS` types and records their acceptance at vendor sign-up. The texts themselves
  need a lawyer. Public vendor sign-up should not open before they are final (links D2 and D9).

---

## 7. Migration plan

Rules for every phase: flags default to off; with flags off the behaviour is byte-for-byte today's; one phase
is one reviewable PR sized for one Opus-medium agent session; no phase edits `.env` files with secrets.

**Interaction with `fix/remove-default-admin-password`.** It was merged to `main` as PR #193 (51a610d1b) on
2026-11-30, after this plan's base commit; this plan's branch does not contain it and touches none of its
files. That branch edits `apps/api/src/config/env.schema.ts`,
`.env.example`, `infra/.env.production.example`, `.github/workflows/ci.yml` (the step that checks
`.env.example` covers the CI env), `README.md`, both deploy docs, `apps/api/src/bootstrap/admin.ts` and the
login helpers of the browser and mobile test suites (new `apps/web/e2e/seedAccounts.ts`,
`apps/mobile/e2e/web/seedAccounts.ts`). Phases P2, P3a, P3b and P4 touch the same env files and docs: **start them
from a base that contains that branch** (or rebase onto it), add every new variable to `.env.example` so the CI
coverage step passes, and make new browser tests sign in through `seedAccounts.ts` instead of typed passwords.
This plan changes nothing in seed or bootstrap. One functional link: the admin created by the bootstrap and the
`ADMIN_EMAIL` recipient will receive links to the admin host after stage 2, so that address must be on the
Access list.

**How tests run.** Unit tests (vitest) and the API integration suite run in CI. Playwright does not
(`.github/workflows/ci.yml:165`): each phase lists the command to run locally and the PR description must
paste the result. A new config `apps/web/playwright.surfaces.config.ts` (the repo already has one config per
special suite) starts its own Vite server with `VITE_SURFACE_HOSTS` set for `localhost`, `partner.localhost` and
`admin.localhost` and a proxy that sets `X-Renoda-Surface`.

### Phases

| # | Phase | Scope | Main files | Flag (default) | Automated tests | Rollback |
| --- | --- | --- | --- | --- | --- | --- |
| P0 | Decisions | **Done 2026-11-30** (see "Founder decisions" at the top) | this document | n/a | n/a | n/a |
| P1 | Web: surface module and route split, no behaviour change | `resolveSurface`, `surfaceUrl`; split `router.tsx` into per-surface modules; lazy panel modules; `all` equals today | `apps/web/src/surface/*`, `apps/web/src/routes/*`, `apps/web/src/router.tsx`, `apps/web/src/main.tsx` (the build arg that feeds the flag into the image is added in P4, so P1 touches no infra file) | `VITE_SURFACE_HOSTS` (unset = `all`) | unit: host map parsing; route table of `all` equals a recorded list of today's paths; per-surface tables match section 2.2; a build test that the consumer entry chunk has no admin page module. Existing Playwright suite unchanged and green | revert the PR |
| P2 | API: public URL per audience in mail | `PARTNER_PUBLIC_URL`, `ADMIN_PUBLIC_URL` (default = web); `MailService` picks the base per section 3.6 | `apps/api/src/config/env.schema.ts`, `app-config.service.ts`, `apps/api/src/mail/mail.service.ts`, callers that know the recipient role, `.env.example`, `infra/.env.production.example` | the two URLs (unset = today) | unit: every mail method, base per role, default equals today; `env.schema.spec.ts` | unset the URLs |
| P3a | API: surface context and role rule | read `X-Renoda-Surface`; rule in the guard and in `issueTokens`; `WRONG_SURFACE`; registration, invite, reset and verify endpoints bound to their surface; `APP_SURFACE_ADMIN` | `apps/api/src/common/surface.ts` (new), `apps/api/src/auth/guards/jwt-auth.guard.ts`, `apps/api/src/auth/auth.service.ts`, `auth.controller.ts`, `env.schema.ts`, `.env.example` | `SURFACE_ENFORCEMENT` (`off`) | unit: role by surface matrix, fail-closed on a missing header. API integration (CI): new `apps/api/test/surfaces.e2e.ts` covering login, refresh, register, invites and an admin route on each surface in `enforce`, plus one run in `off` proving no change | `SURFACE_ENFORCEMENT=off` |
| P3b | API: CORS per surface and Origin check | CORS as a function of the surface; `ASSET_CORS_ORIGINS` for the bucket rule; Origin check on cookie refresh and logout | `apps/api/src/main.ts`, `apps/api/src/storage/storage.service.ts`, `apps/api/src/auth/auth.controller.ts`, `env.schema.ts`, `.env.example` | same switch; `ASSET_CORS_ORIGINS` unset = today | unit: allow-list per surface; API integration: preflight per surface, cookie refresh with a foreign `Origin` refused in `enforce`, body-token refresh (native app) unaffected | `SURFACE_ENFORCEMENT=off`, unset `ASSET_CORS_ORIGINS` |
| P4 | Infra: Caddy host rules, compose, dev proxy, docs | section 4.2; the `VITE_SURFACE_HOSTS` build arg; dev proxy header in `vite.config.ts`; env examples; deploy doc section for the three hosts and the founder checklist | `infra/Caddyfile.tunnel`, `infra/Caddyfile` (comment), `infra/docker-compose.tunnel.yml`, `infra/docker/web.Dockerfile`, `infra/.env.production.example`, `apps/web/vite.config.ts`, `docs/ops/deploy-ai-server.md`, `infra/test/surface-matrix.sh` (new) | `PARTNER_HOST`, `ADMIN_HOST`, `SURFACE_DEFAULT`, `MOBILE_SURFACE`, `APP_ADMIN`, `LEGACY_PANEL_REDIRECTS` (all unset) | `caddy validate` with the settings unset and set; `surface-matrix.sh` starts Caddy with a stub upstream and checks status and the forwarded header for every row of tables 2.2 and 2.3 with `curl -H Host:`. **It has a block with every setting unset that must match today on both hosts, including `/admin`, `/vendor` and `/api/v1/admin/me` on the mobile host.** Runs locally and on the server; optional CI job (the runner has Docker) | unset the settings, redeploy |
| P5 | Web: partner surface | vendor landing, vendor application form without free or trial wording, partner login and password pages, `/vendor-invite`, "Satıcı ol" link on the consumer register page, `WRONG_SURFACE` message, cross-surface links and logout targets through `surfaceUrl` | `apps/web/src/routes/partner.tsx`, `apps/web/src/pages/partner/*` (new), `RegisterChoicePage.tsx`, `LoginPage.tsx`, `apps/web/src/auth/RequireAuth.tsx` (role redirects), `VendorSubmittedPage.tsx`, `VendorInvitePage.tsx`, `VendorLayout.tsx`, `ThreadPage.tsx`, `apps/web/src/i18n/locales/*.json` | needs P1; active only where the surface is `partner` | vitest component tests; Playwright (surfaces config): hand-off link carries only `lng` and `src`; sign-up on `partner.localhost`; vendor login on `localhost` shows the hint and no session; consumer paths 404 on partner | revert; with flags off the pages are unreachable |
| P6 | Web: admin surface | admin login page (no register link), password pages, `/admin-invite`, `/` → `/admin`, Access-expiry reload in the API client, logout target | `apps/web/src/routes/admin.tsx`, `apps/web/src/pages/admin/AdminLoginPage.tsx` (new, separate from `LoginPage` so P5 and P6 do not collide), `apps/web/src/api/client.ts`, `AdminLayout.tsx` | needs P1; active only where the surface is `admin` | vitest: the reload handler; Playwright: admin signs in on `admin.localhost`; the same credentials on `localhost` get the generic error; `/admin` on `localhost` is not found once `default=consumer` | revert |
| P7 | Vendor plan default (D3) | D3 = application only: a non-public default plan with zero listings for self-registered vendors (no plan is promised, the account waits for approval), `vendor_free` kept for imported/platform vendors only, the plan page and the public plan list hide the free plan | `apps/api/src/bootstrap/plans.ts`, `apps/api/src/auth/auth.service.ts` (`registerVendor`; after P3a), vendor plan page and its API | plan data, applied by the bootstrap CLI | bootstrap spec; API integration: a new vendor gets the application plan; importer check still passes | bootstrap is create-only; revert the default flag in data |
| P8 | Legal and SEO per origin | `VENDOR_PRIVACY`, `VENDOR_TERMS` document types and consent at vendor sign-up; partner `/privacy`, `/terms`; per-surface title and meta (robots per host is Caddy's, in P4) | `packages/legal/*`, `apps/api/src/users/consents*`, `apps/api/src/auth/auth.service.ts` (`registerVendor`; after P7), `apps/web/src/routes/partner.tsx` and partner pages (after P5) | texts stay `draft` until the lawyer signs off | `packages/legal` tests; API integration: consent rows for a vendor sign-up; vitest: title and meta per surface | revert; drafts are not shown as final |
| P9 | Mobile | "Satıcı ol" opens the partner site in the system browser. Nothing is removed from the app (D1); admin and vendor sign-in hardening is phases M1 to M7 of the mobile document | `apps/mobile/src/app/auth/register/index.tsx` | app build | jest tests next to `apps/mobile/src/__tests__/panelWebView.test.tsx`; Maestro flow for the link | previous app build |
| F1 | Founder: Cloudflare (stage 1) | section 4.7 steps 1 to 4, then env + deploy | Cloudflare dashboard, `infra/.env.production` | stage 1 settings | `surface-matrix.sh` against the live hosts (with an Access service token or from a signed-in browser); manual private-window check | remove the env lines, redeploy; hostnames may stay |
| S1 | Switch-over (stage 2) | set stage 2 settings; watch `log` output for a week before `enforce`; announce to vendors that the address changed | `infra/.env.production` | stage 2 settings | matrix script; the Playwright surfaces suite against the live hosts with `E2E_BASE_URL` | stage 1 settings, redeploy |
| P10 | Hardening and clean-up | `__Host-` cookie with dual read; optional API-side Access token check; remove legacy routes and redirects after the windows in D6; optional staging stack (D5) | `auth.controller.ts`, `users.controller.ts:178`, Caddy, router modules | per item | unit and API integration for the cookie migration (old cookie still refreshes once, then only the new one) | per item |

### Order and parallelism

Three tracks. Inside a track the phases share files and run in order; the tracks run side by side.

```
P0 (decisions)
 ├─ Web track:   P1 ──┬─ P5 ─┐
 │                    └─ P6 ─┴─ P8 (web part)
 ├─ API track:   P2 ─ P3a ─┬─ P3b
 │                         └─ P7 ─ P8 (API part)
 ├─ Infra track: P4
 ├─ Mobile:      P9 (ships with the next app build, not a blocker)
 └─ Phone access (mobile document): M1, M2a after P3a ─ M2b after P5/P6 ─ M2c, M3 ... M7

P1 + P3a + P3b + P4 deployed with flags off ─ F1 (stage 1) ─ [M1 + M2a + M2b + M2c live] ─ S1 (stage 2) ─ P10
```

- **Parallel from the start: P1, P2 and P4** (three agents; no shared source file).
- **The API track is sequential** because `apps/api/src/auth/auth.service.ts` and `env.schema.ts` are edited by
  P2 (callers of the mailer), P3a (`issueTokens`, login), P7 and P8 (`registerVendor`). P3b can run beside P7.
- **P5 and P6 in parallel after P1** (separate route modules, separate login pages). P8's pages need P5's
  route module; its API part needs P7.
- **Shared text files:** `.env.example` and `infra/.env.production.example` are touched by P2, P3a, P3b and P4.
  In the production example, P4 owns the "Compose / Cloudflare" block (`infra/.env.production.example:5-24`)
  and the API phases own the "Runtime" block (from `:26`), each adding lines at the end of its block.
  `infra/docker-compose.tunnel.yml` and `infra/docker/web.Dockerfile` belong to P4 only.
- F1 needs P1, P3a, P3b and P4 deployed (flags off); S1 needs everything except P9 and P10, **plus
  M1 and all of M2 (M2a, M2b and M2c) of the mobile document** (reduced admin toolbox and short sessions on the
  phone, second factor for admins on web and phone). P7 and P8 do not
  block the split itself, but they do block opening vendor sign-up to the public (D2, D3, D9).

### What "zero downtime" means here

No URL stops working at any step: old panel URLs redirect, mail links in flight keep resolving, and every
stage is reversible by settings. Each deploy still recreates the containers as it does today
(`infra/deploy.sh:41-42`), with the same short interruption as any deploy; this plan adds none beyond that. At
switch-over, vendors and admins sign in once more on their new host (sessions are deliberately not shared);
consumers notice nothing.

---

## 8. Risks and open decisions

### Risks

| Risk | Why | Mitigation |
| --- | --- | --- |
| Access on admin is bypassed through another host | one API behind every hostname | Caddy 404 for the admin API on the consumer and partner hosts; role rule in the API; edge WAF copy. The mobile host stays open to admins by D1: second factor, short sessions, reduced toolbox and attestation per the mobile document; password only until M1 and M2 are live |
| The phone app's panels break | redirects or 404s applied to the mobile host | mobile host is its own `app` surface; matrix test has rows for it; no redirects there |
| A script on one surface reaches another surface's session | same-site siblings, one credentialed CORS list | per-surface CORS (empty in prod), Origin check on cookie endpoints, `__Host-` cookie |
| 3D files fail to load in the panels on the new hosts | bucket CORS lists two origins and is edited by hand | founder step 3; `ASSET_CORS_ORIGINS`; a checklist line in the deploy doc |
| Mail links point at the wrong host or an expired redirect | twelve link builders | P2 unit tests per mail; redirects outlive the longest token |
| An invited admin cannot open the invite | Access list not updated | checklist step 6; the invite screen in the admin console shows a reminder |
| Settings drift between Caddy, web build, API and Cloudflare | four places | one section in the env example, the matrix script, stage table 4.3 |
| Vendors are confused by the new address | bookmarks, old mails | 90-day redirects, a banner on the vendor login during the window, one announcement mail |
| Free-plan promise leaks into the partner pages | current copy and default plan | P5 copy review, P7 |
| The two Caddyfiles drift further | only the tunnel file is live | explicit comment and doc note; unify when a VPS deploy becomes real |
| Cloudflare plan limits (one rate rule, five WAF rules on Free) | not verified which plan the zone is on | app-level limits remain primary; rules listed in priority order |
| Single machine | unchanged by this plan | out of scope |

### Decisions for the founder (answered 2026-11-30; the answers are recorded at the top)

| # | Decision | Options | Recommendation | Answer |
| --- | --- | --- | --- | --- |
| D1 | Admin console inside the phone app | (a) remove: admin only on `admin.renoda.app`; (b) keep on `m.renoda.app` with password only | **(a)**. Otherwise Access protects one door of two. | Neither: admin and vendor sign-in stay in the app; see the mobile document |
| D2 | Is `partner.renoda.app` public from day one? | (a) invite-only behind Access until launch; (b) public now | **(a)**. `renoda.app` itself is still invite-only, and vendor legal texts do not exist yet | (a) |
| D3 | Vendor sign-up before incorporation ("no free plan, no trial") | (a) application only: account is created and waits, no plan is promised, zero listings until a paid plan; (b) waiting list form only, no account; (c) keep the free starter plan | **(a)**. Needs P7 because the code gives every new vendor the free plan today | (a) |
| D4 | Same e-mail for a consumer and a vendor account | (a) no, a vendor uses a separate business address (today's behaviour); (b) allow both on one address | **(a)**. (b) changes the account model and is a project of its own | accepted |
| D5 | Staging | (a) local tests plus dark launch behind Access; (b) a staging stack with `staging.`, `partner-staging.`, `admin-staging.` names | **(a)** now; (b) when a second machine or a VPS exists | accepted |
| D6 | How long old addresses redirect | vendor: 30 / 90 / 180 days; admin: 14 days then 404 | **90 days** for vendor, **14 days** for admin | accepted |
| D7 | Admin Access login | one-time code by e-mail (as today) or Google login; session 12 or 24 hours; who is on the list | one-time code, **12 hours**, only people who administer | accepted |
| D8 | Analytics | none; or cookieless analytics on consumer and partner landing | **none until launch**, then cookieless; never on admin | accepted |
| D9 | Vendor legal texts | lawyer drafts the vendor agreement and vendor KVKK notice before public vendor sign-up | **yes, before D2 flips to public** | accepted |
| D10 | "Satıcı ol" opens in | same tab; new tab | **same tab** (simpler on phones; the back button returns) | accepted |

### Engineering decisions recorded here (no founder input needed)

- One build, surface per host (ADR-001). Path prefixes `/vendor` and `/admin` stay.
- No shared session, no shared cookie domain, no cross-surface CORS, no `api.` host.
- Surface comes from a proxy-set header, fail-closed when enforcement is on.
- Admin identity is never hinted at on the consumer and partner surfaces.
