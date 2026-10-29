# AI-03 — Deterministic relation-based layout solver

Status: implementation spec; no implementation or verification run in this task.

Approved source: `docs/tasks/ai/AI-00-plan.md`, especially owner decision 5 at line 210.
Can be implemented independently with fixture geometry; production integration uses AI-02's trusted
catalogue geometry and the orchestration layer's selected products. All paths and existing signatures
below were checked in this worktree on 2026-10-29.
Names explicitly labelled **new** are proposed APIs, not existing functions.

## Goal and scope

Implement a bounded, deterministic, pure TypeScript solver in **new**
`packages/scene-engine/src/layout/`. It translates semantic relations into a proposal without DB,
network, LLM, renderer, random numbers, clock reads or persistence. Same inputs produce the same
items, diagnostics and ordering. Coordinates are metres, XZ floor plane, Y up, rotation in radians.

In scope: selected object placements, existing obstacles, room geometry, curtain rail additions,
fixture budget diagnostics and explicit unplaced reasons. Preserve supplied material and opening
finishes. Out of scope: product selection, budget substitution, creating/changing rooms or openings,
material selection, HTTP endpoints, editor undo/apply UI, provider calls and AI-04's second semantic
repair request. A caller may invoke the solver once more with revised relations; the solver itself
does not ask an LLM or repeatedly retry an impossible arrangement.

## Verified integration points

| Existing source | Signature / contract to reuse |
| --- | --- |
| `packages/scene-schema/src/index.ts:194` | `RoomDocumentSchema`; room has no document id. `SceneDocument.roomId` supplies the reference. |
| `packages/scene-schema/src/index.ts:239` | `PlacedItemSchema`: id, productId, variantId, positive assetVersion, position, rotationY, anchor, optional wallIndex/parentItemId, origin. No item scaling. |
| `packages/scene-schema/src/index.ts:419` | `SceneDocumentSchema`; `curtainRails` is a scene field, separate from items. |
| `packages/scene-engine/src/productDims.ts:45` | `productDimsOf(source: ProductDimsSource): ProductDims`; use trusted asset bounds and server-derived support/recess fields, not dimensions invented by the LLM. |
| `packages/scene-engine/src/validation.ts:200` | `footprintOf(item: SceneDocument['items'][number], dims: ProductDims, polygon: readonly Vec2[]): Footprint`. |
| `packages/scene-engine/src/snap.ts:33` | `snapFootprintToWalls(footprint: Footprint, polygon: readonly Vec2[], threshold = SNAP_THRESHOLD, context?: OpeningSnapContext, extraWalls: readonly WallSegment[] = []): {cx: number; cz: number; walls: number[]}`. Context carries openings, y, height, optional heightMap. |
| `packages/scene-engine/src/wallMount.ts:49` | `nearestMountWall(walls: readonly WallSegment[], centre: Vec2, back: Vec2, width: number): WallSegment \| null`. |
| `packages/scene-engine/src/wallMount.ts:75` | `wallMountPoint(wall: WallSegment, along: number, size: {width: number; depth: number}): {x: number; z: number}`. |
| `packages/scene-engine/src/mountRules.ts:151` | `defaultWallMountHeight(categorySlug: string \| undefined, productHeight: number, ceilingHeight: number): number`; returned Y is bottom height. |
| `packages/scene-engine/src/surfacePlacement.ts:69` | `surfaceSpot(host: PlacedItem, hostDims: ProductDims, guest: PlacedItem, guestDims: ProductDims, polygon: readonly Vec2[], rotationY = placedItemRotationY(host, polygon)): SurfaceSpot \| null`; result is `{hostId, position, rotationY}`. |
| `packages/scene-engine/src/curtainRails.ts:17` | `railForWindow(opening: Pick<RoomOpening, 'wallIndex' \| 'offset' \| 'width' \| 'sillHeight' \| 'height'>, wall: Pick<WallSegment, 'length'>, ceilingHeight: number, id: string): CurtainRail`. |
| `packages/scene-engine/src/curtainRails.ts:71` | `curtainOnRail(rail, wall: Pick<WallSegment, 'start' \| 'dir' \| 'inwardNormal'>, along: number, height: number): {x: number; y: number; z: number; along: number}`. |
| `packages/scene-engine/src/openings.ts:54` | `findFreeOffsetOnWall(existing: readonly WallSpan[], wallLength: number, width: number, margin = OPENING_END_MARGIN): number \| null`; returns opening start offset, not furniture centre. |
| `packages/scene-engine/src/validation.ts:214` | `validateScene(room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>, options: ValidationOptions = {}): ValidationResult`; `ok` means no BLOCK issues. |
| `packages/scene-engine/src/walkway.ts:24` | `walkwayClearance(polygon: readonly Vec2[], openings: readonly RoomOpening[], obstacles: readonly (readonly Vec2[])[], width: number): string[]`; returns unreachable opening ids. |
| `packages/scene-engine/src/lighting.ts:261` | `lightBudget(tier: DeviceTier): LightBudget`, tier is `desktop \| touch`. |
| `packages/scene-engine/src/lighting.ts:323` | `resolveFixtureLights(input: {room: RoomDocument; scene: SceneDocument; fixtures: ReadonlyMap<string, FixtureDims>; defaults?: {color?: string; intensity?: number}; budget: LightBudget}): ResolvedFixtureLight[]`. |

