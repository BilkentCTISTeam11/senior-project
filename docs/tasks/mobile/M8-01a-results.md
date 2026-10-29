# M8-01a — Mac detection spike results

Completed **2026-10-12** on `feature/mobile-m7`. The owner finalized **keyframes 1–60 only**;
all five candidate variants were run on those 60 frames. Frames 61–80 are excluded entirely,
including from negatives and instance visibility denominators. The owner's 2026-10-12
metrics decisions and earlier review notes override the original 80/300-frame inference plan.
These are provisional results from **one home**, not a production go/no-go.

## Privacy, frozen labels and owner effort

Only local scripts read pixels. Codex never opened, viewed or displayed the video, a frame
or a crop; no browser automation, screenshots, pixel dumps, captions or private-pixel API
calls were used. Candidate crop images existed only in process memory. Public model/licence
metadata was checked online; model inference used local weights with HF offline mode.
No teacher inference was rerun for this metrics step. No server was restarted, no app code
or repo dependency was changed, and no commit was made.

Before any metric/inference work, `~/keyif-spike-private/labels.json` was copied byte-for-byte to:

`~/keyif-spike-private/labels.metrics-backup-20261012T112510663487Z.json`

Snapshot revision **2782**, **216,552 bytes**, SHA-256:
`29c71f7c7bebfba4dc7a7bf3dc88204207f8184e4b1d2614b2ae3e50d4406565`.
All selected frames are `reviewed: true`, have no pending class checks and all remaining boxes
are accepted. `finished: false` is valid under the owner's final-set decision. Metrics use
this immutable backup, not a live server state. The original labels and all private backups
are preserved outside the repository.

The selected set is 0.1333–105.9517 s: **351 remaining boxes**, of which **26 are ignored**
and **325 are ground truth**. Ground truth includes **207 teacher-origin boxes and 118
owner-origin boxes** on equal terms. There are **52 inventory entries**, **39 IDs referenced
by non-ignored boxes**, and **35 identity-reliable physical objects after excluding all four spotlight IDs**.
The 12 never-referenced inventory entries and one ignored-only entry contribute no positive instance.
Never-referenced wrong/unused entries are excluded and never counted as misses.

The review page logged **12.43 min inventory + 190.18 min labelling = 202.61 min active time**,
versus the original estimate of about 10 + 60 min. This is the page's cumulative visible,
recently-active estimate, not a stopwatch audit or a clean 60-frame-only time attribution.
The prior owner-requested reset and successive edits prevent deriving exact accept/delete/edit
counts from the final snapshot. The 118 owner-origin GT boxes are evidence that teacher misses
were added manually, not a complete count of review actions.

## Sampling and pre-fill provenance

The original local script sampled **300 frames**, then selected 80 evenly spread review
keyframes before teacher outputs. It chose the sharpest of four candidates per time bin
(bin stride 0.4746 s, candidate stride 0.11865 s), downscaled to a 1280 px long side.
Zero retained frames failed the fixed Laplacian-variance <30 blur check or near-duplicate
MAE <2 / dHash <4 check. This selection used scripts, not human pixel inspection.
The 142.38 s, ~29.98 fps iPhone video's −90° display rotation was applied counter-clockwise.
HLG/BT.2020 was converted to RGB without dedicated HDR tone mapping, so washed-out colour
remains a measurement risk.

DINO and OWLv2 originally processed 300/300 sampled frames; Florence processed 89/300,
including all 80 review frames. Their suggestions were fused by same-class IoU ≥0.5,
equal coordinate weights and distinct-teacher votes; no Florence confidence was invented.
The initial 22 classes produced 2,173 suggestions. The owner added **radiator** (kalorifer)
and **water_dispenser** (su sebili) on 2026-10-11, appending them without changing old order,
thresholds or owner work. The two-class-only DINO/OWL/Florence run on the same 80 frames
added 222 suggestions (93 radiator, 129 water_dispenser), for 2,395 total pre-labels.
Suggestions are not ground truth counts.

The additive migration first backed up revision 45 to
`~/keyif-spike-private/backups/labels-before-class-addition-20261011T101024275462Z.json`
(498,438 bytes; SHA-256 `f6a8ed350b8df64a11d821735c07da698b74b46f6e6a0736cfe3b2d996ceac45`).
Revision 54 was backed up immediately before migration to
`~/keyif-spike-private/backups/labels-pre-migration-20261011T101825639121Z.json`.
Migration produced revision 55 and verified preservation of existing objects, boxes, reviewed
flags and timing; additions were staged separately, with idempotence and old-tab save tests.
The owner later requested a reset; its pre-reset backup remains in the private backups folder.
Only the previously authorized class-addition step restarted the review server. Its owner
workflow is now complete for the selected 60 frames; there is no remaining review pause.

## Environment and model revisions

