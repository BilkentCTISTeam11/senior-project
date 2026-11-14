# LV-5b — Bulkheads, soffits and beams from the scan (spec)

Status: rev 2, 2026-11-13 (building-architect review applied, §10). Uses the ceiling core of `LV-5a-tray-ceiling.md` §3–§4. Needs a shared-schema change
(many ceiling areas; limits decided by the owner 2026-11-13) agreed with the editor readers and Katalog v2 (CV2-23 ceiling types). Thresholds marked †
come from LV-1 and the offline step. Specs only until the owner says otherwise.

Two parts, built separately:
- **LV-5b-s** (schema, engine, API, editors: many ceiling areas, the list editor with the frame as a row beside
  it). Independent of scans. It must ship **before** any capture proposes more than one ceiling area or a frame
  together with an area, because today's editors would delete the extra on the first save (§6).
- **LV-5b-d** (detection and cards), after LV-5a and LV-5d.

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

1. **Minimum drop** 5 cm†; coverage ≥ 0.5†; area ≥ 0.25 m²† **except** long narrow patches, which only need
   length × width ≥ 0.15 m²† (a 20 × 100 cm beam is 0.20 m² and must reach rule 2).
2. **Beam** (kiriş): the patch's oriented bounding box has width **20–60 cm**, length ≥ 1.0 m, aspect ≥ 3†, drop
   ≥ 10 cm†, and both short ends within 15 cm of a wall, a column (a room structure) or another lower patch.
   → rectangle when axis-aligned to the room (within 5°), else a four-vertex polygon. Role BEAM. Typical
   betonarme beams are 25–40 cm wide (20–25 cm when hidden in a wall line).
   - Narrower than 20 cm with the same shape: a service box (tesisat kutusu). Role DUCT.
   - 60–120 cm wide and 20–30 cm deep: possibly a flat beam (yassı kiriş). Offered as SOFFIT with LOW confidence.
3. **Bulkhead / soffit**: `wallContact ≥ 0.3`. Shape: wall-attached rectangle (fill ≥ 0.85†), else a free polygon
   simplified to ≤ 16 vertices. Role BULKHEAD when under 1.2 m deep from its wall, else SOFFIT. A lower patch
   bounded by one straight edge from wall to wall is **LV-5d's** (a `split`); this spec never emits a `split`.
   - **Perde kutusu**: on a wall with a window, 12–35 cm deep, drop 8–25 cm, at least 1.2 m long. It is real
     as-built geometry: offered as BULKHEAD with the line "Perde kutusu olabilir".
4. **Island** (no wall contact, not a beam): a dropped panel. Offered as a polygon or rectangle with LOW confidence.
5. **RoomPlan box at the same place** (`objectAbove`, or a box whose footprint overlaps the patch by ≥ 0.5 and
   whose top reaches within 10 cm of the ceiling): the card says both ("Burada tavan 35 cm alçak. Tarama bunu dolap
   olarak işaretledi."), and Doğru adds the area **and** hides that object; Kaldır keeps the object. This replaces
   today's `deriveRoomStructure` proposal when the block is usable; without a usable block today's path stays.
6. **Never a ceiling**: patches under 1.8 m above the floor (wall cabinets); patches wholly within 12 cm† of a wall
   (door heads, kartonpiyer); lamps; a wall-attached patch under 1.2 m long and at most 0.35 m deep (a split air
   conditioner: 0.8–1.1 m wide, 0.3 m deep, underside at 1.9–2.3 m, about 0.3 m², so the area rule alone would let
   it through); the top of an open door.
7. Up to eight **candidates** per room (a proposal limit, not a drawing limit), largest drop × area first; each must pass `validateCeilingAreas` together with the ones
   already confirmed.

## 5. What the person sees

- One card per candidate: "Tavanda 35 cm alçak bir bölüm bulduk (2,4 × 0,6 m, pencere duvarında)" / "Tavanda kiriş
  olabilecek bir çıkıntı bulduk (25 cm alçak, 30 cm geniş)". Actions **Doğru / Düzelt / Çizime ekleme** (the third
  only leaves it out of the drawing; the wording must not suggest removing anything from the building).
- A scan cannot tell a structural beam from a boxed duct. A BEAM candidate always carries the note "Taşıyıcı
  olabilir. Değiştirmeden önce bir inşaat mühendisine danışın."; the app never states that something is or is not
  structural.
