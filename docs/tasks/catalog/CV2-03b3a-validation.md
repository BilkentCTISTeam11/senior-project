# CV2-03b3a validation and DB execution handoff

Date: 2026-10-23. Worktree `keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `88253aa`.
Live starting status was clean. Implements only [vendor operations](CV2-03b3a-vendor-operations.md)
with the folded [architect clarifications](CV2-03b3a-architect-review.md). The orchestrator owns
independent source/evidence reviews, the isolated runner, execution authorisation and local commit.
No implementation sub-agent/model switch or commit/push/PR/deploy.

## Production changes

- `apps/api/src/vendor/vendor-stock.controller.ts`: explicit OBJECT parent selection before row
  expansion/metrics/query/pagination; complete direct-product and variant-parent identity preflight
  before any mutation construction/transaction. Unknown/foreign/unsupported target rejects the whole
  request with existing NOT_FOUND. STOCK_TARGET, duplicate behavior, stock/restock availability,
  status eligibility and transaction semantics remain unchanged. No geometry condition was added.
- `apps/api/src/vendor/vendor-imports.service.ts`: ALL-kind product/variant SKU matching with explicit
  parent kind. Product-match precedence remains. A resolved unsupported/missing-kind match returns
  ERROR, E_PRODUCT_KIND_UNSUPPORTED/sku, action=null and no apply operation; never a filtered-away
  CREATE. Real commit rebuild, partial apply, report/counts, import claim/complete/retry and
  IMPORT_NOTHING bookkeeping retain their existing semantics. Import bookkeeping writes are allowed;
  the rejected target itself gets no product/variant write.
- `apps/api/src/vendor/vendor-campaigns.controller.ts`: ownProducts counts owned undeleted OBJECTs
  before relationship writes, without imposing new live-product requirements for draft membership.
  WITH_PRODUCTS selects internal kind only. Publish checks every retained kind after existing
  ownership/state/date checks and before status write, including malformed STORE_PROMO associations.
  Unsupported input/retained members use CAMPAIGN_PRODUCTS_INVALID; ordinary nonlive OBJECT still
  uses CAMPAIGN_PRODUCT_NOT_LIVE. present keeps safe id/name metadata with notPublished, without
  omitting members or altering STORE_PROMO visibility/metadata statistics. owned remains campaign
  tenant/audit-only so valid replacement, STORE_PROMO clear, cancel and delete remain possible.
- `apps/web/src/i18n/locales/tr.json`, `en.json`: only the existing vendorImport.issues namespace gets
  E_PRODUCT_KIND_UNSUPPORTED, stating surface products are unsupported by this CSV flow. No promise
  of an existing surface editor/importer, mobile locale or other UI change.

Global SKU/slug uniqueness, category reference/deletion rules, commercial quotas and metadata
analytics remain all-kind. 03a admission remains CLOSED. No schema/DTO/worker/admin/asset/model/
scene/material/A-manifest scope or new dependency was implemented. Parent-owned03b3b documents
were retained without edits.

## Focused behavior tests and narrow security follow-up

Three new DB-free specs call actual handlers/services with controlled repository fixtures:

- `src/vendor/stock-object-boundaries.spec.ts`: 7 cases; pre-expansion defensive identity filtering,
  preserved metrics/search/pagination, mixed direct and variant-parent whole-request rejection with
  zero mutation construction/transaction, existing target errors and ordinary stock/restock/null/
  explicit availability/duplicate behavior.
- `src/vendor/import-object-boundaries.spec.ts`: 10 cases; actual validate→commit→rebuilt plan, both
  product/variant unsupported or missing-kind matches, mixed valid target/create application and
  exact report/count/state bookkeeping, authoritative rebuild versus stale CREATE, product-over-
  variant precedence, duplicate SKU policy, all-kind slug collision, IMPORT_NOTHING restoration and
  retry. It does not inject prebuilt operations or forbid legitimate import-record bookkeeping.
- `src/vendor/campaign-object-boundaries.spec.ts`: 21 cases; complete unsupported/foreign input
  rejection, retained ACTIVE unsupported/member-missing kind rejection for collection/pick/STORE_PROMO,
  preserved state/date/nonlive errors and valid publishing, safe metadata/visibility/statistics,
  valid replacement/STORE_PROMO clearing, cancel/delete and real TenantService cross-tenant audit.

The orchestrator relayed two security follow-up requests during implementation:

1. The import fake adapters now honor supplied product kind/variant-parent kind filters. Unsupported
   SKU test rows otherwise contain fully valid CREATE data, so accidentally adding an OBJECT-only
   lookup would expose the misclassification and fail these behavioral tests. This protects actual
   all-kind matching rather than relying only on query-shape assertions. Other fixture mocks are
   explicitly defensive post-lookup guards, not claimed SQL execution evidence.
2. The only extra test-infra edit is `apps/api/test/vendor-account.e2e.ts` afterAll: return if no app,
   delete its category only if categoryId exists, and close the app in finally. This prevents an
   undefined category id from dropping the delete predicate during failed setup. Existing bounded
   vendor/product/email cleanup is unchanged; no generic cleanup rewrite was added.

Controlled SURFACE/missing-kind repository records are unit fixtures only. They do not establish
actual persisted Surface association behavior, a kind transition despite immutability, or admission
readiness. Independent source/runtime acceptance is not inferred from this implementation report.

## Executed checks — no database/integration run

All final commands below returned exit0:

| Command | Actual result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/api test src/vendor/stock-object-boundaries.spec.ts src/vendor/import-object-boundaries.spec.ts src/vendor/campaign-object-boundaries.spec.ts` | 3 files /38 tests passed after the adapter/teardown follow-up | `/tmp/cv2-03b3a-focused-unit.log` |
| `pnpm --filter @keyif/api test` | 14 files /122 tests passed (84 existing +38 new) | `/tmp/cv2-03b3a-unit-final.log` |
| `pnpm exec eslint apps/api --max-warnings 0` | Passed, including the narrow teardown/source/test edits | `/tmp/cv2-03b3a-lint.log` |
| `pnpm --filter @keyif/api typecheck` | Passed | `/tmp/cv2-03b3a-typecheck.log` |
| JSON.parse of both web locales plus required issue-key presence | TR/EN passed | `/tmp/cv2-03b3a-locales.log` |
| `pnpm --filter @keyif/api-client check` | API preview build205files/0type issues, OpenAPI generation and client parity passed | `/tmp/cv2-03b3a-openapi-client-parity.log` |

