# OC-28: product photos from the phone's photo library (mobile)

Status: implemented on `feature/mobile-photo-library-pick` (from `origin/main` 98ad9878f). Not pushed.
**Approval:** the owner (Ulaş) approved the seven `objectCapture.library` strings exactly as proposed on 2026-12-20;
`PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED` is true and the keys are in the vendor-build key list. The same day he approved
open question 2 (a library-only path), specified in §8.

Owner request (2026-12-20): a vendor adds product photos for the photo model on the phone from the photo library
as well, not only from the camera. The web panel already takes files (`PhotoSlotsCard.tsx`, `photoEncode.ts`).

## 0. Reach (read first)

The task brief says mobile only uses `launchCameraAsync` (`photos.ts`). That call feeds the scan pre-check and
close-up (`ScanScreen`, `StatusScreen`), the scan OC-19 switched off. On the phone, the photo-set photos come from
the **guided capture's stills**: `GuidedCaptureScreen`, then the review grid `PhotoReviewSection` (one tile per still,
slot chips, "Yükle"), then `uploadReview`, which runs native `prepare` and `uploadPhotoSet`.

This slice adds **"Add from library" to that review grid**. Library photos become more tiles next to the stills,
with the same chips, count, reason line and "Yükle". The grid exists only after a guided capture, which needs a LiDAR
iPhone and a product bound to the capture. A **library-only path** (no capture at all, as on the web) is not part of
this slice. It needs a capture-less binding, pending row and resume. That is open question 2.

## 1. UX

- Below "Bir fotoğraf daha çek" the grid gets a secondary button **"Galeriden ekle"**. It opens the iOS photo picker
  with **multiple selection** (ordered), images only, limited to what is left of 12 library photos.
- Each picked photo is re-encoded (§2), then appended as a tile. The thumbnail is upright and turns 0, and a small
  caption under it reads "Galeriden". A library tile starts with **no view** ("Kullanma"), because nothing is known
  about which side it shows. The vendor marks the view with the existing chips. Under the button, one line tells them to.
- Limits as on the server and the existing grid: 3 to 12 selected photos (stills plus library); every required group
  (front, a diagonal, side: `missingPhotoSlots` in `@keyif/scene-schema`) must be present; at most 12 library tiles.
  The existing count / reason lines apply unchanged, since library tiles are ordinary `PhotoChoice`s.
- Picking the same library photo again (same `assetId`) does not add a second tile; the server would refuse the pair
  with 409 `PHOTO_DUPLICATE`.
- Cancel: nothing changes, no line. One or more photos that cannot be encoded: the rest are added, and a line gives the
  count and the reason codes (`UNREADABLE`, `NOT_JPEG`, `NOT_BASELINE`, `METADATA`, `TOO_LARGE`, `NOT_IMAGE`). It works like
  `review.prepareFailed`'s `{{code}}`, so a device check can tell a refused encode from a failed one. Picker unavailable or
  failing: one line, nothing added.
- The tiles survive "Bir fotoğraf daha çek" (the append re-reads the native stills and keeps the library tiles and
  their chosen views). Library tiles do not count toward the capture's 40-frame append cap.
- **Known limit:** library tiles live only in the open grid. When the grid is rebuilt from nothing they are gone and
  must be picked again. That happens after a start (`showRun` clears the review), then a `reupload` answer, a failed
  row's "photos" retry or a pending row's grid.
- Camera behaviour (`takePhonePhoto`, the guided capture, the append) is unchanged.

### Strings (approved by the owner 2026-12-20), namespace `objectCapture.library`

| Key | tr | en |
| --- | --- | --- |
| `add` | Galeriden ekle | Add from library |
| `note` | Galeriden eklediğin her fotoğrafın görünümünü işaretle. | Mark the view of every photo you add from your library. |
| `tile` | Galeriden | From library |
| `full` | Galeriden en çok 12 fotoğraf ekleyebilirsin. | You can add at most 12 photos from your library. |
| `failed_one` | {{count}} fotoğraf eklenemedi ({{code}}); başka bir fotoğraf seç. | {{count}} photo could not be added ({{code}}); choose another one. |
| `failed_other` | {{count}} fotoğraf eklenemedi ({{code}}); başka fotoğraflar seç. | {{count}} photos could not be added ({{code}}); choose other ones. |
| `unavailable` | Galeri açılamadı. Tekrar dene. | The photo library could not be opened. Try again. |