Supporting existing primitives: `wallsOf` at `polygon.ts:146`, `structureFaces` at
`structures.ts:64`, `structureCorners` at `structures.ts:43`, `footprintCorners` at `geometry.ts:34`,
`placedItemRotationY` at `geometry.ts:24`, `productKind` at `validation.ts:114`,
`isCapturedFloorObstacle` at `validation.ts:59`, `effectiveCapturedObjects` at `capturedEdits.ts:24`,
`floorElevationAt` at `raisedAreas.ts:63`, and `ceilingElevationAt` at `ceilingAreas.ts:150`.
Retain the validation module's obstacle selection and anchor/support semantics.
Existing compatibility helpers are `previousAnchorsOf(scene)` at
`packages/scene-engine/src/anchors.ts:70` and `previousSurfaceBindingsOf(scene)` at
`packages/scene-engine/src/surfaceBindings.ts:47`; DesignsService already passes both to validation
at `apps/api/src/rooms/designs.service.ts:437`.

## New files and public contract

- **New** `layout/relations.ts`: Zod schemas and cross-reference validation.
- **New** `layout/types.ts`: inputs, output, reasons and bounded configuration.
- **New** `layout/candidates.ts`: anchor-specific sample generation.
- **New** `layout/scoring.ts`: deterministic score components and stable tie breaking.
- **New** `layout/solve.ts`: dependency scheduling and greedy acceptance.
- **New** `layout/index.ts`: exports; export this directory from existing
  `packages/scene-engine/src/index.ts:1`.
- **New** `layout/relations.test.ts`, `layout/solve.test.ts`, `layout/fixtures.test.ts`.
- `packages/scene-engine/package.json`: declare a direct `zod` dependency at the same version already
  used by `packages/scene-schema/package.json` (currently 4.6.1); do not rely on a transitive import.
  This spec task installs nothing.

Proposed **new** `solveLayout(input: LayoutInput): LayoutResult`:

```ts
type LayoutInput = {
  room: RoomDocument;
  scene: SceneDocument;
  products: ReadonlyMap<string, ProductDims>;
  fixtures: ReadonlyMap<string, FixtureDims>;
  requests: Array<{
    itemId: string; productId: string; variantId: string | null;
    assetVersion: number; anchor: AnchorType;
  }>;
  relations: unknown; // parsed by LayoutRelationsSchema before generation
  allowMoveManual?: boolean; // defaults false; caller must obtain explicit user consent
  deviceTier?: 'desktop' | 'touch'; // defaults touch
};
type LayoutResult = {
  status: 'COMPLETE' | 'PARTIAL' | 'INVALID_INPUT' | 'BASELINE_BLOCKED';
  scene: SceneDocument; // proposed full scene, including any necessary rails
  placed: PlacedItem[]; // accepted requests, all origin:'AI'
  unplaced: Array<{itemId: string; reason: UnplacedReason; issueCodes: string[]}>;
  validation: ValidationResult;
  unreachableOpeningIds: string[];
  // INVALID_INPUT caused by relations: which request/relation each failure belongs to (else []).
  relationErrors: Array<{ code: string; itemId: string | null;
    requestIndex: number | null; relationIndex: number | null }>;
  litFixtureItemIds: string[];
  unlitFixtureItemIds: string[];
};
```

