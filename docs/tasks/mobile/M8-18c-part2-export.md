# M8-18c Part 2 — training export (owner labels + public pool)

Status: spec 2026-10-17, architect review applied (same day), ready for Codex. Context:
- [M8-18c-labelling-pipeline.md](M8-18c-labelling-pipeline.md) §"Part 2" (the earlier outline this spec replaces);
- [M8-18a-results.md](M8-18a-results.md) (licence filters, first scope);
- [M8-18b-training-box.md](M8-18b-training-box.md) (server layout);
- [M8-18c-codex-to-claude-handoff-20261017.md](M8-18c-codex-to-claude-handoff-20261017.md) (operational rules);
- [M8-00-plan.md](M8-00-plan.md) decisions 17–19 and 21.

## Goal
Produce a reproducible detector training dataset on `ai-server` from:
1. the owner's reviewed store and home frames (`~/renoda-veri/homes/<CODE>/labels.json`);
2. the commercial-OK public pool (`~/renoda/data/public`, 120,416 images).

The export feeds M8-18d (YOLOX with an ignore-aware loss). The first use is a **short pilot run** that proves the
pipeline end to end; the full run follows when more stores are labelled. Test homes do not exist yet; the test-export
path is built and tested synthetically but has no real input today.

## Facts verified on 2026-10-17 (server, counts only; regenerate at run time)
- Finished human reviews: M01 59/59, M02 60/60, M11 60/60, M12 60/60. About 3,005 accepted non-ignored boxes and
  140 ignored; 0 frame ignore regions. Origins: owner ~58 %, teacher ~32 %, teacher-corrected ~10 % (the legal
  fallback would drop ~42 % of boxes).
- 61 codes (M01–M60 stores at site `erkanlar-ayvali`, E01 a home at its own site); every role is `train`.
- Frames carry `reviewed: true` but **`exhaustive: false`** everywhere. The "Frame fully labelled" button sets
  `reviewed` and writes empty `pending_classes`.
- `frames.json` keys: `frames, keyframes, metadata`; each frame: `file, height, id, sharpness, time_s, video_sha256,
  width`. Frame ids are unique only within a home.
- `classes.json`: 48 classes; served by every review server started after **2026-10-14T08:14:19Z** (file mtime).
  `class-map.json` maps only the first 40 keys to OI/LVIS; 13 of those 40 and all 8 added keys have no public source.
- Backups: M02, M11, M12 keep their full history (revision-0 backup at 2026-10-14T08:15Z). M01's early history was
  pruned by the 60-backup cap; its earliest kept backup (revision 3211) already has 58 of 59 frames reviewed.
- Public manifest rows differ by source:
  - OI: `source, split, id, url, licence, author, author_url, original_url, title, rotation, classes`;
  - LVIS: `source, split, id, url, licence, licence_name, coco_licence_id, flickr_id, flickr_url, classes`.
- OI box CSV columns are normalised `XMin, XMax, YMin, YMax` plus `IsGroupOf, IsDepiction, IsInside, …`;
  `OriginalMD5` is in `oi-*-images.csv` only. LVIS boxes are pixel `[x, y, w, h]`; LVIS has **no** `iscrowd` field.
  LVIS images carry `neg_category_ids`, `not_exhaustive_category_ids`, `flickr_url`.
- Absent public metadata: OI human-verified image-level labels and the OI class hierarchy JSON.

## Commands
All commands run offline except `public fetch-meta`. They use `PrivateRoot`, `offline()`, `pipeline_lock` and the
counts-only output conventions in `cli.py`. No command prints file names, boxes, consent values or pixels. New
modules: `src/renoda_data/public_meta.py`, `src/renoda_data/export.py`.

### `renoda-data public fetch-meta`
- Network allowed only here. Downloads into `~/renoda/data/public/meta/downloads/` (public area):
  - OI v5 `{train,validation,test}-annotations-human-imagelabels-boxable.csv` (human-verified only; never
    `*machine-imagelabels*`); every mapped OI label is boxable, so these are sufficient;
  - `bbox_labels_600_hierarchy.json`.
