# S6 plans and credits — session state (2026-12-09)

Branch `feature/s6-plans-credits`, worktree `.claude/worktrees/s6`. Spec: `docs/tasks/plans/S6-00-plans-credits.md`.
Handoff: `~/projects/handoffs/06-planlar-krediler/HANDOFF.md`. Current checkpoint: local pre-push validation.

## Done (local commits)

| Commit    | Slice                                                                                                                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 361b0ff93 | Spec, architect-reviewed, owner decisions Q1–Q3                                                                                                                                                                                    |
| 0f0907805 | S6-4 pure rules (per-credit price E4, refund $12.50 example, spend split, overage, PAYMENTS_ENABLED); reviewed                                                                                                                     |
| 9eece5446 | S6-1 catalogue (`apps/api/src/billing/catalogue.ts`), additive schema, data migration (Premium → Plus in place), Q4 annual TL = monthly × 10; reviewed                                                                             |
| d1e69c5bc | S6-2 ledger CreditsService, propose/chat charging, plan gate (paid plans admin-only, SUPER_ADMIN settings endpoints), public GET /plans whitelist, migration 20261208150000 ledger CHECKs; code + security reviewed, fixes applied |

## S6-3 and S6-5 review

- **S6-3 limits** (rooms per room, placements per room / total, grandfather rule, `designs.placement_count`,
  migration `20261208160000_s6_placement_count`, backfill script `apps/api/src/scripts/placement-count-backfill.ts`):
  implemented, reviewed (approve with fixes), **all review fixes applied**, lint/typecheck clean, targeted e2e 364/364.
  The reviewed work is in the combined S6-3 and S6-5 commit.
- **S6-5 vendor scan credits** (migration `20261208170000_s6_vendor_scan_credits`, `billing/vendor-scan-credits.service.ts`,
  GET /vendor/plan + /vendor/me scanCredits, web VendorPlanPage, mobile VendorOverview): implemented, reviewed (approve
  with fixes). **All seven review fixes are present in WIP commit `7166ca952`**, verified against its diff:
  1. refund into an expired grant → new grant in the current period;
  2. reused op key: REFUNDED → 409 SCAN_OPERATION_REFUNDED, different kind → 409 SCAN_OPERATION_CONFLICT;
  3. admin increase of scanCreditsMonthly tops up only the current month;
  4. grants only for APPROVED vendors;
  5. "bizimle iletişime geç" gets a real contact link if one exists in apps/web;
  6. expiry shown as last usable day ("… tarihine kadar kullanılabilir");
  7. e2e: planStartedAt 2 months back → 600; Business mid-month → +500 this month only.
- S6-3 and S6-5 share edits in `entitlements.service.ts`, `schema.prisma`, `catalogue.ts`, spec doc, api-client.

## Delivery checkpoints

1. Verify the S6-5 fixes above and run lint, typecheck, API unit, vendor/admin e2e (see results below).
2. S6-3 and S6-5 share a combined local commit so the entitlement, Prisma schema and API contract
   changes stay together. The original `--no-verify` WIP was `7166ca952` before rebase.
   A local pre-commit hook validated the full slice with ESLint and `git diff --check`. The checkout
   has Husky wrappers but no repository pre-commit script.
3. **Rebased onto origin/main `d9d484ed6`** (owner, 2026-12-08). `git fetch` over SSH fails; this works:
   `git fetch https://github.com/BilkentCTISTeam11/senior-project.git +refs/heads/main:refs/remotes/origin/main`
   The S5 flag migration keeps `20261208120000_s5_test_listing_flags`. S6-1 now uses
   `20261208121000_s6_plans_credits` (after S5, before 150000) with the original SQL and updated catalogue references.
4. **Migrated `keyif_s6` and `keyif_s6_e2e`** after verifying the original checksums and renaming one
   `_prisma_migrations` entry per database. Both report all 117 migrations applied. The E2E database had
   applied the original `160000` file. Restored the original comments to preserve its checksum. The SQL
   statements are identical, and the spec describes the `item_count` approximation and exact backfill.
   Ran `pnpm --filter @keyif/api placement-count:backfill --expect-database keyif_s6 --apply` between two
   dry runs. The local dev database held zero live designs, so the backfill wrote zero rows.
