# OPS-01b owner import v2: independent code and security review

Reviewed: branch `feature/owner-import-v2`, tip 1e40e5c (one commit on origin/main f63e42f). Reviewer: AppSec sub-agent, 2026-10-29.
Scope: `tools/ops/owner-import/{core,cli,verify-api}.mts`, `snapshot.sql`, the 24 tests, the OPS-01b spec and runbook, the e-mail scrub.
The branch was not modified. The generated artefacts were read only to judge the SQL; their contents are not repeated here.

## Method

- Read core.mts, cli.mts, verify-api.mts, snapshot.sql, tests and spec in full; compared the SQL with `EntitlementsService.switchUserPlan`, `activeSubscription`, `RoomsService`, the Prisma schema and the FKs of `rooms`/`designs`/`user_subscriptions`.
- `node --test core.test.mts`: 24/24 pass. `tsc --strict` over core, cli, verify-api and the test file: exit 0.
- Scratch database `keyif_rev_owner` (docker `keyif-postgres-1`, role keyif), `prisma migrate deploy` of this checkout (42 migrations), `seed:bootstrap`, a fake owner (`rev-owner@example.test`, never the real one) and an unrelated second user. I rebuilt a scans-only `import.sql`/`rollback.sql` from the existing `export.json` (the database name was rewritten in a copy, not in the branch). Dropped afterwards; the scratch files with personal data were deleted. No other database, port or worktree was touched (only a `git fetch`).
- Executed: missing owner, unusable owner (SUSPENDED), empty `owner_email`, absent `owner_email`, mixed-case address, wrong database, apply, rerun, soft-deleted-room-only account, forced failure at the last statement (trigger on `user_subscriptions`), concurrent write during the transaction (trigger inserting a user), drift (all-rooms SQL against a catalogue without the products), rollback clean, rollback after a design edit and a share.
- Scanned the committed tree for the owner's local part and mail domain, `/Users/ulasctmac`, password and token strings.
- Diffed the 10 exported room documents and scenes against the mapped ones (key by key, paths only): the only structural change is Zod defaults (`ceilingAreas: []` added to 7 rooms); no key was dropped; item changes are exactly the reported catalogue remaps/removals.
- Ran main's own semantic validators (`validatePolygon`, `validateRaisedAreas`, `validateCeilingAreas`, `validateStructures`, `validateStructureOpenings`) over the 6 scan documents: 0 issues.

## Verdict on the focus points

| Point | Result |
| --- | --- |
| SQL injection / quoting | No bug found. Strings go through `literal()` (`E'...'`, backslash and quote doubled, NUL rejected, non-finite numbers rejected). JSON is `JSON.stringify` then `E'..'::jsonb`. Dollar-quote delimiter is chosen so it cannot occur in the body (tested). The e-mail reaches the server only as `:'owner_email'` (psql quotes it) into `set_config`; absent variable gives a psql syntax error and stops (executed); empty variable gives `ImportOwnerEmailMissing` (executed). `%` in RAISE formats only appears with `current_database()`/counts. |
| One transaction, ON_ERROR_STOP | Yes. `\set ON_ERROR_STOP on; BEGIN; set_config; DO ...; COMMIT;`. Forced failure after the rooms/openings/designs inserts left rooms 6, designs 0, openings 12 (no partial write). |
| DB-name guard | Works (executed: `ImportDatabaseForbidden`). Allowlist is `keyif`, two rehearsal names; tests refuse `keyif_mobile`, `keyif_catalog`. |
| Migration guard | Count of finished, none unfinished, and every repo name present. Fail closed. |
| Rerun guard | Works, includes soft-deleted rows (executed). |
| Id collision | Rooms, openings, designs checked before insert. |
| Drift guard | Fails closed when products are absent (executed). Gaps: see F4. |
| Quota guard | Checked twice (build time and in SQL, id and code and audience). Fine. |
| Subscription vs API | Matches `switchUserPlan`: cancel ACTIVE rows, insert one ACTIVE with `ai_allowance_remaining = plan.ai_allowance`, `expires_at NULL`; `activeSubscription` picks the newest ACTIVE by `started_at`. After apply exactly one ACTIVE row (executed). No other table references `user_subscriptions`. Only nit: F7. |
| Documents vs main's schema | Rooms and scenes are parsed with main's `RoomDocumentSchema`/`SceneDocumentSchema` and the parsed value is stored; `room_openings` rebuilt from the document like `RoomsService`. The semantic validators the API also runs are not called (F6). |
| Captured objects, validation status | Ride in the document (136). Status/report verbatim, valid enum, `rulesVersion` 1 equals `CAPTURE_RULES_VERSION` on main; `pending` mode resets. Null status for the 4 pre-M8 scans is the shape `RoomsService` already tolerates. |
| Local storage URLs | `textureUrl` removed, `thumbnail_url` NULL, URL scan fails the build; grep of the generated SQL for http, localhost, minio, s3, glb, bucket names: 0 hits. |

