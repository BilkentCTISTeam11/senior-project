# Era8 Commons stairs holdout (eval-only): spec

Status: rev 2, 2026-11-16. The independent architect review (approve after items 1-2, fold in 3-8) is applied; items 9-13 are
folded in as well. Code and tests are written (see "Implementation status"); nothing has been run on the server or committed.

Inputs: `DETECTOR-ERA8-EXPORT-SPEC.md` (part 4 points 1-5; part 5, code change B), `DETECTOR-STAIRS-PLAN.md:70-78` and
`DETECTOR-STAIRS-REVIEW-RULES.md`. Owner decision: O2 = A (EXPORT-SPEC:19-21).

Markers: **[server]** = run on ai-server by the owner or orchestrator. **VERIFY (server)** = not provable from the repo.

## Order of work (explicit)
1. **S2**: holdout list (2a), then the config edit (cap is already committed at 12300; one edit enables the `holdout_dhashes` line
   and updates the TODO header), commit, then `public prepare`, then the era8 export.
2. **Era8 smoke run** (1 epoch) on that export.
3. **S3 labelling** runs in parallel with `public prepare` (it needs only S1 code and the test images).
4. **S4 freeze** (2d). Record the `val.json` sha256 and the counts.
5. **Path proof** on the smoke run: `renoda-train evaluate --run <smoke> --split eval/commons-holdout-2026-11`.
6. **Only then `fit`.** Never start `fit` before the holdout sha is recorded.

## 0. Goal and constraints
- The 155 Commons test images (`~/renoda/data/public/commons-stairs/test/` plus the manifest `commons-stairs/manifest.jsonl`) are
  hand-labelled from scratch for `stairs`, `balustrade` and `handrail` only. They become `eval/commons-holdout-2026-11`.
  - It is the only place where balustrade and the handrail bar can be measured: AP50 >= 0.20 and recall >= 0.30 @0.30
    (REVIEW-RULES:29).
  - It must exist before the 5 h run.
- The 507 train images and `prelabels-train.json` are not touched.
- **No fake home** (EXPORT-SPEC:158, RUNBOOK:40-41):
  - `data.home` accepts only `[EM]\d{2,3}` (`data.py:18-21`);
  - `all_meta`, `heldout_check` and `status` walk `homes/` (`data.py:42-63`).
- `Store` (`review_server.py:20-62`) reads only `frames.json`, `meta.json['role']` and `labels.json`. So it runs unchanged on
  its own private root, `public-review/commons-test-2026-11/`.
- **`data.forget` walks `eval/*`** (`data.py:237-256`) and fails with `UnreadableExport` on any eval dir without a readable
  `export.json['codes']`. The holdout eval dir therefore always carries an `export.json` (see 2d).

## 1. S0: read-only checks [server] (resolved 2026-11-16, read-only on the server)
- `~/renoda/data/public/commons-stairs/manifest.jsonl`: 662 rows (train 507, test 155). Keys: `author`, `bytes`, `file`, `licence`,
  `licence_url`, `roots`, `sha256`, `source_url` (the Commons File: page URL), `split`, `title`. `file` matches the 155 files in
  `commons-stairs/test/` exactly. `MANIFEST_FIELDS` in `commons_holdout.py` maps exactly these keys (there is no author URL; it is `''`).
- Test licences: CC BY-SA 4.0 73, CC BY-SA 3.0 25, CC BY 2.0 15, CC BY 4.0 12, CC0 10, Public domain 7, CC BY 3.0 6, CC BY-SA 2.0 3.
  `licence_url` is present. Code still runs `export.licence_kind` on every row; a failure is a stop for the owner.
- Formats: 154 `.jpg`, 1 `.png`. EXIF orientation is 1 on all 155 (no upright baking is needed in practice; the bake stays as a check).
  Largest image 3,546,880 px, far under `MAX_PIXELS`.
- `prelabels-train.json`: 507 entries, 0 overlap with the test files.
- Flickr ids: 16 of 155 titles end with `(NNNNNNNNNNN).ext`; `flickr_id` is extracted from that pattern (and from a Flickr URL in
  `source_url`/`description`, or an explicit `flickr_id` key).
- Still to check at run time [server]: `doubts/commons-holdout.json` and `public-review/` do not exist.
- The original test files stay on disk until the real export has run (the dHash list reads them at export time).

