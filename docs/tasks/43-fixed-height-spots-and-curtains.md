# 43 — Spots and curtains cannot be pulled down like a chandelier

Status: done (uncommitted on feature/editor). ClickUp: "Editör: Perde ve spot gibi ürünler avize gibi aşağı
çekilemesin" (`z8tj1hbru7`).

## Cause

Every WALL and CEILING item could be moved up and down through three paths:

- **The height handle** (`VerticalHeightHandle`).
- **The toolbar height field** (`HeightInput`).
- **The store** (`setItemHeight`).

So a recessed spot could be lowered like a pendant, and once lowered it grew a suspension rod. A curtain could also
be set to any height.

## Rule: `apps/web/src/editor/heightRules.ts`

`isHeightAdjustable(product)` is the one rule that the handle, the field and the store all use.

| Item | Height |
| --- | --- |
| CEILING `SPOT`, `LED_STRIP` | fixed, flush with the ceiling |
| CEILING `CHANDELIER`, `PENDANT`, other | adjustable (unchanged) |
| WALL with category `perde` (curtain) | fixed, top at the ceiling (the rail line) |
| any other WALL item (sconce, mirror, TV strip) | adjustable (unchanged) |

`pinnedHeight` gives a fixed item's only allowed height, `localCeiling − height`. `pinFixedItems` puts every fixed
item back at that height.

## Changes

- **Height controls:** the handle and the toolbar field are hidden for fixed items, and `setItemHeight` ignores them.
- **Placement:** `addItem`, `addBundle` and `replaceItem` place a curtain with its top at the ceiling instead of at
  1.4 m.
- **Moving:** `moveItem` re-pins a fixed item to the local ceiling as it moves, for example under a dropped-ceiling
  border.
- **Loading:** `load` re-pins spots or curtains that older designs saved lower down. The design is not marked dirty;
  the next save stores the corrected height.
- **Ceiling height changes:** `setRoom` re-pins fixed items, as it already did for floor items with the floor.

## Tests

- **Unit, `heightRules.test.ts`:** the rule table.
- **Unit, `editor.store.test.ts`:**
  - a spot is placed flush and a height change leaves no undo entry;
  - a curtain is placed at `2.7 − 2.3 = 0.4`;
  - a lowered spot and curtain are re-pinned on load without marking the design dirty;
  - both follow a ceiling change from 2.7 m to 3 m.
- **Manual, in Chrome** (an existing room; everything undone, nothing saved):
  - a spot has no handle and no height field;
  - a curtain hangs from the ceiling, has no height field, and slides along the walls at the same height;
  - a chandelier still shows its 205 cm field, and setting 180 cm lowers it with its rod.

## Not covered

The sconce could not be checked in the browser, because the seed sconce has no 3D model and the catalog hides it.
The code path for it is unchanged and the unit test covers it.