- Düzelt: drop (1 cm); for rectangles the size and wall as today; a polygon's outline is read-only.
- More than three candidates collapse into a list ("Tavanda 4 alçak bölüm bulundu") with a tap each.
- The ceiling coverage line of LV-5a §7 applies.

## 6. Engine, API, editors

- **Beams and CV2-23.** Katalog v2's CV2-23 plans `ceilingMembers` (`kind: BEAM | DUCT`, a `drop` from the main
  plane, an outline; a type-level stub is already in `ceilingSurface.ts`, the schema arrives in its step C6a).
  Two representations of one beam must not exist. Rule: scanned BEAM and DUCT candidates are written as
  **`ceilingMembers`** once C6a is on main; LV-5b-d's beam rule is not built before that. Bulkheads, soffits,
  panels and perde kutusu stay `ceilingAreas`. The owner's decision on limits (§3) is passed to Katalog v2 for the
  members' cap as well (CV2-23 plans 40 members against 64 areas here: agree one number). Slope overlap rule: see
  `LV-8-surface-design-plan.md` §3 (a slope may overlap another area only where lowest-wins is defined).
- `validateCeilingAreas`: up to 64 areas, the vertex cap, the existing per-area checks; overlap per §3.
- **Headroom** (1.8 m) is an app rule, not a building rule: for a scanned candidate that fails it the card says
  "1,80 m'den alçak, çizime eklenemiyor" and the measurement stays in the raw scan. `ceilingFaces` already
  builds faces per area; the "lowest wins" rule is tested for area over area and area over frame.
- Readers beyond §2, found in review: `captureChecks.ts`, `openingBindings.ts`, `mountRules.ts`,
  `wallReproject.ts`, `runs/parts.ts`, `lowestCeilingOverItem.ts`, `ceilingHoleSelectors.ts`, web `RoomShell.tsx`,
  and on the phone `HomeRoomOpenings.tsx` (reads `ceilingAreas[0]` and clears the whole list on "Bu bir dolap"),
  `capture-review`, `scan-summary`. `defaultSpots.ts` and `curtainRails.ts` use an area's rectangle corners and
  ignore LV-5c polygons today: reported to Katalog v2 as existing bugs.
- Readers of §2 are walked file by file: recessed spots, ceiling lights and curtain rails must find the right face
  under several areas. Katalog v2 reviews the lighting, rail and `ceilingSurface.ts` hunks (CV2-23 touches the same
  file: agree the order of merges first).
- API: limits in the DTO text, frame shift for N areas, stale-client guards (an older web client that sends one
  area must not delete the others: the pattern of LV-4 §6), LV-3s origin per area.
- The web editor holds **a frame or one area, never both** (`DimensionsTab.tsx`; saves write `ceilingAreas:
  dropped ? [dropped] : []`). LV-5b-s replaces that draft with a list in which the frame is one row and each area
  another, and fixes the phone readers above. Until it ships, captures send at most one of them (LV-5a §6).
- Web **Ölçüler → Tavan**: a scrolling list of areas (up to 64; a row highlights its area in the plan) with name by role and drop, add (rectangle, polygon as
  today, çapraz basamak), delete. Rooms with zero or one area look and save as today.

## 7. Gates

| Gate | Threshold |
|---|---|
| G5b-detect | on a corpus of ≥ 4 real bulkheads or beams in ≥ 2 homes: each offered, drop within 3 cm, outline edges within 10 cm |
| G5b-false | the same homes' other rooms: no MEDIUM or HIGH candidate on kartonpiyer, air conditioners, wall cabinets, lamps, door heads. A perde kutusu offered as such is correct, not a false positive |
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

## 10. Review record (rev 1 → rev 2, building architect)

1. Editors hold a frame or one area and the phone reads `ceilingAreas[0]` → LV-5b-s (list editor, frame as a row)
   ships before any capture sends more (§6, status).
2. Beams collide with CV2-23 `ceilingMembers` → scanned beams and ducts become members after C6a; no second
   representation (§6).
3. Numbers: beams exempt from the 0.25 m² minimum; BEAM 20–60 cm, DUCT under 20 cm, flat beams 60–120 cm as LOW
   soffit; beam ends at columns; perde kutusu offered as such; air conditioner rule; eight candidates; structural
   note and "Çizime ekleme" (§4, §5).
4. Who emits `split`: LV-5d only (§4.3).
5. Missing readers and two existing rectangle-corner bugs (§6).
6. Headroom labelled an app rule (§6). Limits were raised by the owner after the review started (§3).
