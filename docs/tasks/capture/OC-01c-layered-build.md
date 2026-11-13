# OC-01c — Layered build: structure, detail, materials, comparison

Status: spec rev 1 (2026-11-13), architect review pending. Spike code only (`apps/api/test/live/capture`,
`apps/worker/src/photo-model`, `packages/scene-engine/src/blueprint`); nothing here is wired into the product. What
proves itself becomes the flow of OC-08 and OC-10.

## Why

Owner rules 7 to 10 in `OC-00-plan.md` §2: likeness is the requirement, the model is built in layers with a check
after each, materials and textures are chosen deliberately, and parts that cannot be read from the overall photos are
looked at from near.

What the first runs showed (`OC-01-results.md`):

- One call writes everything at once. The model places the volumes well and spends little on what makes the product
  recognisable. Front detail (`OC-01b`) gave it the parts, and it used them, but nothing makes it look closely.
- The reviewer sees six 640 px renders of the whole product. A 3 mm routed line or a handle profile is a few pixels
  there, so it cannot be judged, and a revision rewrites the whole blueprint and may disturb what was right.
- Materials are inconsistent: the same door was `lacquer_matte` in one sample and `lacquer_gloss` in the other. The
  real finish is between the two and the vocabulary has no word for it.
- A pattern is cut from the 1280 px copy of an overall photo. On the catalogue photos that gave a visible grain; on
  phone photos of a showroom it will be a blur.
- The referee's score did not move when the model got visibly better: it weighs layout, as it was told to.

## The flow

One cell (a product and a builder model) runs these steps. Every call starts with the same cached prefix (system
prompt, then the prepared photos) as today; what differs is the task and the extra images after it.

| Step | Call | Sees after the photos | May change | Then |
| --- | --- | --- | --- | --- |
| 1 Structure | `structure` | the task | everything (it writes the first blueprint) and names the regions worth a closer look | build, render |
| 2 Detail | `detail` | close-ups of those regions, renders of step 1 | detail fields only; may report a structure error | build, render |
| 2b (only if 2 reports a major structure error) | `structure-fix` | renders of step 1, the reported errors | structure fields | build, render, and step 2 is asked again once |
| 3 Materials | `materials` | close-ups of each material | `materials` only | build, render |
| 4 Comparison | `compare` | the close-ups, the six renders and close-up renders of the same parts | whatever its issues name, layer by layer | build, render |
| 5 Referee | `referee` | the six renders and close-up renders | nothing | scores |

A step whose answer is unusable (refusal, cut off, not JSON, no blueprint) is skipped and noted; the cell continues
with the blueprint it has. Only step 1 failing ends the cell.

### Layers and locks

A blueprint field belongs to one layer:

- **Structure:** `shapeClass`, the list of boxes and cylinders with `id`, `role`, `min`, `max`, `from`, `to`, radii,
  `section`, `mirror`, `repeat`; of a fronts entry `id`, `x`, `y`, `zFront`, `thickness`, `columns`, `rows`, `gap`,
  `kind`, and the `kind` of a cell.
- **Detail:** box `bevel`; of a fronts entry `frame`, `recesses`, `handle`, and a cell's `handleSide`; boxes and
  cylinders with role `handle`, and any part the detail step adds with a new id (a rail, a moulding, a foot cap).
- **Materials:** the `materials` list (preset, colour, sample, swatch), which material a part or a cell refers to,
  `photo` flags and `frontPhoto`.

Every step answers with a complete blueprint draft, as today. Code then merges it into the current one with
`mergeLayer(current, answer, layer)` (new, in `packages/scene-engine/src/blueprint/layers.ts`, pure and tested):
fields of the step's layer come from the answer, every other field stays as it was. Parts are matched by id. For the
detail layer a part id that is new is added (within the limits), a part that is missing from the answer stays; for
structure the answer's part list is the list. A material id that the answer refers to and no longer declares falls
back to what the part had. The merge returns notes of what it refused, and they are stored with the step.

So a later step cannot move a wall while it adds a handle, and the materials step cannot drop a recess. The
comparison step is the one exception: each of its issues names a layer, and its answer is merged once per named
layer.

### Close-ups (rule 10, done with the pixels we have)

The structure answer carries, beside the blueprint, `looks`: at most 8 regions of the photos that deserve a closer
look, each `{ id, photo, left, top, right, bottom, what, part | null, material | null }`. The prompt asks for one per
group of fronts, one per kind of handle, leg or foot, one per material (a flat, sharp, evenly lit patch), and any
other part whose shape cannot be read at the photo's size.

Code cuts each region out of the **original** photo (the prepared index names the source file; the prepared copy is
at most 1280 px, a phone original is 4000 px and more), turned upright, the long side scaled to at most 1024 px
without enlarging more than 2x, and stores them as `looks/<id>.jpg`. A region smaller than 2 % of the photo's side or
outside it is dropped with a note. New worker command: `photo-model crop <productDir> <looks.json> <outDir>`.

