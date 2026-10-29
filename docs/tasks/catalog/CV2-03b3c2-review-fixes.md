# CV2-03b3c2 — review fixes (2026-10-24)

Independent Code Reviewer: APPROVE (144 focused tests, tsc pass). Independent API/security: source
APPROVE, runner NOT YET until item S1. Fix before the DB check runs (tests/runner only, no product code
change):

S1 (must). `promotion-locks.db-check.ts:197-206`: assert `current_database()`/`current_schema()` =
   keyif_catalog_e2e/public on all three API Prisma pools inside the existing settings transaction,
   before any write.
S2. Runner and test: require `url.port === '5432'`, clear `url.hash` (runner) and reject a non-empty
   hash (test).
S3. Runner: pass the child only an allowlist (PATH, HOME, pnpm/node vars, CV2_PROMOTION_DB_REVIEWED)
   plus the forced values; do not spread the dotenv-loaded process.env.
S4. Add `tenant_access_logs` to the preserved fingerprint tables.
C1. Scenario 5: mark `storageEvents.length` before the overlap; assert that scenario's events are
   exactly `[put k, delete k]` with the same key and no queue event.
C2. Scenario 3: target `a` starts `isCurrent = false` with a current sibling on the same product;
   assert the sibling stays current after both negatives.
C3. Write the evidence file only when the check actually connected.

Noted, not changed: `lockObjectProduct` ignores `deleted_at` (pre-existing; follow-up in CV2-05);
makeCurrent response `updatedAt` read before setCurrent (unchanged behaviour). Scenarios 1 and 5b are
also serialised by row locks; scenarios 2 and 5 are the ones that prove the new order.
