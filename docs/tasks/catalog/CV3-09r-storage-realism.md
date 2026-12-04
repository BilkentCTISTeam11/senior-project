# CV3-09r — Storage realism (plan)

Status: 09r-1 built (see section 6a), 09r-3 built (section 6b); the other parts are planned. Owner request (Dilara): "ürünlerin gerçekçiliğini de arttıralım" — make the configured
storage (wardrobe, bookcase, TV unit, vestiyer) look more realistic in the editor and in the Render view.
Base: `feature/cv3-09m`. Depends on nothing new; every part below is behind `CUSTOM_STORAGE_ENABLED` like the rest of CV3-09.

## 1. What we have today (read before changing anything)

- Geometry: `packages/scene-engine/src/carcass/` (`builder.ts` `Builder.box`, `partFormat.ts`, `mesh.ts`) and
  `packages/scene-engine/src/storage/` — every Part is an axis-aligned box (12 tris), 0.1 mm integer units.
  `mesh.ts` already writes UVs in metres with U along the grain axis (`grainAlongLength`), so grain direction is solved.
- Editor meshes: `apps/web/src/editor/three/StorageItemMesh.tsx` + `storageMeshes.ts` (closed = one merged mesh per
  material variant, open = static mesh + one group per motion group), `ConfiguredItemMesh.tsx` (kitchen and storage).
- Materials: `apps/web/src/editor/three/cabinetMaterials.ts` — `MeshStandardMaterial` per module slot; wood keys get
  a shared 512² procedural canvas grain (colour only, no normal / roughness map); fluted fronts get a 4×64 generated
  normal map; cane gets a 64² canvas map. Finish defs (colour, roughness, metalness, grain tile) in
  `apps/web/src/editor/materials.ts`. Glass: `glassMaterial.ts` (live) and `render/renderMaterials.ts` (path tracer:
  MeshPhysical, transmission 1).
- Handles: `HandleStyle = 'bar' | 'knob' | 'gola'` (`carcass/constants.ts`, `builder.ts`) — all boxes; gola = no part.
- Fill: `storage/fill.ts` + `fillMesh.ts` — instanced unit boxes (books, stacks, boxes) and a 24-tri garment, flat colour
  per tint, untextured.
- Lights: `Lights.tsx` — ambient + hemisphere-style base, sun, lamp slots, area lights in `high`. The metal
  environment (`editorEnvironment.ts`) is applied only to catalogue GLB metals in `PlacedItemMesh.tsx`, not to
  cabinet/storage materials.
- Render view (LV-8i): `render/buildRenderScene.ts` converts live materials through `renderMaterials.ts`; storage goes
  through the same conversion, so anything we add must survive it (maps kept, MeshPhysical glass, metals restored).
- Budgets (`CV3-09-storage-systems.md` §10): S0 ≤ 60 calls / 14k tris, S1 ≤ 85 / 18k, S2 ≤ 100 / 22k; phone gate LPM
  p50 ≥ 29 / p10 ≥ 25 fps, normal p10 ≥ 45. Measured (`CV3-09-validation.md`): closed 17–21 calls / ~3k tris, two
  open ~45 / ~3.9k. Triangles have ~4× headroom; draw calls ~2× in S2. §11: textures generated procedurally, no new
  dependency — this plan keeps that rule (see §4).

## 2. Why it looks fake

Ranked by how much they hurt in the owner's screenshot (dark, flat carcass):

1. **No reflections / dead lighting on panels.** Cabinet materials have no environment map, so a roughness 0.6–0.95
   lacquer or wood gets only diffuse light + one spec highlight. Dark finishes read as flat black silhouettes. This is the
   biggest single cause of "dark and flat".
2. **Razor-sharp box edges, no edge banding.** Real panels have a 1–2 mm radius and a visible banded edge that catches
   light; ours are 90° with the same shading as the face, so parts merge into one block.
3. **No contact shadow / AO.** Inside corners, under shelves, behind doors in gaps — all lit the same. The 2–3 mm front
   gaps disappear, so doors don't read as separate doors.
4. **Grain is colour-only.** No roughness variation or micro-normal, so wood looks printed; the same 512² tile repeats
   identically on every part (no per-part offset).
5. **Interior too dark when open.** A deep carcass behind an open door gets almost no direct light.
6. **Handles and rails are plain boxes**, metal without environment reads as grey plastic.
7. **Glass / mirror** in the live view is a flat transparent tint; mirror does not reflect anything.
8. **Fill too blocky**: books are identical boxes in a row, garments are one tapered slab.

