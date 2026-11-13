# OC-06 rev 1: architect review (2026-11-14)

**Verdict: do not build from rev 1.** Four blockers must be fixed in the spec first; none of them needs the device. Read-only review; the only thing I ran was the five `objectCapture*` Jest suites.

Path roots used below:
- `M/` = `/Users/ulasctmac/projects/wt-object-capture/apps/mobile/`
- `N/` = `M/modules/capabilities/ios/`
- `A/` = `/Users/ulasctmac/projects/wt-object-capture/apps/api/src/`
- `W/` = `/Users/ulasctmac/projects/wt-object-capture/apps/worker/src/`
- `D/` = `/Users/ulasctmac/projects/wt-object-capture/docs/`

Statements marked **[P]** rest on my knowledge of Apple's or React Native's behaviour, not on this repository. They are collected at the end and 06a must confirm them.

## 1. "What the code gives us today": where it is wrong

| Spec claim | Finding |
| --- | --- |
| "No area-mode or other iOS 18 capture API is used" | Not exact. `N/ObjectCaptureModel.swift:45` sets `isAutoCaptureEnabled` under `#available(iOS 18.0, *)`; `:137` uses an iOS 17.4 feedback case. |
| 06d: "today a cancelled session's folder is deleted" | Only for outcomes `CANCELLED` and `CAPTURE_FAILED` (`N/CaptureUtilities.swift:108-110`, called only from `N/ObjectCapturePresentation.swift:161`). `INTERRUPTED` with at least one image keeps the folder and JS offers it for resume (`M/src/objectCapture/ScanScreen.tsx:180-185`). So "stop, keep Images/, reconstruct" already exists as the interruption path, and it was never run on a device (E1–E5). |
| "61 Jest tests around the flow" | 112 tests pass in the five `M/src/__tests__/objectCapture*` suites (run 2026-11-14). |
| "No JPEG encoder or image resizer in the module" | True on this branch. `origin/pr/m9-3-mobile` has a baseline sRGB encoder (`RoomCropSelection.swift:414-425`), a sharpness metric (`RoomCropGen.swift`) and a host test runner (`tests/run-host-tests.sh`). |
| "withdraw button in Settings" | True for customers (`M/src/app/settings/index.tsx:91-101`). A vendor's More tab links only to account, password and language (`M/src/account/RoleMore.tsx:25-28`), never to the settings index. |
| "M9's … mobile part is not merged" | True, and stronger: the M9 mobile branch does not import `@keyif/legal`, sends no `textSha256`, and calls no grant route. M9-3c (consent cards) is unbuilt. Its plan is i18n strings plus a Jest hash guard (`origin/pr/m9-4-docs:docs/tasks/mobile/M9-3-detector-consent-and-release.md` §3.1, §6.1), which differs from 06b. |
| Device tests D3–D8 | Correct, but E1–E5 (interruptions) are also not run (`D/tasks/mobile/M7-qa-status.md:45`). They exercise the path 06d falls back on. |
| 06e: account deletion expires evidence | Unreachable. M9-3D refuses every non-`END_USER` account (`A/users/account-deletion.service.ts:97-99`), and only `VENDOR_USER` can upload evidence. |

The remaining claims check out: flow steps, finish gate lines (L141-151, L182), `removeRawImages` at `ObjectReconstruction.swift:99` (it also deletes `Snapshots/`), upload behaviour, server limits, the self-written consent row, and no withdraw route.

## 2. Blockers

**B1. 06c: the frames are deleted before they can be sent.**
- Evidence: `acceptUpload` persists the receipt and then discards the whole capture folder and the receipt key (`M/src/objectCapture/upload.ts:26-36`, `uploadReceipts.ts:50-57`). On the next visit, `loadSaved` discards any capture that has a receipt (`ScanScreen.tsx:81-87`). `readUploadReceipt` drops unknown fields (`uploadReceipts.ts:32-42`).
- Effect: `<capture>/Evidence/` and the only persisted `assetId` are gone at the 202, including after an uncertain-upload recovery, which goes through the same `acceptUpload`.
- Change: specify the state machine in §6 below, an extended receipt, a native "trim to evidence" call, `evidenceCount` in `listObjectCaptures`, and a `loadSaved` that resumes the evidence upload instead of discarding.

