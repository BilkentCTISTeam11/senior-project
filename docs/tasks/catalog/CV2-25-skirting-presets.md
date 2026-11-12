# CV2-25 — Skirting presets: material, profile, per wall (rev 1, interior-architect view)

ClickUp `z8tj1hpght` (parent `z8tj1hpghh`). Status: SPEC, 2026-11-12, base `origin/main` 82253d27. No code, DB write, asset or push in
this task. Line references are to 82253d27; the implementer must re-verify them before editing.

**Relation to CV2-10.** [CV2-10](CV2-10-skirting-presets.md) (2026-10-27, architect APPROVE, owner answer 10-28) is the earlier spec of the same
task. It predates four things now on main: the LV-FP floor profile, the `X-Scene-Capabilities` mechanism, surface products (#25 +
CV2-03r/16b1) and the structure baseboards (53-B). CV2-25 **supersedes CV2-10 where they differ** and keeps its still-valid parts by
reference (§1.2). Differences are collected in §13.

## 1. Verified current state

### 1.1 What exists today (file:line)

| Area | Fact | Source |
| --- | --- | --- |
| Schema | `BaseboardSchema = { key: string, height 0.04–0.20 m, thickness? 0.008–0.030 m }`. Plain `z.object` (not strict), so an old parser **strips** unknown keys. Optional on `SceneDocument`; absent = no skirting. Default thickness 0.015. SCHEMA_VERSION stays 1. | `packages/scene-schema/src/index.ts:602-612`, `:784`, `:29` |
| Colour | `key` is a plain-paint wall key (`wall/paint-*`), not a product. AI composer copies only plain-paint keys and writes `{key,height}` (default 0.10). | `compose.ts:22-57`, `vocabulary.ts:230` |
| Engine, room walls | `baseboardGeometry(room, height, thickness)` → one merged mesh per wall + corner posts. Flat boxes (`baseboardSegment`: front, top, two end caps; no back/bottom). Cuts where `opening.sillHeight <= 1e-6` (doors and true openings), clipped to wall length, sorted/merged. Square ends: at a convex room corner two strips **overlap** in a t×t square (coplanar tops); at a reflex corner (`turn < 0`) an independent box (`baseboardCorner`) fills the gap, emitted only when both neighbour runs reach the vertex. y is always 0. | `packages/scene-engine/src/extrude.ts:1188-1235`, `:1339-1440` |
| Engine, structures | `structureBaseboards`: strip around every column and interior wall outline offset by `thickness`, cut at structure-door sills ≤ 1e-6, where another structure meets, and where it would leave the room; hanging walls skipped (`isHangingWall`). Same height/thickness/colour as the room walls. | `extrude.ts:1249-1335` |
| LV-FP | `floorProfileAlong(room, a, b, inward)`, `wallFloorProfile(room, i)`, `structureFaceFloorProfile`, `stepEdges`: ordered spans FLAT / STEP / SLOPE / STAIR / UNKNOWN covering `[0,length]`. Sources today: raised areas (rectangle and `split` region, LV-4m) and structures standing on them. SLOPE/STAIR have **no schema source yet**. `UNKNOWN` is documented as "no skirting". **`baseboardGeometry` does not consume it yet** (`extrude.ts:31` imports only `raisedRiserSegments`). LV-FP §3 is the contract for the skirting side: STEP → strip ends (vertical return), no corner post when adjacent y differ, cut rule `sillHeight <= y(s)+ε`, byte-identical output without raised areas. | `packages/scene-engine/src/floorProfile.ts:7-30`, `:131`, `:219-240`; `docs/tasks/mobile/LV-FP-wall-floor-profile.md:65-100` |
| Web render | `RoomShell` memoises strips/corners on `[room, scene.baseboard]`, one `meshStandardMaterial` per strip with `color = materialByKey(key).color`, roughness 0.7, no texture; strips fade with their wall, reflex posts fade with either neighbour; shadow-caster copies; structure boards never fade and are not raycast. | `apps/web/src/editor/three/RoomShell.tsx:752-808`, `:1389`, `:1517`, `:1648`, `:1769-1778` |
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
   schema, so v1 butts at the hole edge (§6.3) and records the casing question (Q5).
