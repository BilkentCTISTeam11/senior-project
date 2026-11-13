# OC-06 — Mobile capture: evidence frames, fixed-product mode, consent

Status: spec rev 1 (2026-11-13), architect review pending. Depends on OC-05 (evidence endpoints, built). Shares its
consent part with OC-08 (part 4 there). Device work needs the owner's iPhone.

## Goal

A vendor's scan arrives with what the server needs to check and repair it: 8 to 12 small reference frames. A product
that cannot be walked around or flipped (a wardrobe against a wall, a bed base) can be finished after a partial
orbit and says so. The vendor agrees to the frames being kept, and can take that back.

## What the code gives us today (verified 2026-11-13)

Paths under `apps/mobile/`; native files in `modules/capabilities/ios/`.

- **Flow:** `VendorOverview` card → `/vendor-scan` (`src/objectCapture/ScanScreen.tsx`: picker → tips → capturing →
  reconstructing → review → uploading) → `/vendor-scan/status`. Capture is `ObjectCaptureSession`
  (`ObjectCaptureModel.swift`), reconstruction is `PhotogrammetrySession` on the phone (`ObjectReconstruction.swift`,
  detail `.reduced`). Files live in `Application Support/object-capture/<uuid>/{Images,Snapshots,Models,meta.json}`.
- **Finish gate:** `finishEnabled = phase == "capturing" && passComplete && !isPaused` with
  `passComplete = capture.userCompletedScanPass` (`ObjectCaptureModel.swift` L141 to L150; `finish()` refuses at L182).
  New pass and flip hang on the same flag. No area-mode or other iOS 18 capture API is used; the target is iOS 17.
  Whether Apple's `finish()` succeeds before a completed pass is not known from code or docs.
- **Frames:** the session writes them to `Images/`; no code reads, selects or shrinks them; `removeRawImages` deletes
  them right after a successful reconstruction (`ObjectReconstruction.swift` L99), which is before the model upload
  and so before an `assetId` exists. No JPEG encoder or image resizer in the module or in JS.
- **Upload:** `upload.ts` posts `model.usdz` with a raw `XMLHttpRequest` (multipart field `file`, 300 s timeout, one
  refresh on 401, recovery of an uncertain upload by size and time). No background upload.
- **Server (OC-05):** `POST /api/v1/vendor/products/:productId/capture-evidence`, multipart: `assetId` (the root scan),
  `consentVersion`, 1 to 12 files in `frames`, each a baseline JPEG of at most 2 MB and 25 megapixels; the server
  resizes to 1280 px. `DELETE /api/v1/vendor/capture-evidence/:id`. `GET /users/me` gives
  `objectCaptureConsent { required, latest }`. The upload writes the consent row itself. There is no withdraw route.
- **Consent on mobile:** the room-scan consent is an i18n text with a version constant, a checkbox in the flow and a
  withdraw button in Settings. M9's legal-text mechanism (`packages/legal`, sha256) is in the API; its mobile part is
  not merged and mobile does not depend on `@keyif/legal`.
- **Device tests:** D1 and D2 passed; D3 failed (Detect stayed disabled in low light), its fix was never retested on
  a device; D4 to D8 (reconstruction, preview, upload, approval, AR) were never run (`M7-qa-status.md`).
- **Tests:** 61 Jest tests around the flow; Swift has a standalone assert file for the pure helpers only.
- Android and iPhones without Object Capture get no card; there is no photo-route fallback yet (OC-10).

## Parts

### 06a. Device baseline (before any change)

D3 to D8 on the owner's iPhone with the code as it is, in daylight and in evening light, on one small object and one
piece of furniture. Recorded in `OC-06-device-log.md`: what ran, what failed, timings, the image count and the folder
size. Two probes in the same session, each a few lines of throwaway native code behind a debug flag:

1. call `finish()` while `userCompletedScanPass` is false and record what the session does;
2. end the session early, keep `Images/`, and run `PhotogrammetrySession` on them.

The second matters more: reconstruction only needs the images folder, so a partial orbit can be reconstructed whatever
the session's own gate does. Part 06d is designed on that and adjusted by what the probes show.

### 06b. Consent (with OC-08 part 4)

- A consent step in the scan flow, shown before the first scan and again when the server's required version is above
  the vendor's: the text from the legal documents (`object_capture`, Turkish and English), a checkbox, "continue
  without" as an equal choice. The vendor's choice is remembered per account.
- Granting calls the new vendor grant route with the text's version, sha256 and locale. Declining is not an error: the
  scan works, no frames leave the phone, no AI check is made.
