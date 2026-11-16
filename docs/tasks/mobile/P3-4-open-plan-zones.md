# P3-4 — Open plan, zones, partitions, "separate room?"

Status: spec, **rev 2 (2026-11-15)**: architect-reviewed against the code; §11 holds the build decisions and wins over the
rev 1 text wherever they differ. Owner answers in §10's last block. Parent: [P3-00-vision.md](P3-00-vision.md) §1 "Room boundaries" and
§3.5 "Boundaries are inferred, then confirmed". Depends on P3-0, P3-2, P3-3d. Thresholds below are provisional: they are
first guesses to calibrate on the owner's scans (§3.4).

## 0. Owner rules this spec implements (vision §1, §3.5)
Doors define where a room ends. Interior walls inside a room do not split it. A wide opening without a door suggests one
space with two zones. A short or partial wall is a structure (M8-10), not a boundary. RoomPlan section labels name zones.
When the rules disagree the app asks "Is this a separate room?" and an architect can override.

## 1. What the system does today (verified in code and docs)
| Fact | Where |
|---|---|
| RoomPlan gives per room `sections: {label, center, story}` only: label in livingRoom/bedroom/bathroom/kitchen/diningRoom/unidentified, a centre point, no polygon | `RoomCaptureSerializer.swift` (`sectionLabel`), `apps/mobile/src/capture/types.ts` `CaptureSectionLabel` |
| Sections are **phone-only**. They feed (a) the chip pre-selection (`homeCaptureChip(forSectionLabels:)` in `HomeCaptureHost.swift`, first label wins), (b) the `OPEN_PLAN` scan hint, (c) the classifier's `ClassifyContext.sections` (`captureClassify.ts`). They are not in the home-capture DTO, not in `RoomDocument`, not in `rawScans.ts`/`summaryStorage.ts` (only the hint's labels are kept) | grep of `apps/api/src` finds no `sections` |
| `OPEN_PLAN` hint fires when ≥ 2 distinct labels on the story or area ≥ 40 m² (`hintThresholds.openPlanMinSections`, `openPlanMinArea`). Its text tells the user to **scan zone by zone** | `scanHints.ts`; `tr.json` `OPEN_PLAN` / `OPEN_PLAN_AREA` (~line 2348) |
| A wide passage between two areas arrives as an `OPENING`-type opening on an interior wall. P3-2g-g R6 recognises an open-plan line (OPENING cover ≥ 0.85, longest solid piece < 0.45, no DOOR/WINDOW) and **drops it**: the review says "Açık plan sınırı duvar sayılmadı" (`droppedOpenPlan`). Result: one room, the boundary leaves no trace | `interiorWalls.ts` `OPEN_PLAN_COVER`/`OPEN_PLAN_SOLID`; `P3-2g-g` R6 |
| Partial walls: only walls with height ≥ ceiling − 0.15 m become `RoomStructure` WALL (M8-10 §"Full height"); hanging walls via `drop` (P3-2g-i). A lower partition fails the `'height'` reason (`StructureReason` in `apps/mobile/src/capture/structures.ts`) and is **not kept as a wall**. `RoomStructureSchema` cannot express a half-height wall (floor to ceiling, or hanging) | `packages/scene-schema/src/index.ts` `RoomStructureSchema`; M8-10 |
| Review hints for wide openings: `wideOpeningReviewMinWidth: 1.5` (opening review "WIDE" reason) | `hintThresholds.ts`, `openingReview.ts` |
| Model: `SpaceKind` ROOM/CORRIDOR/STAIR_HALL/OUTDOOR/OTHER; `ConnectionKind` DOOR/OPENING/STAIR/RAMP/LIFT; `HomeSpace.roomType` is a single value. **No zone concept anywhere** | `scene-schema/src/home.ts:20-24`; `schema.prisma` `HomeSpace` (1538) |
| Scanning zone by zone yields **nested or overlapping rooms**: room B's polygon covers room A, the partition is drawn twice (P3-2g §6.5, R8), `PlanRoom.overlaps` flags > 30 % overlap (`homePlan.ts` `OVERLAP_SHARE`), `placementAlign.ts` skips "nested scans", P3-3d §0 left the nested Stairs-in-Corridor hall open for "a later rooms overlap tool" | docs above |
| Quota: a home is one unit; `HOME_LIMITS.rooms = 30` per home (`homes.rules.ts:7`, P3-quota) | |
| Area: `PlanRoom.area = polygonArea(room polygon)`; no area table exists, **P3-8 / P3-8c are not written** (vision §6 lists "area tables" only as a candidate) | `homePlan.ts` |

