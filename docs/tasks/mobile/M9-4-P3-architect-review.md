# M9-4 P3 surface items and lights: architect review (spec rev 1, 2026-11-14)

Reviewer: independent architect sub-agent, read-only, branch `feature/m9-5-editor` @ 31f07499. Every claim checked against the code.

**Verdict: APPROVE WITH CHANGES.** 1 BLOCK, 11 SHOULD, 8 NIT. The column design (outside `document`) is right; the DTO caps and
error behaviour would break real capture saves, and several lifecycle and deploy claims don't match the code.

## Column vs `rooms.document` (Q1): the column is right
- `RoomDocumentSchema` is parsed on every read (`rooms.service.ts:1379`, `copyDocument` `:1024`, worker `run.ts:77`). Adding a key there
  would touch the schema version, the share view, designs and the room PATCH round trip. Putting it in `document` would also change
  `md5(document::text)` (`db.ts:33`), so every room PATCH would have to carry the summary. A column avoids all of this. `view()`
  (`:1388-1405`) and `toPublicRoom` (`sharing.views.ts:20`) list their fields explicitly, so nothing leaks into responses. The capture worker
  writes only `capture_status, capture_report` (`room-capture.ts:67`). `copyDocument` (share-invite accept, `sharing.service.ts:373`) goes
  through `persistDocument` (`:1042`), which writes only named fields, so a copy correctly gets NULL. Design `duplicate`
  (`designs.service.ts:617`) reuses the same room. I found no user data-export path (only the admin calibration label export, which reads
  labels, not rooms).
- Summary immutability holds: `update()` only translates (re-anchoring with `originShift`), keeps ids (`:1291`), and retype keeps the id
  and `rawCategory`. Carrier-local offsets therefore stay valid. Deleted carriers and retyped or hidden carriers are covered by worker
  checks (SHOULD 6).
- Paths that must handle the column: `createCaptureInTx` (write); `remove()` and account deletion (SHOULD 3); ROOM_DETECTOR flag
  removal (`admin-users.controller.ts:311`, SHOULD 3); `copyDocument` (must NOT copy it; add a test pin). The home move and `update` need
  nothing.

## BLOCK

**B1. The DTO caps reject real phone payloads, and any violation fails the whole scan save.** Spec section 2 allows `items[0..4]` and
40 items. The phone allows 6 items for `decoration` and `cushion` (`apps/mobile/src/capture/detectorClasses.ts:103-106`; 10 lane
classes, at most 30 items in total; `surfaceLane.ts:41-48`). A cushion row with 5-6 items is valid on the phone and would get a 400 under
the global `whitelist + forbidNonWhitelisted` pipe (`main.ts:33-34`). The capture path also has an explicit rule that a detection never
fails a scan (`rooms.service.ts:298-301`, M9-2 section 4.2), and a 400 `VALIDATION_FAILED` here breaks it.
Fix: copy the repo's `raisedAreas`/`structures` pattern. Declare `@Allow() detectionSummary?: unknown` (`room.dto.ts:565-583`).
Parse it in the service with a zod schema shared in `scene-schema` or `@keyif/jobs`, using the per-class item limits from the lane table
(mirror `DETECTOR_SURFACE_LANE_CLASSES`, at most 30 items and 12 rows), a key that must equal the class's key, and a `JSON.stringify`
length of at most 16 384. When the summary is malformed or too large, drop it and count `detection_summary_dropped`; never answer 400. Add a
parity test against the mobile table.

## SHOULD

1. **Consent gate semantics.** `consentState.allows()` returns true whenever enforcement is off (`consent-state.service.ts:42-47`;
   `DETECTOR_CONSENT_ENFORCED` is optional, `env.schema.ts:44`). The summary would then be stored with no DETECTOR row at all, which
   contradicts "only with the DETECTOR consent" (B1 spec section 4). Fix: for this new data class use `isCurrent(userId,'DETECTOR',tx)`.
   Also drop the summary when `ROOM_MATCH_ENABLED` is false (`env.schema.ts:75`): nothing reads it then, so storing it breaks
   minimisation.
2. **The ROOM_DETECTOR check has no mechanism.** `RoomsService` does not inject `DetectorAccountGate` (`rooms.service.ts:156-169`). Only
   the optional `RoomMatchEnqueuer` has it (`room-match-enqueuer.ts:42`). Fix: inject the gate (watch for a module cycle) and call
   `isFlagged(userId)`, or add `matcher.acceptsSummary(userId)`. With no enqueuer present, drop the summary.
