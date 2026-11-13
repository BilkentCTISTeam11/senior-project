# CV2-25 — Skirting presets: material, profile, per wall (rev 4, interior-architect view)

ClickUp `z8tj1hpght` (parent `z8tj1hpghh`). Status: SPEC rev 4, 2026-11-13, spec base `origin/main` 82253d27 (code re-read at dd515203 by [architect review 2](CV2-25-architect-review-2.md)). No code, DB write, asset or push in
this task. Line references are to 82253d27; the implementer must re-verify them before editing.

**Relation to CV2-10.** [CV2-10](CV2-10-skirting-presets.md) (2026-10-27, architect APPROVE, owner answer 10-28) is the earlier spec of the same
task. It predates four things now on main: the LV-FP floor profile, the `X-Scene-Capabilities` mechanism, surface products (#25 +
CV2-03r/16b1) and the structure baseboards (53-B). CV2-25 **supersedes CV2-10 where they differ** and keeps its still-valid parts by
reference (§1.2). Differences are collected in §13. Rev 2 applied the [architect review](CV2-25-architect-review.md) (REVISE, 8 must-fix; map in §17). Rev 3 records the owner's decisions of 2026-11-13 (§16) and makes the text they settled unconditional. Rev 4 applies [architect review 2](CV2-25-architect-review-2.md) (APPROVE WITH CHANGES, F1-F6 and the notes on risks 5-7; map in §17).

## 1. Verified current state

### 1.1 What exists today (file:line)

