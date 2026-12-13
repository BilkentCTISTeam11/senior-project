# OC-16: profiled edges and gloss wood (spec, draft)

Date 2026-12-13. Status: SUPERSEDED the same day by OC-17 (owner chose the Sculta agent engine); kept for the record, not reviewed. Line numbers are at HEAD 7ae61496c, with a clean tree.
Anything marked **(to verify)** has not been read or run yet. Spec only: this document changes no code.

**Source.** This is the first real in-app test on the test stack: run `db2d24fd-b7d0-448e-99dc-90f7d0232450` (DB `oc_test_1205`, evidence
`a7cf8d83-4d7e-4cd6-9c62-18fac4120b64`, 11 photos), a square pedestal coffee table, 640 x 640 x 630 mm. The real table
has a deep apron whose lower edge is shaped in repeated arcs on every side, and a high-gloss dark walnut top. The model
returned:
- a single top box `y 520..630` (110 mm thick, apron included);
- `uncertain`: "The scalloped lower edge and the slight outward flare of the apron are modelled as a straight-edged slab.";
- preset `wood_satin`, because no gloss wood preset exists. Its swatch came from photo 9.

One build call cost 0.226 USD (`ai_calls`, feature `capture-build`, `claude-opus-5-5`).

**Owner decision 2026-12-13 (before the 25 Dec launch).** The model must reproduce what it sees and not miss details,
whatever the product. Add profiled or scalloped edges, and add a gloss wood finish.

## 0. Rules that apply

- Workflow: verify, spec, architect review, implement, review, checks, local commit. No push or deploy without the owner.
  Test stack only.
- Paid calls only on the test stack, within the 3 USD per product cap (`OC-15-launch-plan.md:187`), and only after the
  owner says go (§7).
- No new Turkish string. Vendor-facing text is unchanged.

## 1. Facts this spec builds on

- **Draft and blueprint.**
  - The draft is millimetres with object vectors (`draft.ts:1-8`). Every property is listed as required in
    `BLUEPRINT_DRAFT_SCHEMA` (`draft.ts:32-38`).
  - The draft call is **not** structured output. Only the frame calls pass a schema (`photo-model.runner.ts:951-952`).
    The draft reaches the model as the schema text inside `SYSTEM` (`prompts.ts:101-102`). So a stored or new answer
    may lack any field, and `blueprintFromDraft` defaults it.
- **Additions never bumped the schema.**
  - `BLUEPRINT_SCHEMA_VERSION = 1` is a `z.literal` (`contracts.ts:10,348`). `fit/blueprint.ts:112` hard-codes 1.
  - Every later field was added as a default or an optional field: `rings`, `panels` (`contracts.ts:355-357`), `frame`,
    `recesses` (`:330-332`), `hubOpen` (`:230`).
  - `hubOpen` is written only when set, "so a blueprint without one builds exactly as before" (`draft.ts:528-529`).
- **Boxes.**
  - Draft side: `draft.ts:103-115` and `:360-370`. Contract: `contracts.ts:125-140`.
  - Expanded to `Instance` kind `box` at `expand.ts:736-760`, with mirror at `expand.ts:111-123`.
  - Built at `build.ts:61-71` (triangle cost), `:73-74` (duplicate), `:186-190` (clamp), `:228-243` (budget),
    `:245-255` (coplanar) and `:316-335` (mesh and front photo). The mesh comes from `roundedBoxMesh`
    (`primitives.ts:57`), whose UVs are metres per face on `PLANE_AXES` (`primitives.ts:17-21,100`).
- **Checks measure solids made of convex pieces.**
  - `piecesOf` (`checks/solids.ts:129-162`) already cuts a ring into up to 64 rods. A part made of many box pieces is
    supported.
  - `intersect.ts:130` takes the exact single-box path only when a solid is one box. Other solids take the general path.
  - The detail layer is never checked against photos (`flags.ts:59-74`, row `DETAIL_UNCHECKED` at `table.ts:247`).
- **The front photo works on any flat +Z face.** `splitFrontFaces` keys on the normal (`primitives.ts:220-221`). UVs are
  projected from positions (`build.ts:327-331`).
