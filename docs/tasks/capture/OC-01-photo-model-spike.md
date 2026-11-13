# OC-01 — Spike: a 3D model from photos, video and dimensions (Claude + deterministic builder)

Status: in-progress (rev 3, 2026-11-13: tooling implemented and reviewed; pilot run on one product done).
Umbrella: [OC-00-plan.md](OC-00-plan.md). Branch `feature/object-capture`.

## Goal

Find out, with evidence, how good a model the pipeline "photos + optional video + declared dimensions → Claude
blueprint → deterministic builder" produces, for which product classes, with which Claude model, at what cost and time.
The result feeds owner gate G1. Nothing here is wired into the product: no API route, no job type, no UI, no schema
change.

## Out of scope

Vendor UI, queue and job type, `AiClient` changes (OC-04), production prices, scan repair, mobile, video handling in
production, Blender on the live server, exposure / white-balance correction of the front photo, booleans, lathe and
profile extrusion, a `legs` macro, snapping parts to each other.

## Pipeline

```
product dir (spec.json, photos/, video?, reference.glb?)        outside git
  └─ worker CLI `prepare`  → prepared/NN.jpg, prepared/index.json
  └─ live script, one test per product × model:
       blueprint call (photos + dimensions)                      → round-0/draft.json
       loop r = 0..R-1:
         worker CLI `build`  → model.glb, 6 renders, sheet.jpg, build.json
         worker CLI `score`  → silhouette IoU and front depth error against reference.glb (no tokens)
         review call (photos + renders + draft + build facts)    → score, issues, revised draft
         stop on accept, on a score ≥ 90, when the score drops, or at R rounds
       zero-token rebuilds of the best round: measured colours, front photo
       referee calls (fixed model, blind): the first round and the best round
  └─ one test per product: the referee scores a plain box and the reference model (anchors)
  └─ summary.json + table → docs/tasks/capture/OC-01-results.md
```

## Part 1 — Blueprint engine: `packages/scene-engine/src/blueprint/`

Pure TypeScript, no new dependency. It reuses `MeshData` and `mergeMeshData` from `src/extrude.ts`. The carcass
`Part` type is not reused: it is an integer box bound to four kitchen material slots.

It is published as the subpath `@keyif/scene-engine/blueprint` (its own tsup entry, `typesVersions` for the API's
`node` resolution), not from the package root, so its names do not enter the web and mobile bundles.

### Two coordinate systems

