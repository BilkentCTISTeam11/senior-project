# M8-19 — Mark items during the scan (path A)

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`. Spec and architect review now;
Codex implements it when its usage limit resets. Owner decision 17 (2026-10-12) in
[M8-00-plan.md](M8-00-plan.md).

Read first:
- [M8-00-plan.md](M8-00-plan.md): decisions 16 and 17, CON-12;
- [M8-02-frame-tap-probe.md](M8-02-frame-tap-probe.md) and its verification: the frame tap, and the probe's
  live-vs-processed wall drift and matching;
- [M8-03-taxonomy-constants.md](M8-03-taxonomy-constants.md): the registry and the Turkish-folded search;
- [M8-05-captured-object-keys.md](M8-05-captured-object-keys.md): `source`, `anchor`, `effectiveAnchor`;
- [M8-06-review-object-retype.md](M8-06-review-object-retype.md): the review sheet.

**Rules:**
- no new npm or CocoaPods dependencies;
- no physical-device build or install (the owner does it); prebuild and the simulator-only pod build are allowed;
- never start Metro on 8081 or any server from this worktree;
- jest and vitest only;
- no API or Prisma change, unless the architect review below says otherwise;
- `/tmp/keyif-m8-19-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

## Why
RoomPlan has 16 object categories and cannot learn new ones. The M8-01a spike found no licence-clean detector good
enough (decision 16). Chandeliers, pendants, spots, curtains, glass doors, AC units, rugs and radiators therefore
start as **items the user marks during the scan**:
1. tap "Add item";
2. pick a type;
3. tap the item on screen.

The tap becomes a ray that hits RoomPlan's live wall, floor or ceiling, and the item is saved with a 3D position,
an anchor and `source: 'MANUAL'`. No model is involved. The same ray-and-anchor code must later place the
detections of our own detector (path C, M8-18), so this task defines that interface.

## Privacy (CON-12)
- No image, pixel buffer, depth map or mesh is stored, logged or sent. A mark is numbers plus a key: position,
  anchor, surface reference and size.
- **The consent question goes to the architect.** Marks are user input, not derived from the camera. Does the
  CAPTURE consent text (v2: "walls, openings and furniture boxes") already cover them, or do they wait for the v3
  text (M8-08)? See the review section.

## Design

### 1. Placement core (Swift, `modules/capabilities/ios/SurfacePlacement.swift`, production)
**Interface, written so that the detector (M8-18) can call it the same way:**

```swift
struct PlacementRay { let origin: simd_float3; let direction: simd_float3 }        // world space
enum PlacementSurfaceKind: String { case wall, floor, ceiling }
struct SurfaceHit {
  let kind: PlacementSurfaceKind
  let surfaceId: UUID?            // RoomPlan wall identifier for walls; nil for floor/ceiling planes
  let worldPoint: simd_float3
  let normal: simd_float3
  let local: simd_float2          // wall: (along, up) from the wall's centre; floor/ceiling: world x/z
  let distance: Float             // from the ray origin, metres
  let method: PlacementMethod     // .capturedRoom or .arRaycast (for metrics)
}
protocol SurfacePlacer { func place(_ ray: PlacementRay, room: CapturedRoom?, frame: FrameSample?) -> SurfaceHit? }
func placementRay(screenPoint: CGPoint, viewSize: CGSize, frame: FrameSample, orientation: UIInterfaceOrientation) -> PlacementRay
```

The detector later builds `PlacementRay`s from 2D boxes:
- the box centre for wall items;
- the top-edge centre for ceiling items;
- the bottom-edge centre for floor items.

It then calls the same `SurfacePlacer`.

**Two methods. The spec compares them; the architect picks the default.**
- **(a) Live `CapturedRoom` intersection.**
  - Intersect the ray with the latest live `CapturedRoom` from `captureSession(_:didUpdate:)`:
    - each wall as a finite rectangle (transform + dimensions);
    - the floor plane at the lowest wall bottom;
    - the ceiling plane at the highest wall top.

    RoomPlan has no ceiling surface; on iOS 17, `floors` may give the floor.
  - Take the nearest hit within 8 m.
  - **Pros:**
    - lands on the same surfaces that are saved;
    - gives the wall identifier, so the mark can follow the wall when the processed room moves;
    - needs nothing from ARKit plane detection, which RoomPlan's session may not run.
  - **Cons:**
    - live walls lag and jump while RoomPlan refines them;
    - only walls, the floor and the ceiling can be hit, not the top of a cabinet.
