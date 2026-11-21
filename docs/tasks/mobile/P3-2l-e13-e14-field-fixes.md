# P3-2l — E13/E14 field fixes: pinned plan, preview orbit limits

Status: spec rev 2, 2026-11-08. Branch `feature/p3-0-home-model`.
Origin: owner's phone test 2026-11-08 (home scan, 3 rooms: Living room, Other, WC).
- E14 passed. Its second step passed too, but "evi ters döndürebiliyorum": the home can be orbited until it is seen from below.
- E13: "plan ben aşağıya kaydırdığımda yukarıda sabit olarak kalsın, yeri değişmesin".

## 1. F1 Preview orbit limits (HomeCaptureHost.swift, `HomeCapturePreviewPanel`)
- **Current behaviour** (`HomeCaptureHost.swift:973-976`): `allowsCameraControl` with `.orbitTurntable` and no vertical limits, so the
  camera can pass under the floor or over the top.
- **Required:** the camera elevation above the horizontal plane through the target stays within **10°–85°**.
  - The home is never seen from below.
  - It never flips over the top.
  - Horizontal turning stays free.
  - Pinch-zoom and two-finger pan keep working.
- **Preferred:** `defaultCameraController.minimumVerticalAngle` / `maximumVerticalAngle`.
  - SceneKit measures these angles relative to the controller's current orientation and `worldUp`, which are not clearly
    documented. The implementer must make sure the limits mean "elevation above the horizontal" for a camera that starts at
    the K3 isometric pose (about 35.26° elevation).
  - If needed, set `worldUp = (0,1,0)` and re-apply the limits after `frameCamera` (also on level change).
  - If the limits cannot be made reliable, use the fallback: an `SCNSceneRendererDelegate` / `SCNCameraControllerDelegate`
    clamp. After the controller moves the point of view, compute the elevation of `pointOfView.position − target` and, if
    outside 10°–85°, rotate it back about the target on the vertical plane, keeping the distance. The fallback must not run
    every frame while idle (`rendersContinuously` stays false).
- Pure maths, such as the elevation and the clamp, goes into `HomeCaptureMath.swift` with XCTest coverage, e.g.
  `homeCapturePreviewClampElevation(eye:target:min:max:) -> SIMD3<Double>`. No new Swift files, because a new file would
  need a pod install.
- Pan must not move the target below the floor plane enough to look from underneath. The elevation check uses the current
  target.
- CON-12 guards (`HomeCaptureReleaseGuardTests.py`) must still pass.

## 2. F2 Pinned plan in the home openings sheet (HomeRoomOpenings.tsx)
- **Current behaviour** (`HomeRoomOpenings.tsx:571-583`): the `FloorPlanCanvas` is the first child of `home-openings-scroll`, so it
  scrolls away with the lists.
- **Required:** the plan sits in a fixed panel between the header and the scroll view. Only the lists below it scroll.
  - Plan panel height is `min(planNaturalHeight, 40% of window height)`, so the lists keep at least about half the screen.
    `useWindowDimensions` is used, so it follows rotation and Dynamic Type.
  - The plan keeps zoom and pan (P3-2g-g part D). Now that the plan is not inside the ScrollView, `usePlanScrollLock` is no
    longer needed for it: remove its use in this sheet. Leave the hook in place for the adder.
  - The plan-help text (`capture-openings-plan-help`) stays directly under the plan inside the fixed panel, unless that
    pushes the panel over 40%, in which case it moves to the top of the scroll content.
  - VoiceOver: the plan stays hidden from VoiceOver as today (decorative). The fixed panel must not trap focus.
  - Selecting a row in the lists still highlights the wall or opening on the pinned plan, which is now always visible.
    That is the point of the change.
- **Same treatment for `InteriorWallAdder.tsx:125-182`** (the "İç duvar ekle" sheet). Its plan is used to tap walls, so pinning
  it helps the same way.
- **Out of scope:** the single-room review (`capture-review.tsx`), `scan-summary.tsx`, `configurator.tsx`. They are a
  follow-up if the owner asks.

## 3. Tests
- **Swift:** `homeCapturePreviewClampElevation` — below 10° clamps to 10°, above 85° clamps to 85°, within the range is
  unchanged, distance is preserved, azimuth is preserved, and the degenerate case (eye straight above the target) is handled.
- **Jest:**
  - `HomeRoomOpenings`: the plan is outside `home-openings-scroll`, with a new `testID="home-openings-plan-panel"`. Selecting
    a wall row still sets the highlight prop on the plan. The scroll view no longer gets `scrollEnabled` from the lock.
  - Same for the adder (`interior-wall-add-plan-panel`).
- Existing tests are updated, not deleted.

## 4. Phone test (E13/E14 retest)
1. **E14:** orbit up and down hard. The home never shows its underside and never flips over the top. Zoom and pan still work.
2. **E13:** in Açıklıklar, scroll the lists. The plan stays at the top. Tap an interior wall row and the plan highlights it.

## 5. Rev 2 (architect review, Sonnet) — overrides §1–§3 where they differ
- **R1 Plan size (F2).** `FloorPlanCanvas` sizes itself as `width × 0.8` from onLayout (`FloorPlanCanvas.tsx:162, :423`), so no
  height cap and no clipping. The panel caps the **width** instead: `maxWidth = 0.4 × windowHeight × 600/480`, centred. In
  portrait this never binds (about 300 pt high). **In landscape the plan is not pinned**: it stays as the first scroll child,
  as today.
- **R2 Target clamp (F1).** Two-finger pan moves the orbit target, so an elevation limit alone can be defeated. Clamp in
  `renderer(_:updateAtTime:)` of an `SCNSceneRendererDelegate`, acting only when out of range:
  1. clamp the target's y to `[floorY, ceilingTopY]` of the shown bounds;
  2. clamp the elevation of `eye − target` to 10°–85°, keeping the distance and azimuth.

  Write both back to `defaultCameraController.target` and `pointOfView`. The maths goes in `HomeCaptureMath.swift`
  (`homeCapturePreviewClampElevation`, `homeCapturePreviewClampTarget`). Also set `minimumVerticalAngle` /
  `maximumVerticalAngle` after every `frameCamera` as a first line of defence. Device check required.
  `rendersContinuously` stays false, and `pauseRendering` is unaffected.
- **R3 Scroll lock.** Remove `usePlanScrollLock` from **both** sheets wherever the plan is pinned. In landscape the plan is in
  the ScrollView again, so the lock stays wired there. Keep the hook and its unit test. Update the
  `interiorWallAddingSheet.test.tsx:211-221` assertions.
- **R4 Help text.** The plan-help text always moves to the top of the scroll content. `OpeningWallPicker` stays first in the
  scroll content. In the adder, the help, status and snaps texts stay in the scroll content.
- **R5 Swift tests** go in the existing `HomeCaptureTests.swift`: clamp below and above the range, inside the range, distance and
  azimuth kept, eye straight above, target below the floor.
