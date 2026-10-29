# M8-01a — Detection spike, phase 1: 2D accuracy on the Mac (no app code)

Status: open. Measurement only, like M7-04a. Read [M8-00-plan.md](M8-00-plan.md) (decisions 2, 8, 14, 15) and
[M8-research-report.md](M8-research-report.md) §3, §7, §8.

## Privacy rules (owner decision 8, non-negotiable)
- **Input:** the owner's walkthrough video `~/Downloads/IMG_0786.MOV` (1 file, about 167 MB; the owner's home). It
  is processed **only on this Mac**.
- **What never happens:**
  - Frames, crops and the video are never committed, uploaded or sent to any API.
  - They are never opened or viewed by you (Codex) or by any agent: no image-viewing tool, no base64 dumps into the
    conversation, no `open` on them.
  - Only scripts read the pixels.
- **Where files live:** all working files go under `/tmp/keyif-spike/` (frames in `/tmp/keyif-spike/frames/`).
  At the end, delete frames and crops. Keep only the label and prediction JSON and the metrics.
- **Model downloads** (Hugging Face) are fine; inference is local (MPS/CPU). No hosted inference APIs.
- **The owner checks labels** in a local web page served on `127.0.0.1` only.

## Rules
- Nothing inside the repo except the results doc and, optionally, small pure scripts under
  `docs/tasks/mobile/M8-01a-scripts/`. Those scripts read paths from arguments and contain no pixels.
- Python: `uv venv /tmp/keyif-spike/.venv --python 3.12`, then `uv pip install --python /tmp/keyif-spike/.venv …`.
  Never install into the repo or globally. No npm.
- Every command names its directory explicitly.
- Do not commit and do not restart servers.

## Classes (canonical keys, decision 14 + brief decision 2)
- **Kitchen appliances:** refrigerator, oven, hob/cooktop, range_hood, dishwasher, microwave, water_dispenser (su sebili).
- **Laundry:** washing_machine, dryer.
- **Climate:** air_conditioner.
- **Lights:** chandelier, pendant_light, recessed_spot, floor_lamp, table_lamp.
- **Wall items:** painting_frame, mirror, curtain, radiator (kalorifer; wall-mounted heating radiator).
- **Floor and decor:** rug, potted_plant, tv_unit, television, glass_door.

Map each candidate's labels onto these keys in one table in the results doc (e.g. Objects365 "Lamp" → floor_lamp /
table_lamp ambiguity; LVIS "chandelier"; Open Images "Curtain").

**Owner decision 2026-10-11:** add `radiator` and `water_dispenser` to the original 22 classes
(24 total). Append them after the existing classes without reordering the original vocabulary.
`radiator` belongs to wall items; `water_dispenser` belongs to appliances. Back up the owner's
started labels before migration. Preserve all existing objects, accepted/edited/deleted boxes
and reviewed flags. Pre-fill only the two new classes on the same 80 review keyframes, then
restart the private loopback review server and pause again for the owner to finish labels.

## Steps
1. **Frames.**
   - Extract about 300 frames, evenly spaced, skipping near-duplicates and blurry ones (variance of Laplacian), with
     PyAV or a tiny Swift AVFoundation CLI.
   - Downscale to 1280 px on the long side. Record the sample stride.
2. **Teacher pre-labels** (offline teachers, used only to propose labels):
   - Grounding DINO-B (Apache-2.0);
   - OWLv2 base/large (Apache-2.0);
   - Florence-2-large (MIT) open-vocabulary detection.

   Prompt them with the class list. Merge into candidate boxes with a consensus score. A box enters the review queue
   when the teachers disagree or the score is mid-range.
3. **Owner review page.**
   - A small local page (plain HTML + JS, served by `python -m http.server --bind 127.0.0.1`) shows one frame at a
     time with the proposed boxes.
   - The owner can accept, delete, relabel, or draw a missing box.
   - Keyboard shortcuts; progress saved to `/tmp/keyif-spike/labels.json` via a tiny local POST handler (stdlib
     `http.server`, 127.0.0.1 only).
   - Target: about 1 hour of owner time. Show only the disagreement frames, and say how many in the report.
