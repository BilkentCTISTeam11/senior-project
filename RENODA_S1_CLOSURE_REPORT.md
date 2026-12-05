# Renoda S1 closure and targeted search

## Decision

**CONDITIONAL GO for S2.** The bounded search closes the recorded geometry gap and the focused S1 checks support integration. First run the authenticated partial-preview test against a restored local harness to verify approval, rejection, stale-card handling, persistence and undo together. This checkpoint covers development validation. No model calls, production activation or S2 implementation were performed.

## Search change

The original absolute-distance generator applied a footprint-gap correction along the start-to-reference bearing and tried a few nearby offsets on that same line. In the incident, every such candidate failed the room boundary check. The independent S1.5 witness confirmed that another bearing could reach the requested gap.

`adaptiveDestinationOffsets` in `packages/scene-engine/src/layout/graph/intent.ts` preserves the original offsets as the fast path. When the executor lacks a safe, complete result, it samples reference-relative bearings from coarse to fine within the room bounds. Radial search bisects the actual transformed footprint gap with 18 steps. Absolute, comparative and proximity requests reuse their existing distance semantics. The fallback also tries additional positions on a between segment and alternative bearings for direction-free displacement. A directed displacement retains its supplied direction.

`runTargetedExecutor` in `apps/api/src/ai/propose/targeted-executor.ts` validates complete candidates against the room polygon, fixed items, structural obstacles, opening access and the existing geometry rules. It prioritizes geometrically clean candidates and uses the shared objective to rank them. The permitted moving set, including support dependents, is unchanged. No safety threshold or guard allowlist was modified.

The adaptive path spends at most 96 probes and 32 additional scene validations within the existing 96-candidate total. The executor checks the remaining proposal deadline before new work. A synchronous validation already underway can finish, and the executor can return the most recent ranked result. Trace statuses separate `not_found` and `deadline` from existing provable geometric `infeasible` bounds and unsupported intent.

## Recorded and held-out geometry

- **1.5 m chair-to-sofa incident.** The old executor selected `(0.842478, 5.397641)` and the proposal failed with `ROOM_BOUNDARY`. The new result is `(3.649515, 3.938241)` with a **1.500002 m** footprint gap. It has zero blocking issues and zero unreachable openings. The same four other items remain locked. The search used 12 probes, 3 extra validations and 12 candidates in total, up from 9.
- **Three new cases.** Rotated products with different dimensions, a concave room, and a column with locked furniture all demonstrate completion. The tests independently confirm that the direct exact pose is blocked and that both a witness and the selected alternative meet the geometry requirements.
- **Two original unsafe cases.** A locked chair still blocks the door swing and one window remains unreachable. Both scenarios retain `SAVE_RULES / DOOR_SWING` with one unreachable opening. They count as **two safety rejections, zero completed tasks**. The incident plus the three new cases count as **four completed tasks**. Recovery and budget exhaustion are tested separately.
- **Original coffee-table capture.** With hierarchy off and experimental, the direct executor still moves the table **0.100 m** toward the TV stand, keeps the between clause at **0.000 m** lateral offset, and preserves **24/24** locks. The TV gap is **1.939 → 1.839 m** and A5 is bypassed.

## Timing

Twelve alternating old/new runs per fixture on this checkout followed two warm-ups per version. Timing covers the targeted executor, including geometry and ranking. It excludes model, HTTP and browser time. The old implementation was replayed from `6a0a8b6cd` against identical inputs.

- **Incident median:** 22.58 → 32.79 ms, **+10.21 ms**. The additional time changes a rejected placement into a safe completion.
- **Coffee-table median:** 39.05 → 38.89 ms. Both runs validated 14 candidates, returned the same position and used no adaptive probes.
- Sample-by-sample measurements and the reproducible benchmark source are in `/tmp/renoda-s1-closure/paired-perf.json` and `paired-perf.spec.ts`. The temporary comparison code was removed from the worktree.

## Focused regression

- Scene engine: **30 passed**, including `itemDims.guard` and `itemWalls.guard`.
- API: **398 passed**.
- Placement benchmarks: **99 passed across the focused run and the adaptive-only rerun**. The first run had one fixture assertion failure. The original small-budget fixture found a safe answer earlier than the test expected. A separate blocked fixture now tests budget exhaustion, and all nine adaptive tests passed on rerun.
- Web: **332 passed**. Playwright discovered the authenticated browser scenario described below.
- Scene-engine, API and web package type checks passed. A standalone compile of the placement-bench tsconfig still reports cross-package `rootDir` and missing `earcut` declaration diagnostics. This is separate from the passing Vitest regressions.

Logs are in `/tmp/renoda-s1-closure/`, including `engine.log`, `api.log`, `bench.log`, `adaptive-rerun.log`, `web.log` and `bench-type.log`.

The focused checks cover the omitted A5 requirement and original wording, authoritative intent after post-processing, off/shadow/on parity, multi-clause follow-up, rejection and undo, stale cards, and the original coffee-table capture. Search tests also distinguish deadline/budget exhaustion from infeasibility and compare repeated results for determinism. Frozen evaluation data under `docs/evals` was preserved.

## Authenticated UI verification

`apps/web/e2e/s1-targeted-preview.spec.ts` reuses the disposable authenticated fixture harness. It provides a partial 25 mm proposal for a 100 mm request, checks that preview stays unsaved, rejects it, confirms the follow-up includes the rejected record, explicitly approves another preview, verifies persistence and undo, and refuses an earlier card after a manual edit. The test scripts chat SSE, proposal and accept responses. Authentication, room reads, editor validation, interaction state and saves use the running application.

Playwright discovered the test. The execution attempt skipped because the authenticated fixture could not be created. The local PostgreSQL instance lacked `keyif_ai_rules` and Docker Desktop did not start. See `/tmp/renoda-s1-final-20261204/s1-closure-check.log`.

Minimal validation when the harness is available:

1. Start the local API with `AI_TARGETED_EXECUTOR=on`, create a fresh fixture with `/tmp/renoda-s1-final-20261204/ui-seed.mjs`, and point `E2E_BASE_URL` to the local app and `S1_BROWSER_FIXTURE` to its private fixture JSON.
2. Run `pnpm --filter @keyif/web exec playwright test e2e/s1-targeted-preview.spec.ts --project=desktop`. Require a saved approved revision, exact restoration after undo, and no proposal request for the stale card.
3. For a provider-backed check after separate approval, reuse a fixture with known safe partial movement for an explicit distance. Verify the real proposal reports `partial`, reject it, and confirm that a follow-up does not infer the rejected movement as applied. Repeat once for approval and undo. Keep provider usage and the resulting revisions in the existing evidence ledger.

## Supported-operation limits

The adaptive pass translates eligible floor targets one at a time around a fixed seed. It can miss a solution that requires coordinated off-axis moves for multiple targets. It does not search rotations or relocate locked obstacles. A narrow feasible region can lie between sampled bearings or outside the candidate budget. When the deadline expires with unranked candidates, the executor returns the most recent ranked result, so a validated but unranked pose can be omitted. Untyped explicit requirements still trigger recovery. The geometry checks validate the final placement and circulation. Swept paths for physically carrying furniture are outside their scope.
