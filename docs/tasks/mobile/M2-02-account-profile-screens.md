# M2-02 — Mobile account: sign-in, registration, forgot password, profile hub, settings, plans, notifications

Status: done (M2-02 commit)

Branch `feature/mobile`, after M2-01 (password reset / change-password / `PATCH /users/me` exist in the API and the
regenerated `@keyif/api-client`). SRS: FR-ACC-01 (end-user registration), FR-ACC-02 (vendor application, pending
confirmation — not the end-user onboarding), FR-ACC-03, FR-ACC-05, FR-ACC-06, FR-ACC-11 (profile surface — every
entry works or is **absent**, NFR-USE-08), FR-SUB-13 (plan switch, no payment), FR-SUB-15 (plan + quota in profile),
NFR-LEG-01 (privacy consent at registration), NFR-LOC-01 (TR/EN).

Wireframes (Figma `FMctAMA9lFsTpxxYcjwdst`): `5:2` login, `204:805` create account · choose type, `204:831` /
`204:845` forgot password (email → check your e-mail), `31:364` profile, `32:379` settings, `14:257` plan
comparison, `41:563` notifications. Colours/type come from `src/theme` (web hi-fi), layout from the wireframes.

## Decisions already made (do not change)

- The reset link in the e-mail opens the **web** page; the app has no "new password" screen. The mobile flow ends at
  "check your e-mail" and tells the user to come back and sign in.
- Reset and change-password sign out every other device; change-password returns a new token pair for this device.
- Entries without a working destination are **absent**: messages tile (M5), favourite vendors, my reviews,
  notification preferences, consents management, download my data, delete account, support, vendor console rows
  (M6). Do not add "coming soon" rows.

## Today (verified — read these first)

- `src/auth/session.ts`: `login()` persists the refresh token to SecureStore **before** exposing the access token,
  single-flight refresh, `logout()`. There is no way yet to adopt a `TokenPair` that came from another endpoint.
- `src/app/auth/login.tsx` (basic form, `returnTo` via `safeReturnTo`), `src/app/auth/gate.tsx`,
  `src/auth/GuestGate.tsx`, `src/app/(tabs)/profile.tsx` (a single card: name, e-mail, role, plan, favourites,
  sign out), `src/app/(tabs)/messages.tsx` (placeholder, M5), `src/app/favorites.tsx`.
- `src/api/client.ts` (`useMe`, typed client), `src/i18n/index.ts` (stored language override + `expo-localization`
  fallback; a setter already exists — reuse it), `src/ui/*` primitives (no Checkbox yet), AsyncStorage is installed.
- API (see `packages/api-client/openapi.json`): `POST /auth/register` `{name, email, password, privacyConsent: true,
  marketingConsent?}` and `POST /auth/register-vendor` (company, taxId, website?, contact name, e-mail, password,
  `location {name, address, city, district?, …}`, privacyConsent) both return a `TokenPair`;
  `POST /auth/forgot-password`, `POST /auth/change-password` (400 `PASSWORD_INCORRECT` / `PASSWORD_UNCHANGED`),
  `POST /auth/resend-verification` (bearer, 3/min), `GET /users/me` (`emailVerified`, `locale`, `vendor {status}`,
  `entitlements {plan, rooms/designs/placements used+quota}`), `PATCH /users/me {name?, locale?}`,
  `GET /plans?audience=END_USER`, `POST /users/me/plan {planCode}`.
- Web reference (copy wording into mobile i18n, both `tr` and `en`): `apps/web/src/pages/auth/*`
  (`RegisterChoicePage`, `RegisterUserPage`, `RegisterVendorPage`, `VendorSubmittedPage`, `ForgotPasswordPages`),
  `ProfilePage.tsx`, `SettingsPage.tsx`, `PlansPage.tsx`, `NotificationsPage.tsx`.

## What to build

1. **Session:** add `adoptTokens(pair)` (or a shared internal used by `login`) with the same ordering guarantee:
   refresh token persisted first, then access token + principal exposed. Registration and change-password use it.
   Unit-test the ordering and the failure path (SecureStore write fails → stays guest, error surfaced).
2. **Login** (`auth/login`, wireframe 01): heading + subtitle, e-mail, password, primary "Sign in", secondary
   "Create account" → `auth/register`, "Forgot password?" link → `auth/forgot-password`. `returnTo` is carried
   through registration too.
3. **Create account · choose type** (`auth/register`, 26): two cards — End user / Vendor — with one-line
   descriptions.
4. **Register · end user** (`auth/register/user`): name, e-mail, password (8+ hint), privacy-notice checkbox
   (required; the text matches web), marketing opt-in checkbox (optional). On success `adoptTokens` → `returnTo` or
   Discover, plus a toast saying a verification e-mail was sent. `EMAIL_TAKEN` → field error on e-mail.
   Add a `Checkbox` primitive to `src/ui` (≥ 44 pt target, `accessibilityRole="checkbox"`, checked state).
