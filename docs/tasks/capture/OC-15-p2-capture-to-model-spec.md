# OC-15 P2: every guided capture ends in a photo model (spec, draft)

Date 2026-12-13. Status: revision 2 (architect review applied, §14 normative), approved with changes for the test stack. All line numbers are at HEAD ca64128db, and the tree is
clean. Anything marked **(to verify)** has not been read or run yet. Drafted by a planning sub-agent from the launch plan;
orchestrated and recorded by Claude.

**Source.** Launch plan (`OC-15-launch-plan.md`) §3 P2, §7 blockers 4, 5, 8, 9 and the should-fixes, §8 owner answers 2
and 3. The goal: every in-app guided capture ends in a 3D model. The vendor shoots however suits them (walking round the
product or turning it). They review the chosen stills and tap "Yükle" (the lawyer accepted this, §8.2).

## 0. Rules that apply

- Workflow (`OC-14-wp0-spec.md` §0): verify, spec, review, implement, review, checks, local commit. No push or deploy
  without the owner. Everything below runs on the test stack first.
- Rule 22: the owner approves every new Turkish string (§9). Rule 29: an unread sentence is never shown to a vendor
  (`unreadSentences.ts:30,37`).
- CLO (c): no whole still goes to the AI. This spec makes no AI call at all.
- No server change (§11).

## 1. Facts this spec builds on

- **Start reads the product, not a body.** `POST …/photo-model` checks, in order: the declared size
  (`photo-model.service.ts:218-219`), the live set and its slots (`:222-225`), then the caller's PRODUCT_PHOTOS consent
  (`:226`).
- **Every OBJECT product already has a size.** `width/depth/height` are non-null `Float` in `schema.prisma` (Product) and
  `@Min(0.01)` at creation (`vendor-product.dto.ts:154-170`). So `PRODUCT_SIZE_REQUIRED` almost never fires. The real gap
  (blocker 4) is that the guided capture has no product at all.
- **Photo set** (`product-photo-set.controller.ts:183-215`): 3–12 photos in `photos`, a comma-separated `slots` field and
  `replace`. Multipart limits 2 MB per file, 256 bytes per field (`evidence-frames.interceptor.ts:19-29`). Progressive
  JPEG is refused (`evidence-frames.ts:132`). `replace=true` cancels the live run inside the same transaction
  (`product-photo-set.service.ts:327-363`); with an accepted model in review: 409 `PHOTO_MODEL_IN_REVIEW` (controller
  `:199-201`).
- **Accept.** `missingForAccept` (`accept-rules.ts:129-139`) needs a tick for every `uncheckedLayers` entry. The runner
  always writes `SIZE_UNCHECKED` because no scan is measured (`photo-model.runner.ts:784`), and `round-checks.ts:130` puts
  its layer in the list. So **no version can be accepted with an empty body**: every accept needs the vendor's own tick.
  After accept, the copy goes through `process-asset` to ADMIN_REVIEW (`photo-model-accept.service.ts:47-52`).
- **Stills are not upright.** They are sensor-landscape and never rotated. The AI crop turns them with
  `productCaptureUprightTurns(transform)` (`ProductCaptureAiImage.swift:5-6,70-79`). Uploading them unturned would send
  sideways photos.
- **No JS file API in the app.** `expo-file-system` is not a dependency (only transitive under `expo`) and nothing in
  `src` imports it. JS cannot read an encoded file's size or delete it.
- **AI off lands in the template chooser.** With no AI deps, or an off answer, `startRecognise` goes to the `choosing`
  chips (`guidedController.ts:1430-1434,1467`). `templateNone` at start skips the recognise call (`:417,452,1300`). The
  mode chips return `[]` once the template is decided (`:671`). The default mode is `both` (`:380`). "Bitir" works as soon
  as one still exists (`ProductDepthCapture.swift:1235,1475`).

## 2. Product binding (blocker 4)

