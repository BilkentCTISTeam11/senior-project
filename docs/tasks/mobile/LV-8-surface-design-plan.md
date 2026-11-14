# LV-8 — Surface design: many zones, visual editing, finishes (plan)

Status: plan rev 2, 2026-11-14 (M9 architect review applied, §6). Written after the owner's first manual test of LV-5e / LV-4m (relayed by the M9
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

## 2. Parts (owner order: 8c → 8a → 8b → 8h → 8d / 8e / 8f / 8g)

| Part | Content | Answers | Depends on |
|---|---|---|---|
| **LV-8c** closed faces | Wall-side caps so steps, slopes and platforms look closed through a faded wall. Coded, committed locally (cedef1f4) | 5 | — |
| **LV-8a** many zones, list editors, **multi-step semantics** | LV-4 / LV-5b-s editor parts plus the semantics of several steps (§3), preset grouping (§4.2), one stale-client marker | 1, 2 | LV-4, LV-5b; sign-offs RoomPlan, Katalog v2, M9 |
| **LV-8b** visual in-room editing | Edit zones and steps in the 2D plan (44 pt handles) with an explicit edit mode in 3D; labels **name the wall** ("Pencere duvarından 120 cm"); drag preview is lightweight (§5) | 2, 7 | LV-8a |
| **LV-8h** raised edge as placement boundary | One engine function `resolveFloorPlacement` (§7) used by the editor store, modular compositions, AI layout and M9 auto-apply | 8 | LV-8a model; placement call sites |
| **LV-8d** ceiling shapes from areas and the frame | Tray, double tray, cove, chamfer tray (the owner's salon), island, cloud, slot, pelmet, as an ordered **frame profile** (§4.3) and grouped areas; CV2-23 owns coffered, grid, slat, beams, ducts | 4 | 8a; CV2-23 (Katalog) |
| **LV-8e** floor zones with level and finish | Needs ADR-1 (§4.1) | 4, 6 | ADR-1, Katalog finishes |
| **LV-8f** surface selection and wall zones | Needs ADR-1 and the mapping of §4.4 | 6 | ADR-1, 8b, 8e |
| **LV-8g** skylight | Needs a host model (§4.5) | 3 | ADR-1, 8a, home levels (roof/top storey) |

8e, 8f and 8g are **not specced** until ADR-1 is decided; their rows above are placeholders.

## 3b. What this changes in existing specs

- LV-4 and LV-5b-s stop being "later"; they become the first build (8a), ahead of LV-2 and LV-3 whose captures depend on
  them anyway (they must not propose more than one area before the editors exist).
- Limits stay as decided (32 raised, 64 ceiling areas, 8 holes). Zones for finishes (8e/8f) get their own limit,
  proposed 64 per surface.
- Scan work (LV-1 scans, LV-2, LV-3) is unchanged and independent; the owner postponed the scans while testing.

## 4b. Owner decisions (2026-11-14, answered in the owner's windows; relayed by M9 and confirmed in this window)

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

## 3. Multi-step semantics (8a)

The owner needs **several** steps in one room, drawn as he likes. A `split` is all of the room on one side of a line,
two parallel splits nest, a split cannot carry holes, and LV-4 refuses overlap; so today two parallel steps are
impossible. 8a defines, with a test for each:

- **Band step**: a raised or lowered zone **between two lines** (a polygon the server derives from two parallel or
  non-parallel lines and the room outline), or equivalently a split **clipped by the areas above it** in list order.
  The picker offers "Basamak ekle" repeatedly; each added step is a row; a step's height is relative to the level
  it starts from (the list shows the resulting absolute level).
- Guaranteed cases: two parallel steps (a stair-like sequence of three levels), a step and a platform, two
  diagonal steps that do not cross; crossing lines are refused with a named reason.
- **Ceilings**: several steps and several slopes. LV-5b's rule "overlap involving a `transition` may be refused" is
  narrowed: a slope may overlap another area only where the lowest-wins rule is defined (sloped face under a flat
  one); otherwise the refusal names the pair.

## 4. Data and ownership decisions

**4.1 ADR-1 (blocks 8e–8g): room fact or design choice.** `Room.document` holds `raisedAreas`, `ceilingAreas`,
`ceilingFrame` and `structures`, and one room has many designs. As-built facts (the owner's podium and sloped frame,
scanned slopes) belong to the room. Finish zones, joinery zones, new walls and **designed** presets would, if stored
on the room, change every design of that room and look scanned (LV-3s `origin`). Options: (a) a scene-level geometry
layer merged over the room's facts for extrude, validation and placement, behind a scene capability key (the way
CV2-23 splits room facts from `ceilingSystem`); (b) room-level, with "every design shares it" told to the owner.
Proposal: (a) for finishes, joinery, new walls and designed presets; (b) stays for scanned/as-built geometry. Decision
needed from the owner, then from the architects of RoomPlan, Katalog v2 and M9, before 8e–8g are specced.

