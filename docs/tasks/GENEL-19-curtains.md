# GENEL-19: curtains in the editor

ClickUp: `z8tj1jaqrq` ("Perde hatalı ve mantıksız çalışıyor", title only). Branch `fix/genel-perde`. Web only: no API, schema, migration
or OpenAPI change, no new dependency, no flag. A saved design opens as it did.

Builds on 57-D (a curtain hangs only from a korniş or a rail), CV2-16d0 (openings and rails), CV2-21 (layers), 54-E (fade with the wall).
What those specs decided is not a fault here.

## 1. Reproduction

Rectangular 5 × 4 m room, seeded catalogue, 1280 px and 390 px. The seeded curtain models load (HTTP 200, no console error).

| Step | What happens | Verdict |
| --- | --- | --- |
| Curtain without a rail, with or without a window in the room | refused, the catalogue says to add a korniş or a rail on the window's card | decided (57-D) |
| "Korniş ekle (tavan)" | a thin track; nothing says that the fabric is chosen separately | **fault 2** |
| Curtain after the rail | hangs right, but the window stays selected too: two outlines, and the toolbar is the window's, so its bin deletes the window | **fault 1** |
| Look from outside | wall and fabric are gone, the korniş floats alone; from a low camera fully solid | a fault, left to PR #326 (section 4) |
| Duplicate on a long rail | the copy hangs past the end of the rail; after save and reload it has moved over the original | **fault 3** |
| Delete the window | rail and curtain stay with a warning (decided, CV2-16d0), but the rail is then on no card and cannot be removed | **fault 4** |
| Move, resize the window; room height; drag; undo and redo; two layers, open and close, save and reload | right | |

## 2. Fixes

1. **One selection.** Adding a curtain (`addItem`, `addCurtainToLayer`) goes through `selectionPatch`, like every other product (rule B3).
2. **An empty rail says what is missing.** The rail part of the window card shows first "Henüz perde yok." and "Perde seç", which opens the
   catalogue at the curtains. A curtain or a set chosen there hangs on that card's rail while it is empty. The catalogue passes the rail to
   its own adds only, and it is forgotten when that visit ends: the catalogue is closed, opened again or replaced by another sheet, another
   window or door is selected, the rail is gone, or a design is loaded. Every other add keeps the 57-D order. A rail with layers offers
   "Perde ekle" per layer instead; saved with empty layers while layers are off it takes no curtain, and the card says so.
3. **A copy takes a free place on the rail.** It is placed with its width, over no curtain of the rail; a free place right beside another curtain
   or at a rail end is found too. With none, the duplicate is refused with the existing notice. That notice now has a solid ground and leaves
   the tool rail free on a phone: its text was hard to read over the room and its close button lay under the rail.
4. **A rail that no card shows can be removed.** The "Kapı & pencere" sheet lists such rails after the openings, with length, place and curtain,
   and the same remove button and question as a card. It says "Altında pencere ya da kapı yok." only when that is so; a second rail over a
   living opening gets a neutral text. Rails of designed openings are not listed: they go with their opening.
5. **A window's card shows the window's own rail** (`railOfOpening`). The engine's `railOverOpening` returns the first match, which can be a
   leftover the window was moved over. Of all matches the web takes the one that belongs to the opening, then the one whose curtain hangs in
   front of it, then the largest overlap, then the nearest centre. Overlap alone is not enough: the engine trims the window's own rail beside
   the leftover, so the leftover can cover more of the window.
6. The buttons of the rail are 44 px high; the remove question is announced and takes the focus, and the focus stays in the sheet afterwards.

Files: `editor.store.ts`, `curtainRailOwner.ts` (new), `PlacementNotice.tsx`, `sheets/StyleSheets.tsx`,
`sheets/CurtainRailParts.tsx` (new), `sheets/CatalogSheet.tsx`, `locales/{tr,en}.json`. The size guard of scene-engine
(`itemDims.guard.test.ts`) lists the one new reading of a curtain's width.

Known limit (engine, not changed here): a rail has no stored owner. A leftover rail that a living window was moved over counts as that window's
from then on, so it follows the window's next move; where the two rails overlap, a curtain counts as the first one's
(`railAt`) and moves onto it at the next re-hang. With #326 that re-hang comes with the add itself when it raises the rail.
On a phone, where the catalogue stays open, a second curtain picked in the same visit for such a window may then land on the first one.

## 3. Acceptance

- After adding a curtain only the curtain is selected; Delete removes it, one undo brings it back.
- With two empty rails, "Perde seç" on the second window hangs the curtain on the second window's rail.
- That choice does not outlive the catalogue visit, and an add from elsewhere (AI panel, waiting products, `?place=`) never uses it.
- A duplicated curtain is wholly on the rail, over no other curtain, and has the same place after save and reload; a refusal is seen.
- A rail whose window is deleted can be removed in the sheet, with its curtains, in one undo step.
- A window moved over a leftover rail keeps the rail with its curtain on its card; the listed one is empty.
- Tests: vitest for each fix; `apps/web/e2e/curtain-faults.spec.ts` at 1280 px and 390 px.

## 4. Not touched

`planDrawing.ts`, `planShell.ts`, the code of scene-engine, the layer rules, where a second curtain from the catalogue goes when every rail is taken (proposal 1), the rail heights and the sizes of curtains.

**The korniş seen from outside.** This branch first let each korniş fade out with its own wall. That is taken out again: PR #326
(`fix/curtain-fabric-visible`) answers the same report the other way round, by keeping the fabric as a ghost on a ceiling korniş, and hiding
the korniş would undo it. #326 also raises a wall rail to the height of its curtain, so the rod no longer cuts through the fabric.

## 5. Proposals for the owner (not built)

1. A second curtain with every rail taken lands exactly on the first one, without a word (57-D). Turn `CURTAIN_LAYERS_ENABLED` on, or say so.
2. The refusal "add a korniş first" could carry a button that adds the korniş to the window and hangs the curtain.
3. A curtain is never scaled: a 230 cm curtain ends 36 cm above the floor in a 270 cm room, and 86 cm above it in a 320 cm room.
4. In a room without a window the refusal still speaks of the window's card. It could say to add a window first.