## 2. S1: code (one commit; architect review of this spec, then code review)
New module `ml/detector-data/src/renoda_data/commons_holdout.py`.
- Its commands go under `public` in `cli.py`. They branch **before** `cli.py:105-107` (otherwise `public ...` falls into `prepare`) and
  run inside `offline()` with `PrivateRoot().startup()`, like `public prepare`.
- `commons-review` follows the existing `review` command: **no** outer `pipeline_lock` (`serve` takes that lock itself, and a second
  lock in the same process raises `PipelineBusy`). `commons-eval` runs as one block under a single `pipeline_lock` (so the labels cannot change during the export, and `forget` cannot race
  the publish), first calls `privacy.clear_review_lock` on the review root (a live review PID is refused with `ReviewLocked`), and takes no
  inner lock. `commons-holdout-list` and `commons-review-init` keep their short lock around the final write/rename only; all their checks run
  before it, and `commons-review-init` stages in `.tmp` and renames.

**Manifest rows.** Per row, through `MANIFEST_FIELDS`: `file` (relative to the manifest directory, or a bare name in `test/`), `title`,
`author`, `licence`, `sha256`, `source_url` (stored as `original_url`) and `split`; `author_url` is `''`. Rows with `split: train` are skipped.
`flickr_id` is extracted explicitly: an explicit key, else a Flickr URL (`public_meta._flickr`), else the title's trailing `(NNNN).ext`. Rows with `split: test` must lie under
`<manifest dir>/test/` (otherwise `CommonsManifestMismatch`); a row outside it without a split key is a train row. A test file with no row, or a row with no file, is a refusal.

**2a. `public commons-holdout-list --manifest M --out doubts/commons-holdout.json`** (no labels needed)
- One entry per test row, `{file: "commons-stairs/test/<name>"}`, adding `flickr_id` when found. This is the code change B
  schema (`export.py:983-1033`).
- `file` resolves against the public root, the parent of `public.manifest` (`public_meta.py:168-169`). The public root here is
  the parent of the manifest's directory (`--public-root` overrides).
- Mode 600. Refuse an existing file. Print the count and sha256.

**2b. `public commons-review-init <name> --manifest M`** (writes `public-review/<name>/`; refuses an existing root)
- Per row:
  - check the source sha256 and `licence_kind`;
  - read the header size first and refuse above `MAX_PIXELS` (value-free `ImageTooLarge`), so PIL's decompression-bomb limit
    never fires mid-run and no huge decode happens;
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
- `sources.json` maps id to {title, author, author_url, licence, original_url, flickr_id, source_sha256, baked_sha256, width, height}.
- Init writes neither file; `commons-review` and `commons-eval` refuse a root where `prelabels.json` or `teacher-*.json` exists.

**2c. `public commons-review <name> --port N`**
- Calls `serve(private, root, names, port, store_cls=HoldoutStore)` (`review_server.py:380`; `store_cls` is the one new keyword,
  default `Store`) with `names = latest_classes()[0][85:88]`, asserted to be `[stairs, balustrade, handrail]`.
- `certified_classes` then stamps exactly those 3 (`review_server.py:118-134`).
- Refuse a root with `meta.kind != public`, or prelabel or teacher files.
- **Save guard** (`HoldoutStore.compute`): refuse a save only when a frame has a **non-empty** `pending_boxes` or `pending_classes`, or
  `new_classes_started` is `true`. `certifyAndFinish` (`ml/tools/era8_inject.js:105`) sends empty lists and `false` on every frame; that
  payload must pass. The same predicate (`has_pending`) is used by 2d.
- New boxes are already forced to `origin=owner` (`review_server.py:98-103`).
- `prelabel` and `add-pending` cannot reach this root, because they go through `data.home`.
- The objects inventory: `validate` refuses `finished: true` unless `inventory_done` is true and every frame is reviewed
  (`review_server.py:235`). The labeller presses "Start" in the review page once (this sets `inventory_done`) before the toolkit
  runs `certifyAndFinish`; object ids are created by `addBox`/`addImg` and need no separate inventory step.

