# M8-01b fix 2 — floor/ceiling placement never succeeds; slow decode (field data 2026-10-21)

**Field evidence:** two rooms, numbers only, from raw scans.
- **Every placed detection landed on a wall.** Study room: 234 of 234. Advisor room: 273 of 273.
- **FLOOR- and CEILING-anchored classes never placed (0 rows):** table, chair, bed, sofa, ceiling_fan, chandelier.
  Their boxes sit in plausible image positions:
  - ceiling items at upright top 0.0–0.14;
  - tables and chairs with upright bottom 0.78–0.99.

  Orientation is therefore fine. The CEILING ray (top-centre) and the FLOOR ray (bottom-centre) should hit the
  ceiling/floor planes, but no floor or ceiling `SurfaceHit` is ever produced from `PlacementRoom(live room)`.
- **The processed room's floor is valid:** 4 polygon corners, a sensible world rectangle, y = −1.55 with walls at
  −0.2 ± 1.35. The **live** room used during capture (`LiveRoomMailbox.peek()` → `PlacementRoom.init`) is the
  suspect.
- **Most likely cause:** the live `CapturedRoom.floors` has a floor whose `polygonCorners` are empty or degenerate.
  `edges` then becomes `[]`, and `contains()` is always false (SurfacePlacement.swift:114–146, `planes()` at 146).
  This also affects production M8-19 floor and ceiling marks, which have not been device-tested yet.
- **Slow decode:** post-processing takes p50 89 ms, against 17 ms for inference (Debug dev client, -Onone Swift).
  `detectorDecodeArrays` reads 8400 × 61 scores per frame element by element.

## Changes
1. **`PlacementRoom` robustness** (production code, keep the change minimal and covered by tests).
   - When the chosen floor polygon has fewer than 3 corners, or its area is under 0.5 m², use the existing
     wall-derived `edges` and floor height (the current `else` branch).
   - Always also keep the wall-derived edges (`wallEdges`).
   - `planes()` accepts a floor or ceiling hit when any of these holds:
     - `contains(point)` (the floor polygon);
     - `point` is inside the wall-derived polygon;
     - the horizontal distance from `point` to the nearest polygon edge is ≤ 0.30 m.
   - `snap()` keeps its current behaviour.
   - Put the polygon tests (point in polygon, distance to edges, degenerate-polygon check) in pure free
     functions, so the swiftc host harness can test them without RoomPlan. Cover:
     - a point inside;
     - a point outside but within 0.3 m;
     - a point outside by 1 m;
     - empty edges;
     - the fewer-than-3-corners fallback.
2. **Placement diagnostics** (DEBUG, detector block `placementDebug`, numbers only).
   - **Counters** for FLOOR/CEILING-anchored detections that reached the ray step:
     - `rays`;
     - `floorPlaneHits` and `floorAccepted`;
     - `ceilingPlaneHits` and `ceilingAccepted`;
     - `wallHits`;
     - `acceptedBy` = `{polygon, walls, margin}`;
     - `noHit`.
   - **Live-room samples:** at most one every 10 s, at most 40 in total. Each holds `{t, floors, floorCorners,
     floorArea, edges, wallEdges, floorY, ceilingY, walls, polygonSource: "floor"|"walls"}`.
   - **Rejected rays:** the first 40 rejected floor or ceiling plane hits, as `{t, cls, surface, point: [x, y, z],
     edgeDistance}`.
3. **Fast decode.**
   - Read each `MLMultiArray` through one base pointer and its strides, hoisted once per frame.
   - If the scores are Float16, convert the whole buffer to Float32 into a reusable buffer with
     `vImageConvert_Planar16FtoPlanarF`. When strides are contiguous, find the per-anchor best class with
     `vDSP_maxvi` over each 61-wide row. Fall back to the current loop for non-contiguous strides.
   - Keep the threshold, NMS and padding-centre semantics identical. The existing decode tests must still pass.
   - Add a host-harness timing check on a synthetic 1×8400×61 Float16 tensor: decode must be ≤ 15 ms on the Mac,
     even at -Onone.
4. Do not change thresholds, the class table, JS, the normalizer or the release guard.

## Verify
- Swift harness: same file list as in `M8-01b-verification.md`, plus any new file.
- Debug simulator pod build: `zsh /tmp/keyif-m8-01b-build.sh Debug review-with`.
- Mobile typecheck.
- Do not rerun prebuild unless the podspec changes. It should not.
- Append "Fix 2" to `M8-01b-verification.md`.
- No commit. Never stage the model. No Metro, API or worker actions; the owner's servers are running in their own
  tmux window, so do not touch them.
- Reply briefly in Turkish.