**B2. 06d: a fixed-mode scan ends on a red rejection in the app.**
- Evidence: under OC-07 D1 the worker first stores `REJECTED` / `SCALE_MISMATCH` on the root (`W/pipeline.ts:136-145`), then runs Blender analysis, then creates the child (`:329-372`). Polling stops at any non-processing status (`M/src/objectCapture/polling.ts:34`). The status screen accepts only the root id and prints the reason (`StatusScreen.tsx:55-58, 69`). `repairedAssetId` is returned by the API (`A/assets/vendor-assets.controller.ts:239-240`) but not read on mobile.
- Effect: the Review step promises "the back will be closed on the server" and the vendor then sees "rejected, size mismatch". F5 cannot be observed on the phone.
- Change: add a status-screen rule. A root in `REJECTED` whose only issue is `SCALE_MISMATCH` shows "being completed", keeps polling for `repairedAssetId` for a bounded time, then follows the child. State the precondition: worker with `SCAN_REPAIR_VERSION=v2` (default is `v1`, `W/config.ts:48`) and Blender on.

**B3. 06b/06c: consent can be created and re-created by the upload itself.**
- Evidence: the evidence upload inserts an `OBJECT_CAPTURE` consent row when none is active (`A/capture-evidence/capture-evidence.service.ts:193-196`), with no text hash and no approved-text check.
- Effect: (a) a retried upload after a withdrawal grants again; (b) the production rule `CONSENT_TEXT_NOT_APPROVED` (`A/users/consents.service.ts:68-70`) is bypassed; (c) user B of the same vendor resuming user A's capture (`canResumeCapture` compares `vendorId` only, `M/src/objectCapture/model.ts:15-17`) is silently made a consenter.
- Change: with 08a the upload requires an active row of an accepted version and never writes one. `meta.json` and the receipt record the consenting user id and version; the app uploads only when the signed-in user matches.

**B4. 06a: the probe list cannot de-risk 06d, and the session produces no data.**
The owner's time is the scarce input. The spec must add:
1. **Probe 0 (no code):** can the session detect, box and auto-capture a 2 m product standing against a wall at all? Record `startDetecting()` result and feedback codes. If not, both probes are moot.
2. **Probe 1 detail:** state sequence after `finish()`, `numberOfShotsTaken` against files on disk, at about 10, 25 and 50 shots; then reconstruct and record bounds against the real size.
3. **Probe 2 detail:** after `cancel()`, shots against files on disk and whether the last file decodes; the file list of `Snapshots/` against a finished session. Reconstruct twice: with `checkpointDirectory = Snapshots` (what `ObjectReconstruction.swift:62` does today) and with an empty directory. Record whether the result is clipped to the detection box.
4. **Probe 3:** masking on against off on the same images (can run on the Mac from the exported folder). Record what the back, top and bottom look like. OC-07b-2/c/d wait for exactly this (`D/tasks/capture/OC-07-scan-repair-v2.md:27-29`).
5. **Probe 4:** iOS 18 area mode in the same DEBUG build, run if probe 0 or 1 fails. The phone is on a newer SDK (`D/ops/mobile.md:65`); deferring it risks a second owner session.
6. **Probe 5:** time, peak `phys_footprint` (`capturePhysFootprint()` exists under DEBUG, `N/CaptureUtilities.swift:281-292`) and `thermalState` for 80 thumbnail decodes plus 10 full decodes, once right after capture and once right after reconstruction.
7. **A DEBUG "keep raw images" switch and an export** of `Images/`, `Snapshots/` and `model.usdz` per run to `capture-spike-data`. Today the images are deleted on success, so the session would yield numbers but no fixture.
8. **E1–E5** in the baseline.

Also record: file names and order in `Images/`, HEIC pixel size, orientation tag, colour profile, embedded thumbnail, bytes per image, reconstruction time per image count, and minutes from capture end to the 202.

## 3. Majors

**M1. 06d design order (open question 3).** Design on `finish()`, keep stop-and-reconstruct as the fallback. The gate at `ObjectCaptureModel.swift:142` is the app's own; nothing in the code shows an Apple gate. Details in §5 and §8.

**M2. 06d `meta.json` typing.** `list()` parses the file as `[String: String]` (`N/ObjectCaptureStore.swift:87`) and the bridge takes `[String: String]` (`N/CapabilitiesModule.swift:138`). A JSON boolean `againstWall` makes the capture vanish from the list and its files become unreachable. Store strings, return `captureMode`/`againstWall` in the listing, and record how the session ended (`finish` or `stop`) so a resumed reconstruction picks the right configuration.

