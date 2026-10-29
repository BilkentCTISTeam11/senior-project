# M7-02 — AR preview: Android Scene Viewer, iOS AR Quick Look in the app (USDZ from the worker)

Status: implemented — simulator/automated verification complete; owner device QA pending (2026-10-09)

Branch `feature/mobile-m7`, after M7-01b. Read `docs/tasks/mobile/M7-00-plan.md`. SRS: FR-MOB-08 (view a product in
the real room with AR, true scale), FR-AST-05 (USDZ derivative), CON-07 (metres).

## Decisions (product owner — do not change)
1. **iOS:** AR Quick Look opens **inside the app** through the local Expo module (not Safari). It needs a new iPhone
   dev-client build; the orchestrator builds and installs it.
2. **USDZ is produced by the worker with Blender**, as the project's architecture says (production runs the Blender
   docker image). Locally, Blender 5.2 is installed on the Mac (`/opt/homebrew/bin/blender`) for
   `BLENDER_MODE=local`. Verified: `blender --background --python conv.py -- in.glb out.usdz` with
   `bpy.ops.import_scene.gltf` + `bpy.ops.wm.usd_export(filepath=…usdz)` turns a seed GLB into a USDZ in about 0.6 s.
3. **Android:** Google Scene Viewer opens the product GLB. No backend or native change.
4. **True scale only:** users cannot resize the model (Quick Look `allowsContentScaling = false`, Scene Viewer
   `resizable=false`).

## Today (verified)
- **Worker** (`apps/worker`):
  - `src/convert.ts`: `fbxToGlb()` runs Blender with `BLENDER_MODE` `local` (blender on PATH) or `docker` (image
    `BLENDER_DOCKER_IMAGE`, `--network none`, a `/work` mount); `off` means FBX is rejected. Timeouts are 120 s and
    180 s.
  - `src/pipeline.ts`: `tryBuildMobileDerivative()` runs after the asset status is persisted. Derivative errors never
    reject the source; it uploads `products/<productId>/assets/<assetId>.mobile.glb` and sets `mobileGlbUrl`.
  - `src/mobile-backfill.ts` + script `mobile:backfill`: a re-runnable backfill of missing derivatives.
  - `infra/docker/blender.Dockerfile`: Blender 4.2.3, x86_64 only; its header comment already mentions USDZ.
  - `infra/docker-compose.prod.yml`: the production worker runs `BLENDER_MODE: docker`.
- **API:** `Asset3D.usdzUrl` (`usdz_url`) exists and is returned on products (`apps/api/src/catalog/dto/product.response.ts`
  ≈ 119), but nothing fills it.
- **Mobile:**
  - `src/app/product/[slug].tsx`: the sticky bar with place-in-room;
  - `src/product/viewer.ts` (`hasViewer`: `mobileGlbUrl || glbUrl`);
  - the 3D product preview (M4) via WebView;
  - the local Expo module `modules/capabilities` (iOS Swift with RoomPlan from M7-01b; an Android module also
    exists).
- **Interactions:** `InteractionType` has `VIEW`, `PLACE` and others, but no AR value. Do not add one in this task.

## What to build

### Worker (announce in the PR; backend owner's area — keep it small and mirror the mobile derivative)
1. **`glbToUsdz(glb: Buffer): Promise<Buffer>`** in `src/convert.ts`.
   - It uses the same Blender plumbing as `fbxToGlb` (local / docker / off).
   - Script: factory empty scene → `import_scene.gltf` → `wm.usd_export(filepath=…usdz)`. Keep the default
     metres-per-unit (1.0) and Y-up so Quick Look shows the true size.
   - `off` → it throws a typed "unavailable" error that callers treat as "skip".
   - Timeouts and `--network none` are the same as FBX.
2. **`tryBuildUsdzDerivative(assetId, productId, glb, log)`** in `src/pipeline.ts`, called next to
   `tryBuildMobileDerivative` after the asset is persisted.
   - **Review amendment:** always use the full normalised GLB. Mobile GLB uses meshopt/WebP and is not a Blender/Quick Look source. Convert unsupported image formats to PNG before USDZ export.
   - Upload `products/<productId>/assets/<assetId>.<first 12 hex of sha256(usdz)>.usdz` with content type `model/vnd.usdz+zip` and set `usdzUrl`.
   - Errors never reject the source asset: log and keep `usdzUrl` null.
   - When `BLENDER_MODE=off`, skip silently (log at debug level).
3. **`usdz:backfill` script** (`src/usdz-backfill.ts`), like `mobile:backfill`.
   - It covers assets with status VALIDATED, `usdz_url` null and a stored GLB.
   - It reports one row per asset (bytes, duration) plus totals, and is safe to re-run.
