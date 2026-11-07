# Detector 65-class publication runbook (era5/era6 + combined deploy)

Owner go-ahead: 2026-11-08 ("onaylıyorum, yayına başla"), after the completed 65-class reinspection
(`DETECTOR-65-CLASS-REINSPECTION-LEDGER.md`). This runbook implements the "Publication transaction" of
`DETECTOR-65-CLASS-ROLLOUT-SPEC.md`. Orchestrator `%32` (Claude) performs it. It runs no export and no training.

## Facts verified before the run (2026-11-07 21:4x UTC)

- Homes: E01 plus M01–M60 (61). `class-eras/` holds only `era3-homes.json` and `era4-homes.json`.
- Deployed code: `~/renoda/detector-data`, `.deployed-commit` b5b23791. Its `classes.json` is the 61-class
  file (15526bcf…).
- Review services: 61, each holding `.review.lock`.
  - M01–M60 run in tmux `review-Mxx-65`. They are launched by `review-preserve-backups.py Mxx PORT`, with
    `PYTHONPATH=~/renoda-veri/.tmp/m27-lighting65` (the isolated 65-class package).
  - E01 runs in tmux `review3`: `renoda-data review E01 --port 8767`, on the deployed 61-class code.
- `renoda-team-access` (an ACL watcher), `catalog-inspect` and `cv2-05a7` are not review services. They are
  never touched.
- Code: `feature/detector-folds` already contains the wall-sconce code commits 705bc24d and b7695e12. Its
  `classes.json` is the 65-class file (d3184900…) and both `CLASS_ERAS` era5/era6 entries have
  `served_from=None`. `feature/detector-wall-sconce` differs only by docs and merges cleanly.

## Steps

1. **Combined branch (Mac).**
   - Create `feature/detector-65-rollout` from `feature/detector-folds` and merge
     `feature/detector-wall-sconce` (docs only).
   - Run the detector-data and detector-train synthetic tests locally.
2. **Quiesce (server).**
   - Write a restart inventory without credentials: code, port, launcher, tmux name.
   - Back up into `~/renoda-veri/.tmp/pub65-<UTC>/`, mode 700: every home's `labels.json`, `meta.json`,
     `frames.json` and existing `class-era-*.json`, the `class-eras/` directory, and the deployed code
     (without `.venv`). Record sha256 of each.
   - Gracefully stop (`kill -TERM`, wait) only the 61 verified review processes, then wait for every lock to
     disappear. Never remove a lock by hand.
   - Record the sha256 of all `labels.json` and `meta.json` plus the home set.
3. **era5 snapshot.**
   - Stage a private metadata-only package `pub65/pkg-era5`: the combined tree's `renoda_data`, with
     `classes.json` replaced by the 62-class file from 705bc24d (sha must equal 51a2bc5c…) and `CLASS_ERAS`
     unchanged (era5/era6 `served_from=None`).
   - Run, with `PYTHONPATH` set to the staged package and the deployed venv python:
     `renoda-data class-era snapshot --tag era5 E01 M01 … M60`.
   - Verify the registry `source_registry_sha256` equals the sha256 of `era4-homes.json`, and that every
     home snapshot hash matches the registry.
   - Then T5 = registry `snapshot_at`, truncated to the second, as `YYYY-MM-DDTHH:MM:SSZ`.
4. **era6 snapshot.**
   - Stage `pub65/pkg-era6`: the combined tree's `renoda_data`, with the 65-class `classes.json` and
     `CLASS_ERAS[3].served_from = T5`.
   - Run `class-era snapshot --tag era6` for all 61 codes.
   - Verify the source registry hash equals the era5 registry sha256, plus the per-home hashes.
   - Then T6 = era6 `snapshot_at`, truncated.
   - Before each snapshot, compare the label/meta hashes and home set with step 2. Any difference stops
     publication.
5. **Final commit (Mac).**
   - Set `CLASS_ERAS[3].served_from=T5` and `CLASS_ERAS[4].served_from=T6` on the combined branch.
   - Adapt only tests that assumed unserved era5/era6, then run the tests.
   - An independent code/security review of the combined diff happens here. Commit locally.
6. **Deploy.**
   - Run `ml/tools/deploy_detector.sh --commit <combined> --backup-label b5b23791`. It runs only while no
     review lock is held.
   - Verify `.deployed-commit`, the tree sha, the 65-class `classes.json` digest and the synthetic pytest
     results printed by the script.
7. **Restore services.**
   - Restart the inventoried services on the deployed code:
     - M01–M60 with `review-preserve-backups.py Mxx PORT` and no PYTHONPATH override;
     - E01 with `renoda-data review E01 --port 8767`.
   - Same ports and tmux names.
   - Verify each `/api/state`: 65 classes, unchanged label hashes, and M homes still exhaustive with the
     exact 65-class scope.
8. **Read-only verification.**
   - `era_decision` for every home must resolve to `frozen_era5_sizes_plus_era6`, without export.
   - Report the registry hashes, T5/T6, deployed commit and counts in the ledger, and tell the owner.

## Stop conditions

Stop on any of:
- a lock that does not release;
- a home-set or hash change between boundaries;
- an `Era*` exception;
- a test failure;
- a deploy refusal.

If era5 succeeded and era6 failed, keep the immutable era5 files and resume only era6 (spec, step 6).
Restore the review services from the inventory on any stop that happens before deploy (old code, same
launchers).
