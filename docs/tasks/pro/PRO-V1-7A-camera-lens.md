# PRO-V1-7A: camera lens (focal length, camera height, vertical correction)

ClickUp: [v1-7](https://app.clickup.com/t/z8tj1j61xb), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch
`feat/pro-v1-7a-camera-lens`, from `main` 858bc075f. Saved cameras (`docs/tasks/S1-01-saved-cameras.md`) and Render
(`S1-04`) are the base.

Status: spec independently reviewed (approved with changes, section 10, folded in below) and implemented; the diff was
independently reviewed (no critical or high finding) and its findings are fixed (section 11). D2, D3, D8 and D9 are decided (section 9).

## 1. Goal and acceptance

Presentation-quality framing: the user picks a real lens (24–35 mm recommended), sets the camera height, and keeps vertical
edges vertical (2-point perspective), in the live view, in a saved camera and in Render.

ClickUp acceptance for all of v1-7: "a room with 4 cameras produces 4 renders with one command; verticals are parallel". This part delivers:

- **Verticals are parallel:** with "Düşey düzeltme" on, the floor and ceiling ends of every vertical edge have the same screen x
  (1e-9 NDC for the camera matrices). In pictures (the live canvas and a traced render) it is measured on the pixels of a door jamb, one edge position per row over
  up to 25 rows: the mean of the top third and of the bottom third differ by less than 0.5 px, and all rows lie within 1 px of each other (a single row carries
  pixel noise). This holds in the live view, after restoring a saved camera, and in Render.
- Focal length and camera height change the live view at once and are kept by a saved camera.
- A camera saved before this change parses, restores and renders exactly as today.
- With the build flag off the editor looks and behaves as today.

The batch command, and saving renders to a project, are v1-7b.

## 2. What the code does today (checked, not assumed)

| Question | Answer |
| -------- | ------ |
| Does the path tracer honour an off-axis projection? | **Yes, through `setViewOffset`; not through a hand-written matrix.** `WebGPUPathTracer.setCamera` (three-gpu-pathtracer 0.0.27, `src/webgpu/WebGPUPathTracer.js:779-797`) sets `coordinateSystem`, calls `camera.updateProjectionMatrix()` and builds rays from `matrixWorld * projectionMatrixInverse`. That call overwrites a matrix written by hand, but `PerspectiveCamera.updateProjectionMatrix` (three 0.186.1, `PerspectiveCamera.js:353-380`) applies `camera.view`. |
| Proven on the GPU? | **Yes.** On this server's RTX 4070 Ti, headless Chromium traced two vertical emissive bars from a camera 14° down (960×600). Bar centre x at rows 30 / 300 / 570: without correction 221.4 / 246.0 / 270.5 px; with level camera + view offset **238.72 / 238.74 / 238.73 px**, where three's own projection says 238.743. |
| The denoiser guides and the night key rays? | Both follow it. `OIDNDenoiser` rasterizes its guides with `renderer.render(scene, camera)` (`OIDNDenoiser.js:283-318`). `castKeySamples` uses `Raycaster.setFromCamera`, which unprojects; its `cos³α` weight is measured from the image-plane normal, which is what a shifted lens needs. |
| Does the render camera keep the offset? | Yes. `buildRenderScene.ts:418-429` copies the live camera (`copy` clones `view`), takes its world pose, sets the output aspect and updates the projection. The offset is stored as a ratio (`offsetY / fullHeight`), so another aspect or size keeps the vertical framing. |
| Who else uses `setViewOffset`? | The rig only: the phone kitchen sheet effect (`CameraRig.tsx:113-119`) and inspect (`applyViewOffset`, `:483-489`). Each **sets or clears the whole offset**, so they would erase a shift. The interior framer reads `cam.view.offsetY` as the kitchen offset (`:497`). `setViewOffset` also overwrites `camera.aspect` with `fullWidth / fullHeight`, so it must get the real canvas size. |
| OrbitControls? | `update()` calls `object.lookAt(target)` every frame, so any orientation other than "towards the target" is lost each frame. ORBIT allows a polar angle of 10°–88°: the camera can never be level today. |
| CAMERA_OUTSIDE, wall and ceiling fade? | They read the eye **position** only (`buildRenderScene.ts:215-219`, `nextWallVisibility`, `ceilingVisible`), so focal length and correction cannot change them. Camera height can. |
| Capability? | An older web bundle that declares `saved-cameras-v1` would strip an unknown key on its next save. The repo rule (`capabilities.ts`) is a new key for every later field. `modular-v2` is the precedent for a second key under the same flag and the same API check. |

## 3. Decisions

| #  | Decision | Why |
| -- | -------- | --- |
| D1 | **Correction = level camera + vertical view offset.** Target at the eye's height, offset `s` as a fraction of the frame height (three's sign: `s > 0` moves the picture up, the frame looks lower). For an eye `h` above the old target at horizontal distance `d`: `s = (h / d) / (2·tan(fov/2))`, which keeps the old target at the same screen point. Off is the inverse, `target.y = eye.y − 2·s·tan(fov/2)·d`, exact while the resulting view is within the orbit limits; a view shifted to the horizon or above lands on the 88° limit. | A level camera has the vertical axis parallel to the image plane, so depth and lateral position are constant along a vertical edge; the offset only slides the window. It fits OrbitControls (the level pose *is* "look at the target") and is the one route the tracer supports. |
| D2 | **Sensor: full frame 36 × 24 mm, 36 mm on the longer side of the picture** (three's `filmGauge = 36`, Blender's "Auto"). `fov = 2·atan(18 / (mm · max(aspect, 1)))`. **The stored truth stays the vertical `fov`.** A canvas resize keeps `fov` (as today) and the mm readout follows. A saved camera's mm is the one at its saved `aspect`, which Render uses. | Matches what interior designers type into V-Ray, Corona or Blender. Storing mm as well would create two truths and could break the exact restore. Today's 50° is 24 mm at 1440×900, 22 mm at 16:9 and 39 mm on a 390×844 phone. |
| D3 | Focal length 16–70 mm, step 1, quick buttons **24 / 28 / 35**, hint "İç mekân için 24–35 mm önerilir". `fov` is clamped to the schema's 10–120°. A live value outside 16–70 is shown as it is. The camera does not move. With correction on, `s` is rescaled by `tan(old/2) / tan(new/2)` so the aimed point stays put, from the shift and lens before the first focal change, so passing through a clamped value loses nothing. | Changing a lens does not move the tripod. |
| D4 | Camera height = eye above **the floor under the eye** (`floorElevationAt`, as the walkthrough), from 0.30 m to 0.10 m under **the ceiling above the eye** (`ceilingElevationAt`, which is exact for dropped areas, frames and slopes), on the designed room, step 0.05. **Correction off:** the eye moves vertically and keeps looking at the same target. The target then follows where OrbitControls would refuse the pose: past 88° it goes down with the eye; under 10° from straight down it goes up until the view is 10°; nearer than 1.2 m it is pushed out along the view ray (the picture does not change). **Correction on:** eye and target move together and stay level, and `s` is recomputed so the aimed point (the middle of the picture at the target's distance) stays where it is, clamped to ±1. **Both ways, a run of height changes is computed from the pose it started with**, so down and back gives the same view although a limit was hit on the way. A run ends when anything else changes the camera: an orbit, pan or zoom, another lens control, a restore, reset, focus, a view change or inspect. An eye above the ceiling is shown as "tavanın üstünde", and the first slider step brings it below the ceiling. The default 3D eye is **also outside the walls**, so Render still refuses it (CAMERA_OUTSIDE); the panel says when the eye is outside and promises nothing. | Moving eye and target together from the default view would put the target metres under the floor. A pose inside the mode's limits does not jump on the next drag. |
| D5 | While correction is on and nothing flies the polar angle is locked to 90°: `minPolar = maxPolar = π/2` in the props **and in every direct write to the controls** (restore landing, slider, inspect exit). `restoreLimitsFor` knows the shift and the lock wins over any other limit. A drag turns around the target, pan and zoom work, and "Dikey kaydırma" (±100 % of the frame height, shown as up = positive) changes the framing. | Any tilt would make verticals converge again. It also keeps the camera height constant while turning, which is what a tripod does. |
| D6 | Correction is refused when it needs `abs(s) > 1` (a steep look down), with a reason; nothing changes. A focal change that would exceed 1 clamps `s`. | Beyond one frame height the picture is extreme stretch. The default 3D view needs about 0.6–0.8 and is accepted. |
| D7 | **The lens belongs to the pose.** Reset, focus, a view change and the interior framer return to 50° with no correction, as today. Inspect puts the lens aside and its fly-back restores it. The configurator round trip (`pendingCameraPose`) keeps it. | One rule, no lens that survives from an unrelated view. |
| D8 | Controls work in **ORBIT ("3D") only**. | Render accepts ORBIT only; the wall view is already level and fitted; top views cannot be corrected. |
| D9 | **No Pro gate**, the same as saved cameras and Render. | Neither checks `proTools` today; adding a gate is a product decision. |
| D10 | New optional field `verticalShift` on a saved camera, and a new capability **`saved-cameras-v2`**, gated by the **existing** `SAVED_CAMERAS_ENABLED` and `assertSavedCameras`. No new server flag, no `features` field. | The API check already compares the whole camera entry. A new `features.cameraLens` would change the OpenAPI document and the api-client. The web already hides "save" when saved cameras are off, so the two switches cannot disagree. |
| D11 | The controls sit behind a web build flag **`VITE_CAMERA_LENS`** (`1` = on, empty = off), like `VITE_AREA_LISTS`. Off: no menu item. A stored `verticalShift` still restores, renders and round-trips, and the key is always declared. | New behaviour ships off; a corrected camera is never shown wrong by a build that has the code. |
| D12 | **Reading rule:** a stored `verticalShift` counts only on an ORBIT camera with `abs(target.y − position.y) ≤ 1e-6`; otherwise the camera is an uncorrected one. One function, `savedCameraPose`, is used by restore, by `poseMatches` and by `cameraFromSaved` (the rebuild-from-fields helper for v1-7b). `saveCamera` writes `target.y = position.y` exactly. | A forged or damaged entry must not lock the view onto a tilted pose. |

## 4. Model (`packages/scene-schema`)

```ts
/** PRO-V1-7A (`saved-cameras-v2`): present = vertical correction on. The camera is level (target.y = position.y) and the frame is
 *  moved by this share of its height (three's view offset: > 0 = the frame looks lower). 0 is "on, not shifted". Absent = off. */
verticalShift: z.number().min(-1).max(1).optional(),
```

- `requiredSceneCapabilities`: `saved-cameras-v2` when any camera has `verticalShift`; `v1` is still needed for any camera.
- "Level when `verticalShift` is present" is guaranteed by the writer and by the reading rule (D12). It is not a zod rule: a stored scene must keep parsing.
- Focal length and height need no field: they are `fov` + `aspect` and `position[1]`.
- **For v1-7b:** `position`, `target`, `fov`, `aspect` and `verticalShift` define the projection completely; a test rebuilds the camera
  from those fields alone and compares matrices with the live one.

API (compile-enforced registries only): `SCENE_FEATURE_CHECKS['saved-cameras-v2'] = 'assertSavedCameras'`, and the share-copy `refusals`
entry (never refuses, because `cameras` is stripped from copies). No Prisma change, migration, endpoint, or OpenAPI/api-client change.

## 5. Web (`apps/web/src/editor`)

- **`three/lensMath.ts`** (pure): `focalOfFov`, `fovOfFocal`, `correctPose`, `uncorrectPose`, `withFocal`, `withEyeHeight`, `cameraFromSaved`. The pivot is kept
  within the mode's distance and polar limits by moving it along the view ray, which does not change the picture.
- **`CameraPose` and `PendingCameraPose`** get `verticalShift?: number`. Every pose copy goes through one helper, `copyPose`: `exitPose`, `planInspect`'s return pose,
  `setInspectReturnPose`, the configurator snapshot, the pending-pose flight and mount restore, the restore flight and a zoom that interrupts a flight.
- **`CameraRig.tsx`**:
  - One function composes the offset: lens shift × height + the kitchen offset or inspect's own offset (the lens is aside while inspecting; the flights in and out blend it). With no shift and no sheet it
    calls `clearViewOffset()` exactly as today. It replaces the three separate set/clear sites; the orthographic top view keeps its kitchen offset and
    unmounting still clears the offset (the walkthrough shares the camera). The framer reads the kitchen offset, not `cam.view`.
  - `applyPose` sets the shift; a flight blends it with the polar angle and lands on the exact value.
  - The D5 lock. The other limits are widened for the applied pose with the existing `restoreLimitsFor` mechanism.
  - The pose source returns `verticalShift`. Sliders cut (`applyPose`); the correction switch flies (a cut under reduced motion).
- **`cameraLens.ts`** (beside `savedCameraSource.ts`): the rig registers how a change is applied and publishes a rounded readout (focal length, height
  and its range, above the ceiling, outside, shift, ready) while the panel is open, written only when a value changes.
- **Store**: `saveCamera` writes `verticalShift` (ORBIT only); `Sheet` gets `'cameraLens'`. View state: never dirty, never in undo.
- **Render**: `poseMatches` also compares `verticalShift` (absent and 0 differ), so a render never starts on the wrong framing. The tracer and
  `buildRenderScene` need no change.
- **Capability header**: add `saved-cameras-v2` to `SUPPORTED_SCENE_CAPABILITIES`.

### UI

`chrome/CameraLensSheet.tsx`, mounted in `EditorShell.tsx` with the other sheets.

- **Entry:** Kamera menu → "Lens ayarları", under the views. It opens the shared `Sheet` (420 px card on desktop, bottom sheet at 390 px). Sliders
  cannot live in the menu: it is an ARIA menu that owns the arrow keys.
- **Controls** (existing range style, chip and `role="switch"`): Odak uzaklığı (24 / 28 / 35 chips + slider), Kamera yüksekliği, Düşey düzeltme,
  Dikey kaydırma (only while correction is on), "Varsayılana dön" (50°, correction off; the eye stays). Opening the panel ends a product inspection, as every such sheet does.
- **Save:** a line points to "Bu görünümü kaydet" in the Kamera menu; there is no second save form. Hidden while saved cameras are off.
- **States:** another view → controls disabled, reason text and a "3D görünüme geç" button. Camera moving → sliders disabled with their last values; the
  switch that started the flight keeps the keyboard focus. Too steep →
  reason under the switch (`role="alert"`). Not offered in read-only, during an AI proposal (`openSheet` already refuses) or in the walkthrough.
  Where it is not offered, a restored corrected view stays level and locked until a reset or another view; that is intended.
- **Phone:** the sheet covers the lower part of the canvas and the view is **not** shifted for it, so the canvas always shows the frame that will be
  saved; dragging the sheet to its small stop shows all of it.
- **Keyboard:** native range keys, the sheet's focus return and Escape (from a focused slider the sheet closes itself, because the page's shortcuts skip inputs). Each slider has `aria-valuetext` with its unit.
- **i18n:** `editor.lens.*` in `tr.json` and `en.json`: `title, open, focal, focalValue, focalHint, height, heightValue, aboveCeiling,
  outside, correction, correctionHint, shift, shiftValue, reset, saveHint, wrongView, goTo3d, tooSteep`.

