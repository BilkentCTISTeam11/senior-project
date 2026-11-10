# AI propose pipeline map (feat/ai-chat @ 5d0bbe7f: arrangeSeating un-wired; experiments ran on this code)

Entry: propose.service.ts:58-105 (allowMoveManual only with PLACE_ONLY; "rearrange" = PLACE_ONLY + allowMoveManual + 0 pins, :97/:105)
-> ProposalPipeline.run / runWithin (pipeline.ts:436 / :455). P = PLACE_ONLY, F = FULL_ROOM, K = PICK_ONLY.

| Step | F | P (+move) | K | Who decides | Where |
|---|---|---|---|---|---|
| moved set | - | ALL working items (`moved`) | - | code | pipeline.ts:459 |
| capacity | yes | none | yes (not in prompt) | code | :467 |
| A1 brief (model) | yes | SKIPPED (brief=null, no roomType/style) | yes | model: roomType, style, palette, slots | :472-498, stages/brief.ts |
| slot plan | planSlots | SKIPPED (0 slots) | planSlots | code | :500-510, slots.ts |
| A3 candidates | catalogue query per slot | none | same as F | code | :523-556 |
| A4 selection (model) | picks product per slot | none | yes | model picks; code budget/downgrade | :567-618, stages/selection.ts |
| pins | pinnedPick slot p<i>, priority 5, mustHave | (none for rearrange) | - | user | pinned.ts:24 |
| K exit | - | - | composeFinishes only, no layout | code | :633-635 |
| instances | picks (anchor = product anchorType, keep=mustHave/pinned) | moved items: anchor = OLD item anchor, priority 0 keep:true, slot 'moved' | - | code | buildInstances :1034-1061 |
| code relations | curtains/spots | same | - | code | :1070-1079, code-placed.ts |
| density drop | roomType cap | cap for undefined roomType; moved never dropped (keep) | - | code | :1099-1137, density.ts |
| zones | serverZones (z-left..z-centre) | same | - | code | :1068, room-summary.ts:42 |
| A5 relations (model) | against/facing/centeredOn/beside/under/zone per alias | same prompt, no style, fixed=[] (all moved) | - | MODEL decides walls/facing/zones; ids translated by code | :1179-1196, stages/relations.ts, translate :1398-1443 |
| solver request | priority/essential from instance | moved -> priority 5, essential (= pinned) | - | code | importanceOfInstance :331-333 |
| solver input | scene=working (empty for new room) | scene=working WITH all moved items at old poses, allowMoveManual=true | - | code | :1214-1217 |
| seat-TV retarget | livingPairRetarget + floatingSeatRetarget may edit seats/TV | `locked` = every moved item -> retarget can edit NOTHING | - | code | :1236-1241, seat-retarget.ts:50-80, livingPair.ts:161/:337 |
| A6 solve | solveLayout = coffeeFront wrapper (plain + coffee-in-front variant) | same | - | code | coffeeFront.ts:131, solve.ts:228/:286 |
| layout-repair (model) | if unplaced/relation errors | same | - | model patches relations | :1263-1295 |
| neutral round | drop bad relations, re-solve | same | - | code | :1297-1305 |
| final validation | validator BLOCKs + layoutUnreachableOpenings(0.6 m) = HARD SAVE_RULES | same | - | code | :659-679 |
| notes (model) / existing-suggestions (model) | optional | notes yes; existingSuggestions never | notes | model text only | :694-708, :719 |

Inside the solver (packages/scene-engine/src/layout):
- Groups: detectGroups (groups.ts:107) — anchor = LARGEST sofa; other sofas/armchairs become `armchair`, coffee/rug members.
  effective.ts:175 / :~420 turns them into group defaults (coffee pair "front" of the anchor, rug under, seats flank/face).
- Candidate poses: candidates.ts (relationPoint, facing/aim, axis snap effective.ts:750); score keys scoring.ts:359
  [hard, violation, intrusion, windowFront, comfort, residual, facing, clearance, sample]; group envelopes/transactions solve.ts:~165, :1810-1850.
- Greedy order: roots by priority; each trial base = current `scene` minus the items being placed (solve.ts:1566) —
  i.e. every NOT-YET-PLACED moved item is still an obstacle at its OLD pose (scene starts as input.scene, :897-902, replaced in place :1914-1925).
  Existing items are also excluded from E9c group transactions (`oldItems.has`, :1837).
- Admissible = validator ok + no unreachable opening (walkway raster, solve.ts:1051/:1203-1205): HARD.
- Walkway target set: every opening except the first DOOR, windows included (walkway.ts:46-49), probe point = opening centre.
- coffeeFront.ts: second solve without the model's `centeredOn sofa` for coffee tables, kept if coffee lands in front (:36-131). Reached by P (always, solveLayout).
- livingPair.ts: pre-solve seat/TV re-target + post-solve floating-seat fix. Reached by P only nominally: all moved items are `locked`, so no-op.
- quality.ts layoutQuality: NOT in production; eval only (apps/api/test/live/eval/run-cell.ts). groupCohesion (cohesion.ts) is used by seat-retarget keep rule.
- seatingArchetypes.ts (e3f5a63e): wiring removed in the uncommitted working tree; not reached.
