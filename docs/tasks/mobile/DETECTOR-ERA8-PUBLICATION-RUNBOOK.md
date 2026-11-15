# Detector era8 publication runbook (88 classes: stairs, balustrade, handrail)

Owner approval: 2026-11-14 ("hepsini onaylıyorum"). Adapted from `DETECTOR-ERA7-PUBLICATION-RUNBOOK.md`.
Spec: `DETECTOR-ERA8-STAIRS-SPEC.md`. Status: draft, NOT yet run; needs architect review before step 1.
This runbook runs no export and no training. Release (Core ML, M9 handover) is not covered.

## Preconditions
- Ancestry: re-run `git merge-base --is-ancestor 0d88059a <final commit>` and quote the commit count from the output (37 at 11b968cc, 2026-11-15).
- Deployed state: `0d88059a` (85 classes, era7 served 2026-11-10). 61 `review-Mxx-65` services are stopped; no `.review.lock` may remain.
- GPU free (1 MiB used at last check). Ask M9 and other labelling windows (M13 TV labels, `renoda-team-access`) first:
  the deploy blocks export and review of every home until the era8 snapshot is done. Name them: M9, the M13 TV labelling window, `renoda-team-access`;
  record each acknowledgement before step 4. A home created by another window before the snapshot breaks coverage.
- Disk: root has about 40 GB free. Measure `du` of the labels/meta/frames/class-era/code backup before writing to `~/renoda-veri/.tmp/era8-<UTC>`.

## Steps
1. Quiesce. Pre-checks: list the live home set (expect 62: E01, E02, M01-M60) and E02 `meta.created_at` (must be later than the era7 registry
   time 2026-11-10T10:50:27Z, else `EraSnapshotMissing`). Back up server `public_root/meta/results/class-map.json` with sha256. Re-verify the restart inventory against live processes; backups with sha256 (mode 700); label and meta hash ledger and home set.
2. Snapshot: stage `era8/pkg-era8`, run `renoda-data class-era snapshot --tag era8 E01 E02 M01 ... M60` (62 codes, E02 included).
   `source_registry_sha256` must equal the era7 homes registry. T8 = registry `snapshot_at` truncated to the second; `served_from` must be that exact string.
   Irreversible: snapshot files are hard-linked, a retry raises `EraSnapshotExists`; a wrong T8 or commit cannot be redone in place.
   Rollback target: redeploy `0d88059a` (ignores the era8 files). The deployed tree must be byte-identical to the staged package (same `classes.json` sha and `prefix_sha256`). Compare hashes before and after.
3. Final commit (Mac): `served_from=T8`; adapt only the unserved-era8 tests; independent code review; suites with `RENODA_*_GIT_COMMIT`.
4. Deploy: `COPYFILE_DISABLE=1 ml/tools/deploy_detector.sh --commit <c>`; verify `.deployed-commit`, tree sha, classes digest, server pytest counts.
   Server `class-map.json` change (`/m/01lynh` -> stairs) is NOT part of deploy_detector.sh (outside git): apply it only after the deploy verification;
   the cache rebuild is its own stop point (disk).
5. Restore services: `pub65_restart.sh` must report `listening=61/61` (E01 plus M01-M60; state whether E02 has a service); `/api/state` must show 88 classes and unchanged label hashes.
6. Read-only verification: `era_decision` per home, `stale_frames`, `rescoped_frames`.
7. Teacher suggestions per home (add-pending `--tag era8`), one home at a time. Skip add-pending for E01 and E02 entirely (pending.py has no
   `exclude_classes_by_home`; E02 is test-only and hand-labelled).
8. Certification check: after add-pending the home records `era8` in `applied_class_additions`; an untouched 85-scope frame stays at 85 after certification
   (`certified_classes` guard). Reinspection with `assertAllViewed` on every home; ledger `DETECTOR-ERA8-REINSPECTION-LEDGER.md`.

## Stop conditions
Lock that does not release; hash or home-set change; `Era*` exception; test failure; deploy refusal; add-pending revision conflict.
Never delete published era files or locks by hand; write a recovery plan first.

## Gates before training (owner approval does not waive them)
- Home re-review round finished (`assertAllViewed`), every Commons box reviewed, the 155 test images labelled by hand from scratch (no teacher boxes).
- Open Images de-duplicated against the test titles; Open Images outdoor/monumental pass decided.
- **Commons review path does not exist yet.** The review server and CLI only handle homes/stores (`init` needs kind, consent, E/M code, heldout_check).
  Searched 2026-11-14: `review_server.py` has no public-image support. Needs its own spec and architect review; do not fit Commons into a fake home.
- Release stays gated by the lawyer pack (CC BY-SA training images).

## Run log (2026-11-15)
- Server had rebooted; owner unlocked the container (`sudo renoda-veri-ac`). M9 acked the block; owner: other server users will not act.
- Pre-checks: 62 homes, no `.review.lock`, E02 created 2026-11-13 (after era7). M13 is an ordinary store video (no separate "M13 TV" window).
- Backup `~/renoda-veri/.tmp/era8-20261115T135802Z` (SHA256SUMS, H0 de4ac02f...). Staged package = git archive of 42ac13c4 (classes sha e8e3932c...).
- Snapshot: 62 homes, 4090 reviewed frames, registry sha256 e33a3832..., snapshot_at 2026-11-15T13:58:57.858704Z, T8 = 2026-11-15T13:58:57Z.
- Final commit 59225b4f (served_from=T8; no test needed adapting), independent review: no blocking findings. Suites 497/10 skipped and 310/3 skipped.
- Deploy 59225b4f at 14:03:11Z: tree sha verified, classes digest e8e3932c, server pytest 507 passed / 302 passed 11 skipped.
- class-map.json: `stairs` <- OI `Stairs` appended (backup `class-map.json.pre-era8`, new sha c8203c1c...). Public cache NOT rebuilt yet (separate stop point before export).
- Services: listening=61/61, every `/api/state` 88 classes. Six preserve services bumped `revision`/`saved_at` at start; content compare without
  those two keys: 0 files changed.
- Read-only verification (config final-2026-11-era7-all60): 60 homes rule `frozen_era7_sizes_plus_era8`, stale 0, rescoped 4090.
- Step 7 started: `era8_pending_loop.sh` (M01..M60, E01/E02 skipped), tmux `era8-pending`, log `pending-loop.log`. M01 and M02: 0 boxes.
