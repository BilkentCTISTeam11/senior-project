# OC-01c — Closer look, layers, materials: how the photo route reaches likeness

Status: spec rev 2 (2026-11-13), after the architect review of rev 1 (its findings are at the end). Step A is built
and its check passed (`OC-01-results.md`, "The instrument"). Step B ran (`OC-01-results.md`, "The experiment"): neither
looking closely nor a detail-only step moved the scores, and the unrestricted review changed nothing outside its
layer, so the layer merge of section C is not built. The next evidence is real close-up photos; materials (section D)
are measured one by one. Spike code only
(`apps/api/test/live/capture`, `apps/worker/src/photo-model`, `packages/scene-engine/src/blueprint`); nothing here is
wired into the product. What proves itself becomes the flow of OC-08 and OC-10.

## Why

Owner rules 7 to 10 in `OC-00-plan.md` §2: likeness is the requirement, the model is built in layers with a check
after each, materials and textures are chosen deliberately, and parts that cannot be read from the overall photos are
looked at from near.

What the runs showed (`OC-01-results.md`):

- One call writes everything at once and spends little on what makes the product recognisable. Front detail (`OC-01b`)
  gave it the parts, and it used them, but nothing makes it look closely.
- The reviewer sees six 640 px renders of the whole product. A 3 mm routed line or a handle profile is a few pixels
  there. A revision rewrites the whole blueprint: in 8 of 14 stored revisions parts changed that no issue named.
- Materials are inconsistent between samples (matte against gloss for the same door), and the vocabulary has no word
  for the finish in between.
- The referee's score did not move when the model got visibly better.

Rev 1 answered all of this with one five-step flow. The review showed that it bundled seven changes before a single
measurement, that its instrument (the referee) could not see what the flow changes, and that two of its premises are
contradicted by data already on disk. Rev 2 therefore puts an experiment first and builds only what it supports.

## Order of work

| Step | What | Paid |
| --- | --- | --- |
| A | The instrument: a referee that scores layout, detail and materials apart, with close-up renders, checked on stored models | about 0.5 USD |
| B | The experiment: does looking closely help, and does restricting a step to its layer help beyond that? | about 1.5 USD |
| C | Build what B supports: looks and close-up renders in the loop, and the layer merge only if B shows the need | per run |
| D | Materials: decision table, satin, colour guard, pattern source, recess tone, each measured on its own | mostly none |

### A. The instrument

- **Sub-scores.** The referee answers `{ score, layout, detail, materials }`, each 0 to 100: `layout` is proportions,
  parts, their number and place; `detail` is frames, grooves, grips, handles, legs, edges; `materials` is kind, colour,
  gloss, pattern. `score` keeps the rubric text it has (continuity); the sub-score rubric is given in the task after
  the photos, not in the shared system prompt, so the builder's prompt and its cache do not change. No cap is written
  into the rubric; any combined figure is derived in code.
- **Close-up renders.** `photo-model render` and `build` take `--closeups <file>`: a list of at most 6 regions in model
  millimetres (`view`, `x`, `y` ranges; `view` is `front` in this step), each rendered orthographically with a 10 %
  margin at 640 px. The region is given by whoever names it, as recesses are, and is not derived from a part id: a
  fronts id covers a whole group and a mirrored part's box is the whole footprint. The offset that normalising a GLB
  applies (its bounds include handles) is subtracted.
- **Fixed looks per product.** For the referee, the regions are fixed per product and stored beside the anchors
  (`<product>/looks.json`: photo rectangles and the model regions they correspond to), so the builder does not choose
  the referee's evidence. The referee sees, per look, the photo crop beside the render close-up as one image, then the
  six overall renders.
- **Noise.** Three referee calls per model, back to back so that they share the referee's own cache; the median and
  the range are reported. The headline of a comparison is the paired difference inside one product.
- **Check.** The stored drafts of `owner-1a`, `owner-1b` (plain fronts) and `owner-3a`, `owner-3b` (framed, edge
  handles, band and grip) are rebuilt with today's builder and studio and scored. The `detail` sub-score must separate
  the two pairs by more than its own range. If it does not, the referee is fixed before anything else is built.

### B. The experiment

From the stored round-0 drafts of `owner-3a` and `owner-3b`, three arms, one builder call each:

1. the draft as stored;
2. today's unrestricted review, given the look crops and the close-up renders;
3. a detail-only task with the same evidence ("change frames, recesses, handles and bevels only").

