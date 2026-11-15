# OC-06: mobile capture (evidence frames, fixed-product mode, consent)

Status: spec rev 2 (2026-11-14), after the architect review of rev 1 (kept in OC-06-review-rev1.md). Depends on OC-05
(evidence endpoints, built) and OC-07b-1 (repair children, built). Shares its consent part with OC-08 (part 4 there)
and its leave check with OC-08d. Device work needs the owner's iPhone, in two sessions.

## Goal

A vendor's scan arrives with what the server needs to check and repair it: 8 to 12 small reference frames. A product
that cannot be walked around or flipped (a sofa or a wardrobe against a wall, a bed base) can be finished after a
partial orbit and says so, and the vendor then sees it being completed on the server, not a rejection. The vendor
agrees to the frames being kept and can take that back. When the server has advice for a better shoot, the vendor
reads it on the phone.

Words, as in `OC-00-plan.md`: the **root** is the scan as uploaded; a **repair child** is the asset the worker makes
from it (OC-07); an **evidence set** is the frames stored for one root (OC-05); the **pre-check** runs before a shoot,
the **leave check** right after it, the **judge** on the server (plan section 6, OC-08); **fixed mode** is the plan's
fixed-product scan route (plan section 5).

## What the code gives us today (verified 2026-11-14)

Mobile paths are under `apps/mobile/`, native files in `modules/capabilities/ios/`, API paths under `apps/api/src/`,
worker paths under `apps/worker/src/`. This section is rev 1's, corrected by section 1 of the review; the full
evidence (files and lines) is in the review file.

- **Flow:** `VendorOverview` card → `/vendor-scan` (`src/objectCapture/ScanScreen.tsx`: picker → tips → capturing →
  reconstructing → review → uploading) → `/vendor-scan/status`. Capture is `ObjectCaptureSession`
  (`ObjectCaptureModel.swift`), reconstruction is `PhotogrammetrySession` on the phone (`ObjectReconstruction.swift`,
  detail `.reduced`, `checkpointDirectory = Snapshots` at L62). Files live in
  `Application Support/object-capture/<uuid>/{Images,Snapshots,Models,meta.json}`; the folder is excluded from backup
  (`ObjectCaptureStore.swift` L34 to L37).
- **Finish gate:** `finishEnabled = phase == "capturing" && passComplete && !isPaused` with
  `passComplete = capture.userCompletedScanPass` (`ObjectCaptureModel.swift` L141 to L151; `finish()` refuses at
  L182). Flip hangs on the same flag; a new pass is reachable only after a completed pass (L169, L265 to L268). The
  gate is the app's own: nothing in the code shows a gate of Apple's. Whether Apple's `finish()` succeeds before a
  completed pass is not known from code or docs (probe 1).
- **iOS versions:** the target is iOS 17. Two newer APIs are used: `isAutoCaptureEnabled` under
  `#available(iOS 18.0, *)` (`ObjectCaptureModel.swift` L45) and an iOS 17.4 feedback case (L137). Area mode is not
  used.

**How a capture ends, and what happens to its folder** (`shouldDiscardObjectCapture`, `CaptureUtilities.swift` L108 to
L110, called only from `ObjectCapturePresentation.swift` L161):

| Path | Outcome | Folder |
| --- | --- | --- |
| `finish()` after a completed pass | none (success) | kept |
| The vendor's Cancel (`ObjectCaptureModel.swift` L187 to L196) | `CANCELLED` | deleted; Cancel is ignored once finishing |
| `interrupt()` (`ObjectCapturePresentation.swift` L93 to L97) | `INTERRUPTED` | kept if it holds at least one image, and offered for resume (`ScanScreen.tsx` L180 to L185) |
| The session fails by itself (L104 to L105) | `INTERRUPTED` or `CAPTURE_FAILED` | `CAPTURE_FAILED` deletes it even with images |
| Unknown state (L106) | `CAPTURE_FAILED` | deleted |

So "stop, keep `Images/`, reconstruct" already exists as the interruption path. It was never run on a device (E1 to E5
below).

- **Frames:** the session writes them to `Images/`; no code reads, selects or shrinks them. `removeRawImages` deletes
  `Images/` and `Snapshots/` right after a successful reconstruction (`ObjectReconstruction.swift` L99), which is
  before the model upload and so before an `assetId` exists. A capture counts as having a completed model only once
  `Images/` is gone (`ObjectCaptureStore.swift` L62 to L65).
- **Encoder and host tests:** M9's mobile branch (`origin/pr/m9-3-mobile`) was merged to main on 2026-11-14 (PR #129)
  and main into `feature/object-capture` after it. The tree therefore has a baseline sRGB JPEG encoder
  (`roomCropJPEG`, `RoomCropSelection.swift` L414 to L425), a sharpness metric (`RoomCropGen.swift`) and a host test
  runner (`modules/capabilities/tests/run-host-tests.sh`). The review still described them as present only on that
  branch.
