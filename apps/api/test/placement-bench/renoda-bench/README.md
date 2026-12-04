# RenodaBench: targeted-command regression set

22 offline cases for "move this one item" commands (closer / farther / near / distance / displacement / between / zone centering, locks,
infeasible and blocked destinations, TR and EN briefs). Scripted `FakeAi` only: no model call, no DB.

Files
- `cases.ts`: scenes (inline 7 x 5 m room, TV unit east wall, sofa, coffee table 2.1 m from the TV, armchair, lamp), the scripted A5 answer
  per case (`explicit` = with destination, `old-style` = without, `zone` = capture style), expected clauses, expected outcome, and one
  independent geometric judge per case.
- `geometry.ts`: own measurements (rectangle footprints, convex footprint gap, along/lateral displacement, between projection, zone centre).
  Nothing calls `evaluateDestination` or `destinationGap`; the capture case cross-checks the gap against the engine's `polygonDistance`.
- `targeted-intent.spec.ts`: runs the real `ProposalPipeline` with `AI_TARGETED_MOVE=1`, `AI_HIERARCHICAL_LAYOUT=experimental`,
  `AI_GLOBAL_LAYOUT_SCORE=off` and judges each case three ways:
  1. semantic: destination clauses (kind, referenceId, distanceM, direction) + centering that reach `LayoutInput` equal the expected ones;
  2. geometric: `geometry.ts` on start vs final poses;
  3. outcome: from response warnings (`LAYOUT_INTENT_INFEASIBLE` > `_UNSUPPORTED` > `_PARTIAL` > `_UNRESOLVED` > none = satisfied; a thrown
     `AiProposalFailedException` is `rejected(...)`). Every case also asserts that all non-target items keep their exact pose.
- Cases in `knownFailures` run as `it.fails`; they turn red when the underlying bug is fixed (then delete the entry).

Run (writes `bench-results.json` and `bench-results.md` to `$RENODA_BENCH_OUT`, default `<os tmpdir>/renoda-bench`)

    cd apps/api && pnpm exec vitest run -c test/placement-bench/vitest.config.ts test/placement-bench/renoda-bench/targeted-intent.spec.ts

The cases need `AI_HIERARCHICAL_LAYOUT=experimental` (the spec stubs it); with it off the legacy path ignores destinations.

Known failures: none. The two bugs this set found in S1.1 are fixed and their cases run as plain tests:
- `zone-centering-with-reference`: an implicit `near(reference)` was added even when the answer carried an explicit positional clause,
  which made zone centering unsatisfiable (the mechanism behind capture 193068e6's NO_ACCEPTABLE_BEST).
- `infeasible-touching-closer`: an infeasible request relocated the item for unrelated reasons; the admissible baseline is now kept.
