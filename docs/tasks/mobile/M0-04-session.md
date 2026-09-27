# M0-04 — Mobile session: secure refresh token, single-flight refresh, login screen, `useMe`

Status: done (M0-04 commit)

Goal: the app knows whether it is a guest or signed in, keeps the user signed in across launches, and never
breaks the server's refresh-token rotation. Minimal sign-in screen so later milestones can be tested.

## Today (verified — read these first)

- `apps/mobile/AGENTS.md`; theme/UI kit/i18n from M0-02 (`src/theme`, `src/ui`, `src/i18n`).
- `@keyif/api-client` from M0-03: `createKeyifClient({ baseUrl, getAccessToken, refreshAccessToken,
  onUnauthorized })`, `ApiError`, `unwrap`, generated types.
- API auth (`apps/api/src/auth/auth.controller.ts`, `auth.service.ts`):
  - `POST /auth/login {email,password}` → `TokenPair {accessToken, refreshToken, expiresIn}` (seconds);
    also sets a cookie — the app must ignore cookies (`credentials: 'omit'`) and always send the body token.
  - `POST /auth/refresh {refreshToken}` → new pair. **Rotation:** the presented token is revoked; presenting
    an already-revoked token revokes **all** the user's sessions (web included). No grace window.
  - `POST /auth/logout {refreshToken}` → 204.
  - Access JWT 15 min, Bearer only. `@Public` routes treat an expired token as guest (no 401) → refresh
    proactively, don't wait for 401s.
  - `GET /users/me` → `MeResponse` (role, entitlements, onboardingSeen, vendor…).
  - Rate limits: login 10/min, refresh 30/min.
- The web app decodes the principal from the JWT payload (`apps/web/src/auth/auth.store.ts`) — same
  claims: `sub, email, role (END_USER|VENDOR_USER|ADMIN), vendorId?, vendorStatus?, exp`.

## What to build

1. `src/auth/tokenStorage.ts`: refresh token in `expo-secure-store` (`keyif.refreshToken`,
   `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY`); `.web.ts` variant using `sessionStorage` (dev QA
   only, comment says so). Access token is **never** persisted.
2. `src/auth/session.ts` (zustand): `status: 'booting' | 'guest' | 'authenticated'`, `accessToken`,
   `accessExpiresAt`, `principal`; actions `bootstrap()`, `login(email, password)`, `logout()`,
   `getValidAccessToken()` (refreshes if < 60 s left), `refresh()`.
   `refresh()` rules — this is the critical part, unit-test all of it:
   - **single flight**: concurrent callers share one in-flight promise;
   - read the refresh token from storage → `POST /auth/refresh` → on 200 **await storing the new refresh token
     first**, then set the access token + expiry + principal in memory, then resolve;
   - 401 (any code) → clear storage + memory → `guest`, emit a one-shot "session expired" event (toast);
   - network / 5xx → keep the stored token, stay in the current state, reject so the caller can retry later
     (never clear on network errors);
   - never called by anything except the native app (the WebView editor will ask the native side — M0-05).
   Proactive refresh: timer at `expiresAt - 60 s`; on `AppState` → `active` refresh if within 2 min of expiry.
   `bootstrap()` on launch: stored refresh token → refresh → authenticated, else guest. Splash stays up while
   `booting` (expo-splash-screen).
3. `src/api/client.ts`: the single app-wide `createKeyifClient` instance wired to the session
   (`getAccessToken` → `getValidAccessToken()`, `refreshAccessToken` → `refresh()`, `onUnauthorized` →
   guest). `src/api/queryClient.ts`: TanStack Query client (staleTime 30 s, retry 1, no retry on 4xx) and
   `QueryClientProvider` in the root layout. `useMe()` hook (enabled only when authenticated; key `['me']`).
   On logout / session loss: `queryClient.clear()`.
4. Screens: `src/app/auth/login.tsx` — email + password (`Field`), primary button, error text from
   `ApiError` (`INVALID_CREDENTIALS` → i18n message `login.*` keys already copied from web), `returnTo` param
   (after success `router.replace(returnTo ?? '/')`), link text for register/forgot is **not** added yet
   (M2). Profile tab: guest → sign-in card (`gate.*`/`profile.*` keys) with a button to `/auth/login`;
   signed in → name, email, role, plan name from `useMe()`, and a Sign out button (`logout()`).
5. Tests (jest): single-flight (3 concurrent refreshes → 1 request), storage write happens before the
   access token is exposed (mock storage that resolves late), 401 → guest + storage cleared, network error →
   storage kept, bootstrap with/without stored token, login stores refresh token, logout calls
   `/auth/logout` with the body token then clears (and still clears when offline). Mock `fetch` — no network.

## Out of scope

Registration, vendor application, password reset (M2); guest gate for rooms/favorites (M1/M3); WebView
bridge (M0-05); biometric unlock; multiple accounts.

## Verify

`pnpm lint && pnpm typecheck && pnpm test` (the two known web errors on main may remain — report nothing
else failing); `expo export --platform ios` and `--platform web`. Manually (I will do it): sign in with
`admin@keyif.local` on web + simulator, relaunch keeps the session, sign out. Do **not** commit. Report.
