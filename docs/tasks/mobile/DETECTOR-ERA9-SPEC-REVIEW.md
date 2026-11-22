# Architect review: DETECTOR-ERA9-SPEC.md (rev 1)

Reviewer: independent architect (did not write the spec). Read-only review, 2026-11-22. Nothing was run; no server access; no private data viewed.
Verified against: `ml/detector-data/src/renoda_data/{public_meta,export,commons_holdout,cli}.py`, `ml/detector-train/src/renoda_train/{data,shared_compare,train}.py`,
`related-classes.json`, the tests directory listing, and the ERA8B / ERA8-EXPORT / ERA8-COMMONS-HOLDOUT specs and the ERA9 research file.
Paths: `D` = `ml/detector-data/src/renoda_data`, `T` = `ml/detector-train/src/renoda_train`.

## Verdict

Not ready for implementation as written. Part A is sound in shape (new manifest, never mutate era8, reuse `_build`/`_oi`/`_lvis` exhaustiveness) but it
contradicts its own "same recipe, only data changes" goal in three places (shared related/class-map edits, non-stable `_select`, no per-class retention gate).
Part B's export generalisation (B5) misses three concrete breakages (frame-key collision, `check_image_paths`, single `holdout_eval`). Recommend: split the spec
(A now, B after era9a), fix the 3 blockers, then re-review only the changed sections.

Claims I verified as correct: `_build` only reads rows whose `classes` hit a mapped label and requires the image on disk; OI rotation/EXIF drops; OI `validation`/`test`
-> `val` and `_drop_flickr`/`drop_near_duplicates` behaviour; `_select` rarest-first with the "skip image if ANY class would exceed per-class cap" rule; `KNOWN_LICENCES`
already contains the four LVIS/OI URLs (COCO ids 4,5,7,8 are BY, BY-SA, no-known-restrictions, US-gov: the id set is right and NC/ND ids 1,2,3,6 are excluded);
`licence_kind` refuses "No restrictions" today; `export.drop_holdout` uses distance 6 while `commons_holdout.HOLDOUT_TRAIN_DISTANCE` is 10 and
`shared_compare.NEAR_DUP_DISTANCE` is 10; trainer `_declare_commons_train` is single-name/single-folder; hard-coded `[85:88]`/`88`/`NAMES` in `commons_holdout.py`
(lines 226, 306-318, 569, 611-622, 648-655).

---

## BLOCKERS

### B1. Editing the shared `related-classes.json` / `class-map.json` silently changes the 85 old classes and breaks G5 and shared-compare (A3.1, C2 G5, C3)
- `RELATED_FILE = Path(__file__).with_name('related-classes.json')` is read by `_build` for EVERY config and listed in `_inputs` `paths` (cache key). `class-map.json` is read from the fixed path
  `meta/results/class-map.json`. Neither is selectable per config. The spec's plan (add `heater<->radiator<->towel_radiator`, `fan<->ceiling_fan`, wastebasket synonyms, add ids to class-map) edits these in place.
- Effect on old classes: heater, radiator, towel_radiator, fan, ceiling_fan are all inside the first 85. New related entries change `_lvis` `related_seen` (removes exhaustive bits) and add ignore regions on
  EXISTING era8 LVIS rows. So the 85-class ground truth of already-fetched images changes, not only the data supply.
- G5 ("era7/era8/era8b configs re-export byte-identical") cannot hold against real data after the edit (era8b re-export would produce different exhaustive bits and ignore regions); a fixture-only golden test would pass and hide it.
  `shared-compare` GT mismatches (stop at > 2 percent, `MAX_MISMATCH_FRACTION`) would also silently exclude exactly the images whose GT changed.
