# M9-1a Part 3: code and mobile review (2026-10-30)

**Verdict: APPROVE.** There are no blockers. Findings 1–4 should be fixed or explicitly accepted before commit. The rest
are nits.

**Scope:** the uncommitted Part 3 diff on `feature/m9-1a-detector` (25 files plus `objectSource.ts` and
`captureDetected.test.tsx`). The diff was checked against spec §7, §8 and §10 and architect findings 1, 2, 4 and 9–12.

## Checks run (this review)

| Check | Result |
|---|---|
| `pnpm --filter @keyif/mobile typecheck`, `@keyif/web typecheck` | exit 0 |
| ESLint `--max-warnings 0` on 15 touched TS/TSX files | exit 0 |
| Mobile Jest (full) | 87 suites, 1278 passed, 1 todo |
| Swift harness, `-D DEBUG` and `-D RELEASE`, `-warnings-as-errors -Onone` (no model, no `--bundle`) | compile 0, run 0: "per-class thresholds, duplicates, detected marks/origin" passed |
| iphoneos `swiftc -typecheck`, all `ios/*.swift` except `CapabilitiesModule`, DEBUG and RELEASE | exit 0, no warnings |
| `DetectorReleaseGuardTests.py`, `git diff --check` | OK |

## What is good
- **Timing:** the token plus the 3 s timeout in `takeDetectorSnapshot` is race-free.
  - The marks are taken only while `.processing`.
  - `didPresent` appends them once and clears them.
  - `tearDown` invalidates the token, and every late callback checks `phase`.
  - `stop()` still precedes processing, so `didPresent` can never come before the snapshot or the timeout.
- **Synthesised `SurfaceHit`:**
  - The wall formulas match `placementWallHit`: the normal is (sin yaw, 0, cos yaw), and `local` is the same.
  - `surfaceId` is the live wall's UUID, which is what `reseatMarks` → `placementWallMatch` looks up.
  - Floor and ceiling hits use ±Y.
  - Every number is finite-checked.
- **Mark limit:** the duplicate pass runs before the limit, and a duplicate takes no slot. Manual marks hold the first
  slots in both the native snapshot and the `didPresent` `prefix`.
- **JSON contract:**
  - `origin`, `size`, `score` and `n` line up with `CaptureMark`.
  - A payload without `origin` stays MANUAL; there is a test for it.
  - No id and no `rawCategory` reach the server. `captureFlow` asserts this on the POST body.
- **Store:** every parallel array stays aligned through `removeObject`, including `level.sourceIndex`. Suggestions
  always sit at the tail, so removing one never shifts an earlier object.
- **Exclusions and gates:**
  - Levels, structures, counts, save and summary all exclude suggestions.
  - `structures.ts` stays MANUAL-only.
  - The gate is `isPlacedCaptureObject` everywhere.
  - The web editor has no source-specific code.
- **Strings and tests:** tr/en are complete. The title falls back correctly without plural forms, and `addAllLabel` and
  `addedAll` have `_one` and `_other`. The tests are specific and cover each §10 Jest item.

## Findings

**1. 🟡 Detected upright FLOOR boxes are centred on their front edge.**
- *Where:* `RoomDetectorMath.swift:77` (`sensorAnchor` uses `box.maxY` for FLOOR); `normalizeCapture.ts:449-451, 455`.
- *Problem:*
  - The fused point is the contact point at the bottom of the box nearest the camera.
  - The normaliser uses that point as the footprint centre, so every upright floor suggestion (plant, floor lamp,
    heater) sits about depth/2 toward where the user stood.
  - The 0.3 m near-wall test measures from that front edge, so items against a wall that are deeper than about
    0.6 m never get the wall's yaw.
- *Fix:* for detected upright FLOOR keys, test `nearest.distance <= 0.3 + size.depth / 2`. When it passes, also move the
  centre to the wall plus depth/2 inward. Leave flat keys (`rug`, which uses midY) as they are.
- *Test:* a plant at 0.45 m from the wall gets the wall yaw and is moved against the wall.

