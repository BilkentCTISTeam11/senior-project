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

## 9. Architect review 2026-11-10 (APPROVE WITH CHANGES): binding amendments

These override sections 1–8 where they differ.

1. **Labels.**
   - The set becomes: `flat`, `stretch_membrane` (barrisol, gloss stretch), `suspended_grid`, `exposed`,
     `slat_baffle`, `wood_panel`, `coffered`, `beamed`, `vaulted_sloped`.
   - Write tie-break rules for: exposed vs slat or beamed; flat vs stretch; mixed ceilings, which take the
     dominant area.
   - Annotation guide with at least 5 reference images per class. Double-label 10% of the images and report
     Cohen's kappa.
   - `unknown` is not a trained class. A reject set (not a ceiling, dark, occluded) is used only for OOD
     testing.
2. **Aggregation.**
   - Calibrate with temperature scaling on validation.
   - Frame gating: blur, exposure, and pitch at least 50° above horizontal.
   - At least 5 gated frames from at least 2 positions.
   - Tune the thresholds on validation, not test. Report the abstention rate against accuracy.
   - `frames` counts the frames left after gating.
3. **Data and licence.**
   - Verify on the server whether OI has an image-level `Ceiling` label. OI will mostly supply `flat`.
   - Name a real source for each rare class (exposed, coffered, slat_baffle, stretch_membrane): licensed
     CC0/CC BY photos, commissioned photos, or business-site scans.
   - **Business-site scans are a blocker for `exposed`.**
   - Keep a licence manifest per image and an attribution file for CC BY images.
   - Renders make up at most 30% of any class and never appear in held-out data. Verify the CC0 claims.
   - Own-scan frames are not used until the owner decides; labellers only.
4. **Leakage.**
   - Freeze a hash-based group split (site, Flickr user, scene) before any training.
   - Run perceptual-hash dedup across the split.
   - Require a bootstrap CI lower bound ≥ 0.75 on macro-F1, or at least 100 held-out images per rare class.
   - Add an in-domain test set of at least 20 real upward phone frames per common class.
5. **Acceptance.** All of these must hold:
   - macro-F1 ≥ 0.80;
   - exposed-vs-flat recall ≥ 0.90;
   - exposed precision ≥ 0.85;
   - per-class F1 ≥ 0.65;
   - 5-frame aggregated in-domain accuracy ≥ 0.85;
   - ECE < 0.10;
   - an OOD pass-rate check.
6. **Core ML gate in C1a.**
   - Convert with coremltools (BSD-3; check transitive licences), fp16, 10 MB or less.
   - Parity with PyTorch on 200 images: top-1 agreement ≥ 99% and max probability delta < 0.02.
   - Measure latency on the lowest supported iPhone.
   - Preprocessing is baked into the model or recorded in `model.json`, and tested.
   - Choose between 224 and 320 by ablation. MobileNetV3-Large (torchvision) is the default.
7. **M9 contract.**
   - Add `schema_version`, the full ordered `labels`, `unknown_reason` (`low_confidence`, `margin` or
     `insufficient_frames`) and the aggregation parameters.
   - `ceiling_type` may be `unknown` or null.
   - `probabilities` covers all trained labels.
   - An unknown label string maps to `unknown` instead of crashing.
   - The stored type keeps the label and the model version.
   - Using corrections as a training signal needs consent and a privacy check.
8. **Code and GPU.**
   - A separate `ml/ceiling-cls` package. Copy the registry, ledger and `model.json` patterns; do not import
     detector internals.
   - Use the GPU only when it is idle, at low priority, with a memory cap. Never preempt detector or SF3D
     runs.
9. **Milestone 0 (go/no-go).** Before any training code:
   - a data audit with class counts per source;
   - confirmed sources for exposed, coffered, slat_baffle and stretch_membrane.

### 9.7a Mapping to the scene vocabulary (agreed with catalog-v2, CV2-23, 2026-11-10)

`scene.ceilingSystem` describes the ceiling's geometry. The finish is a ceiling surface product.

| C1 label | scene |
|---|---|
| flat | FLAT |
| suspended_grid | GRID (room height = grid face; default plenum 15 cm) |
| slat_baffle | SLAT; also clearly slatted lambri with gaps |
| coffered | COFFERED |
| exposed | EXPOSED. Members (BEAM, DUCT) only from C2. Keeps its colour; quick "Siyah (RAL 9005)" option, no auto-black. |
| beamed | FLAT + BEAM members |
| vaulted_sloped | room slope faces (LV-5e) |
| stretch_membrane | FLAT + `finishHint: 'STRETCH_MEMBRANE'` |
| wood_panel | FLAT + `finishHint: 'WOOD_PANEL'` |
| abstain | no proposal |

- The scan only proposes the result, as `room.ceilingCapture`. The user confirms it in the editor.
- The finish hints drive the tavan-kaplama suggestions (CV2-23 C9).
