# 47c — Sharing security fixes

Implemented on `feature/sharing` after `44cee68`, with a minimal functional diff and no reformatting of existing files. No commit made.

## Changes

- Added exported `redactUrl` and configured pino-http's wrapped request serializer to replace share tokens and invite codes with `[REDACTED]`. Secret-bearing requests also omit serialized route params and query objects: Express's `params.splat` otherwise repeats the raw secret even after URL redaction. The URL's query string remains intact. Normal requests and `/designs/:id/copy-invites` keep their original logging. UUID segments under `/copy-invites/:id` are redacted too, as permitted by the brief.
- Public shares now pass the published product ID set into an optional catalog/evaluation filter. Only ACTIVE, non-deleted products from APPROVED vendors enter public pricing. Hidden items remain in `cost.unpriced` as item IDs, but their product details, prices and vendor details are excluded. Hidden placements are also removed from the returned public `scene.items`. No saved design or room is written by this filtering; owner evaluation still uses the default unfiltered catalog behavior.
- SharePage and InvitePage mount `meta[name="referrer"]` with `strict-origin` through a small shared hook. It removes a newly created meta element or restores the previous content when the page unmounts. Existing SharePage tests cover creation, cleanup and restoration of an existing policy.
- Public token lookup, invite preview and invite acceptance validate `^[A-Za-z0-9_-]{43}$` before hashing. Acceptance validates before its hash-based locking query too. Invalid formats return the same 404 `NOT_FOUND` body as unavailable sharing resources.

## Files

New:

- `apps/api/src/common/redact-url.ts`
- `apps/api/src/common/redact-url.spec.ts`
- `apps/web/src/lib/useReferrerPolicy.ts`
- `docs/tasks/47c-sharing-security-fixes.report.md`

Changed:

- `apps/api/src/app.module.ts`
- `apps/api/src/rooms/designs.service.ts`
- `apps/api/src/sharing/sharing.service.ts`
- `apps/api/test/sharing.e2e.ts`
- `apps/web/src/pages/SharePage.tsx`
- `apps/web/src/pages/InvitePage.tsx`
- `apps/web/src/pages/SharePage.test.tsx`

Local helper: `tmp/47c-smoke.sh`, not for commit. The supplied task markdown and pre-existing tmp files were not changed.

## Verify results

1. **Build:** `pnpm --filter @keyif/api build && pnpm --filter @keyif/web build` — exit 0.

   Output: API `TSC Found 0 issues`, `Successfully compiled: 118 files with swc`. Web `2767 modules transformed`, `built in 7.74s`. Web JS bundle 3,568.30 kB (gzip 976.93 kB). Vite emitted its non-fatal large-chunk warning.

2. **Static + unit:** `pnpm lint && pnpm typecheck && pnpm test` — final run exit 0.

   ESLint completed with zero warnings. All workspace typechecks passed. Vitest totals by package/app: 13, 16, 8, 226, 8 and 198 passing tests, **469 total**. API includes all six redaction helper cases; web includes the additional existing-policy restoration test. Mobile Jest: **8 suites, 47 tests passed**. The API helper uses `.spec.ts` to match the existing API test include pattern; the final rerun confirmed discovery. Existing Vite config-loader advisory remains non-fatal. `git diff --check` passed.

3. **API e2e:** started the isolated worker with `LOG_LEVEL=warn WORKER_TMP_DIR=/tmp/47a-worker pnpm --filter @keyif/worker dev`, then ran the exact standalone command:

   `pnpm --filter @keyif/api test:e2e > /tmp/47a-e2e.log 2>&1`

   Exit 0. Output: `Test Files 7 passed (7)`, `Tests 54 passed (54)`, duration **72.46s**. The strengthened publication test places an ACTIVE product alongside a second initially ACTIVE fixture, then changes the second to DRAFT through Prisma. Its dedicated vendor makes vendor disclosure independently detectable. Assertions check the entire public response for the hidden product/vendor IDs and names, check published-only cost lines/vendors, scene and hydration, verify the hidden item's unpriced entry, and confirm the owner still sees both placements and both cost entries. A new malformed-format test covers short, 42-character, 44-character and invalid-alphabet inputs for share lookup, invite preview and acceptance, comparing their bodies to the uniform 404. Fixture changes are restored and the fixture product/vendor cleaned up.

4. **Smoke/logging:** ran this worktree's API on :3002 with info logging for this smoke only:

   `API_PORT=3002 LOG_LEVEL=info pnpm --filter @keyif/api dev > /tmp/47c-api.log 2>&1`

   Then ran `bash tmp/47c-smoke.sh`. Curl output:

   ```text
   Register: HTTP 201
   Room: HTTP 201
   Design: HTTP 201
   Share: HTTP 201
   Anonymous public response with query: HTTP 200
   Invite: HTTP 201
   Invite preview: HTTP 200
   Own invite acceptance: HTTP 409
   grep: raw share token absent; raw invite code absent
   ```

   The script used `grep -Fq -f /tmp/47c-token /tmp/47c-api.log` and the equivalent code-file check to assert both raw secrets were absent, then `grep -F '[REDACTED]' /tmp/47c-api.log` to show the redacted entries. Observed request URL output:

   ```text
   GET  /api/v1/public/shares/[REDACTED]?view=3d       200
   GET  /api/v1/copy-invites/[REDACTED]              200
   POST /api/v1/copy-invites/[REDACTED]/accept       409
   ```

   These info-level completion logs contained no raw route params/query objects for secret-bearing requests. The full smoke log is `/tmp/47c-api.log`; the API e2e log remains at the standing fixed path. The smoke creates disposable test data only in `keyif_sharing`.

5. **Manual test steps for review:**

   1. Save a design containing two published products from distinct approved vendors and create a public link. Change one product to DRAFT (or suspend its vendor). Refresh the public link and inspect its API response: only the published product should render and be priced; the hidden product's ID/name/price/variant/vendor must be absent from public lines, vendors, items and products. Its placement ID should appear in `unpriced`. Verify the owner's design and cost still include both products. Restore the listing/vendor afterward.
   2. With info logging enabled on an isolated API, fetch a share, preview an invite and attempt acceptance. Search the logs for the actual token/code and for `[REDACTED]`. Secrets should be absent and redacted URLs present; test a URL with a query string as well.
   3. Open share and authenticated invite pages and inspect `meta[name="referrer"]`: it should be `strict-origin`. Navigate away and confirm removal or restoration of the previous meta value. Check outgoing requests send only the origin as referrer.
   4. Request malformed tokens/codes and unavailable valid-length tokens/codes. For authenticated invite requests and public share requests, verify the same 404 `NOT_FOUND` response, without a format-specific 400.

Manual browser steps are provided for the reviewer and were not executed here. No Playwright was run, as instructed. Main dev servers on ports 3000/5173 were left untouched. Only the task's isolated worker and :3002 API were started for verification and stopped afterward. Database/queue operations used this worktree's `keyif_sharing` and Valkey database 2; no migrations or checksum edits were performed.

## Out of scope

Left unchanged: the production config's `NODE_ENV` default and rate-limit skip; quota locking in normal room/design creation; source/originClass metadata carried by copies. Mobile and the main worktree were not edited.
