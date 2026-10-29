# M8-17 — Room capture validation worker

Status: open (architect-reviewed; owner decisions 2026-10-17). Branch `feature/mobile-m8`, worktree
`~/projects/keyif-mobile-m8`.

**Read first:** [M8-00-plan.md](M8-00-plan.md) decision 12 (the capture result is finalised in a `room-capture` worker
queue) and spec list item 17; [M8-research-report.md](M8-research-report.md) §6.1–6.3 (layer K4: rules, cross-layer
consistency, `confidence`, `source`, `needsUser[]`, status `VALIDATED | NEEDS_USER | REJECTED`) and §8 item 7; the
M8-05/M8-10/M8-11 specs (what a captured room now carries).

**Rules:** no new dependencies; a **Prisma migration file only** (the owner applies it to dev with `migrate deploy`);
API/worker e2e only through a guarded `/tmp/keyif-m8-17-e2e.cjs` (keyif_mobile_e2e + Redis db 5 + isolated bucket;
migrations may be applied to the e2e DB only); never the dev DB or the shared bucket; no seed; no install; no shared
harness/CI change; no servers beyond the wrapper's temporary worker; no browser e2e; `/tmp/keyif-m8-17-*`; do not edit
`M8-qa-status.md`; do not commit.

## Today (verified)
- `@keyif/jobs` has only `ASSET_QUEUE` (asset pipeline); the API produces with `@InjectQueue(ASSET_QUEUE)`; the worker
  (`apps/worker/src/main.ts`) runs one BullMQ `Worker` for it.
- A capture is validated synchronously in `createCapture` / `buildDocument` (polygon, openings, structures, raised and
  ceiling areas). Nothing records how plausible the scan is, and nothing asks the user to confirm doubtful parts after
  save.
- CON-12: the server has only the room document (numbers). Sensor-based checks from §6.3 (mirror/glass depth, texture
  coverage) cannot run on the server today; they are out of scope.
- The mobile room detail screen is `apps/mobile/src/app/rooms/[id]/scan-summary.tsx` (saved scan summary and hints).

## Design
### 1. Data (migration)
`Room` gains:
- `captureStatus RoomCaptureStatus?` (`PENDING | VALIDATED | NEEDS_USER | REJECTED`; null for non-capture rooms);
- `captureReport Json?`: `{ version: 1, checkedAt, rulesVersion, items: CaptureCheck[] }` where
  `CaptureCheck = { code, severity: 'INFO' | 'ASK' | 'REJECT', target: { kind: 'room' | 'wall' | 'opening' | 'object' |
  'structure' | 'raisedArea' | 'ceilingArea', id?: string, index?: number }, params, confirmedAt? }`.
Additive, nullable; existing rooms keep null.

### 2. Queue
`ROOM_CAPTURE_QUEUE = 'room-capture'` in `@keyif/jobs` with `ValidateRoomCaptureJob { type: 'validate-room-capture',
roomId, documentUpdatedAt }` (the worker re-reads the row and skips a stale job). Job options like `ASSET_JOB_OPTIONS`.
The API enqueues after a successful capture create (status `PENDING`), and after a PATCH or retype of a CAPTURE room.

### 3. Rules (pure, `@keyif/scene-engine/src/captureChecks.ts`, so mobile can preview them later)
From §6.3, the ones the room document supports:
- **Geometry:** wall corners within 90° ± 3° (ASK: "square this corner?"); ceiling 2.1–4.5 m (ASK outside, REJECT
  outside 1.8–6 m); door width 0.6–1.3 m, window sill 0–1.5 m (ASK); interior wall thickness 0.08–0.6 m (ASK); a raised
  area height near a multiple of 0.12–0.22 m (INFO otherwise).
- **Consistency:** every object inside the room (ASK); anchor surface plausible (chandelier/spot near the ceiling,
  sconce on a wall; ASK); furniture boxes crossing a wall by > 5 cm (ASK); spot within 10 cm of the ceiling (INFO).
- **Status:** any REJECT → `REJECTED`; else any unconfirmed ASK → `NEEDS_USER`; else `VALIDATED`.
- Rules carry a `rulesVersion`; thresholds in one exported constant.

