# M9-4 P3 server half: independent code review of 0e0c3d74 (2026-11-14)

Branch `feature/m9-5-editor`. Contract: `M9-4-P3-surface-lights-spec.md` rev 2 + `M9-4-P3-architect-review.md`. Read-only review. Checks run: api vitest (detection-summary, decisions, admin-users-features, rooms.service specs) 121/121 pass; worker `src/room-match` 209 pass, 1 skipped; `tsc --noEmit` clean in api and worker. The e2e and `room-match.db-check.ts` were NOT run (no Postgres): the raw `UPDATE ... ::jsonb`, the CHECK and the grant are unverified against a real database.

**Verdict: no BLOCK. 6 SHOULD, 9 NIT.** The capture path is well built: every drop is a counted return, no 400, the raw SQL is parameterised, the jsonb size arithmetic holds, the geometry matches the phone. The real risks are one transaction-pool hazard, a retention residue, the product pool of `decoration`, and a half-applied role file.

## Verified sound (so you can skip it)
- Drop-and-count: `storeDetectionSummary` (`rooms.service.ts:336-345`) has no throw path other than a DB error that would abort the transaction anyway. `summaryGate` catches; `resolveDetectionSummary` uses `safeParse` and never throws; every id/key written is a UUID or a known constant, so `\u0000` (jsonb rejects it) cannot occur.
- Size guard: stored text <= 16 000 vs CHECK 16 384; `jsonbTextBytes` over-counts (it also counts `:` `,` inside strings), never under-counts. The real maximum is about 6 KB, so the CHECK cannot fire.
- Index remap: `created.room.document.capturedObjects` keeps payload order (`buildDocument` maps in order, `view()` parses in order); strip-vs-consent race degrades to `index_mismatch`.
- Carrier geometry: phone `footprintDistance`/`carrierLink` (`surfaceLane.ts:99-154`) uses `lx = dx c - dz s`, width along x, depth along z; the server check (`detection-summary.ts:50-51`) uses the same axes, and 15 cm overhang > the phone's 10 cm link tolerance, so no legitimate link is dropped.
- Gates: `isCurrent` (not `allows`) inside `tx`, `ROOM_MATCH_ENABLED` + `isFlagged` via the enqueuer, no enqueuer = drop. Raw SQL in `rooms.service.ts:344` and `admin-users.controller.ts:327` is tagged-template parameterised; `rooms.user_id` is text.
- Migration vs `schema.prisma`: `JSONB NULL` = `Json? @map("detection_summary")`; timestamp sorts last. Copy path: `persistDocument` writes named fields only, so a copy has NULL. `remove()` and account deletion use `Prisma.DbNull`.
- Decisions: `s-` + 36 = 38 chars matches `[\w-]{1,64}`; `out.has` skip; `answered` refused (empty answer set); Map keys, so no prototype issue.
- Worker: separate summary read, only 42501/42703/42P01 degrade, others retry (infrastructure); no `detection` key when no summary (proposal untouched); size guard order objects, openings, surface; surface dropped first; output deterministic (score rounded to 4 decimals, then product id).

## SHOULD

**S1. `summaryGate` acquires a second pool connection inside the capture transaction.**
`rooms.service.ts:338` -> `room-match-enqueuer.ts` `summaryGate` -> `DetectorAccountGate.isFlagged` -> `this.prisma.user.findUnique` (not `tx`), while `createCapture` holds an interactive transaction (`rooms.service.ts:263`, default 5 s timeout). Every other call in this function passes `tx` on purpose. Under load (all pooled connections held by capture transactions, each waiting for one more) the wait ends in a pool timeout or a transaction timeout, and the capture FAILS, which the contract forbids. It also lengthens the transaction by two round trips.
Fix: decide the gate before the transaction. In `createCapture` (and the home capture caller) compute `const gate = dto.detectionSummary != null ? await this.matcher?.summaryGate(userId) ?? 'no_matcher' : null` before `$transaction`, pass the result into `createCaptureInTx` via `options`, and keep only `isCurrent(..., tx)` inside. Test: a `summaryGate` mock that records whether it ran before `$transaction`.

