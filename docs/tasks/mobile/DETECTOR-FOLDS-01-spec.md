# DETECTOR-FOLDS-01 — grouped repeated-split folds for YOLOX-S on M01–M60

Status: spec, 2026-11-07. Branch `feature/detector-folds`. Owner approval 2026-11-07: 1 pilot-profile fold, then 5 full-profile folds, sequentially on one RTX 4070 Ti. No code, data or server change is made by this document.

## 1. Goal

Train YOLOX-S (`ml/detector-data` = `renoda-data`, `ml/detector-train` = `renoda-train`) on the 60 finished store videos M01–M60 using seeded, grouped, shuffled splits of **36 train / 12 val / 12 test videos** per fold. Report per fold, on the **store test split**: mAP50, mAP50-95, per-class AP50 and AP50-95. Also report **public-val** mAP50 per fold for comparison with `yolox-second-2026-10-all-full` (public-val mAP50 0.321; 12 store videos in train, no store val).

Mandatory sentence in every report: all 60 videos are one store (`erkanlar-ayvali`), so test numbers measure *unseen recordings of the same store*, not generalisation to an unseen store or home. Folds are repeated random grouped splits (test sets may overlap between folds); they are not a rotation, so mean ± std is a spread estimate, not a classical K-fold CV.

## 2. Verified facts

- 60 codes M01–M60, all `kind=store`, `site_id=erkanlar-ayvali`, `role=train`, labels `finished=true`, every frame reviewed (server, counts only). E01 (home) is unlabelled and excluded.
- Frames per video: 60 mostly; 90 for M03,M05,M09,M39,M40,M41,M43,M55; M15=88, M10=89, M13=86; M47=120; M49=180; M01=59, M14=53, M20=55.
- Capture batches: M01–M20 earlier, M21–M60 the 2026-10-16 batch (`M8-18c-new-store-batch-20261016.md`).
- Current exporter: one train/val config via `owner.val_codes` (`export.py:496,541,587`); test only through `export-test` which requires `role=test` held-out homes (`export.py:507`, `data.heldout_check`). No three-way store split exists. `DETECTOR-DATASET-SPLIT-PLAN.md` already says a future implementation needs explicit per-run manifests; this spec is that implementation.
- `assert_splits` (`export.py:592`) raises `SiteSplitLeak` when a site spans splits unless val codes are in `val_codes` (`:619`) and returns `{val_same_site}`; the trainer accepts such an export only with `--allow-tainted-val` (`train.py:86-97`, validator only allows key `val_same_site`).
- `drop_near_duplicates` (`export.py:638`) indexes only `split=='val'` records and drops near-identical (dHash distance <=6) **train** records; no test split is known.
- `write_outputs` (`export.py:669`) writes only `train.json`/`val.json`; the trainer `exported()` (`train.py:78`) reads only those; `evaluate_run` (`train.py:557`) accepts `val` or `eval/<name>` (home held-out, `allow_eval=True`).
- Evaluator (`evaluate.py`) computes federated per-class AP50 only (`_match` hard-codes IoU .5, `:143-160`); domains are `public-val` / `test` / `calibration` (`_domain :134`), home CIs bootstrap by `site_id` and need >=3 sites (`:163-186`, `:225-231`), which a one-store set never has.
- Training has **no pretrained-weight path** (`exp.py` docstring: "no downloader or pretrained-weight path"); the model is randomly initialised with `seed_all(20261017)` (`train.py:291,348`). "Same init in every fold" therefore means identical seed and architecture. There is also **no best-checkpoint selection**: training uses the final EMA weights (`evaluate_run` loads `checkpoint.pt` EMA); val is used for monitoring and for choosing the score definition (`obj_cls` vs `cls`) on public-val only. Both facts must be repeated in reports (owner decision 2026-11-07: from scratch with fixed seed, final EMA, identical to the 0.321 run).
- Profiles (`exp.py:14-20`): pilot = 40 epochs, 3 h wall cap; full = 150 epochs, 40 h cap, multiscale 3.
- Class eras: `CLASS_ERAS[-1]` is the 65-class era6 with `served_from=None` (`export.py:30-40`); `snapshot_owner` calls `latest_classes()` with `require_served=True` (`:487`, `:167`). **Current code cannot export until era6 is declared served**, and `era_decision` (`:469`) needs the `era6` registry/snapshots for each home on the server. The old server commit (b5b23791, 2026-10-17) predates this. The 2026-10-20 config `second-2026-10-all.yaml` uses a 61-class list and the all-12-stores-in-train rule.
- Server deployed commit is b5b23791; 16 commits have touched `ml/` since.

## 3. Out of scope

Unseen-store or home evaluation (`export-test`/`heldout_check` stay unchanged); hyperparameter search; changing labels, class eras, roles in `meta.json`; adding E01 or any M61+; Core ML export; new pretrained weights; changes to the home held-out path or the generic `--allow-tainted-val` meaning; pushing, deploy to the app, ClickUp.

## 4. Grouping algorithm (`folds-algo-v1`)

### 4.1 Groups

Input: the 60 codes sorted numerically. Known scene groups stay whole:
`GA={M27,M28,M29,M30}` (4), `GB={M38,M39,M40}` (3), `GC={M50..M60}` (11).

**M50 (owner decision 2026-11-07).** M50 frames show M51 products, so M50 belongs to the M51 scene: `GC` has 11 videos. 11 <= 12, so GC can sit in val or test only together with exactly one more video, which can only be the singleton block `{M37}` (see 4.2 rule R2). `groups` is data in the manifest.

