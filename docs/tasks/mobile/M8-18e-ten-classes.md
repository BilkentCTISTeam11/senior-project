# M8-18e — Ten new detector classes (48 → 58) with a third class era

Status: deployed 2026-10-18. Era 3 served from 2026-10-18T16:16:13Z; 61 homes
snapshotted (419 reviewed frames frozen at their baseline); 61/61 services serve 58
classes, labels valid, served state equals disk; export era check passes on the server. The owner declared the pending list complete
(`M8-18e-pending-classes.md`) and asked to add the classes to labelling.

## Scope of the change

New classes, appended after `room_divider` in this order (class ids are positional):

| key | Turkish UI name | teacher prompt (English) |
|---|---|---|
| trash_can | çöp kovası | trash can waste bin |
| box | kutu | cardboard box storage box |
| vacuum_cleaner | elektrikli süpürge | upright or canister vacuum cleaner |
| fan | vantilatör | standing fan or desk fan |
| air_cooler | hava soğutucusu | portable evaporative air cooler |
| stool | tabure | backless stool or bar stool |
| led_panel | led panel | ceiling LED panel light |
| robot_vacuum | robot süpürge | robot vacuum cleaner |
| small_appliance | küçük ev aleti | countertop kitchen appliance such as blender, toaster, kettle, coffee machine |
| smoke_detector | yangın alarmı | ceiling smoke detector |

Not added by owner decision: fire extinguisher, car charger, power strip.
Labelling rules agreed with the owner (put short guidance in the owner handoff):
`fan` is standing/desk only (`ceiling_fan` exists); `small_appliance` excludes microwave,
oven, hob, fridge and both vacuums; `robot_vacuum` includes its charging dock in one box;
`stool` is backless seating, bar stools included.

Touch points (verify each with grep; the 8-class history is in `git log` for
`classes.json`): `src/renoda_data/classes.json` (classes + prompts + thresholds if keyed
by class), `src/renoda_data/review.html` (Turkish name map and any class list; this is a
requested UI change, it must not alter anything else and must not reintroduce the
withdrawn feedback UI), `src/renoda_data/related-classes.json` if relevant,
`configs/full.yaml` (58 classes), `configs/pilot-2026-10.yaml` (**keep 48**: it documents
the finished pilot export; mark it historical in a comment), `README.md`,
`docs/tasks/mobile/M8-18c-labeller-handoff.md` class table, tests asserting 48
(`tests/test_public_meta.py::test_committed_configs_all_48_classes_and_caps` and any
other count), and the detector-train README/tests only where they claim the committed
config size (the training code must read the class count from the export, not 48).

## Class era 3 (the real work) — architect-reviewed

Constraints found in review: `ReviewStore.write()` keeps only 60 backups, so no home can
be relied on to still have its revision-0 backup after the restart; `exhaustive()` in
`era_decision()` returns `set(all_classes)` in three places that would silently become 58;
`detector-train/src/renoda_train/train.py:109` hard-codes 48; `export-test` shares
`era_decision()`.

