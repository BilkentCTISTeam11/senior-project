# OC-18: model study for the photo-to-3D engines

Date 2026-12-14. Branch `feature/object-capture`. Line numbers are at `0b0bbb27f`; `apps/api` and `packages` are
unchanged in `0ae9d62ca`, the HEAD when this was finished. Status: study report. I made no commit. An early draft of
this file (with unfilled placeholders) and two interim sheets were swept into `0ae9d62ca` (OC-17 A6) by the session
that made that commit; the final text and the three final sheets are uncommitted changes. No application code was
changed. Scope: (A) what Opus high did that Sonnet and Haiku did not, (B) Fable 5.2 and "Astra 6.3",
(C) process steps the agent loop must enforce, (D) what the FAST engine needs for a wide catalogue, (E) tiering.

Contact sheets (final renders only, one product photo crop each, no people): `oc18-study/sehpa-models.jpg`,
`oc18-study/konsol-models.jpg`, `oc18-study/koltuk-models.jpg`.

## 0. Headline findings

1. **The largest single cause of the cheap models' failures is mechanical, not judgement: a coordinate-frame mix-up.**
   The overview photos are sent at 1024 px while `zoom` and `finish` take original-photo pixels. Sonnet and Haiku
   repeatedly sent overview-frame numbers. Their zooms then landed above and left of the product (a sofa, a wall, a
   mirror), and their swatches landed on the wrong object. Read in the overview frame, the same numbers hit the product
   every time (§2.2, sheet in the scratchpad). The owner's two Sonnet complaints (the reflective patch on the table, the
   blue sofa on the armchair) and the price-card patch on the console are all this one bug. Opus and Fable as builders
   never made it. Even Fable made it as the *reviewer* (6 of its 14 reviewer zooms). The production loop has the same
   design (`agent-prompts.ts:132`), and the first production run shows the same error (3 of 7 agent zooms, 2 of 4
   reviewer zooms).
2. **Opus high measures before it builds; the others build from a glance.** On the coffee table Opus high made 14
   on-target zooms across at least 4 photos before its first build (apron edge in 3 photos, pedestal in 4 zooms, plinth
   close-up). Sonnet had 4 useful zooms, Opus medium 3, and on the armchair Sonnet built after seeing only the top
   rim of the armchair at full resolution.
3. **Sonnet never asked for the independent check in F0 (0 of 3 products)** and stopped at about 40 % of its budget.
   In production it did ask, and a Sonnet reviewer passed a 2-part model with `{"differences":[]}` after 4 zooms, 2 of
   them off the product. The escalation rule that depends on review differences therefore never fires for the tier that
   needs it most.
4. **Sonnet does not trust the declared size.** In F0 and again in production it decided the 630 mm height was "too
   tall" and stretched vertical dimensions to fit, and its pedestal is 10–30 % narrower than what Opus, Fable and
   Haiku measured.
5. **One forma mistake costs a paid call in most runs:** `mat(...)` written as a statement fails with
   `line 2: mat(): expected mesh`. It cost a build in 8 of the 12 older runs and in the production run. Fable
   did not make it. One prompt line removes it.
6. **Haiku's weaknesses are three separate defects**, two of them already closed in production: no `units("mm")` on the
   armchair (forma's default is metres, so an 800 m model; production's size check now refuses this), a swatch whose
   material name carried a description so the harness never applied it (production checks the name), and weak
   modelling (solid apron, wrong taper direction, two legs on the sideboard). More zooming does not fix the third:
   Haiku made 16 agent zooms on the table.
7. **Fable 5.2 high** works the way Opus high does and adds two things Opus missed: it measured the apron's outward
   flare on the table (the defect F0 recorded for Opus) and it reconciled a dimension across three photos before
   settling it. It never failed a build on the table or the console. It costs twice Opus per token, so under a 2 USD
   cap it completed the full loop on no product: the table was cut during review, the console finished on its first
   build without a review, and the armchair got no build at all (§3). "Astra 6.3" does not exist on the Anthropic API.

## 1. Evidence and its limits

- **F0 runs (2026-12-13)**, harness `docs/tasks/capture/oc17-f0/f0v3.py`, products sehpa (coffee table, 640×640×630),
  konsol (sideboard, 1800×450×800, estimated size), koltuk (armchair, 800×800×900, estimated size). Run directories in
  the session scratchpad `…/scratchpad/f0/<product>/{run3,opusmed,sonnet,haiku}`.
- **What survives of those runs:** the build scripts (`b*.py`, `b*.forma`), the zoom images, the reviewer's answers
  (`check*.txt`), per-call usage (`log.json`), the `finish` input (swatches, summary) and the final renders. **The
  conversations were not saved**: no zoom coordinates and no text between tool calls. So for Opus, Sonnet and Haiku
  the step-by-step account below is reconstructed from artefacts: file order and timestamps, what each zoom image
  shows (I viewed all of them as montages), script contents, and the summaries. I state where something is inferred.
- **First production DETAILED run** `808bfdf8-e834-44a5-aa90-40778b9c2df3` (test stack, Sonnet MODERATE, coffee table
  again): full transcripts in the `oc-test-review` bucket, build report in `photo_model_versions`, ledger in
  `ai_calls`. Read-only. This is the detailed Sonnet case, with coordinates.
- **Fable 5.2 runs (this study)** saved everything: `transcript.json` with summarised thinking, `tools.jsonl` with
  every tool input, `log.json`. First-hand evidence.
- Sample size is three products and one run per model. Treat percentages as observations, not rates.
- Failed builds were replayed offline through the same sandboxed forma binary to read their error messages (free).

## 2. A. Behavioural diff: Opus high against Opus medium, Sonnet and Haiku

### 2.1 Numbers per model and product

"Agent zooms" excludes the reviewer's. "Off target" means the zoom image shows little or none of the product.
Costs are list price at the run's model.

