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

## S1.3: no fallback movement

The deterministic fallback no longer creates movement clauses: the LLM understands the language, code validates structured intent, and a
missing movement clause is not permission to move. An A5 answer without a movement clause (a bare relation, or only a zone / `facing` hint
that the brief does not itself ask for) is a `MISSING_DESTINATION` recovery: the scene is returned unchanged and the user is asked.
`assessTargetedIntent().suggested` and the trace field `suggestedIntent` record what the old fallback would have added (diagnostic only).

`cases.ts` lists the cases that relied on the fallback in `NO_FALLBACK_IDS`; `withoutFallback` turns each into the recovery expectation
(was: closer/farther/left/forward clause read out of the brief). Their explicit-answer twins (`amount-*-explicit-*`, `view-*-explicit`,
`closer-explicit-*`) still cover the movement itself. Four negation cases (`w1-np-negation-positive-*`, `w1-closer-not-farther-en`,
`w1-polite-question-tr`) and two `w1-not-left-but-right-*` cases now give the model's own clause (they test the analyser's reading of the
negation, not the fallback). `capture-replay`: the archived A5 answer is `centeredOn: zone` only, so it is now `MISSING_DESTINATION`
(table stays, 24 locks kept) instead of the 0.10 m closer the fallback made. A structured `destinationHint` (follow-ups) or the model's own
clause is the only way a clause reaches the solver. The implicit "near the reference" requirement is off on every route (no structured
"next to" signal exists, and a bare answer is a recovery before the solver runs).

## S1.4: canonical destination and the targeted executor

`BenchCase.canonical` is the destination the chat tool would send (`PipelineInput.canonicalDestination`, engine clauses with real item ids).
A case that has it runs with `AI_TARGETED_EXECUTOR=on` (via `harness.ts` `execute`) and must make **zero relations (A5) calls**.
`cases.ts` restores the 15 S1.3 regressions (`RESTORED_IDS`) this way; `unresolved-reference` and `view-right-no-heading-fallback` stay
recovery (no canonical clause exists for them). `fallback-overrides-zone-with-warning` no longer warns `LAYOUT_INTENT_FALLBACK`: A5 is not
asked, so there is nothing to override.

`executor.spec.ts` (writes `executor-results.json` next to `bench-results.json`): every supported destination op with
`AI_HIERARCHICAL_LAYOUT=off`; off / shadow / on independence (off byte-identical, shadow equals off plus a trace, on skips A5); canonical
authority over A5 (conflicting answer, positional extras, repair merge, neutralise); no canonical = `MISSING_DESTINATION`; wrong-but-valid
canonical = infeasible with no movement; vetoes; a shadow sweep over every case in this folder (applied answer unchanged, locks and inventory
kept); capture 193068e6 with `[between(sofa, tv), closer(tv, little)]` (0.100 m progress, t = 0.358 on the sofa-TV axis, lateral 0, 24 locks).
`harness.ts` holds the scenes and the scripted pipeline run shared with `targeted-intent.spec.ts`. Multi-turn now carries the card's
`canonicalDestination` / `userRequest` / `extraConstraints` into the pipeline.
