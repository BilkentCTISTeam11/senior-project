# M6-02 implementation results — 2026-10-08

Implemented and all M6-02 review fixes applied in `feature/mobile-m6`. No commit. No servers in `keyif:servers` were restarted.

## Implementation

- Shared host bridge handles parsing, token delivery on ready, native-only refresh (coalesced and rate limited),
  locale changes, and stale asynchronous deliveries. Editor retains dirty-leave, route mapping, and performance behavior.
- Role-protected root Stack routes open the native panel or the Expo web QA iframe. Strict Hermes-safe path validation,
  explicit navigation/window trust, header/hardware back, one native login recovery, error/retry/crash recovery,
  and best-effort storage clearing are implemented. No incognito WebView or download/upload workaround.
- Overview Web tools are translated in tr/en; admin tools use `/admin/me` areas. Targets and header labels use the
  existing accessible UI components. Tabs receive a flat array without null children.
- Web cross-team scope is isolated: new `EmbedPanel`, wrapping only the vendor/admin role routes, and embed-only
  hiding of layout headers/bottom navigation and reserved padding. Pages, web auth/API logic, and downloads are unchanged.
- Entry paths were checked against web `router.tsx`. Team is `/vendor/settings`; account decision is `/vendor`;
  3D models starts at `/vendor/products`, whose per-product model action opens `/vendor/products/:id/model`.
- Rebuilt ignored shared package outputs after the main merge. Added `restricted: false` to two existing messaging
  test fixtures to match the merged API schema. No dependency, workspace configuration, API, worker, or package source edits.

## Verification output

| Command/check | Final output |
|---|---|
| Mobile eslint (`src` and `e2e/web`, max warnings 0) | Exit 0 |
| Mobile typecheck | Exit 0 |
| Mobile Jest | `Test Suites: 35 passed, 35 total`; `Tests: 379 passed, 379 total` |
| Editor bridge and security regression tests | Passed in Jest |
| Full mobile `test:e2e:web` | `33 passed (2.4m)` |
| Panel iframe scenarios (inside the full suite) | All 5 passed; vendor products, admin policies, customer guards, path rejection, expired QA bootstrap token + full reload |
| Web unit suite | `Test Files 17 passed (17)`; `Tests 109 passed (109)` |
| Touched web eslint | Exit 0 |
| Web typecheck | Exit 0 |
| `expo export --platform all --output-dir /tmp/keyif-m6-02-reviewed-export` | Exit 0; iOS, Android, web bundles produced |
| iOS simulator Maestro `panel.yaml` | Exit 0; seeded vendor login → product list → header Back → Web tools |
| Root `pnpm typecheck` (after shared package builds) | All workspaces passed |
| Root `pnpm test` | Passed: non-mobile Vitest 250 tests, plus mobile Jest 379 tests |
| Root `pnpm lint` | Failed on untouched API files: one error + four warnings (below) |
| Expo Doctor (initial implementation run; dependencies unchanged) | `20/21 checks passed`; four installed Expo patch versions behind current recommendations |
| `git diff --check` | Passed |

Root lint findings left untouched: `apps/api/src/common/upload-name.ts:7` (`no-control-regex`); unused
`consistent-type-imports` disable directives on line 1 in `messaging.controller.ts`, `messaging.service.ts`,
`vendor-inbox.controller.ts`, and `vendor-inbox.service.ts` under `apps/api/src/messaging/`.

Expo Doctor expected/found: Expo `~57.0.27` / `57.0.26`, constants `~57.0.21` / `57.0.20`, linking
`~57.0.12` / `57.0.11`, router `~57.0.25` / `57.0.24`. Dependencies were not upgraded for this task.

`pnpm why react --depth=10` reports the workspace's three versions (19.2.3 mobile, 19.2.8 web, 19.3.0 Prisma Studio).
Direct resolution from `apps/mobile` confirms React and React DOM 19.2.3. No dependency changes were made.

Earlier verification failures were corrected: invalid spread-child JSX in the tab change, stale shared declarations,
new native-test typing/lint issues, and the expired-token test's intercepted LAN HTML (Chromium private-network
blocking). Final results above supersede those runs. A messaging Jest run emitted an existing React `act` warning;
all assertions passed.

## Known limits and actual results

Physical-phone checks were not run. The iOS simulator smoke proves panel authentication, products, and Back;
it does not establish phone upload, download, document, map, or cookie behavior.

