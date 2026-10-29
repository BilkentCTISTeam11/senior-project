# CV2-08a2 implementation validation

Date: 2026-10-26. Implementation: Codex; initial base `ca84dde`, worktree
`/Users/ulasctmac/projects/keyif-catalog-v2`, `feature/catalog-v2`. Binding spec and architect A1–A8
read before implementation. Orchestration resumed in Claude `%29` during the same WIP; the
implementer made no commit. Root handoff/independent review files are not implementation-owned.

## Implemented scope

- Exported framework-free `surfaceSupport`: finite/nondegenerate footprints and computed geometry,
  inverse host rotation, actual positive host overlap, all-corner 2cm overhang, explicit small
  positive-area SAT coverage for every relevant cell. Whole-map unknown-JSON validation is bounded
  by n1..64 and4096 paired cells, with exact A2 millimetre/epsilon bounds. Invalid/absent maps use
  bounds; valid nulls/uneven tops block. Supported final top is finite. Shared flatness2cm and
  guest-base1cm tolerances exported. No openingCollision change or runtime worker dependency.
- Separate `surfaceBindings` indexes COMPLETE raw-scene IDs, rejects ambiguous/self/missing/nested
  parents and derives persisted identities from unique SURFACE guests/parentless FLOOR/WALL hosts.
  Baseline proves persistence only; it cannot prove the historical Boolean was true.
- Validator enforces graph, capability, footprint, top/Y and finite guest height independently of
  anchor compatibility/origin. Only the unchanged saved identity receives the new capability
  WARNING; geometry remains hard validation. Same-host guest pairs warn once. SURFACE alone skips
  STEP_STRADDLE; floor/ceiling, structure, room and opening checks are retained.
- Server evaluate derives the new map from its stored argument on get/check/save. Browser raw load
  establishes a separate map; all nine validation wrappers forward it. markSaved uses supplied
  authoritative scene only, otherwise preserves its prior surface map. Existing anchor fallback
  remains unchanged. Undo/redo/transient/direct edits cannot refresh surface identity trust.
- TR/EN warning added. No scene/API DTO/client/schema/migration change, 08b UI, resnap, host follow,
  delete/replacement transform or asset-version pinning introduced.
- Original owned test meshes are rasterized by the existing worker computeHeightMap16x16 through
  an offline generator. Checked-in JSON has provenance, dimensions and mesh hashes. Worker tests
  regenerate exact bytes and verify actual holes/uneven/shelf height despite conservative raster.

## Executed pure checks

Logs are under `/private/tmp/catalog-cv2-08a2/`. All final results below are exit0.

| Command | Actual result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/worker exec node --import tsx scripts/genSurfaceFixtures.ts` | Offline fixture file generation; no environment/network/storage operations | `fixture-generation.log` |
| `pnpm --filter './packages/*' build` | Shared packages built | `shared-build.log` |
| `pnpm --filter @keyif/api build` | Pass | `api-build.log` |
| `pnpm --filter @keyif/web build` | Pass | `web-build.log` |
| `pnpm --filter @keyif/worker exec vitest run src/surface-fixtures.test.ts src/glb.test.ts` | 2 files / 9 tests | `worker-fixture-tests.log` |
| `pnpm --filter @keyif/worker typecheck` | Pass | `worker-typecheck.log` |
| `pnpm --filter @keyif/scene-engine exec vitest run` | 20 files / 325 tests | `t1t3-engine.log` |
| `pnpm --filter @keyif/api exec vitest run` | 26 files / 279 UNIT tests; real DB suite not included | `t1t3-api-unit.log` |
| `pnpm --filter @keyif/web exec vitest run` | 34 files / 285 tests | `t1t3-web-unit.log` |
| `pnpm --filter @keyif/scene-engine typecheck` | Pass | `t1t3-engine-typecheck.log` |
| `pnpm --filter @keyif/api typecheck` | Pass; HTTP draft/config also checked | `t1t3-api-typecheck.log` |
| `pnpm --filter @keyif/web typecheck` | Pass | `t1t3-web-typecheck.log` |
| `pnpm exec eslint <changed/new TS/TSX> --max-warnings 0` | Pass; exact paths in log | `t1t3-lint.log` |
| `git diff --check` | Pass | `t1t3-diffcheck.log` |

Initial failures/corrections and T1–T3 strengthening are recorded in `CV2-08a2-review-fixes.md`.
Initial logs retained: old intended table fixture lacked true capability (field added, assertions
retained); draft AssetTier spelling corrected to TIER1_TEAM; cleanup collects original+cleanup
failures and throws after finally rather than masking them with throw-in-finally. No initial
failure is counted as a pass. Current map/graph/numeric tests, server real-validator unit wiring,
web actual-store lifecycle tests and old anchor/placement regressions pass.

## Prepared real API suite — NOT executed

`apps/api/test/surface-support.e2e.ts` and dedicated `vitest.surface-support.config.ts` avoid the
standard admin/global maintenance setup. They use real createTestApp's ephemeral loopback listener,
an owned END_USER, existing approved vendor as read-only FK, own uniquely cv2-08a2-prefixed fixtures,
current VALIDATED inert Asset3D metadata and captured IDs. No URLs are fetched and no worker/storage
fixture is invoked. Captured fixtures:1user,2categories/rules,3products,2assets,1room,1design.
Login tokens/default subscription are owned-user data and have user-delete cascade semantics.

The draft checks valid real check/save/get/version, own capability downgrade warning, changed/new
binding rejection, exact replacement-host identity behavior, duplicate/nested/missing graphs,
height/footprint errors and valid null/uneven map rejection even for persisted pairs. Cleanup
attempts each captured-ID step, preserves the vendor, collects errors and always closes the app.
Read-only root runner before/after counts already cover these fixture table types; no runner edit
was needed. No prefix deletes, global maintenance, reset, seed or migration is part of this test.

Root must independently review/approve the final test/config/cleanup and its private runner before
any DB execution. No real API runtime/DB success, browser/native/phone/AT pass, independent final
acceptance or commit is claimed by this document. Current-asset geometry can block old saved guests;
load resnap and live legacy-record inspection remain deferred and separately authorised.

Preservation: all five A inputs match entry hashes; no historical Prisma/migration, manifest or
api-client file changed (`preservation-final.log`, `historical-preservation.log`). `%82` API watch,
`%71` web and `%31` SSH were not operated. No server start/stop, runner/DB/storage/seed/migration,
paid/model/SSH action, push/PR/deploy or implementer commit. Ready for orchestrator review, then idle.

## Final verification and acceptance (orchestrator Claude, 2026-10-26)

T1–T3 applied by Codex %81; independent final Code Reviewer: ACCEPT (no assertion weakened; engine 325, api rooms 17). Orchestrator full run: build, typecheck, lint, all tests pass (engine 325, api 279, web 285, worker 159, mobile 473). Reviewed private runner (sha 16ee71f4…) executed: `test/surface-support.e2e.ts` 1/1 passed on keyif_catalog_e2e/Redis 6; owned fixtures before = after = 0; process group gone. Remaining prettier differences are files already unformatted at HEAD.
