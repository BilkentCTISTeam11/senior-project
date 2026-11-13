# OC-08 — Results of the judge instrument (08b-0, run `judge-1`, 2026-11-14)

The judge of `OC-08-capture-ai.md` (rev 2) run on four local cases, three calls per case and render size, Opus 5.5 at
effort medium, the closed answer shape and the lenient parser. Cases are in the owner's data folder
(`capture-spike-data/_judge/`); how each was made is in its `case.json`. The frames went through production's
`processFrame`; the renders are production's six review views, at 256 px (what production makes today) and 512 px.

## Scores (median, and the range of three calls)

| Case | What it is | Size | Score | Layout | Detail | Materials |
| --- | --- | --- | --- | --- | --- | --- |
| nightstand-fullorbit-clean | full orbit, cropped to the object | 256 | 71 (70-73) | 76 (74-80) | 66 (62-68) | 76 (74-76) |
| | | 512 | 72 (70-72) | 76 (76-78) | 64 | 76 (75-76) |
| wardrobe-halforbit-repaired | half orbit, back closed by repair v2 | 256 | 66 (64-74) | 64 (60-78) | 72 (72-76) | 58 (58-70) |
| | | 512 | 70 (64-72) | 76 (66-80) | 78 (76-82) | 68 (60-70) |
| sofa-halforbit-repaired | half orbit, repaired, holes at the back corners | 256 | 60 | 66 (64-68) | 62 (56-64) | 50 (50-52) |
| | | 512 | 55 (50-55) | 58 (52-60) | 48 (45-48) | 58 (55-62) |
| wardrobe-fullorbit-ghosted | full orbit that reconstructed doubled | 256 | 25 (22-28) | 25 (20-25) | 38 (35-40) | 28 (25-35) |
| | | 512 | 18 (18-22) | 18 (15-20) | 35 (30-38) | 30 (28-30) |

## What it says

- **The order is right.** The ghosted wardrobe is far below everything (18 to 25), the repaired sofa with holes in the
  middle, the repaired wardrobe and the nightstand above. None of the cases is a perfect scan, and the judge said why
  for each: the nightstand's wavy edges and floor fragments at its base, the wardrobe's top closed in the wall's colour
  (the known OC-07 limit), the sofa's leather turned grey with baked highlights.
- **The advice is stable.** Most codes were named by all three calls. Every case got `RESHOOT_CLEAR_SURROUNDINGS`,
  which is right: all four have floor or wall fused in. No case got `USE_PHOTO_ROUTE`, which is also right: none is
  reflective. The half-orbit wardrobe got `RESHOOT_SIDE_PASS` for the top.
- **The notes are accurate and specific,** in plain Turkish, without people or premises. Read against the renders,
  every claim in them could be checked.
- **The scores are noisy.** One call can be 7 points off its median, layout up to 10 (the repaired wardrobe at 256:
  layout 60 to 78). A production judgement is one call. So a score is good for ordering and for an admin's first look,
  not for an automatic threshold.
- **512 px is a little better than 256.** At 512 the bad cases score lower and the good ones a little higher (the
  sofa's holes were named by all three calls instead of two), and the notes are more specific. The cost difference is
  small: about 2,300 more input tokens a call, roughly 0.01 USD.
- **Cost and size.** 24 calls cost 1.23 USD (ledger 11.22 of 30). The first calls of each case wrote the cache of the
  frames and the system prompt; a production judgement is one uncached call, about 0.10 to 0.15 USD. The longest
  answer was 1,505 output tokens, far below the cap of 6,000.

## What it changes in the plan

- Render the judged views at 512 px in production (08b-1): measurably better for a cent a call. Blender time per
  repaired scan grows; to be measured on the server.
- Use the score for ordering and display to admins, never as an automatic rejection threshold (owner question 1).
- The view names of the review renders follow the file's axes, so on a repaired child "front" shows the back panel.
  The judge's prompt says so; OC-09's admin view needs real names (rename by the repair's known front).

## Limits of this run

Four synthetic cases from one scene, frames rendered rather than shot, a judge prompt of version 1. The owner's
real scans (OC-06) are the next test; the instrument runs on them unchanged.
