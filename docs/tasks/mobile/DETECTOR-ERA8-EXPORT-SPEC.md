# Era8 (88 classes) export and training gates: spec

Status: rev 2, 2026-11-15. The architect review returned accept-with-fixes; all 14 items are applied here. Nothing has been run.

Server state:
- Deployed code: `59225b4f`.
- Era8 `served_from`: 2026-11-15T13:58:57Z.
- Registry: `class-eras/era8-homes.json`, 62 homes.

Inputs: `DETECTOR-ERA8-STAIRS-SPEC.md`, `DETECTOR-ERA8-PUBLICATION-RUNBOOK.md`, `DETECTOR-ERA8-REINSPECTION-LEDGER.md` and
`DETECTOR-STAIRS-PLAN.md`. Template: `DETECTOR-ERA7-TIER-A-SPEC.md`.

Markers used below:
- **[server]**: run by the owner, or by the orchestrator via ssh.
- **VERIFY (server)**: cannot be proven from the repo; check on the server.
- The section "Verified on the server" at the end holds facts already checked there.

## Owner decisions (needed before the steps they gate)
**Owner answers (2026-11-15):** O1 approved (download Open Images stairs). O2 = **A** (first export without Commons train;
the 155 Commons test images are hand-labelled and eval-only, before the training run). O3 = keep all stairs, measure later (plan change
accepted). O4 = raise `train_total_cap` by the stairs selection.

- **O1. Open Images stairs download** (gate 3a). Approve network use, disk and the download spec.
- **O2. Commons A or B** (part 4).
  - A: first export without Commons train images; the Commons test set is used only for evaluation.
  - B: wait for the Commons train images.
  - Either way, the 155 hand-labelled Commons test images and their eval path must exist before the 5 h run.
- **O3. Outdoor/monumental stairs: a plan change.** `DETECTOR-STAIRS-PLAN.md:24` asks for a human pass. This spec recommends
  skipping that pass for the first model (part 5).
- **O4. Cap displacement** (part 3). About 3,000 stairs images compete for the 10,000-image public cap. Either raise
  `train_total_cap` by the stairs selection, or accept that other classes lose public images.

## 1. Era8 export config and guard code (repo, one commit)
New file `ml/detector-data/configs/final-2026-11-era8-all60.yaml`, a copy of `final-2026-11-era7-all60.yaml` with these changes:

- **`classes`**: all 88 names in `classes.json` order.
  - Indices 0-84 are the era7 list; 85-87 are `stairs`, `balustrade`, `handrail`.
  - `public_meta.py:91-97` refuses any name not in `classes.json`.
- **`owner.codes`**: M01-M60 with `val_codes: []`, exactly as in era7, so the run stays like-for-like with the era7 model.
- **`strict_scope: true`**: era7-stale means the explicit scope lacks an era7 name (`export.py:816`).
- **`exclude_classes_by_home: {E01: [stairs, balustrade, handrail]}`**: a guard only, because E01 is not in `codes`.
  - It takes effect only if E01 is ever added. The exclusion is applied after the scope union (`export.py:836`), and E01 boxes
    of those classes become ignore regions.
  - Adding E01 is an owner question. It would probably raise `StaleScopeFrames`, because E01 was not part of the era7
    reinspection. VERIFY (server): E01's frame scopes.
  - E02 must never appear in this map (`ExclusionNamesTestHome`, `export.py:731`) or in `codes` (`InvalidExportRole`).
- **`pass2_doubts: doubts/era7-pass2-doubts.json`**: a path relative to the private root, without `~` (`privacy.py:58-76`).
  See part 2.
- **`public.manifest`**: the new `manifest-era8.jsonl` (gate 3a).
  - The era7 config keeps `manifest.jsonl`, so its cache input hashes stay unchanged (`public_meta.py:731-739`).