Remaining codes form segments of unknown overlap between group boundaries and the batch boundary (M20|M21): M01–M20, M21–M26, M31–M37, M41–M49. Each segment is cut into consecutive blocks of 3 in capture order; a leftover of 1–2 videos **stays its own small block** (never merged into the previous one), so exact 12-fill stays feasible. Result, 18 groups:
`B01 M01-03, B02 M04-06, B03 M07-09, B04 M10-12, B05 M13-15, B06 M16-18, B07 M19-20 (2), B08 M21-23, B09 M24-26, GA, B10 M31-33, B11 M34-36, B12 M37 (1), GB, B13 M41-43, B14 M44-46, B15 M47-49, GC (11)`. Sizes sum to 60 (M01-20: 20, M21-26: 6, GA: 4, M31-37: 7, GB: 3, M41-49: 9, GC: 11). The builder derives these from data (codes + `known_groups` + `batch_boundaries` input), not from this table; the table is the expected output and a unit-test fixture.

### 4.2 Seeded exact-fill assignment

For a fold seed `s`:
1. **Exact enumeration.** Groups are few (18). Enumerate *all* subsets of groups with exactly 12 videos (val candidates); for each, all subsets of the remaining groups with exactly 12 videos (test candidates); train is the rest (36). The pair list is complete, so `NoFeasibleSplit` is *provable* (empty list). If the list exceeds `K=20000` pairs it is sampled with the pinned RNG (below), otherwise every pair is scored.
2. **Sequential generation f1..f5 with an explicit coverage term.** Fold k is scored against the already chosen folds 1..k-1. Score (lower is better) = `w1*(|frames_val-0.2F|+|frames_test-0.2F|)/F` + `w2*` (classes with `<5` owner boxes or `0` videos in val; same for test) + `w3*` capture-batch skew (early M01–M20 share vs 1/3 in val and test) + `w4*` max per-class box-share deviation from 20% over the 10 most frequent classes + `w5*` **coverage term** = sum over this fold's test videos of `(times already in test)^2` plus `0.5*(times already in val)^2` over its val videos (prefer videos not yet tested; there is no separate tie rule). Weights `1,1,0.5,0.5,1` are stored in the manifest. Residual ties: lexicographic order of the sorted test code list.
3. Pick the minimum; deterministic given (inputs, seed, algo id, RNG).
4. **RNG pinned.** `random.Random(seed)` (Mersenne Twister; `sample`/`shuffle`); the manifest records `rng: {impl:'python-random-mt19937', python:'3.12.x'}` plus a self-check digest of the first 5 draws that `folds verify` recomputes; a different result fails verification.

**R1 (rotation intent).** The owner's goal is to rotate different M sets through train/val/test across folds; the coverage term implements it, and `folds verify` prints per code the number of folds in train/val/test.
**R2 (GC placement).** GC (11) fits val/test only with the singleton `{M37}`. **GC must be in the TEST split in at least one fold if feasible**: if after f4 GC has not been in test, f5 is restricted to pairs with GC in test; if no such pair exists the manifest records `coverage_warnings: gc_not_in_test`. GC in val in some fold is rewarded by the coverage term, not forced. Unit test: with the real group sizes a pair with GC in test exists.

Five distinct seeds, e.g. `20261107, 20261108, 20261109, 20261110, 20261111` (stored in the manifest). Builder rejects a set where two folds have identical test video sets or identical val+test sets; test sets may otherwise overlap. If a class cannot reach `>=5` boxes in val or test in any feasible candidate, the manifest records it under `coverage_warnings` instead of failing.

### 4.3 Builder command

New: `renoda-data folds build --seeds 20261107,... --out ml/detector-data/folds/folds-2026-11-v1.json [--known-groups-file ...]` in `cli.py` (new subparser beside `class-era`, `cli.py:44-50`), implemented in new module `renoda_data/folds.py`. It runs inside `PrivateRoot` + `offline()` + `pipeline_lock` and reads **only** `homes/<code>/meta.json` (`data.all_meta`) and `labels.json` (counts: frames, reviewed frames, boxes per class excluding ignore/unaccepted boxes, using the same filters as `snapshot_owner :571-583`). The builder never reads frames (pixels are read only by `folds audit`, 6.4, for dHash) and never prints codes' content beyond counts; stdout is counts-only JSON. The output file is written to the path given (Mac side: generate on the server, `scp` the JSON back through the owner's SSH pane, review, commit). A second command `renoda-data folds verify <manifest>` re-derives counts and checks all invariants of 5.2 against the live private root (used at export time too).

**Gate (labels frozen).** `folds build` runs only after the separate labelling session has finished (era6 served, registries and new-class labels complete for all 60 codes; 6.5). From the build until the f5 export the labels of M01–M60 are frozen: the manifest pins them by hash (section 5) and any change fails export with `FoldLabelsChanged`; a label change requires a rebuilt manifest (new `id`, e.g. `-v2`) and re-running all folds.

## 5. Manifest schema (`folds-2026-11-v1.json`, committed, codes and counts only)

```
{ "schema": 1, "id": "folds-2026-11-v1", "algorithm": "folds-algo-v1",
  "builder_source_sha256": "...", "created_at": "...", "rng": {...}, "audit": {"group_pairs": {...counts only...}},
  "inputs": {"site_id":"erkanlar-ayvali","codes":[60 codes],"excluded":["E01"],
             "known_groups":{"GA":[...],"GB":[...],"GC":[...]},
             "batch_boundaries":["M21"],"block_size":3,
             "weights":{"frames":1,"coverage":1,"batch":0.5,"class_share":0.5},
             "input_counts_sha256":"..."},          // hash of the per-code count table
  "groups": {"B01":["M01","M02","M03"], ... },
  "code_counts": {"M01":{"frames":59,"boxes":N,"class_boxes":{"sofa":n,...},"labels_sha256":"<sha256 of labels.json bytes>","era6_registry_sha256":"<sha256 of the code's era6 registry/snapshot file>"}, ...},
  "folds": [ {"id":"f1","seed":20261107,"draws":K,"score":x,
              "split":{"train":[...36],"val":[...12],"test":[...12]},
              "group_split":{"train":["B01",..],"val":[..],"test":[..]},
              "counts":{"videos":{"train":36,"val":12,"test":12},
                        "frames":{...},"boxes":{...},
                        "class_boxes":{"train":{...},"val":{...},"test":{...}}},
              "coverage_warnings":[...] }, ... ],
  "statement": "Single-store grouped repeated splits; tests overlap between folds; not unseen-store." }
```
`sha256` of the file bytes is pinned in the export config (6.1); editing the file after the fact invalidates exports.