- **(b) `ARSession.raycast`.**
  - Use `frame.raycastQuery(from:allowing: .estimatedPlane, alignment: .any)` on RoomPlan's own `arSession`.
  - **Pros:** hits any estimated surface (furniture tops, a curtain in front of a window).
  - **Cons:**
    - RoomPlan's configuration may not run plane detection (the probe records `planeDetection`);
    - the hit has no wall identifier, so it must be snapped to the nearest live wall or plane afterwards;
    - raycasting needs a live `ARFrame`, and we must not retain one.

**Default proposal:** (a) first; fall back to (b) only when (a) misses, then snap to the nearest live surface within
0.25 m. Record which method placed each mark, and how far (b) was from the (a) plane when both hit. Those numbers
go into the phone test.

**Frame source.** Reuse the M8-02 `RoomFrameTap`.
- On a tap, request a **one-shot** sample on the main queue: the camera transform, intrinsics, image resolution and
  display orientation.
- Never retain the `ARFrame` or the pixel buffer for marking; marking needs no pixels.
- Add a `sampleNow()` (or similar) to the tap that returns the metadata only.

### 2. Survive the processed-room drift
The processed `CapturedRoom` can shift and rotate walls relative to the live session; the M8-02 probe measures
this.
- **Store each mark relative to its surface:**
  - wall marks as `(surfaceId, along, up, offsetFromWall)`;
  - floor and ceiling marks as world x/z plus their kind.
- **When the scan is processed** (`captureView(didPresent:)`), re-seat every mark:
  1. Match live walls to processed walls. Reuse the probe's `matchRoomWalls`: by identifier first, then nearest
     with similar yaw. Move the matching code out of `#if DEBUG` into a production file; the probe keeps using it.
  2. A wall mark goes to the matched processed wall at the same `along` / `up`, clamped to the wall.
  3. Floor and ceiling marks use the rigid fit from the matched walls (`fitRoomWalls`). Ceiling y is the processed
     ceiling, and floor y the processed floor.
  4. A wall mark whose wall has no match keeps its world point transformed by the rigid fit, and gets
     `reseated: false`.

### 3. Native UI in `RoomCaptureHost`
**Controls.** An **"Add item"** button ("Eşya ekle") in the top control bar, between Cancel and Done. It has 44 pt,
Dynamic Type capped at 1.6× like the others, and is enabled only while scanning.

**The type sheet** (native, `UISheetPresentationController`, medium detent):
1. **Quick list**, in this order: `lighting.chandelier`, `lighting.pendant`, `lighting.spotlight`,
   `textiles.curtain`, `openings.glass_door`, `climate.air_conditioner`, `textiles.rug`, `climate.radiator`.
2. **Search field.** The list of pickable keys comes from JS in `startCapture` options as JSON: key, localized
   name, and the folded search terms that M8-03 produces. Swift folds the query with the same character map, and
   matching is substring on the folded terms. The registry is never duplicated in Swift by hand.
   - Pickable keys: the item, fixture and structure roles, plus `openings.glass_door`.
   - Excluded: `unknown`, other openings, surfaces.

**Mark mode.** After a type is picked:
- the status label says "Tap the chandelier on the screen" / "Ekranda avizeye dokun";
- a transparent overlay above `RoomCaptureView` catches **one** tap. The overlay must not block RoomPlan's own
  rendering. Remove it after the tap or on Cancel;
- the scan keeps running throughout.

**The accessibility alternative (no tap on the item):**
- Mark mode also shows a crosshair in the centre and a **"Mark at centre"** button ("Ortadakini işaretle").
  The ray goes through the screen centre, so a VoiceOver user aims the phone and presses the button.
- With VoiceOver on, the overlay is not an accessibility element, so VoiceOver focus stays on the buttons. The
  button is the primary path.

**Feedback.** After a mark:
- a short confirmation: "Chandelier added (ceiling)" / "Avize eklendi (tavan)", announced with
  `UIAccessibility.post(.announcement)`;