| Limit | Result established here | Still to check by hand |
|---|---|---|
| Blob CSV exports / import template | Unit/native-host tests confirm `blob:` top-level navigation and windows are blocked. No native downloader/share path added. | Tap CSV exports/template on both phones; record no native download/share and whether the current panel stays usable. |
| Signed documents | Trust tests: external http(s) top-level/windows use the system browser; explicit cross-origin iframe requests are blocked when intercepted; Android limitations apply (below); initial `about:blank` new windows are ignored. Same-origin full-document paths outside the panel prefix are prevented from loading and routed through host nav (normal exits close; password opens native; login attempts recovery). | Actual `openLater` document links and admin vendor-review iframe have not been exercised: record **browser**, **inline**, or **no action** for each. |
| WebView file pickers | Existing web inputs retained; no workaround. | iOS and Android results are **unverified**: product photos, appeal documents, CSV file selection/cancellation and successful upload with suitable test data. |
| MapLibre store locations | Existing web page retained. | iOS and Android rendering, pan/zoom, location selection, keyboard and returning to the app are **unverified**. |
| Android cookies/session | Native client/auth requests use `credentials: 'omit'`; shared/third-party WebView cookies disabled; no incognito. | S24 session isolation after closing/reopening panels and normal-web sign-out is **unverified**. |

Accepted residual risks:

- Close-time `localStorage.removeItem('keyif.auth')` injection is **best effort**, including during unmount or a
  content-process crash. It is origin-guarded and a failed injection does not prevent closing. A residual access
  token at rest lasts at most 15 minutes; the next embed load clears previously stored tokens.
- On **Android**, react-native-webview does not intercept the first iframe loads and does not supply `isTopFrame`.
  Cross-origin sub-frames can therefore load despite the requested navigation policy; their `window.open` or
  navigation can open the system browser. Their messages are rejected by origin. Same-origin sub-frame sender
  identity remains a residual bridge risk. Trust-unit results do not establish physical Android frame isolation.
- **Expo web iframe QA mode** clears/overwrites a development web session on the same web origin, since it uses
  the web app's `keyif.auth` localStorage key. This behavior is limited to the QA host; event origin and the exact
  iframe window are checked.

## Review-fix results

All nine implementation items and both documentation items from `M6-02-review-fixes.md` are applied:

1. Android bare-origin messages require a previously verified panel main URL. A bare-origin `ready` received
   before load end is deferred until that URL is verified; it releases no token during the untrusted interval.
   Untrusted origins, same-origin non-panel paths, and password-document sources remain rejected.
2. The native panel bootstrap injects **only locale**, with tokens sent on `ready`. Editor pre-load tokens are
   retained behind an exact-origin guard. Every bootstrap/message/window-navigation/storage-clear injection
   has the same execution-time guard. Panel and editor clear main-document trust on load start.
3. Back closes after 1.5 seconds without nav/load acknowledgement. SPA history changes post in-prefix nav to
   acknowledge Back without closing. Embedded route errors post close; non-embed route errors delegate to
   React Router's existing default error UI. Trusted message-source URLs can have arbitrary query/hash suffixes;
   the entry-path query allowlist remains strict.
4. Both web password routes are excluded from panel entry/trust/navigation. The web wrapper hands them to the
   host, which closes the panel and opens native `/settings/password`, preserving native token adoption.
5. Panel failure/fetch callbacks and the shared bridge core are stable across language changes. Locale delivery
   is separate; the WebView does not remount and an in-flight refresh completes.
6. In-prefix new windows inject guarded `location.assign` on every request, including the same URL.
7. Same-origin full-document exits route through host nav instead of silently blocking.
8. Expo native system-link interception sanitizes vendor/admin panel links to the role's panel root, discarding
   externally supplied path/query/title; internal Web tools navigation retains its validated entry path.
9. Storage cleanup is best effort, with the residual at-rest lifetime documented above.

New real-hook tests cover `usePanelBridge` nav/action wiring, login refresh then native sign-out, error/fail,
Back timeout/acknowledgement/unmount, and language changes during refresh. Native-host tests cover bare-origin
ready/load timing, locale-only guarded bootstrap, `!ready` header/hardware exit with clear before close,
failed clear without trapping, same-URL windows, and language changes without remount. Rendered admin tool rows
are checked for several area sets. Error-element tests cover embed and ordinary-browser defaults.

The expired-token **iframe QA** test now requires a nonempty string token with matching vendor identity/role and
an unexpired `exp`, plus a visible products list after reload; null cannot satisfy it. Actual native locale-only
pre-load injection and guarded editor-token pre-load injection are covered by Jest, not by iframe injection.
The iOS simulator smoke was repeated after the injection change and passed. Android bare-origin behavior is
covered by Jest; no physical Android smoke was run in this review-fix pass.

### Files changed in the review-fix pass