### 5.2 Invariants (checked by `folds verify` and by the exporter)
Each fold: train/val/test disjoint, union = the 60 codes, sizes 36/12/12, every group wholly inside one split, every code present, `kind=store`, `site_id` identical for all, `role=train`, labels finished, no pending boxes, `code_counts` equal the live recount (frames and boxes), no two folds with identical test sets, the video SHA-256 sets of the three splits are pairwise disjoint (guards the same video ingested under two codes). `labels_sha256` and `era6_registry_sha256` of every code equal the live files (`FoldLabelsChanged`, `FoldRegistryChanged`); `folds verify` also prints the per-code train/val/test fold counts and recomputes the RNG self-check digest. Both `folds verify` and `snapshot_owner` perform the comparison (the exporter hashes the same `raw` bytes it already reads, `export.py:517`, and compares with the manifest before using them).

## 6. Exporter changes (`ml/detector-data`)

### 6.1 Config and CLI
- `public_meta.load_export_config` (`public_meta.py:81`): allow `owner.fold: {manifest: folds/folds-2026-11-v1.json, id: f1, sha256: <hex>}`; when present `owner.codes` must be `fold` (or omitted → derived) and `owner.val_codes` must be empty (`FoldWithValCodes` otherwise). Manifest path resolves relative to the package root and must stay inside it. Add `fold` to the allowed top-level key check (`:90`) only inside `owner`.
- New configs: `configs/folds-2026-11-f1.yaml … f5.yaml` (identical except `fold.id`; see 6.5 for the class list). Public section copied from `second-2026-10-all.yaml` unchanged (`manifest`, `train_total_cap: 10000`, `train_per_class_cap: 6000`, `seed: 20261017`).
- Command: reuse `renoda-data export <name> --config configs/folds-2026-11-fN.yaml` (`cli.py:44-47`); `export_dataset` (`export.py:715`) branches on `config['owner'].get('fold')`. `export-test` is untouched and **rejects** configs that contain `fold` (`FoldConfigNotAllowedForTest`). Export names: `folds-2026-11-f1` … `f5`.

### 6.2 `snapshot_owner` (`export.py:486`)
- Fold mode: load and verify the manifest (sha, invariants 5.2 against live `meta.json`); `requested` = fold codes. Keep role rule: `role=='train'` required (no `calibration`, no `test` roles, no relabelling; `:503`). Keep `kind` rule: fold mode requires `kind=='store'` (`FoldStoreRequired`), so homes can never enter via this path.
- Split per code from the manifest: `'train'|'val'|'test'` replaces line 541. Everything else is kept verbatim: single read of `labels.json`, pending-box check, era decision/snapshots (`:524-536`), reviewed-frames-only, `min_box_px`, ignore regions, `instance_id` checks. Add to each owner image: `split` (`'train'|'val'|'test'`), `video_code` is already `code`. Store-test images additionally carry `domain: 'store-fold-test'`; val owner images `domain: 'store-fold-val'`.
- The "PhysicalIdentityRequired" test-only checks (`:577`) stay test-mode only; fold test frames are ordinary reviewed labels (the same rule applied as train/val).
- Replace the final check at `:587` with: all fold codes must be present in `metadata` (`RequestedRecordUnavailable`).
- **Fold-mode invariants (hard failures):** every code `kind=='store'` (`FoldStoreRequired`; a home code in the list is rejected, with a test), `site_id == manifest.inputs.site_id`, requested set == the manifest's 60 codes exactly (no more, no fewer; `all-finished` is not accepted in fold mode), `owner.val_codes` forced empty (`FoldWithValCodes`), labels/registry hashes as in 5.2.
- `export.json source_sha256` (`export.py:~753`) additionally includes `folds.py` so the export records the exact builder/verifier source.

### 6.3 `assert_splits` (`export.py:592`)
New param `fold=None`. In fold mode: split of a code comes from the manifest (not `val_codes`); the video-hash leak loop (`:597-612`) runs over three splits unchanged (`VideoSplitLeak`); `SiteSplitLeak` (`:615-619`) is replaced by: all multi-split sites must consist solely of manifest codes (otherwise `SiteSplitLeak`), and the return value is `dict(val_same_site=True, test_same_site=True, reason='fold-cv')`. The `TestTrainingLeak` scan (`:620-626`) stays as is for `not test` (it forbids a held-out `role=test` home from sharing site/video with any training code — the home held-out guarantee is unchanged). Home path (`val_codes`, `test=True`) behaviour is byte-identical when `fold is None`.

