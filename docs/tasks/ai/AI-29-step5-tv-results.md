# AI-29 step 5: shallow-room TV end shifts

Base: 58c8d5f1. Offline FakeAi + real pipeline. Only TV focal candidate/scoring logic and its focused generator test changed; lamp/corner rules are outside this change.

## Diagnosis and candidate family

b-narrow is 2.8 × 6 m. Before: TV on the east/window wall at (2.56, 4.20), sofa (0.52, 4.20), armchair (1.69, 5.53). It was **not wall-centred**: the 6 m wall candidates were 3.00 m (centre), 1.80 m and 4.20 m (30/70%), plus a saved current spot when present. The existing group won at 6.294 points; table axis and visual balance favour following the TV axis. No candidate near the armchair-side wall end was generated.

New general candidate rule: on a cardinal wall whose perpendicular room depth is <3 m and wall length >1.5 × that depth, a movable TV without an existing spot on that wall may also sit near either end, inset by half the product width +0.35 m. This is furniture-scaled corner air, not a scene ID or fixed coordinate. Saved TV wall preservation still applies. For b-narrow these add 1.05/4.95 m positions along the wall.

When this end-shifted focal faces a group occupying >80% of the available perpendicular depth, table-axis cost uses 25% of its ordinary weight and balance is measured around the group/table axis instead of the TV centreline. TV angle/distance, windowBlock, door, path and validator checks remain active. Existing end-positioned layouts use the same cost classification when evaluated.

## Changed scene only (flag on)

| Scene | Before | After | Cost | Window block | Path | Coffee gaps | New BLOCKs |
|---|---|---|---|---|---|---|---|
| b-narrow | TV east (2.56,4.20), sofa west, armchair south | TV west (0.24,4.95), sofa east (2.28,4.95), armchair north (1.11,3.31) | 6.294 → 5.030 | 0 → 0 | 0.90 → 0.90 m | 0.42/0.39 → 0.42/0.70 m | 0 |

The winner shifts 0.75 m towards the south end **and mirrors the TV wall/group**. The west wall avoids the east window-wall glare cost. It is a feasible shifted candidate, not evidence that the owner has approved this new layout. The armchair/table gap increases to 0.70 m; the <1.5 m legacy TV-distance flag remains. No claim of a new direct-use rating.

Playwright Chromium opened the saved local benchmark sheet and captured b-narrow before/after (no app server or model call):
- `out/placement-bench/ai29-step5-tv-evidence/b-narrow-before.png`
- `out/placement-bench/ai29-step5-tv-evidence/b-narrow-after.png`

## Verification

- `AI_SEATING_GROUPS=1 pnpm --filter @keyif/api bench:placement --run-id ai29-step5-tv-r1` — compare finalScene to `ai29-step4-rug-r1`: only b-narrow changes; all other 29 scenes unchanged (24 other historical F0 scenes +5 additional captures). Thus every other owner-rated scene is unchanged.
- `AI_SEATING_GROUPS=0 pnpm --filter @keyif/api bench:placement --run-id ai29-step5-tv-off` — all 25 historical F0 finalScene/unplaced/measurements match exactly; no missing scenes. Additional captures lack historical F0 counterparts.
- `cd packages/scene-engine && pnpm exec vitest run --maxWorkers=2 src/layout/seatingArchetypes.test.ts` — 18/18 passed, 1 file passed, 5.90 s total.
- Only this test file ran; no full suite/lint. Runner-generated `AI-28-F0-baseline.md` changes restored. Web files and lamp/corner rules untouched.

After sheet: `out/placement-bench/ai29-step5-tv-r1/index.html`; raw poses/costs: its `results.json`.