4. **Candidates to measure** against the reviewed labels:
   - **A: D-FINE-M**, Objects365 weights. **Measurement baseline only**: the licence is grey (Objects365 is academic
     only).
   - **B: proposals + crop classification.** Proposals come from A's low-threshold boxes, and from simple geometric
     priors: the upper band of the frame → AC / range hood, ceiling area → chandelier / spots, lower band → rug.
     Classifiers to compare:
     - B1: SigLIP 2 B/16 zero-shot (Apache-2.0; text embeddings precomputed);
     - B2: Apple Vision `VNClassifyImageRequest` on crops, via a small Swift CLI on macOS. Dump its
       `supportedIdentifiers` and map them to our keys.
   - **C (stretch; skip if time is short):** note what fine-tuning a COCO-initialised D-FINE-S / RF-DETR-N on Open
     Images + LVIS would need. Do not train.
5. **Metrics.** Per class:
   - AP50, plus precision / recall at the operating threshold;
   - instance-level recall: an instance counts as detected when it is found in at least 30 % of the frames where it
     is labelled;
   - Wilson 95 % intervals.
   - Also report latency per frame on the M4 Pro (MPS) for A, B1 and B2, and model sizes.

   Call results from a single home **provisional** (the go/no-go needs at least 20 instances and at least 3 homes).
6. **Cleanup.** Delete `/tmp/keyif-spike/frames` and crops. Print a listing showing they are gone.

## Results doc
Write `docs/tasks/mobile/M8-01a-results.md` with:
- the class map;
- per-class tables for A, B1 and B2;
- latency and sizes;
- the licence notes;
- what the owner reviewed (frame and box counts, minutes);
- which candidate goes to phase 2 on the phone (M8-01b) and why;
- open risks.

No pixels or crops in the doc.

## Owner involvement
Pause and print clear instructions when the review page is ready: the URL on 127.0.0.1 and how to finish. Wait
until the owner says they are done before computing metrics.

## AI Engineer review (must follow; overrides anything above)

**Labelling design**
1. **Labels must be auditable.**
   - The owner fully labels about **80 keyframes**, spread across rooms and time segments: **every instance of all
     classes**, roughly 25–40 s per frame.
   - The teachers only pre-fill boxes.
   - An **"ignore"** flag covers mirror reflections, cut-off objects and doubtful cases (e.g. table vs floor lamp).
   - Run the models on all ~300 frames, but compute metrics **only on the labelled keyframes**.
2. **Instance identity.**
   - Before labelling, the owner writes an object list for the home in the page (about 10 min), e.g.
     `ac_living_1`, `fridge_1`.
   - Every box gets one of these ids from a dropdown.
   - Optional: SAM 2 (Apache-2.0, MPS) propagates the owner's first box per object, and the owner spot-checks.
3. **Owner time:** about 10 min for the object list + about 1 h for the keyframes. Print this estimate when the page
   is ready.

**Candidates**
4. **Licence-clean proposals for B.** Also report B with proposals that contain no Objects365: SAM 2 automatic masks
   and/or Apple Vision `VNGenerateObjectnessBasedSaliencyImageRequest` + `VNDetectRectanglesRequest`. Report B with
   A's boxes **and** with the clean proposals.
5. **Teacher licences.** Grounding DINO and OWLv2 have Apache code, but their weights saw Objects365 too. They are
   offline teachers only and never ship.
6. **Video rotation and HDR.**
   - Apply the iPhone rotation (PyAV 13+ `frame.rotation`, or `AVAssetImageGenerator` with
     `appliesPreferredTrackTransform`).
   - HDR/HLG → RGB may look washed out; note it.
   - If the sandbox cannot read `~/Downloads`, ask, and I will copy the video into `/tmp/keyif-spike/input/`.
7. **Class key:** use `spotlight` (not `recessed_spot`), as in decision 14.

**Models and tooling** (confirm each id before downloading; record the commit hashes)
8. **Model ids:**
   - `IDEA-Research/grounding-dino-base` (6–8 classes per prompt);
   - `google/owlv2-base-patch16-ensemble` (large optional);
   - `florence-community/Florence-2-large`, or `microsoft/Florence-2-large` with the `flash_attn` patch. Use
     `<CAPTION_TO_PHRASE_GROUNDING>` per class group. It has no scores, so the consensus votes on agreement (weighted
     box fusion with vote counts).
   - `ustc-community/dfine-medium-obj365` (transformers built-in);
   - `google/siglip2-base-patch16-224`: lower-case prompts, `padding="max_length", max_length=64`.
