# P3-8c — Plan export: DXF per level and a net area table (spec)

Status: spec, rev 2.2, 2026-11-14 (rev 2.1 plus M9's independent review: net area as its own field, door pairing, migration, LV interface, privacy, axis map, phone table; §11). Part of [P3-8-00-buildings-plan.md](P3-8-00-buildings-plan.md). Rev 1 was reviewed by
a software architect ("approve with changes") and a building architect ("do not build until layers, tolerance, outer
walls, doors and wording are in"); both are applied here (§11).

## 1. Goal and scope

From a home, the user gets per level an **as-built survey draft drawn from a scan**: a DXF plan and a net area table.
It is not a measured survey, a project drawing or a permit document, and it says so on every output (§8).

| Step | Content | Platform |
|---|---|---|
| **8c-1** (this spec) | one drawing model per level; DXF R2000 writer; net area table (on the home page and as CSV); export on **web** | web |
| 8c-2 | sheet (A3/A1, title block, scale bar, area table on the sheet) as SVG and PDF; the north arrow | web first; PDF route decided again then (§10) |
| 8c-1b | the net area table on the **phone** home screen (no native module needed): per room, groups, total, the §8 wording; no file export | phone |
| 8c-3 | phone delivery of files; fixed fixtures (WC, basin, bath, hob) on their own layer; per-room inner dimensions; dimension chains | later |

## 2. Current state (verified, main 534f7591)

- `homePlan(input, levelId)` (`packages/scene-engine/src/homePlan.ts:208`): `rooms` (home-frame inner-face polygon,
  label point, net area, `placed`, `invalid`, `overlaps`), `walls` (**interior structures only**: `a`, `b`, `thickness`,
  `hanging`; not cut at their own openings), `doors` (`PlanDoor`: `a`, `b`, `centre`, `width`, `type`, `kind`, host),
  `stairs`, `links`, `bounds`. **Outer walls are not in the plan data.**
- `PlanDoor` drops what the room document has: `RoomOpening.swing` (`scene-schema/src/index.ts:154`, seen from inside
  the room; `NONE` for windows and openings), `sillHeight` (:151) and the height. A door between two rooms exists as
  two openings, one in each room, paired only by a `HomeConnection`.
- `sharedWalls(input: DollhouseInput)` (`sharedWalls.ts:256`, P3-3f): one body between the two measured inner faces of
  separately scanned rooms, as home-frame quads with cut intervals for openings.
- `homeViewAngle(input, levelId)` (`homeView.ts:57`): the angle the web plan turns the home by so walls read square.
- `RoomDocument.ceilingHeight` (`scene-schema/src/index.ts:360`) per room.
- The extruder draws outer walls 0.10 m outward (`extrude.ts:36`, `WALL_THICKNESS`): a display convention, not a
  measurement.
- No DXF code, no PDF library, no north or orientation field. `expo-file-system` and `expo-sharing` are not
  dependencies of the phone app.

## 3. Drawing model (one per level)

A pure function in `packages/scene-engine`: `homePlanDrawing(input, levelId, options) → PlanDrawing`, a renderer-neutral
list of layers, closed polylines, hatches, lines, arcs, texts and block inserts in **millimetres**. Every level of a home
uses the **same** rotation and translation, so levels overlay in CAD (stairs line up): the rotation is
`homeViewAngle(input)` called **without** a level (the whole home), and the translation puts the minimum corner of all
placed rooms of all levels near (0, 0). The DXF writer (§5) and later the SVG/PDF sheet
(8c-2) both render it; nothing is drawn twice.

| Content | Source | Entity | Layer |
|---|---|---|---|
| Room outline (inner face) | `PlanRoom.polygon` | closed polyline | `A-SPACE-E-` |
| Room text: no., name, net area, net height | §6 | text | `A-SPACE-T-` |
| Shared wall bodies | `sharedWalls` bodies, cut at their openings | closed polyline + solid hatch | `A-WALL--E-` / `A-WALL--H-` |
| Interior walls | `PlanWall`, cut at their `structureOpenings`; `hanging` dashed | closed polyline + hatch | `A-WALL--E-` / `A-WALL--H-` |
| Outer walls | **inner face only**, a single heavy line on the room outline edges that are not covered by a shared body or an interior wall and belong to a non-OUTDOOR room | polyline | `A-WALL--E-` |
| Outer walls, optional thickness | only when the user entered "dış duvar kalınlığı" for the home (§4): offset outward, dashed | polyline | `A-WALLNME-`, off by default |
| Doors | `PlanDoor` type door, **deduplicated** per `HomeConnection` (one symbol per connected pair, drawn from the room of `spaceAId`) | block insert | `A-DOOR--E-` |
| Windows | `PlanDoor` type window | block insert | `A-WNDW--E-` |
| Sliding door, fixed and folding glazing | `PlanDoor.kind` | own blocks | `A-DOOR--E-` / `A-WNDW--E-` |
| Open passages | `PlanDoor` type opening | jamb ticks | `A-OPEN--E-` |
| Opening sizes | width / height ("90/210"); windows width / height / sill | text | `A-DOOR--T-` / `A-WNDW--T-` |
| Stairs | `PlanStair` (treads, walking-line arrow, cut line) | lines, polylines, arrow | `A-STAIR-E-` |
| Level marks (kot) | §7 | block + text | `A-LEVL--T-` |
| Notes | §8 wording, unplaced and overlapping rooms, unknown door swings | multi-line text | `A-NOTE--T-` |

Layer names: ISO 13567-2 structured form, ASCII, as in `docs/agents/building-architect.md` (agent `A-`, element field,
presentation code `E` element, `H` hatch, `T` text, `D` dimension; verify the presentation codes against that file
when building). Line weights per layer as in that file (cut walls heavy, outlines medium, text and symbols light).

**Doors and swings.** `PlanDoor` is extended with `swing`, `sillHeight` and `height` from the room document. A door
with a known swing gets the leaf and a 90° arc; a door with `NONE` gets jamb ticks and a thin leaf line in the opening,
and the note "açılım belirsiz" lists it. A later step lets the user flip a swing on the plan; not in 8c-1. The scanned
width is the opening, not the clear passage; no clear-width check is claimed from it.

**Doors that are not paired.** A door with no `HomeConnection` (not matched across two rooms) is drawn from its own
room. When two unpaired doors of different rooms lie within 0.15 m of each other and differ in width by less than
0.10 m, only the one from the room with the lower room number is drawn, and the note lists the pair as "eşlenmemiş
kapı" so the user can match them.

**Rooms excluded and flagged.** Unplaced (`placed: false`) and invalid rooms are not drawn; they are listed in the notes
with their names and net areas. Rooms flagged `overlaps` **are drawn** and listed in the notes as overlapping (dropping
them would remove both rooms of an open-plan pair from the record).

## 4. Walls and areas

- **Gross area is not reported.** No scan measures the outer face of an outer wall.
- **Outer walls default to their inner face**, one heavy line. An optional per-home "dış duvar kalınlığı" (entered by the
  user, ideally measured at a window reveal) draws a dashed outer face on `A-WALLNME-`, marked "tahmini", and never
  changes an area. Edges the system cannot classify as outer (no shared body, no neighbour, but a shaft or an unscanned
  hall might be there) are drawn the same single-line way; nothing is offset by guess. Storage of the field: a nullable
  `outerWallThickness` on the home, added in **8c-1's migration** together with the nullable per-home north angle (`homes.north_angle`, P3-8a §7), so
  there is one `homes` migration: additive, two columns; timestamped after main's `20261113120000_capture_evidence` and
  after M9's `20261114…` migrations (e.g. `20261115…`), re-checked at merge; the deploy that carries 8c-1 applies it,
  with the usual backup.
- **Net area of a room** (`net alan`): the inner floor polygon minus the footprints of interior walls and columns
  standing inside it. Interior walls are in `homePlan.walls`; columns are not (`homePlan` keeps `WALL` structures only,
  `homePlan.ts:279`), so the drawing model reads `COLUMN` structures from the room document as well and draws them
  (hatched, `A-COLS--E-`). **`PlanRoom` gets a new `netArea`; `area` stays the geometric polygon area**: `area` also drives geometric choices (the
  overview's nested pick, `HomeOverview.tsx:1181` → `nestedPick.ts:31`, where the smaller room wins, and
  `placementView.ts:135-137`), which a net value could flip. The home page, the plan, the overview and the export show
  `netArea`, labelled "taramadan net alan". The room editor (`DimensionsTab`, `FloorPlanView`) and Katalog v2's finish
  quantities (`SurfaceCostLines`, `surfaceProducts`) compute their own polygon areas and are **not** changed here; any
  switch needs the catalogue window's sign-off.
- **Groups** (subtotals): iç mekân (rooms, corridors, wet areas, storage) / açık alan (OUTDOOR: balcony, terrace, garden)
  / merdiven ve sirkülasyon (STAIR_HALL; an internal stair's footprint counted on one level only, the void above
  marked "boşluk") / toplam. Balconies are never folded into the indoor total; how they count for title-deed or permit
  areas is a legal question the app does not answer.
- **Overlapping rooms are counted once.** Scanned rooms can overlap wholly (a closet inside a corridor) or partly (a stair hall
  that sticks out of its corridor). Per home level and totalling class (iç mekân and merdiven ve sirkülasyon together, açık alan
  on its own) the placed, valid rooms are taken from the largest polygon area to the smallest (equal areas: the smaller space id
  first); the part of a room's floor already under the rooms before it is its `overlapArea`, and the row adds
  `countedArea = netArea - overlapArea` to its subtotal. `netArea` stays the room's own figure, so printed rows need not add up
  to the subtotal. A room with nothing left (< 0.005 m²) is `nested` (counted 0, "üst üste biniyor, toplama dahil değil"); a
  partly overlapping one is noted "üst üste biniyor: X m² toplamda bir kez sayıldı" (not tied to the 30 % `overlaps` flag), and a
  table note says how much the total lost. A failed clip leaves the room counted in full.
- **Below 1.80 m**: reported only where the room has sloped or lowered ceiling data; otherwise the column says
  "bilinmiyor". Ceiling and raised-floor zones are read **only through the scene-engine helpers** (`ceilingAreas`,
  `floorProfile`/raised areas), because the LV track (LV-4, LV-5b, LV-5c-m, LV-8a) makes them N-polygon; raised-area
  outlines get their own layer (`A-FLOR-E-`, verify the code) with their kot.
- **PAİY 29 minimums**: a room under its minimum gets a note in the table, never an error (values from
  `building-architect.md`; verify against the current text before shipping).
- **Table columns**: No | Oda | Tür | Kat | Net m² | Net h (m) | Kısa kenar (m) | Not. The total reads
  "Toplam (yerleştirilmiş N/M oda)".
- **Precision**: areas print with two decimals by convention; the tolerance line (§8) says what they are worth.

## 5. DXF writer

`planDrawingToDxf(drawing) → string`, pure, in `packages/scene-engine`, no dependency. **R2000 (AC1015)**, ASCII:

- Sections HEADER, TABLES, BLOCKS, ENTITIES, OBJECTS. `$ACADVER AC1015`, `$INSUNITS 4` (mm), `$MEASUREMENT 1`,
  `$LTSCALE`, `$HANDSEED` above the highest handle.
- Tables: VPORT, LTYPE (CONTINUOUS, DASHED), LAYER (every layer of §3, with colour and lineweight), STYLE (one text
  style), VIEW, UCS, APPID (ACAD), DIMSTYLE (standard), BLOCK_RECORD (`*Model_Space`, `*Paper_Space`, one per block).
- A handle (group 5) on every table entry, block, entity and object; owner handles (330) and subclass markers (100) as
  R2000 requires; a root dictionary in OBJECTS.
- `LWPOLYLINE` with the closed flag (70 = 1), no repeated first vertex; `HATCH` with the SOLID pattern, polyline boundary
  paths, associativity off; `ARC`, `LINE`, `INSERT`, `TEXT`/`MTEXT`.
- Blocks: door (unit width, scaled uniformly by the opening width), window (scaled along the wall only), sliding door,
  fixed and folding glazing, level mark.
- Text: 2.5 mm plotted at 1/50 = 125 mm in model space (room names 3.5 mm = 175 mm). Every non-ASCII character
  (ç, ğ, ı, İ, ö, ş, ü, ², ±) written as `\U+XXXX`; layer and block names ASCII only.
- Numbers in fixed notation, never exponents; at most 3 decimals in mm.
- The rotation by `homeViewAngle` and any mirroring are applied to coordinates **before** writing; arcs are written
  counter-clockwise from their start angle (a mirrored arc swaps its angles), insert rotations follow.
- Axis map: DXF X = home x, DXF Y = −home z after the rotation (the plan's "up" is −z), which is not a mirror; one arc's
  direction is tested.
- Privacy: the HEADER carries no user name, e-mail, ids or capture times (`$LASTSAVEDBY` left out, `$TDCREATE` and
  `$TDUPDATE` neutral); the file name and title use only the home and level names the owner chose. A test greps the output
  for the user's e-mail and every id.
- File name: `<home>-<level>-rolove-taslak.dxf`, ASCII-folded.

## 6. Room numbering and labels

- Numbers per level, level-prefixed: `Z-01`, `1-03`, `B-02` (basement), from the level's sort order and name; within a
  level ordered by position (top-left to bottom-right in the turned plan). Stable for the same data.
- Label: `Z-01` / name / `12,40 m²` / `h=2,60` (net height from `ceilingHeight`; omitted when unknown). Turkish decimal
  comma on the drawing and in the table.

## 7. Level marks

- `±0,00` is the finished floor of the entrance level by default (the level with an entrance connection, else the
  lowest above ground), user-selectable in the export dialog. Every other level and every space with its own floor
  elevation gets a relative mark (`+2,85`, `-2,85`, `+0,30` on a raised area). The notes say "bağıl kot; mutlak kot
  verilmez".

## 8. Wording, tolerance, acknowledgement (required before release)

- On every DXF (note layer, top of the drawing) and on the area table:
  "Tarama ile üretilmiş rölöve taslağı. Ölçülmüş rölöve, mimari proje veya ruhsat belgesi değildir; imzasız ve
  onaysızdır. Resmi işlemlerde (iskan, ruhsat/tadilat, tapu, kat mülkiyeti, sigorta, satış) kullanılamaz. Ölçüler ve
  alanlar doğrulanmalıdır. Alanlar tapu/iskan alanı değildir."
- Plus, where they apply: "Dış duvar kalınlığı tahminidir." / "Kapı açılımı belirsiz: …" / "Planda yer almayan odalar:
  …" / "Üst üste binen odalar: …".
- Tolerance: "Tolerans doğrulanmadı" until a check exists. The check: about 20 distances in a test home measured with a
  laser meter against the export, room dimensions and room-to-room placement reported separately (stitching drifts).
  Then the measured figures replace the line.
- The words "rölöve projesi" are not used anywhere (who may sign one is regulated; verify).
- Export dialog: a one-time acknowledgement ("Bu çizimin resmi bir belge olmadığını anladım") before the first export.
- The app labels areas "taramadan net alan" wherever they are shown.

## 9. Tests

- Drawing model: every placed, valid room once as a closed polyline with its area (±0.01 m²); overlapping rooms drawn
  and listed; unplaced and invalid listed, not drawn; one door symbol per connected pair; swing NONE → no arc; outer
  wall lines only on edges without a shared body or interior wall; levels share one transform (a stair's footprint
  matches across its two levels); stable room numbers.
- DXF: structure checks in a unit test (section order, handles unique and below `$HANDSEED`, every entity on a declared
  layer, closed flags, no exponent, ASCII only); round trip through a minimal reader written for the test (polygons
  within 1 mm). Outside CI, once per change of the writer: `ezdxf` audit (Python, MIT, dev tool only, run from a
  scratch directory) and opening in LibreCAD; the result is recorded in the validation note.
- Turkish text: a room named "Çalışma Odası" and "m²" survive the round trip as `\U+` escapes.
- Golden: a synthetic two-level home with a stair, a nested pair, a door between two rooms, a sliding door and a window;
  Evim (dev DB copy, names replaced, never committed with real names) checked by hand.
- Web: the export dialog, the acknowledgement, the download, the area table on the home page with the subtotal groups.

## 10. Open points

1. **PDF route (8c-2).** The owner chose the browser's own print-to-PDF (no library). The review notes that it gives no
   guaranteed A3 size and cannot be tested in CI. 8c-2 brings the question back with a concrete comparison against an
   MIT PDF library with an embedded Turkish-capable font, before building the sheet.
2. **Phone delivery (8c-3).** Writing a file on the phone needs `expo-file-system`/`expo-sharing` (native rebuild). An
   alternative without a rebuild: the API renders the DXF and the phone opens a short-lived link with
   `expo-web-browser` (already a dependency). Decided when 8c-3 starts.
3. North arrow: 8c-2, with the north angle field (P3-8a or 8c-2's migration, whichever comes first).
4. Fixed fixtures and per-room dimensions: 8c-3.

## 11. Review record (rev 1 → rev 2.2)

Rev 2.2 (M9's independent review, applied): `PlanRoom.netArea` instead of changing `area` (nested pick, editor and finish
quantities untouched); door pairing uses B's swing when A has none; one `homes` migration with the north angle, timestamp
after main and M9; LV helpers and a raised-area layer; DXF header privacy; the axis map; the net area table on the phone
in 8c-1b.

Earlier record:

Rev 2.1 (orchestrator's check before building): one rotation for all levels named (`homeViewAngle` without a level);
unpaired doors at one spot drawn once and listed; one net-area definition for the home page and the export, columns
read from the room document; the migration stated.


Software architect: phone path needs a rebuild → 8c-1 is web only, phone in 8c-3 (§1, §10); "PDF from DXF" had no basis
→ one drawing model, DXF and SVG/PDF renderers (§3); DXF R2000 details (§5); `PlanDoor` drops swing that the source
data has → extend it, deduplicate doors, symbols for every kind (§2, §3); outer walls not in the plan data, an offset
collides → inner face only, edges without shared bodies (§3, §4); orientation by `homeViewAngle`, one transform for all
levels (§3); overlapping rooms drawn (§3); net area minus interior walls (§4); north storage (§10).
Building architect: ISO 13567 layer names (§3); room numbers, labels with height, opening sizes, level marks (§6, §7,
§3); tolerance unverified until measured (§8); single-line outer walls, optional dashed thickness (§4); door arcs only
where the swing is known (§3); area groups, columns and total (§4); wording block, acknowledgement, no "rölöve
projesi" (§8); fixtures, dimensions and the sheet's title block moved to 8c-2/8c-3, with the A1 option kept for 8c-2.