### Flag files

`.env.example` and `infra/.env.production.example` document `VITE_CAMERA_LENS=`. To be switchable in a deployed image it also needs one `ARG/ENV` pair in
`infra/docker/web.Dockerfile` and one line in `infra/docker-compose.tunnel.yml`. Rollout: deploy API and web from the same `main`, confirm the API, then build the web with the flag.

## 6. Tests

- **Lens maths:** mm ↔ fov round trip, equal to three's `getFocalLength` at `filmGauge = 36`, aspects 2.37, 1.6 and 0.46; correction on → off
  returns the pose; the aimed point's screen position is unchanged by on, off and a focal change; height rules, 1.2 m pivot, `abs(s) > 1` refused.
- **Numeric proof:** project floor and ceiling points of every room corner and door jamb in front of the camera with three's `PerspectiveCamera`;
  `abs(x_top − x_bottom) < 1e-9` with correction, **on the camera the rig produces and on the one `buildRenderScene` returns**. Negative control: the
  pitched camera from the same eye fails it.
- **Rig (the mounted `CameraRig` with r3f-like prop diffing and real OrbitControls, the `CameraRig.savedCameras.test.tsx` harness):** a vertical drag
  after each of: instant restore A → B, the same camera twice, a slider change, inspect exit, a user move that clears the restore limits: still level,
  same shift. Height runs down and back and up and back, both with correction on and off. A pan clamped at the ceiling stays level; no jump on the drag after a height change.
