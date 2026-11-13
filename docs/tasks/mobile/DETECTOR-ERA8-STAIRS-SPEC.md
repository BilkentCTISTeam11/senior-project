# Era8 (stairs group, 85 -> 88): code spec

Status: draft 2026-11-14, local commits only, no deploy (owner asked before deploy). Plan: `DETECTOR-STAIRS-PLAN.md`;
rules: `DETECTOR-STAIRS-REVIEW-RULES.md`. Template: era7 commit `acdc51df` and `DETECTOR-ERA7-TIER-A-SPEC.md`.

## Naming
- The stairs group takes era tag **era8** (indices 85, 86, 87: `stairs`, `balustrade`, `handrail`), because it clears its gate first.
- The business-site Tier B draft becomes **era9**: rename `era8-classes-v3-draft.json` -> `era9-classes-v4-draft.json`,
  `append_after_index: 87`, and a note at the top of `DETECTOR-ERA8-TIER-B-SPEC.md` (file name kept for history).

## Semantics
- Pure append: no split parents, `SPLIT_PARENTS` unchanged. A frame certified under the 85 era7 classes is NOT stale in era8; its
  exhaustive set stays the 85 (minus split-parent rules of era7, unchanged). The 3 new classes are federated on such frames.
- Era7 split staleness stays bounded to the era7 class list: every slice `all_classes[CLASS_ERAS[ERA7_INDEX]['prior_count']:]`
  becomes `[prior_count:class_count]` of era7. A frame is "rescoped" for era7 when its explicit scope names all 85 era7 classes
  (not all 88). `strict_scope` keeps meaning "era7-stale frames raise".
- `new_class_positives` in stats reports era7 and era8 additions (zeros included), keyed by name.

## Commits (each passes the full detector-data suite with `RENODA_DATA_GIT_COMMIT`/`RENODA_TRAIN_GIT_COMMIT` set)
1. **Licence guard in export.** Public rows whose licence is not in the allowed set (CC0, PD / no known restrictions, CC BY, CC BY-SA, any
   version; reject NC, ND, unknown/empty) raise `DisallowedLicence` (or are dropped and counted; pick raise, since the manifest is
   already filtered). Test: one NC row raises; current fixtures export byte-identical (golden tests unchanged).
2. **Bound era7 slices, parameterise counts, no class change.** `export.py` (snapshot_owner new_names, new_class_positives and any
   other `prior_count:` slice), review toolkits `certifyAndFinish` (`85` -> `classes.length`; the exhaustive count check uses the
   page's class list), `era7_audit*.py` count from the class list. Golden canonical-bytes tests must pass unchanged.
3. **Era8 entry.** `classes.json`: append the 3 names and prompts (`staircase`, `stair railing balustrade`, `stair handrail`; final
   wording in the commit). New `CLASS_ERAS` entry `served_from=None`, `class_count=88`, `prior_count=85`, `prefix_sha256` and
   `classes_sha256` computed with the code's own functions. `era8_decision` (frozen sizes now include 85; created-in-era homes get
   88), `era_decision` dispatch for 7 eras, `snapshot_class_era` tag `era8` (source era7, frozen size set `(40,48,58,61,62,65,85)`),
   `cli.py` tag choices, `pending.py TAGS` (`era8`), `folds.py ERA_TAGS`. Tests that assume 85 = latest are pinned to era7's
   `class_count`, not `len(classes)`. New `test_class_era8.py`: 85-scope frame keeps 85 and is not stale; created-in-era8 home gets 88;
   unserved era8 raises `UnknownClassEra` on export and review; snapshot tag round-trip.
4. **Per-home class exclusion.** Export config `exclude_classes_by_home: {E01: [stairs, balustrade, handrail]}`: removes those ids from
   `exhaustive_category_ids` and drops positive boxes of those classes for that home (counted in stats). Test both. Unknown home code
   or class name raises. Config `era8-*.yaml` will set it for E01.
5. **Public class map.** Open Images `/m/01lynh` (Stairs) -> `stairs`. Group-of boxes become class-specific ignore regions (same
   mechanism as other group-of handling if it exists; otherwise dropped and counted). Test with a fixture row. No Ladder mapping.

## Out of scope
- Deploy, snapshot, serving (`served_from`), downloads of Commons images, pre-labelling, M9 class map and Core ML `labels.json`.
- Consequence to note: after commit 3, the code refuses unserved era8 for export and review until the coordinated snapshot; deploying
  it is a separate owner-approved step with a runbook like `DETECTOR-ERA7-PUBLICATION-RUNBOOK.md`.

## Architect review fixes (2026-11-14, applied to the plan above)
1. CRITICAL certification: once era8 is served, any frame certified or edited gets all 88 names (`review_server.py:111-112`, toolkit
   `certifyAndFinish`), so the new classes become negatives without being looked for. Gates: era7 pass-2 finished before the era8 snapshot
   (it is: all 60 homes certified at 85, exported 2026-11-11); every era8 review uses the band-view rule (`assertAllViewed`) for every
   home; test: a frame certified after serving gets 88, an untouched 85-scope frame keeps 85.
2. Commit 3 tests: add a `historical_era7` autouse fixture in `conftest.py` (85-class file + `CLASS_ERAS[:6]`), as done for era6;
   apply to test_class_era7, test_pass2_doubts, test_lvis_era7_related, test_oi_era7_hierarchy and any module assuming era7 is latest.
   Update 85 asserts in test_ten_classes.py:24,26, test_make_fold_config.py:52, test_public_meta.py:389.
3. Commit 2 adds `export.py:722` staleness (`set(all_classes) <= explicit` -> era7 names only), the slices at :628 and :925, and lists
   :234-279, :503-506, cli.py:41,56, pending.py:21, folds.py:25, era7_audit*.py, public_meta.py:88-89 whitelist (for commit 4).
4. Commit 1 guard in `write_outputs` (raise only); normalisation table built from the real manifest's distinct licence values (metadata
   query on ai-server); LVIS by `coco_licence_id`; allowed set includes US Government Work (COCO id 8) and Commons strings.
5. Commit 4: subtract excluded classes after the explicit-scope union; excluded positives become class-specific ignore regions (not drops);
   record in `exhaustive_decision`; whitelist key; test exports raise if the key names a test home (E02 is test-only and never trained).
6. Commit 5 is data plus a fixture test: group-of already becomes a class-specific ignore region (`public_meta.py:458-460`); the class
   map lives in `public_root/meta/results/class-map.json` outside the repo (server change at deploy time, cache rebuilds).
7. After commit 3 every export/review is blocked until the era8 snapshot; keep commit 3 off the deployed checkout until the owner-approved
   publication; the era8 snapshot lists E02; manifest gains an `'88'` bucket.

## Open note (2026-11-14 review)
- TODO: `folds.py` fold balancing (`collect`, around :412) still counts E01 stairs-group boxes as positives; it does not
  read `exclude_classes_by_home`. Harmless for balancing today; align it before E01 stairs boxes exist in labels.
