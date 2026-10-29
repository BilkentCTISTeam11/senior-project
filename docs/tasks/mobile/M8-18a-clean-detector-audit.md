# M8-18a — Clean detector: data and licence audit (no training, no image downloads)

Status: open. Docs and measurement only. Context:
- [M8-01a-results.md](M8-01a-results.md): no licence-clean candidate passed;
- decision 16 in [M8-00-plan.md](M8-00-plan.md): plan our own licence-clean detector, option C;
- the taxonomy draft `M8-03-taxonomy-draft.md` on the m8 branch.

**Owner (2026-10-12):** other homes will be recorded when needed, with consent, for testing and evaluation.

## Rules
- Download **annotation and metadata files only** (CSV / JSON / licence lists), **never images**, into
  `/tmp/keyif-clean-audit/`.
- Python via `uv` in `/tmp/keyif-clean-audit/.venv` (Python 3.12). Nothing installed into the repo or globally;
  every command names its directory.
- **Dev DB: read-only `SELECT` queries only** (product, category and asset counts). No writes, no migrations.
- No training, no model downloads beyond model cards and licence files.
- Repo changes: only `docs/tasks/mobile/M8-18a-results.md` and, optionally, small scripts under
  `docs/tasks/mobile/M8-18a-scripts/`.
- Do not commit and do not restart servers.

## Questions
1. **Licence-clean box counts per class.** Use our target classes: the 24 spike classes plus the high-value
   taxonomy keys (sofa, armchair, chair, table, bed, wardrobe, shelf, cabinet, kitchen units, toilet, sink,
   bathtub, shower, combi boiler, water heater, ceiling fan). For each:
   - **Open Images V7** (boxable classes, train/val/test): image and box counts. Count those whose image licence
     allows commercial use. OI images are listed as CC BY 2.0; confirm from the official image-ids / licence
     metadata and report the rule used.
   - **LVIS v1** (with COCO 2017 image licences from the COCO JSON `license` field): image and box counts, split
     by licence id. Commercial-OK means CC BY, CC BY-SA, "No known copyright restrictions" and US Government work.
     Exclude NC / ND.
   - Report a **class map** (official label names → our keys), and mark classes with fewer than 300 / 1,000
     commercial-OK boxes.
2. **Base checkpoint lineage.** For RF-DETR Nano / Small (Apache-2.0 sizes only), D-FINE-S / N **COCO-only**
   weights, RT-DETRv2-S COCO and YOLOX-S/Nano:
   - code licence, weight licence, backbone and its pretraining data (DINOv2 LVD-142M, ImageNet-1k/22k, …);
   - any Objects365 in the lineage;
   - verdict: OK / grey / no.
   Cite the official repos and model cards.
3. **Synthetic data supply.** From the dev DB, read-only: count VALIDATED 3D assets per catalogue category and map
   them to our keys. These are candidates for rendered training images. Note which target classes have no vendor
   models (white goods, AC, …).
4. **Compute and time estimate** for fine-tuning one model on the commercial-OK subset (+ synthetic): images,
   epochs, rough GPU-hours on an RTX 4090 / A100 and on the M4 Pro (MPS), from published training-speed figures.
   State the assumptions.
5. **Evaluation plan.** A held-out test from ≥ 3 real homes with ≥ 20 instances per class (the go/no-go rule). How
   many homes and minutes of video are realistically needed for the target classes, using the instance counts per
   home seen in the spike? Keep the privacy design of M8-01a: local processing, frames deleted, labels kept.

## Output
Write `docs/tasks/mobile/M8-18a-results.md` (English, tables) containing:
- the class-coverage table (OI and LVIS, commercial-OK counts);
- the lineage table;
- synthetic supply;
- compute and time;
- the evaluation-data plan;
- a recommended first training scope: classes and model;
- the open decisions for the owner (GPU location and budget, data collection).

Cite sources. Put the downloaded files' sizes and checksums in an appendix.
