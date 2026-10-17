# M8-21 — Small follow-ups: drag cancel, editor deep-link, room edit guard, capture-check backfill

Status: open (architect-reviewed; owner decisions 2026-10-18). Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

**Read first:** M8-12c (owner decision 2: Escape cancels a drag as a shared later task), M8-17b (owner decision 3:
editor deep-link later), M8-12b verification (known gap: `PATCH /rooms/:id` has no `updatedAt` guard), M8-17 (owner
decision 3: existing capture rooms unchecked; a backfill later).

**Rules:** no new dependencies; no install; no migration; API e2e only through a guarded `/tmp/keyif-m8-21-e2e.cjs`
(copy `/tmp/keyif-m8-17-e2e.cjs`; keyif_mobile_e2e + Redis db 5 + isolated bucket); never the dev DB or the shared
bucket (the backfill script is run by the owner, never here); no seed; no shared harness/CI change; no servers beyond the
wrapper's workers; no browser e2e; `/tmp/keyif-m8-21-*`; do not edit `M8-qa-status.md`; do not commit.

## 1. Escape cancels a drag (web editor)
- Store `cancelDrag()`: when `dragging`, restore `dragStartScene` as `scene` (no undo entry), clear `dragging`, re-run
  validation; releases nothing it does not own.
- `Draggable` (items) and `useCapturedDrag` (scans) end their local drag state when the store drag ends without their
  pointerup (the existing safety-net pattern) and release pointer capture.
- `EditorPage` keyboard: Escape while dragging calls `cancelDrag()` (today it returns early, M8-12c).
- Tests: item and scan drag + Escape → original pose, no undo entry, pointerup afterwards does nothing; touch path.

## 2. Editor deep-link: `?panel=…&focus=…`
- Web editor accepts `panel` (`dimensions | openings | structures`) and `focus` (an opening, structure or captured
  object id) on load: opens the room sheet's tab and selects/highlights the target once the room is loaded; unknown
  values are ignored.
- Mobile `editorUrl(...)` gains optional `panel` and `focus` (validated: panel from the list, focus a UUID-like id) and
  `openRoom` passes them through; the M8-17b "Fix in editor" uses them: `CEILING_HEIGHT` → `dimensions`, `DOOR_WIDTH` /
  `OPENING_ABOVE_CEILING` → `openings` + opening id, `WALL_THICKNESS` → `structures` + structure id.
- Tests: web load with each panel/focus; mobile URL building and the card's mapping.

## 3. Room edit guard (`PATCH /rooms/:id`)
- `UpdateRoomDto.baseUpdatedAt?: string` (ISO). The write becomes a conditional `updateMany` on
  `{ id, userId, updatedAt: existing.updatedAt }` always (closes the read-write window); if the client sent
  `baseUpdatedAt` and it differs from `existing.updatedAt` → 409 `ROOM_CHANGED` before any work.
- Clients that send room geometry (web editor dimensions/openings/structures tabs) send `baseUpdatedAt` and, on 409,
  refetch the room and show the existing "room changed" notice. Renames (web Rooms page, mobile) need not send it.
- Tests (e2e): stale `baseUpdatedAt` → 409, nothing written; concurrent write between read and write → 409; rename
  without it still works; web tab 409 path (vitest).

## 4. Capture-check backfill (owner runs it)
- `apps/worker/src/room-capture-backfill.ts` (pattern of `height-map-backfill.ts`): finds CAPTURE rooms with
  `capture_status IS NULL` (or `--rules-version <n>` to re-check rooms below a version), and enqueues one
  `validate-room-capture` job each (unique job ids); `--dry-run` lists counts; `--limit`; refuses `NODE_ENV=production`
  without `--yes`; never writes rooms itself (the worker does, with its CAS).
- `pnpm --filter @keyif/worker room-capture:backfill`. Unit tests with stubbed DB and queue.

## Verify
Builds; web typecheck, lint, unit; mobile eslint, typecheck, jest, `expo export`; API lint, typecheck, isolated e2e,
`api-client check`; worker tests. Write `docs/tasks/mobile/M8-21-verification.md` with the owner's backfill commands
(dry-run first, not run) and browser/phone steps.

## Architect review (must follow; overrides anything above)
**1. Escape cancels a drag**
1. `cancelDrag()` only for owned drags (`dragPointerId !== null`): item moves (`PlacedItemMesh.tsx` ≈ 848–849) and scan
   moves (`useCapturedDrag.ts` ≈ 36–37). Opening drafts (`DraggableOpening.tsx` ≈ 69–70), the height handle
   (`PlacedItemMesh.tsx` ≈ 728), the sun handle (`SunHandle.tsx` ≈ 81) and the baseboard/exterior-light sliders
   (`editor.store.ts` ≈ 954–972, 988) keep today's early return (out of scope).
2. `onKey` (`EditorPage.tsx` ≈ 118–120): the `Escape && dragging && dragPointerId !== null` branch replaces the
   `if (s.dragging) return`, runs before the input/menu check, calls `preventDefault`, and does not close a sheet or
   clear the selection. Every other key while dragging still returns early.