So today an open kitchen is one room with the labels thrown away, or (if the user obeys the hint) two overlapping rooms.

## 2. Problem: four layouts
1. **Open kitchen into living.** One scan, ~30 m², sections kitchen + livingRoom, one 3 m opening-line or no wall at all.
   Wanted: one space "Salon", zones "Mutfak" and "Salon" (kitchen types for catalogue and finishes).
2. **L-shaped living with a dining corner.** One polygon with a reflex vertex, sections livingRoom + diningRoom. No
   wall, no opening: only the shape. Wanted: zones split at the extension of the reflex edge.
3. **Corridor widening into a hall.** `CORRIDOR` space whose polygon widens (≥ 2× width). Wanted: stays one corridor
   space, a "Hol" zone; no question to the user unless the hall is large.
4. **Room with a half-height partition** (kitchen peninsula wall, 1.1 m). Not a structure (§1). Wanted: it does not split
   the room; the user can still mark both sides as zones. The low wall itself stays unmodelled (§7).
5. (inherited from `P3-2` line 19) **Merged corridor + stairs.** Out of scope here, deferred to P3-6l (stair from scan,
   `stairFromScan.ts` already separates scanned stair boxes from the hall polygon); P3-4 only reuses its nested-scan flag.

## 3. Model: recommendation and options
### 3.1 Options
- **A. Zone** = labelled sub-polygon inside one space. One `Room`, one `HomeSpace`, one scene, one `Design`.
- **B. Two spaces** joined by a `HomeConnection` of kind OPENING (full-width `OPENING` opening on each cut edge).

### 3.2 Recommendation: A by default, B only as an explicit, gated promotion (P3-4d)
Reasons: (1) it is the owner's rule ("one space with two zones", §3.5); (2) R6 already produces one room, so A needs no
new capture behaviour; (3) B means splitting a `RoomDocument` (floor polygon, wall-indexed openings, structures, captured
objects, raised/ceiling areas, wall ids) and, because `Design.roomId` ties a design to one room, its scene and items;
(4) A is reversible (delete the zone), B is not without a merge tool; (5) A avoids the nested-room overlap problem
altogether. **Gives up:** per-zone ceiling height or floor elevation (raised/ceiling areas still do that), per-zone
walls/portals (portal culling stays per space, acceptable), room-level counts per function (a kitchen zone is not a room).

### 3.3 Schema (additive, no version bump, no Prisma migration)
In `RoomDocumentSchema` (like `structures`, task 40: optional, absent = none):
```
zones?: { id: string; name: string (1..40); roomType: RoomType-literal | null;
          polygon: Vec2[] (3..64, room frame, CCW, simple); split?: AreaSplit;   // same derivation as raisedAreas
          source: 'SECTION' | 'GEOMETRY' | 'USER'; confirmed: boolean }[]   // max 8
```
Rules (`validateZones`): inside `floorPolygon`, pairwise non-overlapping (overlap area ≤ 1 cm²), each ≥ 2 m² and ≥ 1.2 m
wide, zones need not tile the floor: the uncovered remainder belongs to the space itself (name = room name, type =
`HomeSpace.roomType`). With `split`, the server derives `polygon` as for `raisedAreas` (`raisedAreas.ts`
`deriveSplitRegion`); client polygons are not trusted. `roomType` strings mirror the Prisma `RoomType` enum (the
`RoomType` list lives in `schema.prisma:434`; scene-schema gets a matching zod enum or a string checked in the API).
**Survive-a-save check** (done): `rooms.service.ts` `update` keeps stored arrays when the DTO omits them (see the
`structuresInput` ternary ~365-370: `dto.structures !== undefined ? … : current.structures`), so an old client that does
not send `zones` does not erase them. Zones must follow the same pattern, **plus** the origin re-anchor: a `floorPolygon`
edit shifts the room frame, so zones go through the `shiftIntoNewFrame` path used for `raisedAreas`, and a polygon edit
that leaves a zone outside the floor drops that zone with a review warning (not a 422). The DTO (class-validator) and
`buildDocument` need the new field, otherwise zod strips it. Prisma/DB: none (`Room.document` is JSON).

