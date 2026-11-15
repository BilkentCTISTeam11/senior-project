# Era8 Commons stairs holdout (eval-only): spec

Status: draft rev 1, 2026-11-16. Architect review pending. Nothing has been run or committed.

Inputs: `DETECTOR-ERA8-EXPORT-SPEC.md` (part 4 points 1-5; part 5, code change B), `DETECTOR-STAIRS-PLAN.md:70-78` and
`DETECTOR-STAIRS-REVIEW-RULES.md`. Owner decision: O2 = A (EXPORT-SPEC:19-21).

Markers: **[server]** = run on ai-server by the owner or orchestrator. **VERIFY (server)** = not provable from the repo.

## 0. Goal and constraints
- The 155 Commons test images (`~/renoda/data/public/commons-stairs/test/` plus its `manifest.jsonl`) are hand-labelled from
  scratch for `stairs`, `balustrade` and `handrail` only. They become `eval/commons-holdout-2026-11`.
  - It is the only place where balustrade and the handrail bar can be measured: AP50 >= 0.20 and recall >= 0.30 @0.30
    (REVIEW-RULES:29).
  - It must exist before the 5 h run.
- The 507 train images and `prelabels-train.json` are not touched.
- **No fake home** (EXPORT-SPEC:158, RUNBOOK:40-41):
  - `data.home` accepts only `[EM]\d{2,3}` (`data.py:18-21`);
  - `all_meta`, `heldout_check` and `status` walk `homes/` (`data.py:42-63`).
- `Store` (`review_server.py:20-62`) reads only `frames.json`, `meta.json['role']` and `labels.json`. So it runs unchanged on
  its own private root, `public-review/commons-test-2026-11/`.

## 1. S0: read-only checks [server]
VERIFY (server), and record each result in the run log:
- the test manifest's fields: title, author, licence, sha256, source URL, and any Flickr id;
- 155 rows, matching 155 files;
- every licence passes `export.licence_kind` (`export.py:86-104`). A failure is a stop for the owner, never a silent drop;
- file formats, EXIF orientation counts, and the largest width x height (PIL decompression limit);
- `prelabels-train.json` holds 0 test titles and 0 test sha256 values (EXPORT-SPEC:146);
- `doubts/commons-holdout.json` and `public-review/` do not exist.

## 2. S1: code (one commit; architect review of this spec, then code review)
New module `ml/detector-data/src/renoda_data/commons_holdout.py`. Its commands go under `public` (`cli.py:47-57`) and run
inside `offline()` plus the private root, like `public prepare` (`cli.py:98-107`).

**2a. `public commons-holdout-list --manifest M --out doubts/commons-holdout.json`** (no labels needed)
- One entry per test row, `{file: "commons-stairs/test/<name>"}`, adding `flickr_id` when present. This is the code change B
  schema (`export.py:983-1033`).
- `file` resolves against the public root, the parent of `public.manifest` (`public_meta.py:168-169`).
- Mode 600. Refuse an existing file. Print the count and sha256.

**2b. `public commons-review-init <name> --manifest M`** (writes `public-review/<name>/`; refuses an existing root)
- Per row:
  - check the source sha256 and `licence_kind`;
  - bake the orientation: `ImageOps.exif_transpose`, then RGB, no EXIF, JPEG q92, written to `frames/c0001.jpg` and on.
- The bake is **blocking**:
  - the browser shows EXIF-rotated pixels;
  - the trainer reads stored pixels with `IMREAD_IGNORE_ORIENTATION` and checks their shape (`detector-train data.py:128-132`);
  - `respond` always sends `image/jpeg` (`review_server.py:334`).
- `frames.json` = `{frames: [{id, file, width, height, time_s: 0, video_sha256: <baked sha>}], keyframes}`:
  - `review.html:78` reads `time_s`;
  - `drop()` needs `video_sha256` (`review_server.py:166-172`);
  - ids are synthetic, never titles (`review_server.py:219`).
- `meta.json` = `{kind: "public", source: "commons", role: "test", manifest_sha256, created_at}`. A role other than train
  already skips prelabels (`review_server.py:40-43`).
- `sources.json` maps id to {title, author, licence, original_url, source_sha256, baked_sha256, width, height}.
- Refuse if `prelabels.json` or `teacher-*.json` exists.

**2c. `public commons-review <name> --port N`**
- Calls `serve(private, root, names, port)` (`review_server.py:380`) with `names = latest_classes()[0][85:88]`, asserted to be
  `[stairs, balustrade, handrail]`.
- `certified_classes` then stamps exactly those 3 (`review_server.py:118-134`).
- Refuse a root with `meta.kind != public`, prelabel or teacher files, or any save carrying `pending_boxes` or
  `pending_classes`.
- New boxes are already forced to `origin=owner` (`review_server.py:98-103`).
- `prelabel` and `add-pending` cannot reach this root, because they go through `data.home`.

**2d. `public commons-eval <name> --review <root>`** (writes `eval/<name>/`: staged in `.tmp`, then renamed, as in
`export.py:1153-1160,1229`; refuses an existing destination)
- **Refuse if:**
  - the review is not finished;
  - any frame is not reviewed, not exhaustive, or has `exhaustive_classes` other than the 3 names;
  - any box has `origin != owner`;
  - any pending field is present;
  - an accepted positive has no `instance_id`;
  - a baked sha differs from `sources.json`.
- **Images:** copy the baked frames to `eval/<name>/images/` with `source: "commons"`.
- **Categories:** all 88, built as in `export.py:1083` (so `train.py:682-683` passes). `exhaustive_category_ids` = [86, 87, 88].
- **Boxes** (as in `export.py:851-881`):
  - positive → xywh box, `iscrowd: 0`;
  - `ignore=True` box → `ignore_regions{bbox, category_id}`, a class doubt;
  - frame ignore region → `category_id: null`;
  - box smaller than `min_box_px` → class ignore.
