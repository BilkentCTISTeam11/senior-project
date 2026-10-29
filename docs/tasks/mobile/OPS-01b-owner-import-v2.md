# OPS-01b — Owner import v2: the owner's scanned rooms to renoda.app

Status: tool updated and rehearsed on a scratch database (2026-10-29). **Nothing has run against the live server.**
Succeeds OPS-01 (`OPS-01-owner-content-import.md`, written against main e1190a9), which stays as history.
ClickUp: z8tj1hrf33 "Sahibin taranmış odalarını canlıya taşı". Branch `feature/owner-import-v2` from `origin/main` f63e42f
(42 migrations). Code: `tools/ops/owner-import/` (see its README for the commands).

Review: the independent security review (`OPS-01b-review.md`, tip 1e40e5c) required F1 and F2 and listed F3 to F7; all are
fixed in the follow-up commit (section "Review fixes" below).

The owner's e-mail is personal data and is in no committed file: it is read from `OWNER_EMAIL` and handed to psql as a
variable at apply time. (The old tool hard-coded it; INTEG-M7 review flagged that. It is gone, and the address is scrubbed
from the OPS-01 documents too.)

## What is moved (source `keyif_mobile`, read only)

Counts are what the owner's non-deleted content looked like on 2026-10-29.

| Data | Source | Moves? | Notes |
| --- | --- | --- | --- |
| Rooms | 10 (6 `CAPTURE`, 2 `CONFIGURATOR_RECT`, 1 `CONFIGURATOR_POLYGON`, 1 `TEMPLATE`-origin copy) | yes (see Q1) | ids, `created_at`/`updated_at` and `origin_class` kept; `user_id` becomes the live account |
| Room document | in `rooms.document` | yes | parsed with main's own `RoomDocumentSchema` and the parsed value stored: `capturedObjects` (136 in the 6 scans), `openings`, `structures`, `ceilingAreas`, `raisedAreas`, `surfaceColors` and the rest ride inside it |
| `room_openings` rows | 24 (18 in the scans) | yes | rebuilt from the parsed document, as `RoomsService` does |
| `rooms.capture_status` + `capture_report` (validation) | 2 scans `VALIDATED` with a report (rulesVersion 1 = the live `CAPTURE_RULES_VERSION`), 4 pre-M8 scans without status | yes, verbatim | `--capture-status pending` resets scans that have a status to `PENDING` with no report so the live worker re-validates them (Q4) |
| Designs | 10 (one per room; the 6 scan designs have no placed items) | yes | ids and `version` kept; scene parsed with `SceneDocumentSchema`; `capturedEdits` supported (the owner has none); `item_count` recomputed; `thumbnail_url` NULL |
| Plan | — | yes | the account's subscription is switched to `user_premium_annual` (below) |
| User row, password hash | — | **no** | the live account is created by the owner registering; the local password is not copied |
| Consents (4) | — | **no** | the live account has its own (privacy at registration); a new scan on live asks for the capture consent in the app. Existing rooms open without it |
| Soft-deleted rooms (3) / designs (4) | — | no | deleted by the owner |
| Sessions/refresh tokens (83), one-time tokens (2) | — | no | |
| Interaction events (124), inquiry threads (5) | — | no | live inquiries involve other parties; interaction events feed counters |
| Favourites, reviews, questions | 0 | — | nothing to move |
| Raw scan files | — | **nothing to move** | the app keeps them on the phone only ("never sent to Renoda", M8-08); the server holds none, and the live schema has no field for them |

## Storage (item 6)

The room and scene JSON hold no object-store reference. The only fields that could are `capturedObjects[].textureUrl`
(0 present; cleared and its key recorded if present) and `designs.thumbnail_url` (0 present; always set NULL, main never writes
it). `build` scans every moved document and scene for URL-like strings and **stops** (`UnexpectedStorageReference`, paths only)
if any remain. `upload-manifest.json` is therefore `entries: []` for bucket `renoda-demo`. Nothing is uploaded by this tool.
Product images and GLBs belong to the catalogue (import 05b–05e), not to the owner.

## Catalogue references (item 2)

Live has the curated catalogue (267 products) and the 114 categories of the migrations. The owner's designs reference 9 local
dev products, none of which the curated catalogue contains (7 of them are in the 45-product dev seed `seed/catalog.json`, 2 are
`spike-sofa-*` test models; no manifest or doc of the curated set names any of them). The tool maps by **slug**, then checks
what main's design GET requires: items need an `OBJECT` product that is visible (ACTIVE, not taken down, vendor APPROVED) with a
current VALIDATED asset (the live `assetVersion` is written); material references (`floor`, `defaultWall`, `ceiling`, `walls[]`,
`structureFinishes[]`) need a `SURFACE` product; opening finishes need a product with an opening spec. Variants map by product
slug + variant name.

