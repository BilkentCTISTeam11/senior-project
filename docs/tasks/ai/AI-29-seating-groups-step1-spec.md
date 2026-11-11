# AI-29 step 1: flag-gated seating-group placement (living room, rearrange only)

Decision record: Opus review 2026-11-11 (option C + group-level guideline cost; D fixes as prerequisites), evidence in
`AI-28-diagnosis/` D1-D3 and `AI-27-review/`. Rulebook: `AI-27-interior-design-rulebook.md` (sections 1, 2.1-2.5, 3.1, 4).
Branch `feat/ai-chat`. Everything behind env flag `AI_SEATING_GROUPS` (default off => behaviour byte-identical to HEAD).

## What the evidence says (do not re-derive)
- Greedy per-item solver never builds or compares a whole seating group; even schema-valid designer relations give
  incoherent groups (D2). Ghost-obstacle fix ed32e96e makes sofa and loveseat reproduce the owner's layout exactly (D3 arm1).
- Unlocking moved items for livingPair/retarget made things WORSE (D3 arm2: TV moved 5 m away). Do not unlock; skip that
  machinery for group members instead.
- The engine's absolute viewing band (1.5-3.5 m, `effective.ts` ~126) rejects the owner's own U layout (TV-facing loveseat
  4.2 m away in a 5.6 m room). Use the rulebook band relative to the TV diagonal in the generator cost.

## Scope
1. **Generator**: recover the pure prototype `git show 5d0bbe7f:packages/scene-engine/src/layout/seatingArchetypes.ts`
   (+ its test and `scripts/sketch-seating.ts`) as the base. Archetypes U, U-open, L, facing, single x focal wall x mirror.
   Changes: feasibility filter = the real `validateScene` (+ walkway), no private copies of door/window/walkway rules;
   handle 1..4 seats; TV hosted on its unit moves with the unit; hosted/configured/non-FLOOR members => return no
   candidate with an explicit reason code (fallback), never silently [].
2. **Intent**: `seatingIntent` = auto | tv | conversation. Optional DTO field (API only in this step; no apps/web edits,
   the uncommitted panel/dictation files stay untouched) and optional `intent` parameter of the chat tool
   `propose_rearrange`. auto = tv when a TV unit exists, else conversation. Intent selects the cost weights.
3. **Group cost** (Merrell-style, rulebook numbers): main-seat to TV edge distance ideal 1.5-2.5 x TV diagonal, penalise
   outside 1.2-3.5 x (diagonal from the TV product width); main-seat angle error to TV (tv intent: <= 30 deg; conversation:
   TV visible within 60 deg); seat-to-seat distance and mutual facing (conversation weights higher); coffee-table gap
   0.35-0.50 m to adjacent seat fronts and centred on the group axis; rug covers the front legs of all seats, never larger
   than group footprint + 0.3 m; path width 0.9 m target / 0.6 m hard; door swing clear; all rotations multiples of 90.
   Record every candidate's score components and rejection reason in the proposal trace (`proposal-trace.ts`).
4. **Wiring** (rearrange: PLACE_ONLY + allowMoveManual, living rooms with a seating group): best feasible group is committed
   as fixed poses (including the TV unit), then the existing solver places the remaining items. With the flag on:
   re-apply the ghost fix (`git cherry-pick ed32e96e`, it was reverted in bbf9b44f for the baseline); replace the A5 line
   "all seating and the TV always face each other" (`stages/relations.ts` ~259) by an intent-conditional line (flag-off text
   and its hash-pinned spec stay unchanged); skip livingPair, coffeeFront and seat-retarget for group members.
5. **Fallback**: no feasible candidate => today's path unchanged, with the reason recorded.

## Acceptance (automatic, no owner time)
- Generator unit tests run in < 5 s; golden: bench a-owner gives a U/U-open group that passes validateScene, every seat faces
  the coffee table or TV, coffee/rug centred on the axis within 10 cm, rotations multiples of 90.
- Bench before/after table (`docs/tasks/ai/AI-29-step1-results.md`): the 17 living scenes have no coffeeOutsideComfort or
  noGoodFocalSeat flag where the inventory allows; the 10 owner-rated direct-use scenes are byte-identical with the flag off
  and reported (changed or not) with the flag on; D2 paired intents differ in the expected direction and each satisfies its own
  intent metrics; no new validator BLOCK; product ids and counts preserved; deterministic replay.
- Flag off: all existing focused tests unchanged and green.

## Stop conditions
Fallback above 30% of the living scenes => stop and report. At least 3 scenes pass every geometric gate but would still be
unusable to an owner => stop, ask for written reasons before more code. Timebox: two small Codex dispatches; this is the first.

## Quota rules
Run only: new/changed single test files, the bench runner (`pnpm --filter @keyif/api bench:placement --run-id <new>` and the
placement-bench vitest config), typecheck of touched packages. No full suites, no lint, no e2e, no sub-agents, no live model
calls, no server restarts, do not commit. Never touch the uncommitted dictation/AiPanel files.

## Amendments (2026-11-12, Opus review of D3 + owner scoring rules)
1. The a-owner golden test uses the FEASIBLE variant (wing chair 0.7 m off the window wall); the raw golden fails validateScene.
2. Keep the coffee-gap and rug terms soft (the owner's own layout has a 1.2 m gap and 0% rug coverage). Add a check: the feasible
   golden must rank in the generator's top 3 for a-owner. If not, stop and report (cost disagrees with the owner's taste).
3. Rearrange movement cost: keep the current TV wall unless no feasible candidate exists there (D3 arm2 moved the TV 5 m).
4. Bench arms to report: (A) HEAD flag off; (B) ghost fix only (flag on, generator disabled); (C) flag on with generator. Step 1's
   gain is credited to the generator only by C vs B.
5. Targets on the adjusted 23-scene denominator (cannot-fit scenes excluded, a-small-bedroom = failure): baseline 9 direct-use;
   step 1 can lift at most the 6 A-flow living scenes (a-owner, a-wide, a-capture-1, a-balcony unusable; a-narrow,
   a-partly-furnished small-fix). GO to step 2: >= 13/23 (>= 3 of the 4 A-living unusable scenes direct-use, none of today's 9
   direct-use worse). STOP and ask the owner for written reasons: <= 10/23 or any unexplained regression among the 9.
   Milestones: step 2 (same group logic in FULL_ROOM) >= 17/23; step 3 (bedroom/office data) >= 20/23.
6. 'Does not fit' claims (web / step 3, not this step): count only when a cheap geometric argument shows the inventory cannot fit
   (total footprint + clearances > free area); NO_FIT where a feasible layout is known = failure; every unplaced item needs a
   reason code and the user must see a clear message; a-cannot-fit must explain instead of BASELINE_BLOCKED.
