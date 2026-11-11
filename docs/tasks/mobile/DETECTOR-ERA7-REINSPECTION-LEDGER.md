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
- **Side effect found, advisor-prompted check (2026-11-11).**
  - Rejecting one pending box cleared that frame's explicit scope: `exhaustive` false, `exhaustive_classes` 65 → 0. `reviewed` stayed true.
  - Setting `exhaustive=true` through the API makes the server store the full current class list (85), not the old 65. That would certify the 20 new classes without any review.
  - I set it back to false (revision 3300). The frame is now uncertified, which is the conservative state. No frame claims an 85-class scope. M01 frame `v000-t000000000300` must be recertified during its real review.
  - **Rule for the reinspection.** Every edit to a frame drops its scope. A frame is certified only after it has been reviewed for all 85 classes. A partial or triage edit must leave the frame uncertified (stale), never re-assert it.
- **Split parents (counts from labels.json of M01–M60, no pixels).** 17,096 boxes in 2,486 unique objects (instance IDs per home).

| parent | boxes | objects |
|---|---|---|
| decoration | 4,829 | 565 |
| chair | 3,932 | 752 |
| table | 3,496 | 508 |
| armchair | 2,181 | 341 |
| cabinet | 2,153 | 254 |
| small_appliance | 259 | 23 |
| television | 138 | 23 |
| curtain | 105 | 18 |
| radiator | 3 | 2 |

- **Not done.** No frame was marked reviewed or exhaustive under the 85-class scope. M01 is still `finished=false` with 144 suggestions pending.

## 2026-11-11: M01 completed (pilot of the per-object method)

- 36 split-parent objects viewed in 3 contact sheets. Relabelled: 1 cabinet to nightstand, 2 tables to side_table (3 + 12 boxes). Everything uncertain stayed in its parent class.
- 144 suggestions: 110 duplicated an existing box and were dropped, 34 had no overlap. Of those, 12 boxes (1 object, a tall vase with branches) were accepted. Planters, a vent grille, a sofa tray, shadows and blurry blobs were rejected.
- The M01 frame whose scope I had cleared was recertified with the rest. Final server state: 59 frames reviewed, 59 with the 85-class scope, 0 suggestions, `finished=true`, revision 3305.
- **The 85-class scope for M01 rests on object-level review plus triage, not on a full per-frame look.** Teacher recall on unlabelled new-class objects is unmeasured and will be sampled.

## 2026-11-11: all 60 videos reviewed (per-object split review plus suggestion triage)

- **Process.** M01 and M02 by the orchestrator; M03–M60 by 6 Sonnet agents, one video at a time, each on its own gateway port (9000+N). M02 pilot: agent and orchestrator agreed on 15 of 17 objects, the 2 differences were conservative keeps. Each video was audited server-side (counts only) before and after `certifyAndFinish`.
- **Final audit (`ml/tools/era7_audit.py`, all 60 homes).**
  - 60 of 60 `finished=true`; 4,090 of 4,090 frames carry the 85-class scope; 0 suggestions pending.
  - 0 deleted boxes, 0 class changes outside the allowed pairs, 0 box/object class mismatches. Accepted-box count rose from 42,388 to 42,764.
- **Relabelled boxes by pair.** decoration→vase 1,530; cabinet→sideboard 717; table→side_table 542; cabinet→nightstand 389; table→desk 96; chair→office_chair 91; table→nightstand 59.
- **New boxes accepted from suggestions.** vase 144; side_table 64; socket_switch 63; nightstand 62; sideboard 17; office_chair 9; printer 7; window 7; desk 2; worktop 1.
- **Known limits.**
  - The 85-class scope rests on object-level review plus suggestion triage, not on a full per-frame look. Teacher recall for unlabelled new-class objects is only sampled.
  - In M39–M46 the agent dropped speaker, worktop, desk, office_chair, monitor, faucet, window and filing_cabinet suggestions without viewing them. M47–M50 agent viewed every class.
  - Object identity for kept suggestions is approximate (boxes of one class in one video were often grouped into one object). Red vase in M55 and M59 has two object ids.
  - Uncertain objects stayed in the parent class by rule, so splits are biased toward missing rather than inventing.
- **Recall sample (orchestrator, 2 frames of M40, small).** No missed new-class object seen. One kept `nightstand` box sits on a reflection in a wardrobe mirror door; other agents dropped reflections, so the rule needs one line: reflections are not labelled. This sample is too small to estimate recall; a larger one (about 30 frames across M39–M46) is still open.
