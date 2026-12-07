# OC-14 WP0 — Pilot run (test7, sample 1)

2026-12-07 · run `pilot-test7-s1` on `ai-server`. The spike is frozen at `spike/oc-14-wp0` ab2d58118, image
`sha256:207f4e3c…`. Evidence is in `~/work/oc14-wp0/runs/pilot-test7-s1/` (`run.json`, `logs/proxy.jsonl`,
`trusted/`, `work/`).

## Run

| What | Value |
| --- | --- |
| Model and effort | `claude-opus-5-5`, CLI default effort (medium), output capped at 32 000 |
| Turns | 56 (the CLI's count, untrusted) |
| Requests | 46 (proxy), no compaction |
| Wall time | 472 s for the agent, about 8 min in all |
| Spend | **1.527 USD**, from the proxy ledger. There were 0 refusals and 0 upstream errors, and the fuse did not trip. |
| Reservation | `count_tokens` on all 46 requests. The estimate error was −43 tokens on every request, never positive. |
| Ending | `end_turn`, success, exit 0 |

## Output (trusted numbers, recomputed in a separate container from export 1)

- **Rebuild.** Both exports from the lone `build.py` were byte-identical, at 6 636 triangles. The export record
  matches, and the static scan found nothing.
- **`validate`.** The app's checks and the new checks found no issues: 253 KB, 6 636 triangles, no textures, and the
  floor is ok.
- **Size against the tape** (50 × 60 × 90 cm): 50.0 × 60.35 × 90.02 cm.
- **Materials.** `fabric_1` (#6e6c69) and `metal_painted_1` (#141414).

Silhouette IoU against the SAM mask and against the union mask:

| Still | Pose | Phone label | `iou_sam` | `iou_union` |
| --- | --- | --- | --- | --- |
| 0 | tracked | front | 0.820 | 0.832 |
| 1 | tracked | back (false, Finding E) | 0.675 | 0.657 |
| 2 | nominal | right | 0.456 | 0.459 (advisory) |
| 3 | nominal | top | 0.456 | 0.460 (advisory) |
| 4 | tracked | right | 0.617 | 0.622 |
| 5 | tracked | left | 0.648 | 0.655 |
| 6 | tracked | left | 0.624 | 0.632 |

The side views' IoU sits around 0.6. Prep measured the cloud against the phone mask at only 0.55–0.71 on these views,
so camera placement on them limits the IoU, not the model alone.

## First look (orchestrator, not the owner's verdict)

- **Recognisable.** The model is the chair: a shell seat with a round cushion, a tall rounded backrest, four thin
  tapered black legs, and the foot ring that the OC-13 scan route lost.
- **Visible differences.**
  - The photo's backrest narrows where it meets the seat.
  - The rear face shows a shading seam: a lighter half-disc low on the back in the turntable at 180°.
  - The fabric is one flat colour; there is no bouclé texture, as expected in v0.
- **Filled regions.** `report.json` tags these as `filled_unseen`: the seat underside, the backrest's rear face (by
  symmetry) and the rear leg feet.
- **Still open.** No judge has scored it yet; the WP0 judge script is still to be built (spec §6). The owner's
  verdict decides.

## Owner's first look (2026-12-07)

The owner said: "çok beğendim, sadece 2 adet fark görüyorum". He liked everything except these:

1. **The ring attached to the legs.** Compared on stills 0 and 5:
   - **Height.** In the photo the ring sits lower, about a quarter of the way down the legs. In the model it sits
     just under the seat.
   - **Attachment.** In the photo the ring meets the legs and is fixed to them. In the model it hangs around them
     without visibly touching them.
2. **The back joint where the side supports meet the backrest.** In the owner's words: "yanal desteğin olduğu arka
   taraftaki birleşme kısmının fotoğraftaki gibi birbiriyle aynı düzlemde ayrılmadan gitmesi gerekiyor". Still 1
   confirms it:
   - **In the photo**, the backrest's side edge runs straight into the raised side of the seat shell. It is one
     continuous upholstered surface.
   - **In the model**, the backrest is a separate slab standing behind the seat bowl. A step shows between them, and
     the bowl's side wing is a separate thin flare.
3. **The fabric texture.** The model is one flat colour. Toolkit v0 has no photo texture.

Under rule 40c none of these is fixed for test7 alone. Each becomes a general toolkit or instruction change, a new
freeze, and a re-run of the whole set. Candidates:

- the brief's `closeup` tool;
- an instruction rule that parts which touch in a photo must touch in the model, and that one continuous surface in a
  photo stays one surface in the model;
- the swatch and texture tool from WP2.

**Owner decision (2026-12-07): Gate A is judged on toolkit v0**, as it is, without texture. The points above go to
the toolkit's next version after Gate A: WP2, and the WP7 regression set.

## Batch 1 (2026-12-07, same freeze, run one at a time)

| Run | Size W × D × H (cm) | Tape | Triangles | Median `iou_union` (tracked views) | Agent time | Spend |
| --- | --- | --- | --- | --- | --- | --- |
| test7 s1 (pilot) | 50.0 × 60.4 × 90.0 | 50 × 60 × 90 | 6 636 | 0.655 | 472 s | 1.527 USD |
| test7 s2 | 49.8 × 59.9 × 89.8 | 50 × 60 × 90 | 7 760 | 0.728 | 482 s | 1.520 USD |
| test6 s1 | 50.0 × 60.4 × 101.0 | 50 × 60 × 101 | 9 920 | 0.777 | 412 s | 1.343 USD |
| test6 s2 | 50.0 × 59.7 × 100.9 | 50 × 60 × 101 | 4 036 | 0.742 | 480 s | 1.637 USD |

All four runs passed the same checks:

- the rebuild gave byte-identical exports;
- `validate` found no issues;
- there were no refusals and the fuse never tripped.

The builder runs cost 6.03 USD together. The ledger total is 15.03 USD, which includes the 9 USD judge reserve.

What the runs show:

- **Test 7, sample to sample.** The two samples differ in shape. s1 builds the shell seat with its side supports. s2
  builds a flat round cushion and a flat backrest slab. s2 has the higher IoU, so IoU alone does not pick the better
  model.
- **Test 6, both samples close.** Both have turned front legs, straight rear legs, a leather seat and a backrest that
  widens upward. In both, the photo's rear legs, which splay backwards in a curve, come out straight and upright, and
  the backrest's rake is smaller than in the photo.
- **Comparison page.** https://claude.ai/artifact/SyU5JDtCtmXd5UZtf2TYW5 (version 2).

## Judge (2026-12-07, spike `8101974ef`)

- **Setup.** This is the app's capture judge: the prompt and schema are imported from the app source, and the source
  hash is recorded. It runs on `claude-opus-5-5`, 3 calls per model, each still placed beside its trusted render from
  the same camera, plus the turntable views.
- **Status of the scores.** The scores cannot be compared with OC-08, because the prompt was written for scans. Under
  rule 21 they neither rank nor gate.
- **Spend.** The judge spent 0.939 USD in all. Each request was reserved from `count_tokens`, and every estimate error
  was 0.

| Run | Overall: median (range) | Layout | Detail | Materials |
| --- | --- | --- | --- | --- |
| test7 s1 | 64 (0) | 88 | 76 | 42 |
| test7 s2 | 66 (6) | 88 | 78 | 45 |
| test6 s1 | 78 (11) | 88 | 80 | 64 |
| test6 s2 | 84 (10) | 92 | 86 | 72 |

What the judge noted:

- **test7.** It confirms the shape, the legs and the ring. It flags the lost bouclé texture and a darker, flat
  surface, and advises a surface close-up.
- **test6.** It finds the shape and the turned legs clean. It flags a colour darker than the champagne leather, and
  that the curve of the rear legs is flattened.
- **Against the owner.** The judge scored test7 s2 slightly above s1, while the owner liked s1. This agrees with
  rule 21: the score informs and does not choose.

**Ledger.** The total stands at 15.966 USD: 6.027 for the builders, the 9.000 judge reserve and 0.939 of judge spend.
The reserve is not released as the judge spends, so the ledger overstates the total by up to 9 USD, which is the safe
direction for the 209 USD cap.

## Owner's detailed feedback (2026-12-07)

The owner judged by eye from the comparison page. On both products he prefers **sample 1**: "2. örneği pek
benzetemedim".

**Test 6, the leather chair (sample 1).** The same points hold from the front as well.

- **Back.**
  - The top edge of the backrest has a slight oval that the model misses.
  - A thin band of trim runs all the way round where the backrest ends at the bottom.
  - Seen from behind, the side parts are wider than the back area.
  - The rear legs are not straight; they curve slightly outward.
  - He did not like sample 2 from behind at all.
- **Side.**
  - The backrest leans slightly backward.
  - Below the trim band at the back there is a gap. On the real chair it is longer; in the model it is too short.
  - Black lines show at the joints.
  - The front of the seat curves. Sample 1 makes it a perfect oval, which he liked.
  - He likes the front legs. The turned knob should start a little lower.

**Test 7, the store chair (sample 1).**

- **The ring.** The ring that ties the legs together slopes downward from front to back.
- **The joint.** The backrest and the side supports must be one surface where they join, not separate parts.
- **The back.** It is flat and leans backward.
- **The bulge.** The bulge at the bottom of the backrest in sample 1 should not be there.
- **The seat base.** In sample 1 it is too thick.
- **From the front.** On the real chair the side supports run forward and merge into the seat base. They do not
  look like a separate base sitting on top.

**What this means.**

- The feedback is recorded for toolkit v1, after Gate A. Gate A stays on v0. Nothing is tuned per product
  (rule 40c).
- These general rules follow from it:
  - surfaces that are one piece in the photo stay one piece;
  - thicknesses are taken from the photos' edge views, not from a default;
  - the slopes and curves of thin parts (legs, rings) follow the photo;
  - trim bands and gaps are measured from close-ups;
  - joints carry no dark seams;
  - no bulge or volume that no photo shows (rule 19).
- **Two samples differ visibly.** On both products the owner chose s1. A run-to-run spread this large is itself a
  WP0 finding.
- **The test7 back was never shot** (Finding E). The owner's points about the test7 back come from seeing the chair
  in the store, not from a photo in the bundle. The model's back is `filled_unseen`.

## Test 8, the chrome cantilever chair (2026-12-07)

**Prep.**
- The frozen 3600 s timeout stopped the prep. 479 masked frames; test7 had 247.
- The same `pipeline.py` with the same PARAMS finished in 6997 s.
- Owner decision: the bundle reuses that output through `--pipeline-dir`, and the manifest records it. The timeout is
  now 10800 s (spike `05ef7fd82`), a runtime limit only.
- Result: 17 of 18 stills tracked; still9 (bottom) is nominal. The cloud is 60.0 × 59.4 × 89.4 cm. Below 20 cm it
  holds about 3900 points, so the chrome sled is nearly missing.
- Capture notes:
  - still0 looks blurred, as if a finger covered the lens.
  - The still5 mask covers the wall (score 0.05).
  - still7 is an underside close-up taken with the chair tipped. Its pose is doubtful, because the pipeline models
    yaw only.

**Run s1.**
- 2.62 USD, 54 requests, 993 s; the export is byte-identical.
- Trusted validate: 61.5 × 74.8 × 90.0 cm, 4196 triangles; materials `fabric_1`, `fabric_2`, `metal_chrome_1`,
  `plastic_1`; no issues.
- Depth conflict reported by the agent:
  - the tracked cameras put the sled front-to-back at 64.5 cm, against the declared 75 cm;
  - following the rule, it scaled the layout by 1.163 in y;
  - `SY = 1.0` in `build.py` gives 64.5 cm;
  - in 12 of 17 tracked views the 64.5 cm model fits better;
  - it asks the vendor to re-measure.

**Owner's feedback on s1.**
- **Back.** The backrest's curve, seen from the back side, is missing; the model's back is flat.
- **Sled.** The zigzag of the chrome legs is not shown; the model's tubes run straight.
- **Arms.** Where the arms meet the back, the square block should not be black.
- **Arm joint.** The arm must connect to the black back shell behind the backrest.

**Recorded for v1 (rule 40c, nothing tuned per product).**
- Curved surfaces follow the curvature the photos show and are not flattened.
- The bends of thin tubes follow the photo, including zigzags and kinks.
- The colour of a part comes from the photo of that part, not from a neighbouring part.
- Parts that touch in the photo are connected in the model.

**Owner on the depth (2026-12-07).**
- The 75 cm is measured straight, from the rear tip of the chrome sled on the floor (toward the back) to the front of
  the seat. The tape stands.
- Hypothesis, not checked: the shorter model fits better because the masks miss the thin chrome on the floor, which
  biases the IoU toward a shorter model.

**Run s2.**
- 2.09 USD, 55 requests, 679 s; the export is byte-identical.
- Trusted validate: 61.6 × 75.0 × 90.0 cm, 4072 triangles; materials `fabric_1`, `fabric_2`, `metal_chrome_1`,
  `plastic_1`, `plastic_2`; no issues.
- s2 found about 63 cm of depth on its own and scaled y by 1.2 (`DS` in `build.py`).
- Compared with s1: the rear bend of the sled is rounder. The back is still flat and there is still no zigzag.

**Judge.** Same set-up as the batch: 3 calls each; not comparable with OC-08; rule 21.

| Run | Overall | Layout | Detail | Materials | Cost |
| --- | --- | --- | --- | --- | --- |
| s1 | 82 (76–82) | 90 | 82 | 68 (62–72) | 0.25 USD |
| s2 | 78 (76–80) | 85 (84–85) | 76 (72–76) | 66 (62–68) | 0.23 USD |

**Spend.** Test8 builder runs and judge together: 2.62 + 2.09 + 0.48 = 5.19 USD.

**Owner on s2.** He sees little difference from s1. Both samples miss the same three things:
- the lumbar curve of the backrest;
- the zigzag of the chrome sled on the floor;
- the curve of the chrome leg toward the back.

These are already in the v1 rules above: curves are not flattened, and tube bends follow the photo.

**Owner, more on test8 (both samples).**
- **Thickness.** The backrest and seat cushions are too thick. This repeats the test7 feedback ("seat base too thick").
- **The joint.** Where the backrest meets the seat must be fixed. This is in line with test7's "one surface where
  they join".

Both are already in the v1 rules: thicknesses come from the photos' edge views, not a default, and surfaces that are
one piece in the photo stay one piece. Test8 is the second product to show both, so the rules are general and not
tuned to one product.

**Why the cushions are thick (checked in s1's `build.py`).**
- **Backrest.** `BACK_T = 0.075` m goes through `Y()`, so the depth stretch (`SY` 1.163) also scales it, to about
  8.7 cm. The same stretch makes the backward lean steeper.
- **Seat.** The seat is 13.3 cm, from cloud slices in z (`SEAT_Z0`/`Z1` 0.335–0.468). It is not stretched. The slices
  probably include the seat's underside shell.
- **s2.** It stretches by `DS` 1.2. Whether this also reaches the backrest thickness was not checked.
- **General v0 finding.** When the declared size and the measured layout disagree, both runs stretch the whole layout
  along one axis. Part thicknesses and slopes are stretched along with it.
- **v1 candidate.** Keep part thicknesses as measured and absorb the difference in the parts that span the axis.

**Owner: s2 added extra metal at the back (2026-12-07).** He gave no feedback that would cause this. Runs never see
the owner's feedback: each run gets only `/in` and the toolkit, and s2 ran before the feedback.

What s2's `build.py` does:
- `frame_base` runs from the arms down the front legs, along the floor runners and across the rear floor crossbar.
- `seat_rail_L/R` is a second tube. It runs from the front leg back under the seat, makes the rear C bend down to the
  floor, then runs 13 cm forward along the floor (y 0.30 → 0.17).
- At the back, the two tubes therefore overlap. On the real chair this is one continuous tube.
- The C bend itself is in the photos (s2 cites still3 and still15). Its connection is wrong.

**v1 rule candidate.** A continuous tube is one path. Segments are not duplicated, and every tube end meets another
part.

**Owner's preference on test8.** He calls sample 1 much better than sample 2, and says sample 2 does badly. This makes
three products out of three (test6, test7, test8) where he prefers s1.
- The judge agrees on test8 (s1 82, s2 78), but under rule 21 the judge does not rank.
- Large run-to-run spread is a WP0 finding.
- **Gate A question.** Does each product get one run, or two runs with a pick? A pick needs a person or a rule, and the
  judge cannot be that rule (rule 21). This is the owner's decision at Gate A.
