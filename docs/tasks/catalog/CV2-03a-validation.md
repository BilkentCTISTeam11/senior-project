# CV2-03a validation — closed product-kind foundation

Date: 2026-10-23. Starting HEAD: `fbc41e7`, branch `feature/catalog-v2`.
Scope follows [the approved specification](CV2-03a-kind-foundation.md), the architect's
[final closure](CV2-03a-architect-review.md), and the authorised
[execution gate](CV2-03a-review-fixes.md). All execution results below are fresh, not inherited.
The implementation pane spawned no new agents or made any commit. Independent reviews and separate
local environment maintenance are recorded below. No push, PR or live deployment occurred.

## Implemented scope

- `apps/api/prisma/schema.prisma`: `ProductKind { OBJECT SURFACE }`, nonnullable Product.kind
  default OBJECT. Dimensions, existing relations, DTOs and application source behavior unchanged.
- `apps/api/prisma/migrations/20261023080000_product_kind_foundation/migration.sql`: additive enum,
  column/default, `products_kind_admission` CHECK admitting only OBJECT, and
  `products_kind_immutable_trg` / `products_kind_immutable()` rejecting true kind changes with
  SQLSTATE 23514 and constraint name `products_kind_immutable`. No UPDATE/backfill or timestamp mutation.
- `apps/api/test/product-kind.migration-check.ts` and `apps/api/vitest.product-kind.config.ts`:
  explicit opt-in real PostgreSQL verification, excluded from ordinary DB-free unit/API e2e discovery.
  No ordinary e2e global setup, HTTP server, Redis or storage writes.
- Generated ignored Prisma client; this validation record. No API/client/worker/frontend source change.

## Source review, authorisation and isolation

The orchestrator received the independent Code Reviewer and API/security source follow-ups and
approved the exact harness command plus a separately logged repeat only after first-run success.
The implementation pane read the execution gate and reports before final reporting. This was
orchestrator supervision under the owner's standing workflow; peer reviews are evidence rather
than fresh owner permission. Both source follow-ups approved corrected code before runtime evidence.
The reviewed SHA-256 values matched the executed harness/config/migration.

The harness privately loads env, checks local host, forces `/keyif_catalog_e2e`, strips URL options,
and asserts actual `current_database() = keyif_catalog_e2e` / `current_schema() = public` before writes.
Native URL parse failures become generic errors without input/cause; Prisma deploy output is captured
and not emitted. No dev/M7/M8/editor DB, reset, seed, DROP, storage operation or disabled gate was used.

The first branch requires only the new migration pending and no existing target history/type/column/
function collision. Only then does it run `pnpm exec prisma migrate deploy` with the verified e2e URL.
The repeat requires pending=[], exactly one successful/unrolled-back history record with the expected
checksum and applied_steps_count=1, and exact enum/column/CHECK/trigger/function metadata; it skips
migration deploy. All fixture changes use transaction rollback/savepoint recovery. Clone SKU is NULL,
so existing vendor/SKU uniqueness cannot mask the intended checks. Sampled existing products are not
persistently edited. The implementation harness applied the migration only to catalogue e2e. Separate subsequent local
dev compatibility maintenance by the orchestrator is recorded below.

## First deployment — actual preservation evidence

Exact command from worktree root, exit **0**:

```sh
CV2_PRODUCT_KIND_DB_REVIEWED=1 pnpm --filter @keyif/api exec vitest run --config vitest.product-kind.config.ts > /tmp/cv2-03a-migration-check.log 2>&1
```

Result: **1 file / 7 tests passed**, 977 ms. Log: `/tmp/cv2-03a-migration-check.log`.
This run took the genuine first-deploy path. Separate exclusive mode-0600 evidence files:

```text
/tmp/cv2-03a-first-deploy-c5f37a61-3a3c-4ec1-9b61-799a55963fce.before.json
/tmp/cv2-03a-first-deploy-c5f37a61-3a3c-4ec1-9b61-799a55963fce.after.json
```

Before timestamp: `2026-10-23T11:46:26.261Z`; after: `2026-10-23T11:46:26.883Z`.
Both identify `keyif_catalog_e2e/public` and migration `20261023080000_product_kind_foundation`.
Expected/verified migration SHA-256:
`0e932a6ade08a9d4ba3cba3812b02587ab827b84cf7bb69a63ee98ef6b0d60a6`.
Read both evidence files after execution: every fingerprint matches and after.preservationMatches=true.
The harness asserts this equality in beforeAll **before Prisma construction and fixture tests**.

Fingerprints cover all existing products (all columns except newly added kind), categories,
vendor_profiles, product_images, product_variants, assets_3d and bundle_members. This preserves ids,
dimensions, status, content/moderated versions, timestamps and related data without logging row payloads.
The seven actual PostgreSQL checks passed:

1. Current-run product/related snapshot and complete closed-kind metadata; all existing rows OBJECT.
2. Direct SQL insert omitting kind defaults OBJECT and rolls back.
3. Ordinary Prisma create omitting kind, nested variant and full fixture rollback.
4. SURFACE draft INSERT: 23514/products_kind_admission; NULL: 23502; invalid enum: 22P02.
5. A later admission failure rolls back preceding product/variant writes; no fixture rows remain.
6. OBJECT→SURFACE update: 23514/products_kind_immutable, full existing row unchanged.
7. Same-kind direct SQL UPDATE succeeds without changing content/version/timestamps or any other field.

