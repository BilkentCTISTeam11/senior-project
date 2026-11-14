# LV-8 ADR-1 — The design layer: designed zones live in the design, the room keeps facts (decision + spec)

Status: rev 1, 2026-11-14. Records the owner decision of 2026-11-14 (`LV-8-surface-design-plan.md` §4c) and turns it
into a concrete spec for 8e (floor zones), 8f (wall zones, surface selection) and 8g (skylight). Spec only; nothing
is approved for coding until the architects of RoomPlan, Katalog v2 and M9 (and CV3/modular for joinery) sign (§8).

Verification baseline: code read in `/Users/ulasctmac/projects/renoda-lv-specs` (branch `feature/lv-8h-placement`,
HEAD `01aa904f`), CV2-23 and CV2-25 specs in the same tree. Claims I did not confirm in code are marked
**(unverified)** and collected in §11.

## 1. Decision

**Room = as-built and scanned facts. Design = what the owner chose to build or finish.**

| Stays on `RoomDocument` (fact, shared by every design of the room) | Moves to `SceneDocument.designZones` (choice, per design) |
|---|---|
| `floorPolygon`, `ceilingHeight`, `walls[]` ids, scanned `openings`, `structures`/`structureOpenings`, `capturedObjects` | Floor finish zones, designed floor levels (a podium the owner *would* build) |
| `raisedAreas`, `ceilingAreas`, `ceilingFrame`, `ceilingMembers` as scanned or hand-entered facts (LV-4, LV-5, LV-8a lists) | Ceiling presets (tray, cove, island, ...), generated as areas, with their own finish |
| `surfaceColors` (captured colours) | Wall zones (finish, protrusion, niche, designed opening), new walls, joinery sections |
| | Skylight (ceiling opening) |

Consequences: a design can add, colour and propose; it can **never remove, lower, raise or move a fact** (§3.3).
Two designs of one room differ only in this layer and in `scene.*`. LV-8a/8b editors keep editing room facts; the same
list UI shows designed rows too, badged "Tasarım" (§7).

Rejected: room-level storage (a designed tray would change every design and look scanned, LV-3s `origin`); a second Prisma table (nothing queries zones across designs, §12).

## 2. The layer's schema (`scene-schema`, additive, `SCHEMA_VERSION` stays 1)

```ts
// SceneDocumentSchema += (optional; absent = no layer, outputs byte-identical to today)
designZones: z.array(DesignZoneSchema).max(DESIGN_ZONES_MAX).optional(),   // DESIGN_ZONES_MAX = 160

export const DESIGN_ZONE_ID = /^[A-Za-z0-9_-]{1,64}$/;      // no ':' (reserved for the synthetic 'dz:' prefix, §3.1)
const ZoneBase = { id: z.string().regex(DESIGN_ZONE_ID), name: z.string().max(40).optional(),
                   groupId: z.string().regex(DESIGN_ZONE_ID).optional(), preset: AreaPresetSchema.optional() }; // display-only, as LV-8a §7
const Along = { from: m, to: m };    // metres along a wall from its start vertex (counter-clockwise polygon, `wallsOf`), 0 <= from < to

export const DesignZoneSchema = z.discriminatedUnion('kind', [
  FloorZone, CeilingPreset, WallZone, NewWall, Joinery, CeilingOpening,
]).or(UnknownDesignZone);
// UnknownDesignZone = z.object({ id, kind: z.string().refine((k) => !KNOWN_KINDS.includes(k)) }).passthrough()
// A KNOWN kind with a malformed payload must be REJECTED, never accepted as "unknown" (test, §11). Unknown FUTURE kinds round-trip (§5.5).
```

| Kind | Fields (limits) | Capability family |
|---|---|---|
| `FLOOR_ZONE` | `polygon: Vec2[]` (3-32, CCW, simple, room frame), `holes?: Vec2[][]` (<= 8, 3-32), `finish?: MaterialRef`, `elevation?: m` (0 < e <= 0.60, absolute above the base floor; absent = finish only, no level change). Max **64**, vertices capped in §2.1 | `design-zones-v1` |
| `CEILING_PRESET` | `preset: AreaPreset` (`kind`, `params`: e.g. TRAY, COVE, ISLAND, CHAMFER_TRAY, POCKET; catalogue per LV-8d C1-C5, C8, C9, C17), `areas: CeilingArea[]` (1-64, the existing `CeilingAreaSchema`, ids unique in the zone), `frame?: CeilingFrame`, `finish?: MaterialRef` (the dropped faces). Max **16** per design | `design-zones-v1` |
| `WALL_ZONE` | `wallId` (`WALL_ID_PATTERN`, `RoomWall.id`), `from`, `to`, `top?: m` (default full height), `finish?: MaterialRef`, `protrusion?: m` (0.01-0.30, lining that narrows the room), `niche?: m` (0.02-0.25, recess, never deeper than the wall body (unverified: `WALL_THICKNESS` constant)), `opening?: DesignOpening` (8f.2, §2.2). `protrusion` XOR `niche`. Max **64** | `design-walls-v1` |
| `NEW_WALL` | `RoomStructureSchema` fields minus `id/kind/shape` (`x, z, width, depth, rotationY, drop?`), `finish?: MaterialRef`, `openings?: DesignOpening[]` (<= 4). Max **16** | `design-walls-v1` |
| `JOINERY` | `wallId`, `from`, `to`, `depth` (0.15-0.80), `height` (0.20-`ceilingHeight`), `baseY` (0-2.40, `baseY + height <= ceilingHeight`), `type` (bounded string `/^[a-z0-9-]{1,24}$/`: tv-unit, wardrobe, shelving, bench, custom; unknown type renders as a plain box, like skirting profiles), `finish?: MaterialRef`, `productId?: uuid` (reserved for CV3/modular, ignored in 8f). Max **32** | `design-walls-v1` |
| `CEILING_OPENING` | `x, z, width, depth, rotationY` (rect only in 8g), `productId?: uuid` (glazing/skylight product, a catalogue product like windows), `wellDepth: m` (0-1.0, vertical or splayed by `splay?: m`), `host: 'SLAB_CUT' | 'ROOF'`, see §10. Max **8** | `design-openings-v1` |

