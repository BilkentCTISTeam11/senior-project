# Detector era7 publication runbook (85 classes)

Owner approval: 2026-11-10. This runbook implements `DETECTOR-ERA7-TIER-A-SPEC.md`, amendment 8, adapted
from `DETECTOR-65-PUBLICATION-RUNBOOK.md`. The orchestrator (Claude, window keyif-41) performs it. It runs
no export and no training.

## Preconditions

- **GPU free.** The final 60-video model `yolox-final-2026-11-all60-full-pretrained-v1` has finished fitting
  and evaluating. No GPU job is running, and M9/SF3D has been asked.
- **Branch ready.** `feature/detector-era7` has had its code review, the fixes are in, and the
  detector-data and detector-train suites pass locally.
- **Deployed state.** Deployed code is `f8771992` (65 classes, era5/era6 served). All 61 review services are
  listening.
- **Teacher licences.** Recorded per the Hugging Face model cards (re-check the card at the pinned revision
  before use):
  - `IDEA-Research/grounding-dino-base` @ `12bdfa31…`: Apache-2.0.
  - `google/owlv2-base-patch16-ensemble` @ `cfd3195b…`: Apache-2.0.
  - Teacher output is private pre-label data only and is never shipped. Florence-2 is not used for era7.

## Steps

1. **Quiesce (server).**
   - Write a restart inventory: reuse `pub65_stop.sh` and `pub65_restart.sh` with
     B=`~/renoda-veri/.tmp/pub65-20261107T214404Z`. Re-verify the inventory against the live processes.
   - Back up into `~/renoda-veri/.tmp/era7-<UTC>/` (mode 700), with sha256 recorded for each:
     - every home's `labels.json`, `meta.json` and `frames.json`;
     - every `class-era-*.json`;
     - `class-eras/`;
     - the deployed code without `.venv`.
   - Stop the 61 review services gracefully and wait until every lock is released. Never remove a lock by
     hand.
   - Write a label and meta hash ledger, plus the home set.
2. **Era7 snapshot.**
   - Stage `era7/pkg-era7`: the `feature/detector-era7` tree's `renoda_data`, with the 85-class
     `classes.json` (sha `200deb9b…`) and the era7 `served_from=None`.
   - With `PYTHONPATH` set to the staged package and the deployed venv python, run
     `renoda-data class-era snapshot --tag era7 E01 M01 … M60`.
   - Verify:
     - the registry `source_registry_sha256` equals the sha256 of `era6-homes.json`;
     - every per-home snapshot hash matches.
   - T7 = the registry `snapshot_at`, truncated to the second.
   - Compare the hashes and home set with step 1 before and after. Any difference stops publication.
3. **Final commit (Mac).**
   - Set the era7 `served_from=T7`.
   - Adapt only the tests that assumed era7 is unserved.
   - Get an independent code review of that diff.
   - Run the suites and commit locally.
4. **Deploy.**
   - Run `COPYFILE_DISABLE=1 ml/tools/deploy_detector.sh --commit <c>`.
   - Verify `.deployed-commit`, the tree sha, the `classes.json` digest `200deb9b…` and the server pytest
     counts.
5. **Restore services.**
   - Run `pub65_restart.sh B new` and require `listening=61/61`.
   - Each `/api/state` must show 85 classes and unchanged label hashes.
   - The M homes keep their 65-class explicit scope. They are stale for era7, which is expected until
     reinspection.
6. **Read-only verification.**
   - `era_decision` must resolve to the era7 decision for every home, with no export.
   - `stale_frames` must equal the reviewed frames per M home, and `rescoped_frames` must be 0.
7. **Teacher suggestions, per home and one home at a time,** so that the other reviewers keep working:
   1. Stop only that home's review service and wait for its lock to clear.
   2. Back up its `labels.json`.
   3. Run `renoda-data add-pending Mxx --tag era7 --teachers dino,owl --dry-run`, then run it for real.
   4. Record the counts (pending boxes per new class) and the old and new revisions.
   5. Restart that home's service and verify it.
   - Operational notes:
     - add-pending holds the pipeline lock for the whole run, so no `review` can start on the server while
       it runs.
     - A stale `.review.lock` left by a crashed review makes add-pending refuse. Clear it by starting and
       stopping `review` for that home normally, never by deleting the lock.
     - The home becomes `finished=false` until it has been reinspected.
8. **Reinspection.** Follow `DETECTOR-ERA7-TIER-A-SPEC.md` section 5, step 6, and keep the ledger
   `DETECTOR-ERA7-REINSPECTION-LEDGER.md`.

## Stop conditions

Stop on any of:
- a lock that does not release;
- a hash or home-set change between boundaries;
- an `Era*` exception;
- a test failure;
- a deploy refusal;
- an add-pending revision conflict.

On a stop, do not delete published era files. Write a recovery plan first.