Mac: **Apple M4 Pro, 24 GiB memory**. MPS is available outside the execution sandbox;
local inference was authorized to use it. Python **3.12.14**, torch **2.8.0**, torchvision
**0.23.0**, transformers **4.57.6**, PyAV **16.1.0**. The fully resolved, hash-pinned dependency
lockfile is `/tmp/keyif-spike/requirements.lock`; installation is isolated in
`/tmp/keyif-spike/.venv`. `PYTORCH_ENABLE_MPS_FALLBACK=1` is set. Teacher warning handlers
record CPU-fallback operator names while suppressing raw library output. No CPU-fallback
operator names were reported in the completed teacher and A/B1 candidate runs; intentional CPU image
preprocessing is separate from an MPS fallback.

Each model ID was confirmed using its public metadata before weights were downloaded. All
downloads use the recorded commit, local model loading uses no remote code, and only
safetensors weights are used.

| Use | Confirmed model | Commit | Weight bytes |
| --- | --- | --- | ---: |
| Offline teacher | [IDEA-Research/grounding-dino-base](https://huggingface.co/IDEA-Research/grounding-dino-base) | `12bdfa3120f3e7ec7b434d90674b3396eccf88eb` | 933,400,872 |
| Offline teacher | [google/owlv2-base-patch16-ensemble](https://huggingface.co/google/owlv2-base-patch16-ensemble) | `cfd3195ba4ea9592eec887ded089f4c08eff231d` | 619,918,824 |
| Offline teacher | [florence-community/Florence-2-large](https://huggingface.co/florence-community/Florence-2-large) | `4271c66b88cdbc05735372ec13b2360108de5317` | 1,553,541,016 |
| A / A proposals | [ustc-community/dfine-medium-obj365](https://huggingface.co/ustc-community/dfine-medium-obj365) | `f0fa3695138f3886d0da3f8dd17697e2ee8fc00f` | 80,462,640 |
| B1 | [google/siglip2-base-patch16-224](https://huggingface.co/google/siglip2-base-patch16-224) | `75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2` | 1,500,800,904 |

The byte counts are downloaded safetensors payloads, not converted phone model sizes or
peak memory. DINO/OWL use FP32; Florence uses the checkpoint's declared FP16 on MPS.
SigLIP text prompts are lower-case, padded to maximum length 64 and precomputed before
crop classification. The Apple Vision identifier probe found **1,303 supported identifiers**;
the full dump and request revision are in `/tmp/keyif-spike/metadata/vision-identifiers.json`.
Apple's classifier is system-managed; a separately downloaded weight size is not applicable.

## Class map

This table uses the actual downloaded Objects365 `id2label` and this Mac's Vision identifier
dump. An ambiguous generic label must not be presented as a specific class match. Generic
lamp / washer-dryer / cabinet / door outputs require explicit ambiguity handling, rather
than selecting a subtype without evidence. B1 and the teachers use the listed canonical
class prompt for each row.

| Canonical key | Teacher / B1 phrase | A: Objects365 label | B2: Vision identifier |
| --- | --- | --- | --- |
| refrigerator | refrigerator | Refrigerator | refrigerator |
| oven | oven | Oven | oven / kitchen_oven (exclude toaster_oven and brick_oven) |
| hob | cooktop | Gas stove (gas-only coverage) | stove (hob/oven ambiguity) |
| range_hood | range hood | No direct label | No direct identifier |
| dishwasher | dishwasher | Dishwasher | dishwasher |
| microwave | microwave oven | Microwave | microwave |
| washing_machine | washing machine | Washing Machine/Drying Machine (ambiguous) | laundry_machine (ambiguous washer/dryer) |
| dryer | clothes dryer | Washing Machine/Drying Machine (ambiguous; exclude Hair Dryer) | laundry_machine (ambiguous washer/dryer) |
| air_conditioner | air conditioner | Air Conditioner | No direct identifier |
| chandelier | chandelier | Lamp (generic light ambiguity) | chandelier |
| pendant_light | pendant light | Lamp (generic light ambiguity) | lamp / light (generic light ambiguity) |
| spotlight | recessed spotlight | Lamp (generic light ambiguity; exclude Street Lights) | spotlight (recessed subtype unconfirmed) |
| floor_lamp | floor lamp | Lamp (generic light ambiguity) | lamp (floor/table/pendant ambiguity) |
| table_lamp | table lamp | Lamp (generic light ambiguity) | lamp (floor/table/pendant ambiguity) |
| painting_frame | framed painting | Picture/Frame | painting / frame (framed-art subtype not established) |
| mirror | mirror | Mirror; Cosmetics Mirror is not a room mirror | No direct identifier |
| curtain | curtain | No direct label | curtain |
| rug | rug | Carpet (rug/fitted-carpet ambiguity) | No direct identifier (rugby is unrelated) |
| potted_plant | potted plant | Potted Plant | decorative_plant / plant (pot not established) |
| tv_unit | tv cabinet | Cabinet/shelf (TV-unit subtype unresolved) | cabinet (TV-unit subtype unresolved) |
| television | television | Monitor/TV (monitor ambiguity) | television |
| glass_door | glass door | No direct label | door (glass not established) |
| radiator | heating radiator | Radiator (wall-mounted heating subtype not established) | No direct identifier |
| water_dispenser | water dispenser | No direct label | No direct identifier |


## Scoring protocol and interpretation

Threshold **0.30** was fixed before labelling and unchanged for all five variants. Config
SHA-256 is `f3e34e3aff4fb59dc327adcd6de39b66c4af2fc7ffa3a5ed5f6930714b638d5e`.
The original 22-class config (`59115f7e1a661b09093ef0f08daea4e8c631ebf4ed8f5ec1dee3eb328052688a`)
and extension history remain locally archived. Selected frames, immutable label hash,
class maps, NMS, ignore and statistical rules were frozen **before candidate inference** in
`/tmp/keyif-spike/metrics/protocol.json`; SHA-256:
`ed12110361db0edc9df04ad89622deee0f73d7b3544d93e9fe2487c62431ce14`.

- A: local Transformers D-FINE-M FP32, native postprocessor top 300 detections, then map
  supported labels and apply per-output-label NMS at IoU >0.5. No additional AP score cutoff.
- A proposals: all native classes, confidence ≥0.05, class-agnostic NMS IoU >0.7, top 100 per
  frame. Classifier experiments therefore include unrelated native proposals, not just GT classes.
- Clean proposals: Apple Vision objectness saliency + rectangles, native confidence ≥0.30,
  class-agnostic NMS IoU >0.7, top 100. Rectangle maximum 50, minimum normalized size 0.02,
  aspect range 0.05–1. No SAM masks, fixed frame bands or training were used.
- B1: highest of 24 independent SigLIP sigmoid scores, normalized image/text features,
  learned logit scale/bias. Prompts are `a photo of a <lower-case fixed phrase>.`, padded
  to length 64. B2: highest-confidence identifier in the frozen map, not a renormalized
  class probability. B scores are not multiplied by proposal confidence. Both apply
  per-output-label NMS IoU >0.5. The returned class is always fixed vocabulary, never a caption.
- Both crop classifiers deskew by the negative per-frame Vision horizon angle only when
  horizon confidence ≥0.30: **31/60 frames** qualified. Rotation expands the crop with black
  fill; there are no hard-coded ceiling/wall/floor bands. Crops remain in memory.
- Any prediction with **IoU ≥0.5 against any ignored box, regardless of class**, is discarded
  before scoring/matching. Accepted non-ignored GT remains positive. This rule applies to
  all scores, AP, operating metrics and proposal coverage. Deleted/out-of-vocabulary doors,
  windows and cabinets have no ignore exemption; emitted mapped/group predictions there
  are false positives. Unmapped native categories are outside the evaluated vocabulary.
- AP50 is 101-point interpolated, score-ranked, one-to-one IoU ≥0.5 matching within each
  frame/class, pooled over the 60 frames. P/R and instance recall use score ≥0.30. No-GT
  classes have AP/recall N/A; no emitted operating detections gives precision N/A. N/A is
  distinct from zero. Macro AP averages **20 GT-positive classes**, including spotlight.
- Instance recall: a referenced physical object is found if matched in ≥30% of its labelled
  frames, with one opportunity per frame. Wilson 95% intervals use object counts, not box
  counts. **All spotlight IDs are excluded from object denominators**, including in lights.
  Spotlight AP/P/R and the per-frame table retain all 30 spotlight GT boxes. Some visible
  spots may be unlabelled; measured spotlight precision may underestimate true precision.
- Generic `Lamp` / `lamp` / `light` contributes to lights only; generic washer/dryer to
  appliances and laundry; generic cabinet/door to floor/decor; `stove` to appliances only.
  None gets a fine subtype match. Super-class matching permits within-group confusion and
  is a separate measurement, not evidence of fine-class coverage. `laundry` combines
  washing_machine + dryer; the owner labelled washer-dryer units as dryer.

AP intervals use **1,000 whole-object cluster resamples, seed 801**. Every reliable object's
entire track is assigned the same multiplicity across all its frames. Fixed ranked TP events
and GT counts receive that multiplicity. Unmatched FP events receive the mean multiplicity
of evaluated GT tracks visible in that frame; negative frames keep weight 1, retaining
background false positives. Matching/predictions are held fixed. This is an explicit weighted,
conditional within-home bootstrap, not independent-frame resampling or an across-home CI.
Replicates with no sampled GT for a class are omitted; valid counts are retained in results JSON.
Classes with one object can have degenerate AP intervals: those do not imply generalization
certainty. Wilson intervals remain wide. Spotlight and lights containing spotlight have no
physical-object AP CI because identities are unreliable; their point box AP is still reported.


## Candidate summary

Percent values throughout; intervals are 95%. `+A` uses Objects365 proposals and is measurement-only. `+clean` uses Apple Vision proposals.


| Candidate | Macro AP50 | Fine TP / FP / FN @0.30 | Fine instance recall [Wilson] | Ignored predictions discarded (all scores) |
| --- | --- | --- | --- | --- |
| A | 34.8 | 128/152/197 | 20/35 = 57.1 [40.9–72.0] | 38 |
| B1+A | 23.0 | 26/26/299 | 5/35 = 14.3 [6.3–29.4] | 23 |
| B1+clean | 8.7 | 7/10/318 | 0/35 = 0.0 [0.0–9.9] | 10 |
| B2+A | 4.2 | 14/61/311 | 0/35 = 0.0 [0.0–9.9] | 20 |
| B2+clean | 1.8 | 6/13/319 | 0/35 = 0.0 [0.0–9.9] | 10 |


Fine TP/FP counts exclude explicitly coarse outputs; their errors remain in the corresponding group tables. Ignore removals include all output labels. Macro AP has no combined identity-based CI because spotlight is included.


## Per-class box AP50 and object-bootstrap intervals

Each candidate cell is **AP50 [object-bootstrap 95% interval]**, in percent. Spotlight intervals are N/A by owner decision. GT counts exclude ignored boxes.


| Class | GT boxes | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- | --- |
| refrigerator | 13 | 100.0 [100.0–100.0] | 60.1 [60.1–64.8] | 10.6 [10.6–10.6] | 25.7 [25.7–27.8] | 1.1 [1.1–2.0] |
| oven | 9 | 33.7 [33.7–33.7] | 22.8 [22.8–22.8] | 22.8 [22.8–22.8] | 22.8 [22.8–22.8] | 11.4 [11.4–14.0] |
| hob | 8 | 47.0 [47.0–49.5] | 14.6 [14.6–15.1] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| range_hood | 11 | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| dishwasher | 12 | 43.3 [43.3–48.0] | 36.4 [36.4–39.7] | 25.7 [25.7–25.7] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| microwave | 0 | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] |
| washing_machine | 0 | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] |
| dryer | 3 | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 33.7 [33.7–33.7] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| air_conditioner | 5 | 80.2 [80.2–80.2] | 46.9 [46.9–51.4] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| chandelier | 16 | 0.0 [0.0–0.0] | 24.8 [0.0–27.5] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| pendant_light | 1 | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| spotlight | 30 | 0.0 [N/A] | 1.6 [N/A] | 2.8 [N/A] | 0.0 [N/A] | 0.0 [N/A] |
| floor_lamp | 0 | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] |
| table_lamp | 0 | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] | N/A [N/A] |
| painting_frame | 47 | 45.4 [30.1–54.6] | 30.9 [7.5–45.2] | 11.9 [0.0–21.4] | 19.2 [7.2–27.2] | 7.4 [0.0–13.6] |
| mirror | 7 | 81.7 [81.7–87.0] | 11.4 [11.4–28.1] | 1.4 [1.4–3.5] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| curtain | 39 | 0.0 [0.0–0.0] | 1.4 [0.0–3.5] | 5.6 [0.8–21.6] | 0.6 [0.0–1.5] | 5.1 [0.0–23.2] |
| rug | 54 | 87.8 [35.5–98.4] | 60.3 [25.2–68.3] | 1.9 [0.0–2.9] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| potted_plant | 18 | 70.1 [25.0–75.6] | 13.5 [10.6–42.9] | 6.6 [0.0–7.1] | 14.5 [0.0–15.8] | 5.9 [0.0–5.9] |
| tv_unit | 6 | 0.0 [0.0–0.0] | 33.2 [33.2–40.5] | 15.1 [15.1–16.3] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| television | 5 | 59.2 [59.2–75.2] | 23.1 [23.1–38.3] | 20.3 [20.3–25.0] | 0.6 [0.6–1.9] | 5.2 [5.2–11.9] |
| glass_door | 20 | 0.0 [0.0–0.0] | 6.4 [1.4–12.0] | 5.9 [0.0–6.9] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| radiator | 9 | 47.6 [37.0–66.3] | 30.9 [28.1–33.7] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |
| water_dispenser | 12 | 0.0 [0.0–0.0] | 41.6 [41.6–41.6] | 8.9 [8.9–8.9] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |


## Per-class precision / recall at 0.30

Each cell is **P / R (%)**. For zero-GT classes, any emitted operating predictions still count as FP; their precision is reported as 0.0 when present.


| Class | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- |
| refrigerator | 86.7 / 100.0 | 62.5 / 38.5 | 0.0 / 0.0 | 50.0 / 23.1 | N/A / 0.0 |
| oven | 50.0 / 33.3 | 100.0 / 11.1 | 100.0 / 11.1 | N/A / 0.0 | 0.0 / 0.0 |
| hob | 50.0 / 37.5 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| range_hood | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| dishwasher | 75.0 / 25.0 | 54.5 / 50.0 | 100.0 / 25.0 | N/A / 0.0 | N/A / 0.0 |
| microwave | 0.0 / N/A | N/A / N/A | N/A / N/A | N/A / N/A | N/A / N/A |
| washing_machine | N/A / N/A | 0.0 / N/A | N/A / N/A | N/A / N/A | N/A / N/A |
| dryer | N/A / 0.0 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| air_conditioner | 66.7 / 80.0 | 0.0 / 0.0 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 |
| chandelier | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| pendant_light | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| spotlight | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| floor_lamp | N/A / N/A | N/A / N/A | N/A / N/A | N/A / N/A | N/A / N/A |
| table_lamp | N/A / N/A | N/A / N/A | N/A / N/A | N/A / N/A | N/A / N/A |
| painting_frame | 27.1 / 61.7 | N/A / 0.0 | N/A / 0.0 | 50.0 / 17.0 | 50.0 / 8.5 |
| mirror | 23.1 / 85.7 | 16.7 / 14.3 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 |
| curtain | N/A / 0.0 | 0.0 / 0.0 | 50.0 / 2.6 | 2.1 / 2.6 | 20.0 / 5.1 |
| rug | 68.1 / 87.0 | 100.0 / 9.3 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 |
| potted_plant | 63.2 / 66.7 | N/A / 0.0 | N/A / 0.0 | 40.0 / 11.1 | N/A / 0.0 |
| tv_unit | N/A / 0.0 | N/A / 0.0 | 50.0 / 16.7 | N/A / 0.0 | N/A / 0.0 |
| television | 40.0 / 80.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| glass_door | N/A / 0.0 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |
| radiator | 80.0 / 44.4 | 50.0 / 33.3 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 |
| water_dispenser | N/A / 0.0 | 83.3 / 41.7 | 50.0 / 8.3 | N/A / 0.0 | N/A / 0.0 |


## Per-class instance recall

Each cell is **found / objects [Wilson 95% interval in %]**. Counts are independent physical objects across frames. Spotlight is deliberately omitted from instance calculations; absent classes remain N/A.


| Class | Objects | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- | --- |
| refrigerator | 1 | 1/1 [20.7–100.0] | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| oven | 1 | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| hob | 1 | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| range_hood | 1 | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| dishwasher | 1 | 0/1 [0.0–79.3] | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| microwave | 0 | N/A | N/A | N/A | N/A | N/A |
| washing_machine | 0 | N/A | N/A | N/A | N/A | N/A |
| dryer | 1 | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| air_conditioner | 1 | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| chandelier | 2 | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] |
| pendant_light | 1 | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| spotlight | Excluded | N/A | N/A | N/A | N/A | N/A |
| floor_lamp | 0 | N/A | N/A | N/A | N/A | N/A |
| table_lamp | 0 | N/A | N/A | N/A | N/A | N/A |
| painting_frame | 9 | 7/9 [45.3–93.7] | 0/9 [0.0–29.9] | 0/9 [0.0–29.9] | 0/9 [0.0–29.9] | 0/9 [0.0–29.9] |
| mirror | 1 | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| curtain | 3 | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] |
| rug | 3 | 3/3 [43.9–100.0] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] |
| potted_plant | 2 | 2/2 [34.2–100.0] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] |
| tv_unit | 1 | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| television | 1 | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |
| glass_door | 2 | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] |
| radiator | 2 | 2/2 [34.2–100.0] | 2/2 [34.2–100.0] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] | 0/2 [0.0–65.8] |
| water_dispenser | 1 | 0/1 [0.0–79.3] | 1/1 [20.7–100.0] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |


