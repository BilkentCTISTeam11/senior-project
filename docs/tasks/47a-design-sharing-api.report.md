# 47a — Design sharing API report

Completed on 2026-10-11 in the `sharing` worktree. No commit was made.

## Result

Implemented all nine sharing endpoints, Prisma models and migration, owner-only management, anonymous read-only views, single-use copy invites, API e2e and mapper/hash unit tests, and regenerated OpenAPI/client types. All required final verification passed. The live API on port 3002 and the asset worker started for verification were stopped afterward.

Shares serve the current saved design. Only SHA-256 hashes are persisted; the 32-byte base64url token/code is returned only at creation. Lists contain explicit metadata allowlists. Unknown, revoked, expired, deleted-design and deleted-room resources return the same sharing `404 NOT_FOUND` body. Ownership failures return 404. Share/invite creation uses a design row lock to enforce the 20-active limits under concurrent requests. Public reads, invite preview and acceptance have the requested 60/30/10 per-minute route overrides; the existing `RATE_LIMIT_ENABLED=false` switch remains effective.

Invite acceptance uses one transaction, locks the invite and recipient account, checks room/design/placement quotas through the existing entitlement service using that transaction, copies the room through a shared persistence method in RoomsService, creates version 1 of the design with the new scene.roomId, and conditionally marks the invite used. Failed claims and quota failures roll back. Tests cover concurrent claims by different users and concurrent different invites into one free account.

## Migration and local database caveat

Migration: `apps/api/prisma/migrations/20261011173407_design_sharing/migration.sql`.

Commands executed successfully:

```text
pnpm --filter @keyif/api prisma:migrate --name design_sharing
Datasource: PostgreSQL database keyif_sharing at localhost:5432
Applying migration 20261011173407_design_sharing
Your database is now in sync with your schema.

pnpm db:generate
Generated Prisma Client (7.10.0) to ./src/generated/prisma
```

**Prisma drift pitfall:** Prisma migrate dev generated unrelated DROP INDEX statements for the manually managed GIN/GIST indexes from `20260910150000_search_and_geo`. These indexes are not represented as ordinary Prisma indexes. The original generated migration had already applied those drops locally. The final migration file removes both drops, starts at `-- CreateTable`, and otherwise preserves the generated migration. Fresh databases applying the final file retain the existing indexes.

Following the user's final instruction, the local database was **not reset**, no reseed was performed, and `_prisma_migrations` and its checksums were not changed. The attempted Prisma reset was blocked by its AI guard before executing; the user subsequently declined resetting. The corrected migration file therefore differs from its already-applied version in this local database only (modified-after-apply history). A future migrate dev history check can flag that difference. Do not interpret the status output below as proof that the applied-file checksum matches the edited file.

The indexes were restored using the original definitions in the uncommitted local helper `tmp/restore-indexes.sql`:

```sql
CREATE INDEX IF NOT EXISTS products_search_vector_idx ON products USING GIN ("searchVector");
CREATE INDEX IF NOT EXISTS store_locations_geom_idx ON store_locations USING GIST (geom);
```

Executed:

```text
pnpm --filter @keyif/api exec prisma db execute --file ../../tmp/restore-indexes.sql
Loaded Prisma config from prisma.config.ts.
Script executed successfully.
```

A read-only pg_indexes query verified both definitions and the target database:

```text
keyif_sharing | products_search_vector_idx | CREATE INDEX products_search_vector_idx ON public.products USING gin ("searchVector")
keyif_sharing | store_locations_geom_idx   | CREATE INDEX store_locations_geom_idx ON public.store_locations USING gist (geom)
```

```text
pnpm --filter @keyif/api exec prisma migrate status
Datasource: PostgreSQL database keyif_sharing at localhost:5432
7 migrations found in prisma/migrations
Database schema is up to date!
```

No sibling worktrees, `keyif`/`keyif_surfaces` databases, or listeners on ports 3000/5173 were touched. The configured WEB_PUBLIC_URL remains http://localhost:5173 for returned URLs; no web server was started there.

## New and changed files