Unmappable references are dropped and reported (slug, place, reason: `missing_source`, `missing_target`, `not_usable`):

- a removed item takes its SURFACE-anchored children, its lighting references and any `capturedEdits[].replacedByItemId`
  that pointed at it (the scanned object comes back);
- a dropped material/opening product leaves the material `key` / default finish.

`--slug-map map.json` ({"source-slug": "live-slug"}) redirects a product that was renamed. Expect on live: **all 16 placed
items dropped**, all of them in the four non-scan designs. The six scan designs are empty and depend on no product. This is
why `--rooms capture` (Q1) moves the scans with no catalogue loss at all.

## Plan (item 4)

`user_premium_annual` (default; `--plan user_premium_monthly` available). Subscriptions here are entitlements only (CON-02, no
payment): `EntitlementsService.activeSubscription` takes the newest `ACTIVE` row of the user and never reads `expires_at`
(nothing expires a user subscription). Both premium plans give 10 rooms, 30 designs, 200 placements, capture and AI; the
difference is the label/period and the AI allowance (monthly 50, annual 600). A grant that never lapses fits the annual one,
and it is the owner's decision of 2026-10-24 (OPS-01 R2). The SQL does what `POST /users/me/plan` →
`switchUserPlan` does: set the user's `ACTIVE` subscriptions to `CANCELLED`, insert one `ACTIVE` row on the plan with
`ai_allowance_remaining = plan.ai_allowance`, `expires_at NULL`. The plan is resolved inside the transaction by id **and**
code (`END_USER` audience). Rehearsal: `/users/me` reports `user_premium_annual`, capture enabled, AI allowance 600.

## SQL (item 5)

`import.sql` is self-contained: `\set ON_ERROR_STOP on`, `BEGIN`, one `DO` block, `COMMIT` (a failed statement leaves the
transaction aborted and psql exits non-zero, so nothing is applied). In order:

1. `current_database()` must equal the name built in (`keyif`, `keyif_restore_rehearsal` or `keyif_owner_rehearsal` only);
   `ImportDatabaseForbidden` otherwise.
2. `_prisma_migrations`: exactly this checkout's 42 migrations, all finished, none pending (`ImportMigrationsMismatch`).
3. The owner account is looked up **by e-mail from the psql variable** (`-v owner_email=...` → `set_config`); missing →
   `ImportOwnerAccountMissing` (the owner must register first); must be `END_USER`, `ACTIVE`, not deleted.
4. Rerun guard: the account owns no room or design at all (soft-deleted ones count) → else `ImportOwnerNotEmpty`; and none of
   the room/opening/design ids exists (`ImportIdCollision`). So a second run refuses, and so does an import onto an account
   that already built something.
5. Every product and variant the mapped scenes use is re-checked with every condition `snapshot.sql` uses for "usable":
   id, slug, kind, ACTIVE, not taken down, **vendor APPROVED**, current VALIDATED asset version, the **surface spec**
   row for material references, the **opening spec** row for opening finishes, and the **variant name** →
   `ImportCatalogDrift` if the catalogue moved since the snapshot.
6. Plan resolved by id+code; room/design counts must fit its quotas (`ImportOverQuota`).
7. Counts before (`RAISE NOTICE ImportCounts {"phase":"before",...}`), plain `INSERT`s (no `ON CONFLICT`), the plan switch,
   then owner-scope and global counts must match exactly (`ImportCountMismatch`) and the "after" notice is printed.

The build also refuses a snapshot taken from a different database than `--expect-db`, or whose migration list differs from this
checkout.

## Rehearsal (scratch database, 2026-10-29)

Scratch: `keyif_owner_rehearsal` in `keyif-postgres-1`, created fresh, `prisma migrate deploy` with main's 42 migrations
(114 categories), main's `seed:bootstrap` (6 plans, 6 room templates), then four fixture products (3 ACTIVE with validated
assets, one DRAFT) so the mapping path had something to map. The API (`node dist/main.js` of this checkout) ran on **3181**,
Redis **DB 9**, mail `noop`, S3 pointed at a dead address so it could not create a bucket. The throw-away account was created
through `POST /auth/register`, the import applied, and everything read back over HTTP by `verify-api.mts check`. The source was
read only through a read-only transaction. After the rehearsal the database, Redis DB 9 and the API process were removed.

