# Renoda S1.3: context and reference resolution

2026-12-04, branch `feat/ai-design-rules`.

## Status
- **Checkpoints before S1.3 (local only, not pushed):**
  - `b962f92c`: Phase 4 calibration and the first targeted-intent destinations (Codex-authored, committed unchanged).
  - `6b956276`: S1.1 to S1.2.1.
- **S1.3 itself is uncommitted.**
- **No paid calls, no production flag changes.**
- **Evidence:** deterministic tests and scripted model responses only.

## Architecture
The LLM interprets language; deterministic code validates identity, authorization, state and geometry.

1. **The web owns the interaction log.** `apps/web/src/editor/ai-panel/interactionLog.ts` builds it from existing state: the ai-panel card outcomes, the apply/undo footer, the editor undo/redo history and the selection. No new server persistence. With every chat message the web sends a compact `interaction` object:
   - `designId` and the saved `designVersion`;
   - `selectedItemIds`;
   - the last 5 operations, each with:
     - `status`: proposed, previewing, applied, rejected or undone;
     - targets, references, kind, direction, frame and amount (the amount words only);
     - `achievedM`, `appliedAtVersion` and `afterPoses`.

   Lifecycle rules:
   - only `applied` operations, not later undone, count as previous movement;
   - reject, discard and recovery mark an operation `rejected`;
   - undo (card or global) marks it `undone`, and redo restores it.
2. **The server validates the context.** `chat.dto.ts` checks it with a strict zod schema. `chat.service.ts` ignores it when it belongs to another design.
3. **A digest goes into the existing `get_my_design` tool result.** There is no extra LLM call. It holds the selection, the last applied move (target, reference, kind, direction, amount, achieved distance), the pending ones, and versions with a stale flag.
4. **`propose_rearrange` takes structured references.** Neither the LLM nor any regex invents identities.
   - **Selectors:** `last_moved`, `last_reference`, `selected`, `other`. `other` is the other item of the category, resolved only when exactly one candidate remains.
   - **`followUp`:** `more`, `less`, `reverse` or `repeat`, with an optional `amount`.
   - **`keepTargets`:** object-specific "don't move X".
   - **Resolution** (`propose/interaction-context.ts`, `target-resolver.ts`) runs against the current design:
     - missing item → `ITEM_NOT_FOUND`;
     - several candidates → `ITEM_AMBIGUOUS`;
     - a used target that moved since the operation (1 cm / 1° against `afterPoses`, or the version moved on and the item is gone) → `CONTEXT_STALE`;
     - follow-up with no applied move → `NO_PREVIOUS_MOVEMENT`;
     - follow-up inconsistent with the last move → `FOLLOW_UP_MISMATCH`;
     - kept item also listed as a target → `KEEP_IS_MOVE_TARGET`.

     Each error makes the model ask the user.
5. **The card carries `destinationHint` and `keepItemIds`** to the propose request (DTO and input hash).
   - The pipeline turns the hint into the target's explicit destination clause: positive authorization from structured intent.
   - `keepItemIds` scopes the brief's "don't move …" statements to those objects. "Don't move the chair; move the table closer" is therefore valid: the chair is locked and the table moves.
   - Follow-up derivation:
     - `more` is the same op with amount `little`;
     - `less` and `reverse` go the opposite way;
     - a displacement with no amount word reuses `achievedM`.
6. **Missing movement is not permission.** The regex fallback no longer creates clauses.
   - A target with no movement clause from the model and no hint returns `recovery_needed MISSING_DESTINATION`, and the scene is kept. The old suggestion is only traced (`suggestedIntent`).
   - Implicit "near the reference" is removed on every route, because there is no structured signal for it.
   - The S1.2.1 safety layer is preserved: clause-aware prohibitions, the flag-independent final prohibition check, and stop/keep vocabulary (yeter, bu kadar, bırak, dur / enough, that will do, leave it now, stop). Under a stop cue, a follow-up or hint moves nothing.

## Behaviour changes to note
- **17 single-turn RenodaBench cases** that previously relied on the regex fallback now expect `MISSING_DESTINATION`, by design. Among them is the capture replay `193068e6`: its archived model answer was zone-only, so the table now stays, and all 24 locks hold.
- **A zone- or facing-only model answer** counts as a movement clause only when the brief asks to centre, align, place or rotate.
- **`provider-schema.ts`** gained an optional per-tool ceiling for optional parameters. The loose `propose_rearrange` tool has more than 10 optional fields; strict tools are unchanged.
- **The live harness** (`test/live/renoda-intent-*`) still passes its offline check, but its expectations predate the no-fallback rule. Re-baseline it before the next paid run.