- `apps/mobile/e2e/web/panel.spec.ts`
- `apps/mobile/src/__tests__/editorBridge.test.ts`
- `apps/mobile/src/__tests__/panel.test.ts`
- `apps/mobile/src/__tests__/panelBridge.test.tsx`
- `apps/mobile/src/__tests__/panelWebView.test.tsx`
- `apps/mobile/src/__tests__/roleShell.test.tsx`
- `apps/mobile/src/app/+native-intent.tsx`
- `apps/mobile/src/app/editor/[designId].tsx`
- `apps/mobile/src/embed/bridge.ts`
- `apps/mobile/src/embed/useHostBridge.ts`
- `apps/mobile/src/panel/PanelWebView.tsx`
- `apps/mobile/src/panel/PanelWebView.web.tsx`
- `apps/mobile/src/panel/externalLinks.ts`
- `apps/mobile/src/panel/model.ts`
- `apps/mobile/src/panel/usePanelBridge.ts`
- `apps/web/src/embed/EmbedPanel.test.tsx`
- `apps/web/src/embed/EmbedPanel.tsx`
- `apps/web/src/router.tsx`
- `docs/tasks/mobile/M6-02-results.md`

## Phone checklist

Vendor on S24:

1. Open products/new product, CSV import, campaigns, store/locations, team/settings, 3D models/support,
   review analytics, analytics/performance, account decision/appeal, plan/quota, and the full panel.
2. Check hardware Back through web history, then close; reopen, reload after token expiry, and retry offline.
3. Exercise the file pickers, CSV download limit, signed document links, MapLibre, and cookie/session checks above.
4. Open the password link in web settings: it must open the native password screen. Change only a test account password
   and check that the native session stays authenticated. External panel deep links must open the role root.
5. Normal web sign-out must not end the native session; signing out in app More must end it.

Admin on iPhone:

1. Open policies, model review, placement, proxy meshes, categories, showcase, team/roles, settings, plans,
   costs, analytics, and audit log. Check tool visibility with restricted admin areas.
2. Header Back traverses web history then closes; no duplicated web shell header/bottom nav. Check tr/en,
   VoiceOver header/back labels, text scaling and touch targets.
3. The web password route must open native `/settings/password`; an external panel deep link must open the role root.
4. Exercise vendor signed-document links/review iframe, model upload file picker and audit CSV limit;
   record system-browser vs no-action results. Check offline retry and token-expiry/session-end recovery.

## Evidence

- `/tmp/keyif-m6-02-evidence/vendor-products-ios.png` — visually checked simulator capture.
- `/tmp/keyif-m6-02-evidence/vendor-products-iframe.png` — visually checked vendor iframe capture.
- `/tmp/keyif-m6-02-evidence/admin-policies-iframe.png` — visually checked admin iframe capture.
- `/tmp/keyif-m6-02-reviewed-maestro/2026-10-08_152757/` — Maestro command output and device logs.
- `/tmp/keyif-m6-02-reviewed-export/` — compiled exports for all three platforms.

## Files changed

- `apps/mobile/e2e/maestro/panel.yaml`
- `apps/mobile/e2e/web/panel.spec.ts`
- `apps/mobile/e2e/web/roles.spec.ts`
- `apps/mobile/src/__tests__/editorBridge.test.ts`
- `apps/mobile/src/__tests__/messaging.test.tsx`
- `apps/mobile/src/__tests__/messagingScreens.test.tsx`
- `apps/mobile/src/__tests__/panel.test.ts`
- `apps/mobile/src/__tests__/panelBridge.test.tsx`
- `apps/mobile/src/__tests__/panelWebView.test.tsx`
- `apps/mobile/src/__tests__/roleShell.test.tsx`
- `apps/mobile/src/account/RoleOverview.tsx`
- `apps/mobile/src/account/RoleTabs.tsx`
- `apps/mobile/src/app/+native-intent.tsx`
- `apps/mobile/src/app/_layout.tsx`
- `apps/mobile/src/app/admin-panel.tsx`
- `apps/mobile/src/app/editor/[designId].tsx`
- `apps/mobile/src/app/vendor-panel.tsx`
- `apps/mobile/src/editor/bridge.ts`
- `apps/mobile/src/editor/useEditorBridge.ts`
- `apps/mobile/src/embed/bridge.ts`
- `apps/mobile/src/embed/core.ts`
- `apps/mobile/src/embed/useHostBridge.ts`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `apps/mobile/src/panel/PanelRoute.tsx`
- `apps/mobile/src/panel/PanelStatus.tsx`
- `apps/mobile/src/panel/PanelWebView.tsx`
- `apps/mobile/src/panel/PanelWebView.web.tsx`
- `apps/mobile/src/panel/externalLinks.ts`
- `apps/mobile/src/panel/model.ts`
- `apps/mobile/src/panel/panel.api.ts`
- `apps/mobile/src/panel/tools.ts`
- `apps/mobile/src/panel/usePanelBridge.ts`
- `apps/web/src/embed/EmbedPanel.test.tsx`
- `apps/web/src/embed/EmbedPanel.tsx`
- `apps/web/src/layouts/AdminLayout.tsx`
- `apps/web/src/layouts/PanelLayouts.test.tsx`
- `apps/web/src/layouts/VendorLayout.tsx`
- `apps/web/src/router.tsx`
- `docs/tasks/mobile/M6-02-results.md`