| Step | Result |
| --- | --- |
| apply before the owner registered | refused: `ImportOwnerAccountMissing` (exit 3), nothing written |
| API before the import | plan `user_free`, 0 rooms |
| apply #1 | exit 0; before `rooms 6 / designs 0 / openings 12 / subs 1`, after `rooms 16 / designs 10 / openings 36 / subs 2`; owner scope 10 rooms, 24 openings, 10 designs, active plan `user_premium_annual` |
| API after (login as that account) | `/users/me`: plan `user_premium_annual`, rooms 10/10, designs 10/30, capture enabled, AI allowance 600; `GET /rooms` returns the 10 ids; every `GET /rooms/:id` has a document deep-equal to the transformed one (136 captured objects), `captureStatus` equal, `captureReport` present for the two validated scans; `GET /designs` 10; every `GET /designs/:id` scene deep-equal (5 of 16 placed items kept: 10 had no live product, 1 pointed at the DRAFT fixture; 6 slugs reported) |
| design validation via the API | 9 of 10 pass; 5 carry a `WALKWAY_CLEARANCE` warning (non-blocking); 1 design with 3 fixture items is `BLOCK ROOM_BOUNDARY`, an artefact of the invented fixture sizes |
| apply #2 (rerun) | refused: `ImportOwnerNotEmpty`; counts and API answers unchanged |
| wrong database (SQL built for `keyif_restore_rehearsal`, run against the scratch DB) | refused: `ImportDatabaseForbidden` |
| no `owner_email` variable | psql stops with a syntax error at the variable (ON_ERROR_STOP), nothing written; an unknown address → `ImportOwnerAccountMissing` |
| rollback with a design made after the import | refused: `RollbackWouldDeleteNewWork` |
| rollback (clean) | rooms 16→6, designs 10→0, openings 36→12; account back on `user_free`, 0 rooms (the guards for edits, shares and messages are exercised by the integration test) |
| apply again after the rollback | exit 0, same counts; API check passes again |
| verify-api refusals | without `ALLOW_TARGET_DB`, with `ALLOW_TARGET_DB=keyif`, on port 3299 and on a non-loopback host: refused (`TargetDbNotScratch`, `ApiPortForbidden`, `ApiUrlNotLoopback`) before any request; no account created |
| address in logs | 0 occurrences in every apply/rollback log and in both SQL files |
| unit tests | 27 synthetic tests pass (`core.test.mts`); `tsc --strict` clean |
| integration test | `integration.test.mts` (opt-in, below): 8 checks pass against its own scratch database; mutation check (re-introducing a printing `SELECT set_config`) makes it fail |

Full log (personal data inside the artefacts, so outside the repo): `rehearsal-evidence.log` next to the generated files in the
scratchpad `ownerimport-out/`.

## Review fixes (OPS-01b-review.md)

| Finding | Fix |
| --- | --- |
| F1 e-mail echoed in the psql output and logs | `SELECT set_config(...) AS owner_email_set \gset` prints nothing; the CLI redacts the address from its saved logs; unit test (one `set_config` line per SQL, ends in `\gset`) and integration test (no `example.invalid` in any output) |
| F2 rollback ignored edits | the guards listed in step H; spec and README now match the code |
| F3 text-only tests | `tools/ops/owner-import/integration.test.mts` (below) executes the generated SQL |
| F4 drift guard gaps | vendor APPROVED, surface/opening spec rows, variant names (step 5 above), unit and integration tests |
| F5 verify-api reachable through a tunnel | port allowlist (3181, 3190-3199), `127.0.0.1` only, `ALLOW_TARGET_DB` must be a scratch database, and a random canary written into that database's plan names must be visible through the API's public `GET /plans` before anything is registered or read; the name is restored |
| F6 semantic validators | `transform` runs `validatePolygon`, opening wall/width/overlap checks, `validateRaisedAreas`, `validateCeilingAreas`, `validateStructures`, `validateStructureOpenings` from `packages/scene-engine` (as `RoomsService` does); `build` refuses (`RoomSemanticInvalid`, ids and codes in `semantic-issues.json`). The six scans: 0 issues |
| F7 `CURRENT_TIMESTAMP` | `now() AT TIME ZONE 'UTC'` |
| F8 info | acknowledged; `-v` visibility in `ps` documented. Not changed: STRICT on the lookup, user-row lock, `email_verified` check |

