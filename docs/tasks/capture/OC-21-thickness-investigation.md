# OC-21: why flat parts come out too thick (investigation)

2026-12-14. Read-only investigation. No code was changed, nothing was committed, and no paid calls were made.

Rules that apply: the AGENTS.md workflow (verify, spec, architect review, implement, review, local commit), evidence-based
reporting, no push or deploy, and the server and data rules. This document is a finding, not a spec.

## 0. What was examined and where each product came from

| Product (owner's words) | What it actually is | Pipeline that produced the models | Runs |
| --- | --- | --- | --- |
| Coffee table ("tabla") | `oc-test sehpa`, 640 × 640 × 630 mm | App photo-model engines on the test stack | FAST `db2d24fd` (pm-4, Opus 5.5); DETAILED `808bfdf8` (sc-1, Sonnet 5.5, v1 and revision v2); DETAILED `8e4d3c0b` (sc-2, Sonnet 5.5); the F0/OC-18 harness runs (Opus high/medium, Sonnet, Haiku, Fable) |
| Red chair, chrome legs | test8, the cantilever visitor armchair, 615 × 750 × 900 mm | **OC-14 WP0 spike** (Blender `build.py` agent, Opus 5.5), `~/work/oc14-wp0/runs/run-test8-s1`, `run-test8-s2` | s1, s2 |
| Champagne-gold dinner chair | test6, the pearl/champagne leather dining chair, 500 × 600 × 1010 mm | **OC-14 WP0 spike**, `run-test6-s1`, `run-test6-s2` | s1, s2 |

- **No chair ever ran through FAST or DETAILED.** The test DB has one chair product, `oc-test-sandalye-deri`
  (01a26a8b). It has no `photo_model_runs`, no `assets_3d`, no `model_requests` and no refine runs: its Gate A
  skeleton failed (`too_few_aligned`, gate-a-notes.md).
- **The three products therefore cover three pipelines.** The chairs are WP0 Blender scripts built over a fused
  phone point cloud. The table uses the FAST blueprint and the DETAILED Forma loop.
- **The owner raised thickness before.** His 2026-12-07 feedback recorded thickness for test7 ("seat base too thick")
  and for test8 ("backrest and seat cushions too thick"): OC-14-wp0-pilot.md, "Owner, more on test8". He did not
  raise it for test6 then.

**Method.**
- Modelled thicknesses are read from the stored draft, scripts and `build.py`.
- Real thicknesses are measured by me in pixels in the photos, with the scale named on each row. Every scale comes
  from a declared size or from the metric point cloud: the test8 arm height, and the test6 backrest width (the
  cloud's x extent at z 0.95–1.0 is 0.445–0.455 m). The model's own guess of 25 mm for the chrome tube is never used
  as a scale. Vertical scales in pitched photos vary with height; where that matters the range is given.

## 1. Coffee table

**Real size.**
- **The table edge.** The front face of the top, board plus scalloped apron at the corner, measures:
  - **78 mm** in photo 3 (near-level view; set `f8e2fafc`).
    - **Edge heights, read by eye on 2× zooms.** The corner is 103 px at the left (533 → 636) and 108 px at the right
      (552 → 660).
    - **Width.** The bottom width of the front face is 867 px (x 318 → 1185) for 640 mm, 1.355 px/mm on average. The
      right corner is nearer: the scale grows by about 5 % across the face, the same as the ratio of the two corner
      heights.
    - **The mask scan gives more.** An automatic colour-mask scan gave 859 px for the width and 116–118 px at the
      right corner, because the mask takes in the gloss strip of the top surface.
    - **Range.** By either reading the corner is 74–87 mm.
  - **72 mm** in photo 2 (camera above). The edge is 92 px, the width 865 px, divided by cos of a pitch of about 18°.
  - **Estimate: 76 ± 8 mm.**
- **Conflict with the brief.** The brief says about 100 mm. The unstretched harness runs measured 72–75 mm on their
  own: run3 72, opusmed 73, haiku 75, fable 72. Both references are used below.
- **The board.** Its thickness cannot be seen from outside. The front face is one continuous face with no seam
  (photos 2, 3 and 9). The 22–25 mm board figure comes from the owner's brief.

| Run (engine / prompt / model) | Board mm | Corner edge mm (board + apron) | Underside | Corner ratio vs 76 / vs 100 | Board ratio vs 23.5 |
| --- | --- | --- | --- | --- | --- |
| FAST db2d24fd (pm-4, Opus 5.5) | none (one solid box, y 520–630) | 110 | solid | 1.45 / 1.10 | solid 110 = 4.7 |
| DETAILED 808bfdf8 v1 (sc-1, Sonnet 5.5) | 35 (630 − 595; pocket `box(560,560,80)` at z 555) | 105 (z 525–630) | pocket, apron wall 40 → 29 | 1.38 / 1.05 | 1.5 |
| DETAILED 808bfdf8 v2 (revision "tabla biraz daha ince") | 35 (pocket unchanged) | 80 (z 550–630) | pocket | 1.05 / 0.80 | 1.5 |
| DETAILED 8e4d3c0b (sc-2, Sonnet 5.5) | none: solid | 114.4 (z 515.6–630); 72 at the highest point of the scallop | **solid right through** | 1.51 / 1.14 | solid 114 = 4.9 |
| F0 run3 (Opus high, contaminated) | 30 | 72 | open, apron 20 mm | 0.95 / 0.72 | 1.28 |
| F0 opusmed | 25 | 73 | open, apron 20 mm | 0.96 / 0.73 | 1.06 |
| F0 sonnet | 34 | 86 (69 × `sz` 1.25) | open, apron 34 mm | 1.13 / 0.86 | 1.45 |
| F0 haiku | none: solid | 75 (z 555–630, scallop cut) | solid | 0.99 / 0.75 | solid |

Sources:
- the FAST draft: `photo_model_versions.draft`, box `top`;
- the DETAILED scripts: `photo_model_versions.script`;
- the F0 scripts: `scratchpad/f0/sehpa/{run3/b16.py, opusmed/b6.py, sonnet/b9.py, haiku/b18.py}`.

The owner's "the top is too thick" is two separate defects:
- **The top is solid.** FAST and 8e4d are solid 110–114 mm blocks, so every low or side view shows a 4–5× too-thick
  slab.
- **The vertical stretch.** 808 v1 and 8e4d are stretched by 1.38–1.5 against the measured edge.

## 2. Red chair (test8, WP0)

| Part | Run | Modelled mm | Measured mm | Ratio |
| --- | --- | --- | --- | --- |
| Seat cushion (+ underside panel) | s1 | 121 + 14 = 133 (z 0.335–0.468; `build.py:219`, `SEAT_Z0, SEAT_Z1`) | 55–80 at the sides and rear (an edge of 41–54 mm in the photo; 50–70 mm in the cloud), plus a 10–20 mm crown | 1.5–2.4 |
| Seat cushion | s2 | 112 (z 0.348–0.460; `build.py:165`) | 55–80 | 1.4–2.0 |
| Backrest | s1 | `BACK_T` 75 → 87 along y (`BACK_T` goes through `Y()`, `SY` = 1.163) | inconclusive, see below | — |
| Backrest | s2 | `BACK_T` 68 → 82 along y (`rbox` applies `Y()`, `DS` = 1.2, to every vertex) | inconclusive | — |

**Seat measurement, still5 (a pure side view).**
- **Scale.** The camera looks down, so the vertical scale changes with height.
  - **Arm to floor.** The arm-tube centre (z 0.618 from the metric cloud, band 0.60–0.65) lies 1371 px above the near
    front foot (y 3088): 2.26 px/mm.
  - **Arm to top.** From the arm to the top of the backrest (z 0.90, y 872) is 845 px for 282 mm: 3.0 px/mm.
  - **At the seat**, between the two: about 2.3–2.6 px/mm.
- **The side band.** The darker vertical side face runs 2105 → 2229 px, 124 px, so **48–54 mm**, or 41 mm at the
  upper-bound scale. Its bottom is about 0.35–0.38 m above the floor.
- **The cloud's side edges.** At x ±0.24–0.28 the cloud holds the seat side at z ≈ 0.37–0.455, with a mass at
  0.40–0.45. Here the cloud is the primary measure: an edge 50–70 mm high, plus a crown of about 10–20 mm at the
  centre.
- **The cloud's front edge.** At y < −0.27 it reaches down to z 0.33. That band also holds the chrome cross tube under
  the seat front (z 0.31–0.35 in the model) and the rounded bullnose.

**Mechanism.**
- **The bottom.** `SEAT_Z0 = 0.335` is commented "(cloud slices)" and matches this lowest front point. It is also the
  height of the guessed test point in turn 195.
- **The top.** `SEAT_Z1 = 0.468` is the cloud's maximum.
- **The result.** The deepest point at the front became a uniform slab across the whole seat. The seat is therefore
  too thick at its sides and rear (about 120 against 55–80 mm) and nearer right at the front.

**Backrest.**
- **The side silhouette is about 390 px, or about 175 mm, at z 0.6–0.8.** It includes the backrest's curve in plan and
  a foreshortened strip of the rear face, so it is not the thickness.
- **The cloud shows one layer only**, 40–50 mm wide in y. The rear face is not resolved.
- **Verdict.** I cannot confirm the owner's backrest claim with a number. What is certain is that the stretch alone
  adds 16–20 % to whatever thickness was chosen.

## 3. Champagne chair (test6, WP0)

| Part | Run | Modelled mm | Measured mm | Ratio |
| --- | --- | --- | --- | --- |
| Seat (cushion + rail) at the front | s1 | 119 (rail 0.368–0.402, cushion 0.399–0.487; `build.py:121,126`) | about 130–140: the cloud's front band is z 0.335–0.475; in still1 cushion : rail is about 160 : 50 px, so the cushion is about 100 mm and the rail 30–35 mm | 0.85–0.9 |
| Seat | s2 | 118 (rail 0.384–0.401, cushion 0.40–0.502) | about 130–140 | 0.85–0.9 |
| Backrest at its top roll | s1 | 78 (`ht` 0.032 + 0.007 × t², × 2; `build.py:168`) | ≈ 68 (see below) | 1.1 |
| Backrest at its top roll | s2 | **105** (`back_thick` 0.06 + 0.045; `build.py:156-160`) | ≈ 68 | **1.4–1.5** |

**Top-roll measurement, still5 (looking down from behind).**
- **Scale: 4.4 px/mm.** The back's top is about 2010 px wide for about 450 mm (the cloud's x extent at z 0.95–1.0 is 0.445–0.455 m).
- **The roll.** The top surface plus the roll into the rear face is about 300 px, so **68 mm**. The camera pitches
  about 60–70°, so the true depth is 68–80 mm.

**Verdict.**
- **The seat is not confirmed too thick.** The real seat has a rolled, plump front, and both models are slightly
  thinner than the cloud and the photo. The front band of the cloud may include the tops of the front legs and the
  rail's lower edge, so the measured value is ±20 mm.
- **Only s2's backrest top roll is clearly too thick.**
- **Neither test6 run stretched an axis**: no `SY` or `DS` in either `build.py`.
- **I recommend asking the owner which part of test6 he means.** It may be the same perception as the table: flat
  shading without seams reads as a slab.

## 4. Root causes (with evidence)

### R1. One overall scale applied to the whole model, thicknesses included

The model stretches an axis until the bounding box hits the declared size, and the thickness of every flat part is
multiplied with it. This is the main mechanism on the table, and on test8.

- **8e4d (sc-2).**
  - **Script.** Every vertical number is multiplied by `k=1.43`: `prof.append((x, 630 - t(s)*k))`, and the edge depth
    is `pts=[(0,80),…]`.
  - **Summary.** "I stretched the vertical dimensions by about 1.43 to fit the declared 630 mm height … the photos
    suggest the real table is only about 440 mm tall."
  - **Result.** The 80 mm the model measured became 114 mm.
  - **Source.** Transcript `review/photo-model/8e4d…/a/b8e6df75…/t-13…json`, turn 7 code and turn 13 finish.
- **808 (sc-1).** The finish summary says: "Vertical dimensions are stretched to fit the stated height, because the
  photos suggest the table is lower than 630 mm." The prod808 transcript, `t-17` turn 17, has it.
- **F0 Sonnet.** `sz=1.25` multiplies the apron profile: `scratchpad/f0/sehpa/sonnet/b9.py:3-5`.
- **test8 s1.**
  - **Scaling.** `SY = DECL_D / (Y_REAR - Y_FRONT)` = 1.163, and every y goes through `Y()`, `BACK_T` included
    (`build.py:14,21-25,228,264`).
  - **Instruction.** The WP0 instruction requires it: "the overall size follows the declared size"
    (`tools/agent-instructions.md:103-105`).
  - **Already noticed.** The pilot doc saw it ("General v0 finding").
- **test8 s2.** `DS = 1.2` is applied by `rbox` to every vertex after rotation (`build.py:9,49-50,66-76`), so
  `BACK_T` 68 becomes about 82.
- **Not every model stretched.** Opus high and medium and Haiku did not stretch the table in F0 (corner 72–75). Haiku
  derived z through a camera model (`Zof`, `haiku/b18.py:4-9`). Every Sonnet run did stretch (808, 8e4d, F0
  Sonnet).

### R2. Why the height looked short: one mm/px scale for the whole photo

- **The scale.** The near front edge is 867 px for 640 mm in photo 3, which is 1.355 px/mm.
- **The height, measured.** In the same photo the top edge is at y ≈ 540 and the front bottom edge of the pedestal's
  foot at y ≈ 1125, so the span is **585 px**. The crop is
  `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/table-03-foot.jpg`.
- **The error.** Read with the front-edge scale, 585 px is **432 mm**: the "about 440 mm" the model reported.
- **The prediction.** Take a pinhole camera with f ≈ 1430–1490 px (an iPhone main camera on a 1536 px wide photo;
  Haiku's own fit used 1428).
  - **Distances.** The front edge is about 1.06 m from the camera. The foot's front face lies about 230 mm further
    back.
  - **Projection.** A real 630 mm table then projects to about 590–680 px for a camera height of 0.7–1.1 m. The
    measured 585 px is consistent with H = 630.
  - **Status.** R2 is supported. It is not proven, because f and the camera height are estimates.
- **Conclusion.** The declared 630 mm is right. The perspective reading is wrong. A uniform stretch then puts the
  error into the near, thin parts.
- **WP0 test8, the same shape.** The cloud and the tracked cameras gave a depth of 0.59–0.645 m against the tape's
  0.75 m, and the agent stretched to fit.

### R3. The thickness of a flat part is never measured as a part of its own

- **FAST, the vocabulary and wording lead to a solid top.**
  - **The prompt.** It says "which few large volumes make it up. Place those so that together they fill the measured
    box" (`prompts.ts:69`), "the underside is flat" (`prompts.ts:48`), and "check that your numbers add up to W, D and
    H".
  - **No apron part.** Board plus apron becomes one solid box down to the apron's lowest edge (box `top` y 520–630).
  - **No measurement.** The draft asks the vendor for the very height it guessed ("Tabla kenarının (dalgalı etek
    dahil) köşedeki yüksekliği kaç mm?").
- **DETAILED sc-2: solid when the underside is unseen.** "The top is solid right through, because I could not see its
  underside" (8e4d finish). So every view below the top's level shows a 114 mm block.
- **DETAILED sc-1: the board is invented.**
  - **Where it comes from.** The pocket depth 80 mm (`box(560,560,80)` at z 555) is a free choice. It leaves a 35 mm
    board that no photo shows.
  - **The revision.** On the owner's "tabla da biraz daha ince olmalı" (photo_model_corrections ea23be62), v2 only
    raised the skirt's bottom (525 → 550) and left the pocket as it was, so the board stayed 35 mm. In the
    agent's words: the top = visible edge.
- **WP0 test8 seat: the extremes of the cloud stand in for thickness.**
  - **The top** is the cloud's maximum (0.468, at the top of a noise band about ±20 mm).
  - **The underside** is a guessed point, "-0.2 0.2 0.33 (seat underside)", projected into still3/still4 (transcript
    turn 195).
  - **The underside also matches** the lowest cloud point at the seat front (z 0.33), which includes the cross tube
    and the bullnose.
  - **The cloud has no underside points** in the seat's centre column. The front's depth was extruded as a uniform
    slab; the thickness at the sides and rear was never measured.

### R4. Nothing checks thickness

- **The reviewer is told not to question height.** The DETAILED reviewer text says "is CORRECT: never question
  overall proportions or height" (`agent-prompts.ts:342-344`). The 808 review returned `{"differences":[]}`
  for a 105 mm, 35 mm-board top.
- **The filter itself spares thickness findings.** `dropOverallSizeDifferences` (`agent-gates.ts:320-360`) drops
  only parts named like "table height" or "overall size". A finding on `top` with "too thick" would survive. The
  blocker is the reviewer prompt, not the filter.
- **The FAST reviewer exempts the underside** "closed flat on purpose" (`prompts.ts:82`). It has no line about
  thickness.
- **Code checks look at overall size only.** These are `geometryCheck` (`agent-checks.ts:206`), the build result's
  "Model size minus declared size", and the WP0 `validate`. Nothing looks at a part's thickness, or at whether it
  is solid or hollow.

### Same mechanism across engines and models?

- **R1 + R2 (stretch from a perspective-wrong scale)** account for:
  - DETAILED sc-1 and sc-2, both Sonnet;
  - F0 Sonnet;
  - WP0 test8, Opus, forced by its instruction.
- **R3 (solid, or thickness as a free choice)** accounts for:
  - FAST (Opus);
  - DETAILED sc-2 (solid) and sc-1 (35 mm board);
  - F0 Haiku (solid);
  - WP0 test8 seat (cloud extremes).
- **R4 is common to all engines.**
- **Model effect.** Opus did not stretch without an instruction to, and Sonnet stretched in all three table runs. This comes from one product (the table), so it is a tendency, not a rule.

## 5. What sc-3 (OC-20, committed 939654e63) already covers and what it does not

None of the runs above used sc-3. There is no sc-3 run on the test stack yet.

**Covered.**
- The line "The declared size is correct … Never scale one axis to fit" (`agent-prompts.ts:224-225`), and the same
  sentence in the gate's refusal (`agent-gates.ts:279-280`).
- A measure table before the first build (`agent-prompts.ts:53-90`).
- A per-part review with the parts' boxes and the table (`agent-prompts.ts:354-362`).

**Not covered.**
- **One scale per photo with no depth plane.** `scales[]` checks only that `mm_per_px` = declared dimension / px
  (`agent-gates.ts:253-259`). The R2 error, the front-edge scale used on the pedestal, passes this check.
- **No thickness field.** A part row is top width, bottom width, height and z0. A top that is "height 114, z0 516"
  passes whether it is solid or a 25 mm board over an apron. Board and apron are indistinguishable, and there is no
  edge-on photo requirement.
- **Tolerance too coarse for thin parts.** `measureDeltas` allows max(10 mm, 10 %) on the part's bbox z-range
  (`agent-gates.ts:306-307`), so a 25 mm board built at 35 mm passes. Solid against hollow is invisible to a bbox.
- **The "parts reach 0..H" gate** (`agent-gates.ts:275-280`). Hypothesis, untested: with the per-photo scale still
  wrong, the model may now put the missing height into one part, for example a taller top or skirt, instead of
  stretching all of them.
- **The reviewer line** "never question overall proportions or height" (`agent-prompts.ts:343`) is unchanged.

## 6. Proposed fixes

### DETAILED (`agent-prompts.ts`, `agent-gates.ts`, `agent-checks.ts`, `agent-loop.ts`)

1. **Prompt: a thickness rule** in the modelling rules, after `agent-prompts.ts:225`:
   - **Measure each thickness on its own.** The thickness of every flat part (top board, apron or skirt, shelf, door,
     seat and back cushion, panel) is measured on its own. Use an edge-on photo, with the camera at that part's
     height, and a scale taken in the same plane: the length of that same edge in that photo.
   - **Never derive it** from the top surface seen obliquely, from H minus other parts, or from a stretch.
   - **A top over an apron** is a board plus a thin apron ring with an open underside, unless a photo of the underside
     shows it solid.
   - **When the board itself cannot be seen**, say so and ask; do not invent it.
2. **Prompt: a perspective rule** in step 1, `agent-prompts.ts:194-196`. A scale holds only for lengths at the same
   distance from the camera as its reference: the front edge's mm/px is not valid for the pedestal behind it.
   Measure the height in a level view against a vertical reference, or with two scales, near and far.
3. **Measure tool: new fields.**
   - **A `thickness` list.** Each entry is `{part, kind: board|apron|cushion|panel|shell, thickness_mm, photo,
     edge_px, ref: {edge, mm, px}}`. The ref must be an edge of the same part in the same photo.
   - **A scale `plane` field** (`front|middle|back`) on `scales[]`.
   - **The gate (`agent-gates.ts:210-290`).** It requires a thickness entry for every part whose smallest measured
     extent is under a quarter of its largest. It also checks `thickness_mm ≈ edge_px × ref.mm / ref.px`, within
     5 %.
4. **A code check after each build, new in `agent-checks.ts` and called where `measureDeltas` is called.**
   - **Measure the real material.** Cast rays down through each part at its centre and at its edge midpoints, and
     measure the material thickness rather than the bbox.
   - **Warn on an implausible part.** Report a part whose solid thickness exceeds a range for its kind, unless the
     table has a reason for it. Starting ranges:
     - tabletop board 15–45 mm;
     - glass 6–12 mm;
     - carcass panel or door 15–25 mm;
     - seat cushion 40–120 mm;
     - back cushion 30–100 mm.
   - **Ratio test.** Also flag thickness ÷ smaller plan side > 0.10 on a top.
   - **Tighter tolerance for thin parts.** Use max(3 mm, 10 %) in `measureDeltas` for parts under 60 mm.
5. **The reviewer** (`agent-prompts.ts:342-344`, `354-362`):
   - Replace "never question overall proportions or height" with "never question the overall W, D, H".
   - Add: "for every top, board, seat and backrest, zoom an edge-on view and judge its thickness; thickness is a part
     proportion".
   - Give the reviewer each part's measured thickness from fix 4, as well as its bbox.
6. **A stretch detector**, a cheap guard in `agent-loop.ts` beside the units gate.
   - **Refuse** a python build source that multiplies the profile or vertical coordinates by a constant k with
     |k − 1| > 0.05, or name it in the build's notes.
   - **Patterns to catch.** These match the 808, 8e4d and F0-Sonnet shapes: `*k`, `*sz`, `SY`, `DS` applied to all
     coordinates.
7. **Revision.** When the vendor's text names the top's thickness, the revision task should name both the board and
   the apron, and the drift check should compare the new board thickness from fix 4.

### FAST (`prompts.ts`, the blueprint builder's issues)

1. **Wording in `prompts.ts:31` and `:44`.** A table or desk top is a board at its real thickness, usually 18–40 mm.
   When the photos show an apron or skirt under its edge, it is four thin boxes, about 20 mm, under the board's edge,
   not one solid box down to the apron's bottom. Seat and back cushions take the thickness seen at their edge.
2. **`prompts.ts:69`.** The vertical stack reaches H through the long parts (legs, column, carcass sides). It must not
   be made up by thickening the slab.
3. **The review section (`prompts.ts:76-82`).**
   - Add "the thickness of the top, seat and back as the edge-on photo shows them".
   - Keep the underside exemption for its shape only.
4. **A code check in the FAST builder's issue list**, next to the existing `build_report.issues`. A `role: top` box
   thicker than 50 mm, or with thickness over a tenth of its smaller plan side, raises an issue unless the vendor
   answered the dimension question.

### WP0 Blender spike (if it continues)

- Change `agent-instructions.md:103-105` so that a disagreement with the declared size is absorbed by the spanning
  parts (legs, runners), never by thicknesses. The pilot doc's v1 candidate says the same.
- Measure upholstery thickness from edge views, not from cloud extremes.

## 7. Evidence files

All are temporary and in the scratchpad, so they may be cleared:

- Table:
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/table-03-edge-L.jpg`
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/table-03-edge-R.jpg`
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/table-02-crop.jpg`
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/table-sheet.jpg`
- 8e4d transcript, flattened:
  `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/8e4d-transcript.txt`.
  Raw objects are in `thick/r8e4d/`.
- 808 transcript, flattened:
  `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/808-t.txt`
- Red chair:
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/t8-still5-side.jpg`
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/t8-still3-seat.jpg`
  - the compare render `~/work/oc14-wp0/runs/run-test8-s1/trusted/compare/still3_side.png`
- Champagne chair:
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/t6-still1-full.jpg`
  - `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/thick/t6-still5-backtop.jpg`