## Findings

### F1 (Medium, privacy, doc claim false): the owner's e-mail is echoed into the apply and rollback logs

- `core.mts:690` and `core.mts:741`: `SELECT set_config('import.owner_email', :'owner_email', true);` is a plain SELECT, so psql prints its result row, even with `-q`. Executed result: a one-row table whose only value is the address.
- Scenario: runbook step F `run keyif import-live.sql 2>&1 | tee "$BK/owner-import-$(stamp).log"` writes the owner's address into the server backup directory log, and the runbook then says "It contains no personal data" (`OPS-01b-owner-import-v2.md:195-196`). The same happens for every rehearsal log (`cli.mts:350-354` saves `apply-N.log`, `rollback-N.log`; the existing `ownerimport-out/apply-*.log` show it) and for step E. The tool's own header claims the address is "NOT in this file" and never logged.
- Fix: do not return a row. `SELECT set_config(...) \gset` (psql meta-command, prints nothing), or move the call into the DO block as `PERFORM set_config(...)` using a psql-quoted literal, or wrap in `\o /dev/null` / `\o`. Add a test that runs the SQL header shape (assert no bare `SELECT set_config` without `\gset`), and correct the runbook line until fixed. Change before the live run; it is a three-line fix.

### F2 (Medium, rollback correctness): rollback silently deletes work done since the import

- `core.mts:719-728` (spec claim `OPS-01b-owner-import-v2.md:215-218`, README "refuses if the imported rooms hold work made since"). The guard only counts designs: it refuses when there is a design in those rooms that was not imported. It does not detect edits to an imported design or room.
- Executed: after the import the owner bumped `designs.version`, renamed a design and created a `design_shares` row; `rollback.sql` exited 0 and deleted the edited design and, through `ON DELETE CASCADE`, the share (`design_shares`, `design_copy_invites` cascade; `messages.attached_design_id` is `SET NULL`, which would alter a vendor-visible message if the owner had attached the design in an inquiry).
- Scenario: owner imports, tweaks a design on his phone for a day, something else breaks, operator runs `rollback-live.sql`: the tweak is gone with no refusal, contrary to the stated contract.
- Fix: the bundle already holds each imported row's `version` and `updated_at`. In the rollback require for every imported design `version = <imported>` and `updated_at = <imported>`, for every imported room `updated_at = <imported>` (the API's `@updatedAt` bumps it; `confirmCaptureCheck` deliberately does not, so also compare `capture_report` md5 or accept that), and refuse if any `design_shares`, `design_copy_invites` or `messages` row references an imported design. Otherwise reword the contract to "refuses only on additional designs" and make restore-from-dump the documented path after any use.

### F3 (Low): tests do not execute any SQL; the guards are covered by text matching only

- `core.test.mts:464-601` assert that guard strings exist and precede the first INSERT. The behaviour (guards refuse, atomicity, rollback) was verified only by the manual rehearsal; there is no automated check that a guard actually fires, no test of rollback happy path, and the 24 tests would stay green if a guard were made a no-op (for example `IF EXISTS (...) THEN RAISE` condition inverted).
- Suggestion: one integration test against a scratch database (skipped when docker is absent) running: missing owner, rerun, wrong db, forced failure leaving no rows, rollback refusal. I reproduced exactly these by hand above, so the script is small.

### F4 (Low): drift guard re-checks less than the snapshot's `visible` rule

- `snapshot.sql:30` defines usable as ACTIVE, not taken down and **vendor APPROVED**; the SQL guard (`core.mts:652`) re-checks ACTIVE, `taken_down_at`, `deleted_at`, slug, kind and current VALIDATED asset version but not `vendor_profiles.status = 'APPROVED'`, nor `product_surface_specs` / `product_opening_specs` existence for material and opening references (`core.mts:366-372`). Variants (`core.mts:660`) are matched on id and product only, not name.
- Scenario: between the snapshot (step C) and the apply (step F) a vendor is suspended: the design is stored with items the design GET then hides. Low impact (items are filtered on read, no crash), and the all-scan variant has no product references at all.
- Fix: add the vendor join and the two spec EXISTS to the VALUES check. Alternatively make the runbook take the live snapshot immediately before step F.