1. **Entry.** The VendorOverview card (`VendorOverview.tsx:41-46`) is gated by the new vendor flag (§8) and
   `v.status === 'APPROVED'` (routes are `@VendorScoped approved`, `photo-model.controller.ts:272`). No panel-bridge change
   (`usePanelBridge` is a P0 merge conflict). `/vendor-scan/guided` takes an optional `productId` param, as
   `ScanScreen.tsx:58-60` does.
2. **Product step, first on the screen.** Reuse `useScanProducts` (`products.api.ts:5`), `isScannableProduct`
   (`model.ts:22`) and the ScanScreen picker layout (`ScanScreen.tsx:463-480`). No in-app product creation: "Yeni ürün"
   opens `/vendor/products/new` in the panel webview (`panel/tools.ts:9`).
3. **Size.** Prefill the form's three fields from `listedSizeCm(product)` (`model.ts:16-21`); required in the vendor build.
   If changed, `PATCH /vendor/products/:id` with `{width, depth, height}` in metres (`vendor-products.controller.ts:210`) on
   "Çekime başla", before the native start; a failed PATCH shows one line and nothing starts. **Entitlements untouched:**
   PATCH writes none; only `activate` checks quota (`:332`). A DRAFT product whose accepted model sits in ADMIN_REVIEW
   cannot be activated until review ends (409 `ASSET_IN_REVIEW`, `:322-328`). An ACTIVE product stays active.
4. **Binding store.** New `objectCapture/captureProduct.ts`, AsyncStorage key `oc15.captureProduct.v1:<API>:<ownerKey>`,
   mapping `captureId → {productId, productName, uploadedAt|null}`. Written when the native start resolves, and for a
   resume. `refresh` (`GuidedCaptureScreen.tsx:277-281`) also lists **finished, bound, not uploaded** captures as a
   "pending upload" row (open the grid / Sil), covering an app killed before upload. An unbound finished capture (pre-P2)
   gets only "Sil".
5. **Preflight**, after the product is picked and before the camera: `GET …/photo-model` (`photo-model.controller.ts:314`).
   403 `PHOTO_MODEL_NOT_OPEN` or 503 `PHOTO_MODEL_UNAVAILABLE` / `PHOTO_MODEL_CONSENT_TEXT_UNRELEASED`: the "closed" line,
   no start. `run.inReview`: the in-review line, no start. A live run (`run.canCancel`): the replace warning (web
   `slots.replaceWarnRun`), then go on.

## 3. Consent (should-fix)

1. New `currentPhotoGrant(me)` reads `objectCaptureConsent.productPhotos` (`consents.service.ts:55-56,215`) the way
   `currentObjectCaptureGrant` reads `scanFrames` (`consent.ts:36-43`); used by a
   `useObjectCaptureConsent({ purpose: 'productPhotos' })` option. Today's callers keep `scanFrames`.
2. The optimistic cache write after a grant (`consent.ts:115`) also sets `productPhotos: 'CURRENT'` when the field exists,
   as the web does (`photoConsent.ts:119`).
3. GuidedCaptureScreen renders the `declined` and `off` states (today nothing, `GuidedCaptureScreen.tsx:540-545`): one line
   plus "İzin ver" (clears the decline). `ConsentCard` reused unchanged.

The check runs before the product step and again before "Yükle". A server 400 `OBJECT_CAPTURE_CONSENT_*` on upload drops
back to the consent card.

## 4. Native (C3)

The encode moves to native: it fixes orientation, baseline, the 2 MB cap and clean-up in one host-tested place.

1. **`listProductDepthCaptureStills(ownerKey, captureId)`**, read-only, in `ProductDepthCaptureStore.swift` next to
   `listFiles` (`:804-827`), with the same guards: `captureFolder` (owner hash plus id check), BUSY while active, NOT_FOUND
   without `manifest.json`, only files named by the manifest's frames (`image.file`), regular file,
   `isCapturePathContained`. Row: `{index, name, uri, role, target, face?, sharpness, auto, width, height, turns}`,
   `turns = productCaptureUprightTurns(frame.transform)`. New name check `isProductDepthStillFile` (`^\d{3}\.jpg\z`).