- **Outputs:** `val.json` and `ATTRIBUTION.csv`, written via `export.write_outputs(..., splits=('val',))`
  (`export.py:1077-1109`), which applies the licence guard. Also `holdout.json`: the sha256 of `val.json` and of `sources.json`,
  per-class box and ignore counts, and the count of images with no object (kept as negatives).

**2e. Trainer, the only change (`ml/detector-train/src/renoda_train/data.py:110-120`)**
- Accept `source == "commons"` only when all of these hold: `training=False`, `allow_eval=True`, and a `private.path` under
  `eval/`.
- Anything else still raises `UnknownImageSource`, so Commons can never be trained on.
- `evaluate.py` is unchanged:
  - a non-owner image is scored as `public-val` (`evaluate.py:146-150`);
  - the other 85 classes have no eligible image, so they are `no-eval` (`evaluate.py:301,316`);
  - `_match` honours class and null ignores (`evaluate.py:158-175`).

**2f. Toolkit (`ml/tools/era8_inject.js`)**
- Add `addIgnore(px, cls)` and `addIgnoreImg(box, cls)`, limited to `NEW` (line 5).
- They push `{ignore: true, accepted: true, instance_id: null, origin: 'owner'}`. Accepted is required on reviewed frames
  (`review_server.py:233`).
- `certifyAndFinish` (lines 104-114) already uses `classes.length`.

**Tests** (`tests/test_commons_holdout.py` plus one trainer test)
- Init:
  - refuses a sha mismatch, a bad licence, an existing root and a planted `prelabels.json`;
  - EXIF 6 is baked, with width and height swapped.
- Store:
  - starts with 0 boxes and 3 classes;
  - certifying stamps 3 names;
  - a pending save is refused.
- Eval:
  - every refusal in 2d;
  - an ignore box becomes a class region;
  - 88 categories, the [86, 87, 88] scope, and `ATTRIBUTION.csv` rows.
- 2a: a round trip through `load_holdout`, with 0 unmatched entries.
- Trainer:
  - Commons is accepted only under `eval/` with `allow_eval`;
  - it is refused when training and under `exports/`;
  - `evaluate_predictions` scores 3 classes, gives the rest `no-eval`, and does not count an FP inside an ignore region.

Run the full suites with `RENODA_*_GIT_COMMIT` set. Deploy with the runbook's stop/deploy/restart (EXPORT-SPEC:94-97),
merged with the next era8 deploy.

## 3. S2: holdout list and config, before the cache build [server]
- Run 2a and record its sha256.
- Enable `holdout_dhashes: doubts/commons-holdout.json` (`configs/final-2026-11-era8-all60.yaml:173`):
  - in the same repo commit as the final `train_total_cap`;
  - **before** `public prepare` (EXPORT-SPEC 3b), because every YAML edit changes `config_sha`, and so the cache key
    (`public_meta.py:727-750`).
- The holdout file itself is read only at export time (`export.py:1149-1152`).

## 4. S3: labelling [server + browser]
- **Serving:** run 2b, then 2c on a free loopback port through a direct `ssh -L` tunnel. `review_gateway.py` reads
  `homes/<CODE>/.review-token`, so it is not used and not changed.
- **Labeller:** the owner, or the orchestrator in the browser review tool. No teacher box is ever loaded. The labeller has
  seen no model output for these images.
- **Rules:** exactly `DETECTOR-STAIRS-REVIEW-RULES.md`.
  - A doubt becomes `addIgnore` (class-specific); a whole-image doubt becomes a frame ignore region.
  - Pictures, drawings and mirror images get no box.
  - Images with no object of the 3 classes stay as negatives.
- **Edge cases:** settle REVIEW-RULES:36-37 with the owner after the first 20 images.
- **Finish:** `assertAllViewed` (3 bands for complex frames), then `certifyAndFinish`. Record the labelling time.

## 5. S4/S5: freeze and score
- **Freeze [server].** Run 2d to produce `eval/commons-holdout-2026-11`.
  - Before `fit` starts, record the `val.json` sha256 and the per-class counts here and in EXPORT-SPEC gate 7.
  - Stop if handrail has fewer than 20 boxes: it would be `insufficient` (`evaluate.py:316`).
- **Path proof before the 5 h run [server].** `renoda-train evaluate --run <era8 1-epoch smoke run> --split
  eval/commons-holdout-2026-11` must score 3 classes. The era7 model (85 categories) raises
  `EvaluationClassContractMismatch`.
- **Real export.** Report `dropped.holdout_dhash`, `dropped.holdout_flickr` and `export.json.public_holdout`
  (`export.py:1200-1202`). `unmatched_entries` must be 0.
- **After training [server].** Run the same command on the era8 run; output goes to `runs/<run>/eval-<name>`
  (`train.py:676-679`).
  - The bar is read from `splits['public-val'].classes[handrail]`: `ap50` and `fixed.recall` at the locked `chosen_score`,
    with `fixed_threshold` = .30.
  - Report the CI, and stairs and balustrade in the same way.
- **Stop on:**
  - an S0 surprise;
  - any refusal in 2b-2d;
  - a pending or teacher box in a save;
  - `unmatched_entries > 0`;
  - handrail under 20 boxes;
  - an eval sha that changes after `fit` starts.

## Open questions (owner)
1. Keep irrelevant or non-photo images as negatives (recommended), or drop them? `drop` knows only `person` and
   `private-item`.
2. If handrail has fewer than 20 boxes: judge the bar anyway (wide CI), or extend the holdout later?
3. CC BY-SA images are used only for internal eval and never shipped. Is a lawyer-pack note enough?

## Run log
(empty)
