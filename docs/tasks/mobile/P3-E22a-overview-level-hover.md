# P3-E22a — Identify the exterior level before selection

Status: implementation-ready, architect review by the specification author (Software Architect), 2026-11-11.
Baseline inspected: `feature/p3-0-home-model`, `9837b217`. Covers E22 feedback 1.

## Problem and decision

`HomeOverview.Scene` already attributes baked walls, slabs and closing shell meshes to a level and routes their clicks through
`levelClick`. It gives no pointer preview of that attribution. Add a reversible exterior-only preview: highlight the hovered
level's visible exterior and its existing level-list button, and show its saved level name. Clicking retains the current stage
navigation. No server, schema, native capture, placement or geometry change.

Alternative: list-only hover avoids canvas work but leaves the owner's direct exterior picking problem unresolved. A filled
transparent overlay would add coincident surfaces and draw calls. Prefer temporary material emphasis using the existing per-level
materials; preserve base colors and restore them exactly on clearing. A narrow outline is optional only if equally bounded.

## Ownership

- `apps/web/src/rooms/HomeOverview.tsx` and `HomeOverview.test.tsx`.
- `apps/web/src/i18n/locales/{tr,en}.json` only for necessary new hover copy.
- Add a small pure `overviewHover.ts` and geometry-backed test if separating hit eligibility/material composition improves clarity.
- Do not edit `HomeDollhouse.tsx`, `overviewStage.ts`, engine/API/native code or unrelated strings. Coordinate any simultaneous
  `HomeOverview` rendering work: land this small change before E22b or assign one file owner.

## Behavior

1. In settled `out`, pointer entry over any pickable level wall, slab, cap, gap face, exterior opening or outdoor mesh previews
   that level. All the level's exterior pieces receive the same restrained emphasis. Ground is not a level and never previews.
2. Canvas hits and level-list hover/focus share one preview level id. The matching button visibly changes and a noninteractive,
   non-color-only level-name hint appears without changing layout or intercepting pointer events. Use saved `level.name` and
   existing localized fallback; no fabricated floor numbering.
3. Use nearest actual raycast hit semantics. Stop propagation for an eligible preview hit so a level behind it cannot replace
   the foreground preview. Pointer leave must not erase a newer preview from another mesh/list control; use current hit ownership
   or an equivalent robust strategy. Hidden, fully clipped, invisible or faded-out geometry cannot preview.
4. Clear preview on empty canvas leave, stage change, animation start, orbit/drag start, target-home replacement, or unmount.
   A material look update must compose with preview rather than permanently overwriting its base color. No React rerender per
   animation frame. Keep `frameloop="demand"`, invalidate on a preview change, dispose only owned resources.
5. No hover requirement on touch. A tap still selects the level directly; dragging still orbits with the existing delta/settling
   safeguards. Keyboard focus on the existing list buttons shows the same preview; Enter/Space selects through normal buttons.
   Do not announce every mouse move through a live region.
6. Stage level/room has no exterior preview. Existing breadcrumb focus and click behavior stay intact.

## Verification and acceptance

- Extend behavioral component tests using the real synthetic two-level home and real baked geometry already used by the suite:
  fire pointer enter/leave and button focus/blur; assert the matching name/button and material emphasis/restoration. Include cap
  and wall hits, foreground versus background, ground/hidden hits, drag suppression, switching stage/home, and touch click.
- Inspect actual material color/emissive values or an explicit pure look composition result; DOM source-string tests and
  snapshots of implementation text do not prove highlighting.
- Run `pnpm --filter @keyif/web test -- src/rooms/HomeOverview.test.tsx` and web typecheck; targeted lint of changed files.
- Browser evidence: outside hover on each visible storey identifies the same named storey as the click; moving across wall/cap
  boundaries does not flicker; pointer leave restores appearance; keyboard focus and phone tap remain usable. Record evidence
  separately. These manual checks are required and are not claimed by this spec.

No DB migration, deployment, external assets or paid calls. Review: web/editor and accessibility, plus code review.
