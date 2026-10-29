# M7-02 implementation and verification — 2026-10-09

Implemented on `feature/mobile-m7`. Owner phone QA remains pending. No commits, npm dependency changes,
physical-device builds/installs or tmux server restarts were performed. Generated `apps/mobile/ios/` remains ignored.

## Implementation

The worker builds USDZ after the source asset status is persisted, always using the full normalised GLB. The mobile GLB is reserved for the mobile/Android viewer and is never a USDZ source. Conversion/upload/database failures log a warning without rejecting or changing
the source status. USDZ writes use `model/vnd.usdz+zip` and
`products/<productId>/assets/<assetId>.<first 12 hex of sha256(usdz)>.usdz`; SQL changes only `usdz_url`.
`BLENDER_MODE=off` emits only a debug skip. The local/docker Blender plumbing is shared with FBX, retaining
120/180 s timeouts and Docker's `--network none` mount.

The Python script starts with an empty scene, imports glTF, converts any non-PNG/JPEG images to PNG (including replacing packed image data), and exports USDZ with **orientation conversion enabled**,
Y-up and scene scale 1 metre. Blender 4.2.3 derives `metersPerUnit` from scene units; 5.2 also exposes an explicit
`meters_per_unit`, supplied only when the operator supports it. This was checked against the
[Blender 4.2.3 operator source](https://github.com/blender/blender/blob/v4.2.3/source/blender/editors/io/io_usd.cc)
and [stage exporter](https://github.com/blender/blender/blob/v4.2.3/source/blender/io/usd/intern/usd_capi_export.cc).
No Docker image/version change was needed. Production Docker execution was not performed locally.

`usdz:backfill` selects VALIDATED assets with null `usdz_url` and stored GLB, reads only `glb_object_key`, logs bytes/duration/result per asset plus totals, and guards its URL update
against a concurrent status/URL change. `--force` requires explicit `--asset-id=<id>` values, selects only those VALIDATED assets with stored GLBs, aborts before writes if any requested asset is ineligible, and can replace existing URLs. Disabled mode performs no DB/storage reads or writes. Importing its runner
for tests does not execute the CLI or close the pool.

Both the product sticky bar and native 3D preview offer the accessible **View in your room** button when supported.
English/Turkish labels, busy indicator and translated errors are provided. A synchronous ref prevents rapid double
presses before React commits a busy render; support checks ignore late results after product changes/unmount.
Web has an explicit unsupported stub and never renders the button, including for products with USDZ.

**Android owner amendment:** use the HTTPS Scene Viewer 1.2 entry through `Linking.openURL`, with encoded model
URL/name, `ar_preferred` and `resizable=false`; prefer mobile GLB. There are no Android native changes. The owner
approved this replacement because the installed
[React Native Linking implementation](https://github.com/facebook/react-native/blob/main/packages/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/intent/IntentModule.kt)
passes a plain URI and does not parse `intent://` intent syntax. `canOpenURL` confirms a HTTPS handler only;
Google-app dispatch versus browser fallback remains an explicit S24 device check. A rejected open shows
“AR is not available on this device”, and the existing 3D viewer remains available.

**iOS:** the existing `KeyifCapabilities` Expo module exposes:

```ts
isARSupported(): boolean; // ARWorldTrackingConfiguration.isSupported
presentARQuickLook(url: string, title: string): Promise<void>;
cancelARQuickLook(): Promise<void>; // pending download/presentation wait only
```

QuickLook/ARKit frameworks were added to its podspec. A presentation/download operation reserves the same lock
as RoomPlan, rejecting overlapping capture/AR calls with BUSY. The bridge presents full screen on the main queue
through `appContext.utilities.currentViewController()`, retaining the preview data source until dismissal.
`ARQuickLookPreviewItem` uses `allowsContentScaling=false` and `canonicalWebPageURL=nil`; dismissal resolves the
promise exactly once. Scene activation, in-flight transitions, teardown and a guarded 2 s lost-completion fallback
follow M7-01b's patterns. An ended host can still dismiss after that fallback releases the operation.

URLSession downloads to disk, not an in-memory 50 MB buffer. The transfer and cached/final file are capped at
50 MiB; HTTP status and the ZIP/first USD member are checked before preview. Cache filenames are
`Caches/ar/<sha256(full URL)>.usdz`; valid cached files are reused. HTTPS is accepted; HTTP is restricted to the
configured asset origin, including redirect validation. Credentials and other schemes are rejected.
`KeyifARAssetOrigin` is supplied only by an explicit `EXPO_PUBLIC_ASSET_URL`, or an explicitly configured HTTP web hostname on port 9000, accepting this checkout's Bonjour dev asset host. An HTTPS web URL without an explicit asset URL injects no key and permits HTTPS downloads only. The generated plist has the expected HTTP origin and
existing local-network ATS support. Typed errors are UNSUPPORTED, DOWNLOAD_FAILED, INVALID_FILE, BUSY, INTERRUPTED and CANCELLED. BUSY is reserved for overlapping operations; presenter/scene/foreground failures are INTERRUPTED. `cancelARQuickLook()` cancels only downloads or waits before presentation starts; unmount calls it only when that button has a request in flight. CANCELLED is silent. Visible Quick Look is dismissed by the user, never by this cancel method.
Actual Quick Look rendering and its error callbacks remain phone QA, not claims established by simulator compilation.

## Original implementation verification output (before review fixes)

| Check | Result | Output |
| --- | --- | --- |
| Root `pnpm lint` (mobile + worker included) | Passed, zero warnings | [log](/tmp/keyif-m7-02-lint.log) |
| Root `pnpm typecheck` | Whole workspace passed | [log](/tmp/keyif-m7-02-typecheck.log) |
| Final worker typecheck | Passed after exporter compatibility fix | [log](/tmp/keyif-m7-02-worker-types.log) |
| Worker Vitest, `BLENDER_MODE=off` | 4 files, 22 tests passed; Blender mocked | [log](/tmp/keyif-m7-02-worker-tests.log) |
| Mobile Jest, `--runInBand` | 44 suites, 541 tests passed, 1 existing real-scan TODO | [log](/tmp/keyif-m7-02-jest.log) |
| Root `pnpm test` | Workspace passed (worker 22; mobile 541 + 1 TODO) | [log](/tmp/keyif-m7-02-workspace-tests.log) |
| Full mobile `test:e2e:web` | 35 tests passed (2.8m); product/3D preview assert AR absent | [log](/tmp/keyif-m7-02-mobile-e2e.log) |
| `expo export --platform all` | iOS, Android and web bundles emitted | [log](/tmp/keyif-m7-02-export.log) |
| `expo prebuild --platform ios` | Passed, including CocoaPods | [log](/tmp/keyif-m7-02-prebuild.log) |
| Capabilities pod, arm64 iOS Simulator | `BUILD SUCCEEDED`; no warnings/errors in changed Swift files | [log](/tmp/keyif-m7-02-native-build.log) |
| Expo Doctor | 20/21; same existing four Expo patch mismatches as M7-01b | [log](/tmp/keyif-m7-02-doctor.log) |
| Real local Blender dimension check | Source GLB and corrected USDZ match, maximum delta 0 m | [log](/tmp/keyif-m7-02-scale.log) |
| Final exporter metadata | `metersPerUnit = 1`, `upAxis = "Y"` | [text stage](/tmp/keyif-m7-02-yup.usda), [log](/tmp/keyif-m7-02-yup.log) |

The source/converted sample measures 1.9000 × 0.860094 × 0.899988 metres in Blender's X/Y/Z axes
(Blender is internally Z-up); the export stage is Y-up. Its first ZIP entry is uncompressed `model.usdc`.
This verifies one asset's dimensions and the script metadata, not on-phone placement/tracking accuracy.

Doctor expects expo ~57.0.27, expo-constants ~57.0.21, expo-linking ~57.0.12 and expo-router ~57.0.25;
the checkout has 57.0.26, 57.0.20, 57.0.11 and 57.0.24. Dependencies were unchanged.
Initial sandbox attempts blocked CocoaPods' Spec_Lock, Xcode's cache session file, tsx's IPC pipe, browser server
probing and Doctor DNS; approved retries succeeded. Local Blender also crashed inside the sandbox and worked
outside it. The sandboxed browser probe timed out; the successful suite reused existing Metro/API/web servers.
First-pass lint and a Jest rapid-tap test harness issue were fixed; final checks pass.

The root test run preceded the final Blender-script compatibility correction; final worker Vitest/typecheck and
root lint were rerun after it. Final mobile Jest/exports include the final mobile UI changes. Full browser QA
passed; the later preview margin change only removes an empty container when AR is absent on web.

Simulator-only compilation (no app/device build):

```bash
xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-02-native-build OBJROOT=/tmp/keyif-m7-02-native-objects \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-02-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-02-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build
```

## Original dev backfill output (superseded by versioned full-GLB regeneration below)

Root `.env` now has `BLENDER_MODE=local`; `.env.example` retains `off` with the Mac setup comment.
The running worker was not restarted; the orchestrator can restart it afterward to adopt the environment/code.

Initial `pnpm --filter @keyif/worker usdz:backfill` output:

```text
USDZ backfill: 27 updated, 0 failed, 0 skipped, 27 pending at start; 3618892 bytes, 15716 ms.
```

The subsequent metadata check found that Blender defaults orientation conversion off even when Y is selected.
After enabling conversion, a temporary correction runner regenerated **exactly those 27 objects**, using their
same keys and final exporter. It selected the original backfill's IDs, performed **zero DB writes**, and changed
only objects under `products/.../assets/`. Its first read-only query used an incorrect UUID cast for this table's
text IDs; that was corrected before any objects were written.

```text
USDZ orientation correction: 27 regenerated, 0 database writes; 3620141 bytes, 16472 ms.
```

Safe rerun of the missing-only backfill:

```text
USDZ backfill: 0 updated, 0 failed, 0 skipped, 0 pending at start; 0 bytes, 0 ms.
```

Full per-asset rows: [initial backfill](/tmp/keyif-m7-02-usdz-backfill.log),
[final Y-up correction](/tmp/keyif-m7-02-usdz-correction.log),
[zero-write rerun](/tmp/keyif-m7-02-usdz-backfill-rerun.log).
These actions wrote only `usdz_url` and the permitted asset objects; status and `updated_at` were not changed by
backfill/correction. No other DB migrations or backfills were performed.

## Owner device QA (not performed)

1. The orchestrator rebuilds and installs the iPhone dev client; use the **Renoda** workspace/scheme and existing
   phone/team settings from [M7-01b verification](M7-01b-verification.md). A Metro/OTA reload cannot add this Swift
   module. Keep Mac and phone on the same network and the existing servers running. Confirm the API/web URLs
   use the Mac's lowercase Bonjour host; if explicitly setting `EXPO_PUBLIC_ASSET_URL`, use the matching
   `http://<mac-host>.local:9000/<bucket>` asset URL before prebuild. Its origin is compiled into the plist.
2. On the **iPhone**, open a seeded model product (e.g. `ince-ahsap-sandalye`). Tap **View in your room** from the
   product, then repeat from its 3D preview. During the first download expect a busy indicator. Expect full-screen
   Quick Look inside Renoda; switch to its AR mode if it starts in Object mode. Allow camera access if requested.
   Place on the floor and compare dimensions with the catalog and a measured reference; pinching must not resize
   in AR. Close Quick Look and verify the same product/preview returns without Safari or a stranded busy button.
3. Start a deliberately slow, uncached download and leave the product so its AR button unmounts: expect silent cancellation and no late preview. Repeat while waiting for scene activation. If Quick Look is already visible, a cancel bridge call must leave it open.
   Open that product again to exercise the cache (also try with connectivity disabled after the first download).
   Rapidly tap the button; expect one presentation. Trigger overlapping native AR/capture calls through DevTools
   to verify BUSY in both directions. Close and retry successfully. Background/foreground during the download and
   presentation animation; verify dismissal and retry work without permanent BUSY or a stranded native controller.
   Ordinary dismissal alone is not evidence that UIKit's missing-completion fallback ran.
4. On iOS, verify a product with GLB but **no USDZ** has no AR button. Also check an unsupported/older dev client
   hides it. For download errors, use a not-yet-cached URL and disconnect; expect the translated failure toast.
   Via a controlled dev fixture/DevTools, exercise a 404, non-USDZ response, over-50-MiB response and disallowed
   HTTP origin/redirect; expect DOWNLOAD_FAILED or INVALID_FILE, dismissal/no host, and a working retry.
5. On the **Android S24**, with current Google app and Google Play Services for AR, tap AR from product and 3D
   preview. Verify the **HTTPS entry dispatches to Scene Viewer**, prefers the mobile model, starts AR and places at
   true scale; pinching must not resize in AR. Back returns to the product/preview. With no Google handler the
   approved HTTPS path can open the browser; record that separately. Specifically verify Scene Viewer loads the dev `http://<mac-host>.local:9000/...glb` URL. If Google refuses local HTTP, record that HTTPS asset hosting is required; this has not been tested on the S24. A rejected `Linking.openURL` must show the
   AR-not-available toast, and the 3D preview must remain usable. A product without GLB has no AR action.
6. Check English/Turkish labels/errors, VoiceOver/TalkBack (“View in your room in AR”), large text and 44 pt minimum
   targets. Web must show no AR button on product or preview. Record OS/build versions, URLs/handler used, measured
   dimensions, screenshots and any naturally observed failures here. Phone AR behavior remains unverified until then.

## Files added/changed

- `.env` (ignored, only local `BLENDER_MODE=local`) and `.env.example`.
- `apps/worker/package.json`.
- `apps/worker/src/convert.ts` and new `convert.test.ts`.
- `apps/worker/src/pipeline.ts` and `pipeline.test.ts`.
- New `apps/worker/src/usdz-backfill.ts` and `usdz-backfill.test.ts`.
- `apps/mobile/.env.example` and `app.config.ts`.
- `apps/mobile/modules/capabilities/ios/CapabilitiesModule.swift` and `KeyifCapabilities.podspec`.
- New `apps/mobile/modules/capabilities/ios/ARQuickLookPresentation.swift`.
- New `apps/mobile/src/product/ARButton.tsx`, `ar.ts`, `ar.web.ts` and `arCommon.ts`.
- `apps/mobile/src/app/product/[slug].tsx` and `product/[slug]/media.tsx`.
- `apps/mobile/src/i18n/locales/en.json` and `tr.json`.
- New `apps/mobile/src/__tests__/ar.test.tsx`.
- `apps/mobile/e2e/web/product3d.spec.ts`.
- `docs/tasks/mobile/M7-02-ar-preview.md` and this verification document.

No Android module, API, web app, shared package, lockfile or dependency versions changed. Worker changes are the
small backend-owner-area derivative implementation explicitly authorized by M7-02.


## Review fixes implementation and verification — 2026-10-09

All items in [M7-02-review-fixes.md](M7-02-review-fixes.md) are applied. This section and the implementation text
above describe the final behavior; the original test/backfill sections remain a historical record.

- USDZ always uses the full normalised GLB in both pipeline paths and the backfill. Mobile buffers are never passed
  to Blender. The shader image data is exported as PNG/JPEG only, converting other formats to PNG and replacing
  packed bytes before export. The pipeline tests assert the full uploaded source buffer.
- `updateAsset` supports `usdzUrl`; ADMIN_REVIEW and parametric source updates reset both mobile and USDZ URLs
  before derivatives run. A mocked DB test verifies the reset is part of the same SQL statement; no dev source
  jobs were executed to test this.
- Pipeline and backfill use the same first-12-hex SHA256 key helper. Forced backfill is scoped to explicit IDs and
  aborts before storage writes unless all requested IDs have eligible stored GLBs. Normal missing-only backfill
  remains guarded and re-runnable. Old objects were **not deleted**: the 27 unversioned USDZ objects from the
  original work now remain as orphans. Devices receive the new URL and therefore a new URL-hash cache entry.
- Missing presenter/scene/foreground failures and native teardown use INTERRUPTED. Its exact translations are
  “Couldn't open AR. Try again.” and “AR açılamadı, tekrar dene.” BUSY means a second operation only.
- `cancelARQuickLook()` stops only downloading/waiting operations. Once the native host begins presenting, cancel
  is a no-op. The requesting AR button calls it on unmount only while active and suppresses CANCELLED toasts.
  Tests cover pending cancellation, idle/settled unmount, older clients and Android/web no-ops.
- The app config adds no HTTP origin when the web URL is HTTPS and the asset URL is absent. Four config tests
  cover HTTPS, missing URLs, dev HTTP and an explicit asset URL.

### Accepted limitations from review items 7–10

Derivatives still run inside the asset job. If the worker dies while Blender runs, BullMQ retries the whole job,
and status returns to CONVERTING. This is accepted; a separate derivative job is a follow-up for the backend owner.
Any HTTPS host is accepted for Quick Look downloads because the URL comes from our API; redirects are re-checked.
`Caches/ar` has no total-size limit; the OS purges caches. These policies are unchanged and accepted.
Android's HTTPS `canOpenURL` succeeds on any device with a browser, including devices without ARCore; showing the
button there is accepted by the amendment. S24 QA must establish whether Scene Viewer loads the dev Bonjour HTTP
GLB. If it requires HTTPS, record that hosting requirement; no S24 validation has been claimed.

### Review-pass test output

| Check | Result | Output |
| --- | --- | --- |
| Worker Vitest, `BLENDER_MODE=off` | 26 passed; 2 opt-in Blender cases skipped | [log](/tmp/keyif-m7-02-review-worker-tests.log) |
| Opt-in real local Blender integration | 2 passed: PNG/WebP-textured sofa seed, first entry `.usdc`, PNG/JPEG archive only, Y-up, metre units and matching world bounds | [log](/tmp/keyif-m7-02-review-blender-it.log) |
| Worker typecheck / ESLint | Passed | [types](/tmp/keyif-m7-02-review-worker-types.log), [lint](/tmp/keyif-m7-02-review-worker-lint.log) |
| Root ESLint | Passed | [log](/tmp/keyif-m7-02-review-lint.log) |
| Mobile typecheck / ESLint | Passed | [types](/tmp/keyif-m7-02-review-mobile-types.log), [lint](/tmp/keyif-m7-02-review-mobile-lint.log) |
| Full mobile Jest | 45 suites; 549 passed, 1 existing real-scan TODO | [log](/tmp/keyif-m7-02-review-jest.log) |
| Focused AR/config Jest | 19 passed; config loader lint fix rerun: 4 passed | [focused](/tmp/keyif-m7-02-review-focused-jest.log), [config](/tmp/keyif-m7-02-review-config-jest.log) |
| `test:e2e:web product3d.spec.ts` | 2 passed (5.0 s), write API requests intercepted | [log](/tmp/keyif-m7-02-review-mobile-e2e.log) |
| iOS prebuild / CocoaPods | Passed | [log](/tmp/keyif-m7-02-review-prebuild.log) |
| Capabilities pod, arm64 iOS Simulator | BUILD SUCCEEDED; no diagnostics in changed Swift files | [log](/tmp/keyif-m7-02-review-native-build.log) |
| `unzip -l` on regenerated textured dev asset | `model.usdc` plus three PNG textures; no `.webp` | [log](/tmp/keyif-m7-02-review-unzip.log) |

The opt-in integration uses the actual repository sofa seed geometry with a deterministic checker texture and UVs,
because the checked-in seed GLBs are untextured. It tests both a PNG texture and an otherwise identical WebP texture
requiring conversion. No meshopt-mobile integration case was added: pipeline/backfill tests already assert that
only full GLBs are selected. Neither these tests nor their fixtures write dev DB/storage.

```bash
KEYIF_BLENDER_IT=1 BLENDER_MODE=local pnpm --filter @keyif/worker exec vitest run src/usdz.integration.test.ts
```

The full browser suite creates accounts/designs/messages and changes dev records; it was not rerun under this
review's tighter write restriction. The required script was run on the product-preview subset, with API mutation
requests fulfilled locally before reaching the dev server. The existing servers were reused. CocoaPods and Xcode
initially hit the same sandbox cache restrictions; approved retries passed. The first integration fixture lacked
UVs; adding UVs made texture-export assertions meaningful and both cases passed. A test-loader lint issue was fixed,
and its config tests passed again. No dependencies, physical-device builds/installs, commits or server restarts.

### Regeneration through the scoped backfill code path

The exact 27 IDs were recovered from the original per-asset backfill log and supplied to
`backfillUsdz({ force: true, assetIds })`. It reads full GLBs, writes new versioned USDZ objects and updates only
those assets' `usdz_url`. A before/after audit verified exactly 27 changed URLs and unchanged status, `updated_at`,
source GLB keys and mobile URLs. No other dev DB/storage writes were performed in this review pass.

```text
USDZ backfill: 27 updated, 0 failed, 0 skipped, 27 pending at start; 19884379 bytes, 17138 ms.
Regeneration audit: exactly 27 versioned URLs changed; source/status/updated_at/mobile URLs unchanged.
```

Full output including keys/URLs: [regeneration rows](/tmp/keyif-m7-02-review-regeneration.log).
The textured audit selected asset `01a0e314-bc6d-77ec-9229-085dd1536454`, whose new key is
`products/01a0e314-b801-769d-ae40-dc4269eb0032/assets/01a0e314-bc6d-77ec-9229-085dd1536454.39c6451533ce.usdz`.
`unzip -l` shows first entry `model.usdc`, then `textures/texture_0.png`, `textures/texture_2.png` and
`textures/texture_1.png`. The USDZ is 14,169,991 bytes, below the native 50 MiB limit.

| Asset ID | SHA256 prefix | Bytes | Duration ms |
| --- | --- | ---: | ---: |
| `01a0e314-b1b5-70c8-8ca0-437f710349c7` | `eb1ff5cd8df7` | 16333 | 737 |
| `01a0e314-b1c8-7348-af7e-6f22a4a9bdc0` | `756d8c6331c0` | 12161 | 611 |
| `01a0e314-b1d1-7679-98cf-b331d373d699` | `756d8c6331c0` | 12161 | 635 |
| `01a0e314-b1db-76aa-829b-cb466ce76df9` | `9fb76c76eb6a` | 22299 | 623 |
| `01a0e314-b1e4-7581-90a7-16311905597f` | `18cc3ecd33d5` | 13192 | 645 |
| `01a0e314-b1ed-718d-9e38-ae0323cf1e40` | `f9222d307d49` | 29296 | 658 |
| `01a0e314-b1f6-723a-ad17-5a1084c63c23` | `0632ccdd72c9` | 11166 | 630 |
| `01a0e314-b1ff-749c-a763-d10dd4648e06` | `b889c697dddd` | 17105 | 604 |
| `01a0e314-b207-73da-a667-b6d43cacc0c5` | `bfb29bd7812e` | 11454 | 600 |
| `01a0e314-b212-754e-967c-8de625a12346` | `618516d11e8f` | 25551 | 602 |
| `01a0e314-b21a-76cf-9297-57f4beef46fd` | `83cb2a7aae3e` | 4949 | 621 |
| `01a0e314-b222-7630-ad2f-0739f6e92dc6` | `c6cf0983f67f` | 16333 | 612 |
| `01a0e314-b229-769e-98c2-8a36a4b98615` | `e2336c8b6bec` | 12161 | 604 |
| `01a0e314-b230-768d-bd79-b1c2191723c2` | `e2336c8b6bec` | 12161 | 572 |
| `01a0e314-b237-717a-bf10-d93efad10af7` | `a81dd75f051b` | 22299 | 579 |
| `01a0e314-b241-733c-9670-bfbca84c25fb` | `22ccd1bad083` | 11166 | 582 |
| `01a0e314-b248-702c-b486-9548dbb8312a` | `d4814a60b413` | 17105 | 574 |
| `01a0e314-b253-729f-8d73-8c2787be356b` | `a95e5c3f989a` | 25551 | 575 |
| `01a0e314-b25b-70c1-a4d9-8fa260ba66a3` | `c408646dd574` | 7256 | 572 |
| `01a0e314-b262-7688-a198-0c6cfd4d3266` | `2b8152fb31a1` | 7259 | 575 |
| `01a0e314-b26a-7288-acce-cb6d70d42a73` | `08f17c179fd2` | 8412 | 582 |
| `01a0e314-b271-74b9-b5bc-d493363e70a1` | `79dbf954a559` | 8423 | 592 |
| `01a0e314-b27c-76ee-8f4a-59816c841d4d` | `7843bef1c793` | 8414 | 573 |
| `01a0e314-b283-707a-88be-ad21d8b144aa` | `0fd0886c343f` | 7270 | 569 |
| `01a0e314-b289-72de-9fb8-2ed542bcef94` | `79dbf954a559` | 8423 | 579 |
| `01a0e314-bc6d-77ec-9229-085dd1536454` | `39c6451533ce` | 14169991 | 1231 |
| `01a0e314-c297-71ca-a739-50774bdbd30c` | `0782c2e09866` | 5366488 | 801 |


### Files changed in this review pass

- `apps/worker/src/convert.ts`, `convert.test.ts`, `pipeline.ts`, `pipeline.test.ts`, `usdz-backfill.ts`,
  `usdz-backfill.test.ts`, `db.ts`; new `db.test.ts` and `usdz.integration.test.ts`.
- `apps/mobile/app.config.ts` and `.env.example`.
- `apps/mobile/modules/capabilities/ios/ARQuickLookPresentation.swift` and `CapabilitiesModule.swift`.
- `apps/mobile/src/product/ARButton.tsx`, `ar.ts`, `arCommon.ts`, `ar.web.ts`.
- `apps/mobile/src/i18n/locales/en.json`, `tr.json`.
- `apps/mobile/src/__tests__/ar.test.tsx`; new `arConfig.test.ts`.
- `apps/mobile/e2e/web/product3d.spec.ts` (read-only API guard).
- `docs/tasks/mobile/M7-02-ar-preview.md` and this verification document.

The supplied review-fixes and M7-03a/M7-03b documents were left untouched. The initial M7-02 work remains
uncommitted. The running worker was not restarted to adopt these edits.
