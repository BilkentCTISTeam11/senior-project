# CV3-01a-1 — Code review (stable wall ids)

Reviewer: independent code reviewer sub-agent (Claude), 2026-10-30. Read-only review of
`git diff ac93b18..262e42e` (59ea4b0, 7e0beb9, 8c64b32, 262e42e) on `feature/cv3-01a` against
[CV3-01a-contracts.md](CV3-01a-contracts.md) §3 (Part A) and §11.
Focus: `packages/scene-schema`, `packages/scene-engine/src/wallIds.ts`, the worker backfill CLI, `apps/web`
(DimensionsTab, StructuresTab). The API service was read for context only; API, web and security reviewers cover it.

## Verdict: APPROVE WITH CHANGES

The pure rules are correct and match the spec. I checked by hand and with probes:

- Rule 3 runs in the stored frame. `buildDocument` passes the normalised polygon to `wallIdsFor` before
  re-anchoring (`rooms.service.ts` ~584), and the old polygon is the stored one.
- Carry by index needs: equal vertex count, a strict minimum at shift 0 (a tie does not carry), and every edge
  within 45°. Otherwise only edges whose two endpoints are unchanged (±1 mm) keep their id.
- The topology helpers are correct, including wrap-around: `deleteVertex(0)` and `collapseWall(n−1)` were traced
  by hand and are also covered by the property tests.
- `resolveWall` keys interior faces exactly like `validation.ts:306-310`.
- `roomCaptureFingerprint` drops `walls`. `captureFingerprint` filters `undefined`, so a room with no `walls` key
  and a room with `walls: undefined` give the same fingerprint.

The tests would fail on the old behaviour:

- Naive index carry fails the cyclic-shift test (`wallIds.test.ts:108`).
- The old (minX, minZ) rebuild fails both DimensionsTab regression rows.
- Counting every structure, not only interior walls, when keying faces fails the resolveWall test: the column sits
  before the interior wall in the list.

No blocker for a local commit. The backfill needs a real-database check (finding 1) before any live run.

## Checks run (actual output)

| Command | Result |
|---|---|
| `pnpm --filter @keyif/scene-schema test` | 10 files, 148 tests passed |
| `pnpm --filter @keyif/scene-engine test` | 37 files, 645 tests passed |
| `pnpm --filter @keyif/worker exec vitest run src/wall-ids-backfill.test.ts` | 9 passed |
| `pnpm --filter @keyif/web exec vitest run src/editor/sheets/DimensionsTab.test.tsx` | 11 passed |
| `pnpm --filter @keyif/api exec vitest run src/rooms/rooms.wall-ids.spec.ts src/sharing/sharing.views.spec.ts src/bootstrap/roomTemplates.spec.ts` | 3 files, 24 passed |
| `typecheck` for scene-schema, scene-engine, worker, web, mobile | clean |
| Scratch probe of `reconcileWallIds` (not committed) | Square shrunk to its centre, north wall moved 8 m, thin room shrunk 10→1 m, triangle scaled: all carry. Old-client (minX, minZ) rebuild of a rectangle stored from (4,0): only the unchanged west wall keeps its id. Duplicate vertex, unchanged polygon: all kept through the fallback. Regular octagon turned by half a step (a tie): all minted. |

Not run: API e2e (`room-wall-ids.e2e.ts`) and any real-database run of the backfill. No local Postgres client was
available to this reviewer.

## Findings

### 1. MAJOR — The backfill SQL never runs against Postgres, but §11 asks for it
`apps/worker/src/wall-ids-backfill.test.ts:45-83` only stubs `db.query` and checks the SQL strings. §11 asks for
"backfill dry-run, CAS, templates skipped (e2e DB only)". Several details are only proven by a real database:

- `updated_at::text` → `$3::timestamp` round trip (`wall-ids-backfill.ts:50,59`). This is correct only for
  Prisma's default `timestamp(3)`. With `timestamptz`, every row would silently count as "skipped".
