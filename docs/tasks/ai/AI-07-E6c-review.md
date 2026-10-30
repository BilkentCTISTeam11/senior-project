# AI-07 E6c independent code review

Date: 2026-10-30. Reviewer: independent Code Reviewer sub-agent (Claude). Scope: the uncommitted E6c diff in
`/Users/ulasctmac/projects/keyif-ai` (`feature/ai-assistant`, on top of `8a41c1a`): scene-engine `layout/candidates.ts`,
`layout/relations.ts`, `validation.ts` (+ tests), API `propose/code-placed.ts` (new), `pipeline.ts`, `propose.types.ts`,
`slots.ts`, `stages/relations.ts` (+ specs), the web fixture and locales. Checked against `AI-07-E6-spec.md` E6c and
"Review resolution" (M1, M2, S5, S7).

## Verdict

**Approve with changes.** The pipeline part (code-placed curtains and spots, `WINDOW_FULL`, A5 skip, repair exclusion,
no neutralisation of code relations) matches the spec and is deterministic. The validation change does not relax any
BLOCK check. One must-fix: the editor's load-time repair still pulls a rail-hung curtain back flush to the wall, and
with E6c's validation that now raises a new `WALL_ITEM_DETACHED` on every reload (F1, reproduced). F2 should be fixed or
explicitly scoped out before commit.

## Evidence

- `packages/scene-engine`: `npx vitest run`: 41 files, 731 tests passed.
- API: `pnpm --config.verify-deps-before-run=false --filter @keyif/api exec vitest run src/ai`: 40 files, 634 passed.
  The API resolves `@keyif/scene-engine` through `dist` (package `exports`); `dist/index.js` (12:33, gitignored) already
  contains `onWindowAlign`, so the run used the E6c engine. It has to be rebuilt again before any E2E.
- Web: `npx vitest run src/editor`: 73 files, 896 passed, 1 skipped.
- Probe script (scratchpad, against `dist`): a curtain hung by `curtainOnRail` (z 2.78, 0.22 m off wall 2) validates
  clean; after `repairDetachedWallItems` (editor `load`) it sits at z 2.95 and validates `WALL_ITEM_DETACHED:WARNING`.

## Security of the save-path BLOCK checks

`DesignsService.evaluate` (`apps/api/src/rooms/designs.service.ts:460`) runs `validateScene` on PUT; server dims carry
`categorySlug` (`:424`). In `validation.ts:491-512`:
- `WALL_PENETRATION` (BLOCK): old `d < depth/2 - tol` and new `d - depth/2 < -tol` are the same condition, for every
  WALL item, curtain or not. Nothing that blocked before passes now.
- `WALL_ITEM_DETACHED` is a WARNING. For non-curtains the new `|d - depth/2| > tol` equals the old `d > depth/2 + tol`
  once penetration is excluded. The relaxed centre (0.22 m) applies only to `CURTAIN_CATEGORIES` items whose centre lies
  on a rail on their own wall; a curtain floating 0.4 m off, a curtain without a rail and a sconce 0.3 m off still warn
  (tests). `CURTAIN_NOT_ON_RAIL` is unchanged. **No BLOCK is weakened.**

## Findings

1. **Major, `packages/scene-engine/src/wallReproject.ts:270` (with `apps/web/src/editor/editor.store.ts:1583`).**
   `repairDetachedWallItems` (editor `load`) treats any WALL item with `distance > depth/2 + 0.05` as detached and
   projects it flush. A curtain hung by `curtainOnRail` (solver, `hangCurtains`, now every AI curtain) has distance 0.22
   with typical depth 0.1, so each reload moves it off the rod onto the wall. Before E6c that was only a visual bug;
   after E6c the moved curtain fails the new rail rule and gets `WALL_ITEM_DETACHED` (gap -0.17) on every reload, and a
   save keeps it off the rail. So validation and the editor disagree about where a rail curtain belongs.
   **Suggestion:** use the same rule in `repairDetachedWallItems` (and keep `reprojectWallItems` in line): skip a
   `CURTAIN_CATEGORIES` item that has `railAt(scene.curtainRails, wallIndex, along)`, or re-hang it with
   `curtainOnRail`. A small shared helper such as `curtainRailAt(scene, item, dims, wall)` used by both `validation.ts`
   and `wallReproject.ts` keeps them consistent. Add a test: AI curtain on a rail -> `load` -> same position, no warning.
   This is scene-engine code, so it fits E6c1.

2. **Medium, `apps/api/src/ai/propose/code-placed.ts:48,61` with `packages/scene-engine/src/layout/candidates.ts:344-351`.**
   Capacity and `start`/`end` use the whole length of an existing rail found by `railAt` at the window centre. The editor
   lets users lengthen a rail up to the wall length (`setCurtainRailLength`, `editor.store.ts:2483`). On a 4 m rail over a
   1.2 m window, two 1.43 m curtains count as a pair and hang at the rail ends, about 1.4 m beyond each side of the
   window. With two windows under one long rail, both windows read the same rail: each can get a pair aligned to the
   same rail ends, so the second pair is `NO_FIT`/`ITEM_OVERLAP` and is not reported as `WINDOW_FULL`.
   **Suggestion:** compute `L` and the alignment over the window's own span on the rail,
   `[max(rail.offset, o.offset - 0.15), min(rail.offset + rail.length, o.offset + o.width + 0.15)]` (what `railForWindow`
   would produce). For example, let the code relation carry the window span, or let the solver align to
   `opening.offset ± overhang` clamped to the rail rather than to the rail ends. Also give each rail span only once
   across windows. Add a pipeline test with one rail over two windows.

