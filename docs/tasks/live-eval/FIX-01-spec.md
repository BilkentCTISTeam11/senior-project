# FIX-01 — Chat move reliability and speed (from live evaluation v1)

Status: DRAFT for architect review.
- Branch: `feat/ai-design-rules`.
- Evidence: `<captures>/live-eval/run1/results.jsonl` (local, outside the repo) (live model, 2026-12-07), and the prompt set in `prompt-set-v1.md`.

## Problem (measured)

The owner tested the assistant manually and it failed. The live evaluation then measured the first 24 move prompts:
- **5 were correct** (3 moved correctly, 2 asked a correct question).
- **11 said "card ready" but moved nothing.**
- **4 refused because a window or door is not a reference.**
- **1 asked "which one?" wrongly.**

A card click takes 2–10 s, with one case at 42 s. Almost all of it is LLM stages, not the solver, which takes under 0.5 s.

## Root causes

| # | Cause | Code | Prompts |
|---|---|---|---|
| R1 | The destination vocabulary has no facing / beside / in front of / against a wall / corner. The model sends these as free-text `extraConstraints`. The verifier marks every free text `unverified` → `recovery_needed` → the scene is reverted, nothing moves, yellow warning. | `relations.ts` `makeDestinationSchema`; `authoritative-intent.ts:120`; `pipeline.ts:896-918`; `design-tools.ts` `TARGETED_MOVE_HINT` (177) tells the model to do exactly this | A2, A4, A6, A10, B5, B7, B8, B9 |
| R2 | Openings (door, window) cannot be references. Only items can, so the result is `TARGET_NOT_FOUND`. | `target-resolver.ts:101-123`; `design-tools.ts:632-664`; `intent.ts:111` | B1, B3, B10, B12 |
| R3 | Explicit, distinct, validated `moveItemIds` go through the lexical "group cue" heuristic. It fails for Turkish `lambader` and for clarification replies, so the result is `ITEM_AMBIGUOUS`. | `design-tools.ts:607-612`; `target-resolver.ts:255-283` | B11, manual test "ikisini de taşı" |
| R4 | An already-true request (`near`, `between`) is "satisfied" with zero movement. The chat says "card ready", the web gives up with `moveNothing`, and the user sees nothing happen. | `objective.ts:402-403`; `useChatPlacement.tsx:162-173` | A3, A7, A9 |
| R5 | Latency. The notes stage (a Haiku call, up to 8 s) always runs, even for a targeted move from a chat card. A5 relations (Haiku) and repair run whenever the request is not executor-eligible, which R1 and R2 make the common case. | `pipeline.ts:1037-1038`, `1455-1492`, `2724`, `2910` | every card |

Full run (86 prompts, $1.79): additional classes from groups C–H:

| # | Cause | Prompts |
|---|---|---|
| R6 | **Rotation is not a capability.** "90 derece döndür", "TV'ye baksın" are refused ("I can only move") or fail on the plan path. | C6, C9, A6 |
| R7 | **Plan path dead-ends with a generic message.** `ACTION_TARGET_NOT_SINGLE`, `EXTRA_CONSTRAINTS_NEEDS_TARGETS` and `INVALID_TOOL_INPUT` lead to `SEMANTIC_CLARIFICATION_REQUIRED`, and the reply is the generic "tüm koşulları doğrulayamadım". | D2, D4, C9 |
| R8 | **Unnecessary scope questions on alternatives.** The scope is stated ("kanepe yerinde kalsın", "keep the TV") and the request still gets `LAYOUT_SCOPE_CLARIFICATION_REQUIRED`. | E1, E6, E12 |
| R9 | **Infeasible numeric moves still produce a card.** For example "10 metre sağa" gives a card with `LAYOUT_INTENT_INFEASIBLE`. It should be declined in chat. | H4 |
| (runner) | View-relative directions (sol/sağ/geri) came back unsupported because the runner sends no `viewHeadingRad`. The web does send it. The rerun will send a fixed heading. These are not counted as defects. | C1, C3, C4 |
| (runner) | G3/G4 had no applied turn 1, because turn 1 moved nothing (R1/R4). These will be re-measured after the fix. | G3, G4 |