### 2.1 Ids, order, limits

- Zone ids are unique across **all** kinds of one design (validator `DESIGN_ZONE_ID_DUPLICATE`, BLOCK).
- Array order is meaningful only for finishes: **later zone paints over earlier ones** (`FLOOR_ZONE`, `WALL_ZONE`);
  the list editor reorders ("Öne getir"). Geometry of levels never depends on order (the LV-8a lesson: order-dependent
  steps were rejected).
- Total merged area counts keep the room caps: designed rises + scanned raised <= `RAISED_MAX` (32), designed +
  scanned ceiling areas <= `CEILING_MAX` (64), checked on the **merged** list (`DESIGN_ZONES_OVER_CAP`, BLOCK on save).
  When a later room edit pushes the merged count over, **designed** members are dropped from the effective room first,
  with a WARN (§3.3), never scanned ones.
- Body size: a `FLOOR_ZONE` can hold ~290 vertices (32 + 8x32), so 64 of them exceed `DESIGN_BODY_LIMIT` (192 kB, verified). Hence a **total-vertex cap per design** across all kinds, `DESIGN_VERTICES_MAX = 2000` (**E**, measured in stage 1 against the body limit; 422 `DESIGN_VERTEX_LIMIT`).
- Numbers above are estimates (E) until the owner or Katalog approves; all are constants in one table `DESIGN_LIMITS`.

### 2.2 `DesignOpening` (8f.2)

`{ id, along: m (centre), width, height, sillHeight, productId?: uuid }`; becomes an effective `RoomOpening` /
`StructureOpening` with id `dz:<zoneId>:<id>`. It never overlaps a scanned opening (refused, names the opening id) and
follows the existing opening rules (door/window limits, 61-H head-vs-ceiling). It is a **proposal** through a catalogue
door or window product (Katalog task z8tj1hpghn); 8f.1 ships without it.

Not in the layer: furniture, runs, compositions; skirting stays `scene.baseboard` (CV2-25); `scene.floor/defaultWall/walls/ceiling` stay the base finishes that zone finishes paint over.

## 3. Merge semantics: `effectiveRoom`

```ts
// packages/scene-engine/src/effectiveRoom.ts  (pure, deterministic, no store, no I/O)
export type DesignRoom = RoomDocument & { readonly __designRoom: never };   // phantom type; the brand lives in a module WeakMap, NOT a symbol on the object (a spread would keep a stale brand)
export function designOf(room: DesignRoom): ResolvedDesign;                // the only way to read layer data
interface ResolvedDesign {
  floorFinishes: readonly ResolvedFloorFinish[];              // polygon + holes + elevation + MaterialRef, in paint order
  ceilingFinishes: readonly ResolvedCeilingFinish[];
  wallZones: readonly ResolvedWallZone[];                     // wallId, wallIndex (looked up), span, protrusion, niche, finish
  joinery: readonly ResolvedJoinery[];                        // wall-relative box -> room-frame footprint + y range
  ceilingOpenings: readonly ResolvedCeilingOpening[];         // feeds the hole feed (§10)
  conflicts: readonly DesignZoneIssue[];                      // dropped zones and why (WARN codes of §3.3)
}
export function effectiveRoom(room: RoomDocument, scene: Pick<SceneDocument, 'designZones'> | undefined): DesignRoom; // no layer: the same `room` object, registered in the WeakMap
```

- **No layer, no cost:** with `designZones` absent or empty it returns `room` itself (same object). Every golden,
  `liveShapesUnchanged` and `extrudeLegacyRegression` test must keep passing with no change (§9).
- **Memo:** `WeakMap<room, WeakMap<designZones array, DesignRoom>>`. Arrays untouched by the layer are **reused by
  identity** (`raisedAreas` when no designed rise; `createLevelIndex` memoises on that identity, verified in
  `floorPlacement.ts:109-117`, so a design without rises keeps its level index hot).
- **Never mutates** `room` or `scene` (tests deep-freeze both).

### 3.1 What merging does, per carrier (all appended after the facts, synthetic ids `dz:<zoneId>[:<n>]`)

