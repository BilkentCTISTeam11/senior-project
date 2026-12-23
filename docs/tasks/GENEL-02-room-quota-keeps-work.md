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
  over" button. The entry carries the user id: another account never sees it and removes it. It is deleted when the room
  is created, on "start over" and on sign-out.
- **Room saved, design refused.** The configurator and the templates page then replace their form with
  `rooms/useNewRoomDesign.tsx`: the room is saved, its design is not, and the button creates only the design. The saved
  room is remembered in the history entry's state, so the back button returns to the same choice instead of a form that
  would create a second room; a successful retry replaces that entry. This holds for every failure of the design call, not only the quota. If the room was
  deleted meanwhile (404) the form comes back.
- **Invitation.** The API already refuses the copy in one transaction and leaves the invitation unused.
  `InvitePage` shows the shared message, says the invitation is still valid, and keeps its button.

## Files

`apps/web/src`: `components/SaveErrorAlert.tsx`, `rooms/roomDraft.ts`, `rooms/useNewRoomDesign.tsx` (new);
`pages/RoomConfiguratorPage.tsx`, `pages/RoomTemplatesPage.tsx`, `pages/RoomsPage.tsx`, `pages/InvitePage.tsx`,
`pages/PlansPage.tsx`, `rooms/useOpenRoom.tsx`, `auth/auth.api.ts` (sign-out), `i18n/locales/{tr,en}.json`; tests next to
them; `apps/web/e2e/room-quota.spec.ts` (new) and `apps/web/e2e/rooms.spec.ts` (it asserted the redirect).

## Acceptance criteria

1. Room quota full in the configurator: the address and every field stay, the alert shows "3 / 3" and both links.
2. Plans and back (page button, browser back, reload): the drawing is there, in quick and freeform mode.
3. The draft is gone after the room is created and after sign-out, and is not shown to another account.
4. Room created, design refused: the page says so; retrying and coming back never create a second room.
5. Templates, the design dialog and duplicate on `/rooms`, and the dialog on a home page stay open with their input.
6. A refused invitation explains the full quota, stays unused, and works from the same page once there is space.
7. No text overflows at 390 px.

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