| Area | Fact | Source |
| --- | --- | --- |
| Schema | `BaseboardSchema = { key: string, height 0.04–0.20 m, thickness? 0.008–0.030 m }`. Plain `z.object` (not strict), so an old parser **strips** unknown keys. Optional on `SceneDocument`; absent = no skirting. Default thickness 0.015. SCHEMA_VERSION stays 1. | `packages/scene-schema/src/index.ts:602-612`, `:784`, `:29` |
| Colour | `key` is a plain-paint wall key (`wall/paint-*`), not a product. AI composer copies only plain-paint keys and writes `{key,height}` (default 0.10). | `compose.ts:22-57`, `vocabulary.ts:230` |
| Engine, room walls | `baseboardGeometry(room, height, thickness)` → one merged mesh per wall + corner posts. Flat boxes (`baseboardSegment`: front, top, two end caps; no back/bottom). Cuts where `opening.sillHeight <= 1e-6` (doors and true openings), clipped to wall length, sorted/merged. Square ends: at a convex room corner two strips **overlap** in a t×t square (coplanar tops); at a reflex corner (`turn < 0`) an independent box (`baseboardCorner`) fills the gap, emitted only when both neighbour runs reach the vertex. y is always 0. | `packages/scene-engine/src/extrude.ts:1188-1235`, `:1339-1440` |
| Engine, structures | `structureBaseboards`: strip around every column and interior wall outline offset by `thickness`, cut at structure-door sills ≤ 1e-6, where another structure meets, and where it would leave the room; hanging walls skipped (`isHangingWall`). Same height/thickness/colour as the room walls. | `extrude.ts:1249-1335` |
| LV-FP | `floorProfileAlong(room, a, b, inward)`, `wallFloorProfile(room, i)`, `structureFaceFloorProfile`, `stepEdges`: ordered spans FLAT / STEP / SLOPE / STAIR / UNKNOWN covering `[0,length]`. Sources today: raised areas (rectangle and `split` region, LV-4m) and structures standing on them. SLOPE/STAIR have **no schema source yet**. `UNKNOWN` is documented as "no skirting". **`baseboardGeometry` does not consume it yet** (`extrude.ts:31` imports only `raisedRiserSegments`). LV-FP §3 is the contract for the skirting side: STEP → strip ends (vertical return), no corner post when adjacent y differ, cut rule `sillHeight <= y(s)+ε`, byte-identical output without raised areas. | `packages/scene-engine/src/floorProfile.ts:7-30`, `:131`, `:219-240`; `docs/tasks/mobile/LV-FP-wall-floor-profile.md:65-100` |
| Web render | `RoomShell` memoises strips/corners on `[room, scene.baseboard]`, one `meshStandardMaterial` per strip with `color = materialByKey(key).color`, roughness 0.7, no texture; strips fade with their wall, reflex posts fade with either neighbour; shadow-caster copies; structure boards never fade and are not raycast. | `apps/web/src/editor/three/RoomShell.tsx:754-796` (moved by INS-4 #132; strips, corners and structure boards memoised there; other cited lines in this file are stale, re-verify), `:1389`, `:1517`, `:1648`, `:1769-1778` |
| Web UI | `BaseboardSection` inside the Room sheet: one on/off switch, paint swatches, height and thickness sliders. Ignores any per-wall target. | `apps/web/src/editor/sheets/StyleSheets.tsx:346-432`, `:1751` |
| Store | `setBaseboardMaterial(key|null)` (null removes), `setBaseboardHeight`/`Thickness` with `{transient}` drag then one history commit; first enable = 0.10 m. | `editor.store.ts:5529-5584`, `:267` |
| Surface finishes | `MaterialRef = {productId?, variantId?, key}`. Floor, `defaultWall`, per-wall `walls[]`, ceiling and `structureFinishes` take a vendor surface product (spec table `product_surface_specs`: `targets FLOOR|WALL|CEILING`, `repeatWidth/Height`, colour/normal/roughness maps, `paintHex`, `priceUnit M2|LITRE`, `wastePct`, `packM2`). Product maps load through a reference-counted cache (12 URLs touch / 32 desktop). No `SKIRTING` target. | `index.ts:516-522`, `schema.prisma:622-666`, `productSurfaceTextures.ts:12-40`, `surfaces.ts:65-87` |
| Taxonomy | `structure.skirting` exists ("Süpürgelik", surfaces `WALL`), unused by any product. CV2-00 §5b-4: skirting is **not a seed product**, stays a scene property, generated geometry is allowed (owner). | `taxonomy/registry.ts:161`, `CV2-00-catalog-plan.md:249-255` |
| Capabilities | Header `X-Scene-Capabilities`; `SCENE_CAPABILITIES` list, `requiredSceneCapabilities(scene)`, per-capability flag and `SCENE_FEATURE_CHECKS` record (compile-time exhaustive). Refusal: 409 `SCENE_CAPABILITY_REQUIRED` `{missing[]}`, nothing written, applied to save and check. The file header already says "CV2-04 and CV2-10 add their keys here". | `packages/scene-schema/src/capabilities.ts:1-70`, `designs.service.ts:123-141`, `:699-710` |
| Kitchen runs | `KitchenRun {wall, fixedEnd, inset, plinth{height 0.05–0.20, recess 0–0.10}}`; run parts (plinth, worktop, cornice) are drawn by `RunPartsLayer`. **Nothing relates skirting to a run**: a base run against a wall intersects a 15 mm board. | `index.ts:743-770`, `RunPartsLayer.tsx:1-30` |
| Cost | `summarizeCost` prices items and surfaces (M2/LITRE, waste CV2-18); skirting has no line, no quantity. CV2-18 explicitly excludes skirting. | `cost.ts:1-60`, `CV2-18-waste-factor.md:32`, `:246` |
| Mobile | The native app embeds the same web editor in a WebView (`/editor/:designId`); skirting UI and mesh are the web code, no native implementation. | `apps/mobile/src/app/editor/[designId].tsx:10-42`, `editor/bridge.ts` |
| Tests | Engine: `extrude.test.ts` (18 skirting hits), `structureOpenings.test.ts`, `hangingWalls.test.ts`; web: `editor.store.test.ts`, `CustomizationPanels.test.tsx`, `e2e/baseboard.spec.ts`; schema: `scene.test.ts`. | grep counts, 82253d27 |
| Scan | M8-09 (colour + "this wall has skirting" from the scan) is a different window; it will write `baseboard` through the existing contract. | ClickUp task text |

### 1.2 What CV2-10 got right and is kept (by reference)
Additive JSON-only change (no DB migration), absent fields never materialised on old payloads, legacy flat path byte-identical, the old-parser
strip problem, orphan-override handling, CC0-only generated assets, mobile triangle/texture budgets (CV2-10 §6), no scan data leaves the phone.

### 1.3 Interior-architect reading of the gaps (what a real fit-out needs)
1. A skirting stops at door **jambs/architraves**, not at the rough opening: with a door product the casing is ~7–9 cm wide and the board butts
   into it. Today the strip stops at the hole edge, which is correct only for casing-less openings. Door products carry no casing width in the
   schema, so the skirting simply ends at the opening edge (§6.3); door data is unchanged (owner decision D3, §16).
2. Behind kitchen base units the plinth is the skirting. No board is fitted there (cut, §6.4).
3. A raised area/podium or a stepped floor: the skirting follows the finished floor, steps back with a return, and never floats (§6.5).
4. Convex corners are mitred 45° (or bisector), reflex corners use an outside mitre, not a loose box.
5. Wet areas and tiled floors usually take a tile skirting cut from the floor tile (`karo süpürgelik`): "match floor" covers it (§4.3).

## 2. Scope

In: room default preset (material + profile + height + thickness), per-wall off/override, 3 profiles (flat, chamfered, rounded; no ogee in v1, D1), material = built-in finish colour or
surface product (paint/parquet/tile) or "match floor", mitred corners, door cuts (optional plinth-only run cut), floor-profile following (FLAT/STEP/UNKNOWN now,
SLOPE/STAIR later), metre take-off (BOM) for the cost sheet, editor UX, compat.
Out (deferred, owner may pull in): LED channel aluminium (needs a light source and wiring, D5 in §16), recessed/shadow-gap ("gömme/gölge boşluklu")
profile (changes the wall plane, needs the wall-finish owner), vendor-sold skirting products with their own price per metre (§5.2), per-structure
override, casing-aware door butting, raked skirting on ramps (no source yet).

## 3. Data model (additive, SCHEMA_VERSION stays 1)

```ts
// BaseboardSchema, new optional fields only; key/height/thickness unchanged.
profile?:   string /^[a-z0-9-]{1,24}$/                        // bounded string, NOT an enum (F1). absent = flat; v1 registry ids: 'flat' | 'chamfered' | 'bullnose'; unknown ids render as flat (§6.1); 'ogee' is NOT part of v1 (D1)
productId?: uuid; variantId?: uuid                            // surface product as material (same shape as MaterialRef)
matchFloor?: true                                             // use scene.floor's look; wins over key/productId when set
wallOverrides?: Array<{ wallIndex: int>=0; at: [x,z]; enabled: boolean; style?: Style }>   // max 256
// Style = complete snapshot {key, productId?, variantId?, matchFloor?, profile?, height, thickness?}; style.profile uses the same bounded-string rule
```

- **`profile` is forward-compatible by construction (review 2 F1).** The capability header is a feature key, not a content version: a client that declares `skirting-v1` and receives `profile: 'ogee'` from an enum schema would fail Zod parsing and the design would not load at all. So `profile` and `style.profile` are parsed as the bounded string above, the preserved value round-trips on save, and the engine registry maps any id it does not know to `flat`. Weaker schema-level typo rejection is accepted (authoring is UI-only; `BASEBOARD_PROFILE_UNKNOWN` WARNING, §3.2, covers it).
- `key` stays the colour fallback and what an old client reads; it must always be a valid `materialByKey` key. With `productId`/`matchFloor` the editor
  writes the nearest built-in colour into `key`.
- **Field name `wallOverrides`**, not `walls` (CV2-10's name): `scene.walls[]` is the wall finish list and the two would be confused in code and AI merge.
- **Cap 256** (CV2-10's number; the polygon itself is only `min(3)`, `index.ts:344`). Behaviour beyond the cap: the schema rejects a payload with more than 256
  overrides; walls beyond what the user can still override simply use the room default, the UI shows "override limit reached" and never truncates stored
  data. A room with more than 256 walls still renders the default on every wall.
- `enabled=false` = no skirting on that wall. `enabled=true` without `style` inherits the default; `style` is a **complete** snapshot, not a partial merge,
  and is allowed only with `enabled=true`. Unique `wallIndex` and unique `at` (schema error, superRefine).

### 3.1 Wall identity (must-fix 1: decision)
Verified: `relevelForRoom` (`editor.store.ts:1424-1450`) remaps curtain rails (`remapWallSpans`, only for a vertex-preserving rectangle resize; `WallSpanRemap`/`remapWallSpans` live in the scene-engine file `packages/scene-engine/src/wallSpans.ts:5-40`, not in the web file of the same name)
and openings follow their own rules; **nothing remaps `scene.walls[]`**. Walls are canonical CCW (`ensureCounterClockwise`, `wallsOf`). A bare `wallIndex` would
silently land on another wall after a vertex insert/delete. So:

- **Both** `wallIndex` (hint, cheap lookup) **and** `at` = the wall's start vertex in room-local metres (canonical CCW polygon) are stored. A wall matches an
  override iff `wallIndex` is in range **and** the wall's start is within 1e-3 m of `at`. If the index does not match but exactly one other wall starts within
  1e-3 m of `at` (a vertex insert/delete shifted indices), the override follows that wall (exact point identity, not a guess). Anything else (no match, or two
  matches) = **orphan**: rendered with the room default, WARNING `BASEBOARD_WALL_UNRESOLVED`, kept in the document, never reassigned.
- **Remap in `relevelForRoom`** (covers `setRoom`, undo/redo entries and the impact preview, which all call it): a new step after `reconcileOpeningBindings`
  rewrites `wallOverrides[i].{wallIndex,at}` so the override follows its wall instead of orphaning. `setRoom` only receives a descriptor (`wallSpanRemap`) for the
  rectangle resize; for vertex move/insert/delete the remap is **derived inside `relevelForRoom` from the old and new polygons** (review 2 F2):
  - **One pure engine function** `remapSkirtingWalls(oldPoly, newPoly, baseboard)` returns the new `wallOverrides`; the store adds a ~3-line call. `resolveSkirtingWalls` shares its point-match rule. This keeps the shared `editor.store.ts` conflict surface to a few lines.
  - It compares the **`ensureCounterClockwise`'d** polygons of both rooms (the engine and `wallsOf` canonicalise; raw `floorPolygon` order is not wall order).
  - **Same vertex count and same winding = index-preserving:** `wallIndex` stays and **`at` of every override is re-written from the new canonical polygon** (not only the two walls at a moved vertex: a rectangle resize or a whole-polygon translation moves every start).
  - **Count differs:** point match of each old `at` against the new polygon with the 1e-3 rule (rows below).
  - `oldRoom === null` (design load) and rooms edited elsewhere while the design is closed (room page, scan re-capture) get **no remap**: those overrides orphan. This is accepted and stated; the server `validateScene` WARNING `BASEBOARD_WALL_UNRESOLVED` (§3.2) is the only signal.

| Room edit path | Index order | Skirting behaviour |
| --- | --- | --- |
| Rectangle resize (`resizeRectangleKeepingVertices`, passes `wallSpanRemap`) | preserved | `at` re-written from the new polygon (same rule as a vertex move; the descriptor is not needed) |
| Move a vertex or translate the polygon (same count, same winding) | preserved | `at` re-written from the new canonical polygon for **every** override |
| Add a vertex (split a wall) | indices after it shift by 1 | by point match; the split wall keeps its override on the first half (its start is unchanged), the second half has none |
| Remove a vertex | indices after it shift by −1 | by point match; the two merged walls: the one whose start survives keeps its override, the other orphans |
| Polygon redraw with equal vertex count | indistinguishable from a vertex move | follows the index like openings and rails today (documented, accepted) |
| Winding flip (CW→CCW canonicalisation) | reversed | `at` match fails → orphan + notice. CCW canonicalisation sits at `rooms.service.ts:988` and `room-plan.normalize.ts:204`; **whether every room write path (update, scan create, draft) canonicalises is not verified**: 25a2 must verify it, otherwise this row is reachable and not only theoretical |

- `scene.walls[]` stays unprotected; that gap is **not** fixed here: open its own ClickUp item (note in §14). Skirting must not rely on it.
- `resolveSkirtingWalls(room, scene)` (pure, scene-engine) is the single resolver used by renderer, validation and BOM; the remap uses the same match rule.

### 3.2 Other rules
- Profile registry lives in code (`packages/scene-engine/src/skirting/profiles.ts`, new): id → cross-section; `resolveProfile(id)` returns `flat` for an id it does not know (F1). Ids are stable; a visual change = new id.
- Heights: schema stays 0.04–0.20 (legacy, never narrowed); UI range 5–20 cm (step 0.5); presets 6/8/10/12/15 cm. Thickness 8–30 mm.
- Validation (WARNING only, scans are as-built): `BASEBOARD_WALL_UNRESOLVED`, `BASEBOARD_PRODUCT_NOT_SURFACE` (render falls back to `key`), `BASEBOARD_PROFILE_UNKNOWN` (`profile`/`style.profile` not in the registry; renders flat, value preserved on save).
- Bar length (take-off, §10) is a registry constant, default 2.4 m (local trade also sells 2.5 m and 2.7 m).

## 4. Materials

### 4.1 Material sources, in priority order
1. `matchFloor` → the floor's current `MaterialRef` (built-in `floor/*` look or floor surface product). Follows floor changes and undo. **Fallback (CV2-10 Q2 restored):** on a floor that is not wood/parquet (tile, stone, concrete, carpet, unknown) a wood-grain board would be wrong; use the floor's mean colour (`paintHex` or the built-in `color`), plain finish, no grain, no notice; on a wood floor use the floor's grain. Never a copy of plank joints.
2. `productId` (+`variantId`) → a surface product whose `targets` include WALL (paint/wallpaper-like colour) or FLOOR (parquet/tile). Colour
   map, `paintHex` and roughness come from the same `useProductSurfaceMaps` cache as walls/floors.
3. `key` → built-in finish colour: the nine plain-paint `wall/paint-*` keys today, plus a small new **skirting finish list** (`skirting/oak`,
   `skirting/walnut`, `skirting/white-lacquer`, `skirting/anthracite`, `skirting/aluminium`, `skirting/stone-grey`) defined in
   `apps/web/src/editor/materials.ts` as procedural looks, like floors.

### 4.2 The user-facing "material presets"
A preset is a named bundle `{ materialSource, profile, defaultHeight, roughness/metalness }`, **UI sugar over the fields in §3**, not stored as
an enum (CV2-10 stored `preset`; that couples saved designs to our naming and blocks vendor products later). Built-in list, from the ClickUp task:
MDF painted, MDF lacquered (roughness 0.25), PVC/polymer (white, 0.45), solid wood (oak/walnut grain), laminate matching the floor
(`matchFloor`), aluminium (metalness 0.8; the LED channel is out of scope), ceramic/granite (stone, or tile product via §4.3).
Choosing a preset writes the fields; later edits to one field do not "un-preset" anything because nothing named is stored.

### 4.3 Texture mapping on a thin strip (mechanism fixed)
Wall/floor product maps are metre UVs with `texture.repeat` set per product on a **shared, reference-counted cached texture**
(`productSurfaceTextures.ts`). The strip must **never** change `repeat`, `offset`, `wrapS/T` or `rotation` on that texture: that would corrupt the floor/wall
using it and break refcount disposal. Instead the sampling window is **baked into the strip's geometry UVs**: `u` = metres along the wall (continuous across cuts),
`v` = a metre value clamped into one plank/tile-centre range (`v = vCentre + (y/h − 0.5)·min(h, repeatHeight·0.5)`; wood: one plank width so no plank joint crosses
the face; tile/stone: grout-free centre). Grain direction never rotates at corners (mitre halves share the wall's `u`). The same texture object and the same
`repeat` as the floor/wall product are used, so `matchFloor` and floor/wall products really add **zero** new textures. A material that cannot be sampled this
way (strong pattern, mosaic) uses `paintHex`/mean colour. The bake-or-fallback decision is a **pure, unit-tested function** `skirtingMapMode(product)` returning `'bake' | 'plainColour'`, with fixtures for wood, plain tile, patterned and mosaic. The silent fallback is acceptable for `matchFloor`; the product picker (25d) shows a "plain colour" caption for products that fall back. Test: a render/unit fixture asserts the shared texture's `repeat/offset` are untouched after the strip draws.

### 4.4 Licence
Skirting finishes and profiles are **generated by us** (procedural grain/stone, CC0, original) as CV2-00 §5b-4 allows. Vendor products carry
their own licence through the product pipeline (CV2-03r); skirting adds none. New procedural assets get a provenance record (generator, seed, output
hash, CC0-1.0 declaration) in `docs/tasks/catalog/assets/skirting-provenance.md`; nothing is downloaded. No GPL/AGPL code (profile maths is ours).

## 5. Catalogue: are profiles products?

### 5.1 Decision for v1: no
Profiles and the built-in finishes are a **code registry**, not catalogue rows. Reasons: CV2-00 §5b-4 and the owner (skirting may stay generated);
no import/RLS/admission pipeline needed; zero API change; per-wall style snapshots reference a stable id, not a product that a vendor can
archive. A skirting is not a retail object in the editor sense (no placement, no hit-test, no inquiry).

### 5.2 Later (not in this spec's parts): vendor skirting by the metre
Vendors do sell skirting (profile + colour + length, per metre or per 2.4 m piece). The surface model has the right shape (`priceUnit`, `packM2`,
`wastePct`) but is m²-based and has no `SKIRTING` target. A follow-up CV2-25x would add: `SurfaceTarget.SKIRTING` (Postgres enum ADD VALUE,
migration), `priceUnit M` (metre), `packLength`, a `profile` id on the spec, and `kind=SURFACE` category under `yuzey-malzemeleri` / `structure.skirting`.
`BaseboardSchema.productId` is already what such a product would use, so **no scene change is needed then**. This is why §3 reserves
`productId`/`variantId` now. Until then only existing WALL/FLOOR surface products are accepted as material (they are priced as that product for
the wall/floor, not as skirting, see §10).

## 6. Geometry

New module `packages/scene-engine/src/skirting/` (profiles, `buildSkirting(room, scene-resolved, floorProfiles)`); `extrude.ts`'s existing
`baseboardGeometry`/`structureBaseboards` remain and are used **unchanged** when the baseboard has no new field (byte-identical legacy path,
test 1). The new path is chosen by `isLegacyBaseboard(b)` = none of profile/productId/matchFloor/walls present.

### 6.1 Cross-section and extrusion
Each profile is a closed polyline in the (depth, height) plane, front face toward the room, back face flush with the wall (not emitted, like
today). Triangle budget per metre of run: flat 6 (front, top) + caps, chamfered ≤ 8, bullnose ≤ 14 (3 arc segments), ogee ≤ 20 (S-curve, 4+4
segments; **ogee is not in v1: it is the last optional step (25b4) and needs a new owner approval first, D1**). Radii/bevels are `min(…, t/3, h/4)` so no self-intersection at min size. Flat normals per facet except bullnose/ogee, which carry
smoothed normals along the curve only. No CSG, no subdivision, no GLB.

### 6.2 Corners (mitre)
Per vertex between two enabled runs that reach the vertex, from the adjacent inward normals:
- Convex room corner (inside corner): both runs are trimmed to the bisector plane (45° mitre on a right angle); the inner profile lines meet at one point. No
  overlap, no coplanar tops (fixes today's t×t overlap).
- Reflex corner (outside corner): outside mitre; the two profiles meet at the bisector, projecting corner is a mitred joint, not a box.
- General angles: miter reach `t / tan(θ/2)` limited to 2×max(t) and to half the shorter adjacent run; beyond that a butt cap (bounded bevel) to avoid
  spikes. Diagonal walls, acute/obtuse/reflex are covered in tests.
- **Butt-cap fallback geometry (defined in 25b1, review 2 risk 5):** a butt cap is a plane perpendicular to the run direction at the run end, closing the full profile (front, top, cap; no back/bottom), with no extension beyond the vertex. No mitre is built (a plain butt cap, no mitre) when the turn is within ~1 degree of straight, or when an adjacent edge is shorter than `t`.
- **Property test (randomised simple polygons, seeded):** no inverted or zero-area triangle; no strip vertex farther than `t` outside the wall line; no overlap of neighbouring strips' tops.
- Different styles on the two sides (different profile/height/material): no mitre; each run ends with a closed cap, material ownership splits at the
  bisector. Off wall next to on wall: a run end cap, no filler.
- Fade ownership (existing rule, kept): a strip fades with its wall; a joined corner piece fades when **either** neighbour fades. Mitred pieces belong
  to their own wall, so a wall's strip includes its half-mitre and the separate corner-post mesh disappears for the new path (less draw calls, but
  the neighbour half remains visible while the other wall fades: accepted, same as a real wall). **Fixture (must-fix 8, F5):** with exactly one neighbouring wall faded, no gap, hole or z-fighting at the corner (the visible half is closed by its own mitre cap), for convex and reflex corners, both orders. The fixture covers **both fade sources**: the camera-facing wall fade and the INS-4 (#132) `inspectFade` (camera-to-item segment test).

### 6.3 Openings (doors, windows, passages)
- Cut spans per wall = openings with `sillHeight <= y(s) + ε` where `y(s)` is the floor-profile y at the span (LV-FP §3), merged and sorted as today.
  On a flat floor this equals today's `<= 1e-6`. Door leaf state is irrelevant; wall passages cut; windows with positive sill do not cut.
- v1 butts **at the rough-opening edge**; the end gets a cap. If a door/window product with a measured casing is later known (opening spec has
  `clearWidth/clearHeight` only, `schema.prisma:671-676`), the cut could widen by the casing; owner decision D3: not built, the board ends at the opening edge and door data is unchanged.
- Grain/`u` continues across the cut (no restart).
- Sliding/barn doors (CV2-16g1b): the leaf back face stands 0.03 m off the wall; a skirting of t ≤ 0.02 clears it (checked in 16g1b §116);
  validation raises a WARNING when `t > 0.025` and a sliding leaf covers the wall span. Re-check at 25b.

### 6.4 Runs and cabinets
- **Run cut is an optional stage (step 25b3), default none.** `buildSkirting` takes an explicit `runSpans: Array<{wallIndex, from, to}>` (default `[]`), computed by
  the **caller**; the engine skirting code never touches templates, product dims or `runPoses`. Reason: a run span has no stored length (derived from members via
  `runPartsFor`, web wrapper `apps/web/src/editor/runs.ts:315` over `runs/parts.ts`, needs templates and poses), and coupling geometry or the server BOM to the
  catalogue would rebuild the skirting on every run edit.
- Only runs **with a plinth** (`KitchenRun.plinth`) are passed: the plinth is what replaces the board. A run without `plinth` leaves the skirting. WALL-kind runs
  (upper cabinets) never cut. Runs on interior-wall faces are out of scope for room walls (they use their own face; structure boards are not run-cut in v1).
- For the **visual** geometry "no cut" is acceptable (a 15 mm board hides behind the carcass back); the value of the cut is mainly the BOM (metres not bought).
  So 25b3 is optional and ordered after the take-off.
- Loose cabinets/wardrobes are not cut (a fitter would scribe; invisible). Scan-captured built-ins stay objects; the user can switch the wall off.
- Structure boards (`structureBaseboards`) use the **room default style**, obey global on/off, and use `structureFaceFloorProfile`. No per-structure override in v1.

### 6.5 Floor profile (stepped/sloped floors), consuming LV-FP
**One shared consumer (review 2 F3).** A single engine helper `skirtingRuns(room, wallIndex | structureFace)` returns the guarded, cut-and-clipped spans with their y. The legacy builder (`baseboardGeometry`), the new builder and `structureBaseboards` all use it, so the three cannot drift apart. It calls `wallFloorProfile(room, i)` / `structureFaceFloorProfile` once per wall or face. **Guard:** `wallFloorProfile` throws `RangeError` for a missing wall (`floorProfile.ts:219-221`) and `structureFaceFloorProfile` for a missing structure or face (`:226-234`), so the helper checks `i < wallCount` and that the structure id and face index exist before calling and treats a miss as UNKNOWN (no strip); never let a stale override index throw in render (LV-FP §3, defaults kept). The span-kind handling is an **exhaustive `switch`** (the span type admits SLOPE/STAIR, so "the profile never contains them" is a runtime assumption, not a type guarantee): the current behaviour of SLOPE and STAIR is "no strip, no throw".

| Span | Skirting |
| --- | --- |
| FLAT at y | strip bottom at y (not 0); height stays `h` above y |
| STEP (y0→y1) | the strip ends before the step; a vertical **return** (end cap, full profile height) closes it; no mitred upturn in v1 |
| SLOPE / STAIR | **not built in v1** (no schema source; LV-FP says they plug in later). Interface left: raked strip parallel to `slope`, or stepped along `treads` (default stepped). Until a source exists those span kinds yield no strip and never throw (exhaustive switch above) |
| UNKNOWN | no strip |

- Corner posts/mitres only when the two adjacent y at the vertex are equal (LV-FP); otherwise each run gets an end cap, as the LV-FP test list
  requires (platform covering a wall end and a corner).
- A wall that lies on a platform edge: where the platform meets a room wall the profile reads the platform side (`SAMPLE_OFFSET`), so the board sits on
  the platform, hidden risers are not skirted. Raised-area risers themselves (free-standing edges) get **no** skirting in v1 (they are not walls).
- Door cut rule uses `y(s)`; doors below a raised floor are handled by `openingsBelowRaisedFloor.ts` (its output is the existing opening list; read, not
  duplicated). Check in 25c that a door opening onto a platform cuts and a door below it does not float a strip.
- A pure-flat room returns one FLAT 0 span per wall → identical geometry to the legacy builder when the new path is chosen with default style (test 2); on the **raised-area golden set** the default-style new path must equal the new legacy path in bbox and total length (parity tests, F3).
- **Visible change to existing designs (owner accepted, D4):** wiring the floor profile into the **legacy** builder changes how existing designs **with raised areas** render (board follows the platform, returns at steps, instead of running at y=0 through risers). It is a bug fix and needs no capability (render only). The byte-identical claim is therefore **scoped to designs without raised areas**; separate golden fixtures cover raised-area designs.
- Ceiling height/dropped ceilings do not touch skirting.

### 6.6 Curtains, radiators and other wall items
Skirting is not a placement obstacle (as today). Curtains hang ≥ 2 cm above the floor and are not affected; floor-length curtains/blinds ignore the
15 mm board. Radiators (stretchable, CV2-16e0) mount ≥ 10 cm above the floor: with the default h ≤ 12 cm this is fine; a validation WARNING
(`BASEBOARD_RADIATOR_CLEARANCE`) when h exceeds the lowest wall-mounted heater bottom is optional and deferred.

## 7. Rendering cost on mobile (acceptance limits, not measurements)

- One merged geometry per enabled wall **per style group** (same as today's one mesh per wall) plus at most one structure mesh per structure; no per-corner meshes in the new path.
- Triangles: flat ≤ 6/m + 12 per cap/mitre; ogee ≤ 20/m. Reference room 12 walls × 4 m: ≤ 1.2k triangles for the worst profile.
- Materials: share immutable descriptors, **one `MeshStandardMaterial` per fade owner** (wall) as today; do not share a mutable instance across
  walls (opacity differs per wall). Textures reuse the product/floor cache: `matchFloor` and floor/wall products add **zero** new textures; built-in
  wood/stone skirting maps are ≤ 256² RGBA, ≤ 2 maps per textured finish, anisotropy ≤ 2, total ≤ 4 MiB incl. mipmaps; solid finishes use none.
  Never a 1024² map set per wall (CV2-10 §6, `surfaceTextures.ts` anisotropy 8 stays for floors/walls only).
- Geometry rebuilds only on room/cut/profile/height/thickness/floor-profile change, **not** on colour or material change; slider preview ≤ 1/frame
  (existing transient drag). Dispose geometry and materials per owner on change/unmount.
- No new light, shadow map or env fetch. Shadow copies reuse the visible geometry as today (profile ≤ flat triangles in the shadow pass: use a flat
  proxy for shadows to save draw cost, tested).
- **Deterministic counters first (25b1):** triangle count, draw-call count (incl. shadow) and texture bytes are computed by pure functions over the built geometry and asserted in unit tests (reference room 12 walls × 4 m), so regressions show before the owner devices exist.
- Perf protocol (defined now, run in 25e): fixed room and fixed orbit, named device models, N runs, legacy flat vs new, trimmed median. Record before/after triangles, draw calls (incl. shadow), texture memory, frame p50/p95 over a fixed orbit on **one real Android WebView and one
  iOS WKWebView** (WebView is the shipping renderer, §1.1). Release gate (25e, flag stays off until it passes): p95 regression ≤ 10 % vs the same room with legacy flat boards, or optimise.

## 8. Editor UX (web editor, also the mobile WebView)

Extend `BaseboardSection` in the Room sheet (`StyleSheets.tsx:346`); no new sheet, no new bridge message.

1. **Room level (default):** On/Off; **material** chips: Paint (existing swatches), Wood, Lacquer, PVC, Stone/Tile, "Match floor", and "Pick a finish product…"
   (opens the existing surface-product picker filtered to WALL/FLOOR products, reuse of CV2-16b1b UI); **profile** chips with a small side-view icon
   (flat / chamfered / bullnose; no ogee chip in v1); height (cm, slider 5–20 + stepper) and thickness (mm).
2. **Per wall:** a "This wall / All walls" target switch like `WallTab`, **labelled "Skirting"** so wall paint cannot be confused with skirting;
   actions on one wall: Off, On (inherit), Customise (starts from the effective style snapshot, changes only the chosen field), Use room default;
   and "Apply to all walls (clears overrides)" in one transaction. Wall selection in the 3D view/plan selects the target (existing wall pick).
3. Editing the room default keeps per-wall overrides intact (they are complete snapshots). Global Off removes `baseboard` wholesale (exactly restorable by
   undo). Orphan overrides are listed with their wall number and a "Reset" button; nothing is auto-removed or remapped when the panel opens.
4. Each tap/select = one history entry; slider drag = transient, one commit on release (existing `transient` pattern, including cancel/lost-capture);
   no-op writes nothing. Opening the panel, loading or selecting never dirties the document.
5. Mobile: ≥ 44 px targets, bottom-sheet scroll, chips not a dropdown, TR/EN i18n under `editor.baseboard*`. A live 3D preview during the drag; the
   sheet auto-drops after a pointer pick (60-B behaviour, `editor.store.ts:606`).
6. Defaults: new enable = white paint, flat, 10 cm × 15 mm (unchanged). Legacy designs stay exactly as they are until the user changes something.
7. Accessibility: radio-group semantics for profile and material chips, text labels not icon-only, ≥ 4.5:1 contrast.
8. Scan: M8-09 writes `baseboard {key,height}` and, per wall, `wallOverrides` `enabled` (needs the `skirting-v1` header on the scan save path, §9); the schema in §3 accepts it.

## 9. Validation, save, old clients, AI

- Schema: new fields optional; absent stay absent (no Zod default injected); `wallOverrides` ≤ 256, unique `wallIndex`/`at`, `style` only with `enabled=true`;
  `profile` is a bounded string (F1, §3), so an unknown id **parses**, renders flat and raises `BASEBOARD_PROFILE_UNKNOWN`. A future ogee (only after a new owner approval, D1) is therefore a registry addition plus a flag, with **no minimum client version**; the earlier "after `skirting-v1` has propagated" reasoning was wrong and is removed. Every pre-CV2-25 payload parses unchanged (fixture test).
- **Old designs** (no baseboard or `{key,height[,thickness]}`): load, render, save, undo identically; no migration, no backfill (except the raised-area change, §6.5).
- **Old clients** strip the new keys (non-strict `z.object`) on their next save. Use the existing mechanism, capability **`skirting-v1`**. Mechanical steps
  (all in 25a; verified against `capabilities.ts` and `designs.service.ts:123-141`, `:699-710`, `:820`, web `editor.api.ts:262`):
  1. `SCENE_CAPABILITIES += 'skirting-v1'`; `SCENE_CAPABILITY_FLAGS['skirting-v1'] = 'SKIRTING_ENABLED'`; add `SKIRTING_ENABLED` to the `FeatureFlagKey` union
     and to the API config/env and the web flag source (`editor.store.ts`). **Complete touchpoint list (review 2 F4; precedent `curtain-layers-v1`):** `apps/api/src/config/env.schema.ts`, `.env.example`, `infra/.env.production.example`; `designs.controller.ts` and `dto/room.response.ts` (flag exposure); `sharing.controller.ts`/`sharing.service.ts` plus `sharing.copy-features.spec.ts` (copies of a design respect the flag); AI write path `propose.service.ts` (and `pipeline.ts`, which per review only passes the brief and needs **no change**, verify); web `editor.api.ts`, `useOpeningsPersist.ts` (also sends the header) and the flag source in `editor.store.ts`; `packages/api-client` openapi and `schema.d.ts` **regeneration**; tests: `EditorPage.capability.test.tsx:239` (hardcoded header string), `editor.api.save.test.tsx`, `designs-capabilities.spec.ts`, a new `*-guard.e2e.ts`. All of these are on the 25a1 acceptance checklist.
  2. `requiredSceneCapabilities` takes `Pick<SceneDocument,'items'|'kitchenRuns'|'compositions'|'curtainRails'>`: **add `'baseboard'` to the Pick** and check every
     caller (server `catalogFor`/save/check, web `productDimsOf`, tests) passes it. Returns `skirting-v1` when `baseboard` has any of `profile`, `productId`,
     `matchFloor`, `wallOverrides`.
  3. `SCENE_FEATURE_CHECKS['skirting-v1'] = 'assertSkirting'` (compile-time exhaustive record + keys test); new or changed new-field content needs the flag **and**
     the declared capability; removal-only edits never do (like curtain layers). `assertSceneCapabilities` checks stored **and** submitted scene and covers save and check.
  4. Web adds `'skirting-v1'` to `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:262`); the WebView sends the header through the same code, no native change.
  5. **M8-09 scan save:** the phone scan flow does **not** go through the WebView. If it writes per-wall `enabled` / `wallOverrides`, its save path must send
     `X-Scene-Capabilities: skirting-v1` (tell that window; until then it writes only `{key,height}` which needs no capability).
- Server: DTO limits apply; `validateScene` adds the §3 WARNINGs via `resolveSkirtingWalls`. GET stays readable after room edits. Refusal precedes any write.
- **AI guard (must-fix 3).** `compose.ts:55-57` spreads the existing baseboard but resets any `key` outside `PLAIN_PAINT_WALL_KEYS` to `wall/paint-white`; with a
  `skirting/*` key or a `matchFloor`/product that would silently change the user's skirting. Rule: if the existing baseboard has **any skirting-v1 field or a
  `skirting/*` key**, `compose` leaves it untouched (no row proposed), `mergeProposal.ts:274-278` keeps `scene.baseboard` as is, and `aiReview.ts:173` drops the row
  ("no change"). Legacy baseboards behave exactly as today. Update the `vocabulary.ts:230` comment and the `PLAIN_PAINT_WALL_KEYS` contract: the model still may
  only **propose** plain-paint keys, but a stored baseboard key is no longer constrained to them; re-read the `vocabulary.spec` drift check (it compares the list
  with `materials.ts`; the new `skirting/*` keys must not enter the proposal list). Tests: `compose.spec.ts` (existing `skirting/oak` and `matchFloor` survive),
  `mergeProposal.test.ts`, `aiReview.test.ts`. Never auto-change existing items (owner decision).
- AI path note: `compose.ts:53-57`, `mergeProposal.ts:274-278`, `aiReview.ts:173` change; `pipeline.ts:624` only passes the brief and `AiReview.tsx:105` only labels the row (no change).
- Export: SVG floor plan/DXF/PDF show wall geometry only; skirting has no plan symbol. Do not claim export parity.

## 10. Pricing and BOM (metres)

- **Take-off** `skirtingLength(room, scene, runSpans = [])` (pure, scene-engine, shared by cost sheet and server; own step, §12): per enabled wall the visible run
  lengths after door cuts (and run cuts when given), plus mitre allowances; per structure face likewise; grouped by style (profile × material × height) →
  `{ metres, bars }` (bar length = registry constant, default 2.4 m, waste per CV2-18 `wastePct` or 10 %, mitre waste = 1 × height per cut). It needs no catalogue.
- v1 is **quantity only, no price line**: `skirtingLength` stays out of `summarizeCost`, `itemCount`, inquiry snapshots and quotas, and a **test asserts that adding or removing a baseboard leaves the cost totals unchanged** (review 2 risk 7). The cost sheet shows "Skirting: 18.4 m (≈ 8 bars)" and
  "Skirting is not priced" (TR/EN). A surface product's m² price is for its wall/floor and is **not** applied to skirting.
- Later (needs §5.2; owner decision D2: out of this task): priced by metre/bar from a `SKIRTING` surface product, unit M, vendor from the product, waste per CV2-18.

## 11. Tests

Engine: 0 shared span helper `skirtingRuns` (guards, SLOPE/STAIR yield no strip and do not throw, out-of-range wall/structure/face index does not throw) used by legacy, new and structure builders with raised-area parity; 1 **legacy byte-identical for designs without raised areas** (no baseboard / flat coloured / missing thickness; structure boards unchanged) and a separate
golden set for raised-area designs (new, expected change); 2 flat-room new path with default style equals legacy bbox and total length; 3 each profile at min/default/max
h and t (no inverted/zero-area triangles, radii clamp); 4 mitre: rectangle, L, diagonal, acute, obtuse, reflex, short edge, different-style neighbours, off neighbour (caps, no
filler); 5 door cuts: mid-wall, flush-corner, overlapping, open passage, raised window, door on a platform; 6 floor profile: platform against a wall (FLAT 0, STEP, FLAT e, STEP,
FLAT 0 at exact offsets, vertical returns), platform over a corner (no post), UNKNOWN, structure on a platform, **out-of-range wall index does not throw**; 7 `resolveSkirtingWalls`
(inherit, snapshot, `enabled:false`, `at` match, index shifted by insert/delete, orphan, two matches, duplicate); 8 remap in `relevelForRoom`: rectangle resize, vertex move,
add/remove vertex, undo/redo entries follow; 9 take-off lengths on a known room with doors (and with `runSpans`); 10 determinism; 11 mitre property test and butt-cap cases (§6.2); 12 `skirtingMapMode` fixtures (wood, plain tile, patterned, mosaic); 13 deterministic triangle/draw-call/texture-byte counters (§7); 14 `remapSkirtingWalls` on canonicalised polygons (same count rewrites every `at`; count change point-matches).
Schema/API: old fixtures parse identical; **unknown `profile` string parses (renders flat, WARNING), malformed profile string and >256 overrides rejected; capability matrix (old client strips → 409 `SCENE_CAPABILITY_REQUIRED`
`missing:['skirting-v1']`; removal-only allowed; flag off; `requiredSceneCapabilities` with `baseboard` in the Pick); no write on refusal; owner isolation.
AI: compose/merge/review keep a skirting-v1 baseboard and `skirting/*` key untouched (§9).
Web: store (preset set, per-wall off/override/reset, one history entry per drag, no-op none, undo/redo/duplicate/save-reload), UI (labelling, orphan notice, TR/EN, ≥ 44 px),
shared product texture `repeat/offset` untouched (§4.3), **fade fixture: exactly one neighbouring wall faded → no gap/z-fight, for camera fade and INS-4 inspect fade (§6.2)**, cost totals unchanged by a baseboard (§10), per-wall fade with equal styles, disposal plateau.
E2E (isolated ports, extend `apps/web/e2e/baseboard.spec.ts`): profile + material + per-wall off → reload → persisted; old-client header → 409.
Visual: real WebGL images per profile, door cut, mitre, platform step, with a negative control. Device: Android WebView + iOS WKWebView budgets (§7).

## 12. Step split and acceptance

| Step | Scope | Acceptance |
| --- | --- | --- |
| 25a1 schema, capability, resolver, AI guard | `BaseboardSchema` fields (`profile` bounded string, F1) + superRefine; `skirting-v1` with the **complete touchpoint list** (§9, F4); `resolveSkirtingWalls`; WARNING codes (incl. `BASEBOARD_PROFILE_UNKNOWN`); AI guard + vocabulary contract; web header; flag off | Old fixtures identical; capability matrix; AI tests; every touchpoint in §9 item 1 done; openapi regenerated; no UI authoring; no DB migration |
| 25a2 `relevelForRoom` remap | `remapSkirtingWalls` pure engine function + ~3-line store call incl. undo/redo entries (§3.1, F2); verify all room write paths store CCW; **starts only after the editor window agrees**; must land before 25d | Remap tests (test 14); editor window sign-off |
| 25b1 geometry (flat, chamfered, bullnose) | shared span helper `skirtingRuns` (F3), `skirting/` profiles, mitres with butt-cap fallback and property test, door cuts, `RoomShell` new path behind `isLegacyBaseboard` (tell the editor window), **colour only** (no textures), `y=0` flat floors, deterministic counters (§7) | Legacy golden unchanged; tests 0, 2-5, 11, 13; fade fixture incl. inspect fade; budgets on emulator. Can start once the 25a1 schema fields are in |
| take-off (small engine step, after 25b1) | `skirtingLength` (§10), no UI | test 9; no catalogue dependency |
| 25b2 materials | built-in finishes, strip UV baking (§4.3), `skirtingMapMode` bake-or-fallback, surface products, `matchFloor` + non-wood fallback, texture/memory budgets, **provenance record** `docs/tasks/catalog/assets/skirting-provenance.md` (exit criterion) | shared-texture-untouched test; ≤ 4 MiB; CC0 record |
| 25b3 run cut (optional) | `runSpans` input, plinth-only, caller computes spans; wires the take-off | take-off with `runSpans`; geometry default unchanged |
| 25b4 ogee (**optional, last step; only after a new owner approval, D1**) | additive profile id in the registry plus a flag; no minimum client version (F1) | tests 3-4 for the new id |
| 25c floor profile (parallel with 25d after 25b1) | consume `wallFloorProfile`/`structureFaceFloorProfile` with index guard; STEP returns; `y(s)` cut rule; **visible change for raised-area designs (accepted, D4)** | raised-area goldens; LV-FP §4 tests |
| 25d editor UX + cost-sheet line (parallel with 25c) | `BaseboardSection`, store actions, product picker, orphan notice, i18n, cost-sheet quantity line; **slot agreed with the editor window before start** | store/UI/e2e; one-entry drag undo |
| 25e release | flag on in test env, Android+iOS device budgets (owner devices, scheduled), independent web/mobile review | p95 ≤ 10 %; owner manual list |
Order (review 2 §D): 25a1 → 25b1 (engine module may begin against the types in parallel) → take-off → 25a2 (after editor window agreement; before 25d) → 25b2 (before 25d's material chips) → 25c (after roomplan-window confirmation of the LV-FP contract) ∥ 25d (after 25a2, 25b2 and the editor window slot) → 25b3 → 25e; 25b4 is the last, optional step and is not started without a new owner approval (D1) and `skirting-v1` being live. Each part has its
own spec/review/validation record. Rollout closed until API guard, header, renderer and UI agree; 25a1 on `main` before any client writes new fields.

## 13. Differences from CV2-10 (to avoid two competing specs)
| Topic | CV2-10 | CV2-25 | Why |
| --- | --- | --- | --- |
| Profiles | flat, chamfered, rounded (owner 10-28: "classic later") | same three (bullnose = rounded); **ogee is NOT in v1** (owner D1, 2026-11-13, confirms 10-28); classic is the last optional step after a new approval | owner decision respected; ogee a late additive id |
| Preset storage | `preset` enum (7) | no enum; bundles are UI sugar over fields | vendor products later, no naming lock-in |
| Per-wall identity | `wallRef` oriented start+end | `wallIndex` + `at` (start point) + remap in `relevelForRoom` | same drift protection with a cheaper key; end point is implied by the next vertex; CV2-10's multi-match rule kept (two matches = orphan) |
| Override field / cap | `wallOverrides`, 256 | `wallOverrides`, 256, behaviour beyond cap stated | name kept to avoid `scene.walls` confusion |
| Old-client guard | DTO flag `skirtingPresetV1` | `skirting-v1` in `X-Scene-Capabilities` | mechanism now on main |
| Floor shape | boundary walls at y=0 only | consumes LV-FP | LV-FP on main; **changes legacy render for raised-area designs** (§6.5) |
| Material | built-in generated only | + surface products and `matchFloor` (non-wood fallback kept from CV2-10 Q2) | surface products exist |
| Cost | exclusion note only | metres take-off + note, no price (D2); price later in a separate task | BOM requested |
| Runs / structures | not covered | optional plinth-only run cut; structures default style | plinth is the skirting; 53-B boards exist |

## 14. Dependencies on other windows
- **Editor window:** `StyleSheets.tsx`, `editor.store.ts` (the `relevelForRoom` remap in 25a2 touches it too), `RoomShell.tsx`, locales are shared and busy; **confirm the 25a2 remap and 25d slot
  before approval**. Wall-target switch pattern agreed with them.
- **Roomplan / LV window:** owns `floorProfile.ts`, raised areas, stairs (P3-6): confirm the FLAT/STEP/UNKNOWN contract and `y(s)` semantics are final; notify when SLOPE/STAIR sources land.
  Separate ClickUp item (not this task): `scene.walls[]` has no remap on vertex insert/delete.
- **Scan / M8-09 window:** if it writes per-wall `enabled`/`wallOverrides` its save must send `skirting-v1` (§9 item 5); until then `{key,height}` only.
- **CV3 / kitchen runs:** caller of 25b3 supplies `runSpans`; needs the run span helper (web `runs.ts:315`).
- **Catalogue (this window):** later, separate task (D2): `SKIRTING` target and per-metre unit (§5.2). **M9:** nothing unless a skirting product class ships.

## 15. Risks
1. **Mitre maths on general polygons:** bounded reach, defined butt-cap fallback, fixture suite plus randomised property test (§6.2).
2. **Old clients stripping fields:** the capability guard is the only protection; 25a1 first, flag off until the minimum client is known; some users see 409 "reload".
3. **Texture on a thin strip:** baked UVs (§4.3); patterned products fall back to mean colour via the pure `skirtingMapMode` function, with a "plain colour" caption in the picker.
4. **Perf on low-end phones:** budgets §7, device gate in 25e (needs the owner's devices).
5. **Wall identity drift:** `wallIndex`+`at`+remap (§3.1); redraw with equal vertex count follows the index (accepted); `scene.walls[]` remains unprotected (separate item).
6. **Loose carcass vs 15 mm board** unchanged from today. 7. **Door casing:** board ends at the opening edge (D3). 8. **Scope creep** to LED/recessed.
9. **Visible legacy change** for raised-area designs (accepted, D4). 10. Shared editor files: merge conflicts (§14).

## 16. Decisions (owner, 2026-11-13)
Answers to the rev 2 owner questions. Everything below is settled; the rest of this spec is written unconditionally.
- **D1 (was Q1) Ogee/classic profile: NO in the first release.** v1 ships exactly flat, chamfered and rounded (bullnose). Classic (ogee) is the last optional step (25b4) and is started only after a new owner approval. This confirms the owner's 2026-10-28 answer.
- **D2 (was Q3) Vendor per-metre skirting product** (separate `SKIRTING` target, metre unit): later work, **out of this task**. For now the take-off gives quantity (metraj) only, no price (§5.2, §10).
- **D3 (was Q5) Door casing width:** the skirting simply ends at the opening edge; door data is unchanged. No casing-aware butting (§6.3).
- **D4 (was Q9) Raised-area (podium) designs:** the skirting follows the floor level from now on. This is a bug fix that visibly changes how existing designs with raised areas render; stored data is unchanged and no capability is needed. ACCEPTED (§6.5).
- **D5 Proceed with the architect/orchestrator recommendations (no objection):** (item 2) existing surface products (paint/parquet/tile) and "match floor" are valid materials, a non-wood floor gives a plain colour; (item 4) LED-channel and recessed/shadow-gap skirting are separate specs; (item 6) the cut behind kitchen base units is an optional step (25b3), for the take-off rather than the visuals; (item 7) column and interior-wall faces use the room default; (item 8) saving from an old client is blocked with 409 "reload", like other capabilities.

## 17. Review log
| Rev | Date | Change |
| --- | --- | --- |
| 1 | 2026-11-12 | First spec (commit 275df876). |
| 2 | 2026-11-12 | Architect review applied ([review](CV2-25-architect-review.md), REVISE): (1) wall identity `wallIndex`+`at`+`relevelForRoom` remap and edit-path table (§3.1); (2) strip UV baked, shared texture untouched (§4.3); (3) AI guard + vocabulary contract (§9); (4) run cut optional, `runSpans`, plinth-only (§6.4); (5) byte-identical scoped, raised-area change flagged (§6.5, Q9); (6) ogee gated on Q1, §13 fixed; (7) `wallOverrides`, cap 256 (§3); (8) fade fixture (§6.2, §11); mechanical capability steps (§9), matchFloor non-wood fallback (§4.1), `wallFloorProfile` guard (§6.5), step re-split (§12). |
| 3 | 2026-11-13 | Owner decisions applied (§16): ogee not in v1 and last optional step after a new approval (D1); vendor per-metre skirting product out of scope, quantity only (D2); skirting ends at the opening edge, door data unchanged (D3); raised-area change accepted (D4); recommendations 2/4/6/7/8 confirmed (D5). Conditional Q1/Q3/Q5/Q9 wording removed from §1.3, §2, §3, §5.2, §6.1, §6.3, §6.5, §8, §9, §10, §12, §13, §14, §15; stale `§11 Q4` reference fixed. |
| 4 | 2026-11-13 | [Architect review 2](CV2-25-architect-review-2.md) applied (APPROVE WITH CHANGES): F1 `profile` bounded string, engine falls back to flat, `BASEBOARD_PROFILE_UNKNOWN`, wrong propagation reasoning removed (§3, §3.2, §9, §12); F2 remap on canonicalised polygons, every `at` re-written when the count is unchanged, one pure `remapSkirtingWalls` (§3.1); F3 one shared floor-profile helper `skirtingRuns` for legacy/new/structure builders, raised-area parity, exhaustive SLOPE/STAIR switch (§6.5); F4 complete capability touchpoint list (§9); F5 fade fixture covers INS-4 inspect fade (§6.2); F6 stale references fixed (§1.1, §3.1, §9); recommended step order with 25a split into 25a1/25a2 (§12); risks 5-7 notes: butt-cap fallback, `skirtingMapMode`, deterministic counters, cost totals unchanged test (§4.3, §6.2, §7, §10, §15). |
