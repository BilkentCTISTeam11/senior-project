# GENEL-20: Every way of ending sessions really ends them

ClickUp: z8tj1j2xb0 (follow-up of GENEL-17). Branch `fix/genel-oturum-kapatma`, from `main` 2a27873a2.
Status: repaired after the independent security review, waiting for its second look. Bug fix, no flag.

## Cause

Only the code reset and the new password from the mail link closed sessions under the account's lock (`closeAllSessions`). The other ways
updated or deleted rows on their own. A refresh used its old token up first and wrote the new one later, so a closing in between found nothing
to close and the refresh opened the session again. A sign-in whose password was already checked could do the same. Rows closed without a reason
set off the theft alarm when the old device came back, which signed out the person's new session too.

## The rule (one place: `auth/events/close-sessions.ts`)

- **The account's lock comes first** in every transaction that ends or opens a session.
- **A refresh is one step:** the old token is used up and the new one written in the same transaction, under the lock. A closing comes before it
  (and the refresh is refused) or after it (and closes the new token). A refresh that is refused still uses its token up, as before.
- **A token counts as used up when its refresh ends,** no longer when it begins. Uses of one token at the same moment therefore all go on, each
  with its own new token (before: usually the first two, and the rest set off the theft alarm and signed the person out). So a copy that is
  used in the same instant as the original raises no alarm then; the first use after that instant does. A refresh that fails on our side (5xx)
  leaves the token usable.
- **What is written on the row:**

| Reason     | Meaning                                                            | Refresh under way | Presented later | Access token (`AUTH_EVENTS=on`) |
| ---------- | ------------------------------------------------------------------ | ----------------- | --------------- | ------------------------------- |
| `remote`   | closed by somebody else, or from another session                   | refused           | no alarm        | stops at once                   |
| `replaced` | over, followed by a new token (code set up, password change), or the account is being deleted | goes on | no alarm | lives out its minutes |
| `ended`    | signed out by its holder, or closed by the theft alarm (new value) | refused           | theft alarm     | lives out its minutes           |
| none       | used up by a refresh                                               | goes on (two tabs) | theft alarm    | goes on                         |

- **Which sessions:** all, all but one, or these; live rows only. The rows of the session that stays are not touched.
- **Used-up rows** are marked too only on request (`usedUp`). It stops the access token of a session that was over before, but it also silences the
  theft alarm for old tokens, so it is not for a caller that a stolen session alone can reach (table below).
- **A new session is written only if nothing changed since it was allowed:** under the lock, the account is not deleted, suspended or disabled, has
  the same address and store, the password is still the one that was checked, and a code that was set up meanwhile was given.

## The ways

Session list (one, the others), closing by an admin (account page, admin team), session limit, password change, password from the mail link, code
set-up, code reset (store, admin, CLI), `bind-owner`, removing a member, suspending a customer, disabling an admin, deleting an account, signing
out, the theft alarm, and the password reset of the development seed `seed-panel-demo-vendor`.

## Who may silence the theft alarm

A thief who used a stolen token first is found out when the holder comes back with the used-up one. Marking that row hides it.

| Caller                                                             | Used-up rows | Why a thief cannot use it                                                                      |
| ------------------------------------------------------------------ | ------------ | ---------------------------------------------------------------------------------------------- |
| Session list: one, the others                                      | not marked   | a session alone is enough, so live rows only, as before GENEL-20                               |
| Session limit                                                      | not marked   | closes single sessions, live rows only                                                         |
| Code set-up                                                        | not marked   | the session of whoever sets it up goes on, so live rows only, as before GENEL-20               |
| Deleting an account, first step                                    | not marked   | the account can still be signed in to until the last step                                      |
| Password change                                                    | marked       | needs the current password; before GENEL-20 the rows were deleted, with the same effect        |
| New password from the mail link                                    | marked       | needs the mailbox; no session is left                                                          |
| Code reset (admin, store page, CLI), closing by an admin           | marked       | needs an admin or the operator; no session is left                                             |
| `bind-owner`, suspending a customer, disabling an admin            | marked       | needs an admin; no session is left                                                             |
| Removing a member                                                  | marked       | needs the owner of the store, for another account; no session of the member is left            |
| Deleting an account, last step                                     | marked       | the account is gone                                                                            |
| Password reset of the development seed                             | marked       | needs the operator; no session is left                                                         |

Not marked rows of a session that has a live row are quiet all the same once that row is closed: a closed session is no theft (GENEL-12).

