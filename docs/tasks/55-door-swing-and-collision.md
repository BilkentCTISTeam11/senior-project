# 55 — Doors open and close; items in a door's swing are caught

Status: in-progress
Branch: `feature/editor-fixes` (PR #24)
ClickUp: z8tj1h95w5 (N2H, from Arda; no description: "kapı açılır kapanır halde olması ve oraya ürün konulduğunda collision olacak mı kontrolü")

Today:
- `DOOR_SWING` (BLOCK) already catches a floor item inside an inward door's arc.
- In the editor, though, the swing cannot be chosen, and a door added there gets `swing: 'NONE'`,
  so the arc and the check never apply.
- The leaf is always drawn shut.

## Scope

- **A. Swing:**
  - A door's card offers "Açılış yönü": Yok, İçe sola, İçe sağa, Dışa sola, Dışa sağa. It
    saves through the room PATCH, like the size.
  - A new door starts as İçe sola, like the room configurator's.
- **B. Open/closed view:**
  - "Kapıyı aç" / "Kapıyı kapat" on the card turns the leaf 90° about its hinge, in the swing's
    direction. A double door opens both halves; a door product's model opens as one leaf.
  - This is view state only, not saved and outside undo.
- **C. Interior-wall doors (50-E):**
  - Their swing gets the same arc check. INWARD opens toward the wall's first face and OUTWARD
    toward the other, both inside the room.
  - The 3D arc overlay is drawn as for outer-wall doors.

## Tests

- Unit: arcs on interior-wall faces, swing persistence, the open-leaf transform.
- Browser: set a swing, open the door, then put a sofa in the arc: it is blocked.