- **Old camera:** position, target, fov, `projectionMatrix` and `matrixWorld` equal literals recorded on `main` before the change.
- **Rig, offsets:** kitchen offset + shift add up; closing the sheet keeps the shift; the walkthrough gets a clean camera; TOP_DOWN keeps the kitchen
  offset; inspect, configurator, reset, view change, zoom during a flight.
- **Heights** on a raised area and under a dropped ceiling area.
- **Render:** the built camera's projection equals the live one at the same aspect, and has the same vertical extents at another; `poseMatches`.
- **Schema, API, declarations:** parse with and without the field, limits, both keys required; flag off refuses a changed `verticalShift` (422) and
  keeps a stored one; a v1-only client gets 409; the share copy strips it; pinned capability lists updated.
- **UI (RTL):** flag off = no item, each state above, keyboard, tr/en parity.
- **Playwright** (`e2e/camera-lens.spec.ts`, own config, mocked API, loopback port), at 1440×900 and 390×844: set 28 mm, 1.40 m, correction → measure a
  door jamb's verticality in the canvas pixels → save → move → restore → frames identical byte for byte → reload → restore. Also Render from the
  saved camera with the existing stub, a drag after two instant restores (the production controls), the default view corrected and lowered to 1.40 m, and the unchanged saved-cameras, inspect, render and presentation suites.