### 3.4 Where each part of the system changes
| Part | Change |
|---|---|
| `HomeSpace`/`RoomDocument` | only `RoomDocument.zones`; `HomeSpace.roomType` stays the main function |
| Areas | engine `zoneAreas(room)`: per zone and remainder, summing to the room's polygon area; the future P3-8c table lists zones as sub-rows and counts each m² once in the total. Gross/net convention is P3-8c's decision |
| Quota | none; zones do not count rooms (`HOME_LIMITS.rooms`, P3-quota). Only P3-4d adds one room to the 30 cap, not a quota unit |
| Editor | one scene; zone is derived from item position (`zoneAt`), never stored on items. Catalogue room-type filter may offer the space's and its zones' types (check in 4c) |
| Placement (P3-3d) | zones are in the room frame, so they move with the space; nothing in `PUT /homes/:id/layout` changes |
| Connections | unchanged; a zone has no openings |

## 4. Inference rules (pure, `ZONE_THRESHOLDS`, all provisional)
Principle: **geometry draws the cut, labels only name the sides.** Section data is a label and a centre, so a nearest-centre
partition of a non-convex floor gives arbitrary boundaries. Candidate cuts, in priority order:
1. **Open-plan line:** an R6 span (OPENING cover ≥ 0.85, longest solid < 0.45, width ≥ 1.5 m = `wideOpeningReviewMinWidth`).
   Needs the `OPENING` the phone drops today: P3-4b keeps the R6 result on the review draft instead of discarding it.
2. **Partition WALL structure** (not hanging): attached at one end, length ≥ 0.35 × the room width across it
   (calibrate), both sides ≥ 4 m². Shorter ones stay plain structures, no question.
3. **Reflex-vertex extension** (L shape): extend a reflex edge to the opposite boundary; both parts ≥ 4 m² and ≥ 1.8 m
   wide (`reflexCuts`).
4. **Corridor widening:** CORRIDOR space, local width ratio ≥ 2 over ≥ 1.5 m length; cut at the width jump.
Never signals: hanging walls (`drop`, bulkheads), walls < 0.35 m, a cut leaving a part < 4 m².

**Signals** (each counts once): S1 cut from 1–4; S2 ≥ 2 distinct section labels with centres ≥ 2.0 m apart on opposite
sides of the cut; S3 area ≥ 40 m² (existing `openPlanMinArea`); S4 a DOOR on one side of the cut and none between.
**Outcome:** no cut → nothing. Cut + S2 → **ZONES proposal** (pre-checked). Cut + ≥ 2 more signals and both sides ≥ 8 m²
and one side has its own door/exterior window → **ASK_SEPARATE** (card offers "Ayrı oda"). Labels without a cut → a
hint only ("Bölge çizmek ister misin?"), never a zone. The app **never** creates zones or splits silently: the user
confirms (`confirmed: true`, `source` kept); a later re-inference never overwrites a confirmed or user-drawn zone; the
architect path on web can add, move, rename, delete a zone and **promote/demote** at any time.
**Calibration:** thresholds are tuned on `open-plan-2026-10-09.json`, the ground-floor fixture (P3-2g §4.9: 144B19 1.10 m,
BB45D3 3.22 m, a 2.57 m OPENING), and new owner scans; they enter the golden corpus (vision §3.7). Where sections are
unavailable (web, after capture) only rules 1–4 run, so zones from the web carry no auto-name.