Whole answers are accepted, built and scored with the instrument of A, and a script lists every field that differs
between the answer and the stored draft, by layer.

- Arms 2 and 3 alike and both above arm 1: the gain comes from looking closely. Looks and close-up renders go into
  the existing review loop and the layer merge is not built.
- Arm 3 above arm 2, or arm 2 changing fields outside what its issues name: the layer merge is built.
- Neither above arm 1: the limit is the evidence (resolution), not the flow, and the next step is real close-up
  photos (below) before any more code.

### Evidence: where a closer look can come from

Rev 1 assumed phone originals of 4000 px. The owner's files are 1536 x 2048 (sent through a messenger) and the
prepared copies 960 x 1280: a crop gains 1.6x, and a 3 mm line stays under 2 px. Video frames have no original at
all. Production (OC-05) stores at most 1280 px.

- **Real close-ups are the test of rule 10:** the owner is asked for four of this wardrobe (a handle, the routed band
  with its grip, a frame corner, a flat patch of the lacquer), sent as files, not as messenger photos. They are
  ordinary photos of the product and may be named as a look in full.
- **A larger prepared copy** (`--max-edge 2048`, already possible) is the zero-code arm for originals that are larger.
- If crops are built: `prepare` keeps an upright, metadata-free full copy of every input (`prepared/full/NN.jpg`,
  video frames included) and crops come from that, padded by 15 %, decoded upright before the cut.
- What OC-05 must store for this route (larger photos, or the crops) is a decision for OC-10 and is recorded there.

### C. In the loop (built after B, to the extent B supports)

- **Looks.** The first answer names at most 6 regions worth a closer look, each with the photo rectangle, the model
  region in millimetres and what it shows. Later calls see each look as one composed image: photo crop beside render
  close-up.
- **Image budget per call**, to fit the production limits of OC-04 (20 images, 48 blocks, 12 MiB): the photos, at most
  6 composed looks, the six overall renders as one contact sheet. Renders are sent as JPEG. One text block labels
  several images.
- **Needs.** A step may list up to 3 things it still could not read, each as a plain Turkish instruction for the
  vendor. The spike records them; in the product they are the re-shoot message.
- **Acceptance after every step**, at no paid cost: a step's result is kept only if the merge refused nothing, the set
  of (issue code, part) pairs has no new member, and the bounds are unchanged. The builder's own judgement never
  chooses between two models; when a choice between before and after is wanted, the referee's calls are spent on it.

**The layer merge** (only if B shows the need). Every step answers with a complete draft, as today; code merges only
the step's layer and validates once.

1. *Canonical draft.* The id step of `draft.ts` (slug, uniqueness) is exported as `canonicalDraft`. The current state
   is always a canonical draft that `blueprintFromDraft` accepted; it is what the next task prints and what `build`
   receives. The merge works on that JSON by one exported field table and then runs `blueprintFromDraft` once; if the
   result is not a blueprint the step is refused whole.
2. *Matching.* Parts match per list by canonical id. An unmatched answer part whose structure fields equal an
   unmatched current part's within 1 mm is that part renamed: the current id is kept. Anything else is new, and a new
   id is made unique against the current ones.
3. *Field table.* Structure: `shapeClass`; of boxes and cylinders `id`, `role`, `min`, `max`, `from`, `to`, `mirror`,
   `repeat`; of fronts `id`, `x`, `y`, `zFront`, `thickness`, `columns`, `rows`, `gap`, `kind`, and a cell's `kind`.
   Detail: box `bevel`; cylinder `section` and radii; fronts `frame`, `recesses`, `handle`, a cell's `handleSide`;
   every part owned by detail. Materials: the `materials` list, the `material` of a part or a cell, `photo` flags,
   `frontPhoto`. `summary` and `uncertain` come from the first step and are never merged. A test walks the draft
   schema and fails when a property is in no layer or in two.
4. *Ownership.* A side list beside the draft names the parts owned by detail: those with role `handle` and those a
   detail merge added. Such a part comes whole from a detail answer and is removed when absent from it. A part that
   detail adds must be a box or cylinder with two extents under 150 mm.
5. *Material references* travel with the object when a detail or structure merge creates it (a frame brings its
   metal), and such a merge may append a material declaration whose id is new, never change an existing one. A
   materials merge replaces the list and then re-appends any declaration still referenced. In a materials merge
   `frame.material` is taken only when both sides have a frame, a recess's material only when the recess lists agree
   within 1 mm.
