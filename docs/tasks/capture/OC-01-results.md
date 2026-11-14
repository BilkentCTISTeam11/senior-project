# OC-01 — Results of the first run (six ABO products, 2026-11-13)

Status: first run done; the owner's own shots are still to come. Spec: [OC-01-photo-model-spike.md](OC-01-photo-model-spike.md).
Code state: commit `e4eb1c3e`. Run id `pilot-1`. Data and every answer: `capture-spike-data/_spike/pilot-1/` (outside git).
Side-by-side images: https://claude.ai/artifact/W4ybC76TYueFBsnkVR7bqz (private to the owner).

## What was run

Six furniture products from the Amazon Berkeley Objects data set (Amazon.com, CC BY 4.0), each with **two catalogue
photos** and its dimensions: dining table, metal bed frame, ladder bookshelf, nightstand, leather sofa, wardrobe.
Three builder models × six products, up to three rounds each, effort `high`. One blind referee (Claude Opus 5.5,
effort `medium`) scored the first and the best round of every builder, a plain box of the declared size, and the
data set's own model rendered in the same studio.

## Referee scores (0–100, best round)

| Product | Plain box | Haiku 5.5 | Sonnet 5.5 | Opus 5.5 | Data set's model |
| --- | --- | --- | --- | --- | --- |
| Dining table | 5 | 82 | 80 | 84 | 88 |
| Metal bed frame | 5 | 78 | 86 | 82 | 72 |
| Ladder bookshelf | 15 | 55 | 66 | 86 | 80 |
| Nightstand | 30 | 82 | 76 | 86 | 86 |
| Leather sofa | 8 | 77 | 78 | 80 | 86 |
| Wardrobe | 25 | 80 | 62 | 78 | 91 |
| **Mean** | 15 | 76 | 75 | 83 | 84 |
| **Lowest** | 5 | 55 | 62 | 78 | 72 |

Every cell is one sample. Scores of the same quality differ by several points (see the wardrobe below), so a
difference of five points between two cells means nothing; the means and the lowest values are the usable signal.

## What the images show (looked at, not inferred from scores)

- **Every one of the 18 models is the right product with the right parts.** Table: thin top on four splayed tapered
  legs. Bed: frame, slatted headboard, slats, legs. Nightstand: open niche, two drawers, knobs, footed base.
  Wardrobe: two tall doors, a short door over three drawers, bar handles. Sofa: arms, back and seat cushions, bolsters,
  tapered legs. All 29 rounds built and passed `validateGlb` at the declared size; no refusal, no cut-off answer.
- **What is missing everywhere is surface.** The table's herringbone top, the wardrobe's dark oak grain and the sofa's
  leather are flat colours. Only 1 of 18 final blueprints offered a front photo: catalogue photos are three-quarter
  views, and the prompt asks for a straight-on one. This is the largest visible gap to the data set's models.
- **Soft shapes come out as blocks**, as expected: the sofa is recognisable but square-edged, without the soft
  cushions and tufting. Two models laid the bolsters along the back instead of against the arms.
- **Bed:** the photos show a bare slatted frame; the data set's model carries a mattress. The builders followed the
  photos, so the referee scored two of them above the "real" model. Here the reference is not ground truth.
- **Bookshelf:** the first of its two photos is a blank white image and the second a close-up of one corner. The
  spread between models (55 to 86) is mostly a spread in guessing.
- **Wardrobe:** the three models look alike; their scores run from 62 to 80. That is the noise of one sample.

## Does the review loop help?

In 8 of 18 cells the builder ran more than one round. The referee's score from the first to the builder's chosen
best round moved by +20, +8, +4, +2, 0, 0, −2 and −3 (mean +4). Twice the builder preferred a round the referee liked
less. Opus and Sonnet accepted their first build in 5 and 4 of 6 products. The loop is worth keeping for weak first
drafts, but the builder's own score should not choose the final round.

## Objective measures against the data set's model

Silhouette overlap and front depth error are in `summary.json`. They hold for box-like products (nightstand: depth
error 1.0–2.9 cm against 7.3 cm for a plain box; sofa: 7.6–8.2 cm against 28.4 cm) and mislead on two:

- thin structures (table, bookshelf): a few centimetres of leg offset costs most of the overlap; the model that
  looks most faithful scored lowest on the table;
- the bed, where the reference has a mattress the photos do not.

For a wardrobe a plain box already overlaps the reference by 0.98. These numbers stay in the report as a check, not
as a ranking.

## Cost and time (measured)

| Per product × model | Haiku 5.5 | Sonnet 5.5 | Opus 5.5 |
| --- | --- | --- | --- |
| Builder calls (blueprint + reviews) | 3.2 | 2.3 | 2.3 |
| Builder cost | 0.016 USD | 0.092 USD | 0.187 USD |
| Time waiting for the model | 138 s | 46 s | 59 s |
| Thinking, share of output tokens | 87 % | 63 % | 64 % |

