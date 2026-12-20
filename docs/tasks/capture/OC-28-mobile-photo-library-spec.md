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

Unchanged in this slice. The owner later chose a consent line for library photos, applied as draft text v3 (§10.5). The button is inside the grid, which renders only while the `productPhotos` consent holds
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

- A library-only photo set without a guided capture (open question 2). Done later in §8.
- Android.
- Deleting the picker's cached original, and the manipulator's JPEGs from refused or oversized attempts, which stay in
  `Caches/ImageManipulator` (needs `expo-file-system`; iOS may purge the cache).
- Removing a library tile ("Kullanma" deselects it, and the tile stays).
- Cropping or editing.
- Transparent PNGs: iOS `jpegData` has no white matte option in the manipulator, so the transparent ground may come out
  black, where the web paints white. Device check, open question 4.
- Auto-guessing a library photo's view.
- Any server, web or consent-text change. The consent text v3 (§10.5) came later.

## 7. Open questions for the owner

1. **Device check first: the metadata gate may reject every photo until checked.** The EXIF allow-list is based on
   reading the source, not on a device. Pick one HEIC with GPS and one PNG. The photo should be added (no `METADATA`
   code in the line), the uploaded photo upright and under 2 MiB. If `METADATA` shows, the allow-list needs the tag iOS writes.
2. **Answered (owner, 2026-12-20): yes, see §8.** Should vendors be able to build a model from library photos **without** a guided capture (as on the web)? That is a
   larger change: a capture-less binding, pending row and resume.
3. **Answered (owner, 2026-12-20): add a line, way B; applied as draft v3 (§10.5).** Consent text: add a line for
   library photos (for example "photos you choose from your library may show other things too")?
4. Transparent PNG product cut-outs: is a black ground acceptable, or should a white matte be added (a native change)?
5. **Answered (owner, 2026-12-20): approved as proposed.** Approve the seven strings in §1.

## 8. Library-only path (owner-approved 2026-12-20, open question 2)

A vendor builds a model from library photos alone, without a guided capture, as on the web
(`VendorPhotoModelPage` + `PhotoSlotsCard`).

### 8.1 Reach and entry

- The phone has no native "model screen" for a product: its model page is the web panel in a WebView. The native place
  where a product and its start meet is the guided screen's form card (`GuidedCaptureScreen`, product chosen, size fields,
  "Çekime başla"). **"Galeriden ekle"** (the approved `objectCapture.library.add`) stands next to "Çekime başla" there.
- It runs `start()`'s checks without the camera: the preflight (closed / in review stop; a live run asks the approved
  replace warning `photoModel.slots.replaceWarnRun` with "Devam et" / "Vazgeç"), the size PATCH when the form's size
  changed, then an **empty review grid** for this product and the picker at once.
- Reach: the guided screen is gated as before (approved vendor, guided build flag, LiDAR iPhone with the native bridge:
  `guidedEntryShown`). A non-LiDAR iPhone does not reach this path natively (open question 6). The web panel inside the
  app already shows `PhotoSlotsCard` on the product's model page. Whether its file input offers the photo library in
  the WebView is a device check (open question 7).

### 8.2 Binding, pending row, resume

- A library session gets a generated v4 UUID as its id (the binding store and the upload guard expect UUID-shaped ids)
  and is stored in the existing capture-product store with a new optional field **`source: 'library'`** (old bindings
  read as before; an unknown value reads as absent). The binding is written **at the photo-set 201** (bind, then mark),
  so an abandoned pick leaves nothing behind.
- Rows: library bindings are listed with the guided screen's finished rows. Pending (uploaded, model not started): the
  product name and **"Aç"** (`pendingOpen`); the sentence `objectCapture.libraryOnly.pendingRow` is shown only when its
  flag is released (§8.6), until then the row shows the product name alone. "Aç" goes through the unchanged
  `pendingRowAction`: a live run → poll; our set → start; an ended run of ours → start again; otherwise an empty grid.
  A started library binding whose run FAILED gets the same failed row and "Tekrar dene" as a capture (OC-16b). "Sil"
  removes only the binding (there is no capture to delete).