6. *Structure merge.* The answer's structure-owned list is the list: kept ids retain detail and materials, new ids
   come whole from the answer, removed ids take their detail with them. Afterwards code checks that every recess still
   lies on a front of its entry and every handle height inside its door; an entry whose grid changed has its detail
   marked stale and asked again once.

### D. Materials

Each measured on its own, most of it without a paid call (rebuilds of stored drafts):

- **Decision table** in the materials task, each answer with one sentence of `evidence` naming the photo. Agreement is
  measured: the task is run four times on one fixed blueprint and the presets and colours are compared.
- **`lacquer_satin`** (roughness about 0.3, not flagged reflective, so it may take a sample and a pattern).
- **Colour.** The stated colour stays the default. Rev 1 wanted the measured colour by default; stored builds refute
  it: the white wardrobe measures `#d3cdc7`, `#cfceca`, `#c6c5c0` in three runs (grey, and less stable than the stated
  `#ece9e4`), and on a catalogue table the sample point lay on the white backdrop. The materials step is shown the
  measurement (stated, sampled, spread, distance) and decides; a `reason` is stored with each colour.
- **Pattern source.** A draft may name a look as the source of a sample or a swatch; code composes the rectangle into
  photo coordinates before the blueprint is made, so the contract is unchanged. The build report gains the patch size
  in pixels and is passed to the model with the colours.
- **Recess tone.** A sunk piece (not the panel of a frame, not a photo face, not glass) is built in a tone 0.82 of its
  material's colour, applied in linear light, as a switchable build rule: 2 to 3 mm lines vanish on white lacquer and
  the editor has no contact shading. Measured on its own by rebuilding the stored `owner-3` drafts with and without.

## Cost and time

Corrected against the price table and the ledger: a cached read of the photos is 0.004 USD, the first write 0.11, the
referee's own first write another 0.11 (another effort and a schema make another cache), and a builder answer is 2.3
to 4.9k output tokens with thinking (0.05 to 0.10 USD). A layered product on Opus would cost about 0.65 to 0.9 USD,
against 0.15 to 0.22 measured for a single pass with a cache hit, and take five to seven minutes. On a 50 USD monthly
capture ceiling that is 55 to 75 products instead of 230 to 330. Whether the gain is worth that is decided on the
experiment's result, and it is the owner's decision.

For the runs: steps after the first ask for at most 12 000 output tokens, crops are reserved by their pixels, and an
invocation is given about 2.5 USD per cell.

## Run hygiene

- `run.json` records every setting that changes what a stored answer means (flow, rounds, effort, referee, surface)
  and a hash of the prompts; a run is continued only when they match. Each stored answer carries a hash of its
  inputs.
- A preflight fails when `packages/scene-engine/dist` is older than its sources (one void run already paid for that).
- A thrown error and an unusable answer are told apart: only the first step failing ends a cell.

## Not here

- Asking the vendor for a re-shoot and receiving new photos (OC-08, OC-10).
- A second model as an independent checker; renders from the photo's own camera pose.
- Changes to the scan route.

## Architect review of rev 1 (2026-11-13)

Verdict: do not build as written. What it found and what rev 2 does about it:

| Finding | Rev 2 |
| --- | --- |
| The field-to-layer table was not a partition (material references inside detail objects, handle parts in two layers, `summary` unassigned) | field table, ownership list and reference rule above; a test over the schema |
| No statement of the space the merge runs in | canonical draft space, validated once |
| A structure change under existing detail was undefined and its losses silent | structure merge rule 6; the comparison no longer changes structure |
| Sampled colour by default is refuted by stored builds | stated stays the default |
| The close-up premise (4000 px originals) is false here and has no source in production | real close-ups from the owner; full copies in `prepare`; OC-05 question recorded |
| The first increment could not see what it changed | instrument first, then the experiment |
| A comparison call exceeded the production request limits (28 images of 20) | image budget per call, composed looks, JPEG renders |
| "No new issue codes" accepts a worse model | acceptance on (code, part), bounds and refusals, after every step |
| Close-up renders framed on a part's box are unsound | regions in model millimetres |
| One referee call sits inside the noise; a cap in the rubric changes the scale | three calls, median and range, legacy rubric untouched |
| Cost was underestimated | corrected above |
| Resume did not cover the new settings | run hygiene |

Its answers to the open questions: keep the complete-draft answer with a code merge (all 40 stored drafts have clean
unique ids and all 14 revisions kept them, so matching by id is sound; the echo costs 0.03 to 0.04 USD a step); accept
the recess tone as a switchable rule measured on its own; the sampled default regresses.
