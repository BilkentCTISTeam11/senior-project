# M0-01 — Expo SDK 57 app skeleton in the pnpm monorepo (`apps/mobile`)

Status: done (M0-01 commit)

Goal: add a new workspace `apps/mobile` (package name `@keyif/mobile`) — an Expo SDK 57 app with Expo
Router and four tabs — without breaking web/api/worker, and with repo-wide `pnpm lint`, `pnpm typecheck`
and `pnpm test` green from a clean checkout.

## Today (verified — read these first)

- pnpm 12.3.4 workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`). pnpm 12 specifics:
  - `nodeLinker` is **isolated** (symlinked). Keep it — do NOT switch to hoisted (repo-wide). Expo SDK 54+
    supports isolated installs; SDK 55+ auto-enables `autolinkingModuleResolution` in monorepos.
  - Install scripts need approval in `allowBuilds` (install fails with `ERR_PNPM_IGNORED_BUILDS`); add
    entries deliberately (true only for packages that genuinely need their script).
  - 24 h `minimumReleaseAge`: very fresh versions resolve to the previous patch or get auto-added to
    `minimumReleaseAgeExclude`. Either is fine; keep whatever pnpm writes, consistent and minimal.
  - Unknown keys in `pnpm-workspace.yaml` are fatal. `.npmrc` is ignored for pnpm settings.
- Root `package.json` scripts: `dev` = `pnpm -r --parallel --filter './apps/*' dev` (so the mobile app
  must NOT have a `dev` script), `lint` = `eslint . --max-warnings 0`, `typecheck` = `pnpm -r typecheck`,
  `test` = `pnpm -r exec vitest run --passWithNoTests --exclude 'e2e/**'` (would fail in mobile — see below).
- Root `eslint.config.mjs` (ESLint 10 flat config; nearest config wins). `apps/web/eslint.config.mjs`
  extends it with react-hooks — copy that pattern.
- `tsconfig.base.json` uses `module/moduleResolution: NodeNext` — wrong for Metro. Use
  `"extends": ["../../tsconfig.base.json", "expo/tsconfig.base"]` (later wins) in the app.
- Shared packages `@keyif/scene-schema` (zod **4.6.1**), `@keyif/scene-engine` ship ESM+CJS `dist`
  (build with `pnpm --filter './packages/*' build`). They run on Hermes unchanged.
- Web uses React 19.2.8. Expo SDK 57 needs React **19.2.3** exactly, RN **0.86.x**. The privately hoisted
  `react` in `node_modules/.pnpm/node_modules` is 19.2.8 → duplicate-React risk; must be checked.
- `.gitignore` has no Expo entries.

## What to build

1. **Scaffold** `apps/mobile` for Expo SDK 57 (template with Expo Router + TypeScript; use
   `create-expo-app` or write the files by hand — result matters, not the generator). Use
   `pnpm --filter @keyif/mobile exec expo install …` for every Expo/RN dependency so versions match SDK 57.
   - `package.json`: `"name": "@keyif/mobile"`, `"private": true`, `"main": "expo-router/entry"`.
     Scripts: `start` (`expo start --dev-client`), `ios` (`expo run:ios`), `android` (`expo run:android`),
     `web` (`expo start --web`), `typecheck` (`tsc --noEmit`), `test` (`jest`), `lint` optional.
     **No `dev` script.**
   - Dependencies at least: `expo`, `expo-router`, `expo-dev-client`, `expo-constants`, `expo-linking`,
     `expo-status-bar`, `expo-splash-screen`, `react` (19.2.3), `react-dom` (19.2.3), `react-native`,
     `react-native-web`, `@expo/metro-runtime`, `react-native-safe-area-context`, `react-native-screens`,
     `react-native-gesture-handler`, `react-native-reanimated` (only if the template/router needs it),
     `@keyif/scene-schema` and `@keyif/scene-engine` (`workspace:*`), `zod` pinned to **4.6.1**.
     Dev: `jest-expo`, `jest`, `@testing-library/react-native`, `@types/react`, `typescript` 5.9.3,
     `eslint-plugin-react-hooks` (same version as web).
   - `app.config.ts` (typed `ExpoConfig`): name `Keyif`, slug `keyif`, scheme `keyif`, version `0.1.0`,
     `newArchEnabled` default, `ios.bundleIdentifier` / `android.package` = `com.keyif.app`,
     iOS deployment target **17.0** (via `expo-build-properties`), `plugins: ['expo-router', …]`,
     `experiments.typedRoutes` only if typecheck passes without a running dev server (see Tests),
     `extra` reading `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_WEB_URL` with localhost defaults
     (`http://localhost:3000/api/v1`, `http://localhost:5173`). User-interface style light.
   - Source under `apps/mobile/src/` with Expo Router root `src/app` (set `expo-router` root accordingly):
     `src/app/_layout.tsx` (root Stack, SafeAreaProvider, GestureHandlerRootView, StatusBar) and
     `src/app/(tabs)/_layout.tsx` with 4 tabs **Discover · My Rooms · Messages · Profile** (routes
     `index`, `rooms`, `messages`, `profile`) — each a minimal screen with its title (plain English text is
     fine here; i18n comes in M0-02). A `src/config.ts` exporting `API_URL`/`WEB_URL` from config.
   - Tab icons: `lucide-react-native` + `react-native-svg` (install via expo install). Compass, Sofa (or
     Home), MessageSquare, User.
