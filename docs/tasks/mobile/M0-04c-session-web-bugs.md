# M0-04c — Bugs found in manual QA of M0-04/04b (Expo web, Chrome 390 px)

Status: done (M0-04 commit)

Repro (stack running, Metro on :8081, `http://localhost:8081/profile`, seed user `admin@keyif.local`):

1. **Duplicate Profile screen.** Profile (guest) → "Sign in" pushes `/auth/login?returnTo=/profile` → after
   sign-in the app shows a Profile screen, but the DOM contains **two** "Sign out" buttons: `returnTo` is
   applied with a navigation that stacks a second `/profile` route on top of the tabs instead of returning to
   the existing tab. Fix: after login, if the login screen was pushed, `router.back()` (or `dismissTo`) to the
   screen that opened it; only navigate to `returnTo` when there is nothing to go back to (deep link).
   Must not leave the login screen in history either.
2. **`useMe` shows the error state right after sign-in** (Retry button, no name/plan) although the network
   shows `GET /users/me` → 200 twice. Find out why the query ends in error (e.g. `queryClient.clear()` /
   cancellation racing with the login, a stale query instance on the duplicated screen, `unwrap` reading the
   body twice, or `response.ok` false because of the replayed `Request`). Fix the root cause, add a regression
   test.
3. **Sign out via real pointer clicks sometimes does nothing** (no request; a programmatic `element.click()`
   works). Check whether it is the duplicate screen (the click lands on the hidden one) — probably fixed by 1;
   verify.
4. Pressing Return in the password field should submit the form (`onSubmitEditing`, `returnKeyType="go"`);
   Return in the e-mail field moves focus to the password field.
5. Every request the client makes must use `cache: 'no-store'` — already added in `packages/api-client`
   (`NO_STORE`), keep it; `postAuth` in `session.ts` must also send `cache: 'no-store'` and
   `credentials: 'omit'`.

Verify: `pnpm test`, mobile lint + typecheck, `expo export --platform web`. Then **drive the flow yourself in a
browser if you can** (guest profile → sign in → profile shows name + plan once, one Sign out button → sign out →
guest). Do not commit. Report the root cause of #2.
