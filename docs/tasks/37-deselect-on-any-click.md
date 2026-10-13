# 37 — A click anywhere outside an item clears the selection (not only the floor)

Status: done (local commit on feature/editor, not pushed). ClickUp: "Editör: Ürün dışında herhangi bir yere tıklayınca
seçim kalksın (sadece zemin değil)" (`z8tj1hbruh`).

## Before (verified in code)

- The only `select(null)` calls were the floor mesh and the raised-floor tops in `three/RoomShell.tsx`. Both ran on
  `onPointerDown`, so starting an orbit/pan drag on the floor also cleared the selection.
- Walls, the ceiling and the empty background had no handler. The `<Canvas>` in `three/Viewport.tsx` had no
  `onPointerMissed`.
- Escape only closed an open panel (`EditorPage.tsx`).

## Change

- `three/deselect.ts` — `clickClearsSelection(click, { wallPick, cameraMode })`. Rules:
  - left button only, no Alt;
  - never in wall-pick mode or the walkthrough;
  - pointer travel ≤ `CLICK_SLOP_PX` (2 px), the same threshold R3F uses for `onPointerMissed`.
- Floor and raised-floor tops: `onPointerDown` → `onClick`. A click event reaches every mesh under the ray, so the floor
  only clears the selection when it is the nearest hit (`e.intersections[0].eventObject === e.eventObject`). Clicking
  an item that stands on the floor keeps that item selected.
- `<Canvas onPointerMissed>`: clears the selection on a click that hits nothing interactive (a wall, the ceiling, the
  background). R3F never fires this for a drag.
- Escape: an open panel still takes the first Escape. With no panel and no open menu, Escape clears the selection.

## Not changed

- Selecting or dragging an item (`PlacedItemMesh`).
- Wall click in the Wall sheet and in "Duvar seç" mode. `startWallPick` already cleared the selection (task 30).
- The opening draft.

## QA (2026-10-06, desktop Chrome, :5173, design `01a0b9b5…`)

All 19 cases pass.

- **Click clears the selection** — on empty floor, the back wall, the left wall, the background, through the faded
  front wall, and in TOP_DOWN on the floor and outside the room.
- **Selection is kept:**
  - clicking an item on the floor;
  - switching from one item to another;
  - an orbit drag from the floor or from the background;
  - a pan drag in TOP_DOWN;
  - a right-click on the floor;
  - the toolbar rotate button;
  - dragging an item (it moves and stays selected).
- **Escape:**
  - with no panel: clears the selection;
  - with the tool menu open: closes the menu, selection kept;
  - with the Wall panel open: the 1st Escape closes the panel, the 2nd clears the selection.
- **Wall pick:** A/B tested against the code without this change; the result is the same. A wall the camera has faded
  (alpha < 0.5) is not pickable; that is pre-existing (task 30).
- **Not tested on a real touch device:** with 2 px slop, a jittery tap may count as a drag. The same holds for R3F's own
  missed-click handling.
