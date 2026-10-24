# OPS-01 — Import the owner's local content into the live test environment

Status: DRAFT for architect review (2026-10-22). Owner request: move his own content from the local
dev DB to renoda.app; only his account (no teammate asked to be included).

## Scope

Source: local dev DB `keyif_mobile` (Docker `keyif-postgres-1`, schema = M7/M8 branches).
Target: live DB on the ai-server (`keyif-prod-postgres-1`, schema = `main` e1190a9).

| Data | Rows (2026-10-22) | Notes |
| --- | --- | --- |
| `users` row of `ulascete12@hotmail.com` | 1 | id, email, password hash (argon2), role END_USER, name, locale, onboarding flags |
| `user_consents` | 4 | drop the M8-only column `text_version` |
| `rooms` (not deleted) | 9 | drop M7/M8-only `capture_report`, `capture_status`; 3 soft-deleted rooms are not copied |
| `room_openings` of those rooms | n | columns that exist on `main` only |
| `designs` (not deleted) | 9 | 8 placed items in total |

Not copied: refresh/user tokens (sessions), subscriptions (re-created from the live plan), interaction
events, inquiry threads, deleted rows, other users.

## Preconditions

1. Live DB has plans, categories and the catalogue (seed of catalog-v2, ClickUp z8tj1hpghp) — the user
   needs a `user_subscriptions` row on the live `user_free` plan, and design items refer to products.
2. Manual backup on the live stack (`backup` service, `backups/keyif-…sql.gz` in `renoda-backups`) taken
   and listed just before the import.
3. No account with this email exists on live (checked read-only; if it exists, stop and ask).

## Steps

1. **Export (local, read-only):** a script reads the rows above and writes one JSON file in the
   scratchpad. Only columns that exist on `main` (checked against `origin/main:apps/api/prisma/schema.prisma`).
2. **Validate:** every `rooms.document` and `designs.scene` is parsed with `main`'s
   `@keyif/scene-schema` (worktree `keyif-catalog-v2`, which tracks `main`). Unknown M8 fields are stripped
   with the schema's own parser; a room or design that does not parse is reported, not imported.
3. **Map products:** design items reference product ids. Each id is mapped to its slug locally and to
   the live product with the same slug; items without a live match are removed and listed in the report
   (expected: the two `spike-sofa-*` dev models and seed products renamed by catalog-v2).
4. **Generate SQL:** one transaction, `INSERT … ON CONFLICT (id) DO NOTHING` for user, consents, rooms,
   openings, designs (ids preserved), plus a subscription on the live `user_free` plan; thumbnails
   cleared (they point to the local bucket and are regenerated on next save).
5. **Transfer:** the SQL file goes to the ai-server via the owner's SSH session (`scp`), runs with
   `docker exec -i keyif-prod-postgres-1 psql -U keyif -d keyif -v ON_ERROR_STOP=1 --single-transaction`,
   then the file is deleted on both machines (it contains a password hash and personal data).
6. **Verify:** row counts on live match the report; the owner signs in on renoda.app with his existing
   local password and opens two rooms and two designs in the editor.

## Privacy and safety

- Only the owner's own data, at his request. Password hash is copied as is (argon2), never printed;
  logs show counts only.
- No writes to the local DB. No API e2e or migrations anywhere.
- Rollback: the transaction either applies fully or not at all; after the fact, delete by the imported
  ids (listed in the report) or restore the pre-import backup.

## Architect review (2026-10-23) — required changes, adopted

1. `updated_at` has no DB default and ids are Prisma-generated: every INSERT sets `updated_at`; the new
   `user_subscriptions` row gets `gen_random_uuid()` (precedent: migration 20260930120100_vendor_members).
2. Write the value returned by `main`'s zod parser (unknown keys dropped there); a document whose M8 field
   changes the type/enum of an existing key fails parsing and is reported, not imported. Check
   `scene.roomId == designs.room_id` (designs.service.ts:115).
3. Removing an unmapped product also removes SURFACE items with that `parentItemId` and its
   `lighting.fixtureItemId` / `lighting.fixtures[].itemId`; recompute `item_count`.
4. Map `variantId` by product slug + variant name (else `null`); set `assetVersion` to the live product's
   current version.
5. Copy only designs whose room is copied (FK on `room_id`).
6. Build `room_openings` from the parsed `document.openings` (id = opening id, columns as rooms.service.ts
   does); `floor_polygon`/`ceiling_height` equal the parsed document.