**2. 🟡 The cross-class duplicate pass misses walls whose live id changed.**
- *Where:* `RoomDetectorMath.swift:269`.
- *Problem:*
  - Equality requires the same `surfaceId`.
  - Each cluster keeps the wall id from its first observation, and RoomPlan can re-identify walls during a scan.
  - The same object flipping between mirror and painting_frame (field results §3) then yields two suggestions.
- *Fix:* for walls, compare the wall that `detectorSurfaceHit` resolves (by id, else the nearest within 0.3 m), or
  compare surface kind plus radius only.
- *Related:* `manualProximity` is same-key only. A manual "pendant" next to a detected "chandelier" still produces a
  suggestion. Consider any key on the same surface within the cluster radius.

**3. 🟡 Deviation 2: the native hard floor of 0.7.**
- *Where:* `RoomDetectorMath.swift:28-33`.
- *Problem:*
  - The app has no `expo-updates`, so JS and native always ship together. The floor guards against nothing except
    our own table.
  - It also blocks lowering the default after device run (a).
  - The owner's first dev test showed no overlay box at ≥ 0.7. If that holds on the release model, Part 3 yields
    zero suggestions.
  - Every suggestion needs an explicit "Ekle", so a lower floor costs only clutter, not data.
- *Recommendation (owner decides):*
  - Clamp to `[0.5, 1]`. 0.5 is the `placementScore`; below it, observations are never fused.
  - Keep the 0.7 default.
  - Decide from run (a): the raw-scan `clusters` rows already carry `maxScore` and `reason: "score"` near-misses.

**4. 🟡 Unplaceable wall clusters still use up a limit slot, and the raw log over-reports.**
- *Where:* `RoomCaptureHost.swift:440-442`.
- *Problem:* `detectorMarkReasons` assigns the limit before the native wall lookup drops a cluster. A lower-ranked
  eligible cluster then shows as `limit` instead of moving up, and the raw-log rows say `wouldMark: true` for a
  dropped cluster.
- *Fix:*
  - Resolve the hit inside the snapshot's ranking and give it its own reason (`noSurface`), before the limit. This
    needs `liveWalls` passed to `snapshot`.
  - At minimum, log the dropped count into the detector JSON, not only `NSLog`.

**5. 💭 A late snapshot and the raw-scan log.** Confirm no longer waits for the snapshot. If the snapshot comes after
the 3 s timeout and after Confirm, the raw scan silently has no detector block, and clusters arriving in `.preview`
are dropped without a log. This is rare; a `"late": true` stat or an `NSLog` would help field debugging.

**6. 💭 Detected marks are colour-sampled, but the normaliser discards `colorHex`.**
- *Where:* `normalizeCapture.ts:459`.
- *Fix:* either pass `normalizedColor(mark.colorHex)` to DETECTOR objects, as MANUAL does (it is useful for M9-1c), or
  skip sampling them.

**7. 💭 `DETECTED_DROPPED` is shown to the user.** It appears as a review warning about items the user never asked for.
Consider keeping it in the summary and logs only, and not rendering it. This is a UX call.

**8. 💭 An act() warning in the test.** `captureDetected.test.tsx:239`: `i18n.changeLanguage('en')` in `afterEach`
re-renders the mounted `Review` outside `act()` and prints a console error. Unmount or wrap it in `act` first.

## The implementer's deviations
1. **0.85 for ceiling_fan, microwave, mirror and painting_frame:** agreed. These are the misfiring classes that can
   still qualify; television and the rest are RoomPlan duplicates.
2. **The 0.7 floor:** see finding 3.
3. **Snapshot before `stop()`, with a 3 s timeout:** correct and race-free. See finding 5 for the log gap.
4. **Native drops, `DETECTED_DROPPED`, glass_door:** correct. glass_door is already `null` in the class map, so its
   check is only a defence. See finding 4.
5. **Detected objects appended last:** correct, and tested under the 150 cap.
6. **`DETECTED_DROPPED` in the summary schema:** fine. See finding 7.
7. **Ekle/Kaldır only; hiding keeps `suggested`:** fine. Editing comes after Ekle.
8. **Floor items near a wall take only the yaw:** fine as specified, but see finding 1.
9. **Badge on the review screen only:** matches §8. The editor stays source-agnostic.
