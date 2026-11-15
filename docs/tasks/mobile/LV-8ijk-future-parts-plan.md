# LV-8i / LV-8j / LV-8k — render lighting, sloped roof, wall thickness (plans, not specs)

Status: plan rev 1, 2026-11-15. Created from the owner's answers on the skylight spec (2026-11-14/15): "ben render yapacak
olursam bütün ışıklandırmaların çalışmasını isterim, bir de ileride çatı da bulunacak ise eğimli çatılarda da bunu
koyabilmesi gerekir", and "daha derin [niş] olsun". Nothing here is approved for coding. Each part needs the owner's
decision below, then its own spec and architect review (the workflow of LV-1…LV-8g).

## What exists today (verified in the 8g work)

- Lighting is **faked**: a flat background colour, one directional sun with an on-demand shadow map, and per-opening
  `RectAreaLight` window fills from a fixed bucket (0/2/4 slots, 2 on touch). No light transport: no bounce, no sky
  light through openings, RectAreaLights cast no shadow. A sealed room is lit by a low ambient base.
- The skylight (8g) adds a throwaway gradient sky card, a sun patch from the existing shadow map and one fill light
  that reuses the `WindowFillLight` shape. It is the interim, isolated in one component.
- Rooms have a flat top (ceiling slab, 10 cm shell around the authored polygon) and no roof model. Walls are the
  authored polygon plus a 10 cm shell body (`WALL_THICKNESS` in `extrude.ts`), no per-wall thickness.

## LV-8i — render lighting (all lights work in a render)

Owner goal: when he produces a render, every light source works (windows, skylights, ceiling spots, lamps, LED strips)
with believable shadows and bounce.

**Decision needed first (owner):** where does "render" happen?
1. **Real-time path** (the editor's three.js view): baked or screen-space global illumination, shadowed area lights,
   light probes. Works on the phone WebView only within a tight budget; honest limit: approximate bounce.
2. **Separate render path** (a "Render" button that produces an image): a path tracer (browser WebGPU/WebGL path
   tracing, or a server render job on the AI box/cloud). Real light transport; cost per render, queue, and the
   privacy/consent rule for room data leaving the device. A paid cloud renderer needs his explicit OK (no unrequested
   paid services).
3. **Both:** real-time preview + a path-traced final.

**Work packages after the decision:** a light inventory (every product with light: spots, linear lights, lamps,
windows, skylights) with photometric data (lumen, colour temperature, beam angle); the light-source abstraction the
interim skylight already reuses (`WindowFillLight`); shadow policy; materials (roughness/emission); a render quality
and time budget per device; export/share of the render; tests with reference scenes.
**Dependencies:** Katalog v2 for lamp photometric fields; M9 (renders of detected scenes); RoomPlan (exterior sun/sky).
**Not blocked by other LV parts.** The interim sky card is deleted by this part.

## LV-8j — sloped roof

Owner goal: when the building has a roof, skylights (and later dormers) can sit on sloped roof planes.

**Prerequisite:** a roof model that does not exist: planes (ridge, hips, eaves) above the top storey, derived from the
home/building model. Today a room's top is flat.
**Work packages:** roof schema (home-level, not room-level) and its derivation or manual drawing; roof plane geometry
and roof-plane skylights (`CEILING_OPENING.roofPlaneId`, already reserved by 8g-1; `host: 'ROOF'` generalised from the
flat case: the opening polygon is projected onto the plane); attic ceilings under sloped roofs (the LV-5e sloped ceiling
is the room-side counterpart); light (8i) through a tilted pane; headroom rules under slopes; cost.
**Dependencies:** RoomPlan P3 (HomeSpace/HomeLevel, building shell), LV-8k (wall tops/eaves), Katalog (roof windows).
**Decision needed (owner):** roofs are drawn by hand, derived from the scan/exterior, or both; which roof types first
(gable, hip, mono-pitch).

## LV-8k — wall thickness

Owner goal: deeper niches than 8 cm (and linings, exact net areas) — "daha derin olsun".

**Today:** the room polygon is the inner face of the walls; the walls are a 10 cm shell grown outward
(`extrude.ts:40`). The niche cap is a function (`nicheMax(room, wallIndex)` = body − 0.02 m = 0.08), so only that function
changes.
**Work packages:** per-wall thickness in the room document (additive: `RoomWallSchema` gets `thickness?`; default = today's
10 cm; scan-derived values only when measured); wall body geometry with variable thickness in `extrude` (the shell,
openings reveals, corners where thicknesses differ); every reader of the outer wall line (`stairSolidObstacles`,
`homeDollhouse`/overview, exterior view, plan drawing, share/export, wall coincidence/skirting profile, AI layout wall
distances); `nicheMax` and linings use it; net/gross areas; capture: RoomPlan reports wall thickness? (unverified:
RoomPlan's `Surface` has no thickness; a measured value would come from the user or LV depth, later).
**Dependencies:** touches RoomPlan's overview/dollhouse (their rewrite branch), Katalog skirting spans, M9 layout; needs a
migration-free additive schema and a long review.
**Decision needed (owner):** is a per-wall thickness typed by the user enough (e.g. "bu duvar 25 cm"), or must it come
from the scan? Which first: niches deeper than 8 cm, or exact net areas?

## Proposed order (after the owner's decisions)

1. LV-8k (smallest, unlocks deep niches), 2. LV-8i decision then build, 3. LV-8j after RoomPlan P3 delivers the shell.
Each as a spec with architect review before code. ETA is not given: 8i depends on the renderer decision.

## Questions for the owner (answer in the kot-plan window)

1. Render: real-time only, a separate render path, or both? May a paid cloud renderer be considered later (his OK needed)?
2. Roof: drawn by hand, derived, or both; which roof types first?
3. Wall thickness: typed per wall by the user first? Which comes first: deeper niches or exact net areas?
