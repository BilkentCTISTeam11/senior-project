# CV2-16g1b-3 validation: curtain rails for outer-wall doors

Branch `feat/cv2-16g1b-3-rails` (on the G1b-0 commits, base `5e2ec158`), spec `CV2-16g1b-sliding-doors.md` rev 2 §2.9, §9.3 and §9.10 (G1b-3), §8 answer 10.

## What changed

Eligibility lives in one helper: `openingTakesCurtainRail(opening, product?)` in `packages/scene-engine/src/curtainRails.ts` (WINDOW or DOOR; a plain
OPENING never). `room.openings` is outer-wall only, so interior-wall (structure) doors are excluded by construction and the sheet also keeps
`!inInteriorWall`. `TODO(CV2-16g1b G1b-1a-i)`: the SURFACE (barn) exclusion goes into this helper once `slide_mode` exists; `product` is the hook.

| Place (spec) | Change |
|---|---|
| `curtainRails.ts` `railForWindow` | `railForOpening(opening, ...)`; `railForWindow` and `railOverWindow` stay as identical aliases (`railOverOpening`), so AI code is untouched. A DOOR's wall rail starts at `room.ceilingHeight`, which `railHeight` clamps to local ceiling - 0.05 (2.65 m in a 2.7 m room, 2.55 m in 2.6 m); length is the door width + 0.30 (`CURTAIN_RAIL_OVERHANG` each side), as for windows; CEILING korniş is unchanged (`ceiling - ROD_DROP`) and stays the first button. |
| `curtainRails.ts` `windowHeadUnder` | `openingHeadUnder` (exported): counts DOOR heads too, so a rod never runs through a door head. |
| `editor.store.ts` `addCurtainRail`, `fitOpeningScene` | find a window or an outer-wall door; one rail per opening. |
| `StyleSheets.tsx` | the guard is `openingTakesCurtainRail(o) && !inInteriorWall(o)`; `CurtainRailControls` takes `opening`. |
| `openingBindings.ts` | `openingOfRail` (was `windowOfRail`) over windows and doors; a rail follows a moved/resized door; same id, wall and type required (a retype or wall change still leaves the rail). |
| `validation.ts` `CURTAIN_NOT_ON_WINDOW` | a door span counts (no warning for a curtain on a door rail). Code name unchanged. |
| `lighting.ts` `windowFillLights` | `curtained` for any rail-capable opening; `admitsDaylight` still filters, so only a glazed or open door dims by 0.35. |
| `layout/solve.ts` ~90 | the AI soft-code list keeps `CURTAIN_NOT_ON_WINDOW`; comment only (the AI places curtains on windows only). |

## Deviations and decisions

- `fitOpeningScene` widening: a window rail's height never goes down (unchanged); a DOOR rail keeps its own height, because its default is the ceiling cap
  and `max(rail, fresh)` would lift a user-lowered door rail on every resize.
- The openings frame-collision exemption for a curtain over a window (`validation.ts`, `oframe.type === 'WINDOW'`) is not widened: a curtain at the rail
  standoff over a door (hinged INWARD/OUTWARD/NONE, both mounts) raises no frame, swing or boundary issue (checked), so no exemption is needed.
- Not generalised (not in the spec list): `wallReproject.ts` `bestWindow` (a curtain follows its window when a wall is reshaped; over a door it uses the
  proportional fallback), and `candidates.ts`/`scoring.ts`/`quality.ts` (AI layout, window-only on purpose).
- Spec §2.9 says "2.55 m" for the default rod; that is the 2.6 m ceiling case. The rule is ceiling - 0.05.
- `R4` (spec §7): a window rail whose span reaches a door head within its overhang is raised once on normalisation; tested.

## Tests (new)

- `packages/scene-engine/src/curtainRailsDoors.test.ts` (19): the helper; door rail geometry (length, ceiling - 0.05, 250 cm curtain top at the rod, CEILING, edge
  clamp and neighbour trim); `railForWindow`/`railOverWindow` aliases; `openingHeadUnder` (door head, window rail raised once and stable, OPENING not
  counted); validation (a curtain on a door rail: no `CURTAIN_NOT_ON_WINDOW`, no `CURTAIN_NOT_ON_RAIL`; warns with none, with a plain OPENING, with a door on another
  wall); bindings (move, widen, delete/retype/wall change keep the rail, interior-wall door moves nothing); daylight (open door and shut glazed door dim
  by 0.35, a shut solid door gives no fill, a plain OPENING never dims). Seven of them fail with the helper reverted to WINDOW only (checked).
- `packages/scene-engine/src/windowRailsUnchanged.test.ts` (79) + `__golden__/window-rails.json`: from `windowRailScenario.ts`. Windows 1.2/1.5/1.8 m in three rooms (plain 2.7 m with
  four windows incl. neighbours, low 2.5 m, dropped ceiling area), WALL and CEILING mounts: rails, rail heights, `normaliseCurtainRails` of lowered rails, each G3a
  curtain width 1.4/2.0/2.8 on every rail (position, validation codes and severities, daylight fills), and `reconcileOpeningBindings` for move/grow/shrink/sill/wall
  change/delete. **Generated on base commit 5e2ec158** (the source files reverted to the base, the golden written, the change re-applied), the same way as the G1b-0 golden.
- `apps/web/src/editor/curtainRailsDoors.store.test.ts` (5): a balcony door gets a rail (0.15 each side, 2.65 m) and a curtain binds to it with no
  `CURTAIN_NOT_ON_WINDOW`/`CURTAIN_NOT_ON_RAIL`, one rail per door, CEILING korniş, no rail for an interior-wall door or a plain opening, `fitOpeningScene`
  widens a door rail and keeps its height, ignores a plain opening.
- `apps/web/src/editor/windowRailsStoreUnchanged.test.ts` + `__golden__/window-rails-store.json` (36 cases, also from 5e2ec158 with the web files at the base):
  `addCurtainRail`, the curtain snapping onto the rail, validation codes, `fitOpeningScene` widening and refit, windows 1.2/1.5/1.8 x both mounts x curtains
  1.4/2.0/2.8. A one-digit edit of the golden fails it (checked).
- `apps/web/src/editor/sheets/StyleSheets.doorRail.test.tsx` (4): rail buttons on a window and an outer-wall door (and the controls once it has a rail); none on an
  interior-wall door or a plain opening. Fails with the guard reverted (checked).

## Checks (one package at a time)

| Check | Result |
|---|---|
| scene-engine `vitest run` | 97 files, 1829 tests passed |
| scene-engine `tsc --noEmit` | clean |
| web `vitest run src/editor` | 149 files, 1834 passed, 1 skipped |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| eslint `--max-warnings 0` on every changed or new file | clean |

`apps/api` is untouched (`pipeline.spec.ts` and `code-placed.ts` still import `railForWindow`, which is kept). No server, DB or port was used. Setup only:
`pnpm install --frozen-lockfile --offline --ignore-scripts` and `pnpm build` of scene-schema and scene-engine in the worktree.
