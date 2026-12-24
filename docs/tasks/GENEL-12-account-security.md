# GENEL-12: Account security in the vendor settings, and at most ten open sessions

ClickUp: z8tj1j2xb0 (vendor settings), z8tj1j5qz6 (sessions). Branch `fix/genel-hesap-guvenligi`, from `main` d29ef3f76.
Status: implemented, waiting for review.

## Goal

1. In the vendor settings, "Güvenlik" shows only what works. Two-step verification and the signed-in devices appear when the server
   offers them, and are not mentioned at all when it does not. No "Yakında" row.
2. An account has at most ten open sessions. The next sign-in closes the one unused for the longest time, and the list of devices stays short.

## Cause

1. The API for a vendor's sign-in code (`/auth/mfa*`) and the session list (`/auth/sessions`, PR #200) existed, but the vendor page
   had fixed "coming soon" rows and the enroll calls were only written for the ticket of a sign-in.
2. Every sign-in opens a session that lives 30 days and is renewed with each refresh. Nothing limited their number.

## Decisions

**Two-step verification (web)**

- The page asks `GET /auth/mfa`; `mode: off` (or no answer) means no row. No API contract change.
- The set-up is a page of its own, `/vendor/settings/two-step`, like the password change: password, QR code and key, first code,
  recovery codes. It uses the parts of the sign-in screens (`MfaSetup`, `MfaRecoveryCodes` in `MfaSteps.tsx`).
- The recovery codes had no copy or download anywhere. Both were added to the shared view, so admins get them too.
- No "switch off" and no "new recovery codes": the API has neither. The set-up page says so before the start.
- The phone app asks for the code only from the build with GENEL-18 on; a vendor who sets it up cannot sign in to an older one. The set-up
  page says so first. Inside the app's web view there is no set-up, because the app holds the session it would replace.
- From sending the first code until "Kodları kaydettim", leaving the page asks first, because the codes are shown once. When the answer got
  lost, the page says that the set-up is on and that the codes could not be shown. Signing out asks nothing.
- When the set-up is confirmed, the account's other sessions are closed with reason `remote` and the one doing it with `replaced`. Before, a phone that later refreshed its
  old session set off the theft alarm, which closed the new session as well.

**Session limit (API)**

- `AUTH_MAX_SESSIONS`, default 10, `0` = no limit. It works whatever `AUTH_EVENTS` says; only the record needs that flag.
- The phone app (surface `app`) and everything else (web) are counted separately: up to ten each. That needs the proxy to name the app
  (`MOBILE_SURFACE=app`); otherwise phone and web share the ten.
- It closes the session **unused for the longest time**, so the computer in daily use stays open and a forgotten one goes. The last use is
  the newest refresh (the "Son etkinlik" of the list). The list itself stays in the order of the sign-ins, newest first.
- Only a sign-in (password, code, registration, invitation) counts and closes. A refresh or a password change continues a session.
- The new row and the closing are one transaction under an advisory lock per account, so sign-ins at the same moment count each other.
- A closed session gets the existing reason `remote`: its next refresh is an ordinary `REFRESH_INVALID`, without the theft alarm. A
  refresh that was already under way when its session was closed is refused too. An older, rotated token of a closed session (its device
  lost an answer) is no theft either; a rotated token of an open session still is.
- A sign-in in the very moment of another session's refresh can leave eleven until the next sign-in.
- Recorded as `SESSION_CLOSED` with reason `session_limit` and the closed session's id. No new event type, no migration.
- An account that has more than ten today is brought down at its next sign-in, not at the deploy.
- With `AUTH_EVENTS=off` the access token of a closed session still works until it expires (at most 15 minutes), as after a password
  change. With `on` it stops at once.

**Someone who knows the password** can close the owner's sessions by signing in ten times. This gives them nothing new: with the
password they can already change it, which closes every session. With the sign-in code set up, a password alone opens no session and
so closes none. The owner can always sign in again, and `auth_events` shows the sign-ins and what they closed.

## Files

- API: `auth/auth.service.ts` (`issueTokens`), `auth/events/auth-events.service.ts`, `auth/mfa/mfa.service.ts`,
  `auth/auth.controller.ts`, `config/env.schema.ts`, `config/app-config.service.ts`, `.env.example`, `infra/.env.production.example`.
- Web: `auth/mfa.api.ts`, `auth/SessionsList.tsx`, `pages/auth/MfaSteps.tsx`, `pages/vendor/VendorSettingsPage.tsx`,
  `pages/vendor/VendorTwoStepPage.tsx`, `routes/partner.tsx`, `lib/downloadFile.ts` (moved out of `rooms/planExport.ts`), locales.

## Acceptance criteria

- Flags off: no row for either feature and no "Yakında" (`VendorTwoStep.test.tsx`, `e2e/vendor-account-security.spec.ts`).
- Flags on: a vendor sets the code up from the settings, sees the ten recovery codes once, stays signed in, and is asked for the code at
  the next sign-in. A wrong code is sent once and does not end the session.
- The eleventh sign-in closes only the longest unused and records it; refreshes never close anything; fifteen sign-ins at once leave ten; app
  and web are separate; closed, expired and signed-out sessions do not count (`test/session-limit.e2e.ts`).
- The list has each open session once, newest first, this device marked, "Diğer tüm oturumları kapat" above it.

## Not touched

Prisma schema, migrations, OpenAPI and the API client, `packages/*`, the phone app, `account-deletion.service.ts`. `MFA_VENDOR` and
`AUTH_EVENTS` stay off by default.

## Follow-ups

- **Before `MFA_VENDOR=optional` goes live:** a way back in for a vendor who lost the phone and the recovery codes, or whose code
  somebody else set up with the stolen password (a password reset does not remove it). Today only admin accounts can be reset (team
  page and `--reset-mfa`). With it: a mail and a record when a vendor's code is set up, the code step in the phone app, and a hint to
  upload waiting phone scans first.
- **Before `AUTH_EVENTS=on` goes live:** the privacy paragraph the architecture document asks for.
- The sessions closed by the set-up get no `SESSION_CLOSED` record.
- Switching the code off and making new recovery codes from the settings (new endpoints, so an API contract change).
- The store build with the phone app's code step (M2c, GENEL-18).
- Other places that revoke sessions without the reason `remote` (an admin's reset of a code, suspension) still set off the theft alarm
  when an old device refreshes later.
