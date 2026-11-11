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
