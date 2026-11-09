# tools/m9-match (M9-1b2)

Offline Python features for the catalogue match: polite catalogue image job, SigLIP 2 / DINOv2 embeddings, dominant colour,
zero-shot material wrapper, size gates, brute-force cosine search and the model bake-off. Spec:
`docs/tasks/mobile/M9-1b-match-spec.md` (sections B, C3-C6, M9-1b2). No service, no writes to any database or bucket; the only
network call is the throttled fetch from `https://assets.renoda.app`, plus the Hugging Face weight download on the first `embed`.

All data lives outside the repo under `~/m9-match-data` (override: `M9_MATCH_DATA`): `images/` (cache, mode 700), `embeddings/<model>/`,
`features/images.jsonl`, `reports/`.

## Setup

```
cd tools/m9-match
uv venv --python 3.12 .venv   # or: python3 -m venv .venv   (tests also pass on the system Python 3.14.7)
.venv/bin/pip install -r requirements.txt            # tests, image job, colour, search of stored vectors
.venv/bin/pip install -r requirements-models.txt     # only to load SigLIP 2 / DINOv2
.venv/bin/python -m pytest -q
```

## Commands (all `python -m m9_match ...` from `tools/m9-match`)

```
# 1. dry run: counts, other-host skips, time estimate; fetches nothing, creates no directory
images --dry-run                                  # reads keyif_m9_catalog read-only (localhost:5432, keyif/keyif)
images --dry-run --source manifest --manifest list.jsonl
# 2. download (mapped-category products first; >= 0.35 s between requests; resumable: just rerun)
images [--limit 200] [--cache-dir DIR] [--interval 0.5]
# 3. embed the cached images (downloads the weights from Hugging Face on first use; mps if available, else cpu)
embed --model all|siglip2|dinov2 [--limit N] [--batch-size 16] [--revision HASH] [--device cpu]
# 4. colour + quality flags (+ material probabilities from the stored SigLIP 2 vectors)
features [--material] [--limit N]
# 5. search (a stored vector needs no model; --image loads the model)
search --model dinov2 --image-id <catalogue image id> [--category kanepe] -k 5
search --model siglip2 --image some.jpg -k 5
# 6. bake-off, report only: same-product top-1 over 200 sampled products (+ labelled pairs later)
bakeoff [--models all] [--n-products 200] [--pairs pairs.jsonl --crops-dir DIR]
# 7. delete the cached images after the test (embeddings and features stay)
images --purge-cache [--yes]
```

Manifest line: `{"image_id","product_id","url","sort_order","category_slug"}`. Pairs line: `{"crop","product_id","verdict":"aynı|same|farklı|...","category_slug"?}`.

Image job guarantees (tested with a fake fetcher): only `https://assets.renoda.app` (no other host, port or userinfo), one persistent
connection, interval clamped to >= 0.35 s, identifying User-Agent (`M9_USER_AGENT` to override), up to 5 attempts with 2/4/8/16 s backoff,
`Retry-After` honoured (capped at 300 s), 3xx and 4xx other than 408/429 recorded as missing (never re-requested), GIF/WebP/PNG/JPEG/AVIF accepted by magic bytes (an AVIF Pillow cannot open is `unsupported`, not `corrupt`), 10 consecutive failures stop the run, sha256 and size per file in
`images/index.jsonl`, cache refused inside the repo, `--purge-cache` only in a directory carrying the tool's marker file.

## Dependency licences

| Package | Pinned | Licence | Where |
|---|---|---|---|
| numpy | 2.5.4 | BSD-3-Clause (wheel bundles 0BSD/MIT/Zlib/CC0 parts) | core |
| Pillow | 13.0.0 | MIT-CMU (HPND-style, permissive) | core |
| pg8000 | 1.31.6 | BSD-3-Clause (pure Python; chosen over psycopg, which is LGPL) | core |
| pytest | 9.2.0 | MIT | core (tests) |
| torch | 2.15.0 | BSD-3-Clause | models |
| transformers | 5.22.2 | Apache-2.0 | models |
| safetensors | 0.8.0 | Apache-2.0 | models |
| huggingface_hub | 2.4.0 | Apache-2.0 | models |
| tokenizers | 0.23.3 | Apache-2.0 | models |
| sentencepiece | 0.2.3 | Apache-2.0 | models |
| protobuf | 7.36.2 | BSD-3-Clause | models |
| moderngl | 5.13.0 | MIT | gen multi-view texture (M9-1c2-b) |
| glcontext | 3.1.0 | MIT | moderngl backend |