### 6.4 Near-duplicates, public rows, outputs
- `drop_near_duplicates` (`:638`): index dHashes of **val and test** records (`record['split'] in ('val','test')`); drop train records within distance 6 of either (public train rows included). Additionally drop **val** owner/public records within distance 6 of a **test** record (test frames are never dropped; counted separately as `dropped.near_duplicates_val_vs_test`). Separate drop counters per target split (`train_vs_val`, `train_vs_test`, `val_vs_test`) go into `stats.json`. Existing home/test path: records have only train/val, so behaviour is unchanged (add a unit test for equality).
- Public rows: `cached_public` records keep `train`/`val` (`public_meta.py:655`); **public test rows do not exist and are not created**: public records never enter `test.json`, and the public-val set is composed exactly as before (all public val rows, flickr group handling `_drop_flickr :520`, `_select :543` unchanged). `test.json` is store-only. Public `val` rows stay in `val.json` beside the 12 store val videos; the evaluator reports them as separate domains so `public-val` mAP50 is comparable.
- `write_outputs` (`:669`): `coco` splits become `('train','val','test')` when fold mode; `test.json` is written only in fold mode. `stats.json` gains per-split `images`, `boxes`, `class_box_counts` for test.
- Manifest `export.json` (`:746-758`): `codes` gains `test`; new `fold = {manifest_id, manifest_sha256, fold_id, seed, algorithm, group_split}`; `tainted = {"val_same_site": true, "test_same_site": true, "reason": "fold-cv"}`; `config_sha256` already covers `fold.sha256`.
- Ledger row `export:<name>` (`:768`): `codes={train,val,test}`, `site_ids`, `video_sha256`, plus `fold_id`. `codes_in_run` flattens dict values already (`data.py:35`), so `heldout_check` keeps forbidding future held-out tests from these sites/videos.
- Forgotten checks (`check_forgotten`, `:630`) run at the same three points (`:732`, `:762`, `:773`) over all fold codes; unchanged.
- **Cross-video dHash audit gate.** New `renoda-data folds audit` (and the same function at export time, fold mode): for the frames of groups placed in *different* splits, count dHash pairs at distance <=6 and report pair counts per group pair (counts only; manifest `audit.group_pairs` stores the build-time counts). If any cross-split group pair exceeds `audit_max_pairs` (set in the fold config, initial value calibrated on the build-time counts and agreed with the owner before f1) the export fails with `GroupOverlapAudit`. The orchestrator then brings a *proposed* group merge to the owner; groups are owner-approved and are never auto-merged. This is a gate, in addition to train-side near-duplicate removal. (Frames are read only to hash, exactly as the exporter does.)
- **Canonical order (byte-identical non-fold exports).** Records are sorted by `(split, code, frame_id)` for owner rows and `(split, source, key)` for public rows before ids are assigned in `write_outputs`; JSON keys are written in a fixed order. Only when `fold is None` the output must be byte-identical to the pre-change exporter on the existing fixtures (test: export the fixture with old and new code paths, compare `train.json`/`val.json`/`stats.json` bytes). If the old order is not already canonical, the new sort is introduced first in a separate commit and the golden bytes are regenerated there, so the fold changes are checked against a fixed baseline.

### 6.5 Class list and hard precondition (owner decision 2026-11-07)
Class list = the current 65 classes (era6). The class rollout (`CLASS_ERAS[-1]` era6 `served_from`, per-video era6 registries/snapshots, server detector-data update, completing missing new-class labels for M01–M60) is done by a **separate labelling session and is not part of this spec; this work must not edit `CLASS_ERAS` or `classes.json`** (merge-conflict avoidance). **Hard precondition:** fold export runs only after `CLASS_ERAS[-1]` is era6 with `served_from` set and all 60 codes have era6 registries; `folds verify`/export fail closed (`UnknownClassEra`, `EraSnapshotMissing`) otherwise. Per-video exhaustive scope comes from those registries, unchanged (no widening). Fold changes live in new code plus `snapshot_owner`/`assert_splits`/`write_outputs`, the trainer and the evaluator. Public-val: report mAP50 on (a) all 65 classes and (b) the 61 shared classes (evaluator option `--classes-subset 61`, 7.4) for the comparison with 0.321; if public-val images/boxes on the 61 shared classes differ from `exports/second-2026-10-all/stats.json`, state it in the report.

## 7. Trainer and evaluator changes (`ml/detector-train`)

### 7.1 Export acceptance (`train.py:78-116`)
`exported()` today accepts a tainted dict only with key `val_same_site` and `--allow-tainted-val`. Change: parse `tainted` as a dict; if the manifest has a `fold` block, recompute `sha256(folds file)` is not possible on the trainer side, so require `fold.manifest_sha256` is 64-hex, `reason=='fold-cv'`, keys exactly within `{val_same_site,test_same_site,reason}`, `codes` has `train/val/test` and `val.json`+`test.json`+`train.json` exist; **and** the `runs.jsonl` export row (`export:<name>`) exists with `fold_id`, `fold_manifest_sha256`, `codes.test` and `codes` all equal to the `export.json` `fold` block and `codes` (any mismatch → `FoldLedgerMismatch`), then the taint is accepted **without** `--allow-tainted-val`. `check_epoch_export` (`train.py:244`, called each epoch) applies the same rule (it re-reads `exported()` with the same acceptance and compares the export sha as today), so a tampered export or ledger during a run stops training. Any other taint (no `fold`, other keys, `reason` missing) keeps the current rule (needs the flag; unknown keys → `InvalidValidationTaint`). Home/held-out exports (`eval/`) never carry `fold`, so nothing weakens. Record `fold_id` and `fold_manifest_sha256` in the run ledger row (`train.py:329`), and the ledger-check `row['codes'] != manifest['codes']` (`:99`) keeps working with three keys. The trainer must never open `test.json` in `fit`: `_fit` only reads `train.json`/`val.json` (`:106,360,417,486`); add a test that asserts `test.json` is not opened during `fit`.

### 7.2 Init and selection
All folds: same `seed=20261017`, same architecture, no weights loaded. Final EMA checkpoint is the evaluated model; val is monitoring plus `chosen_score` selection on **public-val only** (existing rule, `evaluate.py:365-372`). The chosen score definition is stored in `model.json` and applied unchanged to the test split. No test-based decisions of any kind.

### 7.3 `evaluate --split test` (`train.py:557`, `cli.py:25-27`)
New branch: `split == 'test'` →
- requires the run ledger row to have `fold_id`, run `status.json` state `completed` and no `.active`; requires `exports/<export>/test.json` categories equal training categories (same check as `:582`);
- **once only, crash-safe:** before inference writes `runs/<id>/test/.evaluating` (checkpoint sha, time). On success it writes `metrics.json|md` to temp names and atomically renames them, then atomically creates `.evaluated`; only then is `.evaluating` removed. A second call with `.evaluated` fails with `TestAlreadyEvaluated`. A retry after a crash (`.evaluating` present, no `.evaluated`, **no metrics file**, checkpoint sha identical) is allowed once per crash and recorded in the ledger (`test_retries`); with any metrics present or a different checkpoint sha it fails (`TestEvaluationInconsistent`). No override flag.
- calls `evaluate_dataset(..., annotation=exports/<n>/test.json, output=runs/<id>/test, allow_eval=False, chosen_score=model.json.chosen_score, iou_sweep=True, full set; `test_conf`/thresholds unchanged)`. `ExportDataset` already accepts `exports/` paths (`data.py:67`) and refuses `eval/` for training.
Also run a final `evaluate --split val` after training with `iou_sweep=True` so public-val and store-val mAP50-95 exist (cost: small).