## Super-classes and laundry

Appliances include laundry, climate and water_dispenser; wall items include radiator. Floor/decor includes rug, potted_plant, tv_unit, television and glass_door. Laundry overlaps appliances and must not be added to the four group totals.

**AP50 [object-bootstrap 95% interval] (%)**:


| Group | GT boxes | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- | --- |
| appliances | 73 | 47.8 [25.9–75.1] | 31.2 [9.3–50.4] | 9.2 [2.0–17.3] | 12.8 [2.6–23.7] | 4.0 [0.3–9.2] |
| lights | 47 | 30.6 [N/A] | 18.3 [N/A] | 2.7 [N/A] | 1.8 [N/A] | 0.1 [N/A] |
| wall_items | 102 | 30.6 [10.6–54.3] | 8.5 [3.2–19.3] | 3.0 [0.4–9.2] | 10.9 [2.7–22.7] | 4.6 [0.0–12.7] |
| floor_decor | 103 | 52.5 [14.2–71.1] | 21.1 [10.4–30.4] | 3.4 [1.3–11.5] | 3.1 [1.1–17.1] | 0.8 [0.1–5.8] |
| laundry | 3 | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] | 33.7 [33.7–33.7] | 0.0 [0.0–0.0] | 0.0 [0.0–0.0] |