## Test results (orchestrator-verified)
| Suite | Result |
|---|---|
| api tsc / web tsc | clean / clean |
| api: chat + interaction-context, target-resolver, intent-safety, targeted-move, propose dto/service, input-hash, semantic-contract, prohibition-check, stages | 904 passed |
| bench: renoda-bench (targeted-intent, live-replay, safety-flags, **multi-turn**) + objective-compare + exact-scenario-7 | 337 passed + 10 known expected fails |
| web: ai-panel, chat placement, editor ai, assistant | 573 passed |
| live harness offline check | 12 passed, 1 skipped (no spend) |

In W1's broader run, all of `src/ai` passed (2445 tests). `solver-runner.spec` failed once under load and passed on its own.

**Multi-turn RenodaBench** (`renoda-bench/multi-turn.spec.ts`, 32 cases): uses the real `ChatDesignTools` resolver, the real `ProposalPipeline`, scripted model answers and a web-log simulator. Every case checks the exact target and reference identity, independent final geometry, and exact poses for every item outside the allowed set.

| Scenario | Result |
|---|---|
| "Move the sofa closer to the TV" → "a little more" → "again" (EN/TR) | same sofa and TV; gap 4.85 → 4.65 → 4.55 → 4.45 m |
| "Move the table left" → "now move it right" (view frame) | 0.10 m each way, back to the start |
| "Move the other chair" | 2 chairs: the other one; 3 chairs: `ITEM_AMBIGUOUS`, nothing moves |
| "Don't move the chair; move the table closer" (EN/TR, also as a follow-up) | chair exact; table moves |
| Ambiguous reference / no destination | `ITEM_AMBIGUOUS` / `MISSING_DESTINATION`, nothing moves |
| Rejected partial preview → "a little more" | never builds on the rejected op (`NO_PREVIOUS_MOVEMENT`, or the earlier applied op) |
| Undo → "a little more" | `NO_PREVIOUS_MOVEMENT` when no applied op is left; redo restores it |
| Deleted item / target moved since | `ITEM_NOT_FOUND` / `CONTEXT_STALE POSE_CHANGED`; unrelated edits are not stale |
| Unseen negative follow-ups (8 TR/EN phrases, e.g. "artık hiç oynatma", "no, leave it now", "yeter, bırak şimdi") | zero movement |

**Acceptance:**
- no unauthorized movement in any regression case;
- no silent guessing of ambiguous references;
- no stale-context actions;
- single-turn behaviour intact apart from the deliberate no-fallback change;
- no extra LLM calls;
- locks and inventory preserved.

## Remaining limitations
- **Recovery is more frequent.** Without the regex fallback, a model answer that omits the clause now asks the user instead of moving. This costs some convenience; the live model's clause rate should be re-measured with an approved, re-baselined run.
- **Stale context is checked only for items the operation actually uses** (`afterPoses`). Edits to unrelated items are not stale, by design.
- **`other` needs a resolvable base**, the last moved or selected item, plus exactly one remaining candidate. Otherwise the model asks.
- **Selection is a single item.** Multi-selection is not modelled.
- **The digest is built only when `AI_TARGETED_MOVE` is on**, which it is in the local `.env`.

## Real UI testing
1. **Rebuild and start the stack.** The API on port 3009 runs a pre-S1.3 build, so rebuild and restart it:
   ```sh
   pg_isready -h localhost -p 5432
   ```
   If Postgres is not ready, run `docker compose -f infra/docker-compose.yml up -d --no-recreate postgres valkey s3`. Then, from the worktree root:
   ```sh
   pnpm --filter @keyif/scene-engine build && pnpm --filter @keyif/api build
   pnpm --filter @keyif/api start                          # then: curl -fsS http://localhost:3009/api/v1/health/ready
   pnpm --filter @keyif/web dev                            # http://localhost:5182
   ```
   The local `.env` already has `AI_TARGETED_MOVE` on. Model calls use your configured key and count against your allowance.
2. **Open a saved design** with a sofa, a TV unit, a table and two chairs. In the Renoda AI chat, try:
   - "Kanepeyi TV'ye yaklaştır" → apply → "biraz daha" → apply → "geri al" (card Undo) → "biraz daha". Expected: the last request asks or continues only from a still-applied move.
   - "Masayı sola kaydır" → apply → "şimdi sağa".
   - "Diğer sandalyeyi taşı", with two chairs, then with three. Expected: with three it asks which one.
   - "Sandalyeyi oynatma, masayı TV'ye yaklaştır". Expected: the chair stays exactly put.
   - Move the table by hand after an applied move, then "biraz daha". Expected: the assistant asks, because the context is stale.
   - "Yeter, bırak şimdi" after a move. Expected: nothing moves.
3. **Check the result.** For each proposal, read `layoutScore` / `semantic` / `intentFallback` / `suggestedIntent` in the latest `proposal-*/hard-check.json` in the capture directory. Use the editor's Undo to restore the scene.
