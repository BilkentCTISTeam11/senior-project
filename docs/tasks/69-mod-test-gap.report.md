# 69 — MOD test gap: E6 remove-module drift, N1/N2 native steps (report)

ClickUp z8tj1j2xcg (owner Dilara). Branch `fix/mod-e6-drift` off `origin/main` 24fe5763, 2026-12-01.
Sources: `catalog/MOD-manual-test-2026-11-10.md` (E6 note, finding 4), `67-mod-test-run.report.md` (root-cause table),
the owner's test page "Modüler Kanepe Testi" (step texts N1/N2).

## 1. E6 — remove-module drift

**Reported (2026-11-10, before MOD-FIX-01):** "Modülü çıkar" on the left end re-anchored the group and the remaining
modules shifted +0.1075 m. Contract: MOD-00 §4.2 (`MOD-00-modular-configurator.md:256`) — `removeModule` "moves the
anchor to a surviving neighbour without moving it".

**Repro on current main: no.** The drift is already fixed.

- Root cause (confirmed): `removeModuleFromComposition` (`apps/web/src/editor/editor.store.ts`) re-lays the group through
  `relayoutGroup` → `clampComposition`, whose wall snap (0.12 m threshold) pulled a group standing near a wall onto it. The
  engine's `removeModule` (`packages/scene-engine/src/compositions.ts`) was always correct: the new anchor takes its own
  current transform and free-member poses are re-based.