- Build + six renders: 15 s per round on this Mac. A product is ready in about 1–3 minutes.
- Referee: 0.04–0.09 USD per cell, anchors 0.07 USD per product. In production this is the judge's cost.
- 56 % of all prompt tokens were read from the cache: later calls on the same model do read the cached photos.
- With two photos per product. Ten photos add about 17 000 prompt tokens to the first call of a cell.
- At these rates 200 USD a month covers about 800 products on Opus as builder with an Opus judge (≈ 0.19 USD + 0.05
  USD each), more on Sonnet or Haiku.

Ledger total after the run: **5.14 USD**, of which 3.30 USD are billed calls and 1.84 USD are seven calls cut off
while the Mac slept, booked at their worst case because it is not known whether they were billed. About 0.03 USD of
that total is other live suites of the repository, run by mistake with the first command (see the spec).

## Findings that change the plan

1. **The blueprint cannot be a structured output** ("compiled grammar too large"). Plain JSON against the schema in
   the prompt worked in all 47 builder answers (18 blueprints, 29 reviews); `blueprintFromDraft` rejected none and
   adjusted nothing. The only build issue in 29 rounds was `NOT_ON_FLOOR`, twice, corrected in the next round. OC-04 must not assume
   `output_config.format` for this feature.
2. **Surface is the next thing to build, not geometry.** Options, in order of cost: a tileable material swatch from a
   close-up photo; the rectified front photo (already built, needs a straight-on photo, so it needs the shot list);
   a top-face photo for tables.
3. **The judge must be a separate call from the builder**, and its score needs more than one sample before it gates
   anything: identical-looking models differed by 18 points.
4. **A bad input is the main risk for a weak model.** With a blank photo Haiku scored 55 and Opus 86. The pre-check
   (OC-08) should catch unusable photos before a build is paid for.
5. Runs must hold a sleep assertion (`caffeinate -i`) and the Mac should be on mains power.

## For gate G1 (owner)

- **Model.** Opus 5.5 is the only builder that stayed at or above 78 on every product, and it is the fastest to a
  result because it usually accepts its first build. At 0.19 USD per product the budget is not the constraint.
  Haiku is twelve times cheaper and good on four of six products, but it fell hardest on the poor input and took the
  longest. Recommendation: Opus as builder for the next run; keep Haiku only for the cheap pre-check.
- **Categories.** Box-like furniture, tables, beds and shelving are ready to be tried on real shots. Sofas work as
  recognisable blocks; whether that is good enough is the owner's call after seeing them.
- **Not answered yet:** photos taken in a showroom or at home (clutter, track lights, 8–12 angles), reflective
  products (none of the six is mirror, chrome or glass), and how much the surface options close the gap.

## Surface v1, first check (run `surface-1`, Opus only, three products)

| Product | Plain (first run) | With surfaces | What the model did |
| --- | --- | --- | --- |
| Wardrobe | 78 | 86 | a swatch of the door, 300 mm wide: a vertical grain is now visible |
| Leather sofa | 80 | 80 | a swatch of the seat, 180–250 mm: a faint leather texture |
| Dining table | 84 | 74 | no swatch: the top is not flat in either photo; the ten points are sample noise |

Looked at, the wardrobe is visibly closer to the product; the sofa's texture is subtle. The mechanism works on
catalogue photos taken from a distance; a close-up of the material should give a clearer pattern. Cost 0.15–0.47 USD
per product, ledger 5.91 USD.

An independent code review of this increment (2026-11-13) found no blocker. Fixed after it: a run now records its
surface setting in `run.json` and is continued only with the same one (a resumed cell rebuilt under another setting
would have kept reviews of builds that no longer exist); a light material colour no longer clips the pattern at white;
an absurd photo index no longer fails the whole blueprint; a front photo that no part asks for is reported as
`unused`; the patch is read as raw pixels instead of through a second JPEG; a part that shows the front photo never
takes a tile; the CLI's two surface flags both default to `on`. Left as it is: the tile's mean is matched in sRGB
values, not linear light, so a very high-contrast pattern reads slightly lighter from afar than the plain colour.
The wardrobe rebuilt from its stored draft looks as before.

## G1 decision (owner, 2026-11-13)

Opus 5.5 is the builder from here on. The owner's own shots (showroom and home) are the next run. Which categories
the photo route opens for is decided after that run.

## The owner's first product: a mirrored six-door wardrobe (runs `owner-1a`, `owner-1b`, 2026-11-13)

Eight phone photos from a showroom (sent through a messenger, 960 x 1280 after preparation), declared size
2064 x 574 x 2160 mm, Opus as builder, two samples. The same product failed completely on the scan route (see
`OC-07-eval.md`, "Mirrored wardrobe").