- Also `test_lvis_era7_related.py` asserts the packaged file's content, so the edit needs test churn that is not listed.
- Fix: add config keys `public.related` and `public.class_map` (private-relative or package-relative, default = today's paths, hashed into the cache key as now), commit `related-classes.era9.json` as a NEW file,
  keep `related-classes.json` untouched. `class-map.era9.json` as a new file under `meta/results/`. Old configs then stay byte-identical by construction; add a golden test that an era8b config is unaffected by the existence of the era9 files.
  State explicitly in A5 that the related edit also changes old rows' GT in era9 and that shared-compare mismatches from it are expected and reported per class.

### B2. Selection is not stable and the only gate is a non-gating 85 percent "keeps-share" (A4, C2 GA, Risks)
Facts from `_select` (`public_meta.py:686-708`):
1. `random.Random(seed).shuffle(train)` shuffles the whole sorted train list. Adding rows changes the list length, so the permutation of EVERY old record changes (not just new ones). For any class whose availability exceeds
   `train_per_class_cap` (common classes), the selected subset is a different random subset. For classes under the cap the total cap still decides who survives at the tail.
2. The class order is `(availability, id)` over ALL train rows. trash_can goes from 6 to ~4.5k available boxes, so it moves from the very front to the middle of the order; the spec's "new rare classes are taken first"
   is only true for classes that stay rare (heater, radiator, water_heater, vacuum_cleaner), not for the Tier 1 classes that dominate the new volume. Tier 1 images carry chair/table/person-like boxes that consume
   common-class per-class caps before the common classes' own turn, so old common-class images are evicted.
3. The cap recipe is ambiguous: "12,300 + images selected for the new classes, measured with an uncapped total" is not well defined. An uncapped era9 prepare also selects the old images that era8b's cap excluded.
   The O4 measurement (stairs, 2,287) was a difference of two prepares; the spec must say so: `N_new = |uncapped(era9 manifest)| - |uncapped(era8 manifest)|`, cap = 12,300 + N_new, both measured with the same per-class cap.
4. The gate "share of era8b train keys also in era9 train >= 85 percent, else the owner decides if a pin mode is worth a code change (not specified here)" is (a) non-gating, (b) the wrong metric (a key share can be 95 percent while one old
   rare class loses 40 percent of its boxes), (c) leaves the fallback unspecified, so an implementer would have to guess.
- Fix (specify now, small): add per-class retention to GA and make it a stop: for every one of the 85 old classes, `selected_boxes_era9 >= 0.95 * selected_boxes_era8b` (or all available if era8b took all), and no old class with era8b
  selected boxes < per-class cap loses any. Report old-key retention per class. Also fix the measurement procedure for the cap (item 3).
- If the gate fails or to remove the question entirely, specify the pin mode now rather than deferring: `public.new_rows: <path to manifest-era9-new-rows.jsonl>`; `_select` runs the era8b algorithm unchanged on records NOT in that file
  (same shuffle input, same availability, so era8b's selection is reproduced exactly), then a second pass over the new records with its own `train_new_cap`, sharing `counts` for the per-class cap. Caveat to state: shared per-class counts mean new
  images with a box of an already-capped common class are skipped, so run the new pass first for the target classes only if measured loss > 20 percent. A test with synthetic records proves "old subset identical". This is a ~30-line change and is the
  only way to make "only the data changes" true.

### B3. B5 (commons-train as a list of sets) misses three concrete breakages
1. Frame-key collision. `_bake` names frames `t0001..tNNNN` per set (`commons_holdout.py:172`) and `load_commons_train` builds `key='commons-train:' + key` (`export.py:1147`). Two sets both contain `commons-train:t0001`. `before`/`kept_keys`
   in `export_dataset` (key-set arithmetic for `holdout_dropped`), `canonical_order`, and `commons_train['records']` bookkeeping then silently merge or miscount rows. Fix: key `commons-train:<set>:<frame>` for list-form configs only (legacy
   string config keeps today's key, byte-identical); or prefix frame ids with the batch name at bake time; add a test (T15) with two sets that both contain `t0001`.
2. `check_image_paths` (`export.py:1242-1246`) does `private.path(configured, 'images')` with `configured = config['public'].get('commons_train')`: with a list this raises. Also `commons_train_dir`, `export_dataset` (`commons_train['name']`,
   `COMMONS_TRAIN_NAMES` box counts), `new_class_positives`, and `data.py:_commons_train_dir` (single folder cached once) all need the list. The spec's "Concrete changes" lists only `load_export_config`, `commons_holdout`, `load_commons_train`,
   `_declare_commons_train`; and the rejected option (c) is argued by "touches `check_image_paths`" although (b) also does. Add all of them to B5 and to tests.
3. `labelled.json` carries ONE `holdout_eval` / `holdout_sha256` / `holdout_sources_sha256` (`_freeze`, `load_commons_train`). The spec says `--holdout-eval` is repeatable but never defines the new schema. A batch set must be separated from the stairs
   holdout AND every earlier batch holdout. Specify `holdout_evals: [{name, val_sha256, sources_sha256}]`, legacy single fields = list of one, and the loader checks every entry.
- Alternative that avoids most of B3 and keeps the privacy guard untouched (recommended to weigh): (f) keep ONE `commons-train` set per export. Add `commons-train-merge --name <new> --from <frozen batch sets>` which copies images
  under collision-free names (`<batch>-t0001.jpg`), writes one `labels.json` with a per-frame `scope` and one `labelled.json` listing source sets, holdouts and per-batch hashes. `load_commons_train` then reads per-frame scope (absent = legacy
  stairs names). The config key stays a string, `check_image_paths`, trainer `_declare_commons_train`, `export.json commons_train` shape, NOTICE, and old-trainer fail-closed behaviour are all unchanged; only the loader and one merge command change.
  Cost: a merge step and one more frozen artifact. For a privacy-guard-sensitive path this is the smaller blast radius. If the owner prefers (b), the three fixes above are mandatory.

---

## MAJOR

### M1. Part A premise and the repo contradict each other; A0 must come first and be real code or a reviewed script (A1, A3.0, S0/S1)
- A1 says `manifest-era8.jsonl` has rows whose images were never fetched. But `_build` calls `_image_path` (raises `MissingPublicImage`) for every row whose `classes` hit a mapped label, and era8b prepares fine. So such rows either do not exist
  in the manifest or the images do. The spec's own A3 (build new rows) implies the former. Reconcile in A1 and make S0 report, per target class, manifest rows present / images present.
- `_oi`/stairs builder read `meta/downloads/oi-<split>-boxes.csv`. If those local CSVs were pre-filtered to earlier labels (the name differs from Google's `train-annotations-bbox.csv`), new target classes have no boxes. Add to "Could not verify".
- S0 depends only on "spec approved" but needs `coverage-report`, which S1 delivers. Either S0 uses a throwaway reviewed script (say so, hash it) or reorder S1 before S0.
- Q1 (class definitions: radiator vs heater vs towel_radiator, fan vs ceiling_fan, shower) is "needed before S9", yet S0 makes the `related-classes` decisions on exactly those pairs. Move the owner definition answer before S0 for the Part A pairs.

### M2. Leakage rules are not coherent across stages (A3.4, A6, C2 G1/G2, B2)
1. dHash <= 10 for holdout vs <= 6 for dedupe is the existing convention (`commons_holdout` 10, `export.drop_holdout` 6, `drop_near_duplicates` 6) and is defensible, but G1 as written ("0 train rows within <= 10 of any baked holdout") cannot pass for the
   ~124k legacy public rows that are never filtered at 10; only NEW rows are filtered in A3.4. Define G1 as: new rows at <= 10 (A3.4), legacy rows at <= 6 (export), and report legacy rows in 7-10 as information; or run the <= 10 filter over the era9 selected set and drop.
2. Ordering: A3.4 filters the Part A manifest against "each era9 Commons holdout once it exists", but the Part B holdouts do not exist when the manifest is built (S3 before S8) and the manifest is not rebuilt for era9b. So era9b OI/LVIS rows are only
   protected by `export.drop_holdout` at 6, and B2 candidate dedupe protects only the other direction. State: at era9b export, also run the <= 10 check of the selected OI/LVIS rows against the new holdouts and drop (counted), or accept 6 and say so.
3. Same-author leakage between OI/LVIS train and the new val/test rows is not handled. `_drop_flickr` groups by photo id/md5 only. Flickr users post series; the fed-class val slice (heater, radiator: "a handful") can be dominated by one user whose near-identical photos are in train
   at distance 7-14. Add a group key `flickr_user` (from OI `AuthorProfileURL`, LVIS `flickr_url` path) and, for the fed classes, drop train rows whose user appears in val (counted), or at minimum report the train/val user overlap per class. Without this the fed-class before/after is optimistic.
4. G2 measures near-dup drops at 6 (export) but `shared-compare` measures at 10 (`NEAR_DUP_DISTANCE`) and stops at 5 percent. Era8/era8b already measured 7.1/7.2 percent. Say which distance each gate uses.
5. Thumbnails vs originals: B2 downloads `iiurlwidth=1600` thumbnails and records the served bytes' sha256, but the stairs holdout/train sets hold sha256 of originals. Exact-sha dedupe against them can never match. Record the API `sha1` of the original and `source_url`/title; add exact `source_url` equality to the holdout/frozen-set dedupe (holdout reference currently compares sha, dHash, flickr, title stem, not the File: page URL).

### M3. Evaluation plan lets old-class regressions through and misstates the code (C3, S2/T7)
- "The 8 percent used for era8/era8b is passed explicitly, not patched in code": false. ERA8B-SPEC run log says `sh.MAX_NEAR_DUP_FRACTION = 0.08` was set at call time; the CLI (`cli.py:37`) has no such option and `shared_compare()` has no near-dup parameter. `--near-dup-limit` is new code in `cli.py`
  and `train.shared_compare` (it needs wiring through `min_images/min_fraction` style kwargs). The spec's default of 5 percent will stop the first run again (7.2 percent last time). Set the era9 default explicitly (8 percent) and state why.
- Mean AP50 delta >= -0.02 over 85 classes hides single-class collapses (era8b: air_conditioner -0.16, bathtub -0.12, oven -0.10). Add a per-class floor: any old class with >= 50 shared val boxes dropping > 0.10 AP50 vs era8b (not only vs era7) is a stop-and-explain.
  Compare against era8b too (same recipe), not only era7.
- Shared-compare scores only the intersection of the two vals. The new OI/LVIS val rows are not in era7/era8b val, so they never enter the 85-class comparison (correct), but nothing in C3 measures the OWNER-domain frames, which are the real target. Owner val frames of era9 are
  identical to era8b's, so the `--val-from` mode should include them (both models, no train overlap) and report per-class AP50 on owner val. Otherwise the only owner-domain regression signal is E02, which agents only see as counts.
- `--val-from` is a substantial new mode (renumbered payload, leakage check against both trains, flags). It is described in two lines. Specify: input = era9 export `val.json`; which images (target-class public val + owner val); the leakage rule (key in either train.json -> refuse; dHash <= 10 -> drop, union over both sides as today); output file location (`runs/<run>/shared-...json` only).
- False-alarm check: "public val images without those classes" must mean images where the class is exhaustive-negative; otherwise unlabelled true positives count as false alarms (or hide them). Say so.
- The Commons holdout shares its pool with commons-train (`C3` row 1 notes it). Fine as labelled, but the stop rule (-0.05 AP50 on 155 images, handrail 0.230) is within noise; keep it a stop-and-look rather than a numeric pass/fail.
- Whether the trainer selects the checkpoint on `val` (`chosen_score` appears in the run contract) should be stated: if val is used for selection, the fed-class val numbers are mildly optimistic.

### M4. Licence/provenance handling is not yet enough for counsel to filter later (B3)
- Decision handling itself is consistent with the owner's decision (accept, investigate, use but flag) and the `licence_kind` change is minimal and correct (NC/ND token check runs before; GFDL/OGL/KOGL/GPL/"Copyrighted free use"/bare "Attribution" stay refused; `commons_holdout._validate_rows` also calls it, so holdout rows accept the same string: say so).
- LVIS COCO id 7 (`http://flickr.com/commons/usage/`, "no known copyright restrictions") is already accepted as `pd` with no flag, and A3 adds more of them. It is the same rights statement as Commons "No restrictions". Apply a generic flag to every non-owner row: `rights_basis` in {`cc`, `pd-declared`, `no-known-restrictions`, `usgov`} derived from the raw string, and write it for ALL sources
  (or at least OI/LVIS id 7 and 8). Otherwise the ledger is Commons-only and misleading.
- Evidence is stored only as a sha256 of the evidence text. If the File: page is edited or deleted, counsel cannot reconstruct what was seen. Store privately, per flagged row: Commons `oldid`/revision id and timestamp, uploader, upload date, raw `extmetadata` JSON and page wikitext (private, hashed), `licence_url`. Keep the hash only in the ledger.
- Commons "provenance_unverified = false" rule (named author + licence template) misses the commonest failure (third-party upload of someone else's Flickr photo with a CC template). Add `flickr_review_status`/licence-review category (`Category:Flickr review...`, `LicenseReview` templates) as an extra field; not a gate.
- `ATTRIBUTION.csv` "column only when a set carries the flag" is a conditional schema; counsel scripts then see two shapes. It is justified by byte-identical old exports, but tie it to a config flag (`public.attribution_extended: true` in era9 configs) instead of data-dependent behaviour.
- LVIS rows have empty `author` in `_build` (`author: ''`); CC BY / BY-SA need attribution. This pre-exists but era9 adds ~1k LVIS images. Derive the Flickr user from `flickr_url` into `author_url` at least. CC BY 2.0 only for OI and the id set {4,5,7,8} for LVIS are correct.

### M5. Negative-label safety: mitigation covers only the LVIS side (A3.1, A5)
- `related-classes.json` is consumed only by `_lvis` (`related_seen`, ignore). The OI path uses the hierarchy (`hierarchy[label] - all_mapped` -> ignore) and `proxies`. A5 and the risk table present `related-classes.json` as the fix for heater/radiator confusion in general. For OI the equivalent edit is
  `proxies` in the class map, which A3.1 forbids (only "add ids to an unmapped target class"). State the OI mechanism and allow proxy edits (in the new class-map file, B1).
- OI "Mechanical fan" vs "Ceiling fan": if both are mapped to different classes (`fan`, `ceiling_fan`) neither is an ignore for the other (`- all_mapped`), and OI parent boxes can cover ceiling fans, so one physical object becomes a positive for both classes and a ceiling fan is a `fan` positive.
  The spec marks it VERIFY; make the check a gate item (GA.3) for fan/ceiling_fan, heater/radiator, stool/(bar stool, chair), trash_can/(bin, basket) with counts of images where an object box exists for class A and an overlapping (IoU > 0.7) box for class B.
- The look-alike audit regex (`bin|trash|waste|garbage|basket|fan|stool|heat|radiat|boiler|vacuum|shower|piano|board|blind`) misses ottoman, pouf, footrest, bench (stool), pail, bucket, hamper (trash_can), fireplace/stove/convector (heater), conditioner/blower (fan). Use LVIS `synonyms`/`def` text and the OI hierarchy siblings in addition to names, and spot-check ~20 new images per class (public images, counts and decisions only).
- Exhaustive rules in `_lvis` (`neg_category_ids` or annotated-and-not-`not_exhaustive`) and `_oi` (verified conf 0, or conf 1 with a box) are correct and do not create false negatives for unmapped/unverified classes; I found no path where an unlabelled real object becomes a negative on the OI/LVIS side except the look-alike cases above. One residual: OI conf-1 labels whose only boxes are `IsGroupOf` count as `box_counts` and set the exhaustive bit with an ignore region and no positive; this is existing behaviour, keep.
- Commons scope rule: `exhaustive_category_ids = scope` and everything else federated is right. Two weak spots: (a) "keep about 10 percent zero-object images from the same categories" makes a scoped negative of any image the labeller judges to contain none; for shower/radiator the labeller's class-definition rule decides, so the audit must specifically re-check zero-object frames; (b) a candidate present in two batches (an A2 radiator image also in A3 boilers) is deduped by sha only if the earlier batch is already frozen; run cross-batch dedupe at candidate time for unfrozen batches too.

### M6. Part B is a second project inside the spec; split it (scope)
Part B adds a Wikimedia crawler (`commons_fetch.py`), a contact-sheet tool, a provenance investigator, a generalised holdout/train path in `commons_holdout.py`, `export.py` and the trainer privacy guard, plus ~7 labelling batches with labeller+auditor ranges. Its value depends on what Part A measures (B0 itself says so), and S5/S6 touch the most sensitive code
(trainer privacy guard) for classes that may turn out to be fed by Part A. Recommend: this spec = Part A + C (era9a), with Part B reduced to its decisions (licence change, scope rule, options) and a separate spec after era9a results. Also drop from this spec: per-class image cap Q5, `--val-from` extras beyond the needed, tier-2 beyond the A0 gap rule.

### M7. Commons candidate layout does not fit the existing readers (B2, B4)
- `read_rows` (`commons_holdout.py:87-121`) requires `<manifest dir>/<split>/` folders containing exactly the manifest's files and `MANIFEST_FIELDS` keys (`source_url`, `licence`, ...). The spec's `public-candidates/<batch>/images/` + `manifest.jsonl` and new fields (`provenance_unverified`, ...) do not match; `MANIFEST_FIELDS`, `_bake` `sources`, `_freeze` summary and `labelled.json` need explicit additions (the spec only lists the propagation chain).
- `load_holdout` resolves `file` entries against the PUBLIC root (`public_meta.public_root(config)` = manifest parent) via `_safe`, and `holdout_list` refuses files outside the public root (`PublicRootMismatch`). B2 puts candidates under the PRIVATE root. A union sidecar for new holdouts then fails `InvalidExportConfig`. Put candidates under `<public root>/commons-era9/<batch>/{train,test}/` (public licence-clean images, not private data) or extend `holdout_list`/`load_holdout` with a second root. Decide and test it (T13/T14).
- B4.2 cuts 12 percent as `split: test` rows, which `read_rows` needs materialised as `test/` and `train/` directories; say who moves files and that the train/test folders must be disjoint by author group.

---

## MINOR

1. A2 tier rule uses "era8b had fewer than 250 train boxes"; the table lists tier 2 classes up to 241 boxes and "A0 gap >= 50 images" is undefined ("gap" = `to_fetch` after caps?). Define `gap = accepted-licence images - images already in manifest`.
2. A3.2 `--labels` file format ("private-relative list of {class, source, label_id_or_name, splits}") has no schema/example; the LVIS row schema is "copy an existing row (VERIFY)". Give the field list, or make the builder fail if the era8 LVIS rows' keys differ from the new rows' keys (the same self-check the stairs builder does with `existing_oi_fields`). Add a T1 case: empty labels => `manifest-era9` byte-identical to era8.
3. `public verify-fetched` + sidecar `manifest-era9-shas.jsonl`: say how the downloader's partial files are handled (size 0, truncated) and that `MAX_PIXELS` is imported from `commons_holdout` (or moved), not copied.
4. `public.commons_train` list (if B5(b) is kept) must be canonicalised (sorted, unique) before hashing, or the config sha, and therefore the cache dir, changes with reordering; also `load_export_config` rejects an empty list.
5. An old trainer reading a new `sets` export.json fails closed (`CommonsTrainNotDeclared`), good; state that the trainer and data packages must be deployed together, and that era9a (no commons set change) needs neither change.
6. C1: era9a name and "interim" status are good (isolates Part A). Add that era9a must also carry the legacy stairs commons-train string and holdout sidecar unchanged so it is comparable to era8b.
7. G3 "owner 88-scope frame count equals era8b (540)" is the right regression anchor; add owner box counts per class equal to era8b (owner data must not change at all).
8. T6 should test the real regression: with synthetic records, old-record selection identical to the old algorithm when no new rows exist, and (B2) old-subset identity in pin mode. T8 should run era7/8/8b configs against the real `RELATED_FILE` plus the era9 files present on disk.
9. T11 UA test "contains no e-mail/host/user name": also assert the same UA is used for API and image downloads and that `requests` default headers (which include the library version) do not leak a username via proxy env vars. Note Wikimedia's UA policy asks for contact info; the spec's stop-and-ask handling is right.
10. Run log is empty and "Status: rev 1 draft": fine; add the list of server files/sha256 to pin in S0 (class-map, lvis json, OI CSVs, manifest-era8, era8b prepared cache).
11. Optional alternative to measure instead of guess: `public prepare --report` printing per-class available/selected/evicted should be its own S1 deliverable, since GA and A4 depend on it and it does not exist.

## Answers to the review questions (short)

1. Selection: partially. The plan gets the new images selected only if caps are right; Tier 1 classes are not "rarest-first" after fetching. Raising `train_total_cap` can and will change old-class subsets (shuffle on a larger list, reordered class sequence, per-class cap consumption). The 85 percent key-share gate is insufficient (B2).
2. Negatives: OI/LVIS exhaustiveness is safe by construction; the look-alike gap is real and the spec's mitigation covers LVIS only (M5). Commons scope rule is correct.
3. Leakage: dHash 10 vs 6 is the existing convention but G1 is not satisfiable for legacy rows, Part B holdouts do not exist when the manifest is built, same-user clusters are unhandled (M2).
4. Commons train list: workable but under-specified and breaks keys/paths/holdout schema; a merged single set with per-frame scope is the smaller blast radius (B3).
5. Licence: decision implemented correctly; evidence capture and LVIS id 7 parity are missing (M4).
6. Evaluation: sound for the new val slice's construction; regression detection for old classes is weak (M3).
7. Breakdown: S0/S1 circular, Q1 ordering, S3/S8 server-only parts need a fixture + `--dry-run`-count-diff verification path; add the retention report and merge/selection code to S1/S2 (M1, minor 8, 11).
8. Over/under-scope: split Part B (M6); under-specified: cap measurement, `--labels`, LVIS row schema, `labelled.json` holdout list, `--val-from` (several above).
