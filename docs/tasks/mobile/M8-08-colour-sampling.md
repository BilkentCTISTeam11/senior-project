# M8-08 — Average colours sampled during the scan (consent text v3)

Status: open (architect-reviewed; consent text v3 and the decisions below approved by the owner 2026-10-13). Branch
`feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

**Read first:**
- [M8-00-plan.md](M8-00-plan.md): decision 9 (Q1: average colours, hex only), decision 10 (consent text version), plan
  item 10 and CON-12;
- [M8-07-consent-text-version.md](M8-07-consent-text-version.md) and its verification: the version rules this task
  uses;
- [M8-02-frame-tap-probe.md](M8-02-frame-tap-probe.md): `RoomFrameTap`, the production frame source;
- [M8-19-scan-mark-items.md](M8-19-scan-mark-items.md) and its verification: `LiveRoomMailbox`, `SurfacePlacement`,
  wall matching and re-seating, which this task reuses.

**Rules:**
- no new dependencies;
- **API e2e only the isolated way** (DB `keyif_mobile_e2e`, Redis db 5, `docs/ops/mobile.md`); no migration is
  needed (the room document is JSON);
- never start Metro or any server from this worktree; jest/vitest, Swift standalone tests and simulator builds only;
- `/tmp/keyif-m8-08-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not edit `M8-qa-status.md`;
- do not commit.

## Why
Plan item 10: a scanned room should look like the real one. RoomPlan gives boxes and planes but no colours. The owner
approved (Q1) average colours sampled from the camera on the device and stored **as hex only**. Images, pixels and
depth never leave the sampler; nothing image-like is stored, even on the device (CON-12).

