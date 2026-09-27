# M0-04b — Session hardening (security review of M0-04) + login screen fixes

Status: done (M0-04 commit)

Apply on top of the uncommitted M0-04 work (`apps/mobile/src/auth/*`, `src/api/*`, `packages/api-client`).
Each item needs a jest/vitest test.

1. HIGH `session.ts` refresh: if persisting the new refresh token throws (e.g. keychain locked —
   WHEN_UNLOCKED makes writes fail right after screen lock) after the server rotated, the new token is lost and
   the next refresh sends the revoked one → server revokes all sessions. Keep the newest refresh token in a
   module-level variable (source of truth for the next refresh), prefer it over storage, and retry the storage
   write later (next refresh / AppState active). Never send a token older than the newest one known.
2. MED `clearSession`: reset memory state + `queryClient.clear()` first, then delete from storage in try/catch
   (a failing delete must not leave the app `authenticated`). Logout errors must not be swallowed silently in
   `profile.tsx` — show a toast if something failed, but the UI must end up signed out.
3. MED `packages/api-client` 401 retry: if the access token that the failed request carried differs from the
   current `getAccessToken()` result (another refresh already finished), retry once with the current token
   instead of calling `refreshAccessToken()`. Only refresh when the failed request used the current token.
4. LOW when the retry after refresh also returns 401: best-effort `POST /auth/logout {refreshToken}` before
   clearing, so the just-rotated token doesn't stay alive on the server.
5. LOW during logout, `onUnauthorized` must be a no-op (guard with a `loggingOut` flag) — no false "session
   expired" toast, no double clear.
6. LOW `login()` must wait for / cancel an in-flight refresh so a late refresh can't overwrite the login tokens.
7. LOW `tokenStorage.web.ts`: only allowed in `__DEV__`; in a production web build throw a clear error.
8. LOW iOS keychain survives uninstall: on first launch after install (AsyncStorage flag `keyif.installed`
   missing) clear any stored refresh token, then set the flag.
9. BUG bootstrap with a network error leaves `status: 'booting'` → splash forever offline. After a failed
   bootstrap refresh (network/5xx) go to `guest` **but keep the stored token** and retry on AppState active /
   connectivity; if a later retry succeeds, become `authenticated`.
10. UX: the login screen needs an `AppBar` with a back button (it's pushed from Profile); the Profile sign-in
    button must navigate to `/auth/login?returnTo=/profile`, and `returnTo` must only accept in-app paths
    starting with `/` (no `//` or schemes).

Verify: `pnpm test`, mobile lint + typecheck, `expo export --platform ios` and `--platform web`. Do not commit.
