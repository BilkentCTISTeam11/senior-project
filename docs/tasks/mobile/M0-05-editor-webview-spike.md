# M0-05 — Spike 1: the web R3F editor inside react-native-webview (embed mode + bridge + FPS meter)

Status: done (M0-05 commit)

Goal (Figma "Tech Stack — Capture & Room Twin", spike 1): prove or disprove that the **existing** web editor
can be the mobile editor. Build the minimum bridge to open a design in the app and measure it on real phones.
Keep the web diff small and isolated — teammates are actively editing the editor.

## Today (verified — read these first)

- Editor route `apps/web/src/router.tsx`: `/editor/:designId` → `<RequireAuth feature="rooms"><EditorPage/></RequireAuth>`
  (createBrowserRouter, react-router 8.3.1 — `useBlocker(shouldBlock | fn)` is available).
- Every way out of the editor is a react-router navigation: `editor/chrome/EditorMenu.tsx` `<Link to="/rooms">`,
  `editor/EditorPage.tsx` `navigate('/plans', {state:{reason:'quota'}})`, `editor/sheets/CostSheet.tsx`
  `<Link to=/v/:slug>`, `<Link to=/p/:slug>`, `navigate('/messages/new?design=:id')`.
- Auth: `apps/web/src/api/client.ts` `tryRefresh()` posts `{}` relying on the httpOnly cookie;
  `apps/web/src/auth/auth.store.ts` `setTokens({accessToken})`. In the app there is no cookie and **the WebView
  must never call /auth/refresh** (rotation + reuse detection would log the user out everywhere). The native
  session (M0-04: `getValidAccessToken()`, `refresh()`) is the only refresher.
- Editor store `apps/web/src/editor/editor.store.ts` (zustand): `dirty`, `version`, `lastSavedAt`, …
- i18n: web language from localStorage `keyif.locale` (`apps/web/src/i18n/index.ts`).
- Dev stack (worktree): web on `http://<LAN_IP>:5173` (vite `--host`, proxies `/api` to :3000), API :3000,
  assets `http://<LAN_IP>:9000/keyif-mobile`. Mobile config `src/config.ts` → `API_URL`, `WEB_URL`.

## What to build

### Web (apps/web) — embed mode, all new code under `src/embed/`
1. `src/embed/host.ts`: `isEmbedded()` — true when `window.ReactNativeWebView` exists **or** the URL has
   `host=app-web` (Expo web iframe). `postToHost(msg)` → `ReactNativeWebView.postMessage(JSON)` or
   `window.parent.postMessage(msg, allowedParentOrigin)`; `onHostMessage(handler)` listening to `message`
   events (for the iframe case check `event.origin` against an allow-list: `http://localhost:8081` and the
   same host on :8081 — exported constant, easy to extend).
2. `src/embed/protocol.ts`: zod schemas (web already has zod via scene-schema; add `zod` 4.6.1 to web deps if
   needed). Host→web: `{type:'auth/token', accessToken}`, `{type:'host/back'}`, `{type:'locale', lng}`.
   Web→host: `{type:'ready'}`, `{type:'auth/refresh', requestId}`, `{type:'nav', path, state?}`,
   `{type:'editor/state', dirty, saving, version}`, `{type:'perf', fps:{p50,p10,avg}, windowSec, sample}`,
   `{type:'error', message}`. Invalid messages are ignored (and logged in dev).
3. `src/embed/bootstrap.ts`, called in `main.tsx` before render when embedded: read
   `window.__KEYIF_HOST__ = { accessToken, locale }` (injected by the app before content loads) → `setTokens`,
   `i18n.changeLanguage`. Listen for `auth/token` to replace the token.
4. `api/client.ts`: when embedded, `tryRefresh()` sends `auth/refresh` to the host and resolves when an
   `auth/token` arrives (timeout 10 s → false). No cookie request in embed mode. Keep the non-embedded path
   byte-for-byte the same.
5. `src/embed/EmbedHost.tsx`: wraps the editor route element (router.tsx change is just the wrapper).
   Not embedded → renders children unchanged. Embedded → `useBlocker(({nextLocation}) =>
   !nextLocation.pathname.startsWith('/editor/'))`; when blocked, post `{type:'nav', path: pathname+search,
   state}` and `blocker.reset()`. Subscribe (read-only) to the editor store and post `editor/state` on changes
   (throttled). On `host/back`: if a sheet/menu is open close it (use the store's `openSheet(null)` or equivalent
   existing action), else post `nav` with `/rooms`. Post `ready` once mounted.