### 7.4 Evaluator (`evaluate.py`)
- **mAP50-95.** Generalise `_match` (`:143`) with an `iou_threshold` argument (default .5, existing behaviour byte-identical). Add `IOU_GRID = [.50,.55,…,.95]`. New `iou_sweep` flag in `evaluate_predictions`/`evaluate_dataset` (default False so in-training evaluations at `train.py:486` keep their cost). When True each class returns `ap5095` = mean of AP over the 10 thresholds using the same `_ap` (101-point, monotone envelope), the same exhaustive-scope eligibility (`exhaustive_category_ids`), the same ignore-region rule (a detection that fails IoU but sits >=50% inside an ignore region is ignored at every threshold) and the same greedy per-class matching; plus `ap_by_iou` (10 floats). Domain aggregates: `mean_ap50` (existing), `mean_ap5095`, both over classes with GT (`ap is not None`), plus the co-headline `mean_ap50_ok_classes`/`mean_ap5095_ok_classes` over classes with `status=='ok'`. The key is named `mean_ap50_95` (hyphen-free `mean_ap5095` is the same value; one name is used in code and reports: `mean_ap50_95`).
- **Store fold domains.** `_domain` (`:134`) maps `image['domain']=='store-fold-test'` → `store-test`, `'store-fold-val'` → `store-val` (checked before the name-based `test`/`calibration` rule, so an export name containing "test" cannot reclassify). Both are `home=True` for the bootstrap but the unit is **`code` (video)**, not `site_id`: `_bootstrap` gets a `unit_key` (`'site_id'` for homes, `'code'` for store-fold domains) and requires >=3 units (12 here). The `site_insufficient` check (`:225-231`) uses unit count for these domains; the `boxes<20` rule stays (`insufficient`).
- **CIs (domain level).** Per-class AP50 and AP50-95 intervals are descriptive. The headline intervals are computed by **one shared video-cluster resample per iteration applied to all classes simultaneously** (same drawn videos for every class), recomputing every class AP on the resample and then the domain mean. The class set is fixed to the classes with GT in the *point estimate*; a class whose resample has no GT is excluded from that draw's mean consistently (counted in `undefined_draws`, not treated as 0). **1000 draws** for store domains (store test/val have ~700 frames; cheap); public-val keeps image-level units and 200 draws for its mean. With only 12 video clusters the interval is coarse (reported as such; do not read it as precise). `insufficient` for store domains uses the unit (video) count and box count (`boxes<20` or fewer than 3 videos with GT for that class), not site count. **Headline numbers** = `mean_ap50` and `mean_ap50_95` over *all* classes with GT, with a co-headline over `status=='ok'` classes; per-class values stay in the table.
- `--classes-subset N` (evaluate only, report-time): additionally emits `mean_ap50`/`mean_ap5095` over the first N categories (N=61) so public-val is comparable to 0.321. Never changes model or thresholds.
- `_markdown` (`:250`) adds AP50-95 columns and the single-store caveat line.

### 7.5 Aggregate report
New `renoda-train folds-report --runs yolox-folds-2026-11-f1-full,... [--out folds-2026-11-v1]` (`cli.py`), module `renoda_train/folds_report.py`. Reads only the runs' `test/metrics.json` and `metrics.json`, writes `runs/folds-report-<out>/report.json|md` (private root, counts only) and prints a small JSON summary. Contents: per fold and mean ± sample std (ddof=1, n=5) for store-test `mean_ap50`, `mean_ap5095`, public-val `mean_ap50` (all classes and shared-61); per class mean ± std of AP50 and AP50-95 over the folds where defined with `n_folds_defined`; split sizes per fold; the statement of 1. Refuses mixed profiles (pilot + full) or missing/unfinished folds; refuses to mix runs from different fold manifest shas.

## 8. Leakage safeguards and tests

Safeguards kept: video-hash disjointness across all splits (`VideoSplitLeak`), no duplicate `(code, frame)` key, unregistered-video check, dHash removal vs val AND test, Flickr group handling, `check_forgotten` x3, ledger row, `TestTrainingLeak` and `heldout_check` (home path), `ExportExists`, config-hash publication check, trainer never reads `test.json` in `fit`, test evaluated once with locked score definition. New safeguards: manifest sha pin, group-integrity and exact-size assertions, `FoldConfigNotAllowedForTest`, fold taint only valid with `fold` block.

