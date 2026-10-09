# M7 — QA status, remaining tests and changes

Status as of 2026-10-09. Keep this file up to date: tick tests when the owner reports results, and list every new change.

- Branch: `feature/mobile-m7`.
- Local commits are ahead of `origin/feature/mobile-m7`. Do not push or open the PR until the phone tests below are
  done (see `feedback-local-commits-during-manual-test`).
- Phone test checklist (artifact): https://claude.ai/artifact/S6qa5gfTEDp2jq3awvkyqD.
  - Its step ids (A1…E5) are used here.
  - It replaces the older M7-01a and M7-01b checklists.
- Devices: iPhone 17 Pro (LiDAR) with the dev client built 2026-10-09; it includes RoomPlan, AR Quick Look and Object
  Capture. Galaxy S24 (Android).

## Phone test results

| Id | Test | Result | Notes |
|---|---|---|---|
| A1 | Room capture card and consent screen | PASS | |
| A2 | Camera permission and cancel | PASS | |
| B1 | Real scan of room 1 and review | PASS, with findings | The first real scan was an open-plan ground floor of a house. Findings in [M7-field-test-1-room-capture.md](M7-field-test-1-room-capture.md). They become the room capture v2 work ([M8-00-plan.md](M8-00-plan.md)). |
| B2 | Edit, save, editor | PASS, with notes | Captured furniture cannot be tapped. Structure (wall / column / furniture) cannot be told apart. The room cannot be renamed from inside the editor (only from the My Rooms list). 30 fps in Low Power Mode, which is expected. |
| B3 | Share the raw scan (2–3 rooms) | FAIL | The owner skipped the share button and could not find it again. The raw JSON is not kept anywhere (by design it never goes to the server; it lived only in memory on the review screen). Fix: M8 P1-1. The owner will scan more rooms after M8 P1. |
| B4 | Low Power Mode, 40 s without touching | PARTIAL | The screen did not lock in the editor. Not tried during a scan. Retest. |
| B5 | Background during a scan | NOT RUN | |
| B6 | Withdraw consent | NOT RUN | |
| C1 | Quick Look inside the app | NOT RUN | |
| C2 | True scale, no resizing | NOT RUN | |
| C3 | Close, reopen, from the 3D preview | NOT RUN | |
| C4 | Leave the page during the download | NOT RUN | |
| C5 | Scene Viewer on the S24 | NOT RUN | Check whether Scene Viewer accepts the dev `http://…local:9000` GLB. If it does not, production needs HTTPS asset hosting. |
| C6 | Product without a 3D model | NOT RUN | |
| D1–D8 | Vendor object capture → upload → admin approval → AR | NOT RUN | The dev DB migration for USDZ (`20261009150000_usdz_source_format`) is applied. |
| E1–E5 | Object capture interruptions; Android shows no card | NOT RUN | |

**Remaining before the M7 PR:**
- B3 (after M7-06b), then B4–B6, all of C, D and E;
- 2–3 real raw RoomPlan scans for the golden tests (`pnpm --filter @keyif/mobile test --runInBand captureGolden`).

## M7-06 — room capture v2, P1 (planned 2026-10-09)
Unblocks B3. Specs follow the order below. The owner rebuilds the dev client after 06b and makes one smoke scan
before 06c. See [M8-00-plan.md](M8-00-plan.md).

| Part | Change | Status |
|---|---|---|
| 06a | CaptureResult v2 (sections, attributes, confidence, curves, session instructions), new error codes | committed locally ([spec](M7-06a-capture-result-v2.md), [fixes](M7-06a-review-fixes.md), [verification](M7-06a-verification.md)); device QA pending |
| 06b | Raw scan library on the device (10 per account, up to 14 days), Settings → Raw scans, consent line (owner OK'd "en fazla 14 gün") | committed locally ([spec](M7-06b-raw-scan-library.md), [fixes](M7-06b-review-fixes.md), [verification](M7-06b-verification.md)); device QA pending |
| 06c | Scan guidance (8 tips), post-scan hints, localized category names, error messages | committed locally ([spec](M7-06c-scan-guidance-hints.md), [fixes](M7-06c-review-fixes.md), [verification](M7-06c-verification.md)); thresholds in `hintThresholds.ts` are provisional, to be tuned on the owner's first v2 scan |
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
- **Camera permission text.** Proposed in [M7-03b-verification.md](M7-03b-verification.md), so that it also covers
  object capture. It needs the owner's OK and a new dev-client build.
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

**Dev data changes:**
- 27 seed assets have USDZ derivatives with versioned keys; the old objects remain.
- The USDZ migration is applied to `keyif_mobile`.
- The dev worker runs with `BLENDER_MODE=local`.