`git diff --check` and `git diff --exit-code -- packages/api-client` passed. Existing
`test/helpers/app.ts` still assigns LOG_LEVEL=error; it and application env.schema are unchanged.
No broad browser/mobile/web/workspace test was run for the locale addition. Vitest emitted its
existing CommonJS/native-config future compatibility warning, without failure or suppression.
OpenAPI generation used the inspected existing preview path (no lifecycle DB/storage initialisation);
its dist rebuild was disclosed before execution, with no manual service restart/control.

## Proposed exact DB command — STOP, NOT EXECUTED

Read the parent-owned `/private/tmp/cv2-03b3a-api-e2e.cjs`, existing vitest.e2e.config/global-setup,
helpers (including LOG_LEVEL=error), full vendor-stock-import E2E, and vendor-account setup/teardown
and its nested campaigns(V17) coverage. No new runner/config/framework was authored here.

Proposed outer command, only after the orchestrator's explicit reviewed execution gate:

```sh
CV2_API_E2E_REVIEWED=1 node /private/tmp/cv2-03b3a-api-e2e.cjs > /tmp/cv2-03b3a-api-e2e.log 2>&1
```

The existing parent runner invokes:

```sh
pnpm --filter @keyif/api test:e2e test/vendor-stock-import.e2e.ts test/vendor-account.e2e.ts --testNamePattern 'stock management and CSV import|campaigns \(V17\)'
```

