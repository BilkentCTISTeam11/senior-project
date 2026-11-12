# M7 — QA status, remaining tests and changes

Status as of 2026-10-13. The remaining tests are listed in checklist version 3. Keep this file up to date: tick tests when the owner reports results, and list every new change.

- Branch: `feature/mobile-m7`.
- Local commits are ahead of `origin/feature/mobile-m7`. Do not push or open the PR until the phone tests below are
  done (see `feedback-local-commits-during-manual-test`).
- Phone test checklist (artifact): https://claude.ai/artifact/S6qa5gfTEDp2jq3awvkyqD.
  - Its step ids (A1…E5) are used here.
  - It replaces the older M7-01a and M7-01b checklists.
- Dev client rebuilt 2026-10-13 with the bundle id override `PRODUCT_BUNDLE_IDENTIFIER=com.ulascete.renoda.dev` (personal team C47AB9ULR5). Reason: `com.keyif.app` can no longer be registered to that team. The repo still uses `com.keyif.app`.
- Devices: iPhone 17 Pro (LiDAR) with the dev client built 2026-10-09; it includes RoomPlan, AR Quick Look and Object
  Capture. Galaxy S24 (Android).

## Phone test results

| Id | Test | Result | Notes |
|---|---|---|---|
| A1 | Room capture card and consent screen | PASS | 2026-10-09 retest with the new consent text. The 14-day retention itself was not tested. |
| A2 | Camera permission and cancel | PASS | After Cancel, a new scan starts from zero. This is expected: RoomPlan cannot resume a stopped session. |
| B1 | Real scan of room 1 and review | PASS | Field test 1 earlier. Retest on 2026-10-09 with v2 (raw file `1791575084987-….json`). The owner asks to see the review summary (plan, hints, kept items) again after saving; today it is gone once the editor opens. This is a new request. |
| B2 | Edit, save, editor | PASS | Hidden objects are not shown. The ceiling was not changed. |
| B3 | Share the raw scan (2–3 rooms) | PASS (2 files) | Open-plan floor `1791575084987-0B354249-….json` and the multi-room ground floor `1791576121622-929D0BE8-….json`, both v2. They match the whitelist. The multi-room floor becomes one room (P3). Small or unknown items are not shown (M8 detection). |
| B4 | Low Power Mode, no touches | PASS | No lock and no stutter; about 10 s tested. |
| B5 | Background during a scan | **PASS (retest 2026-10-31)** | Retested on the iPhone 17 Pro, dev client 38584f25 (contains the M7-06e fix 7ab3acb). After going to the home screen and back, the inline message "The scan was interrupted. Start a new scan; it cannot be resumed." shows above Start scan (owner screenshot). Originally failed on the 2026-10-09 client (toast). Opening and closing Control Center during a scan: the scan continues (owner, 2026-10-31). |
| B6 | Withdraw consent | PASS | Raw scans are removed, rooms are kept. The consent row disappears after withdrawal (by design: it shows only while consent is active). Ticking the box again grants consent again. |
| F1 | Pre-scan tips | PASS | The 1.6× font was not checked on the device (checked in the browser e2e). |
| F2 | Settings → Raw scans | PASS | List, share and delete work. "Delete all" was not tried. |
| F3 | Another account sees none | PASS | |
| F4 | Post-scan hints | PASS | Hints were detailed on both floors and the stairs were recognised. Rerun on both raw files: open plan → LEVEL_CHANGE 40 cm, STAIRS 2, OPEN_PLAN (living, dining, kitchen), POSSIBLE_BULKHEAD 3; ground floor → LEVEL_CHANGE 30 cm, STAIRS 1, OPEN_PLAN (living, bathroom). The thresholds need no change. |
| F5 | Turkish category names | PASS | Screenshot shows "dolap", "yemek masası", "sandalye", "merdiven". |
| F6 | Room name in the editor menu | PASS | |
| F7 | Android back closes the menu | ACCEPTED | The name commits on blur, without a save button. The owner decided on 2026-10-10 to keep this; it matches the design-name field. |
| F8 | Large area warning | SKIPPED | No warning on a ground floor with more than 3 rooms; RoomPlan did not hit its limit. |
| C1 | Quick Look in the app | PASS | |
| C2 | True scale, no resizing | PASS | Measured. |
| C3 | Close, reopen, from the 3D preview | PASS | |
| C4 | Leave the page during the download | PASS | |
| C5 | Scene Viewer on the S24 | **PASS via the tunnel; the app flow is retested over HTTPS** | Root causes found with an HTTPS tunnel + `adb` (2026-10-10). (1) The Kenney models had **non-indexed geometry**, which Scene Viewer cannot load: fixed in 06g; the chair now opens ("Object can be viewed in true scale"). (2) The spike sofa had **no normals**, so it looked washed out: fixed in 06f; it now renders correctly. (3) Thin products jumped and "grew" while dragged because of **depth occlusion**; with `disable_occlusion=true` the chair dragged very well. Occlusion off is the owner's decision (06h). The dev-data backfill was run twice with the owner's OK (27 assets each time; old objects kept). Still open: the in-app flow over HTTPS (the dev URL is http). Check whether the Google-app link honours `disable_occlusion`; if not, add a native ARCore intent. |
| C6 | Product without a 3D model | PASS | |
| D1 | Vendor card | PASS | |
| D2 | Pick a product and tips | PASS | |
| D3 | Object capture | **FAIL** | "Detect" stays disabled on a "move to better light" message in normal evening light. Cause: `ObjectCaptureModel.swift` ≈ 137–138 blocks detection on `.environmentLowLight`, which Apple gives only as a warning; only `.environmentTooDark` should block. The patterned rug under the object may also hurt detection, so the guidance should ask for a plain, matte surface. **New requirement:** products that cannot be flipped need their bottom and back completed automatically (AI or worker). |
| D4–D8 | Reconstruction, preview, upload, admin approval, AR | NOT RUN | Blocked by D3. |
| E1–E5 | Object capture interruptions; Android shows no card | NOT RUN | |