7. `thumbnail_url = NULL` (main never writes it; no "regenerated" claim); clear local
   `capturedObjects[].textureUrl`.
8. Plain `INSERT` (no `ON CONFLICT DO NOTHING`); inside the transaction compare inserted counts with the
   report and `RAISE` on mismatch.

Confirmed: argon2id hash is portable (no pepper); subscription as signup does (default END_USER plan,
`ai_allowance_remaining = plan.ai_allowance`); consent enum PRIVACY/CAPTURE/CAMERA/MARKETING; no id or
template collisions; email check required. Also: check live `room_quota`/`design_quota` (9/9); leave
`placeCount` and interaction events alone; copy user columns from an allowlist, email lowercased; dry run
on a local main-schema DB (not `keyif_mobile`) and open every design via `GET /designs/:id`; SQL file
mode 0600, deleted on both machines, report counts only.

## Open questions

- Q1: Import before or after the catalog-v2 seed? (Recommended: after — product mapping and the plan
  depend on it.)

## Implementation and local verification (2026-10-24)

This implementation executes the local dry run only. No live host, DB or R2 was
accessed; no source DB writes, commit or push were performed.

- Created a new detached `keyif-ops-main` worktree at main
  `e1190a9fed86f106e1cef473878ada9d5be94017`. Frozen-lockfile install reused all
  dependencies from cache (1742 packages; zero downloads). Built main's scene
  packages and generated its Prisma client. The new worktree remains clean.
- Created only local `keyif_ops_import` and deployed all **22 main migrations**.
  Main's unmodified seed ran against that DB only, using the new isolated local
  `keyif-ops-import` bucket. The local service is S3-compatible RustFS
  (`keyif-s3-1`); no existing application/catalogue bucket was written.
  Seed requires a HEAD 404 before creating the bucket and stops if it exists.
- Added `tools/ops/owner-import/{core.mts,cli.mts,core.test.mts,README.md}`.
  Source export uses an explicit column allowlist and both connection-level and
  repeatable-read transaction-level READ ONLY guards. The main parser's returned
  values are preserved. Documents/scenes are never logged. Imported openings,
  floor polygon and ceiling height derive from parsed documents; thumbnails clear.
- Target snapshot was read-only: **45 products, 31 variants**. Mapping resolves
  source product IDs by slug and variants by their own product's slug/name, sets
  current asset versions, removes unmapped products plus transitive SURFACE children
  and dangling lighting references, and recomputes item counts.
- Generated plain INSERT SQL with explicit updated_at on users/rooms/designs,
  one default END_USER plan check, email-exists guard, gen_random_uuid subscription
  ID and plan-derived AI allowance. No ON CONFLICT clauses or copied subscriptions.
  Six post-insert owner-scoped count checks raise on mismatch. SQL also rejects
  any current_database other than `keyif_ops_import`. Local psql applied it with
  ON_ERROR_STOP and --single-transaction; **one transaction completed**.
- Verification re-read all designs through main's actual `DesignsService.get`
  (the GET parse/evaluate path), with a read-only Prisma target connection. This
  includes RoomDocument/SceneDocument parsing, current validated asset bounds and
  heightMap, geometricSize/validateScene and summarizeCost with variant priceDelta.
  No API login/session, interaction event or product placeCount update was invoked.

Numeric results:

| Stage / data | Result |
|---|---:|
| Exported owner users | 1 |
| User consents | 4 |
| Rooms parsed/imported | 9 / 9 |
| Room openings rebuilt/imported | 21 |
| Designs parsed/imported | 9 / 9 |
| Designs skipped (schema, room mismatch or missing room) | 0 |
| Captured texture URLs cleared | 0 present |
| Placed items before mapping | 8 |
| Placed items retained | 3 |
| Removed: target catalogue slug missing | 5 |
| Removed: missing source product / SURFACE cascade | 0 / 0 |
| Variant mappings / clears | 0 / 0 (no referenced variants) |
| Lighting references removed | 0 |
| New subscription / AI allowance remaining | 1 / 0 |
| Main GET-path evaluations succeeded / failed | 9 / 0 |
| Geometrically blocked designs / warnings | 0 / 5 |

The local seed's default END_USER plan allows **1 room and 1 design**. Imported
counts are **9 rooms and 9 designs**, exceeding each quota by **8**. This was
reported, not enforced, as requested. These are local seed quota values, not a
claim about live plan configuration.