2. Behind kitchen base units the plinth is the skirting. No board is fitted there (cut, §6.4).
3. A raised area/podium or a stepped floor: the skirting follows the finished floor, steps back with a return, and never floats (§6.5).
4. Convex corners are mitred 45° (or bisector), reflex corners use an outside mitre, not a loose box.
5. Wet areas and tiled floors usually take a tile skirting cut from the floor tile (`karo süpürgelik`): "match floor" covers it (§4.3).

## 2. Scope

In: room default preset (material + profile + height + thickness), per-wall off/override, 4 profiles, material = built-in finish colour or
surface product (paint/parquet/tile) or "match floor", mitred corners, door/run cuts, floor-profile following (FLAT/STEP/UNKNOWN now,
SLOPE/STAIR later), metre take-off (BOM) for the cost sheet, editor UX, compat.
Out (deferred, owner may pull in): LED channel aluminium (needs a light source and wiring, §11 Q4), recessed/shadow-gap ("gömme/gölge boşluklu")
profile (changes the wall plane, needs the wall-finish owner), vendor-sold skirting products with their own price per metre (§5.2), per-structure
override, casing-aware door butting, raked skirting on ramps (no source yet).

## 3. Data model (additive, SCHEMA_VERSION stays 1)

```ts
// BaseboardSchema, new optional fields only; key/height/thickness unchanged and still required/optional as today.
profile?:   'flat' | 'chamfered' | 'bullnose' | 'ogee'        // absent = flat (legacy exact geometry)
productId?: uuid; variantId?: uuid                            // surface product as material (same shape as MaterialRef)
matchFloor?: true                                             // use scene.floor's look; wins over key/productId when set
walls?: Array<{ wallIndex: int>=0; enabled: boolean; style?: Style }>   // max 64; Style = complete snapshot {key, productId?, variantId?, matchFloor?, profile?, height, thickness?}
```

- `key` stays the colour fallback and the value an old client reads; it must always be a valid `materialByKey` key so an old client renders a
  sensible colour (§9). With `productId` or `matchFloor` set, `key` is the nearest built-in colour (editor writes it; old clients show it).
- **Per-wall override by `wallIndex`**, the same convention as `walls[]` (`WallFinishSchema`), openings and `curtainRails`; the room polygon
  is canonical CCW. This **drops CV2-10's `wallRef` coordinates**: no other wall-bound field in the scene has one, and a second identity scheme
  for one feature is the larger risk. Room edits must treat `baseboard.walls` exactly as they treat `scene.walls` (verify the remap path in
  25a; if `walls[]` has none, skirting overrides share its behaviour and the gap is a separate ticket, not a silent skirting-only fix).
  An override whose `wallIndex >= wallCount` is ignored at render and reported as a WARNING (`BASEBOARD_WALL_UNRESOLVED`), never deleted.
- `walls[].enabled=false` = no skirting on that wall (e.g. a glazed wall, a wall fully covered by a wardrobe, tiled-to-floor feature wall).
  `enabled=true` without `style` inherits the room default; `style` is a **complete** snapshot, not a partial merge. At most one entry per
  `wallIndex`; duplicates are a schema error (superRefine).
- Profile registry lives in code (`packages/scene-engine/src/skirting/profiles.ts`, new): id → polyline cross-section in a unit box
  (depth t, height h) + default height. Ids are stable; a visual change = new id. A profile is **not** a database row or a product (§5.1).
- Heights: schema bounds stay 0.04–0.20 (legacy, do not narrow). UI range 5–20 cm (step 0.5 cm); presets propose 6 / 8 / 10 / 12 / 15 cm.
  Thickness 8–30 mm as today. Profile geometry scales with h and t; bevel/round radii are clamped (below).
- Helpers (new, pure, scene-engine): `resolveSkirtingWalls(room, scene)` → per wall `{ enabled, style }` + diagnostics, used by renderer,
  validation and BOM so they cannot drift.
- Validation: `BASEBOARD_WALL_UNRESOLVED` (WARNING), `BASEBOARD_PRODUCT_NOT_SURFACE` (WARNING; render falls back to `key`). Never an error: scans are
  as-built and a stale reference must not block saving.

## 4. Materials