- **Model upload:** `upload.ts` posts `model.usdz` with a raw `XMLHttpRequest` (multipart field `file`, 300 s timeout,
  one refresh on 401, recovery of an uncertain upload by size and the phone's clock, `products.api.ts` L25 to L29). No
  background upload. On the 202, and equally after a recovery, `acceptUpload` writes a receipt `{assetId, productId}`
  and then deletes the whole capture folder and the receipt key (`upload.ts` L26 to L36, `uploadReceipts.ts` L50 to
  L57). On the next visit `loadSaved` discards any capture that has a receipt (`ScanScreen.tsx` L81 to L87), and
  `readUploadReceipt` drops fields it does not know (`uploadReceipts.ts` L32 to L42).
- **Status screen:** polling stops at any status that is not a processing one (`polling.ts` L34). The screen accepts
  only the root's id and prints the rejection reason (`StatusScreen.tsx` L55 to L58, L69). The API returns
  `repairedAssetId` (`assets/vendor-assets.controller.ts` L239 to L240); mobile does not read it.
- **Worker (OC-07, owner decision D1):** for a partial scan the worker first stores `REJECTED` with `SCALE_MISMATCH`
  on the root (`pipeline.ts` L136 to L145), then runs the Blender analysis, then creates the repair child (L329 to
  L372). This happens only with `SCAN_REPAIR_VERSION=v2` (the default is `v1`, `config.ts` L48) and Blender on.
- **Evidence API (OC-05):** `POST /api/v1/vendor/products/:productId/capture-evidence`, multipart: `assetId` (the root
  scan) and 1 to 12 files in `frames` (`consentVersion` until 08a, which removed it), each a baseline JPEG of at most 2 MB and 25 megapixels; the
  server applies and strips the EXIF orientation and resizes to 1280 px. A newer upload for the same asset replaces
  the earlier set, so resending is safe. A rejected root that has a repair child stays eligible;
  `EVIDENCE_ASSET_INVALID` is only for a child or a non-scan id, and an approved child gives
  `EVIDENCE_ASSET_APPROVED`. The throttle is 10 a minute. Without the evidence bucket every upload answers 503
  `EVIDENCE_STORAGE_UNAVAILABLE`. The multipart interceptor allows 4 fields
  (`capture-evidence/evidence-frames.interceptor.ts` L18 to L27). `DELETE /api/v1/vendor/capture-evidence/:id` exists.
- **Consent on the server:** `GET /users/me` gives `objectCaptureConsent { required, latest }`
  (`users/users.controller.ts` L144). The evidence upload writes an `OBJECT_CAPTURE` consent row itself when none is
  active (`capture-evidence/capture-evidence.service.ts` L193 to L196), with no text hash and no check that the text
  is approved. There is no withdraw route for vendors. OC-08 part 4 changes all three.
- **Model upload route:** it has no `@Body()` today (`assets/vendor-assets.controller.ts` L150 to L160), so unknown
  form fields are ignored. The global validation pipe uses `enableImplicitConversion` and `forbidNonWhitelisted`
  (`main.ts` L31 to L36). Old apps and the web send only `file`.
- **Consent on mobile:** the room-scan consent is an i18n text with a version constant, a checkbox in the flow and a
  withdraw button on the settings index (`src/app/settings/index.tsx` L91 to L101). Only customers reach that screen:
  a vendor's More tab links to account, password and language (`src/account/RoleMore.tsx` L25 to L28) and never to the
  settings index.
- **M9's legal texts:** the mechanism (`packages/legal`, sha256 per text) is in the API. M9's mobile branch, now
  merged, does not import `@keyif/legal`, sends no `textSha256` and calls no grant route; its consent cards (M9-3c)
  are not built, and its plan for them is i18n strings plus a Jest hash guard (M9-3 sections 3.1 and 6.1), which
  differs from part 06b here. The package has only `tr` documents, no `OBJECT_CAPTURE` type
  (`packages/legal/src/types.ts` L1 to L6), and every document is a draft without an effective date. It is usable from
  Expo: a tsup `dist`, an exports map, no Node API at run time, 17 kB built with every text; `dist/` is gitignored, so
  the package must be built before Metro, Jest and tsc.
- **Missing on mobile:** a Markdown renderer, a hash library, a photo picker or camera dependency, a JPEG resize in
  JS.
- **Local storage:** object-capture folders have no age prune (room scans have one, `RoomScanStore.swift` L253).
  `list()` parses `meta.json` as `[String: String]` (`ObjectCaptureStore.swift` L87) and the bridge takes
  `[String: String]` (`CapabilitiesModule.swift` L138); a capture whose `meta.json` does not parse is never listed and
  never deleted. `canResumeCapture` compares only `vendorId` (`src/objectCapture/model.ts` L15 to L17), so a second
  user of the same vendor can resume the first user's capture.
- **Bridge:** `src/objectCapture/objectCapture.ts` L27 to L34 reports Object Capture as unsupported when any function
  of its list is missing from the native module.
- **Device tests:** D1 and D2 passed. D3 failed (Detect stayed disabled in low light); its fix is in the code
  (`CaptureUtilities.swift` L143 to L145) and was never retested on a device. D4 to D8 (reconstruction, preview,
  upload, approval, AR) and E1 to E5 (interruptions) were never run (`docs/tasks/mobile/M7-qa-status.md`).
- **Tests:** 112 Jest tests pass in the five `src/__tests__/objectCapture*` suites (run 2026-11-14). The Swift assert
  file for the pure helpers compiles `CaptureUtilities.swift` alone, so that file must stay Foundation-only.
- **Device builds:** `expo prebuild`, `xcodebuild -configuration Debug`, `devicectl install` (`docs/ops/mobile.md` L65
  to L82): a Debug dev client with a bundle-id override. There is no EAS, and free provisioning expires after 7 days.
  The module has no Expo config plugin; it is autolinked and the podspec compiles every file in `ios/`, so `#if DEBUG`
  is the only gate for probe code.
- **Account deletion:** M9's account deletion refuses every account that is not `END_USER`
  (`users/account-deletion.service.ts` L97 to L99), and only a `VENDOR_USER` can upload evidence.
- Android and iPhones without Object Capture get no card; there is no photo-route fallback yet (OC-10).

## Dark in production until

No vendor can grant `OBJECT_CAPTURE` in production before a non-draft text with an effective date is in the deployed
image (OC-08), and no frame can be stored before the evidence bucket exists (OC-05). Until both hold, consent, frame
selection, the evidence upload, the leave check and the judge's advice do nothing in production. `GET /users/me` says
so through two new fields, `objectCaptureConsent.enabled` and `objectCaptureConsent.grantable` (part 06e); the app
hides the consent step and skips frame selection when either is false. Fixed mode and the status screen's rule (06d)
do not depend on consent; they depend on the worker (06d-4). Development and the owner's own data are not affected.

## Parts

06a is the device work. 06b to 06e are built in code. 06f is named here and built later. Sub-parts (06c-1, 06d-4) are
the units the increments refer to.

### 06a. Device sessions: baseline and probes, then the final build

The owner's time is the scarce input, so each session is planned to give decisions and data, not only numbers. There
are two builds, each with its session:

1. **The probe build:** today's flow, plus the probes below under `#if DEBUG`. Session 1 runs the baseline and the
   probes.
2. **The final native build:** 06c and 06d as decided by session 1. Session 2 is the device run of the whole flow.

A build is made shortly before its session: free provisioning expires after 7 days.

**Baseline (session 1, the code as it is):** D3 to D8 and E1 to E5, in daylight and in evening light, on one small
object and one piece of furniture. E1 to E5 belong here because they exercise the path fixed mode falls back on.

**Probes (session 1):**

| Probe | What is done | What is recorded | What it decides |
| --- | --- | --- | --- |
| 0 (no code) | Object mode on a 2 m product that stands against a wall | Whether the session detects, boxes and auto-captures it at all; the `startDetecting()` result and the feedback codes | Whether object mode can be used for such products. If not, probes 1 and 2 are moot for them and probe 4 is run |
| 1 | `finish()` while `userCompletedScanPass` is false, at about 10, 25 and 50 shots; then reconstruct | The state sequence after `finish()`; `numberOfShotsTaken` against the files on disk; the model's bounds against the real size | The designed path of 06d; a first value for the Finish gate |
| 2 | `cancel()` early, keep `Images/`; reconstruct twice: with `checkpointDirectory = Snapshots` (as `ObjectReconstruction.swift` L62 does today) and with an empty directory | Shots against files on disk; whether the last file decodes; the file list of `Snapshots/` against a finished session's; whether the result is clipped to the detection box | The fallback path of 06d: whether a stopped session's images reconstruct, with which checkpoint setting, and whether the box survives a cancel |
| 3 | Reconstruct the same images with masking on and with masking off (can run on the Mac from the exported folder) | What the back, the top and the bottom look like in each | The masking setting; OC-07b-2, 07c and 07d wait for exactly this |
| 4 | iOS 18 area mode, in the same DEBUG build; run if probe 0 or probe 1 fails | The review names no record for it; it must confirm statement 5 at the end: capture starts from `ready` without detection, and the images reconstruct with masking off | Whether 06d has to move to area mode. It is in this build because deferring it risks one more owner session |
| 5 | 80 thumbnail decodes plus 10 full decodes of session images, once right after capture and once right after reconstruction | Time, peak `phys_footprint` (`capturePhysFootprint()` exists under DEBUG, `CaptureUtilities.swift` L281 to L292) and `thermalState` | Whether selection can run where 06c-1 puts it, and its constants |

**Data kept from session 1:** a DEBUG "keep raw images" switch, and an export of `Images/`, `Snapshots/` and
`model.usdz` of every run to the owner's data folder `capture-spike-data` (outside git). Today the images are deleted
on success, so without the switch the session would give numbers and no fixture. How the folders leave the phone is
not fixed by the review; it is chosen when the probe build is written and noted in the device log.

**Also recorded** (all in `OC-06-device-log.md`): what ran and what failed; timings, the image count and the folder
size of each run; the file names and their order in `Images/`; the HEIC pixel size, orientation tag, colour profile
and embedded thumbnail; bytes per image; reconstruction time per image count; minutes from the end of capture to the
202; shots per arc walked (for the Finish gate). From the exported folders, after the session: whether the sharpest
pick of 06c-1 differs from the even pick, and the sizes of the encoded frames.

**Probe hygiene:**

- Probe code follows the P3-1 pattern: registration only under DEBUG (`CapabilitiesModule.swift` L219 to L234) and a
  source guard test like `modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py`.
- Dev routes are customer-only (`src/app/_layout.tsx` L91), so the probes are reached through `__DEV__` options inside
  the vendor flow.
- Probe 1 is written as the first draft of `objectCaptureControls` (test seams below), so it is not thrown away.

**Device run (session 2, the final build):** D3 to D8 again, plus:

| Check | What must be seen |
| --- | --- |
| F1 | Consent declined: the scan works, no frame is selected, nothing but the model leaves the phone |
| F2 | Frames arrive at the server: count, size, upright, no EXIF, colours not washed out against the source |
| F3 | Withdrawal in the More tab removes the frames on the server and on the phone |
| F4 | Fixed mode finishes after a partial orbit of a sofa against a wall, and of a matte wardrobe as the stress case (the plan sends wardrobes to the photo route, section 5) |
| F5 | That model reaches admin review as a repair child, and the phone shows "being completed" and then the child's state (worker on `v2`, Blender on) |
| F6 | Airplane mode during the evidence upload: the frames go out after the app returns to the foreground |

### 06b. Consent (OC-08 part 4, followed exactly)

**Server (OC-08 part 4, increment 08a; not repeated here):** one write path, M9's grant. `packages/legal` gains the
type `OBJECT_CAPTURE` with `documents/object_capture/tr/v1.md` and an `en` document. The routes are under
`vendor/consents/object-capture`: grant behind the approved-vendor guard, withdraw for the role alone. Withdrawal
expires that user's evidence sets (not the vendor's, as rev 1 said). The evidence upload requires an active row of an
accepted version and never writes one.