3. Store: restore the scene by reference; clear `dragging`, `dragPointerId`, `dragStartScene`; leave `past`/`future`;
   run full `validateScene` (covers deferred touch validation ≈ 641–654); set `dirty: true` and `lastChangeAt` when the
   scene changed during the drag (an autosave mid-drag may have saved the transient pose).
4. Local drag end: keep the lazy pointermove check (≈ 857–864, `useCapturedDrag.ts` ≈ 45–48); pointerup/pointercancel
   return early when the store is no longer dragging with that pointer id (today ≈ 950–955 calls `setDragging(false)`
   again). The store never touches DOM capture.
5. Tests: scan drag transient → Escape → `capturedEdits` reference-equal to the start; mid-drag autosave → cancel →
   `dirty` true; coarse-pointer `matchMedia` stub; Escape during an opening drag and a slider drag is a no-op.

**2. Editor deep link**
6. Map public `dimensions → room` (`StyleSheets.tsx` ≈ 1181, `EditorPage.tsx` ≈ 361–367), `openings → openings`,
   `structures → structures`.
7. Apply once per `designId` in an effect gated on `loaded` (≈ 48), then strip with `setSearchParams(…, { replace:
   true })` like `place` (`usePlaceProduct.ts` ≈ 22); `place` wins over `panel`/`focus`.
8. Focus: structure → `setActiveStructure(id)` (`StructuresTab.tsx` ≈ 101 scrolls); captured object → the existing
   captured selection; opening → per the owner decision below. A `focus` id not in the room is ignored.
9. Mobile: validate `panel`/`focus` in both `[designId].tsx` (≈ 29–30) and `[designId].web.tsx` like `place`, keep them
   in the login `returnTo` (≈ 33); `editorUrl` (`bridge.ts` ≈ 70–77) appends `panel` from the allow-list and `focus`
   only after UUID validation, `encodeURIComponent` anyway; `openRoom` (`openRoom.ts` ≈ 9–27) gains an options argument
   passed through `router.push` (in-flight dedupe unchanged); the card reuses `editorTab` (`captureCheckText.ts` ≈ 9),
   `focus` from `item.target.id` only for `opening`/`structure` targets.

**3. PATCH guard**
10. Geometry callers read `baseUpdatedAt` from `qc.getQueryData(['room', roomId]).updatedAt` at send time:
    `DimensionsTab.tsx` ≈ 221, `StyleSheets.tsx` ≈ 420 (openings confirm and size), `StructuresTab.tsx` ≈ 127,
    `EditorMenu.tsx` ≈ 26 if it sends geometry. They already `setQueryData` on success.
11. On 409: refetch, `setQueryData`, `setRoom`, show `toErrorText` (`ROOM_CHANGED` exists); fix the raw `e.message` at
    `StructuresTab.tsx` ≈ 134; drafts per the owner decision below.
12. **Rename-only fast path:** a payload with only `name` updates the name with no document rebuild and no CAS (the Rooms
    page, mobile rename and `EditorMenu` renames handle no 409; a rebuild could overwrite a concurrent change or reject
    old rooms).
13. Write order inside the transaction: `updateMany({ id, userId, deletedAt: null, updatedAt: existing.updatedAt })`
    first, `ROOM_CHANGED` on count 0 before the `roomOpening` delete/create (≈ 247–251), then `findUniqueOrThrow` with
    `_count` (copy ≈ 306–319).
14. `@IsISO8601()`; compare `Date.parse(dto.baseUpdatedAt) === existing.updatedAt.getTime()`. The worker and confirm do
    not bump `updated_at`, so a background check never causes a false 409 (unit test).
15. The read/write race is a service unit test (mocked `updateMany` count 0), not e2e. Regenerate the api-client.

**4. Backfill**
16. Deterministic job id `room-capture-backfill-${roomId}` (re-runs dedupe); skip rooms with a fresh job using the
    sweep's set (`room-capture.ts` ≈ 112–124) extracted into a shared helper.
17. Flooding: default `--limit 200`; `addBulk` in chunks of 50; a lower BullMQ `priority` for backfill jobs so live jobs
    go first (unit test asserts the options); `ORDER BY id`.
18. Safety: dry-run by default, `--apply` to enqueue; `NODE_ENV=production` needs `--yes`; print DB host/database and
    Redis host/db before applying; select `source = 'CAPTURE' AND deleted_at IS NULL AND capture_status IS NULL`, or
    with `--rules-version n`: `capture_status <> 'PENDING' AND (capture_report->>'rulesVersion')::int < n`; close queue
    and pool in `finally`.
19. The verification doc says a re-run is safe (rows left NULL by a lost job are not picked up by the sweep).

## Owner decisions after the review (2026-10-18; override anything above)
1. **Opening focus highlights the door/window:** a minimal `activeOpeningId` in the editor store; the openings tab
   (`StyleSheets.tsx` ≈ 381+) scrolls that card into view and marks it selected (not by colour alone), and the 3D/plan
   view highlights the opening. Test.
2. **Escape cancel only for item and scan moves** (architect item 1).
3. **After a 409 the user's entered values stay** (drafts kept, the room refreshed underneath) so they can retry; a pending
   `draftOpeningId` survives the refetch when its wall still exists, otherwise it is cancelled with a notice.
4. **Backfill default = unchecked rooms only** (`capture_status IS NULL`); `--rules-version n` stays available.