Unit tests (synthetic temp roots and numeric metadata only; no real data, pattern of `tests/support.py`, `test_export.py`):
- `detector-data/tests/test_folds.py`: group derivation reproduces the 18 groups (M50 in GC, leftovers {M19,M20} and {M37} stay separate blocks, no block crossing M20|M21, GA/GB/GC intact); exact-fill gives 36/12/12 over many seeds; determinism (same seed → identical JSON bytes); five seeds yield distinct test sets; GC can land in val/test with {M37} (R2); `NoFeasibleSplit` when impossible; coverage-warning behaviour; counts only (assert no pixel/path fields); `folds verify` fails on a tampered manifest, a missing code, a non-store kind, a non-train role, a duplicated video hash across codes.
- `test_export_folds.py`: fold export writes `train/val/test.json` with expected image counts and `domain` fields; every group wholly in one split; test export path still rejects `fold` config; `export-test` and `val_codes` outputs byte-identical to the previous behaviour on the existing fixtures; manifest/ledger fields (`tainted` dict, `codes.test`, `fold`); near-dup: a train frame identical to a test frame is dropped, a val frame identical to a test frame is dropped, a test frame never dropped; shared video hash in two splits raises `VideoSplitLeak`; forgotten code raises `ForgottenExportInput`; unfinished/pending labels raise; public val rows present only in val, never in test.json.
- `detector-train/tests/test_fold_train.py`: `exported()` accepts fold taint without flag, rejects fold block with wrong reason/extra key/non-hex sha, still requires `--allow-tainted-val` for plain `val_same_site`; `fit` with a fake experiment never opens `test.json` (spy on `Path.open`/`read_json`); `evaluate --split test` refuses incomplete runs, non-fold runs, second invocation; writes under `runs/<id>/test`.
- `test_evaluate.py` additions: IoU sweep on handmade boxes (a box with IoU .7 contributes AP at thresholds <=.70 only: AP50-95 = known fraction); default-off path equals old AP50 exactly; ignore-region behaviour at all thresholds; `store-test` domain uses video bootstrap; name-based misclassification regression ("test" in export name); `--classes-subset`; empty-GT classes excluded from the mean and listed.
- `test_folds_report.py`: mean/std on synthetic metrics, refuses mixed profile/sha/missing folds.
- Added tests per review: labels/registry hash mismatch (`FoldLabelsChanged`/`FoldRegistryChanged`); fold mode with a home code, wrong site_id, an extra or missing code, non-empty `val_codes`; audit gate failure above threshold and pass below (synthetic images with controlled dHash); exact enumeration finds all pairs on a toy group set and proves `NoFeasibleSplit`; R2 (GC in test); coverage term lowers repeated test videos; RNG self-check; shared-resample CI (identical draws across classes, undefined handling, 1000-draw determinism); crash-safe test marker (`.evaluating` crash retry allowed once, with metrics present refused, checkpoint change refused); fold taint ledger tests (7.1); canonical-order byte-identity for non-fold exports.
- `test_cli`: `evaluate --split test` smoke is done on a **synthetic fixture** (tiny images/export) in CI and on the server's synthetic tests, never on real data before the planned f1 test.
Gates: `uv run pytest -q` and `uv run ruff check` in both packages (offline per README).

## 9. Deploy and preflight (owner's SSH pane only; no sudo; counts-only output)