- Fix already on main: MOD-FIX-01 C (596f7123, #117, 2026-11-11) passes `snap: false` for remove-module (and rotate), so
  the clamp only keeps the group inside the room. The 11 Nov manual run on `fix/mod-findings` passed E6.
- Evidence: the new guard passes on main (8/8). With `snap: false` flipped back to `true` locally (not committed), 5 of 8
  cases fail, e.g. `m1` moves 0.0445 m (a 5 cm gap minus the 5.5 mm wall clearance) — the same mechanism as the reported
  0.1075 m (a group ≈ 11 cm from a wall, inside the 0.12 m snap distance).

**Test added (regression guard):** `apps/web/src/editor/editor.modular.store.test.ts`, describe
`E6 (MOD manual test 2026-11-10)`. Three-module sofa (laf-loveseat, armless-chair, raf-loveseat) in a 6 × 6 room; remove
the left end `m0` (the anchor) and assert every survivor's world x, z and rotationY are unchanged (< 1e-6) and `m1` is the
new anchor, for: away from walls; 5 cm from the left wall; at the wall clearance from the left wall; 5 cm from the back
wall; left/back corner; 5 cm from the right wall; after a 90° turn near the back wall. Plus: right end removed near the
left/back corner. The older MOD-FIX-01 test covered only the right end near the back wall.

**No code fix** — none was needed. Other modular behaviour unchanged.

Commands (worktree root; `--maxWorkers=2`):
- `cd apps/web && npx vitest run src/editor/editor.modular.store.test.ts --maxWorkers=2` → 70/70.
- Typecheck: `pnpm --filter @keyif/web typecheck` → exit 0.

## 2. N1 / N2 — native app (not run)

Step texts from the owner's test page ("Uygulama (isteğe bağlı)"; needs a dev build pointed at the test env):
- **N1 Ürün ekranı:** open a Bagley product in the app → the **Yapılandır** button shows
  (`testID="configure-product"`, `apps/mobile/src/app/product/[slug].tsx`, only when `product.modular` is set).
- **N2 Uygulamada yerleştir:** Yapılandır → pick a layout → "Odaya yerleştir" → choose a room → the editor opens with the
  configurator sheet filled with the sofa (the native → editor `compose` handoff, MOD-4 §4.2).

Code: app `apps/mobile` (Expo SDK 57, expo-router, dev client, bundle id `com.keyif.app`). Configure screen
`src/app/product/[slug]/configure.tsx` (WebView `testID="product-configure-webview"` loading
`${WEB_URL}/embed/configure/{systemSlug}?host=app…`), nav mapping `src/editor/bridge.ts` (`placeCompose`), room chooser
`src/app/product/[slug]/place.tsx`. URLs come from `app.config.ts` `extra` (`EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_WEB_URL`,
optional `EXPO_PUBLIC_ASSET_URL`). There is no MOD Maestro flow yet (`e2e/maestro/configurator.yaml` is the room
configurator, not MOD).

### Steps to run N1/N2 on the iOS simulator against a local API
Run when the Mac is otherwise idle (one heavy job at a time); the native build is the heavy part.

1. **Local MOD stack** (as in the MOD e2e notes): Postgres `keyif-postgres-1`, storage on :9000, a DB with the Bagley
   system and its products (e.g. `keyif_modpr_e2e` with
   `docker exec -i keyif-postgres-1 psql -U keyif -d <db> < apps/web/e2e/fixtures/modular-bagley.sql`). API with
   `MODULAR_ENABLED=true` (e.g. :3101), web Vite (e.g. :5274, `WEB_DEV_PORT=5274`, `WEB_DEV_API_PROXY=http://localhost:3101`).
   The Bagley products need published GLBs for the 3D preview; the fixture alone gives the system rows. A test design with
   a room ("Salon (test)") must exist for the signed-in test user.
2. **Env for the app** — `apps/mobile/.env.local` (the simulator reaches the Mac as `localhost`; use the LAN IP only for a
   physical phone):
   ```
   EXPO_PUBLIC_API_URL=http://localhost:3101/api/v1
   EXPO_PUBLIC_WEB_URL=http://localhost:5274
   EXPO_PUBLIC_ASSET_URL=http://localhost:9000/<bucket>
   ```
3. **Build + install the dev client** (once, or after native changes / `EXPO_PUBLIC_ASSET_URL` change):
   `export PATH="$PWD/<pnpm-wrapper-dir>:$PATH"` (pnpm = `corepack pnpm`), then
   `pnpm --filter @keyif/mobile exec expo run:ios --no-bundler` (boots the default simulator, builds with Xcode, installs).
4. **Metro:** `pnpm --filter @keyif/mobile start` (= `expo start --dev-client`, port 8081). In the dev-client launcher
   connect to `http://localhost:8081` if it does not attach on its own. Restart Metro with `--clear` after editing
   `.env.local` (the `EXPO_PUBLIC_*` values are inlined at bundle time).
5. **N1:** sign in with the env's test user → search "Bagley" → open e.g. `bagley-laf-loveseat-dove` → expect the
   Yapılandır button (`configure-product`).
6. **N2:** Yapılandır → the WebView configurator loads (loader hides on `ready`) → pick "L sağ" → "Odaya yerleştir" →
   the native room chooser opens (`/product/[slug]/place?compose=…`) → choose the test room/design → the editor opens with
   the configurator sheet prefilled; the sofa is **not** auto-added. Optional: place it and save, then read the saved scene
   back (`designs.scene` has one `compositions[]` entry).
7. Optional automation: a Maestro flow modelled on `e2e/maestro/place.yaml` + `product.yaml`
   (`maestro --device <udid> test …`, `JAVA_HOME` = JDK 17, `PATH+=$HOME/.maestro/bin`). Not written in this task.

## 3. Browser verification (run 2026-12-04)
Stack: new local DB `keyif_modpr_e2e` (the old one no longer existed; `prisma migrate deploy` + dev seed), bucket
`keyif-modpr`, API 3101 (`MODULAR_ENABLED=true`, `RATE_LIMIT_ENABLED=false`), web 5274. Fixture `modular-bagley.sql`
applied, then purged. `E2E_REQUIRE_MODULAR=1 --workers=1 --timeout=120000`.

- `modular-configurator.spec.ts`: first run 2 failed, 2 did not run, 2 skipped. Cause: stale expectation of the
  "1 modülde yok" notice; since MOD-7 7a-2 a module mapped in one finish only (the fixture's corner) is not counted.
  Test fixed (b93b90b46); rerun 4 passed, 2 skipped (flag-off cases; the flag-off run was not done).
- `admin-modular.spec.ts`: 4/4 passed.
- E6 visual (temporary desktop spec, not committed): three-module straight sofa in a 6 × 6 m room, left end (the anchor)
  about 10 cm from the left wall, "Modülü çıkar". Both survivors moved 0 m (< 1e-9) and did not turn; before/after
  screenshots agree. Arrow-key nudges inside the snap distance return to the wall, so the 10 cm pose was set in the
  editor store (items and the group's `position`).

### Follow-up run (2026-12-04): editor and entry specs, flag off
Same stack on the existing `keyif_modpr_e2e`, fixture applied per run and purged at the end.

- `modular-editor.spec.ts`: first run 2 failed (first test, mobile and desktop), 10 did not run. Cause: stale test. Since
  MOD-8 §3.3 the editor catalogue shows one series card and its tap opens the configurator without the "single or
  configure" choice. Test fixed (a1a3b2133); 12/12 passed (6 desktop, 6 mobile).
- `modular-entry.spec.ts`: first run 2 failed (shop listing, mobile and desktop), 2 did not run, 4 passed. Same cause (MOD-8:
  the shop shows a series card linking to `/configure/<slug>`; the editor tap as above). Fixed; 8/8 passed.
- `modular-configurator.spec.ts` with the API at `MODULAR_ENABLED=false` and `E2E_MODULAR_OFF=1`: 2 flag-off cases passed
  (mobile, desktop), 4 flag-on cases skipped by design.
- No app bug found; no app code changed.
- **N1/N2 not run.** This Mac has no Xcode (`xcode-select -p` is the Command Line Tools; no Xcode.app in
  /Applications, no CoreSimulator, so no `simctl`), no `~/.maestro` and no JDK. No dev client could be built or driven;
  `apps/mobile/.env.local` was not created. Only the data precondition of N1 was checked: the API returns `modular` for
  `e2e-bagley-config-armless-chair-dove`. §2 stays open and needs a machine with Xcode.

## 4. Verification on this branch
- vitest (targeted, `--maxWorkers=2`): `src/editor/editor.modular.store.test.ts` 70/70.
- Typecheck: `pnpm --filter @keyif/web typecheck` (`tsc -b` + e2e tsconfig) → exit 0. Only `apps/web` (a test file) was
  touched; packages were built (`pnpm --filter './packages/*' build`) before it.
