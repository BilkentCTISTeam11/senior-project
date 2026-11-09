# DETECTOR-FOLDS-02 — Licence and provenance of the YOLOX-S COCO weights

Checked 2026-11-09 by web research only; nothing was downloaded at that point. The sha256 is filled in
after the download on ai-server.

## Asset

| Field | Value |
|---|---|
| File | `yolox_s.pth` |
| Source | https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.pth |
| Release | tag `0.1.1rc0`, published 2021-08-18 |
| Size | 72,089,125 bytes (GitHub API) |
| Official checksum | none published (README, release page, API digest null) |
| sha256 (computed on server) | `f55ded7181e1b0c13285c56e7790b8f0e8f8db590fe4edb37f0b7f345c913a30` (downloaded 2026-11-09 16:30 UTC to `~/renoda/weights/`, mode 600; size matches the API) |
| Reference quality | COCO val mAP50-95 40.5, 9.0M params, 26.8 GFLOPs (README model zoo) |

Do not use the legacy checkpoint
`Megvii-BaseDetection/storage/releases/download/0.0.1/yolox_s.pth`. It uses the old input normalisation
(0.1.1rc0 release notes).

## Licences

- **YOLOX code: Apache-2.0** (repo `LICENSE`). The pinned checkout 6ddff48 is the same repository.
- **Weights.** No separate weight licence or restriction is stated. They are release assets of the
  Apache-2.0 repository, so Apache-2.0 coverage is implied but not explicit.
- **COCO 2017.**
  - Annotations: CC BY 4.0 (secondary sources: Hugging Face dataset cards, vendor legal pages).
  - Images: Flickr content under per-image licences. The COCO consortium does not own the image
    copyright. Verify the primary terms at https://cocodataset.org/#termsofuse; the page did not render
    in research.
- **Model derivatives.** No authoritative statement on commercial use of models trained on COCO was
  found. Common industry practice treats such weights as commercially usable, with COCO attribution.
- **Comparison.** Ultralytics' AGPL/Enterprise terms concern its code, not COCO. They do not apply to
  YOLOX.

## Assessment

- **Risk is low** for the code and weight licence: Apache-2.0, with no weight restriction found.
- **Residual risk is low to moderate** for COCO image provenance: an unsettled area, with no primary
  statement on model derivatives.
- **The A/B is an internal experiment.** Shipping a COCO-initialised model needs the owner's explicit
  decision after reading this note. Record the weight sha256 and the COCO attribution in the asset
  register.

## Normalisation gate (spec 9.9)

Checked 2026-11-09 on the server: the pinned YOLOX 6ddff48 `preproc` pads with 114 and applies no mean/std, the same BGR 0–255 path as the trainer `letterbox` and the 0.1.1rc0 weights. No mismatch, so the gate passes.