- **`public.holdout_dhashes`**: new key (part 5).
  - Caps: `train_per_class_cap: 6000` and `seed: 20261017` as in era7.
  - `train_total_cap`: per O4.
- **Test split**: there is no store val or test.
  - Val is the public val pool: Open Images val and test go to `val` (`public_meta.py:683`). That pool has no balustrade or
    handrail boxes.
  - An E02 `export-test` needs its own config with no `pass2_doubts` (`export.py:739`) and no exclusion map.

**Code change A (BLOCKING): federation guard.** The hazard:
- `era8_decision` gives all 88 classes to any frame that is missing from `frozen` (`export.py:587-588`).
- The snapshot freezes only frames that were reviewed at snapshot time (`export.py:335-336`).
- `snapshot_owner` takes the union `exhaustive | explicit` (`export.py:831`).
- So a frame in one of the 53 reverted stores that is reviewed later would get the 3 new classes as negatives, without anyone
  having looked for them. `strict_scope` does not catch this (`export.py:816`).

The fix:
- Under `strict_scope`, raise `ScopeWidensExplicit` when the frame has an explicit scope and `exhaustive(frame) - explicit` is
  non-empty.
- Frames without an explicit scope keep the current behaviour. VERIFY (server): there are none among the 4,090 reviewed frames.
- Tests:
  - a store frame missing from `frozen`, with an explicit 85-name scope, under `strict_scope`, raises;
  - the same frame with `strict_scope` off keeps today's union, so the golden tests are unchanged;
  - an 88-explicit frame and an 85-frozen frame with an 85-explicit scope both pass.

**Code change B: holdout de-dup.** Specified in part 5.

**Config tests** (extend `tests/test_public_meta.py:387-394`):
- Add `('final-2026-11-era8-all60', 88, cap)` and widen the `strict_scope` assert to cover era7 and era8.
- Assert:
  - `classes[:85]` equals the era7 config's list;
  - `classes[85:]` is the stairs group, and the whole list equals `classes.json`;
  - the exclusion map is exactly `{E01: [the 3 classes]}`;
  - `codes` is M01-M60 (no E01, no E02);
  - `pass2_doubts` is relative and has no `~`;
  - `public.manifest` ends in `manifest-era8.jsonl`.
- Keep the E01 exclusion key tested. In a fixture, assert that E01's role is not `test` (`export.py:731`).
- Existing coverage this relies on:
  - `test_class_era8.py:220`: 85-scope frames are not stale under strict scope;
  - `test_class_era8.py:256`: per-home exclusion;
  - `test_class_era8.py:276`: stale frames never get era8 negatives;
  - `test_oi_stairs_map.py`: Open Images Stairs mapping.
- Run the full suite with `RENODA_DATA_GIT_COMMIT` and `RENODA_TRAIN_GIT_COMMIT` set.

**Deploy once, after the read-only check in gate 2.**
- `git diff --stat 59225b4f..<c>` may touch only the config, the tests and the guard and de-dup code (A and B).
- `deploy_detector.sh` rsyncs with `--delete` and refuses while review or train processes are running. Use the runbook's
  stop/deploy/restart sequence; afterwards expect `listening=61/61`.

## 2. Pass-2 doubts sidecar = the era7 doubts, unchanged [server]
- All era8 flags were resolved, either into boxes or "mirror, no box". No era8 doubt region is added.
- Copy the era7 sidecar (see "Verified on the server") from `.tmp` to the durable private path `doubts/era7-pass2-doubts.json`.
  - Its sha256 must be equal before and after the copy. Record it.
  - Use mode 600, under the private root.
- In the real export, `pass2_doubts.sha256` must equal that hash.
- Per-home `applied` and `skipped_*` must equal the era7 export's. VERIFY (server): the era7 export's stats. A difference is a stop.