## Scope
**In:**
- one average colour per wall, for the floor, for the ceiling and per captured object (RoomPlan objects and the
  user's marks from M8-19);
- the consent text v3 and the API rule that colours need a v3 consent;
- a review-screen preview and a per-scan "save colours" switch.

**Out (later tasks):**
- floor zones from `sections` (kitchen / wet areas): they need an editor floor-zone model (`feature/editor`, team);
- materials or textures (decision 11, after M8);
- the editor using the colours: the room document carries them now; rendering them is editor work and is listed in
  the merge notes;
- `attributes` (RoomPlan details such as sofa type) stay off the wire: the capture key already carries the type.

## Today (verified)
- `RoomFrameTap` (`modules/capabilities/ios/RoomFrameTap.swift`) samples `session.currentFrame` at 2 Hz, slows down
  or stops with the thermal state, and hands an immutable `FrameSample` (camera transform, intrinsics, resolution,
  `capturedImage`, tracking state) to consumers on one utility queue. Production registers **no consumer** today;
  only the DEBUG probe uses it. `shouldStartRoomFrameTap` skips the tap without consumers.
- `RoomCaptureHost` uses RoomPlan's own `ARSession` (no custom session in production). `LiveRoomMailbox` holds the
  latest live `CapturedRoom`; Done freezes it (`close()`), and `reseatMarks` matches live walls to the processed room
  (`matchRoomWalls`, `fitRoomWalls`, `placementWallMatch`).
- `RoomCaptureSerializer` writes the v2 raw result: `walls`, `doors`, `windows`, `openings`, `objects`, `floors`,
  `sections`, `session`, plus `marks` (M8-19). Each element has `identifier`.
- `normalizeCapture.ts` turns walls into the floor polygon edges (`wallIndex`), objects into `capturedObjects`, and
  marks into MANUAL objects or glass-door openings.
- `@keyif/scene-schema`: `CapturedObjectSchema` and `RoomDocumentSchema` have no colour fields. `SceneDocument`
  (the design) has material keys for floor and walls; those are design choices, not captured facts, and stay as they
  are.
- API `CaptureRoomDto` and `CapturedObjectInputDto` (`apps/api/src/rooms/dto/room.dto.ts`) use
  `forbidNonWhitelisted`; the consent version rules live in `src/users/consent.ts` (required 2, legacy null → 2).
- App consent text: `capture.consentBody` (TR/EN), `CAPTURE_CONSENT_TEXT_VERSION = 2`, and
  `capture.consentChanges.v{n}` bullets (none published yet).

## Design

### 1. Data model (`@keyif/scene-schema`)
- `ColorHexSchema = z.string().regex(/^#[0-9a-f]{6}$/)`: lowercase sRGB, no alpha.
- `CapturedObjectSchema.colorHex?: ColorHex`.
- `RoomDocumentSchema.surfaceColors?: { floor?: ColorHex; ceiling?: ColorHex; walls?: { wallIndex: int ≥ 0; colorHex:
  ColorHex }[] }`. Optional. Absent means "no colours", and legacy documents are unchanged. `walls` has at most one
  entry per `wallIndex`, each below the polygon's edge count.
- Export the schema and a helper `isColorHex`.

### 2. Native sampler (`modules/capabilities/ios/RoomColorSampler.swift`, new)
A `RoomFrameConsumer` registered in **all** configurations, so the tap runs in production. Inputs per sample: the
`FrameSample` and the latest live room from `LiveRoomMailbox.peek()` (read on the utility queue; the mailbox is
lock-protected).

**Targets** (keyed by live identifier):
- each wall (`room.walls`), the floor (largest iOS 17 floor, else the plane at the lowest wall bottom), the ceiling
  (the median wall top, the same rule as `SurfacePlacement`), each object (`room.objects`);
- each M8-19 mark, as a disk of radius 0.10 m around its world point on its surface. The host passes the current
  marks to the sampler (copy of positions and surface kind; no UI objects).

**Sample points**, in world space, per target and frame:
- walls: a grid every 0.25 m, inset 0.10 m from every edge, skipping points inside any door, window or opening
  rectangle on that wall (+0.05 m margin) and points below 0.12 m (skirting);
- floor and ceiling: a grid every 0.4 m inside the floor polygon (or the live wall outline), inset 0.15 m from the
  walls; floor points inside any object's footprint are skipped;
- objects: the top face and the two side faces that face the camera, grid of 3 × 3 per face, inset 15 % of the face
  size;
- marks: 7 points on the disk.
- At most 600 points per frame across all targets; walls and objects first in round-robin so every target gets
  coverage.

**Per point, accept only if:**
- tracking is `.normal`;
- the point projects inside the image with a 5 % border margin (`intrinsics` + `cameraTransform`; image space, not
  display space);
- distance 0.3–5 m and the angle between the view ray and the surface normal below 70° (objects: face normal);
- **not occluded:** the ray from the camera to the point does not hit any other live object box, or a wall/floor/
  ceiling, first (analytic test against live `CapturedRoom` geometry, 0.03 m tolerance). Depth maps are not used:
  RoomPlan's session may not provide `sceneDepth` (M8-02 device QA pending) and depth is not needed for this test.

**Pixel read:** `capturedImage` is `420YpCbCr8BiPlanarFullRange`. Lock the buffer read-only, average a 5 × 5 luma
patch and the matching chroma, convert full-range BT.601 YCbCr to sRGB, then to linear RGB. Reject the patch if
luma is below 16 or above 245 (too dark, or a highlight). Unlock before leaving the closure; never copy the buffer
or keep a reference.

**Accumulation** (numbers only, memory only):
- per target, a reservoir of at most 256 linear-RGB triples plus a frame counter;
- the result is a trimmed mean: drop the darkest and brightest 15 % by luminance, average the rest in linear RGB,
  convert to sRGB, round, and format `#rrggbb`;
- a target gets a colour only with **≥ 24 accepted samples from ≥ 3 different frames**.
- **White balance:** if `frame.lightEstimate` is present, keep its `ambientColorTemperature` per sample and, at the
  end, apply one von Kries correction from the target's median temperature to 6500 K, limited to ±1500 K. If no
  estimate is present, no correction. Exposure is not corrected (auto-exposure is averaged over many frames and
  angles). The DEBUG log prints both the raw and the corrected hex for the device QA.

**Budget:** a sample's sampler work stays under 25 ms on an iPhone 12 Pro class device (log `RoomColorSampler slow`
above that, like the tap's 150 ms log). The tap's busy gate already drops frames while one is processed.

**Stop:** sampling stops at Done with the tap (`stopFrameSampling`). `whenIdle` already waits for the last sample.

### 3. Mapping to the processed room (native, at Done → `completeScan`)
The processed `CapturedRoom` may change identifiers and positions. For each target with a colour:
- **walls:** reuse M8-19's match (`matchRoomWalls(live:processed:)`, identifier first, then the nearest wall within
  0.3 m, `placementWallMatch` rules). Unmatched → dropped;