2. **`prepareProductDepthUploadStills(ownerKey, captureId, indices)`**, same guards; ≤ 12 unique manifest indices. Writes
   `<capture>/upload/NNN.jpg`: decode, turn upright, fit inside 2048 px (never enlarge), CIContext JPEG at qualities
   `[0.9, 0.84, 0.78, 0.72, 0.64, 0.56, 0.48, 0.4]`; if none fits under `2 MiB − 48 KiB`, scale 0.85 and retry (as
   `photoEncode.ts:11-15`). No metadata. Clears `upload/` first. Returns `{index, uri, bytes, width, height}`. Refactor
   `productCaptureAiImage` (`ProductCaptureAiImage.swift:93-130`) into a shared crop-free upright/scale/encode helper.
3. **`clearProductDepthUploadStills(ownerKey, captureId)`**. `delete` (`:829`) already removes `upload/` with the folder.
   Retention, `listFiles` and `readManifest` ignore `upload/` **(to verify: `:640-670`, `:960-975`)**.
4. **Bridge** in `CapabilitiesModule.swift` next to `:223`. JS wrappers in `depthCapture.ts` outside the `FUNCTIONS` gate,
   like `productCaptureFileSource` (`:459-469`); refuse non-`file://` and recording URIs (`isRecordingUri`).
5. **Update the "only these files leave the phone" comment** (`ProductDepthCaptureStore.swift:804-806`): depth/conf (to
   the test-stack skeleton route) and the upright upload copies of the stills the vendor chose and sent with "Yükle"
   (photo-set route); never the original stills, masks, draft or world map.
6. **Host tests** (`tests/ProductCaptureMathTests.swift`, beside `:515-560`): listing guards (busy, draft, `../` id, other
   owner, symlinked jpg, jpg not in the manifest); `turns` for portrait/landscape; a synthetic 4032×3024 still encodes to
   ≤ 2048 px, ≤ 2 MiB, SOF0 (baseline), no EXIF APP1; turns=1 swaps width/height; `clear` removes `upload/`.

## 5. Review grid (blocker 5)

New `objectCapture/photoSlots.ts` (pure) and `PhotoReviewSection.tsx`.

1. **Preselection.** View stills with sharpness ≥ the counting floor **(to verify: `stillCounts`)**. Face from
   `manifestWithLabels(manifest, labelsFor(captureId))` (`GuidedCaptureScreen.tsx:266-267`). Sharpest per known face
   (front, left, right, back, top), then `target === 'three_quarter'` (`coverage.ts:411-413`), then the sharpest rest, ≤ 12.
2. **Slot hint (hint only):** face front → FRONT; target three_quarter → DIAGONAL_LEFT (**to verify** side); first of
   left/right → SIDE; back → BACK; top, second side, close-ups → CLOSEUP; unknown/none (usual on live) → no slot.
3. **Grid.** Thumbnails rotated by `turns`. Slot chips per tile from `captureAdvice.slot.*` (approved,
   `captureAdviceTexts.tr.json:46-53`) plus "Kullanma". Missing line from `missingPhotoSlots` (`captureAdvice.ts:152-154`).
   "Yükle" enabled with 3–12 photos and no missing group.
4. **Not enough stills.** "Bir fotoğraf daha çek" reuses the append (`productCaptureAppendSource` plus resume,
   `GuidedCaptureScreen.tsx:466-491`) and returns to the grid.
5. **Nothing leaves the phone before "Yükle".** One line under the button says what is sent (R8).

## 6. Upload, start, poll, result

New `objectCapture/photoModel.api.ts`.

