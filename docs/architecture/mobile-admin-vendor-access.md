# Admin and vendor sign-in inside the phone app: how to make it safe

Status: **Decided** (founder decisions of 2026-11-30 in section 5; implementation starts with M1 and M2). Written 2026-11-30 against `origin/main`
b69319210; file and line references are to that commit. A short Turkish summary for the founder is at the end.

Why this exists: the founder decided on 2026-11-30 that admin and vendor sign-in **will** exist in the phone
app ("Telefonda da admin ve vendor girişleri olabilecek, burayı nasıl yapacağız ayrı bir iş olarak araştır").
The web admin console moves behind Cloudflare Access on `admin.renoda.app`
([subdomains-partner-admin.md](subdomains-partner-admin.md)), but Access cannot sit in front of `m.renoda.app`,
the host the app talks to (`docs/ops/deploy-ai-server.md:24-27`). This document says what replaces Access on
the phone.

Boundary: a separate hardening plan for `m.renoda.app` is being written elsewhere and was not available here.
Edge rules, sign-up closure and rate limits on that host (section 4, O7) overlap with it and must be merged
with it, not duplicated.

---

## 1. Today, verified in the code

**Signing in.**

- One login screen for every role; it calls `POST /auth/login` with e-mail and password and then routes by role
  (`apps/mobile/src/app/auth/login.tsx:29-37`, `apps/mobile/src/auth/session.ts:188-194`,
  `apps/mobile/src/auth/roles.ts:6-8`).
- The refresh token is stored with `expo-secure-store`, readable only while the device is unlocked and never
  restored to another device (`apps/mobile/src/auth/tokenStorage.ts:3-4`). The access token lives in memory only
  (`session.ts:119`). Refresh sends the token in the body (`session.ts:261`); the server rotates it and revokes
  every session of the user when a rotated token is presented again (`apps/api/src/auth/auth.service.ts:346-358`).
- Nothing ties a refresh token to the phone it was issued to: the session row holds a hash, an expiry and a
  user agent string (`apps/api/prisma/schema.prisma:170-183`). Lifetimes are the same for every role: 15 minutes
  for access, 30 days for refresh (`infra/.env.production.example:82-83`).
- No second factor, no passkeys, no app or device attestation, no biometric lock (no such dependency in
  `apps/mobile/package.json`), no client version header (the only custom header, `X-Client-Timeout-Ms`, is
  removed before sending: `apps/mobile/src/api/nativeFetch.ts:7-28`).

**What "admin on the phone" really is.**

- The admin tab is a list of links that open the **web** admin console in a WebView at
  `m.renoda.app/admin/...` (`apps/mobile/src/account/RoleOverview.tsx`, `apps/mobile/src/app/admin-panel.tsx:2`,
  `apps/mobile/src/panel/tools.ts:25-36`). The only native admin call is `GET /api/v1/admin/me`
  (`apps/mobile/src/panel/panel.api.ts:12`).
- Vendors have native screens (overview, inbox, object capture, product list:
  `apps/mobile/src/vendor/vendor.api.ts`, `inbox.api.ts`, `apps/mobile/src/objectCapture/products.api.ts`) and
  the web vendor panel in a WebView for the rest (`apps/mobile/src/panel/tools.ts:8-20`).
- The native side gives the page an access token when the page says `ready`
  (`apps/mobile/src/panel/usePanelBridge.ts:62`, `apps/mobile/src/embed/core.ts:36-38`). The page then calls the
  API **itself** with that bearer token. Only native may refresh; the page asks with an `auth/refresh` message,
  at most three times a minute (`core.ts:39-49`). The WebView accepts one origin and one path prefix
  (`apps/mobile/src/panel/model.ts:38-47,54-75`) and its stored token is cleared on close (`model.ts:81`).

**Two consequences that shape everything below.**

1. **Per-request proofs made by native code cannot cover the page's requests.** Whatever proves "this is our
   app on this device" has to happen where native is in control: at login and at refresh. Its result must
   travel inside the access token as claims, and admin access tokens on the phone must be short.
2. **The phone door is open to any browser today.** `m.renoda.app/login` exists, and the panel wrapper renders
   the console when the page is not embedded (`apps/web/src/embed/EmbedPanel.tsx:7-9`). So "admin in the app"
   currently means "anyone on the internet who knows an admin password", not "someone holding the app".

**What the server already does well.**

- Admin routes check the live membership, status and area on every request
  (`apps/api/src/auth/guards/roles.guard.ts:33-52`, `apps/api/src/admin/admin-access.ts:14-40`); vendor routes
  check live team membership (`apps/api/src/tenancy/tenant.guard.ts:68-76`).
- `GET /admin/me` returns the areas the admin may use (`apps/api/src/admin/admin-team.controller.ts:98-105`).
  **Both** the phone's tool list (`RoleOverview.tsx` with `adminToolsForAreas`) and the web console's navigation
  (`apps/web/src/admin/access.api.ts:17`, `apps/web/src/admin/components/AdminPage.tsx:15-18`) are built from
  that answer. A server-side change to that answer changes both, with no app release.
- Every admin decision is written to an append-only log (`apps/api/src/audit/audit.service.ts:26-43`). Sign-ins
  are not logged.
- Sessions are closed as a side effect of disabling an admin, suspending a user, removing a vendor team member
  and changing or resetting a password (`apps/api/src/admin/admin-team.controller.ts:263`,
  `admin-users.controller.ts:280`, `apps/api/src/vendor/vendor-team.controller.ts:255`,
  `auth.service.ts:459,489`). Nobody can list their own sessions or close a single one.
- Login is limited to 10 attempts a minute **per address** (`apps/api/src/auth/auth.controller.ts:107`). There is
  no per-account limit; the only per-account failure counter is on account deletion
  (`apps/api/src/users/account-deletion.service.ts:104`).

**Distribution.** Android is shared as an APK file; iOS uses free provisioning, and TestFlight needs the paid
Apple Developer Program (`docs/ops/deploy-ai-server.md:290-291`, `docs/ops/mobile.md:73`). The bundle and
package id is `com.keyif.app` (`apps/mobile/app.config.ts:17,27`). The app already ships its own native module
in Swift and Kotlin (`apps/mobile/modules/capabilities`), so native code can be added without new tooling.

---

## 2. What Access gives the web console, and what the phone must get instead

| Access gives | Phone equivalent |
| --- | --- |
| A second identity check before the origin sees any request | A second factor at sign-in (O2) |
| Login page and admin API are not reachable by strangers | Only our genuine app on a real device can obtain an admin session on the mobile host (O4), plus edge rules (O7) |
| Central session length and a list of who may enter | Short admin sessions on the phone, a session list, remote close (O5, O6) |
| One switch to cut everybody off | Kill switch for admin on the mobile host (exists in the subdomain plan as `APP_ADMIN`) |

No single control replaces Access. The recommendation is a small stack, ordered so that the cheapest and
strongest pieces land first.

---

## 3. Threats