Working well, no change: remove (F1–F4, F11), replace (F5, F6), wall paint (H5), add-product cards, honest catalogue misses (F7, F8), ambiguity questions (A12, C5, C10, H6), refusals (H1, H3), and the alternatives scope card (E2–E5, E7, E8, E11).

## Changes

### P1 — Engine: new destination kinds and opening references (`packages/scene-engine`)

1. Extend `makeDestinationSchema` with these kinds:
   - `facing {referenceId}`: rotate to face the reference. Position is kept unless another clause moves it.
   - `beside {referenceId, side?: left|right}`: side-by-side, flush along the reference's width axis. The gap follows `DESIGN_STANDARDS`. Without `side`, the better side wins.
   - `in_front_of {referenceId}`: on the reference's front axis, at the standard front distance (coffee table ↔ sofa uses the existing coffee-front standard).
   - `against_wall {wallIndex?}`: back flush to a wall, facing into the room. Without `wallIndex`, the nearest feasible wall.
   - `corner {cornerIndex?}`: in a free room corner. Without `cornerIndex`, the nearest free corner.
2. Opening references. Add an optional `openingId` on near / closer / farther / beside / in_front_of / facing, exclusive with `referenceId`.
   - Evaluation uses the opening centre on its wall. That code already exists in `target-resolver.ts` `openingCentres` and `effective.ts`.
   - Hard rules for openings:
     - never inside a door swing or its reachable clearance (existing `unreachableOpeningIds`);
     - "near / beside a window" for a FLOOR item that reaches the sill means **beside** the window span, never in front of it;
     - `in_front_of` a window is allowed only for items below the sill or when explicitly asked ("pencerenin önüne").
3. `measureDestination` and `evaluateDestination` get verdicts for each new kind. `destinationOffsets` and `adaptiveDestinationOffsets` get candidate generators. `facing` and `against_wall` produce rotation candidates.
4. `destinationInconsistency` and `itemReferences` accept `openingId` (no `UNKNOWN_ITEM` for an opening id).
5. Unit tests: each kind on the living fixture geometry, both satisfied and infeasible.

### P2 — API: resolution, executor, verifier, speed (`apps/api`)

1. **Slot schema.**
   - `DESTINATION_SLOT_KINDS`, `SLOT_MEMBERS` and `canonicalFromSlots` cover the new kinds.
   - `ref` may name an opening slot: `moveReference: {opening: 'window'|'door', selector: only|nearest|largest|wallNumber}`. It resolves through the existing `resolveOpening` (`opening-chat.ts:75`). On `OPENING_AMBIGUOUS`, ask one question.
2. **Executor.**
   - `EXECUTOR_KINDS` gets the new kinds.
   - `executorEligibility` accepts opening references.
   - `runTargetedExecutor` adds rotation candidates for `facing` and `against_wall`.
   - `clearGeometry` adds the window-front rule from P1.2.
3. **R3.**
   - Explicit `moveItemIds` that are distinct, present and model-supplied are accepted as the group, with no lexical cue.
   - The cue heuristic stays only for the `selector: 'all'` descriptor. Its Turkish stem is fixed (`lambader` → `lamba`): match the category display name and its Turkish inflections by a shared prefix of at least 4 characters.
4. **R4.**
   - In `design-tools.ts`, after the canonical clauses are built (≈674-692), `evaluateDestination` is run on the current scene for the achieve-type kinds (near, between, distance, facing, beside, in_front_of, against_wall, corner, centred).
   - If every target is already satisfied, the tool returns `{alreadySatisfied: true, measured}` and no card. The prompt tells the model to say so in one sentence.
   - The pipeline also adds `intentOutcome.unchanged: true` when the winner equals the baseline. The web shows "zaten istenen konumda" instead of `moveNothing`.
