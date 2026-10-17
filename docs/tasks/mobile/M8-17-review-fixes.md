# M8-17 — Review fixes

One read-only review (Backend Architect); no MUST-FIX. Apply all items; the M8-17 rules still apply (migration file
only, guarded `/tmp/keyif-m8-17-e2e.cjs`, never the dev DB or the shared bucket, no seed, no `pnpm install`, no shared
harness change, no other servers, no browser e2e, `/tmp/keyif-m8-17-*`, do not edit `M8-qa-status.md`, no commit).

1. **A Redis outage never slows a save** (`rooms.service.ts` ≈ 356 `enqueueCapture`): race `captureQueue.add` against a
   1.5 s timeout (or fire it and log on `.catch`); the room is returned either way and the sweep recovers it. Unit test
   with a hanging queue.
2. **No duplicate sweeps, no needless re-runs** (`apps/worker/src/room-capture.ts` ≈ 107–113, 52–56):
   - a job in wait/delayed/prioritized counts as fresh whatever its age; the age limit applies to `active` jobs only;
   - `validateRoomCapture` skips the UPDATE when the status is not PENDING and `rulesVersion`, items and status are
     unchanged, so `checkedAt` stays stable and confirms do not get a needless 409.
   - Unit tests: an old waiting job is not duplicated; an unchanged re-run writes nothing.
3. **Worker start and shutdown never hang on Redis** (`apps/worker/src/main.ts` ≈ 51–52, shutdown): register the signal
   handlers first; `void sweep()` (not a top-level await); each sweep wrapped in a timeout; shutdown waits for a sweep
   at most a few seconds.
4. **Corner rule follows the owner decision** (`captureChecks.ts` ≈ 201): drop the convex-only filter; concave
   nearly-square corners (e.g. 266°) ask too. Do not rely on the winding (use the absolute deviation from 90° of the
   interior angle computed for either winding). Test a concave L corner.
5. (NIT) `CHECK_ERROR` keys carry the target: `CHECK_ERROR:<kind>:<id>:<RULE>`.
6. (NIT) The "document changed" test in `update()` (≈ 247) compares a canonical fingerprint, not `JSON.stringify` key
   order.

## Verify
scene-engine, worker and API unit tests; API/worker lint and typecheck; the whole isolated e2e (unchanged guards);
`api-client check`. Add a "## Review fixes" section to `M8-17-verification.md`.
