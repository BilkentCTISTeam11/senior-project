# Mobile development

## Asset derivatives after seeding

Apply the API migrations, then run `pnpm --filter @keyif/worker mobile:backfill` after `pnpm seed` (or the API seed command). The command finds validated assets with no mobile URL, downloads each original GLB from the configured bucket, uploads its mobile derivative, and prints triangle, texture, and byte counts. The default mode is safe to rerun; completed rows are skipped. It uses the root `.env` storage and database settings and accepts `MOBILE_MAX_TRIANGLES` (default 25000) and `MOBILE_MAX_TEXTURE_PX` (default 1024).

For regeneration after a worker derivative change (M7-06f), run these from the repository root with the intended root `.env` database/bucket settings:

```bash
# Read-only plan: count and IDs of VALIDATED / ADMIN_REVIEW assets with a stored GLB.
pnpm --filter @keyif/worker mobile:backfill --all
# After reviewing the plan, regenerate that eligible set (reselected at run time).
pnpm --filter @keyif/worker mobile:backfill --all --confirm
# Or regenerate only explicit eligible assets, preserving their current status.
pnpm --filter @keyif/worker mobile:backfill --force --asset-id=<asset-id> --asset-id=<another-asset-id>
```

`--all` without `--confirm` only selects and prints the plan; it does not download, transform or upload objects or update rows. `--force` requires at least one `--asset-id` and aborts before storage reads/writes if any requested asset is missing, lacks a stored GLB, or is outside `VALIDATED` / `ADMIN_REVIEW`. The two modes cannot be combined. The flag is `--all`, not `--all-validated`; the default command still processes only `VALIDATED` assets with a null mobile URL.

Every real run prints its count and asset IDs before storage work. It writes immutable, content-hashed keys of the form `products/<productId>/assets/<assetId>.mobile.<sha256-12>.glb` and updates only the derivative URL/timestamp when the asset's status, full-GLB object key and exact `updated_at` timestamp still match the selected snapshot (and, in default mode, the mobile URL is still null). Changed assets are reported as skipped. Old objects are retained. The script emits JSON plan/asset/summary records and exits 1 if any asset fails. Plan-only runs require database access but no storage access. Mobile derivatives repair a missing default scene and add smooth normals only to triangle primitives missing them; they retain meshopt compression and the configured texture/triangle budgets.

The mobile app is an Expo SDK 57 workspace at `apps/mobile`. Install Node 22+ and pnpm 12.3.4. For iOS, install Xcode and CocoaPods. For Android, install Android Studio and set `JAVA_HOME` to its bundled JBR.

From the repository root:

```bash
pnpm install
pnpm --filter './packages/*' build
pnpm --filter @keyif/mobile ios
pnpm --filter @keyif/mobile android
pnpm --filter @keyif/mobile web
```

Run one platform command at a time. The iOS and Android commands generate native projects locally; those folders are ignored. The app uses a development client.

For a physical device, create `apps/mobile/.env.local` from `apps/mobile/.env.example`. Device `localhost` points to the device itself, so use the Mac's **Bonjour name in lowercase** (`scutil --get LocalHostName` → e.g. `ulass-macbook-pro.local`) instead of an IP: hotspot/Wi-Fi IPs change, and asset URLs are stored in the database when seeding. Use the same host in the root `.env` (`ASSET_PUBLIC_URL`, `WEB_PUBLIC_URL`, `CORS_ORIGINS` — also keep `http://localhost:8081` there for Expo web) and re-seed. Start the web server with `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<host>.local pnpm --filter @keyif/web dev --host` (Vite blocks unknown Host headers, and browsers lowercase the host). The phone and the Mac must be on the same network (a phone hotspot works when campus Wi-Fi isolates clients). Set `EXPO_PUBLIC_MAPTILER_KEY` when map support is added. Restart Metro with `--clear` after changing `.env.local`, and do not start Metro with `CI=1` (it disables file watching).

Verify from the repository root with `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @keyif/mobile exec expo-doctor`, and Expo web and iOS exports. Build the shared packages first if their `dist` directories are missing.

## Editor embed spike QA (M0-05)

Keep the API, web, worker, and Metro development servers running. For Expo web, open `http://localhost:8081/auth/login`, sign in as `spike@keyif.local` with the local spike password (`spike12345` by default), and go to My Rooms. The development-only design list should include **Spike — typical** and **Spike — budget**. Open each design in the editor. The iframe should show the 3D room and the small FPS meter; after about five seconds the mobile host should show `editor-perf` with p50, p10, and average FPS, and its console should log `[perf]`. The editor receives its access token from the Expo host after its `ready` message; the iframe must not make a `/auth/refresh` request. Check the editor menu's exit action returns to My Rooms.

On a real iOS or Android device, use the same account and open both designs from My Rooms. Confirm the room loads, the FPS badge updates after five seconds, and `[perf]` appears in Metro's console. Try the editor menu exit and Android hardware back. With unsaved changes, leaving should ask for confirmation. Record p50 and p10 for each design after at least 20 seconds for the spike comparison.

