# LV-5b — Bulkheads, soffits and beams from the scan (spec)

Status: rev 1, 2026-11-13. Uses the ceiling core of `LV-5a-tray-ceiling.md` §3–§4. Needs a shared-schema change
(many ceiling areas; limits decided by the owner 2026-11-13) agreed with the editor readers and Katalog v2 (CV2-23 ceiling types). Thresholds marked †
come from LV-1 and the offline step. Specs only until the owner says otherwise. After LV-5a.

## 1. Goal

A lower piece of ceiling that is not a whole-room border is proposed after the scan as what it is: a bulkhead or
soffit along a wall (kiriş kutusu, tesisat kutusu, mutfak üstü alçak tavan), or a beam crossing the room. Each with
its drop and outline, added by one tap.

## 2. Current state (verified on main 59a93340)

- `ceilingAreas`: at most **one** (`TOO_MANY_CEILING_AREAS`); a rectangle, a free polygon or a split; an optional
  `transition`. `validateCeilingAreas` checks inside the room, range, headroom ≥ 1.8 m and the floor/ceiling
  headroom conflict with raised areas.
- Capture today: `deriveRoomStructure` (`structures.ts`) makes one bulkhead area from a RoomPlan box that reaches
  the ceiling; the person can opt out. Field test 1: a bulkhead came as a `storage` object.
- Beams have no kind of their own. LV-00 §4: a beam is a narrow dropped area, not a new structure kind.
- Readers of `ceilingAreas`: `ceilingSurface.ts` (faces), `ceilingFit.ts`, `ceilingCheck.ts`, `ceilingHoles.ts`,
  `recessCeiling.ts`, `extrude.ts`, lighting and curtain-rail code of Katalog v2, AI layout, web `DimensionsTab`,
  `FloorPlanView`, the 3D shell.

## 3. Schema and limits (decision 3b for ceilings: owner, 2026-11-13)

The owner asked for limits high enough that a custom ceiling design is never stopped by them (see
`LV-4-multi-polygon-floors.md` §3). They are safety caps.

| Limit | Value |
|---|---|
| Ceiling areas per room | **64** (a coffered ceiling of 6 × 8 panels, beams and a border fit) |
| Shapes | rectangle, free polygon (≤ 64 vertices), split: as today; holes as on raised areas (≤ 8 per area) |
| Vertices per room, all ceiling outlines and holes | **2048** |
| Overlap | allowed to **touch and to overlap**: the lowest surface wins at each point (a beam crossing a soffit, a panel inside a border) |
| With a frame | areas may lie over the band; the lowest surface wins |
| Minimum area | 0.02 m² for a drawn area (a 10 × 20 cm beam stub); 0.25 m²† and beam width ≥ 10 cm, length ≥ 1.0 m† for a **scan candidate** only |

- `ceilingAreas` max length 1 → 64. No new geometry field for beams: a beam is an area whose outline is long and
  narrow.
- Overlap is allowed for ceilings (unlike floors) because "lowest wins" is well defined overhead and designs such
  as crossing beams need it. The implementer first proves that rule in `ceilingSurface.ts` for area over area and
  area over frame, with slopes; if a sloped area overlapping another cannot be built soundly, overlap involving a
  `transition` is refused with a named code and the rest stays allowed.
- Optional `role?: 'BULKHEAD' | 'BEAM' | 'SOFFIT' | 'PANEL'` on a ceiling area, display only (list names, AI hints);
  geometry never depends on it.

## 4. Classification (normalizer, from `architecture.ceiling.patches`)

Applied to flat patches below `mainHeight` that are not part of a confirmed frame; slope patches are LV-5d's.

1. **Minimum drop** 5 cm†; area ≥ 0.25 m²†; coverage ≥ 0.5†.
2. **Beam**: the patch's oriented bounding box has width 10–60 cm, length ≥ 1.0 m, aspect ≥ 3†, and both short ends
   within 15 cm of a wall or of another lower patch. → rectangle when axis-aligned to the room (within 5°), else a
   four-vertex polygon. Role BEAM.