`UnplacedReason` is a **new** closed enum: `INVALID_RELATION`, `UNKNOWN_PRODUCT`,
`ANCHOR_NOT_ALLOWED`, `FIXED_ITEM`, `DEPENDENCY_UNPLACED`, `DEPENDENCY_CYCLE`,
`NO_SUPPORT`, `NO_WINDOW`, `NO_WALL`, `NO_FIT`, `BLOCKED`, `WALKWAY_BLOCKED`,
`SEARCH_LIMIT`, `BASELINE_BLOCKED`. Do not return raw model prompts or errors as reason strings.
A relation error is attributed to the request that caused it: that request gets the specific reason
(`NO_WINDOW`, `NO_SUPPORT` or `INVALID_RELATION`) and its own codes, every other request gets
`INVALID_RELATION` with code `RELATION_NOT_EVALUATED`; document-level problems (count, zone outside
the room) have `itemId`/indexes `null` and fail every request.
Require all input dimensions finite and positive, all request ids unique, valid positive asset
versions, and trusted allowed anchors; the caller constructs products with `productDimsOf`.
Do not mutate any map, room, scene, array or nested object passed to this function.

## Relations JSON and Zod contract

Use strict objects and bounded arrays. The following is the exact proposed schema shape; implement
it in `relations.ts` with `z.object(...).strict()` and `superRefine` for the semantic rules below:

```ts
const ItemId = z.string().min(1).max(128);
const WallIndex = z.number().int().nonnegative();
const Target = z.discriminatedUnion('type', [
  z.object({ type: z.literal('wall'), wallIndex: WallIndex }).strict(),
  z.object({ type: z.literal('item'), itemId: ItemId }).strict(),
  z.object({ type: z.literal('zone'), zoneId: ItemId }).strict(),
]);
const Relation = z.object({
  item: ItemId,
  against: z.object({ wallIndex: WallIndex }).strict().optional(),
  centeredOn: Target.optional(),
  facing: ItemId.optional(),
  beside: z.object({ itemId: ItemId, side: z.enum(['left', 'right']), // viewer-in-front, see below
    gapM: z.number().min(0).max(2).default(0.15) }).strict().optional(),
  under: z.array(ItemId).min(1).max(12).optional(),
  onWindow: ItemId.optional(),
  above: ItemId.optional(),
  onSurface: ItemId.optional(),
  zone: ItemId.optional(),
}).strict();
const LayoutRelationsSchema = z.object({
  zones: z.array(z.object({
    id: ItemId, polygon: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(3).max(16),
  }).strict()).max(12).default([]),
  items: z.array(Relation).max(64),
}).strict();
```

References are request/existing item ids, actual opening ids and zero-based indices into the input
room's polygon edges; reject plan shorthand such as `wall:2` or `opening:w1` at this boundary.
Each request has exactly one relation; no relations for unknown ids, duplicates or self references.
Validate zone ids uniquely and zone polygons as simple polygons contained in the floor. Every
referenced wall/opening/item/zone must exist. `onWindow` requires WINDOW; `onSurface` requires SURFACE
anchor and a trusted supporting host; `above` requires CEILING; `under` requires a floor rug under
`productKind`. `against` and wall `centeredOn` must name the same wall when combined. Reject
conflicting positional operators (`beside`, `under`, `onWindow`, `above`, `onSurface`) on one item;
`facing`, `zone` and compatible `centeredOn` are additional preferences. Do not silently coerce a
product's anchor to satisfy a relation.

