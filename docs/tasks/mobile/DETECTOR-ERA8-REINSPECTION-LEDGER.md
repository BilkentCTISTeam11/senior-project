# Era8 reinspection ledger (stairs, balustrade, handrail)

Method: `ml/tools/era8_inject.js` pasted into the per-home review page (gateway port 91xx), every frame viewed full size with
`frameView`, complex frames (>= 25 boxes) in 3 bands, `assertAllViewed` before `certifyAndFinish`. Pending suggestions are inspected one by
one (accepted, redrawn, or left to be cleared); never `candidates()`/`clearPending()`. Doubts are flags (not label changes), saved as
`~/renoda-veri/.tmp/era8-20261115T135802Z/<CODE>-flags.json` (frame index into `manifest.keyframes`, image px box, question); they become
class-specific doubt regions before export, same as era7 pass-2 doubts. Frame-level `ignore_regions` are untouched.

| store | frames | complex | era8 boxes (stairs/balustrade/handrail) | teacher suggestions (kept) | flags | revision | on-disk check |
|---|---|---|---|---|---|---|---|
| M55 (pilot, 2026-11-15) | 90 | 3 | 24 / 13 / 2 | 10 (3 accepted as is, rest redrawn or cleared) | 14 (2 resolved) | 148 | 90/90 frames exhaustive 88, `applied_class_additions` [era7, era8], pending 0, old-class boxes identical to `labels.pre-add-pending.json` |

Notes
- M55 has a spiral stair (furniture store, one physical stair `stairs_1`, guard `balustrade_1`, top rail `handrail_1`). The teachers found it in
  9 frames; it is visible in about 30. Many frames show it only from below or partly; balusters seen alone were flagged, not boxed.
