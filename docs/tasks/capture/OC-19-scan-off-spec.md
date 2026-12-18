# OC-19 — iPhone scan off for the live launch (flagged, code kept)

Owner decision 2026-12-14: for the live launch a vendor gets a 3D model only through (1) the photo model (Fast / Detailed),
(2) uploading a ready model file, plus version reuse ("Kullanıma al"), "Model talebi" (ask the team) and surface products.
The iPhone Object Capture scan is hidden behind flags; its code stays and can be turned back on. Nothing is deleted.

Out of scope (unchanged): the guided photo capture ("Ürünü çek, 3B modelini oluştur", `/vendor-scan/guided`,
`GuidedCaptureScreen`) and the photo-model routes; the admin review queue; reads of earlier scans on the web model page.

## 1. Flags

| Layer | Flag | Default | Live (production) | Test stack |
|---|---|---|---|---|
| API | `OBJECT_CAPTURE_SCAN_ENABLED` (env schema bool) | `false` | `false` | may be `true` |
| Web (build time) | `VITE_OBJECT_CAPTURE_SCAN` (`1` = on) | empty = off | empty | may be `1` |
| Mobile (build time) | `EXPO_PUBLIC_OBJECT_CAPTURE_SCAN` (`1` = on) | unset = off | unset | may be `1` |

Only the exact value `1` (API: `true`/`1`) turns a flag on. The three are independent; to turn the scan back on, set all
three (API first, then the web build and the app build). Wiring: `infra/docker/web.Dockerfile` ARG,
`infra/docker-compose.tunnel.yml` build arg, `infra/.env.production.example`, `.env.example`, `apps/mobile/.env.example`.

**Note for the test stack:** with this change merged and no env set, the scan disappears there too. Set
`OBJECT_CAPTURE_SCAN_ENABLED=true`, `VITE_OBJECT_CAPTURE_SCAN=1` and `EXPO_PUBLIC_OBJECT_CAPTURE_SCAN=1` to keep it.

## 2. Entry points and routes

| # | Where | What happens with the flag off |
|---|---|---|
| V4 | `apps/mobile/src/vendor/VendorOverview.tsx` card "Ürününü 3D tara" (on main and in the live build) | hidden (`canScanVendorProduct` is false) |
| V5 | `apps/mobile/src/panel/VendorPanelRoute.tsx` app-bar "3D tara" and the panel's `scan` bridge message | hidden; the bridge callback is not passed, so a `scan` message from the web page does nothing |
| — | `/vendor-scan` (`ScanScreen`, deep link or any push) | immediate `<Redirect href="/(vendor)/vendor" />` before the vendor status loads |
| — | `/vendor-scan/status` (`StatusScreen`, only reached from the scan; holds the "reshoot" button) | same redirect |
| V6 | `apps/web/src/pages/vendor/VendorModelPage.tsx` "Telefonla 3B tara" (embedded only) | hidden (`objectCaptureScanShown()`) |
| V6 | same page, held scan box "Yeniden çekin" (embedded only) | hidden; the hold title and body still show |

The mobile gate is one function: `objectCaptureScanEnabled()` inside `canScanVendorProduct`
(`apps/mobile/src/objectCapture/model.ts`), read inline so Expo inlines it (never `__DEV__`). `/vendor-scan/guided` keeps its
own flags (`EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE` / `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE`). The app-root evidence housekeeping
(`useEvidenceHousekeeping`: retention, local purge, sending queued frames) keeps running; a build with the scan off queues
nothing new. Caveat for test devices only: frames a scan build queued earlier and sends while the **API** flag is off get
403 with a code, which `evidenceOutcome` treats as final, so those local frames are given up (the uploaded models stay).
Keep the API flag on in the test stack, or let queued frames drain before turning it off.

## 3. API

With `OBJECT_CAPTURE_SCAN_ENABLED=false` these answer `403 { code: 'OBJECT_CAPTURE_SCAN_OFF' }`:

- `POST vendor/products/:id/assets/upload` **only when it is a phone scan** (`isPhoneScanUpload`,
  `apps/api/src/assets/object-capture-scan.ts`), checked after the file arrives and before anything is stored, versioned or
  queued:
  - a `captureFacts` field is present (only the phone scan sends it; the web form sends the file alone), or
  - the live app's scan: file part `model.usdz` with type `model/vnd.usdz+zip`, **and** no `Origin` header, **and** a
    User-Agent that does not start with `Mozilla/` (every browser, the app's WebView included, sends `Mozilla/…`; the app's
    native networking sends `<app>/<build> CFNetwork/… Darwin/…`).
  A ready model file from the web panel (any name, any format, USDZ included) is never refused.