**M3. 06c selection is in the wrong place.** After reconstruction means:
- inside `finish()` of a `@MainActor` class, after the idle timer is restored (`N/ObjectReconstruction.swift:84-99`);
- at the phone's hottest moment;
- a kill during selection leaves `Images/` present, so `hasCompletedModel` is false (`ObjectCaptureStore.swift:62-65`) and resume repeats the whole 3–8 minute reconstruction;
- a selection error would surface as `RECONSTRUCTION_FAILED` (`:103`).

Change: select at the start of `run()`, before `PhotogrammetrySession` is created, off the main actor, when the option is set and `Evidence/` is absent. Write to `Evidence.tmp` and rename. Errors yield zero frames, never a failed scan. Every resume with images then gets frames.

**M4. 06c colour.** "Without metadata" must not mean an untagged Display P3 image. Draw into an sRGB context, as the M9 encoder does, or the frames the judge reads for colour (owner rule 9) are desaturated. **[P]** for the P3 source.

**M5. 06c error taxonomy is incomplete and one premise is wrong.**
- A rejected root with a repair child stays eligible; `EVIDENCE_ASSET_INVALID` is only for a child or non-scan id, and an approved child gives `EVIDENCE_ASSET_APPROVED` (`capture-evidence.service.ts:336-346`).
- Specify three classes: retry now (network, 429, 503 `EVIDENCE_BUSY`), retry later (503 `EVIDENCE_STORAGE_UNAVAILABLE`), final (every 400, 403, 404, 409 including `EVIDENCE_EXPIRED`, 413).
- Resending is safe: the server replaces the asset's earlier set.

**M6. No capability signal.** Until the owner creates the bucket, production answers 503 on every upload (`capture-evidence.service.ts:59, 106`), and a draft text makes every grant fail. `/users/me` gives only `{required, latest}` (`A/users/users.controller.ts:144`). Add `enabled` and `grantable`; the app hides the consent step and skips selection when either is false.

**M7. Late evidence against the judge (with OC-08).** A judge job that finds no set ends `SKIPPED/NO_EVIDENCE` with no retry. A suspended app or a retry delivers frames after it. OC-08b must enqueue a judge when evidence arrives for an asset without a done judgement. The mobile upload must resume on app foreground, not only inside the scan screen.

**M8. Scope that OC-08 hands to OC-06 is absent.**
- Mobile pre-check UI (`D/tasks/capture/OC-08-capture-ai.md:134`). It needs a photo picker or camera and a JPEG resize; mobile has neither dependency, so it costs a native rebuild.
- `aiReview` advice on the status screen and the `captureAdvice.*` keys (`OC-08:68`).
- The leave check: each spec defers it to the other (`OC-06:90-91`, `OC-08:99-103`).
- `ADD_CLOSEUP` cannot be acted on: an upload replaces the whole set, and 06c deletes local frames on success. Keep `Evidence/` until the leave check is answered and reserve slots 10–11.

**M9. Upload DTO traps (06d API).**
- The global pipe uses `enableImplicitConversion` and `forbidNonWhitelisted` (`A/main.ts:31-36`). A multipart `againstWall=false` converts to `true` unless transformed explicitly.
- The route has no `@Body()` today (`A/assets/vendor-assets.controller.ts:150-160`), so unknown fields are ignored. Once a DTO exists, any future unknown field is a 400.
- Compatibility is sound both ways: old apps and the web send only `file` (`apps/web/src/vendor/products.api.ts:351-353`), and an old server ignores the new fields.

**M10. Local retention.** Object-capture folders have no age prune; room scans do (`N/RoomScanStore.swift:253`). A capture whose `meta.json` does not parse is never listed and never deleted. With `Evidence/` and "kept until discarded" this is unbounded storage of photos of premises and people. Add a prune at list time (14 days proposed), a time limit on pending evidence, and deletion on withdrawal by consenting user.

**M11. Merge order with M9 mobile.** That branch changes `CapabilitiesModule.swift`, `CaptureUtilities.swift`, both locale files and `settings/index.tsx`, and brings the encoder and host test runner 06c would duplicate. Merge it into `feature/object-capture` before 06b/06c native work, or say explicitly that 06c reuses `roomCropJPEG` afterwards.