### 4.1 Material sources, in priority order
1. `matchFloor` → the floor's current `MaterialRef` (built-in `floor/*` look or floor surface product). Follows floor changes and undo.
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

### 4.3 Texture mapping on a thin strip
Existing wall/floor UVs are metres; a 10 cm strip would sample a 0.6 m tile as a thin sliver. Rule: strip UV `u` = metres along the wall
(continuous across door cuts, as today); `v` = height in metres **on a longitudinal sample**: plank/wood maps are sampled with the plank's long axis
along `u` and `v` clamped into one plank width (no visible plank joints across the 10 cm face), tile/stone products sample the
grout-free middle of the tile (`v` offset to tile centre) so "match floor tile" shows body colour, not a grout line. Grain direction
must not rotate at corners. This needs a per-material `strip` sampling hint derived from `repeatWidth/Height` (no schema change). A texture that
cannot be sampled this way (strong pattern, mosaic) falls back to `paintHex`/mean colour; decided in 25b by a render fixture.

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
segments). Radii/bevels are `min(…, t/3, h/4)` so no self-intersection at min size. Flat normals per facet except bullnose/ogee, which carry
smoothed normals along the curve only. No CSG, no subdivision, no GLB.

### 6.2 Corners (mitre)
Per vertex between two enabled runs that reach the vertex, from the adjacent inward normals:
- Convex room corner (inside corner): both runs are trimmed to the bisector plane (45° mitre on a right angle); the inner profile lines meet at one point. No
  overlap, no coplanar tops (fixes today's t×t overlap).
- Reflex corner (outside corner): outside mitre; the two profiles meet at the bisector, projecting corner is a mitred joint, not a box.
- General angles: miter reach `t / tan(θ/2)` limited to 2×max(t) and to half the shorter adjacent run; beyond that a butt cap (bounded bevel) to avoid
  spikes. Diagonal walls, acute/obtuse/reflex are covered in tests.
- Different styles on the two sides (different profile/height/material): no mitre; each run ends with a closed cap, material ownership splits at the
  bisector. Off wall next to on wall: a run end cap, no filler.
- Fade ownership (existing rule, kept): a strip fades with its wall; a joined corner piece fades when **either** neighbour fades. Mitred pieces belong
  to their own wall, so a wall's strip includes its half-mitre and the separate corner-post mesh disappears for the new path (less draw calls, but
  the neighbour half remains visible while the other wall fades: accepted, same as a real wall).

### 6.3 Openings (doors, windows, passages)
- Cut spans per wall = openings with `sillHeight <= y(s) + ε` where `y(s)` is the floor-profile y at the span (LV-FP §3), merged and sorted as today.
  On a flat floor this equals today's `<= 1e-6`. Door leaf state is irrelevant; wall passages cut; windows with positive sill do not cut.
- v1 butts **at the rough-opening edge**; the end gets a cap. If a door/window product with a measured casing is later known (opening spec has
  `clearWidth/clearHeight` only, `schema.prisma:671-676`), the cut widens by the casing; recorded as Q5, not built.
- Grain/`u` continues across the cut (no restart).
- Sliding/barn doors (CV2-16g1b): the leaf back face stands 0.03 m off the wall; a skirting of t ≤ 0.02 clears it (checked in 16g1b §116);
  validation raises a WARNING when `t > 0.025` and a sliding leaf covers the wall span. Re-check at 25b.

### 6.4 Runs and cabinets
- **Behind kitchen runs:** for every `KitchenRun` attached to wall `w` (BASE or tall-reaching), the span `[from, to]` of the run along `w` is cut from
  the skirting of that wall (the plinth is the skirting there). Span comes from the engine's existing run geometry (`runPartsFor`/run footprint), not
  re-derived from `wall/fixedEnd/inset` (reuse one helper; if none exports the span, 25b adds one to the runs module and its tests). WALL-kind runs
  (upper cabinets, y ≥ 1.4 m) do not cut.
- **Loose cabinets/wardrobes** hugging a wall are not cut (a real fitter would scribe the board; a 15 mm intrusion into a carcass back is
  visually invisible). Validation gets no new error (same as today).