- Settings gains "scan photos" with the state and a withdraw button; withdrawing calls the new route (the server
  expires the vendor's frame sets) and removes any frames still on the phone.
- Mobile reads the text through a small export of `@keyif/legal` (so the sha256 the app sends is the sha256 of what it
  showed), not through a copy in the i18n files.

### 06c. Evidence frames

**Selection (native, `ObjectCaptureEvidence.swift`):** after a successful reconstruction and before the raw images
are removed, when the vendor has consented:

1. list `Images/` in capture order;
2. cut the list into N equal runs (N = 10; all images when there are fewer than 10);
3. in each run pick the sharpest of at most 8 evenly spaced candidates (variance of a Laplacian over a 320 px
   greyscale copy, Core Image);
4. write each pick upright, at most 1600 px on its long side, as a baseline JPEG at quality 0.8 without metadata
   (`CGImageDestination`, orientation applied to the pixels) to `<capture>/Evidence/NN.jpg`; a file above 2 MB is
   written again at 1280 px.

The pure parts (runs, candidate picking, the size rule) go into `CaptureUtilities.swift` with tests in the existing
assert file. `removeRawImages` then runs as today. Without consent nothing is selected.

**Upload (`evidenceUpload.ts`):** after the model upload is accepted (202 with the asset id), the frames are posted
to the evidence route with the consent version. The scan's success does not depend on it: a failure is retried once,
then recorded and shown as one quiet line on the status screen ("reference photos were not sent"), and the frames
are kept until the capture folder is discarded. `EVIDENCE_ASSET_APPROVED`, `OBJECT_CAPTURE_CONSENT_*` and
`EVIDENCE_LIMIT` are final and delete the local frames. The folder's `Evidence/` is deleted with the capture, on
withdrawal, and when the upload was accepted.

**Leave check (OC-08 part 3):** after the evidence upload the app may ask the server whether a side is missing or the
frames are blurred and show the advice while the vendor still stands at the product. Specified with OC-08d.

### 06d. Fixed-product mode

- **Choice:** on the tips step, a switch "the product stays where it is" with a second one "it stands against a
  wall". Both go into `meta.json` and into the model upload as form fields `captureMode` (`ORBIT`, `FIXED`) and
  `againstWall`; the API stores them on the asset (two nullable columns, one additive migration) and the worker's scan
  repair v2 reads them as the hint that the back was never seen.
- **Capturing:** in fixed mode the flip control is hidden, the hints say "walk as far around as you can", and
  "Finish" is enabled after a minimum of 25 images instead of a completed pass. Finishing uses whatever probe 1 of 06a
  showed to work; if the session refuses, the app stops the session, keeps `Images/` (today a cancelled session's
  folder is deleted: fixed mode marks the stop as wanted) and reconstructs from them.
- **Review:** the preview states that the back and the unseen sides will be closed on the server.
- The pre-check's advice `AGAINST_WALL_USE_FIXED_MODE` (OC-08) preselects the switch when it is known.

iOS 18 area mode is a separate half-day probe and not part of this item.

### 06e. Small server changes that belong here

- Account deletion (M9-3D) expires the user's evidence sets at once (today the sweep purges them within 30 days).
- The evidence route's OpenAPI summary and the OC-05 design text still say "JPEG, PNG, WebP or AVIF, 4 MB"; the code
  takes baseline JPEG of 2 MB. The text is corrected.

## Tests and checks

Jest for the flow (consent states, the frames step, the upload's outcomes, fixed mode's controls), the Swift assert
file for the pure helpers, API e2e for the new consent routes and the asset fields, and a device run of the whole
flow: D3 to D8 again plus F1 consent declined, F2 frames arrive at the server (count, size, no EXIF), F3 withdrawal
removes them, F4 fixed mode finishes after a half orbit of a wardrobe, F5 its model reaches admin review as a repaired
child, F6 airplane mode during the evidence upload.

## Increments

06a device baseline and probes → 06b consent (API with 08a, then mobile) → 06c frames → 06d fixed mode → device run.
06a and the device run need the owner and the phone; everything between is built and tested without them.

## Not here

- The photo route on Android and non-LiDAR iPhones (OC-10).
- Background upload; iOS 18 area mode; any change to room capture.

## Open questions

1. **For the owner:** the consent text's final wording (content agreed 2026-11-13) is put before the owner as the
   draft of `object_capture/tr/v1.md` in 06b.
2. **For the review:** frames at 1600 px from the phone against the server's 1280 px store. The spike showed that
   detail is lost at 1280 px; should the store keep more for scans that are judged, at the cost of OC-05's memory and
   size limits?
3. **For the review:** is reconstructing from a stopped session's images (probe 2) acceptable as the designed path,
   with the session's own `finish()` as the bonus, or the other way round?