The detail step sees the part close-ups, the materials step the material close-ups, the comparison step all of them.
A vendor's own close-up photos are ordinary photos of the product and can be named as a look in full.

`needs`: the detail, materials and comparison steps may list up to 3 things they still could not read, each as a
plain instruction in Turkish for the vendor ("Dış kapaklardaki tutamağı 30 cm'den, karşıdan çekin"). The spike only
records them. In the product they are the re-shoot message (OC-08).

### Materials, deliberately (rule 9)

- The materials task gives a decision table instead of a list of names, for example: sharp mirror-like reflections of
  lamps and of the room: gloss; a soft wide sheen without recognisable shapes: satin; no sheen: matte. You can
  recognise the room in it: mirror; you can see what is behind it: glass. Each material answers with `evidence`, one
  sentence naming the photo and what is seen there. The evidence is stored, not built.
- New presets where the first runs had to choose wrongly: `lacquer_satin` (roughness about 0.3) between matte and
  gloss, and `metal_satin_bronze` is not added: colour already carries the tone of a metal.
- The colour is the code's measurement at `sample` whenever the spread of the sampled patch is small (the builder
  already measures both; today it uses the stated colour and builds the sampled one as a variant). The stated colour
  is used for reflective materials and when the patch is uneven. This removes the model's colour guess from most
  surfaces.
- A swatch is cut from the original photo, not from the prepared copy, and a material close-up may be its source. The
  build report already says how large a swatch was and whether it was used; the materials step sees that report from
  the step before and is told to prefer a close-up.
- Shallow recesses are hard to see on light, glossy surfaces under soft light. The builder gives the floor and the
  walls of a recess a slightly darker tone of the same material (a fixed factor, about 0.82 on the base colour, as a
  second material entry in the GLB) so that a routed line reads as a line in the editor too. This is the one place
  where the look is helped rather than measured, and it is stated here for that reason.

### Comparison (rule 8, the check after the layers)

- New render mode: besides the six views, `photo-model build` renders a close-up for up to 6 named parts: an
  orthographic view from the front framed on the part's box with a 10 % margin, 640 px. The parts are those of the
  looks that name a part.
- The comparison call gets, per look: the photo close-up and the render close-up of the same part, side by side in
  the content, and then the six overall renders. It answers `issues: [{ layer, part, look, problem, fix }]`,
  `revised` (a blueprint, or null when nothing is worth a build), `needs` and `noteTr`.
- One comparison round by default (`CAPTURE_SPIKE_COMPARE_ROUNDS`, 0 to 2). The revised model is built and kept only
  if its build has no new issue codes; otherwise the model before the comparison stands.

### Referee

The referee keeps one overall score for continuity and adds three sub-scores, each 0 to 100: `layout` (proportions,
parts, their number and place), `detail` (frames, grooves, grips, handles, legs, edges), `materials` (kind, colour,
gloss, pattern). It sees the six renders and the close-up renders. The overall score of a model with the right layout
and plain fronts must be at most 75: the rubric says so in words. Old runs are not comparable on the sub-scores; the
plain-box anchor is scored again per run as today.

## Cost and time (estimate, measured by the first run)

Per product on Opus: five builder calls and two referee calls instead of two to four and two. Each call reads the
cached photos (about 21k tokens, 0.03 USD) and adds 6 to 14 small images and 1.5 to 3k output tokens: 0.06 to 0.12 USD
a call, so 0.45 to 0.75 USD a product, and about four minutes including five builds with renders. A flag
`CAPTURE_SPIKE_FLOW=single|layered` keeps the old flow for comparison; a run records its flow in `run.json` and is
continued only with the same one.

## Increments

1. **01c-1:** `mergeLayer` with tests; `looks`, `needs` and the `crop` command; the structure, detail and materials
   tasks; `lacquer_satin`; sampled colour as the default where the patch is even; swatch from the original; the
   referee's sub-scores. Run on the owner's wardrobe (2 samples) and on three of the catalogue products that have a
   reference model.
2. **01c-2:** part close-up renders, the comparison step, the darker recess tone. Same products.
3. Results in `OC-01-results.md`: for each product the three sub-scores and the images of single against layered, and
   the owner's judgement.

## Not here

- Asking the vendor for a re-shoot and receiving new photos (OC-08, OC-10).
- A second model as an independent checker; perspective-matched renders from the photo's camera pose.
- Changes to the scan route.

## Open questions for the review

1. Is the complete-blueprint answer plus a code merge the right contract for a layer, or should a step answer with
   only its layer (smaller answers, but a second schema per step and no way to express a new part cleanly)?
2. Is a darker recess tone acceptable as a fixed rule, or should it be left to the editor's lighting?
3. Does the default of the sampled colour risk a regression on the catalogue products (their photos are evenly lit)?
