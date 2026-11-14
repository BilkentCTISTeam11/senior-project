# LV-8 — Surface design: many zones, visual editing, finishes (plan)

Status: plan rev 1, 2026-11-14. Written after the owner's first manual test of LV-5e / LV-4m (relayed by the M9
window). Not a spec yet: it splits the owner's eight points into parts, says what already exists and what needs his
decision. Nothing here is approved for coding.

## 0. What the owner found (his points)

1 one sloped ceiling / one level change per room; he needs many · 2 how a diagonal step is placed and measured ·
3 glass in the ceiling (skylight) · 4 his home: raised floor zoning the floor in two; sloped ceiling frame that runs
fully sloped to the corners and then a flat ledge with spotlights; "the many ceilings and floors found online" ·
5 through a faded wall the diagonal step and raised floor look open · 6 select floor/ceiling/other surfaces, split
into zones, give zones their own finishes · 7 typing coordinates is unusable, needs in-room visual editing · 8 a
raised-floor edge acts as a wall for products (magnet), pushed further the product climbs up.

## 1. What exists today (main + PR #144 specs)

- Raised floor: one area, rectangle or one `split` (LV-4m). Ceiling: one frame **or** one area (LV-5c/5e).
- Specs written, not built: LV-4 (up to 32 raised areas, free polygons, holes, shared-edge risers) and LV-5b (up to 64
  ceiling areas, overlap, lowest wins). They fix point 1 in the model; the **editors** for them (list editor, frame
  as a row beside areas) are part of those specs and are the first thing to build.
- Floor finishes by zone (`floorFinishes: [{polygon, material}]`) is "not assigned" in LV-00. Walls have colours and
  skirting per wall; floor/ceiling have one material per room.
- Diagonal step (LV-5c/LV-4m): drawn from **two points** (a, b) on the room plan plus a side tap; the server derives
  the region. Whether the owner placed one point or two, and which wall it is measured from, is not shown in the UI
  (point 2). The draft keeps the line exactly, but no distance labels exist.

## 2. Parts (order proposed)

| Part | Content | Answers | Depends on |
|---|---|---|---|
| **LV-8a** list editors | Many raised areas and many ceiling areas, frame as a row, rows highlight their area; = LV-4 / LV-5b-s editor parts | 1 | LV-4 §5–§7, LV-5b-s; sign-offs (M9, Katalog, RoomPlan) |
| **LV-8b** visual in-room editing | Draw and edit zones directly on the 3D room / plan: drag corners and edges, snap to walls and other zones, dimension labels from the nearest walls (cm), no coordinate fields. Zone = polygon (rect, L, free) | 2, 7 | LV-8a model |
| **LV-8c** closed edges | Risers and step faces rendered double-sided / capped so faded walls and cut-aways never show an open step; same for slope faces | 5 | investigation: which pass draws them one-sided (extrude / RoomShell / wall fade) |
| **LV-8d** ceiling kinds | Presets built from areas: tray with flat ledge (frame + slope + ledge band + spot row), coffered grid, cove, beam grid, island panel; frame `FULL` slope to corners then ledge | 4 | LV-8a/8b; CV2-23 ceiling types (Katalog) |
| **LV-8e** floor zones | Floor split into zones, each with level (raised/sunken) **and** finish (material/colour), e.g. kitchen tile vs salon parquet, step between them | 4, 6 | LV-8a/8b; Katalog v2 finishes model (surface finishes as products, CV2) |
| **LV-8f** surface selection and finishes | Select floor, ceiling, wall pieces; split into zones; per-zone finish and custom wall; the same zone tool for walls | 6 | LV-8b, LV-8e, Katalog v2 |
| **LV-8g** skylight | A ceiling zone of kind GLASS (opening in the slab: light, transparent, frame), with headroom and roof assumptions stated | 3 | LV-8a; building-architect input (structural, not a scan item) |
| **LV-8h** edge as wall | A raised-floor edge becomes a placement boundary: items magnet to it; pushed past it they step up to the upper level (and down) | 8 | LV-4 `floorElevationAt`; placement code (editor store, snapping) |

Dependencies in short: model and list editors first (8a), then the visual tool (8b) which the rest reuse; 8c can
start now (it is a rendering bug); 8h needs only the existing raised areas plus the placement code.

## 3. What this changes in existing specs

- LV-4 and LV-5b-s stop being "later"; they become the first build (8a), ahead of LV-2 and LV-3 whose captures depend on
  them anyway (they must not propose more than one area before the editors exist).
- Limits stay as decided (32 raised, 64 ceiling areas, 8 holes). Zones for finishes (8e/8f) get their own limit,
  proposed 64 per surface.
- Scan work (LV-1 scans, LV-2, LV-3) is unchanged and independent; the owner postponed the scans while testing.

## 4. Owner decisions (2026-11-14, answered in the owner's windows; relayed by M9 and confirmed in this window)

1. **Order:** 8c → 8a → 8b → 8h, then 8d / 8e / 8f / 8g.
2. **Diagonal step:** both problems (which wall it is measured from, and the steps were not clear). A room can hold
   **several** steps, diagonal or not, and he must be able to add as many as he wants: no "two steps" or "one
   diagonal" restriction. Direction accepted: drag the two ends, live cm labels from the nearest walls, lower side
   shaded.
3. **Zone finishes:** Katalog finish products **and** free colours.
4. **"Özel duvar"** means all of: own colour/finish, own thickness (protrusion), opening / niche, adding a new wall
   that is not in the scan, and a wall section for **custom joinery** (TV unit, wardrobe, shelves: a built-in design
   zone on a wall).
5. **Skylight:** a **real opening** (daylight in, sky visible), selectable from the catalogue like windows.
6. **Raised edge:** products magnet to it; they step up only when the footprint fits fully on the upper level.
7. **Ceiling examples:** this window researches licence-clean interior-architect ceiling designs (tray with ledge and
   spots, coffered, cove, beams, sloped to the corners then a ledge, …) and prepares an example list for his
   approval; no paid endpoints.

Consequences for the parts: 8b/8a must treat steps as an unbounded list (no mode with a fixed number of lines); 8f
grows a **wall zone** concept (finish, protrusion, opening, new wall, joinery zone) that Katalog v2 and the editor
owner must see before 8f is specced; 8g is a catalogue-driven ceiling opening, so it depends on how windows are
products today.

## 5. Cost and ownership

- Model/engine/API/web for 8a–8h are editor work (RoomPlan window owns the editor store and placement; M9 owns the
  detector/demo; Katalog v2 owns finishes and CV2-23 ceiling types). This window writes the specs and builds the
  scan-facing parts. Each of 8a–8h gets its own spec with architect review before code, as for LV-1…LV-7.
- Rough size: 8c small; 8a, 8h medium; 8b large; 8d–8g each medium to large and shared with Katalog.
