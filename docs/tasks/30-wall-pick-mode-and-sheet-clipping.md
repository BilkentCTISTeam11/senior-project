# 30 — Wall panel follow-up: every wall reachable, "Duvar seç" pick mode, sheet top edge clipped

Status: done (local commit on feature/editor-test, not pushed; includes the user-requested wheel/drag/selection revisions). Follow-up to task 29 (uncommitted, still in this working tree — build on it, don't redo it).
ClickUp: "Editör: Wall/Ceiling malzeme paneli — sekme kalabalığı, gizli scroll, ceiling kütüphanesi eşitlenmeli"
(`z8tj1hbrme`). Source: the user's manual test of task 29 on desktop, plus measurements with real touch / wheel
events (Playwright + CDP `Input.dispatchTouchEvent` / `mouseWheel`) against :5174.

## Today (verified after task 29)

1. **The per-wall chip row still hides walls for mouse users.** `WallTab` (`sheets/StyleSheets.tsx`) renders the
   per-wall chips in a `ChipRow` (`components/ui/Chip.tsx`): `overflow-x-auto`, hidden scrollbar, plus task 29's
   edge-fade mask. In the 6-wall L-shaped template at a 420 px panel width the row is 694 px wide. Measured:
   - touch swipe on the row (390×664 mobile viewport): scrolls ✅ (scrollLeft 0 → 258);
   - trackpad two-finger horizontal swipe (wheel `deltaX`): scrolls ✅ (0 → 180);
   - **ordinary mouse wheel (vertical `deltaY`) over the row: the row does not move (scrollLeft stays 0) and the
     whole sheet scrolls down instead (scrollTop 0 → 180).** A mouse user can never reach Wall 4–6; the fade
     only tells them something is there. This is the user's complaint ("wall seçme hala diğer wall'ları göstermiyor").
   - Also seen: clicking a wall in 3D whose chip is scrolled out of view selects it, but no visible chip shows as
     active.
2. **3D wall click is unusable in practice.** Task 29 made a wall's inner face clickable only while the Wall sheet is
   open (`three/RoomShell.tsx`, `onClick={sheet === 'wall' ? … : undefined}`). On desktop the floating sheet covers a
   large part of the viewport, so the wall the user wants is often behind the panel. On mobile it is impossible:
   `sheets/Sheet.tsx:43` renders a full-screen backdrop button (`absolute inset-0 … md:hidden`, closes the sheet on
   tap) — measured: the sheet's dialog box is the full 390×664 viewport and a tap above the panel closes it. That is
   why `e2e/wall-selection.spec.ts` skips mobile (`test.skip(isMobile, …)`).
3. **Sheet content is clipped at the top.** `sheets/Sheet.tsx:64`: the scroll container is
   `min-h-0 flex-1 overflow-y-auto px-5 pb-5` — no top padding. Swatch buttons draw their border/selection as
   `ring-2` (outside the box), so the first row's top edge and the selected swatch's green ring are cut off. Visible
   in the Floor panel (10 items, fits without scrolling — the user reports "üst kenar kayboluyor") and in the Ceiling
   panel's legacy swatch at the top. Any sheet whose first child is a swatch grid is affected.

## What to build

1. **Horizontal chip rows usable with a mouse — everywhere, not just the wall row.** (Revised by the user: do **not**
   wrap the chips onto several lines; the rows stay single, horizontally scrolling rows, because the same pattern is
   used elsewhere.) In `ChipRow` itself (`components/ui/Chip.tsx`), so every horizontally scrolling chip row in the app
   gets it (`DiscoverPage`, `MapPage`, `CatalogSheet`, the rows in `StyleSheets.tsx`, …):
   - **Mouse wheel:** a vertical wheel (`deltaY`) over a row with horizontal overflow scrolls it horizontally and is
     always consumed while the pointer is over that row — also at either end (revised by the user: the sheet/page must
     not start scrolling when the row reaches its end; to scroll the sheet, move the pointer off the row). A row
     without horizontal overflow leaves the wheel alone, so the sheet scrolls as usual. `deltaX` (trackpad) and touch
     keep their native behaviour (they already work).
   - **Click-and-drag:** pressing the (primary) mouse button on the row and dragging left/right scrolls it (grab /
     grabbing cursor while it can scroll). A press that moves less than a small threshold (~5 px) is still a normal
     click on the chip; a press that became a drag must **not** fire the chip's `onClick` when released (suppress
     the click after a drag). Mouse only (`pointerType === 'mouse'`) — touch and pen keep native scrolling.
   - Keep task 29's edge fade. When the active chip is out of view (e.g. a wall picked in 3D), scroll it into view
     (`scrollIntoView({ inline: 'nearest', block: 'nearest' })` or equivalent), without scrolling the page vertically.
   - If you already implemented a `wrap` variant for the wall row from the earlier version of this spec, remove it.