## 3. Public data: Open Images download (3a) and cache rebuild (3b) [server]
**3a. Open Images stairs download (BLOCKING; needs O1).** The current manifest has no Stairs images; see "Verified on the server".
The download needs a short spec of its own:
- **Source.** The same official CVDF/S3 source as the existing Open Images rows. VERIFY (server): how those rows were fetched.
  That tooling is not in this repo.
- **Per-image fields.** `licence`, `author`, `author_url`, `original_url` and `title`, taken from the `License` column and
  related columns of the Open Images images CSV.
  - `licence_kind` accepts the exact Open Images URL (`export.py:67`).
  - Fill `rotation` from the CSV; non-zero rows are dropped (`public_meta.py:660-663`).
  - `classes` must contain `Stairs` or `/m/01lynh` (`public_meta.py:652`).
- **Scope.** Images that have Stairs boxes: about 4,700 across all splits.
- **Disk.** Set a budget and measure free disk before starting.
- **Manifest.** Back up `manifest.jsonl` and record its sha256. Write a new `manifest-era8.jsonl` holding the existing rows plus
  the stairs rows, in the same schema.
- **Stop points.** Approval, a dry-run count, the download itself, then the sha256 ledger.

**3b. Cache rebuild.** `uv run renoda-data public prepare <era8 config>`. It runs offline.
- The cache is keyed by config sha plus input hashes (`public_meta.py:727-750`). A new `cache/<sha>/` is built and the era7 cache
  is left in place. `class-map.json.pre-era8` already exists.
- **Expected counts:**
  - stairs positives come only from single, non-depiction boxes (at most 3,225 single boxes across Open Images);
  - group-of, depiction and IsInside boxes all become stairs-specific ignore regions (`public_meta.py:466-468`), so IsInside boxes
    are not dropped;
  - Open Images and LVIS supply no balustrade or handrail boxes.
- **Report**, by split:
  - images and boxes with category 86;
  - stairs ignore regions;
  - images with 86 in `exhaustive_category_ids`.
- **Cap diff (O4).** Stairs is the rarest class, so `_select` (`public_meta.py:567-589`) picks its images first. Compare per-class
  public counts with the era7 cache and report any class that drops by more than 10 %.
- **Licence tally.** Count the distinct `attribution.licence` values through `licence_kind`. Anything outside Open Images CC BY 2.0
  and the known LVIS/COCO ids is a stop. `write_outputs` also raises (`export.py:995-997`).

## 4. Commons path
Already on disk: the Commons download is done (see "Verified on the server").

VERIFY (server):
- The Commons manifest has a per-file title, author, licence and sha256.
- Every licence string passes `licence_kind` (`export.py:82-100`).
- `prelabels-train.json` holds only train titles (0 test titles). Record which classes it contains.

Not yet in the repo:
- a third public source: `_source` (`public_meta.py:254-260`) knows only `openimages` and `lvis`;
- a public-image review path;
- any eval of public images outside the export val split (`export-test` only snapshots owner homes).

The Commons spec (architect review required) must fix these points:
1. **Rows.** Set `exhaustive_category_ids` only to the classes a human reviewed, i.e. the stairs group.
   - Teacher prelabels of other classes are never positives or negatives without review.
   - Unreviewed classes are federated.
2. **Licence.** CC BY-SA attribution goes into `ATTRIBUTION.csv` and the lawyer pack. Release is gated on it.
3. **Source.** Either source `commons` in a manifest (train only, for option B) or a separate COCO file. Never a fake home.
4. **Review tool.**
   - Test images: labelled from scratch. Prelabel and pending boxes are refused in code when split=test.
   - Train images: every teacher box is reviewed.
5. **Eval.** The 155 test images become `eval/commons-holdout-<date>`, scored on the 3 stairs classes only, through a trainer
   `--split eval/<name>`.
   - This is the only place the `handrail` bar can be measured (AP50 ≥ 0.20, recall ≥ 0.30 @0.30).
   - It must exist before the 5 h run under both A and B.