This selects the full10-case stock/import suite and4 nested campaign cases, not the unrelated
plan/team/appeal account tests. Those counts are source selection expectations, **not runtime passes**.
Suite beforeAll/afterAll still run; selection does not suppress fixture bootstrap.

### Environment/prerequisites inspected

The parent runner privately loads env, requires CV2_API_E2E_REVIEWED=1, sanitizes URL parse failures,
requires local PostgreSQL and local HTTP storage host, forces keyif_catalog_e2e/public, Redis6,
keyif-catalog, API_PORT3101/web5274, noop mail/error logging and disabled local rate limit. Actual DB/
schema, exact validated closed admission CHECK and no non-OBJECT rows are checked before tests.
Dedicated e2e-admin must be absent before global setup. No migration/reset/seed or gate change.
The existing test app listens on an ephemeral localhost port, not dev3100 or a service daemon.

Existing `StorageService.onModuleInit` may create the test bucket and applies bucket CORS on actual
app boot. Parent runner preserves all configured catalogue dev origins and unions localhost5273/
5274 instead of overwriting with test-only origins. This is a future storage bootstrap side effect,
not something executed here. No fixture asset/model conversion/storage job or backfill is needed.

### Future write/cleanup plan and limits

- Existing global setup creates the dedicated e2e-admin/admin-member; cleanup removes only that
  admin's audit using the existing maintenance switch, then its account. Parent verifies dedicated
  admin removal and the closed gate after the child exits and records exclusive0600 evidence.
- Stock/import suite creates unique categories/two vendors, ordinary OBJECT products/variants,
  stock changes and staged CSV imports with apply/claim/report/completed state. SKU/racing-import
  cases keep their existing behavior. Teardown deletes only suite vendor products/users and known
  category ids. It does not upload model/material assets.
- Campaign suite setup creates its category/two vendors; selected cases create ordinary OBJECT
  products/campaign joins, schedule/pending-review/admin decision/cancel/delete records and tenant
  audits. The narrow afterAll safety fix guards undefined category deletion and closes app in finally;
  existing vendor/email/id-scoped cleanup remains.
- Some account/campaign/audit/import metadata may follow existing cascade or retained-audit semantics.
  Neither source inspection nor the parent runner's dedicated-admin/closed-gate artifact proves a
  seven-table rollback or zero residual rows/files. Do not claim full cleanup without actual evidence.
  Exact child failure/cleanup state must be inspected before any retry; no broad cleanup/reset/reseed.

## Handoff boundary

DB/integration runner has **not** been run by this implementation. No real PostgreSQL outcome,
fixture cleanup success, existing dev health or final peer runtime approval is claimed. Current
source/static/unit/parity is ready for independent review and the orchestrator's exact execution gate.

No migration/reset/seed, constraint disabling, storage/service/dev3100/web5273/%31/M8 operation,
backfill, ai-server/paid call, new agent/model or commit/push/PR/deploy. Remaining03b3b admin and later
asset/model/all-writer promotion work is outside this slice; parent-owned WIP/reports remain intact.

## Parent execution and independent final closure — 2026-10-24

The implementation handoff above predates parent execution. See the separate
[actual run evidence](CV2-03b3a-run-evidence.md): security-reviewed runner executed on2026-10-23
21:20:04 with2files/14passed/11intentionallyskipped, exit0; exact0600 artifact confirms isolated
target, dedicated admin removal and closed admission. No full-table rollback claim is added.

API/security final runtime APPROVED appendix was saved before the quota hand-back error. The Code
Reviewer final runtime turn did not finish then; after resumption it inspected actual log/artifact,
unchanged11source/test/locale/runner hashes, prior38focused/122unit/static/parity evidence and
parent run record, then delivered finalAPPROVED/no blocker. Both complete reports preserve source
and actual runtime roles separately. No extra tests or DB execution occurred in this closure.

Local commit is now authorised by the existing workflow. Parent-owned03b3b planning and the new
main-orchestrator assets handoff/files are retained separately; no R2/live DB action or push/PR/deploy.
