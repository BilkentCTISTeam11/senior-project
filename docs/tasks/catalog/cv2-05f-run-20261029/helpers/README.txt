Helper scripts used by the CV2-05f2 server run of 2026-10-29 (copies for the record, `.txt` so that no linter or test picks them up).
They are NOT pinned tools: they only call the pinned run-cv2-05f.py, build-cv2-05f-manifest.py, sample-cv2-05f.py and the committed inspector bundle.
They ran on the ai-server from ~/catalog-assets/cv2-05f-incoming-v1/ (s6.sh with the S6 gate phases, pilot*.sh and y1_compare.py for the pilot, main.sh for control/drive/verify, sheets.sh and pack_sheets.* for the sample cards).
preview_r2.py.txt: runs LOCALLY (no server): python3 preview_r2.py <worktree> <assets dir with abo-mapped.json and abo-families.json> <output dir>; writes category-corrections-preview-r2.json and category-corrections-r2-delta.json (category-rules v1 vs v2).