4. **Tests** (vitest, no real Blender in CI):
   - the args and script that `glbToUsdz` builds for local and docker modes (mock `execFile`);
   - `off` → skip;
   - a pipeline test showing the USDZ failure does not change the asset status;
   - backfill selection SQL / skip logic.
   - CI keeps `BLENDER_MODE=off`.

### Mobile
5. **`View in your room` button** on the product page (and in the 3D preview if it has an actions area). Shown when:
   - **Android:** the product has a GLB (`mobileGlbUrl` or `glbUrl`) and the device can open Scene Viewer.
   - **iOS:** the product has `usdzUrl` and ARKit world tracking is supported (ask the native module).
   - **Web:** never.
6. **Android (owner amendment, 2026-10-09):** keep Android native files unchanged and use
   `Linking.openURL` with the HTTPS entry:
   - `https://arvr.google.com/scene-viewer/1.2?file=<encoded GLB URL>&mode=ar_preferred&resizable=false&title=<encoded name>`
   - Prefer the **mobile GLB** (smaller). On a device with the Google app this link is expected to open
     Scene Viewer; otherwise it opens the browser. `canOpenURL` checks the HTTPS handler, not ARCore support.
   - Verify actual Scene Viewer dispatch on the **S24** during device QA. This amendment replaces the original
     `intent://` URL and explicit browser-fallback requirement because React Native Linking does not parse it.
   - If opening fails, show a toast ("AR is not available on this device") and keep the 3D preview available.
7. **iOS native:** add to the existing `capabilities` module:
   - `isARSupported(): boolean` (`ARWorldTrackingConfiguration.isSupported`);
   - `presentARQuickLook(url: string, title: string): Promise<void>`.
     - Download the USDZ with `URLSession` to `Caches/ar/<sha256(url)>.usdz` (reuse if it exists; max 50 MB; HTTPS
       or the configured asset host only — accept the dev `http://<host>.local:9000` host).
     - Present a `QLPreviewController` whose data source returns `ARQuickLookPreviewItem(fileAt:)` with
       `allowsContentScaling = false` and `canonicalWebPageURL = nil`.
     - Present full screen from `appContext.utilities.currentViewController()` on the main queue.
     - Resolve when it is dismissed.
     - Typed errors: `UNSUPPORTED`, `DOWNLOAD_FAILED`, `INVALID_FILE`, `BUSY`, `INTERRUPTED`, `CANCELLED`. BUSY is only an overlapping operation; CANCELLED is silent.
   - `cancelARQuickLook()` cancels downloads/presentation waits when the requesting React button unmounts, without dismissing a visible preview.
   - Inject the HTTP asset-origin exception only for an explicit asset URL or an explicitly configured HTTP web URL; an HTTPS web deployment without an asset URL remains HTTPS-only.
   - Reuse the M7-01b patterns: one active presentation, settle exactly once, dismissal during presentation.
   - Add `QuickLook` and `ARKit` to the podspec frameworks.
8. While the USDZ downloads, the button shows progress; errors show a translated toast. Analytics is out of scope.
9. i18n tr/en; accessibility (button label "View in your room in AR").

## Tests
- Worker vitest as above.
- Mobile jest:
  - button visibility per platform and data;
  - the exact approved Android HTTPS URL (encoding; mobile GLB preferred);
  - iOS module call and error mapping;
  - the web stub.
- Mobile web e2e: the AR button is absent on web.
- Device QA (owner, later, all of M7 together):
  - Android S24: Scene Viewer opens at true scale;
  - iPhone: Quick Look opens in the app at true scale, and close returns to the product;
  - a product without USDZ shows no button on iOS.

## Local setup
1. Set `BLENDER_MODE=local` for the dev worker in the root `.env` (keep `.env.example` at `off`, with a comment
   explaining the Mac setup).
2. Run `pnpm --filter @keyif/worker usdz:backfill` once against the dev DB to fill `usdzUrl` for seeded products.
   It writes only `usdz_url` and objects under `products/…/assets/`.
3. The orchestrator restarts the worker afterwards. Do not restart servers yourself.

## Verify
- Worker: tests, typecheck, lint.
- Mobile: eslint / typecheck / jest / full `test:e2e:web` / `expo export --platform ios|android|web`,
  `expo prebuild --platform ios`, simulator-only pod `xcodebuild`.
- No physical-device build or install.

Do not commit. Report files, test output, the backfill output (if you ran it) and the device QA steps.

Implementation, full file inventory, logs, backfill output and owner device QA: [M7-02 verification](M7-02-verification.md).

Review fixes in [M7-02-review-fixes.md](M7-02-review-fixes.md) supersede the original mobile-GLB USDZ source and unversioned-key design.
