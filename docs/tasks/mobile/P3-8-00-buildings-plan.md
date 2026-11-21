# P3-8 — Buildings, units and the architect's output (plan)

Status: plan, rev 2, 2026-11-14. Umbrella for P3-8; the parts are specified one by one. Parent:
[P3-00-vision.md](P3-00-vision.md) §1, §4, §6, §8, §9. Written by the RoomPlan window at the owner's request ("Evet
başla", 2026-11-14) as the first of the not-started P3 phases. Rev 1 of the three documents was reviewed by a software
architect and a building architect; rev 2 applies both (records in P3-8a §12 and P3-8c §11).

**Audience.** Completed buildings whose units have been scanned: an owner with several flats, an architect or a
developer documenting a finished building. An unbuilt development has no scans and is out of scope.

## 1. What P3-8 covers

Vision §8 lists P3-8 as "Buildings and units: copy a level, apartment block, mall; architect path (§6)". That is four
different things. They are split:

| Part | Content | Spec | Depends on |
|---|---|---|---|
| **P3-8a** | Building model: a building with its own levels, homes as its units (flat, shop, …), the **unit schedule**, placing a home in a building by hand, the building view (display only); web first | [P3-8a-building-model.md](P3-8a-building-model.md) | P3-0, P3-3d (placement), owner decisions §3 |
| **P3-8b** | Copy a level: a typical floor repeated (apartment block), or a level copied inside a villa | stub, §4 | P3-8a, the quota decision |
| **P3-8c** | Architect output: **8c-1** one drawing model and a DXF per level of a home plus a net area table (web); 8c-2 the sheet (SVG/PDF, title block, north arrow); 8c-3 phone delivery, fixtures, dimensions | [P3-8c-plan-export.md](P3-8c-plan-export.md) | none of 8a/8b; the PDF route comes back at 8c-2 |
| **P3-8d** | IFC4 export | stub, §4 | P3-8c, a licence-checked writer |

P3-8c does not need buildings: it exports a home's levels and is useful on its own (an as-built survey draft of one
flat). It is built first. P3-8a is the larger change. After P3-8a is in use, P3-8b (typical floor) moves up: the
reviews expect a developer to ask for the unit schedule and the typical floor first.

A mall is not a separate part: it is a building whose units are shops (P3-8a, unit kind).

## 2. What is already decided (owner)

- **Who scans a building (2026-11-04, decision 2):** buildings are captured from the **outside only**, the facade and
  the surroundings. Common interior areas are not scanned. Each home inside comes from its own home scan.
- **Navigation (decision 8):** building → flat → room, villa → floor → room, by zooming in, not walking. Walking inside
  an apartment building is out.
- **What can be edited:** room designs, at every scope. The villa and building views are **display only** (rotate and
  zoom).
- **Architect output (decision 3, proposal):** DXF first, a PDF made from it; IFC later.
- **Performance (vision §4):** the building view loads shells only, never room interiors; data stays per space; the
  100 kB body limit stays per space.
- **Quota (2026-11-10):** a home is one unit, up to 30 rooms per home ([P3-quota-home.md](P3-quota-home.md)).
- **Long-term fit recorded in P3-0** (`P3-0-home-model.md` §3, "Long-term fit"): a `Building` owns building levels,
  `HomeLevel` gains an optional `buildingLevelId`, `Home` acts as the unit; additive.

## 3. Owner decisions P3-8 needs (with a recommendation each)