Integration test (not in CI): `OPS_IT=1 node --import ./apps/api/node_modules/tsx/dist/loader.mjs --test tools/ops/owner-import/integration.test.mts`.
It creates `keyif_owner_it<random>` in `keyif-postgres-1`, migrates it with this checkout, runs the bootstrap, adds synthetic
fixtures (an `@example.invalid` owner, one vendor, one product), runs `snapshot.sql`, builds the SQL from a synthetic bundle and
executes it with psql: missing owner and wrong database refused with nothing written; apply (counts, premium plan, no address
in the output); rerun refused; rollback refused after a design version bump, a room `updated_at`/status change, a new design
and a share; clean rollback; drift refused (vendor suspended, product no longer active, asset version changed); re-apply after
repair. It drops the database in a `finally`.

## What will move (real counts, from the real source)

| | all 10 rooms | scans only (`--rooms capture`) |
| --- | --- | --- |
| rooms | 10 | 6 |
| room openings | 24 | 18 |
| captured objects | 136 | 136 |
| designs | 10 | 6 |
| placed items before mapping | 16 | 0 |
| plan | `user_premium_annual` (room quota 10, design quota 30) | same (6/10 rooms) |
| subscription rows | 1 cancelled free + 1 new active premium | same |
| uploads | 0 | 0 |

With all 10 rooms the account is at 10/10 rooms and cannot create another until one is deleted.

## Live runbook

Prerequisites: live runs main f63e42f (42 migrations) or later with this tool merged; the catalogue seed import is done
(otherwise every product reference is dropped); no demo is running; the owner has given the go. Everything on the server is
done in the owner's SSH pane, never with sudo; the `c` helper, `BK`, `stamp`, `noclobber` preamble are those of
`docs/tasks/catalog/CV2-05h-ops-runbook.md`. Do not leave the e-mail in shell history (`set +o history` first).

**A. The owner registers.** On renoda.app, with the address used for the local account (a new password; the local one is not
copied). Confirm: `c exec -T postgres psql -U keyif -d keyif -At -c "SELECT count(*) FROM users WHERE lower(email)=lower('$OWNER_EMAIL') AND role='END_USER'"` prints 1.
He creates nothing else (no room, no design) before the import: the rerun guard would refuse.

**B. Mac: export (read only).** In a checkout at the live revision (`pnpm install --frozen-lockfile && pnpm -r build`):

```sh
export OPS_OUT_DIR=$HOME/ops-owner-import OWNER_EMAIL=<address>      # outside the repo; 0700 is enforced
ops() { node --import ./apps/api/node_modules/tsx/dist/loader.mjs tools/ops/owner-import/cli.mts "$@"; }
ops export          # prints counts; writes export.json, not-moved.json
```

**C. Server: backup, restore rehearsal copy, catalogue snapshots** (CV2-05h §1.3–1.4):

```sh
UTC=$(stamp); DUMP="$BK/pre-owner-import-$UTC.dump"
c exec -T postgres pg_dump -U keyif -Fc keyif > "$DUMP"; [[ -s "$DUMP" ]] && sha256sum "$DUMP" | tee "$DUMP.sha256"
c exec -T postgres pg_restore --list < "$DUMP" | head -n 5
SCRATCH=keyif_restore_rehearsal
c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $SCRATCH"
c exec -T postgres pg_restore -U keyif -d "$SCRATCH" --no-owner --exit-on-error < "$DUMP"; echo "restore exit $?"   # 0
# snapshot.sql is copied from the checkout on the Mac (scp), it is read only (BEGIN READ ONLY ... ROLLBACK)
for d in "$SCRATCH" keyif; do
  c exec -T postgres psql -X -U keyif -d "$d" -At -v ON_ERROR_STOP=1 -f - < snapshot.sql | grep '^{' > "$BK/snapshot-$d.json"
done
```

`scp` both `snapshot-*.json` and (from the Mac) later the SQL files via the owner's SSH pane.

**D. Mac: build both SQL files** (scans only; drop `--rooms capture` for all ten rooms):

```sh
ops snapshot snapshot-keyif_restore_rehearsal.json
ops build --expect-db keyif_restore_rehearsal --rooms capture;  cp $OPS_OUT_DIR/import.sql $OPS_OUT_DIR/import-rehearsal.sql; cp $OPS_OUT_DIR/rollback.sql $OPS_OUT_DIR/rollback-rehearsal.sql
ops snapshot snapshot-keyif.json
ops build --expect-db keyif --rooms capture;                    cp $OPS_OUT_DIR/import.sql $OPS_OUT_DIR/import-live.sql;      cp $OPS_OUT_DIR/rollback.sql $OPS_OUT_DIR/rollback-live.sql
```