**2d. `public commons-eval <name> --review <root>`** (writes `eval/<name>/`: staged in `.tmp`, then renamed, as in
`export.py:1153-1160,1229`; refuses an existing destination)
- **Refuse if:**
  - the review is not finished (`finished`, `inventory_done`);
  - any frame is not reviewed, not exhaustive, or has `exhaustive_classes` other than the 3 names;
  - any box has `origin != owner`;
  - any frame has a non-empty `pending_boxes`/`pending_classes` or `new_classes_started` true (`has_pending`; empty lists and
    `false` are fine);
  - an accepted positive has no `instance_id`;
  - two positives share an `instance_id` inside one image (`PhysicalIdentityRequired`, as `export-test`); the same id across images is fine;
  - `latest_classes()` is not 88 classes with `[85:88] == [stairs, balustrade, handrail]` (`UnexpectedClassEra`; one `latest_classes()` call is used throughout);
  - `dropped.json` has a malformed row (refused as `ReviewSourcesMismatch`);
  - a baked sha differs from `sources.json`;
  - `sources.json` and `dropped.json` disagree with `frames.json`: every dropped id must be absent from `frames.json` and present in
    `sources.json`; every frame id must be in `sources.json`. Dropped frames are reported (`holdout.json.dropped`) and stay in the 2a list.
- **Images:** copy the baked frames to `eval/<name>/images/` with `source: "commons"`.
  - `file_name` is the **absolute final** path `eval/<name>/images/<file>` (never the `.tmp` stage), built with `private.path`. It is
    what the trainer recomputes from `annotation_path.parent / 'images'` (2e).
  - After the rename, every `file_name` is checked again (existence and baked sha) before the result is reported; on a failure the
    new destination is removed and the command fails.
- **Categories:** all 88, built as in `export.py:1083` (so `train.py:682-683` passes). `exhaustive_category_ids` = [86, 87, 88].
- **Boxes** (as in `export.py:851-881`; `min_box_px` = 4, the config default):
  - positive → xywh box, `iscrowd: 0`;
  - `ignore=True` box → `ignore_regions{bbox, category_id}`, a class doubt;
  - frame ignore region → `category_id: null`;
  - box smaller than `min_box_px` → class ignore.
- **Outputs:** `val.json` and `ATTRIBUTION.csv`, written via `export.write_outputs(..., splits=('val',))`
  (`export.py:1077-1109`), which applies the licence guard.
  - `attribution` passes exactly `{licence, author, author_url, original_url, title}` (the fixed fields of `export.py:1103`; `DictWriter`
    refuses extras). `author_url` is `''` when absent. Titles stay out of the image dicts.
  - `NOTICE.txt` is overwritten with: "Wikimedia Commons images, evaluation only: never used for training and never shipped. Each image
    keeps its own licence (CC BY, CC BY-SA or public domain); see ATTRIBUTION.csv."
  - `export.json` = `{codes: {"val": []}, kind: "commons-holdout", classes_sha256, class_list_sha256, git_commit, source_sha256,
    val_sha256, sources_sha256, counts, ...}`. Without it `data.forget` raises `UnreadableExport` for every later `forget`.
  - `holdout.json`: the sha256 of `val.json` and of `sources.json`, per-class box and ignore counts, the number of dropped frames, and the
    count of images with no object (kept as negatives).
  - `sources.json` is copied into the eval dir (its sha is in `holdout.json`).

**2e. Trainer, the only change (`ml/detector-train/src/renoda_train/data.py:110-120`)**
- Accept `source == "commons"` only when all of these hold: `training=False`, `allow_eval=True`, the annotation path is under `eval/`,
  the resolved image path (through `self.private.path`) has a parent equal to `<annotation_path.parent>/images`, and the file exists.
- Anything else raises `UnknownImageSource` or a `PrivacyError` (`EvaluationForbidden`, `CommonsImageOutsideHoldout`), so Commons can never be trained on, and a `file_name` outside
  `eval/<name>/images` is refused.
- `evaluate.py` is unchanged:
  - a non-owner image is scored as `public-val` (`evaluate.py:146-150`);
  - the other 85 classes have no eligible image, so they are `no-eval` (`evaluate.py:301,316`);
  - `_match` honours class and null ignores (`evaluate.py:158-175`).

**2f. Toolkit (`ml/tools/era8_inject.js`)**
- Add `addIgnore(px, cls)` and `addIgnoreImg(box, cls)`, limited to `NEW` (line 5).
- They push `{id: crypto.randomUUID(), ignore: true, accepted: true, instance_id: null, origin: 'owner', provenance: []}`. Accepted is
  required on reviewed frames (`review_server.py:233`); `id` and `provenance` are required by `validate`/`compute`.
