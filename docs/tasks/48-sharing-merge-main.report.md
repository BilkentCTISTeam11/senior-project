# 48 — Sharing merge report

Branch: `feature/sharing`; worktree: `~/Desktop/Senior Project-worktrees/sharing`.
Merged `origin/main` at `e1190a9` with `git merge --no-commit --no-ff origin/main`.
No commit or push. Merge resolutions are staged for review. Main checkout was not edited.

## Conflict resolutions

- `apps/api/prisma/schema.prisma`: retained all main models/fields and both sharing models with User/Design relations. Declared the existing `products_search_vector_idx` GIN and `store_locations_geom_idx` GIST indexes using their existing operator classes. These declarations resolve the two pre-existing index differences reported by migration replay; they do not add new database objects. No migration was created or edited.
- `apps/api/src/entitlements/entitlements.service.ts`: kept sharing's transaction client throughout quota/subscription queries and main's role check preventing vendor/admin accounts from receiving end-user subscriptions.
- `apps/web/src/editor/EditorPage.tsx`: kept sharing's reusable EditorShell, read-only guards, async-load cancellation, ShareDialog and toast viewport. Retained main's usePlaceProduct handling and translated error messages. Passed its ReactNode placement notice into EditorShell, which retains the editor UI and sharing read-only controls.
- `apps/web/src/router.tsx`: retained main's CommerceOnly restrictions, editor/admin/vendor and product-preview routes; retained anonymous share and authenticated invite routes.
- Both locale JSON files: recursively unioned keys, retaining main values for shared entries. Valid JSON; identical sets of 3,775 keys including intermediate objects.
- `packages/api-client/openapi.json` and `src/schema.d.ts`: started with main's versions, then ran `pnpm --filter @keyif/api openapi:export` and `pnpm --filter @keyif/api-client generate`; neither generated file was hand-merged.

## Database validation

`pnpm db:deploy` targeted only `keyif_sharing`; 23 migrations found, 16 newly applied, all successful. The sharing migration was already applied in this worktree's database. Its existing historical checksum caveat documented in report 47a was not altered; no reset or checksum rewrite was performed.

Docker Desktop was initially stopped (P1001); started it and reran successfully. Schema-local shadow replay could not resolve PostGIS geography types, so a fresh task-owned `keyif_sharing_task48_shadow` database was used for full migration replay. Both that database and the failed task-only shadow schema were removed afterward. Existing other databases were not modified.

Prisma 7 takes shadowDatabaseUrl through a temporary config rather than a CLI flag:

```text
pnpm --filter @keyif/api exec prisma migrate diff \
  --config prisma.48-shadow.config.ts \
  --from-migrations prisma/migrations \
  --to-schema prisma/schema.prisma --exit-code
No difference detected.
(exit 0)
```

Temporary config used the normal DATABASE_URL and a separate shadowDatabaseUrl for the task-owned database; it was removed after verification. Both existing GIN/GIST indexes were also confirmed present in keyif_sharing. `pnpm db:generate` and `prisma validate` passed.

## Checks

`pnpm lint && pnpm typecheck && pnpm test`: final run passed with exit 0, using the exact requested command and default test parallelism. Lint reported no errors or warnings; all workspace typechecks passed.

```text
Vitest: 53 files passed / 510 tests passed
Mobile Jest: 39 suites passed / 469 tests passed
```

The first completed default test run had six mobile 5-second timeouts (463/469 passed); no mobile code was changed. A diagnostic `pnpm lint && pnpm typecheck && pnpm test --runInBand` passed (39/39 mobile suites, 469/469 tests), then the exact default command above also passed (12.131s mobile test duration).

`pnpm build`: passed for all build targets. Vite reports its existing large chunk warning. Initial stale @keyif/jobs declarations rejected ADMIN_REVIEW; rebuilding workspace packages resolved that without source changes.

API was started from this worktree with API_PORT=3002. `bash tmp/sharing-smoke.sh` passed:

```text
register A/B / room / design / share: 201
anonymous share fetch: 200
revoke: 204; revoked fetch: 404
copy invite create/accept: 201; preview: 200
own acceptance: 409; reuse: 404
owner-only IDOR checks: 404
quota rejection: 403 QUOTA_EXCEEDED
GET /api/v1/products?has3d=true: 200
```

Additional curl smoke added an existing DRAFT product reference only to the task-owned smoke design: create share 201, anonymous fetch 200, draft product ID absent from the entire response, products and public scene items empty. Existing product status was not changed.

`pnpm --filter @keyif/api exec vitest run --config vitest.e2e.config.ts test/sharing.e2e.ts`: 1 file / 13 tests passed (including unpublished product/vendor privacy, quota rollback and concurrent acceptance).

`E2E_BASE_URL=http://localhost:5178 pnpm --filter @keyif/web exec playwright test e2e/share.spec.ts --workers=1`: **6 passed (4.8m)** across mobile and desktop. Covered owner/guest viewing and revocation, copy invite acceptance/reuse/quota, and nonempty PNG export without camera changes. Temporary Vite configuration used port 5178 and proxied to API 3002; removed after testing. No editor/walkthrough specs were run.

## Human verification

1. Start this worktree's API on 3002 and its web app with a proxy to 3002 (the normal Vite proxy targets 3000). Sign in as an end user and open a saved design.
2. Open Menu → Share, create a link, and open it in a fresh private browser. Check read-only viewing, camera modes, tour and cost summary; editing tools must remain hidden.
3. Revoke the link as owner and reload the guest view; it must show an unavailable share.
4. Create a copy invite and open it as a second end user. Preview and accept; check the independent copied room/design. Reuse must fail and quota errors must not create partial copies.
5. Download an image and verify a nonempty PNG without changing the camera view.
6. Open the catalog and enter the editor through product placement; confirm main's placement notice/error behavior and editor tools still work. Admin/vendor accounts should retain main's commerce restrictions.

## Review notes

The task markdown and tmp directory were already untracked when work began; they were preserved. No broad whitespace cleanup was applied to files inherited from main. Full cached whitespace checking flags pre-existing EOF blank lines and a PDF; conflict-resolution files pass their scoped whitespace check. pnpm's automatic package-manager lockfile additions are reverted after the final command.

The API and Vite processes started for this task were stopped. Temporary shadow database/schema and config files were removed. Docker Desktop remains running; shared infrastructure was not stopped. No unresolved merge entries remain. No required checks remain open. Local raw logs are in `/tmp/48-{tests-final,tests-serial,build,smoke,unpublished,sharing-e2e,playwright,drift}.log` and are not staged.