1. Local: commit the implementation on `feature/detector-folds`; independent code and security review covers the **whole `ml/` diff since b5b23791** (16 commits, not only this branch), tests green; record the commit hash `C` (40 hex).
2. Build the deploy tree from git, not from the working directory: `git archive C ml/detector-data ml/detector-train | tar -x -C <clean dir>`; compute a tree sha256 (sorted `sha256sum` of every file, then sha256 of that list). On the server (via the owner's SSH pane): back up the current `~/renoda/detector-data` and `~/renoda/detector-train` code directories (`cp -a` to `~/renoda/code-backup-b5b23791/`), transfer the archive, extract into a clean dir, recompute the tree sha256 and require it to equal the Mac value; then copy-only `rsync -a` (no `--delete`, exclude `.venv`, `__pycache__`, private data) into the two code dirs. Write `C` and the tree sha256 to `.deployed-commit` in both. Export `RENODA_DATA_GIT_COMMIT=C` and `RENODA_TRAIN_GIT_COMMIT=C` in the run shell (the copied tree is not a git repo; `export.py:658`/`train.py:67` require 40-hex). Preflight that `UV_OFFLINE=1 uv sync --frozen` works in both (the offline cache must satisfy the lockfile; if not, stop and ask the owner before any network sync), then `uv run pytest -q` (synthetic tests only).
3. Preflight (counts only): `renoda-data status --json` shows 60 finished M; era6 served + registries readable (hard precondition 6.5; `folds verify` calls `era_decision` for all 60 codes and prints only pass/fail counts); run `folds audit`; `folds build` (only after the labelling session, 4.3 gate) → manifest; copy back, review (sizes, coverage warnings), commit in repo, redeploy `folds/` and set the `sha256` in the five configs.
4. Dry run: export `folds-2026-11-f1` and read `stats.json`; compare public-val numbers on the shared 61 classes (6.5); only then train.

## 10. Run sequence (server tmux `folds-2026-11`, sequential, one GPU)

```
cd ~/renoda/detector-data
uv run renoda-data export folds-2026-11-f1 --config configs/folds-2026-11-f1.yaml   # repeat f2..f5 just before each fold
cd ~/renoda/detector-train
# pilot smoke on fold 1 (pipeline check, ~1.3 h); real-data pilot runs fit + val only, the test path was smoke-tested on the synthetic fixture
uv run renoda-train fit --export folds-2026-11-f1 --profile pilot
uv run renoda-train evaluate --run yolox-folds-2026-11-f1-pilot --split val
# (no --split test on the pilot with real data; the first real test evaluation is fold 1 full)
# five full folds, one after another (script loops; stops on first failure)
for n in 1 2 3 4 5; do
  renoda-data export folds-2026-11-f$n ...   (skip f1, already exported)
  renoda-train fit --export folds-2026-11-f$n --profile full --run-suffix v1
  renoda-train evaluate --run yolox-folds-2026-11-f$n-full-v1 --split val
  renoda-train evaluate --run yolox-folds-2026-11-f$n-full-v1 --split test
done
renoda-train folds-report --runs yolox-folds-2026-11-f1-full-v1,...,yolox-folds-2026-11-f5-full-v1 --out folds-2026-11-v1
```
Rules: pilot run ids carry `-pilot`, full `-full-v1` (the suffix keeps a re-run from colliding); never pass `--allow-tainted-val`; never `--resume` into a different fold; a crash is resumed only for the same run id with `--resume`. Output is counts-only JSON (existing CLI behaviour); progress checked with `renoda-train status` and `status.json`. A watcher script (counts only, no pixels) may poll `status.json`. GPU temperature stop policy (`Temperature`, `StopPolicy`) unchanged. The loop script lives in the repo (`ml/detector-train/tools/run_folds.sh`) and prints no paths with video codes.

## 11. GPU time estimate

Owner figures: pilot ~1.3 h, full ~4.5 h per fold. Total = 1.3 + 5*4.5 = 23.8 h training + per-fold final val+test evaluation with the IoU sweep (~10 min each, 5 folds ≈ 1 h) + exports (~10 min each) ≈ **25–26 h** wall clock, i.e. about 1.1 days if run back to back; the full profile's 40 h cap per run is far above the estimate. Epoch-1 `projected_wall_clock_seconds` is logged and compared with 4.5 h (fold 1 full) before continuing: a >30% overrun pauses the loop for the owner.

## 12. Reporting format

Per fold (markdown + JSON, counts only, no frames/paths): fold id, seed, manifest sha; group membership; video lists per split; frames/boxes per split; per-class box counts per split; profile/epochs; store-test mAP50 and mAP50-95 (with video-bootstrap 95% CI), per-class table (class, test images, boxes, AP50, AP50-95, status; classes with no test GT listed as undefined); store-val metrics for every fold (mAP50, mAP50-95, per-class, same format as test); public-val mAP50 (all classes and shared-61) next to 0.321; chosen score definition; near-dup counts; coverage warnings. Aggregate: mean ± std table of the three headline numbers, per-class mean ± std with `n_folds_defined`. Standing caveats: single store (see 1), classes with <20 test boxes flagged `insufficient`, 5 repeated splits are not independent, public-val comparison caveat if the class list or train composition differs from the previous run (36 vs 12 store videos in train), 65 vs 61 classes (use the shared-61 figure), random init and final-EMA checkpoint (no best-epoch selection).

**Methodology note (owner goal: find the most reliable training approach by rotating M sets).** Choose the recipe and settings on val (store-val and public-val) only. Test is reported per fold and aggregated (mean ± std); it is never used to pick a "best fold" model or to tune (selection bias). Folds with different M sets measure recipe stability, not a model to ship. The final model trained on all 60 videos has no internal test split; a fresh unseen store/home is needed for an independent estimate.

## 12b. Delivery parts (separate reviewable commits, each with its own tests and acceptance)

- **Part A — folds and exporter** (`folds.py`, manifest, `folds build|verify|audit`, `snapshot_owner`, `assert_splits`, `drop_near_duplicates`, `write_outputs`, configs, canonical-order commit). Tests: `test_folds.py`, `test_export_folds.py`. Acceptance: criteria 1–3 below, plus byte-identical non-fold exports and all existing detector-data tests unchanged. Part A is complete before B starts.
- **Part B — trainer and evaluator** (fold acceptance with ledger match, `check_epoch_export`, `evaluate --split test` with crash-safe marker, IoU sweep, store domains, shared-resample CIs). Tests: `test_fold_train.py`, extended `test_evaluate.py`, `test_cli`. Acceptance: criteria 3–4 below on synthetic data; default (no sweep, no fold) evaluator output byte-identical to before.
- **Part C — reporting and operations** (`folds-report`, `--classes-subset`, `run_folds.sh`, deploy procedure with tree sha). Tests: `test_folds_report.py`, shell script dry run on a fake root. Acceptance: criteria 5–6, preflight on the server, then pilot f1.

## 13. Acceptance criteria

1. `folds build` yields the committed manifest; `folds verify` passes against the live root; invariants 5.2 hold; five distinct tests; counts match.
2. Fold export writes all three COCO files, ledger row and manifest as in 6.4; all existing leakage checks pass; export of the same fold twice is byte-identical in `train/val/test.json` modulo ids order (deterministic).
3. The existing home path (`export`, `export-test`, `val_codes`, `--allow-tainted-val`, `evaluate --split eval/<name>`) passes the full existing test-suite unchanged.
4. Pilot f1 completes (40 epochs) and `evaluate --split val` produces `metrics.json` with AP50 and AP50-95 for store-val and public-val; the test path (marker, once-only, crash retry) is proven on the synthetic fixture, not on real data.
5. Five full folds complete with test evaluated exactly once each; `folds-report` produced; reports contain every item in section 12 including the single-store sentence.
6. Independent code, evaluator-metric and security/leak reviews pass; tests and lint green in both packages; server `.deployed-commit` recorded; no unreviewed script touched private data.

## 14. Risks

- **Era6/taxonomy gate (6.5)**: export is blocked until the separate labelling session delivers era6 served + registries for all 60 codes and completed new-class labels; schedule depends on it.
- **Score variance**: 12 test videos x ~60 frames (~700 frames); many classes will have <20 test boxes (status `insufficient`); report CIs; per-class AP50-95 will be noisy.
- **Scene overlap beyond known groups** (e.g. same shelves in adjacent videos not listed): consecutive blocks mitigate; near-dup removal is a second guard for train only. Residual optimism in test numbers is likely; stated in reports. A cross-video dHash audit (counts of near-duplicate pairs across splits per fold) is included in `folds verify` as informational output.
- **GC is 11 videos**: it fits val/test only with `{M37}`; fold diversity is limited (R2 forces at least one fold with GC outside train).
- **Evaluator regression**: IoU sweep and domain changes touch the shared evaluator; mitigated by default-off flag, byte-identical default tests.
- **No pretrained init / no best-checkpoint selection**: results are final-epoch from-scratch numbers; not comparable to pretrained-detector literature. Public-val 0.321 is the only direct anchor.
- **Run time/GPU thermals**: 25 h unattended; loop stops on first failure; resume per run id only.
- **Test leakage by process**: someone running `evaluate --split test` early; blocked by completed-state and once-only marker, not by secrecy of test.json (it is a plain export file; the group is trusted).

## 15. Open questions for the owner

None blocking in this spec. Resolved 2026-11-07: 65 classes with the class rollout as a separate session and hard precondition (6.5); grouping with M50 in GC and non-merged leftovers (4.1); from-scratch init with fixed seed and final EMA. Remaining dependency: delivery date of the era6 rollout and new-class labels.


## Architect review 2026-11-07 (APPROVE WITH CHANGES) — changelog

1. Per-code `labels_sha256` and era6 registry hash pinned in the manifest and compared by `folds verify` and `snapshot_owner`; labels frozen until the f5 export; `folds build` only after the labelling session (4.3, 5, 5.2).
2. Domain CIs: one shared video-cluster resample for all classes, fixed class set, 1000 draws, coarse-CI note, unit-based `insufficient`, headline plus ok-class co-headline (7.4).
3. Trainer fold acceptance requires the matching ledger row; `check_epoch_export` applies it; tests (7.1, 8).
4. Sequential generation with an explicit coverage term; GC in test at least once if feasible; `folds verify` prints per-code fold counts (4.2).
5. Exact subset enumeration, provable `NoFeasibleSplit`, pinned RNG with self-check (4.2).
6. Crash-safe `.evaluating`/`.evaluated` test marker and retry rule; real-data pilot runs val only; test path smoke-tested on a synthetic fixture (7.3, 10).
7. Fold-mode invariants (store kind, site_id, exact 60 codes, empty `val_codes`), `folds.py` in `source_sha256` (6.2).
8. Cross-video dHash audit is a gate with `audit_max_pairs`; failures lead to a proposed (never automatic) group merge for the owner (6.4).
9. Deploy from `git archive` into a clean dir with tree-sha comparison and `.deployed-commit`; offline `uv sync --frozen` preflight; review covers the whole `ml/` diff since b5b23791 (9).
10. Work split into Parts A, B, C with their own tests and acceptance (12b).
11. Canonical record order defined; byte-identical non-fold export test (6.4).

## 16. Planned follow-up: pretrained-init A/B (owner added to plan 2026-11-08)

Not part of the f1–f5 runs; starts only after `folds-report` and with owner approval of its spec.

- **Question:** does COCO-pretrained YOLOX-S init beat from-scratch on store videos?
- **Design:** retrain fold 1 with the identical manifest, 65 classes, `full` profile, seed and final EMA; only the init changes. Compare on **val only** (store-val and public-val, plus the shared-61 public-val figure) against `yolox-folds-2026-11-f1-full-v1`. Test is not used to choose (section 13 methodology). About 5 h on the 4070 Ti.
- **Prerequisites:**
  - Licence check of the official YOLOX-S weights (Apache-2.0) and of the COCO training data, recorded before download.
  - The weight file is downloaded from the official release only, with a sha256 recorded.
  - Trainer support for a pinned weight path (today: "no pretrained-weight path"). This needs its own spec, an architect review, tests and a deploy.
- **Decision rule (proposal):** adopt pretrained for the final 60-video model if store-val ok-class mAP50 improves clearly beyond the fold-1 CI and public-val does not regress. Otherwise keep from-scratch.
- **Further candidates, lower priority:** YOLOX-M or a larger input size (small objects; costs mobile latency); more diverse non-store data (E homes); class merging or more labels for rare classes.

## 17. Results (2026-11-09, `folds-report` folds-2026-11-v1)

All five full folds completed, each in 4.6–5.4 h (14:17Z 11-08 to 16:31Z 11-09), with no evaluation
failures. Manifest sha256 `37de81da…b225`.

| Metric (mean ± std, n=5) | mAP50 | mAP50-95 | mAP50 ok classes |
|---|---|---|---|
| store-test | 0.226 ± 0.065 | 0.144 ± 0.040 | 0.371 ± 0.064 |
| store-val | 0.219 ± 0.048 | 0.142 ± 0.031 | 0.392 ± 0.073 |
| public-val (65 classes, and shared 61) | 0.329 ± 0.005 | — | — |

- **Comparison with the previous run.** Public-val shared-61 0.329 against 0.321 for
  `yolox-second-2026-10-all-full`. The shared-61 figure equals the 65-class one because the 4 new classes
  have no public-val ground truth.
- **Per fold.** Store-test mAP50 was 0.196, 0.189, 0.244, 0.170 and 0.332 for f1–f5.
- **Strong classes** (store-test AP50 ≥ 0.45): sofa, table, wardrobe, rug, cabinet, cushion,
  room_divider, painting_frame, mirror, bed.
- **Near zero:** most kitchen and appliance classes (single-video coverage), pendant_light, table_lamp,
  curtain, glass_door, wall_sconce, linear_light, small_appliance.
- **No store ground truth at all:** bathroom classes, led_panel, troffer_light, ceiling_light.
- **Follow-up.** The pretrained A/B is deployed as ba28fa76. Weights sha256 `f55ded71…3a30`.

## 18. Quality targets (owner-approved 2026-11-10)

**Product goal.** When a user scans a room with the phone, the on-device detector (Core ML) finds the
furniture and fixtures. The M9 pipeline then matches each detected box to a catalogue product or a
"benzer" (similar) suggestion.

1. **Core furniture: AP50 ≥ 0.6 per class.**
   - Classes: sofa, table, wardrobe, cabinet, bed, rug, mirror, cushion, painting_frame, room_divider.
   - Errors in these classes are directly visible to the user.
   - Baseline: 0.45–0.60 on store-test (section 17).
2. **Lighting and ceiling classes are a separate track.** They are not judged against target 1.
   - The owner's salon scan on 2026-11-09 found three gaps (M9 note `M9-1d-C4-false-marks-spec.md` in the
     renoda-m9 worktree):
     - recessed spotlights are about 12 px at the 640 input and almost never detected;
     - chandeliers are confused with AC units and ceiling fans;
     - glass doors, windows and cabinet fronts are detected as mirror.
   - Progress here needs labelled data (downlights, glass, hard negatives) or a high-resolution ceiling
     crop. That work needs its own spec.
3. **Field generalisation is the real acceptance test.**
   - All 60 training videos come from one store (`erkanlar-ayvali`), so the store-test figures describe
     unseen footage of that store only.
   - Acceptance requires a labelled test set from several other homes or stores. That set is never used
     for training or model selection.
   - Target 1 counts as met only when it holds on that set.

The pretrained A/B decision rule (`DETECTOR-FOLDS-02-pretrained-init-spec.md` section 9.8) is separate
from these targets. It only chooses the init recipe for the final model.