**Remaining before the M7 PR:**
- M7-06e fixes (B5, D3, plus the B1 scan summary), then D3–D8, E1–E5 and a C5 retest over HTTPS;
- 2–3 real raw RoomPlan scans for the golden tests (`pnpm --filter @keyif/mobile test --runInBand captureGolden`).

## M7-06 — room capture v2, P1 (planned 2026-10-09)
Unblocks B3. Specs follow the order below. The owner rebuilds the dev client after 06b and makes one smoke scan
before 06c. See [M8-00-plan.md](M8-00-plan.md).

| Part | Change | Status |
|---|---|---|
| 06a | CaptureResult v2 (sections, attributes, confidence, curves, session instructions), new error codes | committed locally ([spec](M7-06a-capture-result-v2.md), [fixes](M7-06a-review-fixes.md), [verification](M7-06a-verification.md)); device QA pending |
| 06b | Raw scan library on the device (10 per account, up to 14 days), Settings → Raw scans, consent line (owner OK'd "en fazla 14 gün") | committed locally ([spec](M7-06b-raw-scan-library.md), [fixes](M7-06b-review-fixes.md), [verification](M7-06b-verification.md)); device QA pending |
| 06c | Scan guidance (8 tips), post-scan hints, localized category names, error messages | committed locally ([spec](M7-06c-scan-guidance-hints.md), [fixes](M7-06c-review-fixes.md), [verification](M7-06c-verification.md)); thresholds in `hintThresholds.ts` are provisional, to be tuned on the owner's first v2 scan |
| 06h | Scene Viewer URL adds `disable_occlusion=true` (owner decision) | committed locally ([spec](M7-06h-scene-viewer-occlusion.md), [verification](M7-06h-verification.md)) |
| 06g | Mobile GLB derivatives index non-indexed geometry. Tunnel test: the welded chair **loads** in Scene Viewer, the regenerated sofa (06f normals) **renders correctly** | committed locally ([spec](M7-06g-indexed-geometry.md)); backfill rerun done with the owner's OK (27 assets) |
| 06f | Mobile GLB derivatives get a default scene and smooth normals; content-hashed keys; guarded backfill (`--all --confirm`) | committed locally ([spec](M7-06f-scene-viewer-glb.md), [fixes](M7-06f-review-fixes.md), [verification](M7-06f-verification.md)); backfill run with the owner's OK (27 assets) |
| 06e | Phone-test fixes: B5 inline interruption message, D3 low light no longer blocks Detect (plain-surface tip), B1 scan summary in My Rooms ⋯ | committed locally ([spec](M7-06e-phone-test-fixes.md), [fixes](M7-06e-review-fixes.md), [verification](M7-06e-verification.md)); a new dev client is needed (Swift) |
| 06d | Room name in the editor menu, DimensionsTab stale-name fix, host-back closes the menu (web) | committed locally ([spec](M7-06d-room-name-in-editor.md), [fixes](M7-06d-review-fixes.md), [verification](M7-06d-verification.md)); phone QA pending. Announce the web change in the PR |

New phone tests F1–F8 are in the checklist artifact (version 2).

## Other open items in M7
- **M7-04 visual search.**
  - Decisions are recorded in [M7-04-visual-search-options.md](M7-04-visual-search-options.md): an open model in the
    worker, the query photo never stored, 30 searches a day, V27 quota from day one.
  - The measurement is in [M7-04a-results.md](M7-04a-results.md): speed is fine. Quality cannot be judged, because the
    seed images are flat placeholders.
  - Next:
    - the owner photographs 10–15 furniture items twice each into `~/Desktop/keyif-visual-queries/<category>/`
      (`<name>-1a.jpg` / `<name>-1b.jpg`);
    - rerun `/tmp/keyif-vs-eval/eval.mjs` (it is recreated from the appendix if `/tmp` was cleaned);
    - write the M7-04b spec with SigLIP 2 B/16 (768-d), pending the owner's go-ahead.
- **Camera permission text.** The owner approved the text from [M7-03b-verification.md](M7-03b-verification.md) on
  2026-10-13. It is applied in `apps/mobile/locales/{tr,en}.json` and covers object capture. It ships with the next
  dev-client build.
- **Follow-up: USDZ size.** Textured USDZ files grew to 1–14 MB after the M7-02 PNG conversion. Use JPEG for textures
  without alpha.
- **M7-05 gate:** accessibility, evidence, Reality Checker.
- **ClickUp:** one comment per milestone on the M7 task when the PR opens.

## Changes made in M7 (commits on `feature/mobile-m7`)

| Commit | Change | Spec / evidence |
|---|---|---|
| (before 748a157) | M7-01a: room capture API (`POST /rooms/capture`, CAPTURE consent and withdrawal), on-device normalizer, review flow, proxy boxes in the web editor | [M7-01a spec](M7-01a-room-capture-api-normalizer.md), [fixes](M7-01a-review-fixes.md), [verification](M7-01a-verification.md) |
| 748a157 | M7-01b: RoomPlan in the `capabilities` Expo module | [spec](M7-01b-roomplan-module.md), [fixes](M7-01b-review-fixes.md), [verification](M7-01b-verification.md) |
| a893367 | M7-02: AR preview. Scene Viewer on Android; in-app Quick Look on iOS; the worker makes USDZ with Blender (full GLB, PNG textures, content-hashed keys) | [spec](M7-02-ar-preview.md), [fixes](M7-02-review-fixes.md), [verification](M7-02-verification.md) |
| d8e480a | M7-03a: USDZ vendor scans accepted by the API; the worker converts them with Blender (metre scale, budget decimation and texture downsizing) | [spec](M7-03a-usdz-source-format.md), [verification](M7-03a-verification.md) |
| 2321e7a | M7-03b part 1: iOS object capture and on-device reconstruction in the module | [spec](M7-03b-object-capture-module.md), [fixes](M7-03b-part1-review-fixes.md) |
| c7a67b3 | M7-03b part 2: vendor "Scan a product in 3D" flow, XHR upload, status polling, resume, no duplicate uploads | [fixes](M7-03b-part2-review-fixes.md), [verification](M7-03b-verification.md) |
| 87c62aa, 1faae04, 39d6b97 | M7-04: visual search options, decisions, measurement | see above |

| 445b93e | M7-06a: RoomPlan CaptureResult v2 (sections, attributes, confidence, curves, scan instructions), specific scan error codes | [spec](M7-06a-capture-result-v2.md), [verification](M7-06a-verification.md) |
| 92f9af0 | M7-06b: raw scan library on the device, Settings → Raw scans, `.json` sharing, consent line | [spec](M7-06b-raw-scan-library.md), [verification](M7-06b-verification.md) |
| 153c517 | M7-06d (web): room name in the editor menu, DimensionsTab stale-name fix, host-back closes the menu | [spec](M7-06d-room-name-in-editor.md), [verification](M7-06d-verification.md) |
| bcfd92f | M7-06c: pre-scan tips, post-scan hints, Turkish category names, error messages | [spec](M7-06c-scan-guidance-hints.md), [verification](M7-06c-verification.md) |
| 7ab3acb | M7-06e: inline interruption message, object capture not blocked in low light, scan summary in My Rooms | [spec](M7-06e-phone-test-fixes.md), [verification](M7-06e-verification.md) |
| 8c6c251 | M7-06f (worker): mobile GLB default scene + smooth normals, content-hashed keys, guarded backfill | [spec](M7-06f-scene-viewer-glb.md), [verification](M7-06f-verification.md) |
| d306d7e | M7-06g (worker): index non-indexed geometry in mobile GLBs (Scene Viewer) | [spec](M7-06g-indexed-geometry.md) |
| (06i) | M7-06i: the owner's two real v2 scans as hint and contract regression fixtures; full GLBs get content-hashed keys and indexed geometry | [spec](M7-06i-field-fixtures-and-glb-followups.md), [verification](M7-06i-verification.md) |
| 9cc1a55 | M7-06h: Scene Viewer without depth occlusion | [spec](M7-06h-scene-viewer-occlusion.md), [verification](M7-06h-verification.md) |

**Gate M7-05 (2026-10-11):**
- **Accessibility audit:** two blockers (iOS VoiceOver did not hear errors; label-in-name mismatches) and several
  should-fix items, in [M7-05-gate-fixes.md](M7-05-gate-fixes.md). **Fixed** after a re-audit
  ([fixes](M7-05-review-fixes.md), [verification](M7-05-verification.md)). The owner's VoiceOver / TalkBack checks
  are pending (new dev client).
- **Reality Checker: NEEDS WORK.** It is mainly device evidence that is missing:
  - D3–D8 and E1–E5;
  - the 06e retests (B5, scan summary);
  - C5 in the app over HTTPS, and whether the Google-app link honours `disable_occlusion`;
  - real goldens (2–3 measured single rooms).
- **Before the PR:**
  - merge `origin/main` (4 commits behind, PR #17), regenerate the api-client and rerun every test suite;
  - write a deploy runbook: migration, a Blender-capable worker, both backfills with `--confirm`, storage cleanup;
  - move nightly DB backups out of the public asset bucket into a private, encrypted bucket with a retention
    lifecycle (found 2026-10-13, `infra/docker-compose.prod.yml:92-104`; no live users yet, so not urgent);
  - announce the web, API and worker changes;
  - agree the merge order with PR #18. Collisions: `rooms.service.ts`, `room.dto.ts`, `Viewport.tsx`, worker
    `glb.ts` / `pipeline.ts`, the api-client, `scene-schema`, `schema.prisma` (#18 also edits an old migration).

**Dev data changes:**
- 27 seed assets have USDZ derivatives with versioned keys; the old objects remain.
- The USDZ migration is applied to `keyif_mobile`.
- The dev worker runs with `BLENDER_MODE=local`.
