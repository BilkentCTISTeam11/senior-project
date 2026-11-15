# M9-1f B1 / M9-4 P3: privacy and security review of the scan-data flow (2026-11-14)

Reviewed: commits 0e0c3d74 (server, worker, role SQL) and eaec1751 (mobile, web tray), plus the uncommitted working-tree change that moves the
account gate out of the capture transaction (`decideSummaryGate`, `rooms.service.ts:270,338`, `home-capture.service.ts`). Line numbers are the working tree.
Read-only review; no test, migration or service was run (no Postgres here: the e2e cases and the CHECK/`octet_length` SQL are unverified).

Verdict: gates, DTO hardening, the grant, the worker boundary and the mobile minimisation are sound. One BLOCK (derived copy outlives its source), two SHOULDs that change the retention story, the rest is minimisation and hygiene.

## Verified as real (checked in code, server-side, independent of the client)

| Claim | Where | Result |
|---|---|---|
| ROOM_MATCH_ENABLED, ROOM_DETECTOR, current DETECTOR consent, CAPTURE room are all enforced on the server | `room-match-enqueuer.ts:54-61` (`summaryGate`: flag + `isFlagged`, which re-reads role, status, suspension, deletion and `features` per call), `rooms.service.ts:349-357` (`isCurrent`, not `allows`; `source` check), `consent-state.service.ts` `isCurrent` | yes. Fails closed: no matcher, throw or undecided gate drops the summary (`rooms.service.ts:351`) |
| Phone gate is only advisory | `surfaceLane.ts` `detectionSummaryAllowed` | yes, the server repeats every check |
| No response, log, metric, error, share, copy, admin or AI path carries the column | `view()` `rooms.service.ts:~1395` and `toPublicRoom` are whitelists; `copyDocument` builds explicit data (no summary); `designs.service.ts:363,559,1291` and `sharing.service.ts:125,331` load the full row but use only `.document`; AI code takes `RoomDocument`; admin calibration reads `proposal.entries` only; counters log `{event, reason, n}` (`consent-state.service.ts` `count`); pino-http does not log bodies; zod errors are never surfaced (reason code only) | none found |
| Matcher grant minimal, worker boundary kept | `matcher-db-role.sql:34` one column grant; no new env or network in the diff; separate query, only 42501/42703/42P01 degrade (`run.ts:135`) | yes |
| DTO abuse | body cap 100 kB and depth 64 (`body-parsers.ts`); `.strict()` schemas (unknown keys incl. `__proto__` refused); client form has only `carrierIndex`, never `carrierId`; every number finite and bounded; `cls` and `key` from fixed tables; ids are UUID-regex; carrier index resolves only into this payload's created objects, then category, visibility and footprint are re-checked (`detection-summary.ts:55-62`); no free text is stored | cross-user and cross-room references impossible |
| Decisions API with `s-` keys | `room-match-decisions.ts:91-99`, `room-match.service.ts` `decide`: run and design are filtered by `userId` and `roomId`; the key must be in the owner's own run proposal; `answered` refused; cap 256 | no cross-room or cross-design abuse |
| Phone summary content | `flow.ts:137` uses `shownSurfaceRows` (rows the card showed and the user did not dismiss); only id, size, `carrierIndex`, carrier-local offset; `at` (room-local x/z) and crops never leave; `cropFiles` skips lane rows | yes |
| Web tray localStorage | `pendingPlacements.ts`: product ids, source, `s-<cluster uuid>`, handled hand-off ids; no class name, size, carrier or coordinate | low sensitivity (see N5) |

## BLOCK

