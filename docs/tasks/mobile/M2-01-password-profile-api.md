# M2-01 — Password reset, password change and profile edit (API + web wiring)

Status: done (M2-01 commit)

Branch `feature/mobile` (M1 merged to main in PR #7). SRS: FR-ACC-05 (reset by e-mailed, time-limited,
single-use link — the UI never asks for a typed code), FR-ACC-06 (view and edit profile), FR-ACC-11 (profile
surface: every entry works or is absent). Wireframes (Figma `FMctAMA9lFsTpxxYcjwdst`): `204:831` / `204:845` /
`204:860` forgot password (email → check your e-mail → new password), `32:379` settings.

This task is **API + web only**. The mobile screens come in M2-02 and consume these endpoints.

## Decisions (made by the product owner — do not change)

- The reset e-mail links to the **web page** `${WEB_PUBLIC_URL}/reset-password?token=…` (existing
  `MailService.sendPasswordReset`). No app deep link.
- A successful reset **or** password change revokes **every** refresh token of the user (all devices signed out).
  Change-password then issues a fresh token pair for the caller so the current device stays signed in.
- Profile edit covers `name` and `locale` through `PATCH /users/me`.

## Today (verified — read these first)

- `apps/api/prisma/schema.prisma`: `UserTokenType { EMAIL_VERIFY, PASSWORD_RESET }` and `UserToken {userId, type,
  tokenHash (sha256, unique), expiresAt, usedAt}` already exist → **no migration**. `User.locale` defaults to `"tr"`.
- `apps/api/src/mail/mail.service.ts`: `sendPasswordReset(to, name, token)` exists (text says 30 minutes,
  single use). Never throws into handlers.
- `apps/api/src/auth/auth.service.ts`: `sha256()`, `issueEmailVerification()` (32 random bytes base64url, hash
  stored), `verifyEmail()` (400 `TOKEN_INVALID` "This link is invalid or has expired."), `issueTokens()`, `login()`
  runs a dummy argon2 verify for unknown e-mails, refresh-token family revocation via `updateMany`.
- `apps/api/src/auth/auth.controller.ts`: `@Throttle` per route, `@Public()`, `setRefreshCookie()` (web uses the
  httpOnly cookie, mobile uses the body). `dto/auth.dto.ts`: password rule is string 8–128, name 2–80.
- `apps/api/src/users/users.controller.ts`: `GET me` (`MeResponseDto` in `users/dto/me.response.ts`),
  `PATCH me/onboarding`, `POST me/plan`.
- Mobile client note: `packages/api-client` retries **any 401** once after a token refresh — so a wrong *current*
  password must **not** be a 401.
- Web: `apps/web/src/pages/auth/ForgotPasswordPages.tsx` is a UI-only flow (shows `forgot.notAvailable`);
  `pages/SettingsPage.tsx` sends "change password" to `/reset-password` and the language row only switches i18n
  locally; `auth/auth.api.ts` has `useTokenMutation`, `useVerifyEmail`, `meQueryKey`; `auth/auth.store.ts` holds
  the access token/principal.
- `packages/api-client`: `pnpm --filter @keyif/api-client check` exports the spec offline and regenerates
  `openapi.json` + `src/schema.d.ts` (commit both).
- API e2e (`apps/api/test`, `createTestApp()`) uses `NoopMailer` → captured mail in `t.mail.sent`.

## What to build

### API

1. `POST /auth/forgot-password` `{ email }` → **204 always**; `@Public()`, throttle 3/min.
   - If an active (not deleted) user has that e-mail: mark that user's unused `PASSWORD_RESET` tokens as used,
     create a new one (32 random bytes base64url, sha256 stored, TTL constant `PASSWORD_RESET_TTL_MS = 30 min`),
     send `sendPasswordReset`.
   - Unknown e-mail → do nothing. Never reveal existence: same status and body; run the token + mail work detached
     from the response (errors logged, not thrown) so response time does not depend on it.
2. `POST /auth/reset-password` `{ token, password }` → **204**; `@Public()`, throttle 10/min.
   - Token must be `PASSWORD_RESET`, unused, unexpired, user not deleted; otherwise 400 `TOKEN_INVALID` (same
     message as e-mail verification).
   - One transaction: mark the token used, store the new argon2 hash, set `emailVerified = true` (the link proves
     the mailbox), revoke all the user's refresh tokens, mark any other unused reset tokens used.