### F5 (Low): `verify-api.mts` loopback check can be satisfied by a tunnel to live

- `verify-api.mts:19-21`: hostname must be `127.0.0.1`/`localhost` and the port not one of six dev ports. An SSH forward `localhost:3299 -> live API` passes both, and `register` would create an account on live (and `check` would log in with the rehearsal password).
- Fix: also require an explicit `REHEARSAL_API=1`-style confirmation and a `GET /health`-style marker that the target database is a rehearsal one, or restrict the port to a short allowlist (3181). It is a rehearsal-only script, so Low.

### F6 (Low, hardening): semantic room validators are not applied

- `core.mts:189` uses only the Zod schema. `RoomsService` additionally runs `validatePolygon`, `openingsOverlap`, `validateRaisedAreas`, `validateCeilingAreas`, `validateStructures`, `validateStructureOpenings` on create. A source document that is schema-valid but violates one of these would be accepted by the import and later rejected when the owner edits it in the app.
- Checked: the 6 scan documents have 0 issues. Cheap fix: call the same functions from `@keyif/scene-engine` in `transform()` and count them as `rooms_skipped_invalid` or fail.

### F7 (Low): `CURRENT_TIMESTAMP` into `timestamp(3) without time zone`

- `core.mts:675` and `core.mts:731`. Prisma writes UTC; `CURRENT_TIMESTAMP` is converted with the session time zone. On the live postgres container the zone is UTC by default so this is a no-op, but if the server zone were not UTC the new subscription would be time-shifted. It stays the newest ACTIVE row either way, so impact is cosmetic. Use `(now() AT TIME ZONE 'UTC')` to be exact.

### F8 (Info)