The iframe URL comes from `EXPO_PUBLIC_WEB_URL` (`WEB_URL` in `src/config.ts`). Point it to this worktree's Vite server. On a physical device use a LAN IP, not `localhost`. If the iframe stays blank, request `http://localhost:5173/@vite/client` with an `Accept: */*` header: it should return JavaScript with HTTP 200. A 404 there means the running Vite process has stale dependency paths after a pnpm install; restart the web server, then reload Expo web. The temporary Playwright repro for this spike was removed because `apps/mobile` has no Playwright dependency or runnable mobile-owned config.

Production web builds accept iframe parents only from the comma-separated `VITE_EMBED_PARENT_ORIGINS` build variable. The local Expo origins on port 8081 are added only in Vite development mode.

## Against the demo server

To run the app against the demo instead of a local stack, point both URLs at the mobile hostname in
`apps/mobile/.env.local` and restart Metro with `--clear`:

```
EXPO_PUBLIC_API_URL=https://m.renoda.app/api/v1
EXPO_PUBLIC_WEB_URL=https://m.renoda.app
```

Not `renoda.app`: that hostname is behind Cloudflare Access, which the app cannot sign in to. The
editor WebView loads from `m.renoda.app` as a top-level page, so `VITE_EMBED_PARENT_ORIGINS` is
not needed. Sign-up is closed on that hostname; create accounts on `renoda.app`
(docs/ops/deploy-ai-server.md).

## iOS device builds (Xcode 27)

Apps built with the iOS 27 SDK must adopt the UIKit scene lifecycle, otherwise they stop at launch with
`_UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption` (older simulators such as iOS 18 do not show it).
`app.config.ts` sets `expo-build-properties` → `ios.enableSceneSupport: true`, which makes the AppDelegate an
`ExpoReactNativeFactoryProvider` and registers `ExpoAppSceneDelegate` in Info.plist. Remove the flag when moving to
SDK 58 (the template adopts scenes itself). After changing it, run `npx expo prebuild --platform ios --clean`.

Free provisioning (no paid team) expires after 7 days; rebuild and install with:

```bash
cd apps/mobile/ios && xcodebuild -workspace Keyif.xcworkspace -configuration Debug -scheme Keyif \
  -destination id=<iphone-udid> -derivedDataPath build-device DEVELOPMENT_TEAM=<team-id> \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
xcrun devicectl device install app --device <iphone-udid> build-device/Build/Products/Debug-iphoneos/Keyif.app
```

The first launch needs Settings → General → VPN & Device Management → Trust.

## Android device builds

- React Native 0.86 needs **JDK 17**: `JAVA_HOME` must point at a 17 JDK (JDK 25 fails in the CMake step of
  `react-native-worklets`). SDKMAN: `sdk install java 17.0.20-tem`, then
  `JAVA_HOME=~/.sdkman/candidates/java/17.0.20-tem ANDROID_HOME=~/Library/Android/sdk npx expo run:android --device <model>`
  where `<model>` is the adb model name (e.g. `SM_S921B`, not the device's display name).
- Enable Developer options (tap Build number 7×) → USB debugging, and allow the Mac when prompted.
- The phone must be on the same Wi-Fi as the Mac (a phone hotspot works); Android resolves `<host>.local`.
- Samsung Pass may offer to save the password after sign-in; the Maestro flows dismiss it with Cancel.

## Scripted editor performance run (Android)

Open a design with `maestro --device <serial> test -e SPIKE_DESIGN="Spike — sofa-2048" apps/mobile/e2e/maestro/editor-spike.yaml`,
then drive the gestures and read the `[perf]` lines in the Metro terminal:

```bash
adb shell input swipe 800 700 250 760 2500   # orbit on empty space (repeat for ~15 s)
adb shell input swipe 410 1520 700 1750 10000 # 10 s drag starting on an item (coordinates for 1080x2340)
```

## API e2e without touching the dev stack

Run the API e2e suite on its own database **and** its own Valkey index with a temporary worker. The asset tests
enqueue jobs on `asset-pipeline`; with the default `REDIS_URL` the dev worker in `keyif:servers` takes them,
processes them against `keyif_mobile` and the tests time out.

```bash
export DATABASE_URL=postgresql://keyif:<password>@localhost:5432/keyif_mobile_e2e REDIS_URL=redis://localhost:6379/5
docker exec keyif-postgres-1 psql -U keyif -d postgres -c "DROP DATABASE IF EXISTS keyif_mobile_e2e" -c "CREATE DATABASE keyif_mobile_e2e"
pnpm --filter @keyif/api exec prisma migrate deploy && pnpm --filter @keyif/api seed
(cd apps/worker && npx tsx src/main.ts > /tmp/e2e-worker.log 2>&1 &)   # stop it when the run is over
pnpm --filter @keyif/api test:e2e
```

## Resetting the mobile dev database

If `pnpm --filter @keyif/api test:e2e` ever runs against `keyif_mobile`, it leaves test vendors and categories
behind (e.g. "Asset Vendor ast-…", "Mobilya cat-…") that then show up on Discover and the map. Reset the worktree's
database afterwards:

```bash
docker exec keyif-postgres-1 psql -U keyif -d postgres -c "DROP DATABASE keyif_mobile WITH (FORCE)" -c "CREATE DATABASE keyif_mobile"
pnpm db:deploy && pnpm seed && pnpm --filter @keyif/worker mobile:backfill
# optional spike designs (see apps/api/prisma/dev/spike-scenes.ts)
```