| File                                                                     | Change                                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `apps/api/prisma/schema.prisma`                                          | DesignShare and DesignCopyInvite models, reverse relations, indexes and cascade/SetNull rules.                |
| `apps/api/prisma/migrations/20261011173407_design_sharing/migration.sql` | Sharing tables, unique hash indexes, design indexes, foreign keys; no unrelated index drops.                  |
| `apps/api/src/app.module.ts`                                             | Registers SharingModule.                                                                                      |
| `apps/api/src/entitlements/entitlements.service.ts`                      | Optional transaction client for user entitlements and quota checks, including fallback subscription creation. |
| `apps/api/src/rooms/designs.service.ts`                                  | Exposes the existing evaluate path for authoritative public cost calculation.                                 |
| `apps/api/src/rooms/rooms.service.ts`                                    | Shared room-document persistence and an internal transaction-aware copy method.                               |
| `apps/api/src/sharing/dto/sharing.dto.ts`                                | Validated expiry request DTO and documented response DTOs.                                                    |
| `apps/api/src/sharing/sharing.controller.ts`                             | Nine endpoints, authentication/public decorators, throttles and OpenAPI responses.                            |
| `apps/api/src/sharing/sharing.module.ts`                                 | Sharing service/controller wiring and existing room/catalog dependencies.                                     |
| `apps/api/src/sharing/sharing.service.ts`                                | Link/invite lifecycle, limits, privacy, preview, transactional quota-aware acceptance.                        |
| `apps/api/src/sharing/sharing.views.ts`                                  | Explicit public mappers, SHA-256 hashing and random token helper.                                             |
| `apps/api/src/sharing/sharing.views.spec.ts`                             | Two mapper/privacy and hash/entropy unit tests.                                                               |
| `apps/api/test/sharing.e2e.ts`                                           | Twelve sharing integration tests with owned-fixture cleanup.                                                  |
| `packages/api-client/openapi.json`                                       | Regenerated API schema with sharing paths and DTOs.                                                           |
| `packages/api-client/src/schema.d.ts`                                    | Regenerated client types.                                                                                     |
| `docs/tasks/47a-design-sharing-api.report.md`                            | This full report.                                                                                             |
| `tmp/restore-indexes.sql`                                                | Local, uncommitted helper requested by the user.                                                              |
| `tmp/sharing-smoke.sh`                                                   | Local, uncommitted reproducible curl verification helper.                                                     |

`docs/tasks/47a-design-sharing-api.md` was already untracked at the start and was not edited. Generated Prisma source and build outputs follow existing ignore rules. The read-only index verification helper was moved outside the worktree after use; it is not a deliverable.

## Final OpenAPI paths

| Method   | Path                                 |
| -------- | ------------------------------------ |
| `GET`    | `/api/v1/copy-invites/{code}`        |
| `POST`   | `/api/v1/copy-invites/{code}/accept` |
| `DELETE` | `/api/v1/copy-invites/{id}`          |
| `GET`    | `/api/v1/designs/{id}/copy-invites`  |
| `POST`   | `/api/v1/designs/{id}/copy-invites`  |
| `GET`    | `/api/v1/designs/{id}/shares`        |
| `POST`   | `/api/v1/designs/{id}/shares`        |
| `GET`    | `/api/v1/public/shares/{token}`      |
| `DELETE` | `/api/v1/shares/{id}`                |

Generation commands and output:

```text
pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate
TSC Found 0 issues.
Successfully compiled: 117 files with swc
openapi-typescript openapi.json -o src/schema.d.ts
openapi.json → src/schema.d.ts [145.7ms]
```

## Required verification and output

### 1. Build — PASS (exit 0)

```text
pnpm --filter './packages/*' build && pnpm --filter @keyif/api build
@keyif/jobs: ESM, CJS and DTS build success
@keyif/scene-schema: ESM, CJS and DTS build success
@keyif/api-client: ESM, CJS and DTS build success
@keyif/scene-engine: ESM, CJS and DTS build success
nest build
TSC Found 0 issues.
Successfully compiled: 117 files with swc (272.78ms)
```

### 2. Static + unit — PASS (exit 0)

