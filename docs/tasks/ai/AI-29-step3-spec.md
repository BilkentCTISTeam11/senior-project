# AI-29 step 3: bedroom + dining/office groups, and the "does not fit" answer (flag `AI_SEATING_GROUPS`)

State: step 1+2 in HEAD d974e6f9 (living-room seating groups for rearrange and FULL_ROOM, window-front cost, next-candidate retry).
Owner ratings (placement-ratings-3 + two owner notes) = 14/23 direct-use. Target after step 3: >= 20/23.
Read first (do not re-derive): AI-29-seating-groups-step1-spec.md (Amendments, Amendment B), AI-29-step2-spec.md, AI-29-step1-results.md,
AI-29-step2-results.md, AI-27-interior-design-rulebook.md (bedroom / dining / work sections), `seating-group.ts`, `pipeline.ts`
(arrangeAndSolve, arrangeFullRoom), `seatingArchetypes.ts` (generator structure to reuse, not to bend).

## Scenes in scope (bench `apps/api/test/placement-bench/fixtures/scenes.json`)
- a-bedroom (small-fix), a-small-bedroom (unusable; owner rule: a failure), a-dining-office (small-fix), b-dining-office (small-fix).
- b-bedroom, b-small-bedroom are direct-use today and must not get worse (ALREADY_GOOD gate logic applies).
- a-cannot-fit, b-cannot-fit: excluded from the ratio but must EXPLAIN (below).
- All 14 direct-use + the remaining living small-fix scenes must stay unchanged or justified. Flag off byte-identical to F0.

## Part 3a: new group archetypes (pure, scene-engine, generator style like seatingArchetypes.ts)
Room-dependent guideline cost, not hard-coded layouts; feasibility through the real `validateScene` + walkway 0.6 m hard / 0.9 target;
rotations multiples of 90; door swing clear; window front clear (reuse the windowBlock term for tall items); movement cost = keep what is ok.
1. **Bedroom group**: bed (+ headboard wall choice) + 0..2 nightstands flanking the headboard (gap 0..0.1 m) + optional wardrobe/dresser +
   optional rug (extends >= 0.4-0.6 m beyond the bed sides/foot, never under nightstands only). Headboard on a solid wall, not in front of
   a window or door; clear side access >= 0.6 m on at least one side (both sides when the room allows, 0.7+ preferred); foot of bed not
   blocking the door; wardrobe doors/drawers keep 0.6 m of front clearance; bed centred on its wall when free, shifted when a window/door
   forces it (cost, not rule). Small rooms: one-sided access is allowed (reason code reported), bed against a wall.
2. **Dining group**: table + 2..8 chairs, chairs on all long sides (or short ends) symmetric, 0.75-0.9 m pull-out clearance behind each
   chair to wall/furniture (0.6 hard), table centred in the dining zone or against a wall when small, pendant/rug optional (rug extends
   >= 0.6 m beyond the chairs).
3. **Work group**: desk + chair (+ bookcase/storage): desk against a wall or window-side perpendicular (window light on the side), chair
   pull-out >= 0.8 m, screen not facing the window directly, storage reachable.
4. Wire like step 2: `planSeatingGroup`-style planner per room kind (kind detected from the requested/placed categories; mixed rooms
   like dining+office may need two groups: reuse NEEDS_SECOND_ZONE semantics or place two groups sequentially). Same ALREADY_GOOD gate,
   candidate retry (max 3), fallback reasons in trace, FULL_ROOM and rearrange. Respect the existing fixtures/pre-placed items as obstacles.
5. Per-term cost breakdown in the trace for every candidate, as for seating.

## Part 3b: "does not fit" (run AFTER 3a, separate commit)
Owner rule: a scene counts as success when the system places what fits and says clearly what does not and why.
1. Cheap geometric argument (no search): total footprint + required clearances (door swing, walkway 0.6, in-front access) vs free floor
   area, and per-item "cannot be placed on any wall/cell" check. `NO_FIT` is allowed only when this argument holds; if a feasible layout
   is known, NO_FIT is a failure. Reason codes per unplaced item (e.g. ROOM_TOO_SMALL, NO_CLEAR_WALL, WOULD_BLOCK_DOOR).
2. Behaviour: place as many as fit (priority by importance: bed before lamp), return PARTIAL with the unplaced items each carrying a reason code.
   a-cannot-fit must no longer end in BASELINE_BLOCKED/silent; it must return the partial layout + reasons.
3. User-visible message: API response/proposal carries a clear Turkish + English explanation string per unplaced item (data only; the
   web UI wiring is NOT in this task and the uncommitted web files stay untouched). Check where unplaced reasons are already surfaced
   (proposal `unplaced` / warnings) and extend rather than invent.
4. Bench: show the explanation text on the sheet for the cannot-fit scenes and a-small-bedroom if it applies.

## Acceptance (automatic)
- Unit tests per new archetype (< 5 s per file), golden checks on a-bedroom/a-dining-office, tests for the NO_FIT argument (fits / does not fit).
- Bench runs: step 3a into `ai29-step3a-r1` (A rearrange + B from-scratch rows for the 6 non-living scenes + 2 cannot-fit), 3b into
  `ai29-step3b-r1`; arms flag off (identical to F0) vs flag on. Report in `docs/tasks/ai/AI-29-step3-results.md`: per scene outcome, changed
  scenes, which direct-use scenes changed (0 or justified), fallback rate (STOP above 30% of eligible scenes), window-blocked seats, door-blocked,
  mandatory pass counts, rating sheet per run with the 3-way control, honest visual caveats from Playwright screenshots of each changed scene.
- Product ids and counts preserved, deterministic replay, no new validator BLOCK. Each extra A5/model call noted in cost notes.

## Rules
Branch feat/ai-chat, local only; no push/PR/deploy, no live model calls, no server restarts. Run only touched test files, the benches, typecheck
and lint of touched packages (scene-engine tests only for touched files). Do NOT touch the uncommitted web files (Assistant*, Dictation*,
useDictation*, AiPanel.tsx, public/images, i18n json, dictation plan). Explicit `git add` paths; commit with trailer
`Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Never bare git stash. Stop and report (no more code) if the first look at the
four small-fix/unusable scenes shows the current failure is not a missing group but something else.