5. **S6-6 clients implemented and independently reviewed** ([spec](plans/S6-06-clients.md)). Web and
   mobile use the catalogue for prices, limits, modes and credit costs. The editor and Assistant display
   shared credits, and the admin detail screens expose the existing step-up-protected assignment routes.
   Desktop and mobile Playwright cover the fourth-room limit in creation and sharing.
6. **Billing release rules implemented** ([spec](plans/S6-06-billing.md)). Vendor TRY prices were
   applied in both S6 databases. Annual cancellation quotes include full future UTC months and unused
   current PLAN credits. Chat ceilings use the approved amounts. Automatic picks a model that fits its
   budget and retains its plan-authorized tools.
7. Rebased onto `origin/main` `35f2efab7` (includes S4 panel demo vendor). The panel demo vendor keeps its
   fixed plan, its vendor plan page stays hidden, and it does not see scan-credit balances. Confirmed all
   118 migrations are applied to both S6 databases and the S6 migration SQL checksums match.
8. S6-7 contract migration (drop old columns) follows a verified deploy and separate owner approval.

## Open decisions / notes for the owner

Owner decisions confirmed on 2026-12-08 and 2026-12-09:

- Room design and product suggestion start with **Otomatik** only. Enable other modes after measuring them.
- Per-turn provider ceilings in USD: Fast 0.01, Automatic 0.03, Balanced 0.13 and Strong 0.26.
- Vendor catalogue prices in TL are Satıcı Pro 2,499 and Satıcı Business 7,599. Keep prices off all public surfaces.
- Annual mid-term cancellation refunds the price of the remaining full months plus the current month's unused
  plan credits at the annual plan's per-credit price.

- Room design & product suggestion offer only **Otomatik** until the propose pipeline routes by mode (fast would give
  the same result at half price). Costs unchanged.
- Spend order promo → add-on is the spec's choice.
- Image-to-3D scan cost provisional 10.
- Chat retries are not idempotent per message (follow-up: client `messageKey`).
- Branch deploys only as a whole; rollback must not run the old bootstrap (spec §5).

## Last test results

- Baseline (clean main): API unit fails only `ai.client.stream.spec.ts` (3) and `solver-differential.spec.ts` (3);
  web `buildingPerf` timing tests flaky; worker-dependent e2e `room-capture-validation` (6), `room-edit-guard` (1)
  fail without the queue worker; cv3-only suites (`kitchen-runs`, `config-line*`) refuse keyif_s6_e2e.
- After S6-2 (committed): lint/typecheck 0; API unit 4970 pass / 6 baseline fail; API e2e 503/510 (7 worker-dependent).
- S6-3 (wip): lint/typecheck 0; API unit only baseline failures; targeted e2e 16 files 364/364.
- S6-5 stage 1 (WIP `7166ca952`): lint and typecheck passed using installed pnpm 12.8.1.
  Vendor-filtered web unit 71/71 and mobile unit 65/65. Vendor/admin API e2e on `keyif_s6_e2e` passed
  212/213, including all S6-5 cases. The worker-dependent GLB delivery test in `admin-moderation.e2e.ts`
  timed out both at 30 seconds and on a 90-second rerun (9/10 in that file on rerun).
- Full API unit with local HTTP permitted: 5,007 passed and 10 failed. The six recorded baseline failures
  reproduced. The other four were in `layout-capture-observer.spec.ts`, whose fixture directory was under
  `/tmp`, which contains a `.git` entry in this environment. A targeted rerun with `TMPDIR=/var/tmp`
  passed 34/34 across the layout capture, vendor scan credits, and vendor plan controller suites.
- Pre-rebase checks: the latest three main CI runs (48094084083, 48076281963, 48073053265) were cancelled
  and their job logs were unavailable. Run 43585687833 passed the earlier six-case SSE suite, before the solver
  differential suite was added. All six current failures reproduced on this host using the `origin/main`
  sources (`b47b96c47`). Closing the test server's HTTP connection after each response made the SSE suite
  pass 6/6 in the scratch checkout. The solver's worker failed to load its TypeScript entry point on this host.
