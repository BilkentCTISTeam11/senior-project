# M6-02 — Web panel: `/vendor/*` and `/admin/*` inside the app (authenticated WebView)

Status: open (revised after an architecture review, see "Review corrections" at the end)

Branch `feature/mobile-m6`, after M6-01. PRs #10 (vendor portal) and #12 (admin panel) are merged into `main` and
`main` is merged into this branch. Read `docs/tasks/mobile/M6-00-plan.md` first; its decisions apply (hybrid:
desk-heavy screens open the web page in the app).

## Why

The M6-01 shells only have placeholders. Every vendor and admin function already exists on the web. Until the native
screens (M6-03…07) exist, and for the screens that stay web-only by decision, the app opens the web pages inside an
authenticated WebView, so the user never signs in again in a browser.

## Today (verified — read these first)

**Web embed:**
- `apps/web/src/embed/protocol.ts` (copy in `apps/mobile/src/editor/protocol.ts`):
  - Host → web: `auth/token`, `host/back`, `locale`, `error`.
  - Web → host: `ready`, `auth/refresh`, `nav {path,state}`, `editor/state`, `perf`, `error`.
  - These are only the schema. Today **only the editor** posts `ready` and answers `host/back`: `EmbeddedEditor` in
    `apps/web/src/embed/EmbedHost.tsx` (≈ lines 74–114). `EmbedHost` wraps only `/editor/:designId`
    (`router.tsx` ≈ 205–215).
- `bootstrapEmbed()` (`embed/bootstrap.ts`, called from `main.tsx`) runs for every route:
  - it clears the stored token;
  - it takes `accessToken` from `window.__KEYIF_HOST__` or an `auth/token` message and the locale;
  - it never calls `/auth/refresh`: the web `api` / `apiUpload` / `apiDownload` ask the host (`requestHostRefresh`).
- `isEmbedded()` (`embed/host.ts`) is true in react-native-webview and in a trusted iframe with `?host=app-web`
  (Expo web QA).
- `/vendor/*` (`router.tsx` ≈ 233) and `/admin/*` (≈ 368) are wrapped in `RequireRole`. With no principal it renders
  `<Navigate to="/login">` (`RequireAuth.tsx` ≈ 32).
- The web store persists the access token in localStorage (`auth/auth.store.ts`, key `keyif.auth`). `decode()` returns
  null for an expired token. Access tokens live 15 minutes.
- `client.ts` ≈ 20–25 clears the store on `ACCOUNT_SUSPENDED`, `ADMIN_DISABLED` and `VENDOR_MEMBERSHIP_ENDED`;
  `RequireRole` then redirects to `/login`.
- Layouts `layouts/VendorLayout.tsx` and `AdminLayout.tsx`:
  - each has a header (with the only sign-out button, ≈ 96–105 / 48–57), a fixed bottom nav and `pb-32` padding for
    that nav (≈ 110 / 60);
  - admin nav items are filtered by `me.areas` (`admin/nav.ts`, `AdminBottomNav`).
- `lib/openLater.ts` (used by VendorAppealPage, VendorDocumentsCard, AdminQueuePage) opens a window first, then sets
  its URL.
- Downloads use blobs: `apiDownload` (`client.ts` ≈ 159–185), VendorInquiriesPage ≈ 67, VendorProductReviewsPage ≈ 69,
  AnalyticsParts ≈ 227, `stock.api.ts` ≈ 186–198. `downloadImportTemplate` has no 401 refresh.
- `/auth/logout` revokes only the refresh token it receives (`auth.service.ts` ≈ 363–372). The WebView has none, so it
  cannot revoke the app's session.

**Mobile:**
- Editor bridge: `src/editor/bridge.ts` (`createWebViewTrust`, regex `originOf` because Hermes `URL` support is
  partial, `webViewNavigation`, `mapWebPathToRoute`, `BUILT_ACTIONS`), `useEditorBridge.ts`.
- `src/app/editor/[designId].tsx` (native):
  - injects the token **before** content load (≈ 111) and uses `sendTokenOnReady: false`;
  - sets `originWhitelist={[webOrigin]}` (≈ 114) and `setSupportMultipleWindows={false}` (≈ 120).
- `[designId].web.tsx` (iframe QA) sends the token after `ready` (`sendTokenOnReady: true`).
- `useEditorBridge` is editor-bound: dirty-state leave, `mapWebPathToRoute`, close goes to `/rooms`.
  `src/__tests__/editorBridge.test.ts` covers it.
- M6-01:
  - Shells: `src/app/(vendor)`, `src/app/(admin)`, `src/account/RoleTabs.tsx`, `RoleOverview.tsx` (≈ 23 opens the
    system browser) and `RoleMore.tsx`.
  - Root Stack role guards: `src/app/_layout.tsx` ≈ 57–62 (`Stack.Protected guard={role === …}`).
  - A file inside a Tabs group becomes a tab. Two groups' files with the same name resolve to the same URL; M6-01
    hit this with `/more` and renamed the files to `vendor-more` / `admin-more`.