- `certifyAndFinish` (lines 104-114) already uses `classes.length`.

**Tests** (`tests/test_commons_holdout.py` plus trainer tests)
- Init:
  - refuses a sha mismatch, a bad licence, an existing root, an oversize image and a planted `prelabels.json`;
  - EXIF 6 is baked, with width and height swapped.
- Store:
  - starts with 0 boxes and 3 classes;
  - certifying stamps 3 names;
  - the real `certifyAndFinish` payload (empty pending lists, `new_classes_started: false`) saves; a non-empty pending list or
    `new_classes_started: true` is refused.
- Eval:
  - every refusal in 2d, including the empty-pending payload being accepted;
  - an ignore box becomes a class region;
  - 88 categories, the [86, 87, 88] scope, `ATTRIBUTION.csv` rows with the 5 fields, the absolute final `file_name`;
  - `export.json` exists and `data.forget` of a home still succeeds with the holdout present, leaving `eval/<name>` in place;
  - a drop is reconciled with `sources.json`/`dropped.json`.
- 2a: a round trip through `load_holdout`, with 0 unmatched entries.
- Trainer:
  - Commons is accepted only under `eval/` with `allow_eval`;
  - it is refused when training, under `exports/`, and when the file lies outside `<annotation dir>/images`;
  - `evaluate_predictions` scores 3 classes, gives the rest `no-eval`, and does not count an FP inside an ignore region.
- Toolkit: `node --check ml/tools/era8_inject.js`.

Run the full suites with `RENODA_*_GIT_COMMIT` set. Deploy with the runbook's stop/deploy/restart (EXPORT-SPEC:94-97),
merged with the next era8 deploy.

## 3. S2: holdout list and config, before the cache build [server]
- Run 2a and record its sha256. Expected output: `entries=155`, `flickr_ids=16`. Any other number is a stop (it also proves the title
  pattern matches exactly the 16 counted titles).
- The cap `train_total_cap: 12300` is already committed. One edit to `configs/final-2026-11-era8-all60.yaml` enables the
  `holdout_dhashes: doubts/commons-holdout.json` line and updates the TODO header; commit it, then run `public prepare`:
  - every YAML edit changes `config_sha`, and so the cache key (`public_meta.py:839-858`);
  - the earlier measurement cache is unusable for the real export for that reason;
  - so the order is: list, config commit, `public prepare`, export.
- The YAML `holdout_dhashes` line stays commented out in the repo until this step (2a output recorded); it is a separate commit.
- The holdout file itself is read only at export time (`export.py:1149-1152`).

## 4. S3: labelling [server + browser]
- **Gate:** `commons-review-init` must report `frames=155` (S0: 154 jpg + 1 png, baked to JPEG). Any other number is a stop; any
  `commons-*` refusal is a stop.
- **Serving:** run 2b, then 2c on a free loopback port through a direct `ssh -L` tunnel. `review_gateway.py` reads
  `homes/<CODE>/.review-token`, so it is not used and not changed. `commons-review` runs in its own tmux session, not under
  `pipeline_lock`.
- **Labeller:** the owner, or the orchestrator in the browser review tool. No teacher box is ever loaded. The labeller has
  seen no model output for these images.
- **Rules:** exactly `DETECTOR-STAIRS-REVIEW-RULES.md`.
  - A doubt becomes `addIgnore` (class-specific); a whole-image doubt becomes a frame ignore region.
  - Pictures, drawings and mirror images get no box.
  - Images with no object of the 3 classes stay as negatives.
- **Page buttons:** do not use "Start new classes" (`review.html:139`): it sets `new_classes_started` and the save guard refuses the save.
  Nothing else in the page writes `new_classes_started`, `pending_boxes` or `pending_classes` (autosave sends them unchanged).
- **Edge cases:** settle REVIEW-RULES:36-37 with the owner after the first 20 images.
- **Finish:** press "Start" once (`inventory_done`), then `assertAllViewed` (3 bands for complex frames), then `certifyAndFinish`.
  Record the labelling time.

## 5. S4/S5: freeze and score
- **Freeze [server].** Run 2d to produce `eval/commons-holdout-2026-11`.
  - Before `fit` starts, record the `val.json` sha256 and the per-class counts here and in EXPORT-SPEC gate 7.
  - Report the label **"commons holdout"** (never "public val") for these numbers.
  - If handrail has fewer than 20 boxes the evaluator marks it `insufficient` (`evaluate.py:316`). Owner decision (2026-11-16): still judge the
    bar, with the wide CI reported; no holdout extension. Report the box count next to every handrail number.
