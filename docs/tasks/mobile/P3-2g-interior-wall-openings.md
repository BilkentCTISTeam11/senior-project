# P3-2g — Keep openings on interior walls (scanned partitions as structures)

Status: spec **rev 2**, 2026-11-01. The rev 1 architect review was **APPROVE WITH CHANGES** (items 1–13 and 6
code-claim fixes), all applied here. Decisions: Q1 host walls only, Q7 synthetic fixtures until the owner consents
(asked). The other defaults are kept (§12).

**Status (2026-11-10):** parts 2g-a, 2g-b and 2g-c are committed (`4b58f69c`, `1604e2d7`); **2g-d** (home door matching, §6.5) and **2g-e** (web plan, kind label, extrude test, §7) are not built. See [P3-open-items.md](P3-open-items.md).

Branch `feature/p3-0-home-model`, base `0e9a07d0`. Follow-up to:
- [P3-2f7-review-ux-2.md](P3-2f7-review-ux-2.md) (§8 drop details, §10.2 interior partial walls);
- [P3-1-results.md](P3-1-results.md) §3f follow-up 1 ("keep doors that sit on interior or partition walls: map them
  to editor structures (M8-10) instead of dropping them").

It also delivers the host-wall part of **M8-10b**. The owner moved M8-10b out of M8-10 on 2026-10-17
([M8-10-scan-structures.md](M8-10-scan-structures.md), owner decision 1, architect note 8). It was never specified:
only `M8-10-verification.md:14, 63` and `M8-qa-status.md:48` mention it.

All paths are under `apps/mobile/src/` unless stated. The owner's phone runs the EN UI, so every string is given in TR
and EN.

**Rev 2 changelog** (architect review of rev 1)
- **1 Failure fallback (HIGH):**
  - both save paths retry once without `structureOpenings` and without the scanned hosts;
  - the openings dropped this way are recorded as `INTERIOR_WALL` / `hostIssue: 'API'`;
  - this makes deploy order (R6) non-fatal (§6.4).
- **2 Span rules (HIGH):**
  - the opening centre must be inside the polygon and ≥ 5 cm from every edge;
  - the span is clipped analytically at the first boundary crossing on each side (any overshoot) and at the
    parallel-band entry points; no 5 cm sampling;
  - 0.15 m is used only for the near-miss extension;
  - with MULTIPLE_FLOORS, only the kept floor's story counts (§4.1).
- **3 DTO minimums (HIGH):** after every clamp, merge and shift, an opening under 0.3 m in width or height drops as
  `INTERIOR_WALL` / `FIT` (§4.6).
- **4 Wall shapes:**
  - curved parents are rejected (`CURVED`);
  - a parent-height rule is added (`HEIGHT`);
  - stepped `polygonCorners` are documented (§4.2).
- **5 Merging and order:**
  - face-pair gap ≤ 0.30 m and merged depth ≥ 0.08 m;
  - the near-miss extension also applies to host faces;
  - the sweep and FIT re-run after a junction shift;
  - the pipeline order is explicit (§4.0);
  - validation filters issues by `structureId` (the rev 1 "all-or-nothing" wording was wrong).
- **6 Mirroring on reanchor:** a new small part **2g-a0** stops `reanchorStructures` from mirroring a wall attached
  at both ends (§5.0).
- **7 Single-room review:**
  - the `STRUCTURE` blocking issue joins the review gate (`capture-review.tsx:46-49`);
  - the save re-check is defence only and always warns (§6.2).
- **8 Square snap:** an attached end within 3° of square is snapped square about that end. Otherwise the host is
  free-standing for reanchoring (§4.3).
- **9 API details:**
  - `structures` are parsed leniently (`.catch([])`);
  - `hostIssue` uses a tolerant enum in storage;
  - keep-kind uses a Map;
  - the fingerprint strips structure-opening kind;
  - an unknown or duplicate `structureId` fails with HOST (§5).
- **10 Rendering:**
  - structure openings are drawn after the filled structure polygons;
  - the web plan follows `structureDrafts`;
  - an extrude test covers a full-width passage (§6.3, §7).
- **11 Review:**
  - read-only is accepted;
  - 2g-f starts with "remove" + kind;
  - low-confidence interior doors are not flagged in `openingsToCheck` (§6.3).
- **12 Home matching:**
  - `postedSpace` reads `document.structures`;
  - `HomeSpaceRoomResponse.structures` is required;
  - the double-drawn partition is noted as a P3-4 concern (§6.5).
- **13 Process and tests:**
  - 2g-b and 2g-c ship to the phone together;
  - the tests listed in the review are added (§9).
- **Code-claim fixes:**
  - (a) `FloorPlanCanvas` draws structures from its `structures` prop (`FloorPlanCanvas.tsx:35, 66, 213-215`), not
    from `document.structures`, so `HomeRoomOpenings` must pass the prop;
  - (b) `wallAttachmentOf`'s angle tolerance is `||d| − 1| ≤ 1e-4`, about 0.8° (`scene-engine/src/structures.ts:278`),
    plus 3 mm along the normal (`:283`);
  - (c) `validateStructures` / `validateStructureOpenings` report issues per `structureId` / `openingId`, not
    all-or-nothing;
  - (d) the API can answer `STRUCTURE_INVALID` for any outer-opening PATCH or capture body
    (`rooms.service.ts:731-738`); rev 1's "never answers" is withdrawn;
  - (e) stepped `polygonCorners` exist in the fixtures (§4.2);
  - (f) the DTO minimum for structure-opening width and height is 0.3 m (`room.dto.ts:92-93`).

**Problem (evidence).**
- Every opening that the owner's field scans drop as `NO_WALL` is a full-size door or passage:
  - widths 0.69–2.57 m;
  - `onBoundary: false`;
  - 0.55–2.63 m from the floor outline (`__tests__/captureFieldScans.test.ts:12-16, 26-31`).
- Examples:
  - the ground floor's storage-room door (home scan run 3, P3-1-results §3f "Ground floor");
  - the open-plan partitions (`open-plan-2026-10-09.json`);
  - a demolished-wall passage (P3-2f §1 measured basis, storey 3).
- These openings sit on interior or partition walls of a RoomPlan room, which are not edges of the room's floor
  polygon. `normalizeCapture` therefore drops them by design (§2). The owner lost a real door this way.

**Scratch analysis of the two field fixtures** (a read-only Python replay of `normalizeCapture`'s frame and the
pre-simplify polygon; the Jest test in §9 is authoritative):
- **Openings:** all 6 `NO_WALL` openings have their centre **inside** the floor polygon and exactly on their parent
  wall's axis (perpendicular offset 0.000).
- **Parent walls:**
  - every one is a non-outline RoomPlan wall, 1.10–6.72 m long, with `dimensions.z` = 0 and confidence `high`;
  - 5 of the 6 touch the outline with one end, as attached partitions;
  - 3 of the 4 ground-floor hosts carry stepped `polygonCorners` (§4.2).
- **Junctions:**
  - on the ground floor the 4 host walls form a corridor network: 3 meet at one point, and one T meets the middle of
    the 6.72 m wall;
  - every door span stays at least 5 cm clear of every junction between host walls.
- **Multi-room scan:** the ground floor is one floor polygon, and the host walls divide sub-spaces inside it.

## 1. Goal, non-goals
**Goal:** a RoomPlan door, window or passage whose parent wall is not on the floor outline is saved as a
`structureOpening` on an interior-wall `structure` built from that parent wall. Such an opening:
- is drawn on the review plan and in the web editor (2D and 3D);
- carries the same `kind` and `captureConfidence` as an outer-wall opening (P3-2f1);
- can link two spaces in a home scan.

The `NO_WALL` drop badge then stays only for openings with no usable parent wall.

**Non-goals:**
- **Splitting a room at an interior wall** (P3-4, `docs/tasks/mobile/P3-00-vision.md:150`). The vision rule
  "interior walls inside a room must not split it into rooms" (`P3-00-vision.md:17`) holds.
- **Converting every non-outline wall.** Host walls only (Q1, decided): a host is a wall that carries at least one
  kept opening. Plain partitions stay in M8-10b.
- **Measured wall thickness.** RoomPlan gives `dimensions.z = 0`. The default is
  `DEFAULT_INTERIOR_WALL_THICKNESS = 0.1` (`packages/scene-engine/src/structures.ts:28`); only face pairs set another
  depth (§4.4).
- **Editing interior-wall openings in the mobile review.** They are read-only in 2g-c and editable in the web editor.
  2g-f starts with "remove" + kind.
- **Manual glass-door marks on interior walls.** Marks still snap to outer walls (`normalizeCapture.ts:429-466`).
- **Product binding by kind** (Katalog v2 z8tj1hpghn).
- **The sharing view** (`apps/api/src/sharing/sharing.views.ts:28-37`) copies `structures` but not
  `structureOpenings`. This existing gap is fixed in 2g-a as a one-line additive change (§5.5).

## 2. Verified code state (2026-11-01, `0e9a07d0`)
| What | Where | Finding |
|---|---|---|
| Opening → wall match | `capture/normalizeCapture.ts:331-387` | Size 0.3–6 m (`:339-342`). Candidates are **floor-polygon edges** (`:304`), parallel within 10° (`:350-356`) and ≤ 0.3 m from the centre (`:357-372`). The parent wall (`:348`) only breaks ties (`:364-376`). No match → `NO_WALL`; too wide or off the ends → `OFF_WALL` (`:379-386`) |
| Raw walls used for | `normalizeCapture.ts:291-298, 348, 317-329, 556` | Ceiling height (median), the tie-break, the P3-2f7d diagnostics, edge colours. **No raw wall becomes geometry** |
| Kept floor | `normalizeCapture.ts:217-224` | Largest-area floor; `MULTIPLE_FLOORS` warning otherwise. v2 floors and surfaces carry `story` (`capture/types.ts:70-75, 107-112`) |
| Wall shape fields | `capture/types.ts:70-76` | v2 surfaces may carry `polygonCorners?` (wall-local) and `curve?` |
| Drop diagnostics | `normalizeCapture.ts:211-216, 305-329`; `capture/types.ts:151-163` | `dropOpening(type, width, reason, {edgeDistance, angle, onBoundary})`. `DROP_REASONS` (`types.ts:152`) |
| Overlap sweep, cut | `normalizeCapture.ts:486-496`; `capture/openingOverlaps.ts:44-96` | `resolveOpeningOverlaps(pairs, walls)` sweeps per `wallIndex` (`:52-54`), so a pseudo index per host works. Top-20 cut (`:492-496`) |
| Output contract | `normalizeCapture.ts:558-593` | `input` has no `structures` / `structureOpenings`. It is checked with `RoomDocumentSchema` (`:583-591`) |
| Field tests | `__tests__/captureFieldScans.test.ts:8-38, 45-49` | Exact `toEqual` on 2 + 4 `NO_WALL` items |
| Structures from capture | `capture/structures.ts:10, 62-140`; `capture/flow.ts:58-71` | `deriveRoomStructure` uses captured objects only (`:79-83`), ids `s-${index}` (`:111`). `validateStructures` is called with the candidate added (`:121`); cap at `:126`. `buildCapturePayload` sets `structures` from derived only (`flow.ts:67`) |
| Single-room review gate | `app/rooms/capture-review.tsx:46-49, 52, 125` | `validateCapturedOpenings` → `blockingOpenings` → `openingSummary` blocks saving; derived structures go to the plan |
| Single-room save | `capture/flow.ts:86-129` | `saveCapture` → `buildCapturePayload` → `createCaptureRoom` (`:97-102`); no retry on a 400 |
| Home room save | `capture/homeUploader.ts:660-735` | `normalizeCapture` → ledger drops (`:663-671`) → `buildCapturePayload` (`:672`) → `postCaptureHomeRoom` (`:707`). A non-retryable `ApiError` ends in the room-failed branch (`:720-735`) |
| Structure model | `packages/scene-schema/src/index.ts:222-236` | `RoomStructure {id, kind, shape, x, z, width (length), depth (thickness), rotationY}` |
| Structure openings model | `scene-schema/src/index.ts:238-257, 281` | No `kind`, no `captureConfidence`. `offset` starts at the local −X end, which is the attached end for an attached wall (`:242-243`) |
| Structure rules | `scene-engine/src/structures.ts:20-24, 35, 107-180` | ≤ 20; WALL 0.2–30 m × 0.05–0.5 m; inside the polygon (1 mm inset, `:153-158`); `STRUCTURE_BLOCKS_OPENING` (`:160-166`); `STRUCTURE_DOOR_SWING` (`:167-173`). **Issues carry `structureId`** |
| Attached walls | `structures.ts:191-213, 225-266, 270-292` | `wallAttachmentOf`: returns the **first** polygon wall where `||d| − 1| ≤ 1e-4` (≈ 0.8°, `:278`) and the end is within 3 mm (`:283`). `sign = d > 0 ? 1 : −1` decides which end (`:279-281`). `reanchorStructures` rebuilds the wall with `interiorWallFromAttachment` from that end (`:241-260`). **A wall attached at both ends can match its far end first, and is then rebuilt mirrored**: local −X flips, so `structureOpenings.offset` lands mirrored. Used by the API on a polygon PATCH (`rooms.service.ts:283-288`), which P3-2f5 resize sends |
| Structure-opening rules | `scene-engine/src/structureOpenings.ts:24-34, 102-121, 140-185` | `HOST`, `FIT`, `JUNCTION`, `OVERLAP`. **Issues carry `openingId`** |
| API capture | `apps/api/src/rooms/rooms.service.ts:197-230, 476-510, 886-891` | `captureIds(dto.structures)` (`:226`); `create()` passes no structure openings, so the `buildDocument` default `[]` applies (`:574`) |
| API DTOs | `apps/api/src/rooms/dto/room.dto.ts:83-108, 238-328, 402-463` | `StructureOpeningInputDto` width/height `@Min(0.3) @Max(6)` (`:92-93`); accepted **only** by `UpdateRoomDto` (`:314-325`). `CaptureRoomDto` has `structures` (`:441-448`) but not `structureOpenings`. `forbidNonWhitelisted: true` (`apps/api/src/main.ts:31`) |
| API errors | `rooms.service.ts:676-688, 697-712, 731-746` | `STRUCTURE_INVALID` (schema or rules), `VALIDATION_FAILED` (document schema), `STRUCTURE_OPENING_INVALID` |
| API structure openings | `rooms.service.ts:290-296, 693-696, 792-812` | PATCH replaces them when sent, else keeps them. `buildStructureOpenings` keeps an existing id from an id `Set` |
| Kind rules (outer) | `rooms.service.ts:751-790, 864-875, 877-883` | Keep the stored kind by id (`:770`); `assertOpeningKinds`; `withoutOpeningKinds` strips only `openings` (`:327-328`) |
| Home links (server) | `apps/api/src/homes/homes.rules.ts:41-44`; `home-capture.service.ts:228`; `homes.service.ts:120-138, 275, 586` | `openingIdsOf` **already includes `structureOpenings`**. `roomGeometries` reads them but not `structures` |
| Home response | `apps/api/src/homes/dto/home.response.ts:29-38`; `homes.service.ts:357-365` | No `structures` |
| Home door matching | `capture/homeDoors.ts:20-38, 55-66, 112-147`; `capture/homeUploader.ts:326-337, 423-428, 437-466` | `wallIndex` only; `postedSpace` sets `structureOpenings: []` |
| Neighbour hints | `capture/homeReview.ts:130-188` | Outer openings only |
| Review counts, rule | `capture/homeReview.ts:285-287` | `openings` and `openingsToCheck` from outer openings only |
| Drop UI | `capture/homeReview.ts:16-21, 260`; `app/rooms/home-review.tsx:21-40, 489`; `homeUploader.ts:240-252`; `summaryStorage.ts:23-24` | Reasons validated with `z.enum(DROP_REASONS)` in storage and the ledger reader |
| Home review sheet | `capture/HomeRoomOpenings.tsx:20, 31-41, 233-247` | `loadedOf` keeps outer openings only. `FloorPlanCanvas` gets no `structures` prop. `API_REASONS` has no `STRUCTURE_INVALID`. The PATCH sends `openings` only (`homeCapture.api.ts:61-65`) |
| Mobile plan | `rooms/FloorPlanCanvas.tsx:35, 66, 213-215` | Draws the `structures` **prop** as filled polygons; no structure openings |
| Web editor | `apps/web/src/editor/three/RoomShell.tsx:400-410, 1310-1330`; `scene-engine/src/extrude.ts:334`; `scene-engine/src/validation.ts:305-324`; `apps/web/src/editor/sheets/StyleSheets.tsx:397-418, 555-600, 817` | 3D, cut-outs, walkway and the openings panel are **supported**. `toStructureOpeningInput` sends no kind; the kind label is outer-only (`:817`) |
| Web 2D plan | `apps/web/src/editor/FloorPlanView.tsx:34, 175-200, 206-211` | Draws `structureDrafts ?? room.structures` and outer openings only |
| Capture checks | `scene-engine/src/captureChecks.ts:27, 223-245` | Opening rules loop over outer `room.openings` only. `WALL_THICKNESS` asks below 0.08 m |

**Answers to the brief:**
1. **Interior walls → `structures` WALL?** No. Only confirmed or marked captured objects become structures.
2. **`structureOpenings` on them?**
   - Supported: the model, the engine, the web editor and the server-side links.
   - Missing:
     - the capture path (DTO, `create`, id remap);
     - `kind` / `captureConfidence`;
     - client door matching;
     - the mobile review;
     - the no-mirror reanchor.

## 3. Data model (`packages/scene-schema/src/index.ts`)
- `StructureOpeningSchema` (`:247-256`) gains optional `kind` and `captureConfidence`, as on `RoomOpeningSchema`.
  `kind` must fit `type` on write and is ignored at read time when it does not (`effectiveOpeningKind`, `:86-88`).
- No `SCHEMA_VERSION` change; absent keys keep old documents byte-identical.
- A scanned host is a plain `RoomStructure {kind: 'WALL', shape: 'RECT'}`. Its provenance is not stored (Q4).
- `CaptureRoomInput` (`capture/types.ts:133-135`) follows the regenerated `CaptureRoomBody` (`structureOpenings?`).
  `normalizeCapture` writes temporary ids, which the server replaces (§5.2):
  - structures: `w-${k}`;
  - structure openings: `so-${i}`, with `structureId: 'w-${k}'`.

## 4. Normalisation rules (part 2g-b; new pure module `capture/interiorWalls.ts`)
### 4.0 Pipeline and order
Interior candidates are handled **after** the outer resolve and cut (`:486-496`), because the kept outer openings
decide `STRUCTURE_BLOCKS_OPENING`. The outer path is unchanged. Each stage is deterministic: hosts are sorted by
kept-opening area, largest first, then by raw-wall order.
1. **Candidates** (§4.1)
2. **Span** per parent wall (§4.2)
3. **Ends and square snap** (§4.3)
4. **Face-pair merge** (§4.4)
5. **Short-wall rule** (§4.5)
6. **Per-host sweep**, then the size floor (§4.6)
7. **Validation and limits** (§4.7)

**As implemented (2g-b review, 2026-11-01).** `capture/interiorWalls.ts` runs the stages in this order:
span (§4.2) → face-pair merge (§4.4) → host-face near-miss extension (§4.3) → ends, square snap and trim (§4.3) →
T ends again → short wall (§4.5) → per-host sweep and size floor (§4.6) → validation and limits (§4.7).
- **Why the merge comes before the ends:** a merged host is clipped again on its mid-line (§4.4), so ends worked out
  before the merge would be thrown away. The ends, snap and trim run once, on the final host.
- **T ends again:** the snap and trim move an end by a few mm. After them, an end that was extended to another host's
  face is put back exactly on that face. A raw end that stops inside another host, or ≤ 0.15 m past its far face, is
  cut back to the near face.
- **Snap with both ends attached:** the start end (lower wall index) is tried first. If it is out of tolerance or does
  not fit, the far end is tried. A host snapped at its far end reads as attached there (`flipped`, §5.0).
- **Corner trim:** `(t/2)·|cot θ| + 2 mm / sin θ` at every end on the outline, not only below 80°. Between 80° and 87°
  the corner would otherwise stick out. Over 0.10 m it is `OUTSIDE`.
- **Junctions across hosts:** a later host that T's into an accepted host's door shifts that door too (≤ 0.10 m). The
  later host is not kept (`JUNCTION`) if the accepted door cannot be fixed, or if it would cost the accepted host an
  opening. The accepted hosts' openings, the drops and the merge count are then rolled back.
- **Save re-check (§6.1):** structure openings are clamped to the current `ceilingHeight − sillHeight` first. Only one
  under 0.3 m drops (`FIT`).

### 4.1 Candidates
An opening that would drop as `NO_WALL` (`:379-386`) is a candidate when all of these hold. Otherwise it stays
`NO_WALL` with today's diagnostics.
- Its `parentIdentifier` names a raw wall.
- For v2, the wall's and the opening's `story` equal the kept floor's `story`. With `MULTIPLE_FLOORS`, only that
  floor's walls and openings count.
- The opening centre (projected) is inside `floorPolygon` (`pointInPolygon`) and **≥ 5 cm from every edge**.
- The parent is not curved (`curve` absent). A curved parent drops the opening as `INTERIOR_WALL` / `CURVED`.
- **Height:** the parent height must be ≥ `max(opening top + 0.05, 0.8 × ceilingHeight)`, else `INTERIOR_WALL` /
  `HEIGHT`.
  - Opening top = sill + height above the floor.
  - Parent height = `dimensions.y`. If `polygonCorners` exist, use the **lowest top** instead: the smallest local y
    among the corners above the wall's mid-height, plus the centre's height above the floor.
- `OFF_WALL` is unchanged.

### 4.2 Span (analytic)
- **Axis:** the parent's axis is `A(t) = project(centre) + t·dir`, with `t ∈ [−L/2, L/2]`. It uses the same
  `project`/`rotate` as the openings (`:250-257`). The opening's centre projects to `t₀`.
- **Polygon clip:** intersect the axis segment with every polygon edge (segment–segment) and find the crossings
  nearest to `t₀` on each side. The interval between them contains `t₀` and lies inside the polygon (`t₀` is inside,
  §4.1). An overshoot beyond a crossing is cut there **however long it is**.
- **Outline band:** for every edge parallel within 10°, take the band within 0.15 m of the edge (M8-10 note 8).
  Intersect the axis with each band's boundary lines and clip the interval at the band entry nearest to `t₀` on each
  side.
  - A wall partly on the outline keeps its off-outline part.
  - If `t₀` itself lies inside a band, there is no span. The opening keeps `NO_WALL`, because it would have matched
    the outer edge.
- **Stepped `polygonCorners`:**
  - Three of the four ground-floor hosts have them: CE8A29, 78A9DD, B9ADDF (6 corners, local y 1.83/1.83/1.22/1.22/
    −1.83/−1.83 and 1.53/1.53/1.21/1.21/−1.53/−1.53).
  - Their tops step down over a part of the wall, which looks like a lintel or bulkhead above a passage.
  - Hosts **ignore** `polygonCorners` except for the height rule (§4.1): the structure is full height and the
    opening keeps its own height. Measuring stepped tops is not in scope.

### 4.3 Ends and square snap
- **Near-miss extension:** a span end that is ≤ 0.15 m short of either of these is extended to meet it:
  - a non-parallel polygon edge, along the axis;
  - the **face** of another host (± its depth/2, which makes a T with that host).
  This is the only place the 0.15 m tolerance applies.
- **End on the boundary:** pulled in by 2 mm, which absorbs the API's mm rounding (`capture/structures.ts:25-53`).
- **Square snap (attached end):** if the axis is within 3° of square to the outline edge at an attached end, and every
  opening still fits after the turn, rotate the host about that end to exactly square. `wallAttachmentOf` (≈ 0.8°,
  3 mm) then reads it as attached, and `reanchorStructures` moves it with the wall.
- **Free-standing hosts:** a host not snapped (angle off by more than 3°, or a fit failure) is **free-standing** for
  reanchoring and moves with the min corner (`structures.ts:261`). This is stated in the code comment and tested.
- **Non-square end:** at θ < 80° the rectangle's corner pokes out by (t/2)·|cot θ|. Trim that plus 2 mm. If the trim
  exceeds 0.10 m: `INTERIOR_WALL` / `OUTSIDE`.
- **Orientation:**
  - `rotationY = atan2(−dir_z, dir_x)` (the inverse of `structureOpenings.ts:25`);
  - for an attached span, `dir` points away from the attached end, so `offset` starts there (`index.ts:242-243`);
  - when both ends are attached, `dir` points away from the end with the lower polygon wall index (matching §5.0).
- **Size and place:** `width` = span length, `depth = 0.1`, `x/z` = midpoint. A span under 0.2 m: `INTERIOR_WALL` /
  `SIZE`.

### 4.4 Face-pair merge
- Two host spans merge into one host when they are:
  - parallel within 5°;
  - **≤ 0.30 m** apart;
  - overlapping by ≥ 50 % of the shorter.
- The merged host:
  - axis = the mid-line;
  - length = the union of the two spans, re-clipped (§4.2);
  - `depth = clamp(gap, 0.08, 0.5)`. The 0.08 floor is the `WALL_THICKNESS` check (`captureChecks.ts:27`); 0.1 when
    the gap is under 0.08.
- Openings are re-projected onto the merged axis.

### 4.5 Short-wall rule
1. If the opening is wider than the span by ≤ 0.10 m, extend the **free** end(s) when the extended footprint stays
   inside.
2. Otherwise clamp the opening width to the span. Example: open plan 144B19, a 1.10 m wall with a 1.1017 m passage.
3. If more than 0.10 m would be lost: `OFF_WALL`, with host diagnostics.

### 4.6 Per-host sweep and the size floor
- **Sweep:** `resolveOpeningOverlaps(hostPairs, [{ index: k }])` per host, with `wallIndex := k`:
  - same-type overlaps merge into `OPENINGS_MERGED`;
  - a DOOR or OPENING covered by a WINDOW is `COVERED` (`isHarmlessCover`, `openingOverlaps.ts:23-25`).
- **Placement:**
  - `offset = clamp(along − width/2, 0, length − width)`;
  - WINDOW sill `clamp(y − h/2 − floorY, 0, 3)`, counted in `SILLS_CLAMPED` (`:388-389`); else 0;
  - `swing: 'NONE'`;
  - height clamped to `ceilingHeight − sill` (`FIT`, `structureOpenings.ts:156`), with no new warning (Q6).
- **Size floor:** after every clamp, merge and junction shift (§4.7), an opening under **0.3 m** in width or height
  drops as `INTERIOR_WALL` / `FIT`. 0.3 m is the DTO minimum (`room.dto.ts:92-93`).

### 4.7 Validation and limits
1. **`validateStructures`:** run `validateStructures({ floorPolygon, openings: keptOuter, structures: accepted +
   candidate })` for one host at a time.
   - The issues are **filtered by `structureId`** to the candidate.
   - A candidate with an issue is removed. Its openings drop as `INTERIOR_WALL` with `hostIssue` `OUTSIDE`,
     `BLOCKS_OPENING`, `DOOR_SWING` or `SIZE`.
2. **`validateStructureOpenings`:** issues are filtered by `openingId`.
   - **`JUNCTION`:** shift the opening by up to 0.10 m away from the junction, then **re-run that host's sweep, the
     size floor and FIT**. If it still fails: `INTERIOR_WALL` / `JUNCTION`.
   - **`FIT` / `OVERLAP`** should not happen after §4.5–4.6. If one does, it drops with that code and is a test
     failure on the fixtures.
3. **Empty hosts:** a host left with no opening is removed (Q1, Q10).
4. **Limits:**
   - structure openings ≤ **20** by area (the DTO maximum), the rest `LIMIT`;
   - hosts ≤ `MAX_STRUCTURES = 20` (`structures.ts:20`), shared with object structures (§6.1);
   - the outer top-20 cut is separate.
5. **Final check:** the final `RoomDocumentSchema.safeParse` (`:583-591`) includes both arrays.

### 4.8 Warnings and diagnostics
- **New reason:** `DROP_REASONS` gains `INTERIOR_WALL`. `DroppedOpening` gains an optional `hostIssue`:
  - values `'OUTSIDE' | 'BLOCKS_OPENING' | 'DOOR_SWING' | 'SIZE' | 'JUNCTION' | 'FIT' | 'OVERLAP' | 'CURVED' |
    'HEIGHT' | 'API'`;
  - no UI, like the other diagnostics.
- **Storage:**
  - `summaryStorage.ts:23-24` accepts the new reason. `hostIssue` uses a **tolerant** enum
    (`z.enum([...]).optional().catch(undefined)`), so an unknown value drops the field, not the item;
  - `homeUploader.ts:240-252` does the same.
- **Hint:** `droppedHintKey` (`homeReview.ts:17`) treats `INTERIOR_WALL` like `NO_WALL`.
- **Drop-reason text** (`capture.home.review.droppedReasons.INTERIOR_WALL`):
  - TR "iç duvarı alınamadı";
  - EN "its interior wall could not be kept".
- **Info warning:** `INTERIOR_OPENINGS { count }` gives the scan summary a line
  (`capture.warnings.INTERIOR_OPENINGS`). Storage is as for `OPENINGS_MERGED`.
  - TR "{{count}} açıklık iç duvarlara yerleştirildi.";
  - EN "{{count}} openings were placed on interior walls.".

### 4.9 Expected field-fixture outcome (pinned by the test, not assumed)
- **Open plan:**
  - 2 hosts: BB45D3 (3.22 m, one end attached) and 144B19 (1.10 m, diagonal);
  - 2 structure openings: OPENING 2.5707 m, and OPENING 1.1017 m or 1.10 m after the clamp;
  - no `OPENINGS_DROPPED`.
  - 144B19's corner trim at its attached end may shorten the passage by a few cm. It still stays ≥ 0.3 m.
- **Ground floor:**
  - 4 hosts: CE8A29, 78A9DD, 8B082F, B9ADDF;
  - 4 structure openings: DOOR 0.79, 0.69, 0.76 m and OPENING 1.42 m;
  - no drop.
  - Parent heights are 3.05–3.66 m against the ceiling median, so the §4.1 height rule passes.
- A different result is pinned with its reason and explained in the verification doc.

## 5. API (parts 2g-a0, 2g-a)
### 5.0 No-mirror reanchor (part 2g-a0, `packages/scene-engine/src/structures.ts`)
- `wallAttachmentOf` (`:270-292`): scan all polygon walls and prefer a match with `d > 0` (the wall's −X end on that
  wall, its local X pointing into the room). Fall back to a `d < 0` match only when there is none.
- `reanchorStructures` (`:241-260`): it already rebuilds from the returned end. With the fix, a wall attached at both
  ends keeps its −X end and orientation, so `structureOpenings.offset` stays valid.
- Ties between two `d > 0` matches go to the lower wall index (§4.3 orientation).
- **+X-end attachment (review of 2g-a0):** `WallAttachment` gains `flipped?: true` when only the +X end sits on a wall
  (a one-end-attached wall stored the other way round). `interiorWallFromAttachment` then adds π to the rebuilt
  `rotationY`, so the footprint and the local −X end stay put and the `structureOpenings` offsets stay valid. This
  covers `reanchorStructures` and the web callers `draggedStructure` and `structureOf` (`StructureDraft.flipped?`
  carries the flag through `draftOf` / `withPlacement`).
- **Decision (orchestrator, 2026-11-01): a wall attached at both ends stretches on resize.**
  - `WallAttachment` gains `farWallIndex?` when the other end sits on a different room wall.
  - `reanchorStructures` rebuilds such a wall from its −X end and re-measures its `width` along the attached wall's
    inward normal to the far wall's new line, so it still spans both walls. When that ray misses the far wall segment,
    the width is kept.
  - Offsets are measured from −X, so they stay valid. The usual validation runs afterwards: a door that no longer fits
    the shorter wall is the existing 400 `STRUCTURE_OPENING_INVALID` / `FIT` (no silent clamp or drop).
- **Tests** (scene-engine):
  - a wall spanning wall 0 → wall 2 of a rectangle with a door at offset 0.3: a resize PATCH (reanchor) keeps
    `rotationY` and offset 0.3 from the same end;
  - a one-end-attached wall behaves as before; one stored the other way round keeps its `rotationY` and door
    position;
  - a wall attached at both ends grows and shrinks with the room; a door that no longer fits gives the 400;
  - the API e2e for a polygon PATCH with a structure opening, used by the 2f5 resize.
- 2g-a0 is a branch-scope fix: P3-2f5 resize already sends polygon PATCHes.

### 5.1 DTOs (`apps/api/src/rooms/dto/room.dto.ts`)
- `StructureOpeningInputDto` (`:83-108`) gains optional `kind` (`@IsIn(OpeningKindSchema.options)`) and
  `captureConfidence` (as `:77-79`).
- `CaptureRoomDto` (`:402-463`) gains `structureOpenings?` with the same decorators as `UpdateRoomDto:316-325`.
  `CaptureHomeRoomDto` inherits it (`home-capture.dto.ts:33`). An `id` is ignored on capture.
- `HomeSpaceRoomResponse` (`home.response.ts:29-38`) gains a **required** `structures: RoomStructure[]`. All kinds
  are included (Q5).
  - It is read as `document->'structures'` in `roomGeometries` (`homes.service.ts:120-138`) with
    `RoomStructureSchema.array().nullish().transform(v => v ?? []).catch([])`. A malformed array degrades to `[]`
    instead of making the space `invalid`.
  - It is set at `:357-365`.

### 5.2 Service (`apps/api/src/rooms/rooms.service.ts`)
- **Capture ids:** `createCaptureInTx` (`:225-227`) calls `captureStructureIds(dto.structures, dto.structureOpenings)`.
  - Every structure gets a new UUID, and each `structureId` is mapped old → new.
  - An **unknown** or **duplicate** local `structureId` maps to a value no structure has, so `validateStructureOpenings`
    fails with `STRUCTURE_OPENING_INVALID` / `HOST`. A duplicate local structure id also fails the whole mapping, so
    no opening can attach to the wrong wall.
  - Malformed values pass through, as `captureIds` does (`:886-891`).
- **`create()`** (`:476-510`) gains an optional `structureOpeningsInput = []`. It is passed through
  `buildStructureOpenings(..., { acceptConfidence: source === CAPTURE })` and on to `buildDocument` (`:574`).
- **`buildStructureOpenings`** (`:792-812`) takes `existing: Map<id, StructureOpening>` instead of the `Set`, and
  mirrors `buildOpenings:767-788`:
  - a kept id keeps its stored kind while it fits, when the input omits one (the web sends none,
    `StyleSheets.tsx:407-418`);
  - confidence is kept by id, accepted only on capture.
- **Kind check:** `assertOpeningKinds` (`:864-875`) also checks `structureOpenings` (`OPENING_KIND_INVALID`,
  `details[].list`).
- **Fingerprint:** `withoutOpeningKinds` (`:877-883`) also strips `kind` / `captureConfidence` from
  `structureOpenings`.
- **Transaction:** a failure still rolls back the room and the consent row.

### 5.3 Compatibility
- `forbidNonWhitelisted` (`main.ts:31`): an old API answers 400 to `structureOpenings`.
- The app sends `structures` / `structureOpenings` only when non-empty, so the key list at
  `captureFlow.test.tsx:451` is unchanged.
- The §6.4 fallback makes an old API non-fatal: the room saves without its interior doors, and the drops are
  recorded.
- An old web bundle loses `kind` when it parses a document. Its PATCH re-sends without a kind, and the keep-by-id
  rule restores it.

### 5.4 Home links
No server change (`homes.rules.ts:41-44`, `home-capture.service.ts:228`, `homes.service.ts:275, 586`).

### 5.5 Sharing view
`sharing.views.ts:36` adds `...(doc.structureOpenings ? { structureOpenings: doc.structureOpenings } : {})`. These
are geometry only; security review confirms.

### 5.6 Regenerate `@keyif/api-client` and run its check.

## 6. Mobile payload and review
### 6.1 Payload (part 2g-b)
- **`deriveRoomStructure`** (`capture/structures.ts:62-140`) takes the hosts as already-accepted structures:
  - object candidates are validated against `[...hosts, ...accepted]` (`:121`), with issues filtered by
    `structureId`;
  - `validateStructureOpenings` runs with the candidate added; a `JUNCTION` there gives reason `'opening'`;
  - the cap counts hosts first (`:126`).
  - **Duplicate:** a confirmed `structure.wall` object whose footprint overlaps a host by ≥ 50 % gets the new reason
    `'duplicate'` (`StructureReason`, `:10`; `capture.structure.reasons.duplicate`):
    - TR "taranmış bir iç duvarla aynı";
    - EN "same as a scanned interior wall".
- **`buildCapturePayload`** (`flow.ts:58-71`):
  - `structures` = `[...hosts, ...derived]`, sent only when non-empty;
  - `structureOpenings` = the input's, sent only when non-empty, through `captureStructureOpeningInput`, which drops
    a kind that does not fit.
- **Defence re-check:** `buildCapturePayload` re-runs §4.7 against the current outer openings.
  - A failing host and its openings are left out and returned as `interiorDropped: DroppedOpening[]`, with the §4.7
    `hostIssue`.
  - `saveCapture` adds them to the stored summary's `OPENINGS_DROPPED` warning and announces a toast:
    - `capture.openings.interiorDroppedToast`: TR "{{count}} iç duvar açıklığı kaydedilemedi." / EN "{{count}}
      interior-wall openings could not be saved.".
  - The home uploader adds them to the ledger items.
- **Never drop quietly.** In the single-room review, the review gate (§6.2) blocks the save before this point. The
  re-check is defence only.

### 6.2 Single-room review gate (part 2g-c)
- **Gate:** `capture-review.tsx:46-49` adds the structure issues to the blocking list:
  - run `validateStructures({ floorPolygon, openings: input.openings, structures: hosts })`;
  - any issue with a host's `structureId` becomes a blocking issue `{ reason: 'STRUCTURE', blocking: true }`, joined
    into `openingSummary`;
  - so the existing "invalid" summary blocks Save until the outer opening is moved.
- **Text** (`capture.openings.reasons.STRUCTURE`):
  - TR "Bu açıklık bir iç duvara denk geliyor. Konumunu değiştir.";
  - EN "This opening runs into an interior wall. Move it."

### 6.3 Review display (part 2g-c): read-only
- **Plan:** `FloorPlanCanvas` gains an opt-in `structureOpenings?` prop.
  - Structure openings are rendered **after** the filled structure polygons (`:213-215`), so they draw on top: the
    span across the host footprint, in the outer openings' colours and stroke.
  - An arc is drawn only when `swing !== 'NONE'`.
  - `testID="structure-opening-${id}"`.
- **Callers:**
  - `capture-review.tsx:125`: passes `structures={[...hosts, ...derived.structures]}` and the structure openings.
  - `HomeRoomOpenings.tsx`: `loadedOf` (`:31-41`) also keeps `structures` / `structureOpenings`, and the canvas at
    `:247` gets **both props**. The canvas reads the prop, not `document.structures`.
  - Other callers are unchanged.
- **List:** a read-only section under the outer list in both reviews:
  - header `capture.openings.interiorTitle`: TR "İç duvarlardaki açıklıklar" / EN "Openings in interior walls";
  - row `capture.openings.interiorRow`: TR "{{kind}} · {{width}} · iç duvar {{n}}" / EN "{{kind}} · {{width}} ·
    interior wall {{n}}";
  - note `capture.openings.interiorNote`: TR "Bunları editörde düzenleyebilirsin." / EN "You can edit these in the
    editor.";
  - the rows are plain `Text`; the plan stays hidden from VoiceOver.
- **Counts:**
  - `homeReview.ts:285-287` counts `openings + structureOpenings`;
  - `openingsToCheck` stays outer-only. **Low-confidence interior-wall doors are not flagged** for checking in 2g;
    2g-f adds that together with remove and kind.
- **Home sheet save check:**
  - `issues` gain `validateStructures` per draft opening against the loaded hosts (same `STRUCTURE` reason) and
    block Save;
  - `API_REASONS` (`HomeRoomOpenings.tsx:20`) adds `STRUCTURE_INVALID: 'STRUCTURE'` as the fallback;
  - the PATCH body is unchanged.
- **Drop badge:** the code is unchanged. It stays for `NO_WALL`, `INTERIOR_WALL`, `OFF_WALL`, `COVERED` and `LIMIT`.

### 6.4 API failure fallback (part 2g-b)
**When:** in both `saveCapture` (`flow.ts:97-102`) and the home uploader's POST (`homeUploader.ts:705-735`), the
create fails with one of these, and the body carried hosts or structure openings:
- an `ApiError` with code `STRUCTURE_INVALID`, `STRUCTURE_OPENING_INVALID` or `VALIDATION_FAILED`;
- a 400 whose message names a non-whitelisted property (an old API).

**Then:**
- **Retry once** with the scanned hosts and **all** `structureOpenings` removed. Object-derived structures are kept.
- The removed openings are recorded as `INTERIOR_WALL` / `hostIssue: 'API'`:
  - the home path writes them to the ledger (`room.openingsDropped` / items, `:663-671`) before the retry;
  - the single-room path writes them to the summary warning.
- A second failure follows today's paths: the failed room, or the review error.
- `console.warn` the first error code (no payload).

**Tests:**
- both paths: a 400 `STRUCTURE_OPENING_INVALID` then 201 → one retry body without the hosts and `structureOpenings`,
  but with the object structures; the ledger/summary items carry `'API'`;
- the whitelist message case;
- a non-structure 400 (`POLYGON_INVALID`) does not retry;
- the retry happens at most once.

### 6.5 Home door matching (part 2g-d)
- **`DoorOpening`** (`homeDoors.ts:20-26`) becomes a union:
  - `{ host: 'wall', wallIndex }`;
  - `{ host: 'structure', start, dir, length }`, from `interiorWallAxis`.
- **`openingFrame`** (`:55-66`): centre = `start + dir·(offset + width/2)`. The rules (`:69-80`) and thresholds are
  unchanged.
- **Sources:**
  - `doorOpenings` (`homeUploader.ts:423-428`) maps `server.room.structureOpenings` with the required
    `server.room.structures`;
  - `postedSpace` (`:326-337`) reads **`document.structures`** and `document.structureOpenings` from the POST
    response.
  - **Deploy order:** read `room.structures ?? []` (and `structureOpenings ?? []`) even though the regenerated type
    marks `structures` required, because an API without 2g-a omits the field.
- **Neighbour hints** (`homeReview.ts:130-188`):
  - other rooms' structure openings are sources too;
  - this room's structure openings count as covering a hint within ±0.35 m.
- **Duplicates:** they are expected and linked, not merged.
  - **P3-4 concern:** when room B's polygon covers room A (the multi-room ground floor), the partition between them is
    drawn twice in the home view: as A's outer wall and as B's host. P3-4 resolves it.

## 7. Web editor (part 2g-e)
- **No change** for 3D, extrusion, walkway checks or the panel.
- **Extrusion test:** add a scene-engine test that a full-width passage (offset 0, width = host length, top below the
  ceiling) extrudes without degenerate faces (no zero-area triangles, no NaN) (`extrude.ts:334`).
- **`FloorPlanView.tsx`:** draw structure openings **after** the structure polygons (`:206-211`).
  - Their host comes from `structureDrafts ?? room.structures` (`:34, 206`), so a dragged wall carries its doors.
  - Styles: white for a door or passage, `#5b8fc9` for a window; the selection outline on `activeOpeningId`; the
    door arc from `interiorWallFaces` as in `RoomShell.tsx:400-410`.
- **`StyleSheets.tsx`:** the kind label for structure openings (`:817`). `toStructureOpeningInput` (`:407-418`) passes
  `kind` through.
- **Playwright** (`apps/web/e2e/interior-walls.spec.ts`, its `setup` seeds `structureOpenings`, `:6`): a seeded
  host's door is drawn on the 2D plan, follows a drag, and shows its kind label.

## 8. Edge cases
| Case | Rule |
|---|---|
| Centre outside the polygon or < 5 cm from an edge | `NO_WALL` (§4.1) |
| Other story / not the kept floor | `NO_WALL` |
| Curved parent | `INTERIOR_WALL/CURVED` |
| Parent too low | `INTERIOR_WALL/HEIGHT` |
| Wall fully on the outline, or `t₀` in a band | `NO_WALL` |
| Partly on the outline | off-outline part only (§4.2) |
| Overshoot of any length, concave notch crossing | clipped at the nearest crossing on each side (§4.2) |
| End short of an edge or another host's face | extended ≤ 0.15 m (§4.3) |
| Attached end within 3° of square | snapped square; otherwise free-standing |
| Diagonal end | corner trim ≤ 0.10 m, else `OUTSIDE` |
| Wall attached at both ends | orientation from the lower wall index; reanchor keeps it (§5.0) |
| Shorter than the opening | extend ≤ 0.10 m / clamp ≤ 0.10 m / `OFF_WALL` (§4.5) |
| Face pair ≤ 0.30 m | merged, depth ≥ 0.08 (§4.4) |
| Overlaps on one host | per-host sweep |
| Under 0.3 m after any adjustment | `INTERIOR_WALL/FIT` |
| Host blocks outer opening or arc | `BLOCKS_OPENING` / `DOOR_SWING` |
| Junction | shift ≤ 0.10 m, re-sweep, else `JUNCTION` |
| > 20 openings / hosts | `LIMIT` |
| API refuses | retry without hosts, `API` (§6.4) |
| Review moves an outer door into a host | blocked in both reviews (§6.2, §6.3) |
| Door shared by two rooms | kept in both, linked (§6.5) |
| Full-width passage near the ceiling | kept (R4); extrude test (§7) |

## 9. Tests
**`__tests__/interiorWalls.test.ts`** (synthetic scans only; Q7):
- an attached square partition: attached, offset from the outer wall;
- a free-standing partition;
- partly on the outline;
- **concave notch crossing:** the axis crosses a notch; clipped at the first crossing either side of `t₀`;
- **0.6 m overshoot:** clipped at the boundary;
- **centre outside the polygon:** `NO_WALL`; a centre 3 cm from an edge: `NO_WALL`;
- a 10 cm T-gap to the outline and an 8 cm gap to another host's face: both extended;
- an end 2° off square: snapped and attached (`wallAttachmentOf` not null); 5° off: free-standing;
- a 48° diagonal end: trimmed;
- **short walls:** 2 cm shorter than its passage: clamped; 20 cm shorter: `OFF_WALL`;
- **face pairs:** 0.12 m apart: merged, depth 0.12; 0.05 m apart: depth 0.1; 0.35 m apart: not merged;
- two overlapping doors: merged; a door under a window: `COVERED`;
- a foot covering an outer door: `BLOCKS_OPENING`;
- **junction:** 4 cm in: shifted and re-swept; 20 cm in: `JUNCTION`; a shift that pushes an overlap re-sweeps to a
  merge;
- **size floor:** a clamp or shift to width 0.29 m: `FIT`; to 0.30 m: kept. The same for height after the ceiling
  clamp;
- curved parent: `CURVED`; a low parent: `HEIGHT`; stepped `polygonCorners` used only for the height rule;
- `MULTIPLE_FLOORS`: a door on the other floor's story: `NO_WALL`;
- 21 openings: 20 + `LIMIT`; parentless: `NO_WALL`;
- frame invariance: 30° rotated; a v1 scan.

**Field fixtures** (`captureFieldScans.test.ts`):
- the §4.9 outcome: hosts, widths (`closeTo` 4), no validator issues, `INTERIOR_OPENINGS`, unchanged hints and
  whitelist;
- the stepped-corner hosts pass the height rule.
- The storage-room scan stays a synthetic copy (door on an attached partition 2.05 m from the outline) until the owner
  consents (Q7).

**Other mobile tests:**
- `deriveRoomStructure`: `'duplicate'`; a column at a host door: `'opening'`; the cap counts hosts first; issues are
  filtered by id.
- `buildCapturePayload`:
  - merge and non-empty keys (`captureFlow.test.tsx:451` unchanged);
  - the defence re-check returns `interiorDropped`;
  - `saveCapture` stores it and toasts.
- §6.4 fallback tests (both paths).
- `capture-review` gate: an outer door added at a host's foot blocks Save with the `STRUCTURE` text; moving it clears
  the block.
- `homeDoors.test.ts`: outer ↔ host and host ↔ host pairs; 0.7 m does not pair.
- `homeReview` tests: counts; hints covered by a host door; `droppedHintKey`; `openingsToCheck` ignores a
  low-confidence host door.
- Storage readers: `homeUploader.test.ts` / summary storage keep `INTERIOR_WALL`, and an unknown `hostIssue` drops
  only the field.
- Screens:
  - `capturePlan.test.tsx`: `structure-opening-*` is rendered after `structure-footprint-*` (render order);
  - `capture-review`: every `structureOpenings[].structureId` in the review document matches a structure id that
    the review passes to the plan (`[...hosts, ...derived.structures]`), so no opening is drawn without its host;
  - `homeCaptureScreens.test.tsx`: the read-only section (TR/EN), the canvas gets the `structures` prop, and the Save
    block. Both use the shared P3-2f7c gesture mock.

**Engine** (scene-engine):
- §5.0 no-mirror reanchor tests;
- the §7 full-width passage extrusion test.

**API:**
- **Unit tests:**
  - `captureStructureIds`: remap, unknown → HOST, duplicate → HOST, malformed;
  - `buildStructureOpenings`: Map keep of kind and confidence; a kind that does not fit → `OPENING_KIND_INVALID`;
  - `withoutOpeningKinds` covers structure openings;
  - `roomGeometries`: a malformed `structures` gives `[]` and the space is not invalid.
- **Isolated e2e** (e2e DB and Redis per the repo rules, never the dev DB):
  - a capture round-trip with remapped ids, kind and confidence;
  - an invalid host or junction → `STRUCTURE_OPENING_INVALID`, with no room and no consent;
  - a capture without them is byte-identical;
  - a web-style PATCH keeps the kind;
  - a kind-only change does not re-queue the capture check;
  - a polygon PATCH (resize) keeps a both-ends-attached wall's door offset;
  - a home layout links an outer door ↔ a structure opening, and pruning on PATCH removes the link;
  - `GET /homes/:id` has `structures`;
  - the sharing view has `structureOpenings`.
- `api-client` check.

**Web:**
- a `FloorPlanView` unit test: render order and `structureDrafts`;
- the Playwright case of §7.

**Checks per part:**
- mobile eslint, `tsc`, full Jest;
- API lint, typecheck, unit, isolated e2e;
- scene-schema and scene-engine tests;
- web typecheck, unit, the touched spec;
- `expo export` after 2g-c.

## 10. Phone protocol (owner, iPhone, EN UI; 2g-b and 2g-c together, step 3 after 2g-d)
1. **Fresh home scan** of the ground floor, with the storage room and the big room as separate rooms. No backfill
   (Q8).
2. **Big room → "Openings":**
   - the partition is drawn with the storage door across it;
   - the "Openings in interior walls" row reads "Door · 0.79 m · interior wall 1" (or similar);
   - no "could not be imported" badge for it.
3. **After 2g-d:** the storage room and the big room are linked by that door.
4. **Web editor:**
   - 3D: the partition with a door frame;
   - 2D plan: the door drawn on the partition, following it when the partition is dragged;
   - the panel shows "interior wall 1" with the kind;
   - a width change saves.
5. **Blocked save:** in the home sheet and in a single-room review, add an outer door where the partition meets the
   outer wall. Save is blocked with "This opening runs into an interior wall. Move it."
6. **Resize:** in a room with a partition joining two opposite walls, resize the room (P3-2f5). The door stays at the
   same place on the partition.
7. **Open-plan storey:** both passages appear on their partitions.
8. **Single-room scan:** with a partition door, the scan summary shows "N openings were placed on interior walls."
9. **VoiceOver:** the section rows are read; the plan stays hidden.

Results go in `docs/tasks/mobile/P3-2g-validation.md`. Android: Jest only.

## 11. Risks
- **R1 False hosts:** a host needs a real opening (host-only). A wrong host still blocks placement and is removed in
  the web editor (Q2: no confidence gate).
- **R2 Review edits vs hosts:** the gates in §6.2 and §6.3 are the front line. The API can still answer
  `STRUCTURE_INVALID` (code fix d): the home sheet maps it to the `STRUCTURE` text; the single-room path uses §6.4.
- **R3 Frame drift:** the same `project` and the mm-rounded polygon, with the 2 mm inset. Structures are shifted
  without rounding (`rooms.service.ts:689-690`). Rotated-scan and e2e tests.
- **R4 Invisible walls:** a full-width passage with a tiny lintel still makes a structure (Q9). The extrude test
  guards the geometry.
- **R5 Door-match false links:** mutual-nearest and the thresholds still apply. `USER` links win
  (`homeUploader.ts:442-445`).
- **R6 Deploy order:** the API goes first. An old API is no longer fatal (§6.4); the doors are dropped with `'API'`.
- **R7 Reanchor:** without 2g-a0, a resize mirrors doors on walls attached at both ends. 2g-a0 lands before 2g-b.
- **R8 Double-drawn partition** in the home view (§6.5): P3-4.

## 12. Open questions and decisions
- **Q1 (decided):** host walls only. Plain partitions: M8-10b, reusing §4.2–4.4.
- **Q2** No confidence gate for hosts (default kept).
- **Q3** Read-only in 2g (accepted). 2g-f starts with "remove" + kind, then the low-confidence check.
- **Q4** No provenance field on scanned hosts (default kept).
- **Q5** `HomeSpaceRoomResponse.structures` carries all kinds, required (default kept).
- **Q6** No warning for height clamps (default kept).
- **Q7 (decided):** the owner consented on 2026-11-01 to committing a scan of his home as a field fixture. It may
  contain only geometry: walls, openings and object boxes, with no images. The run-3 home scan's raw RoomPlan data
  is no longer available, because home captures delete the raw scan after upload and the server document lacks the
  dropped door. So the fixture comes from a new single-room raw scan of the storage/laundry room: Ayarlar → Ham
  taramalar → Paylaş. Until it exists, tests use synthetic scans.
- **Q8** No backfill of saved rooms (default kept).
- **Q9** Keep full-width passages as walls with a lintel (default kept).
- **Q10** A host that loses all its openings is removed (default kept).

## 13. Parts and order
| Part | Work | Depends on | Reviewers |
|---|---|---|---|
| **2g-a0** no-mirror reanchor | §5.0 | — | code, web/editor |
| **2g-a** schema + API | §3, §5.1–5.6 | 2g-a0 | code, API, security |
| **2g-b** normaliser + payload + fallback | §4, §6.1, §6.4 | 2g-a | code, iOS/capture, architect re-check of §4 |
| **2g-c** review gate + display | §6.2, §6.3 | 2g-b | code, mobile UX, accessibility |
| **2g-d** home door matching | §6.5 | 2g-a, 2g-b | code, mobile, API |
| **2g-e** web plan + kind label + extrude test | §7 | 2g-a | code, web/editor |
| 2g-f (later) | mobile remove + kind, then the low-confidence check | 2g-c | — |

- **Order:** 2g-a0 → 2g-a → 2g-b → 2g-c → 2g-d. 2g-e runs in parallel after 2g-a.
- **What each part ships:**
  - 2g-a0 fixes reanchor on its own;
  - 2g-a accepts and keeps the new fields;
  - 2g-b saves the doors, which the web 3D shows, and is safe against an old or refusing API;
  - 2g-c shows the doors and gates edits;
  - 2g-d links spaces.
- **Rule:** 2g-b and 2g-c ship to the phone **together** (§10). Each part ends with its §9 checks and a local commit;
  no push.