- **Real WebGPU:** works here in the headless shell with `--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan
  --ignore-gpu-blocklist` (adapter `nvidia / lovelace`); without the flags there is no adapter. One opt-in Playwright project renders a corrected
  saved camera through the real tracer and measures the jamb. It is skipped where there is no adapter and is not part of CI. On the shared server it runs through the
  `heavy.sh` lock.
- `pnpm lint`, `typecheck`, `test`, the API e2e, and `api-client check` (must show no change).

## 7. Risks

- **Exact restore (S1-01):** the offset code is shared by kitchen, inspect and lens. The matrix snapshot test and the existing suites guard it.
- **Edge stretch:** a strong shift stretches the far edge, as a real shift lens does. The hint and D6 limit it.
- **Existing behaviour, not changed:** with the phone kitchen sheet open, its offset is also copied into a render today. Lens shift is not affected.
- **API rollback loses the field silently:** an API without `verticalShift` strips it when a design is saved, and the camera comes back level but
  unshifted. Turn `VITE_CAMERA_LENS` on only after the API that knows the field is confirmed live; to roll back, turn the web flag off first.
- **Web rollback:** an older web build opens a design holding a corrected camera read-only (missing `saved-cameras-v2`) until that camera is deleted
  in the newer one.

- **Known limits:** from the default 3D view a height step brings the eye under the ceiling but not inside the walls, so Render still needs the user to
  zoom or pan in. A pan or pinch in a corrected view can still change the eye height (it stops at the floor and the ceiling). The panel's own height
  range does not know about furniture in the way.