**Precision / recall @0.30 (%)**:


| Group | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- |
| appliances | 66.7 / 41.1 | 56.7 / 23.3 | 62.5 / 6.8 | 50.0 / 4.1 | 0.0 / 0.0 |
| lights | 32.6 / 29.8 | N/A / 0.0 | N/A / 0.0 | 14.3 / 2.1 | 0.0 / 0.0 |
| wall_items | 29.7 / 40.2 | 28.6 / 3.9 | 16.7 / 1.0 | 25.0 / 15.7 | 33.3 / 5.9 |
| floor_decor | 21.6 / 74.8 | 62.5 / 4.9 | 33.3 / 1.0 | 13.2 / 8.7 | 20.0 / 1.9 |
| laundry | 0.0 / 0.0 | 0.0 / 0.0 | N/A / 0.0 | N/A / 0.0 | N/A / 0.0 |


**Instance counts [Wilson 95% interval in %]**:


| Group | Reliable objects | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- | --- |
| appliances | 8 | 4/8 [21.5–78.5] | 3/8 [13.7–69.4] | 0/8 [0.0–32.4] | 0/8 [0.0–32.4] | 0/8 [0.0–32.4] |
| lights | 3 | 2/3 [20.8–93.9] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] | 0/3 [0.0–56.1] |
| wall_items | 15 | 10/15 [41.7–84.8] | 2/15 [3.7–37.9] | 0/15 [0.0–20.4] | 3/15 [7.0–45.2] | 0/15 [0.0–20.4] |
| floor_decor | 9 | 9/9 [70.1–100.0] | 0/9 [0.0–29.9] | 0/9 [0.0–29.9] | 1/9 [2.0–43.5] | 0/9 [0.0–29.9] |
| laundry | 1 | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] | 0/1 [0.0–79.3] |