**B1. The derived copy of the summary is not deleted where the column is nulled.** The worker writes the summary's content into
`room_match_runs.proposal.surface[]` (`carrierId`, `local`, `sizeCm`, `itemId`, `core/surface.ts:158-170`). Paths that null the column:
- ROOM_DETECTOR removal (`admin-users.controller.ts:329`, then `purgeUserBestEffort` `:339`): `dropPhotoRunsWithoutCrops` (`room-match-enqueuer.ts:114-131`) deletes PHOTO runs only; SIZE runs, and READY/PARTIAL runs generally (`pruneRoomRuns` never prunes them, `:97`), keep `surface[]` for the life of the room. After the flag is granted again, `latest()` serves it again.
- Account deletion (`account-deletion.service.ts:170`): runs and `room_match_design_state` (with `s-` keys) stay for the 30-day shell, then cascade.
- Room delete is correct (`dropRoomRuns`, `rooms.service.ts:~985`, but best effort with no sweep: N4).

Fix: in the same transaction as the column null (flag removal) and in account-deletion step 3 run
`DELETE FROM room_match_runs WHERE user_id = $1` plus `room_match_design_state` for the user (they are re-creatable), or at least
`UPDATE room_match_runs SET proposal = proposal - 'surface' WHERE user_id = $1 AND proposal ? 'surface'` and clear `s-` entries. Test: flag removal leaves no run with `surface`. Until then the spec sentence "ROOM_DETECTOR removal and account deletion null it" (P3 section 2, B2 Rev 4) is not true for the data as stored.

## SHOULD

**S1. No retention clock and no sweep catch-all.** The crop sweep (`object-crops.service.ts:316-334`) covers deleted rooms/users, accounts without ROOM_DETECTOR, withdrawn CAPTURE and 30 days of age. The summary has none of these. It is nulled only in three code paths, so these leave it set indefinitely: a flag removed outside the admin route (the sweep comment itself says this happens), and the race where the gate was read before the transaction (the working-tree change widens the old window: gate true, admin removal commits and nulls, then the capture transaction writes). Fix: (a) inside the capture transaction re-check the flag with `SELECT 1 FROM users WHERE id=$1 AND 'ROOM_DETECTOR' = ANY(features) FOR SHARE` (the admin route takes `FOR UPDATE` on that row, so the two serialise), (b) add to `sweepExclusive` one statement nulling `detection_summary` (and stripping `proposal.surface`) for rooms that are deleted, or whose owner is deleted or lacks ROOM_DETECTOR, (c) owner decision: expire it after N days like crops (`CROP_RETENTION_DAYS`); a matcher re-run after expiry then simply has no lane rows.

**S2. A failed summary write fails the whole capture.** `rooms.service.ts:357` is an interactive-transaction statement; any error (CHECK 23514 if `jsonbTextBytes` underestimates, a missing column in a deploy slip) aborts the transaction and the scan returns 500, which breaks the "never fails a scan" rule (spec section 0.5). A try/catch cannot recover an aborted Postgres transaction. Fix: wrap the UPDATE in a SAVEPOINT (`$executeRaw SAVEPOINT`/`ROLLBACK TO`) or write it after commit as a separate best-effort statement (the room id is known). Also: a Postgres CHECK failure puts the failing row (document and summary) in the error DETAIL that `http-exception.filter.ts:37` logs for 5xx.

**S3. Stored rows have no consumer (minimisation).** The matcher reads only `LANE_CANDIDATE_CLASSES` rows with items (`surface.ts:90`, `engine.ts` `candidateRows`). The phone sends, and the server stores, every shown row: box, trash_can (both use key `decor`, so they pass the slug check), hob, security_camera, smoke_detector, and count-only rows. A security camera or smoke detector count in a home is data with no purpose. Fix: `resolveDetectionSummary` (`detection-summary.ts`) keeps only `LANE_CANDIDATE_CLASSES` rows with `items.length > 0`; the phone builder filters the same way (`surfaceLane.ts` `buildDetectionSummary`). Drop `count` and `approx` from the stored form if the web does not use them.