Note: headless screenshots use SwiftShader / software WebGL and look near-black regardless; all before/after evidence
must come from a real-GPU browser (owner's Mac Chrome via the dev servers on 3201/5374, or the iPhone).

## 3. Improvements, ranked (cost / benefit / phone impact)

| # | Change | Benefit | Cost | Phone impact |
|---|---|---|---|---|
| R1 | Environment map on cabinet + storage materials (reuse `editorEnvironment`, low `envMapIntensity` 0.3–0.6 per finish; lacquer gloss higher) | Very high: kills "flat black" | S | 0 draw calls; one shared PMREM already built for GLB metals; small fragment cost |
| R2 | Edge treatment: a per-face edge mask in the shader (UV-distance-to-edge → slightly lighter + rougher band, and a bevel-like normal tilt within ~1.5 mm) via `onBeforeCompile`, plus banding colour per finish | High: parts separate, edges catch light | M | 0 calls, 0 tris; a few ALU ops. Needs a second UV/attribute with face size (see P2) |
| R3 | Cheap AO: (a) per-vertex AO baked in `mesh.ts` for interior faces (darken near inside corners, under shelves, back panel) as a vertex colour; (b) a dark "gap" line by tinting front edges | High: depth inside, doors read separately | M | 0 calls; +1 vertex attribute (colour), ~+12 bytes/vertex. No SSAO (too costly on phone) |
| R4 | Wood: add a generated roughness map + faint normal from the same grain seed, per-part UV offset/flip so neighbouring panels don't match | Medium-high | S–M | +2 shared textures per wood key (512², ~1 MB each uncompressed with mips); 0 calls |
| R5 | Interior light when open: a cheap "interior lift" (emissive/ambient boost on interior-variant material while open) + optional LED strip (thin emissive box under top / shelves, owner toggle) | Medium: open state readable | S | LED = +1 call per open module max; boost = 0 |
| R6 | Handle meshes: low-poly bar (8-sided tube + 2 posts, ~60 tris), knob (12-sided, ~50 tris), gola profile (L-section extrusion, 8 tris/length) with brushed-metal material + env | Medium | M | +~100 tris per front; handles are already one merged variant → 0 extra calls |
| R7 | Glass/mirror: live glass gets env reflection + Fresnel-ish opacity (MeshPhysical without transmission); mirror uses env map at roughness 0.05 (no real-time reflection) | Medium for vitrines / vestiyer mirror | S | 0 calls |
| R8 | Fill: books with varied height/depth/tilt per instance (already instanced; vary scale + 8–10 spine colours from a muted palette), a spine-band texture atlas (procedural 256²), occasional leaning book; hangers as a thin wire mesh (~40 tris) + garment body with shoulders and hem (~60 tris), fabric roughness 1 | Medium | M | Instanced → 0 extra calls; tris +~40 per garment (fill cap 400 instances → worst +16k; keep garments ≤ 60 per scene or LOD to the old mesh on phone) |
| R9 | Lacquer/paint: matte vs satin vs gloss roughness per finish (0.85 / 0.5 / 0.2) with a clearcoat on gloss in the Render view only | Low-medium | S | 0 (clearcoat only in tracer) |

Not planned: real geometric bevels (×10 tris per part, breaks merged-mesh + golden snapshots), SSAO/N8AO (new
dependency + full-screen pass on phone), lightmap baking (no offline pipeline), third-party PBR packs (see §4).

## 4. Textures: source, size, sharing

- **All procedural, in code** (as today in `cabinetMaterials.ts` / `surfaceTextures.ts`): grain colour, roughness and
  normal from one seed; edge mask is analytic in the shader; book spine atlas painted on canvas. This keeps §11 of the
  storage spec (no third-party assets) and needs no licence entries.
- If the owner wants photographic wood later: only CC0 (e.g. ambientCG / Poly Haven), recorded in a new
  `apps/web/public/textures/LICENSES.md` in the `seed/assets/LICENSES.md` format (file, source URL, author, licence).
  No GPL/AGPL, no "free for personal use". That is an owner decision (Q3), not part of this plan's parts.
- Sizes: 512² for wood maps (256² on phone, chosen by `isPhone` tier), 4×64 flutes, 64² cane, 256² spines. KTX2/basis
  is not used in the app today and would need a transcoder dependency → not used; canvas textures with mipmaps.
- Sharing: one texture set per finish key in the existing `grains` cache (never per item); materials stay per module
  slot (fade + recess masks need that) but share programs. Rough memory: worst case 6 wood keys × 3 maps × ~1.4 MB
  (512² RGBA + mips) ≈ 25 MB desktop, ≈ 6 MB phone at 256². Normal + roughness can be packed into one RGBA (R/G normal,
  B roughness) to cut to 2 maps per key.

## 5. Budgets after the change

| State | Calls now (measured) | Calls after (target) | Tris after (target) | §10 limit |
|---|---|---|---|---|
| S0 all closed | 17–21 | ≤ 24 | ≤ 8k | 60 / 14k |
| S1 one open + fill | ~30 | ≤ 36 (+LED) | ≤ 12k | 85 / 18k |
| S2 two open | ~45 | ≤ 52 | ≤ 16k | 100 / 22k |

Texture memory target: ≤ 30 MB desktop, ≤ 8 MB phone for storage. Phone gate unchanged (§10). If it fails, in order:
drop R2 normal tilt on phone (keep colour band), R8 garments back to the old mesh, LED strips off on phone, 256² → 128².
`window.__storagePerf` gains `textureBytes` so validation can record it.

## 6. Parts (one implementation agent each)

Each part: own small commits; screenshots before/after taken on a real GPU (owner's Mac Chrome at the 5374 dev server,
same camera bookmarks as `CV3-09m-before/after`), saved under `docs/tasks/catalog/CV3-09r-<part>-before|after/`;
`?perf=1` numbers for S0/S2 appended to `CV3-09-validation.md`. Kitchen must look unchanged unless Q1 says otherwise —
gate every change on a `storage` flag in the material look until Q1 is answered, and add a kitchen screenshot to each
part's evidence to prove it.

- **09r-1 Environment + finish tuning (R1, R9).** Files: `cabinetMaterials.ts`, `materials.ts` (add `envIntensity`,
  edge colour fields), `StorageItemMesh.tsx` (pass the shared env), `editorEnvironment.ts` (export getter only).
  Done when: dark finishes show soft reflections, no new draw call, Render view still matches (tracer ignores envMap or
  uses its own env — check `renderMaterials.ts` keeps maps), unit test that the env texture is shared, not disposed by a module.
- **09r-2 Edge attribute + shader edge band (R2).** Files: `carcass/mesh.ts` (add a per-vertex `faceSize` / edge-UV
  attribute; update golden snapshots deliberately), `cabinetMaterials.ts` (`onBeforeCompile` chunk, composed with the
  existing recess-mask hook in `recessMaterials.ts`), finish defs (banding colour). Done when: 1–2 mm lighter band visible
  on every panel edge at 1 m distance, fronts separate visually, golden diff reviewed, recess masks still work, tracer
  path documented (band baked into nothing → acceptable, or emulate with a tiny emissive term; owner sees both).
- **09r-3 Baked vertex AO (R3).** Files: `carcass/mesh.ts` (AO per vertex from part role + position: interior faces
  near corners / under TOP/SHELF darker, 0.55–1.0), `storageMeshes.ts` (keep the attribute through merges),
  material `vertexColors`. Done when: inside of an open wardrobe has visible corner darkening, closed exterior unchanged,
  property test: AO in [0.5,1], exterior faces = 1; Render view uses vertex colour or ignores it consistently.
- **09r-4 Wood maps (R4).** Files: `cabinetMaterials.ts`, `surfaceTextures.ts`, `carcass/mesh.ts` (per-part UV offset
  from part key hash). Done when: roughness/normal maps from the grain seed, neighbouring doors don't share the same
  pattern, phone tier uses 256², memory number recorded.
- **09r-5 Handles (R6).** Files: `carcass/builder.ts` / `storage/front.ts` (handle parts stay boxes for feasibility;
  mesh swaps the box for a template by `HandleStyle`), new `carcass/handleMesh.ts` (pure, deterministic), brushed metal
  look + env. Done when: bar/knob/gola read as metal hardware, tri count per handle ≤ 100, raycast `partRanges` still
  resolve the handle part, open/close animation unchanged.
- **09r-6 Open-state interior light (R5).** Files: `StorageItemMesh.tsx`, `storageMeshes.ts`, optional LED part in
  `storage/interior.ts` behind an option `interior.led` (schema change → ask Ulaş/owner first). Done when: an open
  dark-finish wardrobe interior is readable in the Mac screenshot; LED (if accepted) adds ≤ 1 call per open module.
- **09r-7 Glass and mirror (R7).** Files: `glassMaterial.ts`, `cabinetMaterials.ts`, `renderMaterials.ts` check.
  Done when: vitrine glass shows env reflection at grazing angles, mirror reads as a mirror, tracer still converts glass
  to transmission.
- **09r-8 Fill realism (R8).** Files: `storage/fill.ts` (deterministic per-slot variation: height 0.75–1.0, depth,
  tilt, 8–10 spine tints, rare leaning book), `storage/fillMesh.ts` (hanger + garment meshes), `StorageFillLayer.tsx`
  (spine atlas). Done when: a filled bookcase looks like a shelf of books, wardrobe shows hangers, fill tests updated,
  fill cap and triangle budget hold in S2.
- **09r-9 Validation.** Re-run the §10 phone gate on the reference iPhone (LPM + normal), record calls / tris / texture
  bytes / fps in `CV3-09-validation.md`, plus a Render-view before/after of the perf scene. Done when the gate passes or
  the §5 fallbacks are applied and recorded.

Order: 09r-1 → 09r-3 → 09r-2 → 09r-4 → 09r-5 → 09r-8 → 09r-6 → 09r-7 → 09r-9. 09r-1 alone probably fixes most of
the owner's "dark and flat" complaint; ship it first and re-ask the owner before investing in the rest.

## 6a. 09r-1 as built (2026-11-29)

Kitchen and storage both go through `createCabinetMaterial`, so both changed (owner decision 1). Geometry and digests are untouched.

- `materials.ts`: every cabinet def has a `finish` class (`cabinetFinishOf`: handle./metal. keys = metal, glass or see-through = glass,
  grain = wood, else roughness <= 0.3 gloss, <= 0.6 satin, otherwise matte; mirror and the storage glass tints are named). A colour
  override keeps its slot default's class. `CABINET_FINISH_LOOKS` holds the per-class settings.
- `cabinetMaterials.ts`: `useCabinetEnvironment()` takes the same cached, prefiltered `editorEnvironment(gl)` the catalogue metals use
  (one per renderer, never disposed by a material, rebuilt by `EnvironmentLifecycle` after a context restore because it swaps by
  traversing the scene). `createCabinetMaterial(look, environment)` sets `envMap`, `envMapIntensity` and the class's roughness /
  metalness. Without an environment (no usable renderer) the old plain values stay. `useCabinetEnvIntensity` scales the strength with
  the day/night base light (uniform only, no recompile).
- Render view: the plain `metalness` / `envMapIntensity` go to `userData.renderOriginal`, which `standardClone` already restores
  (and it clears `envMap`), so the tracer sees plain materials as before, except gloss roughness 0.18/0.3 -> 0.15.
- No new draw calls, no new textures (the environment already exists once per renderer). Texture memory: +0.

Before / after (storage and kitchen):

| Class | Example keys | Before: roughness / metalness / env | After: roughness / metalness / env intensity |
|---|---|---|---|
| matte | front.lake-black-matt, anthracite-matt, carcass.black-matt, white-matt | 0.75-0.85 / 0 / none | unchanged / 0 / 0.30 |
| satin | front.lake-navy-deep, lake-white-silk, worktop.black-compact | 0.5-0.6 / 0 / none | unchanged / 0 / 0.45 |
| gloss | front.white-gloss, lake-gloss-anthracite, carcass.cream-gloss (0.3), worktop quartz | 0.18-0.3 / 0 / none | 0.15 / 0 / 0.80 |
| wood | front.walnut, oak-*, carcass.oak-light, worktop.oak | 0.55-0.7 / 0 / none | unchanged / 0 / 0.35 |
| metal | handle.*, metal.chrome/black/bronze | 0.4-0.45 / 0 / none | 0.30 / 0.90 / 0.70 |
| glass | glass.clear, bronze, fume | 0.05 / 0 / none | unchanged / 0 / 0.80 |
| mirror | glass.mirror | 0.04 / 0 / none | 0.04 / 0.90 / 1.00 |

At night every strength is multiplied by interior base light / day base light (same rule as the catalogue metals).

**Night fix (2026-11-29, owner: "at night the white ones glow a lot").** Cause: the room environment is a fixed bright room and lights a surface diffusely too; at night the strength only fell to 0.07/0.15 = 0.47 of day while the real lamps and moon are far weaker, so light finishes (white/cream, matte and gloss) read self-lit. No emissive is set on cabinet materials and tone mapping is unchanged, so neither is involved. Now `cabinetEnvStrength(base, luminance, mode)` (cabinetMaterials.ts): strength = class strength x (light ratio squared, 0.22 at night) x (1 - cut x luminance of the finish colour), cut 0.2 by day (white matte 0.30 -> about 0.25, dark finishes unchanged) and 0.6 at night (white matte about 0.03, dark matte about 0.07, dark gloss about 0.18, so dark finishes keep a faint reflection). Metal, mirror and glass use no colour cut (they reflect, they do not diffuse).

**What the owner should look at (http://localhost:5374, a real GPU; headless screenshots cannot judge this):**

1. Wardrobe in a dark finish (lake-black-matt / anthracite): the doors should show a soft lighter sheen on the upper and edge
   areas and read as a surface, not a flat black cut-out; the carcass sides next to it likewise.
2. Wardrobe in a light finish (white / cream): must not look washed out or glowing; if it does, matte 0.30 is too high.
3. Gloss finish (white-gloss, lake-gloss-anthracite): clear soft room reflection that moves when you orbit.
4. Wood (walnut, oak): grain still visible, slightly more lively, not shiny.
5. Metal handles and rails (steel, black, bronze, gold): they should look like metal (bright and dark bands while orbiting), not grey
   or black plastic; knob and bar both.
6. Glass doors / vitrine: faint reflection; the contents still clearly visible. Mirror: bright and reflective.
7. A kitchen run (cabinets, handles, worktop): looks different on purpose (decision 1); check nothing is blown out, worktops
   (quartz, granite) are not too glossy.
8. Switch the room to night: reflections dim with the room, nothing glows.
9. Render view: materials look as before (no black metals, no env on cabinets), gloss slightly sharper highlight.

If a class is too strong or too weak, change only its `CABINET_FINISH_LOOKS` row in `apps/web/src/editor/materials.ts`.

## 6b. 09r-3 as built (2026-11-29): inside-carcass shading

Baked per-vertex ambient occlusion, no screen-space pass, no new draw call, no new texture.

- `carcass/ao.ts` + `carcass/mesh.ts`: `partsToMeshSet(parts, filter, { ao })` adds `MeshData.ao` (one factor per vertex) to the carcass slot. Only
  static carcass panels are shaded, and only faces that look into a closed-in cavity (blocked on at least 4 of 5 axis directions, inside the
  SIDE/TOP/BOTTOM/BACK envelope, not buried in another panel). Those faces become a 3x3 grid (a vertex `AO_RADIUS` = 12 cm in from each
  edge, UVs unchanged) so corners and depth can get a gradient; every other face, the exterior included, stays the plain quad with factor 1.
- Factor: `1 - 0.75 * (1 - contact)` with `contact` = product over nearby panels of `1 - 0.28 * (1 - d/12 cm)^2`, times a depth fade
  (up to -12 % towards the back) and -8 % on downward faces (shelf and top undersides), clamped to [0.55, 1]. One wall at the edge about 0.80,
  an inside corner about 0.68, the deepest back corner about 0.6. The lit middle of a face stays 0.9-1, so the interior reads somewhat lit, not as a hole.
- Web: `toGeometry` turns `ao` into a grey `color` attribute; carcass materials are made with `vertexColors` (`createCabinetMaterial(..., bakedAo)`), so
  the factor dims the diffuse and the room environment alike. A carcass geometry always has the attribute (white when nothing is shaded).
  The Render view clears `vertexColors` on these materials (`bakedAo` flag): its tracer lights the cavity itself, so no double darkening.
- Kitchen: same code path (`ConfiguredItemMesh`, single modules). Faces behind an opaque front are not subdivided (`cullBehindFronts`), so closed
  kitchen doors and closed storage cost nothing; open-fronted kitchen modules get the shading. Default `partsToMeshData` output is unchanged, so
  `kitchen-digest.txt` and the kitchen differential test are untouched (the web opts in).
- Budget: open wardrobe (1.2 m, default interior) +under 450 triangles in the carcass mesh (test bound), about +10 % of the measured ~3.9k open scene;
  closed adds only for open/glass zones. +3 floats per carcass vertex (about 12 bytes x ~1.5k vertices per open module). Draw calls and textures: +0.
- Not shaded: parts of a motion group (drawer boxes while open, doors), fill, the run-level parts (worktop, plinth). Drawer boxes keep the plain look.

**What the owner should look at (http://localhost:5374, hard refresh; the engine bundle was rebuilt):**

1. Open wardrobe (door open, dark and light finish): the inside corners, the floor next to the walls, the back panel and the undersides of the
   shelves and the top are visibly darker, the middle of the back and the shelf tops stay lit. It must read as depth, not as a black hole.
2. Open bookcase (lower closed zone with doors open, upper open shelves): each shelf cell has soft corner darkening; the books/fill still read well.
3. Kitchen: an open-fronted or door-open cabinet (if you have one) shows the same corner darkening; closed kitchen cabinets look as before.
4. Day and night: switch the room to night; the interior gets darker with the room but the corners still separate from the open middle (the factor is
   multiplied into the light, it adds no glow). Dark finishes should not become a uniform black.
5. Closed exterior unchanged (no darkening on outer sides, tops, fronts); no banding or checker lines on large panels (the 3x3 grid should be invisible).
6. Render view: the cavity is lit by the tracer itself (no baked factor), nothing looks double dark.

Tune: `AO_MIN`, `CONTACT`, `CONTACT_SCALE`, `DEPTH_CUT`, `DOWN_CUT` at the top of `packages/scene-engine/src/carcass/ao.ts` (rebuild scene-engine; Vite then reloads).

## 6c. 09r-2 as built (2026-11-29): edge band

A lighter, slightly rounded band along every panel edge, drawn in the fragment shader: no extra triangles, no extra draw call, no texture.

- Engine: `partsToMeshSet(parts, filter, { edge: true })` gives the carcass and front meshes `MeshData.edge` (4 floats per vertex: position inside the flat face and the
  face extent, metres). Opt-in, so default meshes and `kitchen-digest.txt` are unchanged; `mergeMeshData` carries it (zeros = no band). Handles, glass, mirror and metal get none.
- Web: `edgeBand.ts` patches `MeshStandardMaterial` (`onBeforeCompile`, constant program cache key `edge-band-v1`, all numbers baked into the GLSL, so every banded
  cabinet material shares one program and nothing grows per item). `toGeometry` turns `edge` into the `aEdge` attribute. `createCabinetMaterial(look, env, bakedAo, edgeBand)`:
  carcass and front slots of storage and kitchen modules (`EDGE_BAND_SLOTS`), never a see-through look. It composes with the recess-mask hook (that hook keeps the previous
  `onBeforeCompile` and appends to the cache key).
- Look: distance `d` to the nearest face edge. `d < width`: diffuse becomes `colour * gain + add` (anti-aliased with `fwidth`). Just inside it a faint shade (`roundDark` over
  `roundWidth`) hints at the softened corner. A thin face (< `thinFace`, the 18 mm side of a panel) is all band. The band fades out between `fadeNear` and `fadeFar` metres per
  pixel, so far away it is gone instead of shimmering. It is applied after the grain map and the baked occlusion, so it follows both.
- Render view: the tracer gets plain materials (it never reads shader hooks or `aEdge`), so no band there; physically the band is a sub-2 mm detail the tracer would not resolve anyway.
- Not done: kitchen runs (worktop, plinth: `RunPartsLayer`) have no band yet; a band also shows where a shelf meets a side panel (hidden by the 09r-3 shade at that spot, 1.8 mm).
- Also fixed on the way: `.map(toGeometry)` in `RoomShell.tsx` passed the array index as the 09r-3 `withAo` flag (typecheck error since 7bc5f5b9/c278cc79).

**Tuning constants** (`EDGE_BAND` at the top of `apps/web/src/editor/three/edgeBand.ts`; Vite reloads, no engine rebuild): `width` 0.0018 m, `gain` 1.16, `add` 0.035,
`roundWidth` 0.0013 m, `roundDark` 0.07, `thinFace` 0.03 m, `fadeNear` 0.0025 and `fadeFar` 0.007 (metres per pixel, about 2.5 m and 7 m from the camera). Bump
`EDGE_BAND_PROGRAM_KEY` if you edit the GLSL itself.

**What the owner should look at (http://localhost:5374, hard refresh; needs a restart only if the engine bundle is stale, it was rebuilt):**

1. Closed wardrobe at about 1 m: every door shows a thin lighter edge on its outline, so neighbouring doors and the carcass read as separate pieces; the corners look very slightly softened, not sharp.
2. Dark and light finishes, and a wood finish: the band is lighter than the face in all (on white it is subtle), the grain is not covered, no colour tint.
3. Open door: the 18 mm side of the door and of the carcass panels reads as a pale edge strip; shelves show it on their front edge.
4. Zoom out to the whole room: the band melts away (no shimmer, no moire on the door outlines while you orbit).
5. Night: the band is as dark as the surface (it changes the colour, not the light); the 09r-1 reflections and the 09r-3 corner shading still look the same.
6. Kitchen cabinets: same band on doors and carcass; the worktop is unchanged (not banded yet).
7. Glass door, mirror and handles: no band. Render view: the doors show no extra line (expected), nothing broken. Phone: same look.

## 6d. 09r-4 as built (2026-11-29): wood maps

- One shared fine-relief texture per wood key (`cabinetReliefMap`, `relief:<key>` in the `grains` cache beside the colour grain; never per item or per module): one RGBA
  `DataTexture`, R = height (used as `bumpMap`), G = roughness (used as `roughnessMap`). Painted from the same seed and the same draw sequence as the colour grain, so
  ridges and pores sit under the visible lines (light lines raised, dark lines pores) plus faint fibre noise. A material gets it only for wood (`grain`), not for flat keys, cane
  or a fluted front (its flute normal map wins). Material roughness is divided by `RELIEF_ROUGHNESS_MEAN` (0.85), so a finish keeps its overall roughness; pores are rougher, ridges slightly smoother. No shine added.
- Per-part offset: engine `partsToMeshSet(parts, filter, { grainSeed })` shifts (and for half the parts mirrors, across U only; the grain never turns) the UVs of carcass and front
  parts from `grainShiftOf(seed, part.key)` (FNV hash, offsets 0..6.4 m, any value is valid because the texture repeats). The seed is the item id, so the two doors of one bölüm, the
  bölümler of a run and kitchen modules all differ; closed and open builds agree (a swinging door keeps its pattern). Opt-in: without a seed meshes are unchanged; the edge-band data keeps the face's own coordinates.
- Size: 512² on desktop and phone (owner: same look on a phone). Memory: about 1.4 MB per wood key with mips (R4 is the only added texture), a scene with 6 wood keys adds about 8 MB. `__storagePerf.textureBytes` is left to 09r-9.
- Render view: the cloned material keeps the maps and the roughness; unchanged otherwise. Not re-checked in a browser in this part.
- Tuning: `WOOD_BUMP_SCALE` (0.8), `RELIEF_ROUGHNESS_MEAN`, the fibre noise amplitude in `paintRelief` (all in `cabinetMaterials.ts`; Vite reloads). Engine rebuilt: reload the page; restart only if the engine bundle looks stale.
- Evidence (GPU, Metal): `docs/tasks/catalog/CV3-09r-after/` wardrobe closed/open/close-up/night, bookcase, kitchen.

## 6e. 09r-5 as built (2026-12-01): handle meshes

- The Part list is unchanged: every handle stays a box (feasibility, cut lists, digests). Engine `partsToMeshSet(parts, filter, { handles: true })` swaps each
  handle-slot box for a template from `carcass/handleMesh.ts` (pure, deterministic) that fills the same bounds (`partBounds`): a round bar on two posts (56 tris, runs along the
  box's longer side, horizontal or vertical), a knob for a cube box (stem + head + bevel, 96 tris), and for a gola `RAIL` an L section (24 tris) along the rail's longer
  horizontal side (x for a front run, z for the corner rail). All ≤ 100 tris per handle. Opt-in: without `handles` meshes are unchanged.
- `partRanges` keep one range per handle part (only the count changes), so raycast picking and the open/close motion groups still resolve the handle part.
- Web: `storageMeshes.ts` (closed and open builds) and kitchen `ConfiguredItemMesh.tsx` pass `handles: true`.
- Tests: `carcass/handleMesh.test.ts` (counts, bounds = part box, each style, every line template). Not done here: a brushed-metal material/env tweak for the
  handle slot and a GPU visual check; the handle slot keeps its existing material.
- Tuning: `HANDLE_LOOK` in `handleMesh.ts` (sides, post radius/inset, stem share, gola wall). Engine rebuilt.

## 6f. 09r-8 as built (2026-12-01): fill realism, plus the handle metal

- Engine `storage/fill.ts`, still pure and seeded per item id + zone + cell / rail (`fillRng`): a shelf row has a nominal height and
  depth; books come in series of 1-5 (same spine tint, height and depth: a boxed set) and singles, each 0.75-1.0 of the row height and
  0.85-1.0 of its depth, front edges in line. About one book in ten stands tilted 1-3 degrees (placed by its tilted extent, so it never
  cuts a neighbour); lying stacks shrink upwards; the rare leaning last book stays. Spines use ten spine tints (`FILL_SPINE_TINTS`, 16..25).
- Wardrobes: every garment hangs on a hanger, a thin `BOX` bar right under the rail (one hanger tint per rail: wood, black or white),
  so hangers cost no extra draw. Garments vary per slot: short (0.6-0.85 m) or long (0.9-1.1 m), 0.82-1.0 of the shoulder width,
  garment tints incl. five deep clothing colours. `fillMesh.ts`: the garment is now a neck / sloping-shoulder / hem outline extruded
  through its thickness (20 tris, was 24).
- Budgets: still two instanced draws per item. Hangers ride on the garment cap (outside the 160 box cap), so the worst case is
  160 x 12 + 24 x (20 + 12) = 2 688 fill tris per item (was about 2 600), well inside the S1/S2 tri targets. No textures: the
  spine atlas of the plan was not built; per-instance spine colours carry the look (no texture memory added).
- Web: `instancedBoxes.ts` `FILL_PALETTE` grows to `FILL_PALETTE_SIZE` (34): general 0..15, spines, hangers, deep garments.
  `StorageFillLayer.tsx` is unchanged.
- Handle metal (left over from 09r-5): a new `brushed` finish class for every `handle.*` key (and a custom handle colour), on the shared
  room environment like the other finishes: metalness 1, roughness 0.38, env 0.9; rails (`metal.*`) keep `metal`. No texture, same
  program as the other cabinet materials; materials stay per module (item fade writes opacity), the env map and program are shared.
- Tests: `fill.test.ts` (realism block: variation, series, tilt, row heights 0.75-1.0, hanger under every garment, caps keep pairs;
  goldens regenerated), `fillMesh.test.ts`, web `storageFillState.test.ts` (palette), `materials.test.ts` / `cabinetMaterials.test.ts`
  (brushed). Not done: GPU visual check, phone gate (09r-9).

## 6g. 09r-6 as built (2026-12-01): open-state interior light and the LED option

- Schema: `StorageInterior.led` (`z.boolean().optional()`, `interior.led`); absent = off, so saved scenes parse unchanged. Editors write
  `true` or drop the key. The API validates with the same schema package: no DB change, no migration.
- Engine: `ResolvedInterior.led?: true`; `fitInterior` keeps it. New role `LED_STRIP` (hardware, `metal` slot, in the interior roles, so
  culled behind a closed door and shown in an open or glass zone). `ledStrips` (`storage/parts.ts`) draws one strip per shelf and
  hanging zone under its ceiling (divider or top panel), 8 x 16 mm, 30 mm behind the shelf front edge, 10 mm short of each side
  (`LED_STRIP` in `storage/constants.ts`); none in drawer zones or the top box. Plain and sliding modules; the corner module draws none
  (and prices none). Without the option the Part list and goldens are unchanged.
- Web interior lift (no real-time light): while a module shows its open representation its carcass uses its own material with an
  emissive term of its colour (or grain map), `INTERIOR_LIFT` 0.05 (white) to 0.22 (black), +0.12 with the LED option
  (`three/storageInteriorLight.ts`). Emissive ignores the baked AO, so the shaded cavity is what lifts. The Render view clears it
  (`userData.interiorLift`, `renderMaterials.ts`); the tracer lights the cavity itself.
- Web LED look: variant `led` (`storageMeshes.ts`, geometry from the metal slot) with one warm emissive material (`LED_LOOK`): one
  extra draw per module with the option, inside the "+LED" budget of §5. The tracer keeps the LED glow as a light source.
- Editor: "LED aydınlatma" toggle under İç düzen (`storage-led-toggle`), for "Tümü" (`setRunInterior`, one undo step) or the selected
  bölüm (`setModuleConfig`); pure edit `setLed` in `storageInterior.ts`; hint line says it is a priced option.
- Price: `storageModuleLine` adds a `led` line (only when the module has strips): metres of strip x `STORAGE_LED_PER_M_KURUS`
  (`runs/storagePrice.ts`, placeholder 450 TL/m, `TODO(owner Q1): price`). An engine constant, not a rate card field.
- Tests: `parts.test.ts` (LED block), `interior.test.ts` (fit keeps led), `storageContracts.test.ts`, `storagePrice.test.ts`,
  web `storageInteriorLight.test.ts`, `storageInterior.test.ts` (`setLed`), `StorageSheet.ui.test.tsx` (toggle). Not done: GPU / Mac
  screenshot of an open dark wardrobe (the "done when" check), phone gate (LED strips off on phone is the §5 fallback), owner price.

### 6g.1 Owner feedback (2026-12-04): soft glow and per-section LED

- Glow: `three/ledGlow.ts` adds a warm emissive term to the carcass shader from each strip down over its cell (no light, geometry, texture or
  draw call; uniforms only for the switch). Wall treatments widen and extend their wash quads in the same merged geometry (reach 0.4 m).
- Per section: `StorageZone.led: false` leaves that zone's strip out of geometry, price, glow and Render while `interior.led` stays the master.
  A strip belongs to a zone (shelf or hanging section), not to each shelf board inside a zone.

### 6g.2 Owner decision (2026-12-04): a strip under every shelf level

Supersedes "one strip per shelf zone" in 6g and 6g.1 (hanging zones keep one; drawer zones and the top box none; corner none).

- Geometry: a shelf zone with `n` shelves has `n + 1` strips (under its top and under each shelf board), any front. Keys `led-b1z2` (top),
  `led-b1z2-c2` ... counted from the top. All lit by default, so saved designs with `led: true` now show and price more strips.
- Schema (optional, no DB migration): `StorageZone.ledOff`, an integer 1..511, bit i = level i from the top switched off. `led: false`
  still turns the whole zone off. The engine ignores bits past the shelf count.
- Edits (`storageInterior.ts`): `setCellLed`; levels are numbered from the top, so a new shelf appears lit at the bottom and a removed one
  drops the bottom bit. All levels off is stored as `led: false` (so adding shelves then keeps the zone off). Changing the kind drops the mask.
- Editor: "all LEDs of this section" checkbox (half set when partly lit) and one 44 px button per level, "1 · top" to "N · bottom", TR and EN.
- Price: unchanged rule (metres of lit strip x 450 TL). Default 0.9 m bookcase with 4 shelves: 0.844 m before, 4.22 m now, about 380 TL to
  1,899 TL. The hidden-LED switch still counts modules, not strips.
- Glow: the 24-strip uniform loop is replaced by one column per bay with its levels in a 72 x 6 float texture, found by bisection (at most 7
  fetches per column the fragment is in). Capacity is the schema's maximum, so no strip is dropped. No light, no extra draw call.
- Checked on the Mac GPU (headless, temporary harness, closed open-front units): 5 strips, two levels off, a dark filled bookcase, and 4 bays
  with 48 strips. Frame time about 1.1 to 1.7 ms with or without LED (within noise); LED adds one draw call and 12 triangles per strip.
- Limits: Render view and phones not checked by eye; the glow does not light the books (their own material); `STORAGE_INTERIOR_MAX_BYTES`
  (1536) is unchanged, so an extremely large interior with many masks can be refused with the size message.

## 6h. 09r-7 as built (2026-12-01): glass and mirror

Kitchen and storage glass share `createCabinetMaterial`, so both got the upgrade.

- Glass (`glassMaterial.ts` `applyGlassFresnel`, wired in `cabinetMaterials.ts` for every see-through look when the room environment is on):
  a fragment patch before `opaque_fragment` raises the pane's alpha towards opaque with Schlick's `(1 - n·v)^5` and drops the diffuse part
  by the same term, so at a grazing angle the pane shows the shared room environment's reflection (no milky edge) and head-on stays as
  clear as before. The raise is relative to the tint's own opacity (uniform `glassEdgeGain = 1 / opacity`), so an item fade still fades
  it and clear, bronze and fume share one program (`cabinet-glass-fresnel-v1`). Glass strength 0.8 -> 1.0 (`CABINET_FINISH_LOOKS`).
- Mirror (`materials.ts`): metalness 0.9 -> 1, roughness 0.04 -> 0.02, env 1.0. `renderOriginal` now keeps metalness 1 for the mirror
  class only, so the Render view's tracer also sees a mirror (before it got a plain light-grey dielectric). The storage mirror mesh is
  `cabinet-mirror` (not glass-named, opaque), so the tracer does not turn it into glass.
- Night: nothing new. The glass edge and the mirror show only the environment, whose strength the 09m night rule already cuts
  (light ratio squared, no colour cut for glass/mirror), so neither glows at night.
- Render view: glass still becomes Physical transmission 1 (`toGlass` builds a fresh material, the patch never reaches the tracer).
- Budget: no texture, no draw call; one extra shader program (glass panes) compiled once.
- Tests: `glassMaterial.test.ts` (patch splice), `cabinetMaterials.test.ts` (patch on panes only, mirror values, night dim),
  `buildRenderScene.test.ts` (mirror stays metal 1 in the tracer, patched glass still converts). Two stale 09r-5 handle values in
  `buildRenderScene.test.ts` (metalness 1, roughness 0.38) were refreshed.

Not verified: the GPU look (strength of the grazing reflection, whether the mirror's pale tint reads right in a real room). Check on a
real GPU: orbit a vitrine to a shallow angle (the pane should turn reflective at the edge of view), a mirror door (sharp room
reflection), then night (both dim, nothing glows) and the Render view (glass transparent, mirror reflective). To tune, change only the
`glass` / `mirror` rows of `CABINET_FINISH_LOOKS`.

## 6i. 09r-9 as built (2026-12-01): validation, plus Group A review fixes

Review fixes first (09r-5/6/8):
- The open-state lift (09r-6) lit the carcass outer sides too. `applyInteriorLift` now wraps the carcass material's compile hook (edge band
  kept, key `...|cv3-09r-6-lift-mask`) with a mask after `emissivemap_fragment`: an outward-facing fragment on the static carcass's own box
  (object space; `setLiftShell` from the open build's `cabinet-carcass` geometry) gets no emissive. Inside faces, shelves and dividers keep it.
- The lift material is built on the item's first open (state `liftWanted`), not at mount; a never-opened item creates nothing.
- LED "Tümü" skips corner bölüms (they draw no strip and price none): `setRunLed` never switches a corner on (off still clears a stale one),
  and a selected corner shows no LED toggle (`takesLed`). Chosen over giving corners a strip because the corner builder has no strip geometry.
- `waitForR3f` (e2e helper) raises the resource-timing buffer before polling.
- Not done: a gola option for storage (owner decision).

Validation: `window.__storagePerf.textureBytes` added (`textureBytesOf`, visible material textures once per source, w x h x 4 x 1.33).
`storage-perf.spec.ts` logs it and the WebGL renderer and asserts the §5 texture targets; a new Playwright project `iphone` (iPhone 15 profile on
Chromium) runs only that spec. Results in `CV3-09-validation.md` §6: S0/S1/S2 21/33/46 calls and 4.7k/5.2k/6.3k tris on the emulated iPhone, all
inside §10 and the §5 targets; no fallback applied. Measured on the Mac in SwiftShader: the real-iPhone LPM/normal run, the storage texture
share (the hide-difference read 0 because the flat-finish fixture holds no storage-only texture, only the shared room env map; with oak front + carcass storage adds 2.79 MB, re-measure with a wood finish; scene total 25.27 MB) and the Render-view before/after
remain open.

## 7. Owner questions

**Decisions (owner, 2026-11-28):**

1. **Kitchen:** gets the same upgrade, same material code. Kitchen visuals change intentionally; kitchen geometry and
   digests stay unchanged, only materials (the "kitchen must look unchanged" and `storage` flag gating above are void).
2. **LED strips / interior light:** the interior is somewhat lit when open even without LED (default); the LED strip
   is a user-selectable, priced option (part 09r-6, needs schema + price work).
3. **Photographic textures:** no, textures stay procedural (no third-party assets).
4. **Fill style:** realistic and varied.
5. **Phone:** no simplified look on phone; performance must be kept another way (the "simpler look" fallbacks in §5 are void).

Original questions, for reference: kitchen same upgrade?; LED option vs visual only?; photographic textures?; fill
style?; phone simpler look?