- a light haptic;
- an **Undo** button for 5 s that removes the last mark;
- a count badge on "Add item".
- **On a miss** (no surface within range): "Couldn't find a surface there. Point at the item and try again." /
  "Orada bir yüzey bulunamadı. Eşyaya doğrult ve tekrar dene."

**Limits:**
- at most 40 marks per scan;
- the anchor must be in the key's `allowedAnchors`. If the hit surface is not allowed (a rug tapped on a wall), say
  so ("Halı zemine yerleştirilir; zemine dokun") and do not save.
- `openings.glass_door` only on walls.

**Labels.** All new strings come from JS through the existing `labels` dictionary, TR and EN.

### 4. Serializer and result
CaptureResult v2 gains an optional `marks` array (additive; v1/v2 readers ignore it):

```json
{ "key": "lighting.chandelier", "anchor": "CEILING", "surface": "ceiling",
  "position": [x, y, z], "surfaceId": "…", "along": 0, "up": 0,
  "method": "capturedRoom", "reseated": true }
```

- Positions are in the processed room's world space, like every other element.
- Raw scans (M7-06b) include `marks`, because they stay on the device.

### 5. JS: normalizer and defaults (`normalizeCapture.ts`)
**Size defaults.** Add a table in mobile, `src/capture/markDefaults.ts`, for the quick keys plus a generic default
per anchor:
- chandelier 0.6 × 0.6 × 0.6;
- pendant 0.35 × 0.35 × 0.5;
- spot 0.1 × 0.1 × 0.05;
- curtain 2.0 × 0.15 × 2.4 (height clamped to the ceiling);
- AC 0.9 × 0.25 × 0.3;
- rug 2.0 × 1.4 × 0.01;
- radiator 1.0 × 0.1 × 0.6.

**Each mark becomes a captured object:**
- `category` = key, `source: 'MANUAL'`, `anchor` = the hit anchor (explicit, user-chosen; this is not the derived
  anchor M8-05 forbids storing);
- no `rawCategory`. Leave it out, so restore and classifier rules (M8-05b) skip it. The architect confirms the
  `toCaptureKey` path for manual records;
- position by anchor:
  - **ceiling:** the box top at the ceiling;
  - **floor:** bottom 0;
  - **wall:** the box back against the wall, with `rotationY` facing into the room, centred on the hit;
- `userCorrected: false`;
- it counts toward the 150 cap: marks are kept first; RoomPlan objects are dropped beyond the cap.

**`openings.glass_door` marks become openings, not objects:**
- a `DOOR` on the matched wall, offset centred at the hit;
- width 0.9 and height 2.1, clamped to the wall;
- edited with the M8-04 sheet.

The `meta.objects[i]` / `meta.openings[i]` entry gets `{ manual: true, method, reseated }`, memory only.

### 6. Review (M8-06 sheet)
- Manual objects show a badge "Added by you" / "Sen ekledin".
- Their sheet adds **size fields** (width, depth, height; `LengthField`, locale format), because the size is only
  a default. M8-06 does not edit sizes for RoomPlan objects; that stays out of scope.
- Manual objects get **Remove** ("Kaldır"), which splices the object and its meta. RoomPlan objects keep hide only.
- Retype works as for other objects. The key list is filtered to keys whose `allowedAnchors` include the mark's
  anchor.

### 7. API
`source: 'MANUAL'` and explicit `anchor` are already accepted (M8-05). Check that `rawCategory` can be absent for
new-format records and that the `category` key rule still applies. The architect decides whether a manual record
without `rawCategory` needs the key-format rule too.

## Tests
- **Swift (unit-testable pure parts, in the simulator pod build or as plain functions with a test harness, as
  M8-02 did):**
  - ray–rectangle and ray–plane intersection;
  - the nearest-hit choice;
  - a ray parallel to a plane;
  - a hit outside a wall's extent;
  - re-seating with a matched wall, an unmatched wall and a rigid fit;
  - the anchor/key check;
  - folding parity with the M8-03 JS fold on a fixed list of Turkish strings (generate the expected values in JS).
- **Jest:**
  - the normalizer with `marks`: each anchor's position rule; defaults; the 150 cap ordering; glass door → opening;
    meta alignment;
  - review: badge, size fields, Remove, filtered retype;
  - the `startCapture` options carry the pickable keys and folded terms;
  - privacy allow-list unchanged (`marks` never in the POST body; only the derived objects and openings);
  - `toCaptureKey` / `effectiveAnchor` on manual records.