**S4. DETECTOR withdrawal keeps the summary and the matcher keeps using it.** Spec P3 section 2 extends owner answer L7 ("boxes stay") to the summary; L7 was about boxes. After a withdrawal: the column stays, the enqueuer gate is flag-only (`room-match-enqueuer.ts:167`), the worker re-checks no consent, so a re-save or version bump produces new `surface[]` from it. Recommend nulling the column and stripping `surface` on DETECTOR withdrawal (`consents.service.ts` `withdraw`, one UPDATE); the boxes stay as decided. If the owner prefers to keep it, record that as a lawyer item (below).

## NIT

N1. Lookup tables are indexed with a client-influenced `cls` (`[a-z_]{1,32}` admits `constructor` and `__proto__`): `detectionSummary.ts:37`, `detection-summary.ts:58`, `surface.ts:162`. Today they are refused only because the key comparison fails. Use `Object.hasOwn` or null-prototype tables.
N2. Item id regex has `/i` (`detectionSummary.ts:32`) so a modified client stores uppercase ids while the web `PENDING_KEY` (`pendingPlacements.ts:14`) is lowercase. Lowercase on store. `objects.has(key)` in `surface.ts` (`s-` prefix) can never be true; harmless.
N3. `infra/matcher-db-role.sql:34`: the new GRANT sits mid-script after `REVOKE ALL`; run before the migration, `ON_ERROR_STOP` leaves the role half-granted (matcher cannot read the catalogue or write runs). Fails closed but breaks the matcher. Move it to the end of the script or guard it with a column-exists check.
N4. `dropRoomRuns` (`room-match-enqueuer.ts:135`) swallows errors and nothing sweeps proposals of deleted rooms; add them to the S1 sweep.
N5. Web tray record has no TTL on `entries` and nothing clears `keyif.pendingPlacements.v1:*` on logout or account deletion (no reference in `auth.api.ts` or ProfileMenu). Contents are product ids and random UUIDs: clear on logout for shared browsers.
N6. A 413 (summary pushes a large scan over 100 kB) fails the save; mobile retries without the summary only on a 400 naming it (`flow.ts:347`). Retry on 413 too. Low odds: the summary is a few kB.
N7. `purge-user.ts` and `M9-3W-purge-runbook.md` do not list `rooms.detection_summary` or `room_match_runs.proposal.surface`. The OpenAPI/DTO text "never returned by any room response" is true of the column only; its derived content is returned to the owner through the match proposal. Say so.
N8. `detectionSent` (`flow.ts:374`) is true when the body carried a summary even if the server dropped it (gate); chips are then keyed for items the server lacks. The web falls back to the host pick, so this is functional, not privacy.
N9. Capture is not serialised with consent withdrawal (`consents.service.ts` advisory lock is not taken by capture): a summary can land just after a DETECTOR withdrawal. Moot if S4 is adopted with a re-check in the capture transaction.

## Legal and consent text: owner / lawyer items (nothing was changed)

1. Yes, the text needs a look. B2 section 10 said room-local x/z "is never stored on the server"; Rev 4 reverses that (carrier id plus carrier-local offset equals a room-local position for linked items). Does the DETECTOR consent text (T2, v1) and the privacy notice / KVKK data inventory name server-stored item sizes, counts and carrier-relative positions, their purpose (matcher suggestions) and the retention (S1)? The spec line "no consent text change" is an assumption.
2. L7 scope: may the matcher keep processing the summary after DETECTOR withdrawal (S4)? Pending lawyer item L7 should list the summary next to the boxes, and the M9-3 withdrawal matrix (`M9-3-detector-consent-and-release.md:279`) needs a row.
3. DSAR/access: there is no user data export; an access request must include the column and the run proposals (B1). Backups hold both; state the backup retention.
4. Training: nothing reads the summary for training (verified: only the matcher worker and the owner's own match GET); keep it that way until the separate TRAINING consent exists.
5. Test accounts only: gates keep it so; the Swagger text names ROOM_DETECTOR to any reader (cosmetic).
