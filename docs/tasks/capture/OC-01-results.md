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

## Next

1. The owner's showroom and home shots, same procedure, Opus as builder, two samples per product for the noise.
2. Surface: swatch material and the front photo on those shots.
3. Then OC-03 (editor environment map) and the OC-02 spec, as planned.