## Decisions

- **Password change** and the new token are one transaction, so either both happen or neither. A session that may not go on (it lacks the code that
  is now required) no longer changes the password before it is refused. The rows are kept and marked instead of deleted. The older tokens of
  the session that stays are `replaced`: refused without an alarm, as when they were deleted.
- **Signing out** ends the whole session, also when a refresh has just replaced the token that is sent. The token still sets off the alarm later.
- **Signing out and the theft alarm wait for the lock as long as a refresh** (10 s for a connection, 15 s in all). A sign-out that fails is logged
  with the account id and the kind of error, without the token or an address; the answer stays 204, the browser forgets the session anyway.
- **Theft alarm:** what it closes is the same; when it fires differs only as described above (uses at the same moment, `usedUp`). New is also that
  a refresh under way does not survive it.
- **Deleting an account:** the person may still sign in until the last step, as before, and the token in hand works until then. The last step
  closes again and clears the sign-in records of that time.
- **A sign-in beside "close all sessions"** (account page, admin team) counts as a sign-in after it: nothing was taken from the account, and the
  person could sign in again at once. Where something was taken (suspended, disabled, removed, new password), it is refused.
- **The step between password and code:** the signed ticket carries a keyed fingerprint of the password hash and of the code's stored secret. After
  a new password or a code reset it answers `MFA_TICKET_INVALID`, like an expired one. A ticket for setting a code up has no secret yet; the API
  remembers a reset in process for the five minutes a ticket lives (as it does for spent tickets), so the CLI reset does not reach that one.
  Tickets handed out before the deploy are refused; the person signs in again.
- **A code set-up belongs to the password it was started with.** Every new password (change, mail link, seed reset) removes a set-up that is not
  switched on, under the lock. Starting one writes under the same lock and compares the password hash again, so a start beside the change cannot
  write it back (`PASSWORD_INCORRECT`, with a ticket `MFA_TICKET_INVALID`). Confirming it later answers `MFA_ENROLL_NOT_STARTED`; the person starts
  again. Confirming also checks the session and the password hash under the lock; without a ticket that hash is only the one from the start of the
  same call, so on its own it does not tell an older set-up apart. No password is hashed under the lock.

## Known limits

- **A password change keeps its own session** (same session id). Its refresh tokens are over, but a refresh of that session that is under way at
  that moment goes on, so whoever holds a copy of this session's token and refreshes in that instant stays signed in. Refusing it would sign the
  person out in a second tab. They see one session in the list; closing all sessions or the mail link ends it.
- **An access token lives up to 15 minutes.** It stops at once only for a session closed as `remote`, and only while `AUTH_EVENTS=on`. A copy of
  an access token of the session that changed the password, set a code up, signed out or was closed by the alarm works until it expires.
- **"Close the others" by somebody who knows the password.** After a sign-in of their own they can close the holder's session as `remote`; its old
  tokens then raise no alarm, as before. A stolen session alone cannot do that.
- **A step-up check that was passed** stays with its session through a password change until its time is over, as before.
- `prisma/seed.ts` (development only, refused in production) rewrites the admin's password on every run and closes nothing, as before.

## Files

`auth/events/close-sessions.ts`, `auth/events/revoke-reasons.ts`, `auth/events/auth-events.service.ts`, `auth/auth.service.ts`, `auth/mfa/mfa.service.ts`,
`auth/mfa/mfa-reset.ts`, `admin/admin-account-sessions.controller.ts`,
`admin/admin-team.controller.ts`, `admin/admin-users.controller.ts`, `admin/admin-vendor-bind-owner.service.ts`, `vendor/vendor-team.controller.ts`,
`users/account-deletion.service.ts`, `prisma/dev/seed-panel-demo-vendor.ts`,
`prisma/dev/panel-demo-owner.ts`.

## Acceptance criteria (`test/session-closing.e2e.ts`)

- For every way: a refresh in the middle leaves no session, the session that should stay does, the old device raises no alarm.
- A sign-in in the middle of each way that takes something from the account opens no session.
- A used-up token of an open session still closes everything, also after the thief closed the other sessions or set a code up.
- A set-up started with the old password cannot be confirmed after a new one, nor be written back beside it.
- An old ticket is refused after a password change, a password reset and a code reset.
- The person who changes the password stays signed in; a refresh of the same session beside it works.
- All ways at once on one account: no deadlock, no server error.

## Not touched

Prisma schema, migrations, OpenAPI and the API client, texts, web and phone.
