# AI-29 step 2: seating-group placement for FULL_ROOM (from-scratch design), flag `AI_SEATING_GROUPS`

Owner gate passed (ratings `placement-ratings-2.json`, run ai29-step1c-r5): 12/23 direct-use, no regression. Step 1 (rearrange) is in
HEAD 83f012a9: `apps/api/src/ai/propose/seating-group.ts`, `pipeline.ts` `arrangeAndSolve` (wrapper) + `arrangeAndSolveCore`,
generator `packages/scene-engine/src/layout/seatingArchetypes.ts`. Read `AI-29-seating-groups-step1-spec.md` (Amendments, Amendment B) and
`AI-29-step1-results.md` first; do not re-derive.

## Goal
Same group logic for mode FULL_ROOM (selected products are new, not yet on the scene), living rooms with a seating group. Flag off =
byte-identical to HEAD. Owner-rated bench scenes: unusable today = b-owner, b-wide, b-partly-furnished (b-balcony small-fix). Direct-use today
(must NOT get worse, and with the ALREADY_GOOD gate they should come out unchanged): b-narrow, b-bedroom, b-small-bedroom, b-irregular,
b-inward-door, b-outward-door. Target: lift at least 2 of the 3 unusable to something an owner would rate direct-use.

## Design (decided, adjust only if the code forces it)
1. The generator takes members from `input.scene.items`. For FULL_ROOM build VIRTUAL PlacedItems for the selected instances that are floor
   seating / coffee table / rug / TV unit / TV (ids = request ids, origin AI, poses off the room or at room centre) and pass them as
   scene items + requests, so the generator treats all of them as movable. Pure helper in `seating-group.ts` (unit-testable); no scene-engine
   change unless unavoidable (if so, keep flag-off behaviour untouched and say so).
2. Intent: `seatingIntent` already exists on the DTO (auto|tv|conversation); reuse. auto = tv when a TV unit is among the selected items.
3. Wiring in `arrangeAndSolve`: extend the entry condition from `PLACE_ONLY && allowMoveManual` to also FULL_ROOM. Commit the best group as
   fixed poses, solve the rest with the existing core. Keep the fallback chain (any generator reason code, lossy/blocked rest-solve => today's
   path, reason recorded in the trace). There is no "input layout" for FULL_ROOM: run today's path first and use the ALREADY_GOOD gate on
   today's solver result only (same margin 5).
4. A5 relations: the intent-conditional prefix `relationsPrefixFor` applies when a group is committed; for FULL_ROOM also drop relations for
   committed members the same way step 1 does (check how `committedRows` are handled and mirror it).
5. Walls/doors: the generator's feasibility uses the real validateScene + walkway; FULL_ROOM scenes can have pre-existing fixed furniture
   (b-partly-furnished): keep them as fixed obstacles exactly as step 1 does for non-requested items.

## Acceptance (automatic)
- Unit tests for the virtual-member helper and the FULL_ROOM wiring (fake runner like the existing seating-group.spec.ts / pipeline tests).
- Bench: add arms for B-scenes (flag off = arm A identical; flag on = C) in `apps/api/test/placement-bench/arms.ts` style; run for the 12
  B scenes into run id `ai29-step2-r1`. Report in `docs/tasks/ai/AI-29-step2-results.md`: per scene outcome (COMMITTED / ALREADY_GOOD /
  FALLBACK + reason), mandatory pass count, noGoodFocalSeat / coffeeOutsideComfort counts vs flag off, which of the 6 direct-use B scenes
  changed (should be 0 or justified), fallback rate (STOP above 30% of eligible living scenes), rating sheet
  `out/placement-bench/ai29-step2-r1/index.html` (3-way rating control, as before).
- Product ids and counts preserved; deterministic replay; no new validator BLOCK.

## Rules
Branch feat/ai-chat, local only. No push/PR/deploy, no live model calls, no server restarts. Run only: changed/new single test files, the
placement-bench runner and its vitest config, typecheck + lint of touched packages, scene-engine tests only if scene-engine was touched.
Do NOT touch the uncommitted web files (Assistant*, Dictation*, useDictation*, AiPanel.tsx, public/images, i18n json, dictation plan).
Explicit `git add` paths only; commit at the end with trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Never bare git stash.
Report: what changed, numbers, honest visual caveats (look at the sheet screenshots for b-owner, b-wide, b-partly-furnished, b-balcony).