**M12. Bridge contract is unspecified, with a trap.** `objectCapture.ts:27-34` reports Object Capture unsupported when any listed function is missing. Adding new required functions hides the vendor card on a phone whose dev client is older than the Metro bundle. Check new functions separately. Define result shapes (`evidence: [{uri, bytes}]`, `evidenceCount`).

## 4. Minors

- **06b placement and wording.** The "scan photos" row belongs in `RoleMore.tsx`. "Remembered per account" must say per user; a decline can only be stored locally, keyed by user id and version. Withdrawal expires that user's sets, not the vendor's (`capture-evidence.service.ts:254-262`).
- **06b multipart limit.** `fields: 4` (`A/capture-evidence/evidence-frames.interceptor.ts:18-27`). Adding `textSha256` and `locale` reaches the cap.
- **06c sharpness.** At 320 px a blur under about 12 source pixels is invisible, and HEIC decode cost does not fall with the target size **[P]**. Measure on the 06a folders whether the pick differs from the even pick; if not, drop it. If kept, use a plain Swift loop on a grey buffer (host-testable), not Core Image.
- **06c 2 MB rule.** It cannot trigger at 1600 px and quality 0.8; make it "drop the frame if still over".
- **06d gate.** 25 is a floor, not coverage; calibrate in 06a against shots per arc. Count files on disk after the stop, not `numberOfShotsTaken`. Pass the threshold from JS.
- **06d second pass.** New pass is reachable only after a completed pass (`ObjectCaptureModel.swift:169, 265-268`). Either allow it in fixed mode or make the hint say "repeat low and high".
- **06d F4 product.** OC-00 §5 sends wardrobes to the photo route and matte, organic shapes to the fixed scan (`D/tasks/capture/OC-00-plan.md:79-81`). Test F4 on a sofa against a wall plus a matte wardrobe as the stress case.
- **06d admin view.** Under D1 admins see only the child, and the worker's child insert copies no new column. Resolve the hint from the root in `assetReviewResponse`.
- **06d semantics.** Always send `captureMode=ORBIT` from the phone; null then means "not a phone capture", which OC-08 needs to skip judging own files. Add a DB CHECK that `against_wall` is null unless `FIXED`.
- **06d recovery (optional).** A `clientCaptureId` field in the same migration would make uncertain-upload recovery exact. Today it matches on size and the phone's clock (`M/src/objectCapture/products.api.ts:25-29`).
- **06e.** Drop the account-deletion item or move it to vendor offboarding. `DELETE /vendor/capture-evidence/:id` is listed but nothing in OC-06 uses it.

## 5. Fixed-product mode in detail

**Exit paths today (from code):**

| Path | Outcome | Folder |
| --- | --- | --- |
| `finish()` after a pass | nil | kept |
| User Cancel (`ObjectCaptureModel.swift:187-196`) | `CANCELLED` | deleted; ignored once finishing |
| `interrupt()` (`ObjectCapturePresentation.swift:93-97`) | `INTERRUPTED` | kept if at least one image |
| Session fails by itself (`:104-105`) | `INTERRUPTED` or `CAPTURE_FAILED` | `CAPTURE_FAILED` deletes even with images |
| Unknown state (`:106`) | `CAPTURE_FAILED` | deleted |

**What must change for a wanted stop:**
- A `stopRequested` flag set together with `finishRequested`, so a second Cancel cannot turn the stop into a discard.
- In the `.failed` branch, `terminal(nil)` when the stop was requested, so the outcome is success and `shouldDiscardObjectCapture` needs no new case.
- The disk count checked against the minimum after the session is released.
- The stop recorded in `meta.json`.

**Ordering and masking.** Keep `.sequential` and `isObjectMaskingEnabled = true` for object mode. A session cannot reach `capturing` without the detection box, and the box is what keeps wall and floor out **[P]**. OC-07's wall-fused top and bottom came from Mac runs without box or masking (`D/tasks/capture/OC-07-eval.md:131`). Masking goes off only if 06d moves to area mode. Unknown, and decided by probes 2 and 3: whether the box survives a cancel, and whether it lives in the images or in `Snapshots/`.

