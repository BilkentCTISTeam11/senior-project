# P3-quota — the room quota counts homes (Q-A)

Status: spec, rev 2 (2026-11-10, after the architect review). Owner decision 2026-11-10 closes Q-A (`P3-0-home-model.md` §8) and replaces the interim
rule D1 (`P3-2-multi-room-capture.md` §5.6): **a home counts as one unit of the room quota, however many rooms it has,
up to 30 rooms per home.**

## 1. Today

- `EntitlementsService.entitlementsOf` (`apps/api/src/entitlements/entitlements.service.ts:96-99`) sets
  `rooms.used = count(rooms where deletedAt is null)`; `assertUser('room.create')` checks `used + 1 <= plan.roomQuota`.
- Callers: `RoomsService` create (`rooms.service.ts:887`, used by manual create, `/rooms/capture` and, with
  `withHome: false`, by home capture `home-capture.service.ts:writeRoom`), `room-draft.service.ts:71` (AI draft),
  `sharing.service.ts:336` (copy of a shared room).
- Plans: free `PLAN_FREE_USER_ROOMS` (default 3), premium 10 (`bootstrap/plans.ts`).
- Every room normally has one `HomeSpace` (`room_id` unique); a room made outside home capture gets its own home.
  The dev DB has 6 live rooms without a space (legacy rows), so the rule must cover them.
- `POST /homes/:id/spaces/move` (`homes.service.ts:528-594`) only moves the room of a single-room home into another live
  home that has live spaces, and soft-deletes the source home. It never creates a home. `HOME_LIMITS.spaces = 200`.
- Deleting the last live room of a home soft-deletes the home in the same transaction (`afterRoomDeleted`); a locked
  home is always live. There is no room restore.
- The `room.create` check runs outside the caller's transaction and without a lock (`rooms.service.ts:887`), so two
  parallel creates can both pass today. Share-copy already checks under a user lock.
- The phone uploader pauses on `QUOTA_EXCEEDED` (`apps/mobile/src/capture/homeUploader.ts`); the owner's 17-room home
  stops at room 11 on premium.

## 2. Rule

- **Unit.** `rooms.used` = number of distinct homes that hold a live, non-template room of the user, plus live rooms
  with no home space (legacy rows):
  ```sql
  SELECT count(DISTINCT COALESCE(s.home_id, r.id))::int
  FROM rooms r LEFT JOIN home_spaces s ON s.room_id = r.id
  WHERE r.user_id = $1 AND r.deleted_at IS NULL AND r.is_template = false
  ```
  (check the current `room.count` filter and keep the same room filter; uses `rooms_user_id_idx` and the unique
  `home_spaces.room_id`, no new index, no migration). The field name `rooms` and the plan column `room_quota` stay; the
  OpenAPI shape does not change.
- **Creating a room**
  - with its own new home (manual create, AI draft, shared copy, `/rooms/capture`, first room of a home scan): needs
    `used + 1 <= limit`;
  - into a home that has a live room (later rooms of a home scan): no quota use, only the cap;
  - defensive: home capture into a locked home with zero live rooms counts as a new unit.
- **Cap per home.** `HOME_LIMITS.rooms = 30` live rooms per home, every plan. Enforced in home capture `writeRoom`
  (replacing the `HOME_LIMITS.spaces` check there) and on the target of `moveSpace`. `HOME_LIMITS.spaces` stays as an
  inert backstop for other writers. Error: the homes module's `HOME_LIMIT` with `details: { what: 'rooms', limit: 30 }`
  (`what` is new; existing `HOME_LIMIT` errors gain their own `what` — `spaces`, `levels`, `connections` — and keep
  `limit`).
- **Move** always frees a unit; it needs only the cap on the target, under the home locks it already takes.
- **Plan downgrade.** `used` may exceed the new limit: new homes are blocked, rooms can still be added to an existing
  home. Intended.
- **Existing accounts.** No data change; the new count is never higher than the old one. Replays count nothing.

## 3. API changes (part A)

- `EntitlementsService`: the count above; a transaction-aware `assertRoomCreate(userId, tx)` that takes the user lock
  (`withUserLock`, held to commit), counts and checks. `assertUser('room.create')` keeps its meaning ("adds a unit")
  for the advisory callers (`room-draft.service.ts:71`) and for share-copy, which already holds a user lock and passes
  its `tx`.
- `RoomsService` create: the check moves inside the write transaction and uses `assertRoomCreate`; a new option
  `intoLiveHome?: boolean` (also on `createCaptureInTx`) skips it.
- `home-capture.service.ts:writeRoom`: after `lockHome`, count the home's live rooms; `>= 30` gives the cap error;
  `> 0` sets `intoLiveHome`; `0` (or a new home) pays a unit. Lock order is always home, then user.
- `homes.service.ts:moveSpace`: cap on the target next to the existing limit check.
- Optional (part C): share-copy takes the same lock helper instead of its own `FOR UPDATE`.

## 4. Clients (part B)

- Phone uploader (`apps/mobile/src/capture/homeUploader.ts:225`): a `HOME_LIMIT` with `details.what === 'rooms'`
  pauses with "Bir evde en çok 30 oda olabilir." / "A home can have at most 30 rooms."; other `HOME_LIMIT`s keep the
  present text with its numbers corrected. Check `home-review.tsx` (`layoutLimit`) for the same text.
- Copy only, no logic: every string that calls the allowance "rooms" says "ev ya da tek oda" / "home or single room";
  plan lines: "N ev ya da tek oda (ev başına 30 odaya kadar)". Places: mobile `tr.json`/`en.json` (the plan, quota
  notification, rooms tab, configurator, place-product and profile strings that mention the room limit), web
  `tr.json`/`en.json` (rooms page, profile, plans). The gating code (`used >= limit` disables "new room") stays: a
  manual create always makes a home.

## 5. Tests

- Unit: the count (home with 3 rooms = 1, two single-room homes = 2, room without space = 1, template rooms ignored);
  `assertRoomCreate`; `intoLiveHome`.
- e2e (`keyif_roomplan_e2e`, Redis DB 13 only): with `roomQuota = 1`, a home scan of 3 rooms saves all three and a
  second home's first room gets `QUOTA_EXCEEDED`; room 31 of a home gets `HOME_LIMIT` with `what: 'rooms'`; a move
  into a home with 30 rooms is refused, a move into a smaller one works and frees a unit; deleting the last room of a
  home frees the unit; two parallel first-room creates at `roomQuota = 1` give exactly one success.
- Existing quota e2e files keep their intent; fixtures that relied on per-room counting are adjusted.
- Mobile: uploader test for the cap pause.

## 6. Notes for the owner

- The design quota still counts designs per room (free 3, premium 30): a 17-room home can be scanned on any plan, but
  designing every room needs 17 designs.
- Rooms made separately and moved into one home pay one unit; bounded by the 30-room cap.
- No plan value changes. No `nest build` / `openapi:export` in the shared worktree.
