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
| "Korniş ekle (tavan)" | a thin track; nothing says that the fabric is chosen separately | **fault 3** |
| Curtain after the rail | hangs right, but the window stays selected too: two outlines, and the toolbar is the window's, so its bin deletes the window | **fault 1** |
| Look from outside | wall and fabric are gone, the korniş floats alone; from a low camera fully solid | **fault 2** |
| Duplicate on a long rail | the copy hangs past the end of the rail; after save and reload it has moved over the original | **fault 4** |
| Delete the window | rail and curtain stay with a warning (decided, CV2-16d0), but the rail is then on no card and cannot be removed | **fault 5** |
| Move, resize the window; room height; drag; undo and redo; two layers, open and close, save and reload | right | |

## 2. Fixes

1. **One selection.** Adding a curtain (`addItem`, `addCurtainToLayer`) goes through `selectionPatch`, like every other product (rule B3).
2. **The korniş goes with its wall.** Each korniş takes the smaller of the ceiling-item fade and its wall's fade. Seen from inside or from
   above with the wall shown, nothing changes. The render hand-over still contains a korniş that the live view hides.
3. **An empty rail says what is missing.** The rail part of the window card shows, first in the block, "Henüz perde yok." and "Perde seç", which opens the catalogue at the
   curtains. The curtain chosen there hangs on that card's rail, while it is empty; every other add keeps the 57-D order. A rail
   with layers (CV2-21) offers "Perde ekle" on each empty layer, so the line is not shown there.
4. **A copy stays on the rail.** The copy is placed with its width, as add and move do; when it does not fit beside the original, the
   duplicate is refused with the existing notice.
5. **A rail without a window can be removed.** The "Kapı & pencere" sheet lists such rails after the openings, with the same remove button and
   question as on a window's card. Rails of designed openings are not listed: they go with their opening.

Files: `editor.store.ts`, `three/CeilingKornis.tsx`, `sheets/StyleSheets.tsx`, `sheets/CurtainRailParts.tsx` (new), `locales/{tr,en}.json`.

## 3. Acceptance

- After adding a curtain only the curtain is selected; Delete removes it, one undo brings it back.
- From outside, high or low, no korniş is left where its wall is faded out; from inside it is solid.
- With two empty rails, "Perde seç" on the second window hangs the curtain on the second window's rail.
- A duplicated curtain is wholly on the rail and has the same place after save and reload.
- A rail whose window is deleted can be removed in the sheet, with its curtains, in one undo step.
- Tests: vitest for each fix; `apps/web/e2e/curtain-faults.spec.ts` at 1280 px and 390 px.

## 4. Not touched

`planDrawing.ts`, `planShell.ts`, scene-engine, the layer rules, the rail heights and the sizes of curtains.

## 5. Proposals for the owner (not built)

1. A second curtain with every rail taken lands exactly on the first one, without a word (57-D). Turn `CURTAIN_LAYERS_ENABLED` on, or say so.
2. The refusal "add a korniş first" could carry a button that adds the korniş to the window and hangs the curtain.
3. A curtain is never scaled: a 230 cm curtain ends 36 cm above the floor in a 270 cm room, and 86 cm above it in a 320 cm room.
4. In a room without a window the refusal still speaks of the window's card. It could say to add a window first.
5. On a wall rail a 230 cm curtain reaches above the rod, because the rail sits 15 cm over the window head.
