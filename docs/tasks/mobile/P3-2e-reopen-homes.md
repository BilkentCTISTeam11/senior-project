# P3-2e — Reopen saved homes, My Rooms by home, edit after saving

Status: spec rev 2, 2026-11-09 (§6 architect review applied; it overrides §2–§4). Branch `feature/p3-0-home-model`.

**Origin.** The owner, in phone tests E13 (2026-11-08) and E15 (2026-11-09):
- after saving, a home's room sheet cannot be reopened;
- on a saved hanging wall only the thickness can change, not the drop.

P3-2 §9 lists P3-2e as `homes/[id].tsx`, the rooms-tab grouping and a mini plan.

## 1. Today (verified 2026-11-09)
- **My Rooms is a flat list.** `(tabs)/rooms.tsx` lists `useRooms()`. The row actions are: open in the editor, scan summary,
  rename, new design and delete. There is no home grouping and no route to edit openings or walls. Room responses
  already carry `homeId` / `spaceId` (`rooms/dto/room.response.ts:42-51`).
- **There is no mobile homes route.** The home review (`rooms/home-review.tsx`) needs the local capture ledger
  (`useHomeCaptureStore.sessions[session]`). Once the ledger is gone, the home cannot be reached.
- **The API is ready.**
  - `GET /homes` gives summaries: id, name, levelCount, spaceCount, primaryRoomId, updatedAt.
  - `GET /homes/:id` gives levels, spaces with `room` slices, and connections.
  - PATCH home, level and space are available. Mobile already has `fetchHome` / `useHome`, `updateHomeSpace`,
    `renameHomeLevel` and `renameHomeRoom` (`capture/homeCapture.api.ts`).
- **`HomeRoomOpenings` does not depend on the ledger.**
  - It loads the full room (`GET /rooms/:id`) and saves with a full-replace PATCH plus `baseUpdatedAt` (409 reloads).
  - Inputs: `homeId`, `roomId`, `roomName`, `home?`, `spaceId?`, `placedSpaceIds?`, `connectedIds`, `disabled`, `onClose`.
  - `placedSpaceIds` only feeds the neighbour-door hints and may be omitted.
- **Drop editing is missing only in the UI.** `withDrop`, `maxDropCm`, `dropCmOf` and the `MIN_`, `MAX_` and `DROP_STEP_CM`
  constants exist (`interiorWallEdits.ts:144-170`). `structuresPatchBody` keeps or deletes `drop`. Only the adder has a
  stepper (`InteriorWallAdder.tsx:83-202`).

## 2. Design
### E1 My Rooms grouped by home (`(tabs)/rooms.tsx`)
- New `useHomes()` hook on `GET /homes`, with React Query and the same owner cache keys as `useRooms`.
- **Layout:**
  - A section per home **with more than one space**: header with the home name, "{n} oda · {k} kat" / "{n} rooms ·
    {k} floors" and a chevron. It opens the home screen (E2).
  - Under the header, that home's rooms, sorted by level and then name.
  - Rooms whose home has one space (every legacy or single-room scan) stay in a plain "Odalar" / "Rooms" section,
    exactly as today.
- The row actions stay as they are. Add one action, "Açıklıklar ve duvarlar" / "Openings and walls", which opens
  the E3 sheet. It is shown only for `source === 'CAPTURE'` rooms.
