# M8-17b — "Check your room" card on the phone

Status: open (architect-reviewed; owner decisions 2026-10-18). Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

**Read first:** [M8-17-room-validation-worker.md](M8-17-room-validation-worker.md) (statuses, check codes, stable keys,
the confirm endpoint, owner decision 3: the mobile card is M8-17b and "Fix in editor" opens the latest design or
creates one) and its verification.

**Rules:** mobile only (no API, worker, schema or editor change); no new
dependencies; no install; never start Metro or servers; jest only; `/tmp/keyif-m8-17b-*`; do not edit
`M8-qa-status.md`; do not commit.

## Today (verified)
- `GET /rooms/:id` returns `captureStatus` (`PENDING | VALIDATED | NEEDS_USER | REJECTED | null`) and `captureReport`
  (`{ version, checkedAt, rulesVersion, items[] }`, items with `key`, `code`, `severity` INFO/ASK/REJECT, `target`,
  `params`, `confirmedAt?`); the list returns the status only (M8-17).
- `POST /rooms/:id/capture-checks/:key/confirm` with `{ checkedAt }`; 409 `CAPTURE_REPORT_CHANGED` when the report
  changed or the room is PENDING.
- Check codes: `CEILING_HEIGHT`, `CORNER_ANGLE`, `DOOR_WIDTH`, `OPENING_ABOVE_CEILING`, interior wall thickness,
  `OBJECT_OUTSIDE`, `OBJECT_ANCHOR`, `OBJECT_WALL_CROSSING`, `SPOT_CEILING_GAP`, `CHECK_ERROR` (confirm the exact list
  in `packages/scene-engine/src/captureChecks.ts`).
- Mobile: `apps/mobile/src/app/rooms/[id]/scan-summary.tsx` (room detail for CAPTURE rooms, opened from the Rooms tab
  menu); `useRoom`, `useDesigns`, `createDesign(roomId, name)` in `rooms/rooms.api.ts`; the editor route
  `app/editor/[designId].tsx` (WebView).

## Design
1. **Card on scan-summary** ("Odanı kontrol et" / "Check your room"), above the hints:
   - `null` → no card;
   - `PENDING` → "Checking your room…" with a spinner; refetch on focus and every 3 s for up to 30 s, then "Couldn't
     check yet" with Retry (refetch);
   - `VALIDATED` → one line "Your room looks right." with no actions;
   - `NEEDS_USER` → one row per **unconfirmed ASK** item: a plain-language TR/EN sentence per code with its params
     (e.g. "Door 2 is 52 cm wide. Is that right?"), "Looks right" ("Doğru") and "Fix in editor" ("Editörde düzelt");
     confirmed items collapse into "n confirmed"; INFO items in a "Notes" list without actions;
   - `REJECTED` → the reason sentence, no blocking.
2. **Confirm:** calls the endpoint with the report's `checkedAt`; on success updates the room query; on 409 refetches the
   room and shows "The check was updated; please look again." Buttons disabled while pending.
3. **Fix in editor:** opens the room's most recent design (`useDesigns` filtered by `roomId`, newest `updatedAt`); if
   none, `createDesign(roomId, <room name>)` then opens it. The target is shown in the plan above the card while the
   row is focused/pressed (highlight the opening/object/wall).
4. **Rooms list:** a small "Check" ("Kontrol et") badge on CAPTURE rooms with `NEEDS_USER`.
5. **Accessibility/i18n:** 44 pt rows, font cap, row labels read the whole sentence, TR informal, plurals.

## Tests (jest)
Card states (null, pending with polling stop at 30 s, validated, needs-user with ASK/INFO/confirmed, rejected); confirm
success and 409; fix-in-editor with an existing design and with none (creates one); list badge; sentence per code with
params in TR and EN; target highlight.

## Verify
Mobile eslint, typecheck, full jest, `expo export`. Write `docs/tasks/mobile/M8-17b-verification.md` with phone steps
(needs the M8 API and worker running against a DB with the M8-17 migration).

## Architect review (must follow; overrides anything above)
1. **Codes** (`captureChecks.ts` ≈ 196–344): `CEILING_HEIGHT` ASK room `{height}`; `CORNER_ANGLE` ASK `{kind:'wall',
   index}` `{angle}` (raw 0–180, corner at the start of wall `index`); `DOOR_WIDTH` ASK opening `{width}`;
   `WINDOW_SILL` INFO opening `{sillHeight}`; `OPENING_ABOVE_CEILING` ASK opening `{top, ceiling}`; `WALL_THICKNESS` ASK
   structure `{thickness}`; `OBJECT_OUTSIDE` ASK object `{floor, ceiling, bottom, top}`; `OBJECT_WALL_CROSSING` ASK
   object `{tolerance}`; `OBJECT_ANCHOR` ASK object `{floor, ceiling, gap, wallGap}` (ceiling vs wall from
   `effectiveAnchor`); `SPOT_CEILING_GAP` INFO `{gap}`; `CHECK_ERROR` INFO (hidden from users). No v1 rule produces
   REJECT: REJECTED gets one generic sentence; an unknown code gets a generic sentence and its ASK can still be confirmed.