| Sample | Rounds | Reviewer | Referee (plain box 25) | Cost USD | Time |
| --- | --- | --- | --- | --- | --- |
| owner-1a | 1 | 86, accept | 84 | 0.35 (photos cached for the first time) | 57 s |
| owner-1b | 1 | 86, accept | 78 | 0.15 | 60 s |

Both samples: six equal doors, the four mirror doors in the middle as `mirror` with a bronze tint, the two outer doors
and the body in white gloss lacquer, a 40 to 50 mm plinth, total depth exact, a bar handle on each mirror door on the
edge where the real ones are. Nothing was taken from the photos as a texture, which is right for mirror and gloss.

Looked at, and judged by the owner: **not good enough.** The layout is right but the model is a white box with four
brown slabs. Beside the manufacturer's catalogue pictures of this wardrobe the missing things are the slim metal frame
around each glass door, the routed band with a recessed grip on the outer doors, and the long flat edge handles (the
model has short round bars). The reviewer named two of the three and accepted anyway, because the prompt told it not
to count small details. The mirror also looks dark brown in the grey render studio; that is the studio, not the
material. Follow-up: `OC-01b-front-detail.md`.

### After front detail (runs `owner-3a`, `owner-3b`, same photos, same day)

| Sample | Rounds | Reviewer | Referee | Cost USD | Time |
| --- | --- | --- | --- | --- | --- |
| owner-3a | 2 | 86, accept | 80 | 0.57 (system prompt cached anew) | 153 s |
| owner-3b | 1 | 87, accept | 87 | 0.22 | 97 s |

Without being told about this product, both samples now write three groups of fronts: the mirror doors in a 10 to 15 mm
brushed-metal frame with edge handles (180 to 200 mm long, centre at 1070 to 1100 mm), and each white door with a
routed band, a recessed square grip and a vertical routed line near its outer edge, which the hand-written reference
had missed. Looked at, the model reads as this wardrobe; the owner judged a hand-written blueprint with the same
parts "much better" than the first run, and the model's own is on a par with it.

What still differs: the routed lines are faint in white under soft light (2 to 3 mm deep, the photos show them as
crisp lines); one sample chose matte lacquer and one gloss for the same doors; the reviewer raised only minor points
and the second round of sample a changed little. The referee scores (80, 87 against 84, 78 before) do not show the
gain a person sees: the referee, too, weighs layout over detail.

A first attempt (`owner-2a`, 0.39 USD) ran against a stale build of the engine package and is void: the worker and the
API read `@keyif/scene-engine` from `dist`, so the package must be rebuilt after a change to the blueprint code.
Ledger after these runs: 7.73 USD of 30.

The owner's direction after seeing it: build in layers with a check after each (structure, then the detail of each
part, then materials, then a comparison against the photos), and choose materials and textures as deliberately as in
the catalogue-photo runs. That is the next step of the spike before it becomes OC-08 and OC-10.

### The instrument (OC-01c step A, run `rescore-a1`, 2026-11-13)

The four stored wardrobe drafts were built again with today's builder and scored by the new referee, three calls
each, on six composed looks (photo crop beside the render close-up of the same part) and one sheet of renders.

| Draft | Detail | Layout | Materials | Score | Old referee |
| --- | --- | --- | --- | --- | --- |
| owner-1a (plain fronts) | 38 (38-42) | 84 (80-85) | 80 (80-82) | 72 (70-72) | 84 |
| owner-1b (plain fronts) | 42 (42-45) | 85 (80-86) | 82 (80-84) | 71 (70-72) | 78 |
| owner-3a (front detail) | 78 (76-80) | 88 (86-88) | 80 (80-82) | 84 (82-84) | 80 |
| owner-3b (front detail) | 78 (74-80) | 89 (87-89) | 83 (82-84) | 85 (82-85) | 87 |

Median, and the range of the three calls. The `detail` sub-score separates the two pairs by about 36 points with a
range of at most 6 inside a model, which is the check step A asked for; the old referee had the plain `owner-1a`
above the detailed `owner-3a`. `materials` does not move, as it should not: the materials are the same. Cost 0.56
USD for twelve calls (ledger 8.29 of 30).

Found while the looks were written: the declared width does not fit the photos. The wardrobe is about 1.2 times as
wide as it is high in the frontal photo and in the catalogue cut-out, and 2064 x 2160 mm is 0.96. With a height of
2160 the width would be about 2600 mm. The size came from the retailer's page; the owner is asked for the real
width. Until then every model of this product is too narrow, alike in all runs, and `layout` carries that. A
pre-check that compares the declared proportions with a frontal photo belongs in OC-08.

### The experiment (OC-01c step B, run `experiment-b1`, 2026-11-14)

