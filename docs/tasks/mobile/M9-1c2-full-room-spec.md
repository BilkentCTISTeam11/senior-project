# M9-1c2 — Full room: every object generated, multi-view texture, lit editor (rev 1, 2026-11-08)

## Owner decisions this spec rests on (2026-11-08)
- SAM 3D (`fal-ai/sam-3/3d-objects`) only; TRELLIS 2 and Hunyuan are dropped.
- **Generate every object of the next scan** (not a sample). Cost is not a concern with SAM 3D (≈ $0.02 per call).
- The scanned proxy box is a hard boundary: a generated model never leaves it (done in 91cb644f).
- Use several photos per object, from different angles, including what sits on top of it, for a more detailed and
  accurate texture.
- The editor must show the room lit like the real one: detected spotlights and chandeliers become light sources, and
  the chandelier must be detected and positioned correctly.
- The flow runs on the next scan of the living room + kitchen (test account `m9-detector@keyif.local`, ROOM_DETECTOR).

## Scope and split (three parts, implemented in parallel, disjoint files)

### 1c2-a — Phone + API: generation photos
Today the recorder keeps one ~50 KB crop per 45° bin (long side ≤ 448 px) for matching (M9-1b1). Add a second,
generation-grade set; keep the matching crops unchanged.
- **Which objects:** every RoomPlan object in `roomCropEligibleCategories` **plus every detector mark that becomes a
  captured object** (plants, lamps, chandeliers, wall art, curtains, range hood …), using the mark's world box.
  Structures (stairs, openings) excluded.
- **Views:** per object up to **4 generation views**, best one per 90° quadrant of the object frame (same azimuth
  convention as `roomCropAzimuthBin`). Selection score as today (visibility × size × sharpness).
- **Crop region:** the projected box plus **+30 % above** (things standing on top) and 8 % margin elsewhere, clamped
  to the frame. Long side up to **1536 px**, JPEG quality 0.85 (target ≤ 600 KB). Encoding stays on the bounded
  encoder queue; at most one generation encode per frame; thermal rule as today (pause at serious).
- **Per-view metadata (new):** camera-to-world 4×4 transform, intrinsics (fx, fy, cx, cy) **in the crop's pixel
  frame** (after crop and rotation to upright), frame timestamp, exact azimuth (degrees, not only the bin), the box's
  world transform and size, ARKit light estimate (`ambientIntensity`, `ambientColorTemperature`), and the crop rect in
  the original image.
- **Upload:** a new crop kind. API: `room_object_crops` gains `kind` (`MATCH` default | `GEN`) with a per-kind byte
  limit (MATCH 200 KB as today, GEN 1 MB) and a per-kind index range (MATCH 0–7, GEN 0–3); the unique key includes
  `kind`; storage key `…/crops/<objectRef>/gen-<index>.jpg`. The bearer/flag/owner checks, purge, sweep and account
  deletion paths cover GEN exactly like MATCH. `objectRef` = saved object id (5ec8fc6c pairing); detector-mark objects
  pair the same way (they are in `capturedObjects` with `source: DETECTOR`).
- Raw scan / share / home path stay image-free (CON-12 guard tests extended to the GEN files). Single-room capture
  only (never Home*/MultiRoomProbe*); the sidecar stays outside raw scans and the ledger (roomplan, 2026-11-08).
- Re-check the sidecar size budget (was < 10 MB per scan; GEN raises it — set a new cap, e.g. 60 MB, and drop the
  lowest-score views beyond it) and keep the encoder queue bounded so GEN encodes add no thermal load.
