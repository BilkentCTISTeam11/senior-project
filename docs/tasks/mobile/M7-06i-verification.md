# M7-06i verification — field fixtures and full-GLB follow-ups

Completed 2026-10-11 on `feature/mobile-m7`, based on HEAD `87ea079`.
The task's Architect review was applied. Changes are uncommitted.
At final inspection HEAD had advanced externally to `a2249d1`, a docs-only commit
touching `M7-05-gate-fixes.md` and `M7-qa-status.md`. No tested source files changed
in that commit, and neither file was edited by this task.

## Part A — real scan regressions

Copied the two owner's Downloads exports unchanged into
`apps/mobile/src/capture/__fixtures__/field/`:

| Fixture | Bytes | SHA-256 |
| --- | ---: | --- |
| `open-plan-2026-10-09.json` | 28511 | `ab2f2d8914d430e60490c92f505ececb8195684d0d813b694011c1e86e79eafb` |
| `ground-floor-2026-10-09.json` | 22198 | `07216e184acca34390b72051051b12dc9cf51fb15cb4928b8cebcd5c287c31e5` |

Rechecked byte equality against the Downloads originals. Both pass the unchanged
v2 whitelist and exact top-level-key checks, including the duration rounding,
positive instruction transitions, non-empty optional surface polygon corners,
local vectors/transforms and closed attribute enums. The helper body was compared
against its original text; only exports and the type-import path changed.

Moved the whitelist, key/vector assertions and attribute enum map to the test-only
`src/__tests__/helpers/captureV2Whitelist.ts`. The original contract tests import
it and pass. Jest's default `testMatch` includes files under `__tests__`, even
without a `.test.ts` suffix; `apps/mobile/package.json` now excludes the helper
directory via `testPathIgnorePatterns`. `jest --listTests` lists 58 suites and no
helper suite.

`captureFieldScans.test.ts` adds four tests. Normalization does not throw and
produces these exact warnings/hints, including order:

| Fixture | Warnings | Hints |
| --- | --- | --- |
| Open plan | `OPENINGS_DROPPED {count: 2}` | `LEVEL_CHANGE {heightCm: 40}`, `STAIRS {count: 2}`, `OPEN_PLAN {labels: [livingRoom, diningRoom, kitchen]}`, `POSSIBLE_BULKHEAD {count: 3}` |
| Ground floor | `OPENINGS_DROPPED {count: 4}` | `LEVEL_CHANGE {heightCm: 30}`, `STAIRS {count: 1}`, `OPEN_PLAN {labels: [livingRoom, bathroom]}` |

No expectations were adjusted. The fixture README records the owner's home,
consent to repository inclusion, geometry-only contents, no images/location/world
anchoring, and local scan coordinates. These are contract/hint regressions rather
than measured goldens. `__fixtures__/roomplan/manifest.json` is unchanged.

## Part B — full GLBs

- Added `fullGlbObjectKey` next to `mobileGlbObjectKey` in `convert.ts`, producing
  `products/<productId>/assets/<assetId>.<sha256-12>.glb` from the actual stored
  bytes. Both normalized-upload and parametric-box write sites use it and persist
  that exact key/URL. Full and mobile keys differ even for identical bytes.
- Exported the existing indexing helper as `indexTriangles`. The mobile builder
  calls it with the same behavior as before. `normalizeGlb` calls it before
  `dedup`/`prune`, with a 500,000-vertex welding limit.
- Eligible non-indexed TRIANGLES are welded using every attribute stream, as in
  M7-06g. Morph targets receive sequential indices, retaining vertex
  correspondence. Non-TRIANGLES and already indexed primitives are left alone.
  Full-GLB primitives above 500,000 vertices skip welding, log the reason, and
  receive sequential indices instead. The limit applies to full normalization;
  the mobile helper's default behavior is unchanged.
- Tests round-trip normalized full GLBs and check serialized indices, unchanged
  triangle counts/bounds, morph target data, LINES/STRIP/FAN preservation, and the
  500,001-vertex fallback. Full-GLB normals are not generated, and the existing
  `sourceReport` warning is unchanged; the pipeline regression checks full normals
  stay absent while the mobile derivative repairs them.
- Both full write-site tests mock `putObject`, `getObject`, `updateAsset`,
  `promoteAsset`, DB queries and USDZ conversion. They assert the uploaded bytes'
  hash, MIME type, persisted key/URL, returned key and bytes passed to USDZ.

Reader audit (no reader changes needed):

| Consumer | Behavior |
| --- | --- |
| `usdz-backfill.ts` | Reads `asset.glb_object_key` directly with `getObject`. |
| `mobile-backfill.ts` | Reads the stored key directly; its compare-and-set also uses that stored key. |
| `pipeline.ts` USDZ/mobile conversion | Receives the full GLB bytes, without reconstructing its key. |
| API admin asset/product previews | Pass the stored `glbObjectKey` directly to `presignGet`. |
| Worker DB helper / jobs schema | Store or carry the supplied key without a filename assumption. |
| Catalog seed / dev scene generator | Set their own keys; unchanged and not run. |

## Verification

All commands below exited 0. Temporary files/caches are under
`/tmp/keyif-m7-06i-*`; no dependency changes or installs were needed.

| Command | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/mobile exec eslint . --max-warnings 0` | Pass | `/tmp/keyif-m7-06i-mobile-lint.log` |
| `pnpm --filter @keyif/mobile typecheck` | Pass | `/tmp/keyif-m7-06i-mobile-typecheck.log` |
| `TMPDIR=/tmp/keyif-m7-06i-tmp pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m7-06i-jest-cache` | 58 suites; 811 passed, 1 existing TODO | `/tmp/keyif-m7-06i-mobile-jest.log` |
| `TMPDIR=/tmp/keyif-m7-06i-tmp pnpm exec eslint apps/worker/src --max-warnings 0` | Pass | `/tmp/keyif-m7-06i-worker-lint.log` |
| `TMPDIR=/tmp/keyif-m7-06i-tmp pnpm --filter @keyif/worker typecheck` | Pass | `/tmp/keyif-m7-06i-worker-typecheck.log` |
| `TMPDIR=/tmp/keyif-m7-06i-tmp pnpm --filter @keyif/worker test` | 7 suites passed; 85 passed, 2 opt-in Blender integration tests skipped | `/tmp/keyif-m7-06i-worker-tests.log` |
| `git diff --check` | Pass | No output |

The targeted contract/field run also passed (6 tests). The full mobile run emits
`act(...)` warnings in existing HookContainer/ScanSummary tests; all suites pass.
No physical-device, simulator, native build or browser test was needed for these
fixture and worker changes.

## Deferred operational work and preserved state

Existing `glb_url`/`glb_object_key` rows retain their old fixed keys until separately
authorized full-GLB regeneration. Android's full-GLB fallback can therefore remain
stale for those rows; the new pipeline only improves future writes. Old objects
require later garbage collection after reference checks. No existing GLBs were
regenerated and no objects were deleted.

No DB/storage writes, backfill runs, server restarts or commits were performed.
`apps/api`, `M7-qa-status.md`, dependencies and workspace configuration are
unchanged. The paused M8-01a spike, its private review state, scripts and server
were left untouched. Resume its metrics only when the owner says labels are done.
