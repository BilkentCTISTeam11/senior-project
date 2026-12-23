# GENEL-02: a full room or design quota keeps the person's work

- Status: implemented on `fix/genel-oda-kotasi`, not merged
- ClickUp: z8tj1ha3rw (second room lands on the subscription screen), z8tj1hwxr1 (accepting a shared room)
- Area: `apps/web` only

## Problem

Reported on live: adding another room opens the subscription screen; after a choice there the person stays on it and
the room is not added.

Reproduced on main 858bc075f with fresh free-plan users (3 rooms, 3 designs):

1. Room quota full: `POST /rooms/rect` answers 403 `QUOTA_EXCEEDED` with `details { action: 'room.create', used: 4,
limit: 3, scope: 'room' }`. The configurator navigates to `/plans`. The only buttons there are "Aylık" and "Yıllık"
   (paid plans are not on sale), nothing leads back, and the browser's back button shows an empty form.
2. Design quota full, room quota not: the room **is** created, then `POST /designs` is refused and the person is sent to
   `/plans` with no word about the saved room. Saving again creates a second room.

`used` in the error is the count including the refused item; `quotaParams` (`@keyif/api-client`) turns it into the
current count.

## Cause

Four places answer `QUOTA_EXCEEDED` with `navigate('/plans')`, which unmounts the page and its state:
`RoomConfiguratorPage.tsx`, `RoomTemplatesPage.tsx`, `RoomsPage.tsx`, `rooms/useOpenRoom.tsx` (also used by
`HomeDetailPage.tsx`). The first two also keep no record of the room they have already created.

## Behaviour

- **One message.** `components/SaveErrorAlert.tsx` shows a failed create in the normal danger alert. For
  `QUOTA_EXCEEDED` it names what is full (rooms, designs, placed products), the current number and limit when the error
  carries them, what can be done now (delete or open an existing one), and links to "Odalarım" (not on that page itself)
  and to the plans. It follows the pattern of `BuildingsPage` (alert plus a link the person chooses to click). Every
  other error reads `toErrorText` as before. No text promises a purchase. The alert scrolls into view, because the button
  that failed can be far below it (the pinned save button on a phone, a long room list).
- **Nobody is moved.** The four places keep their form or dialog open with everything in it. On `/rooms` a failed dialog
  action is shown inside the dialog (it used to be behind the overlay).
- **Way back.** The link hands `/plans` the address it was clicked on; the page then shows a back button
  (`PageHeader`), which goes one step back in the history.
- **The drawing survives.** No draft store existed for the configurator. `rooms/roomDraft.ts` keeps one in
  `sessionStorage`, written when the room is refused for quota and kept up to date with later edits. The configurator
  restores it on mount (back button, back link, reload, or "New room" after deleting one) and says so, with a "start
  over" button. The entry carries the user id: another account never sees it and removes it. An entry with the wrong
  shape is removed too; a drawing that is only not valid yet is kept.
- **When the drawing is deleted.** The room is created; "start over"; sign-out; account deletion; a session the server
  ended (suspended account, session closed from another device or by an admin, a removed team member). An expired
  sign-in keeps it: the same person continues after signing in again. A password reset clears only the sign-in, so in the
  tab where it was done the drawing stays for the same account, and another account that opens the configurator there
  removes it. A refusal that arrives after sign-out writes nothing.
- **Room saved, design refused.** The configurator and the templates page then replace their form with
  `rooms/useNewRoomDesign.tsx`: the room is saved, its design is not, and the button creates only the design. The saved
  room is remembered in the history entry's state, so the back button returns to the same choice instead of a form that
  would create a second room; a successful retry replaces that entry. This holds for every failure of the design call, not only the quota. If the room was
  deleted meanwhile (404) the form comes back with the error: with its content if the person never left the page, empty
  after plans and back (the drawing was deleted when the room was saved). Focus moves to the heading of this screen.
- **Invitation.** The API already refuses the copy in one transaction and leaves the invitation unused.
  `InvitePage` shows the shared message, says the invitation was not used, and keeps its button. It says that the same
  link works after making space, except for a design with more products than the plan allows in one room.
- **What counts as a design.** The API counts standalone designs plus home designs (`countDesignUnits`); deleting one
  room's design inside a home design frees nothing, and the message says so.
- **Placing a product.** The "Odalarım" link carries `place` and `compose`, which `/rooms` already reads.
- **Save bar on phones.** Below `md` the configurator's pinned save bar sits above the fixed bottom navigation, which
  used to cover part of it.

## Files

`apps/web/src`: `components/SaveErrorAlert.tsx`, `rooms/roomDraft.ts`, `rooms/useNewRoomDesign.tsx` (new);
`pages/RoomConfiguratorPage.tsx`, `pages/RoomTemplatesPage.tsx`, `pages/RoomsPage.tsx`, `pages/InvitePage.tsx`,
`pages/PlansPage.tsx`, `rooms/useOpenRoom.tsx`; `auth/auth.api.ts`, `api/client.ts`, `assistant/chat.api.ts` and
`pages/auth/DeleteAccountPage.tsx` (session ends); `i18n/locales/{tr,en}.json`; tests next to
them; `apps/web/e2e/room-quota.spec.ts` (new) and `apps/web/e2e/rooms.spec.ts` (it asserted the redirect).

## Acceptance criteria

1. Room quota full in the configurator: the address and every field stay, the alert shows "3 / 3" and both links.
2. Plans and back (page button, browser back, reload): the drawing is there, in quick and freeform mode.
3. The draft is gone after the room is created and after the session ends listed above, and is not shown to another
   account.
4. Room created, design refused: the page says so; retrying and coming back never create a second room.
5. Templates, the design dialog and duplicate on `/rooms`, and the dialog on a home page stay open with their input.
6. A refused invitation explains the full quota, stays unused, and works from the same page once there is space.
7. At 390 px no text overflows and the save button is not under the bottom navigation.

## Not touched

`apps/web/src/editor/**`, API, Prisma schema, OpenAPI, api-client, plan limits, payment, `apps/mobile`, and
`BuildingsPage` (it already keeps its form).

## Mobile (read only, for a follow-up)

- `app/rooms/configurator.tsx` replaces the screen with `/plans`, so the drawing is lost, and so is the `createdRoom` it
  otherwise uses to avoid a second room after a refused design.
- `app/rooms/templates.tsx` pushes `/plans`: the choice survives, but "use this template" again creates a second room when
  only the design was refused.
- `rooms/openRoom.ts` and `app/(tabs)/rooms.tsx` push `/plans` and lose nothing but a typed design name; the person is
  still moved away from what they were doing.