- The six failures on the clean main checkout were:
  - `ai.client.stream.spec.ts`: “a socket dropped mid-stream is AI_UNAVAILABLE, booked at the worst case, with no unhandled rejection”;
    “a caller abort mid-stream reaches the SDK: the HTTP connection closes and the call is AI_ABORTED, booked at the worst case”;
    “a stream that stalls after its headers is cut off by the deadline (the SDK timeout ends at the headers)”.
  - `solver-differential.spec.ts`: “returns strictly equal results for every solve of every benchmark scene (inline recorded, then replayed on the pool)”;
    “keeps the contract fixture byte for byte: the whole pipeline over the pool equals the inline run”;
    “whole pipeline runs of every benchmark scene give the same proposal inline and over the pool”.
  - The older successful main run covers the three SSE cases. The solver tests did not exist at that revision, and
    the newer cancelled runs do not establish a CI result for them. The local fix covers Undici socket reuse
    between test cases and TypeScript worker initialization on this host.
- For S6 tests, use the owner-only temporary directory `TMPDIR=/var/tmp/s6`. The complete layout-capture
  suite passed 9/9 with that setting.
- The isolated GLB delivery test passed 1/1 with an S6 worker using a disposable local Valkey DB 12, the
  `keyif_s6_e2e` database and buckets, and `BLENDER_MODE=off` (the CI setting). The worker reached
  `ADMIN_REVIEW`. The disposable worker and Valkey were shut down after the test.
- After rebase: shared builds, Prisma generation, lint and typecheck passed. API unit initially passed
  5,036/5,044, with the six upstream failures and two S1 saved-camera copy fixtures missing the S6 room
  and placement quota mocks. Updated the fixtures and passed 41/41 on the targeted rerun (sharing,
  catalogue, migration order and layout capture). Web unit passed 7,620 with 3 skipped. Mobile unit passed
  3,523 with 1 todo.
- Post-migration: both S6 databases contain the four monthly/free user plan codes, the two monthly
  vendor scan plans, and the five checked S5/S6 columns. API E2E passed 262/262 across 28 selected files
  (S5 flags, plan/credit limits, sharing, vendor/admin, room capture and edit guards). The GLB delivery
  job reached `ADMIN_REVIEW` with the disposable Valkey DB 12 and worker, both shut down after the run.
- S6-6: targeted web unit 210/210, mobile plan model 7/7, and API E2E 26/26. The quota Playwright
  scenarios passed 4/4 with one worker on desktop and mobile in the isolated S6 E2E stack.
  Regenerated OpenAPI and TypeScript schema matched the committed artifacts byte for byte.

## Pre-push verification on main 35f2efab7

- Full lint and typecheck passed. OpenAPI and the generated schema matched the committed artifacts.
- API unit passed 5,166/5,166, including the six host regression cases. Web unit passed 7,635 with
  three skipped. Mobile unit passed 3,522 across all 190 suites with one todo. Jest reported one
  worker that needed forced teardown after the mobile tests completed. The two changed mobile
  suites passed a separate run with open-handle detection and no handle reported.
- Shared packages reported 9,969 passed and four skipped. The quota Playwright scenarios passed
  4/4 on desktop and mobile with one worker. Worker unit passed 1,787 with 35 skipped, and
  landing unit passed 54/54.
- API E2E passed 1,247 with 15 skipped in 113 files using `keyif_s6_e2e`, the S6 E2E buckets, and
  the S6 worker on a disposable Valkey DB 12 with `BLENDER_MODE=off`. GLB processing reached
  `ADMIN_REVIEW`. The three CV3-specific suites require their dedicated database or CI's
  ephemeral database and are left for mirror CI. The follow-up run of the category migration and
  admin vendor suites passed 15 with one skipped. It includes the admin assignment flag check;
  the category suite skipped its TRUNCATE case under its own database guard.

## Environment

`.env` copied from main checkout (API 3206, web 5306, DB keyif_s6, Redis /12, bucket keyif-s6). E2E runner:
`/tmp/claude-1000/-home-ulas-projects-senior-project/126a5469-c582-4bd6-92b3-b9ca28c90534/scratchpad/s6-e2e.sh`
(keyif_s6_e2e, Redis 12, keyif-s6-e2e buckets, port 3256; use RATE_LIMIT_ENABLED=false). The scratchpad may be gone;
recreate from those values. Never touch keyif-prod-_, keyif-staging-_, oc-test-_, company-os-_ containers.
