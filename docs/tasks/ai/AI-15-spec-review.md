# AI-15 spec review (architect, 2026-11-02)

**Verdict: approve with changes.** Bounded, optional, post-layout stage fits the pipeline; five gaps would break or mislead.

## Required changes

1. **Compass is not real orientation.** `room-summary.ts:144` says "the plan has no real heading" (AI-14 D2). Ban daylight/orientation claims ("north-facing → warm white"); light notes may use window count/size/wall only. Remove that example from Goal.
2. **Locale does not exist.** `ProposeDto` (`propose.dto.ts:13-33`) has no locale. Add optional `locale: 'tr'|'en'` (default `tr`) and include it in the receipt/input hash, or say notes are always Turkish.
3. **Runner policy.** `StageRunner.run(spec, true)` gates on `repairMinMs` 20 s (`stage-runner.ts:126`) and passes the whole remaining time as timeout (`:139`); `maxCalls: 5` (`:36`) is exhausted by brief+selection+relations+repair+retry. Specify: own `notesMinMs` (~6 s), per-call cap (~8 s, not `left`), first max tokens ~512, no retry, not counted against `maxCalls` (or raise to 6 with notes-only use). Wrap the call in try/catch: non-`AiError` from `generate` is rethrown today (`:155`) and would fail the proposal.
4. **Placement.** Run in `runWithin` after `respond()` (`pipeline.ts:558`) using the finished `ProposalCore` (slots/unplaced/unmet are final there), still inside the outer cutoff race (`:333-342`). Add `'notes'` to `AI_TOKEN_CAPS` (`ai.types.ts:7`) and to the client enum (`ai.client.ts:14`); `usage.stages` then picks it up through the ledger (`propose.service.ts:154`).
5. **BUDGET note duplicates existing UI.** `AiReview.tsx:402-445` already renders a deterministic downgrade alert (`editor.ai.downgrades`). Drop the server BUDGET kind; keep that alert (filter out entries whose slot is in `selection.swaps`). With AI-14 D1 update, `band` is nullable and downgrades only fire when the architect-first selection overshoots, so it is absent without budget anyway. Notes stay `COLOR_LIGHT|LAYOUT|IDEA`, ≤3.
6. **Number rule contradicts the examples.** "drop notes with numbers not in input" kills "90 cm". Allow lengths in cm/m and %; drop currency amounts (₺, TL, TRY), ids, URLs (`safeNote` via `sanitize.ts:35` covers contact-like text; add a currency/id regex there with a `notesDropped` counter).
7. **Input must not carry raw user text.** Use only structured brief fields (style, palette, roomType), `roomSummary(room, { plan: true })`, slot categories/zones, unplaced reasons. Raw brief stays out: AI-12 F4 lets mixed requests through, so the off-topic half must not reach this prompt. PLACE_ONLY has no brief; PICK_ONLY has no layout (no `LAYOUT` kind).
8. **Contract.** `ProposalResponseSchema` (`propose.types.ts`, strict) gets `notes: z.array({kind enum, text max 160}).max(4).optional()`; receipts/replay pick it up through `StoredProposalSchema`. Web `ai.types.ts` near `:107`. The fake `world.ts:239` throws on a missing responder, so add a `notes` responder and regenerate the contract fixture with one note case.

## Suggestions

- IDEA: name categories, not products (swaps cannot make them stale); pass the non-empty category list so "catalogue can serve" is checkable.
- Provider schema: `{notes:[{kind, text}]}` with no optional props/unions. That fits Haiku limits, but the 3/160 bounds are enforced in code only, so truncate rather than reject.
- Web: collapsible block under the header (`AiReview.tsx:416-435`), plain text nodes, 4-item clamp. Keep it after alternatives swaps; "Yeniden öner" (`editor.ai.again`) regenerates.
- Eval: record notes in `test/live/eval/run-cell.ts`/`report.ts`; add an optional relevance/hallucination flag to `judge.ts`; add notes cost to the spend line.
- Sequence after AI-14 commit 8 (F8). Both edit `pipeline.ts`, `ai.types.ts`, `AiReview.tsx`, `ai.store.ts`.