1. **Upload.** `prepareProductDepthUploadStills`, then one multipart POST `…/photo-set` via `xhrPost` (`xhrPost.ts:89`):
   `slots`, `replace=true`, then `photos`. Timeout 180 s. 401: refresh and retry once (`evidenceUpload.ts:69-77`). On
   timeout, `GET …/photo-set` before resending (409 `PHOTO_DUPLICATE`). Finally `clearProductDepthUploadStills`.
2. **Start.** `POST …/photo-model` (typed client, `schema.d.ts:5468`). `PHOTO_MODEL_PREVIOUS_RUN_ENDING`: show
   `details.retryAt`, one "Tekrar dene". `DAY_LIMIT`, `PRODUCT_LIMIT`, `PHOTO_SLOTS_MISSING`, `IN_REVIEW`: one line each.
   Then mark the binding `uploadedAt`.
3. **Poll.** Every 2.5 s (web `photoModel.api.ts:549`) while `WORKING`/`WAITING_BUDGET`, only while focused, ≤ 15 min,
   then the keep-going line and "Yenile". Line = step (`vendor-projection.ts:32`) or end state with reason (`:20,45-52`).
4. **Preview.** Newest READY version's `front` render in expo-image with an `Authorization` header (API origin +
   `render.path`, `vendor-projection.ts:398,410`). `GlbPreview` optional behind "Modeli döndür" (cap 50k triangles,
   `glbMesh.ts:24-25`; `TOO_LARGE` falls back to the render).
5. **Accept: always a hand-off** (because of `SIZE_UNCHECKED`). READY/WAITING_ANSWER: "Modeli incele ve kabul et" opens
   `router.push({pathname: '/vendor-panel', params: {path: '/vendor/products/<id>/photo-model'}})` (web route
   `router.tsx:346`). On return, refetch; the vendor sees `run.inReview`, later `MODEL_APPROVED` / `MODEL_TURNED_DOWN_*`.
   An admin must review on 23–25 Dec.

## 7. Templated captures and the skeleton call

