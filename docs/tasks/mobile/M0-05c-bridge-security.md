# M0-05c — WebView bridge security fixes (security review of M0-05)

Status: done (M0-05 commit)

Apply on top of the uncommitted M0-05 work. Each fix needs a test.

1. CRITICAL `apps/mobile/src/app/editor/[designId].tsx` `onShouldStartLoadWithRequest`: `data:`/`blob:` URLs are
   allowed before the origin check → a top-level navigation to attacker HTML keeps `ReactNativeWebView.postMessage`
   and can request tokens. Allow data:/blob: only when `request.isTopFrame === false` (sub-resources/frames); every
   top-level navigation must be on the allowed web origin, others open externally (http/https only) or are blocked.
   Additionally, in the bridge handler (`useEditorBridge.ts` / `bridge.ts`) accept messages only when the WebView's
   current URL (`event.nativeEvent.url`) is on the allowed origin — ignore everything else (especially `auth/refresh`).
   Only inject tokens (`auth/token`) into a page whose last known URL is on the allowed origin.
2. HIGH `apps/web/src/embed/host.ts` `isEmbedded()`: `?host=app-web` alone must not switch the public site into embed
   mode. Honor the query param only when actually framed (`window.self !== window.top`) and the parent origin
   (`document.referrer` / `location.ancestorOrigins`) is in the allow-list; `window.ReactNativeWebView` keeps working.
   Don't clear the persisted web session unless the page is really embedded.
3. MEDIUM `host.ts`: the dev parent origins (`localhost:8081`, `<hostname>:8081`) must only be allowed when
   `import.meta.env.DEV` (or an explicit `VITE_EMBED_PARENT_ORIGINS` list) — not in production builds.
4. LOW mobile side: de-duplicate `auth/refresh` requests from the page (one in flight; reuse the session's
   single-flight `refresh()`; ignore extra requests while one is pending) and rate-limit them (e.g. max 3 per minute →
   then send an `error` and stop).

Verify: `pnpm test`, scoped eslint (`apps/mobile apps/web/src/embed apps/web/src/router.tsx apps/web/src/main.tsx
apps/web/src/api/client.ts`), mobile + web typecheck (known favorites.api.ts errors only), `expo export --platform ios`
and `web`, and `cd apps/web && npx playwright test e2e/editor.spec.ts --project=mobile --reporter=line`. Also confirm
the Expo-web iframe flow still renders the editor and receives `perf` (your manual/Playwright check from M0-05b).
Do not restart servers. Do not commit.