- `POST vendor/products/:id/capture-evidence` (scan frames), `POST …/capture-precheck`, `POST …/capture-leave-check`:
  a method guard (`ObjectCaptureScanGuard`) that runs after authentication and before the multipart interceptors.

Left open: the GETs (asset list/status, stored pre-check), `DELETE vendor/capture-evidence/:id` (withdrawal), consents,
size re-check, make-current ("Kullanıma al"), parametric, photo model, all admin routes. No OpenAPI change.

## 4. The live app (old build, still shows V4)

What it calls (checked on `origin/main`, `apps/mobile/src/objectCapture/upload.ts`): only
`POST /vendor/products/:id/assets/upload`, multipart with one part `file` = `model.usdz` / `model/vnd.usdz+zip`, a Bearer
token, no `captureFacts`, no custom header. It has no pre-check, evidence or leave-check calls. Its V4 card depends only on
device support and `vendor/me.status === 'APPROVED'`; no server value it reads can hide the card without breaking other
features, so the card stays visible in that build until a new build ships.

Chosen handling (least risk): the API refuses that request by the signature above. `origin/main` sets no User-Agent
anywhere in `apps/mobile` (checked with `git grep`), so the native default applies; the rule was **not** exercised with a real
device request. It fails open: if the old build's User-Agent did start with `Mozilla/`, its scans would keep arriving as
ordinary Tier 3 uploads (admin review as today), and nothing else breaks. Consequences:

- The refusal comes **after** the vendor has finished the scan on the phone. The app shows its existing sentence for any
  403: `objectCapture.flow.uploadErrors.forbidden` — "Satıcı hesabın şu anda yükleme yapamıyor. Genel Bakış’tan durumunu
  kontrol et." The captured model stays saved on the phone (no data loss); nothing is stored on the server.
- The code `OBJECT_CAPTURE_SCAN_OFF` is not `ACCOUNT_SUSPENDED` (no sign-out) and not in the app's vendor-status set
  (`VENDOR_NOT_APPROVED` / `VENDOR_READ_ONLY` / `VENDOR_UNAVAILABLE`), so it does not reload the vendor's status.
- Other statuses were rejected: 413 says "over 60 MB", 400 `ASSET_FORMAT` says "try another scan", anything else says
  "try again" — each invites a retry or is false.
- Alternative for the owner: leave the API flag on in production until the new build is out. Then old-build scans keep
  reaching admin review as ordinary Tier 3 uploads (the same path as a ready USDZ file), and the web/new app stay hidden.

## 5. Sentences

No new vendor-facing sentence. Reused: the live app's `objectCapture.flow.uploadErrors.forbidden` (above). The API body's
`message` ("Phone scanning is turned off. Upload a ready model file or make the model from photos in the vendor panel.")
is a developer message that neither app displays (web never hits the rule; the apps map the status to their own text).
**Owner to confirm** that the reused "forbidden" sentence is acceptable for live-app vendors until the new build ships.

## 6. Data

No deletion, migration or purge: earlier scans, their evidence and pre-checks stay and follow their usual retention; the
admin review queue and earlier scans' admin pages are unchanged.

## 7. Tests

- API: `object-capture-scan.spec.ts` (rule, guard metadata on the three routes and not on the GET, upload refused before
  storage for the live and the newer scan, browser uploads kept open, on = unchanged); 403 before the body in
  `evidence-frames.interceptor.spec.ts`, `capture-precheck.controller.spec.ts`, `capture-leave-check.controller.spec.ts`;
  env default in `env.schema.spec.ts`; e2e files that use the scan routes set the flag on.
- Web: `objectCaptureScan.test.ts`; `VendorModelPage.scan.test.tsx` (no button inside the app with the flag unset, `''`,
  `0`, `true`); `VendorModelPage.capture.test.tsx` (held box "Yeniden çekin" only with the flag).
- Mobile: `objectCaptureFlow.test.ts` (gate), `vendorOverview.test.tsx` (V4 hidden, guided entry stays), `vendorPanelScan.test.tsx` (V5 and
  the bridge), `objectCaptureScreens.test.tsx` (both routes redirect); existing scan tests set the flag on.
