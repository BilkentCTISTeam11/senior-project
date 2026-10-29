# M8-18d — detector training with an ignore-aware YOLOX loss

Status: spec 2026-10-17, architect review applied (same day), ready for Codex. Inputs: the export from
[M8-18c-part2-export.md](M8-18c-part2-export.md) (`~/renoda-veri/exports/<name>/`). Context:
[M8-18a-results.md](M8-18a-results.md), [M8-18b-training-box.md](M8-18b-training-box.md), decisions 17–19 in
[M8-00-plan.md](M8-00-plan.md).

## Goal
Train YOLOX-S from random initialisation (Apache-2.0, no pre-trained weights) on the 48-class export, with a loss that
never teaches "no object" where the labels are incomplete. First run: a **pilot** that proves the pipeline end to
end and shows which classes are learnable. Then a full run when more records are labelled. Evaluation uses
federated (LVIS-style) per-class AP. Real test homes do not exist yet; the test evaluator is built and exercised on
synthetic data.

## Facts verified (YOLOX at `~/renoda/YOLOX`, commit 6ddff48; export `pilot-2026-10b`)
- `YOLOXHead.get_losses` (`yolox/models/yolo_head.py:255–420`):
  - `loss_obj` is `BCEWithLogits` over **every anchor** with `obj_targets` = the foreground mask, so any anchor
    without an assigned ground truth is a negative (`:388`).
  - `loss_cls` is computed only on foreground anchors, with a one-hot target over all classes (`:391`), so at a
    positive anchor every other class gets target 0.
  - IoU and L1 losses use foreground anchors only.
  - Normalisation is by `num_fg`.
- `TrainTransform(max_labels=50)` pads labels to a fixed `[50, 5]` array (`data_augment.py:162,205`). Owner frames
  have up to ~100 boxes, so this spec replaces it with per-batch padding (below).
- Defaults (`yolox_base.py`): input 640, multiscale ±5×32, mosaic 1.0, mixup 1.0, rotation ±10°, shear ±2, 300 epochs,
  5 warm-up, 15 no-augmentation epochs, EMA on, eval every 10 epochs.
- `MosaicDetection` combines four source images with `random_affine` and optional mixup (`mosaicdetection.py`).
- `COCODataset` stores `annotations[index] = (label, image_size, resized_size, file_name)` and reads images relative
  to a directory; our export uses absolute `file_name`.
- GPU: RTX 4070 Ti 12 GB; synthetic benchmark 150–162 img/s at batch 8–32 (no data loading).
- Pilot export: train 10,205 images / 27,056 boxes; val 6,338 images (public only). 8 classes have no data
  (`hob, range_hood, dryer, pendant_light, kitchen_units, shower, combi_boiler, surface_spotlight`).
  Only **180 of 10,205** train images are exhaustive for all classes (all owner frames, one site); public images are
  exhaustive for 1–5 classes. Train has up to 86 ignore regions per image (val up to 266). 14 classes have fewer than
  20 train boxes; owner frames are 2.3 % of train images.
- YOLOX's `Trainer`/`preprocess` cannot carry masks: the prefetcher keeps only `(input, target)`
  (`data_prefetcher.py:25`), `trainer.py:101` casts targets to fp16, `yolox_base.py:252–253` rescales target
  columns, and `Trainer` writes to a relative `./YOLOX_outputs` and runs the COCO evaluator (`trainer.py:353`).
- Mosaic clips tile boxes only to the 2× canvas, not to the tile crop (`mosaicdetection.py:115–126`).
  `TrainTransform` drops boxes ≤ 1 px (`data_augment.py:192`), truncates at `max_labels` (`:206`), and when no box
  survives returns the unflipped original (`:196–200`); the no-box path skips flip and HSV (`:170–173`).
  `random_affine` clips but never filters boxes (`:105–107`). `get_aug_params` needs a float or 2-sequence
  (`:35–38`).
- SimOTA candidates are anchors within 1.5 strides of a ground-truth centre, using anchor centres
  `(shift + 0.5) × stride` (`yolo_head.py:522–541`); class targets are one-hot × IoU (`:356–358`).

## Design

### Where the code lives
`ml/detector-train/` (new, separate from `ml/detector-data/` so the data tool stays dependency-light):
- `pyproject.toml` + `uv.lock`: same torch/torchvision pins as `detector-data` (cu128 index on Linux). YOLOX is used as
  a **vendored, pinned source** from `~/renoda/YOLOX` via `sys.path` (Apache-2.0), never edited: the head is a
  subclass; mosaic, transform, collate and the training loop are our own code. New dependency: `nvidia-ml-py` (NVML,
  BSD) for GPU temperature.
