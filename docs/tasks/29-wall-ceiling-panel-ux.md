# 29 — Wall/ceiling material panel: tab clutter, hidden scroll, and Ceiling's own tiny library

Status: done (local commit on feature/editor-test, not pushed). ClickUp: "Editör: Wall/Ceiling malzeme paneli — sekme kalabalığı, gizli scroll, ceiling kütüphanesi eşitlenmeli" (`z8tj1hbrme`). Context: manual QA of the merged editor branch (feature/editor,
PR #6) by the user, live in the browser. Three separate but related complaints about
`apps/web/src/editor/sheets/StyleSheets.tsx`'s `WallTab` and `CeilingTab`.

## Today (verified — read these first)

- `WallTab` (`StyleSheets.tsx:152-195`) renders two `ChipRow`s: a per-wall row (`{t('editor.allWalls')}` +
  one chip per wall, `{t('editor.wallN', {n})} · {w.length.toFixed(1)} m`, `StyleSheets.tsx:167-176`) and a
  material-group row (`All / Paint / Brick / Wallpaper`, `WALL_GROUPS` at `StyleSheets.tsx:149`). `wallsOf(room.floorPolygon)`
  (`@keyif/scene-engine`) returns one wall per polygon edge — the L-shaped test room has **6** walls, so the
  per-wall row holds 7 chips (`Tüm duvarlar` + 6). A room can have more.
- `ChipRow` (`apps/web/src/components/ui/Chip.tsx:27-40`): `overflow-x-auto` **with `[scrollbar-width:none]`**
  (Tailwind arbitrary property → `scrollbar-width: none`) — the row *is* horizontally scrollable (mouse-wheel
  scroll works: verified live), but the native scrollbar is deliberately hidden and there is no other affordance
  (no arrows, no edge fade/gradient, no dot indicator). A user sees exactly as many chips as fit the viewport width
  and has no visual cue that more exist off-screen. This is the reported "I only see Wall 1 and Wall 2, no way to
  scroll" bug — scrolling works, discoverability does not.
- `WALL_MATERIALS` (`apps/web/src/editor/materials.ts:130-439`): **34** entries — 22 `group: 'paint'`, 4
  `group: 'brick'`, 8 `group: 'wallpaper'` — declared in that order (all paints first, then all bricks, then all
  wallpapers), each with a `nameKey` (e.g. `paintWhite`, `paintCream`, …) resolved through `t('editor.materials.<nameKey>')`.
  So the "All" grid (`group === undefined` → `wallMaterialsInGroup(undefined)` returns the array as declared,
  `materials.ts:442-444`) **is already grouped by category** at the data level — paint block, then brick block,
  then wallpaper block — but the `Swatches` grid (`StyleSheets.tsx:96-140`) renders them as one undifferentiated
  `grid-cols-3 md:grid-cols-4`, with no section headers or separators between the three blocks, and no secondary
  (e.g. alphabetical) ordering *within* a block (`White, Cream, Sage, Terracotta, Navy, Charcoal, …` — insertion
  order, not name order). A user scrolling through 34 same-size swatches with no headers reasonably perceives it as
  unordered even though it technically is not.
- `CeilingTab` (`StyleSheets.tsx:259-264`) is four lines: `<Swatches items={CEILING_MATERIALS} current={key} onPick={setCeiling} />`.
  No per-surface tabs (a ceiling is one surface, that part is correct), **no group filter chips**, and a wholly
  separate, much smaller library: `CEILING_MATERIALS` (`materials.ts:449-538`) has **11** entries, all in their own
  `ceiling/*` key namespace with their own colours (`ceiling/paint-warm-white`, `ceiling/paint-cool-white`,
  `ceiling/paint-cream`, `ceiling/paint-light-grey`, `ceiling/paint-sage`, `ceiling/paint-blush`, `ceiling/paint-sky`,
  `ceiling/acoustic-anthracite`, `ceiling/wood-veneer`, `ceiling/pattern-damask`, `ceiling/pattern-geometric`) — none
  of them share a `key` with any `wall/*` material, and none carry a `group` field at all (the type
  `MaterialDef.group?: MaterialGroup` is simply omitted for every ceiling entry). `BaseboardSection` (a wall-only
  concept, `StyleSheets.tsx:199-257`) is correctly absent from `CeilingTab`.
- The panel's outer scroll container (`Sheet.tsx:64`) **does** have `overflow-y-auto` — vertical scroll of the whole
  sheet is not structurally missing. Live testing found mouse-wheel scroll *did* move the Ceiling list (11 items,
  scrolled past "Warm white/Cool white/Cream" down to "Cream damask/Geometric"). The user's "can't scroll" report on
  their own machine could not be reproduced with a mouse wheel — check touch/trackpad gesture handling next: does
  the R3F canvas underneath (`apps/web/src/editor/three/Viewport.tsx`) capture `touchstart`/`wheel` for camera
  orbit/zoom in a way that competes with the sheet's own scroll on a touchpad two-finger swipe or a touch drag,
  even though the sheet sits above it in the DOM/z-order? Reproduce on a touchpad and on a touch device before
  concluding this is the same discoverability issue as the wall-chip row or a real event-capture conflict.

## What to build

1. **Per-wall chip row: drop the metre suffix, add scroll affordance, and support 3D-click-to-select.**
   - Chips read `{t('editor.wallN', {n})}` only (drop `· {w.length.toFixed(1)} m`); keep the length available as a
     `title`/tooltip if you want it discoverable without cluttering the label.
   - Give the row a **visible** affordance that more chips exist off-screen: pick one and be consistent with the
     rest of the design system — a thin fade/gradient mask at the trailing (and, once scrolled, leading) edge is the
     usual pattern for a hidden-scrollbar chip row and is the cheapest to add without new components; small
     leading/trailing chevron buttons that scroll by one chip are the alternative if a gradient reads badly against
     the swatch grid behind it. Don't just remove `[scrollbar-width:none]` and call it done — a bare native
     scrollbar under a row of pill buttons is the thing this class was added to avoid, and reintroducing it wasn't
     asked for. Keep native scroll functional either way (it already works).
   - Clicking a wall in the 3D view (`three/RoomShell.tsx` or wherever wall meshes are raycast-selectable — check
     whether walls are already clickable for anything today) should set `WallTab`'s `target` to that wall's index,
     so a user can point at the duvar they want to recolour instead of counting chips. If wall meshes aren't
     click-targets today, add a click handler on each wall's inner-face mesh that, **only while the Wall panel is
     open**, calls back up to `WallTab`'s `setTarget` (lift `target` to the store or pass a callback down —
     your call, but don't make every wall permanently clickable/highlighted outside this panel, that would surprise
     the placement/selection flow for placed items). Give the targeted wall a brief highlight (outline or slight
     tint) so the click has visible feedback, consistent with how item selection is already highlighted elsewhere.
