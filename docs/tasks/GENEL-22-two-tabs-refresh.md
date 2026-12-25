# GENEL-22: Two open tabs no longer sign the person out

ClickUp: z8tj1j2xb0 (follow-up of GENEL-20). Branch `fix/genel-iki-sekme`, from `main` 0bd6232b2.
Status: implemented, waiting for review. Bug fix, no flag. Web only.

## Goal

The tabs of one browser on one address never renew the session side by side. A tab whose access token was renewed by another tab uses that one.

## Cause

Every `POST /auth/refresh` replaces the refresh cookie. A refresh that arrives with the old cookie after that counts as a stolen token: 401, and
all sessions of the account are closed. `api/client.ts` allowed one refresh at a time per tab, but tabs share the cookie and the access token
(localStorage), so their access tokens run out at the same moment. The second tab sends its refresh before the first answer has brought the new
cookie, and the person is signed out everywhere.

## Decisions

- **A Web Lock (`keyif.auth`) around everything that changes the cookie:** the refresh, signing in and out, registering, accepting an invitation,
  the sign-in code, setting a code up, the password change. All of them go through `apiRequest`, so this is one list of paths.
- **After getting the lock, look at localStorage first:**

| Stored by another tab meanwhile     | This tab                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------- |
| a live token of the same person     | uses it, no request; if the API refuses that one too, one ordinary refresh |
| nothing (signed out)                | is signed out, no request, so the old person never comes back              |
| a token of somebody else            | is signed out in this tab only; the other person's token stays stored      |
| the same, or storage cannot be read | refreshes as before                                                        |

The same look follows after the answer. A refresh that answers with somebody else's token is not used either, so a request is never sent again
as another person.

- **"Stored: nothing" now means signed out.** Opening a tab with an expired token used to write that too; it now forgets the token in its own
  memory only. A refresh that fails on the server's side (5xx, 429) signs out only the tab that asked, as before.
- **Waiting ends after 30 s** (a refresh on the server takes 25 s at most). Then the tab goes on without the lock, as before this change. A tab
  that is closed or reloaded gives its lock back at once.
- **No Web Locks** (plain http, old browser): as before, with the look at localStorage in addition.
- No live sign-out across tabs (`storage` event): a tab still notices at its next refused request.
- The API's theft rule is unchanged.

## Measured (Chromium, real API, the refresh answer takes 120 ms back, tabs 0 to 80 ms apart)

| Code   | Rounds in which a tab was signed out | Refreshes per round |
| ------ | ------------------------------------ | ------------------- |
| `main` | 8 of 8                               | 2                   |
| here   | 0 of 8                               | 1                   |

## Known limits

- **A tab that goes away while its refresh is under way** (reload, close, another address). The server has replaced the token, but the browser
  never gets the new cookie, so the next refresh sets off the alarm. As before this change. Measured in Chromium with an answer that takes 300 ms:
  the cookie is lost in 30 of 30 tries. With `keepalive: true` on the refresh it arrives in 30 of 30, and another tab that refreshes afterwards
  stays signed in. A tab that was already waiting for the lock still refreshes too early (30 of 30). Proposal, not part of this change.
- **A refresh that hangs for more than 30 s:** the others go on without the lock and may then use a cookie that was replaced. Signing in or out
  in another tab waits for it as well, 30 s at most.
- **Only one address.** Locks and localStorage belong to one origin, and so does the cookie (it names no domain), so other subdomains are not
  affected.
- The person's token is stored just after the lock is given back when signing in. A tab that refreshes in that instant gets the new session's
  answer: the same person goes on, somebody else is signed out in that tab.

## Files

`apps/web/src/api/client.ts`, `apps/web/src/api/authLock.ts` (new), `apps/web/src/auth/auth.store.ts`, `apps/web/src/assistant/chat.api.ts`;
tests `apps/web/src/api/client.tabs.test.ts`, `apps/web/e2e/two-tabs-refresh.spec.ts`.

## Acceptance criteria

- Two and five tabs whose token runs out together: one refresh, nobody is signed out, every request is answered.
- Every row of the table above; Web Locks missing or refused; localStorage blocked; a refresh that hangs; a tab that is closed while it refreshes gives the lock back.
- `principalScope` still stops a request when the person changes.
- Embedded pages (the phone app refreshes) and the reload for Cloudflare Access are unchanged.
- The Playwright spec fails on `main` and passes here.

## Not touched

`apps/api`, packages, mobile, texts, editor files.
