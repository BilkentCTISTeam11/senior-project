# GENEL-20: Every way of ending sessions really ends them

ClickUp: z8tj1j2xb0 (follow-up of GENEL-17). Branch `fix/genel-oturum-kapatma`, from `main` 2a27873a2.
Status: implemented, waiting for review. Bug fix, no flag.

## Cause

Only the code reset and the new password from the mail link closed sessions under the account's lock (`closeAllSessions`). The other ways
updated or deleted rows on their own. A refresh used its old token up first and wrote the new one later, so a closing in between found nothing
to close and the refresh opened the session again. A sign-in whose password was already checked could do the same. Rows closed without a reason
set off the theft alarm when the old device came back, which signed out the person's new session too.

## The rule (one place: `auth/events/close-sessions.ts`)

- **The account's lock comes first** in every transaction that ends or opens a session.
- **A refresh is one step:** the old token is used up and the new one written in the same transaction, under the lock. A closing comes before it
  (and the refresh is refused) or after it (and closes the new token). A refresh that is refused still uses its token up, as before.
- **What is written on the row:**

| Reason     | Meaning                                                            | Refresh under way | Presented later | Access token (`AUTH_EVENTS=on`) |
| ---------- | ------------------------------------------------------------------ | ----------------- | --------------- | ------------------------------- |
| `remote`   | closed by somebody else, or from another session                   | refused           | no alarm        | stops at once                   |
| `replaced` | over, followed by a new token (code set up, password change), or the account is being deleted | goes on | no alarm | lives out its minutes |
| `ended`    | signed out by its holder, or closed by the theft alarm (new value) | refused           | theft alarm     | lives out its minutes           |
| none       | used up by a refresh                                               | goes on (two tabs) | theft alarm    | goes on                         |

- **Which sessions:** all, all but one, or these. "All" and "all but one" also mark rows that are used up, so an access token of a session that
  was already over stops too. The rows of the session that stays are not touched.
- **A new session is written only if nothing changed since it was allowed:** under the lock, the account is not deleted, suspended or disabled, has
  the same address and store, the password is still the one that was checked, and a code that was set up meanwhile was given.

## The ways

Session list (one, the others), closing by an admin (account page, admin team), session limit, password change, password from the mail link, code
set-up, code reset (store, admin, CLI), `bind-owner`, removing a member, suspending a customer, disabling an admin, deleting an account, signing
out, the theft alarm, and the password reset of the development seed `seed-panel-demo-vendor`.

## Decisions

- **Password change** and the new token are one transaction, so either both happen or neither. A session that may not go on (it lacks the code that
  is now required) no longer changes the password before it is refused. The rows are kept and marked instead of deleted. The older tokens of
  the session that stays are `replaced`: refused without an alarm, as when they were deleted.
- **Signing out** ends the whole session, also when a refresh has just replaced the token that is sent. The token still sets off the alarm later.
- **Theft alarm:** when it fires and what it closes are the same. New is only that a refresh under way does not survive it. A token of a session that
  somebody closed is no theft (GENEL-12); "all but one" now says this also for sessions that had already been signed out.
- **Deleting an account:** the person may still sign in until the last step, as before, and the token in hand works until then. The last step
  closes again and clears the sign-in records of that time.
- **A sign-in beside "close all sessions"** (account page, admin team) counts as a sign-in after it: nothing was taken from the account, and the
  person could sign in again at once. Where something was taken (suspended, disabled, removed, new password), it is refused.
- **The step between password and code:** the signed ticket carries a keyed fingerprint of the password hash and of the code's stored secret. After
  a new password or a code reset it answers `MFA_TICKET_INVALID`, like an expired one. A ticket for setting a code up has no secret yet; the API
  remembers a reset in process for the five minutes a ticket lives (as it does for spent tickets), so the CLI reset does not reach that one.
  Tickets handed out before the deploy are refused; the person signs in again.
- **Confirming a code set-up** checks the password and the session again under the lock, so nobody can switch a code on after the new password.

## Files

`auth/events/close-sessions.ts`, `auth/events/revoke-reasons.ts`, `auth/events/auth-events.service.ts`, `auth/auth.service.ts`, `auth/mfa/mfa.service.ts`,
`admin/admin-team.controller.ts`, `admin/admin-users.controller.ts`, `admin/admin-vendor-bind-owner.service.ts`, `vendor/vendor-team.controller.ts`,
`users/account-deletion.service.ts`, `prisma/dev/seed-panel-demo-vendor.ts`.

## Acceptance criteria (`test/session-closing.e2e.ts`)

- For every way: a refresh in the middle leaves no session, the session that should stay does, the old device raises no alarm.
- A sign-in in the middle of each way that takes something from the account opens no session.
- A used-up token of an open session still closes everything.
- An old ticket is refused after a password change, a password reset and a code reset.
- The person who changes the password stays signed in; a refresh of the same session beside it works.
- All ways at once on one account: no deadlock, no server error.

## Not touched

Prisma schema, migrations, OpenAPI and the API client, texts, web and phone.
