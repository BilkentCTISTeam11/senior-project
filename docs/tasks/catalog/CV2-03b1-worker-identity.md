# CV2-03b1 — Worker object and asset-target identity

ClickUp `z8tj1hpghm`, first small part of CV2-03b. Base `210e884`.
Status: implementation and independent code/API-security evidence approved (2026-10-23); see CV2-03b1-validation.md and the two final review reports. Product surface admission stays closed throughout.

## 1. Problem and ownership

`apps/worker/src/pipeline.ts:55–61` dispatches job data directly. Its branches update an asset before
storage reads (`:73–74,154`), while db.ts promoteAsset toggles product flags using separately supplied
assetId/productId without checking their relationship. This is a real OBJECT-only mismatch case today,
as well as a prerequisite before later Surface drafts. No surface row or nullable field is needed to
prove a wrong tuple unsafe. The worker keeps plain pg and existing model processing algorithms.

Implementation owns db.ts, pipeline.ts, the two manual backfill selection boundaries, focused worker
unit/integration verification and validation documentation. No API/Prisma/schema/migration/public
contract/frontend/asset manifest change. Other 03b API guards are a separately reviewed part.

## 2. Exact runtime boundary

- In db.ts, add a small parameterized authoritative lookup requiring assetId → stored productId,
  supplied productId equality and products.kind=OBJECT. Missing asset/product, mismatch or wrong kind
  throws a stable error without raw storage keys/credentials. No update or storage/queue action.
- handleJob calls this boundary before its switch and before the branch try/catch that would mark a
  failed asset. A mismatched job must not mark an unrelated existing asset FAILED. BullMQ may record
  a failed job; asset/product metadata and storage remain untouched by this rejected dispatch.
- Do not trust job.productId alone or a kind string in the queued payload. Do not add new status,
  positivity, finite-number, vendor-publication or placement eligibility business rules. Inactive /
  deleted historical OBJECT assets retain current processing semantics.
- promoteAsset must begin its transaction, lock the checked product row first to serialize same-product
  promotions, then lock/re-read the target asset and revalidate tuple+kind **before** either flag
  UPDATE. Do not lock different target assets first and then wait on their common product, which can
  deadlock competing promotions. Then update only the verified
  parent/asset. Require the final target update affects exactly one row. Mismatch/missing/wrong-kind
  errors rollback without changing either product's flags. Preserve existing eligibility/status rules.
- Lower-level updateAsset and transformation/GLB functions keep their existing contracts; no generic
  repository/service framework, new ORM/dependency or pipeline rewrite. Update db.ts's comment to
  accurately describe the new product identity read and existing asset writes.
- mobile-backfill.ts and height-map-backfill.ts must join/select OBJECT parents before their existing
  storage/write loops. They continue to process the same qualifying OBJECT assets; no backfill is run
  during implementation or this task. No new file deletion/reprocessing of existing accepted assets.

## 3. Behavior-level unit tests

- handleJob missing/mismatched/unsupported target: zero updateAsset/getObject/putObject/promote calls
  and no geometry work; guard failure happens before either processing branch/catch. Test both job
  kinds and a valid target reaching an ordinary existing branch path.
- Object processing/mobile derivative tests retain their expectations. Do not weaken existing GLB
  validation, size/triangle budgets or failure semantics to pass new tests.
- db helper tests exercise valid/missing/mismatched/wrong-kind results, and promotion rollback/no-flag
  mutation. Assertions about behavior/side effects are useful; SQL-string snapshots alone are not.
- Synthetic wrong-kind repository rows may exercise unreachable defensive branches while 03a's DB
  gate is closed. These are unit fixtures, not proof of real admitted surface data. Never disable
  or relax products_kind_admission to make a database fixture.

## 4. Real PostgreSQL target/promotion check

Use a small explicit worker integration config/file excluded from the default DB-free test discovery
(e.g. test/asset-target.db-check.ts + vitest.asset-target.config.ts). No global config/CI restriction.
Before dynamic import of worker db/config: privately load env, sanitize URL parse failures, require a
local host, force keyif_catalog_e2e and clear URL options; connect and assert actual DB/public schema.
Require an explicit reviewed-run gate. Verify 03a kind column/admission is already present; no automatic
migration/reset/seed. All DB-writing setup/cleanup must be shown to the orchestrator before execution.

- Use uniquely identified temporary OBJECT products and minimal related asset rows, using existing
  vendor/category references. Set required timestamps/ids explicitly. Fixtures remain nonpublic and
  are not accepted material/seed content. No storage file upload/copy/delete or Redis worker process.
- Actual asset A + actual other OBJECT product B is rejected by lookup and promotion, proving the
  authoritative tuple rather than mocking it. Missing asset/id similarly rejects. Existing flags/
  statuses before and after failed calls are equal for both fixture products.
- Valid OBJECT tuple succeeds; positive promotion switches only the expected fixture product's asset
  flags atomically and does not touch the other product. Do not alter real seed product current flags.
  Competing worker promotions must serialize without deadlock and leave exactly one fixture asset
  current. Separate legacy admin promotion alignment belongs to the later ancillary API part.
- If helper opens its own transaction/connection, use committed fixture setup and exact-id cleanup
  in finally; rollback an unrelated connection cannot clean those writes. Cleanup deletes only known
  fixture asset/product ids (with exact relational order); partial setup failure still cleans safely.
  Verify all fixture ids gone and captured existing-data fingerprints unchanged. No broad DELETE/DROP.
- Close every temporary pool/client. No HTTP server, bucket writes, daemon restart, live migration or
  backfill. The integration test must be safely repeatable without resetting the database.

The absence of real SURFACE fixtures is an explicit limit: full wrong-kind persisted API/DB tests
remain mandatory in the future admission part. Current actual mismatch/promotion behavior is proven.

## 5. Verification and review

Worker lint/typecheck/build/unit, focused actual target/promotion integration and git diff check.
API/client/browser/mobile/full-workspace tests need not rerun for this worker-only source change
unless another change or failure creates a concrete concern. Relevant worker jobs/type contracts
must remain unchanged. Read all DB/storage-writing test code before approving its execution.

Independent code + worker/security review of implementation and real evidence; fix and verify, then
local commit. No push/PR/deploy, ai-server command, paid API call, accepted asset alteration, M8 worktree
change or shared dev service action. Dedicated %46 implements; orchestrator owns independent reviews.