3. **Retention claim is false.** "The room is hard-deleted with its row" is not what happens: `remove()` soft-deletes (`:941`) and no
   sweep ever hard-deletes individually deleted rooms. Crops and runs, by contrast, are purged at once (`:946-948`). Account deletion
   also soft-deletes for 30 days (`account-deletion.service.ts:169`). Fix: set `detection_summary = NULL` in the `remove()`
   transaction, in the account-deletion soft delete, and in the ROOM_DETECTOR flag-removal purge (test-account data, owner Q3 a). P10
   (boxes stay after DETECTOR withdrawal) can stand for the withdrawal case, but say so explicitly.
4. **Use `octet_length`, not `pg_column_size`.** `pg_column_size` measures the compressed or TOASTed size, so a cap of 16 384 lets through
   much larger, compressible JSON. The repo's own pattern is `octet_length("proposal"::text) <= 262144`
   (`20261114120000_room_match_runs/migration.sql:35`). Also add `detectionSummary Json? @map("detection_summary")` to `schema.prisma`
   (`Room`, around line 1551), because CI runs a drift check (`.github/workflows/ci.yml:176`).
5. **"Missing privilege degrades" only works as a separate query.** `getRoom` is one SELECT, used by every run (`db.ts:31-36`,
   `run.ts:63,103,134,149`). If `detection_summary` is added to that SELECT and the grant is missing, every run fails (42501), including
   rooms with no summary. Fix: add a separate `getDetectionSummary(db, roomId)` that is called only by `run.ts`. Its result goes into
   `MatchInput.detection`, and only 42501/42703 degrade to PARTIAL (as in `engine.ts:211-215`). Add a
   `detectionSummaryGrantMissing` start-up log like `openingSpecGrantMissing` (`role-check.ts:24`).
6. **Worker carrier check: name the fields.** Re-check `rawCategory` (not `category`; the schema has both, `scene-schema/src/index.ts:194-195`)
   against the carrier table, `visible === true`, and that the carrier is not hidden or retyped into a structure. Without this, a guest
   gets placed on a box the user deleted or hid.
7. **The surface candidate pool must follow the plan's product gates.** Products carry `boundsOk` (`catalogue.ts:37-41,118`, a 5 % GLB
   bounds agreement check). Section 3.1 says only "products with a model". Fix: filter `boundsOk`, the anchor (a SURFACE or FLOOR guest
   product), and the same live/approved filters as `PRODUCT_SQL`. State that `fits` is computed on 2 axes (`score.ts:38` is 3-axis)
   with `FIT_TOL`/`FIT_ABS`.
8. **Class allowlist for proposals.** `security_camera` and `smoke_detector` map to `electronics` and then `elektronik`; `trash_can` and
   `box` map to `decor` and then `dekorasyon`. All four are owner Q4-b placeholders (`detectorClasses.ts:66-71,100-102`;
   `catalog.ts:88,92`). Size-only "Yaklasik" candidates would suggest speakers for a smoke detector and vases for a bin. `hob` gives
   `ocak`, which is a built-in and not a guest. Fix: candidates only for `cushion, table_lamp, decoration, small_appliance, microwave`.
   Other classes get rows with `NO_PRODUCT`/`PLACEHOLDER_CLASS` and no "Ekle".
9. **Drop `lights[]` from the proposal and compute it in the web.** Every input is already on the client: `room.document.capturedObjects`
   (`source`, `category`, `visible`), `proposal.entries[].capturedId` (`proposal.ts:35-36`) and `scene.capturedEdits[].replacedByItemId`.
   A worker copy goes stale after a retype (the run is stale anyway), spends proposal bytes (6 x 64 ids x ~38 B is about 15 KB), adds
   a worker module and tests, and has no decisions. A pure web `lightRows(room, proposal, scene)` gives the same rows and the same "m".
   `removeDefaultSpots` (`editor.store.ts:6218`) is safe as an explicit tap. It is already a one-tap action in two places
   (`defaultSpotsUi.tsx:143,219`), it is one undo step, it removes only unchanged default-product spots (`isDefaultSpot`), and a
   default spot that was never chosen is not user content; the server already treats it that way (`isFreshScene`,
   `room-match-decisions.ts:115-121`). Keep it non-automatic as specified.
10. **Tray rebuild semantics are undefined.**
    - (a) "Items already placed are skipped": nothing links a placed MANUAL guest back to its key (the chip is deleted on success,
      B1 section 3 step 4). Fix: PATCH `accepted` (or `swapped` + productId) for the key when the guest is placed, not when it is
      chipped. The rebuild then adds chips for keys that have no decision and no chip.
    - (b) Phone hand-off chips for items without a carrier have no key and a random id (B1 section 2), so the rebuild would add keyed
      chips next to them. Dedupe on `productId` against chips with no key, or have the phone send keys for every item.
    - (c) 30 items exceeds `PENDING_TRAY_MAX` 16 (`pendingPlacements.ts:17,96`, cut off silently by `slice`). Say what "Ekle" does when
      the tray is full: add up to the free slots and show "N eklenemedi".
    - `sanitize` (`:44-47`) must keep `key` (B1 change).