## 5. UX
**Phone review** (`home-review.tsx`, single room `capture-review.tsx`): card `ZoneProposalCard` beside `LevelChangeCard`.
- ZONES: "Burası açık planlı: Mutfak ve Salon." Buttons "Bölgeleri ekle" / "Tek alan kalsın". Names from labels, editable.
- ASK_SEPARATE: "Burası ayrı bir oda mı?" with the cut drawn on a mini plan: "Ayrı oda" / "Aynı oda, iki bölge" / "Karar sonra".
  "Karar sonra" stores nothing and keeps the card in the review list; Save is never blocked by it.
- The scan hint changes: `OPEN_PLAN` no longer says "bölge bölge tara". New text: "Açık planlı görünüyor. Tek seferde
  tarayıp bölgeleri sonra ayırabilirsin." (old text caused nested rooms, §1). Scan-zone-by-zone stays valid for very large
  spaces (`OPEN_PLAN_AREA`, ≥ 40 m²), now phrased as a size tip, plus the nested-scan notice (below).
- Nested scans (room B covers room A > 30 %): the home review lists "Bu oda şunun içinde: X. Bölge yap mı?" which
  converts the smaller room into a zone of the larger one (P3-4d): resolves R8 and the P3-3d nested hall.
**Plan** (`HomeFloorPlan.tsx`, `HomePlanSvg.tsx`): zones drawn as a 12 % tint of the function colour, dashed boundary
inside the room, label at `labelPoint`, area as "12,4 m²". Tap a zone → bottom sheet: rename, type, delete, "Ayrı oda
yap". Web editor: a "Bölge" tool in the room's 2D mode: draw a line (reuses the LV-4m split gesture) or a polygon.

## 6. Engine, API, schema
New `packages/scene-engine/src/zones.ts` (pure; reuses `wallsOf`, `pointInPolygon`, `polygonArea`, `ensureCounterClockwise`
from `polygon.ts`, `polygonIntersectionArea` from `stairOverlap.ts`, `deriveSplitRegion` from `raisedAreas.ts`,
`interiorWallAxis` from `structureOpenings.ts`, `polygon-clipping` 0.15.7 already a dependency, used in `offsetRing.ts`):
`validateZones(room)`, `zoneAt(room, point)`, `zoneAreas(room)`, `openPlanCuts(room, spans)`, `reflexCuts(polygon)`,
`inferZoneProposals(input)`, `zonesFromCut(room, cut, labelsBySide)`, and (4d) `splitRoomAtLine(room, a, b)` and
`mergeZoneIntoSpace`. `homePlan.ts` adds `PlanRoom.zones: PlanZone[]`; `homeDollhouse.ts` draws the tint on the floor.
API: add `zones` to the room DTOs and `buildDocument`; reuse `validateZones` server-side (as `validateStructures`); regenerate the OpenAPI client in
the merge worktree. 4d adds `POST /homes/:id/spaces/:spaceId/split` (transaction under the home lock; creates a Room, a
`HomeSpace`, a `HomeConnection` OPENING; refused 409 `ROOM_HAS_DESIGN` when a design with placed items exists, §8 Q2).
No sections go to the server (privacy and size): proposals are made on the phone, only confirmed zones are saved.

## 7. What it does not do
No half-height wall (`RoomStructure` has no low wall; needs a schema change, track under M8-10c); no per-zone floor
material (zones are the polygons the future floor-finish work needs, vision `P3-multi-room-draft` §7, but the material
editor is separate); no per-zone elevation or ceiling; no auto-split; no merged corridor + stairs (P3-6l); no room-count
changes from zones; no building-level zoning (P3-8).