- **Known limit, mm across screens:** the stored truth is the vertical field of view (D2). A camera saved at 24 mm on a 1440×900 desktop reads about 39 mm when it is
  restored on a portrait phone, because the phone shows a narrower part of the same picture; Render uses the saved `aspect` and still gives 24 mm.
- **Behaviour change also with the flag off:** when the phone kitchen sheet is opened from product inspection, the view now gets the sheet's own offset. Before this
  branch, ending inspect cleared the whole view offset, the sheet's included, and the kitchen stayed half hidden behind the sheet. It follows from the single writer of the
  offset (section 5) and is kept; a rig test pins it.

## 8. Out of scope

Batch render, saving renders to a project (v1-7b). Horizontal shift, 1-point perspective, depth of field, exposure. Lens controls in the walkthrough and
top, dollhouse and wall views. Updating a saved camera in place (save a new one). No native mobile change: the mobile app opens this editor in a WebView, so with the web flag on the
panel appears there too.

## 9. Decisions signed off (2026-12-23)

The owner delegated these to the lead, who decided that they stand as written:

- D2: 36 mm on the longer side as the meaning of "mm".
- D3: 16–70 mm range with 24 / 28 / 35 buttons, and 50° (about 24 mm at 1440×900) staying the default view.
- D8: only the "3D" view gets lens controls.
- D9: not limited to Pro accounts.

