# M6-02 review fixes (Application Security Engineer + Code Reviewer)

Apply these to the uncommitted M6-02 work. Same rules: do not commit, do not restart servers in `keyif:servers`.
Line numbers are from the reviews; re-check them.

## Must fix

1. **Android panel rejects every web message (security H1).**
   - Cause: on Android, react-native-webview reports `onMessage` `url` as the sender frame's **origin without a path**
     (`RNCWebView.java` ≈ 255–257). `createPanelTrust().acceptMessage` (`src/panel/model.ts` ≈ 49–50) needs a panel
     path, so `ready`, `auth/refresh` and `nav` are all dropped and the panel errors after 20 s.
   - Fix: accept when `originOf(url) === origin`. When the url has no path (bare origin), also require `canSend()`,
     i.e. the last top-frame load was a trusted panel URL. Do not loosen to "any same-origin url with any path".
   - Add jest with a bare-origin url (both accepted after a trusted load and rejected before it).
2. **Token injected into any origin (security M1). Applies to the panel and the editor.**
   - Remove `accessToken` from the injected bootstrap (`src/embed/bridge.ts` ≈ 47–49) for the **panel**: inject only
     the locale. The token goes only through `auth/token` on `ready` (`sendTokenOnReady: true`).
   - For the **editor** (`app/editor/[designId].tsx` ≈ 111), keep pre-load injection only if needed, but guard it.
   - Wrap every injected script (bootstrap and `hostMessageScript` ≈ 52–54) in
     `if (location.origin === <exact web origin JSON>) { … }`.
   - Set the trusted main URL to `null` in `onLoadStart`, so `canSend()` is false until the new document is known
     trusted (fixes the refresh-reply race after an `external` decision).
   - Tests: the generated scripts contain the origin guard; no token in the panel bootstrap; `canSend()` false
     between load start and trusted load end.
3. **The panel can trap the user (review M1).**
   - Native: after sending `host/back`, if neither a `nav` message nor a load start arrives within ~1.5 s, close the
     panel.
   - Web: give the two panel routes (`/vendor`, `/admin` in `router.tsx`) an `errorElement` that, when embedded, posts
     `nav {path:'/'}`. When not embedded it renders today's default.
   - Accept `#` and any query characters in **message source** URLs for trust purposes (origin + path prefix are what
     matter); keep the strict query allowlist only for the **entry** path.
   - Tests for the timeout close, the errorElement in embed and non-embed mode, and a page URL with `#`.
4. **Password change inside the panel signs the user out of the app (review M2).** `changePassword` deletes all
   refresh tokens (`auth.service.ts` ≈ 463–466).
   - Do not allow `/vendor/settings/password` or `/admin/account/password` in the panel.
   - When the web navigates there in embed mode, the host opens the app's native password screen
     (`/settings/password`) instead: map it in the `nav` handling, and treat those paths as "outside the prefix" in the
     path allowlist.
   - jest: allowlist rejects both; `nav` to them opens the native screen.

## Should fix

5. **Language change reloads the panel (review L3).** Make `fetchToken` / `fail` stable (use `i18next.t` like
   `[designId].tsx` ≈ 56–64). `useHostBridge` must not recreate the core on a language change: keep the core in a ref
   and send `locale` separately. Test: a language change does not remount the WebView and keeps an in-flight refresh.
6. **`onOpenWindow` same-URL no-op (review L4):** in-prefix windows navigate by `injectJavaScript` with a guarded
   `location.assign`, or with a key bump, so the same URL still loads.
7. **Full-document navigation outside the prefix (review L5):** same-origin top-frame navigation to a non-panel path
   closes the panel (as `nav` does) instead of silently blocking.
8. **Deep links (security L3):** opening `vendor-panel` / `admin-panel` from an external link keeps only the path and
   drops the query, or is ignored. Prefer: external links open the panel at the role's root (`/vendor` or `/admin`).
9. **Close-time clear (security L2):** keep it best-effort and say so in `M6-02-results.md` (the token at rest is
   ≤ 15 min and the next embed load clears it).

## Document only (in `M6-02-results.md`, the PR will copy it)

- **Android sub-frames:** react-native-webview does not intercept first iframe loads and has no `isTopFrame` on
  Android. Cross-origin frames can load, and their `window.open` / navigation can open the system browser. Messages
  from them are rejected by origin. This is a residual risk (security L1).
- **iframe QA mode (Expo web only)** overwrites a dev web session on the same origin (security L4).

## Tests to add (review "tests that would pass with the feature broken")

- Unit test `usePanelBridge` without mocking it: the `nav` → actions wiring, the `/login` refresh-then-signout
  wrapper, `error` → `fail`.
- `panelWebView.test.tsx`: the `!ready` → `leave()` branch for header and hardware back; `clear()` before `close()`.
- `RoleOverview` renders only the admin tools allowed by `me.areas` (rendered rows, not just the pure function).
- Make the expired-token e2e assertion meaningful (it is trivially true at `e2e/web/panel.spec.ts` ≈ 82), or say
  clearly that native pre-load injection is covered by jest only.

Then run mobile eslint / typecheck / jest / full `test:e2e:web`, web unit tests and typecheck for the touched files,
and `expo export --platform ios|android|web`. Update `M6-02-results.md`. Report files and results.