## 8. Milestones, tests, device steps
| Part | Content | Depends on |
|---|---|---|
| 4a | `zones` schema, `validateZones`, API pass-through + frame shift, plan/dollhouse drawing (read-only) | P3-0, P3-3a/c |
| 4b | inference engine, keep R6 spans, `ZoneProposalCard`, new hint text, i18n TR/EN | 4a, P3-2g-g |
| 4c | web zone tool, rename/type, area sub-rows data | 4a, P3-3d (shared `HomePlanSvg`) |
| 4d | promote zone → space, nested-room → zone, split gate | 4a–c, P3-2g-d (door matching), P3-3f (shared opening body), LV-4m |
**Tests:** vitest for each engine function on four fixtures (the four layouts), thresholds ±5 cm stability (as the R6
test does), `validateZones` negatives, frame-shift round trip, API: omitted `zones` keeps stored ones, `zones: []`
clears, old-client PUT does not erase, i18n parity, jest card tests. **Cihaz adımları (TR):** (1) Açık planlı mutfak+salonu
tek seferde tara; kart "Mutfak ve Salon" önermeli, "Bölgeleri ekle" planda iki renk göstermeli. (2) "Tek alan kalsın":
plan değişmemeli, kart tekrar çıkmamalı. (3) L şekilli salonda yemek köşesi bölgesi öner, adı değiştir, kaydet, evi
yeniden aç: kalmalı. (4) Mutfak tezgâhı (yarım duvar) olan odada soru çıkmamalı. (5) Koridor+hol: tek koridor, "Hol"
bölgesi. (6) Web'de bölgeyi sil/yeniden çiz; telefonda aynısı görünmeli. (7) "Ayrı oda" (4d): tasarımsız odada ikiye
bölünmeli, geçiş çizilmeli; tasarımı olan odada uyarı vermeli.

## 9. Open questions for the owner
1. **Pre-check zones?** Cut + labels: propose pre-checked, or ask neutral each time? Rec.: pre-checked, one tap to undo.
2. **Split when a design exists?** Rec.: block (`ROOM_HAS_DESIGN`) in v1; offer "bölge olarak tut"; item redistribution by position later.
3. **Area table for an open plan:** one room with sub-rows (total once) or the kitchen as its own line? Rec.: sub-rows;
   confirm with the Building Architect convention when P3-8c is written.
4. **Half-height partitions:** model a low wall now? Rec.: no; zone divider only; revisit when floor materials start.

## 10. Second pass: self-critique
- **Thresholds are guesses.** 1.5 m, 0.35 ratio, 4/8 m², 2.0 m, 2× width are not measured. Only two or three open-plan
  scans exist (the open-plan fixture, the ground floor). Risk: false asks. Mitigation: ask-only, calibrate before 4b
  ships; do not ship ASK_SEPARATE until a corpus run shows ≤ 1 false ask per 10 homes.
- **Sections are lost after capture.** Label-based naming exists only on the phone at review; web-created or re-opened
  homes have no auto-names. If it matters, store up to 6 `{label, center}` pairs per room (small, geometry only) in 4b.
- **R6 drops the evidence today.** The open-plan line is discarded before review, so 4b must change `interiorWalls.ts`
  output (keep spans), which touches a tested, field-tuned module (R6 tests with ±5 cm). Largest regression risk.
- **Key stripping / frame shift.** An unforeseen client that parses the full document through a zod schema without
  `zones` would strip them on write; the DTO and regenerated api-client types must land in 4a before any client reads.
  The origin re-anchor is an easy miss (zones drift silently): test it explicitly.
- **A zone is not a room.** Rooms that really are separate (closed kitchen with a sliding door) stay rooms through doors;
  an open kitchen as a zone breaks "kitchen = a room" assumptions in AI and catalogue filters. Checked in 4c, not solved.
