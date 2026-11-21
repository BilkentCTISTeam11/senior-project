# P3 — from room to building: owner vision and design principles

Status: draft, 2026-10-29. Written from the owner's messages in the RoomPlan window. It records the goal and the
design principles; specs come later, one per phase. It builds on [P3-multi-room-draft.md](P3-multi-room-draft.md),
whose open team decisions still stand. Owner-facing presentation (Turkish, illustrative):
https://claude.ai/artifact/VvG1xhLaRL9SKU7h591nCv

**Status update, 2026-11-10:** P3-0, P3-1, P3-2 (except P3-2d), P3-3a–c and P3-6a–h are built and committed on
`feature/p3-0-home-model` (pushed to origin as a backup on 2026-11-10; no PR). P3-3d, P3-3e, P3-4, P3-5, P3-7, P3-8 and
P3-9 are not built. Per-phase status is in the table in §8, the decisions in §9, and the open items with an owner each in
[P3-open-items.md](P3-open-items.md). The goal and principles below are unchanged.

## 1. Goal (owner, 2026-10-29)
- **Today:** the user designs one room.
- **Homes and floors:** separately scanned closed rooms combine into a whole flat, or into one floor of a villa,
  corridors and other spaces included. Example: the owner scans every room of a 4+1 flat and gets the whole flat.
- **Levels:** stairs connect the floors.
- **Buildings:** later, several homes combine into an apartment block or residence, and shops combine into a mall,
  as in a developer's project.
- **Room boundaries:**
  - doors define where one room ends;
  - interior walls inside a room must not split it into rooms;
  - an open kitchen or a corner separated by a short partition is recognised and judged as a room or not;
  - stairs are recognised by their own logic during the scan.
- **Adaptive system:** villas vary in rooms, corridors and how the stair rises. The system adapts to the building
  instead of assuming a layout (§3).
- **Onboarding:** the start shows the floor plan of the room, the home and the building (§5).
- **Robustness:** it must work in complex buildings, homes and rooms. The owner expects to get there with:
  - more trained models;
  - more optimisation and testing;
  - more products in the catalogue.
- **Architecture practice:** the work and conventions architects use are integrated (§6).
- **Exterior:** the building is shown as a good-looking 3D model, as if a city or living area surrounded it (§7).
- **Two audiences:** a simple path for customers and an advanced path for architects, on the same data.
- **Performance:** large structures must stay smooth on one person's computer or phone. Building view does not
  render room interiors. Room view does not render the building (§4).
- **RoomPlan limits:** how many rooms one session can hold is unknown. It is measured, not assumed (P3-1).

## 2. What the code assumes today (verified 2026-10-29)
- **Room document:** `RoomDocument` holds one floor polygon, one `ceilingHeight` and at most 150 captured objects
  (`packages/scene-schema/src/index.ts`).
- **Designs:** a `Design` belongs to one room (`Design.roomId`, `apps/api/prisma/schema.prisma`).
- **Editor:** the web editor renders one room per scene. The phone opens it in a WebView.
- **Onboarding** (M3-01):
  - an introduction plus three routes: capture, configurator, templates;
  - flags `onboardingSeen` (web) and `onboardingSeenMobile`;
  - a floor plan drawing exists on web (`apps/web/src/rooms/FloorPlanSvg.tsx`).

## 3. Adaptive structure: design principles
The model describes what was found, not a fixed home type.

1. **Spaces form a graph.**
   - Nodes are spaces: room, corridor, hall, stair hall, shop and so on.
   - Edges are connections: door, open passage, stair, ramp, lift.
   - Corridors are ordinary spaces.
   - Nothing assumes rectangles, a central corridor or a fixed room count.
2. **Elevation belongs to the space, not only to the level.**
   - Each space keeps its own floor elevation and height.
   - A level is a named group with a nominal elevation.
   - This covers split levels, sunken living rooms (M8-11 raised areas), mezzanines and half-landings.
3. **Vertical voids are first-class.**
   - Double-height spaces (gallery) and stairwells are voids on the upper level, linked to the space or stair that
     causes them.
4. **The stair is a parametric element, not a box.**
   - Type: straight, L, U, winder, spiral, open (in a living room, no stair hall).
   - Geometry: path, width, step count, riser and tread, landings.
   - Its start and end spaces are recorded.
   - The scan gives a first guess (RoomPlan reports stairs as an object). The user corrects it from presets and
     handles.
   - Validation warns on implausible values. Regulation values are added in the architecture phase.
