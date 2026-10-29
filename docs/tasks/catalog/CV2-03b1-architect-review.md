# CV2-03b1 final architect closure

Date: 2026-10-23. Reviewer: successor Codex Software Architect.
Reviewed exact specification: `docs/tasks/catalog/CV2-03b1-worker-identity.md`, its parent 03b
staging record, current worker db/pipeline/backfills/test configuration and 03a admission migration.

**Verdict: APPROVED for the extracted worker-only implementation. No specification must-fix remains.**
This extraction matches the previously approved 03b direction and is appropriately small: authoritative
job target/kind validation, transactional promotion defense, two manual selection boundaries and
focused behavioral/actual-PG verification. It introduces no surface persistence, nullable/API/scene
contract, material asset, paid operation or new architecture.

## Accepted exact behavior

- Read identity from assetId → the asset's stored productId → authoritative Product.kind; compare
  supplied productId and require OBJECT. Checking a separately supplied product row is insufficient.
- Run handleJob's guard before dispatch and outside branches whose catch would write FAILED.
  Missing/wrong-kind/mismatched target or failed lookup rejects without asset/storage/geometry side
  effects. Existing inactive/deleted OBJECT handling and valid pipeline result semantics remain.
- Promotion locks the checked product first, then locks/re-reads target asset and validates the tuple
  before either flag update. Product-first ordering serializes competing worker promotions for one
  product and avoids opposite-target asset lock cycles between these worker operations. Requiring
  one affected target row and transactional rollback correctly closes direct helper mismatch paths.
- Object-only backfill selection joins are appropriate; no backfill execution or processing-algorithm
  rewrite is in scope. Keep plain pg, no API Prisma dependency.
- Real PostgreSQL verification uses committed uniquely identified nonpublic OBJECT fixtures because
  helper transactions use independent pool connections. Exact-id finally cleanup, partial-setup
  cleanup, checking fixture removal and unrelated existing-data preservation are correct. An outer
  transaction on another connection must not be claimed to undo committed helper writes.
- The explicit DB-check file/config remains outside default DB-free unit discovery. Target rewriting,
  localhost/e2e/public-schema assertions before writes, URL-option clearing, a reviewed-run gate and
  pool cleanup are appropriate. Inspect the concrete implementation script before execution; this
  architectural approval does not replace that operation review.
- Actual mismatch/missing/positive/concurrent OBJECT probes plus controlled wrong-kind unit cases
  provide meaningful evidence while admission stays closed. No constraint disabling or fake real
  SURFACE fixture is allowed. Successful OBJECT regressions remain necessary.

## Explicit verification limits to retain

1. Worker-worker promotion serialization is the claim in this part. Legacy admin promotion uses a
   different mutation/lock path (`admin-assets.controller.ts:115–123,195–199`) and does not acquire the
   worker's product lock. Cross-worker/admin promotion ordering and any global current-asset invariant
   are deliberately **not** certified here; align and review them in 03b3 before wider lifecycle claims.
   Do not describe a two-worker concurrency test as proving all writers serialize.
2. Tuple/kind validation does not prove arbitrary queued rawObjectKey/photoUrl/declaration fields
   trusted; those existing pipeline contracts are unchanged. No unrelated fetch/security/algorithm
   scope expansion is implied.
3. Controlled wrong-kind rows exercise defensive branches only. The closed DB admission gate makes
   actual persisted SURFACE probes impossible; that real matrix belongs to later reviewed admission.
4. Record exact executed tests and outcomes, including cleanup and retained checks. Do not claim
   the actual DB test, native/UI behavior, live deployment or a backfill ran merely from source review.

No owner choice, model change or additional scope decision is needed for this implementation.
Independent code and worker/security reviewers must inspect the concrete code and DB test evidence
before local commit. The no-push/PR/deploy and catalogue isolation rules remain unchanged.

This review performed no source/spec/WIP edits, test run, DB/storage query or write, server/process
operation, external communication or paid call. Only this report file was written.