| Product | Model | Calls (agent + reviewer) | USD (reviewer share) | Agent zooms (before first build / off target) | Builds (failed) | Checks (differences) | Ended | Seconds |
|---|---|---|---|---|---|---|---|---|
| Table | Opus high | 15 + 6 | 1.293 (0.382) | 14 (14 / 0) | 2 (1) | 1 (0) | finish | 364 |
| Table | Opus medium | 7 + 0 | 0.325 | 3 (3 / 0) | 3 (1) | 0 | finish, no swatch | 80 |
| Table | Sonnet high | 7 + 0 | 0.193 | 6 (6 / 2) | 3 (1) | 0 | finish | 84 |
| Table | Haiku | 12 + 8 | 0.067 (0.017) | 16 (16 / 2, plus 2 useless micro-crops) | 2 (0) | 1 (reviewer questioned the height) | finish | 414 |
| Table | Sonnet, production | 9 + 3 (+1 classifier) | 0.346 (0.089) | 7 (7 / 3) | 2 (1) | 1 (0) | finish | — |
| Console | Opus high | 9 + 4 | 0.818 (0.222) | 6 (4 / 0) | 3 (0) | 1 (2, both verified and applied) | finish | 207 |
| Console | Opus medium | 5 + 0 | 0.329 | 1 (1 / 0) | 3 (1) | 0 | finish | 73 |
| Console | Sonnet high | 7 + 0 | 0.224 | 2 (2 / 1) | 5 (3) | 0 | finish | 117 |
| Console | Haiku | 9 + 7 | 0.056 (0.023) | 8 (8 / 3) | 2 (0) | 1 (0) | finish, no swatch | 304 |
| Armchair | Opus high | 13 + 5 | 1.499 (0.369) | 3 (3 / 0) | 10 (6) | 1 (7) | cap hit, no finish | 420 |
| Armchair | Opus medium | 10 + 2 | 0.716 (0.095) | 4 (2 / 0) | 7 (3) | 1 (5) | cap hit, no finish | 170 |
| Armchair | Sonnet high | 6 + 0 | 0.200 | 2 (2 / 2) | 4 (2) | 0 | finish | 91 |
| Armchair | Haiku | 7 + 0 | 0.014 | 6 (6 / 5) | 3 (1) | 0 | finish, 800 m model | 84 |

Sources: `log.json` and `m-<model>-<product>.log` per run; zoom montages built from `zoom*.jpg`; production row from
`build_report.calls` and `ai_calls` (capture-build 0.2554, capture-review 0.0893, capture-precheck 0.0009 USD).
Caps in F0: Opus high 2.0 (1.4 on the armchair), Opus medium 0.8, Sonnet 0.5, Haiku 0.15 USD; the loop stopped at 85 %.

### 2.2 Step by step

**Step 1: where the zooms go (the coordinate frame).**

- Opus high: every agent zoom is on the product. Table: whole table (photo 2), column and plinth in two photos, two
  more whole-table views, an oblique view of the foot, the apron edge in three photos, the flat corner of the apron,
  the column again, the top slab, a plinth close-up, an oblique pedestal view.
- Sonnet and Haiku: the first two zooms of the table run show the sofa cushion behind the table; on the console the
  wall and the mirror; on the armchair the blue sofa and a white sofa with a price tag. Sonnet's two armchair zooms
  show at most the top rim of the armchair, and five of Haiku's six do not show it.
- Cause, verified on the swatches: the same numbers multiplied by the overview scale (2.0 for the 1536×2048 table
  photos, 1.875 for the 1080×1920 showroom frames) land on the product. Sonnet table swatch `photo 9, 300..700 ×
  300..700` shows the rug edge and a reflection; `600..1400` is clean walnut. Sonnet console swatch `photo 10,
  300..480 × 470..560` shows the price card; `562..900 × 881..1050` is the oak top. Sonnet armchair swatch `photo 4,
  230..340 × 620..730` is the blue sofa; `431..637 × 1162..1369` is the cream channel fabric. Haiku's armchair swatch
  behaves the same way. (Comparison sheet: `…/scratchpad/oc18/sheets/sw-compare.jpg`.)