- **objects:** the same identifier first; otherwise the nearest processed object of the same RoomPlan category whose
  centre is within 0.3 m (after the rigid fit when available). Unmatched → dropped;
- floor and ceiling: one value each, no matching;
- marks: by mark index (marks are the host's own list).

**Serializer output (raw v2, additive):**
- `walls[i].colorHex`, `objects[i].colorHex`, `marks[i].colorHex` when known;
- top-level `surfaceColors: { floor?, ceiling? }`.

Raw scans on the device carry the same hex values; they never carry pixels.

**DEBUG log** per scan: targets, accepted samples, frames, matched/dropped, raw vs corrected hex, slow samples.

### 4. Normalizer and review (`apps/mobile/src/capture/`)
- `normalizeCapture.ts`:
  - wall colours follow the wall into its polygon edge (`surfaceColors.walls[{ wallIndex }]`). When the normalizer
    merges walls into one edge, use the colour of the longest contributing wall; drop it when the colours differ by
    more than ΔE 10 (CIE76), keep it otherwise;
  - floor/ceiling into `surfaceColors.floor/ceiling`;
  - object and mark colours into `capturedObjects[i].colorHex`; glass-door openings get none;
  - ignore malformed hex (anything that is not `isColorHex` after lowercasing).
- **Store:** `saveColors: boolean`, default true, memory only; a review action toggles it. When false, the payload
  omits `surfaceColors` and every `colorHex`. Retyping an object (M8-06) keeps its colour; hiding keeps it.
- **Review UI** (`capture-review.tsx`, `ObjectCorrections.tsx`, `FloorPlanCanvas`):
  - a "Colours" card ("Renkler") with swatches for floor, ceiling and walls, and the switch "Save colours"
    ("Renkleri kaydet") with the help line "Colours are worked out on your phone; only colour codes are sent."
    ("Renkler telefonunda hesaplanır; yalnızca renk kodları gönderilir.");
  - object rows show a small swatch before the name; the editor sheet shows the swatch, read-only;
  - the plan fills object boxes with their colour (30 % opacity on the light theme, stroke unchanged) and the floor
    polygon with the floor colour (15 %), only while the switch is on;
  - swatches have accessibility labels with a colour name ("Açık gri", from a small 12-name hue/lightness table,
    TR/EN), never just the hex;
  - no colours captured → the card says "No colours were captured." ("Renk yakalanamadı.") and hides the switch.
- `summaryStorage` / scan summary: unchanged except the summary may count coloured targets (DEBUG only).

### 5. Consent text v3
**App:**
- `CAPTURE_CONSENT_TEXT_VERSION = 3`;
- new `capture.consentBody` (TR/EN, the owner approves the wording; draft below);
- `capture.consentChanges.v3`: one bullet (draft below).
- **The app requires its own text version:** `requiredForCapture = max(me.consentRequirements.CAPTURE,
  CAPTURE_CONSENT_TEXT_VERSION)`. A v2 consent therefore shows the M8-07 re-consent banner with the v3 bullet once.
  The M8-07 "update the app" rule (server requirement above the app's text version) is unchanged.
- Grants send `consentVersion: 3`.

**API:**
- `CAPTURE_CONSENT_REQUIRED_VERSION` **stays 2**, so older app builds keep scanning (they send no colours).
- New rule in `createCapture`: if the body has `surfaceColors` or any `colorHex`, the effective consent version must
  be **≥ 3** — the current consent row's `textVersion` (null → 2), or this request's `consentVersion` when it grants
  consent. Otherwise 400 `CAPTURE_CONSENT_OUTDATED` with `details.requiredVersion: 3`, and nothing is written.
- Constant `CAPTURE_COLOR_CONSENT_VERSION = 3` in `consent.ts`.
- DTOs: `colorHex` (`@Matches(/^#[0-9a-fA-F]{6}$/)`, lowercased by `@Transform`) on `CapturedObjectInputDto`;
  `SurfaceColorsInputDto { floor?, ceiling?, walls?: { wallIndex, colorHex }[] (≤ 40, unique wallIndex) }` on
  `CaptureRoomDto`. `buildDocument` writes them into the room document; a `wallIndex` at or beyond the polygon's
  edge count → 400 `VALIDATION_FAILED`.
- `PATCH /rooms/:id` and the editor path do not change colours in this task.
- Regenerate `@keyif/api-client`.

**Draft text (owner approves; TR informal):**

TR `consentBody`:
> Oda taraması; odanın ölçülerini, eşyalarını ve renklerini telefonunda işler. Renoda’ya yalnızca şunlar gönderilir:
> normalleştirilmiş oda geometrisi (duvarlar, açıklıklar ve eşya kutuları), eşyaların türleri (kendi işaretlediğin
> eşyalar dahil) ve duvarların, zeminin, tavanın ve eşyaların ortalama renkleri (yalnızca renk kodu olarak). Renkler
> tarama sırasında kamera görüntüsünden telefonunda hesaplanır; görüntünün kendisi saklanmaz ve gönderilmez.
> Fotoğraflar, nokta bulutları, ağlar ve USDZ dosyaları telefonunda kalır. İncelemede bir taramanın renklerini
> kaydetmemeyi seçebilirsin. Ayarlar’dan bu izni geri çekebilirsin; mevcut odaların korunur. Son 10 ham taraman bu
> telefonda en fazla 14 gün saklanır; bu ham tarama dosyaları Renoda’ya gönderilmez. Ayarlar → Ham taramalar’dan
> paylaşabilir veya silebilirsin.

EN `consentBody`:
> Room scanning processes your room's measurements, items and colours on your phone. Only this is sent to Renoda:
> normalized room geometry (walls, openings and item boxes), the item types (including items you mark yourself) and
> the average colours of the walls, floor, ceiling and items (as colour codes only). Colours are worked out on your
> phone from the camera view during the scan; the images themselves are never stored or sent. Images, point clouds,
> meshes and USDZ files stay on your phone. You can choose not to save a scan's colours on the review screen. You can
> withdraw this consent in Settings; existing rooms remain. Your last 10 raw scans stay on this phone for up to 14
> days; these raw scan files are never sent to Renoda. You can share or delete them in Settings → Raw scans.

`consentChanges.v3`:
- TR: "Artık duvarların, zeminin, tavanın ve eşyaların ortalama renkleri de gönderiliyor. Metin ayrıca eşya
  türlerinin (kendi işaretlediğin eşyalar dahil) gönderildiğini açıkça belirtiyor."
- EN: "We now also send the average colours of the walls, floor, ceiling and items. The text also states clearly that
  item types are sent (including items you mark yourself)."

### 6. Privacy guards
- The payload allow-lists (`captureFlow.test.tsx` exact body keys and per-object keys) gain only `surfaceColors` and
  `colorHex`. The raw-data denylist still passes.
- A Swift test proves the sampler's public result type holds only identifiers, counters and hex strings (no
  `CVPixelBuffer`, `ARFrame`, `Data` or arrays of pixels survive the sample closure).
- The DEBUG log never prints pixel values per point, only aggregates.

## Tests
- **scene-schema (vitest):** `ColorHexSchema` (valid, uppercase rejected by the schema, `#fff`, alpha, missing `#`),
  `surfaceColors` optional and legacy documents unchanged, duplicate `wallIndex` rejected.
- **Swift standalone (warnings as errors):** YCbCr → sRGB on reference values (black, white, mid grey, pure red,
  green, blue within ±2); trimmed mean ignores 15 % highlights/shadows; ≥ 24 / ≥ 3-frame threshold; von Kries limit
  and no-estimate path; projection inside/outside margin; incidence angle; analytic occlusion (an object box between
  the camera and a wall point rejects it; a point on the object's own face is accepted); wall grid skips openings and
  skirting; mark disk; mapping by identifier, by nearest wall/object, and dropped when unmatched; serializer adds hex
  only when known and the result stays valid JSON.
- **Mobile jest:** normalizer (wall merge rule with ΔE, malformed hex, marks, glass doors without colour); store
  `saveColors` and the payload with it on and off; review card, swatch labels, switch, plan fill; consent v3 banner
  and bullet for a v2 consent; grants send 3; `max()` rule with an older API missing `consentRequirements`; the
  update-app rule unchanged; privacy allow-list and denylist.
- **API e2e (isolated):** colours with a v3 consent → 201 and the document holds them lowercased; colours with a
  legacy null or v2 consent → 400 OUTDATED `requiredVersion: 3` and no room or consent row; colours with
  `consent: true, consentVersion: 3` on a v2 user → 201 and a new v3 row; no colours with a v2 consent → 201
  (older apps keep working); bad hex, duplicate or out-of-range `wallIndex` → 400; `GET /rooms/:id` returns the
  colours.

## Verify
- Build `@keyif/scene-schema` first.
- API: lint, typecheck, the whole isolated e2e, `api-client check` (expected uncommitted-diff exit, as in M8-07).
- Mobile: eslint, typecheck, full jest, `expo export --platform all` to `/tmp/keyif-m8-08-export`.
- Native: standalone Swift tests, full Swift typecheck (Debug and Release), simulator pod builds Debug and Release
  (signing off). Release must contain the sampler and no probe symbols.

Write `docs/tasks/mobile/M8-08-verification.md` with the owner's phone steps:
1. Accept the v3 text once (the banner and bullet appear for an existing v2 consent).
2. Scan a room with a clearly coloured wall, a rug and a sofa; mark one item (M8-19).
3. Review: swatches look right in daylight and under warm lamps; turn the switch off once and save; scan again and
   save with colours.
4. Read the DEBUG log: samples per target, raw vs corrected hex, slow samples, thermal throttling.
5. Check the scan still feels smooth (no visible stutter while sampling).

## Release order
Deploy the API before a mobile build with M8-08: the old API rejects `colorHex` / `surfaceColors`
(`forbidNonWhitelisted`), and the new app sends `consentVersion: 3`, which the old API stores fine.

## Architect review (must follow; overrides anything above)

**Corrections to "Today (verified)"**
1. **Walls do not become edges.** Edges come from the simplified floor polygon (`normalizeCapture.ts` ≈ 83
   `simplify()`, ≈ 292 `wallsOf(floorPolygon)`). Raw walls supply only heights (≈ 279) and opening parent hints
   (≈ 310); there is no wall merge step. Add a new mapping:
   - project each raw wall's centre and direction and assign it to the polygon edges it is parallel to (≤ 10°) within
     0.3 m, with the opening tolerances (≈ 312–340);
   - weight by projected overlap; the largest overlap wins;
   - drop the colour only when a second wall covers ≥ 25 % of the edge and differs by ΔE76 > 10;
   - include `surfaceColors` in the contract check (≈ 525).
2. **Floors have no `identifier`** (`RoomCaptureSerializer.swift` ≈ 32–36).
3. **`FrameSample` has no light estimate** (`RoomFrameTap.swift` ≈ 9–29), and M8-02 never recorded whether RoomPlan's
   session estimates light.
4. **Wall matching:** `matchRoomWalls` matches by identifier, then by the nearest centroid within 2 m and 15°
   (`CaptureUtilities.swift` ≈ 182–214). The 0.3 m rule is `placementWallMatch` (point → live wall). For wall targets
   use `matchRoomWalls` + `fitRoomWalls` directly, as `reseatMarks` does (`RoomCaptureHost.swift` ≈ 241–244).

**Native**
5. **No white-balance correction in v1.** `capturedImage` is already white-balanced by the camera. DEBUG logs the
   median `ambientColorTemperature` and the share of frames with an estimate; decide after device QA. If ever kept,
   copy one `CGFloat?` into `FrameSample.init` on the MainActor; never keep the `ARFrame`.
6. **Pixel read:**
   - require `kCVPixelFormatType_420YpCbCr8BiPlanarFullRange`, otherwise skip the frame;
   - use per-plane width, height and `bytesPerRow` (padded rows);
   - chroma is half resolution: read 3 × 3 chroma at (u/2, v/2);
   - if plane 0's size differs from `imageResolution`, scale the intrinsics;
   - lock and unlock with `defer` inside the consumer.
7. **Projection** is the inverse of `placementRay` (`SurfacePlacement.swift` ≈ 171–179): `p = inverse(cameraTransform)
   · P`, require `p.z < 0`, `u = cx + fx·p.x/(−p.z)`, `v = cy − fy·p.y/(−p.z)`. Image space, no `displayTransform`. Add
   a round-trip Swift test against `placementRay`.
8. **Stable mark ids.** Undo pops marks (≈ 239) and `completeScan` filters non-finite marks (≈ 356), so indices shift.
   - Add `let id = UUID()` to `RoomMark`.
   - The host publishes `[id, position, normal, kind]` to a lock-protected mailbox (the `LiveRoomMailbox` pattern).
   - The sampler drops the accumulator of any id no longer listed.
   - Attach the hex to each mark **before** the finite filter.
9. **Exclusions.**
   - Skip wall, floor and ceiling grid points within 0.3 m of any mark on that surface (a rug must not become the floor
     colour).
   - A mark's own disk skips the object-box occlusion test (a wall-mounted TV box would reject every sample).
10. **Object faces.** Boxes are mostly air for chairs, tables and sofa tops.
    - Sample only the faces that face the camera, with a 25 % inset.
    - Never the top face, except for `table` and `bed`.
    - Skip `chair`, `stairs` and `fireplace`.
    - The phone QA rates object accuracy separately.
11. **Targets come from the live room at Done:** only targets in `latestRoom.close()` (≈ 339) are mapped. A `peek()`
    after close returns nil and the sample is skipped. Read the sampler result only inside `whenIdle` →
    `completeScan` (≈ 346–348).
12. **Registration.**
    - Register the sampler in both inits (≈ 56–79), before the probe in DEBUG; `register` requires a stopped tap.
    - Keep `shouldStartRoomFrameTap` unchanged.
    - Add one `static let roomColorSamplingEnabled` kill switch (no consumer → no tap).
    - The verification doc notes that the probe's `maxProcessingMs` now includes sampler time and is not comparable
      with M8-02.
13. **Serializer stays pure.** Add a pure `applyRoomColors(result:colors:)` called from `completeScan` (≈ 355) and
    test it standalone.

**API (blocking)**
14. **Re-consent loop.** The row is written only when `!current` (`rooms.service.ts` ≈ 148), and `current` is checked
    against the required version 2 (≈ 137). A v2 user granting v3 would get no new row and see the banner after every
    save.
    - Write a row when `!current || (dto.consent === true && consentVersion > the highest active effective version)`,
      with or without colours.
    - e2e: v2 → v3 grant with and without colours; v3 then v3 again writes no duplicate row.
15. **Colour rule placement:** inside the transaction, after the two existing checks and **before** `this.create`
    (≈ 146), so OUTDATED comes before quota and geometry errors and writes nothing. "Has colours" = the
    `surfaceColors` key is present or any `colorHex` is present. Mobile omits empty objects.
16. **PATCH keeps colours.** `update()` rebuilds through `buildDocument` without `surfaceColors` (≈ 172–180), so a
    rename (`rooms.api.ts` ≈ 47) would erase them.
    - Pass `current.surfaceColors` through `update()`.
    - Drop `walls` (keep floor and ceiling) when `dto.floorPolygon` changes.
    - e2e: a rename keeps the colours; a polygon PATCH drops the wall colours.
    - Object `colorHex` survives through `current.capturedObjects` once it is in `CapturedObjectSchema`.
17. **Validate in the schema.**
    - A `superRefine` on `RoomDocumentSchema` enforces `wallIndex < floorPolygon.length` and unique `wallIndex`, so
      `buildDocument` (≈ 318) and the normalizer share one rule. Map the `ZodError` to 400 `VALIDATION_FAILED`.
    - DTO: `@ValidateNested @Type` for `SurfaceColorsInputDto` and its walls; the lowercase `@Transform` guards
      `typeof value === 'string'`.
    - `RoomResponse.document` is free-form (`room.response.ts` ≈ 17): no response DTO change. Other parsers
      (`designs.service.ts` ≈ 246, `scan-summary.tsx` ≈ 33, the seed, `apps/web`) are safe: the field is optional.

**Mobile**
18. **Required version:** change only `captureConsentRequiredVersion` (`flow.ts` ≈ 18–20) to return
    `max(server ?? app, CAPTURE_CONSENT_TEXT_VERSION)`. Its three callers follow; `updateRequired` stays
    "server > app". The bullet loop (`capture.tsx` ≈ 52–58) is correct.
19. **OUTDATED with `requiredVersion ≤ app`:** today review stays put (`capture-review.tsx` ≈ 79–86), a dead end here.
    Route it like `'consent'`: `consent: false`, refetch `me`, go to capture, keep the review data (`capture.tsx` ≈ 81).
20. **Strip colours at send time** in `saveCapture` (`flow.ts` ≈ 48–52) when `saveColors` is false; never remove them
    from `input`, so toggling back restores them.
21. **Review screen.**
    - No plan fill in v1 (`FloorPlanCanvas` is shared with `scan-summary.tsx` and `configurator.tsx`).
    - Keep the swatch colour-name table (accessibility).
    - TR strings use the typographic apostrophe (`Renoda’ya`, `Ayarlar’dan`), as `tr.json` does.

**Privacy and tests**
22. **Raw scans** keep the hex even with the switch off unless stripped; see the owner's decision below.
23. **Test gaps:** privacy allow-lists at `captureFlow.test.tsx` ≈ 438 and ≈ 874 with the switch on and off;
    normalizer wall-to-edge assignment on a curved wall and an L-shaped room; Swift: no mark misattribution after undo;
    the Release build contains the sampler.

## Owner decisions (2026-10-13; override anything above)
1. **Consent text v3 approved** as drafted in §5, with the `consentChanges.v3` bullet as written there (colours are
   new; item types were already sent, the text now names them).
2. **"Save colours" off also strips the on-device raw scan.**
   - Add a native `stripRoomScanColors(rawScanRef)` in `RoomScanStore` that rewrites the stored JSON without any
     `colorHex` and without `surfaceColors` (atomic write, same file protection as `save`). It is a no-op for a
     missing scan.
   - The review screen calls it as soon as the switch is turned off. Turning the switch back on restores colours in
     the upload only (they are still in memory); the raw scan stays stripped. Say so in the switch's help line:
     TR "Kapatırsan bu taramanın renkleri gönderilmez ve telefondaki ham taramadan da silinir." / EN "If you turn
     this off, this scan's colours are not sent and are removed from the raw scan on this phone."
   - Swift test: strip removes every colour key and keeps the rest byte-for-byte equal after JSON round-trip; jest:
     the call happens once on switch-off.
   - The consent wording "choose not to save" is therefore accurate.
3. **Object colours ship in v1 with the limits of architect item 10** (camera-facing faces, 25 % inset, top face only
   for `table` and `bed`, skip `chair`, `stairs`, `fireplace`). The phone QA rates object colours separately.
4. **RoomPlan `attributes` stay off the wire** (the key carries the type).
