# Detector era8 publication runbook (88 classes: stairs, balustrade, handrail)

Owner approval: 2026-11-14 ("hepsini onaylıyorum"). Adapted from `DETECTOR-ERA7-PUBLICATION-RUNBOOK.md`.
Spec: `DETECTOR-ERA8-STAIRS-SPEC.md`. Status: draft, NOT yet run; needs architect review before step 1.
This runbook runs no export and no training. Release (Core ML, M9 handover) is not covered.

## Preconditions
- Ancestry: `git merge-base --is-ancestor 0d88059a 2c327c0b` holds (checked 2026-11-14); the deploy diff is the 36 era8 commits.
- Deployed state: `0d88059a` (85 classes, era7 served 2026-11-10). 61 `review-Mxx-65` services are stopped; no `.review.lock` may remain.
- GPU free (1 MiB used at last check). Ask M9 and other labelling windows (M13 TV labels, `renoda-team-access`) first:
  the deploy blocks export and review of every home until the era8 snapshot is done.
- Disk: root has about 40 GB free. Measure `du` of the labels/meta/frames/class-era/code backup before writing to `~/renoda-veri/.tmp/era8-<UTC>`.

## Steps
1. Quiesce: re-verify the restart inventory against live processes; backups with sha256 (mode 700); label and meta hash ledger and home set.
2. Snapshot: stage `era8/pkg-era8`, run `renoda-data class-era snapshot --tag era8 E01 E02 M01 ... M60` (62 codes, E02 included).
   `source_registry_sha256` must equal the era7 homes registry. T8 = registry `snapshot_at`. Compare hashes before and after.
3. Final commit (Mac): `served_from=T8`; adapt only the unserved-era8 tests; independent code review; suites with `RENODA_*_GIT_COMMIT`.
4. Deploy: `COPYFILE_DISABLE=1 ml/tools/deploy_detector.sh --commit <c>`; verify `.deployed-commit`, tree sha, classes digest, server pytest counts.
   Server `class-map.json` change (`/m/01lynh` -> stairs) belongs here; the cache rebuild uses disk.
5. Restore services: `pub65_restart.sh`; `/api/state` must show 88 classes and unchanged label hashes.
6. Read-only verification: `era_decision` per home, `stale_frames`, `rescoped_frames`.
7. Teacher suggestions per home (add-pending `--tag era8`), one home at a time, E01 and E02 excluded for the stairs classes.
8. Reinspection with `assertAllViewed` on every home; ledger `DETECTOR-ERA8-REINSPECTION-LEDGER.md`.

## Stop conditions
Lock that does not release; hash or home-set change; `Era*` exception; test failure; deploy refusal; add-pending revision conflict.
Never delete published era files or locks by hand; write a recovery plan first.

## Gates before training (owner approval does not waive them)
- Home re-review round finished (`assertAllViewed`), every Commons box reviewed, the 155 test images labelled by hand from scratch (no teacher boxes).
- Open Images de-duplicated against the test titles; Open Images outdoor/monumental pass decided.
- **Commons review path does not exist yet.** The review server and CLI only handle homes/stores (`init` needs kind, consent, E/M code, heldout_check).
  Searched 2026-11-14: `review_server.py` has no public-image support. Needs its own spec and architect review; do not fit Commons into a fake home.
- Release stays gated by the lawyer pack (CC BY-SA training images).