- **Scan-captured built-ins:** a captured wardrobe in a wall stays an object; the skirting stays in front of/around it per the wall's on/off. The
  user can switch the wall off (per-wall override) when the built-in reaches the floor.
- Structure boards (`structureBaseboards`: columns, interior walls) take the **room default style** (profile/material/height), obey global on/off,
  and are cut by the same floor-profile rule on their own face profiles (`structureFaceFloorProfile`). No per-structure override in v1.

### 6.5 Floor profile (stepped/sloped floors), consuming LV-FP
Skirting asks `wallFloorProfile(room, i)` (and the structure face variant) once per wall and builds per span (LV-FP §3, defaults kept):

| Span | Skirting |
| --- | --- |
| FLAT at y | strip bottom at y (not 0); height stays `h` above y |
| STEP (y0→y1) | the strip ends before the step; a vertical **return** (end cap, full profile height) closes it; no mitred upturn in v1 |
| SLOPE / STAIR | **not built in v1** (no schema source; LV-FP says they plug in later). Interface left: raked strip parallel to `slope`, or stepped along `treads` (default stepped). Until a source exists the profile never contains those span kinds |
| UNKNOWN | no strip |

- Corner posts/mitres only when the two adjacent y at the vertex are equal (LV-FP); otherwise each run gets an end cap, as the LV-FP test list
  requires (platform covering a wall end and a corner).
- A wall that lies on a platform edge: where the platform meets a room wall the profile reads the platform side (`SAMPLE_OFFSET`), so the board sits on
  the platform, hidden risers are not skirted. Raised-area risers themselves (free-standing edges) get **no** skirting in v1 (they are not walls).
- Door cut rule uses `y(s)`; doors below a raised floor are handled by `openingsBelowRaisedFloor.ts` (its output is the existing opening list; read, not
  duplicated). Check in 25c that a door opening onto a platform cuts and a door below it does not float a strip.
- A pure-flat room returns one FLAT 0 span per wall → identical geometry to the legacy builder when the new path is chosen with default style (test 2).
- Ceiling height/dropped ceilings do not touch skirting.

### 6.6 Curtains, radiators and other wall items
Skirting is not a placement obstacle (as today). Curtains hang ≥ 2 cm above the floor and are not affected; floor-length curtains/blinds ignore the
15 mm board. Radiators (stretchable, CV2-16e0) mount ≥ 10 cm above the floor: with the default h ≤ 12 cm this is fine; a validation WARNING
(`BASEBOARD_RADIATOR_CLEARANCE`) when h exceeds the lowest wall-mounted heater bottom is optional and deferred (Q6).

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
- Record before/after triangles, draw calls (incl. shadow), texture memory, frame p50/p95 over a fixed orbit on **one real Android WebView and one
  iOS WKWebView** (WebView is the shipping renderer, §1.1). Release gate: p95 regression ≤ 10 % vs the same room with legacy flat boards, or optimise.

## 8. Editor UX (web editor, also the mobile WebView)

Extend `BaseboardSection` in the Room sheet (`StyleSheets.tsx:346`); no new sheet, no new bridge message.

1. **Room level (default):** On/Off; **material** chips: Paint (existing swatches), Wood, Lacquer, PVC, Stone/Tile, "Match floor", and "Pick a finish product…"
   (opens the existing surface-product picker filtered to WALL/FLOOR products, reuse of CV2-16b1b UI); **profile** chips with a small side-view icon
   (flat / chamfered / bullnose / ogee); height (cm, slider 5–20 + stepper) and thickness (mm).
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
8. Scan: M8-09 writes `baseboard {key,height}` and, per wall, `walls[]` `enabled`; the schema in §3 accepts it unchanged.

## 9. Validation, save and old clients

- Schema: new fields optional; absent stay absent (no default injected by Zod); `walls` ≤ 64, unique `wallIndex`, `style` only with `enabled !== false`;
  enum rejection for unknown `profile` values. A **new** profile id added later breaks parsing on old clients, so new ids ship only after their
  capability has propagated (rule in §9.3). Parsing of every pre-CV2-25 payload is unchanged (fixture test).
