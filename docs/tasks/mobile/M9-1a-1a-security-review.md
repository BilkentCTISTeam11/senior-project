# M9-1a Part 1a — security review (per-account feature flags, DETECTOR retype)

Reviewer: independent AppSec sub-agent, 2026-10-30. Scope: uncommitted diff on `feature/m9-1a-detector` plus
`prisma/migrations/20261030120000_user_features/` and `test/captured-detector.e2e.ts`. Read-only;
`retypeCapturedObject.test.ts` run: 17/17 pass. E2E not run (no DB access in this review).

**Verdict: APPROVE.** No exploitable issue. Three low-severity hardening items below; none blocks the commit, but
F1 and F2 should land before Part C (the model endpoint) makes the flag a licence gate.

## Verified

- **Authorization.** `RolesGuard` resolves `ADMIN_AREA_KEY` with `getAllAndOverride([handler, class])`
  (`roles.guard.ts:43`), so the handler's `['settings']` (`admin-users.controller.ts:300`) replaces the class's
  `['users']`. `settings` is covered only by SUPER_ADMIN and ANALYST (`admin-access.ts:14-20`); ANALYST is refused on
  PUT by `READ_ONLY_ROLES`. Admin membership, `ACTIVE` status, `deletedAt` and live role are re-read per request
  (`roles.guard.ts:31-41`), so a disabled or demoted super admin loses the right at once. The e2e test covers
  MODERATOR/ANALYST 403 and unauthenticated access.
- **No other write path.** `features` is written only at `admin-users.controller.ts:309`. `updateMe`
  (`users.controller.ts:94-97`), registration (`auth.service.ts:87,116,199,276`) and the vendor-invite path set
  explicit fields; the global `ValidationPipe` uses `whitelist` + `forbidNonWhitelisted` (`main.ts:30-31`). The
  flag is not in the JWT, so nothing can be replayed from a token.
- **Validation.** `@IsArray` + `@IsEnum(each)` (`:76-77`), dedupe + sort (`:303`), `ParseUUIDPipe`. Tests cover
  `{}`, a string, an unknown value, `null`, and an extra key.
- **IDOR.** The target must be a live `END_USER` (`:307`); vendors, admins (including the caller) and deleted users
  get 404. END_USER accounts never change role in the code, so a flag cannot follow an account into another role.
- **Audit integrity.** Lock, read, update and audit row share one transaction (`:304-313`), and the log is
  append-only by trigger (`20261003120000_admin_audit_log/migration.sql:26-41`). `from`/`to` are recorded, and the
  `FOR UPDATE` lock serialises concurrent PUTs, so each row's `from` is the set it actually replaced. The raw query
  is a parameterised tagged template.
- **Exposure.** `/me` returns only the caller's own flags. The enum name is already public in the OpenAPI document.
  The client copy is UX only, provided Part C re-checks the flag server-side (F2).
- **DETECTOR retype.** The change only makes retype stricter for `DETECTOR` (`retypeCapturedObject.ts:40`): it
  refuses instead of clearing an anchor. A client that labels objects `DETECTOR` only restricts itself. Labelling an
  object `ROOMPLAN` to get the lenient rule was already possible and grants no new trust. Server-minted ids stay
  enforced (client `id` → 400, covered by the e2e test).

## Findings

**F1 — Low: the SUPER_ADMIN-only guarantee is implicit.** It holds only because no non-read-only role maps to
`settings` today (`admin-access.ts:14-20`). A future `ROLE_AREAS` edit (e.g. an ops role with `settings`) would
silently grant the licence gate.
*Fix:* add an explicit check in the handler:
`if (admin.adminRole !== AdminRole.SUPER_ADMIN) throw new ForbiddenException({ code: 'ADMIN_AREA_FORBIDDEN', … })`,
since the guard sets `user.adminRole`. Alternatively, add a unit test in `admin-access` that asserts `settings` is
SUPER_ADMIN-only among writable roles.

**F2 — Low (forward requirement): Part C must enforce the flag live.** `GET /v1/capture/detector-model` must read
`users.features` (and `deletedAt`/status) from the DB on every call. It must not trust the client's `/me` copy or
add the flag to the JWT. It should also refuse non-`END_USER` roles. Add an e2e test that removes the flag and gets
404 on the next call.

**F3 — Low: the audit row records no reason.** Granting access to uncleared weights is a licence decision, but the
row has no `note`. Compare `admin.role`, which carries one (`admin-team.controller.ts:245`).
*Fix:* add `note` to `FeaturesDto` (`@IsString() @Length(3, 500)`, required when the set grows) and pass it to
`audit.record`. Optionally add `@ArrayMaxSize(16)`.

**Info.**
- A no-op PUT still writes an audit row. This is acceptable, arguably useful.
- There is no admin read path that lists flagged accounts. For a licence inventory, consider a
  `GET /admin/users?feature=ROOM_DETECTOR` filter later. Until then, the audit log or the DB is the inventory.