## Safe repeat — separate result, not first-deploy evidence

Only after the first run passed, ran the same authorised command with separate output:

```sh
CV2_PRODUCT_KIND_DB_REVIEWED=1 pnpm --filter @keyif/api exec vitest run --config vitest.product-kind.config.ts > /tmp/cv2-03a-migration-check-repeat.log 2>&1
```

Result: **1 file / 7 tests passed**, exit **0**, 325 ms.
Log: `/tmp/cv2-03a-migration-check-repeat.log`. Already-applied branch verified exact successful
history/checksum/metadata and did **not** invoke deploy. The original evidence pair remained separate;
no replacement first-deploy evidence was created. Repeat snapshots establish repeat fixture cleanup,
not preservation across the original migration. Vitest's passing-run output did not print the harness
console.info messages; the separate JSON artifacts provide the retained first-deploy evidence.
There was no failed migration or blind retry.

## Generation and focused checks

All commands below completed with exit **0**, after PostgreSQL verification:

| Command | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/api prisma:generate` | Prisma Client 7.10.0 generated into ignored `apps/api/src/generated/prisma` | `/tmp/cv2-03a-prisma-generate.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | Passed | `/tmp/cv2-03a-api-lint.log` |
| `pnpm --filter @keyif/api typecheck` | Passed | `/tmp/cv2-03a-api-typecheck.log` |
| `pnpm --filter @keyif/api test` | 7 files / 28 DB-free unit tests passed | `/tmp/cv2-03a-api-unit.log` |
| `pnpm --filter @keyif/api-client check` | API/OpenAPI build (204 files, 0 type issues), client generation and parity passed | `/tmp/cv2-03a-openapi-client-parity.log` |

`git diff --exit-code -- packages/api-client` also passed: generated OpenAPI/client contract unchanged.
`git diff --check` passed. Earlier targeted harness/config lint remains in
`/tmp/cv2-03a-harness-review2-lint.log`. No broad workspace/web/mobile/browser test or new agent.
Vitest printed the existing configLoader native/CommonJS future-compatibility warning; no failure or
warning suppression was needed.

## Runtime limits and remaining review

The generated client vs unmigrated dev-schema mismatch was disclosed to and acknowledged by
the orchestrator; local dev compatibility is the orchestrator's separate task. No dev DB migration/query,
API3100 or %31 process control/restart was performed here. No temporary API/web server was started.
The OpenAPI parity command rebuilds dist and may wake the existing watcher; this effect was disclosed
before execution. No claim is made about dev API availability or automatic watcher behavior.

This is a closed schema prerequisite: all persisted SURFACE rows still fail, with no surface authoring,
textures, dimensions/nullability, pricing, scenes or accepted material assets implemented. Existing
untyped own/admin Prisma row-spreads may add constant kind:OBJECT as permitted by the spec; documented
public DTOs/OpenAPI remain unchanged. Independent final evidence review is closed below; the implementation pane made no commit, push,
PR or dev/live deployment.


## Independent final closure and local environment maintenance

The [Code Reviewer follow-up](CV2-03a-code-followup.md) and
[API/security follow-up](CV2-03a-api-security-followup.md) both contain final APPROVED verdicts on
the actual source and runtime evidence. The code agent wrote its complete final verdict/evidence
report before a usage-limit error interrupted its last hand-back; the orchestrator read the saved
final report directly before commit. Neither reviewer ran database or server operations.

The orchestrator separately inspected the before/after evidence pair, all scoped logs, public-client
diff and final source. The seven-table fingerprints are identical; first/repeat run provenance is
separate. Quiet lint/typecheck logs are supported by the implementation command exit statuses,
not inferred from silence. No broader test outcome is claimed.

To keep generated Prisma compatible with the catalogue-only local setup, the orchestrator inspected
`/private/tmp/cv2-03a-local-dev-compat.cjs` and applied **only the same reviewed additive migration**
to local `keyif_catalog`. Its guards require actual DB/public identity, exactly this pending migration,
no unfinished migration, absent kind column and the hardcoded reviewed SQL checksum before deploy.
The tool's normal approval review allowed this local maintenance command. No reset/reseed occurred.
Before/after fingerprints cover the same seven tables; **45 products and 0 designs** remain unchanged.
Proof: `/private/tmp/cv2-03a-dev-compat-evidence.json` (0600). No private row payloads were logged.
This operation is separate from the earlier e2e-only harness authorisation and reviewer activity.

The API became available under the retained catalogue watcher during the scoped build. A guarded
attempt to request a watcher event stopped before touching the file because port3100 was already
listening; no manual restart/touch/kill was necessary. The orchestrator verified API PID33035 descends
from existing watcher2025, web5273/PID2024 remains, catalogue categories and products GETs return200
(17 roots, 40 public products). E2E3101/5274 have no listener. M8 listeners3000/5173/8081 remain with
their existing PIDs; no M8 HTTP/device-health check or process action is claimed.

All 03a application review findings and required checks are closed for a local commit. All persisted
SURFACE rows remain forbidden; full surface authoring/appearance/area/cost/UI/content is later work.