- Every native call that takes a capture id is skipped for a library id: the still list (`openReview`), the manifest hint
  (`captureHintOf`; the form's hint at the entry is used instead, for this session), the append camera ("Bir fotoğraf daha
  çek" is not offered), and the capture delete.
- **Resume after a restart** resumes what the server holds (the uploaded set, the run). Photos picked but not uploaded
  cannot be resumed: the pins are in memory and the files sit in the cache (no `expo-file-system`).
- **Known limit, fixed for this path:** the library tiles (with their views and asset ids) are kept per library id for
  the session. So a start refused with `reupload`, the failed row's "photos" retry or a pending row that needs a new
  upload reopen the grid with the tiles already picked. Kept tiles were already sent, so such a grid opens on **replace**, never on append: the set would refuse them with 409 `PHOTO_DUPLICATE`. They are still lost on an app restart. After a restart, a new library start for a product reuses its stored library binding id, so no second binding or stale row appears.

### 8.3 Grid and upload

- The same `PhotoReviewSection`: tiles, view chips, "Kullanma", the 3–12 count, the required views (FRONT, a diagonal,
  SIDE), the reason line, the engine chips, "Yükle". Upload goes through the existing photo-set route.
- **Create** (no set) and **replace** (a set exists): `POST …/photo-set` with `replace=true`, 3–12 photos with every
  required view (as the guided upload). A replace over a live run was confirmed at the entry (§8.1).
- **Append** (a set exists, behind §8.6's flag): `POST …/photo-set/photos` without `replace`, 1 to `12 − stored`
  photos, no required-view check (the set has them), as the web's append. Mirroring the web's `use`
  (`VendorPhotoModelPage`): append is offered only when no run uses the set (no run, or `canCancel` false). A run that
  works, is in review, or is idle (`READY` / `WAITING_ANSWER`, the web's "round") blocks it, because the phone does not
  read the run's limits (`canCorrect`, rounds left). The phone says so and offers replace (the web panel still
  takes a round). Only the set's uploader may append (403 `PHOTO_SET_NOT_UPLOADER`, `assertAppendable`). The GET does not say who uploaded, and the web offers append to any member too (its `appendHidden` only hides append during a live DETAILED run). Another member's append is refused by the server
  and shown with the existing upload line and its code.
- With a set, the grid shows "N photos are uploaded" and two buttons, **append** (default, as on the web) and **replace**.
  While the flag is held there is no switch, and the upload is a replace, as the guided upload always was.
- After the 201: bind + mark, then the start (`startPhotoModel`, the engine chips' choice, the session's hint). Every
  start answer keeps its existing line (`slotsMissing` → "Eksik görünüm: …", `size` → the size fields and "Tekrar dene",
  `reupload` → the grid again with the tiles, and so on).

### 8.4 Consent

The same product-photos consent. The entry and the grid render only while it holds, and the server checks it on both
upload routes.

### 8.5 Tests

- A start from library photos alone: entry → picker → tiles → views → upload `replace=true` with only library files,
  no native call, binding with `source: 'library'` written at the 201, then the start.
- A missing required view: "Yükle" disabled with the existing "Eksik görünüm" line; the server's `slotsMissing` answer
  gives the same line.
- Append and replace: with a set and no run, append sends `…/photos` with 1 photo and no required views; replace sends
  `replace=true`; a live run blocks append; another uploader's refusal shows its code.
- Resume after an app restart: a pending library binding gets a row; "Aç" starts on our set, or opens an empty grid when the
  set is gone.
- Cancel: the picker cancelled at the entry leaves an empty grid and nothing written.
- The tiles survive a `reupload`. The binding parser keeps old bindings and reads `source`.

### 8.6 Strings, namespace `objectCapture.libraryOnly` (approved by the owner 2026-12-20 as proposed; `PRODUCT_PHOTO_LIBRARY_ONLY_SENTENCES_RELEASED = true`, keys in the vendor-build key list)

Create and replace use only approved sentences and are available now. While the flag is held, append and the row
sentence are hidden.

| Key | tr | en |
| --- | --- | --- |
| `hasSet_one` / `hasSet_other` | Bu ürün için {{count}} fotoğraf yüklü. | {{count}} photo is uploaded for this product. / {{count}} photos are uploaded for this product. |
| `append` | Yüklü fotoğraflara ekle | Add to the uploaded photos |
| `replace` | Fotoğrafları değiştir | Replace the photos |
| `appendBlocked` | Model çalışması sürerken fotoğraf eklenemez; fotoğrafları değiştirebilirsin. | Photos cannot be added while a model run is open; you can replace them. |
| `appendMax_one` / `appendMax_other` | Bu ürüne en çok {{count}} fotoğraf daha eklenebilir. | At most {{count}} more photo can be added to this product. / At most {{count}} more photos can be added to this product. |
| `pendingRow` | {{product}}: fotoğraflar yüklendi, model başlatılmadı | {{product}}: photos uploaded, model not started |

The web's append sentences are formal ("-iniz") and approved for the web only, so they are not copied.

### 8.7 Open questions added

6. **Answered (owner, 2026-12-20): yes, and the camera capture too, and Android; see §11.** Should the library-only path reach iPhones without LiDAR (a route outside the guided screen's gate)?
7. Device check: does the panel's photo page in the app's WebView already open the photo library? If it does, part of
   §8 duplicates it.
8. Append onto an idle run (a new round) on the phone: needs the run's limits from the API. Today the phone offers only replace there.
9. **Answered (owner, 2026-12-20): ask, as the web does; see §9.** Replacing a set that no run uses happens without a question on the phone, as the guided upload always did. The web asks first (`slots.replaceWarn`, formal wording). Should the phone ask too? That needs a new sentence.

## 9. The question before a replace (owner, 2026-12-20)

The phone asks before "Yükle" replaces a photo set that no run uses, as the web does (`slots.replaceWarn`).

- **When:** the upload is a replace (create/replace, not append), a set exists, and no run uses it.
  - Library grid: it knows the set from its opening (`existing` and `canAppend`).
  - Capture grid: "Yükle" reads the set and the run first. A failed read asks nothing; the server's own rules still apply.
  - A set that a live run uses was already asked about at the start (`replaceWarnRun`), so there is no second question.
  - An append, or a product without a set, never asks.
- **UI:** a card under the grid with the sentence. "Devam et" uploads; "Vazgeç" closes the card and sends nothing.
  Both buttons are the approved `objectCapture.flow.continue` and `common.cancel`, as the start's replace warning uses.
- **Released:** the owner approved the sentence as proposed on 2026-12-20 ("bütün hepsini onaylıyorum").
  `PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED = true`, and `objectCapture.replaceAsk` is in `VENDOR_KEY_PREFIXES`; the
  vendor-build key list snapshot gained exactly that one key (229 → 230). While the flag was false the upload replaced
  without the question and only the test build (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`) asked.

### String (approved by the owner 2026-12-20), `objectCapture.replaceAsk`

| Key | tr | en |
| --- | --- | --- |
| `warn` | Şimdiki fotoğraflar silinir ve yerlerini yeni fotoğraflar alır. Devam etmek istiyor musun? | The current photos are deleted and the new ones take their place. Do you want to continue? |

This is the web's `slots.replaceWarn` in the mobile "-sin" register. Added to `VENDOR_KEY_PREFIXES` on its release.

Tests (`objectCapturePhotoFlow.test.tsx`, "OC-28 §9"):
- library replace asks; "Vazgeç" sends nothing; "Devam et" uploads;
- no question for a new set, while the sentence is held, or for an append;
- a capture grid over a set asks, then uploads;
- a capture grid over a set that a live run uses does not ask again.

## 10. A consent line for library photos (owner decided 2026-12-20: way B, applied as a draft v3; lawyer pending)

### 10.1 How the OBJECT_CAPTURE text is versioned today

- **Texts:** `packages/legal/documents/object_capture/{tr,en}/v1.md`, `v2.md`, generated into
  `packages/legal/src/documents.generated.ts` and `index.json` by `packages/legal/scripts/generate.mjs`. Each locale has
  a sha256. **v2 is still a draft** (`draft: true`, `effectiveAt: null`). It has two `TODO(owner, lawyer)` lines, and in
  production a draft cannot be granted (`isTextGrantable`).
- **Policy** (`apps/api/src/users/consent.ts`): `CONSENT_POLICY.latest.OBJECT_CAPTURE = 2` is the newest text a client
  may grant. `required.OBJECT_CAPTURE = 1`, and the purpose floor `OBJECT_CAPTURE_PURPOSE_VERSION.PRODUCT_PHOTOS = 2`
  means the "text version 2 or later" rule. A grant counts only when its **version, locale and sha256** equal a text that
  can be granted now (`grantableConsentTexts` from the required version up to `latest`; `consentRowsMatching`).
  Otherwise the person is `OUTDATED`: 400 `OBJECT_CAPTURE_CONSENT_OUTDATED` on upload and start.
- **Sets:** a photo set records the uploader's `consent_version`. The start checks it again (`setConsentHolds`): the set's
  version must be ≥ the required version **and** the uploader's grant must be current. Otherwise it answers 409
  `PHOTO_SET_CONSENT_OUTDATED` and the photos must be uploaded again.
- **Clients:** the web and the app show the text from `@keyif/legal`, picked by the version `/me` reports
  (`objectCaptureConsent.latest`), and grant with its sha. A new text reaches the app as a JS bundle change only; no native
  build is needed. The web needs a deploy.

### 10.2 The three ways to add the line, and what each means

| Way | What changes | Re-consent | Existing photo sets |
| --- | --- | --- | --- |
| A. Edit v2 in place (allowed only because v2 is still a draft) | v2's sha256 changes | **Everyone** with a v2 grant becomes OUTDATED (their sha no longer matches) and is asked again | Blocked (`PHOTO_SET_CONSENT_OUTDATED`) until the uploader grants again; then they work again (their `consent_version` 2 still meets the floor), so **no re-upload** |
| B. New v3, non-material (recommended if the lawyer agrees) | add `v3.md` (tr, en), regenerate; `latest.OBJECT_CAPTURE = 3`; `required` and the purpose floor unchanged | **Nobody** is asked again: v2 grants stay current (v2 is still in the grantable range 2..3); new grants are at v3 | Unchanged |
| C. New v3, material | as B, plus the PRODUCT_PHOTOS floor (or `required`) raised to 3 | **Everyone** is asked again | Every set with `consent_version` 2 fails the floor: **all photos must be uploaded again** |

B's catch: the "ordering trap" in `consent.ts`. While v3 is a draft, production grants of v3 are refused, as they are for
v2 today. So the release of the text (lawyer approval, `effectiveAt`) gates production either way.

The text already covers this case: "the product photos you upload for 'Build my model'" and "the extra information
inside the photo file ... is removed". So the new line is a clarification, and that argues for B. Materiality is the
lawyer's call.

### 10.3 Touch points (when the owner decides)

- `packages/legal/documents/object_capture/{tr,en}/v3.md` (or the v2 edit for A), then `generate.mjs`, so that
  `documents.generated.ts` and `index.json` change; build `@keyif/legal`.
- `apps/api/src/users/consent.ts`: `latest.OBJECT_CAPTURE` (B and C); for C, `OBJECT_CAPTURE_PURPOSE_VERSION.PRODUCT_PHOTOS`
  or `required.OBJECT_CAPTURE`. API tests that pin version 2.
- Web: the consent card and the legal page read `@keyif/legal`. Check the tests that pin v2.
- Mobile: `consent.ts` reads `/me` and `@keyif/legal`; tests that pin v2 (`objectCaptureConsent*.test.tsx`).
- Deploy: the API (policy) and the web, through `main` and the normal deploy. The app gets the text with its next JS bundle.

### 10.4 Proposed line (PENDING OWNER AND LAWYER APPROVAL)

To go under "Fotoğrafa başka şeyler girebilir" / "Other things may be in the photos":

- **tr:** "**Galeriden seçtiğin fotoğraflar:** telefonunun galerisinden seçtiğin fotoğraflar da aynı şekilde yüklenir ve
  saklanır. Bu fotoğraflarda da başka kişiler, yüzler veya kişisel bilgiler görünebilir; yalnızca ürünü gösteren
  fotoğrafları seç. Fotoğraf dosyasının içindeki ek bilgiler (örneğin çekildiği yer, tarih ve cihaz) gönderilmeden önce
  telefonunda silinir."
- **en:** "**Photos you choose from your library:** photos you choose from your phone's photo library are uploaded and kept
  in the same way. They too may show other people, faces or personal information; choose only photos that show the
  product. The extra information inside the photo file (for example where and when it was taken, and the device) is
  removed on your phone before it is sent."

The last sentence holds for the library path because the phone refuses a photo that still carries personal metadata
(§2), but that check is not yet verified on a device (§7 question 1). Until then the safer wording is the existing "is removed".

### 10.5 Applied: way B, v3 (owner approval 2026-12-20, "bütün hepsini onaylıyorum")

- **Text:** `packages/legal/documents/object_capture/{tr,en}/v3.md` = v2 plus the §10.4 line as a new bullet under
  "Fotoğrafa başka şeyler girebilir" / "Other things may be in the photos". The last sentence uses the safer wording
  ("gönderilmeden önce silinir" / "is removed before it is sent"), not "on your phone": the phone's metadata check is not
  yet verified on a device (§7 question 1). Both `TODO(owner, lawyer)` lines are kept.
- **Draft:** `index.json` has v3 tr/en with `draft: true`, `effectiveAt: null`, as v2. `generate.mjs` wrote the hashes
  (tr `83e0a551…`, en `e992348c…`); v2's hashes and bytes are unchanged. In production a draft cannot be granted, so
  production grants wait for the lawyer, as before.
- **Policy:** `CONSENT_POLICY.latest.OBJECT_CAPTURE = 3`. `required.OBJECT_CAPTURE` stays 1 and the PRODUCT_PHOTOS floor stays 2
  (non-material).
- **Verified (tests):**
  - API `consents.service.spec.ts`: a v2 grant (tr, en) stays CURRENT for scan frames and product photos; v3 is CURRENT; v1
    still covers scan frames only; a grant is now made at v3 only (v2 → CONSENT_OUTDATED on the grant route, while existing v2 rows still count).
  - API `capture-evidence.service.spec.ts`: a v2 holder passes `assertObjectCaptureConsent` for both purposes.
  - API `photo-model.controller.spec.ts` (the real check): a set with `consent_version` 2 whose uploader holds v2 starts (201),
    also for a caller who holds v3. There is no PHOTO_SET_CONSENT_OUTDATED.
  - API `consent.spec.ts`: v2's hashes are pinned to their pre-v3 values; the grantable range for product photos is v2..v3.
  - Clients: web `PhotoConsentStep.test.tsx` and mobile `objectCaptureConsentPhotos.test.tsx`. A v2 grant with `/me`
    latest 3 reads as granted, on mobile also on an older bundle without the v3 text. Both clients decide from the server's
    `productPhotos` / `scanFrames` standing and never compare a grant with `latest`.
- **Side effects:**
  - Someone who declined at v2 without granting is asked once more, because a decline is remembered per text version.
  - On a phone whose JS bundle predates v3 (no v3 text), a person without a grant sees the step as `off` until the bundle
    updates. A person with a grant is unaffected.
- **Release check (fixed after review I1):** `isObjectCapturePurposeReleased` used to check only the purpose's floor
  text (v2 for product photos), so releasing only v3 would have kept product photos dark in production (503
  PHOTO_MODEL_CONSENT_TEXT_UNRELEASED) while v3 could be granted. It now opens when any text from the floor to `latest`
  can be granted (`grantableConsentTexts(...).length > 0`, as `leaveCheckGrantableTexts`), and stays closed while every
  text is a draft. In production no v2 grant exists today (drafts cannot be granted there), so a v2-only grant becoming
  OUTDATED after a v3-only release affects only test stacks.

## 11. Reach: iPhones without LiDAR and Android (owner, 2026-12-20)

Owner: LiDAR no longer matters for product modelling, because the vendor types the size. iPhones without LiDAR and
Android phones should get both the library path and the guided camera capture.

### 11.1 What the guided capture needs today

- **JS gates:**
  - `guidedEntryShown(status)` (`depthCapture.ts`): a guided build (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1` test or
    `EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE=1` vendor), an approved vendor, the vendor sentences, and
    `isProductDepthCaptureSupported()`.
  - The screen's `enabled` also needs `guidedCaptureAvailable()`: the `KeyifCapabilities` module with the guided functions.
  - `native()` returns null unless `Platform.OS === 'ios'`.
- **Native** (`modules/capabilities/ios/ProductDepthCapture.swift`): `isProductDepthCaptureSupported()` is
  `ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)`, which is true only on LiDAR devices.
  - The session sets `frameSemantics = [.sceneDepth]` and the start refuses `UNSUPPORTED` without it.
  - Depth feeds the stills' depth files, the measuring and the turn detection.
  - The manifest already allows a frame without depth (`depth: null`; `depthCapture.ts` parser).
  - The vendor build does not measure (no skeleton request), so the photo model needs only the stills, the views and the
    typed size.
- **Android:** `modules/capabilities/android/CapabilitiesModule.kt` has only the device key and `getCapabilityClass`:
  no guided capture, no scan.

### 11.2 Does the app build and run on Android today?

- Yes, locally. `app.config.ts` has `android.package` and an adaptive icon, and `docs/ops/mobile.md` documents
  `npx expo run:android --device` (JDK 17) and a Maestro editor run on a Samsung.
- There is **no `eas.json`** in the repo, so there are no EAS profiles; builds are local dev clients.
- Every object-capture path is gated to iOS today: `photoModulesPresent`, `native()` and the scan support check.

### 11.3 What Android needs for the picker and the camera

- `expo-image-picker` on Android uses the system photo picker (Android 13+, no permission; older versions fall back to
  READ_EXTERNAL_STORAGE ≤ API 32, declared by the library). The camera needs `CAMERA`, which the library's manifest
  declares, and the runtime request (`requestCameraPermissionsAsync`).
- `expo-image-manipulator` on Android decodes and encodes through `Bitmap`. Baseline JPEG and no EXIF are likely, but the
  EXIF orientation handling and the metadata check (§2) are **unverified** there.
- A new Android dev build is needed to test. The modules are already dependencies, but no Android build has run this flow.

### 11.4 Done here (safe without a device): the library-only path on every iPhone

- `libraryEntryShown(status)` (`libraryPhotos.ts`) is the library path's own gate. It requires:
  - a guided build;
  - an approved vendor;
  - the vendor capture sentences and the library sentences (or the test build);
  - the picker and manipulator modules (`photoModulesPresent`, iOS only).

  **No LiDAR check.**
- `photoEntryShown = guidedEntryShown || libraryEntryShown` drives the vendor overview's entry and the route guard.
- On a phone without the camera capture, the screen is the library-only path:
  - shown: product step, size, hint, "Galeriden ekle", the grid, the library rows;
  - hidden: "Çekime başla", the drafts and the form note (it speaks of walking round the product).
- No native change. It works in any dev build that has the two modules (since 55b3c8c03).
- Wording caveat: the entry's approved title and hint ("Ürünü çek, 3B modelini oluştur" / "Ürününü telefonla çek; …")
  speak of shooting. On a phone without the camera capture they slightly over-promise. Open question 10.
- Tests:
  - `objectCaptureGuided.test.tsx`: a no-LiDAR phone with the picker gets the library-only screen; without the picker it
    redirects.
  - `objectCapturePhotoFlow.test.tsx` "OC-28 §11": the vendor build without LiDAR builds a model from library photos; it
    redirects while the library sentences are held or without the picker.
  - `vendorOverview.test.tsx`: the entry shows for the library-only gate.
  - `objectCaptureLibraryPhotos.test.ts`: the gate's rules, including Android never.

### 11.5 Estimates for the rest (not implemented)

| Part | What | Native build | Estimate | Risks |
| --- | --- | --- | --- | --- |
| Camera stills through the slots, any iPhone | **Done (§13, owner-approved 2026-12-20; sentences held).** "Fotoğraf çek" next to "Galeriden ekle": `launchCameraAsync` per photo, the same encode/check/tiles/upload as library photos; no AR guidance | No (modules present; `NSCameraUsageDescription` exists) | 0.5 day device check left | the sentences to approve (§13.3); camera photos go through the metadata check (same device-check risk) |
| ARKit guided capture without LiDAR | relax `isProductDepthCaptureSupported` to world tracking; `sceneDepth` only where supported; stills without depth; measure/turn paths that assume depth made optional or off in the vendor build | **Yes** (Swift) | 3–5 days + 1–2 days on a non-LiDAR iPhone | turn detection and guidance quality without depth; hidden depth assumptions in `ProductCaptureMeasure`/`Turn`; the manifest already accepts `depth: null` |
| Android: library + camera stills | lift the iOS-only gates for this path (`photoModulesPresent`, the screen's native calls stay iOS-only); verify the manipulator output (orientation, baseline, metadata check) on Android; permissions; Android entry | Yes (Android dev build) | 2–4 days + 1–2 days device testing | EXIF orientation and metadata on Android unverified; no EAS profile (local builds); WebView/panel differences |
| Android: AR guided capture (ARCore) | a new native capture host | Yes | 2–4 weeks | not recommended before the camera-stills path proves enough |

Recommendation: next, camera stills through the slots on every iPhone (no native build), then Android library + camera
stills with one device. Do the ARKit-without-LiDAR work only if the plain-camera models are worse.

### 11.6 Open questions added

10. **Proposed (§11.7), sentences pending:** the guided entry's approved title and hint speak of shooting; on a phone with only the library path, should they read
    differently? (New sentences.)
11. **Answered (owner, 2026-12-20): way B, the safer wording; applied as draft v3 (§10.5).** The lawyer still approves the text and its materiality.
12. **Answered (owner, 2026-12-20): yes; done in §13, its sentences pending.** Proceed with camera stills through the slots (§11.5 row 1) next?

### 11.7 Wording on a phone with only the library path (open question 10; PENDING OWNER APPROVAL)

- Where: the VendorOverview entry (`guided-capture-entry`, its hint above) and the guided screen's title and first line.
- When: the camera capture is not offered (no LiDAR, or no bridge), the library path is (`libraryOnlyEntry` /
  `libraryOnlyScreen`), **and "Fotoğraf çek" (§13) is not shown**. With "Fotoğraf çek" the phone can shoot again, so the approved
  shooting title and hint are accurate again and stay. Function: `libraryEntryWording` (`libraryPhotos.ts`).
- Hold: `PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED = false`. While held, such a phone shows the approved vendor
  title and hint as before.
- **Overlap with §13 (decision for the owner).** The text is reachable only while "Fotoğraf çek" is not shown:
  - The test build always shows "Fotoğraf çek", so no build shows these sentences for a preview today.
  - Once the §13 sentences are released, every library-only iPhone also has "Fotoğraf çek". The approved shooting title and
    hint are then accurate, and this wording never shows.
  - It matters only if the library entry's sentences are released before (or without) the camera's. If the camera
    sentences go first, these two keys can be dropped.

| Key, `objectCapture.libraryEntry` | tr | en |
| --- | --- | --- |
| `title` | Fotoğraflarından 3B model oluştur | Build a 3D model from your photos |
| `hint` | Ürününün fotoğraflarını galeriden seç; fotoğraflardan 3B modelini hazırlayalım. | Choose photos of your product from your library; we build its 3D model from the photos. |

On release, add `objectCapture.libraryEntry` to `VENDOR_KEY_PREFIXES`. Tests: `vendorOverview.test.tsx` "OC-28 §11.7",
`objectCapturePhotoFlow.test.tsx` "OC-28 §11.7", `objectCaptureLibraryPhotos.test.ts` (the gate with each flag).

## 12. Review fixes (independent review, 2026-12-20)

1. **Metadata check, hardened.**
   - APP2 must carry the `ICC_PROFILE\0` identifier; MPF and any other APP2 is refused.
   - The whole saved file is decoded (a lookup-table base64 decoder), and a file with data after its first EOI is refused
     (`METADATA`).
   - Device-check note: an HDR photo encoded with an MPF gain map would now be refused. This is part of the open device check.
2. **Append / replace with kept tiles.**
   - A library tile is marked `sent` after a 201: a replace's set is exactly the tiles it took; an append adds its tiles to
     those before.
   - A grid reopens on append unless a kept tile was sent. Tiles picked but never uploaded no longer turn a reopened grid into a
     replace.
   - While a sent tile is selected, append cannot be chosen and the upload replaces. Unselecting them enables append again,
     so the server never sees a duplicate.
3. **A full set** (12 photos) offers no append.
4. **Cold deep link** without the camera capture (no-LiDAR iPhone, test build): the screen shows the spinner while the vendor
   is read, then decides, instead of redirecting at once.

## 13. Plain camera photos on every iPhone (owner-approved 2026-12-20; sentences PENDING)

The owner approved §11.5 row 1 on 2026-12-20. "Fotoğraf çek" takes plain camera stills (no AR, no LiDAR) through the same
slots, grid and upload as library photos.

### 13.1 Behaviour

- **Where:** in the form card next to "Galeriden ekle" (`guided-camera-start`: the same start checks as the library entry,
  then the camera at once), and in the grid under "Galeriden ekle" (`photo-review-camera`, one still per press). It is not
  on a capture grid that has the native append ("Bir fotoğraf daha çek"), which is its own camera.
- **Capture:** `takeCameraPhoto` (`libraryPhotos.ts`) first calls `requestCameraPermissionsAsync`, because the native
  `launchCameraAsync` refuses without the permission. It then calls `launchCameraAsync({ mediaTypes: ['images'],
  allowsEditing: false, exif: false, quality: 1 })`.
- **Encoding:** the still goes through `encodeLibraryPhoto`, exactly like a library photo: re-encoded by the manipulator
  to an upright baseline JPEG of at most 2048 px and 2 MiB − 48 KiB, with the metadata and end-of-file checks, and the URI
  pinned for `uploadPhotoSet`. The camera's own file is never shown or uploaded.
- **Tiles:** index ≥ `LIBRARY_INDEX_BASE`, target `camera`, their own caption, no view at the start. They mix with library
  tiles, and both kinds share the 12 added photos. They are kept with a library session's tiles for a reopened grid.
- **Failures:** each outcome has its own line: permission denied, camera unavailable, and an encode refusal (with its code,
  as the library's). Cancel adds nothing. A replace warning from this start reopens the camera, not the picker.
- **Reach:** any iPhone whose build has the picker and manipulator modules (`photoModulesPresent`, since 55b3c8c03),
  LiDAR or not. Android is out of scope (`photoModulesPresent` is iOS-only).

### 13.2 Permission and native build

- `app.config.ts` sets `ios.infoPlist.NSCameraUsageDescription` (from `locales/{en,tr}.json`). `expo-image-picker`'s
  iOS module asks only for the camera for images (`ImagePickerOptions.swift`: `.images` needs no microphone), so
  `NSMicrophoneUsageDescription` is not needed.
- **Verdict: no native build is needed.** It is JS on top of modules already in the dev build.
- The usage text speaks of measuring rooms and taking product photos to create 3D models, which covers this use.

### 13.3 Strings (PENDING OWNER APPROVAL), namespace `objectCapture.cameraStills`

Hold: `PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED = false`. While held, the buttons render only in the test build
(`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`). On release, add `objectCapture.cameraStills` to `VENDOR_KEY_PREFIXES`.

| Key | tr | en |
| --- | --- | --- |
| `take` | Fotoğraf çek | Take a photo |
| `note` | Çektiğin her fotoğrafın görünümünü işaretle. | Mark the view of every photo you take. |
| `tile` | Kamerayla çekildi | Taken with the camera |
| `full` | Kamerayla ve galeriden toplam en çok 12 fotoğraf ekleyebilirsin. | You can add at most 12 photos in all with the camera and from your library. |
| `failed` | Fotoğraf eklenemedi ({{code}}); yeniden çek. | The photo could not be added ({{code}}); take it again. |
| `denied` | Kamera kullanılamıyor. İzin kapalıysa Ayarlar’dan Renoda’ya kamera izni ver. | The camera cannot be used. If access is off, allow Renoda to use the camera in Settings. |
| `unavailable` | Kamera açılamadı. Tekrar dene. | The camera could not be opened. Try again. |

Review M3: `denied` also covers iOS `.restricted` (Screen Time or MDM), which Settings cannot change for the user, so it
says the camera cannot be used and only then points at Settings.

Review M4: the buttons need a real device. On the iOS Simulator `launchCameraAsync` sets the camera source without
checking and throws a native exception. `expo-device` is not a dependency (it needs a native build), so
`cameraDevicePresent` uses the existing `KeyifCapabilities.isARSupported()`: false on the Simulator, true on every
iPhone that runs iOS 17.

### 13.4 Tests

- `objectCaptureLibraryPhotos.test.ts` "OC-28 §13":
  - permission first, then the camera call;
  - the still is re-encoded, checked and pinned, and the camera's file is not pinned;
  - no depth module is needed;
  - METADATA, NOT_BASELINE and NOT_JPEG are refused;
  - denied, cancelled and unavailable (no modules, Android) are mapped;
  - the button gate holds in the vendor build and opens in the test build.
- `objectCapturePhotoFlow.test.tsx` "OC-28 §13":
  - held in the vendor build;
  - on a no-LiDAR iPhone: entry → camera → tiles with the caption → views → an upload of exactly the encoded files, with no native call;
  - camera and library tiles mixed, with the shared limit of 12;
  - the failure lines;
  - the replace warning reopens the camera;
  - the capture grid with the append shows no button;
  - Android shows no button.

### 13.5 Open

- The device check, as for library photos (§7 question 1): what iOS writes for a camera still after the manipulator. A
  camera still is HEIC or JPEG with full EXIF/GPS before the re-encode. Only the re-encoded bytes are checked and sent.
- The camera's original file stays in the app cache (no `expo-file-system`), as with library photos.
