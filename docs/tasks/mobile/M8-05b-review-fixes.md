# M8-05b — Review fixes

Code review (2026-10-12): no implementation blockers. One rule-order defect came from the spec; it is decided here
and overrides the spec.

**Rules:** the same as in [M8-05b-context-classifier.md](M8-05b-context-classifier.md): jest and vitest only, no
servers, `/tmp/keyif-m8-05b-*` paths, do not commit, do not edit `M8-qa-status.md`.

## Must fix
1. **A bathroom vanity becomes `kitchen.base_cabinet`** (`captureClassify.ts` ≈ 158–159). Every RoomPlan sink starts
   as `kitchen.sink`, and S6 runs before S11.
   - **Decision:** S6 (and S7 and S8, when they use sink adjacency) also requires
     `section !== 'bathroom' && !near(['bathroom.toilet'], T.toiletDistance)`. This mirrors the sink rule and uses
     start keys only.
   - Regression test: bathroom section, storage 0.8 × 0.5 × 0.82 under a sink with a toilet nearby → S11
     `bathroom.vanity_unit`.
   - Remove the workaround comment and depth at `captureClassify.test.ts` ≈ 167.
2. **A stronger golden snapshot.**
   - Include `confidence` in the snapshot.
   - Add a third fixture variant (keep `guidanceScan` unchanged so the hints stay identical), in which:
     - the bulkheads touch a wall, so S2 fires;
     - the wall cabinets sit nearest the kitchen section centre, so S7 fires.
   - Snapshot it.
3. **Winding.** `overlapRatio` runs `ensureCounterClockwise` on both inputs. Add a test with a clockwise input.

## Nits
4. `captureClassify.ts` ≈ 115: iterate the neighbours with an index check instead of allocating with `filter`.
5. `captureClassify.ts` ≈ 164: comment that the S9 wall-to-wall check may see both ends on the same wall, which is
   harmless for realistic sizes.
6. `captureFlow.test.tsx` ≈ 878: fix the indentation.
7. Verification doc: mention the vanity / S6 decision.

## Verify
- scene-engine tests and build.
- Mobile eslint, typecheck and full jest.
- The three `expo export` platforms.
- Add a "Review fixes" section to `M8-05b-verification.md`.