- Metro warning for `app/(admin)/_layout`: caused by `RoleTabs.tsx` ≈ 15
  `{vendor ? <Tabs.Screen name="inbox" …/> : null}`. expo-router warns on any non-Screen child, including `null`. Build
  the children without null entries.

## Decisions for this task (made by the orchestrator, see the PR)

- **Downloads and signed-document opening** are a known limit in M6-02 (they do nothing in the WebView). A native
  download/share step is a separate later task.
- **Admin web tools are filtered by `me.areas`** now, the same way the web filters its nav.
- **No `incognito` WebView** (it can wipe Android WebView cookies globally). Instead:
  - the web keeps clearing the stored token on every load (`bootstrapEmbed`);
  - the panel injects a `localStorage.removeItem('keyif.auth')` when it closes;
  - the residual risk (an access token valid for at most 15 minutes, at rest in the WebView's storage) is accepted and
    documented.
- **The API is the real boundary** (the role is in the token). The path allowlist below is defence in depth and UX.

## What to build

### Web (cross-team change — minimal and isolated; announce it in the PR)
1. **`EmbedPanel` route wrapper** (new file next to `EmbedHost`), with `prefix: '/vendor' | '/admin'`, wrapped around
   `RequireRole` for both routes in `router.tsx`. When not embedded it renders its children unchanged. When embedded:
   - posts `ready` once;
   - shows a neutral loading state until a principal exists, so `RequireRole` never redirects a not-yet-authenticated
     embed to `/login`;
   - blocks navigation to any path outside its prefix (`useBlocker`) and posts `nav {path}` instead;
   - answers `host/back`: `navigate(-1)` when there is web history inside the panel, else posts `nav` to close;
   - when the store is cleared by a session-ending error (see `client.ts` codes), posts `nav {path: '/login'}` instead
     of rendering the login page.

   This is the only allowed change to route definitions.
2. In embed mode only, `VendorLayout` and `AdminLayout` do not render their header and bottom nav, and drop the
   bottom padding reserved for the nav. Not embedded: no change. Unit test both modes.
3. No change to pages, API calls, auth logic or downloads.

### Mobile
4. **Extract the shared bridge core** from `useEditorBridge`: token delivery, `auth/refresh` handling with a native
   refresh, locale, message parsing and origin trust. The editor keeps its own behaviour (dirty leave, route mapping)
   and `editorBridge.test.ts` stays green.
5. **`PanelWebView`** (shared by both roles):
   - **Loading:**
     - Loads `${WEB_URL}${path}`.
     - Injects the token before load, as the editor does, and **also** sends `auth/token` and `locale` on every
       `ready`. On a full reload the injected token may be expired, so `ready` always gets a fresh one.
   - **Navigation trust:** use `originWhitelist={['*']}` and decide every navigation in the trust function.
     - The web origin is allowed in the top frame, within the role's prefix.
     - Other http(s) URLs open in the system browser.
     - Everything else is blocked: `file:`, `data:`, `blob:`, `about:` except `about:blank` in sub-frames,
       `javascript:`, `intent:`, `keyif:` and other custom schemes. With the editor's whitelist,
       react-native-webview opens non-whitelisted URLs via `Linking` before the trust function runs.
     - Sub-frames from other origins are blocked.
   - **Windows:** `setSupportMultipleWindows` on, plus `onOpenWindow`: http(s) on the web origin within the prefix
     navigates the panel; other http(s) opens the system browser; anything else is ignored. This keeps `openLater`
     from blanking the panel.
   - **`nav` messages from the web:**
     - a path inside the prefix: ignore (the web already navigated);
     - `/login`: try one native refresh; if it succeeds, send the new token and reload; if it fails, sign out natively
       (the normal session-expired path);
     - `/` or any other path outside the prefix: close the panel.
   - **Back:** Android hardware back and the header back send `host/back`. The web decides whether to go back in its
     history or close.
   - **Errors:** offline or error screen with retry; content process crash → reload.
   - **On close:** inject `localStorage.removeItem('keyif.auth')`.
   - **Messages:** accept them only from the main frame on the web origin (as the editor does); note the residual
     sub-frame risk in the PR.
6. **Path allowlist** (pure function, no `URL`):
   - Accept only `^/(vendor|admin)(/[A-Za-z0-9_-]+)*/?$` with the role's own prefix, plus an optional query of
     `[A-Za-z0-9_=&%-]`.
   - Reject `.` and `..` segments, `%2e`, `%2f`, `%5c`, `\`, control characters, `//`, and prefixes such as
     `/vendoritems` or `/administrator`.
7. **Routes:**
   - Root Stack screens `src/app/vendor-panel.tsx` and `src/app/admin-panel.tsx` (not inside the Tabs groups), each
     inside the existing `Stack.Protected` block for its role in `_layout.tsx`.
   - `path` comes as a query parameter and is validated with item 6.
   - Header: back button and the title of the entry the user tapped (the web does not set page titles), or a generic
     "Vendor panel" / "Admin panel".
8. **Entry points:** replace the browser button on both Overview screens with a "Web tools" section (links into the
   panel) and an "Open the full web panel" button (`/vendor` or `/admin`). Verify every path in `router.tsx`.
   - **Vendor:**
     - products (`/vendor/products`) and new product (`/vendor/products/new`);
     - CSV import, campaigns;
     - store profile and locations;
     - team and settings;
     - 3D models and 3D support;
     - review analytics, analytics and performance;
     - account decision and appeal;
     - plan and quota. This one is temporary: V27 becomes native later.
   - **Admin**, filtered by `me.areas`: 3D model review, anchors/fixtures, proxy meshes, categories, home showcase,
     admin team and roles, policies, settings, plans and limits, costs, platform analytics, audit log.
9. Remove the `null` child in `RoleTabs.tsx` (Metro warning).
10. i18n tr/en; accessibility (header roles, labels, 44 pt targets).

## Known limits (report them in the PR; no workaround in this task)

- **Blob downloads do nothing** (CSV exports, import template). These are the pages listed under "Today".
- **Signed documents** opened with `openLater` or the vendor-review `<iframe>` open in the system browser or not at
  all. Report which.
- **File pickers inside the WebView** (product photos, appeal documents, CSV import): report what works on iOS and
  Android.
- **MapLibre** (store locations) inside the WebView.
- **Android cookies:** RN networking shares the WebView `CookieManager`. The app sends `credentials: 'omit'`, so the
  app session should be safe. Verify once on the S24 that the web's sign-out and other flows do not affect the app
  session.

## Tests

- **Web unit:**
  - `EmbedPanel`: not embedded = passthrough; `ready` posted; loading until a principal exists; blocked
    out-of-prefix navigation posts `nav`; `host/back` behaviour; session-end posts `nav /login`.
  - Layouts in embed and non-embed mode.
- **Mobile jest:**
  - Path allowlist per role, including `\`, `%2e%2e`, `/vendor%2f..`, tab/newline, `/admin/` vs `/administrator`,
    `//evil.example` and `https://…`.
  - Trust decisions for `keyif://admin-panel?…`, `intent:`, `javascript:`, `blob:`, `data:`, sub-frames and other
    origins.
  - `onOpenWindow`, `nav` handling (`/login` refresh-then-signout, `/` close), back, the extracted bridge core, admin
    tool filtering by areas.
  - `editorBridge.test.ts` stays green.
- **Mobile web e2e (iframe):**
  - the seeded approved vendor opens `/vendor/products` in the panel and sees the list with no duplicated header or
    bottom nav;
  - the seeded admin opens `/admin/settings/policies`;
  - a customer cannot reach `/vendor-panel` or `/admin-panel`;
  - a path outside the prefix is rejected;
  - an expired injected token still loads (fresh token on `ready`).
- **Manual or report items, not acceptance gates:** Maestro smoke on the iOS simulator; the known-limits checks on
  the phones.

## Out of scope

- Native vendor and admin screens (M6-03…07).
- Download/upload workarounds and the native download step.
- Panel deep links: invite pages `/vendor-invite` and `/admin-invite` are outside the prefixes and need signed-out
  users, and there are no push notifications.
- Any API change.

## Verify

- mobile eslint / typecheck / jest / full `test:e2e:web`;
- web unit tests and typecheck for the touched files;
- `expo export --platform ios|android|web`.

Do not restart servers in the `keyif:servers` tmux session. Do not commit. Report files, test output, known-limits
results and what to check by hand on the phones (vendor on the S24, admin on the iPhone).

## Review corrections (architecture review, Opus, before implementation)

- Added the web `EmbedPanel` wrapper. Without it the panel never gets `ready` or `host/back`, and `RequireRole`
  redirects to `/login` before the token arrives.
- Token on `ready` also on native, because reloads can inject an expired token.
- Root Stack screens `vendor-panel` / `admin-panel` instead of `(group)/panel`: the shared `/panel` URL clash, and
  files inside Tabs groups become tabs.
- `originWhitelist={['*']}` with explicit trust decisions; `onOpenWindow` for `openLater`.
- Strict path allowlist as a pure function.
- Dropped the logout item (the only sign-out buttons are in the hidden headers) and the deep links. Made Maestro and
  the known-limits checks report items.
- Admin tools filtered by `me.areas`.
- Fixed the cause of the Metro warning.
