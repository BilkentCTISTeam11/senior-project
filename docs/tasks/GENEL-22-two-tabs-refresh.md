# GENEL-22: Two open tabs no longer sign the person out

ClickUp: z8tj1j2xb0 (follow-up of GENEL-20). Branch `fix/genel-iki-sekme`, from `main` 0bd6232b2.
Status: implemented; the findings of both reviews (F1 to F5, `keepalive`; R1, R2) are repaired, waiting for the last look. Bug fix, no flag. Web only.

## Goal

The tabs of one browser on one address never renew the session side by side. A tab whose access token was renewed by another tab uses that one.

## Cause

Every `POST /auth/refresh` replaces the refresh cookie. A refresh that arrives with the old cookie after that counts as a stolen token: 401, and
all sessions of the account are closed. `api/client.ts` allowed one refresh at a time per tab, but tabs share the cookie and the access token
(localStorage), so their access tokens run out at the same moment. The second tab sends its refresh before the first answer has brought the new
cookie, and the person is signed out everywhere.

## Decisions

- **A Web Lock (`keyif.auth`) around the requests that give the browser another cookie:** the refresh, signing in and out, registering, accepting
  an invitation, the sign-in code, setting a code up, the password change. All of them go through `apiRequest`, so this is one list of paths.
  Deleting the account (`POST /users/me/delete`) also ends the cookie, but does not take the lock: every session is over then anyway.
- **After getting the lock, look at localStorage first:**

| Stored by another tab meanwhile     | This tab                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------- |
| a live token of the same person     | uses it, no request; if the API refuses that one too, one ordinary refresh |
| nothing (signed out)                | is signed out, no request, so the old person never comes back              |
| a token of somebody else            | is signed out in this tab only; the other person's token stays stored      |
| the same, or storage cannot be read | refreshes as before                                                        |

The same look follows after the answer. A refresh that answers with somebody else's token is not used either, so a request is never sent again
as another person.

- **A tab belongs to the person it was last signed in as, also after it was signed out (F1).** React Query repeats a refused request about a second
  later, by then without a token. Such a request follows the same table: it takes no token of somebody else, does not refresh after a sign-out
  elsewhere, and accepts no answer for somebody else, even with nothing stored. The same person signing in again elsewhere comes back here too.
  Signing in in this tab, or loading the page again, starts afresh. A page opened with an expired token refreshes as before, but takes an answer
  only for the person of that token.
- **Cached answers go with the person (F2).** Their keys (`['me']`, `['rooms']`) name nobody. One subscription to the auth store
  (`auth/personCache.ts`) empties the React Query cache whenever the person of this tab ends or changes; it replaces the two places that did so
  after signing out and after deleting the account. A renewed token and a guest who signs in leave the cache alone. Queries of a page that is on
  screen are reset, not removed (R1): `clear()` does not tell the page, which then keeps the old answer, or stays on "loading" when its request
  was under way. Those pages ask again once React has taken the pages of the person away, so a page behind the gate is not asked for without a
  token. A public page shows its loading state for that moment, because its data does not say whether it was personal. Not when the
  person signs out in this tab: the page then keeps its picture until it is left, as before, and only what is still loading is asked again.
- **"Stored: nothing" now means signed out.** Opening a tab with an expired token used to write that too; it now forgets the token in its own
  memory only.
- **Only a refused refresh (401, 403) signs out.** After a server error (5xx, 429) or no answer the tab keeps its person, and the next request
  tries again. The request itself fails with `SERVER_UNREACHABLE` ("Sunucuya bağlanılamadı.", an existing text) instead of the 401, whose text
  speaks of an expired link (R2). Before, such an answer signed the tab out, which would now also close an open editor and empty the cache for a passing fault.
- **Time limits (F3).** A refresh is given up after 30 s (the server takes 25 s at most) and the lock is free again. The others wait 30 s for the
  lock, signing out only 2 s; then they go on without it, as before this change. A tab that is closed or reloaded gives its lock back at once.
- **`keepalive` on the refresh:** the new cookie arrives even when the page goes away meanwhile. The page has given its lock back by then, so its
  answer can come after somebody else signed in, and the cookie is then the old person's again. Because of F1 the next refresh ends in a
  sign-out, never in a mix of two people.
- **No Web Locks** (plain http, old browser): as before, with the look at localStorage in addition.
- No live sign-out across tabs (`storage` event): a tab still notices at its next refused request.
- The API's theft rule is unchanged.

## Measured (Chromium, real API, the refresh answer takes 120 ms back, tabs 0 to 80 ms apart)

| Code   | Rounds in which a tab was signed out | Refreshes per round |
| ------ | ------------------------------------ | ------------------- |
| `main` | 8 of 8                               | 2                   |
| here   | 0 of 8                               | 1                   |

## Known limits

- **A tab that goes away while its refresh is under way** (reload, close, another address) and another tab that was already waiting for the lock:
  that tab refreshes before the new cookie is there and sets off the alarm (30 of 30 tries in Chromium, the answer taking 300 ms). A tab that
  refreshes later stays signed in (30 of 30; without `keepalive` the cookie was lost in 30 of 30).
- **A refresh that hangs:** signing in in another tab waits for it, 30 s at most. A sign-out goes ahead after 2 s; if the hanging refresh is
  answered after that, the browser may hold a cookie again that the server has already ended.
- **Setting a new password with a mail link signs every tab of the browser out,** also when the link belongs to another account. The API answers
  204 without a person and the link's token is random, so the page cannot know whose password it was. Nothing is lost on the server: the person
  signs in again.
- **During a deploy, once:** a tab that still runs the old version takes no lock and stores "nothing" for its own reasons (an expired token, a
  5xx), so it can still sign the others out until it is reloaded.
- **Sending a message to the assistant** does not go through the refresh (it spends credits and is never repeated). With an expired token it still
  says that the session has ended, as before this change.
- **The Expo web build that shows the web app in an iframe (QA only)** refreshes by itself and takes no lock.
- **Only one address.** Locks and localStorage belong to one origin, and so does the cookie (it names no domain), so other subdomains are not
  affected.
- The person's token is stored just after the lock is given back when signing in. A tab that refreshes in that instant gets the new session's
  answer: the same person goes on, somebody else is signed out in that tab.

## Files

`apps/web/src/api/client.ts`, `apps/web/src/api/authLock.ts` (new), `apps/web/src/auth/auth.store.ts`,
`apps/web/src/auth/personCache.ts` (new), `apps/web/src/auth/auth.api.ts`, `apps/web/src/pages/auth/DeleteAccountPage.tsx`, `apps/web/src/main.tsx`,
`apps/web/src/assistant/chat.api.ts`, `apps/web/src/lib/errorText.ts`; tests `apps/web/src/api/client.tabs.test.ts`, `apps/web/src/auth/personCache.test.tsx`,
`apps/web/e2e/two-tabs-refresh.spec.ts`.

## Acceptance criteria

- Two and five tabs whose token runs out together: one refresh, nobody is signed out, every request is answered.
- Every row of the table above; Web Locks missing or refused; localStorage blocked; a refresh that hangs; a tab that is closed while it refreshes gives the lock back.
- After a sign-out or a change of person elsewhere, the request that React Query repeats leaves the tab signed out, with no data of the first
  person on the page (unit tests and the Playwright spec).
- A public page that is loading when the session ends elsewhere still loads.
- `principalScope` still stops a request when the person changes.
- Embedded pages (the phone app refreshes) and the reload for Cloudflare Access are unchanged.
- The Playwright spec fails on `main` and passes here.

## Not touched

`apps/api`, packages, mobile, texts, editor files.
