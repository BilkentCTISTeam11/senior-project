# Phase 2 progress (resume file)

This file is kept short so interrupted work can be resumed. The full report will be `RENODA_PHASE_2_IMPLEMENTATION_REPORT.md`.

## Checkpoints
- `0d9a6762`: AI-31 design-rules work in progress, as it stood before Phase 1.
- `16876fc2`: Phase 1 (relations merge, design standards, functional quality gate, intent context). The tree was clean after this commit.
- After that, everything is uncommitted. Phase 2 rules: no commit, push, stash, reset or revert.

## Owner decisions (2026-12-01)

| # | Decision | Status |
|---|---|---|
| 1 | `quality.floor` stays shadow. No enforcement until Phase 2's graph evaluator is validated. | Nothing to change |
| 2 | Live A/B of `AI_RELATIONS_CONTEXT`. Budget at most 3 USD (owner approved). Report before enabling. | Done: 48 runs, 0.0875 USD, verdict do not enable yet (`RENODA_RELATIONS_CONTEXT_AB.md`) |
| 3 | Chairs partially tucked when geometry permits; pulled-out stays an alternative; one measure across solver, generator and gate. | Done (uncommitted; summary in scratch `phase2/owner-decisions-report.md`) |
| 4 | Screen-size-aware TV viewing distance in `DESIGN_STANDARDS`; preferred vs floor; room-aware. | Done (uncommitted; summary in scratch `phase2/owner-decisions-report.md`) |
| 5 | Guard chair-facing fix (centre + table-side normal); 6- and 8-chair tests. | Done (uncommitted; summary in scratch `phase2/owner-decisions-report.md`) |

## Phase 2 tasks

| Task | Status |
|---|---|
| T1 Inspect Phase 1, plan integration | Done: design in scratch `phase2/design.md`; M0 contract `layout/graph/types.ts` (amended 2026-12-02: computed floor/tuck tiers, MEMBER_REASSIGNED) |
| T2 Functional role registry | Done (agent B): `graph/roles.ts` + roles/parity tests 102 green; api `roles-vocabulary.spec.ts` waits for graph exports (D) |
| T3 Relationship templates | Done (agent C): `graph/templates.ts`; agent A must resolve computed tiers + pending DS keys |
| T4 Spatial relationship graph (intent vs satisfied) | Done (agent C): `graph/graph.ts`, `hash.ts` |
| T5 Generic grouping and binding, `detectGroups` adapter | Done (agent C): `graph/bind.ts`, `adapter.ts`; 151 graph tests green |
| T6 Migrate the 12 gate rules; shadow parity | Done (agent A): parity on 75 fixtures, 0 unexplained |
| T7 Phase 3/4 interfaces (types) | Done: `graph/types.ts` §6, `phase3.ts` |
| T8 Flag `off\|shadow`, default off, trace | Done (agent D) |
| T9 Ten generalisation scenes; floor-passing good start | Done (agent D) |

## How to resume
1. Run `git log --oneline -3` and `git status --short`.
2. Read this file, then the newest `*-report.md` under `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/` (if the folder still exists).
3. Rebuild scene-engine before the API specs: `pnpm --filter @keyif/scene-engine build`.

## Status 2026-12-02
Phase 2 is implemented. The full suites were run once, and the independent-review fixes were applied and re-verified. Report: `RENODA_PHASE_2_IMPLEMENTATION_REPORT.md`. Everything is uncommitted on top of `16876fc2`.
