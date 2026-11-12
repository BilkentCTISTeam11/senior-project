# Detector data need: TV-on footage and mirror/painting hard negatives

Status: open, waiting on owner footage. Recorded 2026-11-11 at the owner's request (relayed by the M9 window).
Linked from the era7 plan (`DETECTOR-CLASSES-03-expansion-plan.md`) and the era7 review rules.

## 1. Evidence (current 60 labelled homes, 4090 frames)

| class | boxes | frames |
|---|---|---|
| television | 138 | 116 |
| tv_unit | 467 | 448 |
| mirror | 2327 | 1652 |
| painting_frame | 536 | not counted |

- Only 26 frames contain both a `television` and a `mirror` box.
- No frame was collected to target a TV that is switched on. The era7 pass-2 review checked classes, not screen state.

## 2. Field failures (M9 window, owner's own salon, 2026-11-11)

- Accepted 65-class model (`yolox-final-2026-11-all60-full-pretrained-v1`, CPU_AND_GPU): a TV playing football was read as `mirror` 0.94-0.97, with `television` only 0.13-0.67.
- A 6.8 minute on-device scan produced 0 `television`/`tv_unit` clusters, while `mirror` produced 103 clusters.
- Earlier case: a false `mirror` box right beside the TV (salon3).
- Caveat: the M9 offline harness is not parity-checked against `check_coreml_parity.py`. Validate with the real pipeline before quoting numbers.

## 3. Data needed

Owner-supplied footage:

- TV switched ON with varied content, glossy or bright screens, and reflections;
- different distances and angles, lamps on and off;
- wall-mounted TVs and TVs on a TV unit;
- a few TVs OFF as controls.

Hard negatives for `mirror` and `painting_frame`: dark mirrors, framed screens, glossy panels.

Label rules:

- A TV that is on stays `television`, whatever it displays.
- The reflection of a TV in glass is not `television`.

Evaluation to run after the era7 re-export (not yet done, no numbers exist): per-class val AP and recall for `television` and `tv_unit`, the mirror/television confusion, and calibration of the second-best class score (the M9 app plans top-2 "which one?" cards).

## 4. Privacy

Owner footage may show family members. Frames stay on the GPU box under the existing LUKS and never-view rules. The M9 window sent nothing and will not forward any frames. Labelling follows the same rules as the store videos (no uploads, no frame images in artifacts or commits).

## 5. Next step

Owner records the footage and tells the detector window. Until then the era7 85-class trial cannot include TV-on hard cases.

## 6. Public-data expansion for ALL classes (plan, recorded 2026-11-11)

Source: owner request relayed by the M9 window (not yet confirmed to this window in chat). The detector window is the labelling window. Nothing below has been started; it is a plan, and no numbers exist yet.

Goal: raise the dataset and the score above the current 0.451 for every class (65 + era7 additions), not only TV.

Rules:

1. **Licence-clean only.** Add or verify an explicit per-image licence filter: Open Images `license` field, LVIS/COCO per-image Flickr licences; reject unknown, NC and ND. Write the decision per image into `ATTRIBUTION.csv`. No web scraping. Status today (corrected 2026-11-12): the export records licence, author and URL per image, and the current public manifest already holds only permissive rows (Open Images 114,132 images all CC BY 2.0; LVIS 4,004 CC BY 2.0, 2,230 CC BY-SA 2.0, 50 no-known-restrictions), so the selection was licence-filtered when the manifest was built (M8-18a audit: 26% of LVIS images eligible). No code path in the export itself rejects by licence; add an explicit check there as a guard.
2. **COCO/LVIS switch.** COCO/LVIS image rights are an open legal item (lawyer pack, M9-1g CLEARED gate). Build the mix with and without COCO/LVIS-derived images so the owner can decide later.
3. **Product-matched evaluation.** Report per-class AP on the owner-home held-out folds (the test homes) and on the public val set separately. A public-domain gain can be a domain gap.
4. **Coverage report first.** For every class: boxes in current data versus public candidates after the licence filter. Prioritise by owner-visible importance times gap: television/tv_unit, radiator/heater, skirting_board, ceiling lights, cushion vs rug, air_conditioner vs range_hood, then the rest.
5. **Pseudo-labels with review.** OWLv2 / Grounding DINO (Apache-2.0) suggest boxes, a human reviews every box, as in era7; extend from the 20 new classes to old classes with few boxes.

Order of work: (a) licence filter plus coverage report (counts only, no training), (b) owner decision on the COCO/LVIS switch and priorities, (c) pseudo-label review rounds per priority class, (d) retrain and per-class AP on both sets. The era7 pass-2 completion, re-export and retrain come first; this runs after, using the same review gateway.

Stairs and railings (2026-11-12): research in `DETECTOR-STAIRS-RESEARCH.md`. Candidate new class group `stairs`,
`handrail`, `balustrade`; stair turn type (L, U, winders) stays a geometry question for the roomplan window. It fits
step (c) of the order of work above as another priority class group, after the owner confirms the app use.