5. **Free text (R1 remainder).** A residual `extraConstraints` phrase is no longer a silent revert.
   - If the structured part was satisfied, the result applies, and the reply names the residual as not verified: an honest partial, through the existing `intentPartial` approve path.
   - If there is no structured part, the tool refuses at chat time (`DESTINATION_UNSUPPORTED`, with the phrase) and the model asks or explains. A card that cannot move anything is never produced.
6. **R5, speed.**
   - Skip the notes stage for `mode === 'PLACE_ONLY'` with `moveItemIds` (targeted, from a card). The card text already explains the move.
   - With P1 and P2.1–2 most chat moves become executor-eligible, so A5 relations and repair do not run.
   - Target: p50 under 1 s and p95 under 2.5 s for an executor-eligible card. This is measured by the eval runner, which records the propose latency.

### P2b — Rotation, plan errors, scope, infeasible (R6–R9)

1. **Rotation.**
   - `facing` (P1) covers "X'e baksın".
   - Add a `rotate {deg}` displacement variant to the destination: an absolute turn by ±90/180 or any degree. The executor applies the rotation and validation checks it.
2. **Plan errors.**
   - `ACTION_TARGET_NOT_SINGLE` and `EXTRA_CONSTRAINTS_NEEDS_TARGETS` get specific hints, so the model fixes its own call (split into actions, or move the constraint onto a target) within the existing single recovery.
   - A final clarification names the exact missing piece, never the generic text.
3. **Scope.** `request_layout_alternatives` accepts protected items named in the same message without asking ("X yerinde kalsın / keep X"). Ask only when a named item is not found or is ambiguous.
4. **Infeasible.** In `design-tools.ts`, a displacement whose target point lies outside the floor polygon is refused at chat time (`DESTINATION_INFEASIBLE`, with the maximum feasible distance), and no card is produced.

### P3 — Chat vocabulary (`design-tools.ts` hints, `chat.prompt.ts:11,40,41`)

- Teach the new kinds and opening references with Turkish examples:
  - "karşısına / ona bakacak şekilde" → facing;
  - "yanına" → beside;
  - "önüne" → in_front_of;
  - "duvara yasla" → against_wall;
  - "köşeye" → corner;
  - "camın oraya / pencerenin yanına" → beside window;
  - "kapıdan uzak" → farther door.
- `extraConstraints` is only for what still cannot be expressed: style, colour, "symmetric".
- Two identical items with "ikisini de / both / iki X'i de": pass both ids. Never ask which one.

### P4 — Web (`apps/web`)

- `useChatPlacement`: `intentOutcome.unchanged` or a satisfied outcome with no diff shows "Zaten istenen konumda", not a failure.
- New kinds and fields (`side`, `openingId`, `wallIndex`, `cornerIndex`) pass through the card schema (`useChatPlacement.tsx:26`), `ai.api.ts:189`, `ai.types.ts:280` and `DesignCards.tsx:41-48` (labels).

## Acceptance

1. Unit tests for every new kind, R3 and R4. The existing API, engine and web suites stay green.
2. The live eval runner is re-run on the same 86 prompts (owner-approved budget, hard stop at $8).
3. Targets:
   - MOVE-expected prompts: at least 80% move correctly, with no "card ready" that moves nothing (currently about 3/19).
   - Zero `TARGET_NOT_FOUND` for door or window.
   - Zero wrong `ITEM_AMBIGUOUS`.
   - Card latency p95 under 2.5 s.
4. No change to production config. `AI_SEMANTIC_CORRECTION` and `AI_PLAN_REPLAN` stay off. Local commits only, no push.

## Architect review (2026-12-07) — APPROVE WITH CHANGES, adopted

The architect's required changes are binding. They override the sections above wherever the two conflict.