- **Path proof before the 5 h run [server].** `renoda-train evaluate --run <era8 1-epoch smoke run> --split
  eval/commons-holdout-2026-11` must score 3 classes. The era7 model (85 categories) raises
  `EvaluationClassContractMismatch`.
- **Real export.** Report `dropped.holdout_dhash`, `dropped.holdout_flickr` and `export.json.public_holdout`
  (`export.py:1200-1202`). `unmatched_entries` must be 0.
- **After training [server].** Run the same command on the era8 run; output goes to `runs/<run>/eval-<name>`
  (`train.py:676-679`).
  - The bar is read from `splits['public-val'].classes[handrail]`: `ap50` and `fixed.recall` at the locked `chosen_score`,
    with `fixed_threshold` = .30. This split is the commons holdout only because no other `eval/` image is public.
  - Report the CI, and stairs and balustrade in the same way.
- **Stop on:**
  - an S0 surprise;
  - any refusal in 2b-2d;
  - a pending or teacher box in a save;
  - `unmatched_entries > 0`;
  - an eval sha that changes after `fit` starts.

## Open questions (owner)
Answered 2026-11-16:
1. Keep non-stairs and non-photo test images as negatives (`drop` knows only `person` and `private-item`).
2. If handrail has fewer than 20 boxes: still judge the bar with a wide CI; no holdout extension.
3. CC BY-SA images are used only for internal eval and never shipped; a lawyer-pack note is enough.
4. A separate review root served over an SSH tunnel is accepted.

## Implementation status
- Code: `commons_holdout.py`, `cli.py` wiring, `review_server.serve(store_cls=)`, trainer Commons branch, toolkit `addIgnore*`; tests as listed.
- VERIFY (server): the real run of the four commands (the manifest keys, formats, sizes and Flickr title pattern are verified, see S0).

## Run log
- 2026-11-16 S2a: `commons-holdout-list` -> entries 155, flickr_ids 17 (not 16: one 7-digit legacy Flickr id, 'Summer Palace, Beijing
  (3138678)', a real id; accepted), sha256 9a127455... . Config line enabled and deployed in c074753c (with the ported-licence fix:
  3 test rows 'CC BY-SA 3.0 es' / '2.0 de' were refused; NC/ND still refused).
- 2026-11-16 S3: `commons-review-init commons-test-2026-11` -> frames 155 (manifest sha dceb6bee...). Served on 127.0.0.1:9300
  (tmux commons-review), Mac tunnel by the owner.
- Labelling (Claude orchestrator + Sonnet agents, browser review tool, no teacher boxes ever loaded): three sequential labellers
  (0-51, 52-103, 104-154), then three sequential auditors on the same ranges (adds/fixes: e.g. 11 missing atrium guards on #5,
  merged runs split on #2/#13, hidden run on #78, unlabelled distant guards turned into ignores), then an orchestrator spot check
  (#125 handrail replaced a whole-image ignore). Lessons: viewport 1600 vs screenshot 1512 px scale; add* writes to the last
  rendered frame; region views do not mark a frame viewed.
- Owner decision (2026-11-16): altar/communion rails with balusters stay `balustrade` (#33, 49, 56, 103, 117, 129).
- Certified: 155/155 reviewed, exhaustive for the 3 classes, finished, 0 pending (server revision 194). No complex frame (>=25 boxes).
- S4 freeze: `commons-eval commons-holdout-2026-11 --review commons-test-2026-11` -> images 155; boxes stairs 99, balustrade 257,
  handrail 131; ignores stairs 9, balustrade 68, handrail 25, frame 0; images without objects 11; dropped 0;
  **val.json sha256 512db992c3c4012b007bf1b7279724de583f4601d6ba5c94262b39d18234a012**; sources sha256 c02a1261... .
  Handrail has 131 boxes (>= 20, so the bar is not `insufficient`).
- Path proof: `renoda-train evaluate --run yolox-final-2026-11-era8-pilot-smoke-1ep --split eval/commons-holdout-2026-11` scored
  exactly the 3 classes (status ok), the other 85 no-eval. Smoke (1 epoch) obj_cls AP50: stairs 0.107, balustrade 0.023,
  handrail 0.021 (meaningless beyond the path proof).