`beside.side` is defined **from the viewer standing in front of the target item and looking at it**
(not from the point of view of someone using the item). An item's front is local +Z (`rotationY` 0), so
`right` is the target's local +X and, in world XZ with `rotationY = a`, the direction `(cos a, -sin a)`;
`left` is the opposite. Worked values for a target at (2, 2), width 1.0, a 0.5 wide neighbour and
`gapM` 0.1 (centre offset 0.85): `rotationY` 0 gives right (2.85, 2), left (1.15, 2); `rotationY` PI/2
gives right (2, 1.15), left (2, 2.85). The convention is in the JSDoc and `.describe()` of the schema
and is tested against these hand-computed coordinates (`solve.test.ts`, "beside left/right").

`onSurface`, `above`, `beside` and `under` establish placement dependencies. Position-centering on an
item also depends on that item. `facing` is a soft orientation preference: resolve immediately when
the target is placed; otherwise evaluate a bounded orientation pass after the target is placed,
retaining the old accepted placement if rotating it would break any invariant. This avoids a
mutual-facing dependency cycle. Hard cycles yield `DEPENDENCY_CYCLE` for their members and
`DEPENDENCY_UNPLACED` for dependent requests; independent requests can still succeed.

## Algorithm and invariants

1. Parse room/scene/relations, validate cross references and clone input. Default
   `allowMoveManual=false`. Existing items are fixed unless explicitly included among requests;
   an existing MANUAL item can only enter that movable set with `allowMoveManual=true`. Excluded
   items remain byte-for-byte unchanged, including origin, id, version and position. A request for
   a fixed MANUAL item is unplaced with `FIXED_ITEM`. Consent does not move every item implicitly.
   Captured furniture remains governed by existing captured-edit permissions and is never moved by
   this solver. A moved manual request is emitted as origin AI; undo/confirmation belongs to caller.
   Never drop an existing requested item when its relocation fails. Retain its original placement as
   an obstacle until testing that item's move; commit its replacement atomically only on acceptance.
   Otherwise restore it unchanged and report the request unplaced. A host with fixed SURFACE guests
   is also fixed unless all dependent guests are explicit movable requests with required consent.
   Move such a host/guest group atomically, validating the entire group before accepting or restoring
   it; never orphan, implicitly carry or delete a fixed guest. Group trials share the search budgets.
2. Validate the retained baseline with complete dims. If it already has BLOCK issues or unreachable
   openings, return `BASELINE_BLOCKED`, preserve the input scene and provide diagnostics; do not
   claim the solver fixed an invalid baseline or silently remove manual obstacles. Validate the
   room independently for malformed polygon/structures before placement. Preserve wall-index
   identity: do not reverse polygon vertices and forget to re-map openings/relations.
   Derive `previousAnchors` and `previousSurfaceBindings` once from the original input scene with
   the helpers above; pass both to baseline, trial and final `validateScene` calls. Never derive
   previous state from a trial: new AI items must not grant themselves saved-item exemptions.
   Existing compatibility warnings may remain; geometric BLOCKs still fail.
3. Topologically schedule ready requests. Within each ready set sort descending footprint area,
   then descending volume, then itemId using stable lexical ordering. Hosts and referenced furniture
   precede guests/rugs/pendants even when their area is smaller. Bound input to 64 requests and
   64 polygon vertices. Bound each item's candidate checks to 512 and the whole solve to 32,768.
   Exceeding bounds produces a typed input/search result; never an unbounded Cartesian search.
   Budgets (revised after the AI-03 review): the per-item 512 and total 32,768 limits count **fully
   validated** trials only. Candidate *generation* has its own bound (16,384 tuples per request) and a
   cheap exact pre-filter (room boundary, solid overlap and captured overlap for FLOOR candidates)
   rejects most candidates without a validation. A third bound, `LAYOUT_LIMITS.cost` (items squared
   per validation, plus raster size for a trial that adds a floor obstacle), is a wall-clock proxy for
   the whole solve. Hitting any of them while the generator still had candidates is `SEARCH_LIMIT`;
   exhausting the generator is `NO_FIT` (only geometric collisions seen), `WALKWAY_BLOCKED` or `BLOCKED`.
