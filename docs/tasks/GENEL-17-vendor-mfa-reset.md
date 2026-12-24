# GENEL-17: A way back in for a vendor whose two-step verification is lost or was set up by somebody else

ClickUp: z8tj1j2xb0 (continuation; owner approved 24 Dec 2026). Branch `feat/genel-satici-mfa-sifirla`, from `main` ffc9c74ad.
Status: implemented and reviewed; the findings are repaired. The reset of a vendor is behind `MFA_VENDOR` (off by default), like the set-up
(GENEL-12). Not behind it, because admins already have the code (`MFA_ADMIN`): the two mails and records for admins, the sessions closed as
`remote`, and how a new password from the mail link closes sessions.

## Goal

1. An admin resets the sign-in code of one person of a store (owner or member) from the store's admin page.
2. The person then signs in with the password alone and can set the code up again.
3. The account gets a mail when the code was set up and when it was reset, for vendors and admins.
4. While `AUTH_EVENTS=on`, both leave a record. No migration.

## Decisions

**Route.** `POST /admin/vendors/:id/members/:userId/mfa/reset`, body `{ reason }` (3 to 500 characters, required), answer `{ sessionsClosed }`.

- Who: the `vendors` area with a write role, so SUPER_ADMIN and VENDOR_OPS. The analyst, the other roles, vendors and customers are refused.
- Not on the phone (`@NotOnPhone`), as the reset of an admin's code. Step-up name `admin.vendor.mfa_reset`.
- Only a VENDOR_USER who belongs to that store. An admin, a customer, somebody of another store and an unknown id all answer the same 404.
- `MFA_VENDOR=off`: 403 `MFA_DISABLED`. The platform's own store: its existing 409.
- No code set up (a set-up that was only started does not count): 409 `MFA_NOT_SET_UP`, nothing changes. Of two resets at once one does it; the
  other gets this answer. So there is one audit row and one mail.
- Audit row `vendor.mfa_reset` on the store: who, the reason, the account's id, its role in the store, how many sessions were closed.

**Sessions.** `resetMfa` closes them with the reason `remote`, for the vendor, the admin and the CLI reset alike. Before, an old device that
refreshed after an admin's reset set off the theft alarm, which closed the new session too.
The reset and a new password from the mail link use one function (`closeAllSessions`). It also marks rows that are used up or replaced, and shares
a lock with sign-in and refresh, so nothing that runs beside it leaves a session: a refresh under way is refused, and so is a sign-in whose code was
accepted just before. An access token stops at once only while `AUTH_EVENTS=on`; otherwise it lives out its minutes (15 by default).
Wrong codes typed before the reset do not hold up the new set-up.

**Which accounts.** `GET /admin/vendors/:id` gets `twoStepAccounts`: `null` while the flag is off, else the people of the store who have the
code on (id, name, e-mail, owner or member). Also `null` for the read-only role and on the phone, where the reset is not possible. Its answer has no schema in OpenAPI, so the contract changes only by the new route.

**The stolen case: password first, then the reset.** Somebody who knows the password can sign in and set a new code up the moment the old one
is gone. So the dialog says: the person first chooses a new password with "Şifreni mi unuttun?" (this works without the code and closes the
sessions), then the admin resets. The dialog also says how to check the person: call the number on the store's application, never on the answer of
the mail address alone, and with care for a number that was changed (the store can change it itself).

**Mail.** Sent after the commit and not waited for; a failure is logged and changes nothing. It names no code, holds no link that signs in, and
its link opens the "Şifreni mi unuttun?" page. In the account's language. Outside production only to the local sink, as the new-device mail.
The CLI reset (`--reset-mfa`) sends no mail: it runs without the mail settings, by somebody who is on the server.

**Record.** `auth_events` has no type for it, and a new enum value needs a migration. Both changes close every other session, so they are
recorded as `SESSION_CLOSED` with reason `mfa_set_up` or `mfa_reset` (and the admin), as `session_limit` in GENEL-12.

## Files

- API: `admin/admin-vendor-mfa.controller.ts` (new), `admin/admin-vendors.controller.ts` (`twoStepAccounts`), `admin/admin-team.controller.ts`,
  `auth/mfa/mfa-reset.ts`, `auth/mfa/mfa-notices.service.ts` (new), `auth/auth.service.ts`, `mail/mail.service.ts`.
- Web: `admin/components/VendorTwoStep.tsx` (new), `admin/vendors.api.ts`, `pages/admin/AdminVendorDetailPage.tsx`,
  `pages/vendor/VendorTwoStepPage.tsx`, locales.
- `packages/api-client`: regenerated, one route and its two schemas.

## Acceptance criteria

- Roles, targets, reason, step-up, flag off, two resets at once, a mail server that fails or hangs (`test/vendor-mfa-reset.e2e.ts`).
- After the reset: the old refresh token is refused without closing the new session, recovery codes are gone, the password alone signs in, a new
  set-up works.
- The card is on the store's page (application and account view) only while the flag is on and only for a role that may reset; the read-only
  role gets no names from the server, so no card.
- The vendor's set-up page names the way back: `info@renoda.app`, identity check, reset.

## Not touched

Prisma schema, migrations, the phone app, switching the code off by oneself, new recovery codes.

## For Ulaş

- **Forcing a new password with the reset** (proposed, not built): a box "somebody else set it up" in the dialog. The same transaction would
  replace the password with a random one and create the reset link that `bind-owner` already uses (`AuthService.issuePasswordResetToken`), mailed after the commit.
  No new screen for the vendor, no migration; one more field in this route. Not right when the mailbox is taken over too.
- **Before the flag goes live:** `AUTH_EVENTS=on` (else "all sessions are closed" is true only after the minutes of the access token), who answers
  `info@renoda.app`, the code step in the phone app (M2c), and a decision on the point above: build it, or accept that the admin cannot see
  whether the new password was chosen before the reset.
- **Known limit (closed by GENEL-20):** a sign-in that has passed the old password and waits for its code (five minutes) can still be finished after the
  new password was chosen. The reset that follows closes it, so the order in the dialog holds. Later task, with the other ways of closing sessions
  (session list, `bind-owner`, password change, leaving a team, suspension), which do not use `closeAllSessions` yet.
- **The reason of a reset** goes to the audit log, which every admin role reads and which does not expire. The dialog asks for no ID or phone numbers.