- URLs are module constants. Append rows to `meta/results/download-manifest.json` with the existing keys
  `bytes, file, mime, sha256, url`. Resumable; write to `.part`, rename on success.

### `renoda-data public prepare <config>` (cache, no pipeline lock)
Parses public metadata, applies selection and computes dHash for the selected public images into
`~/renoda/data/public/cache/<config-sha>/` (public area; contains only public data). Re-used by `export`.

### `renoda-data export <name> --config <yaml>`
1. Requires the public cache for this config (runs `prepare` first if missing; outside the lock).
2. Builds in `~/renoda-veri/.tmp/export-<name>/`.
3. Takes the pipeline lock **only** for: the owner snapshot, leak checks, writing `export.json`, the ledger row and
   the final `os.rename` into `~/renoda-veri/exports/<name>/`. Re-checks `ledger/forgotten.jsonl` just before the
   rename. Refuses an existing name.
4. **Never** calls `clear_review_lock` or constructs `review_server.Store` (that raises `ReviewLocked` on running
   servers and rotates tokens). Reads each `labels.json` once, requires `labels.finished == true`, asserts no
   `pending_boxes` and only empty `pending_classes`, and records per code: revision, `saved_at`, file SHA-256.

### `renoda-data export-test <name> --config <yaml>`
Writes `~/renoda-veri/eval/<name>/` from homes with role `test` only, using `data.heldout_check` against the ledger.
A training config can never name an `eval/` path (the M8-18d loader asserts this too). Same format as `export`, plus
physical `instance_id` on annotations.

## Config (YAML, committed under `ml/detector-data/configs/`)
```yaml
classes: [sofa, armchair, chair, table, bed, ...]   # training class list; order = category ids 1..N
owner:
  codes: all-finished          # or an explicit list
  val_codes: []                # optional store codes moved to val (see "Validation")
  m01_all_frames_rechecked: false   # owner statement, see "Exhaustive classes"
public:
  manifest: ~/renoda/data/public/manifest.jsonl
  train_total_cap: 40000
  train_per_class_cap: 6000
  seed: 20261017
exclude_origins: []            # legal fallback: [teacher, teacher-corrected]
min_box_px: 4                  # boxes thinner than this become ignore regions
```
Two configs ship: `configs/pilot-2026-10.yaml` (all 48 classes, all finished owner records, public train cap
10,000) and `configs/full.yaml` (cap 40,000). Caps apply to train only. Classes not in `classes` are never negatives.

## Output format
COCO-style JSON per split (`train.json`, `val.json`) plus extension fields the M8-18d loader reads:
- `images[]`: `id`, `file_name` (absolute path; no copies or symlinks), `width`, `height`, `source`
  (`owner` | `openimages` | `lvis`), `code`, `site_id`, `frame_id` (owner only), `exhaustive_category_ids`,
  `ignore_regions`: list of `{"bbox": [x1, y1, x2, y2], "category_id": int | null}` (null = all classes).
- `annotations[]`: `id`, `image_id`, `category_id`, `bbox` `[x, y, w, h]`, `area`, `iscrowd: 0`, `origin`
  (`teacher` | `teacher-corrected` | `owner` | `public`), `background` (bool; owner IDs starting `arka_`),
  `instance_id` (owner; required and physical only in `export-test`).
- `categories[]`: `id` (1..N), `name`.
- `export.json`: `codes` (split → list of codes; `forget` reads this key), config SHA-256, class list SHA-256, class
  era used, git commit of `ml/detector-data`, seed, per-code revision/`saved_at`/SHA-256 and exhaustive decision,
  per-class box counts per split and source, image counts, dropped counts (rotation, EXIF, near-duplicates, Flickr
  groups), `related` class lists used, `tainted` flags.
- `ATTRIBUTION.csv`: `image_id, source, split, licence, author, author_url, original_url, title`. For LVIS rows:
  `licence` from `licence`/`licence_name`, `original_url` = `flickr_url`, `author`/`author_url`/`title` empty.