```text
pnpm lint && pnpm typecheck && pnpm test
eslint . --max-warnings 0
No errors or warnings.

pnpm -r typecheck
@keyif/jobs, @keyif/api-client, @keyif/scene-schema, @keyif/scene-engine,
@keyif/worker, @keyif/api, @keyif/mobile, @keyif/web: Done

pnpm test
@keyif/api-client:   1 file passed, 13 tests passed
@keyif/scene-schema: 2 files passed, 16 tests passed
@keyif/worker:       2 files passed, 8 tests passed
@keyif/scene-engine: 15 files passed, 226 tests passed
@keyif/api:          1 file passed, 2 tests passed
@keyif/web:         19 files passed, 188 tests passed
@keyif/jobs: no test files under this root command
@keyif/mobile:       8 suites passed, 47 tests passed (5.037s)
```

Unit output is retained in `/tmp/47a-unit-verified.log`. An initial root test run had one existing mobile Jest test timeout at 5000ms (`authScreens.test.tsx`, login AppBar back button); subsequent unchanged mobile test runs passed. No mobile code was changed. The API unit runner discovers only .spec.ts files; the mapper/hash test was renamed accordingly before the final successful unit run. A later temporary index-verification .cjs helper caused lint failures; it was moved outside the worktree, and the full required chain above passed afterward.

### 3. API e2e, all suites — PASS (exit 0)

```text
pnpm --filter @keyif/api test:e2e
Test Files  7 passed (7)
Tests       53 passed (53)
Duration    24.59s
```

All suites ran: assets, auth, catalog, messaging, rooms, sharing and tenancy. The sharing suite contains twelve tests, including privacy/current saved state, unpublished products, uniformly invalid shares/invites, IDOR, metadata-only lists, expiry validation, concurrent active limits, preview, quota rollback for all three actions, ownership/opening remapping, and concurrent acceptance.

The successful final run was started with output redirected to `/tmp/47a-e2e-verified.log` before the user's standing-command instruction arrived; its completed output was then copied to `/tmp/47a-e2e.log`. Any later reruns must use exactly:

```sh
pnpm --filter @keyif/api test:e2e > /tmp/47a-e2e.log 2>&1
```

An earlier attempt to suppress logs with LOG_LEVEL=silent failed environment validation (silent is not an allowed API env value); it was rerun with the normal environment. The first normal full run had 50 passed/3 timed-out asset tests because the asset worker was absent. Starting this worktree's worker with its own database/Valkey configuration resolved all three on the final full rerun:

```sh
LOG_LEVEL=warn WORKER_TMP_DIR=/tmp/47a-worker pnpm --filter @keyif/worker dev
```

Both that worker and the live API were stopped with Ctrl-C afterward.

### 4. Live curl smoke on :3002 — PASS

Started this worktree's API:

```sh
API_PORT=3002 LOG_LEVEL=warn pnpm --filter @keyif/api dev
```

It compiled 117 files, reported zero TSC issues, and served port 3002. Then ran:

```sh
bash tmp/sharing-smoke.sh > /tmp/47a-smoke.log 2>&1
```

Exact reproducible curl commands and assertions (runtime access tokens remain in local response files, not this report):