## 5. De-dup and the outdoor/monumental stairs
**Code change B (holdout de-dup):**
- **Config.** New key `public.holdout_dhashes`: a private-relative JSON list. Add it to the allowed keys; the loader rejects
  unknown keys (`public_meta.py:88-90`).
- **Hashes.** Hash each holdout image twice: as stored, and after EXIF transpose. `dhash` deliberately skips the transpose
  (`public_meta.py:180-183`).
- **Drop rule.** Drop any public train or val record within distance 6 (`export.dhash_bands`, `export.py:945-972`). Also drop
  any record whose Flickr id matches a holdout Flickr source.
- **Stats.** Write counts to `stats.json` (`dropped.holdout_dhash` and `dropped.holdout_flickr`).
- **Tests:**
  - exact and EXIF-rotated duplicates are dropped;
  - a Flickr-id match is dropped;
  - the key is absent → output is byte-identical;
  - a malformed list → `InvalidExportConfig`.

**Outdoor/monumental stairs (O3).** Open Images has no indoor flag (IsInside is set on 2 of 3,225 boxes). Options:
- (a) keep all; outdoor stairs are still correctly labelled stairs;
- (b) the planned human pass over about 2,000-4,000 images;
- (c) a free local zero-shot indoor/outdoor filter plus a spot check;
- (d) cap the Open Images stairs images.

Recommendation: (a) for the first model, then measure on the Commons residential test and on E02, and fall back to (c) only if
residential AP is poor. This changes `DETECTOR-STAIRS-PLAN.md:24`, so it is the owner's call. No paid endpoint.

## 6. Gate order and checks
1. **Read-only check before any commit [server].** Run `snapshot_owner` (no writes) with the candidate YAML from a server tmp
   path. Expect:
   - 60 homes, 4,090 records, rule `frozen_era7_sizes_plus_era8`;
   - stale 0, rescoped 4,090.

   The 88/85 split does not show in `frame_counts_by_class_count`, which reports frozen sizes (`export.py:778-781`). Check it two
   other ways:
   - `explicit_scope.class_list_sha256` (`export.py:790`) holds exactly two hashes: the 88-name hash on 540 frames (M55 90, M52
     60, M51 60, M54 60, M60 60, M41 90, M47 120) and the 85-name hash on 3,550 frames;
   - ids 86-88 in `exhaustive_category_ids` only on those 540 frames.

   Also run the doubts stats and the `ScopeWidensExplicit` check with the candidate code.
2. **Commit and deploy once** (part 1), after the doubts copy (part 2).
3. **Gate 3a, then 3b**: download (O1), cache rebuild, licence tally, cap diff (O4).
4. **Commons (O2)**: spec, architect review, implementation, the 155 test images labelled from scratch, the eval path, de-dup
   (code change B). Decide O3.
5. **Home counts.** Count the 7 stores' stairs/balustrade/handrail positives exactly from their labels; the ledger sums are about
   55/54/30. `new_class_positives` must match.
6. **Real export** [server]: `renoda-data export final-2026-11-era8 --config configs/final-2026-11-era8-all60.yaml`.
   - Compare `owner_snapshots` with the read-only check from step 1.
   - Label content must be identical once `revision`, `saved_at` and `timing` are left out.
7. **Hard pre-training gate on `train.json`:**
   - owner images with ids 86-88 in `exhaustive_category_ids` are exactly the 540 frames of the 7 codes;
   - no public image has 87 or 88;
   - 86 appears only on Open Images images;
   - `new_class_positives` > 0 for stairs (owner and Open Images) and for balustrade and handrail (owner);
   - `dropped.near_duplicates` and `holdout_*` counts are reported.
8. **Before training:**
   - the GPU is free and the other windows (M9) are told;
   - a smoke fit of about 1 epoch runs on the era8 export;
   - VERIFY (server): `renoda-train` supports `--classes-subset 85` and `--split eval/<name>` (the CLI has both:
     `renoda_train/cli.py:30-31`);
   - the run record stores the `export.json` sha256.
