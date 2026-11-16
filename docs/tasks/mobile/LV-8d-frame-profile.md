# LV-8d — ceiling frame profile and area presets

Status: spec rev 1 (2026-11-15). Owner: do this before the single integration PR. Plan: LV-8-surface-design-plan §4.3;
type list and ownership: LV-8d-ceiling-floor-reference-list.md (LV owns C1 tray, C2 double tray, C3 cove, C4 chamfer
tray, C5 island, C8 cloud, C9 slot, C17 pelmet; CV2-23 owns coffered, grid, slat, beams, ducts).

Goal: the owner's salon ceiling ("sloped from the wall, then a flat ledge with spots, then up to the main ceiling") and
the tray family are drawn and edited as one frame cross-section. Every default number is an estimate until the owner
gives his tape values (slope run, ledge width, drop).

Parts: **8d-1** frame profile (schema, engine, API, web editor). **8d-2** area presets that generate ordinary areas
(island, pelmet). **8d-3** (not built now, listed in §9): cove lip, cloud, slot.

## 1. Schema (additive, no version bump)

`CeilingFrameSchema` gains `profile?: FrameStep[]`, `FrameStep = { run: number >= 0, drop: number >= 0 }`, 1 to 8
entries, strict objects.

Meaning: a polyline in the wall-normal cross-section, from the wall line inward. It starts at the wall at drop 0 (the
main ceiling height). Entry i moves `run` metres inward and ends `drop` metres below the main ceiling (absolute, not a
delta). `run: 0` is a vertical face. After the last entry the surface returns vertically to drop 0 (the open centre),
when the last drop is not 0.