- **Promotion (4d) is the heavy part** (document split, wall-index remap, objects by position, design gate, connection,
  shared-wall rendering). It could be cut from P3-4 without harming 4a–c; the nested-room-to-zone merge is simpler
  than split but still moves objects and openings between documents.
- **Half-height partitions stay invisible**: layout 4 gets a zone but not the wall; the owner may see it as missing.
- **Not verified here:** the exact `deriveSplitRegion` signature, how the catalogue filters by room type in the editor,
  and whether `homeCaptureChip` handles multiple labels beyond "first wins".

### Owner answers (2026-11-15, relayed by M9, all recommendations)
1. Zones are pre-checked; one tap undoes.
2. Splitting a room that has a design is blocked in v1 (`ROOM_HAS_DESIGN`); offer "bölge olarak tut" instead.
3. Area table: one room with sub-rows.
4. No half-height wall model now; a zone divider only.

## 11. Rev 2: build decisions after the architect review (2026-11-15)

**Scope.** P3-4 builds slices S1-S6 below. Split, merge and nested-room → zone (4d) move to their own spec, P3-4d: they
need an exclusion in `sharedWalls`, `placementAlign` (pairs must sit 0.11-0.29 m apart, so two halves would be pushed
apart) and the door matcher, plus a transaction, identity and idempotency design. Until then the cards offer neither
"Ayrı oda" nor "Bölge yap mı?"; an ASK_SEPARATE outcome is shown as a ZONES proposal. Owner answer 2 holds trivially.

**Baseline corrections.** The net area table, `PlanRoom.netArea` and the plan export exist (P3-8c-1); `deriveSplitRegion`
is in `ceilingSplit.ts`; `HomePlanSvg.tsx` (web) and `HomeFloorPlan.tsx` (phone) are two renderers; the body cap is a
global 100 kB JSON limit; a nested-pair engine exists (`nestedPairs.ts`).

**Schema.** Type `RoomZone`, field `RoomDocument.zones` (optional, max 8):
`{ id, name (1..40), roomType: RoomType | null, polygon: Vec2[] (3..32, room frame, CCW, simple, mm), split?: AreaSplit, source: 'SECTION' | 'GEOMETRY' | 'USER' }`.
There is no `confirmed` field: only confirmed zones are stored. scene-schema gets a zod `RoomType` matching the Prisma enum.

**Geometry rules (`zones.ts`).**
- `validateZones`: inside the floor (1 cm tolerance), pairwise overlap ≤ 1 cm², each ≥ 2 m² and ≥ 1.2 m wide. Inference
  proposes only ≥ 4 m² and ≥ 1.8 m, except the corridor "Hol" rule (≥ 2 m²).
- A `split` zone is derived by the server (`deriveSplitRegion`), then reduced by the zones before it in the array
  (polygon-clipping); the result must be one simple polygon, else `ZONES_INVALID`. A USER polygon is validated, never trusted
  beyond that.
- Zones need not tile the floor; the remainder is the space itself. `zonesFromCut` returns ONE zone when one side's label is
  the space's own function (the other side is the remainder), two otherwise. `HomeSpace.roomType` is never changed by zones.
- `zoneAt(room, point)`: the first zone in array order that contains the point (boundary included, 1 mm); the remainder is `null`.
- `zoneAreas(room)` partitions the room's **net** area: a zone's polygon minus the structure footprints inside it. The stair
  void and the overlap deduction stay on the parent row.
- `roomCaptureFingerprint` ignores `zones` (a zone save must not re-queue the capture check).

**Floor polygon edit** (also by the room editor, which does not know zones): `split` zones are re-derived, free polygons are
clipped to the new floor, a zone that falls under the validation minimum is dropped, and the PATCH response carries an additive
`zonesDropped: number`. Zones follow the frame shift (a polygon shift is new code; `shiftIntoNewFrame` handles rectangles).