```sh
#!/usr/bin/env bash
set -euo pipefail
base=http://localhost:3002/api/v1
smoke_dir=$(mktemp -d /tmp/47a-smoke.XXXXXX)
stamp=$(date +%s)
email_a="sharing-smoke-a-${stamp}@test.local"
email_b="sharing-smoke-b-${stamp}@test.local"
check() {
  local label=$1 actual=$2 expected=$3
  printf '%s: HTTP %s\n' "$label" "$actual"
  test "$actual" = "$expected"
}
status=$(curl -sS -o "$smoke_dir/a.json" -w '%{http_code}' -X POST "$base/auth/register" -H 'Content-Type: application/json' -d "{\"name\":\"Smoke Owner\",\"email\":\"$email_a\",\"password\":\"password123\",\"privacyConsent\":true}")
check 'Register A' "$status" 201
a=$(jq -r .accessToken "$smoke_dir/a.json")
status=$(curl -sS -o "$smoke_dir/a-profile.json" -w '%{http_code}' "$base/users/me" -H "Authorization: Bearer $a")
check 'Read A profile for privacy assertion' "$status" 200
owner_id=$(jq -r .id "$smoke_dir/a-profile.json")
status=$(curl -sS -o "$smoke_dir/b.json" -w '%{http_code}' -X POST "$base/auth/register" -H 'Content-Type: application/json' -d "{\"name\":\"Smoke Recipient\",\"email\":\"$email_b\",\"password\":\"password123\",\"privacyConsent\":true}")
check 'Register B' "$status" 201
b=$(jq -r .accessToken "$smoke_dir/b.json")
status=$(curl -sS -o "$smoke_dir/room.json" -w '%{http_code}' -X POST "$base/rooms/rect" -H "Authorization: Bearer $a" -H 'Content-Type: application/json' -d '{"name":"Smoke room","width":4,"depth":4,"ceilingHeight":3}')
check 'Create A room' "$status" 201
room_id=$(jq -r .id "$smoke_dir/room.json")
status=$(curl -sS -o "$smoke_dir/design.json" -w '%{http_code}' -X POST "$base/designs" -H "Authorization: Bearer $a" -H 'Content-Type: application/json' -d "{\"roomId\":\"$room_id\",\"name\":\"Smoke design\"}")
check 'Create A design' "$status" 201
design_id=$(jq -r .id "$smoke_dir/design.json")
status=$(curl -sS -o "$smoke_dir/share.json" -w '%{http_code}' -X POST "$base/designs/$design_id/shares" -H "Authorization: Bearer $a" -H 'Content-Type: application/json' -d '{}')
check 'Create share' "$status" 201
share_id=$(jq -r .id "$smoke_dir/share.json")
token=$(jq -r .token "$smoke_dir/share.json")
status=$(curl -sS -o "$smoke_dir/public.json" -w '%{http_code}' "$base/public/shares/$token")
check 'Fetch share without cookie or Authorization' "$status" 200
jq -e '(.design | keys | sort) == ["cost","id","name","scene","updatedAt"] and (.room | keys | sort) == ["area","ceilingHeight","document","id","name"]' "$smoke_dir/public.json" >/dev/null
jq -e --arg email "$email_a" --arg owner "$owner_id" 'tostring | (contains($email) or contains($owner) or contains("Smoke Owner") or contains("userId") or contains("source") or contains("originClass")) | not' "$smoke_dir/public.json" >/dev/null
status=$(curl -sS -o /dev/null -w '%{http_code}' -X DELETE "$base/shares/$share_id" -H "Authorization: Bearer $a")
check 'Revoke share' "$status" 204
status=$(curl -sS -o "$smoke_dir/revoked.json" -w '%{http_code}' "$base/public/shares/$token")
check 'Fetch revoked share without session' "$status" 404
status=$(curl -sS -o "$smoke_dir/invite.json" -w '%{http_code}' -X POST "$base/designs/$design_id/copy-invites" -H "Authorization: Bearer $a")
check 'Create copy invite' "$status" 201
code=$(jq -r .code "$smoke_dir/invite.json")
status=$(curl -sS -o "$smoke_dir/preview.json" -w '%{http_code}' "$base/copy-invites/$code" -H "Authorization: Bearer $b")
check 'Preview as B' "$status" 200
status=$(curl -sS -o "$smoke_dir/own.json" -w '%{http_code}' -X POST "$base/copy-invites/$code/accept" -H "Authorization: Bearer $a")
check 'Accept own invite as A (OWN_DESIGN)' "$status" 409
status=$(curl -sS -o "$smoke_dir/accepted.json" -w '%{http_code}' -X POST "$base/copy-invites/$code/accept" -H "Authorization: Bearer $b")
check 'Accept as B' "$status" 201
copied_design_id=$(jq -r .designId "$smoke_dir/accepted.json")
copied_room_id=$(jq -r .roomId "$smoke_dir/accepted.json")
status=$(curl -sS -o "$smoke_dir/list.json" -w '%{http_code}' "$base/designs" -H "Authorization: Bearer $b")
check 'List B designs' "$status" 200
jq -e --arg id "$copied_design_id" --arg room "$copied_room_id" 'length == 1 and .[0].id == $id and .[0].scene.roomId == $room' "$smoke_dir/list.json" >/dev/null
status=$(curl -sS -o "$smoke_dir/copied.json" -w '%{http_code}' "$base/designs/$copied_design_id" -H "Authorization: Bearer $b")
check 'Open copied design as B' "$status" 200
status=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$base/copy-invites/$code/accept" -H "Authorization: Bearer $b")
check 'Reuse invite' "$status" 404
for route in shares copy-invites; do
  status=$(curl -sS -o /dev/null -w '%{http_code}' "$base/designs/$design_id/$route" -H "Authorization: Bearer $b")
  check "IDOR: B lists A $route" "$status" 404
done
status=$(curl -sS -o "$smoke_dir/quota-invite.json" -w '%{http_code}' -X POST "$base/designs/$design_id/copy-invites" -H "Authorization: Bearer $a")
check 'Create another invite for quota check' "$status" 201
quota_code=$(jq -r .code "$smoke_dir/quota-invite.json")
status=$(curl -sS -o "$smoke_dir/quota.json" -w '%{http_code}' -X POST "$base/copy-invites/$quota_code/accept" -H "Authorization: Bearer $b")
check 'B at free room quota (QUOTA_EXCEEDED)' "$status" 403
jq -e '.code == "QUOTA_EXCEEDED" and .details.action == "room.create"' "$smoke_dir/quota.json" >/dev/null
printf 'Smoke checks passed; response files: %s\n' "$smoke_dir"
printf 'A design=%s; B design=%s; B room=%s\n' "$design_id" "$copied_design_id" "$copied_room_id"

```