| Shape | profile |
|---|---|
| Tray, ledge W at drop D (today's frame) | `[{0,D},{W,D}]` |
| Chamfer tray (today's CHAMFER r) | `[{0,D},{W-r,D},{r,0}]` |
| Today's FULL | `[{0,D},{W,0}]` |
| Owner's salon: slope R down to D, flat ledge L | `[{R,D},{L,D}]` |
| Double tray | `[{0,D1},{W1,D1},{0,D2},{W2,D2}]` |

With `profile` present: `transition` must be absent; `width` = sum of runs and `elevation` = max drop are derived by
the server (client values ignored), so readers that only know `{width, elevation}` see the bounding frame. A frame
without `profile` is unchanged in every byte and every code path (legacy and LV-5e paths stay as they are; no
re-normalisation of stored rooms).

## 2. Engine

New `packages/scene-engine/src/frameProfile.ts` (pure):

- `frameProfileGeometry(floorPolygon, frame) -> { ok: true, rings: Vec2[][], steps: FrameStep[], open: Vec2[] } | { ok: false, code, reason }`.
  `rings[k]` is the room outline inset by the cumulative run after entry k (`rings[-1]` is the outline itself), each
  built with `offsetPolygonPerEdge` and accepted by the same `validInset` test as `ceilingFrameTransitionGeometry`
  (edge directions kept, valid polygon, area >= 0.05, inside the previous ring). Vertex i of every ring corresponds to
  vertex i of the outline. `open` is the last ring.
- `isExactFrame(frame)`: `frame.transition !== undefined || frame.profile !== undefined`. It replaces the three
  `ceilingFrame?.transition` gates (`ceilingAreas.ts:807`, `captureChecks.ts:165`, `structures.ts:362`).
- `frameMaxDrop(frame)`, `frameTotalRun(frame)`: for a profile the max drop / run sum, else `elevation` / `width`.
  Every reader of `frame.elevation` / `frame.width` listed below goes through them.

Rules in `validateCeilingAreas` (frame block), profile frames only:

- `CEILING_FRAME_PROFILE_INVALID` with `reason`: `EMPTY`, `TOO_MANY` (> 8), `RUN_RANGE` (a run that is neither 0 nor
  >= 0.02), `NO_WIDTH` (run sum 0), `DOUBLE_RISER` (two consecutive `run: 0`, or a first-entry riser to drop 0),
  `NO_DROP` (max drop < 0.02), `SLOPE_ANGLE` (a sloped entry outside 5–85°, the LV-5e range), `WITH_TRANSITION`,
  `NOT_DERIVED` is not an issue (the server derives).
- `CEILING_FRAME_ELEVATION_RANGE` and `CEILING_FRAME_HEADROOM` use the max drop (drop <= 1.00, headroom 1.80).
- `CEILING_FRAME_TOO_WIDE` when any ring fails.

Surface (`ceilingSurface.ts buildCeilingFaces`), profile frames: per wall and per entry with `run > 0` one quad between
ring k-1 and ring k with heights `h - drop(k-1)` at the outer edge and `h - drop(k)` at the inner edge (`kind` FLAT
when equal, else SLOPE; `source: 'FRAME'`; new optional `ring: k` on the face). No open centre is impossible here (the
last ring is validated). `ceilingElevationAt`, `minCeilingOverFootprint`, `ceilingFit`, `mountRules`, `areaSteps`,
`captureChecks`, `structures` then follow the faces.

Mesh (`extrude.ts`), profile frames: tops from the faces (as today for exact frames); a vertical riser on ring k for
every `run: 0` entry with k > 0 and for the closing riser on the last ring, each from the upper to the lower height and
facing the lower side's room air (winding checked by a test); the lip riser at the wall (inset
`CEILING_FRAME_LIP_INSET`) only when the profile starts with a `run: 0` entry, from `h` to `h - drop(0)`. A profile
starting with a slope has no lip: the test from LV-8c ("the frame has a lip around the perimeter") is re-stated per
profile as "no gap between the wall top and the first face" (the first face starts on the wall line at height `h`).

Other readers:

- `recessCeiling.ts`: plane keys `frame:k` for every FLAT ring band (y = `h - drop`), boundary segments = both edges of
  the band; a legacy frame keeps key `frame`. Spots stay refused on or near SLOPE faces.
- `ceilingHoles.ts` + `RoomShell.frameHoleGeo`: key `frame:k` builds ring k-1 with ring k as the hole, at its y; only
  that band's top is replaced.
- `defaultSpots.ts obstaclesOf`, `curtainRails.ts railLocalCeiling`: every ring's edges, not only `open`.
- `designZones.ts`: the frame stays one refused plane for CEILING_ZONE (`FRAME_SLOPE`), unchanged. `CEILING_PRESET`
  stays refused (Q4 open with CV2-23); the profile lives on the room.
- `homeDollhouse.ts`: still does not draw the frame.
- Memo keys that compare the frame by reference or JSON need no change.

## 3. API

- `CeilingFrameSchema` parse as today; with `profile` the server sets `width` and `elevation` from it before
  validation and storage. Swagger `CEILING_FRAME_SCHEMA` gains `profile` (array of `{run, drop}`, both required).
- `sameFrameGeometry` compares `profile` too (cm), so a profile edit turns `origin.source` to USER.
- Stale clients: a client that knows profiles sends `shapes >= 4`. A PATCH from a client below 4 that carries a frame
  object without a `profile` key while the stored frame has one: stored profile kept when `width` and `elevation` equal
  the stored (derived) values at cm precision; otherwise the client edited the simple fields, and the frame becomes
  the simple frame it sent (profile dropped). `profile: null` from a marked client clears the profile. `ceilingFrame:
  null` rules are unchanged.
- Capture accepts `profile` on the frame (LV-5a will send it); same validation.
- Forward-only: no flag on the server; a room without a profile is untouched.

## 4. Web (flag `VITE_FRAME_PROFILE`, default off; needs `VITE_AREA_LISTS`)

Frame row in `AreaListSection`: a **Kesit** select.

| Option (TR) | Fields (cm) | Default (estimates) | profile |
|---|---|---|---|
| Düz çerçeve | genişlik, düşüş | 30, 15 | none (legacy frame, as today, incl. the transition field) |
| Eğimli kenar + düz kenar (the salon) | eğim genişliği R, düz kenar L, düşüş D | 13, 64, 12 (Ulaş'ın mezurası 2026-11-16; the spec's old estimate was 40, 30, 20) | `[{R,D},{L,D}]` |
| Çift kademe | W1, D1, W2, D2 | 30, 25, 30, 12 | `[{0,D1},{W1,D1},{0,D2},{W2,D2}]` |
| Özel | list of steps (genişlik, düşüş), add/remove, up to 8 | from the current frame | as typed |

- `FrameRow` gains `profile` text rows and the option; `parseFrameRow` returns the profile; `toWire` sends
  `shapes: 4` with it and `profile: null` when going back to Düz çerçeve. A stored profile that matches no option
  opens as Özel. Errors: `editor.ceilingFrame.errors.CEILING_FRAME_PROFILE_INVALID.<reason>` (TR + EN).
- With the flag off a room that has a profile shows the row read-only with "Bu tavan kesiti bu sürümde düzenlenemiyor"
  and sends no frame key (the stored frame stays).
- Plan (`FloorPlanView`): every ring dashed; one label per FLAT band at its drop; SLOPE hatch already follows faces.
- 3D: no change beyond the meshes (face-driven).
- The old `DimensionsTab` frame mode (lists flag off) is not extended; with a stored profile it shows the same
  read-only line.
- Phone: no drawing today; nothing to do. `HomeRoomOpenings` and the structure checks follow the engine.

## 5. 8d-2 area presets (generators, flag `VITE_AREA_PRESETS`, needs `VITE_AREA_LISTS`)

Pure `packages/scene-engine/src/areaPresets.ts`: `generatePreset(kind, params, room) -> CeilingArea[] | issue`; the
areas carry `groupId` and `preset {kind, params}` (existing storage and detach rules).

- `PELMET` (perde kovanı): `{ wallIndex, depth (default 0.18 E), drop (default 0.20 E), from?, to? }` → one strip
  along that wall (full wall length by default) as a polygon area.
- `ISLAND` (ada): `{ anchor [x,z], width, depth, drop (default 0.15 E) }` → one rectangle area.

Web: "Hazır şekil ekle" in the ceiling list with these two; the group row shows the preset's fields and regenerating
replaces the members (one undo step). i18n `editor.areaPreset.PELMET` / `ISLAND`. Validation is the ordinary area
validation of the generated areas; a refused result adds nothing and shows the reason.

## 6. Tests

- Schema: profile bounds, strictness.
- Engine: table of §1 equals the legacy geometry for the three legacy-equivalent profiles (same faces within 1 mm:
  tray, chamfer, full) on a rectangle and an L room; salon and double tray faces, heights at sample points, risers
  count/heights/winding, no lip for a slope start, lip for a riser start; every reason code; ring failure in a narrow
  or concave room; headroom by max drop; `ceilingElevationAt` across all bands; recess plane keys and refusal on the
  slope; spot obstacle rings; rail crossing a step; hole on `frame:k`; legacy frames byte-identical output
  (existing tests untouched).
- API: derive width/elevation; origin flip on profile edit; stale-client keep/drop; `profile: null`; capture.
- Web: option ↔ profile round trip, Özel, flag-off read-only, plan labels.
- Presets: both generators, wall bounds, regenerate, detach on manual edit.

## 7. Compatibility

- Old web tabs and the phone read `{width, elevation}` and treat the frame as a flat band at the max drop: heights are
  conservative (never higher than real) and nothing is written back unless the user edits the frame there (§3).
- M9 / AI layout read ceiling heights through the engine; they must run the same engine version (monorepo).
- CV2-23 `ceilingSystem`: no overlap; a room with both a profile and a ceiling system is not restricted here (Q4).

## 8. Retest (added to LV-8-retest-list)

Salon option with the tape values; spots on the flat ledge; a pendant under the slope hangs at the right height; a
curtain rail across the bands; double tray; switching back to Düz çerçeve; an old tab not destroying the profile.

## 9. Not in this spec

Cove lip (riser setback, C3; the LED strip is a Katalog product), cloud (C8, a slab with air above), slot (C9): each
needs geometry the area model does not have (overhang, floating slab, thin gap) and is specced as 8d-3 after the PR.
Finish zones on frame bands. Frame handles in plan/3D editing (8b follow-up). The phone drawing of the frame.

## 10. Rev 2 — architect review (2026-11-15); overrides the sections above where it differs

Build split and order: **8d-1a** engine + schema, **8d-1b** API (+ api-client), **8d-1c** web; then 8d-2.

**Profile rules (B1).**
1. Schema is permissive (LV-8a precedent): `profile` is an array of `{run, drop}` loose objects with finite numbers
   >= 0, no Zod cap; 1–8 entries, and everything below, is enforced by the validator.
2. Extra reasons of `CEILING_FRAME_PROFILE_INVALID`: `ZERO_RISER` (a `run: 0` entry whose drop differs from the previous
   drop by less than 0.02; the previous drop of the first entry is 0), `TRAILING_RISER` (the last entry has `run: 0`:
   the closing riser is implicit), `FLAT_AT_CEILING` (an entry with `run > 0` whose start and end drops are both 0:
   it would lie in the uncut main ceiling plane). `DOUBLE_RISER` stays for two consecutive `run: 0` entries.
3. `SLOPE_ANGLE` is on the delta between consecutive drops over the entry's run (first entry from 0): 5°–85° for every
   sloped entry, rising or falling. The legacy FULL (2° minimum) is NOT re-expressed as a profile; the §1 table rows
   for today's frames are illustrations of the semantics, and legacy frames keep their own paths and ranges.
4. A `run: 0` entry reuses the previous ring (no new offset). `validInset` is given the previous ring for the nesting
   test.
5. Riser winding: a riser faces the side with the smaller drop when seen as the boundary of the lower-ceiling solid,
   i.e. the visible face looks toward the region whose ceiling is higher (as the legacy inner riser looks at the open
   centre). For a drop that increases inward (double tray stepping down toward the centre) it therefore faces the
   wall side. Tested per sign.
6. Ring failures map to reasons on `CEILING_FRAME_TOO_WIDE`: `MITRE_TOO_LONG`, `DEGENERATE`, `PARALLEL`, `NESTING`,
   each with TR + EN text (a profile is stricter than a legacy tray at corners sharper than about 60° and at short
   legs of an L room).

**One source for the frame's rings and gates (B2).**
7. `frameOpenOf(floorPolygon, frame)`: the exact last ring for a profile frame, else today's result
   (`exact.open` for transition frames where the call site already uses it, else `ceilingFrameOpenPolygon`). Every
   reader of the open polygon uses it: recessCeiling.ts:120, ceilingHoles.ts:184, defaultSpots.ts:189,
   curtainRails.ts:105, captureChecks.ts:161, designZones.ts:779, ceilingOpenings.ts:62, FloorPlanView.tsx:269.
   Behaviour for frames without a profile must not change at any of them (pinned by the existing tests).
8. `usesCeilingFaces(room)`: the single helper for the three gates, keeping all clauses
   (`areas.some(transition) || frame.transition || frame.profile || ceilingMembers.length`), at ceilingAreas.ts:807,
   captureChecks.ts:165, structures.ts:362. The two other `frame.transition` branches (ceilingSurface.ts:220,
   extrude.ts:960) are listed with them and gain the profile branch.
9. Fallback: when `frameProfileGeometry` fails on a stored room (outline edited later), surface and mesh fall back to
   the legacy flat band at the max drop over the total run (including the `wholeRoom` face when there is no open
   centre), and validation reports the issue. Never a throw, never an empty ceiling.

**API (B3).**
10. Order in `update`: `keepStoredFrameTransition` → profile guard → derive `width`/`elevation` from the profile (before
    the Zod parse and before `keepFrameOrigin`) → `keepFrameOrigin` → `buildDocument`. Create and capture derive before
    the parse too. A profile with run sum 0 or max drop 0 gets the typed reason (`NO_WIDTH` / `NO_DROP`), not a generic
    schema 400.
11. Profile guard, for every client: `profile` key absent → the stored profile is kept, unless the client is below
    `shapes: 4` and changed `width` or `elevation` (cm) or sent a non-null `transition` → the profile is dropped and
    the frame is what was sent. `profile: null` clears it (any client). `transition: null` does not count as sending
    a transition. A marked client (`shapes >= 4`) that omits the key keeps the profile even when it sends other
    width/elevation values (they are derived anyway). `ceilingFrame` absent or null: unchanged rules.
12. Swagger: `profile` in `CEILING_FRAME_SCHEMA` (nullable) and `CEILING_FRAME_WITH_ORIGIN_SCHEMA` (capture, not
    nullable), via the existing `allOf` pattern; `shapes` doc mentions 4. Web wire type `WireTransition<CeilingFrame>`
    gains `profile?: FrameStep[] | null`.
13. Deploy order (recorded in the PR): API + engine first, web flag last; no API rollback once profiles are stored (an
    old API re-saving a room would strip the profile and leave the flat band).

**Web holes (B4).**
14. `CeilingFace` gains optional `ring`; `ceilingFrameTops` mesh entries carry `ring` (undefined for legacy frames).
    A recess hole on plane `frame:k` replaces only the top of band k; the other bands and all risers keep drawing; the
    main ceiling plane stays uncut. The legacy key `frame` keeps today's behaviour (a pre-existing flaw with a spot on
    a chamfer/FULL frame is pinned by a test and noted, not fixed here).

**8d-2.**
15. `PELMET` uses `wallId` (`room.walls[].id`), falling back to refusing the preset when the room has no wall ids.
16. No "detach on manual edit" claim: a geometry edit keeps `groupId`/`preset` as today (`areaEdit.ts:430`); the group
    row's regenerate overwrites its members. Only the existing rect-to-free conversion detaches.

**More readers:** `sharing.views.ts:38` (passes `profile` through), `PlacedItemMesh.tsx:601` memo deps.

**More tests:** B1 degenerate cases; riser normals per sign; fuzz of the lenient open polygon against the exact last
ring on random polygons (documents where they differ); fallback on a stored room; API: old-tab PATCH of the height
keeps the profile, stale tab sending `transition`, `transition: null`, marked client with the key absent, dummy width
does not flip the origin, all-zero profile typed error, Swagger `allOf`; legacy frames give identical faces and
meshes (snapshot before/after); per-band hole replacement; a chamfer frame with a spot.

**Coordination:** CV2-23 touches the same gates and `CeilingFace`: the gate helper lands with 8d-1a and they rebase.
M9 is told when this ships (curtain rail and opening readers change).