- Test build (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`): today's template, sheet and skeleton path stays, but `measure` runs
  **after** the review grid is shown and never blocks it. A 404 from the skeleton shows no card.
- Vendor build: no skeleton request (live answers 404, `product-capture.controller.ts:71`), no `ConfirmSheet`, no
  `SkeletonResultCard`, no failed card.

## 8. Gates (blocker 8)

1. New flag `EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE=1` → `productPhotoCaptureEnabled()` in `depthCapture.ts`;
   `guidedCaptureBuild()` returns `'test'` (old flag on), `'vendor'` (only new), else `null`.
2. Call sites: screen `GuidedCaptureScreen.tsx:275` and entry `VendorOverview.tsx:42` → `guidedCaptureBuild() !== null`
   (+ APPROVED); `SkeletonResultCard.tsx:44` stays on the old flag; recorder (`recording.ts:46,73,96`,
   `guidedCapture.ts:149`) and diagnostics (`guidedCapture.ts:145,170`) **old flag only**.
3. Vendor build start: `templateNone: true` (controller calls `setNoTemplate` on first signals, **to verify**);
   `captureMode: 'both'` so `modeChosen` is true (`guidedController.ts:432-433`): no chips, no "Çevirdim"; no `recognise`,
   `guideAi`, `aiImage` deps.
4. New `PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED = false` in `unreadSentences.ts`; the vendor entry shows only when true.
   The owner reads the §9 table and the guided keys reachable in the vendor build (`native.*`, `prompts.*`, `steps.*`,
   `why.*`, `sides.*`, `progress.*`, `result.finished|paused|cancelled|pausedStorage`, `errors.*`, `retry`, `drafts`,
   `resume`, `delete`); C1 adds a jest test that generates that list.

## 9. Strings (rule 22)

Reused verbatim (approved): `captureAdvice.slot.*`, `objectCapture.flow.noProducts`. Copied from the web
`vendorPhotoModel.*` (owner confirms copies count as approved): `run.step.*`, `run.READY|FAILED|CANCELLED|EXPIRED|
WAITING_ANSWER|WAITING_BUDGET`, `run.inReview`, `run.reason.*`, `slots.replaceWarnRun`, `slots.reason.missing`,
`slots.preparing`, `slots.uploadingUnknown`, `slots.uploaded`, `closed`.

| Key | tr | en |
|---|---|---|
| R1 `guided.vendorTitle` | Ürünü çek, 3B modelini oluştur | Shoot your product, get its 3D model |
| R2 `guided.vendorEntryHint` | Ürününü telefonla çek; fotoğraflardan 3B modelini hazırlayalım. | Shoot your product with the phone; we build its 3D model from the photos. |
| R3 `guided.pickProduct` | Hangi ürünü çekiyorsun? | Which product are you shooting? |
| R4 `guided.sizeFromProduct` | Ölçüler üründen geldi. Yanlışsa düzelt; ürünün ölçüleri de güncellenir. | The size comes from your product. If it is wrong, fix it; the product's size is updated too. |
| R5 `guided.vendorFormNote` | Ürünün etrafında dolaşabilir ya da ürünü çevirebilirsin. Bitirince yüklenecek fotoğrafları sen seçersin. | You can walk around the product or turn it. When you finish, you choose the photos to upload. |
| R6 `review.title` | Yüklenecek fotoğrafları seç | Choose the photos to upload |
| R7 `review.intro` | En çok 12 fotoğraf seç ve her birinin görünümünü işaretle. Ön, bir çapraz ve yan gerekli. | Choose up to 12 photos and mark each one's view. A front, a diagonal and a side are required. |
| R8 `review.sendNote` | “Yükle”ye dokunduğunda seçtiğin fotoğraflar 3B model için gönderilir. | When you tap “Upload”, the photos you chose are sent to build the 3D model. |
| R9 `review.unused` | Kullanma | Don't use |
| R10 `review.more` | Bir fotoğraf daha çek | Take one more photo |
| R11 `review.upload` | Yükle | Upload |
| R12 `result.open` | Modeli incele ve kabul et | Review and accept the model |
| R13 `result.keepGoing` | Uygulamayı kapatabilirsin; hazırlık devam eder. | You can close the app; the work goes on. |
| R14 `result.refresh` | Yenile | Refresh |
| R15 `pendingRow` | {{product}}: çekim bitti, fotoğraflar yüklenmedi | {{product}}: capture finished, photos not uploaded |
| R16 `errors.upload` | Fotoğraflar yüklenemedi ({{code}}). Tekrar dene. | The photos could not be uploaded ({{code}}). Try again. |
| R17 `errors.retryAt` | Önceki çalışma bitiyor; {{time}} sonra yeniden dene. | The previous run is ending; try again after {{time}}. |
| R18 `errors.dayLimit` | Bugünlük model hakkı doldu; yarın yeniden dene. | Today's model runs are used up; try again tomorrow. |
| R19 `consent.needed` | Fotoğraflar için izin vermeden 3B model hazırlanamaz. | Without consent for the photos no 3D model can be built. |
| R20 `errors.sizeSave` | Ölçüler üründe kaydedilemedi. Tekrar dene. | The size could not be saved on the product. Try again. |

## 10. Tests and commits

| Commit | Content | Tests |
|---|---|---|
| C1 | flag split, gates, sentence constant | jest: build matrix, recorder never on in vendor, reachable-keys list |
| C2 | consent `productPhotos` | jest: CURRENT/OUTDATED/NONE, optimistic write, declined/off render |
| C3 | native list/prepare/clear, bridge, JS wrappers | host tests (§4.6); jest for wrapper filtering |
| C4 | product step, size PATCH, binding store, pending row, preflight | jest |
| C5 | `photoSlots.ts`, review section | jest: preselection, no-face hints, required groups, 12 cap |
| C6 | `photoModel.api.ts` | jest with fake XHR: 401 refresh, timeout → GET set, 409 codes, poll stop states |
| C7 | result section, hand-off, skeleton non-blocking, strings | jest screen tests |
| C8 | spec status, device script | — |

**Device script** (owner, test stack; build with `EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE=1`, old flag off; account in
`PHOTO_MODEL_VENDOR_IDS`, v2 consent grantable):

1. Sofa, no mask expected: walk round, shoot manually, Bitir; upright grid; mark FRONT, a diagonal, SIDE; Yükle; steps,
   READY with a render; accept on the web page with the size tick; "in review".
2. Table: as 1, change one size first; the product page shows the new size.
3. Chair, turned between stills, no chips; slot picks work; a second capture warns and replaces the run; a third run the
   same day shows R18.

Every capture: no recordings/diagnostics folder, `upload/` gone after upload, app kill + reopen shows the pending row.

## 11. Server changes

None. Size always present (§1); RN multipart is what `xhrPost` already sends; slots and day limits enforced server-side;
`fieldSize` 256 fits 12 slot names (~180 bytes). Test-stack env only: `PHOTO_MODEL_ENABLED`, `PHOTO_MODEL_VENDOR_IDS`,
the evidence and review buckets.

## 12. Open questions for the owner

a. Template choice in the vendor build: skipped (`templateNone` from the start; no AI on live). Right?
b. Phone copies after a successful start: delete the capture in the vendor build (recommended), or keep 7 days?
c. Form of address: mobile uses "sen", the copied web sentences "siz". Which for the vendor flow?
d. Accept on the web page inside the app (every model needs the vendor's size tick). OK for the launch?
e. Reading: the R-table and the generated guided list by 18 Dec.

## 13. Risks

- Rotation sign and the opening's diagonal side unverified until the device run (host tests pin the maths).
- Reading load: ~100+ reachable guided sentences unread; if not read in time, no vendor entry (rule 29).
- Admin review on 23–25 Dec is a person dependency.
- Model quality from manual, unmasked phone stills is unknown (owner goal: "bir şekilde ürün çıkması").
- ~24 MB upload on mobile networks: 180 s timeout and GET-before-resend, no resumable upload.
- P0 merge conflicts (`_layout.tsx`, panel files) avoided by design; re-check routes after the merge.

## 14. Architect review of revision 1 (2026-12-13): approve with changes (test stack); revision 2 below is normative

Where this section and §1–§13 differ, this section wins.

**B1 (fixed): every uploaded photo has a slot.** The server needs one known slot per file (`evidence-purpose.ts:34-38`,
`product-photo-set.service.ts:248-256` → 400 `PHOTO_SLOTS_INVALID`). A tile with no hint starts as "Kullanma" (not
selected); a selected tile always has a slot; "Yükle" is enabled only when 3–12 tiles are selected, each has a slot, and
no required group is missing. Repeats (FRONT twice) are allowed (`evidence-purpose.ts:46-50`). C5 tests this.

**B2 (fixed): two marks, and the pending row checks the server first.** The binding stores `setUploadedAt` (at the
photo-set 201) and `startedAt` (at the start). The pending row first calls `GET …/photo-model` and `GET …/photo-set`, then
starts or polls; it uploads again only when there is neither a set nor a run (a `replace=true` cancels a live run and
still counts toward the 3 runs per product per day).

**Should-fix applied:**
1. §6.1: drop "GET before resend" (a create checks duplicates only inside its own request; a resend with `replace=true`
   before the start is safe under the product lock). Encode target ~1–1.2 MB per photo starting at q0.85 (the server
   re-encodes to 2048 px q85 anyway, `evidence-frames.ts:140-150`). iOS suspends a background upload after ~30 s: the
   upload runs in the foreground with a visible progress line.
2. The binding survives a mid-capture kill: `productId` goes into the native start options and the header (as
   `templateNone`, `ProductDepthCaptureStore.swift:256`) and comes back from `list()`.
3. §8.3: no `setNoTemplate` call is needed (`start.templateNone` is read by the constructor, `guidedController.ts:417`);
   mode chips are `[]` once the template is decided (`:680`); `turnAsk` works only in `'turn'` (`:689-690`), so `'both'`
   never shows "Çevirdim"; turning stays allowed (shutter independent of turns). In `'both'` the native turn tracker still
   runs and its face labels may be wrong on a turned product: that only affects slot hints.
4. §3.2: optimistic `productPhotos: 'CURRENT'` only when `textVersion >= 2` (`photoConsent.ts:114-118`).
5. §2.5: `GET …/photo-model` returns only 503 UNAVAILABLE / 403 NOT_OPEN; read text release from
   `me.objectCaptureConsent.grantable`. At the start, one generic line for `PHOTO_MODEL_PAUSED`, gate 503, `RUN_EXISTS`,
   `PHOTO_SET_BUSY`, `PHOTO_SET_CONSENT_OUTDATED`.
6. Privacy: the upload accepts only URIs matching `/<captureId>/upload/\d{3}\.jpg$` returned by `prepare` (jest test).
   `prepare` takes `Self.lock`, answers BUSY while active, creates `upload/` with the capture folder's protection;
   `prepareAppend` clears `upload/`.
7. `upload/` checked harmless for list/listFiles/discardAppend/prune/delete (`:742-760`, `:807-827`, `:659`, `:829-870`).
8. Thumbnails: expo-image with a fixed small size (never RN `Image`), or native thumbnails.
9. Host tests: ImageIO writes baseline unless asked (server reads sharp `isProgressive`, `evidence-frames.ts:132`); write
   through `CGImageDestination` with explicit properties and test "no GPS/maker data". `run-host-tests.sh` needs `xcrun`:
   C3 host tests run on the owner's Mac.
10. Diagonal hint: use the sign of the still's azimuth when known (+90 = viewer's right, `coverage.ts:12-13`), else
    DIAGONAL_LEFT (the opening asks −45, `coverage.ts:412`).
11. Render URL: `render.path` already starts with `/api/v1`; build from `API_URL` minus `/api/v1` (`client.ts:11`);
    expo-image `cachePolicy: 'memory'`.
12. Device script step 3: the 4th run that day shows R18 (cap 3/product/day; a replaced run counts).
13. Vendor-build signal: a content-free outcome log is out of scope; rely on the server logs (owner may revisit).

**Nits:** line `:671` → `:680`; §12c (sen/siz) must be answered before the R-table is read; the entry needs a LiDAR
iPhone (`isProductDepthCaptureSupported`).

**Outside this spec, each can stop 25 Dec:** P0 merge; consent text released in `@keyif/legal` before TestFlight; the
owner's reading by 18 Dec; a new native binary for C3 (host tests on the Mac); TestFlight lead time; an admin on 23–25 Dec.

## 15. Owner answers (2026-12-13)

- a. Template question in the vendor build: **not asked** (templateNone from the start).
- b. Phone copies after a start: **kept 7 days** (today's retention), not deleted.
- c. Form of address: **"sen"**. Web strings copied into mobile are rewritten to "sen" (and read by the owner).
- d. Accept: **in the panel page inside the app** (hand-off as §6.5).
- e. Reading: the owner reads the new and the reachable guided sentences **by 16 Dec** (one artifact page).
- Admin review on 23–25 Dec: **the owner**.
- Vendors at launch: **all approved vendors**. Today `PHOTO_MODEL_VENDOR_IDS` empty = nobody and only UUIDs are accepted
  (`env.schema.ts:28-35,276`), so this needs a small server change (an "all approved vendors" value, e.g. `*`), its own
  part with tests, plus a monthly cap decision (`AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD`) before the launch.
- Apple Developer Program: **no account yet; the owner opens it** (TestFlight external review lead time is the risk).
