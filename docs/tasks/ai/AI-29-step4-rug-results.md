# AI-29 step 4: existing rug gate

Base HEAD: a08c9f61. Offline FakeAi; no live calls. Scope: seating cost and ALREADY_GOOD only.

Cause: scoreGroup(existing=true) tested two hypothetical rug rotations centred at the coffee table instead of the saved rug pose. Its 3-point rug penalty could also fit inside the 5-point ALREADY_GOOD margin. b-balcony's saved layout scored 5.273 vs best 4.401 (difference 0.872), so it was kept despite its rug defect.

Fix: evaluate the actual rug position and rotation. Expose a 3-point `rugRule` cost when its dimensions exceed the seats/table footprint by >0.3 m or it overlaps a seat body without covering both front-leg proxy points. This cost is included in the existing score (not double-counted); a nonzero rugRule prevents ALREADY_GOOD. It does not make a layout physically invalid or add a candidate-generation rejection. Existing deep-overlap/overhang costs still rank other layouts without widening this gate's criteria.

## Changed scene only

| Scene | Before → after | Old saved layout cost after fix | Selected candidate | Path | Coffee gaps | Items / new BLOCKs |
|---|---|---|---|---|---|---|
| b-balcony | ALREADY_GOOD → COMMITTED rank 1 | 5.623 (rug 0.35 + rugRule 3), diff 1.222 | 4.401, rugRule 0 | 0.9 m | 0.35 / 1.20 m | 5 → 5 / 0 |

The chosen layout still has a 1.20 m armchair/table gap: this narrow rug fix does not certify an owner direct-use rating.

## Verification

- `AI_SEATING_GROUPS=1 pnpm --filter @keyif/api bench:placement --run-id ai29-step4-rug-before` — pre-edit HEAD comparison.
- `AI_SEATING_GROUPS=1 pnpm --filter @keyif/api bench:placement --run-id ai29-step4-rug-r1` — after fix.
- Only b-balcony finalScene changes; the other 24 historical F0 scenes have identical poses. The runner now imports 5 additional captures: their poses are also unchanged (29/30 total unchanged).
- `AI_SEATING_GROUPS=0 pnpm --filter @keyif/api bench:placement --run-id ai29-step4-rug-off` — all 25 stored F0 scenes match finalScene, unplaced and measurements exactly; none missing. Five additional captures have no historical F0 counterpart.
- `cd packages/scene-engine && pnpm exec vitest run --maxWorkers=2 src/layout/seatingArchetypes.test.ts` — 17 passed, 1 file passed, 6.38 s total.
- `cd apps/api && pnpm exec vitest run --maxWorkers=2 src/ai/propose/seating-gate.spec.ts` — 4 passed, 1 file passed, 0.769 s total.
- No full suite, lint, server restart or web edits. Runner-generated changes to the F0 Markdown report were restored.

Artifacts: `out/placement-bench/ai29-step4-rug-{before,r1,off}/results.json`; after-fix sheet `out/placement-bench/ai29-step4-rug-r1/index.html`.
