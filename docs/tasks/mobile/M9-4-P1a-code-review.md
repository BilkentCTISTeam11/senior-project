# M9-4 P1a code review (independent sub-agent, 2026-11-14)

Scope: `534f7591..` P1a commits on `feature/m9-5-matcher`. Read-only review; unit suites run by the reviewer: jobs 9, worker room-match 46,
api capture+rooms 435, all green. No BLOCK found. Dispositions are by the implementer.

| # | Finding | Disposition |
|---|---|---|
| 1 | A -> B -> A: a SUPERSEDED run is final, so an undo queues nothing and GET returns a proposal for another document; a hash change with no enqueue point (generated-model purge, `ensureWallIds`, opening-kind-only edits) leaves no run | Fixed: SUPERSEDED may return to QUEUED on a new enqueue of the same input (enqueuer, with the retained job removed); a superseded run leaves a QUEUED row for the current document (sweep queues it); GET returns `stale` |
| 2 | GET hides a valid SIZE proposal behind a newer FAILED PHOTO run | Fixed: newest run with a proposal for the current document, else newest run |
| 3 | `crop_hash` ignores manifest `meta` and azimuth, so a late manifest does not re-run | Fixed: both are part of the hash (deviation from §3.2, noted in §10a) |
| 4 | One failed enqueue (SIZE) drops the PHOTO row and the fallback | Fixed: each pass has its own failure scope (`allSettled`) |
| 5 | Exhausted fallback job (no runId) leaves its run RUNNING; `retry()` keeps attemptsMade | Fixed: run found by current hashes; sweep retries with `resetAttemptsMade` |
| 6 | Sweep can flip a healthy run (job still active or waiting) and end backlogged runs STUCK | Fixed: the sweep checks the job state first |
| 7 | Infrastructure FAILED (`RETRIES_EXHAUSTED`, `STUCK`) is permanent for the same input | Fixed: the next enqueue of the same input opens it again |
| 8 | A `MATCHER_VERSION` bump re-runs no room | Carried to P1b (noted in §10a) |
| 9 | Matcher never re-checks ROOM_DETECTOR or consent at run time | Documented (§10a); PHOTO enqueue now also requires OBJECT_PHOTOS |
| 10 | `pg.Pool` without an error handler | Fixed |
| 11 | `DATABASE_URL` required while idle | Fixed (required only while the matcher is on) |
| 12 | `vectors-cli` `ASSET_PUBLIC_URL` fails on an empty string | Fixed |
| 13 | Sweep burns re-opens during a Redis outage | Mitigated: a run with a live job is not counted; kept otherwise |
| 14 | Old-version QUEUED rows never swept | Accepted (harmless, GET is by newest) |
| 15 | `proposal: undefined` violates the READY CHECK | Fixed: FAILED / `INVALID_INPUT` |
| 16 | Tests: `run.test.ts` mocks `db.js`; no hanging-add or A -> B -> A test | Partly: A -> B -> A, SIZE-fails-then-PHOTO, purge hooks, stale GET and retained-job tests added; SQL stays covered by `test/room-match.db-check.ts` (not in the default run) |

Reviewer's "checked and sound": migration CHECKs, unique identity, FKs, partial indexes, rollback; atomic state writes; hash agreement between API
and matcher (SQL md5, shared crop-set function); DI wiring and optional constructor params; owner-only, flag-first GET; matcher boundary; vector SQL.