- **Old designs** (no baseboard, or `{key,height[,thickness]}`): load, render, save, undo identically; no migration, no backfill.
- **Old clients** (web bundle/phone WebView cached before release strip the new keys with a non-strict `z.object`) would silently lose profile,
  material and overrides on their next save. Use the existing mechanism, add capability **`skirting-v1`**:
  `SCENE_CAPABILITIES += 'skirting-v1'`, `requiredSceneCapabilities` returns it when `baseboard` has any of `profile`, `productId`, `matchFloor`,
  `walls`; flag `SKIRTING_ENABLED` in `SCENE_CAPABILITY_FLAGS`; `SCENE_FEATURE_CHECKS['skirting-v1'] = 'assertSkirting'` (compile-time exhaustive).
  `assertSkirting`: new or changed new-field content needs the flag **and** the declared capability; removal-only edits never do (same rule as
  curtain layers). Web declares it in `X-Scene-Capabilities` (`editor.api.ts`, `EditorPage.capability.test.tsx` pattern). The mobile app sends the header
  through the same web code (WebView); no native change. Replace CV2-10's `skirtingPresetV1` DTO flag (it predates this mechanism).
- Server: the DTO schema limits apply; `validateScene` adds the §3 WARNINGs via the shared `resolveSkirtingWalls`. `GET` stays readable after room edits.
  Rejection precedes any scene/version/counter write. Ownership and `baseVersion` behaviour unchanged.
- **AI propose/merge** (`compose.ts`, `mergeProposal.ts`, `aiReview.ts`): the model keeps writing `{key,height}` only; merge uses `sameJson`
  on the whole object. Rule: a proposal that replaces `baseboard` must **preserve** the existing `profile/productId/matchFloor/walls` unless the
  user accepts the row; add a test (never auto-change existing items, `ai-existing-items` decision). The proposal vocabulary may later offer profile;
  not in this spec.
- Export: the SVG floor plan and DXF/PDF deliverables show wall/room geometry only; skirting has no plan symbol. Do not claim export parity.

## 10. Pricing and BOM (metres)