The two detailed wardrobe drafts (`owner-3a`, `owner-3b`, round 0) through four arms, each scored three times by the
referee v2 on six looks and a sheet of renders. Median and range.

| Draft | Arm | What happened | Score | Layout | Detail | Materials | Diff (structure/detail/materials/other) | Call USD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3a | stored | built again, no call | 84 (82-84) | 88 | 80 (78-80) | 80 (75-80) | - | - |
| 3a | review | Opus, given the looks: accept, no revision | = stored | | | | - | 0.21 |
| 3a | detail | Opus, detail-only task | 83 (82-85) | 88 (86-88) | 76 (76-80) | 80 | 0/17/0/0 | 0.10 |
| 3a | cheap | Sonnet, a fresh blueprint | 84 (82-85) | 88 | 78 (72-80) | 80 (80-82) | 8/0/6/2 | 0.09 |
| 3b | stored | built again, no call | 84 (83-84) | 88 (86-88) | 78 (78-80) | 82 (80-84) | - | - |
| 3b | review | Opus, given the looks: accept, no revision | = stored | | | | - | 0.21 |
| 3b | detail | Opus, detail-only task | 83 (80-84) | 88 (86-89) | 78 (72-80) | 76 (76-80) | 0/13/0/0 | 0.10 |
| 3b | cheap | Sonnet, a fresh blueprint | 80 (78-80) | 86 (86-88) | 68 (63-70) | 78 (74-78) | 5/4/7/2 | 0.09 |

The instrument held: the `stored` arm of 3b gives detail 78 (78-80) as in the rescore (78, 74-80).

What it says:

- **Looking closely did not change the review.** Given the photo close-ups beside the render close-ups, the
  unrestricted review accepted both drafts with three minor points each (grip proportions, frame a little heavy,
  plinth 15 mm high, lacquer a little glossier than modelled). It wrote no revision, so it also changed nothing outside
  its layer.
- **The detail-only step kept to its layer exactly** (no structure or material field changed in either draft) and made
  sensible small corrections (a smaller grip, a thinner frame, handle length), but the referee cannot tell them apart:
  detail 76 and 78 against 80 and 78, inside the range of three calls. Looked at, the grip is a little closer to the
  photo; the remaining difference (a rounded square grip between two inset panels) is below what the vocabulary can
  say or the photos show sharply.
- **So the limit is the evidence and the vocabulary, not the flow** (the third outcome of OC-01c section B). The layer
  merge is not built. Looks and close-up renders stay as instruments; the next test of rule 10 is real close-up photos
  sent as files.
- **A cheaper model:** Sonnet's own first blueprint matched Opus on one draft (detail 78 against 80) and fell behind on
  the other (68), at 0.09 USD against 0.22 to 0.57 for Opus's first blueprints. Two samples of one product are not
  enough to route by complexity; the owner's new shots are the test set for that.
- **A builder fault found:** the detail arm of 3b set an 8 mm frame, and the edge handles, now rooted inside the front
  (OC-01b review fix), then share a side plane with the frame bar: four `COPLANAR_OVERLAP` issues. To fix in the
  builder (keep the profile clear of the frame bar's inner face).

Cost of the run 1.70 USD; ledger 9.99 of 30.

## Next

1. The owner's showroom and home shots, same procedure, Opus as builder, two samples per product for the noise.
2. Surface: swatch material and the front photo on those shots.
3. Then OC-03 (editor environment map) and the OC-02 spec, as planned.

## Corta chair, hybrid route: accepted by the owner at v9 (2026-11-14)

The owner rated the raw phone scan 2 of 5. The hybrid route (scan as a measurement, model built from his photos, a
frame layer from scan landmarks, code checks) reached a model he accepted after nine versions.

- v1–v3: bowl, cords, cushion, textures (builder gained rings, cords, sag, hub, dome, restsOn).
- v4–v9: the frame layer. Each round was one owner sentence, often with a crop: three legs; every bar end connected;
  three bars on the hub ring; legs join the side arms; Y junction at the back; L bend at the top; equal arm pieces;
  straight front legs. Each became a check or a constraint in code (`checkConnections`, stated counts, `equalLegs`,
  `straight`, the arm fitted to the leg's line), not only a prompt line.
- Two faults were our code's, not the model's: a mirrored texture tile drew an X on plain linen (now always wrapped),
  and a rigid cushion floated over a lopsided bowl (now laid onto the cords). Rule 19 came from these.
- The referee did not follow the owner: v5/v6 scored 80, the accepted line v7 scored 72 (rule 21).
- Cost: the six frame rounds (v4–v9) came to 4.67 USD including referee calls, 0.28–1.32 USD each; the ledger stands at 21.03 of 30. The cost of v1–v3 was not separated out.
- What the product needs from this (OC-10a): the same loop for a vendor — compare, mark, one sentence, one round.