**4.2 Grouped areas (decided in 8a).** An area may carry `groupId` and `preset {kind, params}` (display-only, like
`role`): the list shows one row ("Kaset tavan 6×8"), editing the row regenerates its members, a manual edit of one
member detaches it. Without it a 6 × 8 coffer is 48 rows in a phone sheet.

**4.3 Frame profile (8d).** The owner's salon ("sloped fully to the corners, then a flat ledge with spots") is not a
preset of today's frame (`{width, elevation, transition}`: a slope, then flat at the wall side). The frame becomes an
ordered cross-section `profile: [{run, drop}, …]` swept along the perimeter; tray, double tray, chamfer tray and the
salon are the same engine path. Existing frames read as one-entry profiles. LV-8c's "the frame has a lip around the
perimeter" claim is re-checked for every profile in 8d.

**4.4 Custom wall (8f) maps to what exists.** New wall = `RoomStructure` kind WALL (attached or hanging, `drop`);
openings in an inner wall = `StructureOpening` (task 50-E); finishes = `structureFinishes` (51-B), wall thickness by
lining; **niche** and **custom joinery zone** exist nowhere (new); joinery overlaps CV3 kitchen runs and MOD
compositions (the modular window) and needs their sign-off. Zone finishes on walls key by **wall id** (CV3-01a
`RoomWallSchema`), not by wall index.

**4.5 Skylight host (8g).** Openings are wall-bound (`wallIndex`, `sillHeight`); a ceiling opening needs its own array
(like `structureOpenings`), a product binding, a capability key, a slab cut that does not collide with recess holes
or stairwell ceiling cuts (all-or-nothing today in `RoomShell`), and a "top storey or roof" fact from home levels.
"Daylight in": the renderer has no verified light transport through openings; the real result is a sky texture plus a
light. The owner is told so before 8g.

**4.6 Free colours.** A scene finish today is `MaterialRefSchema {productId?, variantId?, key}`: a product or a
library key, no free hex (hex exists only in the room-level scan colours). Zone finishes need a scene-level
`colorHex?` behind a capability key, agreed with Katalog v2 (CV2 finishes).

## 7. LV-8h: one placement function

`floorElevationAt` at an item's centre is called in many places (editor store, `buildPlacedItem`, modular
compositions, AI layout) and M9-4's auto-apply goes through `applyAiProposal`. All writers must share one engine
function, proposed signature (pure, in `scene-engine` next to `floorElevationAt`):

```ts
resolveFloorPlacement(input: {
  room: Pick<RoomDocument, 'raisedAreas' | 'floorPolygon' | 'structures'> & { walls?: ... };  // wall segments + RoomStructure footprints
  footprint: readonly Vec2[];                       // the item's corners in room coordinates
  previous?: { levelId: string | null };            // hysteresis; raised-area id, null = room floor (never an index)
  observedBaseY?: number;                           // metres above the room floor: where the scanned box stood (matcher hint)
}): {
  y: number; position: Vec2; levelId: string | null;
  reason: 'FLAT' | 'ON_LEVEL' | 'SNAPPED_TO_EDGE' | 'STEPPED_UP' | 'BLOCKED_STRADDLE' | 'BLOCKED_WALL' | 'BLOCKED_COLUMN';
}
```

Added after M9's review (2026-11-14): walls and structures are inputs, so the edge magnet and any position change
never push an item into a wall or a column (it returns `BLOCKED_WALL` / `BLOCKED_COLUMN` instead); `observedBaseY`
prefers the level the scan saw the item on (a sofa scanned on the podium) when the footprint fits fully on it and
`|observedBaseY − levelY| ≤ 5 cm`, so auto-apply does not drop podium items to the floor; the result carries the
level identity (`levelId`) and hysteresis takes `previous.levelId`; `BLOCKED_STRADDLE` returns the **input position
unchanged** with the y of the lower level, so the editor can show the red state; the function is **pure and
deterministic** (no store access), so M9's matcher worker can call it server-side.