1. **Eras.** `CLASS_ERAS` becomes an ordered list `{classes_sha256, served_from,
   class_count, prefix_sha256}` for 48 (today's entry) and 58. Era 1 (40 classes) stays a
   documented rule inside the baseline computation. **Era sets are
   `all_classes[:era.class_count]`; no code path may return `set(all_classes)` except
   era 3** (modern homes, the M01 override and frames unreviewed at r0 are capped at 48).
   `prefix_sha256` is the hash of the first 48 class names and first 48 prompts: tests
   assert the new `classes.json` keeps the era-2 list as an exact prefix (ids stable).
   Commit the era-3 `classes_sha256` now; only `served_from` is a placeholder (`None` →
   `UnknownClassEra`, fail closed). `served_from` = the moment the new `classes.json` is
   installed with all services stopped and snapshots done; the installed file's sha256
   must equal the committed one. Exports fail closed on both hash and placeholder.
2. **Snapshot command** `renoda-data class-era snapshot --tag era3 CODE...` (private,
   offline, `pipeline_lock`, numbers-only output). Refuse if `.review.lock` exists at all
   (never call `clear_review_lock`; a stale lock is the owner's decision). For every home
   that exists, with or without `labels.json`, write atomically (`.tmp` → rename, mode
   600, refuse to overwrite) `<home>/class-era-era3.json` =
   `{tag, snapshot_at, reviewed_frame_ids, baseline}` where `baseline` is the current
   `era_decision` result computed with `class_count` 48 (rule, backup_revision,
   backup_saved_at) so it never needs the pruned r0 backup again. A home with no
   `labels.json` gets an empty list and baseline `all_current` (cap 48 until served).
   Also write a registry `class-eras/era3-homes.json` (outside the homes) listing every
   home code and each snapshot's SHA-256.
3. **Export rule** (`era_decision`, shared by `export` and `export-test`; era rules and
   snapshots apply identically to test homes such as E01, registry covers all roles):
   - code in the registry: use its frozen baseline plus its snapshot, never re-read
     backups; snapshot hash mismatch → error. Frames in `reviewed_frame_ids` keep the
     baseline set (≤ 48); every other frame is upgraded to all 58 — **a snapshot frame
     edited, unreviewed or re-reviewed after the restart stays at its baseline**
     (deliberate and conservative: there is no per-frame review time to prove the
     labeller checked the new classes);
   - code not in the registry: era 3 only if `meta.json` `created_at` ≥ era-3
     `served_from`; otherwise `EraSnapshotMissing`;
   - snapshot ids are validated against labels frames plus `dropped.json` (a dropped
     frame id is allowed), not by equality.
4. **Ledger:** record era tag, registry SHA-256, rule name, backup revision/time metadata
   and counts of frames per set size (40/48/58); no label content.
5. **Unchanged:** the per-frame `exhaustive` / `exhaustive_classes` flags stay as they are
   (false everywhere, ignored by export; test that an exhaustive frame keeps its 48-entry
   frozen list). Era 3 must **not** use `add_pending` / `pending_classes` (re-review is not
   wanted and export would raise `PendingReviewRequired`).
6. **Training code:** replace the `48` literal in `detector-train/.../train.py` with
   `len(manifest['classes'])` and assert it equals the categories' length; parametrise
   `test_train.py` / `test_head.py` / `test_data.py` over 48 and 58.
7. **Teachers:** `teachers.py` sends prompt groups to DINO as one text; check the token
   budget of the longest group with the new prompts and that commas in the
   `small_appliance` prompt do not break `canonical()` label matching (exact prompt
   text); simplify the prompt if needed. Thresholds are per teacher, not per class.

## Local implementation decisions (architect review, 2026-10-18)

- Historical baseline resolution is fixed to era 2 (48 classes and its original
  installation timestamp), independent of the era-3 deployment placeholder.
- Frozen baselines persist the per-frame 40/48 distinction in addition to the rule
  and backup metadata. This is necessary after backup retention removes revision 0.
- Snapshot preflight requires every existing record across all roles, checks every
  review lock before writing, and refuses existing artifacts.
- Temporary snapshot files publish through atomic no-replace hard links rather
  than overwrite-capable rename. The registry publishes last; ordinary failures
  roll back this transaction. Interrupted orphan snapshots fail closed on retry.
- Prefix hashing uses compact JSON of `classes` then `prompts`, each sliced to 48.
- The small-appliance prompt is simplified to `countertop kitchen appliance blender
  toaster kettle coffee machine` to preserve exact canonical label matching.
- Canonical matching normalizes prompts as well as labels, including LED case and
  punctuation; ambiguous normalized matches remain rejected.
- All training contracts and background weights derive their class count from the
  export, including model metadata; tests cover both 48 and 58 classes.

## Deployment (orchestrator, not Codex)

1. Owner agrees a restart window; active labellers close their pages first.
2. Tell labellers to save and close their pages (unsaved work in an open tab is lost; old
   tabs get 403 on save after the token changes). Stop all review services (M01, M02,
   M03–M08, M09–M20, M21–M60, E01); the team ACL watcher keeps running. Take the snapshot
   for every existing home while stopped, always with `--config configs/full.yaml` (without
   it the M01 override would be frozen as false). No service may start between the lock
   check and the restart step. If a snapshot run is killed mid-publish, remove only that
   run's `class-era-era3.json` files (owner-confirmed) before retrying.
3. Install the committed `classes.json`/`review.html` on the server, restart every
   service with the launcher (same ports; **tokens change**, links must be re-shared).
4. Record the install time as era-3 `served_from`, commit it, install the code on the
   server. Do not run any export before this commit.
5. Verify numerically: 58 classes served, every service up, snapshot count equals
   home count, all labels still validate, backups intact.

## Out of scope

Re-labelling or re-prelabelling existing frames for the new classes (owner: no),
retraining, Core ML, changing the pilot export, any UI change beyond the class names.

## Verification

`cd ml/detector-data && UV_OFFLINE=1 uv run pytest -q`; ruff on changed files;
`git diff --check`. Report counts in Turkish. Do not commit; no server access.


### Local verification result (2026-10-18)

- Detector-data: `UV_OFFLINE=1 uv run pytest -q` — 210 passed, 13 skipped,
  132 subtests passed (18.77s).
- Detector-train: `.venv/bin/python -m pytest -q` — 162 passed, 3 skipped,
  20 warnings (1.84s). Existing venv used because offline uv resolution required
  an uncached psutil package. No dependency download was performed.
- Ruff on every changed Python file: passed. `git diff --check`: passed.
- Architect spec review and independent implementation review completed; findings
  resolved (M01 real CLI configuration and one-read owner-label snapshot).
- First 48 class names/prompts match HEAD exactly; full config has 58 classes,
  historical pilot config remains 48. Longest DINO group conservative bound is
  173 tokens, below 256. No actual model/tokenizer download or inference was run.
- No server access, deployment, private data inspection, training, or commit.
  Era-3 `served_from` remains `None`; export deliberately refuses until deployment.
- Task QA and remaining manual checks: [M8-qa-status.md](M8-qa-status.md).