- `jsonb_set(document, '{walls}', …)` must create the missing key.
- The `document ? 'walls'` operator must pass through `pg` unchanged.
- The `+ interval '1 millisecond'` bump.

**Fix:** add `apps/worker/test/wall-ids-backfill.db-check.ts`, following the existing `*.db-check.ts` scripts,
against the e2e database only. Seed these rooms:

- a legacy room
- a template
- a deleted room
- a room that already has `walls`
- a document that fails the schema

Then assert:

- A dry run writes nothing.
- `--apply` writes ids only to the legacy room, one per edge, unique, with `updated_at` = old + 1 ms.
- A row whose `updated_at` changes between the select and the update is skipped.
- A second run updates 0 rows.

Record the run as evidence before the live backfill.

### 2. MINOR — The backfill never pages past rows it cannot fix
`WALL_IDS_SELECT_SQL` is `ORDER BY id LIMIT $1` with no cursor (`wall-ids-backfill.ts:50-52`). Invalid documents and
lost compare-and-set rows stay eligible, so they come back at the head of every run. With 200 or more permanently
invalid rows, the default `--limit 200` never progresses. The dry run also never reports the total number of rooms
still to do.

**Fix:** either page with keyset (`AND id > $2`, looping until a page returns fewer than `limit` rows), or add
`--after <id>`. Also print `SELECT count(*)` of eligible rooms in the dry run.

### 3. MINOR — `mintWallId` has no fallback when `crypto.randomUUID` is missing
`wallIds.ts:11` calls `globalThis.crypto.randomUUID()` with no guard. The web code already uses a guarded fallback
for this (`StructuresTab.tsx:34-38`, `editor.store.ts:928`). `randomUUID` is missing in two places that matter:

- Hermes. `apps/mobile` has no `expo-crypto` or `react-native-get-random-values` polyfill.
- Non-secure browser contexts, such as phone testing over `http://<LAN-IP>:5273`.

`splitWall` and `insertVertex` default to this generator, so the first split there throws a `TypeError`. Node 22 or
newer (API, worker) is fine.

**Fix:** guard it and fall back to a pattern-safe id, e.g.
`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`. A non-crypto id is safe here because rule 2
re-mints every sent id that is not already a wall of the room. Alternatively, make `mint` a required argument of the
topology helpers.

### 4. MINOR — The StructuresTab id-follow change has no test
`StructuresTab.tsx:147-153` now follows the server-minted id of a newly saved card. There is no StructuresTab test
file at all. The logic picks the first structure id in the response that was not in `saved`. That is right while one
new card is saved per request, but nothing pins it.

**Fix:** add a test. Add a wall card, then have the mocked PATCH return the structure under a different id. Assert
that the success status and `activeStructureId` follow the new id and that the draft is gone. Add a one-line
comment stating the one-new-card-per-save assumption.

### 5. MINOR — Rename and retype don't mint missing ids, but rule 8 says every room write does
The rename fast path (`rooms.service.ts:206-219`) and captured-object retype (`:330-360`) leave a room without ids
unchanged. Rule 8 says "Any other room write also mints missing ids". The code's choice is the better one: renames
must work on legacy documents and must not rebuild them, and the ensure endpoint and backfill cover these rooms.

**Fix:** keep the code and amend the rule 8 text to "any write that rebuilds the document (update via
`buildDocument`)". That way the spec and code agree for 01a-2 and P3.

### 6. MINOR — `resolveWall` returns a positional, short-lived index for interior faces
`wallIds.ts:230-234` returns `index = -1000 - 2k` (or `-1001 - 2k`), where `k` is the wall's position among the
`WALL` structures. Deleting an earlier interior wall changes it. This matches `validation.ts:306-310`, so the choice
is acceptable. But a CV3-03 caller could easily store it.

**Fix:** extend the doc comment: "for interior faces `index` is only valid for this room snapshot; store
`{structureId, side}`, never the index". Optionally return `index: null` for interior refs if 03 does not need it.

