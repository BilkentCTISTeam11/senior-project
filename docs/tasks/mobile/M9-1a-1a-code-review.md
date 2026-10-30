# M9-1a Part 1a — independent code + API review

Scope: uncommitted diff on `feature/m9-1a-detector` (flags, `/me.features`, `PUT /v1/admin/users/:id/features`,
scene-schema retype gate) plus `migrations/20261030120000_user_features/` and `test/captured-detector.e2e.ts`.

**Verdict: APPROVE.** No blockers or majors. The minors below are optional hardening; fix or consciously defer.

## Evidence

- `pnpm typecheck` passes for all 9 workspace projects. `eslint --max-warnings 0` on the changed files is clean.
- Unit tests: scene-schema `retypeCapturedObject.test.ts` 17/17; web `capturedRetype.ui.test.tsx` and
  `CapturedProxy.ui.test.tsx` 19/19.
- E2E on `keyif_m9_e2e` with Redis DB 12: `admin-users`, `captured-detector` and `captured-retype` 24/24.
- Migration: applied on `keyif_m9_e2e` with 163 user rows. The column is `_UserFeature`, `NOT NULL`, default
  `ARRAY[]::"UserFeature"[]`. `prisma migrate diff` from the DB to the schema is empty, so there is no drift.
  `NOT NULL` is stricter than what Prisma generates. It matches the precedent in `20261022100000_category_room_types`.
  A constant default on PG ≥ 11 is a metadata-only change, so it does not rewrite the table.
- OpenAPI was regenerated into the scratchpad (repo untouched). `openapi.json` and `schema.d.ts` are byte-identical
  to the committed diff.
- Guard: `roles.guard.ts:43` uses `getAllAndOverride` with the handler first, so `'settings'` replaces the class's
  `'users'` area. `adminMay` behaves as follows:
  - SUPER_ADMIN: always allowed.
  - ANALYST: has `settings`, but is read-only, so a PUT is refused.
  - MODERATOR, VENDOR_OPS, CONTENT_EDITOR: have no `settings` area.
  - Non-admins: `ROLE_FORBIDDEN` (route-list test).
- `/me` stays backwards compatible. The field is additive, and neither client parses `/me` strictly
  (mobile `rooms.api.ts:36` spreads it).
- Retype:
  - API `rooms.service.ts:334-337` maps `RetypeCapturedObjectError` to 400 by `code`, and mobile
    `RoomCheckCard.tsx:62` matches on `code`. The message change "manual" → "placed" therefore breaks no client.
  - Web `CapturedRetypeSheet` filters candidates through the same function, so DETECTOR objects only get
    anchor-compatible choices.
  - Nothing produces DETECTOR objects today, so no stored room changes behaviour.

## Findings

1. **minor — no-op PUT still writes.** `admin-users.controller.ts:309-313`: a PUT with the current set bumps
   `updatedAt` and adds a `user.features` audit row with `from == to`, which is noise on A24 history.
   Fix: inside the transaction, return `{ id, features }` before the update and audit when
   `user.features` (sorted) equals `features`. Add one e2e assertion that the audit count is unchanged.

2. **minor — the SUPER_ADMIN-only guarantee is implicit.** It depends on `'settings'` never being granted to
   another writing role (`admin-access.ts:16-19`). Granting it later, for example to an ops role, would silently let
   that role switch on licence-sensitive weights. Fix (pick one):
   - add a comment on `ROLE_AREAS` that `settings` also gates per-account feature flags;
   - add VENDOR_OPS and CONTENT_EDITOR to the 403 loop at `admin-users.e2e.ts:279-285`;
   - assert in a small unit test that only SUPER_ADMIN may write `'settings'`.

3. **minor (question) — only END_USER accounts can be targeted.** `admin-users.controller.ts:307` returns 404 for
   vendor and admin accounts. This is consistent with the customer controller, but §0.3 says "the owner's and the
   team's accounts". Confirm the team's phone test accounts are END_USER. If an admin or vendor account must test
   the detector, this route (or a sibling) has to allow it.

4. **nit — stale comment.** `apps/web/src/editor/CapturedRetypeSheet.tsx:53` still says "including the MANUAL
   anchor restriction". Change it to "MANUAL/DETECTOR".

5. **nit — the lock and the lookup can be one query.** `admin-users.controller.ts:306-307` takes a
   `FOR UPDATE` lock on any row id, then filters by role. A single
   `SELECT name, features FROM users WHERE id=… AND role='END_USER' AND deleted_at IS NULL FOR UPDATE` would do
   both. This is optional: it is correct as written and the race is serialised.

6. **nit — the response has no schema.** The 200 response has no schema in OpenAPI (`content?: never`). This
   matches `warn` and `suspend`, and the owner uses curl, so it is acceptable. An `@ApiOkResponse` DTO would let
   a future admin UI use typed results.

7. **nit — the e2e tests depend on each other.** In `captured-detector.e2e.ts:92-128`:
   - test 3 mutates object `[0]`;
   - test 4 rewrites `[3]` through Prisma;
   - both rely on the room created in `beforeAll`.

   This is fine with `fileParallelism: false`, but the tests cannot run alone with `-t`. Test 1 (`:68`) passed
   before this change too. It is regression coverage required by §10, not proof of new behaviour. The new rule is
   proven by the 400 `RETYPE_ANCHOR` assertion at `:99` and the legacy-clears assertion at `:125-127`. Not deleting
   the user or room after the run matches `captured-retype.e2e.ts`.

## Positives

- The handler takes a row lock inside the transaction and writes the audit row with `tx`, so the audited `from`
  is exactly the set it replaces. This is better than the pattern in `warn` and `unsuspend`, which look the user
  up outside the transaction.
- The tests cover what the spec claims:
  - dedupe, `/me` round-trip, audit `from`/`to`;
  - 403 for MODERATOR, where the users area is allowed (the GET 200 proves the override is what blocks the PUT);
  - 400 for each malformed body, including `extra` (whitelist);
  - 404 for unknown, vendor and admin targets, with no audit rows.
- The corrected spec line in §10 is accurate. The legacy-without-source case is covered at both the unit and the
  e2e level.