4. Generate candidates deterministically. Wall samples: centre, relation-projected points and
   0.20 m increments along usable wall extent. Floor samples: zone/room centre, relation-derived
   points and 0.25 m grid cells inside the floor, with quarter-turn rotations plus requested
   relation-facing angles. Deduplicate quantized position/rotation tuples before validation.
   Floor samples are centred on the preferred point (the zone centre when a zone is named), visit
   zone cells first and then the whole floor in order of distance from that point, and try the two
   footprint-distinct quarter turns everywhere before the half-turn mirrors.
   Use `footprintOf`, not listing size alone, to handle WALL rotation conventions.
   - FLOOR against wall: build near-wall OBB candidates and apply `snapFootprintToWalls`, passing
     opening collision context and structure faces. Floor Y uses `floorElevationAt`.
   - WALL: use the requested wall; when unspecified try every wall (the `nearestMountWall` choice
     first, or the wall whose normal best points at a `facing` target, then by distance and index),
     skipping walls shorter than the item, then `wallMountPoint`
     and `defaultWallMountHeight`. Keep `wallIndex`; do not rely on stored rotation for WALL facing.
   - SURFACE: resolve `onSurface`, call `surfaceSpot`, set `parentItemId=hostId`, and validate
     against all already accepted guests. If its returned spot is occupied, sample bounded host
     positions with the existing support semantics and full validation; do not accept overlap.
   - Curtain `onWindow`: reuse a compatible existing rail or create a deterministic id derived
     from item/window ids using `railForWindow`; use `curtainOnRail` for position, with wall anchor.
     Only append a new rail if its curtain is accepted. Never append duplicate rails on retries.
   - CEILING above: project the target centre to XZ and place the bottom at local ceiling minus
     product height (`ceilingElevationAt(room, x, z) - height`); the helper returns the actual local
     ceiling height, not the dropped amount. Validate vertical overlap.
   - Rugs `under`: sample the referenced items' footprint union centre and nearby offsets, favouring
     coverage; preserve existing rug overlap exceptions instead of treating the rug as a solid.
   `findFreeOffsetOnWall` can supply an opening-clear seed interval for WALL sampling by passing
   openings on the selected wall as spans and converting its start offset to a centre. It is not
   an obstacle solver. Full item, door and structure checks still decide acceptance. Do not create
   or relocate openings in this task.
5. For every trial, build a proposed scene and call `validateScene` with width 0.60 m. Baseline and
   final results use the validator's own walkway search; per-candidate trials use the same obstacle
   rule through a shared cached raster (`createWalkwayGrid` in `walkway.ts`), and skip it entirely when
   the candidate is not a non-rug FLOOR item (it cannot change reachability of an already reachable
   scene). Discard any candidate with a BLOCK. Additionally reject newly introduced door-swing,
   door-clearance, solid overlap, captured-obstacle overlap and walkway warnings; BLOCK-free alone
   is insufficient. Preserve the validator's allowed table/chair and rug overlap exceptions.
   Explicit `walkwayClearance` must return `[]` using the validator's obstacle rules (non-rug floor
   items, effective captured floor obstacles and structures). Do not treat elevated guests or rugs
   as floor obstacles. No candidate may newly collide with a fixed manual item. A baseline warning is tolerated only while
   every item it names is still the untouched original object: a requested item that is moved (or any
   newly placed item) must be warning-free, even if the same pair or door strip warned before the move.
6. Candidates arrive best-first. Rank surviving candidates by a fixed lexicographic score; a perfect
   score (zero relation residual, facing error and clearance deficit) is taken immediately, otherwise
   at most 8 admissible alternatives are compared before the best is taken: hard relation satisfaction first;
   then normalized wall/centering/zone/beside/above/under residual; facing angular error; clearance
   preference up to 0.15 m from neighbours; then sample index. Positional relations required for
   support/window mounting are hard; aesthetic centering/facing are soft. Select the lowest score,
   revalidate and accept it with origin AI. If no candidate passes, report a reason and continue
   independent items. Never force the last candidate into the room.
7. Run the bounded facing pass, then full final validation and explicit reachability again.
   A later invalid trial is discarded, restoring the last accepted scene. No invalid scene becomes
   a successful result. Compute fixture diagnostics with `resolveFixtureLights` and
   `lightBudget(deviceTier)`; do not remove user fixtures to meet renderer slots. Return unlit
   requested fixture ids as diagnostics. Return COMPLETE only if every request is placed and all
   invariants pass; otherwise PARTIAL with explicit unplaced reasons.