- Production run 808bfdf8: the agent's first zooms were `photo 2, 100..680 × 380..780` and `photo 0, 100..680 ×
  360..640` on 1536×2048 photos (the table is at about x 300..1220, y 780..1520). It then switched to the right frame
  (`photo 2, 300..1220 × 780..1520`), and slipped back once (`photo 7, 100..620 × 380..520`). Its swatches were sent
  in the overview frame again (`photo 9, 300..700 × 250..650`); the production glare guard refused the first one
  (`SWATCH_GLARE`, reflection 0.178), so the lacquer top stayed flat-coloured. The Sonnet reviewer's first two zooms
  were also in the wrong frame.
- Fable 5.2 as builder: 43 zooms before a build on three products (16, 12, 15), none off target. Fable as reviewer on the table: its
  first 6 zooms were in the overview frame (`photo 2, 140..620 × 380..780` and five like it), then it repeated them
  correctly with 8 more. A fresh conversation makes the mistake even on the strongest model.

**Step 2: scale and perspective.**

- Opus high: the table script shows numbers that only come from a per-photo scale: apron 72 mm deep, arch traced as
  ten (distance, depth) pairs, lobes as circular arcs of radius 89.2 mm centred 76 mm apart
  (`sehpa/run3/b16.py:4-12`). Its reviewer confirmed the apron at 73–74 mm in two photos (`check1.txt`).
- Fable 5.2 (first-hand, from its thinking summaries): "converting the 872 px span to about 0.73 mm per pixel";
  "the pedestal sits farther from the camera than the front apron, its scale will be smaller"; column width from
  three photos "about 210 mm … near 188 mm … near 178 mm … settling on about 190"; "the whole edge is tilted slightly,
  about 1.5°, so I'm correcting the y-values"; "photo 7 was taken with a wide-angle lens tilted down, which would make
  the verticals converge" (`oc18/sehpa/fable/transcript.json`).
- Opus medium says in its own summary: "I didn't check the measurements in a second photo, so the scallop sizes, apron
  depths and pedestal sizes are estimates from that single view."
- Sonnet: no scale survives in its scripts. Table summary: "The vendor height of 630 mm looks too tall for the photos.
  By my rough perspective estimate the real table is nearer 450 mm. I kept the 630 mm bounding box as required and
  stretched the skirt depth by 1.25×" (`sehpa/sonnet/b9.py:3`, `sz=1.25`). Production: "Vertical dimensions are
  stretched to fit the stated height, because the photos suggest the table is lower than 630 mm."
- Haiku: wrote a full inverse perspective formula with five fitted constants (`sehpa/haiku/b18.py:4-11`) and mapped 18
  pixel points from one photo through it. Elaborate, single-photo, and not cross-checked.

**Step 3: top and bottom widths (tapers and flares).** Pedestal column width, bottom → top, and plinth, floor → top:

| Model | Column (mm) | Plinth (mm) |
|---|---|---|
| Opus high | 195 → 172 | 260 → 212, with a small bevel at the floor |
| Fable 5.2 high | 175 straight (three-photo estimate 178–210, taper judged about 3 %) | 220 → 187 |
| Opus medium | 172 → 155 | 210 → 182 |
| Haiku | 182 → 192 (wider at the top: wrong direction) | 240 → 182 |
| Sonnet F0 | 156 → 146 | 190 → 164 |
| Sonnet production | 134 straight | 170 → 140 |

There is no tape measurement of this table, so none of these is ground truth. Sonnet is consistently the outlier.
Fable modelled the apron's flare (top 620 mm, bottom 640 mm: `oc18/sehpa/fable/b18.py:3`, measured as "roughly
10 mm over 70 mm" in four photos). The production Sonnet run also has one (608 → 640 mm). Opus high, Opus medium,
Sonnet in F0 and Haiku have none; F0 recorded the flare as missed by Opus.

**Step 4: tracing shaped edges.**

- Opus high: 51 computed points for the lobes plus 11 traced points for the arch, mirrored (`b16.py:8-13`).
- Fable: flat end to 100 mm, a cubic Bézier for the rise ("an ellipse would start with a vertical tangent and the
  photos show a start closer to 50 to 60°"), a cosine descent, and power-curve cusps (`b18.py:12-22`).
- Opus medium: four analytic pieces from one photo (`opusmed/b6.py:3-8`). Recognisable, less exact.
- Sonnet: ten points for half the edge, no lobes (`sonnet/b9.py:4`). The middle scallops are lost.
- Haiku: 18 pixel points, but the apron is made by cutting a 75 mm solid slab, so the table has a solid block where
  the real one has a frame.

**Step 5: use of Python.** All models used `language: "python"` for every build. The difference is what the program
computes: Opus and Fable compute curves from measured parameters (arcs, Béziers, mirrored halves, door grids from
gaps); Sonnet's programs mostly format hard-coded numbers.

**Step 6: first-build failures.** Replayed offline:

- `line 2: mat(): expected mesh` (a material declared as a statement): first build of Opus high on table and armchair,
  Opus medium on all three, Sonnet on all three (console: second build) and the production run. Not Haiku, not Fable.
- Non-manifold results of cuts and lofts on the armchair shell: 5 of Opus high's 10 builds, 2 of Opus medium's 7,
  1 of Sonnet's. forma's message already says what to do ("extend cutter/overlap by +1.000").
- Sonnet console: one empty scene, one non-manifold glass rib. Haiku armchair: a `tube` with too-short segments.

**Step 7: the independent check.**

- Asked for it: Opus high 3 of 3, Haiku 2 of 3, Opus medium 1 of 3 (only on the armchair), Sonnet 0 of 3 in F0.
- Handling the claims: on the console the Opus reviewer listed two differences (knob position, leg position). Opus
  made two zooms (the door with its knob, the leg under the door joint), then moved the knobs to the door centre under
  the arch and the legs from ±620 to ±440 mm, and also rounded the arch's bottom corners on its own
  (`diff konsol/run3/b6.py b14.py`). Verify, then apply.
- Haiku's reviewer on the table broke its one rule ("never question overall proportions or height") and asked to
  shorten the table to 0.8× its width. Haiku went straight to `finish` without a zoom and without applying anything.
  The right outcome, by accident.
- Haiku's reviewer on the console found 0 differences on a sideboard with two legs.
- The production Sonnet reviewer found 0 differences on a table of 2 parts with a 134 mm pedestal.
- Reviewer cost at Opus high is 25–30 % of the run.

**Step 8: swatches.**

- Opus high: one swatch per patterned material, on the close-up photo, in the right frame (`photo 9, 500..1100 ×
  1000..1400`, clean walnut).
- Opus medium: none for the walnut table ("swatches: []"); on the console a patch that includes a dark corner.
- Sonnet: right photo, wrong frame, three times (step 1).
- Haiku: on the table a good patch whose material was named `dark_lacquer_brown (tabletop, high-gloss lacquer over
  wood grain)` while the script's material is `dark_lacquer_brown`: the F0 harness matched names exactly and applied
  nothing. None on the console. Armchair: wrong frame.

**Step 9: units.** Every Opus and Sonnet script starts with `units("mm")`. None of Haiku's three armchair scripts has
the line (`koltuk/haiku/b7.py`, `b8.py`, `b9.py`), and forma's default is metres ("default m" in the reference). The
F0 harness printed the declared size but compared nothing, so nobody told Haiku.

**Step 10: when they stop.**

- Opus high stops when the reviewer agrees (table: one passing build, zero differences, finish) or runs to the cap on
  a hard product (armchair: 10 builds, 6 failed, the review arrived at the cap).
- Sonnet stops after two passing builds at 0.19–0.22 USD of a 0.50 cap, without a check, and says so: "I did not run
  the reviewer check." On the armchair it also declared the hard parts out of scope: "I did not model the vertical back
  stitching, the back bolster cushion or the arm rim roll … to avoid inventing grooves."
- Haiku stops after two builds and one optional check.

### 2.3 Failure modes, by model

| Failure | Opus high | Opus medium | Sonnet | Haiku | In production today |
|---|---|---|---|---|---|
| Zoom or swatch in the overview frame | no | no | yes, every product | yes, every product | not prevented; glare and colour guards catch some swatches silently at FINISH |
| Too few zooms before the first build | no | yes (1–3) | yes (0–4 useful) | no (but unfocused) | not prevented |
| Single-photo measurement | no | yes (admitted) | yes | yes | not prevented |
| Doubts the declared size, stretches | no | no | yes (twice) | reviewer did | reviewer is told; agent is not held to it |
| `mat()` as a statement | yes | yes | yes | no | not prevented (cost one call in run 808bfdf8) |
| Non-manifold booleans on curved shells | yes (armchair) | yes | yes | — | reported back, costs calls |
| No check before finish | no | 2 of 3 | 3 of 3 | 1 of 3 | not prevented |
| Reviewer misses gross differences | no | — | yes (production) | yes | reviewer runs on the builder's model |
| Missing swatch for a patterned material | no | yes (table) | no | yes (console) | not prevented |
| Swatch material name not in the script | no | no | no | yes | refused at `finish` (`agent-checks.ts:267`) |
| Metres instead of millimetres | no | no | no | yes (armchair) | refused with a clear line (`agent-checks.ts:212-217`) |
| Hidden symmetric parts left out (two legs) | no (four) | no (four) | yes | yes | not prevented |
| Parts merged or dropped (2-part table) | no | no | production run | — | reviewer did not notice |
| Cap reached without finish | armchair | armchair | no | no | E3/E4 lines exist; see C10 |

### 2.4 What Opus high does that the others do not, in one list

1. Uses the right coordinate frame from the first call.
2. Covers every visible part with a zoom, and shaped edges in two or three photos, before it builds.
3. Derives a scale from the declared size in each photo and writes dimensions that follow from it.
4. Measures top and bottom widths separately (column, plinth).
5. Describes curves as geometry (arc radius and centres), not as a few freehand points.
6. Always asks for the review, verifies each claim with a zoom, and applies only then.
7. Picks the swatch on the close-up photo, clear of edges and glare.
8. Keeps to the declared size without second-guessing it.

Opus medium does 1, 5 and 8 and skips 2, 3, 6 and often 7. Sonnet does none of 1, 2, 3, 6 or 8 reliably. Haiku zooms
enough but does not turn what it sees into a correct model.

## 3. B. Fable 5.2 and "Astra 6.3"

### 3.1 "Astra 6.3" does not exist

- `GET https://api.anthropic.com/v1/models` with the test-stack key lists 14 models (Fable 5.2, 5.1, 5; Opus 5.5, 5,
  4.8, 4.7, 4.6, 4.5; Sonnet 5.5, 5, 4.6; Haiku 5.5, 4.5). None contains "astra".
