# GENEL-18: the code step at sign-in in the phone app (M2c)

Status: implemented on `feat/genel-telefon-kod-adimi`, waiting for review. Owner approved 24 Dec 2026.
Basis: `docs/architecture/mobile-admin-vendor-access.md` (O2, M2c), GENEL-01 (rules of the code screens), GENEL-12 (vendor set-up on the web).

## Goal

An account with a sign-in code can sign in to the phone app. Today the app shows "Bir şeyler ters gitti" after the right password.

## Rules

1. `401 MFA_REQUIRED` with a ticket replaces the password form with the code step, on the same screen, so the way back to where the person
   came from (`returnTo`) stays. Six digits, or a recovery code; `POST /auth/mfa/verify`; then the same steps as after a password alone.
2. The rules of the web's `MfaCodeStep` hold: a wrong code can be corrected; `MFA_TOO_MANY_ATTEMPTS`, `MFA_TICKET_INVALID` and the end of the
   ticket's time (`exp - iat`, counted from its arrival) end the step with a reason and "Baştan giriş yap" (e-mail kept); "Farklı hesapla
   giriş yap" empties it; while a code is checked the ways out are off, and come back with a note after 20 seconds.
3. Leaving aborts the request. An answer that still arrives is not adopted, and the session it opened is signed out on the server; the
   same when the person leaves while the tokens are being stored, or when the secure store refuses them (then with the general error).
   An account that was signed in stays as it was. A session made by a request whose answer never reaches the phone stays in the
   server's list until it expires or the session limit closes it; nobody holds its token.
4. `MFA_ENROLL_REQUIRED` and `MFA_ENROLL_ON_CONSOLE` (what the API answers to an admin on the phone's host): one sentence on the password form
   that the set-up is done in a browser. The app has no set-up.
5. The ticket is held in the screen's memory only: no storage, no log, no route parameter. If the system closes the app meanwhile, the person
   signs in again.
6. No capability is asked. The step starts only from the API's own answer, so an older API, or one with the codes off, gives exactly today's sign-in.
7. The step is left by the arrow, Android's back (only while no other screen lies over it) or its buttons. iOS's back swipe is off
   there: it would leave the sign-in as a whole, also during a check that may already have used the code.
8. Once the password was accepted, an older stored session (the app was started offline) is not tried again when the person comes back
   from the authenticator app. It stays stored for the next start of the app, until a sign-in replaces it.
9. The sign-in with a code goes through the same `adoptTokens` as the others: device key, owner-bound scans, waiting uploads and app lock follow
   from the session as before.

## Differences from the web, on purpose

- The app's requests end after 20 seconds. The code check may take 60, so that the note after 20 seconds is true and the answer can still come.
- A 5xx counts as a lost answer: it can come after the code was used.
- The six digits are emptied after every refusal or lost answer; the next try needs the next code. A recovery code stays.
- A lost answer has its own text: the code may have been used up, so take the next one (or another recovery code).
- "Telefonum yanımda değil" makes no sense inside a phone app: "Doğrulama uygulamamı açamıyorum: kurtarma kodu kullan".
- "Uygulama" alone would mean Renoda here: texts say "doğrulama uygulaman". A refused recovery code is not told to look in that app.
- The recovery field does not take the system's one-time code; the six-digit field does.
- The step moves above the keyboard (`Screen keyboardInsets`): the number pad has no key to close it.
  That option is iOS only. On Android the system's own resizing is relied on; not seen on a device.
- "Doğrula" needs six digits (or a recovery code): an incomplete code would only be refused.

## Files

- `apps/mobile/src/auth/mfa.ts`, `MfaCodeStep.tsx` (new), `session.ts` (`verifyMfa`, error details), `app/auth/login.tsx`, `ui/AppBar.tsx`
  (`backDisabled`), locales.
- `apps/web/src/i18n/locales/{tr,en}.json`: only `vendorTwoStep.beforeApp`.

## Acceptance criteria

1. Code and recovery code sign a vendor in; `returnTo` and role homes work as after a password.
2. Wrong code, too many attempts, expired ticket, slow, lost and late answers, and both ways back behave as above (jest).
3. Nothing of the ticket or a code reaches storage, the log or the address (jest, browser).
4. The field offers the one-time-code fill; labels, hint and errors are read out; targets are at least 44 px; 390 px without sideways scroll.
5. With the codes off, the sign-in sends the same one request as today. One text is new there: `RATE_LIMITED` and `LOGIN_DELAYED` say to
   wait instead of the general error.
6. The web's set-up page says that the app needs its newest version.

## Not touched

API, Prisma, OpenAPI, api-client, native modules, the panel's fresh check (`StepUpPrompt`).

## Open, for the owner

- The order: first the store build with this step, on the vendors' and admins' phones; then `MFA_VENDOR=optional` (and `MFA_ADMIN=required`).
  The other way round, a vendor who sets a code up cannot sign in to the older app, and admins cannot sign in there at all.
- The client version header that M2c also names is not built: no server part reads it.