6. `src/embed/PerfMeter.tsx`: rendered by `EmbedHost` when the URL has `perf=1` (works embedded or not): an
   independent `requestAnimationFrame` counter, 1 s buckets over a rolling 20 s window, a small top-left
   overlay (fps now / p50 / p10) and a `perf` message to the host every 5 s. No changes to editor files.

### Mobile (apps/mobile)
7. `src/editor/bridge.ts`: same zod protocol (copy the schema file into mobile — do not import web code),
   `mapWebPathToRoute(path)`: `/rooms` → close editor (back to My Rooms tab), `/plans` → `/plans` (screen may
   not exist yet → close + toast), `/p/:slug` → `/product/:slug`, `/v/:slug` → `/vendor/:slug`,
   `/messages/new?design=:id` → `/messages/new?design=:id` (not built yet → toast "coming soon" is NOT allowed
   — instead close the editor and show a toast with the planned action; document this as temporary in code),
   anything else → close. Unit-test the mapping and message validation.
8. `src/app/editor/[designId].tsx` (native): full-screen `react-native-webview` (install with expo install)
   loading `${WEB_URL}/editor/${designId}?perf=${__DEV__ ? 1 : 0}`; `injectedJavaScriptBeforeContentLoaded`
   sets `window.__KEYIF_HOST__` with a **fresh** access token from `getValidAccessToken()` + current language;
   `onMessage` → validate → handle (`auth/refresh` → native `refresh()` then inject `auth/token` via
   `postMessage`/`injectJavaScript`; `nav` → router; `editor/state` kept in a ref; `perf` → dev overlay +
   `console.log` with a `[perf]` prefix). `originWhitelist` = the WEB_URL origin; `onShouldStartLoadWithRequest`
   blocks other origins and opens them with `Linking`. `sharedCookiesEnabled={false}`,
   `onContentProcessDidTerminate` / `onRenderProcessGone` → reload. Android hardware back → send `host/back`;
   if `editor/state.dirty` and the web asked to close, confirm with an Alert before leaving. Loading and error
   states with retry. Guest → redirect to `/auth/login?returnTo=/editor/<id>`.
9. `src/app/editor/[designId].web.tsx` (Expo web, QA only): same logic with an `<iframe>` +
   `window.postMessage` (URL `…&host=app-web`), origin-checked; token passed with a `auth/token` message after
   `ready` (no injection possible).
10. Temporary entry point (dev only): on the My Rooms tab when `__DEV__` and signed in, list the user's
    designs (`GET /designs`) with a button to open each in the editor. Clearly marked dev-only; M3 replaces it.
11. Spike data script `apps/api/prisma/dev/spike-scenes.ts` (run with tsx; dev only, refuses to run when
    `NODE_ENV=production`): logs in as / creates `spike@keyif.local` (password from env `SPIKE_PASSWORD`,
    default `spike12345`, on a premium plan so quotas don't block), creates (a) "Spike — typical": a
    template room with 12 seed products placed on the floor in a grid inside the polygon, and (b) "Spike —
    budget": the same room with 12 items of a heavy product. For (b) create (idempotently) a product
    "Spike heavy model" under the first seed vendor whose GLB is taken from env `SPIKE_GLB` (path to a local
    file) — upload it through the normal vendor asset upload endpoint so the worker validates it (if it fails
    CON-06 validation, write the object directly to S3 and create the Asset3D row as VALIDATED, dev only, and
    say so in the output). Prints the two design ids.

## Tests

- Web: vitest for `protocol.ts` (valid/invalid messages) and `EmbedHost` blocker behaviour (render the editor
  route in a memory data router with a fake host: navigating to `/rooms` posts `nav` and stays on the editor;
  not embedded → navigation works as before). Existing web unit tests + `pnpm --filter @keyif/web test:e2e
  --project=mobile e2e/editor.spec.ts` stay green (proves non-embedded behaviour is unchanged).
- Mobile: jest for `bridge.ts` mapping + validation.
- Root `pnpm lint && pnpm typecheck && pnpm test` (the two known web errors on main may remain; nothing new).

## Out of scope

Production polish (M4), `?place=`, 3D preview on product detail, touch-tier performance tuning (only after
we have numbers), any change inside `apps/web/src/editor/**`.

## Verify

As above, plus run the spike script against the worktree stack and give me the design ids. Do **not**
commit. Report the web diff size (`git diff --stat apps/web`) and anything I should test by hand.