They are under their own namespace on purpose. The vendor-build key list (`objectCaptureVendorBuild.test.tsx` snapshot,
the owner's approved list) is unchanged, and the button renders only when the sentences are released or in the test
build (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`), the same hold as `SKELETON_RESULT_SENTENCES_RELEASED`. **Release step:** when the owner approves them, flip
`PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED` and add `objectCapture.library` to `VENDOR_KEY_PREFIXES` in
`objectCaptureVendorBuild.test.tsx`, so the owner's key list includes them.

## 2. Privacy and format

**Server contract** (`apps/api/src/capture-evidence/product-photo-set.controller.ts`, `.service.ts`,
`evidence-frames.ts`, `evidence-frames.interceptor.ts`): 3–12 files in `photos`; each file ≤ 2 MiB (multer `fileSize`;
one larger file fails the whole POST); JPEG magic bytes and a JPEG `metadata()` format; ≤ 25 MP; **not progressive**
(baseline); `slots` gives one known slot per file in file order; required groups present. The server then re-encodes
every photo with sharp (EXIF orientation applied, fit 2048 px, baseline q85, no input metadata written).

**Phone output** must already meet that contract, matching the native upload copies and the web
(`photoEncode.ts`): a baseline JPEG, ≤ 2048 px on the long edge, ≤ 2 MiB − 48 KiB, orientation baked into the
pixels, and no personal metadata.

- Picker call: `launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, orderedSelection:
  true, selectionLimit, allowsEditing: false, exif: false, quality: 1 })`. `exif: false` only leaves EXIF out of the
  result object. The file the picker writes into the app cache is the **original** (HEIC, PNG or JPEG with EXIF and GPS).
  That file is **never shown or uploaded**: it is only the input to the manipulator. It stays in the app cache, the same as the
  camera path's original today. This build has no `expo-file-system`, so the app cannot delete it, and iOS may purge
  the cache. Noted under out of scope.
- **Always** re-encode with `expo-image-manipulator` (already a dependency, required lazily as in `photos.ts`), even
  when no resize is needed. Evidence from the installed native source (`expo-image-manipulator@57.0.22`, iOS):
  `manipulate()` loads the file through `UIImage(data:)`, which decodes HEIC, PNG and JPEG. It always adds
  `ImageFixOrientationTransformer`, which redraws non-`.up` images so the pixels are upright (`ImageManipulatorModule.swift`,
  `Transformers/ImageFixOrientationTransformer.swift`). The save is `UIImage.jpegData(compressionQuality:)`
  (`ImageManipulatorUtils.swift`). A `UIImage` carries pixels and an orientation, not the source's EXIF/GPS dictionary.
  With `base64: true` the result carries the **exact saved bytes** (`result.data.base64EncodedString()`), so the phone
  can measure and inspect them without `expo-file-system`.
- Size loop (ported from web `encodeUnderLimit`, pure and tested): long edge planned to 2048 (never enlarged); qualities
  0.9 → 0.4; then shrink the long edge by 0.85 and try again, down to 1024 px; otherwise `TOO_LARGE`. Resize passes one
  side only (the long one), so the aspect ratio is kept. If the output's long edge still exceeds 2048 (the picker
  reported pre-orientation sizes), the other side is used. Photos are encoded one at a time (a 48 MP decode is large).
- **Byte checks** on the encoded head (first 64 KiB), as on the web: it must be a JPEG, baseline (SOF0), and carry no
  personal metadata, otherwise the photo is refused (`NOT_JPEG`, `NOT_BASELINE`, `METADATA`). The web refuses any EXIF
  block. iOS ImageIO may write a minimal EXIF of its own (orientation 1, resolution, colour space, pixel dimensions),
  and refusing that would reject every photo on a device. So the phone allows APP1 EXIF only when every tag in IFD0 and
  the EXIF sub-IFD is on that allow-list. Any GPS IFD, maker, model, date, software or other tag, any XMP APP1, any
  IPTC/Photoshop APP13 or any COM segment refuses the photo. APP0 (JFIF), APP2 (ICC colour profile) and APP14 (Adobe)
  are allowed.
- **Upload guard:** `uploadPhotoSet` sends only URIs this capture's latest native `prepare` returned
  (`isPreparedUploadUri`), and that check stays as it is. A second pin set holds the URIs the library encoder produced
  in this session (`isLibraryUploadUri`). It is cleared on sign-out or account switch, as `resetPreparedUploads` is.
  Any other URI still gives `INVALID_PHOTOS` with nothing sent.
- **Mixed / library-only upload:** the selected photos keep the grid's order (by index; library tiles have indices
  ≥ 1000, so they never collide with native still indices < 40 and come after the stills). Native indices go through
  `prepare` (skipped when there are none, since `prepare` refuses an empty list). Library photos use their encoded URI.
  The slot list is built in the same order as the files. The native copies are cleared afterwards, as today.

**Verified here vs open:** unit tests prove the wiring. Only manipulator output is ever uploaded. The size loop,
baseline and metadata checks decide on the bytes they are given, and HEIC, oversized, EXIF/GPS, progressive and
cancel cases are mapped. They **do not prove** what iOS writes. A device check of one HEIC with GPS is open question 1.
The server strips all metadata in any case.

## 3. Permissions and the native build

- `allowsEditing: false` on the photo library routes to `PHPickerViewController` (`ImagePickerModule.swift`
  `launchImagePicker` → `launchMultiSelectPicker`). PHPicker runs out of process and needs **no photo-library
  permission and no `NSPhotoLibraryUsageDescription`**. The JS `launchImageLibraryAsync` (`src/ImagePicker.ts`)
  requests no permission either. The code therefore **never calls `requestMediaLibraryPermissionsAsync`**:
  `app.config.ts` has no `NSPhotoLibraryUsageDescription`, `expo-image-picker` is not in `plugins`, and asking for
  library authorisation without that key is the real failure risk.
- **Verdict: no new native build is needed for this feature, and no Info.plist key is added.** It is pure JS on top
  of `ExponentImagePicker` and `ExpoImageManipulator`, which are in `package.json` since 55b3c8c03 (2026-11-15).
  It works in any dev build made after that date (`photoModulesPresent()` gates it, so an older build shows no button).
  The owner's dev build profile expired on 19 Dec and needs rebuilding anyway; that rebuild contains everything needed.
- The task's "permission denied" case therefore becomes: the permission API is never called, and a missing module or a
  rejected picker gives `unavailable`, with nothing added.
- Android: out of scope. The whole guided capture and `photoModulesPresent()` are iOS-only.

## 4. Consent

Unchanged. The button is inside the grid, which renders only while the `productPhotos` consent holds
(`review && photoConsent`). The server checks the PRODUCT_PHOTOS grant (text v2 or later) on the POST as before.
The v2 text (`packages/legal/documents/object_capture/*/v2.md`) already speaks of "the product photos you upload for
'Build my model'" and says file metadata is removed, so library photos are covered without a text change. Its "make
sure nobody is in the room before you shoot" advice is about shooting; whether to add a line about library photos is
open question 3.

## 5. Tests

- `objectCaptureLibraryPhotos.test.ts` (pure + mocked native modules):
  - size planning and the quality/shrink loop;
  - the JPEG checks (baseline / progressive / not JPEG; allowed minimal EXIF, GPS EXIF, maker tag, XMP, COM refused);
  - the picker result mapped to library photos;
  - cancel;
  - unavailable (no modules), a rejected picker, and that the permission API is never called;
  - a HEIC 4032×3024 asset re-encoded to ≤ 2048 px and under the byte limit;
  - an asset whose first encodings are too large;
  - an encode that keeps GPS EXIF being refused (`failed` count);
  - duplicate `assetId` skipped;
  - the pin set and its reset.
- `objectCapturePhotoModelApi.test.ts`: a pinned library URI passes the upload guard, and an unpinned file URI does not.
- `objectCapturePhotoFlow.test.tsx`:
  - the button is hidden while the sentences are held;
  - when released, picks append tiles without a view;
  - choosing views enables "Yükle";
  - a mixed upload sends prepared copies plus library URIs with slots in file order;
  - a library-only selection skips `prepare`;
  - library tiles survive an append re-read;
  - the failure line.
- Run: the mobile object-capture suites, `tsc --noEmit`, eslint on changed files.

## 6. Out of scope

- A library-only photo set without a guided capture (open question 2).
- Android.
- Deleting the picker's cached original, and the manipulator's JPEGs from refused or oversized attempts, which stay in
  `Caches/ImageManipulator` (needs `expo-file-system`; iOS may purge the cache).
- Removing a library tile ("Kullanma" deselects it, and the tile stays).
- Cropping or editing.
- Transparent PNGs: iOS `jpegData` has no white matte option in the manipulator, so the transparent ground may come out
  black, where the web paints white. Device check, open question 4.
- Auto-guessing a library photo's view.
- Any server, web or consent-text change.

## 7. Open questions for the owner

1. **Device check first: the metadata gate may reject every photo until checked.** The EXIF allow-list is based on
   reading the source, not on a device. Pick one HEIC with GPS and one PNG. The photo should be added (no `METADATA`
   code in the line), the uploaded photo upright and under 2 MiB. If `METADATA` shows, the allow-list needs the tag iOS writes.
2. Should vendors be able to build a model from library photos **without** a guided capture (as on the web)? That is a
   larger change: a capture-less binding, pending row and resume.
3. Consent text: add a line for library photos (for example "photos you choose from your library may show other
   things too")?
4. Transparent PNG product cut-outs: is a black ground acceptable, or should a white matte be added (a native change)?
5. Approve the seven strings in §1.