2. **"All" wall-material grid: make the existing category grouping visible.** The data is already ordered
   paint→brick→wallpaper; render that structure instead of hiding it — a small sticky-ish section label
   ("Boya" / "Tuğla" / "Duvar kağıdı", reuse the `editor.wallGroups.*` i18n keys already used for the filter chips)
   above each block within the "All" grid is the lowest-risk option (no new state, the filter chips keep working
   exactly as they do now, this only changes what "All" renders). Do **not** reorder `WALL_MATERIALS` itself or
   change swatch/material keys — designs reference materials by `key`; only add structure to the "All" *view*.
3. **Unify Ceiling's material set with Wall's.** Decide and document one of:
   - (a) **Ceiling reuses `WALL_MATERIALS` directly** (drop `CEILING_MATERIALS` and its `ceiling/*` keys, ceiling
     picks from the same 34-item library Wall does, with the same All/Paint/Brick/Wallpaper filter chips and the
     same grouped "All" view from step 2) — simplest, most consistent, but changes what colour swatch a ceiling
     shows for any *existing* saved design that has a `ceiling.key` (a `ceiling/*` key would no longer resolve via
     `resolveCeilingKey`, which only checks `CEILING_MATERIALS.some(...)`. You must keep old `ceiling/*` keys
     rendering correctly (map each old key to its closest/equivalent `wall/*` key, or keep `materialByKey` and
     `resolveCeilingKey` accepting both old and new keys) — do not silently reset anyone's saved ceiling colour.
   - (b) **Keep Ceiling's own library but give it feature parity**: the same three-group filter chips (Paint/Brick/Wallpaper
     — decide if a ceiling should really offer "brick", most don't, that's a judgment call to make and state), the
     same grouped "All" view from step 2, and grow it closer to 34 options if that's the intent.
   Pick (a) unless you find a concrete reason a ceiling needs materials a wall shouldn't have (or vice versa) — say
   which you chose and why in your report. Either way, the two panels' filter/grouping UI should look and behave
   the same afterward; a user shouldn't have to learn two different interaction patterns for two adjacent panels.