Actual status output:

```text
Register A: HTTP 201
Read A profile for privacy assertion: HTTP 200
Register B: HTTP 201
Create A room: HTTP 201
Create A design: HTTP 201
Create share: HTTP 201
Fetch share without cookie or Authorization: HTTP 200
Revoke share: HTTP 204
Fetch revoked share without session: HTTP 404
Create copy invite: HTTP 201
Preview as B: HTTP 200
Accept own invite as A (OWN_DESIGN): HTTP 409
Accept as B: HTTP 201
List B designs: HTTP 200
Open copied design as B: HTTP 200
Reuse invite: HTTP 404
IDOR: B lists A shares: HTTP 404
IDOR: B lists A copy-invites: HTTP 404
Create another invite for quota check: HTTP 201
B at free room quota (QUOTA_EXCEEDED): HTTP 403
Smoke checks passed; response files: /tmp/47a-smoke.YTWtgx
A design=01a12c15-22ba-706b-97e6-c5e339dc587a; B design=01a12c15-2437-779a-927e-12b68d99d674; B room=01a12c15-2433-7461-a6ee-f873d97c27be

```

The script asserts the exact top-level/public mapper keys, absence of owner identity/metadata, B's single copied design with the new scene.roomId, and the quota error action. The initial smoke script stopped after its anonymous 200 because registration returns tokens rather than a nested user; the final script reads `/users/me` for the owner ID and all checks passed. Temporary response files remain under the reported `/tmp/47a-smoke.*` directory; test accounts/designs from smoke remain in the isolated database. Integration sharing fixtures are removed by their suite.

### 5. Manual test steps for the user

These are the requested human-run checklist, not a claim that a browser UI was manually operated. The API cases were exercised in curl and automated tests. Restart the API on port 3002 before using Swagger at `http://localhost:3002/docs`.

