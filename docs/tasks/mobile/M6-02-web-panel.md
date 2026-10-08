# M6-02 — Web panel: `/vendor/*` and `/admin/*` inside the app (authenticated WebView)

Status: open

Branch `feature/mobile-m6`, after M6-01. PRs #10 (vendor portal) and #12 (admin panel) are merged into `main` and
`main` is merged into this branch. Read `docs/tasks/mobile/M6-00-plan.md` first; its decisions apply (hybrid:
desk-heavy screens open the web page in the app).

## Why

The M6-01 shells only have placeholders. Every vendor and admin function already exists on the web. Until the native
screens (M6-03…07) exist, and for the screens that stay web-only by decision, the app opens the web pages inside an
authenticated WebView, so the user never has to sign in again in a browser.

## Today (verified — read these first)

- Embed protocol (web ↔ app): `apps/web/src/embed/protocol.ts` (copy in `apps/mobile/src/editor/protocol.ts`), embed
  startup `apps/web/src/embed/bootstrap.ts`, host detection `apps/web/src/embed/host.ts`.
  - `isEmbedded()` is true inside react-native-webview (`window.ReactNativeWebView`) and in a trusted iframe on Expo
    web (`?host=app-web`).
  - `bootstrapEmbed()` runs in `main.tsx` for **every** route: it clears any stored token, takes `accessToken` from
    `window.__KEYIF_HOST__` or an `auth/token` message, and never calls `/auth/refresh` itself (it sends
    `auth/refresh` to the app).
  - The messages `ready`, `auth/refresh`, `nav {path,state}`, `auth/token`, `host/back`, `locale`, `error` already
    exist.
- Mobile editor bridge: `apps/mobile/src/editor/bridge.ts` (`createWebViewTrust(allowedOrigin)`, origin checks,
  `mapWebPathToRoute`, `BUILT_ACTIONS`), `useEditorBridge.ts`, `src/app/editor/[designId].tsx`. Refresh tokens never
  enter the WebView; only the native side refreshes. Study how it injects the token after `ready`, handles
  `auth/refresh`, Android back, and `onContentProcessDidTerminate`.
- Expo web QA uses an iframe (`host=app-web`); the editor already works that way in `e2e/web`.
- Web layouts: `apps/web/src/layouts/VendorLayout.tsx` (header + fixed bottom nav + `VendorAccessProvider`),
  `AdminLayout.tsx`. Routes: `apps/web/src/router.tsx` (`/vendor/*` ≈ line 237, `/admin/*` ≈ line 372). Vendor and
  admin accounts are redirected to `/vendor` or `/admin` by the web guards; customers cannot open them.
- M6-01 shells: `src/app/(vendor)`, `src/app/(admin)`, `src/account/RoleOverview.tsx` and `RoleMore.tsx`. The Overview
  "web panel" button currently opens the system browser (and lands on `/login`, because the browser has no session).
- Config: `src/config.ts` (`WEB_URL`). Web origin allowlist helper: `createWebViewTrust`.
- Metro prints a warning for `app/(admin)/_layout` about a custom Layout Route children. Find the cause and fix it as
  part of this task.

## What to build

### Mobile
1. **`PanelWebView`** (shared by both roles; reuse and generalize the editor bridge pieces, no copy-paste of the whole
   hook):
   - Props: `path` (starts with `/vendor` or `/admin`), a title.
   - Loads `${WEB_URL}${path}`.
   - Only the web origin may own the bridge. A role may only load **its own prefix**: vendor `/vendor/**`, admin
     `/admin/**`. A path outside the prefix is rejected before loading.
   - Token handling like the editor: after `ready`, send `auth/token`; answer `auth/refresh` with a fresh token from
     the session (native refresh only); `accessToken: null` when signed out. Also send `locale` and react to language
     changes.
   - Navigation:
     - Inside the same prefix: stays in the WebView, with the web history. Android hardware back and the app's back
       button go back in the web history first, then leave the panel.
     - A `nav` message to a path outside the prefix (for example a link to the customer site) or a link to another
       origin: do not navigate in the WebView. External `http(s)` links open in the system browser; other paths are
       ignored.
   - States: loading, offline/error with retry, content process crash → reload, 401/expired session handled by the
     session layer as usual.
   - Safe areas: the web page owns its content; the app's header owns the status bar area.
2. **Routes:** `(vendor)/panel` and `(admin)/panel` (non-tab screens, tab bar hidden) taking `path` as a query
   parameter. Header with a back button and the page title. Validate the parameter (allowlist by role).
3. **Entry points** (replace the browser button on the Overview screens):
   - A "Web tools" section on each Overview with a list of links into the panel. Use the plan map in
     `M6-00-plan.md`. Verify the real paths in `apps/web/src/router.tsx`.
     - Vendor: product editor, CSV import, campaigns, store profile and locations, team and settings, 3D lifecycle
       and support, review analytics, analytics and performance, account decision and appeal, plan and quota.
     - Admin: 3D model review, anchors/fixtures, proxy meshes, categories, home showcase, admin team and roles,
       policies, settings, plans and limits, costs, platform analytics, audit log export.
   - "Open the full web panel" button → `/vendor` or `/admin`.
   - Deep link `keyif://vendor-panel?path=…` / `keyif://admin-panel?path=…` for vendor/admin only (invite and
     notification use). Customers and guests are ignored.
4. **Expo web QA:** the panel works as an iframe on the Expo web build with `host=app-web`, so Playwright can test it
   (the editor already does).
5. i18n tr/en; accessibility (header roles, labels, 44 pt targets).

### Web (cross-team change — keep it minimal and isolated, announce in the PR)
6. In embed mode only, `VendorLayout` and `AdminLayout` do not render their own top header and bottom nav (the app
   owns the chrome); everything else is unchanged. Not embedded: no change at all. Add a unit test for both modes.
7. In embed mode, the web's "log out" and links that leave `/vendor` or `/admin` post a `nav` or `error` message to the
   host instead of navigating, as the editor already does. Reuse the existing helpers.
8. No change to routes, API or auth logic. If a page needs more (for example a download link), list it under "Known
   limits" instead of changing the page.

## Known limits to verify and document in the PR

- File downloads (CSV exports) and file pickers inside the WebView. Report what works on iOS and Android (photo
  upload for product media, appeal documents, CSV import are the important ones). Do not build workarounds in this
  task. List what fails.
- MapLibre (store locations) inside the WebView.

## Tests

- jest: path allowlist per role (including traversal and encoded variants such as `/vendor/../rooms`,
  `//evil.example`, `https://…`, `/vendoritems`), message handling, back handling, deep-link validation, screen
  rendering per role.
- Web: unit test for layouts in embed and non-embed mode.
- Mobile web e2e (iframe):
  - the seeded approved vendor opens `/vendor/products` in the panel and sees the products list, with no duplicated
    header or bottom nav;
  - the seeded admin opens `/admin/settings/policies` in the panel;
  - a customer cannot reach the panel routes;
  - a path outside the prefix is rejected.
- Maestro: a smoke flow on the iOS simulator that opens the vendor panel and checks that the page loaded.

## Out of scope

Native vendor and admin screens (M6-03…07), download/upload workarounds, the room-sharing feature, any API change.

## Verify

mobile eslint / typecheck / jest / full `test:e2e:web`, web unit tests and typecheck for the touched files,
`expo export --platform ios|android|web`, Maestro on the booted iOS simulator (Metro `http://localhost:8081`). Do not
restart servers in the `keyif:servers` tmux session. Do not commit. Report files, test output, the known-limits
results and what to check by hand on the phones (vendor on the S24, admin on the iPhone).