3. `POST /auth/change-password` `{ currentPassword, newPassword }` → **200 `TokenPairResponse`**; bearer, throttle
   5/min.
   - Wrong current password → **400 `PASSWORD_INCORRECT`** (not 401). New equal to current → 400
     `PASSWORD_UNCHANGED`.
   - On success: store the new hash, revoke all refresh tokens, issue a new pair via `issueTokens()` (with the
     user agent) and set the refresh cookie (web) like login does.
4. `PATCH /users/me` `{ name?, locale? }` → **200 `MeResponseDto`** (same shape as `GET /users/me`).
   - `name` is trimmed, 2–80 chars. `locale` is `'tr' | 'en'`. At least one field is required (400 otherwise).
   - Extract the `GET me` mapping into a helper so both routes return the same thing.
5. OpenAPI: request DTOs with `@ApiProperty`, `@ApiNoContentResponse` / `@ApiOkResponse` types, then regenerate
   the api-client so `check` is clean (leave the regenerated files modified, uncommitted).
6. API e2e (new `apps/api/test/password.e2e.ts`, plus `PATCH me` cases in `auth.e2e.ts` or a new file):
   - forgot with an unknown e-mail → 204 and no mail;
   - forgot with a known e-mail → 204, one mail whose link contains a token, and only a hash is stored;
   - reset → login with the new password works and the old one fails;
   - the token is single-use (second use → 400);
   - an expired token (set `expiresAt` in the past via prisma) → 400;
   - a newer forgot request invalidates the older token;
   - reset revokes existing sessions (old refresh token → 401 `REFRESH_INVALID`);
   - change-password with a wrong current password → 400 `PASSWORD_INCORRECT`;
   - successful change-password → new pair works, the old refresh token is revoked, login with the new password works;
   - `PATCH me` persists name and locale; invalid locale, empty body and unknown fields → 400.

### Web (small diff, keep the existing look)

7. `ForgotPasswordPage`: POST forgot-password, then go to `/forgot-password/sent` (network/API error → `Alert`).
8. `ForgotPasswordSentPage`: "resend" POSTs again and shows a sent confirmation. Remove the
   `forgot.notAvailable` usage and its placeholder e-mail fallback.
9. `ResetPasswordPage`: read `?token=`.
   - Missing token → an error state with a link to `/forgot-password`.
   - Submit → API. Success → a success state with a "sign in" button. `TOKEN_INVALID` → an "expired or used" message
     with a link to request a new one.
10. Settings: "change password" goes to a new auth-required route `/settings/password`. The page has current, new
    and repeat fields and calls change-password. Apply the returned tokens to the auth store the same way login does,
    then show success.
11. Settings: when signed in, the language row also `PATCH`es `locale` (fire and forget).
12. Add i18n keys in both `tr.json` and `en.json`. Add tests where the web already has a matching pattern (vitest or
    the existing Playwright setup — check `apps/web` first). Do not restyle anything else.

Scope: only the files above (API auth/users/dto/tests, api-client generated files, the web auth/settings pages, the
router entry, i18n, the web auth API hooks). No mobile changes in this task.

## Out of scope

Account deletion (FR-ACC-09), e-mail change, mobile screens (M2-02), universal/app links, web profile-name editing.

## Verify

- `pnpm lint` (the pre-existing `apps/web/src/components/ui/Field.tsx:105` error is known, ignore it only).
- `pnpm typecheck` (the pre-existing web `src/catalog/favorites.api.ts` errors are known, ignore only those).
- `pnpm test`.
- `pnpm --filter @keyif/api-client check`.
- **API e2e on a throwaway database, never on `keyif_mobile`** (the dev DB the running servers use). Take the
  credentials from `DATABASE_URL` in the repo-root `.env` and swap the DB name for `keyif_mobile_e2e`. Drop and
  create it (`docker exec keyif-postgres-1 psql …`), then run `prisma migrate deploy` and the seed against it, then
  `DATABASE_URL=… pnpm --filter @keyif/api test:e2e`. Run the whole suite, not only the new file.
- Do not restart anything in tmux window `keyif:servers` (the API runs in watch mode on `keyif_mobile`, with
  Mailpit at http://localhost:8025). Do not commit.

Report: the files changed, the test output (e2e counts), the error codes you added, and anything I should check by
hand in Chrome (web reset flow via Mailpit).