| # | Threat | Today |
| --- | --- | --- |
| T1 | A password is phished, reused or guessed | Full admin or vendor access from anywhere |
| T2 | A refresh token is copied off a phone (malware, backup, a leaked log) | Works from any machine for up to 30 days, until the owner's next refresh trips reuse detection |
| T3 | An unlocked phone is lost or borrowed | Whoever holds it is the admin or the vendor |
| T4 | Scripts call the admin or vendor API directly (credential stuffing, probing for bugs) | Only the per-address rate limit stands in the way |
| T5 | The web panel in the WebView runs hostile script (a bug in the console) | The script holds a 15-minute token with the admin's full rights |
| T6 | A modified or repackaged copy of the app | Indistinguishable from the real one |
| T7 | A legitimate admin account does something destructive from the phone | Logged afterwards, not limited beforehand |
| T8 | Nobody notices any of the above | Sign-ins are not recorded; no alerts |

---

## 4. Options

Cost is given as code effort (S: one agent session, M: two or three, L: more) and what the founder must set up.

### O1. Bind the role to the mobile surface and give admins a smaller toolbox on the phone

- **What.** The subdomain plan already makes the API know that a request came through the mobile host
  (`X-Renoda-Surface: app`). On that surface: admins get only the areas listed in a setting
  (`APP_ADMIN_AREAS`), and no route that is reserved to the super admin. `GET /admin/me` returns the reduced
  list, so the phone and the web console hide the rest by themselves. Admin team management, platform settings,
  plans and costs stay on `admin.renoda.app` behind Access.
- **Areas alone are not enough.** A route needs only **one** of its areas, and two things the founder would
  expect to be off the phone are reachable through an allowed area: the costs pages are marked
  `settings` **or** `catalog` (`apps/api/src/admin/admin-costs.controller.ts:54`), and the CSV exports sit under
  `vendors`, `audit` and "every area" (`admin-vendors.controller.ts:167`, `admin-audit-log.controller.ts:83`,
  `admin-insights.controller.ts:128,265`, `admin-team.controller.ts:155`). So this option also needs a
  per-route marker, "not on the phone", checked in the same guard, on the costs controller and the five export
  handlers.
- **It does not wait for `SURFACE_ENFORCEMENT=enforce`.** The switch-over runs a week in `log`. This rule has
  its own setting and applies as soon as the trusted header says `app`.
- **Closes.** T7, and shrinks T1, T2, T5: a stolen phone session cannot create admins or change settings.
- **Does not close.** Sign-in itself.
- **Cost.** S, server only, no app release, no schema change. The super admin shortcut in `adminMay`
  (`apps/api/src/admin/admin-access.ts:36`) must also respect the surface. Founder: decide which areas (MD1).

### O2. A second factor at sign-in (TOTP now, passkeys later)

- **What.** After the password, the API answers `MFA_REQUIRED` with a short-lived ticket; the app or page sends
  the six-digit code from an authenticator app; only then are tokens issued. It belongs in the one place tokens
  are minted (`apps/api/src/auth/auth.service.ts:537-542`), so login, refresh, invite acceptance and password
  change are all covered. Mandatory for every admin on every surface; optional for vendors at first.
- **Enrollment.** Admins enroll on `admin.renoda.app` only, where Access is already a second check. When the
  factor is required and an admin has none (a new invite, the bootstrap admin, a reset): on the admin surface
  the password gives an **enrollment-only** ticket that can do nothing but set up the factor, and tokens are
  issued once it is confirmed; on every other surface, the phone included, sign-in is refused with a message to
  enroll on the admin console first. Vendors enroll in their panel settings.
- **It does not depend on the surface switch.** The rule lives where tokens are minted and follows the role,
  so it is in force on every host as soon as its own setting says `required`, whatever `SURFACE_ENFORCEMENT`
  says.
- **Recovery.** Ten single-use recovery codes shown once. Another super admin can reset a member's factor from
  the Access-protected console (audited). For the last super admin: a command of the existing bootstrap CLI on
  the server (`apps/api/src/bootstrap/cli.ts`). **Password reset must not remove or skip the factor**
  (`auth.service.ts:431-465` issues no tokens, which is right; keep it so).
- **Closes.** T1, most of T4. Until attestation is enforced it is the **only real gate** on the mobile host
  (section 1, consequence 2), which is why it comes first.
- **Does not close.** Real-time phishing of the code (attestation and passkeys do), T2, T3.
- **Cost.** M: API (secret encrypted at rest with a new key, replay protection, tickets, recovery codes), web
  pages on the admin and partner surfaces, a second step on the phone's login screen (app release). No Apple or
  Google setup. Old app builds get an error they do not understand and cannot sign in as admin; acceptable,
  because the only admins are the team. Add a client version header and an `auth-mfa@1` key to the capability
  list the app already reads (`apps/api/src/health/health.controller.ts:25-31`,
  `apps/mobile/src/api/serverCapabilities.ts`) so later changes can be gated properly.
- **Passkeys instead of TOTP.** Stronger (cannot be phished), but they need: the paid Apple program, the
  Associated Domains capability, and two files served **publicly** from the passkey's domain
  (`/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json`), while `renoda.app` and
  `admin.renoda.app` are behind Access; a passkey bound to `renoda.app` would also be valid on every subdomain,
  which cuts across the per-surface isolation. Good second step for admins once the store accounts exist; not
  the first.

### O3. Sessions bound to the device

- **What.** At sign-in, native code creates a non-exportable key in the phone's secure hardware (Secure Enclave
  on iPhone, hardware keystore on Android) and registers the public half with the session. Every refresh must
  be signed by that key over a fresh server challenge. Access tokens stay ordinary bearer tokens, because the
  page needs them.
- **Closes.** T2: a copied refresh token cannot be used elsewhere. With the key set to require Face ID or
  fingerprint, also much of T3.
- **Does not close.** T1 on its own: a script with a password can register its own key. It needs O2 or O4.
- **Cost.** M: native code in the existing module on both platforms, a `devices` table, refresh changes on both
  sides (app release). No Apple or Google setup.

### O4. Proof that it is our app on a real device (App Attest, Android key attestation, Play Integrity)

- **What.** At sign-in and at refresh (never per request), the app proves its identity to the API, and the
  result is written into the session and the access token (`att: none | key | attested`). Policy on the mobile
  surface: an `ADMIN` token without `attested` is refused once enforcement is on. **That closes the browser door
  on `m.renoda.app` on the server side**, which nothing else does.
  - iPhone: App Attest. The attested key can be the device key of O3. Not available in the simulator. The
    capability and the paid-program requirement are to be confirmed against Apple's documentation (the page
    could not be read while writing this).
  - Android, today's APK distribution: hardware **key attestation**. The certificate chain of the O3 key states
    the package name, the signing certificate and the boot state, and is checked against Google's attestation
    roots. It needs no Play listing. These details are from general knowledge, not checked against the
    Android documentation while writing this: confirm them, and measure coverage across manufacturers, before
    relying on it.
  - Android, once the app is on Play: **Play Integrity**. It recognises only installs made by Google Play
    (`appRecognitionVerdict`, `appLicensingVerdict`), so it **cannot be enforced while the app is shared as an
    APK**. Default quota is 10,000 requests a day (Android developer docs, checked 2026-11-30).
