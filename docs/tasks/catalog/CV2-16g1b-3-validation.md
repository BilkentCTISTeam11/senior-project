# CV2-16g1b-3 validation: curtain rails for outer-wall doors

Branch `feat/cv2-16g1b-3-rails` (on the G1b-0 commits, base `5e2ec158`), spec `CV2-16g1b-sliding-doors.md` rev 2 §2.9, §9.3 and §9.10 (G1b-3), §8 answer 10.

## What changed

Eligibility lives in one helper: `openingTakesCurtainRail(opening, product?)` in `packages/scene-engine/src/curtainRails.ts` (WINDOW or DOOR; a plain
OPENING never). `room.openings` is outer-wall only, so interior-wall (structure) doors are excluded by construction and the sheet also keeps
`!inInteriorWall`. `TODO(CV2-16g1b G1b-1a-i)`: the SURFACE (barn) exclusion goes into this helper once `slide_mode` exists; `product` is the hook.

| Place (spec) | Change |
|---|---|
| `curtainRails.ts` `railForWindow` | `railForOpening(opening, ...)`; `railForWindow` and `railOverWindow` stay as identical aliases (`railOverOpening`), so AI code is untouched. A DOOR's wall rail starts at `room.ceilingHeight`, which `railHeight` clamps to local ceiling - 0.05 (2.65 m in a 2.7 m room, 2.55 m in 2.6 m); length is the door width + 0.30 (`CURTAIN_RAIL_OVERHANG` each side), as for windows; CEILING korniş is unchanged (`ceiling - ROD_DROP`) and stays the first button. |
| `curtainRails.ts` `windowHeadUnder` | `openingHeadUnder` (exported): a window head counts as before; a DOOR head counts only when that door owns the rail (`openingOfRail`), so a rod never runs through the head of its own door while a window-owned rail (also a user-lengthened one whose centre lands over a door) is never changed. |
| `curtainRails.ts` ownership (review) | `openingOfRail(rail, openings)`: a WINDOW owns the rail it overlaps (longest overlap, ties to the earlier: the old rule); a DOOR owns a rail only when its centre lies within it; with both, the window wins when its own centre is on the rail, else the door. `railOverOpening(rails, opening, siblings?)`: a window keeps its overlap rule, a door needs its centre on the rail, and with the room's openings a rail owned by a neighbour of the other type is not this opening's (a door never shows, removes or blocks a window's rail, nor the reverse). `railForOpening` trims a door rail short of a neighbouring rail that reaches into the door's span (a window 0.1 m away). |
| `editor.store.ts` `addCurtainRail`, `fitOpeningScene` | find a window or an outer-wall door; one rail per opening (`railOverOpening` with the room's openings); a door rail that would not have the door's centre on it (a window rail covers it) is refused. |
| `StyleSheets.tsx` | the guard is `openingTakesCurtainRail(o) && !inInteriorWall(o)`; `CurtainRailControls` takes `opening` and finds its rail with the room's openings. |
| `openingBindings.ts` | the shared `openingOfRail` (was `windowOfRail`); a rail follows its moved/resized window or door; same id, wall and type required (a retype or wall change still leaves the rail). A door beside a window moves no window rail. |
| `validation.ts` `CURTAIN_NOT_ON_WINDOW` | a window span counts as before; a door span counts only for a curtain on a rail over that door (no warning for a curtain on a door rail; a curtain on a window rail that merely touches a door still warns, as before). Code name unchanged. |
| `lighting.ts` `windowFillLights` | `curtained` for any rail-capable opening; a door dims only for a curtain on a rail over that door (a window rail beside it never dims it); `admitsDaylight` still filters, so only a glazed or open door dims by 0.35. |
| `wallReproject.ts` (review) | `bestWindow` is now `bestRailOpening`, decided by rail ownership: a curtain on a rail owned by an outer-wall door follows that door on a room resize; otherwise the base window rule (a wide curtain on a window rail whose centre lies beside a door still follows its window), then the door whose span holds the curtain's centre; so it stays on its rail. The room form keeps opening offsets on a resize (`DimensionsTab` `draftRoomOf` spreads the room; the server keeps the carried-over openings; the editor runs `reprojectWallItems` then `reconcileOpeningBindings`), so a 5 -> 6.5 m room keeps a door at 2.0..2.9 m and its curtain at 2.45 m (before: scaled to 3.185 m, off the rail, a `CURTAIN_NOT_ON_RAIL` BLOCK). |
| `layout/solve.ts` ~90 | the AI soft-code list keeps `CURTAIN_NOT_ON_WINDOW`; comment only (the AI places curtains on windows only). |

## Deviations and decisions

- `fitOpeningScene` widening: a window rail's height never goes down (unchanged); a DOOR rail keeps its own height, because its default is the ceiling cap
  and `max(rail, fresh)` would lift a user-lowered door rail on every resize.
- The openings frame-collision exemption for a curtain over a window (`validation.ts`, `oframe.type === 'WINDOW'`) is not widened: a curtain at the rail
  standoff over a door (hinged INWARD/OUTWARD/NONE, both mounts) raises no frame, swing or boundary issue (checked), so no exemption is needed.
- Not generalised (not in the spec list): `candidates.ts`/`scoring.ts`/`quality.ts` (AI layout, window-only on purpose). `wallReproject.ts` was added in the review.
- Spec §2.9 says "2.55 m" for the default rod; that is the 2.6 m ceiling case. The rule is ceiling - 0.05.
- `R4` (spec §7) is revised: no window rail is raised or otherwise changed by a door beside it (owner rule, review); spec R4 updated.
- Known edge: a door whose centre lies on a window's rail (the door and window spans overlapping, invalid in practice) cannot get a rail of its own (`addCurtainRail` refuses); a window rail reaching further into a door than its centre does the same.

## Tests (new)

(Review round: counts below include it.)

- `packages/scene-engine/src/curtainRailsDoors.test.ts` (30): the helper; door rail geometry (length, ceiling - 0.05, 250 cm curtain top at the rod, CEILING, edge
  clamp and neighbour trim); `railForWindow`/`railOverWindow` aliases; `openingHeadUnder` (door head, window rail raised once and stable, OPENING not
  counted); validation (a curtain on a door rail: no `CURTAIN_NOT_ON_WINDOW`, no `CURTAIN_NOT_ON_RAIL`; warns with none, with a plain OPENING, with a door on another
  wall); bindings (move, widen, delete/retype/wall change keep the rail, interior-wall door moves nothing); daylight (open door and shut glazed door dim
  by 0.35, a shut solid door gives no fill, a plain OPENING never dims). Seven of them fail with the helper reverted to WINDOW only (checked). Review additions: head of the door that owns the rail only (including a user-lengthened window-owned rail whose centre lands over a door) (the reported case: window head 1.9 m, door 0.1 m away, rail stays 2.05 m), ownership (`openingOfRail`/`railOverOpening`: door beside window, window beside door rail, window wins on a long rail, orphan, two windows on one rail), door rail trimmed beside a window rail, and a door beside a window for bindings, daylight and validation.
- `packages/scene-engine/src/windowRailsUnchanged.test.ts` (79) + `__golden__/window-rails.json`: from `windowRailScenario.ts`. Windows 1.2/1.5/1.8 m in three rooms (plain 2.7 m with
  four windows incl. neighbours, low 2.5 m, dropped ceiling area), WALL and CEILING mounts: rails, rail heights, `normaliseCurtainRails` of lowered rails, each G3a
  curtain width 1.4/2.0/2.8 on every rail (position, validation codes and severities, daylight fills), and `reconcileOpeningBindings` for move/grow/shrink/sill/wall
  change/delete. **Generated on base commit 5e2ec158** (the source files reverted to the base, the golden written, the change re-applied), the same way as the G1b-0 golden.
- `packages/scene-engine/src/wallReprojectDoorCurtain.test.ts` (6) and `windowDoorRailsUnchanged.test.ts` (169) + `__golden__/window-door-rails.json`: a door curtain follows its door on a room resize (5 -> 6.5 m, door moved, shrink; fails with the old `bestWindow`; plus a wide curtain on a window rail beside a door follows the window, fails with a centre-based rule), and the golden "window + neighbouring door" (windows 1.2/1.5/1.8, door 0.1 / 0.4 m left or right, both mounts, curtains 1.4/2.0/2.8; rails, normalisation incl. a lowered and a lengthened rail, a second-rail attempt, validation, daylight with an open and a glazed door, `reconcileOpeningBindings` for window and door edits, reproject for 6 -> 7.5 m) generated from 5e2ec158 with the six engine source files reverted (`curtainRails`, `openingBindings`, `validation`, `lighting`, `wallReproject` and the scenario using only base APIs), then restored. Removing the door-ownership rule in lighting fails 32 cases, in the head rule 51 (checked).
- `apps/web/src/editor/curtainRailsDoors.store.test.ts` (7): a balcony door gets a rail (0.15 each side, 2.65 m) and a curtain binds to it with no
  `CURTAIN_NOT_ON_WINDOW`/`CURTAIN_NOT_ON_RAIL`, one rail per door, CEILING korniş, no rail for an interior-wall door or a plain opening, `fitOpeningScene`
  widens a door rail and keeps its height, ignores a plain opening.
- `apps/web/src/editor/windowRailsStoreUnchanged.test.ts` (32): `__golden__/window-door-rails-store.json` (72 cases, window + neighbouring door through the store incl. `setRoom` edits of the window, the door and the room length; generated with the web files and the scene-engine build both at 5e2ec158) and `__golden__/window-rails-store.json` (36 cases), one `it` per case group:
  `addCurtainRail`, the curtain snapping onto the rail, validation codes, `fitOpeningScene` widening and refit, windows 1.2/1.5/1.8 x both mounts x curtains
  1.4/2.0/2.8. A one-digit edit of the golden fails it (checked).
- `apps/web/src/editor/sheets/StyleSheets.doorRail.test.tsx` (6): rail buttons on a window and an outer-wall door (and the controls once it has a rail); none on an
  interior-wall door or a plain opening; a door beside a window shows no window-rail controls and a window beside a door rail shows none of the door's (the latter fails without the siblings argument, checked).

## Checks (one package at a time)

| Check | Result |
|---|---|
| scene-engine `vitest run` | 99 files, 2016 tests passed |
| scene-engine `tsc --noEmit` | clean |
| web `vitest run src/editor` | 149 files, 1833 passed, 1 skipped |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| eslint `--max-warnings 0` on every changed or new file | clean |

`apps/api` is untouched (`pipeline.spec.ts` and `code-placed.ts` still import `railForWindow`, which is kept). No server, DB or port was used. Setup only:
`pnpm install --frozen-lockfile --offline --ignore-scripts` and `pnpm build` of scene-schema and scene-engine in the worktree.