### 4. API
- `GET /rooms/:id` returns `captureStatus` and `captureReport` (OpenAPI).
- `POST /rooms/:id/capture-checks/:index/confirm` (owner): sets `confirmedAt` on an ASK item and recomputes the status
  (no re-run).
- REJECTED rooms stay usable (no blocking in v1); the status is advisory.

### 5. Worker
A second BullMQ `Worker` on `ROOM_CAPTURE_QUEUE` in `apps/worker` (same process, own concurrency 2): read the room,
skip if deleted or `updatedAt` differs from the job's, run `captureChecks`, keep `confirmedAt` of items whose
`code + target` still exist, write status + report. Failures → status stays `PENDING`, logged; retries per job options.

### 6. Mobile
`scan-summary.tsx` shows a "Check your room" card ("Odanı kontrol et") for `NEEDS_USER`: one row per ASK item with a
plain-language text (TR/EN), "Looks right" ("Doğru") to confirm, and "Fix in editor" ("Editörde düzelt") opening the
editor. `PENDING` shows "Checking…" with a retry on refresh; `REJECTED` shows the reason. Polling: refetch the room
every 3 s for up to 30 s while `PENDING`.

## Tests
- scene-engine: every rule (pass/ask/reject boundaries), status aggregation, confirmed items preserved.
- Worker: unit tests with a stubbed DB (stale job skipped, deleted room skipped, report written).
- API e2e (isolated, with the temporary worker): capture → PENDING → VALIDATED/NEEDS_USER within a timeout; confirm
  flips NEEDS_USER → VALIDATED; PATCH re-enqueues; non-owner 404; non-capture rooms keep null.
- Mobile jest: card states, confirm, editor link, polling stop.

## Verify
Builds; scene-engine tests; worker tests; API lint, typecheck, isolated e2e (apply the migration to the e2e DB only),
`api-client check`; mobile eslint, typecheck, jest, `expo export`. Write `docs/tasks/mobile/M8-17-verification.md` with
the owner's dev migration command (not run), the release order (migration → API → worker → mobile) and phone steps.

## Architect review (must follow; overrides anything above)
1. **Corrections.** The worker uses a raw `pg.Pool` (`apps/worker/src/db.ts` ≈ 93; update the "exactly one table"
   comment ≈ 92) and one `Worker<AssetJob>` (`main.ts` ≈ 23–30; `shutdown` closes only it, ≈ 36–42).
   `BullModule.forRootAsync` lives in `AssetsModule` (`assets.module.ts` ≈ 9–23); `RoomsModule` needs
   `BullModule.registerQueue({ name: ROOM_CAPTURE_QUEUE })`. The worker gains a workspace dependency on
   `@keyif/scene-engine` (allowed). Ceiling is limited to 2–6 by the DTO and clamped by the normalizer; interior wall
   thickness 0.05–0.5 (`structures.ts` ≈ 22–25); sill 0–3, opening width 0.3–6 (`room.dto.ts` ≈ 46–52). RoomPlan measures
   doors inside the frame (M8-04). The normalizer does not square corners (Douglas–Peucker, 3 cm, ≈ 84–130).
2. **Why a worker (decision 12):** a check bug can never fail or slow a save; old rooms can be re-run when
   `rulesVersion` changes (a backfill script like `height-map-backfill.ts`); later heavy layer checks live there. Rules
   stay pure and take milliseconds.
3. **Staleness by compare-and-set on the document:** job payload `{ type, roomId }`; the worker reads
   `document, md5(document::text) h, capture_report`, runs the checks, then `UPDATE rooms SET capture_status,
   capture_report WHERE id = $1 AND deleted_at IS NULL AND md5(document::text) = $h AND capture_report IS NOT DISTINCT
   FROM $read`; 0 rows → re-read once, then exit. **Never set `updated_at`** (room list order ≈ 71 and the retype guard
   ≈ 292). The confirm endpoint keeps `updatedAt` too (raw SQL or set it to the existing value).
4. **Job id** `room-capture-${roomId}-${randomUUID()}` (a fixed id would drop re-enqueues for 24 h,
   `jobs/src/index.ts` ≈ 64); own `ROOM_CAPTURE_JOB_OPTIONS` (attempts 3, backoff 2 s).