9. **Train** (about 5 h, owner go): `renoda-train fit --export final-2026-11-era8 --profile full --run-suffix <s> --init yolox_s_coco`.
   VERIFY (server): the exact era7 flags from its run record.
10. **Evaluate:**
    - `--classes-subset 85` against the era7 model;
    - both models on the era7 `val.json` as well;
    - the Commons holdout, scored on the 3 stairs classes, including the handrail bar;
    - E02, once it has labels (owner).
11. **Release** (Core ML, M9 handover) waits on the lawyer pack (CC BY-SA). Not covered here.

**Stop on:**
- any `Era*`, `StaleScopeFrames`, `ScopeWidensExplicit`, `InvalidPass2Doubts`, `DisallowedLicence` or `PublicMappingSuspect`
  error;
- an 88-id owner record outside the 540 frames;
- a label-content change (ignoring `revision`, `saved_at` and `timing`), or a home-set change;
- a zero count for any stairs class;
- a cap displacement that has not been explained.

## Verified on the server (2026-11-15, read-only)
- Era7 pass-2 doubts sidecar: `~/renoda-veri/.tmp/era7-20261110T105001Z/pass2-doubts.json` (52 homes, 198 regions; builder
  `era7_build_doubts.py` beside it). Use it unchanged for era8 (path goes in the era8 config).
- `configs/` on the server holds only final-2026-11-all60, final-2026-11-era7-all60, full, pilot-2026-10, second-2026-10-all (no
  era7-pass2 yaml; the deploy rsync removed server-only configs). The era8 config must be a repo file.
- Public manifest `public/manifest.jsonl`: 120,416 rows, Open Images Stairs is effectively absent (3 text matches). The Open Images
  stairs images were never downloaded: a cache rebuild alone adds no stairs. A download step (owner approval) is required.
