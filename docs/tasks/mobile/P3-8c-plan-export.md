# P3-8c — Plan export: DXF per level, PDF sheet, net area table (spec)

Status: spec, rev 1, 2026-11-14. Part of [P3-8-00-buildings-plan.md](P3-8-00-buildings-plan.md). Conventions follow
`docs/agents/building-architect.md` (output section); they are cited, not restated. Architect reviews pending.

## 1. Goal

From a home, the user (or the architect who owns it) gets, per level:
- a **DXF** plan at 1/50, readable in AutoCAD, BricsCAD, ArchiCAD and LibreCAD, with structured layers;
- a **PDF** sheet of the same plan with a title block (antet), scale bar, net room areas and the survey note;
- a **net area table** (per room, per level, per home), also shown on the home page.

The output is an **as-built survey drawn from a scan** (rölöve, "tarama ile üretilmiştir"), not a measured survey or a
permit drawing. The sheet says so.

## 2. Current state (verified, main 534f7591)

- `homePlan(input, levelId)` (`packages/scene-engine/src/homePlan.ts:208`) gives per level: `rooms` (home-frame
  polygon, label point, net area m², placed, invalid, overlaps), `walls` (interior walls: `a`, `b`, `thickness`,
  `hanging`), `doors` (`a`, `b`, `centre`, `width`, opening type and kind, host outer or interior), `stairs`
  (`PlanStair`, P3-6b), `links`, `bounds`. The web and phone plans draw from it.
- `sharedWalls(input)` (`sharedWalls.ts:256`, P3-3f): one wall body between the two measured inner faces of rooms
  scanned separately (0.10–0.30 m merged, thinner or thicker pairs noted). Interior wall thickness from faces, end caps
  or the user (P3-2g-h).
- A room's floor polygon is its **inner face** (RoomPlan measures the room side), so `PlanRoom.area` is a **net**
  area. The outer face of an outer wall is not measured: there is no exterior wall thickness.
- Windows: `doors` holds every opening type, windows included (`type`).
- No DXF code, no PDF library in the repo (`grep`), no north or orientation field.

## 3. What the export contains

Per level, everything in the home frame, metres converted to **millimetres** (`$INSUNITS = 4`), Y of the plan = −z of
the home frame (so the plan reads as on screen).

| Content | Source | DXF entity | Layer (ISO 13567-2 structured, per `building-architect.md`) |
|---|---|---|---|
| Room outline (inner face) | `PlanRoom.polygon`, placed and valid only | closed `LWPOLYLINE` | room outlines |
| Wall bodies between rooms | `sharedWalls` bodies | closed `LWPOLYLINE`, solid `HATCH` (poché) | walls |
| Outer walls | room outline offset outward by a **nominal** thickness (§4) | closed `LWPOLYLINE` pair, `HATCH` | walls, nominal (own layer, see §4) |
| Interior walls (structures) | `PlanWall` (`thickness`, `hanging` drawn dashed) | closed `LWPOLYLINE`, `HATCH` | walls |
| Doors | `PlanDoor` with type door | `INSERT` of a door block (leaf line + 90° swing `ARC`), width as scale | doors |
| Windows | `PlanDoor` with type window | `INSERT` of a window block (three lines in the wall) | windows |
| Open passages | `PlanDoor` with type opening | gap in the wall, no block | — |
| Stairs | `PlanStair` (treads, walking line arrow, cut line) | `LINE`, `LWPOLYLINE`, arrow | stairs |
| Room label | name, net area "12,40 m²", room type | `MTEXT` at `labelPoint` | room text |
| Level mark (kot) | level elevation and each space's floor elevation (±0,00 style) | `MTEXT` with a mark symbol block | level marks |
| Dimensions | **v1: none in the DXF**; the PDF shows a scale bar | — | — |

- Rooms that are not placed (`placed: false`), invalid or flagged `overlaps` are **not** exported; the export lists
  them by name as "planda yer almayan odalar" in the PDF and in a DXF `TEXT` on a notes layer, so nothing disappears
  silently.
- Door swing side: the plan data has no hinge side. v1 draws the swing towards the room the door belongs to
  (`spaceId`), hinge at `a`. The PDF note says swings are drawn schematically.
- Dimension chains (vision §6) are left out of v1 on purpose: automatic dimensioning of scanned, slightly non-square
  rooms produces clutter. Room sizes are in the area table. A later step may add overall dimensions per room.

## 4. Wall thickness and areas

