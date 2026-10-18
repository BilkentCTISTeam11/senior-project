# M8-18e — Ten new detector classes (48 → 58) with a third class era

Status: spec, 2026-10-18. The owner declared the pending list complete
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

## Class era 3 (the real work)

Today `export.py` has one `CLASS_ERAS` entry and `era_decision()` treats a home as
all-current if its revision-0 backup was saved after `served_from`, otherwise only the
first 40 classes are exhaustive on frames that were already reviewed at revision 0
(unreviewed frames are all-current). Adding classes while homes are mid-labelling needs
a third era, exact per frame:

1. `CLASS_ERAS` becomes an ordered list of three entries, each
   `{classes_sha256, served_from, class_count}` (40/48/58 in that order; the first entry's
   hash/time is not recoverable, so keep today's entry as era 2 with `class_count` 48 and
   a documented era-1 rule). `latest_classes()` keeps requiring the file hash to equal
   the last entry. The era-3 `served_from` and hash are filled in at deployment
   (see below); until then the repo must fail closed (`UnknownClassEra`) rather than
   guess — implement with a clearly marked placeholder that the tests cover.
2. **Snapshot file per home.** New command
   `renoda-data class-era snapshot --tag era3 CODE...` (private, offline, numbers-only
   output) reads `labels.json` read-only and writes
   `<home>/class-era-era3.json` = `{tag, snapshot_at, reviewed_frame_ids: [...]}`
   atomically (`.tmp` → rename), mode 600, refusing if a review service holds the home
   (use the existing mutability/lock checks) and refusing to overwrite an existing
   snapshot. Homes ingested after the deployment have no snapshot.
3. **Per-frame exhaustive classes** in `era_decision()`:
   Evaluate in order:
   - home started in era 3 (revision-0 backup saved ≥ era-3 `served_from`) → all 58 for
     every frame;
   - otherwise take the existing era-1/era-2 result as the baseline set per frame
     (first 40 for frames reviewed at revision 0 of a pre-era-2 home, else first 48);
     then if the home has an era-3 snapshot, frames **not** in `reviewed_frame_ids`
     are upgraded to all 58 (they were reviewed, if at all, after the new classes
     were served); frames in the snapshot keep the baseline set;
   - a home that is mid-labelling but has **no** snapshot at era-3 export time is an
     export error (`EraSnapshotMissing`), never a silent guess.
   Record the rule name, snapshot presence and counts of frames per set size in the
   export ledger (counts only).
4. `federated` negatives and `exhaustive_category_ids` must use these per-frame sets
   (they already consume `exhaustive(frame_id)`); add tests with synthetic homes for:
   era-3-start home, era-2 home with snapshot (reviewed vs unreviewed frames), era-1
   home with snapshot, missing snapshot error, snapshot immutability, class id stability
   (existing 48 ids unchanged), and that no frame ever claims exhaustiveness over a class
   that was not being served when it was reviewed.

## Deployment (orchestrator, not Codex)

1. Owner agrees a restart window; active labellers close their pages first.
2. Stop all review services (M01, M02, M03–M08, M09–M20, M21–M60, E01) and the team ACL
   watcher stays running. Take the snapshot for every existing home while stopped.
3. Install the committed `classes.json`/`review.html` on the server, restart every
   service with the launcher (same ports; **tokens change**, links must be re-shared).
4. Record the restart time as era-3 `served_from`, compute the file hash, commit the era
   entry, install it on the server. Do not run any export before this commit.
5. Verify numerically: 58 classes served, every service up, snapshot count equals
   home count, all labels still validate, backups intact.

## Out of scope

Re-labelling or re-prelabelling existing frames for the new classes (owner: no),
retraining, Core ML, changing the pilot export, any UI change beyond the class names.

## Verification

`cd ml/detector-data && UV_OFFLINE=1 uv run pytest -q`; ruff on changed files;
`git diff --check`. Report counts in Turkish. Do not commit; no server access.
