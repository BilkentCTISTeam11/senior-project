# AI-28 D2 paired intent: offline measurement

Six PLACE_ONLY + allowMoveManual real-pipeline runs, scripted A5, no model/DB calls. Inputs are paired within each room.
A5 expressions are schema-valid design intentions, not proven geometrically complete or feasible; this prevents a conclusive attribution.

| Room | Intent | TV edge m / angle ° | Coffee gaps m | Seat facing ° (each direction) | Centre offset m | Rug legs | Path m | Non-90° | Unplaced |
|---|---|---|---|---|---|---|---|---|---|
| a-owner | tv | 1.48 / 90 | loveseat:0.98, wing:1.50, sofa:0.45 | loveseat/wing:163/73, loveseat/sofa:180/90, wing/sofa:53/127 | 1.52 | loveseat:0/2,wing:0/2,sofa:2/2 | 0.9 | none | 0 |
| a-owner | conversation | 1.39 / 90 | loveseat:0.59, wing:0.01, sofa:0.45 | loveseat/wing:24/66, loveseat/sofa:1/89, wing/sofa:39/39 | 0.80 | loveseat:1/2,wing:1/2,sofa:2/2 | 0.9 | none | 0 |
| a-narrow | tv | 3.01 / 2 | item-1:0.21, item-2:0.45 | item-1/item-2:49/41 | 0.75 | no rug | 0.8 | none | 0 |
| a-narrow | conversation | 1.26 / 162 | item-1:0.21, item-2:0.45 | item-1/item-2:0/0 | 0.09 | no rug | 0.7 | none | 0 |
| a-wide | tv | 1.23 / 7 | item-1:0.97, item-2:2.92, item-3:0.45 | item-1/item-2:90/38, item-1/item-3:59/31, item-2/item-3:19/19 | 1.73 | item-1:2/2,item-2:1/2,item-3:0/2 | 0.9 | item-2 | 0 |
| a-wide | conversation | 1.23 / 179 | item-1:0.98, item-2:0.00, item-3:0.45 | item-1/item-2:23/0, item-1/item-3:12/12, item-2/item-3:114/42 | 0.80 | item-1:0/2,item-2:2/2,item-3:0/2 | 0.9 | item-2 | 0 |

TV target: 1.5–3.5 m edge gap and ≤30°; coffee target 0.30–0.60 m. Facing angles are absolute heading error toward the other seat; group centre is the mean of seat centres. Rug front-leg points are footprint-based proxies, not actual leg geometry. Path is rasterized in 0.1 m tiers and capped at 0.9 m. All item movements and poses are in results.json.

Owner — MIXED / attribution provisional: TV run explicitly asks sofa to face TV but final sofa is about 90° off; wing and loveseat coffee gaps exceed 0.6 m. Conversation asks mutual facing, yet main sofa is roughly 89° off the loveseat. This is evidence of an unsatisfied requested relation downstream, not proof the given relation set is feasible.
Wide — MIXED / attribution provisional: TV sofa edge distance is below 1.5 m and coffee access fails for two seats. Conversation seat-facing differs, but TV visibility and coffee access fail. Solver-stage and schema ambiguity prevent isolating a unique fault.
Narrow — MIXED / attribution provisional: inventory has one sofa, one armchair, no loveseat or rug; the intended three-seat U and rug cannot be tested. The paired requests differ in main-seat facing target; coffee access and the resulting angles are measurable, but ideal completeness is impossible.

Labels MIXED denote limitations on both sides of the experimental boundary, not observed bad LLM output: no live model was run. The scripted answers do not explicitly express table-centre, viewing-distance, angled flanking, or front-leg coverage because A5 cannot encode these precisely; mutually facing references may also be simplified by relation parsing/translation. No claim that a fully correct feasible layout was broken is supported.
Stage evidence: `fixtures.json` contains exact scripted A5 answers and original inventory; `results.json` includes redacted stage output, kept solver input/result, poses, movement and constraints. To identify which candidate was chosen and why, minimally capture parser field drops, each complete solve and per-item/transaction score vectors, rejection reasons, retarget/coffeeFront keep decisions, and final chosen provenance. Current traces do not expose all of these.

FULL_ROOM omitted: the bench selection fake chooses the first candidate per category; same-category distinct SKUs/count identity are not guaranteed, so it cannot establish the requested exact same inventory without extending its selection contract.

Reproduce: `cd apps/api && TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/d2.ts`.
Outputs: `out/placement-bench/d2-paired-intent/{results.json,fixtures.json,index.html}`. No production placement code changed.
