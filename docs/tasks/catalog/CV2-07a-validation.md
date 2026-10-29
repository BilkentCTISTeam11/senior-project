# CV2-07a implementation validation

Date: 2026-10-25. Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`.
Branch: `feature/catalog-v2`; verified starting HEAD: `4f2fa1966ad0337e6232fcf9315189203641f0f4`.
Binding specification: `CV2-07a-mount-api-engine.md`, including C1–C10.

## Implementation

The inherited uncommitted CV2-07a implementation was inspected and retained. This continuation
completed API response/query and design-service tests, the isolated API/SQL e2e suite, the proposed
runner, api-client regeneration and validation. Review fixes 1–9 from
`CV2-07a-review-fixes.md` are applied. The web heightRules shim is removed; callers import directly
from scene-engine. PlacedItemMesh formatting is complete. No commit was made. The unrelated untracked
`CV2-03-assets-handoff.md` and `assets/` were left untouched.

- The live role table and frozen snapshot include S10 SURFACE anchors for televizyon, bitki,
  kutu-sepet and ses-sistemi. The generator emits 93 non-material placement rules, preserves admin
  rules, sets updated_at and reports missing leaves/differing rules through NOTICE. Unit checks
  verify byte equality, generated row count, CHECK compliance and material exclusion. Actual SQL
  insertion counts are **not yet verified**; the prepared e2e probe checks 93 inserts, an idempotent
  repeat with an admin rule preserved, and 92 rows after removing one leaf in temporary tables.
- Seed validates the role table with CategoryRolesSchema via the workspace dependency and creates
  rules with skipDuplicates. Migrations run first, so this is mostly a no-op on migrated databases.
- Engine/API/web share effective anchors and the WALL plus FLOOR-or-SURFACE mountable definition.
  Bundles are excluded. The API loads rules with one shared category selection, returns
  allowedAnchors/mountable in cards, detail, editor batch and batch members, and adds mountable
  (including false) and allowsAnchor filters with bound SQL parameters.
- Engine validation retains ANCHOR_SURFACE for a blocked anchor. Unchanged
  (itemId, productId, anchor) tuples use ANCHOR_NO_LONGER_ALLOWED WARNING after narrowing. Server
  get/check/save use the stored scene; all editor validation calls use one baseline wrapper and
  successful saves refresh that baseline from the returned scene. Only the first occurrence of an
  item ID can receive the compatibility WARNING; a duplicated grandfathered item is BLOCKed, covered
  by a regression unit test. Both issue locales use the exact reviewed wording.
- Mount height rules moved to scene-engine; consumers pass the actual item anchor. Recommendations
  are not wired into placement in 07a. Fallback bottom remains 1.40 m, centre references are converted
  and clamped, and the detector top is 0.10 m below the ceiling. No rendering offset or placement UI
  was added. Until CV2-08, SURFACE still accepts any overlapping host; no new UI writes SURFACE.

## Review fixes and review record

Orchestrator: **Claude** (`renoda:catalog %29`). The independent review outcomes below were supplied
by the orchestrator in `CV2-07a-review-fixes.md`; no new independent re-review is claimed here.

- **Independent Code Reviewer:** approval conditional on removing the catalogue-only guard/fixed
  port from the shared e2e suite. Fixed: `catalog-placement.e2e.ts` uses the ordinary configured CI
  database and `createTestApp()` with an ephemeral HTTP port. The helper's port parameter is reverted.
- **Independent security:** source **APPROVE**, runner **NOT YET** pending R1–R3. The runner is now
  outside the repository at `/private/tmp/cv2-07a-api-e2e.mjs`. R1–R3 are implemented: localhost or
  127.0.0.1 only; Postgres port 5432 and Redis port 6379 only; `pg` verifies `current_database()` is
  keyif_catalog_e2e before any migrate command; inherited environment is allowlisted and forced
  overrides are applied; the executing process and pnpm children receive that sanitized environment;
  `process.umask(0o077)` is set. Updated-runner security approval remains pending.
- Mobile compatibility fixes copy allowedAnchors/mountable from detail to cards and add required
  placement/roomTypes fields to fixtures, without changing UI behavior.
- The SQL/TS truth table now includes both a missing rule and an existing rule with NULL
  allowed_anchors; the latter maps to an empty allowed set in the TS comparison. The migration probe
  temporary table permits NULL. The redundant EXISTS-rule clause is removed from mountable SQL.
- Requested imports are ordered, height-rule consumers import directly from scene-engine, and the
  anchorType query now uses the shared `AnchorType` OpenAPI enum, matching allowsAnchor/response fields.

## Executed checks after review fixes (no database access)

| Command/check                              | Result                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `pnpm --filter './packages/*' build`       | Passed for all five shared packages                                                                         |
| `pnpm typecheck`                           | Passed for all nine workspaces, including mobile, API, worker and web                                       |
| `pnpm lint`                                | Passed repository-wide with max-warnings 0                                                                  |
| `pnpm test`                                | Passed: 1,422 tests, including 473 mobile Jest tests in 40 suites                                           |
| `pnpm --filter @keyif/api openapi:export`  | Passed using Nest preview mode, with no DB lifecycle                                                        |
| `pnpm --filter @keyif/api-client generate` | Passed; anchorType query references shared AnchorType                                                       |
| API-client regeneration parity             | A second preview export/generate produced byte-identical OpenAPI and TypeScript schema (SHA-256 comparison) |
| External runner syntax                     | `node --check /private/tmp/cv2-07a-api-e2e.mjs` passed; runner itself was not executed                      |
| `git diff --check`                         | Passed                                                                                                      |

Unit counts by workspace: api-client 13, scene-schema 16, catalog-manifest 106, scene-engine 260,
worker 80, API 244, web 230, mobile 473; jobs has no test files. The scene-engine count includes the
new duplicate-grandfathered-item regression. API tests include query coercion/rejection, response
placement fields and bundle members, filter/pagination SQL construction, and server get/check/save
baseline handling. DB-backed API e2e is excluded by the normal unit configuration.

Full-run logs: `/private/tmp/cv2-07a-review-typecheck.log`,
`/private/tmp/cv2-07a-review-lint.log`, `/private/tmp/cv2-07a-review-test.log`.
Existing Vite config notices, tenant-denial logs and mobile library notices were non-failing output.
No manual browser or live deployment check is claimed.

## Proposed exact DB runner — NOT EXECUTED

Only after orchestrator review:

```sh
node /private/tmp/cv2-07a-api-e2e.mjs --execute
```

The full runner is outside the repository and must not be committed. It is pinned to this worktree.
This revision was syntax-checked only; neither its dry-run nor its execute path was run. It reads
app/root dotenv files without printing credentials. Only PATH, HOME, TMPDIR, JWT__, the explicit
S3 endpoint/region/credentials, ADMIN_EMAIL/ADMIN_PASSWORD, PLAN__ and ASSET_MAX_* are inherited.
NODE_ENV, logging, connection targets, URLs, storage bucket/path style, noop mail and disabled rate
limiting are forced. PG*, NODE_OPTIONS and other unlisted inherited variables are excluded.

Enforced targets: local Postgres:5432/keyif_catalog_e2e; local Redis:6379 DB 6; API configuration
3101; web origin 5274; local MinIO:9000/keyif-catalog. The e2e HTTP listener uses an ephemeral port,
matching the other API suites and CI. No shared daemon is restarted. The runner's first DB operation
on execution is the read-only `SELECT current_database() AS database` preflight through pg; it stops
unless the result is exactly keyif_catalog_e2e. Only then does it execute, sequentially:

```sh
pnpm --filter @keyif/api prisma:deploy
pnpm --filter @keyif/api seed
pnpm --filter @keyif/api test:e2e test/catalog-placement.e2e.ts
```

Writes requiring review: all pending migrations on keyif_catalog_e2e; full idempotent development
seed (DB plus local MinIO objects); standard e2e global admin setup/cleanup; scoped product/category,
user/room/design fixtures with cleanup. The suite prepares a 360-case SQL/TS truth table including
NULL rule arrays, actual migration insert counts in temporary shadow tables, combined product
filters/pagination/DTOs, wall TV admission, ceiling rejection and narrowed-rule compatibility.
These DB-backed checks are typechecked but **not executed**. No runner, DB command, migration,
seed, storage operation, deploy, push, PR or commit was performed during this review-fix turn.

Before a future live deployment, C5 still requires a read-only review of placement-rule rows and
placement.rule_delete audit entries because a deleted rule would be recreated. Unrelated inherited
asset handoff files remain untouched. Orchestrator Claude owns review closure and DB execution.

## Orchestrator verification (Claude, 2026-10-25)

Full checks after review fixes: packages build, `pnpm typecheck` (all workspaces incl. mobile), `pnpm lint`, `pnpm test` (scene-engine 260, api 244, web 230, mobile 473, others) and api-client parity: pass. Reviewed runner `/private/tmp/cv2-07a-api-e2e.mjs --execute` (not committed; loopback-only, current_database preflight, env allowlist): migrate deploy applied `20261024100000_catalog_placement_rules` to keyif_catalog_e2e (93 rules), seed 114 categories, `test/catalog-placement.e2e.ts` 4/4 passed.