**S2. Retention residue: `room_match_runs.proposal.surface[]` outlives the nulled column.**
`admin-users.controller.ts:327-335` and `account-deletion.service.ts:169` null `rooms.detection_summary`, but the same data (item sizes, `carrierId`, carrier-local `local`) is copied into the proposal of every SIZE run, and `dropPhotoRunsWithoutCrops` (`room-match-enqueuer.ts:121-128`) deletes PHOTO runs only ("SIZE runs hold geometry only and stay"; that is no longer true). After a ROOM_DETECTOR removal the lane data stays in READY/PARTIAL SIZE runs; after the account-deletion soft delete it stays up to 30 days (runs only cascade at the hard delete).
Fix: in both places, in the same transaction, `UPDATE room_match_runs SET proposal = proposal - 'surface' WHERE user_id = ${id} AND proposal ->> 'surface' IS NOT NULL` (or delete the user's runs, as `dropRoomRuns` does for one room), and clear `room_match_design_state` `s-` keys the same way. Add one assertion per spec. Owner L7 (boxes stay) does not cover this: it is new P3 data the spec says is cleared.

**S3. The `decoration` pool contains the sibling subtrees of other lane classes and bedding.**
`laneSlugs('decor')` = `dekorasyon` plus ALL descendants (`core/surface.ts:56-67`, used by `engine.ts` load and `lanePool` `surface.ts:95`). `kirlent` is a child of `dekorasyon` (migration `20261024090000_catalog_kirlent_leaf`), and the cv2.2.2 tree adds `yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye` under it. A 20x20 cm decoration item therefore gets cushions, duvets and blankets as "Yaklasik" candidates; a size-only score cannot tell them apart. (Spec S2 "yastik slug absent" is also stale.)
Fix: for class `decoration`, subtract the descendants of `kirlent`, `yastik`, `yorgan-nevresim`, `yatak-ortusu`, `battaniye` (and any other lane slug) from the slug set in `laneSlugs`/`lanePool`; add a unit test with a `kirlent` product in a `dekorasyon` pool. Also consider loading products of the whole `dekorasyon` tree plus colours per run (`catalogue.ts` `COLOUR_SQL`) only when a decoration item exists (it already is; keep it that way after the subtraction).

**S4. `infra/matcher-db-role.sql` is not transactional: applying it before the migration leaves a half-revoked role.**
Line 25 `REVOKE ALL ON ALL TABLES` runs, line 34 `GRANT SELECT (detection_summary)` fails (column absent, `ON_ERROR_STOP`), and every later grant (crops, catalogue, proxy templates) is never applied. The matcher then fails every run with 42501 on the catalogue, which `run.ts` does NOT degrade. The comment documents the order but a slip costs all runs, not just the lane.
Fix: move the grant to the last statement of the file, or wrap it: `DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='rooms' AND column_name='detection_summary') THEN GRANT SELECT (detection_summary) ON rooms TO keyif_matcher; ELSE RAISE NOTICE 'detection_summary missing: apply the API migration, then re-run'; END IF; END $$;` The startup probe already reports the missing grant.

**S5. Spec contradiction, resolved in code but not in the spec: a missing grant ends EVERY run PARTIAL, summary or not.**
Spec section 7 says "a run with the grant missing on a room with no summary still ends READY"; that cannot be implemented (a column-privilege error fires before the row can say NULL). `run.ts:135-148` + `engine.ts:241` correctly end PARTIAL and the test (`engine.test.ts` "could not be read") pins it. Fix: change spec section 3/7 to "ends PARTIAL for every room until the grant is applied (web shows the generic partial note, objects intact)"; log the per-run warn once per worker process (`run.ts:142`), it repeats for every job otherwise.

**S6. Tests that cannot fail or never reach the thing they name.**
- `surface.test.ts:154` "caps at 30 entries" builds 20 candidate-class items and asserts 20. The schema limits candidate classes to 6+6+4+3+1 = 20, so `MAX_SURFACE_PROPOSALS = 30` (`surface.ts:11,119`) is unreachable; either drop the constant or test it with a hand-built over-limit summary (bypass `DetectionSummarySchema.parse`).
- `room-match-decisions.spec.ts:154` asserts `64 + 64 + 30 <= 256`, pure arithmetic. Replace with `mergeEntries` over 158 real keys returning non-null and 257 returning null.
- `resolveDetectionSummary` `too_large` (`detection-summary.ts:65`) has no test and no reachable input (max about 6 KB): fine as a guard, but pin it by lowering `STORED_TEXT_MAX_BYTES` via a parameter, or delete it. The e2e "oversized" case (`room-match.e2e.ts` `tooMany`, 7 cushions) is the class-limit `malformed` path, not size.
- `rooms.service.spec.ts` stores through a mock; nothing proves `${json}::jsonb` binds. The only real check is the unrun `room-match.db-check.ts`/e2e: run both before the deploy.

## NIT
1. `detection-summary.ts:19,60`: a size that rounds to 0 mm fails the stored-form parse and drops the WHOLE summary as `malformed`; drop only that item (filter rows after `mm`), or accept (phone never sends it).
2. `detection-summary.ts:57-58`: `linked`/`unlinked` are returned but never counted. Add `consentState.count('detection_summary_unlinked', ..., n)` so a geometry regression is visible.
3. `detectionSummary.ts` (shared schema, `summary()` refine): no unique-id check across rows; the worker dedupes (`surface.ts:119`) but the API stores duplicates. Add a `new Set(ids).size` refine.
4. `surface.ts:137`: `NO_PRODUCT` is used both for an empty pool and for "pool exists, nothing within 50 % size"; the web will say "no product" for both. Consider `NO_SIZE_MATCH`, or leave and word the text accordingly.
5. Migration line 9: `ADD CONSTRAINT ... CHECK` without `NOT VALID` takes ACCESS EXCLUSIVE and scans `rooms`; harmless on an all-NULL new column, but `NOT VALID` + `VALIDATE CONSTRAINT` is the zero-surprise pattern.
6. Flag-removal race: a capture that read `isFlagged = true` and commits after the admin purge (`admin-users.controller.ts:327`) leaves a summary on a de-flagged account. Worker could skip lane proposals unless the owner is still flagged (needs a users grant: probably not worth it); note it.
7. `room-match.e2e.ts:222` compares `updated_at` with the response value; any capture-check job touching the row between POST and SELECT makes it flaky. Assert `>=` or read before the worker starts.
8. `packages/api-client/src/schema.d.ts` +601 lines: the file was stale (11 `match-calibration` routes added, the AI `ProposeDto` replaced by the matcher's). Correct for this branch, but run web and mobile typecheck, which this commit does not mention.
9. Open question (spec L3): a DETECTOR `lighting.table_lamp` object already reaches the matcher as a `replace` entry, and a lane `table_lamp` item can describe the same lamp. If B2 guarantees lane clusters never become `det:` objects, say so in `surface.ts` header; if not, the sheet would show two rows for one lamp.

## Next steps
Fix S1 and S2 (privacy/contract), S3 and S4 (correctness of the product pool and of the deploy), reconcile S5 in the spec, then run `apps/api/test/room-match.e2e.ts` and `apps/worker/test/room-match.db-check.ts` against a real Postgres before anything is deployed.