- Commons is already downloaded: `public/commons-stairs/` test 155, train 507, its own `manifest.jsonl`, `prelabels-train.json`
  (teacher prelabels for train only). The 155 is the test count on disk (the plan's 181 is the pre-filter number).

## Run log
- 2026-11-16 code f3011141 (guard A, holdout B, era8 config, stairs manifest tool); architect + code review applied; suite 521 passed.
- 2026-11-16 doubts sidecar copied to `doubts/era7-pass2-doubts.json` (sha256 3f7eaba0..., equal to the era7 source).
- 2026-11-16 read-only check, candidate era8 YAML from server tmp with deployed 59225b4f: 60 homes, 4090 records, stale 0,
  rule frozen_era7_sizes_plus_era8 x60; 88-id scope exactly 540 frames (M41 90, M47 120, M51 60, M52 60, M54 60, M55 90, M60 60),
  85 on 3550; new-class positives only in those 7 stores: stairs 60, balustrade 75, handrail 34.
- 2026-11-16 deploy f3011141 (owner go): 61 services stopped, deploy_detector.sh tree sha verified, server pytest 531 / 302+11s,
  restart listening=61/61; label content hash (without revision/saved_at/timing) unchanged on 61 homes (set 0b77e5b77c3f5bd7).
- 2026-11-16 stairs rows: train 4533 / validation 36 / test 131 Stairs images; 496 already in manifest (other classes), 44 rotated
  dropped, 4160 new rows -> `public/stairs-rows-era8.jsonl`; `manifest.jsonl` sha 772b6573... saved as `.sha256.pre-era8`.
  Fetch started with the server `tools/public_download.py fetch` (tmux era8-oi-fetch, log `fetch-era8.log`).
- Follow-up check at cache time: the 496 existing rows do not list `Stairs` in `classes`; confirm `_build` still emits their stairs
  boxes (or add Stairs to their row classes in manifest-era8), else ~10% of stairs images lose positives.
- 2026-11-16 Open Images stairs fetch finished: 4160/4160 ok, 0 fail, 1.36 GB (`public/fetch-era8.log`).
- 2026-11-16 `public prepare` (config with holdout_dhashes, c074753c): 18,801 images, 60,993 annotations, dropped rotation 433,
  flickr_groups 45. The 496 pre-existing manifest rows keep their stairs boxes (`_oi` reads all mapped labels from the box CSV, not
  the row `classes`): 98 of them carry 114 stairs boxes in the cache (new rows: 1,660 images, 2,039 boxes).
- 2026-11-16 real export `final-2026-11-era8` (c074753c): train 16,350 images (owner 4,088, LVIS 2,671, OI 9,591), 82,226
  annotations, 88 categories. dropped: holdout_dhash 2, holdout_flickr 0, holdout_oi_id 0, near_duplicates 38.
  `public_holdout` sha 9a127455..., entries 155, unmatched_entries 0. new_class_positives stairs owner 60 / OI 2,149,
  balustrade owner 75, handrail owner 34 (same as the read-only check). export.json sha256 e80046a846d2ce06...,
  train.json sha256 2619c4cd7fb16cc1....
- 2026-11-16 gate 7 on train.json: owner images with ids 86-88 in exhaustive scope = 540 (M41 90, M47 120, M51 60, M52 60,
  M54 60, M55 90, M60 60); no public image has 87/88; 86 only on Open Images; train positives stairs owner 60 / OI 1,981,
  balustrade 75, handrail 34; violations 0.
- 2026-11-16 smoke fit started: `yolox-final-2026-11-era8-pilot-smoke-1ep` (pilot profile with epochs=1, warmup 1, no_aug 0,
  eval_interval 1, init yolox_s_coco; the CLI has no 1-epoch profile, so `train.fit(settings=...)` was called directly).
- 2026-11-16 smoke fit finished: 1 epoch, 683 steps, 196 s per epoch (16,375 sampled images), 449 s total with the full val
  evaluation; loss 6.19, no error. Projection for the full profile (150 epochs): about 8-9 h, not 5 h.
  Still open before `fit`: Commons labelling, freeze (2d), path proof on this smoke run.
- 2026-11-16 ~18:00Z (server clock) full fit started after the Commons holdout freeze (val sha 512db992..., re-checked just before
  `fit`): `renoda-train fit --export final-2026-11-era8 --profile full --run-suffix pretrained-v1 --init yolox_s_coco` in server
  tmux `era8-fit`, log `.tmp/era8-export-check/fit-era8.log`; run id `yolox-final-2026-11-era8-full-pretrained-v1`. M9 window told.
  Expected about 8-9 h. Next: evaluate `--split val --classes-subset 85` against the era7 model, both models on the era7 val.json,
  and `--split eval/commons-holdout-2026-11` (handrail bar AP50 >= 0.20, recall >= 0.30 @0.30; report the box count 131).
- 2026-11-17 full fit finished: 150 epochs, 102,440 steps, 21,872 s (about 6.1 h), stopped 0.
- Commons holdout (`eval/commons-holdout-2026-11`, val sha 512db992), obj_cls, fixed threshold .30:
  stairs AP50 0.388, recall 0.889, precision 0.033 (99 boxes); balustrade AP50 0.021, recall 0.000 (257 boxes);
  handrail AP50 0.031, recall 0.000 (131 boxes). **Handrail bar (AP50 >= 0.20, recall >= 0.30) not met; balustrade not learned**
  (training positives: owner only, 75 balustrade / 34 handrail boxes; no public source).
- Public val, mean AP50 over the first 85 classes: era8 0.419 (all 88: 0.418) vs era7 pass-2 model 0.435 on its own val.
  Not like-for-like (the era8 val adds the OI stairs images and de-dup drops); `ab-compare --classes-subset 85` refused with
  ValueError (different val sets). A same-images comparison is still open.