2. **Confirm:** the response has no report (`rooms.service.ts` ≈ 353): never `setQueryData` the room with it;
   invalidate `roomsKey` (prefix of `['rooms', id]`, `rooms.api.ts` ≈ 14) so the badge refreshes too. 409
   `CAPTURE_REPORT_CHANGED` → same plus the notice; 404 (key gone) → refetch, no toast. `checkedAt` does not change on
   confirm, so several confirms in a row work. Path-encode the key (corner keys contain `[`, `,`, `-`); test the URL.
3. **Name targets as the plan shows them** (walls are labelled by length, `FloorPlanCanvas.tsx` ≈ 115; no "Door 2" or
   "Wall 2"): "A door on the 3.20 m wall is 52 cm wide"; "The corner between the 3.20 m and 4.10 m walls is 84°";
   objects by category name plus the furniture list's "#n" (`scan-summary.tsx` ≈ 50–52); `formatLength`
   (`rooms/configurator.ts` ≈ 13) with cm/° rounding.
4. **Highlight:** existing props for opening/object/structure (`FloorPlanCanvas.tsx` ≈ 31–37), `selectedWall` for walls,
   a new `highlightCorner?: number` (vertex dot). Tapping a row selects it (`accessibilityState.selected`; colour is not
   the only cue) and scrolls the plan into view.
5. **"Fix in editor" only where the phone editor can fix it** (no deep-link; `editorUrl` has no panel/focus,
   `bridge.ts` ≈ 70–78): `CEILING_HEIGHT` (Room → Dimensions), `DOOR_WIDTH` and `OPENING_ABOVE_CEILING` (Room →
   Openings), `WALL_THICKNESS` (Room → Structures), each with a one-line hint naming the tab. `CORNER_ANGLE`,
   `OBJECT_OUTSIDE`, `OBJECT_WALL_CROSSING`: confirm only (owner decision below). `OBJECT_ANCHOR`: owner decision below.
6. **Opening a design:** extract `openRoom`/`newDesign` from `(tabs)/rooms.tsx` ≈ 55–65 into one shared helper,
   including `QUOTA_EXCEEDED` → `/plans` (≈ 51); `await queryClient.fetchQuery(designsKey)` before deciding to create
   (no duplicates); the button is disabled while busy.
7. **Polling:** `useRoom` gains options; `refetchInterval` 3000 while PENDING and < 30 s since this screen first saw
   PENDING, else false; `refetchIntervalInBackground: false`; `useFocusEffect(() => room.refetch())`. Returning from
   the editor shows PENDING and restarts the window. "Couldn't check yet" promises no time; Retry refetches and restarts
   the window.
8. **List badge** in the subtitle (`rooms.tsx` ≈ 94) and the row's `accessibilityLabel`; behaviour per the owner
   decision below.
9. **Card details:** the report is capped at 50 with confirmed ASKs last (`captureChecks.ts` ≈ 94–108): say "confirmed"
   without a number when items were cut. Status changes `accessibilityLiveRegion="polite"`; each button label includes
   the row sentence; font cap; `_one`/`_other` plurals.
10. **Tests:** no `setQueryData` on confirm; 404 path; key encoding; Fix hidden for `CORNER_ANGLE` and `OBJECT_*`; no
    create while designs are pending; `QUOTA_EXCEEDED` → `/plans`; polling restarts on PENDING after focus and stops
    once VALIDATED; `OBJECT_ANCHOR` ceiling and wall variants; unknown code → generic sentence; `CHECK_ERROR` hidden;
    corner highlight.
11. **Cuts:** no editor deep-link (follow-up per the owner decision below), no new endpoints, no REJECTED design work.

## Owner decisions after the review (2026-10-18; override anything above)
1. **`OBJECT_ANCHOR` rows offer "Change type" and "Looks right".** "Change type" opens the familiar type picker
   (extract the picker part of `capture/ObjectCorrections.tsx` into a reusable component; no `unknown`, no
   opening/surface keys) and calls the M8-12b room endpoint `PATCH /rooms/:id/captured-objects/:objectId`; a 409
   `ROOM_CHANGED` refetches the room with a notice; success invalidates `roomsKey` (the check re-runs, PENDING).
2. **The list badge is its own 44 pt button** that opens scan-summary (the check card); tapping the row still opens the
   editor.
3. **Unfixable on the phone** (`CORNER_ANGLE`, `OBJECT_OUTSIDE`, `OBJECT_WALL_CROSSING`): "Looks right" plus the note
   TR "Bu taramada düzeltilemiyor; gerekirse odanı yeniden tara." / EN "This can't be fixed in this scan; rescan the
   room if needed." An editor deep-link (`?panel=…&focus=…`) is a later task.