| Layer item | Effective room |
|---|---|
| `FLOOR_ZONE` with `elevation` | one `RaisedArea` (polygon, holes, bounding rectangle, absolute `elevation`) appended to `raisedAreas`, `groupId` carried |
| `FLOOR_ZONE` finish only | `design.floorFinishes` only; geometry unchanged |
| `CEILING_PRESET` | its `areas` appended to `ceilingAreas` (`groupId = zone id`); `frame` becomes `ceilingFrame` **only if the room has none** (else `DESIGN_FRAME_CONFLICT`, the preset's areas still apply); `finish` to `design.ceilingFinishes` |
| `NEW_WALL` | a `RoomStructure` `kind: 'WALL'` appended to `structures`, its finish as an effective `structureFinishes` entry, its openings as `structureOpenings` |
| `WALL_ZONE` | `design.wallZones`; `protrusion` also adds a thin `RoomStructure` WALL strip (so validation, placement and `structureBaseboards` already treat it as a wall face; `hanging` not used); a `niche` changes only the render; **placement and validation ignore niches** (an item still stops at the wall face; no reader consumes niche depth) |
| `JOINERY` | `design.joinery` (box: footprint + `baseY..baseY+height`). **Not** a `RoomStructure`: those are floor-to-ceiling, and a 50 cm TV unit must not block a wall-hung item above it. Readers that need it: §3.4 |
| `CEILING_OPENING` | `design.ceilingOpenings`, §10 |

### 3.2 Precedence

1. **Facts first.** Scanned/room items keep their index and id; the layer only appends.
2. **Finish:** zone finish > `scene.walls[wallIndex]` > `scene.defaultWall` for a wall; floor zone > `scene.floor`; ceiling
   preset finish > `scene.ceiling`; all > `surfaceColors` (captured colours are a fallback for a look the design never
   chose; verified they are room-level, `RoomDocumentSchema.surfaceColors`). Between zones: later in the array wins.
   Risers take the finish of the zone at the riser's top-edge midpoint, else `scene.floor` (rule, **E**).
3. **Levels:** facts win. A designed rise (`FLOOR_ZONE.elevation`) overlapping a scanned raised area by >= 0.05 m² is
   **refused** on save (`DESIGN_ZONE_OVERLAPS_FACT`, 422, names the area id) and, if a later room edit creates the
   overlap, **dropped from the effective room** with the same code as WARN. A scanned podium is never edited by a
   design. Designed rises may touch scanned ones (shared-edge risers already supported by LV-4).
4. **Ceilings:** designed areas can only **lower** (lowest wins, `ceilingFaces`, verified), so a designed area above a
   scanned slope is simply hidden (list note "Başka bir alanın altında kalıyor", LV-8a §4). A designed area can never
   raise the ceiling above the scanned one.
5. **Interplay with CV2-23 `ceilingSystem`** (grid, slat, coffered): separate scene field with its own capability.
   `ceilingHeight` stays the mount plane; presets here define area levels/frame, `ceilingSystem` the finished main
   surface. Overlap rules between a preset and a system are **not** decided here (CV2-23 §2.1 does not define it): open
   question Q4 (Katalog v2). **`CEILING_PRESET` does not ship in 8e while Q4 is open.** Default rule until answered: `ceilingSystem` other than FLAT plus any `CEILING_PRESET` gives BLOCK `DESIGN_CEILING_CONCEPT_CONFLICT`. Both specs widen the `requiredSceneCapabilities` `Pick`: **CV2-23 merges first** (further along), this stage rebases onto it.

### 3.3 What a design can never override (tests per line)

`floorPolygon` and `ceilingHeight`; `walls[].id`; scanned openings (position, size, kind); scanned `structures`;
scanned raised/ceiling areas and the frame; `capturedObjects`. Dropped-with-warning (never silently, never deleted from
the stored scene) when the layer cannot apply: `DESIGN_ZONE_OVERLAPS_FACT`, `DESIGN_ZONE_OUTSIDE_ROOM` (not wholly
inside the outline within 1 mm; no boolean ops, none exist), `DESIGN_ZONE_ORPHAN` (its `wallId` no longer exists),
`DESIGN_FRAME_CONFLICT`, `DESIGN_ZONES_OVER_CAP`, `WALL_ZONE_BLOCKS_OPENING` (protrusion over a scanned door/window or
corridor narrower than the existing walkway minimum), `JOINERY_OVER_OPENING`. Codes are new `PlacementIssue`-style
entries in `validation.ts` (WARN for stale, BLOCK for new/changed content, the C1 rule "a rule narrowed since the save
only warns" applies).

**Enforcement.** A lint/grep test: every `RoomDocumentSchema.parse` in `apps/api/src/{rooms,ai,sharing}` must be followed by `effectiveRoom` or carry `// raw-room: <reason>`. Pick-typed readers receive derived objects (e.g. `extrude.ts:~765`, CV2-23 §1) that drop the brand and `design.*`: stage 1 lists them and passes the layer data explicitly.

### 3.4 Reader call sites (verified by grep at `01aa904f`; "switch" = pass `effectiveRoom(room, scene)`)

Rule: **entry points of design evaluation switch; engine internals receive the room from their caller and need no
change** (a `DesignRoom` is a `RoomDocument`). Capture and room-editor code reads raw facts.

| Layer | Switch to the effective room | Stays on the raw room |
|---|---|---|
| Engine entry | `validateScene`, `RoomShell`, `FloorPlanView` take `DesignRoom` (the type forces the call); `validateScene` (first line, so server, web and AI cannot forget it; idempotent by the WeakMap brand), `extrudeRoom` callers, `resolveFloorPlacement` callers, `layout/solve.ts` + `layout/candidates.ts` (AI layout input), `kitchenFromScan`, `surfaces.ts` `surfaceReferences(scene, room)` + `surfaceWaste.ts` + `cost.ts` (zone areas, §4.4) | `captureChecks.ts`, `homeDollhouse.ts`, `homeShell.ts`, `stairFromScan.ts` (scan-side; **(unverified)** that none of them is given a design) |
| API | `designs.service.ts` (`evaluate`, `save`, `check`, `shareView`), `ai/propose/existing-suggestions.ts`, `ai/candidate-query.service.ts`, `messaging.service.ts`, `designs.service.ts` l.~361, ~396-398 (the locked-room recheck inside the transaction), ~555, ~674, ~1135, ~1147, ~1189 (all **unverified until stage 1 re-greps**), M9 matcher/auto-apply (`applyAiProposal` path to `resolveFloorPlacement`: must pass the design's scene) | `rooms.service.ts` PATCH guards (room lists are facts), `homes.service.ts`, `room-area-guards.ts` |
| Web | `RoomShell.tsx`, `PlacedItemMesh.tsx`, `WalkthroughRig.tsx`, `FloorPlanView.tsx`, `buildPlacedItem.ts`, `editor.store.ts` (one selector `selectEffectiveRoom`, memoised on `[room, scene.designZones]`) | `DimensionsTab.tsx` and the room lists of `AreaListSection.tsx` edit raw facts |
| Phone | the WebView editor (same web code) | `capture/levels.ts`, `structures.ts`, `HomeRoomOpenings.tsx`, `FloorPlanCanvas.tsx` (capture-side facts) |
| New readers | **Gate on 8f:** `deriveRuns` inside `validateScene` sees only `structures`; a JOINERY box is not one, so a kitchen run/composition could overlap it and `BLOCKED_JOINERY` does not cover run members. 8f adds `JOINERY_RUN_OVERLAP` (BLOCK) and needs the CV3/modular sign-off first. `JOINERY`: floor-standing box blocks `resolveFloorPlacement` (`BLOCKED_WALL`-like reason `BLOCKED_JOINERY`) and gives `JOINERY_ITEM_OVERLAP` (same severity as the structure overlap issue **(unverified name)**) in `validateScene`; render in `RoomShell` | |

`lighting.ts`, `mountRules.ts`, `ceilingFit.ts`, `recessCeiling.ts`, `defaultSpots.ts`, `curtainRails.ts`, `compositions.ts` take `room` from the caller, so they see designed areas automatically; stage 1 adds one proving test per reader **(unverified until run)**.

## 4. Free colour: the `colorHex` MaterialRef variant

### 4.1 Schema

```ts
export const MaterialRefSchema = z.object({
  productId, variantId,                                  // unchanged
  key: z.string().min(1),                                // still required: the fallback an old client reads
  colorHex: ColorHexSchema.optional(),                   // NEW, verified: ColorHexSchema is /^#[0-9a-f]{6}$/ (index.ts:170)
}).superRefine((m, ctx) => { if (m.colorHex && (m.productId || m.variantId))
  ctx.addIssue({ code: 'custom', path: ['colorHex'], message: 'MATERIAL_COLOR_WITH_PRODUCT' }); });
```

- **One carrier for floor, ceiling, wall, zone finishes, `structureFinishes`.** Skirting (CV2-25) reuses it by adding
  `colorHex?` to `baseboardLookFields` (key stays the fallback, as CV2-25 §3 already says "the nearest built-in colour
  into `key`"); Katalog owns that edit, the field and its rules are defined here. A baseboard colour is **not** a
  new capability: it needs `skirting-v1` and `material-color-v1`, and **the CV2-25 owner must sign off** the baseboard `colorHex`; `isLegacyBaseboard` and `sceneUsesColorHex` must walk `wallOverrides[].style`.
- **Fallback key:** the writer sets `key` to the nearest built-in key of the same surface class (`floor/*`,
  `wall/paint-*`, ceiling) by the same CIEDE2000 distance (§4.2), so an older client shows something close, never a
  broken material.
- **Hex normalisation:** `normalizeColorHex(input: string): ColorHex | null` (engine, pure) accepts `#RGB`, `RGB`,
  `#RRGGBB`, any case, surrounding whitespace; rejects alpha, names, other lengths. Schema stays strict; clients
  normalise before save; the API validates and does **not** repair (400 from the existing DTO/zod path **(unverified
  mapping)**).
- **Price:** none. `surfaceReferences` yields priced references only for refs with `productId` **(unverified: confirm
  in `surfaces.ts:74`)**; a `colorHex` ref adds no cost line, no waste, no vendor, no inquiry. The UI says so
  ("Bu renk fiyatlandırılmaz").
- **Render:** `colorHex` wins over `key`; plain `MeshStandardMaterial` colour, roughness by class (floor 0.6, wall 0.9,
  ceiling 0.95, **E**), no texture. Hex is sRGB, same convention as `paintHex` **(unverified in `materialByKey`)**.

### 4.2 The suggestion: `nearestPaintProduct`

```ts
// packages/scene-engine/src/paintMatch.ts  (pure; client-side, no server round-trip)
export interface PaintCandidate { productId: string; variantId?: string; paintHex: ColorHex; paintCode?: string;
  targets: readonly ('FLOOR'|'WALL'|'CEILING')[]; }          // from the editor's loaded SurfaceSpec (paintHex exists in product_surface_specs, verified schema.prisma:727)
export interface PaintSuggestion { productId: string; variantId?: string; paintHex: ColorHex; deltaE: number;
  tier: 'EXACT' | 'CLOSE' | 'FAR'; }
export function nearestPaintProduct(colorHex: ColorHex, surface: 'FLOOR'|'WALL'|'CEILING',
  catalog: readonly PaintCandidate[], opts?: { maxDeltaE?: number }): PaintSuggestion | null;
export function deltaE2000(a: ColorHex, b: ColorHex): number;   // sRGB -> linear -> XYZ (D65) -> CIELAB -> CIEDE2000 (kL=kC=kH=1)
```

- Candidates: published, purchasable products with `priceUnit === 'LITRE'` (verified: `surfaceProducts.ts:109,121` read `paintHex` only for LITRE) and `paintHex` and a `targets` entry for the surface, filtered by the
  **caller** (the engine has no publish state). Paint on FLOOR exists only if a product declares it.
- Tiers (**E**, to approve with Katalog): `EXACT` deltaE <= 1, `CLOSE` <= 5, `FAR` <= 12; above 12 returns `null`.
  Tie-break: lowest deltaE, then productId ascending (deterministic). Lab per candidate cached in a `WeakMap`.
- **No paint in the catalogue (or none within 12):** `null`. The UI shows the free colour alone, no button, and the line
  "Bu renge yakın bir boya ürünü katalogda yok". No error, no cost, no fallback product.
- **"Bunu satın al"** is an explicit tap: it replaces the `colorHex` ref by `{ productId, variantId?, key }` (the
  product's key), keeping the zone geometry, so the surface becomes priced via `surfaces.ts`. Never automatic; undoable
  (one undo step). The suggestion card shows swatch pair, product name, vendor, deltaE tier, and the estimated cost from
  the zone area (`surfaceWaste` rules) before the tap.
- Test vectors: the 34 CIEDE2000 pairs of Sharma, Wu, Dalal (2005) plus black/white/grey-axis edges.

**Stage 1a.2 (follow-up, after the CV2-25 sign-off):** the baseboard `colorHex` (`baseboardLookFields`, `isLegacyBaseboard`,
`changedSkirting`/`assertSkirting` and `assertCopyFeatures` symmetry, `sceneUsesColorHex` over `baseboard`/`wallOverrides`, render) is NOT in
stage 1a; skirting code is untouched there.

**Stage 1a limitations (implemented):** the products API has no paint or price-unit filter, so the web suggestion pages the surface
listing of the target client-side up to 5 pages (120 products) and filters `LITRE` paints (paint hex plus each COLOUR variant hex,
with `variantId`); paints beyond that are not suggested. `changedMaterialColor` keys scene walls by `wallIndex` (walls carry no id), so with
the flag off a wall deletion can shift keys and read as a changed colour (spurious 422 until the flag is on). AI compose and the web
merge keep `colorHex` refs (floor, ceiling, default wall, per-wall) as the user's own choice.

### 4.3 Capability for colour

`material-color-v1` (flag `MATERIAL_COLOR_ENABLED`): required when **any** material-like value in the scene has
`colorHex`: `floor`, `defaultWall`, `walls[]`, `ceiling`, `structureFinishes[]`, `baseboard` (+ `wallOverrides`), every
zone `finish`. Detection is one engine function `sceneUsesColorHex(scene)`.

### 4.4 Surface and cost readers

`surfaceReferences(scene, room)` gains zone finishes with `productId`: net area (polygon minus holes; wall span x height), and the base finish area is reduced by the covered part. `surfaceProductIds(scene)` (verified, `surfaces.ts:99`) includes zone products so the share view and editor batch load them. Unpublished product: renders the fallback `key`, not priced **(unverified for surfaces)**.

## 5. Capabilities, flags, headers (exact names and rules)

### 5.1 Names

| Capability key | Flag (API env, default false; web flag source) | Required when |
|---|---|---|
| `design-zones-v1` | `DESIGN_ZONES_ENABLED` | any `FLOOR_ZONE` or `CEILING_PRESET` |
| `design-walls-v1` | `DESIGN_WALLS_ENABLED` | any `WALL_ZONE`, `NEW_WALL`, `JOINERY` |
| `design-openings-v1` | `DESIGN_OPENINGS_ENABLED` | any `CEILING_OPENING`, or a `DesignOpening` anywhere |
| `material-color-v1` | `MATERIAL_COLOR_ENABLED` | any `colorHex` (§4.3) |

One key per **content family**, because a client that knows `design-zones-v1` but not `NEW_WALL` must be refused on
such a scene (CV3-03 rule: "any later field gets a new key", `capabilities.ts` header comment, verified). Flags are
independent so 8e, 8f, 8g and colour roll out separately.

### 5.2 Touch points (all verified to exist; same five registries CV2-23 §2.4 lists, plus the engine)

1. `packages/scene-schema/src/capabilities.ts`: `SCENE_CAPABILITIES`, `FeatureFlagKey`, `SCENE_CAPABILITY_FLAGS`;
   `requiredSceneCapabilities`'s `Pick` widens to `'designZones' | 'floor' | 'defaultWall' | 'walls' | 'ceiling' |
   'structureFinishes' | 'baseboard'` (CV2-23 widens it for `ceilingSystem`: **merge conflict point, coordinate**).
   `missingSceneCapabilities` (web, `editor.api.ts:266`) has the same `Pick`.
2. `apps/api/src/config/env.schema.ts` (`bool.default(false)`, next to `SKIRTING_ENABLED` l.68), `.env.example`,
   `infra/.env.production.example`.
3. `designs.service.ts`: `SCENE_FEATURE_CHECKS` (a `Record<SceneCapability, string>`, **does not compile until every
   key has an entry**): `assertDesignZones`, `assertDesignWalls`, `assertDesignOpenings`, `assertMaterialColor`. Rule
   as skirting and curtain layers: **new or changed** content needs the flag (422 `FEATURE_DISABLED
   {feature, flag}`); unchanged stored content stays saveable; removal-only edits never need it.
   `features()` (l.266) and `DesignDetail.features` (`dto/room.response.ts`) gain `designZones`, `designWalls`,
   `designOpenings`, `materialColor`; `designs.controller.ts` header and error docs are updated.
4. `sharing.service.ts` `assertCopyFeatures` `refusals: Record<SceneCapability, ...>` (l.198): four entries, `uses:
   needs.has(key)`; flag off means the copy is refused (422, same as modular/params). The share-view `features`
   block (l.158) gains the four flags.
5. Web `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:263`): a key is added **only in the stage whose build can
   round-trip, render and edit that content**; pinned list test `EditorPage.capability.test.tsx` **(unverified line)**.
6. `X-Scene-Capabilities` is built from (5) by `sceneCapabilityHeaders` (verified); the WebView uses the same code, no
   native change **(per CV2-25; unverified for this layer)**.

### 5.3 Old clients (must not silently drop the layer)

- **Write:** an old client sends no key for the layer; `assertSceneCapabilities` checks **stored and submitted** scene
  (verified, `designs.service.ts:706`), so it gets 409 `SCENE_CAPABILITY_REQUIRED {missing:[...]}` and nothing is
  written. Applies to save and check.
- **Read (correction after architect review):** the read-only banner is `missingSceneCapabilities(scene)` (`EditorPage.tsx:50`, `editor.api.ts:~266`), computed by the bundle's **own compiled** `requiredSceneCapabilities`. A bundle built before this stage does not know the key, so it opens the design **editable with the layer invisible**; its first save gets 409 `SCENE_CAPABILITY_REQUIRED` (`assertSceneCapabilities`, `designs.service.ts:706`, stored and submitted; call sites l.349, l.545) and nothing is written: no data is lost. Only builds that know the key show the read-only banner. Accepted UX: the existing 409 text "reload". Same for the phone WebView and cached TestFlight bundles.
- **Old zod strip:** an old API (before this deploy) strips `designZones` silently on save. Deploy order is therefore
  fixed: **API (flags off) before any web/phone build that sends the key**; the web adds the key only after the API
  is live (same order LV-8a §13 uses).
- **Phone:** the WebView follows web; native phone code is not known to read scene finishes **(unverified)**.

### 5.4 Rollback

**Rollback means flag off, never reverting the schema or the API** once any design holds a layer: an older zod-stripping API drops `designZones` on the next save or GET-parse (`designs.service.ts:~255, ~348`) and destroys data. Flags off keeps stored content readable and saveable (unchanged content needs no flag, §5.2 item 3).

### 5.5 Unknown future kind

`UnknownDesignZone` keeps `{id, kind, ...rest}` through parse and save (a failing union would drop the whole scene). `requiredSceneCapabilities` cannot map it, so `assertSceneCapabilities` adds: an unknown kind in the stored or submitted scene gives 409 `missing: ['design-zones-future']` (undeclarable); web opens that design read-only.

## 6. Re-anchoring, copy, share, export

### 6.1 Room edits (API `rooms.service.ts`)

- **Frame shift.** All floor/ceiling zone coordinates are in the room frame. When a room PATCH re-anchors the polygon
  (`newMinX/newMinZ`, `shiftIntoNewFrame`, l.374-418, verified), the same shift applies to every design's layer:
  `shiftDesignZones(zones, dx, dz)` (new, pure, engine) moves `FLOOR_ZONE.polygon/holes`, `CEILING_PRESET.areas`
  (reuse `shiftArea`, l.1424), its `frame`-free fields, `preset.params.anchor` (the only point a preset may hold, LV-8a
  §7), `NEW_WALL.x/z`, `CEILING_OPENING.x/z`. **Wall-keyed zones (`WALL_ZONE`, `JOINERY`) need no shift:** they hold
  `wallId` + metres along the wall, which survive translation (an advantage of wall ids, CV3-01a).
- **Mechanism.** Same path as `reconcileDesigns` (l.710): `loadRoomDesigns`, a pure function per scene, a
  compare-and-set write on the design version (l.526-543), executed in the room transaction. The trigger condition
  (`ceilingChanged || openingsDiffer`, l.482) gains `|| layerShifted`. It writes `designZones` only, so it is a scene
  write **by the server on the owner's behalf**: no `X-Scene-Capabilities` header applies (as the opening reconcile
  note says, l.706).
- **Items:** the room PATCH does **not** shift scene items (`rooms.service.ts:~370-420` shifts room lists only). Shifting zones alone would make zones and items diverge. **Rule to decide with RoomPlan before stage 2:** items and zones either both shift in `reconcileDesigns` or both stay (zone coordinates then re-derive from the new frame); one test places an item inside a zone, edits the polygon origin and asserts they stay together. Wall-keyed zones are safe either way.
- **Wall edit:** a wall removed or split by `reconcileWallIds` (returns removed ids, verified `wallIds.ts`) orphans its
  zones: they are **kept in storage** and dropped from the effective room with `DESIGN_ZONE_ORPHAN`; the editor lists
  them "Duvar silindi: sil / başka duvara taşı". A wall that got shorter clamps nothing: the span beyond the end is
  `DESIGN_ZONE_OUTSIDE_ROOM`.
- **Old rooms without `walls`:** the editor first mints wall ids (`mintWallIds`, l.1054; request shape **unverified**).
- No room PATCH is ever refused because of zones (unlike 61-H `assertDesignsFit`): zones degrade to warnings; over-cap merges drop designed members first (§2.1).

### 6.2 Copy and share

- **Copy (invite claim, `sharing.service.ts:352-380`):** `...scene` carries `designZones` unchanged; the copied room has
  the same frame (`rooms.copyDocument`) so no shift. **Must hold:** `copyDocument` keeps `walls[].id` **(unverified;
  if it mints new ids, wall zones break: stage 2 test)**. `assertCopyFeatures` refuses when a flag is off.
  Free-colour refs need no id remapping; product ids are catalogue ids.
- **Share view:** `toPublicDesign` parses the scene and keeps the layer once the schema has it (verified it parses
  with `SceneDocumentSchema`); `toPublicRoom` returns facts only, **never merged** (verified geometry-only fields);
  the viewer merges client-side. Zone `productId`s are added to the share view's `publishedIds` check via
  `surfaceProductIds` (§4.4).
- **Exports:** as-built outputs (rölöve DXF/PDF/IFC for P3) use the room only and never show designed walls or
  zones; design exports include the layer under a "Tasarım" layer name. Which exports exist today is **(unverified)**.
- **AI/M9:** matcher and `applyAiProposal` pass the design scene (§3.4); AI creates no zones in 8e-8g.

## 7. UI contract
One list per surface (LV-8a lists); each row has an origin badge: "Oda" (fact, all designs, one-line warning on edit) or "Tasarım" (this design). Designed rows write `scene.designZones`; group rows as LV-8a §7. The free-colour picker and the `PaintSuggestion` card sit in the finish chooser (8e/8f).

## 8. Ownership and sign-offs

| Owner | Signs off | Files / areas |
|---|---|---|
| **RoomPlan (editor)** | §2 limits, §3 merge, §3.4 call sites, §6.1, §7 | `packages/scene-engine/src/{effectiveRoom,designZones,paintMatch}.ts` (new), `validation.ts`, `extrude.ts`, `floorPlacement.ts`, `layout/*`; `apps/web/src/editor/{editor.store.ts,three/RoomShell.tsx,three/PlacedItemMesh.tsx,three/WalkthroughRig.tsx,FloorPlanView.tsx,buildPlacedItem.ts,sheets/AreaListSection.tsx}`; `apps/api/src/rooms/{designs.service.ts,designs.controller.ts,rooms.service.ts,dto/room.response.ts}` |
| **Katalog v2 (CV2)** | §4 (free colour, `nearestPaintProduct`, thresholds, no-paint behaviour), §4.4 pricing, baseboard `colorHex`, Q4 with CV2-23, zone `productId` rules | `scene-schema` `MaterialRefSchema` + `baseboardLookFields`, `scene-engine/src/{surfaces,surfaceWaste,cost}.ts`, `skirting/*`, `apps/api/src/sharing/sharing.service.ts` `refusals` |
| **M9** | `effectiveRoom` at the matcher/auto-apply call, `resolveFloorPlacement` input, `BLOCKED_JOINERY`, no zone creation by AI | `apps/api/src/ai/propose/*`, matcher worker, `capture/*` (stays raw) |
| **CV3 / modular** | `JOINERY` boundary with kitchen runs and compositions (overlap rule, a later `productId` binding, pricing) before **8f** is specced | `scene-engine/src/{runs,compositions,carcass}/*`, `kitchenRuns`, `compositions` |
| This window (LV) | writes 8e-8g specs, scan-facing parts, this ADR | `docs/tasks/mobile/LV-8*.md` |

Each owner records a verdict in the Sign-off table at the end (all open). An architect sub-agent not involved in writing reviews this ADR.

## 9. Spec parts and what each needs from the layer

| Part | Scope | Needs |
|---|---|---|
| **LV-8e** floor zones | `FLOOR_ZONE` (finish zones first, then designed rise), `CEILING_PRESET` with `finish`, free colour + suggestion for floor/ceiling, list rows with badge | schema (§2), `effectiveRoom` raised/ceiling merge, `design.floorFinishes` render path in `extrude.ts`/`RoomShell`, §4 colour, §5 keys `design-zones-v1` + `material-color-v1`, §6.1 shift, LV-8a lists, LV-8h (designed rises feed `createLevelIndex`) |
| **LV-8f** wall zones and surface selection | `WALL_ZONE` (finish, protrusion, niche), `NEW_WALL`, `JOINERY`, tap a surface (floor/ceiling/wall) to select its zone/finish; 8f.2 `DesignOpening` | `design-walls-v1`, wall-id reconciliation (§6.1), `structures`-synthesis, `design.joinery` readers (§3.4), selection model from LV-8b, CV3 sign-off, Katalog door/window products for 8f.2 |
| **LV-8g** skylight | `CEILING_OPENING`, §10 | `design-openings-v1`, hole feed extension, home levels "top storey/roof" fact, sky render, Katalog product binding |

8e does not wait for 8f/8g; each part ships its own flag.

## 10. 8g host model (decision for the spec to refine)

- **Host:** `CEILING_OPENING` is a design-level ceiling hole in the room's **flat main ceiling** region. Two hosts:
  `ROOF` (room under a roof/top storey: a rooflight, glazed, no slab above) and `SLAB_CUT` (a light well through a slab
  to a room above: allowed only when the level above exists and its floor is cut too, a home-level change **not** made by
  the design; 8g first ships `ROOF` only, `SLAB_CUT` is refused with a named code until RoomPlan P3 decides).
- **Eligibility fact:** the room must be on the top storey of its home (`room.homeId` + levels, **(unverified)** which
  field says "top"). A room with no home or no level info: allowed with an INFO ("Çatı katı mı?"), the owner confirms.
- **Cuts:** it feeds the **same hole feed** as recess holes and the stairwell cut (`ceilingHoles.ts`, exists; the
  plan notes all-or-nothing behaviour in `RoomShell` **(unverified)**). Rules: it must not overlap a recess hole, a
  stairwell cut, or a designed area edge it would straddle (`CEILING_OPENING_OVERLAPS_CUT`, BLOCK, names both); keep
  >= 0.50 m of ceiling around it for spots (source: LV-8d C14, estimate).
- **Slope:** on a sloped ceiling the well stays vertical and the glazing follows the plane via `ceilingFaces` **(E)**.
- **Light:** the renderer has no verified light transport through openings (plan §4.5): the real result is a sky
  texture plus a directional/area light; the owner is told before 8g ships (owner decision 2026-11-14 item 5 stands).
  Ceiling items inside the opening are refused (mount rule).

## 11. Test strategy

**Engine (`scene-engine`, vitest, in stage 1):**
- Identity/golden: no `designZones` => `effectiveRoom(r, s) === r`; `extrudeLegacyRegression`, `liveShapesUnchanged`,
  `areasReaders` and the goldens pass untouched.
- Properties (`effectiveRoom.test.ts`): idempotent (brand); deterministic; does not mutate inputs (deep freeze);
  translation invariance (shift room + zones by (dx,dz) => translated effective geometry, 1e-9); finish order
  (later wins) and order-independence of geometry; memo identity of untouched arrays; dropped zones carry the right code.
- Per §3.3 line: a designed zone cannot change a fact (table-driven, one case each); overlap of a designed rise with a
  scanned podium; zone outside the room; orphan wall; cap overflow drops designed first.
- A malformed payload of a KNOWN kind is rejected; an unknown kind round-trips.
- Colour: `normalizeColorHex` table; `deltaE2000` vs the Sharma 34-pair set; `nearestPaintProduct`: empty catalogue,
  none within 12, tie-break, surface filter, tiers; schema: `colorHex` with `productId` rejected, old parser strips it
  and keeps `key`.
- Readers: one test per reader of §3.4 that a designed area/zone changes its result as expected;
  `resolveFloorPlacement` with a designed rise (STEPPED_UP) and joinery (`BLOCKED_JOINERY`).
- Performance: 160 zones build < 5 ms (**E**), measured as `areas.performance.test.ts`.

**Web / phone:** capability read-only banner test (`EditorPage.capability` style); render tests (zone colour, niche, protrusion) in the `RoomShell` harness; suggestion card (no paint / close / far); badges; undo of "Bunu satın al"; phone-width layout. Device: open a design with zones in the WebView, edit a finish, drag budget as LV-8b §5, old TestFlight build shows the banner.

**Stage plan (each stage spec-reviewed, own commit, flags off by default):**
1a. **Colour (Katalog):** `MaterialRef.colorHex`, `material-color-v1` (`capabilities.ts` key, flag map and `requiredSceneCapabilities` ship **in the same commit as the schema fields**, never later), `normalizeColorHex`, `deltaE2000`, `paintMatch`. `MaterialRefSchema` becomes a `ZodEffects`: no `.extend/.shape/.pick/.omit` on it (grep, verified); consumers to re-check: `WallFinish`, `StructureFinish`, scene `floor/defaultWall/ceiling`, `surfaces.ts:~49`, `surfaceProducts.ts`, `aiReview.ts`, `mergeProposal.ts`, `ai/propose/compose.ts:~20`, `editor.store.ts`, `newRoomDefaults.ts`.
1b. **Layer:** `designZones`, the family keys (same-commit rule), `effectiveRoom`/`DesignRoom`, `shiftDesignZones`, validator codes, `surfaces/cost` extension, engine reader switches, tests above. No API/web change.
2. **API:** flags, checks, copy/share, `features`, room-PATCH reconcile, api-client regeneration, e2e. Deploy before any client sends a key.
3. **Web:** `selectEffectiveRoom`, render (8e, 8f, 8g), editors, suggestion card, SUPPORTED keys per part.
4. **Phone:** WebView checks, device test; native readers confirmed unchanged.

**Stage 1b (implemented; layer foundation only, flags off, no editors).** Schema `designZones` with strict per-kind schemas and the permissive
`UnknownDesignZone` (`z.union`, known kind malformed is rejected); the three family keys and flags registered in every registry exactly as `material-color-v1`
(also `.env.example` files, which 1a had missed for `MATERIAL_COLOR_ENABLED`). Engine `effectiveRoom`/`designOf` (WeakMap brand storing `{source, zones}`: re-derived
from the raw room when a branded room meets another layer, so a layer is never merged twice), `resolveDesign`, `designLayerIssues`, `shiftDesignZones` (pure, NOT wired:
the room PATCH shifts room lists but no scene items), `changedDesignZoneFamilies`. `validateScene` merges on its first line (parameter stays `RoomDocument`, not `DesignRoom`: retyping
every caller would touch every test). Decisions where this ADR is silent: limits other than the 160-zone container are validator/API checks, not zod; a layer limit already exceeded by the stored layer only
warns; either winding accepted for zone rings; two designed rises overlapping each other: the earlier wins (`DESIGN_ZONE_OVERLAPS_ZONE`); a wall lining shorter than the ceiling renders but is not a structure;
`DesignOpening` is schema-only; a new or changed `CEILING_PRESET` is refused (`DESIGN_CEILING_CONCEPT_CONFLICT`, reason Q4_OPEN) because `ceilingSystem` does not exist on this branch; a pure reorder is no change for the flag test;
zone finishes may be a key or a free colour but NOT a catalogue product (`DESIGN_ZONE_PRODUCT_UNSUPPORTED`, BLOCK new / WARNING stored): zone pricing (§4.4) comes with 8e and the flags must not be turned on before that decision is made. Review fixes: layer byte budget 30 KB and vertex cap 1300 (existing worst case ~152 kB + layer stays under the body limit, payload.test.ts); known kinds are `.loose()` and an unknown kind takes any id (a newer client's data never makes GET fail); `effectiveRoom` is idempotent by content (`dz:` entries stripped from an unbranded copy); a room PATCH that shifts the frame is refused 409 `ROOM_HAS_DESIGN_ZONES` while a design holds FLOOR_ZONE, CEILING_PRESET, NEW_WALL or CEILING_OPENING (WALL_ZONE, JOINERY safe); wiring `shiftDesignZones` is a later stage together with the scene-items decision. Web declares only `design-zones-v1`; walls/openings/unknown kinds open read-only.

## 12. Migrations

None. Everything is JSON in `designs.scene` (no schema version bump, no new column or table). If a library table of
user presets is ever wanted it must sort after `20261113120000_capture_evidence` (the latest migration in the tree,
verified) and its timestamp must be agreed with M9-4's tables (room match runs, product image vectors) before being
chosen. Not planned.

## 13. Not verified in code (consolidated)

1. `WALL_THICKNESS` bound for niche; `materialByKey` sRGB convention; `surfaceReferences` priced-only-with-`productId`; unpublished surface products in a share view.
2. Whether `lighting.ts`, `kitchenFromScan`, `homeDollhouse`, `captureChecks`, mobile capture code are ever handed a design; that the §3.4 ceiling readers see designed areas.
3. `rooms.copyDocument` keeping `walls[].id`; how scene `items` re-anchor on a polygon edit; request shape to mint wall ids on an old room; which design exports exist.
4. The pinned capability list test line; WebView header pass-through; native phone never reading scene finishes.
5. Severity/name of the structure overlap issue to mirror; API error mapping for a bad hex; home level field for "top storey"; `RoomShell` hole-feed behaviour with stairwell plus recess holes.
6. Every number in §2, §4.2 tiers and §10 is an estimate (E) until approved.

## 14. Open questions for the owner

1. A designed rise that overlaps a scanned podium is **refused** (the design cannot remove a podium). Accept, or should
   a design be allowed to say "demolish this podium" as a separate explicit zone kind later?
2. Joinery in 8f: a plain box with a finish, **no price**, until CV3/modular defines built-to-order products. OK?
3. Designed doors/windows through a scanned wall (`DesignOpening`) wait for 8f.2 and the Katalog products. OK to defer?
4. Free colour on **floors** and ceilings: suggest only paint products that declare that target. If none exist the
   suggestion is simply absent. OK?
5. Four capability families and four flags (zones, walls, openings, colour) rather than one: more bookkeeping, safer
   staged rollout. Confirm.
6. Owner/Katalog: CV2-23 grid/slat/coffered `ceilingSystem` plus an LV tray preset in the same room (Q4): allowed
   together, or one ceiling concept per design?

### Owner answers (2026-11-14, in the kot-plan window)

1. **Podium overlap: refused** (a design cannot remove a scanned podium; a separate explicit "demolish" kind may come later).
2. **Joinery in 8f: an unpriced box with a finish** until CV3/modular defines products.
3. **Designed doors/windows through a scanned wall: deferred** (8f.2 and the Katalog products).
4. **Free-colour paint suggestion: only paints that declare the surface target**; none → no suggestion.
5. and 6. **Not yet answered.** Defaults in force until he answers: four capability families with four flags; one ceiling
   concept per design (`ceilingSystem` other than FLAT plus a `CEILING_PRESET` is blocked, `DESIGN_CEILING_CONCEPT_CONFLICT`).

## Sign-off

| Owner | Name / date | Verdict | Notes |
|---|---|---|---|
| RoomPlan | | open | |
| Katalog v2 | | open | |
| M9 | | open | |
| CV3 / modular (joinery) | | open | gate on 8f |
| CV2-25 owner (baseboard colour) | | open | |
| CV2-23 owner (Q4, Pick merge order) | | open | |
| Owner | | open | answers to §14 (record each) |