Lights box metrics include spotlight; lights instance metrics cover only the three chandelier/pendant objects. Group instance totals can exceed fine instance totals because subtype confusions can match at group level.


## Proposal coverage and latency

Proposal recall is the fraction of GT boxes overlapped at IoU ≥0.5 by any retained proposal, ignoring classification and applying the same ignore rule. It bounds achievable box recall for these fixed boxes.


| Proposal source | Proposals across 60 frames | Covered / GT | Coverage % |
| --- | --- | --- | --- |
| A-proposals | 5390 | 225/325 | 69.2 |
| clean-proposals | 2587 | 51/325 | 15.7 |


| Class | A proposal coverage % | Clean proposal coverage % |
| --- | --- | --- |
| refrigerator | 100.0 | 15.4 |
| oven | 55.6 | 22.2 |
| hob | 62.5 | 0.0 |
| range_hood | 45.5 | 9.1 |
| dishwasher | 91.7 | 50.0 |
| microwave | N/A | N/A |
| washing_machine | N/A | N/A |
| dryer | 100.0 | 33.3 |
| air_conditioner | 100.0 | 0.0 |
| chandelier | 93.8 | 12.5 |
| pendant_light | 100.0 | 100.0 |
| spotlight | 13.3 | 6.7 |
| floor_lamp | N/A | N/A |
| table_lamp | N/A | N/A |
| painting_frame | 85.1 | 25.5 |
| mirror | 100.0 | 28.6 |
| curtain | 10.3 | 15.4 |
| rug | 92.6 | 7.4 |
| potted_plant | 100.0 | 11.1 |
| tv_unit | 100.0 | 33.3 |
| television | 100.0 | 60.0 |
| glass_door | 60.0 | 5.0 |
| radiator | 55.6 | 0.0 |
| water_dispenser | 91.7 | 16.7 |