### 7. MINOR (test gaps; cheap) — Three of the flagged choices are not pinned
`wallIds.test.ts` does not pin:

- **Tie → no carry.** Add a regular octagon turned by half a step: all ids minted.
- **Exactly 45°.** Add one edge at exactly 45°: it carries, because the check is inclusive.
- **The 1 mm boundary with mm-rounded inputs.** `:158` uses `4.0021`. A value of `4.002`, which `round` can
  actually produce, pins `SAME_POINT` more tightly.

### 8. MINOR (nits)
- `DimensionsTab.tsx:102-110`: `resizeRectangle` keeps the stored winding, while the old code re-normalised.
  This is safe because every stored room goes through `buildDocument` (CCW); templates are copied through it too.
  But a legacy clockwise room with walls would now get `POLYGON_WINDING` instead of a silent fix. Consider a
  one-line comment stating the invariant.
- `WALL_ID_PATTERN` accepts `__proto__`. That is harmless today: the server only mints UUIDs, and kept ids must
  already exist. CV3 code that later uses wall ids as object keys should use `Map` or `Object.create(null)`.
- `wall-ids-backfill.ts:96-101` prints two nearly identical summary lines; one is enough.
- `edgeVector` (`wallIds.ts:101`) repeats part of `wallsOf`. It is fine to keep, since it avoids normalising.

## Judgement on the implementer's flagged choices

| Choice | Judgement |
|---|---|
| Tie-breaking of cyclic shifts (any tie → no carry) | **Correct, conservative.** Reading "minimum-displacement shift is 0" as a strict minimum is the safe interpretation. A tie falls to the unchanged-edge rule, which loses ids but never moves them. Pin it with a test (F7). |
| ±1 mm per coordinate | **Acceptable.** Inputs are mm-rounded, so this only differs from a Euclidean check for a 1 mm × 1 mm diagonal move (1.41 mm counted as unchanged). The `+1e-9` slack correctly absorbs float noise from re-anchoring. |
| Directional unchanged-edge match (reversed ring mints all) | **Correct.** `reconcileWallIds` only ever sees CCW rings: `buildDocument` normalises, and rule 4 returns 400 for a clockwise update on any room with ids or wall-keyed data. Matching reversed edges would only matter for a clockwise input that cannot reach this code. |
| Rename/retype not minting | **Correct behaviour, but the spec wording disagrees** (F5). Amend rule 8. |
| Backfill moves `updated_at` by +1 ms | **Acceptable.** The compare-and-set still fails for any concurrent reader that holds the old value (`timestamp(3)` and JS ms precision match), so open editors get `ROOM_CHANGED`, and the "my rooms" order is kept. Prove it on a real database (F1). |
| `deleteVertex` keeps wall v−1's id | **Correct per rule 6.** Vertex v sits between edges i = v−1 and i+1 = v. The merged edge keeps edge i's id and edge i+1's id is retired. Verified for v = 0: the merged edge is the new last edge and holds `walls[n−1]`. |
| Default generator `globalThis.crypto.randomUUID` | **Change** (F3): add the guarded fallback already used in the web code. |
| `resolveWall` negative index for interior faces | **Acceptable**, as it is consistent with `validation.ts`. Document that the index is transient (F6). |

## What is good
- `reconcileWallIds` is small, pure and injectable (`mint`). Separating the `sentIds`, legacy, carry and fallback
  branches makes rule 3 easy to audit.
- The topology property tests use a seeded PRNG and check four things: well-formed output, minted/retired
  bookkeeping, untouched neighbours, and that the server keeps every surviving id when the edit's ids are sent.
- The DimensionsTab fix is minimal and its regression test uses the exact capture start/reversal case from §3.2.
- The `wallIds` guard in DimensionsTab (`room.walls?.length === floorPolygon.length`) satisfies rule 12, and a test
  pins it.
- The backfill skips documents that fail the schema instead of failing the whole run, and never prints DB
  credentials (tested).
