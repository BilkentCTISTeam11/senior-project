# CEILING-C1 — Ceiling-type classifier

Owner approval: 2026-11-10. This spec implements `DETECTOR-CLASSES-03-expansion-plan.md` section 5, phase C1.
Status: draft for architect review.

## 1. Goal

When the user scans a room, classify its ceiling so the app can offer type-appropriate ceiling options. A
wrong guess must be cheap to fix: the user always confirms the type.

| label | visual definition | app effect (M9 / catalog-v2 editor) |
|---|---|---|
| `flat` | finished plaster or gypsum, flat or with simple coves | current flow |
| `suspended_grid` | T-bar grid with 600×600 or 600×1200 tiles | 60×60 tile finishes; troffer, LED panel and spot positions snap to the grid |
| `exposed` | no finished ceiling; slab, beams, ducts and pipes visible, often painted dark | no flat ceiling plane; ceiling paint (including black); lights hung from beams or rails |
| `slat_baffle` | parallel timber or metal slats, or vertical baffles | baffle finish; linear lights aligned with the slats |
| `coffered` | recessed panels between deep beams | beam lines used to place lights |
| `beamed_sloped` | sloped or visible timber beams (loft, attic) | beam lines; warning before placing flat finishes |
| `unknown` | not enough evidence | ask the user |

## 2. Model

- **Architecture:** MobileNetV3-Large or EfficientNet-Lite0 image classifier with ImageNet-pretrained weights.
  - Licence: Apache-2.0 or BSD only. torchvision weights are BSD-3. Record the source and sha256 as in
    FOLDS-02.
  - No AGPL dependencies (no Ultralytics).
- **Input:** 224×224 or 320×320 RGB, from frames pointing up (device pitch from ARKit). The input
  normalisation is recorded in `model.json`.
- **Output:** a softmax over the 7 labels.
- **App aggregation:**
  - Average the log-probabilities over at least 5 upward frames.
  - Show the result if the top class probability is at least 0.6 and the gap to the second is at least 0.2.
    Otherwise show `unknown`.
  - The user confirms or changes the type in one tap.
- **Geometry features (optional, phase C1b):** from the ARKit mesh faces classified `ceiling`:
  - plane-fit RMS residual;
  - hole ratio (black ceilings absorb LiDAR);
  - the ratio of ceiling height variance to room size.
  
  These are fused late, as a small logistic layer on top of the classifier output. They are not part of C1a.
- **Core ML export:** Core ML `mlpackage` with fp16 weights and a target size of 10 MB or less. Use the same
  conversion path as the detector (the Core ML spec is pending).

## 3. Data

- **Sources** (licence-clean only):
  1. Open Images V7 images from the commercial image sets (CC BY 2.0 subset), selected by indoor and ceiling
     labels. Example image-level classes: `Ceiling`, if present in the class-descriptions file; otherwise
     select by indoor scene labels and filter manually. Verify on the server before writing the fetch config.
  2. Upward frames from our own store scans (M01–M60). The 65-class review exception does not cover viewing
     frames for this task, so labelling them needs owner approval or labellers. **Open decision.**
  3. Blender renders of each ceiling type (CC0 assets) to balance the rare types (`coffered`, `slat_baffle`).
     Record the asset licences.
  4. Business-site scans as they arrive (see the era8 data collection).
- **Labelling:** image-level, one label per image. The tool is a simple review page on ai-server; public
  images may be shown in it because they are not owner training data.
- **Target size:** at least 300 images per class for training, and at least 50 per class held out by source
  site or Flickr user, not by image.
- **No research-only data:** ADE20K, SUN RGB-D, ScanNet and Structured3D are excluded.

## 4. Evaluation

- Macro-F1 and a per-class confusion matrix on the held-out set.
- Accuracy after aggregation over the 5 frames, simulated by grouping held-out images by site.
- **Acceptance:** macro-F1 ≥ 0.80. `exposed` vs `flat` must have recall ≥ 0.90, because that pair changes
  the most app behaviour.

## 5. Output contract for M9

```json
{"ceiling_type": "exposed", "probabilities": {"flat": 0.05, "suspended_grid": 0.03, "exposed": 0.86,
 "slat_baffle": 0.02, "coffered": 0.02, "beamed_sloped": 0.02}, "frames": 7, "confirmed_by_user": false,
 "model": {"name": "ceiling-type-c1", "sha256": "...", "labels_sha256": "..."}}
```

- The label order is fixed and versioned (`labels_sha256`).
- `unknown` is set by the aggregation rule, never by the model.
- The scene stores the confirmed type on the room.
- The catalog-v2 editor owns the finishes per type. M9 owns capture and confirmation.

## 6. Code location

- New package `ml/ceiling-cls` in this repository, mirroring the `detector-train` layout: offline, pinned
  weights registry, ledger, `model.json`.
- Training runs on ai-server, on GPU, in a slot shared with the detector and SF3D.

## 7. Phases

1. **C1a:**
   - the data fetch and labelling page;
   - train;
   - evaluate;
   - Core ML export;
   - contract handed to M9.
2. **C1b:** geometry features, after M9 exposes the mesh statistics.
3. **C2/C3** (detector duct and beam classes, segmentation): separate specs.

## 8. Open decisions

- Whether to label upward frames from M01–M60. This needs frame viewing outside the era7 exception.
- Whether a business-site scan budget can come before C1a training. Without it, `exposed` relies on web
  images and renders.