- **Net area** (`net alan`): the inner floor polygon of each placed room, as today. Per room, per level, per home.
  Rooms of kind OUTDOOR and STAIR_HALL are listed separately (an open area and circulation are reported, not mixed in).
- **Gross area** (`brüt alan`) needs the outer face of outer walls, which no scan measures. v1 **does not report a
  gross area.** It shows net areas only, and the outer walls are drawn with a nominal thickness on their own layer,
  labelled "nominal duvar kalınlığı (ölçülmedi)". Proposal: 0.20 m nominal, user-adjustable per home later.
- Interior walls and shared wall bodies use their measured or user-set thickness.

## 5. Sheet (PDF)

- One page per level, ISO A3 landscape, plan at 1/50; when the level does not fit at 1/50, 1/100, and the scale is
  stated. A3 at 1/50 holds about 19 × 13 m; larger levels go to 1/100.
- Title block per `building-architect.md` (antet): home name, level name and elevation, scale, date, "Rölöve — tarama
  ile üretilmiştir", the app name; no owner name, no address (personal data stays out unless the user types it into a
  free "proje adı" field).
- Scale bar; north arrow only when the home has a north angle (P3-8-00 decision 4); otherwise none.
- Net area table on the sheet (room, type, net m²), and the level total.
- Notes: unplaced rooms, nominal outer walls, schematic door swings, "ölçüler taramadan, ±2–5 cm".
- Line weights per `building-architect.md` (cut walls heavy, outlines medium, furniture and text light). No furniture in
  v1: captured objects are not exported (they are belongings; a later option).

## 6. Where it is generated

- **DXF:** a pure function in `packages/scene-engine` (`homePlanDxf(input, levelId, options) → string`), ASCII DXF
  R2000 (AC1015) written by hand (entities `LWPOLYLINE`, `HATCH`, `LINE`, `ARC`, `INSERT`, `MTEXT`, `TEXT`; `BLOCK`s for
  door, window and level mark; `LAYER` table). No dependency. Testable byte for byte, and runs on web and phone.
- **PDF:** three options; the decision is the owner's, after a licence check of any library:
  1. **Web, client side:** draw the plan as SVG (the web plan already draws from `homePlan`) and turn it into a PDF in
     the browser. Needs a PDF library: candidates must be MIT/Apache/BSD and checked before adding.
  2. **Server:** the API renders the sheet (SVG → PDF) in the worker. Same licence check; adds load to the server.
  3. **Phone:** iOS can print an HTML page to PDF natively. Expo's first-party `expo-print` (MIT) wraps it: an HTML sheet
     with the SVG plan → PDF → share sheet. It is **not** a dependency today (`apps/mobile/package.json`), so adding it
     means a native module and a dev-client rebuild.
  Recommendation: **the browser's own print-to-PDF on web** for v1 (an SVG sheet page with print CSS; no library), and
  on the phone either `expo-print` (after the owner's go for a native rebuild) or, without it, the DXF and an SVG sheet
  through the share sheet. No PDF library in the app at all.
- **Where the user finds it:** home page (web) and home screen (phone): "Planı dışa aktar" → level(s) → DXF and/or PDF
  → download (web) or share sheet (phone). Owner and architect paths are the same in v1.

## 7. Correctness checks (tests)

- `homePlanDxf` output parses with an independent DXF reader in a test (dev dependency only, licence-checked; or a
  minimal parser written for the test), and a round trip gives the same polygons within 1 mm.
- Every placed, valid room appears once as a closed polyline with the right area (within 0.01 m²).
- Units: `$INSUNITS = 4`, coordinates in mm; Y flipped consistently (a known L-shaped room keeps its handedness).
- Layer names follow the table; no entity on layer 0 except block contents.
- Door and window blocks: insert point, rotation and scale match `PlanDoor` within 1 mm / 0.1°.
- Unplaced, invalid and overlapping rooms are listed, not drawn.
- Golden file for Evim (geometry only, from the dev DB copy; never committed with names: names replaced) and for a
  synthetic two-level home with a stair.
- Manual: the owner opens the DXF of Evim's ground floor in a CAD viewer (LibreCAD is free) and the PDF on the phone;
  an architect check of one sheet if one is available.

## 8. Open points

1. PDF route (§6): owner decision after the licence check.
2. North angle (P3-8-00 decision 4): without it no arrow.
3. Nominal outer wall thickness: 0.20 m proposed; whether the user sets it per home in v1.
4. Furniture in the export: not in v1.
5. Plan conventions beyond v1 (dimension chains, sections, elevations) after the owner and an architect have used v1.