- **No physical-device run here.** Write the phone checklist.

## Verify
- Simulator pod build.
- Swift tests as in M8-02.
- Mobile eslint, typecheck, full jest and the three `expo export` platforms (`/tmp/keyif-m8-19-export`).

Write `docs/tasks/mobile/M8-19-verification.md` with the owner's phone steps:
1. Mark a chandelier, two spots, a curtain, a rug and a radiator during a scan, and one glass door.
2. Try a rug on a wall and see the refusal.
3. With VoiceOver on, mark one item with "Mark at centre".
4. Undo once.
5. Finish, and check positions on the review plan and in the editor.
6. Read the per-mark method and the re-seat result from the dev log.

## Architect review (must follow; overrides anything above)

**A. Method default: (a), live `CapturedRoom` intersection, for every saved mark.**
- All 8 quick keys anchor to WALL, CEILING or FLOOR, so (b)'s advantage, hitting furniture tops, does not apply.
  (a) also gives the wall id that re-seating needs.
- (b) is a fallback only. Build `ARRaycastQuery(origin:direction:allowing: .estimatedPlane, alignment: .any)` from
  the **same `PlacementRay`** and run it with `arSession.raycast(_:)` on main. It needs no `ARFrame`; drop
  `frame.raycastQuery(from:)`.
