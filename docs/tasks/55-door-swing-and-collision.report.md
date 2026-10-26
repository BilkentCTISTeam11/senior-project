# 55 — Report: doors open and close; items in a door's swing are caught

Implemented by Claude on `feature/editor-fixes` (PR #24).

- **A. Swing:**
  - A door's card has "Açılış yönü": Yok, İçe sola, İçe sağa, Dışa sola, Dışa sağa. It saves
    through the room PATCH; a draft keeps it until confirmed (`setOpeningDraftSwing`).
  - New doors start as İçe sola, outer and interior wall alike. Before this, editor doors were
    `NONE`, so the swing check never applied to them.
- **B. Open/closed view:**
  - "Kapıyı aç" / "Kapıyı kapat" (view state `openDoors`, not saved, outside undo) turns the leaf
    90° about its hinge jamb in the swing's direction. A double door opens both halves; a fitted
    door product turns as one leaf.
  - An interior-wall door turns on its first face (INWARD toward it, OUTWARD through to the
    other side). The other face hides its leaf while the door is open.
- **C. Interior-wall doors (scene-engine, `94bb462`):**
  - `swingArc` generalises the arc to any face. `DOOR_SWING` (BLOCK, floor items, not rugs) now
    covers interior-wall doors on the side they open toward.
  - Their arc is drawn on the floor in 3D.

## Tests

- Unit:
  - `structureOpenings.test.ts`: swing on each side, and NONE;
  - `editor.store.test.ts`: default swing, draft swing, open toggle outside history.
  - scene-engine 274 and web 269, all pass. Lint and typecheck clean.
- Browser (`placement-and-view`, mobile + desktop): set a swing, see it saved, show the door
  open, and a chair in its swing gets `DOOR_SWING`.
  - Wider run (`opening-draft`, `opening-products`, `interior-walls`, `placement-and-view`,
    `render`): **33 passed**, 0 failed.
- Screenshot checked: an interior-wall door shown open with its arc.

## Manual test steps

1. Kapı & pencere: on a door pick "İçe, sağa", then "Kapıyı aç". The leaf turns into the room
   from its right jamb, and the arc on the floor matches.
2. Put a chair inside the arc: it is blocked (red). Move it out: fine.
3. Add a door to an interior wall and set "Dışa, sola". It opens to the wall's other side and
   blocks items there.