- `NOTICE.txt`: OI and LVIS annotations are CC BY 4.0; images keep their own licences (listed in `ATTRIBUTION.csv`).
- `stats.json`: counts only.

## Owner records
- Records with `labels.finished == true`; frames with `reviewed == true`.
- Positives: `accepted && !ignore`, class in config, origin not in `exclude_origins`, both sides ≥ `min_box_px`; clamp
  to the image, drop zero area.
- `ignore_regions` with the box's class: `ignore == true` boxes; accepted boxes removed by `exclude_origins` or below
  `min_box_px`. With `category_id: null`: frame `ignore_regions`; accepted boxes whose class is not in the config are
  ignore regions **for that class only if the class is in the config, otherwise null** (they may resemble a config
  class).
- **Exhaustive classes (class eras).**
  - Constant `CLASS_ERAS = [{classes_sha256: <48-class sha>, served_from: "2026-10-14T08:14:19Z"}]`. Refuse to run if
    the current `classes.json` hash is not the latest era.
  - A record whose revision-0 backup has `saved_at ≥ served_from` (M02, M11, M12 and all later records): every
    reviewed frame is exhaustive for all 48 classes.
  - Otherwise (M01): the 40 original keys are exhaustive on every reviewed frame; the 8 added keys are exhaustive
    only on frames that were unreviewed in the earliest kept backup, unless `m01_all_frames_rechecked: true` (an
    owner statement recorded in `export.json`).
  - No full backup scan (backups are ~4 GB per home); read only the revision-0 or earliest backup's header fields
    and its `reviewed` flags.
  - Write the result as `exhaustive_category_ids` ∩ config classes.

## Public records
- Keep manifest rows whose `classes` map to a config class via `class-map.json` (`OI`/`LVIS` lists). Proxy labels
  in `proxies` are never positives.
- **Rotation:** drop OI rows whose `rotation` is not empty or `0.0` (538 today); drop any image whose JPEG EXIF
  orientation is set and not 1 (header read only). Count both.
- **OI boxes:** `oi-<split>-boxes.csv`; convert `XMin, XMax, YMin, YMax` with the real JPEG size (header read). Rows
  with `IsGroupOf=1`, `IsDepiction=1` or `IsInside=1` become class ignore regions.
  Boxes of OI hierarchy children or parents of a mapped label (from the hierarchy JSON) that are not themselves mapped,
  and proxy labels, become class ignore regions.
- **LVIS boxes:** pixel `[x, y, w, h]`; no crowd field. Boxes of LVIS categories in the class's reviewed `related`
  list (WordNet hyponyms of the mapped LVIS synsets, e.g. `loveseat`, `sofa_bed`, `recliner`, `rocking_chair`,
  `folding_chair`, `highchair`, `armoire`, `bunk_bed`, `desk`, `cupboard`, `dresser`, `futon`) become class ignore
  regions and make that class non-exhaustive on the image. The `related` table lives in a committed JSON file and is
  recorded in `export.json`.
- **Exhaustive classes per image:**
  - OI: a class is exhaustive only if every mapped OI label has a human-verified image-level row for the image, and
    no label with Confidence 1 has zero boxes (usable or ignore). Confidence 1 with no box → not exhaustive.
  - LVIS: every mapped category is in `neg_category_ids`, or has annotations in the image and is not in
    `not_exhaustive_category_ids`; and no `related` category is annotated.
  - Classes with no public mapping are never exhaustive on public images.
- **Selection** (deterministic, `seed`): iterate classes from scarcest to most common (public positive boxes), add
  images containing that class until `train_per_class_cap` boxes or `train_total_cap` images. Train only.
- **Splits:** public `train` → `train`; public `validation`/`val` and the unused OI `test` rows → `val` (val is
  small otherwise: 1,720 + 972). No caps on val.
- **Flickr grouping:** union-find over OI Flickr photo id (from `original_url`), LVIS `flickr_id`, and OI
  `OriginalMD5` (from `oi-*-images.csv`). OI rows without a Flickr URL group by `OriginalMD5` only. If a group spans
  train and val, drop its train members.