Read the printed counts, `unmapped-products.json` and `map-report.json`. Stop and ask the owner if a count differs from the
table above, or anything is unexpectedly dropped. The printed `sha256` of each SQL file is written down for step F.

**E. Server: rehearse on the restored copy.** `scp import-rehearsal.sql rollback-rehearsal.sql` to the server, then:

```sh
run() { c exec -T postgres psql -X -q -U keyif -d "$1" -v owner_email="$OWNER_EMAIL" -f - < "$2"; }
run keyif_restore_rehearsal import-rehearsal.sql        # exit 0; NOTICE ImportCounts before/after; compare with the Mac counts
run keyif_restore_rehearsal import-rehearsal.sql        # must refuse: ImportOwnerNotEmpty
run keyif_restore_rehearsal rollback-rehearsal.sql      # exit 0
c exec -T postgres psql -U keyif -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE keyif_restore_rehearsal WITH (FORCE)"
```

A refusal on the first run is a finding: stop.

**F. Server: apply live.** Only after the owner's go. A fresh backup right before (step C's dump block, new name), then
`scp import-live.sql rollback-live.sql`, check `sha256sum` against step D, and:

```sh
run keyif import-live.sql 2>&1 | tee "$BK/owner-import-$(stamp).log"; echo "exit ${PIPESTATUS[0]}"   # 0
```

The log must show `ImportCounts` before and after: owner scope 6 rooms, 18 openings, 6 designs, active plan
`user_premium_annual`; global rooms/designs/openings up by exactly those numbers. It contains no personal data.

**G. Verify.** The owner signs in on renoda.app with the password he chose in A: Profile/plan shows Premium (annual);
My Rooms lists the scans with their captured objects; each room opens; each design opens. SQL cross-check, read only:

```sh
c exec -T postgres psql -U keyif -d keyif -At -c "SELECT count(*) FROM rooms r JOIN users u ON u.id=r.user_id WHERE lower(u.email)=lower('$OWNER_EMAIL') AND r.deleted_at IS NULL"
```

Then delete `import-*.sql`, `rollback-*.sql`, snapshot files on the server and on the Mac (`rm -P` on macOS), keep the log
(the log is free of the address: the SQL sets it with `\gset`, which prints nothing, and the CLI redacts its own logs as a
second layer; the integration test asserts it). The address is still visible in `ps` for the duration of a run, since it is a
`-v` argument.

**H. Rollback.** Within the transaction nothing partial can remain. After a successful import `run keyif rollback-live.sql`
removes exactly the imported rooms/designs (their openings go by cascade) and puts him back on the default free plan. It
**refuses** (nothing is deleted) with:

- `RollbackRoomsChanged` unless every imported room is still exactly what the import wrote (same name, `updated_at`,
  capture status, capture report and document, not deleted);
- `RollbackDesignsChanged` unless every imported design still has the imported `version`, `updated_at`, name, scene and is
  not deleted;
- `RollbackWouldDeleteNewWork` if the imported rooms hold any design that was not imported;
- `RollbackDesignReferenced` if a `design_shares`, `design_copy_invites` row or an inquiry `messages.attached_design_id`
  points at an imported design (the cascade would delete the share or blank the message).

After any use of the imported content, restore from the pre-import dump instead (CV2-05h §6.2 last-resort restore) and accept
losing what happened since. The rollback does not restore a plan the account had before; it assumes a freshly registered
account (the runbook precondition).

## Open questions for the owner

1. **Which rooms?** 6 scans only (recommended: no catalogue loss, 4 free room slots) or all 10 (adds 2 rectangular rooms,
   1 polygon room, 1 template copy, whose 4 designs lose all 16 placed products; the account then sits at 10/10).
2. **Premium annual or monthly?** Annual (default, 600 AI allowance) vs monthly (50). Same rooms/designs/capture.
3. **Placed products:** the 16 products in the four non-scan designs will not exist on live. Accept the loss, or give a
   `--slug-map` to equivalent curated products (needs the curated list).
4. **Scan validation badges:** keep the local reports (default) or let the live worker re-validate (`--capture-status pending`;
   needs the live worker running, otherwise the badge says "checking").
5. **Password and consent:** he registers a new password on live; the local consents are not copied, so he sees the usual
   consent prompt for a new scan. Acceptable?
6. **Timing:** the import must wait for the owner's registration, the catalogue import (05b–05e) and a gap without a demo.