9. **Versions:** Python 3.12, torch ≥ 2.6, transformers ≥ 4.56, pinned in a lockfile under `/tmp/keyif-spike`. Use
   `PYTORCH_ENABLE_MPS_FALLBACK=1` and log every op that falls back to the CPU.
10. **Geometric priors:** drop fixed frame bands. Use per-frame ceiling / wall / floor segmentation for measurement
    (check its licence; measurement only) or horizon estimation. On the phone, ARKit gravity and RoomPlan surfaces
    replace this.

**Metrics**
11. **Metrics.**
    - Report super-classes (appliances, lights, wall items, floor/decor) as well as classes.
    - Fix the operating threshold **in advance**.
    - Put Wilson intervals on **object** counts, and use a bootstrap that resamples whole objects for AP.
    - Time with `torch.mps.synchronize()` after a warm-up.
    - The Swift CLI classifies all crops in one process.
    - Mac numbers are only for comparison; phase 2 re-checks Vision on the iPhone.

**Privacy and persistence**
12. **Persistence:** keep `labels.json` in `~/keyif-spike-private/` (outside the repo) and back it up after each
    save. `/tmp` can be cleared on reboot.
13. **More privacy rules:**
    - no browser automation or screenshots of the review page; test the page with synthetic placeholder images;
    - no Florence captioning, `<OD>` or other free text (captions would describe the home);
    - never print arrays or crops in logs or errors;
    - the local server serves only the frames folder and the label endpoint, on 127.0.0.1.
14. **Option C note.** RF-DETR is Apache-2.0 only for some sizes; check per model. Open Images and LVIS annotations
    are CC-BY 4.0, but their images carry mixed licences.

**Later owner decision, 2026-10-11:** the additive `radiator` / `water_dispenser` pre-fill
uses a two-class-only prompt group on the existing 80 keyframes, overriding the 6–8-class
prompt grouping for this addition. Do not rerun the original 22 classes or reset owner work.

## Owner review notes (2026-10-11, for the metrics step)
- The labels were reset at the owner's request after a misunderstanding about the inventory. The old file is backed
  up in `~/keyif-spike-private/backups/labels-before-owner-reset-*.json`.
- **Inventory entries with a wrong class and no boxes:** `television_1` (refrigerator) and `spotlight_2`
  (refrigerator). The owner re-added them as `television_1_v2` and `spotlight_2_v2`.
  - Exclude inventory entries that no box references from every metric.
  - Never count them as missed instances.
- **Boxes for objects outside the class list** (normal doors, windows mistaken for mirrors, cabinets) are deleted by
  the owner. A teacher or model box on them is a false positive.

## Owner decisions for the metrics step (2026-10-12)
1. **Labelled set: keyframes 1–60 only** (video 0.1–106.0 s). They cover the whole space; 61–80 (108–142 s) are
   revisits, by the owner's decision.
   - Compute every metric on the 60 completed frames only. Frames 61–80 are excluded completely; they are neither
     negatives nor missed objects.
   - The page's "Finish all review" is not required: treat labels revision ≥ the current one with frames 1–60
     `reviewed: true` as final. Back up `labels.json` first.
2. **Spotlights: box-level metrics only.** The spots look identical, and the owner used `spotlight_1` for spots in
   many different places. Skip instance-level recall for `spotlight`. Report per-frame AP50 / precision / recall,
   and flag that some visible spots may be unlabelled (precision may read low).
3. **Inventory entries no box references** (`television_1`, `spotlight_2`, `curtain_4`, and others) are excluded.
4. **Boxes with `origin: 'owner'`** are ground truth, the same as accepted teacher boxes. **Ignored boxes** are
   neither true nor false positives: detections that overlap them are discarded.
5. Washer-dryer units were labelled `dryer`; report `washing_machine` / `dryer` together as `laundry` too.