- **Gloss today.**
  - `lacquer_gloss` is `look(0, 0.12, { reflective: true })` (`materials.ts:27`).
  - `reflective` means three things: no swatch (`build.ts:258-263`, `photo-model/src/build.ts:121,186-187`), no front
    photo (`build.ts:322-325`), and the issue codes `SWATCH_ON_REFLECTIVE` and `PHOTO_ON_REFLECTIVE`.
  - The renderer decides by roughness, not by preset. Non-metals with roughness ≥ 0.3 get their specular tempered
    (`render.py:84-105,183-190`). Anything smoother keeps full specular and reflects the room.
  - The prompt says high-gloss is "never a swatch" (`prompts.ts:59`) and lists wood only as matte or satin (`:52`).
- **Why db2d's top looked lighter and orange (verified).**
  - Not the swatch. `swatch.ts:125-140` sets the tile mean to the material colour. db2d's checks show the colour was
    right: `COLOUR_DIFFERS` OK, sampled `#4f3c2d` against stated `#4a3120` (ΔE 4.3), and `PATTERN_DIRECTION` KEPT.
  - The pedestal also renders lighter than its `#887c6c`. So the lift comes from the studio render, and on the top it is
    widened by the broad roughness-0.45 sheen.
  - A gloss preset turns that sheen into a sharp highlight on a darker base. P2 measures it (§5.3); it is not proven yet.
- **Prompt versions.**
  - `PHOTO_MODEL_PROMPT_VERSION = 'pm-4'` and `..._FRAME_FROM_PHOTOS = 'pm-8'` (`runner-rules.ts:30,42`).
  - Frame calls are gated on exact equality with `pm-8` (`photo-model.runner.ts:1063-1065`). db2d was enrolled with
    `pm-4`.
- **Test-stack runtime (observed with `ps` and `ss`, 2026-12-13).**
  - API: `nest start --watch` in `apps/api` (pid 546275, child `node apps/api/dist/main`), listening on 3300.
  - Worker: `tsx watch src/main.ts` in `apps/worker` (pid 546349).
  - Both resolve `@keyif/scene-engine` and `@keyif/photo-model` to their `dist` builds (package `exports`, tsup builds).
  - Not ours, never touched: `node dist/main.js` in `~/projects/worktrees/fix-s9-audit/apps/api` (pid 93043), the
    fix-s9-audit worker, vite and playwright, and the containerised `/app/api`, `/app/worker` and `/app/server.mjs`.

## 2. Options for wider coverage, and the decision

The question is which vocabulary lets a vision model reproduce shaped parts from 6–12 photos, and lets code measure
the result.

| | A. Edge pattern on a board (recommended) | B. Extruded 2D outline of line/arc segments | C. Lathe (revolve) profile |
|---|---|---|---|
| Covers | Scalloped, lobed, wavy, arched, chamfered, ogee and stepped edges of aprons, skirts, plinths, rails, headboard tops, side-panel edges, and plan-shaped tops | Any flat-cut shape: the above plus bracket feet, free curves, shaped chair sides | Turned legs, round pedestals, vases, lamp bases, finials |
| What the model writes | Per edge: a face, a shape word and three numbers (count, depth, land). It counts arcs and estimates a depth in a side photo. | 10–40 coordinates in order, with arc bulges. Precise polylines from photos are where vision models are weakest. Self-intersecting or flipped outlines are likely. | 5–10 (height, radius) pairs. Moderate: the model already writes radii well. |
| How checks measure it | Symmetric shapes from a closed formula. The outline is cut into inscribed box strips (§3.6), and intersect and floats use their exact box maths. Count and depth are plain numbers. | A validity check is needed first (simple, CCW, inside the box), then the same strips. Harder to explain in a question. | Needs stacked rods or discs. A new piece kind for a good fit. |
| Cost to 25 Dec | ~2 days | ~4 days plus prompt trials | ~2 days, but this table does not need it |

**Decision 1.** Build A now.
- Code builds every profile as a closed 2D outline and extrudes it. A later B adds an authored outline that feeds the
  same extruder, mesh and checks. C stays a separate backlog item for turned parts.
- Today tapered `cylinders` stand in for turned legs.