- **Loading and errors:** if `GET /homes` fails, fall back to the flat list (today's behaviour) with no error banner.
  Rooms still load on their own.

### E2 Home screen (`app/homes/[id].tsx`, new)
- **Data:** `useHome(id)` (GET /homes/:id) only, with no ledger. Header: the home name (rename through PATCH home with
  `baseUpdatedAt`; 409 reloads).
- **Levels**, in elevation order. Each is a card with its name (rename through the existing `renameHomeLevel`) and its rooms.
- **Room row:**
  - name, chip and kind label, area (from the room slice's `floorPolygon`);
  - "{d} kapı bağlantısı" / "{d} door links" (from `connections`);
  - tap opens a small action list:
    - "Açıklıklar ve duvarlar" (E3);
    - "Editörde aç" / "Open in editor" (the existing editor route);
    - "Yeniden adlandır" / "Rename" (the existing `renameHomeRoom`).
  - `room.invalid` rows show "Bu oda açılamıyor" / "This room can't be opened" and no actions.
- **Out of scope:**
  - the mini plan (it moves to P3-3);
  - moving spaces between levels;
  - adding or removing rooms and levels;
  - deleting a home.
- **Accessibility:** one header per level; rows are buttons with a spoken summary.

### E3 Reopen the room sheet
- Mount `HomeRoomOpenings` from E1 and E2 with:
  - `homeId`, `roomId`, `roomName`;
  - `home` = HomeDetail;
  - `spaceId`;
  - `connectedIds = connectedOpeningIds(home, spaceId)`;
  - no `placedSpaceIds` (no neighbour hints);
  - `disabled = false` once the home and room are loaded.
- Everything the sheet already does then works after saving: openings, interior walls, thickness, "Bu bir dolap",
  the ceiling area and the add-wall sheet.
- **Linked openings:** the sheet already protects linked openings. Editing does not rebuild connections.
- **Home review:** `home-review.tsx` stays the post-capture flow. It is not changed except where E3 shares a helper.

### E4 Edit a saved wall's height (`InteriorWallList`, wired in `HomeRoomOpenings`)
- **Selected hanging wall.** Under the thickness steps, show:
  - the line "Tavandan sarkma: {cm} cm" / "Drop: {cm} cm";
  - −5 and +5 steps within `MIN_DROP_CM` to `min(MAX_DROP_CM, maxDropCm(room, wall))`, with a disabled step and its reason
    at a limit;
  - a button "Tam boy yap" / "Make full height".
- **Selected full-height wall with no structure openings.** Show the button "Tavandan sarkan yap" / "Make hanging"
  (default 40 cm, clamped). Only when the server capability `structure-drop@1` is present, as in the adder.
- **Validation:**
  - Each change runs `interiorDraftIssues` with the real room (raised and ceiling areas).
  - "Make full height" is refused with the reason when the full wall would block an opening or door swing, or cross
    another wall (the adder's reasons, applied as for a new full wall).
  - The result is announced in the list status, like thickness ("İç duvar {n} artık tavandan {cm} cm sarkıyor.
    Kaydetmeyi unutma.").
- **Undo and dirty state:** the same as thickness. Stepping back to the stored value makes Save inactive again.

## 3. Parts
| Part | Scope |
|---|---|
| e1 | E1, E2, E3: `useHomes`, grouping, home screen, sheet mounting, i18n, Jest |
| e2 | E4: the drop and "make full / make hanging" controls, Jest |

The two parts can run in parallel. e1 owns `rooms.tsx`, `homes/[id].tsx` and the hooks; e2 owns `InteriorOpeningList.tsx`
and the drop wiring in `HomeRoomOpenings.tsx`. e1 only mounts the sheet.

## 4. Tests
**e1:**
- the grouping (a multi-space home is a section, a one-space home stays in the plain list);
- the homes list failing falls back to the flat list;
- the home screen renders levels and rooms;
- rename level and home, with a 409 reload;
- an invalid room shows no actions;
- the sheet opens without a ledger.

**e2:**
- the drop steps and the clamp over a raised floor;
- "Make full height" allowed, and refused with its reason;
- "Make hanging" hidden without the capability and hidden on a wall with openings;
- the PATCH body carries, changes and deletes `drop`;
- stepping back makes Save inactive.

## 5. Phone test (E16)
1. Odalarım: the home scanned on 8–9 November is a section; tapping it opens the home screen with its floors and rooms.
2. Living room → "Açıklıklar ve duvarlar": the sheet opens with the plan pinned. Change a wall's thickness, then save.
3. Select the hanging wall from E15: change its drop to 50 cm, then save. In the editor it now hangs 50 cm.
4. "Tam boy yap" on it: refused with the reason if it is over the passage, otherwise allowed.
5. Rename a floor and the home. The names stay after closing and reopening the app.

## 6. Rev 2 (architect review) — overrides §2–§4
- **R1 Neighbour hints off.** E3 passes `placedSpaceIds = new Set()`, not `undefined`, because `undefined` means "every
  space counts" (`homeReview.ts:145-148`). That keeps `neighbourDoorHints` and `widthMismatches` empty, and no
  apply buttons appear.
- **R2 Cache.**
  - `useHomes` uses the key `['homes','list']`.
  - `refreshRooms` (`rooms/rooms.api.ts:29`) also invalidates `['homes']` (the list and every detail). That covers
    `afterHomeEdit`, `saveRoomOpenings`, room rename and delete.
  - Grouping is derived from live data, so a home that drops to one room moves to the plain list.
  - `GET /homes` runs `sweepUser` (a write on a read path, idempotent). Fetch it with `staleTime` 60 s and not on every tab
    focus; the room list keeps its focus refresh.
- **R3 Section membership and order.** Membership comes from `Room.homeId`. Inside a section, rooms are ordered by name.
  Level order is shown only on the home screen (E2). Section order: most recently updated home first.
- **R4 Make full height / make hanging.**
  - Reuse the thickness path: a `wallHeightStep(checkRoom, structures, wallId, change)` beside `wallThicknessStep` in
    `wallThickness.ts`. It runs `newInteriorWallReasons` with the list **without** the edited wall, plus
    `interiorDraftIssues`, and the retrim rules (`isHangingWall` changes).
  - "Back to stored" compares with the `loaded` structures, as thickness does.
  - When `maxDropCm < MIN_DROP_CM`, the steps are disabled and the reason (the headroom text) is shown, never hidden.
  - The stepper and "make full height" on an existing hanging wall are not capability-gated, because they only keep
    or remove `drop`. "Make hanging" is gated by `structure-drop@1`.
  - Hidden-by-ceiling goes through the existing `warnings` prop.
- **R5 Shared host.** e1 adds `SavedRoomOpenings` (`capture/SavedRoomOpenings.tsx`), which does `useHome(homeId)` and mounts
  `HomeRoomOpenings` with `connectedIds`, `spaceId` and `placedSpaceIds = new Set()`. rooms.tsx and `homes/[id].tsx` use it.
  The action is hidden when `room.homeId` or `room.spaceId` is null.
- **R6 E2 details.**
  - Area uses a shoelace helper on `floorPolygon`.
  - Door links count the `connections` that touch the space and are not `stale`.
  - Levels are ordered by `sortOrder`.
  - Rows use `room.name`.
  - The home screen has error and retry states.
  - Route: `<Stack.Screen name="homes/[id]">` in `app/_layout.tsx`, pushed with
    `router.push({ pathname: '/homes/[id]', params: { id } })`.
- **R7 i18n namespaces.** e1 uses `homes.*` and `rooms.homeSections.*`. e2 uses `capture.openings.wallHeight.*`.
- **R8 Added tests.**
  - The tab opens the sheet with empty `placedSpaceIds`, and no hints are shown.
  - A sheet without `spaceId` is read-only.
  - The drop PATCH keeps `drop` unchanged or deletes it.
  - "Make full height" refused over a passage, and allowed elsewhere.
  - Steps disabled with the reason when there is no headroom.