## 10. Review (2026-12-23)

An independent reviewer approved the spec with changes. All are folded in above.

| #  | Finding | Revision |
| -- | ------- | -------- |
| M1 | The tilt lock leaked after an instant restore: the landing writes limits straight onto the controls, and unchanged props never repair them. | D5: one lock rule for props and direct writes. |
| M2 | The exactness test never mounts the rig, so it could not see M1. | Lock tests in the mounted-rig harness; the vertical-edge proof runs on the rig's and Render's cameras. |
| M3 | A stored shift on a tilted or non-ORBIT camera was undefined. | D12: one reading rule, one function. |
| M4 | A height change could leave the 1.2 m or 10° limit and jump on the next drag. | D4: the target follows; tested with a drag. |
| M5 | "Height" ignored raised floors and dropped ceilings, and the text promised that a slider step enters the room. | D4: local floor and ceiling; the outside state is shown. |
| S1–S7 | Tolerances; save hint; behaviour where the panel is not offered; API rollback; orthographic and unmount cleanup; all pose copies; mobile WebView. | Sections 1, 5, 6, 7 and 8. |
| N1, N3, N4 | Shift rescaled from the start of a focal change; literal matrices; WebGPU through the lock. | D3, section 6. |
| N2 | A camera's mm reads differently on a portrait phone. | Known limit in section 7. |

## 11. Code review (2026-12-23)

| #  | Finding | Change |
| -- | ------- | ------ |
| M1 | With correction on, a height change kept the shift and pushed the room out of the picture. | D4: the shift follows the height. |
| M2 | With correction off, 1.60 → 0.30 → 1.60 m left the target lower than before. | D4: a run is computed from its start. A restore also ends a run of focal changes. |
| L1 | The phone kitchen sheet opened from inspect keeps its offset now. | Kept, named in section 7, rig test. |
| L2 | A re-fit that fails ended inspect but left its view offset on the camera. | Cleared there; the test failed before. |
| L3 | "Too steep" stayed after the user tilted the view or changed it. | The message goes with another tilt (whole degrees), another view or the next change. |
| L4 | "3D görünüme geç" dropped the keyboard focus. | The sheet takes it (the sliders are disabled while the camera flies). |
| L5 | The stated pixel tolerance was not what the test measures. | Section 1 states the measure. |
| L6 | The rig tests use three's own OrbitControls, production uses three-stdlib. | A browser test drags after two instant restores. |
| L7 | The designed room was computed on every room change with the panel closed. | Computed only while the panel is open. |

The second review found all of these closed, and one more low finding: Escape did not close the panel while a slider had focus. Fixed inside the sheet; the page's
shortcut rule is unchanged.