1. **Executor flag.**
   - `AI_TARGETED_EXECUTOR` defaults to `off` (`env.schema.ts:275`). The local live stack runs with it `on`.
   - Turning it on in production is an **owner decision**, taken at deploy time and not in this work.
   - The eval runner records the propose latency separately from the chat latency.
2. **Vocabulary.**
   - Extend `SpatialDestination` through a parameterised schema, so the A5 provider schema (`stages/relations.ts:21`) and the plan schema (`plan-proposal.ts:51`) stay unchanged.
   - `facing`, `beside` and `against_wall` reuse the existing evaluators (`intent.ts:214-226, 267-275`).
   - `beside.side` and `against_wall.wallIndex` are resolved to concrete values at chat time. They are required in the engine clause.
3. **Order.** `corner` and `in_front_of` come last (Part 9), because they need new evaluators. "karşısına" is positional (opposite AND facing), not facing alone. It is mapped in Part 9.
4. **Openings.**
   - Use a separate optional `openingId`, for wall openings only.
   - Every reference touchpoint must handle it: `canonicalReferenceIds`, prohibition refs, executor `referenceIdsOf`, `known()`, `itemReferences`, the `intentPromptOf` aliases.
   - Follow-up mapping (`interaction-context.ts:210`) refuses the new kinds explicitly.
   - The window-front rule lives in the verdict, not in `clearGeometry`.
5. **R3, narrowed.** Explicit ids are accepted when they equal the candidate set of the immediately preceding `ITEM_AMBIGUOUS`. Turkish plural `-ler/-lar` counts as a group cue. No 4-character prefix match. B11 (a different side per lamp) goes through the plan path.
6. **P2.5.** Keep `unverified→unsupported`. Residuals go through the plan path's `unsupported` → partial + `requiresApproval`. The chat-time `DESTINATION_UNSUPPORTED` refusal ships first.
7. **P2.4.** No chat-time "already satisfied" check. Use the pipeline `unchanged` flag and the web "zaten istenen konumda" text.
8. **Rotation.** `rotate {deg}` is its own kind, a relative turn. The executor rotates rigidly, including surface children. `moveFacts` gets a rotation fact.
9. **P2b fixes in the right place.** Final clarification text in `recovery-turn.ts:18`. Scope in `chat.service.ts:546`. R9 is a reach check that needs no direction: `distanceM` greater than the item's maximum reach in any direction.
10. **Web.** Card fields must round-trip through `useChatPlacement.tsx:26` (non-strict zod strips unknown keys). Add a test.

### Implementation parts (in order)

| Part | Scope |
|---|---|
| 1 | Skip notes for targeted PLACE_ONLY (R5) |
| 2 | `intentOutcome.unchanged` + web "zaten" text (R4) |
| 3 | R9 reach refusal; recovery final text (P2b.2); alternatives scope (P2b.3) |
| 4 | R3 narrowed |
| 5 | Engine: `facing` / `against_wall` / `beside` / `rotate` kinds, schema split, executor rigid rotation and generators |
| 6 | API slots, chat-time side/wall resolution, follow-up refusal, web pass-through, P3 hints |
| 7 | Opening references (`near` / `closer` / `farther` / `beside` + `openingId`), window verdict |
| 8 | Residuals through plan `unsupported`; chat-time `DESTINATION_UNSUPPORTED` |
| 9 | `in_front_of`, `corner`, "karşısına" (opposite + facing), B11 per-target sides |

After each part: independent code review → fixes → tests → local commit. After all parts: rebuild, restart the live API, and re-run the 86-prompt eval.

## Known limitations

- A prohibition that names a door or window the request does not use as its destination reference (for example "sola kaydır ama kapıya yaklaştırma") stays `unverified` and is then treated as `unsupported`: it is never a silent pass, but it is not measured either. Only a prohibition on the opening the clause itself names, or one that falls back to the clauses' own opening references, is measured.