## Validation split
- `val` = public val selection + calibration homes (none today) + optional `owner.val_codes`.
- Store `val_codes` share the training site, so they overestimate quality: set `tainted.val_same_site = true`. The
  pilot config leaves `val_codes` empty. A public-only val proves the pipeline but says nothing about the store/home
  domain; no gate is judged on it.
- Test homes never enter `export`.

## Leak assertions (fail with a counts-only error)
- Owner key is `(code, frame_id)`: no key in two splits; no video SHA-256 in two splits. `site_id` overlap is
  allowed only through `val_codes` (and sets the taint flag).
- **Ledger:** while holding the lock, `export` appends to `ledger/runs.jsonl`
  `{run_id: "export:<name>", codes, site_ids, video_sha256, created_at}`; `data.heldout_check` then protects later
  test homes at those sites. `export-test` calls `data.heldout_check` for every test code.
- Cross-split near-duplicates: dHash (64-bit) Hamming distance ≤ 6 between val and train → drop the train image.
- Every `file_name` exists, resolves inside the private root (owner) or `~/renoda/data/public/images` (public), and is
  not a symlink.

## Privacy and `forget`
- Exports stay inside `~/renoda-veri`; `ATTRIBUTION.csv` and the public cache hold public data only.
- `forget` (`data.py:226–266`) already deletes exports/eval sets that list the code and taints runs; it reads
  `export.json["codes"]`, and an export folder without a readable `export.json` raises `UnreadableExport`. The
  build-in-`.tmp`-then-rename rule prevents half-written exports from blocking `forget`. Add a test that `forget`
  parses a real export produced by this command.
- The Utku read-access watcher will make exports readable to `utku` (owner-authorised).

## Notes for M8-18d (not implemented here)
- YOLOX objectness is class-agnostic: objectness negatives are valid only where every class is exhaustive (rare on
  public images). Classification negatives use `exhaustive_category_ids`; `ignore_regions` mask both.
- Mosaic/mixup must carry masks per source image.
- Read stored pixels without EXIF rotation (`cv2.IMREAD_IGNORE_ORIENTATION`).
- Evaluate public val federated (LVIS-style) from `exhaustive_category_ids`; plain pycocotools mAP is wrong here.
- OI `Chair` includes armchairs while our taxonomy splits `chair`/`armchair`; expect `chair` noise (M8-18a mapping).

## Tests (synthetic only, Mac and server)
- Owner: finished vs unfinished; reviewed vs unreviewed; ignore boxes/regions with classes; class not in config;
  `exclude_origins`; tiny boxes; class eras (revision-0 after/before `served_from`, earliest-backup fallback,
  `m01_all_frames_rechecked`); refusal when `classes.json` is not the latest era; pending boxes refused; no `Store()`
  or `clear_review_lock` call (mock and assert).
- Public: OI flags, children/parents and proxies → class ignore; normalised coordinate order; rotation and EXIF drops;
  Confidence 1 without boxes → not exhaustive; LVIS neg / not-exhaustive / related logic; deterministic selection;
  caps on train only; OI test rows in val.
- Splits/leaks: `(code, frame_id)` across splits fails; `val_codes` sets the taint; near-duplicate dropped; Flickr
  group across splits drops train; ledger row written; `export-test` refuses a site present in the ledger; train
  config naming `eval/` fails.
- Output: COCO validity, absolute paths, `export.json.codes`, attribution rows (OI and LVIS), NOTICE, rename from
  `.tmp`; `forget` on a produced export.
- No network in `export`/`prepare` (sockets blocked); `fetch-meta` against a fake HTTP server only.

## Verification (report all)
- `uv sync --frozen`, `uv run pytest -q`, `uv run ruff check` in `ml/detector-data`.
- On the server (the orchestrator runs it): `public fetch-meta`, `public prepare configs/pilot-2026-10.yaml`, then
  `export pilot-2026-10 --config configs/pilot-2026-10.yaml`; report counts from `export.json` only.

## Out of scope
- YOLOX training, the ignore-aware loss, evaluation metrics (M8-18d).
- The D-FINE teacher and synthetic renders.
- Changing labels, classes or the review page.