4. **Ceiling scroll**: reproduce the "can't scroll" report on a touchpad (two-finger swipe) and, if you have one, a
   touch device, with the Ceiling (and Wall) panel open. If the R3F canvas's own gesture handling is swallowing the
   scroll/swipe before it reaches the sheet, fix the event handling so a pointer/wheel event that starts inside the
   open sheet never reaches the canvas's orbit/zoom controls (the canvas is very likely still receiving pointer
   events under an overlay panel — check `Viewport.tsx`'s camera-controls wiring and whether the sheet stops
   propagation). If you cannot reproduce it on any input device after a real attempt, say so explicitly and what
   you tried — don't guess-fix a component that already scrolls correctly for you.

## Tests

- A unit test for whatever `WallTab`/`CeilingTab` grouping helper you add (e.g. "grouped(materials) → [{group,
  items}]" preserving `WALL_MATERIALS` order, ceiling entries with no `group` field falling into a single
  ungrouped/"Paint" bucket if you keep them separate, or none if you unify per (a) above).
- If you add wall click-to-select: an e2e (`apps/web/e2e/`, mirror `ceiling.spec.ts`/pattern) that opens the Wall
  panel, clicks a wall other than the first in the 3D view, and asserts the panel's active per-wall chip changed to
  match and applying a colour changes only that wall.
- If you remap old `ceiling/*` keys: a unit test loading a design/scene fixture with an old `ceiling/*` key and
  asserting it still resolves to a valid, visually-equivalent material (not silently falling back to the default).
- All existing tests stay green (`pnpm lint && pnpm typecheck && pnpm test`, both Playwright projects). `ceiling.spec.ts`
  and any wall material e2e must still pass with material keys possibly renamed — check they don't hardcode a
  `ceiling/*` key that changed.

## Out of scope

Redesigning the sheet/panel chrome beyond this ask, changing how the panel opens (the tune/filter icon, not the ☰
hamburger — that's a separate, already-reported navigation-confusion issue, not part of this task), the raised-floor
or door/window panels, baseboard behaviour (unchanged, keep it working), adding brand-new materials beyond what's
needed to reach parity in step 3.

## Environment (this worktree)

- Work in `/Users/ulasctmac/projects/keyif-editor` (branch `feature/editor-test`, tracking `origin/feature/editor`).
- The dev servers for this worktree run on **web :5174 → API :3001** (DB `keyif_editor`). `apps/web/vite.config.ts`
  has an uncommitted local port change (5173→5174, proxy →3001) — **leave it as is, do not revert or commit it**.
- Port 5173 is taken by a *different* worktree's dev server. Playwright's default `baseURL`/`webServer` is 5173 with
  `reuseExistingServer: true`, so a bare `test:e2e` would silently test the wrong branch. Always run e2e with
  `E2E_BASE_URL=http://localhost:5174`.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e --project=desktop`
**and** `--project=mobile`. Do **not** commit. Report which unification option you picked for step 3 and why, how old
`ceiling/*` keys behave now, whether you could reproduce the ceiling scroll bug and on what device, and what I
should look at: the Wall panel with 6+ walls (edge fade/chevrons visible, scroll works, clicking a wall in 3D selects
its chip), the "All" wall grid with visible group headers, the Ceiling panel now matching Wall's filter/grouping UI,
and an old saved design's ceiling colour unchanged after the key remap.