**Mobile: one module, `src/legal/`,** that M9's own consent cards (M9-3c) can reuse. When it is built, M9-3 records
that it replaces that spec's plan of i18n strings plus a hash guard. It holds:

- the document lookup from `@keyif/legal`: by type and locale, falling back to `tr` when the locale has no document,
  and returning the text, its version, the locale of the entry found and that entry's `sha256` from the package's
  index. The hash the app sends is the index's hash of the entry it rendered; mobile adds no hash library;
- a small Markdown renderer for what the documents use;
- the consent card: the text, a checkbox, the grant button, and "continue without" as an equal choice;
- grant and withdraw calls that take the route as a parameter (here `vendor/consents/object-capture`). The grant sends
  the text's version, sha256 and locale.

Mobile gains the dependency `@keyif/legal`; the package is built before Metro, Jest and tsc. Serving the text from the
server is not needed. This is JavaScript only: no native rebuild.

**In the scan flow:**

- The consent step is shown before the first scan, and again when the server's required version is above the version
  the user granted. It is shown only when `enabled` and `grantable` are both true.
- Consent is per user, not per vendor account. A grant lives on the server. A decline can only be remembered on the
  phone, keyed by user id and text version, so a new version asks again.
- Declining is not an error: the scan works, no frames are selected, no frames leave the phone, no AI check is made.
- The user id and the version of the consent are recorded with the frames (`meta.json`, and later the upload receipt).
  The app sends frames only when the signed-in user is that user and that user's consent is still active. A second
  user of the same vendor who resumes the capture uploads the model without frames, and the frames are deleted
  (06c-2).

**Withdrawal:** the vendor's More tab (`RoleMore.tsx`) gains the row "scan photos" with the state and a withdraw
button. The row is shown when the feature is on or the user holds an active grant, so that a grant can always be taken
back (OC-08 lets a suspended vendor withdraw too). Withdrawing calls the route and deletes every `Evidence/` folder
and pending evidence receipt on the phone that was recorded for this user.

**Evidence upload fields:** under OC-08 part 4 the text's sha256 and locale travel with the grant, never with the
frames. The review's note that adding them to the evidence multipart would reach the interceptor's cap of 4 fields
therefore does not arise. Since 08a the route takes `assetId` and `frames` only: it requires the
user's current grant and records its version itself; a client that still sends `consentVersion` gets 400.

### 06c. Evidence frames

**Limits (review, open question 2):** the server's store stays at 1280 px. The phone sends at most 1600 px on the long
side at JPEG quality about 0.9, as headroom: `EVIDENCE_MAX_EDGE` can then change later without an app release. The
store is raised only if OC-08's judge is measured to do better with more.

#### 06c-1. Selection (native, `ObjectCaptureEvidence.swift`)

**When.** At the start of the reconstruction's `run()`, before `PhotogrammetrySession` is created and off the main
actor, when JS asked for frames in this call and `Evidence/` is absent. JS asks only when the signed-in user's consent
is active and `enabled` and `grantable` are true; the call carries the user id and consent version, which are written
to `meta.json`. Rev 1 selected after the reconstruction; that was inside `finish()` of a `@MainActor` class, at the
phone's hottest moment, and a kill at that point would have repeated the whole reconstruction of 3 to 8 minutes.
Selecting first also gives frames to every resumed capture that still has its images.

**Failure.** Frames are written to `Evidence.tmp` and the folder is renamed to `Evidence` at the end; a leftover
`Evidence.tmp` is removed before a new selection. Any error gives zero frames and never a failed scan.

**Steps:**

1. List `Images/` in capture order (`orderCaptureImages`; the file naming is not known until 06a records it).
2. Cut the list into N equal runs (N = 10; all images when there are fewer than 10).
3. In each run take at most 8 evenly spaced candidates and pick the sharpest: the variance of a Laplacian over a
   greyscale copy of 320 px, computed by a plain Swift loop over a grey buffer (host-testable), not Core Image. A
   candidate that cannot be scored is skipped; a tie goes to the middle. This bounds the work to at most 80 small
   decodes and 10 full ones, whatever the image count.
4. Write each pick upright (orientation applied to the pixels), at most 1600 px on its long side, drawn into an sRGB
   context, as a baseline JPEG at quality about 0.9 without metadata, to `Evidence/00.jpg` to `09.jpg`. The encoder is
   M9's `roomCropJPEG`; no second encoder is written. sRGB matters because the session's images are probably
   Display P3: an untagged P3 image would reach the judge desaturated, and the judge reads these frames for colour
   (owner rule 9).
5. A file above 2 MB is written once more at 1280 px and dropped if it is still above. The review found the rule
   cannot trigger at 1600 px and quality 0.8; at 0.9 the sizes are read from 06a's exported images.

Slots `10.jpg` and `11.jpg` are never filled by selection. They are reserved for a requested close-up (06c-3).

**Decided by 06a:** whether the sharpness pick is kept. At 320 px a blur under about 12 source pixels is invisible. If
the pick does not differ from the even pick on 06a's folders, it is dropped and the middle candidate of each run is
taken. Probe 5 decides whether N, the 8 candidates and the place in `run()` stand.

`removeRawImages` runs as today. `Evidence/` inherits the capture folder's backup exclusion (a platform statement,
listed at the end).

#### 06c-2. Upload (`evidenceUpload.ts`)

After the model upload is accepted (the 202, or the recovery of an uncertain upload) the frames are posted to the
evidence route. The scan's success never depends on it. The states, what is persisted and the retry rules are in the
section "Upload state machine" below. What changes in today's code:

- `acceptUpload` writes an extended receipt first and no longer deletes the folder when frames are waiting.
- `readUploadReceipt` keeps the new fields and still reads an old `{assetId, productId}` receipt.
- A new native call trims a capture to its evidence: it deletes everything in the folder except `Evidence/` and
  `meta.json`.
- `listObjectCaptures` returns `evidenceCount`, and `loadSaved` resumes the evidence upload of a capture that has a
  receipt and frames, where today it discards the capture.
- The upload resumes when the app comes to the foreground, on the status screen and on the scan screen. JS networking
  stops when the app is suspended, so a retry inside the scan screen alone is not enough.
- When frames could finally not be sent, the status screen shows one quiet line ("reference photos were not sent").

Request rules: fields are appended before files, no Content-Type header is set by hand, and the request has an XHR
timeout. Twelve files need no special handling; the body is assembled in memory on iOS (about 5 MB typical, 24 MB at
worst). The route's throttle is 10 a minute and retries count against it.

**Late evidence and the judge.** Frames can arrive after the worker has finished, and after a suspended app returns.
OC-08 rev 2 covers the server's side: its runner enrols by polling for assets that have a live evidence set and no
judgement for that set (with its other conditions), so frames that arrive late are picked up by a later poll. The end
state `SKIPPED/NO_EVIDENCE` that the review's M7 describes no longer exists there.

#### 06c-3. Leave check (owned here together with OC-08d)

Rev 1 and OC-08 each left this to the other. OC-08 part 3 fixes what it is: after a shoot and before the vendor walks
away, the selected frames are checked for missing sides and blur by `capture-precheck` and answered with advice codes.
OC-08d fixes the route, its request and its limits. This part fixes the phone's side:

- The check is asked for after the evidence upload answers 201, while the vendor is on the status screen. Frames exist
  only with consent, so only a consenting user ever asks for it.