- A (b) hit counts only after it snaps to a live surface within 0.25 m; otherwise it is a miss.
- When both methods hit, log `arDeltaCm`. Whether RoomPlan's session yields estimated planes is unconfirmed; phone
  step 6 settles it (per-mark `method`, `arDeltaCm`, and the probe's `planeDetection` on the same scan).
- **Ceiling plane** = the **median** live wall top, matching the normalizer's median `ceilingHeight`. **Floor** =
  iOS 17 `floors`, else the lowest wall bottom.

**B. Consent: no bump for M8-19; v2 covers marks** (pending the owner's confirmation).
- A mark leaves the phone only as a furniture box (`capturedObjects`) or an opening, and v2 names both ("walls,
  openings and furniture boxes").
- Camera pose and intrinsics are used in memory only.
- M8-08's v3 text adds "including items you mark yourself".
- Add a test: `marks`, `method`, `surfaceId`, `arDeltaCm` and every camera value are absent from the POST body.

1. **Live room in production.**
   - Today `captureSession(_:didUpdate:)` is DEBUG/probe-only (`RoomCaptureHost.swift` ≈ 220, 235–238), and
     `RoomProbeLatestRoom` is DEBUG-only and close-once.
   - Add a production `LiveRoomMailbox` with `peek()` (each tap) and `close()` (Done).
   - Always snapshot the live walls at Done. The probe reuses both.
   - `matchRoomWalls` / `fitRoomWalls` are already production code (`CaptureUtilities.swift` ≈ 182, 227); do not
     move them.
2. **Frame metadata, not `FrameSample`.**
   - `FrameSample` retains `capturedImage`, and in release the tap never starts (no consumers).
   - Add `struct FrameMetadata { cameraTransform, intrinsics, imageResolution, displayTransform, trackingState }`
     and `static func RoomFrameTap.metadata(session:viewport:orientation:)`. It reads `session.currentFrame`,
     copies the numbers and drops the frame inside the function.
   - `SurfacePlacer.place` takes `FrameMetadata?`.
   - Refuse a mark unless `trackingState == .normal`, with a "hold steady" message.
3. **Screen point → ray.** `captureView` is not full-screen.
   - Pin the overlay and the crosshair to `captureView`, and use its coordinates.
   - Viewport → image: `displayTransform(for: orientation, viewportSize: captureView.bounds.size).inverted()`, then
     × `imageResolution`.
   - Camera ray = `((u−cx)/fx, −(v−cy)/fy, −1)` transformed by `cameraTransform`.
   - This assumes aspect-fill. Phone step: tap a door's 4 corners and log the hit error.
4. **Re-seat by world point, not stored along/up.** `matchRoomWalls` matches yaw modulo π, so `along` could mirror.
   1. Apply the rigid fit to the live hit point.
   2. Project it onto the matched processed wall's plane, then clamp it to the wall.

   With no fit (fewer than 2 matches), use the matched wall alone. With no match, keep the point and set
   `reseated: false`. Keep `surfaceId`.
5. **No modal sheet.** `host.dismiss` (`CapabilitiesModule.swift` ≈ 314) would dismiss only a presented sheet and
   strand the host. Build the type picker as an **in-host bottom panel** (a child view). If a sheet is unavoidable,
   `tearDown()` first calls `presentedViewController?.dismiss(animated: false)`.
6. **Keys to Swift.**
   - `startCapture` options are `[String: String]`, so send `options.markKeys` as a JSON string
     `[{ key, name, anchors, terms }]` in picker order, at most 64 KB.
   - Export the M8-03 fold as `foldCaptureText` and use it to make `terms`.
   - Swift folds with `precomposedStringWithCanonicalMapping`, then the same letter map, then `lowercased()`.
   - Rank exact, then prefix, then substring.
   - Pickable keys follow M8-06's `pickable()` rule, plus `openings.glass_door`.
7. **Mark shape:** `key`, `anchor`, `surface`, `position`, `surfaceId?`, `method`, `reseated`, `arDeltaCm?`.
   - Add `marks?` to the v2 type in `types.ts`.
   - `along` / `up` are internal; drop them from the result.
8. **Normalizer.**
   - **Wall orientation:** snap wall marks to the nearest `floorPolygon` wall within 0.3 m, and use that wall's
     inward normal for `rotationY` and the back-against-wall placement. Never use RoomPlan's wall normal.
   - **No silent drops:** manual marks are clamped into the polygon, not dropped by the point-in-polygon filter.
     Anything that still fails goes into a new `MARKS_DROPPED` warning.
   - **Caps:** marks go first for both the 150 object cap and the 20 opening cap (which is sorted by area).
   - **Glass doors:** a glass-door mark inside an existing DOOR or OPENING span on the same wall converts that
     opening to DOOR and sets `meta.manual`. Do not add a duplicate.
9. **Confirmed behaviour.** Records with no `rawCategory` are skipped by the classifier,
   `toCaptureKey('lighting.chandelier')` resolves through the `.` branch, and `effectiveAnchor` returns the explicit
   anchor. Add jest tests for all three.
10. **Rug obstacle (scene-engine change).** `isCapturedFloorObstacle` would make a 1 cm rug a floor obstacle.
    - Exclude visible captured objects whose effective key is `textiles.rug` (or a descendant), or that have a
      FLOOR anchor and height ≤ 0.03.
    - Add tests.
11. **API DTO, the one allowed API change.**
    - A record with `source` MANUAL or DETECTOR must pass the well-formed-key rule and the lowercasing. Extend the
      condition (`room.dto.ts` ≈ 184, 193) to
      `rawCategory !== undefined || source === 'MANUAL' || source === 'DETECTOR'`.
    - API e2e is isolated only (`keyif_mobile_e2e` + Redis db 5), and the temporary worker is stopped afterwards.
12. **Review Remove.**
    - Remove splices `capturedObjects`, `meta.objects` and `objectEdited` together.
    - Size edits set `userCorrected: true`.
    - Retype keeps `source: 'MANUAL'` and the anchor. Filter the candidates by anchor first.
13. **Lifecycle.**
    - "Add item" and mark mode exist only in `.scanning`; Done or a failure clears mark mode.
    - `tearDown()` clears the marks, overlay, panel and Undo timer.
    - Marks are frozen at Done and re-seated in `didPresent`, before `completeScan`.
14. **Accessibility.**
    - "Mark at centre" is the primary path.
    - The overlay has `isAccessibilityElement = false` and no `.allowsDirectInteraction`.
    - Entering mark mode announces the prompt, and the crosshair sits at `captureView`'s centre.
    - The panel and search field have labels, and the results are list rows.
15. **Smaller items:**
    - the overlay is a clear, non-opaque `UIView` with one `UITapGestureRecognizer`; confirm on the phone that
      RoomPlan's coaching overlay still renders;
    - the RoomScanStore summary also counts `marks`;
    - log the `matchRoomWalls` result (`byIdentifier` counts) beside each mark's `reseated`;
    - the verification doc notes that a curtain with bottom 0 is a thin floor obstacle (accepted).
