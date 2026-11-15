# Era8 reinspection ledger (stairs, balustrade, handrail)

Method: `ml/tools/era8_inject.js` pasted into the per-home review page (gateway port 91xx), every frame viewed full size with
`frameView`, complex frames (>= 25 boxes) in 3 bands, `assertAllViewed` before `certifyAndFinish`. Pending suggestions are inspected one by
one (accepted, redrawn, or left to be cleared); never `candidates()`/`clearPending()`. Doubts are flags (not label changes), saved as
`~/renoda-veri/.tmp/era8-20261115T135802Z/<CODE>-flags.json` (frame index into `manifest.keyframes`, image px box, question); they become
class-specific doubt regions before export, same as era7 pass-2 doubts. Frame-level `ignore_regions` are untouched.

| store | frames | complex | era8 boxes (stairs/balustrade/handrail) | teacher suggestions (kept) | flags | revision | on-disk check |
|---|---|---|---|---|---|---|---|
| M55 (pilot, 2026-11-15) | 90 | 3 | 24 / 13 / 2 | 10 (3 accepted as is, rest redrawn or cleared) | 14 (2 resolved) | 148 | 90/90 frames exhaustive 88, `applied_class_additions` [era7, era8], pending 0, old-class boxes identical to `labels.pre-add-pending.json` |
| M52 (2026-11-15) | 60 | 0 | 4 / 0 / 0 | 6 (3 accepted, rest mirror/false) | 9 (mirror vs direct, partial guard) | 157 | certified 60/60 exhaustive 88, pending 0 |
| M51 (2026-11-15) | 60 | 8 | 5 / 5 / 2 (inner and outer guard) | 5 (2 accepted, rest redrawn or false) | 0 (partial views boxed per owner rule) | 225 | certified 60/60 exhaustive 88, pending 0 |
| M54 (2026-11-15) | 60 | 4 | 4 / 4 / 3 | 4 (3 accepted) | 0 (mirror view f56 not boxed) | 97 | certified 60/60 exhaustive 88, pending 0 |
| M60 (2026-11-15) | 60 | 0 | 4 / 7 / 0 (spiral stair in f38-41 only, inner and outer guard; no distinct top rail visible) | 1 (accepted) | 0 | 31 | certified 60/60 exhaustive 88, pending 0 |
| M41 (2026-11-15) | 90 | 0 | 6 / 6 / 4 (one background stair, f23-29; mesh dividers not boxed) | 3 (redrawn: stair, guard and rail split; f24 stair hidden, guard only) | 0 | 2318 | certified 90/90 exhaustive 88, pending 0 |
| M47 (2026-11-15) | 120 | 7 (+3 after adding boxes, bands viewed) | 8 / 20 / 19 (curved chrome guard around a stair void; stair treads visible in 8 frames; 19 frames) | 3 handrail (redrawn as guard + top rail) | 0 (blurred f69 covered by its frame ignore region; mirror views not boxed) | 747 | certified 120/120 exhaustive 88, pending 0 |

Notes
- M55 has a spiral stair (furniture store, one physical stair `stairs_1`, guard `balustrade_1`, top rail `handrail_1`). The teachers found it in
  9 frames; it is visible in about 30. Many frames show it only from below or partly; balusters seen alone were flagged, not boxed.

## Scope change (2026-11-15, owner: "store videos suit furniture, stairs may be absent")
- Full era8 certification only in stores with a real stair. Every other store returns to its era7 state (stairs group not looked for =
  federated, never a negative). Reason: add-pending made all 60 stores `finished=false`, and export (`all-finished`) silently skips
  unfinished homes.
- Return path: `era8_revert.py` (in the backup dir; checks that only add-pending fields differ, byte-compares the in-store add-pending
  backup, writes pre-add-pending content with revision+1 under the pipeline lock, backup `pre-era8-revert-*`). Independent review: one
  blocking finding (taxonomy_version) fixed. Pilot M02 verified on disk (content equal to pre, finished, applied [era7], 85-class scope).
  Preserve-kind services re-save on start, so the revision check allows cur >= pre+1 (content checks unchanged).
- Triage of the 21 stores with suggestions (suggestion frames only, no certification): real stair in M51, M52, M54, M60 (the same spiral
  stair as M55), M41 (stair rail in the background), M47 (curved guard around a stair opening, to confirm in full review).
  Not real (shelf tubes, handles, curtain rod, mesh divider, ceiling slats, vacuum, mirror reflection): M03, M05, M09, M10, M12, M13, M21,
  M24, M34, M35, M36, M38, M49, M56 (stair only as a mirror reflection) -> returned to era7.
- Full certification queue: M51, M52, M54, M60, M41, M47.
- Cost recorded: stores give no in-store negatives for these classes, so false positives on mesh dividers, shelves and rails are not
  penalised by store data. Measure on E02 before release.

## Gate before export (open)
- M55 flags (12 open) must become era8 doubt regions: export reads one `pass2_doubts` sidecar ({code: [{frame_id, bbox, classes}]},
  `export.py:617`), so the era8 config must merge the era7 doubts with the era8 flags (frame index -> frame id via `manifest.keyframes`).
- The questionnaire gateway (8902) now reads the era8 dir; era7 questions were all answered before the switch.

## Revert results (2026-11-15)
- 53 stores returned to era7 state (finished, applied [era7], pending 0): the 38 zero-suggestion stores plus M02, and M03, M05, M09, M10,
  M12, M13, M21, M24, M34, M35, M36, M38, M49, M56. Five stores I had opened in the review page differed in `labels.timing` (review-session
  metadata written by the page); the script now keeps the current `timing` and ignores it in the comparison.
- All six stair stores certified: M55, M52, M51, M54, M60, M41, M47 (M47 confirmed: real stair void with a curved guard).
