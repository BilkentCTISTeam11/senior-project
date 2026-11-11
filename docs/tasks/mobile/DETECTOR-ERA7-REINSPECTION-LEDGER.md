# Detector era7 reinspection ledger

Counts and class names only. No pixels, paths or tokens. Evidence for `DETECTOR-ERA7-TIER-A-SPEC.md` section 5, step 6.

## 2026-11-11: gateway write test and suggestion-quality probe on M01

- **Access.** The review gateway (`ml/tools/review_gateway.py`, server port 8900) serves M01 with 85 classes and 59 keyframes.
- **Save path verified.** I rejected one wrong teacher suggestion (an `office_chair` box on an armchair) in frame `v000-t000000000300` and saved it through the gateway.
  - The server revision went up by 1 (3294 to 3295).
  - Only that frame changed. Its accepted boxes and every other frame were byte-identical.
  - This is the first real `POST /api/labels` through the gateway. A backup was written by the review service.
- **Suggestions in M01 (144 after the test edit, 57 of 59 frames have at least one).**

| class | n | overlaps an existing box (IoU ≥ 0.5) | what it overlaps |
|---|---|---|---|
| office_chair | 51 | 51 | sofa 28, armchair 17, chair 5, table 1 |
| desk | 11 | 11 | tv_unit 10, table 1 |
| sideboard | 11 | 11 | tv_unit 11 |
| worktop | 5 | 4 | tv_unit 4 |
| side_table | 19 | 18 | table 18 |
| vase | 25 | 4 | decoration 3, potted_plant 1 |
| speaker | 9 | 5 | decoration 3, security_camera 2 |
| roller_blind | 5 | 3 | room_divider 3 |
| nightstand | 3 | 3 | cabinet 2, tv_unit 1 |
| socket_switch | 3 | 0 | none |
| towel_radiator | 2 | 0 | none |

- **Visual spot check** (8 frames, about 22 suggestions, viewed in the review tool only, nothing saved to disk):
  - `office_chair`: 0 of 6 correct. All were armchairs or sofa corners.
  - `desk`: 0 of 1. It was a sideboard/TV unit.
  - `worktop`: 0 of 1. It was the top edge of a sideboard.
  - `roller_blind`: 0 of 2. One was a wall shadow.
  - `speaker`: 0 of 1. It was a decoration piece.
  - `side_table`: 1 of 3. The round coffee table stays `table`.
  - `sideboard`: 1 of 2.
  - `nightstand`: 1 of 2.
  - `vase`: plausible. A tall floor vase with branches was found twice, as duplicate boxes.
- **Conclusion for this store (a furniture showroom).**
  - `office_chair`, `desk`, `worktop` and `sideboard` suggestions are almost all duplicates of objects already labelled `sofa`, `armchair`, `chair` or `tv_unit`.
  - The real decisions are the splits `table`→`side_table`, `decoration`→`vase` and `cabinet`→`nightstand`, plus the few unlabelled objects: vases, sockets, towel radiators.
  - Vases are the main unlabelled-object class: 21 of 25 suggestions overlap no existing box.
- **Not done.** No frame was marked reviewed or exhaustive under the 85-class scope. M01 is still `finished=false` with 144 suggestions pending.