3. **Minor, `apps/api/src/ai/propose/pipeline.ts:598`.** `needsRepair` returns `false` as soon as every relation
   error comes from a code item, even when model items in the same result are unplaced for a repairable reason. After
   the code-only re-solve (`:635`) there is no second repair chance, so a model item's repairable failure stays
   unrepaired whenever a code relation also failed. This is rare (it needs a category/anchor mismatch on a code item),
   but it differs from spec M2b, which only removes code items from the decision. **Suggestion:** drop the early return
   and let `modelErrors`/the filtered `unplaced` decide, or repair only if a model item would still be repairable
   after excluding code items.

4. **Minor, `apps/api/src/ai/propose/code-placed.ts:50-51`.** The deviation "a window with an existing scene curtain is
   full" is reasonable (conservative and honest). However, "existing curtain" means a curtain centre within
   `width/2` of the window centre. A user curtain at the end of a wider rail is missed, so the code curtain collides
   (`NO_FIT`) instead of `WINDOW_FULL`. No test covers this deviation. **Suggestion:** test it ("existing curtain on
   the window -> new curtain `WINDOW_FULL`, no solver request"), and measure "taken" against the window's rail span
   (same span as F2).

5. **Minor (accept), `packages/scene-engine/src/layout/candidates.ts:424`, `solve.test.ts` wardrobe/pendant.** The
   fall-through from the `above` rings to the generic CEILING grid follows the spec's text. Scoring by distance from the
   host keeps the nearest ring point first. The accepted cost is that `above` is no longer a guarantee: when every ring
   point is blocked, a pendant can land anywhere on the ceiling and still count as placed, and the old wardrobe test now
   accepts a pendant beside the wardrobe. That is acceptable for spots. For a pendant meant to hang over a dining table,
   consider bounding the fallback to the ring box (or `NO_FIT` past `ABOVE_REACH`) in a later part. Please record it in
   the validation note.

6. **Accept, `solve.test.ts` non-fitting pair.** The spec said `BLOCKED`, but the solver honestly reports `NO_FIT` +
   `ITEM_OVERLAP` for the only candidate. The pipeline never sends such a pair, and the test pins the real reason. Fine.

7. **Accept, `pipeline.ts:635-651` code relation errors.** A broken code item leaves the re-solve with
   `INVALID_RELATION` and its codes, is not neutralised, and causes no paid repair. This matches M2e and is tested
   (`WINDOW_ANCHOR`). If the re-solve places fewer items, the item keeps the error from `best.result`, which is also fine.

8. **Nit, `apps/api/src/ai/propose/code-placed.ts:55,75`.** Routing uses `CODE_PLACED` keys, but `codeRelations` splits
   curtain/spot by `CURTAIN_CATEGORIES`. If one set changes without the other (for example `tul` added to
   `CURTAIN_CATEGORIES`, or a second WINDOW category in `CODE_PLACED`), a curtain could get a ceiling zone, or a model
   curtain could lose the onWindow hint the prompt no longer gives. **Suggestion:** branch on
   `CODE_PLACED[category] === 'WINDOW'`, and assert in a spec that every `CODE_PLACED` WINDOW key is in
   `CURTAIN_CATEGORIES`.

9. **Nit, determinism and room shapes (no change needed).** Window order (area, id), round-robin spot zones, integer
   ring offsets sorted by (r², z, x), and `unique()`/`full()` bounds are deterministic, and the solve tests assert
   `toEqual` on a re-run. L-rooms use only zones fully inside the polygon (tested: 3 zones, 4 spots). Raised or lowered
   ceilings: both the ring branch and the zone grid take `y` from `ceilingElevationAt` per point, and spot recess /
   `VERTICAL_BOUNDARY` stay with validation. Interior-wall windows are excluded by `curtainWindows`, and `planSlots`
   uses the same set.

10. **Contract (OK).** `WINDOW_FULL` was added to `UNPLACED_CODES`. Web parses `unplaced.reason` as `z.string()`
    (`ai.api.ts:173`), and `AiReview.tsx:425` looks up `editor.ai.unplaced.${reason}` with a generic fallback; en/tr
    keys were added. The fixture's dropped `WALL_ITEM_DETACHED` warning reflects the validation fix. `mergeProposal` →
    `hangCurtains` keeps code-placed curtains in place (`curtainOnRail` is idempotent for an `along` inside the rail),
    and new rails stay only while a kept curtain hangs on them, so keeping one panel of a pair keeps its rail.

## Required before commit

- F1 fixed with a test.
- F2 fixed, or recorded as a known limit in the validation doc with a follow-up task. F3/F4 preferably in the same pass.