2. **"Duvar seç" pick mode (desktop and mobile).** In the Wall sheet, next to/above the per-wall chips, add a button
   **"Duvar seç"** (en: "Pick a wall"; i18n keys in both `tr.json` and `en.json`, same order). Pressing it:
   - closes the sheet and enters a *wall-pick mode* (store state, e.g. `wallPick: boolean`);
   - shows a clear, non-blocking prompt over the viewport — **"Lütfen bir duvar seçin"** (en: "Tap or click a wall")
     — with a **Vazgeç / Cancel** button; Escape also cancels;
   - while the mode is on, hovering a wall highlights it (desktop) and the cursor shows it is clickable; tapping or
     clicking a wall's inner face picks it. Orbit/zoom must keep working so the user can turn the camera to the wall
     they want: a drag is not a pick — use a small movement threshold between pointerdown and pointerup (touch and
     mouse), and a pinch/two-finger gesture never picks;
   - placed items are not selected, dragged or hovered while the mode is on (a click on an item or on the floor does
     nothing, or simply isn't a pick — the prompt stays);
   - a faded/hidden wall (camera outside it, see the wall fade in `RoomShell`) must not be pickable through the
     room — only walls the user can actually see;
   - on pick: exit the mode, reopen the Wall sheet with `wallTarget` = that wall's index (its chip active) and the
     existing brief green highlight on the wall;
   - on cancel: exit the mode and reopen the Wall sheet with the previous target unchanged.
   Keep task 29's "click a wall while the Wall sheet is open" on desktop (it is harmless and handy when the wall is
   visible beside the panel); the pick mode is the way that always works, and the only way on mobile.
3. **Stop clipping the first row.** Give the sheet's scroll content room for the ring (e.g. `pt-1` on the scroll
   container in `Sheet.tsx`, or equivalent) so the first row's top edge and selection ring are fully visible in every
   sheet (Floor, Wall, Ceiling, Catalog, Lighting, Doors & windows). Check the bottom edge the same way. The Floor
   sheet keeps scrolling when its content is taller than the sheet (it already can via `overflow-y-auto`); make sure
   that still holds on a short viewport (e.g. 390×664 and a 1280×600 desktop window).
4. Nothing from task 29 regresses: the grouped "All" view, the shared wall/ceiling library, legacy `ceiling/*` keys,
   baseboard, the undo entry per colour change.

## Tests

- `e2e/wall-selection.spec.ts`: **remove the mobile skip.** Desktop and mobile: open the Wall sheet → "Duvar seç" →
  the sheet is gone and the prompt is visible → click/tap a wall that is not the first → the Wall sheet is back with
  that wall's chip `aria-pressed="true"` → pick a colour → only that wall's material changes (assert via
  `GET /api/v1/designs/:id` after save). Also: pick mode → Vazgeç → sheet back, target unchanged; and a drag across
  the scene while in pick mode rotates the camera without picking.
- Desktop e2e on the 6-wall template (`templateKey: 'bedroom-large'`): a vertical `page.mouse.wheel(0, …)` over the
  wall chip row brings Wall 6 into view; a mouse drag (down → move → up) across the row changes its `scrollLeft` and
  does not change the selected wall; a plain click on a chip still selects it. Also check one row outside the editor
  (e.g. the Discover category chips) scrolls by wheel and by drag.
- A small unit test for the wheel/drag helpers if you extract them.
- All existing tests stay green: `pnpm lint && pnpm typecheck && pnpm test`, and
  `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e --project=desktop --project=mobile`.

## Environment (this worktree)

Same as task 29: work in `/Users/ulasctmac/projects/keyif-editor`; web :5174 → API :3001; leave the local
`apps/web/vite.config.ts` port change alone; always run e2e with `E2E_BASE_URL=http://localhost:5174` (5173 is a
different worktree's server). Do not edit designs that you did not create in your own test setup (the design
`01a0e32d-…` belongs to the manual tester).

## Out of scope

The 15 ClickUp editor tasks created alongside task 29 (cornice, columns, lighting through the ceiling, …), redesigning
the sheet, the catalog panel layout.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; the two e2e projects as above. Do **not** commit. Report: how pick mode
distinguishes a click from a drag, how hidden walls are excluded, the sheets you checked for clipping, and anything you
could not verify.