Timing: two warm-up iterations, sequential candidate jobs, synchronized MPS around A/B1 measurements. B1 batches up to 32 crops; B2 classified all **7,977 crops in one Swift process**. Image-loader calls and model startup are outside timing windows. Native framework lazy decoding can still be charged internally. A includes processing, inference and NMS; B classifier stage includes crop generation, deskew, processing, inference and NMS. End-to-end B totals add measured per-frame proposal generation plus horizon cost; they are additive stage measurements, not an iPhone pipeline benchmark.


| Candidate | Mean ms/frame | Median ms/frame | P90 ms/frame | Classifier-stage median ms/frame | Mean crops/frame | Total timed s (60) |
| --- | --- | --- | --- | --- | --- | --- |
| A | 65.9 | 65.8 | 67.2 | — | — | 3.96 |
| B1+A | 1039.1 | 1049.9 | 1151.3 | 981.7 | 89.8 | 62.34 |
| B1+clean | 481.9 | 492.6 | 553.8 | 477.7 | 43.1 | 28.91 |
| B2+A | 1384.2 | 1288.1 | 2301.0 | 1217.3 | 89.8 | 83.05 |
| B2+clean | 578.9 | 478.0 | 990.6 | 463.5 | 43.1 | 34.73 |


Clean proposal stage median **11.99 ms**, horizon median **3.40 ms**. A-proposal cost reuses the A run. The M4 Pro/MPS batch measurements do not establish phone latency, thermal behavior, peak memory or energy use. Apple Vision's execution backend is platform-managed; no internal CPU-fallback audit is exposed. A/B1 reported zero MPS fallback warnings; normal CPU preprocessing is intentional.


## Spotlight per-frame box metrics

The owner reused identities across different spots, so no spotlight instance recall or object-bootstrap CI is shown. Each cell is **AP50 / P / R (%)** for that single frame. P/R use 0.30; AP uses ranked scores. Frames with zero labelled spots have AP/R N/A and still penalize emitted spots as FP. Some visible spots may be missing from labels. Frame numbers below refer to the original review-keyframe ordering, not every sampled frame.