- No row lock on the owner's user row and `READ COMMITTED`: the global `ImportCountMismatch` check aborts (fail closed, executed) if any other user registers or creates a room during the few milliseconds of the transaction. On a quiet system it never fires; on a busy one a retry is needed. A concurrent `POST /users/me/plan` by the owner could still leave two ACTIVE rows, which `activeSubscription` tolerates (newest wins).
- No `email_verified` check: the lookup is by address only. Step A has the owner register himself, so the squatting risk is small; consider also printing `created_at`/`email_verified` of the matched user in a read-only pre-check.
- `lower(email)` lookup uses `SELECT INTO` without STRICT. Registration lowercases addresses and `email` is unique, so one row; STRICT would make a legacy duplicate fail instead of picking one.
- The address is passed as `-v owner_email=...` on the command line (visible in `ps` for the duration of the run, and `c exec` on the server). The runbook already says to disable shell history; also note `ps`.
- `snapshot.sql` orders migrations with the database collation, `repoMigrations()` with JS `sort()`. Same for timestamp-prefixed names; a mismatch would fail the build (closed), not apply.
- `cli.mts:126,410`: the local container password `keyif` is committed; it is the documented `.env.example` dev credential, not a secret.
- Name shadow: inner `const resolve` in `mapCatalog` (`core.mts:373`) hides the `node:path` import inside that function only.
- Rollback restores the default free plan, not the plan the account had before; correct for a freshly registered account (the runbook's precondition).

## Privacy of committed files

- `git grep` of the tree: neither the owner's local part nor mail domain in any tracked file (only the test asserting the SQL does not contain it). The three scrubbed docs now read `<owner email>`. The scrub of the tree is complete.
- No `/Users/ulasctmac` path in `tools/ops/owner-import/` or the OPS-01b doc. Other tracked docs (AGENTS.md, task docs, `OPS-01-R2-plan-code-task.md:3`, INTEG reviews) still carry such paths and `ulas@ai-server`; these pre-date the branch and are descriptive, not part of this change.
- The address is still in the history of origin/main (commits 47fc97e, acf7995, b1a211c, 8bd26d5 touch it) and is the author e-mail of every commit; the tree scrub cannot change that. If the repository is or becomes public, treat the address as already exposed (Info, the owner's decision; a history rewrite is out of scope).
- No password hash, token or raw scan in committed files. The generated artefacts live outside the repo with 0700/0600 enforced and a symlink/owner check on load (`cli.mts:54-94`); `OutDirInsideRepo` blocks an in-repo output directory. The only personal data in logs is F1.

## Code quality

- core.mts is pure and well structured: transform, catalogue mapping, SQL generation and rollback are separate, fail closed on duplicate ids, ownership mismatch, unknown statuses and invalid reports. cli.mts prints counts and safe codes only; the error path whitelists the message shape. The guards are in the right order (all checks before the first INSERT). The two non-trivial design choices (everything in one DO block; owner resolved at apply time) are sound.
- Weak spots: F1 and F2 above; tests are text assertions (F3); `flags()` splits values on `=` (a path containing `=` breaks `--slug-map`); `exportOwner` and `verifyDb` hold the dev credentials inline.

## Decision

Nothing found that corrupts data, leaks across accounts, or bypasses a guard; atomicity, rerun, wrong-database and quoting behaviour were all confirmed by execution. Two items must change before this runs on live because they contradict what the owner is told: F1 (the address lands in the server log while the runbook says it does not) and F2 (rollback does not refuse on edits as documented; either fix it or restate the contract and rely on the dump). F3 to F7 can follow.

**CHANGES REQUIRED** (F1 and F2; then APPROVE on a re-check of those two).

## Verification of the fixes (368a967), 2026-10-29

Reviewer: same AppSec sub-agent. Branch not modified except this section. Scratch databases `keyif_rev_owner2` and `keyif_owner_itrev` (plus the test's own `keyif_owner_it<random>`), all dropped; the scratch copies of the export were deleted. No other database, port or worktree touched. Data: the real export (to build realistic SQL) with a fake owner `rev-owner@example.test`; three fixture products created with the real product slugs, vendor APPROVED.

Automated: `core.test.mts` 27/27 pass; `tsc --strict` over all `tools/ops/owner-import/*.mts` exit 0; `OPS_IT=1 integration.test.mts` 8/8 pass against its own scratch database, which it dropped (confirmed: no `keyif_owner_it*` left).

Own attacks, all with the full 10-room build (16 items mapped to 5 kept, 10 rooms pass the new semantic validators):

| Finding | Attack | Result |
| --- | --- | --- |
| F1 address echo | Applied and rolled back with the address as `-v owner_email`, counted occurrences in the complete psql output (`-q`) | 0 occurrences in `apply` and `rollback` output. Header now ends `... AS owner_email_set \gset`. The CLI additionally redacts saved logs. Runbook line 232 ("contains no personal data") is now true. |
| F2 rollback strictness | After a full import: bumped a design `version`; renamed a design (`updated_at` unchanged); edited a design scene; edited a room document; renamed a room; bumped a room `updated_at`; soft-deleted a room; soft-deleted a design; added a share; added a copy invite; attached an imported design to an inquiry message | Every one refused (`RollbackDesignsChanged`, `RollbackRoomsChanged`, `RollbackDesignReferenced`), exit 3, 10 rooms and 10 designs still there, message attachment intact. After removing the references, an unchanged import rolled back cleanly (rooms 16 to 6, designs 0, openings 12, owner back on an ACTIVE `user_free`). A second apply after the rollback succeeded. |
| F3 tests | Ran the opt-in integration test | Executes the generated SQL: refusals leave nothing, apply, rerun refused, rollback refusals, clean rollback, drift refused and recovered. Meets the intent. |
| F4 drift guard | Before apply: vendor set SUSPENDED; asset version bumped; product taken down | Each refused with `ImportCatalogDrift`, no rows written (owner had 0 rooms afterwards). |
| F5 verify-api target proof | Dev port 3100; `localhost`; `ALLOW_TARGET_DB=keyif` and none; scratch database name but the API behind the port is a fake (tunnel simulation) | Port, host and database name refused (exit 2). In the tunnel case the canary written to the scratch database was not visible through `GET /plans`: `TargetNotRehearsalApi`. The fake server logged one request only, `GET /plans`; no register or login was sent. The plan name was restored. |
| F6 semantic validators | Build over the real export | All 10 rooms pass, `rooms_semantic_issues` 0; a failing room stops the build with `RoomSemanticInvalid` and writes codes and ids only (covered by test F6). |
| F7 UTC | Stored `started_at` vs `now() AT TIME ZONE 'UTC'` | Equal to the millisecond (server zone is also UTC, so this does not prove the conversion by itself; the expression is the correct one). |

Remaining observations (none blocking):
- The rollback also refuses when the live capture worker re-validates an imported scan and rewrites `capture_report` (it compares the report). That fails closed and points to the backup restore; acceptable, worth knowing for the runbook.
- Rollback refusing a soft-deleted room or design is stricter than needed but safe.
- Info items from the first review (no row lock, no `email_verified` check, address visible in `ps`, address in origin/main history) are unchanged and accepted as Info.

Verdict: the two Medium findings are fixed and re-attacked without a bypass; F3 to F7 are fixed. **APPROVE**.