11. **Deploy order is wrong as written.** `GRANT SELECT (detection_summary)` fails under `ON_ERROR_STOP` before the migration has made
    the column (`matcher-db-role.sql:10,30`). The correct order is: API migration with the room-match flag off, then the SQL, then the
    worker, then the web. A run between the API and worker deploys finishes READY without `surface[]` and is never re-run (the run key
    and `p1b.0` are unchanged, `db.ts:79-81`). With flags off nothing breaks, but write that down. Keeping `MATCHER_VERSION` is then
    acceptable, and preferable: the summary cannot change for a docHash, so there is no staleness hole, and a bump would cut off the
    P1d calibration labels and thresholds. Those are keyed and filtered by `matcherVersion`
    (`room-match-calibration.service.ts:284,292,327,336`).

## NIT
1. Home capture: `CaptureHomeRoomDto extends CaptureRoomDto` (`home-capture.dto.ts:32`) and also runs `createCaptureInTx`, and home
   rooms are matched too (`home-capture.service.ts:80,132`). Either accept the summary there as well (it works unchanged, so S5 becomes
   a phone-side gap only) or strip it explicitly on that path. Say which.
2. Resolution order: the DETECTOR strip happens only when the consent fails (`:304-306`), and in that case the summary is dropped
   anyway. "Before any consent strip" is moot. Spec instead: index i maps to `created.room.document.capturedObjects[i].id` (order kept,
   `:999,1132`), with a length-equality assert.
3. Citation drift: P2 `db.ts:25-31` is really `:26-36`, and `getRoom` selects 4 columns plus md5, not `id`. P3: COMPAT has no
   `lambader`, and `lighting.ceiling/track/pendant/floor_lamp` reach their slugs through the capture-key fallback (`catalog.ts:60-66`).
   P6 `engine.ts:196-215` is really `:203-224`.
4. Size: about 30 surface entries x ~700 B is about 21 KB, well under the 225 000 guard. Spell out the exact order: openings are guarded
   first, then `{...proposal, openings, surface}` is guarded at `OPENINGS_PROPOSAL_MAX_BYTES`, and surface is dropped first. Move the
   constant "Yaklasik: yalnizca olcu karsilastirildi" to one `reasonCode` and drop the 40 copies of `reasonTr`.
5. Score: `max(axisErr)` over 2 axes is harsher than the calibrated weighted 3-axis error behind `APPROX_MIN_SIZE` 0.5 (`score.ts:34-36`).
   Fine for "Yaklasik"; add one golden case.
6. Decisions: the `s-` keys (`s-`+UUID, 38 chars) match the PATCH regex (`room-match.dto.ts:21`) and cannot collide with UUID object ids.
   Add an `out.has(key)` skip as for openings (`room-match-decisions.ts:83`). `answered` is already refused, because the answer set is
   empty (`:100-101`). The total stays well under 256. Define `accepted` (first candidate) vs `swapped` (another candidate). The PHOTO
   purge (`room-match-enqueuer.ts:105`) also clears `s-` decisions, so the "kept" rows come back. Note it.
7. Web `decide()` sends the runId of the proposal it shows (`match.api.ts:46`, `room-match.service.ts:121-124`). That works because
   SIZE and PHOTO runs both carry `surface[]`. Pin it with a test (newest run = PHOTO).
8. Tests to add: a 6-cushion summary saves (B1); a malformed summary still saves the room; `remove()` nulls the column; `copyDocument`
   leaves it NULL; a run with the grant missing on a room with no summary still ends READY; a placeholder class gets no candidates.

## Confirmed sound
- Origin and quota: guests are `MANUAL` and counted (`countedPlacements` exempts only plain MATCH items, `defaultSpots.ts:564-578`;
  `assertMatchBacking` admits MATCH only for a candidate of its scan, `designs.service.ts:891`). Lights replaced as MATCH is the P1c
  rule. Nothing is auto-applied (`tAuto: null`, `engine.ts:79`).
- Additive arrays with version 1, and the defensive parser drops only the bad item (`matchTypes.ts:217-228` pattern). Flags stay off by
  default. No new route.
- 16 KB cap: the worst case is 30 items x ~150 B plus 12 row headers x ~80 B, about 6 KB. The stored, resolved form is larger than the
  input (a 36-char `carrierId` replaces the integer `carrierIndex`), so size the DB CHECK on the stored form. The headroom is ample.
- Gaps table: L1, L2, S1-S5 are honest. S4 matches parent section 3.4 (lines 182-186: conflict groups and glass_door positions). The
  offsets in place of room-local x/z are a reduction from owner Q3 (a) (parent :474) and are correctly listed for confirmation. Add the placeholder classes (SHOULD 8) and the full tray (SHOULD 10c).