1. Register A and B (`POST /api/v1/auth/register`) and keep their access tokens. Authorize Swagger with A. Create a rectangular room and a design. Create a share with `{}` and record its one-time token/URL. Clear Swagger authorization and GET `/api/v1/public/shares/<token>`: expect 200 with only design, room and products, no owner identity, source/originClass or capturedObjects. Save/rename the design as A and fetch the same token again: it reflects the current saved state.
2. As A, list the shares: metadata only, newest first, no tokens or hashes. DELETE `/api/v1/shares/<id>` twice: both 204. Fetch the raw token without auth: 404 NOT_FOUND. Create an expiring share using `{ "expiresInDays": 1 }`; expiry is documented in its response. Values 0, 366, fractional numbers and null are rejected with 400. Creating the 21st active share returns 409 SHARE_LIMIT.
3. As A, create a copy invite. List invites and confirm only metadata. As B, GET its preview: designName, roomName, itemCount, expiresAt. Accept: 201 with new roomId/designId. List/open B's new design; verify scene.roomId equals the new room, version is 1 and opening finishes survive. Accept or preview the used code again: 404. As A, accept a fresh invite for the same design: 409 OWN_DESIGN. Revoke an unused invite as A: 204, then its preview/accept is 404. Creating the 21st unused unexpired invite returns 409 INVITE_LIMIT.
4. Leave B on the free plan with its copied room. Create another invite as A and accept as B: 403 QUOTA_EXCEEDED with details.action room.create. Compare B's rooms/designs before and after: no new records; the invite remains available for another eligible account. The API suite separately verifies design.create and design.place failures without writes.
5. Authorize as B and try GET/POST `/api/v1/designs/<A-design-id>/shares` and `/copy-invites`, DELETE A's share/invite ids, and GET A's original design: each is 404, never 403. Clear authorization: invite preview and accept require login (401), while a valid public share remains readable without login.
6. Optionally send simultaneous accepts of one unused invite from two eligible accounts: exactly one 201 and one 404. Automated tests also send different invites simultaneously into one free account and get one 201/one 403 with only one copied room/design.

## Decisions beyond the brief / practical contract notes

- Public room.document contains geometry only: schemaVersion, floorPolygon, ceilingHeight, openings, raisedAreas, ceilingAreas and optional ceilingFrame/structures. It deliberately excludes nested source, originClass and capturedObjects as well as row metadata. Consumers must not assume that the public geometry object is a complete private RoomDocument requiring scan metadata.
- Copying retains the original room source and originClass and its geometry. Captured furniture objects are cleared to avoid transferring scan-derived object data. No other room/owner fields, messages, inquiry data or thumbnails are copied.
- RoomOpening ids are globally unique. Copies allocate new ids and remap scene.openings finish references to those ids. Stale finish references to absent openings are dropped. The new scene.roomId is always rewritten.
- Sharing calls the existing evaluate path for cost, then editorBatch for product hydration. Existing editorBatch intentionally includes unavailable listings for editor warnings; the sharing path first filters to active, nondeleted products from approved vendors, without changing the editor endpoint. Cost retains the existing evaluate behavior.
- Explicit createdAt values make expiry exactly creation time plus the specified days/seven days. Null expiresInDays is rejected; only omission means no expiry.
- Revoking shares is idempotent. Revoking an already expired or used invite returns 204 without altering its prior expiry/use metadata. Lists include historical expired/used/revoked records and compute active from current time.
- Deleted rooms invalidate shares and invites in addition to deleted designs. All sharing resource 404s use `{ statusCode: 404, code: "NOT_FOUND", message: "Sharing resource not found." }`.
- No web UI, PNG sharing, mobile implementation, analytics, commits, database reset or migration-metadata repair was performed.

`git diff --check` passed. Final required checks are green; the isolated database's edited-after-apply migration history is the remaining explicitly accepted local caveat.

## Review fixes

Removed every formatting-only hunk from `entitlements.service.ts`, `designs.service.ts` and `rooms.service.ts`; their diffs now contain only transaction-aware entitlement checks, public `evaluate`, and shared `persistDocument`/`copyDocument` functionality. No whole-file Prettier run was performed. `sharing.views.ts` now uses `polygonArea` from `@keyif/scene-engine`, preserving the existing two-decimal area rounding.

Verification after these fixes:

- `pnpm lint && pnpm typecheck && pnpm test`: exit 0. Lint and all workspace typechecks passed; Vitest passed 453 tests (including both mapper/hash tests), and mobile Jest passed all 47 tests across 8 suites. Unit output: `/tmp/47a-review-unit.log`.
- `pnpm --filter @keyif/api test:e2e > /tmp/47a-e2e.log 2>&1`: exit 0; all 7 suites and 53 tests passed (81.45s), including all 12 sharing tests. The isolated worktree asset worker was started for this run and stopped afterward.
- `git diff --check`: passed.

No commit was made. The previously documented local migration-history caveat remains unchanged.