- **Take-off** `skirtingLength(room, scene)` (pure, scene-engine, shared by cost sheet and server): per enabled wall the sum of visible run lengths
  after door/run cuts, plus mitre allowances; per structure face the same; grouped by style (profile × material × height). Returned as
  `{ metres, pieces2_4 }` per group (2.4 m standard bar, waste via CV2-18's `wastePct` source or 10 % default; mitre waste = 1 × height per cut).
- v1 is **quantity only, no price line**: skirting stays out of `summarizeCost`, `itemCount`, inquiry snapshots and placement quotas. The cost
  sheet shows "Skirting: 18.4 m (≈ 8 bars)" and "Skirting is not priced" (TR/EN), so nothing reads as free. When the material is a surface product,
  its m² price is for the wall/floor and is **not** applied to skirting.
- Later (needs 5.2): priced by metre/bar from a `SKIRTING` surface product; line `skirting:<wallStyle>` with unit M, qty = billed metres, vendor
  from the product, waste rule per CV2-18. Owner decision before any price shows (Q3).

## 11. Tests

Engine (`packages/scene-engine`): 1 legacy byte-identical (no baseboard / flat coloured / missing thickness; structure boards unchanged), 2 flat-room
new path with default style equals legacy bounding box and total length, 3 each profile at min/default/max h and t (no inverted/zero-area triangles,
radii clamp), 4 mitre: rectangle, L, diagonal, acute, obtuse, reflex, short edge, different-style neighbours, off neighbour (caps, no filler),
5 door cuts: mid-wall, flush-corner, adjacent/overlapping, open passage, raised window, door on a platform, run cut (BASE yes, WALL no, spans from the
run helper), 6 floor profile: platform against a wall (FLAT 0, STEP, FLAT e, STEP, FLAT 0 at exact offsets, vertical returns), platform over a corner (no
post), UNKNOWN span, structure on platform, 7 `resolveSkirtingWalls` (inherit, snapshot, orphan, duplicate, `enabled:false`), 8 BOM lengths on a known room
with doors and a run, 9 determinism (same input → identical buffers).
Schema/API (`scene-schema`, `apps/api`): old payload fixtures parse identical; unknown profile rejected; duplicate `wallIndex` rejected; capability matrix (old
client strips → 409 `SCENE_CAPABILITY_REQUIRED` with `missing:['skirting-v1']`; removal-only allowed; flag off), no write on refusal; HTTP owner isolation;
`SCENE_FEATURE_CHECKS` keys test.
Web: store (preset set, per-wall off/override/reset, one history entry per drag, no-op = none, undo/redo/duplicate/save-reload), UI (target labelling, orphan
notice, TR/EN, ≥ 44 px), AI merge keeps new fields, `RoomShell` fade per wall with equal styles, disposal plateau after 50 switches.
E2E (isolated catalogue ports, extend `apps/web/e2e/baseboard.spec.ts`): create → pick profile+material → per-wall off → reload → persisted; old-client header → 409.
Visual: real WebGL images for each profile, door cut, mitre, platform step, with a negative control that fails when the new path is disabled.
Device: Android WebView + iOS WKWebView budgets (§7). Typecheck, lint, OpenAPI regenerate only for the additive change.

## 12. Step split and acceptance

| Step | Scope | Acceptance |
| --- | --- | --- |
| 25a schema + capability + resolver | `BaseboardSchema` new fields, superRefine, `skirting-v1` in `capabilities.ts`/`SCENE_FEATURE_CHECKS`/flag, `resolveSkirtingWalls`, WARNING codes, web header declaration; room-edit remap parity with `walls[]` (verify) | Old fixtures parse identical; capability matrix green; no UI authoring; no DB migration |
| 25b geometry | `skirting/` profiles, mitres, cuts incl. run span, texture sampling rule, built-in finishes (CC0 provenance), `RoomShell` new path behind `isLegacyBaseboard` | Legacy byte-identical; geometry tests 3–5; render fixtures; budgets §7 on emulator (device later) |
| 25c floor profile | consume `wallFloorProfile`/`structureFaceFloorProfile`: FLAT y, STEP returns, UNKNOWN, `y(s)` cut rule, corner rule; also applies to the legacy path only when raised areas exist (LV-FP byte-identical regression holds for none) | LV-FP §4 tests on the skirting side; platform fixtures |
| 25d editor UX + BOM | `BaseboardSection` extensions, store actions, product picker reuse, orphan notice, i18n, take-off + cost-sheet quantity line | Store/UI/e2e tests; one-entry drag undo; reload persistence |
| 25e release | flag on in test env, Android+iOS device budgets, independent web/mobile review, doc + ClickUp note | p95 ≤ 10 %; owner manual test list |
Order 25a → 25b → (25c, 25d in parallel after 25b) → 25e. Each part is its own spec/implementation/review/validation record. Rollout closed until
API guard, header, renderer and UI agree: 25a on `main` before any client can write new fields.

## 13. Differences from CV2-10 (to avoid two competing specs)
| Topic | CV2-10 | CV2-25 | Why |
| --- | --- | --- | --- |
| Preset storage | `preset` enum (7) | no enum; bundles are UI sugar over fields | vendor products later, no naming lock-in |
| Profiles | flat, chamfered, rounded | flat, chamfered, **bullnose** (= rounded, same id family), **ogee** | task text asks classic; ogee = the classic; owner 10-28 answer was triple first |
| Per-wall identity | `wallRef` oriented coordinates | `wallIndex` (like walls/openings/rails) | one identity scheme; complexity not justified |
| Old-client guard | DTO flag `skirtingPresetV1` | `skirting-v1` in `X-Scene-Capabilities` | mechanism now exists on main |
| Floor shape | boundary walls at y=0 only | consumes LV-FP (FLAT/STEP/UNKNOWN) | LV-FP is on main |
| Material | built-in generated only | also surface products and `matchFloor` | CV2-03r/16b1 surface products exist |
| Cost | exclusion note only | metres take-off + note, price later | BOM requested |
| Runs | not covered | cut behind BASE runs | plinth is the skirting |
| Structures | same flat strip | default style, floor profile aware | 53-B boards exist |

## 14. Dependencies on other windows
- **Editor window:** `StyleSheets.tsx`, `editor.store.ts`, `RoomShell.tsx`, `EditorPage.tsx` are shared files with active work (autosave, mobile UX).
  25d needs a slot and a merge order; the wall-pick/target switch and the "labelled Skirting" pattern should be agreed with them. i18n keys
  `editor.baseboard*` live in the shared locale files.
- **Roomplan / kot-plan LV window:** owns `floorProfile.ts`, `stepEdges`, raised areas (LV-4m `split`), stairs (P3-6) and the future SLOPE/STAIR
  sources. 25c needs: (1) their confirmation that the FLAT/STEP/UNKNOWN contract is stable and `y(s)` semantics (sill measured from base floor 0) are final;
  (2) a notice when SLOPE/STAIR sources land so the raked/stepped span is added (not blocking); (3) room-edit wall remap rules for `baseboard.walls`
  next to `scene.walls`.
- **Scan / M8-09 window:** may write `baseboard` and per-wall `enabled` from a scan (colour + "skirting present"); keep schema in §3 as the contract.
- **CV3 / kitchen runs:** a stable exported run footprint span helper (§6.4) and the run plinth height.
- **Catalogue (this window):** later `SKIRTING` surface target and per-metre price unit (§5.2), `structure.skirting` taxonomy use.
- **M9 / detector:** tell the M9 owner only if a skirting product class ever ships (none now).

## 15. Risks
1. **Mitre maths on general polygons** (acute/diagonal/reflex): spikes, inverted triangles. Mitigation: bounded reach, bevel fallback, fixture suite, flat caps for exotic cases.
2. **Old clients stripping fields** (cached WebView bundle): the capability guard is the only protection; ship 25a first and keep the flag off until
   the minimum client version is known. Cost: some users see 409 "reload".
3. **Texture on a thin strip** may look wrong for patterned products; fallback to mean/paint colour keeps it safe but plain.
4. **Perf on low-end phones** (draw calls + shadow): budgets in §7, device-measured gate.
5. **`wallIndex` drift** on polygon edits if `walls[]` itself has none: orphan retention + WARNING, never silent reassignment.
6. **Visual conflict with cabinets** (loose carcass vs 15 mm board) remains; cheap, unchanged from today.
7. **Door casing**: board ends at the rough opening; slightly wrong vs a real jamb. Visual only.
8. **Scope creep** to LED/recessed profiles; keep behind separate specs.
9. Editor shared files: merge conflicts with other windows (§14).

## 16. Owner questions (Turkish, short, with recommendation)
1. Profil seti: düz, pahlı, **bullnose (yuvarlak)**, **ogee (klasik)** ile başlayalım mı, yoksa 10-28 kararındaki üçlü (düz/pahlı/yuvarlak) yeterli, klasik sonra mı? Öneri: dörtlü, klasik en son adımda.
2. Malzeme olarak mevcut yüzey ürünleri (boya, parke, karo) ve "zemin ile aynı" seçilebilsin mi? Öneri: evet, ayrı süpürgelik ürünü olmadan.
3. Satıcılar metre fiyatıyla süpürgelik ürünü satacak mı (ayrı `SKIRTING` hedefi, metre fiyat birimi)? Öneri: bu görevin dışında, sonraki iş; şimdilik sadece metraj, fiyat yok.
4. LED kanallı alüminyum ve gömme/gölge boşluklu süpürgelik bu görevden çıkarılsın mı? Öneri: evet, ayrı spec (ışık + duvar katmanı gerektirir).
5. Kapı söve/pervaz genişliği (7–9 cm) için kapı ürünlerine ölçü eklenip süpürgelik pervazda mı bitsin, yoksa açıklık kenarında mı? Öneri: şimdilik açıklık kenarı.
6. Mutfak tezgâh altı (baza) arkasında süpürgelik otomatik kesilsin mi? Öneri: evet (gerçekte baza süpürgelik görevi görür).
7. Yapı yüzleri (kolon, ara duvar) oda varsayılanıyla mı gitsin, kendi ayarı olsun mu? Öneri: oda varsayılanı.
8. Eski istemcilerde kaydetme 409 "yeniden yükle" ile engellensin mi (diğer yetenekler gibi)? Öneri: evet.

## 17. Review log
| Rev | Date | Change |
| --- | --- | --- |
| 1 | 2026-11-12 | First spec on 82253d27, written by the interior-architect agent for the catalogue window; architect sub-agent review pending. |