- `src/renoda_train/`: `data.py`, `head.py`, `exp.py`, `evaluate.py`, `train.py`, `cli.py`.
- No network at train time (assert with the same socket guard as `renoda-data`). Runs only against exports inside
  `~/renoda-veri`; refuses `eval/` paths for training and refuses to run when the encrypted-root check fails.

### Data (`data.py`)
`ExportDataset` reads `train.json`/`val.json` (our COCO + extensions) and yields, per image:
`image` (BGR, read with `cv2.IMREAD_IGNORE_ORIENTATION` so stored pixels are used), `targets [N,5]` (class, x1,y1,x2,y2)
and **mask metadata**: `zones` and `ignores`.
- **Zone** = a rectangle of one source image inside the (possibly mosaic) training sample, with that source image's
  `exhaustive_category_ids` as a bit mask. A plain sample has one zone covering the image.
- **Ignore** = `{bbox [x1,y1,x2,y2], category_id | null}` from the source image's `ignore_regions` (`null` = all
  classes; internally encoded as −1 after the id → index map).
- Everything is carried through the same geometric transforms as the boxes.

### Augmentation (own mosaic and transform, not subclasses)
- Write our own mosaic and train transform (YOLOX's code is the reference, not reused), so boxes, zones and ignores
  follow exactly the same branch, flip and scaling.
- Mosaic **on**: each tile contributes a zone; tile boxes and ignores are clipped to the **tile rectangle**, not the
  canvas. Padding outside all tiles is an ignore zone (no negatives).
- Mixup **off**, `degrees = 0.0`, `shear = 0.0` (floats): only scale, translate, flip and HSV remain, so zones and
  ignores stay axis-aligned rectangles.
- A box that is dropped (side ≤ 2 px), truncated by the label cap, or less than 25 % visible after clipping becomes a
  class-specific ignore, never silently disappears.
- Labels, zones and ignores are separate float32 tensors, padded per batch by a custom collate (no fixed caps; log
  the maximum per epoch). Multiscale rescales them together with the images.
- Multiscale ±3×32 for the pilot.
- Assert the decoded image shape equals the JSON `height`/`width` (guards against EXIF and OI rotation).

### Loss (`head.py`, subclass of `YOLOXHead`)
Override `get_losses`; SimOTA assignment, IoU loss and L1 are unchanged (an anchor inside an ignore region may still
become foreground for a real box, which is correct). Anchor centre = `(shift + 0.5) × stride`, as in the assignment.
Masks use `torch.where`, never multiply-by-zero, so a NaN logit cannot leak into gradients.
1. **Objectness negatives.** An anchor that is not foreground contributes to `loss_obj` only if its centre is inside
   a zone whose exhaustive mask contains **all 48 classes** and outside every ignore region (any category).
   Foreground anchors always contribute. Anchors in ignore regions never contribute to `loss_obj`.
2. **Classification at foreground anchors.** Target is one-hot × IoU on `c` (as in YOLOX); output `k ≠ c`
   contributes only if `k` is in the exhaustive mask of the anchor's zone and the anchor is outside every
   class-specific ignore for `k`. (Stops "chair" punishing "armchair" where "armchair" is not exhaustive.)
2b. **Federated background negatives (main background signal).** At every non-foreground anchor outside all ignore
   regions, class output `k` gets target 0 when `k` is in the zone's exhaustive set **and the anchor centre is not
   inside a ground-truth box of class `k`** (SimOTA assigns only a few anchors per object; the unassigned anchors on
   the object must not be told "not `k`"). Public images are exhaustive for 1–5 classes, so they suppress those classes
   on their background; owner frames suppress all classes.
   **Scale:** this term sums over up to 48 classes per anchor, so unweighted it would be up to ~48× the objectness
   loss on owner frames and would dominate. Use `loss_bg = bg_cls_weight × Σ / num_fg` with
   `bg_cls_weight = 1 / num_classes` by default (so at initialisation it is about the size of the objectness term),
   configurable, logged separately from `loss_cls` and `loss_obj`.
3. Normalise by `num_fg` as before. Log, per step and aggregated per epoch: fraction of anchors masked out of
   objectness, fraction of class outputs masked, `num_fg`.
4. **Consequence (documented):** objectness negatives come only from fully exhaustive zones (owner frames), so
   objectness may stay high on backgrounds; per-class background suppression comes from rule 2b. The pilot evaluates
   both score definitions, `obj × cls` and `cls` alone, and records which one wins.
5. Unit tests (CPU, synthetic tensors) must show: gradient is exactly zero on masked anchors and masked class
   outputs; with all-exhaustive zones and no ignores, the objectness and foreground-class terms equal YOLOX's original
   `get_losses` (oracle) and rule 2b adds only the documented background-class term; mosaic keeps boxes, zones and
   ignores consistent through every branch (including the no-box fallback and flips).
6. **Sampling:** repeat-factor sampling by class frequency (LVIS-style, threshold 0.001 of images, fixed seed),
   logged per epoch, so scarce owner-only classes are seen.

### Experiment and training loop (`exp.py`, `train.py`)
Our own small training loop (no YOLOX `Trainer`, `preprocess` or prefetcher). It reuses the YOLOX model
(`depth=0.33, width=0.50`, `num_classes=48`), `get_optimizer`, `LRScheduler` and `ModelEMA`; fp16 autocast with a
GradScaler (targets/masks stay float32); SGD momentum 0.9. Tensorboard/wandb off. Category ids 1..48 map to head
indices 0..47 by the export's `categories` order; the same map applies to `exhaustive_category_ids` and ignore
`category_id` (`null` = all classes).
- **Pilot:** 40 epochs, batch 24, `basic_lr_per_img = 0.01/64`, 3 warm-up epochs, last 5 epochs without mosaic,
  `eval_interval = 5`, wall-clock cap **3 h**. Expect ~60–100 img/s (~2–2.5 h). After epoch 1, project the total
  time; if it exceeds the cap, stop with a status rather than truncating the schedule mid-cosine.
  Success criterion: pipeline works, finite losses, AP50 > 0 for several common classes. Not quality.
- **Full:** 150 epochs, same otherwise, wall-clock cap **40 h**.
- **Stops:** wall-clock cap, projected overrun after epoch 1, NaN/inf loss (3 consecutive steps), GPU temperature
  above 85 °C for 5 min (NVML), free space on the root below 20 GB, the export missing or listed in
  `forgotten.jsonl` (checked each epoch). A stop writes a checkpoint and `runs/<id>/status.json`.
- Checkpoints, logs and `output_dir` live in `~/renoda-veri/runs/<run_id>/`. A `runs/<id>/.active` PID lock exists
  while running. **Small change in `ml/detector-data`** (in scope for this task): `forget` refuses
  (`ActiveRun`) while an active run's ledger row lists the code; stale locks (dead PID) are ignored.
- **Ledger:** at start, under `pipeline_lock`, append one row to `ledger/runs.jsonl`:
  `{run_id, export, codes, site_ids, video_sha256 (copied from the export's ledger row), config_sha256,
  classes_sha256, git_commit, seed, created_at}` so `forget` taints it and `heldout_check` protects its sites. Never
  rewrite the ledger mid-run; status and stop times go to `status.json`.
- **Checkpoints** store raw model, EMA, optimizer, scaler, RNG states and cumulative wall-clock separately. Resume
  works at epoch granularity (not bitwise deterministic with `cudnn.benchmark`).
- `runs/<id>/model.json` records the preprocessing and output contract for Core ML later: BGR 0–255, no
  normalisation, letterbox with 114 padding bottom-right, input size, class-order SHA-256, 48 outputs, the chosen
  score definition (`obj × cls` or `cls`).
- Start with `PrivateRoot.startup()` and `offline()`. Seeds fixed (`torch`, `numpy`, `random`, workers).
- Data loader: 12 workers, `pin_memory`, no RAM caching in the pilot.

### Evaluation (`evaluate.py`) — federated, LVIS-style
For each class `c` and split:
- Only images with `c ∈ exhaustive_category_ids` count for `c`; detections of `c` on other images are ignored.
- Class-aware NMS (IoU 0.65), `test_conf = 0.01`, at most 300 detections per image.
- Match detections to ground truth first (IoU ≥ 0.5). An unmatched detection of `c` is ignored (neither TP nor FP)
  if its intersection with an ignore region of category `c` or `null`, divided by the detection's area, is ≥ 0.5.
  Ignores of other classes do not suppress `c`.
- AP50 (101-point interpolation) per class, plus precision and recall at a fixed score threshold (0.30) and at the
  best-F1 threshold, with Wilson 95 % intervals for precision/recall and a bootstrap over **images** for AP50.
  The best-F1 threshold is a diagnostic only, never tuned on the split being reported.
  Report box counts and images per class. A class with no exhaustive images in the split is `no-eval` (not AP 0) and
  left out of the mean; a class with fewer than 20 boxes is `insufficient`. Site rules (≥ 3 sites, bootstrap by site)
  apply to home splits only.
- Split reporting: `public-val` (domain: web photos) and, when present, `calibration` and `test` (home domain).
  The pilot has public-val only, so **no gate is judged on it**; the pilot report says so.
- Output `metrics.json` (counts and metrics only) and a Markdown table. No image paths in the output.
- `renoda-train evaluate --run <id> --split eval/<name>` is the only reader of `eval/` sets and writes into
  `~/renoda-veri/runs/<id>/eval-<name>/`.

### CLI
```
renoda-train fit --export pilot-2026-10b --profile pilot [--resume]
renoda-train evaluate --run <run_id> --split val|eval/<name>
renoda-train status
```
All output is counts-only; tmux on the server runs `fit`. The orchestrator starts runs; the owner is asked before a
run longer than 3 h.

## Privacy
- Frames, boxes and model checkpoints stay inside `~/renoda-veri`. No agent opens images or prints box contents.
- A model trained on an export is `tainted` for `forget`: `data.forget` taints runs that list the code; add a test
  with a real run row. **Owner decision (2026-10-17, option C): tainted runs are kept, not deleted. A run tainted only by a forgotten store (`M…`) may still be converted and shipped until the next retrain; a run tainted by a forgotten home (`E…`) is never converted or shipped unless the KVKK review allows it.** `forget` deletes videos, frames, labels and
  exports as today and marks runs tainted; checkpoints stay in `runs/<id>/`. `renoda-train` has no conversion command; any
  future conversion tool must check the ledger and the forgotten codes, applying option C (store-only taint →
  allowed until the next retrain; any home taint → blocked). The consent promise covers videos and frames, not weights. Open legal question for the KVKK
  review: whether erasure of a home must also remove models trained on it (if yes, switch to deletion).
- No weights leave the machine in this task (no conversion, no upload).

## Tests
- CPU unit tests for the loss (oracle comparison, masked gradients), mosaic zone/ignore transforms, dataset loading
  from a synthetic export (with an EXIF-rotated JPEG that must be read unrotated), the evaluator (hand-computed AP on
  tiny cases, ignore handling, exhaustive filtering, Wilson/bootstrap determinism), the stop conditions with fake
  clocks, and the socket guard.
- A 2-epoch smoke run on a tiny synthetic export on the GPU server (the orchestrator runs it): finite losses, a
  checkpoint, `metrics.json`.

## Verification (report all)
- In `ml/detector-train`: `uv sync --frozen`, `uv run pytest -q`, `uv run ruff check`.
- Server smoke run (orchestrator), then the pilot run.

## Out of scope
- Core ML conversion, on-device latency, the app integration (M8-01b, M8-09).
- Pre-trained or distilled weights; teacher models in training.
- Synthetic renders; D-FINE; hyper-parameter search.

## Pilot result — 2026-10-17

Run `yolox-pilot-2026-10b-pilot-fixed640` (commit `4f1ec78`), export `pilot-2026-10b`
(train 10,205 images / 27,056 boxes; val 6,338 public images / 16,382 boxes).

- Completed 40 epochs, 17,040 steps, 3,722 s wall clock (~71 img/s at fixed 640,
  cuDNN autotune on). Zero evaluation failures, zero non-finite rows.
- Loss 10.2 → 4.8. Chosen score `obj_cls` (`cls` within ±0.01 AP50 on every class).
- Full federated evaluation on public val: 23 classes `ok`, 4 `insufficient`, 21 `no-eval`.
  Mean AP50 over `ok` classes ≈ 0.24. Best: washing_machine 0.64, microwave 0.53,
  bed 0.45, refrigerator 0.38, oven 0.37, wardrobe 0.34, toilet 0.32. Weakest: air_conditioner
  0.01, shelf 0.02, potted_plant 0.03, chair 0.09, table 0.09, cabinet 0.09.
- Success criterion (pipeline works, finite losses, AP50 > 0 for several common classes) met.
  Not judged for quality: public val does not establish home-domain quality, and no store or
  home test records exist yet.