5. **Register · vendor** (`auth/register/vendor`): the same fields as web (company, tax id + hint, website, contact
   name, e-mail, password, store location name/address/city/district, privacy checkbox), in a scrolling form with
   keyboard-aware scrolling. On success `adoptTokens` → `auth/vendor-submitted` (pending-review confirmation, text
   from web; buttons: "Browse products" → Discover). Never show end-user onboarding to a vendor.
6. **Forgot password** (`auth/forgot-password`, 27) → POST → `auth/forgot-password/sent` (28): "check your
   e-mail" with the address, explanation that the link opens in the browser and to come back and sign in,
   "Open mail app" (iOS `message://` when `Linking.canOpenURL`, Android `mailto:`; hidden on web), "Resend"
   (POST again, then a confirmation; disable for 30 s), "Back to sign in".
7. **Profile hub** (tab `profile`, 18):
   - Guest: sign-in card with "Sign in" and "Create account".
   - Signed in: header with an avatar initial, name, e-mail, "plan · N rooms used"; an e-mail-not-verified banner
     with "Resend verification e-mail"; a Notifications tile with the derived count (step 10).
   - Rows: ACCOUNT → Settings, Plan & quota (→ plans; hidden for vendor accounts until M6); MY CONTENT →
     Favourites (existing screen); VENDOR (vendor role only) → one status row "Vendor application: pending /
     approved / rejected" (informational, no navigation until M6).
   - Sign out at the bottom. Absent entries per the decisions above.
8. **Settings** (`settings`, 19): Account information → `settings/account` (edit name via `PATCH /users/me`,
   e-mail read-only, saving updates the `me` query); Plan & quota (end users); Change password →
   `settings/password` (current/new/repeat, `PASSWORD_INCORRECT` as a field error on current, success →
   `adoptTokens` + toast "other devices were signed out"); Language (TR/EN picker screen or sheet; changes i18n
   immediately, stored locally, and when signed in also `PATCH`es `locale`); Version row (app version from
   `expo-constants`, informational). On sign-in, if the user never picked a language on this device, adopt
   `me.locale`.
9. **Plans** (`plans`, 15): END_USER plans with feature lines (rooms/designs, configurator, capture, AI,
   placements — same logic as web `featureLines`), price or "Free", current plan marked and disabled, a highlighted
   paid plan, "no payment step" note, capability note. `?reason=quota` shows the "You've hit a limit" title.
   Switch → `POST /users/me/plan` → invalidate `me` → toast. Guests → sign-in with `returnTo=/plans`.
10. **Notifications** (`notifications`, 20): derived like web but only items with a working destination:
    e-mail not verified (→ profile), plan/quota (→ plans, e.g. "You have used 1 of 1 rooms"). Unread messages are
    left out until M5. Empty state. No filter chips yet.
11. Register the new routes in `src/app/_layout.tsx`. All new text in `tr` and `en`. Every touch target ≥ 44 pt,
    every icon-only control has an `accessibilityLabel`.
12. **Tests:**
    - jest: `adoptTokens` ordering, register validation (consent required, password length), plan feature lines,
      notification derivation, profile rows per guest / end user / vendor (absent rows really absent), language
      preference resolution.
    - Playwright web e2e (`apps/mobile/e2e/web`):
      - register an end user → profile shows name + verify banner;
      - forgot password → the mail arrives in Mailpit (`GET http://localhost:8025/api/v1/messages`, match the
        recipient) → open the reset link on the web app (`EXPO_PUBLIC_WEB_URL`) → set a new password → sign in on
        mobile web with it;
      - change password (old refresh token no longer works);
      - edit name; switch plan; switch language.
      Use unique `@test.local` addresses.
    - Maestro: `account.yaml` (register → profile → settings → language → sign out).

## Out of scope

Account deletion, consents management, notification preferences, push, messages (M5), vendor console (M6), rooms
onboarding (M3), in-app new-password screen, profile photo.

## Verify

`pnpm test`; `npx eslint apps/mobile --max-warnings 0`; mobile typecheck; `expo-doctor`;
`expo export --platform ios|web`; `pnpm --filter @keyif/mobile test:e2e:web`; Maestro flows on the iOS simulator
(`JAVA_HOME=$HOME/.sdkman/candidates/java/17.0.20-tem`, `PATH+=$HOME/.maestro/bin`). No new native dependency is
expected. If you need one, stop and tell me first. Do not restart servers in tmux window `keyif:servers` (tell me if
Metro needs `--clear`). Do not commit. Report the files, test output and anything to check by hand on the phones.