- **What a model writes** (`draft.ts`, `BLUEPRINT_DRAFT_SCHEMA`): whole millimetres from the left-bottom-back corner
  of the measured box, as seen from the front. `x` runs 0 → W from the left face, `y` 0 → H from the floor, `z` 0 → D
  from the back. Points are `{x, y, z}`, ranges `{min, max}`, photo corners are four named points. No signs, no
  decimals, no positional arrays (structured output cannot enforce an array's length).
- **What the engine builds** (`contracts.ts`, `Blueprint`): metres, origin at the floor centre, `+X` the viewer's
  right, `+Y` up, `+Z` the front (the repo's asset convention).

`blueprintFromDraft(draft, size)` converts, snaps a coordinate within 3 mm of a face of the box onto it (legs keep
their inset), clamps numeric ranges, cleans ids, refuses a front photo with a corner outside the picture, and returns
every adjustment as a note.

### Contract v0

- `materials[]` (≤ 16): `{ id, preset, color, sample | null }`. Presets: `wood_matte`, `wood_satin`, `lacquer_matte`,
  `lacquer_gloss`, `melamine`, `fabric`, `leather`, `plastic`, `stone`, `metal_chrome`, `metal_brushed`, `metal_brass`,
  `metal_painted`, `mirror`, `glass_clear`, `glass_smoked`.
- `boxes[]` (≤ 120): `{ id, role, min, max, material, bevel, mirror, repeat, photo }`.
- `cylinders[]` (≤ 60): `{ id, role, section: round | square, from, to, radiusFrom, radiusTo, material, mirror, repeat }`.
  A bar between two points: tapered, splayed, or four-sided with flats facing the axes.
- `fronts[]` (≤ 12): a grid of door and drawer fronts:
  `{ id, x, y, zFront, thickness, columns[], rows[], gap, kind, material, photo, handle, cells[] }`.
- `mirror`: `none | x | z | xz`. `repeat`: `{ count, step }`.
- `frontPhoto | null`, `summary`, `shapeClass`, `uncertain[]` (≤ 5 questions to the vendor).

### Rules executed by code (`build.ts`)

| Issue | When |
| --- | --- |
| `PART_CLAMPED` | a part reached outside the declared box and was cut back (handles may pass the front by ≤ 4 cm); a bar thicker than the box is across its axis was thinned |
| `PART_DROPPED` | fully outside, or thinner than 1 mm |
| `DUPLICATE_PART` | the same primitive twice within 2 mm, radius and section included (both legs listed and mirrored too); built once |
| `COPLANAR_OVERLAP` | same-facing faces of two parts **in different materials** in one plane that overlap (they would flicker) |
| `UNKNOWN_MATERIAL` | falls back to the first material |
| `PHOTO_ON_REFLECTIVE` | `photo: true` on a reflective preset is ignored |
| `INSTANCE_LIMIT`, `TRIANGLE_BUDGET` | ≤ 400 primitives; ≤ 50 000 triangles (bevels are given up first) |
| `BOUNDS_UNDERFILLED` | the model fills < 90 % of a declared dimension |
| `NOT_ON_FLOOR`, `OFF_CENTRE` | the body starts > 5 mm above the floor, or its centre is > 2 % off the box's |
| `EMPTY` | nothing to build |

The judge reads these issues. The build is deterministic.

### Geometry (`primitives.ts`)

- Rounded box: per-face grid with coordinates spaced by `r·tan θ`, each vertex projected onto the rounded surface,
  analytic normals; segments by radius (1 / 2 / 3).
- Frustum: 20 sides, smooth normals, flat caps. Square bar: flat-shaded, four sides.
- Front faces (`+Z` normal) of parts with `photo: true` form their own group with projection UVs over the declared
  front rectangle (V down, as glTF).

## Part 2 — Worker: `apps/worker/src/photo-model/`, `apps/worker/src/blender/runner.ts`

- `glb.ts` — one primitive per group; material names are `<preset>_<index>` (never the model's id: the editor finds
  glass by words in a material's name); `BLEND` for glass.
- `rectify.ts` — homography (8×8 solve), bilinear inverse mapping; `sampleColour` (median and spread of a patch).
- `build.ts` — draft → blueprint → GLB → `normalizeGlb` → `validateGlb` plus default-scene and normals checks →
  renders → contact sheets. The normalised model is what is validated, saved and rendered. Options: `colour`
  `stated | sampled` and `frontPhoto` on/off, both **off by default**: they are evaluated as zero-token rebuilds.
- `render.py` — views: Blender's bundled CC0 `studio.exr` lights the scene (brightness only, so it does not tint the
  product) while the camera sees a plain backdrop; one key light; a floor; Standard view transform. Masks: one opaque
  override material writes depth to the red channel (16 bit, Raw), alpha is the silhouette.
- `render.ts` — `silhouetteScore`: both models normalised and compared as they stand (the reference must face `+Z`):
  silhouette IoU over three orthographic views plus the mean front depth error in cm; the same measures for a plain
  box of the declared size. It does not search for the reference's best turn: that would hide a model built back to
  front and would measure the box against the flat back of a sofa.
- `apps/worker/src/blender/runner.ts` — config-free, **local mode only**: `--background --factory-startup
  --offline-mode --python-exit-code 1`, private work directory as `cwd`, an environment of `PATH`, `HOME`, `TMPDIR`
  only, name allowlist, size caps, magic bytes, cleanup, serialised calls. `convert.ts` is untouched; it moves onto
  this runner with the docker mode in OC-02 / OC-10. Until then the runner is CLI-only (its queue is separate).
- `cli.ts`, script `photo-model`: `prepare`, `build`, `score`, `render <model.glb | box>`.
- A lint block forbids environment, database, queue, storage and network imports in both folders.
- `render.py` is not copied to `dist`: the CLI runs from source.

`spec.json`: `{ "name", "category", "width", "depth", "height", "notes"?, "measures"?: { "<label>": metres } }`.

## Surface v1 (added 2026-11-13, after the first run)

The first run built the right geometry and no surface. Two ways to put a photo on the model now exist; both are on
in the main loop (`CAPTURE_SPIKE_SURFACE`, default `on`), so the review sees them, and a plain variant is built
beside the best round for comparison.

- **Swatch** (`materials[].swatch`, `apps/worker/src/photo-model/swatch.ts`): a region of one photo that shows only
  that material, and its real width. The code takes the largest square in it, divides out slowly changing light,
  sets its mean to the material's own `color`, mirrors it into a tile that repeats without a seam, and scales the
  mesh UVs (metres) to tiles. The photo gives the pattern, the blueprint gives the colour. Refused on reflective
  presets (`SWATCH_ON_REFLECTIVE`) and on a patch under 64 px.
- **Front photo** (`frontPhoto`): unchanged, but it is straightened before the build; if that fails the blueprint is
  built without it.
- Box UVs: on every upright face V is the height, so a pattern stands the same way on the front and the sides.
- Not built: a photo for the top face of a table, and normal or roughness maps.

## Part 3 — Live script: `apps/api/test/live/capture/`

- `spike.live.ts` runs under `vitest.ai-live.config.ts` (`guard.ts`: never in CI, key from the repo `.env`, real
  provider URL). One `it` per product × model with a 40-minute limit; one `AbortController` per test cancels the SDK
  call and the worker child a minute earlier.
- **Spend** (`spend.ts`, tested without the network in `spend.live.ts`): every billed call is appended to
  `<dir>/_spike/calls.jsonl` (tokens, thinking tokens, cost). Before a call is sent, its worst case (the prompt's
  size estimated from its contents, written to the cache, plus `max_tokens` of output) is added to two totals and
  the call is refused if either limit would be passed: `CAPTURE_SPIKE_CAP_USD` (default 30) over every run in that
  data directory, and `AI_LIVE_MAX_USD` for this invocation (the guard's default of 0.10 lets no call through). A
  call that fails after sending is booked at its worst case. Pricing never throws.
- **Resuming:** each answer (first draft, every review, every referee score) is written to disk as it arrives and
  read back on the next run, so a cell stopped by a limit, a timeout or Ctrl-C pays for nothing twice. Scoring
  against the reference and the variant builds cannot fail a cell. A cell that fails for a reason of its own writes
  `done.json` with `failure`; delete that file to try it again.
- **One system prompt** (`prompts.ts`) for author, reviewer and referee; the photos come first behind a cache
  breakpoint, the task text last, so later calls on the same model read the cached photos.
- SDK: `messages.stream(...).finalMessage()`, `output_config.effort`, `maxRetries: 0` with one explicit retry on
  429 / 5xx. A request the API refuses (4xx) is booked at zero: it is not billed.
- **Answer format.** The blueprint cannot be a structured output: the API refuses its schema, alone or inside a
  review, with "the compiled grammar is too large" (measured 2026-11-13: each of materials, boxes, cylinders and
  fronts compiles alone, boxes + cylinders compile, any three together do not; shared `$defs`, dropping enums or
  nullables do not help). So the author and the reviewer answer in plain JSON against the schema printed in the
  system prompt, and `blueprintFromDraft` checks what they wrote. Only the referee's small score object is a
  structured output. OC-04 must take this into account. No `temperature`, no forced tool, no prefill. A refusal or a cut-off answer is recorded
  as a result. Server-side refusal fallback is **not** enabled: Haiku 5.5 has none, and a silent switch of model would
  spoil a per-model comparison.
- **Referee:** one fixed model scores, blind (photos and renders only), the first and the best round of every builder,
  and two anchors per product: a plain box and the reference model.
- The worker CLI runs in a child process without the API key.
- Resumable: a finished product × model writes `done.json`.

Run:

```
env -u CI RUN_AI_LIVE=1 RUN_CAPTURE_SPIKE=1 AI_LIVE_MAX_USD=<cap for this run> \
  CAPTURE_SPIKE_DIR=<dir outside git> CAPTURE_SPIKE_RUN=<id> \
  pnpm --filter @keyif/api exec vitest run --config vitest.ai-live.config.ts test/live/capture
```

Give the path to vitest itself, as above. `pnpm ... test:ai-live -- test/live/capture` passes the `--` on, vitest
then ignores the path and runs **every** live suite of the repository, paid ones included (this happened once in the
pilot: about 0.03 USD of Haiku calls from the proposal and room-draft suites, recorded in the ledger).

## What the numbers mean (read before G1)

- **Own score**: the builder's review of its own model. Biased; used only to drive the loop.
- **Referee, first → best**: comparable across builders, and shows whether the review loop helps.
- **Anchors**: the referee's score of a plain box (the floor) and of the real model (the ceiling).
- **Silhouette IoU and front depth error** (ABO only): objective, but a plain box already scores high on box-like
  furniture. Read them as the gain over the box, and prefer products where the box scores low (tables, open shelving,
  bed frames).
- **The owner's eyes**: shuffled sheets without model names. This is the real judge.
- One run per cell is one sample; three products are repeated to see the noise.

## Data

- **ABO** (CC BY 4.0): 6 furniture products with catalogue photos, dimensions and the artist-made GLB
  (`reference.glb`, turned so that its front faces `+Z`; `spec.json` sizes from its bounds).
- **Owner's shots**: 6–10 products, at least one each under track lights, in a room display and in a workshop:
  gloss wardrobe, mirrored wardrobe, bed base with headboard, table on chrome legs, nightstand, two sofas or beds.
- Shot list: front straight on, front-left 45°, front-right 45°, side, from above if possible; close-ups of handle,
  leg and material; optional 15–30 s video.
- Product folders and vendor photos stay outside git. `OC-01-evidence/` holds blueprints, usage JSON and render-only
  sheets; sheets with ABO photos may be added with attribution.

## Acceptance

- `pnpm --filter @keyif/scene-engine test`, `pnpm --filter @keyif/worker test`, `pnpm typecheck` and lint pass.
- The worked example builds to a GLB that passes `validateGlb` at the declared size and renders locally
  (`KEYIF_BLENDER_IT=1`).
- Pilot before the full run: one product × three models, to measure cost per cell and the cache hit.
- `OC-01-results.md` reports, per product × model: referee first and best, anchors, IoU and depth gain over the box,
  rounds, tokens (thinking apart), USD, seconds, and a verdict per product class.

## Spend

Cap 30 USD for the whole spike, enforced by the ledger. Estimate per product × model, to be replaced by the pilot's
measurement (thinking is billed as output and runs on all three models): Haiku ≈ 0.15, Sonnet ≈ 0.6, Opus ≈ 1.1 USD,
referee included. The owner approves the estimated cost before the first paid run.

## Deviations from the first spec

- The model-facing contract is millimetres from a corner with named fields; `section: square` was added.
- Colour sampling and the front photo left the main comparison; they are rebuilt without tokens for a person to judge.
- The module is a subpath export.
- `render.py` is not copied to `dist`.
- Still open from the architect review: snapping parts to each other, a `legs` macro, a light environment test with
  a second HDRI.
- After the code review: the reference is scored as it stands (no search for its best turn); both spend limits are
  checked before a call; answers are stored per round; bar radii are clamped; an empty material id no longer voids
  a blueprint; part ids are unique; a coordinate snaps onto a face only from its own side; drawer bars stay on
  their front; a splayed square leg keeps its flats to the sides; the CLI stops its Blender when it is stopped.
- Not verified without a paid run: whether a later call reads the cached photos when its output schema or effort
  differs from the call that wrote them. The pilot reports `cache_read_input_tokens` per cell.