**Worker hint.**
- Read it in `getScanTarget` from the row (`W/db.ts:118-131`, "never supplied by the queue").
- Use it to: restrict (an `ORBIT` scan with a large opening is a failed scan, not a missing back), record guessed faces, inform the judge prompt, and choose the vendor message.
- It must never relax a geometry guard, the unit-error check, or the width and height rule, and never choose the yaw.
- Nothing consumes it until 07b-2 (`OC-07:199-200, 321-324`). Say so.

## 6. Upload state machine and what is persisted

| State | On disk | AsyncStorage |
| --- | --- | --- |
| `MODEL_READY` | Models, Evidence (0–12), meta | — |
| `MODEL_UNCERTAIN` | same | `uncertain.<id>` = startedAt (as today) |
| `EVIDENCE_PENDING` | Evidence, meta (Models trimmed) | receipt `{assetId, productId, evidence: {state, attempts, firstAt, userId, consentVersion, sha, locale}}` |
| `DONE` | nothing | nothing |

Transitions:
- 202 or recovery → write the receipt first → evidence upload (two tries, about 30 s) → 201 or a final code → discard → `DONE`.
- A retryable code → trim → `EVIDENCE_PENDING`, retried on app foreground, status screen and scan screen, until 7 days.
- Vendor discard, withdrawal, or a different signed-in user → delete.
- Zero frames or no consent → today's path unchanged.

**React Native multipart.** No limit matters for 12 files. The body is assembled in memory on iOS (about 5 MB typical, 24 MB worst) **[P]**. Append fields before files, set no Content-Type, set an XHR timeout. The throttle is 10 a minute and retries count against it.

## 7. Consent, tests, increments

**Is `@keyif/legal` usable from Expo?** Yes.
- It has the same shape as the workspace packages mobile already consumes: tsup `dist`, an exports map, no Node API at runtime.
- The built bundle is 17 kB with every text.
- `dist/` is gitignored, so the package must be built before Metro, Jest and tsc.

**Missing pieces:**
- `OBJECT_CAPTURE` in `LegalDocumentType` (`packages/legal/src/types.ts:1-6`).
- An `en` document; the package has only `tr` today. Otherwise fall back to Turkish and send `locale: 'tr'`, as the web page does.
- A small Markdown renderer; mobile has none.
- Send the index's `sha256` for the entry rendered. Mobile has no hash library and should not add one.

**Relation to M9.** Build one `M/src/legal/` module (document lookup, renderer, card, grant and withdraw with the route as a parameter) that M9-3c reuses, and record in M9-3 that this replaces its i18n-plus-guard plan. Serving text from the server is not needed.

**Before a vendor can grant in production:**
- The text non-draft with a past `effectiveAt`. Every document is a draft today, and M9-3 requires the lawyer's written approval; the spec must say who approves this one.
- The type added to `ConsentKey`, the policy and `ConsentTexts` (`A/users/consent.ts:35, 61-75`).
- Vendor routes; the existing controller is customer-only and gated on `ROOM_DETECTOR` (`A/users/consents.controller.ts:31, 54`).
- B3, M6, and the bucket.

**Testable without a device:**
- Jest: consent states, outcome mapping, the outbox reducer, the tips switches. The Finish gate is SwiftUI, so Jest cannot cover "fixed mode's controls" as the spec says.
- Swift host asserts: `CaptureUtilities.swift` is compiled alone, so it must stay Foundation-only.
- A host ImageIO test of the encoder on macOS, whose output JPEG is fed to `processFrame` in the API spec.

**Not testable without a device:** session behaviour, real HEIC properties, timing, memory, thermal, and RN multipart.

**Seams (pure functions):**
- `evidenceRuns(count, runs)`
- `evidenceCandidates(run, max)`
- `pickSharpest(scores)` (nil-tolerant, tie goes to the middle)
- `laplacianVariance(grey, w, h)`
- `evidenceTargetSize(w, h, maxEdge)`
- `orderCaptureImages(names, dates)`
- `objectCaptureControls(mode, phase, passComplete, shots, minShots, paused, flippable)`
- JS: `evidenceOutcome(status, code)` and `nextEvidenceState(state, event)`