**API.** `zones` on the three room DTOs (create, update, capture) and `buildDocument`; 400 `ZONES_INVALID`; omitted keeps,
`[]` clears. The home read carries zones: the SQL slice in `roomGeometries`, `RoomGeometrySchema`, `HomeSpaceRoomView`, the
api-client and `HomePlanRoom.zones`. Public share views do not include zones in v1. Deploy order: API before clients (the DTOs
reject unknown keys).

**Area table and drawings.** Zones are informational sub-rows under their room (`countedArea` 0, not in subtotals; the last
sub-row is the remainder, named by the room); totals are unchanged by zones. No PAİY 29 check and no short side per zone in
v1. The plan drawing and DXF get a zone layer (dashed outline, name). The dollhouse tint is its own mesh above the floor and
the raised bands.

**Web.** The zone UI lives in the home views (`apps/web/src/rooms`: plan, overview), not in `apps/web/src/editor`; it writes
`PATCH /rooms/:id { zones }` only and reuses the pure engine functions for drawing a cut.

**Phone.** The home flow drops the scan file after upload, so proposals are computed at upload time (sections plus the R6
spans, whose geometry `interiorWalls.ts` exports additively), converted to the stored room frame and kept in the ledger
(`zoneProposals` per room, with `dismissed`). The card on the home review lists them pre-checked; "Bitti" writes the checked
ones with `PATCH /rooms/:id` and `baseUpdatedAt`; unchecking is the one tap; "Tek alan kalsın" unchecks all and is remembered,
so the card does not come back. After the save a zone is removed from the plan's zone sheet.

**Owner, 2026-11-15 ("ayrı ayrı ölçüm olsun; örneğin dış, giriş, living room"):** areas are scanned separately, so the
`OPEN_PLAN` hint keeps its "bölge bölge tara" advice and rev 1's new text is dropped. Consequence: separately scanned open
areas arrive as overlapping or nested rooms, so the nested-room → zone and merge work (P3-4d) matters more than proposals
from one large scan, and its spec is written right after S1-S3.

**Rev 1 text, superseded:** the `OPEN_PLAN` scan hint. Rev 1 wanted to replace "bölge bölge tara" by "tek seferde tara";
that reverses the scanning advice and there is no accuracy evidence for large single scans. Open question for the owner.

**Slices** (engine first; S2, S3, S4 in parallel after S1; S5 and S6 in parallel after S2-S4):
| Slice | Content | Files |
|---|---|---|
| S1 | schema, `zones.ts` (validate, zoneAt, zoneAreas, shift, zonesFromCut, reflexCuts), fingerprint | scene-schema `index.ts`; scene-engine `zones.ts`, `captureChecks.ts`, `index.ts` |
| S2 | API pass-through, polygon-edit policy, home read projection, api-client | `apps/api/src/rooms`, `homes.service.ts`, `packages/api-client` |
| S3 | read models: `PlanRoom.zones`, area table sub-rows and CSV, plan drawing and DXF zone layer | `homePlan.ts`, `homeAreaTable.ts`, `planDrawing.ts`, `planDxf.ts`, `planCommon.ts` |
| S4 | inference (`zoneInference.ts`: openPlanCuts, inferZoneProposals, thresholds), R6 span geometry | scene-engine `zoneInference.ts`; mobile `interiorWalls.ts` |
| S5 | phone proposal flow, card, ledger, i18n | mobile `homeUploader.ts`, `homeReview.ts`, `home-review.tsx`, `ZoneProposalCard.tsx` |
| S6 | renderers and zone management outside the editor | web `HomePlanSvg.tsx`, `HomeDollhouse.tsx`, `HomeOverview.tsx`; mobile `HomeFloorPlan.tsx` |

**Owner, 2026-11-16 (clarifies the 2026-11-15 note above):** "ayrı ayrı ölçüm" means a separate capture STEP per area: "Dış cephe", "Giriş/antre",
"Teras/bahçe" next to rooms, each with its own name and area in the home. See P3-00-vision.md "Owner decisions 2026-11-16".
