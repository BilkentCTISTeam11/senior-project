# CV2-08a2 — Review findings and closure evidence

Baseca84dde; new work by Codex. Architecture A1–A8 is binding. No real API execution is approved
merely because source/unit tests exist; the actual fixture/config/runner must be reviewed first.

## H1 — Quiescent-writer evidence in the root API runner

Security identified that the first private runner read final fixture/postflight counts after the
pnpm leader exited but before checking the whole owned process group. A remaining descendant could
write after that evidence. Root moved bounded owned-group shutdown/absence verification before
the final reads, and separated normal cleanup from signal interruption. Final pass still checks
interruption after postflight. Security independently verified the delta and closedH1 at runner
SHA16ee71f4ab953ce4c1aa1b1a6ebe51bcf0da78c33c74e087de5c8b332f648fa0. No runner execution yet.

## T1–T3 — Meaningful regression coverage (open pending final fixes)

- T1: square/central/bounds-only wall-normal fixture cannot distinguish actual wall orientation
  from ignored stored rotation. Use asymmetric dimensions/location/map so the wrong choice fails.
- T2: the first diagonal success sits wholly in one quadrant, so an AABB sampler also passes.
  Use a narrow diagonal whose AABB covers a known hole but whose actual polygon misses it, plus
  a corresponding actual covered-hole rejection.
- T3: substituting a SURFACE-only product for a host can fail via an unrelated anchor check and
  hide a missing host-product identity comparison. Use an otherwise valid disabled FLOOR/WALL
  replacement and assert host-disabled without the saved-binding warning. Core engine already
  covers reassignment to another valid disabled host; service/store/HTTP missing-parent cases are
  graph tests and must not be described as isolating that comparator.

These are test-meaningfulness findings, not claimed implementation bugs or runtime failures. Final
source/test acceptance will name the actual changes and results; independent reports retain their
reviewed scope and execution limits. No test assertion may be removed to obtain a pass.

## T1–T3 implementation evidence — Codex, 2026-10-26

Requested continuation: `/private/tmp/cv2-08a2-t1t3-task.md`, orchestration Claude `%29`.
These source/test corrections are ready for orchestrator/independent review; no independent final
acceptance or real API execution is inferred from the unit results.

- **T1:** `surfaceValidation.test.ts` now uses a 2m × 0.6m host, an off-centre guest at local
  (0.6,0.1), and independent expected angles for all four wall normals. Each stored host rotation
  is deliberately the actual normal angle + π/2, so taking stored rotation instead would move
  the guest outside the host's narrow axis. The same saved binding remains warning-only with the
  correct actual wall orientation. Existing equality assertions retained.
- **T2:** `surfaceSupport.test.ts` adds the prescribed width1/depth0.1/π/4 diagonal centred at
  (-0.1,-0.1), n2 max[1,1,1,null]. AABB reaches the null quadrant while the polygon misses it:
  supported. A corresponding (0.1,0.1) placement on the SAME map covers that hole: unsupported
  reason hole. Earlier boundary/diagonal/hole checks are retained.
- **T3:** engine, server and real web-store tests include a second disabled FLOOR/WALL host product
  with otherwise identical dimensions/top. They require host-disabled rather than unrelated anchor
  errors; engine explicitly excludes the saved capability warning and service/store assert the
  complete one-issue result. Existing graph-only/missing-parent cases remain graph coverage.
  The real HTTP draft creates/captures a third OWN product in the existing own host category,
  references its ID for host replacement and asserts the exact host-disabled issue/no saved-host
  warning on both check response and save error details. Captured product cleanup includes it;
  vendor is unchanged. HTTP assertions are drafted/typechecked, NOT executed.

Actual reruns after final T1–T3 edits (all exit0), logs under `/private/tmp/catalog-cv2-08a2/`:

| Command | Actual result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/scene-engine exec vitest run` | 20 files / 325 tests passed | `t1t3-engine.log` |
| `pnpm --filter @keyif/api exec vitest run` | 26 files / 279 unit tests passed; DB suite excluded by normal config | `t1t3-api-unit.log` |
| `pnpm --filter @keyif/web exec vitest run` | 34 files / 285 tests passed | `t1t3-web-unit.log` |
| `pnpm --filter @keyif/scene-engine typecheck` | Pass | `t1t3-engine-typecheck.log` |
| `pnpm --filter @keyif/api typecheck` | Pass, includes unexecuted HTTP draft/config | `t1t3-api-typecheck.log` |
| `pnpm --filter @keyif/web typecheck` | Pass | `t1t3-web-typecheck.log` |
| `pnpm exec eslint <all changed/new TS/TSX> --max-warnings 0` | Pass; exact file list logged | `t1t3-lint.log` |
| `git diff --check` | Pass | `t1t3-diffcheck.log` |

Earlier implementation failures were retained: engine-tests-initial.log (intended table fixture
needed carriesItems:true; only fixture field added, assertions retained), api-typecheck-initial.log
(draft AssetTier spelling corrected TIER_1→TIER1_TEAM), lint-initial.log (cleanup throw in finally
replaced with collecting original+cleanup errors and throwing after unconditional close).
No T1–T3 final rerun failure. Entry five A-input hashes and all historical Prisma/migration,
manifest/api-client files remain unchanged (`preservation-final.log`). No DB/runner/storage/service
operation, commit/push/PR/deploy. `%82` API watch was never operated.