2. **tsconfig** `apps/mobile/tsconfig.json`: extends `["../../tsconfig.base.json", "expo/tsconfig.base"]`,
   `strict`, `noUncheckedIndexedAccess` kept, `jsx: react-jsx`, `include` src + `*.ts` config files +
   a committed `src/types/env.d.ts` with `/// <reference types="expo/types" />` (so a clean checkout
   typechecks without `expo start`). Do not commit generated `expo-env.d.ts` / `.expo/`.
3. **ESLint** `apps/mobile/eslint.config.mjs`: root config + react-hooks (like web), ignores `.expo/**`,
   `ios/**`, `android/**`, `expo-env.d.ts`, `modules/*/ios/**`, `modules/*/android/**`, `dist/**`,
   `web-build/**`; Node globals + `no-require-imports` off for `*.config.js` / `metro.config.js` /
   `babel.config.js` / `jest.config.js` if you need such CJS files (prefer none; `app.config.ts` is TS).
   Root `pnpm lint` must pass with `--max-warnings 0`.
4. **Jest** (jest-expo preset) in `apps/mobile` (`jest.config.js` or `package.json#jest`), plus one smoke
   test `src/app/__tests__/tabs.test.tsx` that renders the tabs layout (or a tab screen) with
   `@testing-library/react-native` and asserts the four tab labels / a screen title.
5. **Root scripts:** change root `test` so vitest skips mobile and mobile runs jest:
   `pnpm -r --filter '!@keyif/mobile' exec vitest run --passWithNoTests --exclude 'e2e/**' && pnpm --filter @keyif/mobile test`.
   Leave all other root scripts unchanged (the mobile app has no `dev`, so root `dev` is unaffected).
6. **`apps/mobile/.gitignore`**: `.expo/`, `ios/`, `android/`, `expo-env.d.ts`, `web-build/`, `dist/`,
   `*.jks`, `*.p8`, `*.p12`, `*.key`, `*.mobileprovision`, `.kotlin/`, `.env*.local`.
   Also add `apps/mobile/.env.example` documenting `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_WEB_URL`,
   `EXPO_PUBLIC_MAPTILER_KEY` (no real values). Note: root `.gitignore` ignores `.env.*` except
   `.env.example` — make sure the example file is actually tracked.
7. **`apps/mobile/AGENTS.md`**: short rules for future agents — Expo SDK 57; add native deps only via
   `pnpm --filter @keyif/mobile exec expo install`; never npm/yarn; no `dev` script; route files under
   `src/app`; every user-facing string goes to i18n (from M0-02 on); touch targets ≥ 44 pt and
   `accessibilityLabel` on icon-only controls; only the native session refreshes tokens (never the
   WebView); run the Verify commands; do not commit.
8. **Duplicate React check:** after install, run `pnpm why react --depth=10` inside `apps/mobile` and make
   sure the mobile app's graph resolves only `react@19.2.3` (and `react-dom@19.2.3`). If a dependency
   pulls another React into the mobile bundle, report it — do not change the web app's React version.
9. **Docs:** `docs/ops/mobile.md` — how to run the mobile app locally (prereqs: Xcode, CocoaPods, Android
   Studio JBR as JAVA_HOME; `pnpm --filter './packages/*' build`; `pnpm --filter @keyif/mobile ios|android|web`;
   `apps/mobile/.env.local` with LAN IP for physical devices; API `.env` needs `CORS_ORIGINS` to include
   `http://localhost:8081` for Expo web). Mark `docs/ops/mac-ios.md` as superseded (one line at the top
   pointing to `docs/ops/mobile.md`: the team chose Expo + React Native with native Expo modules, see the
   Figma "Tech Stack — Capture & Room Twin"). Add a `apps/mobile/` line to the README repository layout.

## Tests

- `pnpm lint`, `pnpm typecheck`, `pnpm test` from the repo root — all green (typecheck must pass in a clean
  checkout: delete `apps/mobile/.expo` and `expo-env.d.ts` first to prove it).
- `pnpm --filter @keyif/mobile exec expo-doctor` — no errors (report any warnings you could not fix and why).
- `pnpm --filter @keyif/mobile exec expo export --platform web --output-dir /tmp/keyif-mobile-web` and
  `… --platform ios --output-dir /tmp/keyif-mobile-ios` both succeed (bundles compile; do not commit output).
- Existing web/api tests stay green (they run in `pnpm test`).

## Out of scope

Theme tokens, UI kit, i18n (M0-02); API client (M0-03); auth (M0-04); WebView editor (M0-05); running
`expo prebuild`/committing native folders; EAS; changing web/api code; CI workflow files.

## Verify

`pnpm install`, then `pnpm lint && pnpm typecheck && pnpm test`, `expo-doctor`, the two `expo export`
commands. Do **not** commit. Report: files added/changed, every `pnpm-workspace.yaml` change and why,
the `pnpm why react` result, expo-doctor output, and anything I should look at.