5. **Boundaries are inferred, then confirmed.**
   - A door separates spaces. A wide opening without a door suggests one space with two zones.
   - A short or partial wall becomes a structure (M8-10), not a boundary.
   - RoomPlan section labels name zones.
   - When the rules disagree, the app asks: "Is this a separate room?" An architect can override.
6. **The capture flow follows the building.**
   - The app asks as the scan goes on: next room, next floor, taking the stairs.
   - A predefined home template does not drive the flow.
   - Every finished room is saved at once.
   - Sessions can resume (relocalisation, or snapping two rooms at a shared door).
7. **Robustness comes from a test corpus.**
   - A growing set of real layouts serves as golden fixtures, the way M7-06i did for single rooms: flat, villa,
     duplex, open plan, split level, unusual stairs.
   - Fixtures hold geometry only (RoomPlan JSON), from homes whose owners agreed.
   - Each phase must pass the whole corpus.
8. **Models.**
   - Detector and classifier work (stairs, door types, items) follows the owner's own training track in the
     labelling window, under decision 17: training data stays on `ai-server` and never mixes with user data.
   - Using customer scans for training would need its own consent and legal review. It is not assumed.

## 4. Performance: what you see is what loads
- **Building view:**
  - merged exterior shells only;
  - interiors are not downloaded.
- **Level view:**
  - that level's walls, with items as proxies;
  - other levels ghosted or absent.
- **Room view:**
  - full models only for that room and the rooms visible through its doors and openings (portal culling);
  - a door is both a boundary and a portal.
- **Data:** stored and fetched per space. A building is never one large document, so today's 100 kB body limit stays
  per space.
- **Repeats:** repeated products are instanced.
- **Phone budget:** the current WebView budget (30 fps in Low Power Mode) is the floor.

## 5. Onboarding with floor plans
- The start screens show floor plans at three scales: room, home (all levels) and building.
- The plan doubles as navigation: tap a room to open it, tap a level to see it.
- My Rooms lists homes with plan thumbnails. A single room stays a one-room home.
- Templates include home plans (for example 2+1, 3+1, villa) next to room templates.
- `FloorPlanSvg` on web is the starting point. The phone needs a native or shared plan renderer.
- The M3-01 rules stay unless the owner changes them:
  - once per client;
  - skippable;
  - no disabled capture control on devices without LiDAR.

## 6. Architecture practice (architect path)
Candidates, ordered in the phase specs:
- **Plan drawing conventions:**
  - wall hatching and thickness;
  - door swing arcs and window symbols;
  - dimension chains;
  - level (kot) marks;
  - north arrow and scale (1:50, 1:100).
- **Area tables:** net and gross area per room and per unit.
- **Drawings:** sections and elevations generated from the model.
- **Model:**
  - wall types and layers;
  - a structural grid (axes);
  - real wall thickness between rooms (today walls are a fixed 10 cm drawn outward).
- **Export:** PDF; DXF; IFC for BIM.
- **Licences:** checked before any library is added. No GPL/AGPL in the shipped app, so IfcOpenShell (LGPL) and
  similar need review. web-ifc is MPL-2.0.

## 7. Exterior and surroundings
- **The envelope** comes from the levels:
  - footprint union per level;
  - facade openings from the scanned windows and doors;
  - roof type chosen by the user;
  - facade materials.
- **Surroundings:**
  - a stylised plot, landscape and neighbouring buildings, so the building sits in a living area.
  - Real city context from open map data (for example OpenStreetMap, ODbL) needs a licence check.
  - A real location is personal data under KVKK.
  - Default: generic surroundings with no address. Real context only on request (for example architect projects).
- **Rendering:** the exterior follows §4. Entering the building drops the city; the city is a low-detail backdrop.