**Decided by the owner, 2026-11-14** (answers to the five questions below, in the RoomPlan window: "1. öneri, 2. evet,
3. olur, 4. tamam, 5. olur"):
1. One owner for a building and every home in it (option A). Joining another user's building is a later phase.
2. A building counts as one unit; at most 50 homes per building; no buildings on the free plan.
3. "Copy a level" is decided after P3-8a is in use; P3-8b stays a stub.
4. An optional north angle per home and per building, set by the user on the plan; no address or coordinates.
5. No PDF library in the app: the web sheet uses the browser's own print-to-PDF. On the phone `expo-print` needs a native
   module and a dev-client rebuild; that rebuild is confirmed with the owner when the phone part of P3-8c is built. This
   is **not final**: at 8c-2 the owner is asked again with a concrete comparison (guaranteed A3 size, CI-testable output,
   an MIT PDF library with an embedded Turkish font).

Quota and numbers, confirmed by the owner on 2026-11-14 after seeing that one building can hold up to 50 homes × 30
rooms = 1 500 rooms: a building counts as **one unit**; premium plans may open **3 buildings**; the free plan none.

The original questions and recommendations follow.

1. **Who owns a building and its homes.** `Home.userId` is one owner, and "room owner = home owner" holds (P3-0).
   - Option A (recommended for v1): **one owner** for the building and every home in it. Fits an architect or a
     developer working on their own project, and an owner who has several flats. Nothing of another user is ever shown.
   - Option B: each flat owner **joins** a building another user created. Needs invitations, consent, a rule for what a
     neighbour may see (plans of other flats are personal data under KVKK), and leaving a building. Large; later.
   - Recommendation: A now, B as its own phase after a team and legal look.
2. **Quota for a building.** A building of 8 flats × 30 rooms is 240 rooms. Recommendation: a building counts as one
   unit like a home (no extra unit), with a cap of homes per building (proposal 50) and the 30-room cap per home
   unchanged; the free plan gets no buildings. The owner sets the numbers.
3. **What "copy a level" means first.** An apartment block's typical floor (the same flat on floors 2–8), or copying a
   level inside a villa. They behave differently: a copy duplicates `Room` rows (quota, storage), an instance would
   point to one flat (no copies, but edits apply to all). Recommendation: decide after P3-8a is in use; P3-8b stays a
   stub until then.
4. **North and location.** A plan sheet carries a north arrow (vision §6, `building-architect.md`). The model has no
   orientation, and a real address is personal data. Recommendation: an optional north angle per home (and per
   building) that the user sets on the plan; no address, no coordinates. Without it the sheet omits the arrow.
5. **PDF route** (P3-8c §6): where the PDF sheet is made. Recommendation in P3-8c.

## 4. Stubs

**P3-8b, copy a level.** After decision 3. Questions to answer then: copy or instance; what happens to stairs whose
upper or lower space is on the copied level; a copied level's designs; the quota; undo.

**P3-8d, IFC4.** After P3-8c is in use. `IfcBuildingStorey` from levels, `IfcSpace` with net areas, `IfcWall` (not
the deprecated `IfcWallStandardCase`), `IfcDoor`, `IfcWindow`, `IfcStair` from the parametric stairs. Writer: only a
licence-clean one (web-ifc is MPL-2.0; IfcOpenShell is LGPL and needs review; no GPL/AGPL in the shipped app).

## 5. What P3-8 does not do

- It does not place separately scanned homes into a building automatically. Nothing in the scans relates flat A to
  flat B. Placement is by hand (P3-8a), and later constrained by the exterior footprint (P3-9).
- It does not draw a facade. The building envelope is P3-9, whose first step (the P3-1c exterior probe) has not been
  run. Until then the building view shows the units' footprints stacked per building level, nothing invented.
- It does not scan common areas (owner decision 2).
- Sections and elevations (vision §6, "Drawings") are not in P3-8c v1; they come after plans are in use.

## 6. Order of work

1. P3-8c-1 (drawing model, DXF, net area table, web): independent, smallest, immediately useful.
2. P3-8a (building model and unit schedule, web first); the owner set 3 buildings per premium plan (§3).
3. P3-8c-2 (sheet), then P3-8b once its decision is taken, then P3-8c-3 and P3-8d.

Quota note for the owner (P3-8a §8): "a building counts as one unit" means one building of 50 homes × 30 rooms is a
single unit; the 50-home and 30-room caps bound it.

Each part: spec → software-architect and building-architect review → build with Sonnet sub-agents → review → owner
test (phone test page) → PR on the owner's go.

## Owner decision 2026-11-16: building exterior from the unit boxes
Apply the P3-9 envelope (roof on the highest occupied level, facade skin, plot, trees, road) to a building from its placed units, without a scan.
`Building.exterior` (settings like `homes.exterior`) is added when built; the exterior capture (P3-1c walk) corrects it later.
