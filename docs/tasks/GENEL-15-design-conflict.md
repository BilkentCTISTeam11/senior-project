# GENEL-15: No lost work when a design is edited on two devices

ClickUp: z8tj1j8tg0 (P0) and z8tj1hg571. Branch `fix/genel-tasarim-cakisma`, from `main` 18b45057c. Status: implemented and reviewed; the findings are repaired.

## Goal

A design that is open on two devices (or tabs) never loses work without the person's choice, and undoing back to the saved design
is not "unsaved".

## Cause

`PUT /designs/:id` is a compare-and-set on `baseVersion`, so the server never overwrites. The editor's only answer to the 409 was
"Yeniden yükle", which threw away everything since the last save. It also learned about the other device only by failing a save.
`undo`/`redo` set `dirty: true` without looking at the content.

## Decisions

- **The notice** (`editor/conflict/`). A conflict opens a notice with "Benimkini kopya olarak kaydet" and "Diğer sürümü aç" (asks
  once more, because the unsaved work here goes away). On a phone it ends before the tool rail and lies above an open sheet. Autosave and Ctrl+S send nothing while it is open; editing goes on.
- **Copy.** `POST /designs/:id/duplicate`, then `PUT` the scene of this device onto the copy with the copy's version, then the
  editor opens the copy. An edit made while the copy is being saved is saved onto it too, before the editor moves. If a step fails
  the copy is deleted again, the work stays in the editor and the reason is shown; if the copy cannot be deleted, its name is shown.
  The copy is named like the design on this device plus "(kopya)", as the server names every copy: two equal names in the list
  could not be told apart. Products that wait to be placed go along. Something unfinished (an unconfirmed door, an open form, half an area) would not
  be on the copy, so the notice asks to finish or cancel it first. When the request for the copy gets no answer, the notice says that a copy may exist;
  nothing is deleted by guessing. A button that cannot act now says why.
- **Replace** is offered only after the copy was refused with `QUOTA_EXCEEDED`. The confirmation names the version that is lost
  (time and number of products), and the save carries exactly that version: if the other device saves again, it is a new conflict.
- **Coming back** (`focus`, `visibilitychange`, `online`, and opening a design from the page's cache): one check, `GET /designs?roomId=`
  (the slim list, no scenes) and `GET /rooms/:id`. Never during a drag, a save, an AI request, a room save or a door/window save; it
  then runs once that is over (the editor looks every half second at its own state, not at the server). The answer is dropped when another design is open or a save landed meanwhile. No polling.
  - Nothing unsaved here: the newer design and room are loaded in place, with a toast. Undo history starts again.
  - Unsaved work here (also an unconfirmed door, an open kitchen, storage or modular draft, the room form): the notice, at once.
- **The room.** A room can change without a new design version. With unsaved work the newer room is taken through `takeRoom`, which
  moves the scene with it; with nothing unsaved design and room are loaded together, so no pointless save follows. The room form keeps
  its own 409 flow. The copy and the replace take the newer room first.
- **Old versions over new ones.** `adoptDesignVersion` (after a room save that also rewrote the design) takes only the next version.
  Before, a jump of two hid another device's save, and the next autosave overwrote it. A door/window save now adopts the next version with
  unsaved work too; before, moving a window with a curtain while something was unsaved was a conflict with oneself. The column drag now sends `baseUpdatedAt`, and a
  renamed room takes the room that came with the answer; both could write or hide an older room.
- **Room saves of this editor.** Any of them can rewrite the design on the server. `takeRoom` takes the new version for every caller, a design
  save waits while a room save is on its way (`roomSaves.ts`), and a refused save looks again after it. So they are never "another device".
  A door/window product that is fitted counts the design as saved only when nothing was edited while the request ran.
- **The room that counts is the one on the screen.** The check compares the server's room with the store, not with the page cache: a room that
  reached the cache alone let the next door save delete the other device's door.
- **Our own lost answer.** When a save got no answer (network) and the server's version is exactly the scene we sent, it is our own
  save: the editor takes the version and goes on, without a notice.
- **Undo.** The store keeps `savedContent`, the scene and name of the last load or save. Undo, redo and a cancelled drag compare with it:
  by identity first, and only then by content. No compare on a pointer move. A design whose saved content is unknown stays unsaved.
- **Leaving.** Closing the tab already warned. Inside the app (web) nothing did: now the design is saved first, and only if that fails
  a dialog asks. The phone app already asks. When the page goes to the background, unsaved work is saved at once: a phone may
  end the page without any event.

## Phone app

`apps/mobile` opens this web editor in a WebView (`app/editor/[designId].tsx`) and has no scene save of its own; it only renames,
duplicates and deletes. The same rules hold there. Nothing is changed in `apps/mobile`.

## Not in this change

- No API, schema or OpenAPI change, no version history, no local drafts.
- Two windows side by side, both in view, learn about each other at the next focus or save.
- A rename from the list does not raise the version. An open editor takes the name at the next return, not before.
- A design that was deleted on the other device: a save says that it is gone, and the work stays on the screen, but there is no way to keep it. For
  the owner: should it be saved as a new design?
- Leaving with only an unconfirmed door does not ask, as before.
- In presentation mode the notice shows when the mode ends; until then nothing is saved.
- After a copy in the phone app the native side still holds the first design's id: if the WebView is started again, the first design opens and the
  copy is in the list.

## Acceptance

Template and hand-drawn room, simultaneous change, undo, close and reopen, quota exceeded: sizes, products and positions without
loss; a conflict never writes an old version over new data; saves reopen on a phone (390 px) and a desktop.
`e2e/design-conflict.spec.ts` (two browser contexts, 1280 and 390 px) and the unit tests next to the code.