No GPL/AGPL. Transitive dependencies of the models file (e.g. numpy, filelock, networkx, sympy BSD, jinja2 BSD, tqdm MPL-2.0/MIT, PyYAML MIT)
come from the pip resolver; re-run `pip-licenses` after installing them before anything is shipped. Model weights: see `MODELS.md`
(Apache-2.0 both). Nothing in this tool ships in the app.

## M9-1b4: offline match, label page, calibration

```
run --room <id> [--model siglip2] [-k 5]     # keyif_m9 + keyif_m9_catalog read-only, crops via loopback S3 GET (apps/api/.env), -> ~/m9-match-data/runs/<id>/report.json
review [--port 3520]                         # 127.0.0.1 only; Turkish page, no JS; labels append to ~/m9-match-data/labels/<id>.jsonl
calibrate --room <id> [--target 0.95]        # leave-one-object-out t1/m + Clopper-Pearson; report only (reports/calibration-<id>.json)
```
No `~/m9-match-data/thresholds.json` (`{"t1","m","version"}`) means every object is `ABSTAIN_UNCALIBRATED` with the ranked candidates and factors listed.
Material veto runs only when crop and product material probabilities are supplied (none are in v1 `run`). Calibration here is per room.

## M9-1c generation trial (`gen`, spec `docs/tasks/mobile/M9-1c-generation-trial-spec.md`)

```
gen plan   --room R [--subset id,id,id]       # read-only: DB SELECT; prints the 10 objects, the 3-model subset and the exact $ total
gen run    --room R [--only sam3d|trellis2|hunyuan] [--retry OBJ=ENDPOINT] --yes   # PAID; key from ~/.config/renoda/fal.env; ledger <data>/gen/ledger.jsonl
gen fit    --room R [--up OBJ=+Z] [--force]   # trimesh: floor/small-part removal, <=50k tris, yaw from bin + 90 deg snap, uniform scale, bottom-centre
gen place  --room R [--pick OBJ=sam3d ...] [--yaw OBJ=90]   # local keyif_m9 row + local MinIO asset bucket only; row backed up first
gen report --room R                           # table + totals; comparison page: `review`, then http://127.0.0.1:3520/gen/R
gen purge  --room R --yes                     # DELETE payloads/outputs on fal where the API allows
```
Extra deps (requirements.txt, offline tool only): trimesh (MIT), scipy (BSD), fast-simplification (MIT).

## Objaverse 1.0 trial (licensed open library, tier after the catalogue)

Owner-approved trial 2026-11-09. Offline; data under `~/m9-match-data/objaverse/` (hard cap 20 GB, the tool stops at 18 GB). Everything downloaded is
untrusted data: GLBs are parsed (never executed) by `glbinfo.py` in a separate `python -I` process, thumbnails are verified with Pillow.

```
objaverse meta                  # LVIS list, object paths, metadata shards of the kept categories (HF dataset allenai/objaverse, ~0.6 GB)
objaverse select                # category map (LVIS -> capture keys) + licence CC0/CC-BY + metadata prefilter -> candidates.jsonl, selection-report.json
objaverse thumbs [--limit N]    # 720 px Sketchfab thumbnails (polite: 3 workers, 0.25 s each, resumable)
objaverse embed                 # SigLIP 2 / DINOv2 vectors, same pinned revisions as ~/m9-match-data/embeddings/*/meta.json
objaverse score --room <id>     # keep-box and B groups of trial/<id>/plan.json: rank, fetch GLBs of the best, quality filters, final score -> scores-<id>.json
objaverse report --room <id>    # compare.html (crop, best catalogue candidate, top-3 Objaverse candidates)
```

Source and licences. Data: Hugging Face `allenai/objaverse` (card licence ODC-By 4.0; every object keeps its own Sketchfab licence, only `cc0` and `by`
pass, so NC/SA/ND/standard/editorial/unknown are dropped). Each kept object records uid, name, licence (slug + SPDX), author, author URL and the Sketchfab
source URL. The PyPI package `objaverse` 0.1.7 (Apache-2.0) is NOT installed: the dataset files are plain HTTPS downloads, which avoids its pandas/pyarrow/gputil/s3fs
dependencies. `trimesh` 5.2.0 (MIT) reads GLBs. Attribution for CC-BY models must be shown wherever a model is used.

Scoring is `trial/score.py` (category + appearance + colour + size; material not scored). Objaverse models have arbitrary units, so size is the box shape after the best
uniform rescale; the rescale factor needed is reported. Thumbnails are tight-cropped to the object (when the backdrop separates) and letterboxed before embedding.
