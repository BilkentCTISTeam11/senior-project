Helper scripts used by the CV2-05f2 server run of 2026-10-29 (copies for the record, `.txt` so that no linter or test picks them up).
They are NOT pinned tools: they only call the pinned run-cv2-05f.py, build-cv2-05f-manifest.py, sample-cv2-05f.py and the committed inspector bundle.
They ran on the ai-server from ~/catalog-assets/cv2-05f-incoming-v1/ (s6.sh with the S6 gate phases, pilot*.sh and y1_compare.py for the pilot, main.sh for control/drive/verify, sheets.sh and pack_sheets.* for the sample cards).
preview_r2.py.txt: runs LOCALLY (no server): python3 preview_r2.py <worktree> <assets dir with abo-mapped.json and abo-families.json> <output dir>; writes category-corrections-preview-r2.json and category-corrections-r2-delta.json (category-rules v1 vs v2).

### CV2-05f2d (r4 freeze), 2026-10-31
s6v3c.sh.txt: server phases of the freeze (`restage-1b parse dryrun-1b cmp-1b` for G-0 = the run-1 dry run repeated with the 05f3-0b code under `--revision a09-bulk-r4-run1b`; `restage-r4 dryrun-r4` for run 2 under `--revision a09-bulk-r4-run2`). Hardened container as s6v3b.sh `dryrun`, `set -euo pipefail`, `noclobber`, `umask 002`, a new output directory per run, every pin a STOP on mismatch.
cmp_run1.py.txt: the G-0 comparison (gate section byte-equal to the old `dry-run-2`, adapter equal except the two new `bulk` keys).
Both run from ~/catalog-assets/cv2-05f-incoming-v1/ (copies for the record, `.txt` so that no linter or test picks them up). The freeze itself runs on the Mac: `apps/worker/src/catalog/freeze-r4.ts` (`print`, `write`, `verify-run2`) and the Python twin `tools/catalog-cv2/r4-twin.py`.