- `Evidence/` and the receipt are kept until the leave check is answered. Rev 1 deleted the frames at the 201, which
  left nothing to add a close-up to. "Answered" means an answer, a final error, or the 7-day limit of the state
  machine. *Deferred to 06f (as built, 2026-11-15):* the check reads the frames the server holds, so the phone still
  discards them at the 201; keeping them matters only for a close-up re-send, which needs 06f's camera.
- The advice is shown with the `captureAdvice.*` keys (06c-4). A leave check never blocks or fails a scan: on any
  error (4xx, 5xx, a network error, a timeout) and for `readable: false` the screen shows nothing and goes on. An
  empty advice list shows nothing either: there is no "nothing to add" sentence (OC-00 rule 25; OC-08 owner
  question 4 (b)).

**As built (2026-11-15).** `objectCapture/leaveCheck.api.ts` and the status screen:

- When the evidence upload of the asset the status screen shows answers 201 in this app session
  (`useEvidenceOutbox(assetId) === 'sent'`), the screen calls `POST /api/v1/vendor/products/:productId/capture-leave-check`
  with `{ assetId }`. One call per asset per app session (a module-level map), whatever it answered, so a remount or a
  refocus does not bill again; the scan's 3 checks are left for close-ups.
- 60 s timeout with abort (the server's worst case is a few seconds of lease retries plus a 30 s call).
- Shown only for `readable: true`: `captureAdviceListOf`, then `captureAdviceParts` with `i18n.exists`. Codes this
  build does not know are left out, and so is an entry without a sentence. The entries go in a card above the
  judge's, with the same title ("Çekim önerileri"), the part label ("Bölüm: …") and the "decides" line, and no band
  or "none" line. Nothing waits for it: Done and the panel button work throughout.
- Not changed: the folder and receipt are still discarded at the 201 (the check reads the frames the server holds, so
  it needs nothing on the phone). Keeping `Evidence/` until the answer matters only for a close-up re-send, which
  needs 06f; until then `TAKE_CLOSEUP` is shown as text.
- Limits that need the owner or a device: the advice appears on the status screen, which the vendor reaches right
  after the upload, but only once the evidence upload (up to 2 tries, 120 s each) and the check (seconds to 30 s) are
  done; a vendor who taps Done first sees nothing, and there is no later place that shows it. The card has the
  judge card's title, so when both show there are two cards called "Çekim önerileri"; a heading of its own would be
  new wording for the owner.
- **Close-up.** A close-up taken on request is written to slot 10 or 11, and the whole set (the selected frames plus
  the close-ups) is sent again; the server replaces the asset's earlier set. Taking the photo needs a camera or a
  picker, which mobile gets only with 06f's native rebuild. Until then a close-up request is shown as text.

Resolved in OC-08d (OC-08 §3a): the leave check asks for a close-up with its own `TAKE_CLOSEUP` (with a part) and
reports blur with `SHOOT_BLURRED`, both in the shared list with sentences the owner approved (OC-00 rule 25 (b)).

#### 06c-4. Advice on the status screen (with OC-08b-2)

OC-08 part 1 gives the vendor's projection of a judgement on the asset: `aiReview` is null when no judgement is
expected, `{ status: 'PENDING' }` as soon as one is, and `{ status, advice }` from the newest finished one; it is gone
once the asset is approved. It carries no score, flaw or note.

- The status screen reads `aiReview` of the asset it shows (the repair child, once 06d-4 follows it).
- While `aiReview.status` is `PENDING` the screen keeps polling past `ADMIN_REVIEW`, within its existing poll limit;
  today polling stops there. What the screen says while it waits is copy for 08b-2 and OC-09; this part requires only
  that polling continues.
- Each advice entry `{ code, part }` is shown through the new `captureAdviceText`, from the shared code list of OC-08
  (one `as const` list in a package that API, web and mobile import). Mobile adds `captureAdvice.<CODE>` in `tr` and
  `en` for every code, and the test OC-08 names checks that. A code the app does not know is left out; it must not
  fall through to the existing reason text, which would print "failed validation".
- Advice is text. Acting on it is a new shoot; `USE_PHOTO_ROUTE` names a route that is not on the phone until OC-10.

This part is built with OC-08b-2, which waits for the owner's two answers there.

### 06d. Fixed-product mode

**Design order (review, open question 3).** The designed path is the session's own `finish()` while it is `capturing`:
the gate is the app's own, `finish()` is the documented end that flushes writes, the path behind it is already
implemented, and the change is the gate. Stopping the session and reconstructing from the kept images is the fallback.
It is the same code path as today's interruption resume, which has to work in any case. Both are probed on the device
first (probes 1 and 2); which one ships is not known before that.

#### 06d-1. The choice and what is stored

- On the tips step: a switch "the product stays where it is", and under it a second one, "it stands against a wall",
  offered only when the first is on.
- Both go into `meta.json` **as strings**: `captureMode` (`ORBIT` or `FIXED`) and `againstWall` (`true` or `false`,
  only with `FIXED`). A JSON boolean would make `list()` fail to parse the file, the capture would vanish from the
  list and its files would become unreachable. A third string, `sessionEnd` (`finish` or `stop`), records how the
  session ended, so that a resumed reconstruction picks the right configuration.
- `listObjectCaptures` returns `captureMode` and `againstWall`.
- Both are sent with the model upload as form fields (06e). The phone always sends `captureMode`, `ORBIT` included;
  null on the server then means "not a phone capture".
- The pre-check's advice `AGAINST_WALL_USE_FIXED_MODE` preselects the switches when it is known. That needs the
  pre-check screen, so it arrives with 06f.

#### 06d-2. Capturing

- In fixed mode the flip control is hidden and the hints say "walk as far around as you can".
- **Finish** is enabled after a minimum number of images instead of a completed pass. The number is passed from JS. 25
  is rev 1's value and a floor, not a measure of coverage; it is calibrated in 06a against shots per arc.
- **Second pass.** A new pass is reachable only after a completed pass. The review offers two answers: allow it in
  fixed mode, or make the hint say "repeat low and high". This revision takes the hint, which needs no session
  behaviour to be proven; a new pass in fixed mode is not built.
- The control logic is one pure function, `objectCaptureControls`, so that it is tested on the host. The Finish gate
  is SwiftUI; Jest cannot cover it.
- **Ordering and masking.** Reconstruction keeps `.sequential` and `isObjectMaskingEnabled = true` for object mode. A
  session cannot reach `capturing` without the detection box, and the box is what keeps wall and floor out (a platform
  statement). OC-07's wall-fused top and bottom came from Mac runs without box or masking. Masking goes off only if
  06d moves to area mode. Not known, and decided by probes 2 and 3: whether the box survives a cancel, and whether it
  lives in the images or in `Snapshots/`.

**If the fallback is needed (a wanted stop).** Today the vendor's Cancel ends as `CANCELLED` and deletes the folder,
and a session that fails can end as `CAPTURE_FAILED`, which deletes it too. For a stop that fixed mode wants:

- a `stopRequested` flag is set together with `finishRequested`, so that a second Cancel cannot turn the stop into a
  discard;
- in the `.failed` branch the session ends with `terminal(nil)` when the stop was requested: the outcome is success
  and `shouldDiscardObjectCapture` needs no new case;
- the minimum is checked against the files on disk after the session is released, not against `numberOfShotsTaken`;
- the stop is recorded in `meta.json` (`sessionEnd = stop`), and reconstruction then runs as it does for an
  interrupted capture, with the checkpoint setting probe 2 found to work.

#### 06d-3. Review

The preview stated that the back and the unseen sides would be closed on the server. That sentence was true only under
the precondition of 06d-4, and not for a side the reconstruction closed by itself (OC-07 07e). The phone's two texts
were changed (owner-approved 2026-11-15) and no longer promise it:

- `objectCapture.flow.tips.server`: "Ürünü çevirme. Ulaşamadığın taraflar modelde tahmin edilir ve doğru
  çıkmayabilir; ulaşabildiğin her tarafı çek." / "Do not flip the product. Sides you cannot reach are guessed in the
  model and may not be right; shoot every side you can reach."
- `objectCapture.native.finishAnytime`: "Ulaşabildiğin kadar dolaş; çekmediğin taraflar modelde doğru çıkmayabilir.
  İstediğin zaman Bitir." / "Walk as far round as you can; sides you did not shoot may not be right in the model.
  Finish whenever you like."

#### 06d-4. The status screen follows a rejected root to its repair child

Without this, a fixed-mode scan ends on a red rejection in the app: the worker rejects the root with `SCALE_MISMATCH`
before it makes the child, the screen stops polling at the rejection and prints the reason. The Review step would
promise a closed back and the vendor would read "rejected, size mismatch".

**Precondition:** a worker with `SCAN_REPAIR_VERSION=v2` and Blender on. With `v1`, or with Blender off, no child is
made and every partial scan ends as today's rejection. The app cannot see this setting, so fixed mode is released to
vendors only where the precondition holds.

**Rule:**

1. The root is polled as today.
2. A root in `REJECTED` whose reason is the worker's issue list with `SCALE_MISMATCH` as its only issue is shown as
   "being completed", not as a rejection. An admin's free-text rejection, or any other or additional issue, is shown
   as today.
3. The screen keeps polling the root for `repairedAssetId` for a bounded time: the screen's existing poll limit,
   unless the minutes measured in 06a show the server needs longer.
4. When `repairedAssetId` appears, the screen follows the child: it polls the child, shows the child's state as it
   shows any asset's, and reads `aiReview` from it (06c-4). The screen's check that every answer carries the root's id
   is relaxed for this one id.
5. When the time runs out without a child, the root's rejection is shown as today.

A real size mismatch therefore reads "being completed" until the time runs out. Unit errors do not: the worker rejects
them without the analysis. The rule is kept as a pure function beside `polling.ts` so that Jest covers it.

### 06e. Server changes that belong here

**1. `captureMode` and `againstWall` on the model upload** (`POST vendor/products/:productId/assets/upload`):

- Two nullable columns on the asset, one additive migration, and a database CHECK that `against_wall` is null unless
  `capture_mode` is `FIXED`.
- `captureMode` is `ORBIT` or `FIXED`. The phone always sends one; null means "not a phone capture" (the web's upload,
  a ready file). OC-08 can use that to leave a vendor's own files unjudged.
- **Requirement: the boolean is transformed explicitly.** With `enableImplicitConversion` a multipart
  `againstWall=false` becomes `true`. The DTO accepts exactly the strings `true` and `false` and maps them itself; a
  test posts `false` and reads `false` back.
- **Requirement: unknown fields.** The route has no body DTO today and ignores unknown fields. Once it has one,
  `forbidNonWhitelisted` turns every unknown field into a 400. So the DTO lists every field this item sends, a test
  fixes the 400 for an unknown field, and from then on a new form field is deployed on the server before any app sends
  it.
- `againstWall` without `captureMode=FIXED` is a 400 from the DTO, not an error from the CHECK.
- Compatibility holds both ways: old apps and the web send only `file`, and an older server ignores the new fields.
- **Admins.** Under D1 admins see only the child, and the worker's child insert copies no new column.
  `assetReviewResponse` resolves the hint from the root, so the review of a child carries it. Showing it is OC-09's
  screen.
- **Worker.** It reads the two values in `getScanTarget` from the row (`db.ts` L118 to L131), never from the queue. It
  may use them to restrict (an `ORBIT` scan with a large opening is a failed scan, not a missing back), to record
  guessed faces, to inform the judge's prompt and to choose the vendor's message. It never relaxes a geometry guard,
  the unit-error check or the width and height rule because of them, and it never chooses the yaw from them. Nothing
  consumes the hint until OC-07b-2; this item stores it and reads it, nothing more.
- Optional, in the same migration: a `clientCaptureId` field, which would make the recovery of an uncertain upload
  exact (today it matches on size and the phone's clock). Not part of the first pass unless the orchestrator takes it.

**2. `objectCaptureConsent.enabled` and `.grantable` on `GET /users/me`** (built with 08a). `enabled` is false while
evidence storage is off for the API (no bucket, or OC-05's boot probe failed). `grantable` is false while a grant of
the latest text would be refused (in production: a draft, or no effective date in the past). Without them the app
would show a consent step whose grant fails and select frames whose upload answers 503.

**Removed from rev 1's list:** the account-deletion item (see "Not here"), and the correction of the evidence route's
OpenAPI summary, which is already done in code. `DELETE vendor/capture-evidence/:id` is not used by the phone.

### 06f. Mobile pre-check screen (a later increment)

OC-08 part 2 hands its user interface on the phone to this spec: before a shoot, one or two photos are sent to
`POST vendor/products/:productId/capture-precheck`, and the answer (a route and advice codes) is shown with the
`captureAdvice.*` keys. It requires the user's consent and never blocks a shoot. It needs a photo picker or a camera
and a JPEG resize; mobile has neither, so it costs a native rebuild. It is its own increment after the first pass of
this item, and is specified in a revision of this file when OC-08c exists. Two things above wait for it: preselecting
the fixed-mode switches from `AGAINST_WALL_USE_FIXED_MODE` (06d-1), and taking a requested close-up (06c-3).

## Upload state machine

One capture moves through these states. The names are the receipt's, not the screen's.

| State | On disk | AsyncStorage |
| --- | --- | --- |
| `MODEL_READY` | `Models/`, `Evidence/` (0 to 12 frames), `meta.json` | nothing |
| `MODEL_UNCERTAIN` | the same | the uncertain-upload key with `startedAt`, as today |
| `EVIDENCE_PENDING` | `Evidence/`, `meta.json` (trimmed) | the receipt `{assetId, productId, evidence: {state, attempts, firstAt, userId, consentVersion, sha, locale}}` |
| `DONE` | nothing | nothing |

The receipt's `sha` and `locale` are in the review's table. Under OC-08 part 4 they are not sent with the frames
(06b); they are kept only as a record of the text the user saw.

| From | Event | Then |
| --- | --- | --- |
| `MODEL_READY`, `MODEL_UNCERTAIN` | 202, or a recovered upload; frames present and the signed-in user is the consenting user | write the receipt first, then the evidence upload: two tries within about 30 s |
| the evidence upload | 201, or a final answer | discard the folder and the receipt: `DONE` (with 06c-3's close-up re-send, deferred to 06f: once the leave check is answered) |
| the evidence upload | a retryable answer after the tries | trim to evidence: `EVIDENCE_PENDING` |
| `EVIDENCE_PENDING` | app foreground, status screen, scan screen | try again |
| `EVIDENCE_PENDING` | 7 days after `firstAt` | delete: `DONE` |
| any | the vendor discards the capture, the user withdraws consent, or a different user is signed in | delete the frames and the evidence part of the receipt |
| `MODEL_READY`, `MODEL_UNCERTAIN` | 202 with zero frames, or without consent | today's path, unchanged: `DONE` |

In `MODEL_READY` a different signed-in user of the same vendor loses only `Evidence/`; the model stays resumable, as
today.

**The server's answers, in three classes:**

| Class | Answers | The phone |
| --- | --- | --- |
| Retry now | a network error, 429, 503 `EVIDENCE_BUSY` | the second try; then `EVIDENCE_PENDING` |
| Retry later | 503 `EVIDENCE_STORAGE_UNAVAILABLE` | `EVIDENCE_PENDING` at once |
| Final | every 400, 403, 404, 409 (`EVIDENCE_EXPIRED` included) and 413: among them `EVIDENCE_ASSET_APPROVED`, `EVIDENCE_ASSET_INVALID`, `OBJECT_CAPTURE_CONSENT_*`, `EVIDENCE_LIMIT` | delete the local frames: `DONE` |

A 401 is not in the review's classes; it takes the model upload's existing rule (one refresh, then a network error). A
root that the worker rejected and that has a repair child is still a valid target, so a fixed-mode scan's frames are
accepted after the rejection of 06d-4.

**Local retention:**

- Object-capture folders older than 14 days are pruned when captures are listed (room scans already have an age
  prune). The prune also removes a folder whose `meta.json` does not parse.
- Pending evidence is deleted 7 days after its first attempt.
- Frames are deleted on withdrawal (those recorded for the withdrawing user) and when another user signs in.

## Test seams and what cannot be tested without a device

### Pure functions (the seams)

| Function | Where | What it fixes |
| --- | --- | --- |
| `evidenceRuns(count, runs)` | `CaptureUtilities.swift` | the N equal runs |
| `evidenceCandidates(run, max)` | `CaptureUtilities.swift` | at most 8 evenly spaced candidates |
| `pickSharpest(scores)` | `CaptureUtilities.swift` | tolerant of missing scores; a tie goes to the middle |
| `laplacianVariance(grey, w, h)` | `CaptureUtilities.swift` | the sharpness score on a grey buffer |
| `evidenceTargetSize(w, h, maxEdge)` | `CaptureUtilities.swift` | the 1600 px rule |
| `orderCaptureImages(names, dates)` | `CaptureUtilities.swift` | capture order |
| `objectCaptureControls(mode, phase, passComplete, shots, minShots, paused, flippable)` | `CaptureUtilities.swift` | Finish, flip and hints in both modes |
| `evidenceOutcome(status, code)` | JS | the three classes |
| `nextEvidenceState(state, event)` | JS | the state machine |

`CaptureUtilities.swift` is compiled alone by the host test, so these stay Foundation-only; the ImageIO code lives in
`ObjectCaptureEvidence.swift`.

### Bridge contract (review M12)

- The list of functions in `objectCapture.ts` that decides "supported" does not grow. A new native function is checked
  on its own, where it is used. Otherwise a phone whose dev client is older than the Metro bundle loses the vendor
  card.
- A feature that needs a new argument gets a new native function instead: an older native module cannot be asked
  whether it understands an argument. With an older dev client the flow behaves as today: no frames, no fixed mode.
- Result shapes: a reconstruction that selected frames returns `evidence: [{ uri, bytes }]` (empty when none); a
  listed capture carries `evidenceCount`, and `captureMode` and `againstWall` in its `meta`. `meta` stays
  `[String: String]`.
- New native calls of this item: reconstruction with frame selection (06c-1), trim to evidence (06c-2), capture with
  fixed-mode options (06d), and the DEBUG probes of 06a.

### Tested without a device

- Swift host asserts for the seams, through M9's `run-host-tests.sh`.
- A host ImageIO test of the encoder on macOS. Its output JPEG is fed to `processFrame` in the API spec, and an assert
  checks that it has no orientation tag.
- Jest: consent states, the `src/legal/` lookup and renderer, the outcome mapping, the state machine, the tips
  switches, the status screen's rule (06d-4) and the advice text.
- API e2e: the consent routes (08a), `enabled` and `grantable`, the upload DTO (the `false` case, the unknown field,
  an old client that sends only `file`), the CHECK, the admin response of a child.
- Worker: `getScanTarget` returns the two values.

### Not testable without a device

The session's behaviour, the real properties of its HEIC files, timing, memory, thermal state, and React Native's
multipart upload: those are 06a's probes and the device run.

## Increments and order

| Step | What | Needs |
| --- | --- | --- |
| 1 | 08a and 06b: the consent API with `enabled` and `grantable`, `src/legal/`, the consent step, the More tab row | JS and API only, no rebuild |
| 2 | 06e: the two fields on the model upload, the migration, the admin response, the worker's read | API and worker |
| 3 | 06c-2: the evidence upload and its state machine, against a native stub | JS only |
| 4 | The pure Swift helpers with their host tests | no device |
| 5 | 06d-4: the status screen follows the repair child | JS only; a dev worker on `v2` with Blender to see it |
| 6 | The probe build | a native build |
| 7 | **Device session 1:** baseline, probes 0 to 5, exports | the owner and the phone |
| 8 | 06d's final path (finish or stop) and the Finish gate's value; 06c-1's native code with the constants session 1 fixed; trim to evidence and the local prune; the final native build | session 1's results |
| 9 | **Device session 2:** D3 to D8 and F1 to F6 | the owner and the phone |
| 10 | 06c-4 with OC-08b-2; 06c-3 with OC-08d; 06f after OC-08c | OC-08 |

Steps 1 to 6 are built and tested without the owner. Step 8 waits for session 1. 06b's JavaScript and the API work do
not depend on M9's mobile branch. The native work of 06c does: it starts only on a branch that contains that merge
(the case since 2026-11-14) and reuses M9's encoder and host test runner.

**Smallest end-to-end slice for a wardrobe against a wall:** probe 1 promoted (the fixed switch, Finish after N
images), the status screen of 06d-4, and a dev worker on `v2` with Blender. No consent, no frames, no API change; the
hint is not consumed yet. If `finish()` works before a completed pass, session 1 is that run.

## Not here

- The photo route on Android and non-LiDAR iPhones (OC-10).
- Background upload; any change to room capture.
- iOS 18 area mode as a shipped path. It is probed in 06a (probe 4); adopting it is a revision of 06d.
- Expiring a user's evidence on account deletion. M9's account deletion refuses vendor accounts, so the case cannot
  occur; it is a matter for vendor offboarding.
- The server side of the pre-check, the leave check and the judge (OC-08); any web or admin screen (OC-09).
- Any use of the fixed-mode hint by the worker (OC-07b-2).
- A stored frame size above 1280 px.
- A new scan pass in fixed mode.

## For the owner

1. **The consent text.** Its content was agreed on 2026-11-13. The draft of `object_capture/tr/v1.md` is put before
   the owner in 06b, and the owner approves its wording. The text leaves draft, and so becomes grantable in
   production, only with an effective date; the legal package and M9-3 tie that step to the lawyer's written approval
   for every document. This spec applies the same rule to this text. If the owner wants a different approver for it,
   that is the owner's decision and is recorded here.
2. **Two device sessions** with the owner's iPhone. Session 1 (the probe build): the baseline, probes 0 to 5 and the
   exports; it needs one small object, one piece of furniture, a product of about 2 m that stands against a wall,
   daylight and evening light. Session 2 (the final build): D3 to D8 and F1 to F6; it needs a sofa against a wall and
   a matte wardrobe.
3. **Settings only the owner switches:** the worker on `SCAN_REPAIR_VERSION=v2` with Blender on wherever fixed mode is
   offered (06d-4), and the evidence bucket with its own token (OC-05), where it does not exist yet.

## Statements that rest on platform knowledge

These come from the reviewer's knowledge of Apple's and React Native's behaviour, not from this repository (section 10
of the review). 06a confirms them or the design changes.

| # | Statement | Settled by |
| --- | --- | --- |
| 1 | `finish()` works in `capturing` without a completed pass. Apple's sample lets the user finish early with a minimum of 10 images | probe 1 |
| 2 | `cancel()` ends in `.failed`; whether image writes in flight are flushed is undocumented | probe 2 |
| 3 | Whether `Snapshots/` of an unfinished session is valid for `PhotogrammetrySession`, and whether an invalid one is ignored or fails, is undocumented | probe 2 |
| 4 | The detection box limits reconstruction when masking is on; where the box is stored is unknown | probes 2 and 3 |
| 5 | Area mode (iOS 18) starts capturing from `ready` without detection, has no pass dial, and is reconstructed with masking off | probe 4 |
| 6 | Object-mode detection of a 2 m product standing against a wall may fail | probe 0 |
| 7 | Session images are HEIC with depth, probably Display P3, with an orientation tag; the file naming is unknown | the records of session 1 |
| 8 | HEIC has no cheap reduced-size decode; a 12 MP decode takes tens of milliseconds and about 48 MB for a moment | probe 5 |
| 9 | `CGImageDestination` writes baseline JPEG by default | the host encoder test and `processFrame`; F2 |
| 10 | A directory excluded from backup excludes its children | no probe in the list; session 1 notes how it was checked, or it stays unconfirmed |
| 11 | sharp converts to sRGB when it drops a profile | not relied on once the phone writes sRGB (06c-1) |
| 12 | React Native on iOS builds multipart bodies in memory and stops JS networking when the app is suspended | F2 and F6 |
| 13 | Vision input cost grows with pixel count | OC-08's instrument (08b-0), not the device |

## Architect review of rev 1 (2026-11-14)

Verdict: do not build from rev 1. Four blockers, none of which needed the device. B1: the frames were deleted before
they could be sent, because the 202 discards the capture folder and the only stored asset id (now the state machine
and the extended receipt). B2: a fixed-mode scan ended on a red rejection in the app (now 06d-4). B3: the evidence
upload could create and re-create consent by itself (now OC-08 part 4's single write path, and the consenting user
recorded with the frames). B4: the probe list could not de-risk fixed mode and the session would have produced no data
(now probes 0 to 5, the export and E1 to E5). The twelve majors, the minors, the answers to open questions 2 and 3 and
the evidence for every statement are in `OC-06-review-rev1.md`; all blockers and majors are taken into this revision.

## As built: the phone's open items (2026-11-15, not committed)

Only `apps/mobile` changed. No API, worker or package change was needed or made.

**A. Leave-check advice the vendor can still see later (06c-3).**

- `objectCapture/leaveAdvice.ts` keeps the last readable answer per asset in AsyncStorage, under
  `keyif.object-capture.leave-advice.<userId>.<productId>.<assetId>`. The value holds only `[{code, part?}]` and
  `checkedAt`. It is read back through `captureAdviceListOf`, so a code the build no longer knows is left out.
- An empty readable answer keeps nothing. Every kept answer drops the older answers of the same product.
- An error, a timeout or `readable: false` leaves the kept answer alone.
- The kept answer is cleared:
  - on sign-out or when the server ends the session (an authenticated user turns into a guest; an offline launch as a
    guest is not a sign-out);
  - for every other user, and after 7 days, at each housekeeping run (`useEvidenceHousekeeping`: sign-in and every
    return to the foreground);
  - on withdrawal (`purgeLocalEvidence`), for the user who withdrew;
  - when the status screen sees the asset (or its repair child) `VALIDATED`.
- Shown again in two places. Neither adds wording.
  - The asset's status screen: `useLeaveCheck` shows this session's answer, or else the kept one, and never asks
    again.
  - The tips step of the next scan of the same product. It is reached by the vendor panel's "3D tara" (`/vendor-scan`
    with `productId`) and by the picker. It uses the same card, without the "decides" line and without `TAKE_CLOSEUP`,
    since the frames of that scan are gone.
- After Done, nothing native leads back to an old asset's status screen. The tips step is where a vendor who left meets
  the advice. The web model page is out of scope.
- **Every cache is keyed by user and asset** (after a review of the committed `leaveCheck.api.ts`). The in-session
  `asked` and `answers` maps and the kept answer all carry the signed-in user's id. A second user in the same app session
  neither sees nor reuses the first user's check. Sign-out empties the maps (`forgetLeaveChecks`). An answer that lands
  after a sign-out is neither kept nor shown.
- **Not aborted on unmount, by decision.** A request that is running is not aborted when the screen goes. The check is
  billed either way, so its answer is kept rather than thrown away.
- Billing: one call per evidence set and app session. Nothing asks again after a restart, and a kept answer is never
  re-asked. The only second call is the close-up re-check below, which the server's cap of 3 per asset allows.

**B. 06d-4, the status screen follows a rejected root to its repair child.**

- `polling.ts` `repairFollowOf(root)` returns one of three results:
  - `follow` with the child id, for `REJECTED` whose structured reason has exactly one issue, `SCALE_MISMATCH`, and a
    `repairedAssetId` that is a UUID;
  - `completing`, for the same rejection without a child;
  - `show` for anything else, including an admin's free text and any other or additional issue.
- The screen polls the root. Once the root names its child, it polls `GET …/assets/:childId` instead. That route
  accepts any asset of the product (`vendor-assets.controller.ts` `one()`, checked). The id check accepts exactly that
  child.
- While `completing`, the root is polled further within the existing 10-minute limit.
- The child's state and its `aiReview` are shown like any asset's. The evidence upload and the leave check stay on the
  root, because the leave check route accepts roots only.
- When the limit passes without a child, the root's rejection is shown as before (rule 5).
- **Difference from the text:** "being completed" is told with the existing status line `status.VALIDATING`
  ("Modelin kontrol ediliyor" / "Checking your model") plus the spinner, with no reason shown. A sentence of its own
  would be new wording. It is proposed to the owner and not built.
- Polling already dropped an answer with a wrong id without counting a failure (the failure count is reset before
  `onAsset`). That is unchanged: such an answer is never shown and the screen keeps asking.
- **Fixed after the owner's test (2026-11-15).** A real size mismatch (a chair whose listing was not its size) read
  "Modelin kontrol ediliyor" for 6 to 7 minutes, because `completing` held for every size-only rejection without a
  child, although the worker had decided in 7 seconds that none would come. Now:
  - the worker marks its size check on the root (`sizeCheck`, OC-07 "the check's mark");
  - both vendor asset routes (`one()` and the list) answer `repair`: `CHILD` once a repair child exists, and for a
    root the worker rejected without one, `CHECKING` while the check runs, `NONE` otherwise (also for rows from
    before the mark and for an admin's rejection); null for a repair child and for a root in any other state. No
    internals leave the API; the routes declare no response schema in `openapi.json`, so the client is unchanged;
  - `repairFollowOf` gives `completing` only for `repair: 'CHECKING'`; with `NONE`, or no `repair` at all (an older
    server), the rejection and its reason show at once. The 10-minute limit stays as the bound of a mark left
    `RUNNING`.
- **While the screen waits** (the model processing, a repair check running, or tips still pending), one line under
  the status says that the vendor need not wait (`objectCapture.flow.noNeedToWait`, below). The result reaches the
  web panel's model page whether or not the screen stays open (status, reason, every version including a repair
  child, tips); "Web panelinde aç" on this screen opens that page. The leave check is asked only while this screen
  is open, as before.

**New sentence for the owner** (phone copy, "sen"):

| Key | tr | en | Where |
| --- | --- | --- | --- |
| `objectCapture.flow.noNeedToWait` | Beklemen gerekmiyor; sonucu daha sonra web panelinde görebilirsin. | You don't have to wait; you can see the result later in the web panel. | Status screen, while it waits |

**Cancel during the scan, fixed after the owner's test (2026-11-15).** The native "Vazgeç" asked "Taramayı silmek
istediğine emin misin?" only from 20 images on (the Finish threshold, `minShots`); below that it cancelled at once,
and a cancelled capture is always deleted (`shouldDiscardObjectCapture`). It now asks as soon as one image exists
(`objectCaptureCancelAsks`, `CaptureUtilities.swift`); with no image it leaves at once. Debug and Release behave the
same (no `#if DEBUG` on this path). Needs a new native build. The other cancel paths are unchanged: the app bar is
hidden while the native screen is up; "Vazgeç" while the model is built on the phone stops the build without asking
and keeps the photos (the scan is offered again under "Taramaya devam et"); "Vazgeç" during the upload stops the
upload and keeps the model; "Sil" on the review and resume steps deletes at once, as a deliberate delete.

**C. 06f, the pre-check screen, and the close-up re-send of 06c-3.**

- **Gate.** Three conditions must all hold:
  - inside the scan flow, which is reachable only where the scan is (iOS with Object Capture, an approved vendor);
  - consent state `granted`;
  - `phonePhotosEnabled()`: the build flag `EXPO_PUBLIC_OBJECT_CAPTURE_PRECHECK=1` (deliberately not `__DEV__`) and
    the native modules `ExponentImagePicker` and `ExpoImageManipulator` in the binary.

  With an older dev client the packages are never required, and the flow is as before.
- **Dependencies** (through `expo install`): `expo-image-picker ~57.0.21` (camera only, `launchCameraAsync`) and
  `expo-image-manipulator ~57.0.22` (upright JPEG, at most 1600 px, quality 0.85). The image picker's config plugin is
  not added, so its default English permission texts are not added either. The existing `NSCameraUsageDescription`
  covers the camera. No photo-library or microphone permission is used.
- **The step.** After a product is chosen, before the stored warning, the consent step and the tips:
  - AppBar title "Taramadan önce";
  - the shared hint `slotHint.FRONT`, then `slotHint.DIAGONAL_LEFT` for an optional second photo;
  - "Fotoğraf çek" (the existing `native.manualShot`), with at most 2 photos;
  - "Fotoğrafları kontrol et" (new);
  - the answer in the "Çekim önerileri" card: the route sentence (`captureRoute*`) and the advice with part labels,
    without the "decides" line;
  - "Devam et" (existing).
- **Going on.** "Devam et" goes on at any time; a late answer is dropped. A new answer with `scanWarning` leads to the
  existing "scan anyway" step with its blockers. Without a new answer, the stored warning decides as before.
- **Errors.** Any failure shows "Kontrol şu anda yapılamıyor." (new) and the scan goes on.
- **Not built.** Slot labels and "missing views" are not shown; they are the photo route's. The preselection of the
  fixed-mode switches from `AGAINST_WALL_USE_FIXED_MODE` (06d-1) is not built either, because the switches themselves
  do not exist on the phone yet.
- **Request** (`precheck.api.ts` `runPrecheck`): XHR multipart with 1 or 2 files in `photos` (`source` is left at its
  default, `PHOTOS`), a 45 s timeout, and one refresh on a 401. It never throws. The 2 MB limit is not measured on the
  phone: 1600 px at quality 0.85 is expected to stay well below it. A 413 shows the "not available" line.
- **Close-up (06c-3).** With the gate open, the status screen holds its asset's frames
  (`holdEvidenceForCloseUp`). At the 201 the receipt becomes `evidence.state = 'SENT'`, the folder is trimmed to
  `Evidence/` and kept. Under each `TAKE_CLOSEUP` entry (2 at most) there is a "Fotoğraf çek" button. "Fotoğrafları
  kontrol et" then calls `resendWithCloseUps`:
  - once, as the uploader, only while the grant is the same;
  - the kept frames, then the close-ups, 12 at most;
  - the frames on the phone are deleted afterwards, whatever the answer.

  After a 201 the leave check is asked a second time (round 2). The frames are deleted at the next outbox run once the
  check answers without a close-up request, the screen is left, or the app restarts (no hold).
- **Difference from the text:** the close-ups are not written to `Evidence/10.jpg` and `11.jpg`. They are sent from the
  app's cache after the kept frames, so their multipart names follow the frame count. Writing to the slots would need a
  native function. Without the gate, frames are deleted at the 201 as before.

**New sentences for the owner** (phone copy, "sen" register; neither is shown before the build flag is set):

| Key | tr | en | Where |
| --- | --- | --- | --- |
| `objectCapture.precheck.check` | Fotoğrafları kontrol et | Check the photos | Button on the pre-check step and under a close-up request |
| `objectCapture.precheck.unavailable` | Kontrol şu anda yapılamıyor. | The check is not available now. | Pre-check failure; close-up re-send failure |

Proposed and not built: a status line for 06d-4 rule 2, "Modelin sunucuda tamamlanıyor." / "Your model is being
completed on the server."

**The next native build must contain:**

- the two new modules, which autolink: `pod install` on prebuild;
- `EXPO_PUBLIC_OBJECT_CAPTURE_PRECHECK=1` in the bundle's environment, only once the owner has read the two sentences;
- for the leave check and the close-up: `CAPTURE_PRECHECK_ENABLED`, `CAPTURE_LEAVE_CHECK_ENABLED` and the version-2
  consent text on the server, as OC-08 says.

**Only a device can confirm:**

- the camera sheet, and the permission prompt with the existing text;
- that `manipulateAsync` writes an upright, baseline JPEG without EXIF and under 2 MB;
- multipart upload of cache-file URIs;
- that the hold keeps the frames on a real 201 timing (the screen must mount before the first evidence try answers);
- the close-up round trip against a live server;
- the 06d-4 child switch against a worker on `v2` with Blender on.

## As built: OC-00 rule 28 and the consent state (2026-11-15, night; not committed)

**A. The first model comes from the server (rule 28 a).**

- The review step no longer offers "Gerçek ölçekte önizle". It keeps the model size, "İncelemeye yükle" and "Kaydı sil".
- The status screen offers the same button (`objectCapture.flow.preview`, no new sentence) once the server is done. It
  opens the server's USDZ (`usdzUrl` of the vendor asset routes) through the existing AR path (`product/ar.ts`
  `viewInAR`). Only an `http(s)` link is opened. The native rules are unchanged:
  - https always passes;
  - http passes only for the host and port of `KeyifARAssetOrigin`, which `EXPO_PUBLIC_ASSET_URL` sets at build time;
  - the file is downloaded into the app's cache under the URL's hash and capped at `arMaxBytes`.
- Which file (`polling.ts` `scanPreviewOf`, `repairFollowOf`):
  - A root in `ADMIN_REVIEW` that has a repair child (`repairedAssetId`, from the checkpoint) is now followed to that
    child, like a size-rejected root (06d-4). The preview is the child's USDZ once the child is in review.
  - If that child ends `REJECTED` or `FAILED`, no repair was made. The screen reads the root again at once, shows the
    root (the model in review), offers the root's USDZ, and does not follow the child again.
  - A root in review without a child and without its USDZ is polled on silently within the existing 10-minute limit.
    The worker writes the review status, then makes the checkpoint child if there is one, and builds the root's USDZ
    last (`pipeline.ts` `processAsset`). So when the USDZ appears with no child named, no child is coming.
  - A rejected or failed version offers nothing. A rejected root has no public file: the worker stores only its
    normalised model's key, with no URL. Nothing is said on screen; the existing rejection text stands.
  - With Blender off, no USDZ is ever made, so no preview is offered and the screen polls until its limit.
- The phone still keeps its own model file until the upload succeeds; only the preview of it is gone. Native code is
  unchanged (the file-URL branch of `ARQuickLookPresentation` is now unused): **no new native build is needed**.

**B1. The listed size on the tips step (rule 28 b).**

- `GET vendor/products` items now carry `width`, `depth` and `height` (metres, as stored). The route declares no
  response schema, so the client is unchanged.
- The tips step ("Taramadan önce") shows the size in centimetres, as the web panel's size fields show it, above the
  tips, with one sentence. Nothing is shown when a dimension is missing or not above zero.
- The worker's limit is a ratio of 1.35 per axis against the better of the two footprint orientations (`glb.ts`
  `validateGlb`). With v2 and Blender on, a size-only mismatch of a shallow scan can still lead to a repair child. The
  sentence therefore says "çok farklıysa … reddedilebilir" and quotes no number.