- `GET /v1/models/claude-astra-6-3`, `astra-6-3` and `claude-astra-6.3` each return 404 `not_found_error`.
- The codebase has no such id (`AI_CONVERSE_MODELS` is Opus 5.5 and Sonnet 5.5, `apps/api/src/ai/ai.types.ts:238`).
- Anthropic's own model documentation names no Astra line. The only model documented beside Fable 5.2 at the top is
  Mythos 5.2, which is limited to verified organisations and is not listed for this key.
- Nothing was run for it.

### 3.2 Fable 5.2: set-up

- Model `claude-fable-5-2`, effort high, list price 8 / 40 USD per million input / output tokens, 5-minute cache write
  10, cache read 0.20 (Anthropic's model migration notes; the same figures as the pricing page cached 2026-11-03).
  That is twice Opus 5.5 on input, output and cache write.
- Harness: a scratch copy of `f0v3.py` at `…/scratchpad/oc18/f0v3_fable.py`. Prompt, tools and reviewer task are
  byte-identical to the Opus runs. Differences, all in the harness:
  - the price row, absolute paths, and the Blender image tag (`renoda-staging/blender:staging-22f6b4ed1ae5`; the
    original tag is gone; a re-render of the Opus table GLB is pixel-identical);
  - a hard budget gate before every request, reviewer calls included (the original only checked between agent turns);
    it lowers `max_tokens` below 20 000 when less budget than that is left (this happened once: the armchair's fifth
    call had 14 494);
  - one harness note near the budget ("call finish now with your last build"), and in version 2 a reserve of 0.30 USD
    that the reviewer may not spend, with "review unavailable; continue" when it would (production's own text);
  - transcripts, tool inputs and summarised thinking saved; a refusal or a served-by-another-model answer stops the run.
- No fallback model was enabled, so every answer is Fable's.
- The table ran on harness version 1 (no reviewer reserve, a too-high token estimate per zoom image); the console and
  the armchair on version 2.

### 3.3 Fable 5.2: results

| Product | Calls (agent + reviewer) | USD | Agent zooms (before first build / off target) | Builds (failed) | Check | Ended |
|---|---|---|---|---|---|---|
| Table | 7 + 2 | 1.577 | 16 (16 / 0) | 2 (0) | started, cut by the budget gate after 14 reviewer zooms | budget, no finish, no texture |
| Console | 6 + 0 (second attempt) | 1.174 (+0.274 known and 0.35 booked for the stopped first attempt) | 15 (12 / 0) | 1 (0) | none (no budget) | finish after the harness note |
| Armchair | 5 + 0 | 1.897 | 15 (15 / 0), across 10 of the 11 photos | 0 | none | budget: the fifth call spent its whole output allowance (14 494 tokens) on reasoning and never sent the build. No model |

What it did:

- **Batches its zooms.** Four zooms per call on every measuring turn: 16 table zooms in 4 calls, where Opus needed 11
  calls for 14. Fewer calls, each re-reading the context once.
- **Measures the way Opus does, and says how** (quotes in §2.2 step 2): scale per photo, perspective, tilt, three-photo
  reconciliation of the column width, the apron flare.
- **Did not fail a build** on the table or the console, and joined the slab and the four apron boards into one solid,
  which avoids the black overlap strip the Opus table has.
- **Console:** 12 on-target zooms across 7 photos, one 4.4 kB program, built at the first attempt with four legs,
  arched fluted-glass doors with a shelf, grooved outer doors and knobs under the arch. Three more zooms to compare,
  then the budget note arrived. It finished with a list of what it had not verified ("Finished on the first build
  because the budget ran out; no reviewer check was run and two known issues remain unfixed …"). Its swatch is on
  the same photo 10 Sonnet chose, in the right frame (`822..1036 × 902..1063`).
- **Table:** two passing builds, then the check. The reviewer spent its first 6 zooms in the wrong frame. My first
  budget estimator assumed 3 000 tokens per zoom image (observed: about 1 100) and stopped the run at 1.58 USD with
  0.37 USD unspent, before the agent could finish. So the table has Fable's geometry and flat colours, no swatch. This
  stop is a harness artefact, not model behaviour.

Quality against Opus high, from the renders (`oc18-study/*.jpg`; the owner's eye decides):

- Table: same class as Opus high. Flare present, no black strip, clean scallops; column modelled straight where Opus
  tapers it. No wood texture because the run was cut.
- Console: same class as Opus high from one build and no review.
- Armchair: no model. Fable spent four calls and 1.23 USD working out the chair's layout from showroom video frames
  taken from above (which way the chair faces, whether the arm really slopes or the camera makes it look so), then
  planned a shell of superellipse sections with evenly spaced channels, and ran out of budget while still planning.
  Opus high built an owner-passed armchair for 1.50 USD from three zooms.

Cost: about 1.4× Opus high for the same stage of work, not 2×, because Fable used fewer calls and about 30 % fewer
output tokens on the table (18.7 k against 27.2 k for the agent's part). A full Fable loop with one review needs an
estimated 2.0–2.4 USD on the table, about 1.9 on the console and more than 3 on the armchair (not measured).

Caveat on the prompt: Anthropic's guidance for Fable is that prompts written for earlier models are often too
prescriptive. The F0 prompt was kept unchanged for comparability, so this is a lower bound for Fable.

## 4. C. Mandatory process steps

Each step: why (evidence), how to enforce (P = prompt rule, G = hard gate in a tool, A = automatic check in code),
and where. Line numbers are at HEAD `0b0bbb27f`. "Cost" is the estimated change per product.

### C1. One coordinate frame (G + A). The first thing to fix.

- **Why:** §2.2 step 1. Sonnet 5 of 10 zooms and 3 of 3 swatches in F0, 3 of 7 zooms and both swatches in production;
  Haiku 10 of 30 zooms; reviewers of every model.
- **How:**
  1. Draw the original-pixel axes on every overview image (tick labels every 200 px on the top and left margins), so
     the image the model looks at carries the coordinates it must send. `overviewPhoto`, `agent-tools.ts:27`.
  2. In `parseZoomInput` (`agent-tools.ts:40`) and in `finishInputFailures` (`agent-checks.ts:265-272`): when every
     coordinate of a region lies inside the overview's size although the photo is larger, answer with the crop plus one
     line: "This region is the top-left part of the photo. Coordinates are original pixels (photo is W×H); the
     overview you saw is w×h." A hint for a zoom, a refusal (once) for a swatch.
  3. Change the sentence at `agent-prompts.ts:132` to state the factor per photo ("multiply what you read in the
     overview by 2.0").
  4. Same in the reviewer's first message (`startCheck`, `agent-loop.ts:1076`).
- **Cost:** saves 2–5 wasted zooms per run and the wrong swatch. Negative.

### C2. Zoom coverage before the first build (G)

- **Why:** §2.1. Opus high 14 / 4 / 3 on-target zooms before building, Fable 16 / 12; Sonnet 4 / 1 / 0, Opus medium
  3 / 1 / 2. Haiku shows the gate is necessary, not sufficient.
- **How:** add an optional `part` string to the zoom tool ("what you are measuring"; `ZOOM_TOOL`,
  `agent-prompts.ts:23-32`), keep a `zoomLog` in `DetailedWork` (`agent-loop.ts:176`), written in `zoom()`
  (`agent-loop.ts:868`). In `agentTools`, branch `major?.name === 'build'` (`agent-loop.ts:808-814`), refuse the
  **first** build until the log holds at least N zooms in at least 3 different photos, where N is 6 for SIMPLE, 10 for
  MODERATE and 8 for COMPLEX (new field on `AgentTier`, `agent-tier.ts:21-31`). The refusal names what is missing.
- At `finish` (`agent-loop.ts:819-835`): every evidence photo of a part must be a photo that was zoomed with that
  part's label (today `evidence` is the agent's own claim, `agent-checks.ts:252-264`).
- **Cost:** Sonnet about 6 more zooms: +0.03–0.05 USD. Haiku under 0.005. Opus none.

### C3. A measurement table before the first build (G + A)

- **Why:** §2.2 steps 2–4. The strong models hold a scale per photo and per-part top and bottom widths; Sonnet has
  neither and is the outlier on every dimension.
- **How:** a fifth tool `measure` with a closed shape:
  `scales: [{photo, known: "W"|"D"|"H", px, mm_per_px}]`,
  `parts: [{part, top_width_mm, bottom_width_mm, height_mm, z0_mm, photos: [..]}]`,
  `profiles: [{edge, photos: [..], points: [[along_mm, depth_mm], …]}]`.
  Code checks: a scale for every photo used; every part has both widths and at least two photos (or `single: true`,
  which the reviewer is told); stacked heights add to H within 2 %; no width above W or D; a profile has at least 8
  points over at least 80 % of its edge. The first build is refused without an accepted table; a later table may
  replace it.
- After each build (`builtResult`, `agent-loop.ts:1026`): compare each part's box from the report with its row and
  list rows that differ by more than 10 %. The table goes to the reviewer and into the build report.
- **Where:** `agentTools()` list (`agent-prompts.ts:38-89`), a new parser beside `parseFinishInput`
  (`agent-checks.ts:145`), the dispatch in `agentTools` (`agent-loop.ts:799`), `AGENT_TOOL_NAMES`
  (`agent-prompts.ts:20`). Prompt step 1 already asks to "write down the measurements" (`agent-prompts.ts:113`); this
  makes it checkable.
- **Cost:** 1.5–3 k output tokens once: Sonnet +0.02–0.03, Opus +0.03–0.06, Haiku under 0.002 USD.

### C4. The declared size is ground truth (P + A)

- **Why:** Sonnet "stretched" twice; Haiku's reviewer asked to shorten the table.
- **How:** prompt line after `agent-prompts.ts:124`: "If your measurements do not add up to the declared size, your
  reading of the perspective is wrong: measure again in a straight-on photo. Never scale one axis to fit." The C3 sum
  check enforces it. In `endCheck` (`agent-loop.ts:1187`) drop reviewer differences whose `part` is the overall size or
  height before the agent sees them and before `reviewDifferences` counts them (`agent-tier.ts:235`).
- **Cost:** none.

### C5. Unit gate (exists; one addition)

- **Why:** Haiku's 800 m armchair.
- **Exists:** the prompt line (`agent-prompts.ts:124`), the scale detection with a clear message after every build
  and at finish (`agent-checks.ts:212-217`, `agent-loop.ts:1042`).
- **Add:** for `language: "forma"` refuse a script without `units("mm")` in `agentTools` before the worker round trip
  (`agent-loop.ts:808`). For Python the worker's result already carries the message.
- **Cost:** saves one build round trip when it happens.

### C6. Two forma rules that save a paid call (P)

- **Why:** `mat(): expected mesh` in 9 of 13 older runs; non-manifold cuts on the armchair in 8 builds.
- **How:** two lines in the modelling rules (`agent-prompts.ts:127`): "mat() is only a pipe stage:
  `top = box(...) | mat("walnut", ...)`. Never write it on a line of its own." and "A cutter passes through the body
  by at least 1 mm on every side; never leave coplanar faces." Raise the prompt version.
- **Cost:** saves one call in most runs: about −0.02 USD on Sonnet, −0.05 to −0.12 on Opus.

### C7. A check before finish, by a reviewer that is held to coverage (G)

- **Why:** §2.2 step 7. Sonnet skipped the check 3 of 3 times. `REVIEW_DIFFERENCES` can only fire when a check ran
  (`agent-tier.ts:273`). Same-model reviewers on Sonnet and Haiku passed models with missing parts.
- **How:**
  1. `finish` is refused until `checksUsed >= 1` for the round, and the last check must be on the last passing build
     or the one before it (`agent-loop.ts:819`, beside the existing failures list).
  2. The reviewer gets the model's part list with boxes and the C3 table, and must answer per part
     (`{part, verdict, photos, evidence}`) plus "missing" and "invented" lists. An answer that skips a part, or a
     reviewer that zoomed fewer than one region per part, is asked once more (`check`, `agent-loop.ts:1103`;
     `reviewerTaskText`, `agent-prompts.ts:231`).
  3. Let the reviewer's model differ from the builder's: add `reviewerModel` and `reviewerEffort` to `AgentTier`
     (`agent-tier.ts:21-47`) and use them in `converse(run, 'capture-review', …)` (`agent-loop.ts:1162`). Proposed:
     Sonnet builder with an Opus medium reviewer. This changes the owner's tier table of 2026-12-13 ("agent and
     reviewer run on the tier's model", OC-17 spec §17 item 55) and needs the owner's go.
- **Cost:** Sonnet reviewer about 0.09 USD (production measured 0.089). Opus medium reviewer about 0.10–0.20
  (measured 0.095 for two calls on the armchair). Opus high reviewer 0.22–0.38.

### C8. Verify a reviewer claim before applying it (G)

- **Why:** Opus does it (console). F0 v2's blind checker "misled the profile". The prompt asks for it
  (`agent-prompts.ts:116-118`) and nothing checks it.
- **How:** after a check with k > 0 differences, refuse the next build unless at least one zoom was made since the
  check (`zoomLog` against `checksUsed`, `agent-loop.ts:808`), and take an optional `responses` list on that build
  (`[{difference, action: "apply"|"reject", photo}]`), counted and stored in the build log.
- **Cost:** 1–3 zooms: under 0.02 USD on Sonnet.

### C9. Swatch gate at the `finish` call, with feedback (G)

- **Why:** the guards exist (`SWATCH_GLARE`, `SWATCH_COLOUR`, `swatch-tile.ts:25-41`) but run at FINISH, after the
  agent has stopped: a refused swatch silently keeps the flat colour (run 808bfdf8: the walnut top). Opus medium and
  Haiku gave no swatch at all for wood.
- **How:** run the same two guards in `agentTools` when `finish` arrives (`agent-loop.ts:819-835`, in the builder's
  thread as `finishGlb` does at `agent-loop.ts:1429`), and return the refusals as finish failures with the measured
  values, at most twice; then accept the flat colour. This extends the owner-approved rule "a refused swatch keeps
  the flat colour" (OC-17 spec §17 item 64): the flat colour stays the fallback, but the agent gets to choose again
  first. It needs the owner's go. Also refuse, once, a finish with no swatch when a material's
  name or the vendor hint says wood, veneer, fabric, leather or stone, unless the agent passes `plain: true` for it.
- **Cost:** one extra call when a swatch is refused: about 0.02 USD on Sonnet.

### C10. Stop rules and a finish reserve (A)

- **Why:** Opus high and medium hit the cap on the armchair without a finish. In this study the reviewer loop ate the
  budget the Fable table needed to finish. In production, `check()` only stops the reviewer when the budget is
  already used (`noted.stop` → `unavailable()`, `agent-loop.ts:1156`); the next agent call then ends in
  `finishOrFail` with `swatches: []` (`agent-loop.ts:1210`): a version without textures and without evidence.
- **How:** before each reviewer call require `budget − spent ≥ reserve` (about two agent calls at the tier's price),
  else end the review with `TEXT.reviewUnavailable`. The "budget nearly used" line (`agent-loop.ts:918`) is only
  added at the end of a turn, so it cannot stop a review of up to 8 calls that starts just under the threshold.
  After two builds in a row that fail with the same forma error class on a COMPLEX round (which cannot escalate,
  `agent-tier.ts:59`), add one line that says to build the failing part as separate overlapping solids.
- **Minimum builds before finish:** evaluated and not recommended. Opus high finished the table correctly on one
  passing build. The check gate (C7) is the meaningful floor.
- **Cost:** none.

### C11. Hidden symmetric parts and stability (P + A)

- **Why:** Sonnet and Haiku gave the sideboard two legs, because the rule "only model what at least two photos show"
  reads as "leave out the back legs". Opus and Fable inferred four.
- **How:** prompt: "A hidden counterpart of a visible symmetric part (back legs) is modelled by symmetry; say so in
  the summary." Automatic: the centre of the model's box must lie inside the convex hull of the parts that touch the
  floor (a new `stabilityCheck` beside `geometryCheck`, `agent-checks.ts:200`; FAST has the same idea in
  `packages/photo-model/src/checks/support.ts`).
- **Cost:** none.

### C12. Batch the zooms (P)

- **Why:** Fable measured the table in 4 calls of 4 zooms; Opus used 11 calls for 14.
- **How:** prompt: "Ask for all the zooms you need for one part in one turn (up to 12)."
- **Cost:** fewer calls; about −10 % on Opus.

### Cost impact per tier (estimates from the measured unit costs)

| Tier | Today (measured) | With C1–C12 | Notes |
|---|---|---|---|
| Haiku builder | 0.014–0.07 | 0.05–0.10 | Process gates cost almost nothing here. Modelling skill stays the limit. Priced already (`ai-pricing.ts:15`); to run in production it needs `AI_CONVERSE_MODELS` (`ai.types.ts:238`) and an entry in `AI_MODEL_APPROVED_FEATURES` (`ai-pricing.ts:53`). |
| Sonnet high (SIMPLE, MODERATE) | 0.19–0.35 | 0.35–0.45 with a Sonnet reviewer; 0.45–0.60 with an Opus medium reviewer | +zooms 0.04, +table 0.03, +check 0.09–0.20, +verification 0.02, −`mat` 0.02 |
| Opus high (COMPLEX, escalation) | 0.82–1.50 | about the same | already does most of it; C6 and C12 save what C3 adds |
| Fable 5.2 high | 1.2–1.9 at a 2 USD cap, unfinished | 2.0–2.4 for a table or a console; over 3 for an armchair | not a tier today |

## 5. D. FAST engine: what it needs for "a thousand different products"

### 5.1 Where FAST stands

- One call writes a parts list (the blueprint), a program builds it, code checks run, one Blender job renders
  (`photo-model.runner.ts:219-251`). About 30 s; one build call cost 0.226 USD at Opus on the coffee table.
- Vocabulary (`packages/scene-engine/src/blueprint/contracts.ts`): boxes with one bevel radius (`:125`), cylinders
  that may taper, round or square (`:144`), rings (torus arcs, `:167`), flat round panels with solid, cord or woven
  fills (`:246`), grids of door and drawer fronts with frames, recesses and three handle kinds (`:270-335`),
  16 material presets (`:50`), mirror and repeat, one rectified front photo.
- On the coffee table it returned one 110 mm top box with the apron inside it, and said so in `uncertain`: "The
  scalloped lower edge and the slight outward flare of the apron are modelled as a straight-edged slab"
  (`OC-16-profiled-edges-spec.md`, source). It cannot say "scallop", "flare", "arch" or "gloss wood".
- It never looks at its own result: the system prompt describes a review of six renders "the job does not run"
  (`prompts.ts:10`, `:73-96`), and the fix call for failing checks is an open seam (`photo-model.runner.ts:250`).
- It sees each photo once at 1280 or 1024 px (`image-budget.ts:44`). On the table photo the product covers about a
  third of the frame, so the apron edge is about 45 px tall when the model reads it.

### 5.2 Vocabulary gaps, in order of catalogue coverage

| # | Addition | Covers | Reuse | Files | Days |
|---|---|---|---|---|---|
| V1 | `extrusions`: a closed 2D outline (points, optional holes) extruded along x, y or z | scalloped aprons, arched door openings and panels, shaped headboards and side panels, bracket feet, curved-front tops | OC-16 §3 is a ready draft for the edge case; `earcut` is already a dependency of scene-engine (`package.json:37`) | `contracts.ts`, `draft.ts:103-115,360-370`, `expand.ts`, `primitives.ts` (new mesh), `build.ts:61-71,228-255`, `checks/solids.ts`, `prompts.ts` | 4–5 |
| V2 | `lathes`: a (radius, height) profile turned round an axis | turned legs, pedestals, lamp bases, bun feet, knobs, vases, round table bases | a stack of `frustumMesh` (`primitives.ts:136`) | same set | 2 |
| V3 | Tapered boxes: a box with its own top rectangle | flared plinths and pedestals, splayed aprons, trapezoid seats and backs | `squareBarMesh` (`primitives.ts:262`) generalised to a rectangle | same set | 2 |
| V4 | `tubes`: a round or rectangular section along a polyline with rounded bends | sled and cantilever bases, hairpin legs, bow handles, lamp arcs, bent arms | the FRAME layer already builds traced bars (`frame-photos.ts`, `frame.ts`) | `contracts.ts`, `expand.ts`, `primitives.ts` | 3 |
| V5 | Upholstery set: `cushions` (rounded box with crown, optional piping), `shells` (an arc in plan with height, flare and thickness), `rolls` (capsule), `channels` and `tufting` as surface detail on any of them | armchairs, sofas, tub chairs, curved headboards, poufs, bow fronts | the `dome` of a panel fill (`contracts.ts:235`) | new meshes in `primitives.ts`; detail as a normal map first | 6–8 |
| V6 | Fronts: arched openings and panels (through V1), reeded glass as a material, rectangular cane and slat panels, bow, cup and ring handles | sideboards, wardrobes, kitchen fronts | `fronts` grid (`expand.ts:170`) | `contracts.ts:270-335`, `expand.ts` | 3–4 |
| V7 | Edge profiles on tops: square, round, bullnose, chamfer, per rim | tables, worktops, shelves | `roundedBoxMesh` (`primitives.ts:57`) | `primitives.ts`, `contracts.ts:125` | 2 |
| V8 | Materials: gloss wood with clearcoat, velvet, rattan, reeded glass, marble | every category | DETAILED's clearcoat and seamless tile (`agent-finish.ts:145`, `swatch-tile.ts`), OC-16 §5 | `materials.ts`, `packages/photo-model/src/swatch.ts`, `looks.ts` | 2–3 |
| V9 | Leg families as named templates that expand to V2–V4 parts: straight, tapered, splayed, turned, hairpin, sled, trestle, pedestal with plinth, bun, plinth base, castor | tables, seating, case goods | — | `expand.ts`, `prompts.ts` | 2 |

Every addition must go through all consumers of the vocabulary; OC-16 §4 lists them. Additions stay optional fields
with defaults, as all earlier ones were (`BLUEPRINT_SCHEMA_VERSION` stays 1, OC-16 §1).

Fillets and curved panels beyond these (cabriole legs, carved ornament, free-form shells) stay with DETAILED.

### 5.3 A measurement pre-pass without a loop ("FAST+")

1. **Locate** (one cheap structured call, Haiku or Sonnet): the product's box in every photo, the visible parts with a
   box each, and which edges are shaped. This extends the existing classifier call (`agent-tier.ts:88-123`).
2. **Crop in code:** send the draft call the photos cropped to the product's box at full resolution instead of whole
   frames, plus 2–6 detail crops with the pixel grid for shaped edges, legs and handles. Reuse `zoomImage`
   (`agent-tools.ts:111`) and the budget rules of `pickCallImages` (`image-budget.ts:87`). At the same token cost the
   model reads the apron at about 2–3× the pixels.
3. **Rulers in code:** for the straightest photo, compute mm per px from the located box and the declared width and
   print it with the crop. This gives FAST the scale that Sonnet never derived by itself.
4. Draft call as today, with the crops. Still one modelling call; about 35–45 s; +0.01–0.03 USD.

Files: `photo-model.runner.ts` (PREPARE, `:498`), `image-budget.ts`, `prompts.ts` (task text), `round-images.ts`.
About 4 days.

### 5.4 Category templates

- Today one worked example, a three-door wardrobe (`prompts.ts:64-66`, `example.ts`), and five shape classes
  (`contracts.ts:88`).
- Add about 12 categories: wardrobe, sideboard or TV unit, nightstand or dresser, bookcase, dining table, coffee or
  side table, desk, chair, armchair, sofa, bed with headboard, pouf, lamp, mirror. Per category: a worked example
  blueprint, a required-parts list (a table has a top, a support and what meets the floor; an armchair has a seat,
  a back, two arms and a base), and sanity ranges (seat height, top thickness) for the checks
  (`packages/photo-model/src/checks/table.ts`, `chair.test.ts`).
- The system prompt stays one cached text; the category's example and list go into the task after the photos.
- Files: `example.ts`, `prompts.ts`, `checks/`. About 1 day per category after the first three.

### 5.5 A second pass against the renders

- The review text exists and is paid for in every prompt. Run it once when the classifier says the product is not a
  plain box or a check flagged: after RENDER, one call with product crops beside the six renders, a part-by-part
  answer as in C7, then at most one revise and rebuild.
- Cost and time: +0.05–0.10 USD on Sonnet or +0.15–0.25 on Opus, +60–90 s (a second Blender render). To keep the
  30 s promise, deliver the first model at once and the improved one as the next version.
- Files: `photo-model.runner.ts` (a REVIEW step after `afterRender`, `:464`), `run-state.ts:76`, `prompts.ts`
  (review task), version rows. About 5 days.

### 5.6 Routing between FAST and DETAILED

Today the engine is the vendor's choice, with DETAILED as the default for allowed vendors (OC-17 spec §17 item 11);
the classifier only sets the DETAILED tier. The proposal is to let the classifier also propose the engine: use its
features (`AGENT_CLASSIFIER_FEATURES`, `agent-tier.ts:88-90`) and add `category`. Changing the default is the
owner's decision.

| Classifier result | Today, when DETAILED runs | After V1–V4 and FAST+ | After V5 |
|---|---|---|---|
| Straight case goods, no shaped part | DETAILED SIMPLE | FAST | FAST |
| Arched or framed fronts, glass | DETAILED SIMPLE | FAST+ | FAST+ |
| Profiled apron, turned or tapered legs, pedestal | DETAILED MODERATE | FAST+ with review; DETAILED when the review still lists differences | same |
| Metal frame, sled or hairpin base | DETAILED MODERATE | FAST+ | FAST+ |
| Upholstery with curves, carving | DETAILED COMPLEX | DETAILED COMPLEX | FAST+ for standard sofas and armchairs; DETAILED for sculptural pieces |

A vendor's explicit engine choice still wins (OC-17 B3).

### 5.7 Benchmark and pass criteria

- **Set:** start with 60 products, 5 for each of 12 categories, each with 8–12 photos, declared W × D × H, category and
  feature tags, and 5–10 key dimensions measured by tape or taken from the maker's sheet (top thickness, apron depth,
  leg width at top and bottom, seat and arm height). Grow to 200. The three F0 products are items 1–3; they need real
  sizes (F0 defect 5).
- **Sources:** (1) renoda-veri showroom videos, read-only under the owner's permission of 2026-12-13, frames extracted
  as F0 did (`…/f0/veri/M31-side_table-*.jpg`, M32 armchair, M35 and M60 sideboards), with sizes from the makers'
  catalogues; (2) vendor photo sets on the test stack, which carry the vendor's declared size; (3) optionally a public
  set with CAD ground truth such as Amazon Berkeley Objects, for automatic geometric scoring. Its licence is
  non-commercial and must be checked and recorded before any use.
- **Pass, per product:**
  1. builds and passes the code checks (watertight, size within 2 % or 10 mm);
  2. at least 80 % of the key dimensions within max(10 mm, 10 %);
  3. every required part of the category present, none invented (human, yes or no);
  4. silhouette overlap of at least 0.85 between the model's render and the product's mask in the straightest photo
     (camera from the declared box: `frame-camera.ts`, `packages/photo-model/src/rectify.ts`);
  5. swatch within the colour and glare guards, pattern scale within a factor of 1.5;
  6. the defining feature present (human; F0's rule 3);
  7. cost and time inside the tier's budget.
- **Suite pass:** at least 80 % of products, no category under 60 %. Report per engine, tier and model.
- **Harness:** the live spike already has one (`apps/api/test/live/capture/experiment.ts`, `rescore.ts`, `spend.ts`).
  Add the DETAILED loop behind the same runner and store transcripts. One full pass costs about 14 USD for FAST at
  Opus (half through the Batch API, since FAST is one call), 20–30 for DETAILED Sonnet, 60–90 for DETAILED Opus.
- About 6 days for the harness and scoring; data collection is the owner's and the vendors' time.

### 5.8 What to reuse from DETAILED

- `zoomImage` and its grid for the detail crops (`agent-tools.ts:111`).
- The swatch tile, the glare and colour guards and the clearcoat (`swatch-tile.ts`, `agent-finish.ts`).
- The geometry facts and size check of a GLB (`glbFacts`, `geometryCheck`, `agent-checks.ts:70,200`).
- The classifier (`agent-tier.ts:114-168`) as the router.
- The part-by-part reviewer of C7 as FAST's second pass.

### 5.9 Order and total

V1, V3, V8 (the coffee table and the sideboard become expressible) → FAST+ pre-pass → benchmark → second pass → V2,
V4, V6, V7, V9 → category templates → V5. About 45–55 working days in all, in parts of 2–5 days, each behind the
benchmark.

## 6. E. Recommendation

### 6.1 Tiering now

This table changes the owner's tier table of 2026-12-13 in one place (the reviewer's model) and proposes engine
routing by category; both need the owner's go.

| Category | Engine and model | Expected cost | Why |
|---|---|---|---|
| Straight case goods | FAST (Opus, one call) | about 0.23 USD | what FAST was built for (OC-10a); not re-tested in this study |
| Case goods with arches, glass, frames (SIMPLE) | DETAILED, Sonnet high with C1–C9, reviewer Opus medium | 0.45–0.60 | Sonnet's shapes are good once it zooms in the right frame and is checked |
| Tables with profiles, pedestals, turned legs (MODERATE) | DETAILED, Sonnet high with C1–C9, reviewer Opus medium, one escalation to Opus high | 0.45–0.60, or 1.0–1.6 when escalated | the reviewer on a stronger model makes the escalation rule work |
| Upholstered and curved (COMPLEX) | DETAILED, Opus high, budget 3 USD as today | 1.5–2.5 | the armchair needed more than 1.5 at Opus high |
| Haiku as builder | not recommended | — | cheap, but its models are wrong in ways the gates do not fix; keep it as classifier |
| Opus medium as builder | not recommended | — | it skips measurement and review; Sonnet with gates is cheaper and Opus high is better |
| Fable 5.2 | not a tier now | 2.0–2.4, more on upholstery | see 6.2 |

### 6.2 Fable 5.2

- It is at least as careful as Opus high and caught the flare Opus missed. On the armchair it produced nothing inside
  2 USD, where Opus high produced a model the owner passed for 1.50 (also without a finish). This is a budget result,
  not a verdict on what Fable can model: its fifth call was limited to 14 494 output tokens by the budget gate.
- At twice the token price a complete loop costs more than the 2 USD this study allowed. It is not in
  `AI_CONVERSE_MODELS` or `AI_PRICES`, and it needs 30-day data retention on the organisation.
- Use to consider: a second escalation step for COMPLEX products that Opus high could not finish, or as reviewer only.
  Decide after a run with a 3 USD cap and a prompt trimmed for it (the owner's go is needed: about 9 USD for three
  products).

### 6.3 What to try next, in order

1. C1 and C6 (frame and forma rules): a day of work, removes the most visible Sonnet defects and saves money. Re-run
   Sonnet on the three products (about 1 USD) to confirm.
2. C7 and C9 (mandatory check with a part-by-part reviewer on Opus medium; swatch feedback at finish).
3. C2, C3, C8 (coverage gate, measurement table, verify-before-apply), then the same three-product run for Sonnet and
   one for Haiku to settle whether Haiku has any role.
4. The benchmark set (§5.7), so the next comparison is 60 products with measured dimensions, not three by eye.
5. FAST V1, V3, V8 and the pre-pass.

## 7. Paid usage in this study

All calls with the test-stack key, direct Messages API, model `claude-fable-5-2`, effort high. No Opus, Sonnet or
Haiku call was made. Listing models and the three 404 probes are free.

| Item | Calls | Input | Cache write | Cache read | Output | USD |
|---|---|---|---|---|---|---|
| Smoke call | 1 | 18 | 0 | 0 | 18 | 0.0009 |
| Table | 9 | 9 394 | 63 445 | 187 604 | 20 756 | 1.5774 |
| Console, first attempt (stopped by me to fix the budget estimator) | 2 | 88 | 19 682 | 13 002 | 1 842 | 0.2738 |
| Console, one call in flight when stopped: usage unknown, booked at | 1 | — | — | — | — | 0.35 |
| Console, second attempt | 6 | 98 | 38 455 | 151 076 | 18 950 | 1.1735 |
| Armchair (no build) | 5 | 80 | 48 002 | 112 427 | 34 857 | 1.8974 |
| **Total** | | | | | | **5.273** |

Per product against the 2.0 USD cap: table 1.58, console 1.80 (0.27 + 0.35 + 1.17), armchair 1.90.
Total against the 6.0 USD cap: 5.273, of which 4.923 is metered and 0.35 is the booked estimate. The 0.35 USD is an upper estimate for a request that was running when I
killed the first console attempt; the Anthropic console shows the true figure.

## 8. Files

- Report: `docs/tasks/capture/OC-18-model-study.md`. Sheets: `docs/tasks/capture/oc18-study/`.
- Each sheet holds one tight product crop and renders. The console and armchair crops are renoda-veri frames (no
  people). F0 kept such frames out of git, so the owner decides whether these two crops may stay in a commit; the
  console sheet's first version is already in `0ae9d62ca`.
- Scratch (session scratchpad, not in git): `…/scratchpad/oc18/` holds `f0v3_fable.py` (harness), `patch.py`,
  `run_fable.sh`, `run_fable2.sh`, `ledger.txt`, `m-fable-*.log`, `<product>/fable/` (transcripts, tool log, scripts,
  renders), `prod808/` (production transcripts, read-only copy), `sheets/` (zoom and swatch montages; these contain
  showroom photos and stay out of git).
