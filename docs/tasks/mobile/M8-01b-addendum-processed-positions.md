# M8-01b addendum — cluster positions in processed-room coordinates (dev only)

**Why:** detector clusters are logged in live-session coordinates, while the raw scan's RoomPlan `objects` are in
processed-room coordinates. RoomPlan's processed room can shift relative to the live session. To compare our
placements with RoomPlan boxes (the M8-01b alignment check), clusters also need positions in processed
coordinates. Manual marks already handle this through
`matchRoomWalls` → `fitRoomWalls` → `placementFitPoint` (`reseatMarks` in RoomCaptureHost.swift).

## Change (DEBUG only, detector on only)
- **Where:** in `RoomCaptureHost.completeScan`, after `detectorResult` is available and before it is merged into
  `result["detector"]` (around line 441).
- **Compute the fit once:**
  `let fit = fitRoomWalls(matchRoomWalls(live: liveWalls, processed: PlacementRoom(room).walls))`.
  Reuse the exact helpers that `reseatMarks` uses; do not duplicate their maths.
- **For each `clusters[i]`** that has a 3-number `position`:
  - add `processedPosition` = `placementFitPoint(position, fit:)` when `fit != nil`;
  - add `processedPosition` = `null` otherwise.
- **For each detection row** that has `placed.position`: add `placed.processedPosition` in the same way.
- **Add a `fit` object to the block:**
  - `{matchedWalls: Int, byIdentifier: Int, applied: Bool}`;
  - the match counts come from `matchRoomWalls`, as in the existing DEBUG `NSLog` in `reseatMarks`.
- **Safety:**
  - every value must be finite, or it is dropped;
  - the whole block still goes through `detectorBoundedJSON` and the existing validate-or-remove fallback;
  - when the detector is off, nothing changes.
- **Do not modify** marks, `reseatMarks`, the serializer, normalizer or any JS.

## Tests and verification
- Add a host test in `RoomDetectorTests.swift` for a pure helper, for example
  `detectorApplyFit(rows:fit:)` placed in `RoomDetectorMath.swift`. Cover:
  - a known translation plus yaw fit moves `position` to the expected `processedPosition`;
  - `nil` fit gives `null`;
  - non-finite values are dropped.

  If `RoomRigidFit` cannot be used from the math file without pulling in ARKit or RoomPlan, pass a plain
  rotation/translation struct instead.
- Rerun:
  - the Swift tests (same swiftc harness);
  - the Debug simulator pod build (`zsh /tmp/keyif-m8-01b-build.sh Debug review-with`);
  - mobile typecheck, as a sanity check.
- Do not rerun prebuild: the pods stay as they are, opted in with `KEYIF_DETECTOR=1`.
- Append a short "Addendum" section to `M8-01b-verification.md`.

## Rules
- Same restrictions as `M8-01b-codex-task.md`: no commit, no device build, no Metro on 8081.
- Never stage the model folder.
- Reply briefly in Turkish.