- "Web panelinde aç" on the status screen opens the product's page (`/vendor/products/:id`, the size fields) when the
  shown rejection names `SCALE_MISMATCH`, and the model page otherwise.

**C2 on the phone.** `consent.ts` `currentObjectCaptureGrant` follows `objectCaptureConsent.scanFrames` when the server
sends it: only `CURRENT` counts. `OUTDATED` and `NONE` bring back the existing consent step. With them, frames of the old
grant are deleted (`'none'`, as for a missing grant). From a server without the field, the version check stands as
before. A grant just made sets `scanFrames: 'CURRENT'` in the cached account.

**New sentences for the owner** (phone copy, "sen"):

| Key | tr | en | Where |
| --- | --- | --- | --- |
| `objectCapture.flow.listedSize` | İlandaki ölçü: {{width}} × {{depth}} × {{height}} cm (genişlik × derinlik × yükseklik) | Listed size: {{width}} × {{depth}} × {{height}} cm (width × depth × height) | Tips step, above the tips |
| `objectCapture.flow.listedSizeCheck` | Ürünün ölçüsü bu değilse taramadan önce web panelinde düzelt; model ilandaki ölçüden çok farklıysa tarama reddedilebilir. | If this is not the product's size, correct it in the web panel before you scan; a scan whose model is far from the listed size may be rejected. | Under it |

Open for the owner: the review step's title "Modelini kontrol et" stays. With the preview gone, the step only shows the
model's file size.

**Only a device or a real server can confirm:**

- that the AR download of the server's USDZ opens: the URL host against `KeyifARAssetOrigin`, and the file size against
  `arMaxBytes`;
- the child switch for a root in review on a worker with the checkpoint on;
- how long the USDZ derivative takes after the review status.

## Open points from the 06b/06c review (2026-11-14)

- `grantable` is computed by the server for the profile locale, while the card shows the app language. If one locale
  is released and the other is still a draft, the card can offer a grant that production refuses. To settle when the
  texts are released: release both locales together, or make `grantable` per shown locale.
- Consent rows without a text hash count as a grant on the phone but not on the server (dev data only): such a user
  is never asked and the upload ends 400. No fix planned; dev rows are re-granted.