Verification: **15/15 focused synthetic unit tests passed**, independently rerun by
the reviewer. Coverage includes schema stripping/type rejection, dependent design
skips, ownership and duplicate-ID guards, rebuilt openings, variants, transitive
SURFACE/lighting cleanup, SQL quoting/delimiter safety, strict DB/plan/email/count
guards and missing timestamps. Architect review and independent security/code
review completed; the seed bucket-existence finding was fixed and re-reviewed.
Formatting and `git diff --check` passed. No real source payload was read by reviewers.

Scratch permissions were verified: directory **0700**, every file **0600**.
Generated `import.sql` was deleted after successful verification; it was never
transferred to another machine. Protected JSON artifacts and logs remain under
`/private/tmp/keyif-ops-import` for owner-controlled review, outside Git.
Manual editor/browser checks and any live backup/import remain outside this run.


## R2 — Explicit plan code for the imported owner account (2026-10-24)

### Decision

The owner has 9 rooms and 9 designs; the default `user_free` plan allows 1 room and
1 design. The owner authorised assigning `user_premium_annual` (seed: 10 rooms,
30 designs, capture and AI enabled) to the imported account. The app's existing
`POST /users/me/plan` → `EntitlementsService.switchUserPlan` cancels active
subscriptions and creates one on the chosen END_USER plan; the import produces
exactly the state that switch would produce.

### Implementation notes

- **`snapshot` stage** reads `KEYIF_IMPORT_PLAN_CODE` from the environment. If set,
  it must match `^[a-z0-9_]{1,64}$`; the plan is selected by `code` and
  `audience = 'END_USER'` with a parameterised query. If unset, existing default-plan
  behaviour is preserved (single `is_default` END_USER plan, or `DefaultPlanAmbiguous`).
  `CatalogSnapshot.plan` now includes `code` and `source: 'default' | 'explicit'`.
- **SQL generation** branches on `source`. Explicit: `SELECT … INTO STRICT … WHERE
  id = <id> AND code = <code> AND audience = 'END_USER'` (no `is_default`). Default:
  unchanged (ambiguity check + `is_default` predicate).
- **Quota report** now includes the plan code.
- **`verify`** additionally asserts the subscription's plan code matches the snapshot
  plan code (`VerifyPlanMismatch`).
- Subscription insert unchanged: `gen_random_uuid()`, `ACTIVE`, `expires_at NULL`,
  allowance = plan allowance.
- No `ON CONFLICT`. The `apply` regenerate-and-compare still detects any change.
- Four new tests: explicit plan SQL shape, default plan SQL byte-identity, plan code
  validator rejection, quota computation against explicit plan.


### Local dry run with explicit plan (2026-10-24)

Re-ran the full pipeline against `keyif_ops_import` with
`KEYIF_IMPORT_PLAN_CODE=user_premium_annual`. Source: `keyif_mobile` (read-only).

| Stage / data | Result |
|---|---:|
| Plan code | `user_premium_annual` |
| Plan source | `explicit` |
| Room quota | 10 |
| Design quota | 30 |
| AI allowance | 600 |
| Rooms imported | 9 |
| `rooms_over_quota` | 0 |
| Designs imported | 9 |
| `designs_over_quota` | 0 |
| Placed items retained / removed | 3 / 5 |
| Apply transactions | 1 |
| Verify: all counts match | ✓ |
| Verify: allowance match | ✓ |
| Verify: plan code match | ✓ |
| Designs evaluated / failed | 9 / 0 |
| Geometrically blocked / issues | 0 / 5 |


### Review fixes (2026-10-24)

Closed the three test-adequacy gaps found during independent review:
1. `parsePlanCode` extracted to pure `core.mts` and tested directly with valid, empty,
   quote, semicolon, uppercase, 65-character and unicode inputs. `cli.mts` calls it.
2. Default SQL verified byte-for-byte against the pre-R2 golden SQL fixture from git
   `47fc97e` (sha256 `74cc4f7cb837e953f8c2e78446fdd122b552d7aa7d223dd1924722a7ddf7bb71`).
3. Quota arithmetic extracted to pure `computeQuota` in `core.mts`, invoked by `build()`,
   and tested for explicit plan, default plan, null (unlimited) quotas and exceeded quotas.