- Migration on a unique timestamp (roomplan's branch has its own; order checked when the branches meet).

### 1c2-b — Mac: automatic pipeline + multi-view texture
- `m9_match gen watch --room-owner m9-detector@keyif.local`: polls keyif_m9 (read-only) for rooms of that account whose
  GEN crops finished uploading (manifest present, no new crop for 20 s); for each new room runs, unattended:
  plan (**all objects with GEN crops**, no 10-object cap, no per-category cap) → enhance (v2 input: light, upscale only
  if < 768 px, SAM 2.1 mask from the projected box) → SAM 3D on the **best view** (max 4 in flight) → fit (inside the
  box) → **multi-view texture** → place → report. Logs timings per stage and the wall time from the last crop upload to
  "room placed".
- **Budget:** per-room cap **$1.50** (≈ 75 objects) and a daily cap **$5.00** in the ledger; the watch refuses rooms
  that would exceed and says so. Every call still reserves first (write-ahead ledger).
- **Multi-view texture:** using each view's camera pose and intrinsics, transform the fitted mesh into world space at
  the captured object pose, project every view onto the mesh, and bake into the texture: per texel take the view with
  the best (cos of view angle × visibility) where the texel is visible (z-buffer per view), blend across view borders,
  keep SAM 3D's texel where no view sees it, then the existing colour layer (texture v2). Exposure of the views is
  normalised to each other first (median luma of the object region). Report coverage (% texels seen by ≥ 1 view).
- **Generation QA:** render the textured model from each view's camera and score SigLIP 2 cosine against the crop;
  record it (no rejection threshold yet; owner judges).
- Comparison page: per object all views, the model rendered from each view's camera next to that photo.

### 1c2-c — Editor: captured lights
Catalog-v2 (2026-11-08): no collision; M9 implements, catalog-v2 reviews (spec path before coding, commit range after).
Constraints from them: leave `admitsDaylight` / `glassShare` / `WINDOW_FILL_CURTAIN_FACTOR` paths unchanged; map
spotlight to the existing recessed FIXTURE_PROFILES entry **without** depending on `RECESS_ENABLED` (off on live);
captured lights obey the global light budget and never double with a replacing product; default-spots switch
interacts consistently; `capturedLightsOn` optional so old designs stay byte-identical; mind mobile WebView cost;
tests in scene-engine.
- Visible captured objects with category `lighting.*` (chandelier, pendant, spotlight, wall sconce, floor/table lamp)
  emit lights through `resolveFixtureLights`, unless replaced by a placed item (`capturedEdits.replacedByItemId`).
  Profile from the category (chandelier/pendant → pendant, spotlight → recessed spot pointing down, sconce → wall,
  lamps → point at lamp head), position from the captured box (pendant: bottom centre of the box; spot: ceiling
  centre). Same light budget and quality tiers as product fixtures. A design switch `scene.lighting.capturedLightsOn`
  (default on) and per-object on/off reuse the existing fixture override map.
- Roomplan's branch adds hanging walls (WALL with `drop`): a ceiling light under a beam is valid only when its top
  ≤ h − drop (validation R10); never emit a light from inside a beam. Guard for it so the merge is clean.
- Generated models of lights are still placed (the chandelier's look) and the light sits at its emitter point.
- Chandelier placement check: in the new scan, the owner confirms each detected chandelier/pendant position in the
  editor; misplacements go back to the detector placement work (C5).

## Order and test
1. 1c2-a, 1c2-b, 1c2-c implemented in parallel (Sonnet agents), each reviewed (code + security for a and b).
2. New Debug build on the iPhone (owner OK), owner scans living room + kitchen with the test account, Share raw scan,
   save. The watch runs; the owner opens the editor link when the report says "room placed".
3. Measured and reported: objects generated / skipped (why), $ for the room, time from save to placed (per stage),
   texture coverage from multi-view, QA scores; owner's "bu benim odam mı?" 1–5 and per-object notes.

## Privacy (unchanged test exception)
Test account behind ROOM_DETECTOR only; GEN crops private and purgeable; crops go to fal (owner approved 2026-11-08);
generated GLBs in the local bucket under random keys. KVKK text, consent and purge of generated models before any
non-test use.

## Rev 2 (2026-11-08) — architect review applied (supersedes rev 1 where they differ)

### Contracts shared by the implementers
- **Detector object ids.** `RoomDetector` mints a stable `clusterId` (UUID) at a cluster's first fuse and exposes a
  read-only cluster mailbox `(clusterId, key, worldCenter, size, anchor, confidence)` like `LiveRoomMailbox`; the crop
  recorder is a second consumer. `snapshot()` carries `clusterId` onto each mark (`detectorRoomMark` → mark JSON);
  `normalizeCapture` sets `meta.objects[i].sourceId = "det:<clusterId>"` for detected objects. `pairSavedObjects`
  pairs detected objects the same way (count + category + order; check in `flow.ts` that `sent` covers every object
  posted, in the order the server stores them). GEN crops of a cluster that never became a mark are dropped at commit.
- **Frame.** `normalizeCapture` returns `meta.frame = {rotation, minX, minZ, floorY}` (ARKit world → room: rotate XZ
  by −rotation, subtract (minX, minZ), y − floorY; `rotationY += rotation`). It goes into every GEN crop's meta so the
  Mac maps camera poses into room coordinates.
- **GEN crop meta (≤ 8 KB):** `kind:"GEN"`, `quadrant` 0–3, `azimuthDeg`, `cameraToWorld` (16 floats, upright camera
  convention), `intrinsics {fx, fy, cx, cy, width, height}` in the final upright crop pixels (crop: fx' = fx·s,
  cx' = (cx − x0)·s …; then the rotation mapping, e.g. 90° CW: fx'' = fy', fy'' = fx', cx'' = H − cy', cy'' = cx';
  verified by a projected-corner round trip test), `boxToWorld` (16 floats) + `boxSize`, `objectRectInCrop`
  (normalised, the projected box without the +30 % top), `lightEstimate {ambientIntensity, colorTemperature}`,
  `frameTime`, `sharpness`, `visibility`, `frame` (above).
- **API:** `room_object_crops.kind` `MATCH|GEN` (default MATCH; per-kind CHECKs: index 0–7 / 0–3, bytes ≤ 200 KB /
  ≤ 1 MB, azimuth_bin 0–7 / 0–3, storage key `…/<index>.jpg` / `…/gen-<index>.jpg` with MATCH byte-identical); unique
  `(room_id, object_ref, kind, index)`; route `PUT /api/v1/capture/rooms/:roomId/object-crops/:objectRef/gen/:index`
  (header `X-Crop-Azimuth-Bin` = quadrant); manifest entries carry `kind`; list returns `kind`; per-room cap MATCH 200 +
  GEN 400; meta cap 8 KB for GEN. Purge/sweep/account deletion already match `/crops/`; tests added for GEN.

### Changes to 1c2-a (phone)
- GEN encode: ≤ 1 in flight, ≤ 2 pending, ~20–30 ms off the tap budget. Thermal: GEN runs at nominal, is rate-limited
  to one encode per 2 s at `fair` (the last two scans spent most of their time at fair), pauses at serious.
- Sidecar cap 60 MB per scan; drop lowest-score GEN views beyond it.
- SAM 2.1 / masks use `objectRectInCrop` (the box only), so things on top stay in the photo for texture but do not leak
  into the generated shape.
- GEN upload is a separate pass after MATCH: 3 in parallel, Wi-Fi only, resumable (`unchanged` by sha256).
- Coverage fallback: if a quadrant has no usable view, the next-best view of a neighbouring quadrant is kept; the
  manifest records quadrants covered.

### Changes to 1c2-b (Mac)
- Projection with `moderngl` (MIT) off-screen (fallback `pyrender`, MIT); no Blender. Depth bias against acne; reject
  a view whose projected silhouette vs its SAM 2.1 mask IoU < 0.5 (ARKit drift); Gaussian feather at view borders.
- Per-category skip rules with the reason in the report: structures; rugs, curtains and flat wall items (wall art,
  mirrors) get a textured flat proxy (box with the best view projected) instead of SAM 3D.
- First run keeps coverage % and one overlay per object; SigLIP QA and per-camera renders are deferred.

### Changes to 1c2-c (lights)
- Captured-light candidates are built from `capturedObjects` (visible, `lighting.*`, not replaced) after the item
  candidates and sort after all of them, so products and legacy `fixtureItemId` keep the slots; `castShadow: false`.
- Profiles: chandelier → CHANDELIER, pendant → PENDANT, spotlight → SPOT (never the RECESS_ENABLED path), sconce →
  SCONCE, floor/table lamp → FLOOR_LAMP/TABLE_LAMP (use the closest existing profiles if a name differs).
- `capturedFixtureOn(scene, objectId)` reads the existing `lighting.fixtures[]` override map keyed `cap:<objectId>`
  plus `capturedLightsOn !== false`; ids `cap:<id>` in lit-id/glow lookups. Default spots never switch captured lights;
  a captured SPOT within 0.3 m XZ of an enabled default spot is skipped. At most 6 captured lights, nearest the room
  centre first; fixed slot pool in `Lights.tsx`.
- Chandelier/pendant emitter: box bottom centre from the measured box (not the ceiling anchor point).