## Tests and acceptance criteria

Use Vitest conventions from `packages/scene-engine/src/validation.test.ts:1` and hand-authored
product dims/support maps; no catalogue, DB, worker, SDK or network dependency.

- Parse every six-template file from `seed/rooms/index.json:1` through RoomDocumentSchema; use
  `emptyScene` (`packages/scene-schema/src/index.ts:462`) with deterministic room ids. Fixtures are
  `bedroom-small`, `bedroom-large`, `living-room`, `studio`, `dining-room`, `home-office`.
- Hand-write relation sets per template: bed/nightstand/rug; bed/wardrobe/pendant; sofa/TV/rug and
  window curtain; studio bed/desk zones; dining table/chairs/pendant; desk/chair/surface lamp.
  Include supporting dims and height maps for surface cases. Each feasible fixture must place its
  required items, have zero BLOCK issues and `walkwayClearance(...) === []` at 0.60 m. An empty
  successful layout does not satisfy these tests. Assert actual relation tolerances and origins.
- Repeat identical input and compare the entire result; deep-freeze inputs to prove purity. Assert
  bounded completion and stable tie breaks in crowded/impossible layouts, including an oversized
  item. Verify unplaced dependencies, self/cyclic references, unknown ids, conflicting relations,
  disallowed anchors and missing catalogue dims.
- Test that manual obstacles remain unchanged by default, consent is required, only explicitly
  requested manual items move after consent, and fixed guests/hosts cannot be silently orphaned.
  Failed relocation preserves the original item; failed host/guest group placement restores the
  entire group. A saved item after category narrowing retains compatibility through previous-state
  maps, while an equivalent new item gets no exemption.
  Include a pre-existing BLOCK baseline and pre-existing walkway failure; expect BASELINE_BLOCKED.
- Test rotated/concave rooms, columns/interior walls, door swings, window sill depth, raised floor
  boundaries, lowered ceilings and effective captured obstacles. Include a case where validation
  is `ok` but produces WALKWAY_CLEARANCE; the solver must reject that candidate.
- Test surface-host dependency, occupied host centre, no supporting surface, curtain rail reuse,
  no window, pendant above a host, rug overlap allowance and unacceptable solid overlap.
- Fixtures on touch/desktop use the existing light slot budget; adding more fixture items changes
  diagnostics without silently deleting items. Final scenes pass SceneDocumentSchema.

Future implementation verification commands (documented only; **not run for this docs task**):

```sh
pnpm --filter @keyif/scene-engine typecheck
pnpm --filter @keyif/scene-engine test
pnpm --filter @keyif/scene-engine build
pnpm --filter @keyif/api typecheck
pnpm --filter @keyif/web typecheck
```

## Plan corrections

1. `validateScene` does not make every geometric problem a BLOCK. Walkway is WARNING at
   `packages/scene-engine/src/validation.ts:759`–`:760`; item/captured overlap are WARNING at lines 704/714.
   Solver acceptance therefore adds explicit reachability and overlap/door checks while preserving
   existing legal exceptions; no global validator severity change is proposed.
2. `findFreeOffsetOnWall` only finds intervals between opening spans. It cannot place furniture or
   account for all obstacles; use it only as a candidate seed, followed by complete validation.
3. `railForWindow` returns a rail, not a placed curtain. A `PlacedItem[]` alone cannot express this
   change; output includes the proposed full scene and uses `curtainOnRail` for curtain positioning.
4. `resolveFixtureLights` and `lightBudget` resolve renderer lights and slot/shadow limits. They do
   not choose product quantities or guarantee adequate illumination. AI-03 reports these limits;
   adding/removing products remains the selection/orchestration layer's responsibility.
5. A scene with existing fixed BLOCK issues cannot satisfy “every accepted step has zero BLOCKs”
   while keeping those items untouched. Return BASELINE_BLOCKED and preserve the input for the
   caller to explain; do not claim successful placement or move manual items without consent.
