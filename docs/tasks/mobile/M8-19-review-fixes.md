# M8-19 — Review fixes

Code review (2026-10-12): no blockers. Apply the items below to the same uncommitted change.

**Rules:** the same as in [M8-19-scan-mark-items.md](M8-19-scan-mark-items.md):
- simulator pod builds (Debug and Release) are allowed; no device build;
- no Metro or servers;
- isolated API e2e only, through the same wrapper;
- `/tmp/keyif-m8-19-*` paths;
- do not commit, and do not edit `M8-qa-status.md`.

## Must fix
1. **Single-match re-seat** (`SurfacePlacement.swift` ≈ 65–72). With no fit, do not translate by the wall centres.
   Project the live point straight onto the processed wall's plane (`placementWallPoint(point, wall:
   match.processed)`), then clamp. Add a test: the processed wall extends 1 m on one side, and the mark does not
   move along the wall.
2. **Changed live wall ids** (`RoomCaptureHost.swift` `reseatMarks`).
   - If `surfaceId` is not among the live walls captured at Done, fall back to the live wall nearest the mark point
     (≤ 0.3 m, by `placementWallPoint` distance), then use that wall's match.
   - Log whether the id or the fallback was used.
   - Test it.
3. **A failed tap keeps mark mode** (`mark(at:)`). Call `clearMarkMode()` only after a successful `marks.append`.
   On "hold steady", a miss or the wrong surface, keep the overlay and the selected key, and announce the message.
4. **Layout:** pin `markActions.bottomAnchor` to `statusLabel.topAnchor` (−8) so the buttons never cover the
   prompt at 1.6× Dynamic Type.
5. **A curtain on the ceiling.** For keys whose `allowedAnchors` include WALL, a CEILING mark within 0.3 m of a wall
   snaps to that wall: the same inward offset and rotation, with the top at the ceiling. Otherwise keep the current
   behaviour. Test it.
6. **An oversized key list** (`markDefaults.ts` ≈ 481). Never throw: fall back to `QUICK_MARK_KEYS` only, warn in
   dev, and capture continues. Test it.

## Should fix
7. Remove the unused `orientation` parameter of `placementRay`.
8. Build `PlacementRoom(room)` once per tap and pass it to both the placer and the snap.
9. Log `hit.kind` and the AR hit's surface next to `arDeltaCm`.
10. Add the Undo timer to `RunLoop.main` in `.common` mode.
11. In `completeScan`, filter out marks with any non-finite number before `result["marks"]`, so one bad mark can
    never fail the scan. Count them in the log.
12. **Glass door over a window.** A new glass DOOR that overlaps an existing WINDOW on the same wall is shifted to
    the nearest free span that fits. If none fits, it is dropped with `MARKS_DROPPED`. Test it.
13. `removeObject`:
    - the screen clears or adjusts the selected index;
    - add a test that `meta.objects[i].manual` stays aligned after a remove.
14. Add to the phone steps:
    - "Cancel | Ekle (12) | Bitti" must not truncate at 1.6×;
    - RoomPlan's coaching overlay and the camera feed still show under the mark overlay.

## Verify
- Swift tests;
- Debug and Release simulator pod builds;
- mobile eslint, typecheck and full jest;
- the three `expo export` platforms.

Add a "Review fixes" section to `M8-19-verification.md`.