| Review frame | GT spots | A | B1+A | B1+clean | B2+A | B2+clean |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 100.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 2 | 1 | 0.0 / N/A / 0.0 | 100.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 3 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 4 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 5 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 6 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 7 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 8 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 9 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 10 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 11 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 12 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 13 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 14 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 15 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 16 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 17 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 18 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 19 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 20 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 21 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 22 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 23 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 24 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 25 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 26 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 27 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 28 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 29 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 30 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 31 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 32 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 33 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 34 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 35 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 36 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 37 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 38 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 39 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 40 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 41 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 42 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 43 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 44 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 45 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 46 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 47 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 48 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 49 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 50 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 51 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 52 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 53 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 54 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 55 | 4 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 56 | 1 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 57 | 4 | 0.0 / N/A / 0.0 | 8.6 / N/A / 0.0 | 12.9 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 58 | 2 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |
| 59 | 0 | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A | N/A / N/A / N/A |
| 60 | 2 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 | 0.0 / N/A / 0.0 |


## Licences and phase-2 recommendation

[D-FINE's card](https://huggingface.co/ustc-community/dfine-medium-obj365) declares Apache-2.0
and identifies Objects365 training; [Objects365 terms](https://www.objects365.org/download.html)
restrict the dataset to academic use, with separate image rights. Under this task's policy,
**A and both A-proposal variants remain measurement-only**. Fine-tuning or converting these
weights does not establish a clean shipping path. Grounding DINO and OWLv2 remain offline
teachers under the review's same Objects365 restriction, despite their Apache card declarations;
Florence's card declares MIT. Teacher-produced suggestions required owner review, not model trust.

[SigLIP 2's card](https://huggingface.co/google/siglip2-base-patch16-224) declares Apache-2.0
and WebLI pretraining. Its weight licence is a viable route to evaluate, not a guarantee about
all underlying image rights. The 1,500,800,904-byte download includes both towers; a future
image-only Core ML conversion with precomputed text features may reduce packaging, but no
conversion size, quantization accuracy or phone performance was measured here.
Apple [classification](https://developer.apple.com/documentation/vision/vnclassifyimagerequest),
[saliency](https://developer.apple.com/documentation/vision/vngenerateobjectnessbasedsaliencyimagerequest)
and [rectangle detection](https://developer.apple.com/documentation/vision/vndetectrectanglesrequest)
are local proprietary platform APIs. There is no app-bundled classifier weight payload;
its system footprint and training provenance are not published in this measurement.
“Clean proposals” means this pipeline uses no downloaded Objects365 weights, not an independent
audit of Apple's training data. B2 used classifier revision **2**, macOS **27.0.1 (26A434)**.

**Recommendation: carry B1 with clean proposals into M8-01b as a research candidate, with a
proposal-quality gate; do not approve any measured candidate for production.** B1+clean has
higher fine macro AP50 than B2+clean (8.7% vs 1.8%) and offers all 24 explicit prompts, while
B2 lacks many required identifiers. Both clean paths find **0/35** reliable objects at the
pre-fixed operating rule. B1+clean has only **7/325** fine-class operating TP; lowering the
threshold on this home would be post-hoc tuning and was not done. B2's platform packaging
advantage does not compensate for its measured fine-class coverage/accuracy here.

The immediate bottleneck is localization: clean proposals cover **51/325 boxes (15.7%)**,
versus **225/325 (69.2%)** for A proposals. B1+A improves macro AP to 23.0% but still finds
only 5/35 objects, showing classification/score calibration also needs work after proposals.
A's 34.8% macro AP and 20/35 objects are a useful upper comparison, with unsupported fine
classes and many FP; it cannot be the production fallback. This is a failed accuracy gate
for the current clean box recipe, not a license to substitute A proposals.

M8-01b should first measure a licence-reviewed proposal alternative and/or RoomPlan surfaces
plus ARKit gravity, maintaining the same fixed evaluation protocol. Then measure the B1
image encoder/text-feature implementation on device (batch 1, memory, energy, thermal load),
with B2 retained as a platform comparison. Re-dump Vision identifiers/revision on the phone;
Mac behavior is not iPhone behavior. Use disjoint homes for any score calibration/threshold
selection and a frozen held-out evaluation; do not tune against this home's final table.
The overall go/no-go still requires at least **20 relevant instances and three homes**;
35 objects spread across 20 GT-positive classes in one home does not meet that requirement.

Stretch C was not trained. A clean checkpoint lineage, canonical class mapping, explicit
image-rights filtering, rare-class coverage and home-separated splits would be required for
COCO-only-initialized D-FINE-S or RF-DETR-N fine-tuning using owner/Open Images/LVIS boxes.
Annotation licences do not cover all image rights. The [official RF-DETR model table](https://github.com/roboflow/rf-detr#benchmarks)
lists Nano as Apache-2.0 and other sizes under PML; confirm the exact selected checkpoint,
backbone and data lineage before any future training. No stretch checkpoint was downloaded.

## Risks and limits

- One home and correlated views; no across-home evidence. Many classes have only one
  physical object. Four classes have no GT: microwave, washing_machine, floor_lamp,
  table_lamp. Zero AP/recall is different from those unmeasured classes.
- Spotlight identity is unusable; incomplete spot labelling can depress precision. Group
  lights AP includes these boxes, but its object interval is unavailable. Small ceiling
  fixtures also have poor proposal coverage, even for A.
- Rectangle/saliency proposals often miss required objects and can describe architectural
  parts rather than object extents. Normal doors, windows and cabinets remain FP when
  mapped/group outputs claim a required object; deleted teacher boxes were not turned into ignore.
- Generic native categories cannot establish lamp, laundry, TV cabinet, glass-door or cooking
  subtypes. Other frozen aliases (gas-only hob, fitted carpet vs rug, monitor vs television,
  pot/frame/wall-mounted/recessed qualifications) can produce subtype false positives.
- Scores from the detector, SigLIP and Vision are not calibrated to each other. The shared
  fixed 0.30 operating threshold is reproducible, but AP gains at lower scores do not imply
  usable operating recall. Phase-2 calibration needs separate data.
- HDR conversion, rotation/deskew interpolation, black padding, partial views and mirror
  reflections can affect accuracy. No human pixel review by Codex was used to diagnose them.
- Mac FP32/batched inference and downloaded model sizes do not establish iPhone Core ML
  compatibility, app size, memory, latency, heat or battery feasibility. No device build,
  app integration, 3D placement validation, backfill or training was performed.
- Bootstrap intervals condition on this home's object tracks, fixed predictions/matching and
  background FP exposure. They omit home-to-home variability and can be degenerate for one
  object; neither those intervals nor Wilson intervals certify production robustness.


## Reproduction and checks

Retained locally: frozen label snapshot/GT JSON, selected-frame manifest, protocol, candidate
prediction JSON, per-frame spotlight metrics, scalar timings, matching/bootstrap results,
model metadata, scripts and sanitized logs. No raw pixels or box arrays are in this report.
JSON-only evaluator and synthetic tests are in `M8-01a-scripts/`; they read a root path from
arguments and neither decode images nor access the network.

Commands used (each names its working directory):

```sh
cd /tmp/keyif-spike
.venv/bin/python scripts/metrics_prepare.py
swiftc -module-cache-path /tmp/keyif-spike/swift-cache scripts/metrics_vision_proposals.swift -o metrics-vision-proposals
swiftc -module-cache-path /tmp/keyif-spike/swift-cache scripts/metrics_vision_crops.swift -o metrics-vision-crops
.venv/bin/python scripts/run_candidates.py a
./metrics-vision-proposals metrics/frame-jobs.json predictions/clean-proposals-raw.json
.venv/bin/python scripts/run_candidates.py clean
.venv/bin/python scripts/run_candidates.py jobs_b2
.venv/bin/python scripts/run_candidates.py b1
./metrics-vision-crops metrics/vision-crop-jobs.json predictions/vision-crops-raw.json
.venv/bin/python scripts/run_candidates.py collect_b2
cd /Users/ulasctmac/projects/keyif-mobile
PYTHONDONTWRITEBYTECODE=1 /tmp/keyif-spike/.venv/bin/python docs/tasks/mobile/M8-01a-scripts/test_metrics.py
PYTHONDONTWRITEBYTECODE=1 /tmp/keyif-spike/.venv/bin/python docs/tasks/mobile/M8-01a-scripts/compute_metrics.py --root /tmp/keyif-spike
```

Inference commands are historical: after cleanup they cannot be rerun without re-extracting
private frames. The JSON-only metrics command remains rerunnable with retained local inputs.
Thresholds, mappings and selected set must not be changed for comparisons to this run.
12 synthetic evaluator tests passed (matching, duplicate FP, frame separation, ignored overlap
including IoU boundary, AP interpolation, no-GT FP, unreferenced objects, ≥30% track criterion,
Wilson intervals, whole-track bootstrap, preserved background FP, no spotlight identity CI).
Swift builds, Python compilation and final `git diff --check` passed. Every candidate output
contains exactly the selected 60 IDs, GT geometry is valid, and all model jobs completed.


## Cleanup and final state

After all inference, metrics and audits completed, the **300-frame sampled JPEG set** was deleted
with `/tmp/keyif-spike/frames`. No crop images had been written: both classifiers used
in-memory crops. An additional directory/file scan found no retained crop directories or
private image files outside the original-input location and public/synthetic caches.
The proof is `/tmp/keyif-spike/metrics/cleanup-proof.json`:

```text
/tmp/keyif-spike/frames: ABSENT
/tmp/keyif-spike/crops: ABSENT
additional crop directories: 0
remaining private work-image files: 0
original video: PRESENT
original labels: PRESENT
metrics backup: PRESENT
```

The immutable backup hash still matches the pre-inference hash. The live review page's
later autosaves advanced revision 2782 to 2795 and increased only cumulative timing;
all labels, boxes, inventory and review flags are identical to the measurement snapshot.
The effort values above refer to the snapshot at metrics start. No label file was rewritten
by measurement scripts. The original video and all label backups are retained; JSON
predictions/metrics remain local. The existing review server was not restarted or stopped;
its deleted frame URLs are no longer available. No commit was made.