Rules: the item stands on a level only when its footprint fits **fully** on it; otherwise it magnets to the nearest
`stepEdges` edge of its current level; pushed past the edge with the footprint fitting fully on the upper level it
steps up (and likewise down). Today's `STEP_STRADDLE` only reports. Owners: this window writes it in 8h (or earlier
in 8a if the multi-step model needs it); the editor-store call sites switch to it in the 8h change (the store is
shared with M9 and RoomPlan; they review the call-site diff); M9-4 P1c auto-apply calls it. The signature is sent to
RoomPlan and M9 for review before coding.

## 4c. Decisions taken by the owner (2026-11-14, in this window)

- **ADR-1: designs hold designed zones.** Designed finish zones, custom walls and presets live in the **design**
  (a scene-level layer merged over the room's facts, behind a scene capability key); the room keeps as-built and
  scanned facts. 8e–8g can now be specced on that basis (a separate ADR document is still written with the
  architects of RoomPlan, Katalog v2 and M9 before 8e).
- **Ceiling holes** (a ring-shaped ceiling area) are deferred to 8b: 8a ships many areas, bands, steps, slopes and
  lists without them.
- **Free colours** are a **generic MaterialRef variant** (one carrier for floor, ceiling, wall and skirting), behind
  a scene capability key; to be written into the 8e spec and shared with Katalog v2.
- **PRs:** LV-8c and LV-8a are opened together as one PR chain when the phone step is done and reviewed (nothing is
  pushed before).

## 5. Constraints that apply to every part

- **Phone editing cost (8b).** `extrudeRoom`, `ceilingFaces` (lowest wins over up to 64 areas), validation and the
  stairwell cut recompute from the room on every change. A pointer move must **not** run them: dragging shows a
  lightweight preview (outline and labels), the full rebuild runs on release or throttled to 10 Hz, and the budget is
  measured on the test phone (target: drag at ≥ 30 fps in a room with 32 + 64 areas). Orbit and drag conflict in 3D,
  so editing is in the 2D plan by default.
- **Named walls.** Every distance label names its wall ("Pencere duvarından 120 cm"). LV-4m's step picker shows cm
  from the nearest **corner** (that is why the owner could not tell which wall); it changes in 8b.
- **No schema version bump.** Everything is additive JSON (`SCHEMA_VERSION` stays 1). A new **scene** field gets a
  scene capability key and flag (`SCENE_CAPABILITIES` pattern); room fields share **one** compatibility marker for
  LV-4 and LV-5b (not one per spec).
- **Migrations.** None while all data is JSON. A new product kind or table must sort after
  `20261113120000_capture_evidence`, and its timestamp is agreed with M9-4's (room match runs, product image vectors).
- **Re-anchoring.** Any zone polygon moves with `shiftIntoNewFrame` / re-anchoring like room polygons, with a test
  per carrier (room fields and scene fields).

## 6. Review record (rev 1 → rev 2, M9 architect review)

Accepted in full unless noted. 1 room fact vs design choice → ADR-1 (§4.1). 2 several floor steps cannot be drawn
with `split` → multi-step semantics in 8a (§3). 3 preset rows in the list → grouping on the area (§4.2). 4 overlap
with CV2-23 → ownership split (8d list). 5 frame needs a profile → §4.3. 6 one placement resolver → §7. 7 phone
cost, named walls → §5. 8 custom wall ignores what exists → §4.4. 9 skylight host → §4.5. 10 markers → §5. 11 frame
shift → §5. 12 migrations → §5. 13 docs drift → LV-00 updated. 14 free colours have no carrier → §4.6.

## 8. Cost and ownership

- Model/engine/API/web for 8a–8h are editor work (RoomPlan window owns the editor store and placement; M9 owns the
  detector/demo; Katalog v2 owns finishes and CV2-23 ceiling types). This window writes the specs and builds the
  scan-facing parts. Each of 8a–8h gets its own spec with architect review before code, as for LV-1…LV-7.
- Rough size: 8c small; 8a, 8h medium; 8b large; 8d–8g each medium to large and shared with Katalog.