5. **Enqueue points:** set `captureStatus: PENDING` in the same write as the document — `create()` for CAPTURE only,
   `update()` (≈ 242) only for a CAPTURE room whose document changed (not a rename), and retype's `updateMany` (≈ 291).
   Enqueue **after** the transaction resolves (`createCapture` ≈ 151–175). An enqueue failure is logged; the room is
   still returned (no 503).
6. **No PENDING forever:** each rule in try/catch → an INFO `CHECK_ERROR` item; only DB errors throw and retry. A sweep
   on worker start and every 10 min enqueues `capture_status = 'PENDING' AND deleted_at IS NULL` rooms without a fresh
   job. `ROOM_CAPTURE_CONCURRENCY` (default 2); shutdown closes both workers.
7. **Rules:**
   - Ceiling: ASK when exactly `ROOM_CEILING_MIN`/`MAX` (a clamp happened) or outside 2.3–4.0. No reachable REJECT in
     v1 (keep the enum value for later layers).
   - Corners: ASK only when 3° < |angle − 90°| ≤ 10° and both walls ≥ 0.3 m (deliberate angles never ask).
   - Doors (type DOOR only): clear-width band per the owner decision below.
   - Window sill > 1.5 m: INFO (high bathroom windows).
   - New ASK: `sillHeight + height` above the local ceiling (`ceilingElevationAt`, `ceilingAreas.ts` ≈ 150).
   - Interior wall thickness: ASK below 0.08 m (0.6 is unreachable).
   - Drop the raised-area multiple rule (M8-11 owns levels).
   - Objects: visible captured objects only; `effectiveAnchor`, `floorElevationAt`, `ceilingElevationAt`.
8. **Confirmation key:** `code:kind:id` for openings/objects/structures; walls/corners use a fingerprint (corner vertex
   to cm plus adjacent wall lengths), never a bare index. `confirmedAt` survives only when the key and the target's
   fingerprint match. (`update()` re-ids openings unless re-sent, ≈ 562, so their confirmations drop.)
9. **API:** `POST /rooms/:id/capture-checks/:key/confirm` with `{ checkedAt }`; 409 `CAPTURE_REPORT_CHANGED` when
   `checkedAt` differs or status is PENDING; INFO or already confirmed → no-op; ownership as `getOwned` (≈ 85–91),
   non-owner and non-capture → 404. Both fields on `RoomView` (≈ 40) and `RoomResponse` (`room.response.ts` ≈ 8); the
   list (`listMine` ≈ 68) returns `captureStatus` only; report only on `GET :id`, capped at 50 items; numbers and codes
   only; worker logs roomId, status and counts only.
10. **Schema:** nullable enum + `Json?` on `rooms`, no table, no index yet; `CREATE TYPE` before `ALTER TABLE`;
    existing capture rooms stay null (backfill per the owner decision below).
11. **Mobile** (owner decision below decides M8-17 vs M8-17b): refetch on focus plus `refetchInterval` 3 s while
    PENDING, stopping after 30 s ("Couldn't check yet" + retry); nothing when null; never blocks.
12. **Tests:** CAS loses to a concurrent PATCH and the newer job writes; confirm/worker race; re-enqueue while running
    not dropped; the sweep recovers PENDING; a rule exception → `CHECK_ERROR`; rename does not enqueue; configurator
    rooms never enqueue; `updatedAt` unchanged by the worker and by confirm; a confirmation survives a re-run and drops
    after the target changes; corner fingerprint after inserting a vertex; RoomsService wiring with the new queue.
13. **Deploy order:** migration → worker → API → mobile.

## Owner decisions after the review (2026-10-17; override anything above)
1. **Doors** (type DOOR, clear width): no question between 0.55 and 2.0 m (0.55–1.0 single leaf, 1.0–2.0 double or
   balcony door); ASK below 0.55 m or above 2.0 m.
2. **Corners:** ASK only for nearly-square corners (3°–10° off 90°, both walls ≥ 0.3 m); deliberate angles never ask.
3. **Scope:** M8-17 = migration, API and worker. Existing capture rooms stay unchecked (a backfill is a later task). The
   mobile "Check your room" card is **M8-17b**; there, "Fix in editor" opens the room's latest design or creates one if
   none exists. Remove §6 from this task.