**Decision 2: honest boundary.** A covers flat parts whose outline is cut by a regular, symmetric pattern along an edge.
It does not cover:
- carved or relief work (cabriole legs, carved motifs, mouldings along a top's edge beyond `bevel`);
- piercing (fretwork, cut-out holes);
- curves in plan of a whole body (bow fronts);
- tapered or flared boards (this apron's slight flare);
- asymmetric outlines.

Those stay in `uncertain`, named, as today. No primitive in this spec checks a profile's fidelity to the photos. It
stays `DETAIL_UNCHECKED`, with a new count (§3.6), and the vendor's own comparison of renders and photos is the check.

## 3. Profiled edges (P1)

### 3.1 Draft (model-facing, mm)

New required property on each `boxes[]` item in `BLUEPRINT_DRAFT_SCHEMA` (`draft.ts:103-115`):

```
edges: list(object({
  face:  oneOf(EDGE_FACES,  'The face of this box the shape is cut into: bottom for the lower edge of an apron or skirt, top for a headboard, front for the front edge of a top or a side panel.'),
  shape: oneOf(EDGE_SHAPES, '…see the table below…'),
  count: integer('How many arcs, waves or cut-outs along that edge.'),
  depth: integer('mm from the face to the deepest point of the cut.'),
  land:  integer('mm of straight edge left at each end and between cut-outs; 0 when the shape runs end to end.'),
}), 'Shaped edges of a board: at most 4, one per face. Empty for a plain box.')
```

`EDGE_FACES = ['bottom','top','left','right','back','front']`. The shapes, each across one cut-out of width
`w = (L − (count+1)·land) / count`, with local `t ∈ [0,1]` and cut `c(t)` measured inward from the face:

| shape | cut `c(t)` | used for |
|---|---|---|
| `scallop` | circular arc of sagitta `depth`: 0 at the ends, `depth` at the middle (bites, with sharp points left at the face) | scalloped skirts |
| `lobe` | `depth − arc(t)`: `depth` at the ends, 0 at the middle (rounded tongues, with notches between them) | this table's apron |
| `wave` | `depth·(1 − cos 2πt)/2` (smooth) | wavy rails |
| `arch` | half ellipse `depth·√(1 − (2t−1)²)` (steep at the ends) | arched plinths between feet, arcades |
| `ogee` | S-curve (two tangent quarter arcs) over `min(w/4, 1.5·depth)` at each end, `depth` between | shaped skirts and bracket bases |
| `chamfer` | straight 45° slope over `min(w/2, depth)` at each end, `depth` between | chamfered apron cut-outs |
| `step` | `depth` across the whole cut-out, with square ends | rectangular plinth cut-outs |

- Every shape is symmetric about the middle of its edge (Decision 3), so a mirror never changes a phase.
- `lobe` lands sit at `depth`; for every other shape the lands sit at the face.

### 3.2 Reading the draft (`draft.ts:360-370`)

- A missing or non-array `edges` reads as `[]`. A stored draft (db2d) therefore parses unchanged. At most
  `BLUEPRINT_LIMITS.edgesPerBox = 4` entries are kept; the rest are cut with a note (`cut`).
- An entry is dropped, with a note naming the box, when:
  - `face` or `shape` is unknown;
  - a face appears twice (the later entry goes);
  - it is not a board. The **through axis** is the box axis that is square to the face's normal and has the smaller
    extent. Its extent must be ≤ 0.5 × the extent of the other in-face axis. A failure gives the note "box top: an edge
    needs a thin board; give an apron or skirt as its own boxes";
  - its through axis differs from the box's first edge (all edges of one box share one extrusion).
- Clamps:
  - `count` is rounded and kept in 1..`edgeCount` (24);
  - `depth` is in metres, kept in (0, 0.3], and at most 0.45 × the extent along the face normal (so opposite faces
    leave material);
  - `land ≥ 0`. When `(count+1)·land ≥ L`, land becomes 0, with a note;
  - when `w < 10 mm`, `count` is lowered until `w ≥ 10 mm`, with a note.
- `bevel` on a box that keeps an edge is built as 0, with the note "box X: shaped edges are built sharp".
- The edges are written into the blueprint only when non-empty (the `hubOpen` pattern, `draft.ts:528-529`). A blueprint
  without edges is then byte-identical, and `apps/worker/src/photo-model/build-parity.test.ts` stays as it is.

### 3.3 Blueprint contract (`contracts.ts`)

```ts
export const EDGE_FACES = ['bottom', 'top', 'left', 'right', 'back', 'front'] as const;
export const EDGE_SHAPES = ['scallop', 'lobe', 'wave', 'arch', 'ogee', 'chamfer', 'step'] as const;
export const blueprintEdgeSchema = z.object({
  face: z.enum(EDGE_FACES), shape: z.enum(EDGE_SHAPES),
  count: z.number().int().min(1).max(BLUEPRINT_LIMITS.edgeCount),
  depth: finite.positive().max(0.3),   // metres
  land: finite.min(0).max(2),          // metres
}).strict();
// in blueprintBoxSchema (contracts.ts:125-139); added after blueprints were stored: absent means a plain box.
edges: z.array(blueprintEdgeSchema).min(1).max(BLUEPRINT_LIMITS.edgesPerBox).optional(),
```

- `BLUEPRINT_LIMITS` (`contracts.ts:12-48`) gains `edgesPerBox: 4`, `edgeCount: 24` and `edgeSamples: 12` (outline points
  per cut-out for the curved shapes; 8 per end for ogee, 2 for chamfer and step).
- **Decision 4.** `BLUEPRINT_SCHEMA_VERSION` stays 1. The change is additive and optional, as every earlier addition
  was. A bump would reject every stored blueprint, because the version is a literal.

### 3.4 Expand, build, primitives

- **`expand.ts`.**
  - The `Instance` box variant (`expand.ts:19-31`) gains `edges?: ResolvedEdge[]`. A resolved edge holds:
    - `normal` (axis 0, 1 or 2) and `sign` (±1);
    - `through` (axis);
    - `shape`, `count`, `depth` and `land` (metres).
  - The box loop (`:736-760`) resolves faces to axes. A mirrored copy flips the face across the mirror plane: `sx = −1`
    swaps left and right, `sz = −1` swaps back and front. The shapes are symmetric, so nothing else changes. Repeat
    copies the edges unchanged.
- **`primitives.ts`.** New pure functions, shared by the mesh and the checks as the single source of truth:
  - `edgeOutline(extentU, extentV, edges) → Vec2[]`: a CCW simple polygon in the plane square to `through`. It is the
    rectangle with each cut side replaced by its sampled `c(t)` polyline. A corner moves inward by the end cuts of both
    of its sides (only `lobe` has a non-zero end cut).
  - `profiledBoxMesh(min, max, edges)`: the outline extruded along `through`.
    - Caps come from `triangulate` (`extrude.ts:256`, ear clipping, CCW).
    - Each outline segment becomes one quad.
    - Vertices are per face, with flat normals, so `splitFrontFaces` and the front photo work.
    - UVs are metres from the box's min corner on the same `PLANE_AXES` pair as `roundedBoxMesh` (`primitives.ts:100`),
      so a swatch's grain runs as on a plain box. Side quads take (along-outline arc length, through).
  - `profiledBoxTriangleCount(n) = 2(n − 2) + 2n` for `n` outline points. That is ≤ ~1.2k triangles for one edge at
    count 24.
- **`build.ts`.**
  - `triangleCost` (`:61-65`): use the profiled count when `edges` is set.
  - `sameInstance` (`:73-74`): unchanged. The same box twice is a duplicate whatever its edges.
  - Clamp (`:186-190`): after `fit`, re-resolve the edges against the clamped extents, using the §3.2 depth and width
    rules. If an edge's face was cut away, drop that edge with `PART_CLAMPED` detail "edge on its <face> cut off".
  - Budget (`:228-243`): a first step before bevels go halves `edgeSamples` (minimum 3 per cut-out). Its detail is
    extended: "…shaped edges made coarser".
  - Coplanar (`:245-255`, `coplanarFace` `:124`): skip a profiled box's cut faces (they are not planes). Its other faces
    are compared as now.
  - Mesh (`:316-335`): `edges ? profiledBoxMesh : roundedBoxMesh`. The front photo path stays as it is.
- **Decision 5.** Profiles stay a field of `boxes`, not a new list or `Instance.kind`, so role, material, mirror, repeat,
  snapping, clamping, the frame code and the round checks carry them with no list change.
  - In exchange, every box branch that reads only `min` and `max` is listed in §4 with its verdict.
  - Where a branch must treat a profiled box differently, it reads `instance.edges` explicitly. No fall-through may
    handle it by accident.

### 3.5 Example: this table's apron (W 640, D 640, H 630)

```json
"boxes": [
  {"id":"top","role":"top","min":{"x":0,"y":600,"z":0},"max":{"x":640,"y":630,"z":640},"material":"top","bevel":3,"mirror":"none","repeat":{"count":1,"step":{"x":0,"y":0,"z":0}},"photo":false,"edges":[]},
  {"id":"apron_front","role":"panel","min":{"x":0,"y":520,"z":620},"max":{"x":640,"y":600,"z":640},"material":"top","bevel":0,"mirror":"z","repeat":{"count":1,"step":{"x":0,"y":0,"z":0}},"photo":false,
   "edges":[{"face":"bottom","shape":"lobe","count":3,"depth":30,"land":0}]},
  {"id":"apron_side","role":"panel","min":{"x":0,"y":520,"z":20},"max":{"x":20,"y":600,"z":620},"material":"top","bevel":0,"mirror":"x","repeat":{"count":1,"step":{"x":0,"y":0,"z":0}},"photo":false,
   "edges":[{"face":"bottom","shape":"lobe","count":3,"depth":30,"land":0}]},
  {"id":"column","role":"base","min":{"x":240,"y":150,"z":240},"max":{"x":400,"y":600,"z":400},"material":"pedestal","bevel":0,"mirror":"none","repeat":{"count":1,"step":{"x":0,"y":0,"z":0}},"photo":false,"edges":[]}
]
```

- `count` and `depth` are illustrative: the model reads them from the photos.
- The side aprons butt between the front and back aprons (z 20..620), so no pair overlaps (`intersect.ts:133`).
- The aprons hang from the top's underside at y 600, which the column now reaches.
- The flare stays in `uncertain`.

### 3.6 Checks (measured, never skipped)

- **`checks/solids.ts` `piecesOf` (`:129-130`).** A box with `edges` becomes inscribed box strips taken from the same
  `edgeOutline`, all inside the outline:
  - u-strips across the central span, between the end bands. Each u-strip runs over its station interval, from the
    lower to the upper outline at the worse of its two stations.
  - v-strips for the end bands, when a left or right face (relative to the outline) is cut.
  - At most 48 strips per instance (stations resampled). Volume is under-counted by at most `depth / 4` per strip edge,
    on the inside, so a check never sees material that is not there.
  - `Solid.kind` stays `box`, and its `ends` stay `null`.
- **`intersect.ts`.** No code change. A multi-piece solid takes the general path (`:130`), and pieces of one part are one
  body (rule 1, `:8`).
- **`support.ts`.** No code change. Bodies and contacts come from the pieces.
- **`flags.ts:59-74` `checkDetail`.** Takes `Pick<Blueprint, 'fronts' | 'boxes'>` and adds `edges`: the number of
  boxes with edges.
- **`table.ts:247`.** Adds `edges` to the `DETAIL_UNCHECKED` detail.
- **`version.ts:66`.** Passes the blueprint as now.

## 4. Every consumer of the vocabulary

From `grep -rn "cylinders\|radiusFrom" apps packages --include=*.ts` (33 files), plus box, bevel and preset consumers.

| File:line | Change |
|---|---|
| `scene-engine/blueprint/draft.ts:103-115,360-370,567-581` | §3.1, §3.2 |
| `scene-engine/blueprint/contracts.ts:12-67,125-140` | §3.3; `wood_gloss` in `MATERIAL_PRESETS` (§5) |
| `scene-engine/blueprint/expand.ts:19-31,111-123,736-760` | §3.4 |
| `scene-engine/blueprint/primitives.ts` (new functions after `:120`) | §3.4 |
| `scene-engine/blueprint/build.ts:61-74,124,186-190,228-255,316-335` | §3.4 |
| `scene-engine/blueprint/materials.ts:23-40` | `wood_gloss` (§5) |
| `scene-engine/blueprint/example.ts:21-40` | add `"edges": []` to each box (the example is in `SYSTEM`, and "every property is present") |
| `photo-model/src/checks/solids.ts:129-162` | §3.6 strips |
| `photo-model/src/checks/intersect.ts`, `support.ts` | none (reason in §3.6); tests only |
| `photo-model/src/checks/flags.ts:59-74`, `table.ts:247`, `version.ts:66` | edge count |
| `photo-model/src/build.ts:49,186-194` | swatch outcome `glare` (§5) |
| `photo-model/src/swatch.ts:99-141` | glare guard (§5) |
| `photo-model/src/fit/blueprint.ts:15` | `wood_gloss` colour in `FIT_PRESET_COLOURS` (a `Record<MaterialPreset,…>`: it will not compile without it) |
| `photo-model/src/fit/materials.ts:31-33` | hint words `piano`, `high-gloss wood`, `parlak ahşap` → `wood_gloss`, placed before the plain `gloss` → `lacquer_gloss` entry |
| `photo-model/src/glb.ts:76-93` | none: it writes roughness and metallic from `MATERIAL_LOOKS` |
| `apps/api/src/photo-model/prompts.ts:31,52,59,71` | §6 |
| `apps/api/src/photo-model/runner-rules.ts:24-44` | §6 versions |
| `apps/api/src/photo-model/photo-model.runner.ts:1063-1065` | none: it compares with the constant. Comment updated to `pm-10`. `:765` (frame cylinders): none |
| `apps/api/src/photo-model/draft-diff.ts:46-54,257-263` | Add `'boxes[].edges': 'detail'`. The schema-walk test (`apps/api/src/ai/capture-spike-experiment.spec.ts:82-88`) fails without it. **Verified gap:** `walk(undefined, [])` reports `added` (`nested([])` is true, `:139,169-170`). A db2d base (no key) against a new draft (`"edges": []`) would then show a change on every box, and a SURFACE round would FAIL `CHANGED_OUTSIDE_LAYER`. Fix in the per-key loop (`:257-263`): `else if (list === 'boxes' && key === 'edges') walk(was.edges ?? [], is.edges ?? [], at, field)`. |
| `apps/api/src/photo-model/round-checks.ts:30` | none. `boxes[id].edges…` is layer `detail`: a PARTS round may change it, and a SURFACE round that does gets `CHANGED_OUTSIDE_LAYER` (correct). |
| `apps/api/src/photo-model/frame.ts:114,1113,1145` | none. Boxes pass through `keep()` with all their fields. The solids a bar may end on stay AABBs, so a bar ending on a cut edge lands within `depth` (accepted, documented). |
| `apps/api/src/photo-model/frame-layer.ts:90` | none (frame parts are metal leg or frame roles). |
| `apps/api/src/photo-model/frame-photos.ts:790-824` | none: it replaces cylinders and rings only **(to verify)**: read `replaceFrame` callers in full |
| `apps/api/src/photo-model/correction.ts` | none: no part vocabulary (`:58` counts, `:190` check codes) **(to verify)** |
| `apps/api/src/capture-ai/refine-projection.ts:120` | none: `radiusFrom` there is the capture refine's tube, unrelated |
| `apps/api/test/live/capture/spike*.ts` | none: separate spike prompts |
| `apps/web`, `apps/mobile` | none. No panel lists parts or reads detail keys (`grep framedFronts\|cylinders apps/web apps/mobile`: no hits) |
| `apps/worker/src/photo-model/render.py` | none. `wood_gloss` roughness 0.15 is under `MATTE_ROUGHNESS` 0.3 (`:84`), so it keeps full specular and reflects the room. |

## 5. Gloss wood (P2)

- **Preset.** `wood_gloss: look(0, 0.15)`, with `reflective: false`, inserted after `wood_satin` in `MATERIAL_PRESETS`
  and `MATERIAL_LOOKS`.
- **Decision 6.** It is not `reflective`. Under the gloss coat the grain is the product's own pattern, and the colour
  check showed the top's colour reads well. So a swatch and the front photo stay allowed.
  - Splitting `reflective` into separate flags is not needed. The renderer already decides the look by roughness.
- **Decision 7: glare guard, `wood_gloss` only for the launch.**
  - Where: in `swatchTileDecoded` (`swatch.ts:115-124`), after the light is divided out.
  - Rule: if more than 2 % of the patch's pixels have a luminance ratio above 1.6 (specular streaks, window
    reflections), the tile is refused.
  - Result: the build reports swatch outcome `glare` (union at `photo-model/src/build.ts:49`, set at `:194`). The
    material keeps its colour, and the `SWATCH_USED` row is not written (`table.ts:259` writes it only for `used`).
  - The 2 % and 1.6 are starting values with no measurement behind them. P2 calibrates them on db2d's photo 9 region and
    on a clean grain patch, and records both numbers.
  - Widening the guard to every preset goes to the backlog.
- **Measure the lighter top (P2, no paid call).** Rebuild db2d's draft locally twice, with the top as `wood_satin` and
  as `wood_gloss`, and render both with the worker CLI **(to verify the CLI's render entry)**. Report the mean sRGB of
  the top face in the front render against `#4f3c2d`, measured with `sharp`. There is no pass threshold: the numbers go
  to the owner with the images.

## 6. Prompt changes (P2)

- `prompts.ts:31` (boxes) gets this sentence:

  > A board whose edge is shaped (the lower edge of an apron or skirt cut in arcs or waves, an arched plinth, a shaped
  > headboard top, a scalloped front edge of a top) gives each shaped face in `edges`: which face, the shape, how many
  > arcs or cut-outs, how deep the cut reaches from the face, and the straight land at the ends and between them.
  > Count the arcs on one side in the squarest photo. An apron is its own thin boards under a thinner top, the side
  > aprons between the front and back ones, never part of a thick top box.

- `prompts.ts:52` gains: "wood_gloss: wood or veneer under a clear high-gloss coat (piano finish), where the grain still
  shows."
- `prompts.ts:59` gains: "wood_gloss takes a swatch like any wood, from a region with no reflection in it: a window, a
  lamp or the room mirrored in the coat is not grain."
- `prompts.ts:71` (uncertain) gains: "When the parts cannot express what you see (a carving, a curve that is none of
  the edge shapes, a flare or taper of a board), name the part and what you simplified."
- For this table, a good answer is the §3.5 boards with `wood_gloss`. `uncertain` keeps only the flare ("The apron
  flares slightly outward; the boards are straight") and any count it could not see.
- **Decision 8: versions.**
  - `PHOTO_MODEL_PROMPT_VERSION = 'pm-9'` and `PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS = 'pm-10'`, each with a
    history line in the comment (`runner-rules.ts:24-42`).
  - `SYSTEM` embeds the draft schema and the example, so every call's text changes.
  - A run already enrolled (db2d, `pm-4`) uses the new texts in later rounds. That has been the rule since `pm-2`: old
    texts are not kept.
  - A `pm-8` run makes no further frame call (the gate is equality). On the test stack the frame flag is believed off,
    since db2d is `pm-4` **(to verify `PHOTO_MODEL_FRAME_FROM_PHOTOS` in the test-stack env)**.

## 7. Tests and acceptance

**Unit tests** (all offline):
- **`blueprint.test.ts`.**
  - The draft parses with `edges` and without the key (db2d verbatim).
  - Each drop and clamp rule of §3.2 gives its note.
  - A mirror flips left/right and back/front faces.
  - Each shape's outline is simple and CCW, with `c` at its §3.1 values at t = 0, ½ and 1.
  - The mesh is watertight, its triangle count matches `profiledBoxTriangleCount`, and its UV axes match a plain box.
  - The budget step coarsens edges first.
  - A blueprint without edges is byte-identical to today's (a JSON snapshot of the example).
- **`checks/geometry.test.ts`.**
  - The strips lie inside the outline, number at most 48, and have a volume within the bound.
  - The §3.5 table gives `PARTS_INTERSECT` OK and `PART_FLOATS` OK.
  - A side apron moved into the front apron by 10 mm gives `CROSSES`.
- **`table.test.ts`.** `DETAIL_UNCHECKED` carries `edges`.
- **`swatch` test.** A synthetic grain patch passes; the same patch with a 5 % white streak gives `glare`. Presets other
  than `wood_gloss` are unaffected.
- **`capture-spike-experiment.spec.ts` schema walk.** Covers `boxes[].edges`.
- **`draft-diff`.** `[]` against a missing key gives no difference. One added edge gives one `detail` difference. A
  `round-checks` case: db2d's draft against the §3.5 draft in a SURFACE round gives `CHANGED_OUTSIDE_LAYER` for the
  boxes, and the same base against itself plus `"edges": []` gives none.
- **`runner-rules.spec.ts`.** `photoModelPromptVersion(false) === 'pm-9'` and `(true) === 'pm-10'`.
- **Fixture.** `packages/scene-engine/src/__fixtures__/oc16-pedestal-table.ts` holds db2d's stored draft (old) and the
  §3.5 draft (new). Both build. Only the new one has 4 profiled instances; the old one builds exactly as today.

**Acceptance (P3, test stack, paid, after the owner's go):**
1. Save the "before" evidence durably: copy `scratchpad/run-db2d/*.png` and `build.glb` to `~/oc-evidence/OC-16/before/`.
   The scratchpad is not durable, and db2d's files are purged after cancel.
2. db2d (READY) holds the live-run slot (`photo_model_runs_live_product_key`). The vendor cancels it (`POST
   /vendor/products/:productId/photo-model/cancel`, or the app's cancel). Cancel ends only the run. Its prefix
   `review/photo-model/<runId>/` is purged after the 30-minute grace (`photo-model.sweep.ts` steps 1–3). The photo set
   stays: `PhotoModelService.cancel` (`photo-model.service.ts:281-297`) only calls `runs.cancelForVendor` and touches
   no evidence **(to verify the SQL of `cancelForVendor` in `run-store.ts`)**.
3. Start a new run on the same product and evidence (11 photos). It enrols `pm-9`.
4. Budget: the first round is about 0.25 USD (db2d's 0.226). Allow at most one correction round. The ceiling is 1 USD of
   the 3 USD product cap. Stop and report if the first round fails.
5. Pass when all of these hold:
   - the draft has the apron as boards with `edges` of a shape and count that match the photos (owner's eye, side by
     side with photos 2, 3 and 9 and the reference screenshot);
   - the top is `wood_gloss`;
   - `uncertain` no longer says the edge is straight;
   - `PARTS_INTERSECT` and `PART_FLOATS` are OK;
   - the six renders show the shaped lower edge;
   - the top-colour numbers from §5 are reported.
   Evidence (renders, draft, checks, costs) goes to `~/oc-evidence/OC-16/after/` and a results note
   `docs/tasks/capture/OC-16-results.md`.

## 8. Runtime: rebuild and restart (test stack only)

1. `pnpm --filter @keyif/scene-engine build`, then `pnpm --filter @keyif/photo-model build`, in this worktree only.
   photo-model imports scene-engine's `dist` **(to verify that tsup keeps scene-engine external; if it is bundled, the
   order still holds)**.
2. API (3300, `nest start --watch`, cwd `apps/api`): it watches `src`, not package `dist`. Restart it with the
   watcher's own restart: touch one file under `apps/api/src`, or `rs` in its terminal **(to verify which terminal or
   tmux pane owns pid 546275)**. App-code edits hot-reload mid-implementation, so P1 and P2 land only between paid runs.
3. Worker (`tsx watch`, cwd `apps/worker`): touch `apps/worker/src/main.ts` to restart.
4. Confirm: `ss -ltnp | grep 3300` shows a new pid, `curl -s -o /dev/null -w '%{http_code}' localhost:3300/…health`
   returns 200 **(to verify the health path)**, and the worker log shows a fresh start.
5. Never touch pid 93043 or the rest of `~/projects/worktrees/fix-s9-audit`, the `/app/*` container processes, other
   ports or other databases. Use the read-only `psql` on `oc_test_1205` for evidence.

## 9. Parts and estimates

| Part | Content | Estimate |
|---|---|---|
| P1 | Contract, draft reader, expand (mirror), outline, mesh, build (clamp, budget, coplanar), check strips, detail count, draft-diff entry, example `"edges": []`, `pm-9`/`pm-10`, fixture, unit tests | 1.5–2 days |
| P2 | `wood_gloss` (contracts, looks, fit colour and hints), glare guard and outcome, prompt lines (§6), offline top-colour measurement, tests | 1 day |
| P3 | Rebuild and restart, cancel db2d, paid re-run (≤ 1 USD), comparison, results note | 0.5 day |

Each part is reviewed and committed on its own.
- `SYSTEM` embeds the draft schema and the example (`prompts.ts:66,102`), so P1 already changes the texts a call is made
  from. P1 therefore carries the `pm-9`/`pm-10` bump (Decision 8). P2 adds its prompt lines under the same versions.
- This holds because no run is enrolled between the two parts. P1's package edits reach the test stack only through
  §8's rebuild, so §8 runs once, after P2.

## 10. Open decisions for the owner

1. Cancel db2d on the test stack so the same photos can be re-run. Its files are purged 30 minutes later; the "before"
   copies are kept (§7.1).
2. `wood_gloss` keeps a swatch, protected by the glare guard. The alternative is a plain colour only, with no grain on
   gloss wood.
3. Coverage: A (edge patterns) for 25 Dec. B (free outline) and C (lathe) go to the backlog, with the stated boundary
   (§2, Decision 2).
4. Paid acceptance of at most 1 USD on the test stack (§7.4).