**Probe hygiene.**
- There is no Expo config plugin for the module. It is autolinked, and the podspec compiles every file in `ios/` (`N/KeyifCapabilities.podspec:26`), so `#if DEBUG` is the only gate (`:29-30`).
- Follow the P3-1 pattern: debug-only registration (`N/CapabilitiesModule.swift:219-234`) and a source guard test (`M/modules/capabilities/tests/MultiRoomProbeReleaseGuardTests.py`).
- Dev routes are customer-only (`M/src/app/_layout.tsx:91`), so put the probes behind `__DEV__` options in the vendor flow.
- Write probe 1 as the first draft of `objectCaptureControls`, so it is not thrown away.

**Device builds today.** `expo prebuild`, then `xcodebuild -configuration Debug`, then `devicectl install` (`D/ops/mobile.md:65-82`, `D/tasks/mobile/M7-01b-verification.md:173-181`). It is a Debug dev client with a bundle-id override (`M7-qa-status.md:11`). There is no EAS, and free provisioning expires after 7 days.

**Order.**
- Before the device: 08a/06b (JS only, no rebuild), API fields plus worker read, evidence upload JS with a native stub, pure Swift helpers, B2's status screen, the probe build.
- After the device: 06d's final path, selection constants, the gate value.
- Plan two owner builds: probes, then final 06c+06d native.

**Smallest end-to-end slice for a wardrobe against a wall:** probe 1 promoted (fixed switch, Finish after N images), B2's status screen, and a dev worker on `v2` with Blender. No consent, frames or API change; the hint is not consumed yet. If `finish()` works, the 06a session is that run.

## 8. Open questions

**Q2. Keep the store at 1280 px.**
- The spike's lost detail is a 3 mm line at under 2 px on a whole-product photo (`D/tasks/capture/OC-01c-layered-build.md:78-80`). 1600 px makes it 2.3 px. The remedy is close-ups (rule 10), not edge length.
- The stated cost is wrong: decode memory is bounded by the 25 MP input rule, not the stored size. The real cost is about 1.56× image tokens per frame.
- 1600 from the phone is not pointless but marginal: the server re-encodes anyway. Keep it at quality about 0.9 as headroom, so `EVIDENCE_MAX_EDGE` can change later without an app release.
- Raise the store only if 08b's live check shows the judge does better at 1600. The 256 px renders bind first.

**Q3. The other way round.**
- `finish()` in `capturing` is the designed path. It is the documented end that flushes writes, the completed path is already implemented, and the diff is the gate.
- Stop-and-reconstruct is the fallback. It is the same code as today's interruption resume, which must work regardless.
- Both are probed in 06a.

## 9. Checked and found sound

- Server orientation handling. `.rotate()` applies EXIF and strips it (`A/capture-evidence/evidence-frames.ts:126-129`); an upright frame without metadata passes untouched. Add a host assert that the output has no orientation tag.
- Baseline, 2 MB and 25 MP rules against the described encoder.
- Backup exclusion: it is set on the capture folder (`ObjectCaptureStore.swift:34-37`), so `Evidence/` inherits it **[P]**.
- Idempotent resend of evidence.
- Backward compatibility of optional form fields.
- Eight candidates per run does bound the work: at most 80 small decodes and 10 full ones, whatever the image count.
- The D3 fix is in the code (`CaptureUtilities.swift:143-145`).

## 10. Statements that rest on platform knowledge, not this repository

1. `finish()` works in `capturing` without a completed pass. Apple's sample lets the user finish early with a minimum of 10 images.
2. `cancel()` ends in `.failed`; whether in-flight image writes are flushed is undocumented.
3. Whether `Snapshots/` of an unfinished session is valid for `PhotogrammetrySession`, and whether an invalid one is ignored or fails, is undocumented.
4. The detection box limits reconstruction when masking is on; where the box is stored is unknown to me.
5. Area mode (iOS 18) starts capturing from `ready` without detection, has no pass dial, and is reconstructed with masking off.
6. Object-mode detection of a 2 m wall-standing product may fail.
7. Session images are HEIC with depth, probably Display P3, with an orientation tag; file naming is unknown.
8. HEIC has no cheap reduced-size decode; a 12 MP decode is tens of milliseconds and about 48 MB transient.
9. `CGImageDestination` writes baseline JPEG by default.
10. A backup-excluded directory excludes its children.
11. sharp converts to sRGB when it drops a profile.
12. React Native on iOS builds multipart bodies in memory and stops JS networking when the app is suspended.
13. Vision input cost grows with pixel count.