## 8. Phases (proposed; each is spec → architect review → implement → review → phone test)
Status as of 2026-11-10 (done = built, committed, and the owner's phone test passed where one was run).
| Phase | Content | Status |
|---|---|---|
| P3-0 | Data model: home / level / space graph with per-space elevation and connections ([spec](P3-0-home-model.md)); building/unit/voids are additive later. Today's rooms become one-room homes | **Done** (`90d8d1b7`). `HomeVoid` is not built |
| P3-1 | Measurement spike on the owner's home: rooms per session, drift, thermal. Nothing leaves the phone | **Done**: probe and runs 1–3 ([results](P3-1-results.md)). The P3-1c exterior probe is built; no run result is recorded |
| P3-2 | Multi-room capture (one session, `StructureBuilder`), save per room, door matching | **Partly.** Done: 2a–c, 2e, 2f0–f8, 2g a/b/c/f/g/h/i, 2h, 2i, 2k, 2l. Not built: 2d (validation doc), 2g-d (home door matching), 2g-e (web plan and kind label). Room quota: a home counts as one unit, 30 rooms per home ([P3-quota-home.md](P3-quota-home.md), 2026-11-10) |
| P3-3 | Home view: 2D plan and 3D dollhouse on phone and web; **plan-based onboarding** and My Rooms | **Partly.** Done: 3a (phone plan), 3b (web home page), 3c (dollhouse, web and phone), 3e (home overview: outside → level → room → editor, [spec](P3-3e-home-overview.md), owner decision 2026-11-10; furniture boxes e3 not built). Not built: 3d (manual placement) |
| P3-4 | Open plan, zones, partitions, "separate room?" | Not started |
| P3-5 | Resume later: relocalisation or snap at a shared door | Not started |
| P3-6 | Levels and parametric stairs, voids, split levels (villa, duplex) | **Partly.** Done: 6a–h (stairs: straight, L, U, winders, spiral, helical; railings; stairwell opening; regulation check; live 3D preview; editor feedback). Not built: seeding a stair from the scan, double-height voids (`HomeVoid`) |
| P3-7 | Home-wide design (items across rooms) with the web editor team | Not started |
| P3-8 | Buildings and units: copy a level, apartment block, mall; architect path (§6) | Not started; the P3-8 spec is not written |
| P3-9 | Exterior envelope and surroundings (§7) | Not started (the P3-1c probe is its first step) |

The golden corridor corpus (§3.7) and the performance budget (§4) are acceptance gates from P3-2 onwards. As of
2026-11-10 neither gate is met: there is no golden corpus of real multi-room scans and no performance budget check
(see [P3-open-items.md](P3-open-items.md)).

## 9. Decisions
### Still open (2026-11-10)
- **6. Image models.** Whether image models (SAM 3D) wait for M9's legal review. CON-12 applies.

### Decided
- **7. Onboarding scope (owner, 2026-11-10):** neither introduction screens nor create-a-room routes: P3-3e is the home
  overview from the owner's reference video, outside → level → room → editor ([P3-3e-home-overview.md](P3-3e-home-overview.md)).
- **Room quota Q-A (owner, 2026-11-10):** a home counts as one unit, up to 30 rooms per home ([P3-quota-home.md](P3-quota-home.md)).

Questions 1–5 and 8 were put to the owner in the presentation and decided on 2026-11-04; each outcome is in the
"Decided (owner, 2026-11-04)" block below.
1. Design scope: per room or per home. **Decided: all scopes.**
2. Who scans a building: each owner their own flat, or a developer or architect the whole building. **Decided:
   buildings from the outside only; each home from its own scan.**
3. The architect's first output: plan PDF, DXF or IFC. **Decided as a proposal: DXF first, with a PDF made from it;
   IFC later.**
4. Whether resuming across days is required for the first release. **Decided: wanted, unless it makes the work much
   harder.**
5. Who owns the multi-room web editor: the editor team or this window. **Decided: the RoomPlan window.**
8. Surroundings (from §7): generic only, or real map context as an opt-in. Licence and KVKK apply. **Decided
   (2026-11-04): navigation zooms in rather than walking; the facade and its surroundings are shown; the view from a
   window must look real but stay light.** The decided block does not say whether real map context is an opt-in, so
   that part of the question is not settled.

Decided (owner, 2026-10-30):
- **Resume map (Q-C in P3-0 §8):** the phone's room map (ARWorldMap) may be stored so a scan can resume later.
  - It stays on the device by default; details are in P3-5.
- **Garden and outdoor spaces:** the garden should be part of the home (`SpaceKind.OUTDOOR` already exists). RoomPlan
  targets interiors, so the P3-1 garden trial decides between RoomPlan and another method.
  - Candidates: plane detection, or tracing the boundary on the plan.
  - Owner's home for the measurements: 4 storeys, 4+2, 4 bathrooms, a storage room and a garden.

Decided (owner, 2026-10-31):
- **Interior and exterior are both captured.**
  - A customer must be able to capture the home, the garden and the exterior without gaps.
  - The order is free: outside then inside, or inside then outside.
  - Reference: the owner's vision video `P3-villa-odadan-binaya.mp4` (Drive Senior-Project/startup-studio). It shows an
    exterior walk that yields facade lengths, storey count, height, facade material labels, pool and garden, then a
    RoomPlan interior scan placed inside the building.
- **The garden is not captured with RoomPlan.** Run 2 confirmed that RoomPlan cannot capture open areas.
- **Exterior method:** ARKit world tracking in the same session, without RoomPlan.
  - The walked path and vertical facade planes give the footprint.
  - A tap at the roof edge gives the height.
  - Corner taps outline the garden, pool and car port.
  - The exterior footprint then constrains interior placement and storey heights.
  - Material labels only, no images or meshes (CON-12); material recognition is M9 work.
- **Order of work:**
  1. P3-1c exterior capture probe on the owner's home, with tape checks on one reachable facade and the balcony
     overhang.
  2. If it holds, an exterior step in the home capture (P3-9 brought forward).
  3. Drawing the boundary on the plan stays as the fallback.

Decided (owner, 2026-11-04):
- **Building scans (decision 2).** Buildings (apartment blocks, residences, malls) are captured from the **outside
  only**: the facade and the surroundings. Their common interior areas are not scanned. Each home inside comes from
  its own home scan.
- **Design scope (decision 1).** All scopes are supported:
  - a single room;
  - several rooms together;
  - a whole home, including every room on every floor.
- **Resume later (decision 4).** Wanted in the first release, unless it makes the work much harder (P3-5).
- **Navigation and surroundings (decision 8).** Navigation zooms in rather than walking:
  - building → flat → room;
  - villa → floor → room.

  Walking inside an apartment building is out. Walking is allowed for villas, because of the garden and outdoor
  areas.
- **Window view.** The view from a window must look real, but stay lightweight to render.
- **What is shown outside.** The building's facade and its surroundings.
- **Balconies are required.** Someone stepping onto the balcony, or looking out from an upper residence floor, should
  be able to say "this is my home".
- **Architect output (decision 3).** The owner asked for the decision to be taken from an architect's point of view.
  The proposal is recorded here and in `docs/agents/building-architect.md`; the P3-8 doc is not written yet:
  - DXF plans first, with a PDF sheet made from them;
  - IFC later.
- **Multi-room web editor (decision 5).** The RoomPlan window owns it (owner, 2026-11-04).
- **What can be edited.** Room designs stay editable, at every scope: one room, several rooms, or the whole home. The
  villa and building views are **display only**, but they can be rotated and zoomed in the 3D world, the same way a
  room can.
- **Stress test.** Large homes and buildings will be stress-tested separately (performance budget, §4).
- **Architect and interior-architect agents.** These are written for reviews in `docs/agents/`
  (`building-architect.md`, `interior-architect.md`).
  - The in-app AI assistant (Haiku) may use a condensed form of them.
  - That work is handed to the AI window and needs the owner's go there.

## Owner decisions 2026-11-16 (after the third review, asked in the RoomPlan window)
1. **"Ayrı ayrı ölçüm" = a separate capture step per area.** The phone gets "Dış cephe", "Giriş/antre" and "Teras/bahçe" steps next to rooms; each
   is captured on its own and stays in the home with its own name and area. CORRECTION (owner, 2026-11-16): as decided on 2026-10-31,
   the garden, terraces and the exterior are captured with ARKit world tracking (corner taps), NOT RoomPlan; only the entrance (Giriş) is a RoomPlan room. The ARKit steps wait
   for the P3-1c exterior walk. (The 2026-11-15 reading in P3-4, "open indoor areas scanned separately and merged as zones", was too narrow.)
2. **Walking in villas.** A villa (one dwelling over several levels) can be walked room to room and up the stairs; flats keep zoom. A new P3-7 slice.
3. **Building exterior from the unit boxes now.** The P3-9 envelope and surroundings are applied to buildings (roof, facade, plot, trees, road)
   from the placed units without a scan; the exterior capture corrects it later.
4. **Next big build without the owner:** P3-7 S1-S4 (home design sets, scope, cost).
Review 3 also recorded these gaps, not yet planned: two audiences (simple customer / advanced architect) nowhere in a spec; architect output is
DXF only (no sheet, dimension chains, sections, IFC); balconies only on web behind `?exterior=1`; no home-plan templates for onboarding.