- **Closes.** T4, T6, and the phishing gap left by TOTP (a phished password and code cannot produce an attested
  session from the attacker's machine).
- **Does not close.** A rooted device with enough effort; T5.
- **Cost.** L: server-side verification of three formats, native code, a `off | log | enforce` switch. Must have
  a bypass outside production: simulators, the Expo web QA build and the test suites that sign in as vendor and
  admin (`apps/mobile/e2e/web/roles.spec.ts`, `panel.spec.ts`, the Maestro flows) cannot attest.
- **Founder setup.** Apple Developer Program and the App Attest capability on the app id; Google Play Console,
  an internal testing track, Play App Signing and a linked Google Cloud project for Play Integrity. **Decide the
  final bundle id first** (`com.keyif.app` or a Renoda name): attested keys and store listings are bound to it,
  and changing it later means a new app.

### O5. Short admin sessions on the phone and a fresh check for risky actions

- **What.** Lifetimes by role and surface, set where tokens are minted: for an admin on the phone, access
  5 minutes and the whole session at most 12 hours (D7 uses the same number for Access). Today every rotation
  issues a refresh token with a full new lifetime (`apps/api/src/auth/auth.service.ts:558-572`), so a cap needs
  the sign-in time to travel through rotation: it goes into the signed refresh token and is copied forward, and
  the new expiry is cut at sign-in time plus the cap. No schema change. Risky actions require a
  factor check in the last few minutes; otherwise the API answers `STEP_UP_REQUIRED`. On the web that is a
  dialog. In the WebView the page sends a new `auth/stepUp` message, native shows the prompt, calls the API and
  delivers the fresh token through the existing `auth/token` message. The message must be added to both copies
  of the protocol (`apps/web/src/embed/protocol.ts:66-70`, `apps/mobile/src/editor/protocol.ts`); a parity test
  keeps them equal (`apps/web/src/embed/protocolParity.test.ts`).
- **Closes.** Most of T3 and T5 (a stolen page token is short-lived and cannot do the risky things), T7.
- **Cost.** S for lifetimes (server only). M for step-up (API, web, bridge message, app release).

### O6. See and stop: sign-in log, new-device mail, session list, remote close, per-account backoff

- **What.** A sign-in events table (success, failure, wrong code, token reuse, step-up, close) with surface,
  device and address; a mail on sign-in from a new device, and for admin sign-ins on the phone also to the
  super admins; "my sessions" with "close this one" for admins and vendors; "close all sessions" for a member in
  the admin console; a growing delay per account and address after failed sign-ins, using the existing counter
  (`apps/api/src/rate-limit/per-user-throttle.ts:34-73`). A hard per-account lock is avoided on purpose: it would
  let a stranger lock an admin out.
- **Closes.** T8, and limits T1 and T4.
- **Cost.** M, mostly API and two small pages. The log holds addresses and device ids: set a retention period
  (MD6) and mention it in the privacy notice.

### O7. Edge rules on the mobile host

- **What.** On `m.renoda.app`: a rate rule for `/api/v1/auth/*`; `/api/v1/admin/*` and `/admin*` only from
  Türkiye (with a way to lift it when an admin travels); keep sign-up and `/docs` closed
  (`infra/Caddyfile.tunnel:33-38,44-46`).
- **Closes.** Part of T4. Cheap noise reduction, not a control to rely on.
- **Cost.** Founder clicks only. **Belongs to the separate `m.renoda.app` plan**; listed here so the two agree.

### O8. A second, Access-protected host for the app's admin traffic

Three ways to let a native app through Access, all examined, none recommended as the main path:

- **(a) An Access service token inside the app.** One secret shipped in every copy; anyone can extract it. It
  proves "some copy of our app", less than O4 does, and rotating it needs an app update. Rejected.
- **(b) Client certificates (mutual TLS).** Cloudflare can issue client certificates and a WAF rule can require
  one on a host (up to 100 active certificates per zone by default; plan availability to confirm). Strong, but
  React Native's network stack and the WebView do not present client certificates without native work on both
  platforms, and each device's certificate needs issuing, renewing and revoking. L. Keep as the fallback if
  attestation proves unreliable.
- **(c) Managed phones.** Install the Cloudflare One client on each admin's phone and let Access accept that
  client's session instead of a browser login ("Authenticate with Cloudflare One Client", marked beta). The
  app's admin WebView and API base would point at the Access-protected host, which needs a second trusted
  origin in the app (`apps/mobile/src/panel/PanelWebView.tsx:20`) and an app release. It is the only option
  that literally puts the phone "behind Access", and only for admins (vendors cannot be asked to install it).
  The documentation does not say whether it works for native app traffic; a one-day trial would settle it (MD5).

### O9. Biometric lock inside the app

- **What.** For admin and vendor accounts, ask for Face ID or fingerprint when the app returns to the
  foreground after a few minutes. Best combined with O3 (the device key itself requires the biometric).
- **Closes.** T3.
- **Cost.** S, one Expo package and a usage text; ships with O3.

### Summary

| Option | T1 | T2 | T3 | T4 | T5 | T6 | T7 | T8 | App release | Apple/Google setup |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| O1 smaller admin toolbox on the phone | part | part |  |  | part |  | yes |  | no | no |
| O2 second factor | yes |  |  | most |  |  |  |  | yes (phone step) | no |
| O3 device-bound session |  | yes | part |  |  |  |  |  | yes | no |
| O4 attestation | yes |  |  | yes |  | yes |  |  | yes | yes |
| O5 short sessions, step-up |  | part | most |  | most |  | yes |  | lifetimes no; step-up yes | no |
| O6 log, mail, session list |  |  |  | part |  |  |  | yes | small | no |
| O7 edge rules |  |  |  | part |  |  |  |  | no | no (Cloudflare) |
| O9 biometric lock |  |  | yes |  |  |  |  |  | yes | no |

---

## 5. Recommendation

1. **Admins: stack O1 + O2 + O5 first, then O3 + O9, then O4.** The first three need no store account and are
   mostly server work; together they turn "password from anywhere" into "password plus code, a short session
   and a reduced toolbox". O4 is what finally shuts the browser door on the mobile host, but it waits for the
   Apple and Google accounts.
2. **Vendors: the same building blocks, softer settings.** Second factor optional now and required for store
   owners at public launch (MD3); device-bound sessions and the biometric lock for everyone; attestation in
   log-only mode, enforced later only for risky vendor actions.
3. **O6 for both roles**, early: without it nobody would notice a problem.
4. **Not recommended now:** passkeys before the store accounts exist; a secret baked into the app; client
   certificates; the managed-phone route except as an optional trial.

**What must be live before the web switch-over (S1 in the subdomain plan):** M1 and all of M2 (M2a, M2b and M2c) below.
M2c is the phone's own second step and needs an app build on the admins' phones. It is in the gate on purpose:
once the factor is required, a build without M2c cannot finish an admin sign-in, and existing admin sessions
on the phone end at their next refresh. If the founder prefers not to wait for that build, the gap is safe but
real: admins use the web console, and the phone's admin sign-in is closed, not open, until the build arrives.
From the gate on, an admin without an enrolled factor cannot sign in on the mobile host by any client, and one
with a factor gets a short session and the reduced toolbox. Until then, the admin API on `m.renoda.app` is
protected by the password alone, as it is today; the Access prompt on `admin.renoda.app` does not change that.

**Residual risk after everything:** script running inside the web console in the WebView can use the page's
token for its few minutes within the reduced toolbox; a determined attacker with a rooted phone can defeat
attestation; an attestation outage must fail closed for admins (they have the web console) and open, with
logging, for vendors.

### Phases

Same rules as the subdomain plan: flags default to off, one phase is one reviewable change sized for one
Opus-medium agent session, schema changes are additive and must pass the migration-chain job in CI
(`apps/api/package.json:34`). Token changes go into `issueTokens` and therefore come **after P3a** of the
subdomain plan (same function); M1 also needs P4 and the mobile host mapped to the `app` surface
(`MOBILE_SURFACE=app`, which can be turned on before the web switch-over).

| # | Phase | Scope | Main files | Flag (default) | Tests | App release |
| --- | --- | --- | --- | --- | --- | --- |
| M0 | Decisions | MD1 to MD6 | this document | n/a | n/a | no |
| M1 | Smaller admin toolbox and short admin sessions on the phone | `APP_ADMIN_AREAS`; a per-route "not on the phone" marker on the costs controller and the five export handlers; no super-admin-only routes on `app`; `/admin/me` returns the reduced areas; access and session lifetimes by role and surface, with the sign-in time carried in the refresh token (no schema change). In force whenever the header says `app`, independent of `SURFACE_ENFORCEMENT` | `apps/api/src/admin/admin-access.ts`, `apps/api/src/auth/guards/roles.guard.ts`, `apps/api/src/admin/admin-team.controller.ts`, `admin-costs.controller.ts` and the export handlers, `apps/api/src/auth/auth.service.ts`, `env.schema.ts` | `APP_ADMIN_AREAS` (unset = all areas), `APP_ADMIN_SESSION_TTL` (unset = today) | unit: `adminMay` by surface; API integration (CI): a super admin on `app` is refused the team, settings, costs and export routes and gets the reduced `/admin/me`; a session older than the cap cannot refresh; the same token on `admin` is not | no |
| M2a | Second factor: API | TOTP enrollment (enrollment-only ticket on the admin surface, refusal elsewhere), ticket, verify, recovery codes, reset by a super admin, CLI reset, `amr` and `mfa_at` claims, `auth-mfa@1` capability | `apps/api/src/auth/mfa/*` (new), `auth.service.ts`, `auth.controller.ts`, `apps/api/prisma/schema.prisma` (+ migration), `apps/api/src/bootstrap/cli.ts`, `apps/api/src/health/capabilities.ts` | `MFA_ADMIN=off or optional or required` (`off`), `MFA_VENDOR` (`off`) | unit: code window, replay, recovery code single use; API integration: login with and without factor per role and flag, password reset does not clear it, last super admin cannot be locked out | no |
| M2b | Second factor: web | enrollment and login step on the admin and partner surfaces; reset in the admin team page | admin and partner route modules and pages from P5/P6 of the subdomain plan | same flags | vitest; Playwright (local, surfaces config) | no |
| M2c | Second factor: phone | second step on the login screen; client version header | `apps/mobile/src/app/auth/login.tsx`, `apps/mobile/src/auth/session.ts`, `apps/mobile/src/api/nativeFetch.ts` | same flags | jest next to the session tests; Maestro sign-in flow | yes |
| M3 | See and stop | sign-in events, new-device mail, session list and close, per-account backoff | `apps/api/src/auth/*`, `apps/api/src/mail/mail.service.ts`, schema (+ migration), settings pages on web and phone | `AUTH_EVENTS`, `AUTH_NEW_DEVICE_MAIL`, `LOGIN_BACKOFF` (all `off`; built, see notes) | unit and API integration; retention job test | small |
| M4 | Step-up for risky actions | `STEP_UP_REQUIRED`, `/auth/step-up`, a decorator for risky routes, web dialog, `auth/stepUp` bridge message | API auth, both protocol copies, `apps/mobile/src/embed/core.ts`, `apps/mobile/src/panel/usePanelBridge.ts`, web API client | `STEP_UP=off or log or enforce` (`off`) | protocol parity test; unit for the bridge core; API integration for one admin and one vendor route | yes |
| M5 | Device-bound sessions and biometric lock | hardware key at sign-in, signed refresh, `devices` table, lock on return to foreground | `apps/mobile/modules/capabilities` (Swift, Kotlin), `session.ts`, API refresh path, schema (+ migration) | `DEVICE_BINDING=off or log or enforce` (`off`) | native unit tests in the module's test folder; API integration: refresh without or with a wrong signature is refused in `enforce`; old sessions keep working in `log` | yes |
| M6 | Attestation | App Attest, Android key attestation, later Play Integrity; `att` claim; admin on `app` requires it | API verifiers (new module), the native module, `auth.service.ts` | `DEVICE_ATTESTATION=off or log or enforce` (`off`; `enforce` only in production) | unit: verifiers against recorded real attestations and tampered copies; API integration with the bypass; a week in `log` on real phones before `enforce` | yes |
| M7 | Vendor tightening | factor required for store owners; attestation required for chosen vendor actions | flags and copy | `MFA_VENDOR=required-owner` | API integration | no |
| M8 | Optional trial | managed-phone route (O8c), one day | none merged | n/a | a written result | no |

Order: `M1`, then `M2a` (both edit `auth.service.ts`, so one after the other); then `M2b` and `M2c` side by
side; `M3` and `M4` any time after `M2a`; `M5`, then `M6` (M6 reuses M5's key). Founder setup for M6 can start
now, since store enrollment takes days.

#### Implementation notes (M1)

- P3a and P4 of the subdomain plan were not on `main` when M1 was built, so M1 carries the smallest slice it needs:
  `apps/api/src/common/surface.ts` reads `X-Renoda-Surface` (missing or unknown = `all`, no rule applies), and
  `infra/Caddyfile.tunnel` gains the host map of section 4.2 with `header_up X-Renoda-Surface` on every proxy (the client's
  value is always replaced). None of the P4 path rules, redirects or headers are added; P4 extends this map.
- `APP_ADMIN_AREAS` unset means the **MD1 set** (everything except `admins` and `settings`), not "all areas": the rule only
  applies once `MOBILE_SURFACE=app`, so the decided set is what the founder gets by that one switch.
- On the phone, a refused route answers `403 ADMIN_NOT_ON_PHONE` when the admin may use it on the computer, and the ordinary
  `ADMIN_AREA_FORBIDDEN` otherwise. Marked `@NotOnPhone()`: the costs controller and the six CSV exports (including the
  owner-only calibration export).
- Session cap: the sign-in time is the `sat` claim of the refresh token. A phone refresh of an admin token without it
  (issued before M1) is refused while `APP_ADMIN_SESSION_TTL` is set, so the cap cannot be skipped with an old session.

#### Implementation notes (M2a and the web part of M2b)

- **TOTP** exactly as RFC 6238 over RFC 4226 with `node:crypto` (SHA-1, 6 digits, 30 s, one step of drift either side);
  the unit tests check the RFC vectors. No new dependency. The QR code uses `qrcode-generator`, already in the web app.
- **Secret at rest:** AES-256-GCM with a key derived by HKDF from `MFA_ENCRYPTION_KEY` (own setting, never derived from
  the JWT secrets), the user id as additional data, and the key id on the row, the same rotation pattern as
  `CONSENT_EVIDENCE_HMAC_KEY` (`MFA_ENCRYPTION_KEY_PREVIOUS`). The key is required whenever a flag is not `off`, in every
  environment, and has no built-in default.
- **Where it is enforced:** `AuthService.issueTokens` calls `MfaService.gate` before anything is minted. A sign-in that
  needs the code answers `401 MFA_REQUIRED` with a five-minute ticket in `details` (no tokens, no cookie: an old client fails
  closed). An admin without a code gets `401 MFA_ENROLL_REQUIRED` with an enrollment-only ticket on the `admin` surface and
  `403 MFA_ENROLL_ON_CONSOLE` everywhere else (`all` is never the admin surface). Refresh and password change of a session
  without `otp` that now needs it are refused, and admin console routes refuse an access token without `otp`
  (`401 SESSION_MFA_REQUIRED`), so sessions from before the switch end at once.
- **Tokens** carry `amr` (`pwd`, `otp`), copied forward through rotation like `sat`.
- **Replay and limits:** the accepted 30-second step is stored and must grow (atomic update); recovery codes (ten, SHA-256
  hashed, shown once) are claimed atomically. Wrong codes: five per ticket, ten per account in 15 minutes, then
  `429 MFA_TOO_MANY_ATTEMPTS`, on top of the per-address limit of the endpoints. Only someone who knows the password can
  spend an account's attempts.
- **Vendors** (`MFA_VENDOR=optional`) set the code up from a signed-in session with their password (`POST
  /auth/mfa/enroll/start` and `/confirm`, any surface), on the web at `/vendor/settings/two-step` (GENEL-12).
- **Reset:** a super admin resets another member in the team page (audited `admin.mfa_reset`, sessions closed); never
  themselves. The last super admin: `node dist/bootstrap/cli.js --reset-mfa <email> --expect-database <db>` on the server
  (audited `admin.mfa_reset_cli`). A password reset never removes the code.
- **Reset of a vendor account** (GENEL-17, `docs/tasks/GENEL-17-vendor-mfa-reset.md`): on the store's admin page, by a role that
  writes in the `vendors` area, with a reason (audited `vendor.mfa_reset`). Set-up and reset send the account a mail (not the CLI).
- **Not built here:** M2c (the phone's own code step and client version header). Until that build is on the admins' phones,
  `MFA_ADMIN=required` closes admin sign-in in the app (fail closed); admins use the web console. The code step came with GENEL-18,
  without the header; it starts from the `MFA_REQUIRED` answer itself, not from the `auth-mfa@1` key in `GET /health`.

#### Implementation notes (M3)

- **Flags, all `off` by default** (`apps/api/src/config/env.schema.ts`): `AUTH_EVENTS` (sign-in records and the session
  list), `AUTH_NEW_DEVICE_MAIL` (needs `AUTH_EVENTS=on`, refused at boot otherwise), `LOGIN_BACKOFF`. With all three off
  nothing is recorded, no address is stored, no mail goes out, the session routes answer `404 SESSIONS_OFF` and the web
  pages hide the section (`test/auth-events-off.e2e.ts`).
- **Sign-in records** (`auth_events`, `apps/api/src/auth/events/*`): sign-in (password, code, registration, invitation),
  wrong password, refused because suspended (`blocked`), wrong sign-in code, refresh-token reuse (the theft alarm), a wait
  started, a session closed (by the owner or by an admin, with the admin's id). Each row: type, short reason, surface,
  method (`pwd` or `pwd+otp`), a coarse device label from the user agent (`Chrome · macOS`, `Renoda app · iOS`, no
  versions), a hash of account and label, the address cut to IPv4 /24 or IPv6 /48, and the Cloudflare country
  (`CF-IPCountry`, two letters, else empty). A record is written next to the sign-in, never inside it: a failed write is
  logged and does not fail or slow the sign-in. Wrong passwords for an address that has no account are not recorded.
- **Country:** no new service. In production every request reaches the API through the Cloudflare tunnel, so the header is
  Cloudflare's; Caddy forwards it unchanged (it is not in `infra/Caddyfile.tunnel` and was not added here, P4 owns that
  file). Locally the header is missing and the column stays empty. Not verified on the live host.
- **New-device mail** (`MailService.sendNewDeviceSignIn`, the existing mail port: Resend in production; outside production
  only noop or a local SMTP sink, like the account-deleted mail). A device is new when the account signed in before
  (within 90 days) and neither an earlier record nor a live session has the same device label. The first record of an
  account never mails, so switching the flag on is silent. The mail names the device, the country and the time, and links
  to the page with the session list; it carries no sign-in link. Not built: the copy to super admins for an admin sign-in
  on the phone (O6 mentions it).
- **Sessions:** a session is one chain of rotated refresh tokens. Every token now carries a session id (`sid`, copied
  through rotation like `sat`; stamped whatever the flag says, so the list works the moment it is switched on; a token
  from before M3 gets one at its next refresh). `GET /auth/sessions`, `POST /auth/sessions/:id/close`,
  `POST /auth/sessions/others/close`, for every account, scoped to the caller (another account's id answers 404). A closed
  session's refresh token is revoked with reason `remote`: presenting it later is refused **without** the theft alarm
  (which would close every other session), and its access token is refused at once with `401 SESSION_CLOSED`
  (`JwtAuthGuard`, one indexed lookup per request, only while `AUTH_EVENTS=on`; the guard is the only place access tokens
  are verified). Exceptions: an access token issued before M3 has no session id and lives out its minutes (at most 15); a
  password change or reset keeps the rows of remotely closed sessions so they stay closed. Admins:
  `GET /admin/accounts/:id/sessions` and `POST /admin/accounts/:id/sessions/close` (all sessions of a member), with the
  `users` area for customers, `vendors` for vendor accounts and `admins` for admin accounts (super admins, not on the
  phone); every close is in the admin audit log (`account.sessions_close`) in the same transaction. The admin console has
  no button for it yet (API only).
- **Web:** "Signed-in devices" on `/settings`, `/vendor/settings` and `/admin/account` (`apps/web/src/auth/SessionsList.tsx`):
  device, surface, country, sign-in and last activity, "sign out" per other session and "sign out everywhere else"; the
  current session is marked and has no button (signing out here is the ordinary sign-out). No route was added. Not built:
  the phone's own settings screen (needs an app release; the WebView admin and vendor pages already show it).
- **Limit (GENEL-12, `AUTH_MAX_SESSIONS`, default 10, on whatever `AUTH_EVENTS` says):** a sign-in over the limit closes the session
  with the oldest sign-in, phone app and web counted separately, with reason `remote` and a `SESSION_CLOSED` record (`session_limit`).
- **Backoff** (`LOGIN_BACKOFF=on`, `login-backoff.ts`): keyed on the account (normalised e-mail, hashed) and the client's
  network (IPv4 /24, IPv6 /48, so rotating addresses inside one IPv6 block does not reset it). Five wrong passwords are free,
  then the next attempt from that network waits 30 seconds, then 1, 2, 4 ... minutes, at most 15. During a wait the password
  is not checked and the answer is `429 LOGIN_DELAYED` with `details.retryAfterSeconds`, the same for an address with or
  without an account. Other networks are never held up, so the owner can always sign in from their own: wrong passwords
  from many networks together are only counted, and at 30 within the hour a `many_networks` record is written (the second
  factor is what stops distributed guessing). A correct password clears that network's count. Counts are in memory (one API
  replica), forgotten an hour after the last failure or on restart. A hard per-account lock was rejected on purpose (a
  stranger could keep an admin out); the per-address limit of the login route stays on top.
- **Retention (MD6):** `AuthEventsSweep` runs every hour whatever the flag says: records older than 90 days are deleted and
  the coarse address on refresh-token rows older than 90 days is cleared. Account deletion removes the account's records at
  once (`AccountDeletionService`, step 1).
- **Migration** `20261201120000_auth_events`: additive (new type, new table, nullable columns and an index on
  `refresh_tokens`).

#### Implementation notes (M4)

- **Flag** `STEP_UP=off|log|enforce`, default `off` (`apps/api/src/config/env.schema.ts`, read on every request). `off`: nothing
  changes; `GET`/`POST /auth/step-up` answer `404 STEP_UP_OFF`. `log`: nothing is asked; a risky request without a fresh check
  goes ahead and is recorded (`STEP_UP_WOULD_ASK` with the route name in `auth_events` while `AUTH_EVENTS=on`, else a log
  line). `enforce`: such a request answers `403 STEP_UP_REQUIRED` with `details: { method: 'totp' | 'password', windowSeconds }`.
- **Fresh** means: within five minutes of passing `POST /auth/step-up`, or of signing in (a sign-in is a full check; for an
  account that needs the sign-in code only a sign-in with the code counts). The passed check is kept by the API per account and
  M3 session id (`sid`, stable through refresh rotation), in process (one API replica, like the login backoff): the tokens do
  not change, every client of the session (the app and its WebView panels) is fresh at once, and a restart forgets the checks
  (the next risky action asks again). Signing out does not clear a passed check; it ends with its five minutes (and with the
  access token). A token from before M3 has no `sid`: `/auth/step-up` answers `401 TOKEN_INVALID`, the
  client refreshes (which adopts a `sid`) and tries again.
- **The check** (`apps/api/src/auth/step-up/*`): the sign-in code when the account needs one (`MfaService.required`, so admins
  with `MFA_ADMIN` on and vendors who set a code up), through `MfaService.verify` (replay protection; wrong codes count against
  the same per-account limit as sign-in, so unlike in M2 a signed-in session, not only someone with the password, can use that
  budget up for its 15 minutes and hold up the owner's next code sign-in); recovery codes are not accepted here. Otherwise the password, ten wrong ones per
  account in 15 minutes, then `429 STEP_UP_TOO_MANY_ATTEMPTS`; the route also has a per-address limit. The server picks the
  method; a password is never accepted for an account that needs the code. Wrong input answers `403 STEP_UP_CODE_INVALID` or
  `403 STEP_UP_PASSWORD_INVALID`, never 401 (the clients refresh or sign out on 401). Records: `STEP_UP` (method `otp` or
  `pwd`), `STEP_UP_FAILED` (`mfa_code` or `password`), `STEP_UP_WOULD_ASK`; additive migration `20261201140000_step_up_events`.
- **Where:** `@StepUp('<name>')` adds a route guard, which Nest runs after the global ones (JwtAuthGuard, RolesGuard,
  TenantGuard): someone who may not use the route at all (wrong role, `ADMIN_NOT_ON_PHONE`, not the store owner) is refused by
  those and never asked for a code. Protected routes (the plan named none, so this is the conservative set):

  | Name | Route | Why |
  | --- | --- | --- |
  | `admin.team.invite` | `POST /admin/admins/invites` | grants admin access |
  | `admin.team.role` | `PATCH /admin/admins/:userId/role` | changes an admin's role |
  | `admin.team.disable`, `admin.team.enable` | `POST /admin/admins/:userId/disable`, `/enable` | removes or restores admin access |
  | `admin.team.sessions_revoke` | `POST /admin/admins/:userId/sessions/revoke` | closes another admin's sessions |
  | `admin.team.mfa_reset` | `POST /admin/admins/:userId/mfa/reset` | removes another admin's sign-in code |
  | `admin.account.sessions_close` | `POST /admin/accounts/:id/sessions/close` | closes another account's sessions |
  | `admin.vendor.bind_owner` | `POST /admin/vendors/:id/bind-owner` | hands a store to a new owner mailbox |
  | `admin.vendor.mfa_reset` | `POST /admin/vendors/:id/members/:userId/mfa/reset` | removes a vendor account's sign-in code (GENEL-17); not on the phone |
  | `admin.settings` | `PUT /admin/settings` | platform settings |
  | `admin.plans.update` | `PATCH /admin/plans/:id` | plan limits (billing) |
  | `admin.user.plan`, `admin.vendor.plan` | `POST /admin/users/:id/plan`, `POST /admin/vendors/:id/plan` | assigns a (paid) plan (billing, S6 §4.9); `settings` area, SUPER_ADMIN only, not on the phone |
  | `vendor.team.invite` | `POST /vendor/team/invites` | grants access to the store |
  | `vendor.team.remove` | `DELETE /vendor/team/members/:id` | removes a member (ends their sessions) |
  | `vendor.plan` | `POST /vendor/me/plan` | the store's plan (billing) |

  Not marked, on purpose: `POST /users/me/delete` (account deletion already asks for the password in its body, and the app calls
  it from a native screen without the prompt); closing one's own other sessions (`/auth/sessions/*`, it is the owner's own
  safety button); a member's job title (not a permission); approvals, suspensions and other moderation (the daily work of the
  phone toolbox, MD1; they are audited). There are no payout, bank-account, API-key or bulk-delete routes today; a new one gets
  the marker when it is added.
- **Web:** `apps/web/src/api/client.ts` catches `STEP_UP_REQUIRED` in `api`, `apiUpload` and `apiDownload`, asks once for all
  waiting requests (`apps/web/src/auth/stepUp.ts`) and retries each once. In the browser the ask is `StepUpDialog` (mounted at
  the root). Embedded in the app the page never shows its own field: it sends `auth/stepUp` and the app asks in a native prompt.
  The app declares that it can (`window.__KEYIF_HOST__.stepUp`, panels only); a page in an older app build answers
  `STEP_UP_APP_UPDATE` ("update the app or use the computer") instead of waiting. The Expo web QA iframe has no prompt either.
- **Bridge:** `auth/stepUp { requestId, method }` (page to app) and `auth/stepUpResult { requestId, ok }` (app to page) in both
  protocol copies, kept equal by `protocolParity.test.ts`. `apps/mobile/src/embed/core.ts`: one prompt at a time, five a minute,
  an answer after a reload is dropped; on success the page first gets a fresh `auth/token` through the existing message, then
  `ok: true`. Hosts without a prompt (the editor) answer `ok: false`. The prompt itself is
  `apps/mobile/src/panel/StepUpPrompt.tsx`, wired through `usePanelBridge` in `PanelWebView`.
- **App release:** the phone prompt needs a new app build. Until it is on the admins' and vendors' phones, `enforce` makes the
  protected actions say "update the app or use the computer" inside the app; everything else works as before.

#### Implementation notes (M5)

- **Flag** `DEVICE_BINDING=off|log|enforce`, default `off` (`apps/api/src/config/env.schema.ts`, read on every request). `off`: nothing
  changes; `POST /auth/device` answers `404 DEVICE_BINDING_OFF`, refresh makes no extra query and ignores any signature, and the app
  deletes the key it just made (so the lock below stays off too). `log`: the app binds and signs; a failed check is recorded
  (`DEVICE_CHECK_FAILED` with reason `missing`, `invalid` or `unbound` in `auth_events` while `AUTH_EVENTS=on`, else a log line) and
  the refresh goes ahead, so sessions from before the switch keep working. `enforce`: such a refresh answers 401
  (`DEVICE_SIGNATURE_REQUIRED`, `DEVICE_SIGNATURE_INVALID`, `DEVICE_BINDING_REQUIRED`) and the app signs out.
- **Who must be bound:** a session that has a key must sign on every surface. A session without one is refused only on the phone
  surface: a refresh through `app` (set by Caddy for `m.renoda.app`), or of a session that was signed in there (the surface on the refresh-token row, so a copied phone token cannot be redeemed through a web host instead). The web's cookie sessions are never bound and keep working in `enforce`. Locally
  and in tests the surface is `all`, so `enforce` refuses unbound sessions only with `X-Renoda-Surface: app`.
- **Binding** (`POST /auth/device`, bearer): `{ publicKey, proof, platform, hardwareBacked }`. The key is EC P-256 as
  SubjectPublicKeyInfo (iOS exports a raw point; `DeviceKey.swift` wraps it), anything else is `400 DEVICE_KEY_INVALID`. The proof is
  a signature over `renoda-device-bind-v1\n<sid>\n<publicKey>`, so only the holder of the key can bind it (`400 DEVICE_PROOF_INVALID`).
  One key per session (M3 `sid`, a unique column): the same key again is idempotent, another key is `409 DEVICE_ALREADY_BOUND`, and
  a session can bind only within 20 minutes of its sign-in (long enough for the app to retry a lost bind before its first refresh) (`409 DEVICE_BIND_TOO_LATE`), so a token stolen later cannot attach the
  thief's key. The app binds from `adoptTokens` (sign-in and both registrations; a password change keeps the `sid` and the key).
  A session from before the switch therefore stays unbound until its next sign-in (fine in `log`; signed out in `enforce`).
- **Refresh signature, and why there is no separate challenge:** the body carries `deviceSignature` over
  `renoda-device-refresh-v1\n<refreshToken>`. The refresh token itself is the server's fresh, single-use challenge: it is random,
  rotated on every refresh, and presenting it twice is the existing theft alarm. A signature therefore cannot be replayed, and no
  nonce store or extra round trip is needed (the e2e test replays a used token with its valid signature). The check runs after the
  token is proven genuine and live and before it is rotated, so a refused refresh neither consumes the token nor raises the alarm.
  Different tags keep a bind proof from ever counting as a refresh signature.
- **Keys on the phone** (`apps/mobile/modules/capabilities`, `DeviceKey.swift`, `DeviceKey.kt`; JS in `src/auth/deviceKey.ts`): a new
  non-exportable key at every sign-in, in the Secure Enclave (iPhone) or the Android keystore (StrongBox when present, else the
  TEE); a software key only where secure hardware is missing (simulator), reported as `hardwareBacked: false` and recorded on the
  row and in `DEVICE_BOUND`. Deleted at sign-out, when the session ends, and on a first install (the iOS keychain survives a
  reinstall). The messages are built in JS; the native code only signs bytes. A key that is gone refreshes unsigned (the server
  decides); any other signing failure is transient and keeps the session.
- **Deviation from O3/O9 ("the key itself requires the biometric"):** the key has no biometric requirement. Refresh runs from a timer
  and on return to the foreground, where a Face ID prompt per refresh would nag or fail. The lock below covers the unlocked phone.
- **Lock (O9)** (`src/auth/appLock.ts`, `AppLockGate.tsx`, `expo-local-authentication`): for admin and vendor accounts, Face ID,
  fingerprint or the phone's passcode when the app comes back after three minutes or more in the background, and when it starts with
  a stored session; not after a fresh sign-in. Customers are never locked (the plan asks only for admins and vendors). Active only
  while the session is bound, i.e. only while `DEVICE_BINDING` is not `off`; not on the web; not on a phone with no passcode at all
  (nothing to ask for). "Sign out" is offered on the lock screen.
- **Table** `devices` (migration `20261201160000_device_binding`, additive): user, session id, public key, platform, hardware flag,
  created and last used. Deleted at sign-out of the session, by the hourly sweep after 90 days unused, and with the account (cascade).
- **Tests:** `apps/api/test/device-binding.e2e.ts` (every mode: without, with a wrong and with the right signature; old sessions in
  `log`; web cookie sessions in `enforce`; bind rules; replay; sign-out and sweep), `src/auth/device/device-signature.spec.ts`;
  mobile Jest `deviceBinding.test.ts`, `appLock.test.ts`; Swift host test `tests/run-host-tests.sh devicekey` (SPKI wrapping and the
  DER signature with a software key, checked against CryptoKit; runs on a Mac, not on the Ubuntu CI). Not testable without a real
  phone: the Secure Enclave and Android keystore themselves, the keychain/keystore lifetime across restarts and reinstalls, the
  Kotlin code (no Android project or Kotlin compiler in this repo's checks), Face ID and the fingerprint prompt.
- **App release:** binding and the lock need a new app build. Old builds never bind: in `log` they keep working (recorded as
  `unbound`); in `enforce` they are signed out on the phone. So `enforce` waits until the new build is on every admin's and
  vendor's phone (and on every phone, since customers' phone sessions are bound too).

**KVKK note.** The sign-in log is personal data (an account, a coarse address, a country, a device label, times). Purpose:
account security (spotting and stopping someone else's access), the legitimate-interest basis. It is kept 90 days (MD6),
then deleted automatically; deleted with the account; never sold or shared; readable by the account owner (the session
list) and by admins only through the session routes. Kept small on purpose: no full IP address, no raw user agent, no
device identifier, no e-mail of an address without an account. The privacy notice must say this (one paragraph: what,
why, 90 days) before `AUTH_EVENTS` is switched on in production; that text is for the founder or the lawyer, not part of
this change.

M5 adds one item: per signed-in phone session, the public half of a key the phone created for that session (`devices`). It is
not a hardware or advertising identifier (a new key is made at every sign-in and it cannot be linked across sign-ins), and it is
deleted at sign-out, after 90 days unused, or with the account. The privacy paragraph should mention it in one sentence before
`DEVICE_BINDING` is switched on in production.

### Decisions for the founder

| # | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| MD1 | What may an admin do from the phone? | everything; or everything except admin team, platform settings, plans, costs and exports | **The reduced set.** Those stay on the computer, behind Access |
| MD2 | Second factor for admins | authenticator app code now, passkeys later; or wait for passkeys | **Authenticator code now** |
| MD3 | Second factor for vendors | optional; required for store owners from public launch; required for everyone | **Optional now, required for store owners at launch** |
| MD4 | Apple Developer Program and Google Play Console, and the final app id | enroll now or later; keep `com.keyif.app` or rename before the first store release | **Enroll now** (needed for distribution anyway); **settle the app id before M6** |
| MD5 | Managed-phone route for admins (Cloudflare client on the phone) | one-day trial; skip | **Skip for now**; try it only if attestation disappoints |
| MD6 | How long sign-in records are kept | 30, 90 or 180 days | **90 days** |

#### Founder decisions (2026-11-30)

| # | Decision |
| --- | --- |
| MD1 | **The reduced admin set on the phone.** Admin team management, platform settings, plans, costs and exports stay on the computer, behind Access. |
| MD2 | **Authenticator-app code (TOTP) for admins, mandatory, now.** Passkeys later. |
| MD3 | **Optional for vendors now**; required for store owners at public launch (M7). |
| MD4 | The founder opens **personal** Apple Developer and Google Play Console accounts now and moves them to the company later. The final app id is still settled before M6. |
| MD5 | **Skip** the managed-phone route (Cloudflare client on the phone) for now. |
| MD6 | **90 days** for sign-in records (recommendation accepted). |

### What the founder must set up

| For | What | When |
| --- | --- | --- |
| M2 | An authenticator app on each admin's phone; keep the recovery codes somewhere safe | before `MFA_ADMIN=required` |
| M6 (iPhone) | Apple Developer Program; App Attest capability on the app id | before M6 |
| M6 (Android) | Google Play Console; internal testing track; Play App Signing; link a Google Cloud project and enable Play Integrity | before Play Integrity; key attestation needs none of it |
| O7 | Cloudflare rules for `m.renoda.app` | with the separate `m.renoda.app` plan |

---

## Kurucu özeti (Türkçe)

**Soru:** Yönetim panelini bilgisayarda Cloudflare'in ek kilidinin arkasına alıyoruz. Ama telefon uygulamasının
adresine o kilit konamıyor. Telefonda da yönetici ve satıcı girişi olacaksa, orayı nasıl güvenli yaparız?

**Bugünkü durum:** Telefonda giriş sadece e-posta ve şifreyle. Üstelik telefonun adresi tarayıcıdan da
açılabiliyor; yani yönetici şifresini bilen biri uygulama olmadan da girebilir. Girişler kayda geçmiyor.

**Önerim, tek bir kilit yerine birkaç küçük kilit:**

1. **Telefonda daha küçük yetki ve kısa oturum.** Yönetici telefondan günlük işleri yapar (başvuru, ürün,
   moderasyon). Ekip yönetimi, ayarlar, planlar, maliyetler ve dışa aktarma sadece bilgisayarda kalır.
   Telefonda yönetici oturumu en fazla 12 saat sürer. Uygulama güncellemesi gerektirmez.
2. **İkinci adım.** Şifreden sonra telefondaki doğrulama uygulamasından altı haneli kod. Yöneticiler için
   zorunlu, satıcılar için önce isteğe bağlı. Telefonda çalışması için uygulamanın yeni sürümü gerekir.
3. **Riskli işlemde yeniden kod.** Önemli bir işlemden önce kod bir kez daha sorulur.
4. **Kayıt ve uyarı.** Her giriş kayda geçer, yeni cihazdan girişte e-posta gelir, oturumlar listelenip uzaktan
   kapatılabilir.
5. **Cihaza bağlı oturum ve yüz/parmak izi kilidi.** Çalınan oturum bilgisi başka cihazda işe yaramaz.
6. **"Bu gerçekten bizim uygulamamız" kanıtı.** Apple ve Google'ın sağladığı doğrulama. Tarayıcıdan ya da
   sahte uygulamadan yönetici girişini tamamen kapatan adım budur; Apple ve Google geliştirici hesapları
   gerektirir.

İlk iki madde mağaza hesabı gerektirmez ve web geçişinden **önce** hazır olmalı; ikinci madde için
yöneticilerin telefonundaki uygulamanın da güncellenmiş olması gerekir. Uygulama güncellemesi gecikirse
yöneticiler o arada bilgisayardan çalışır; telefondaki yönetim girişi açık değil, kapalı kalır. O zamana kadar
telefondaki yönetim girişi bugünkü gibi sadece şifreyle korunuyor; bunu bilerek ilerliyoruz.

**Senden istenen kararlar:**

| # | Soru | Önerim |
| --- | --- | --- |
| 1 | Yönetici telefondan neleri yapabilsin? | Ekip, ayarlar, planlar, maliyetler ve dışa aktarma hariç her şey |
| 2 | Yöneticiler için ikinci adım | Şimdi doğrulama uygulaması kodu; ileride daha güçlü yöntem |
| 3 | Satıcılar için ikinci adım | Şimdi isteğe bağlı; açılışta mağaza sahipleri için zorunlu |
| 4 | Apple ve Google geliştirici hesapları, uygulamanın kalıcı kimliği | Hesapları şimdi aç; kimliği 6. maddeden önce netleştir |
| 5 | Yönetici telefonlarına Cloudflare uygulaması kurma yolu | Şimdilik hayır |
| 6 | Giriş kayıtları ne kadar saklansın? | 90 gün |

**Senin yapacakların:** Yöneticilerin telefonuna bir doğrulama uygulaması; Apple Developer Program ve Google
Play Console hesapları; telefon adresi için birkaç Cloudflare kuralı (o adresin ayrı planıyla birlikte).

**4. madde (M3) hazır, kapalı duruyor.** Açmak için sunucu ayarlarında üç anahtar var: `AUTH_EVENTS=on` (giriş kayıtları
ve "oturum açık cihazlar" listesi), `AUTH_NEW_DEVICE_MAIL=on` (yeni cihazdan girişte sahibine e-posta),
`LOGIN_BACKOFF=on` (art arda yanlış şifrede giderek uzayan bekleme; hesap hiçbir zaman tamamen kilitlenmez). Kayıtlar
90 gün sonra kendiliğinden silinir. Açmadan önce gizlilik metnine bu kayıtlarla ilgili bir paragraf eklenmeli.

**3. madde (M4) hazır, kapalı duruyor.** Riskli işlemlerden önce (yönetici ekibi ve rolleri, başkasının oturumlarını kapatma,
platform ayarları, planlar, mağazaya kişi ekleme ya da çıkarma, mağaza planı) kısa bir yeniden doğrulama: kodu olan hesaptan
doğrulama uygulamasındaki kod, kodu olmayandan şifre. Bir kez doğrulayınca beş dakika yeniden sorulmaz. Açmak için sunucu
ayarında tek anahtar var: `STEP_UP`. Önce `STEP_UP=log` (hiçbir şey sorulmaz, yalnızca "burada sorulacaktı" diye kayda
geçer; kayıtları görmek için `AUTH_EVENTS=on` da açık olmalı), birkaç gün kayıtlara bakılır, sonra `STEP_UP=enforce` (gerçekten
sorulur). Telefonda kodun uygulamanın kendi penceresinde sorulması için uygulamanın yeni sürümü gerekir; eski sürümde bu
işlemler "uygulamayı güncelle ya da bilgisayardan yap" der, geri kalan her şey aynı çalışır.

**5. madde (M5) hazır, kapalı duruyor.** Telefonda giriş yapınca uygulama, telefonun güvenli donanımında (iPhone'da Secure
Enclave, Android'de donanım anahtar deposu) dışarı çıkarılamayan bir anahtar oluşturur ve oturumu bu anahtara bağlar. Oturumu
yenilemek için her seferinde bu anahtarla imza gerekir; biri oturum bilgisini kopyalasa bile başka bir cihazdan kullanamaz.
Yönetici ve satıcı hesaplarında, uygulama üç dakikadan uzun arka planda kaldıysa ya da yeniden açıldıysa Face ID, parmak izi
veya telefon şifresi sorulur. Açmak için sunucu ayarında tek anahtar var: `DEVICE_BINDING`. Önce `DEVICE_BINDING=log` (kimse
reddedilmez, yalnızca imzasız ya da yanlış imzalı yenilemeler kayda geçer), yeni uygulama sürümü herkesin telefonuna gelince
`DEVICE_BINDING=enforce`. Eski sürüm uygulamalar `enforce` açılınca telefonda oturumdan çıkar; web sitesi etkilenmez.