3. **Bulkhead / soffit**: `wallContact ≥ 0.3`. Shape by the same order as floors (LV-3 §3): wall-attached
   rectangle (fill ≥ 0.85†), split when one straight edge runs wall to wall (LV-5d decides the transition), else a
   free polygon simplified to ≤ 16 vertices. Role BULKHEAD when under 1.2 m deep from its wall, else SOFFIT.
4. **Island** (no wall contact, not a beam): a dropped panel. Offered as a polygon or rectangle with LOW confidence.
5. **RoomPlan box at the same place** (`objectAbove`, or a box whose footprint overlaps the patch by ≥ 0.5 and
   whose top reaches within 10 cm of the ceiling): the card says both ("Burada tavan 35 cm alçak. Tarama bunu dolap
   olarak işaretledi."), and Doğru adds the area **and** hides that object; Kaldır keeps the object. This replaces
   today's `deriveRoomStructure` proposal when the block is usable; without a usable block today's path stays.
6. **Never a ceiling**: patches under 1.8 m above the floor (wall cabinets), patches wholly within 15 cm of a wall
   (door heads, cornices), patches under 0.25 m² (lamps, air conditioners), the top of an open door.
7. Up to six **candidates** per room (a proposal limit, not a drawing limit), largest drop × area first; each must pass `validateCeilingAreas` together with the ones
   already confirmed.

## 5. What the person sees

- One card per candidate, same three actions: "Tavanda 35 cm alçak bir bölüm bulduk (2,4 × 0,6 m, pencere
  duvarında)" / "Tavanda bir kiriş bulduk (25 cm alçak, 30 cm geniş)".
- Düzelt: drop (1 cm); for rectangles the size and wall as today; a polygon's outline is read-only.
- More than three candidates collapse into a list ("Tavanda 4 alçak bölüm bulundu") with a tap each.
- The ceiling coverage line of LV-5a §7 applies.

## 6. Engine, API, editors

- `validateCeilingAreas`: up to 64 areas, the vertex cap, the existing per-area checks; overlap per §3. `ceilingFaces` already
  builds faces per area; the "lowest wins" rule is tested for area over area and area over frame.
- Readers of §2 are walked file by file: recessed spots, ceiling lights and curtain rails must find the right face
  under several areas. Katalog v2 reviews the lighting, rail and `ceilingSurface.ts` hunks (CV2-23 touches the same
  file: agree the order of merges first).
- API: limits in the DTO text, frame shift for N areas, stale-client guards (an older web client that sends one
  area must not delete the others: the pattern of LV-4 §6), LV-3s origin per area.
- Web **Ölçüler → Tavan**: a scrolling list of areas (up to 64; a row highlights its area in the plan) with name by role and drop, add (rectangle, polygon as
  today, çapraz basamak), delete. Rooms with zero or one area look and save as today.

## 7. Gates

| Gate | Threshold |
|---|---|
| G5b-detect | on a corpus of ≥ 4 real bulkheads or beams in ≥ 2 homes: each offered, drop within 3 cm, outline edges within 10 cm |
| G5b-false | the same homes' other rooms: no MEDIUM or HIGH candidate on curtain boxes, cornices, air conditioners, wall cabinets, lamps, door heads |
| G5b-regress | rooms with one area: geometry buffers identical to today's |

The owner's home has no bulkhead in the salon; the corpus needs other rooms (the kitchen ceiling is 2.47 m against
the salon's 2.75 m: that is two rooms, or one room with a soffit when scanned together, and is a good first case).

## 8. Tests

- **Normalizer (Jest)** on synthetic blocks: beam (axis-aligned, diagonal), bulkhead on one wall, L-shaped soffit,
  island, a `storage` box over a bulkhead (both outcomes), cabinets, cornice, lamp, two beams and a bulkhead
  together, validation failures.
- **Engine**: N-area validation, lowest-wins faces, recess and lamp placement under two areas, regression buffers.
- **API and web**: limits, guards, list editing, plan and 3D snapshots.
- No real scan in the repo.

## 9. Out of scope

A pattern tool for coffered ceilings (the limits allow drawing one area by area), vaults and domes, beams with a profile (I-beams, haunches), exposed ducts and
pipes, anything under 1.8 m.
