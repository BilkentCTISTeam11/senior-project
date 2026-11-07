# AI-07 E6f — independent code + web/editor review

Scope: uncommitted E6f on `feature/ai-assistant` (HEAD a47257b0), excluding `apps/api/test/live/eval/out/**`.
Reviewer: Code Reviewer sub-agent (Claude), 2026-10-30. Read-only review; nothing edited, staged or run against :3200.

## Verdict

**Approve with changes (no blockers).** The pipeline never touches the room, `scene`, `aiItemIds` or `band.proposalTotal`
(the suggestion is computed after `enforceBudget`/save rules and only lands in `openingResizes`); the slot stays `NO_FIT`
without a cause; `nearestOpeningProduct` is pure, deterministic and runs the same checks the room PATCH runs
(`validateOpeningResize` + `validateStructures` + `validateStructureOpenings`). The web hook follows M5a–e: idempotent `TO`
path, one `fitOpeningProduct` commit = one undo step, 404 handled like 409, card gated on the room query, locked while a
proposal is pending/in review. Fix F1–F3 before the commit; the rest can be follow-ups.

Checks run (evidence):
- `apps/api`: `vitest run src/ai` → 41 files, 683 passed; `tsc --noEmit -p tsconfig.json` → clean.
- `apps/web`: `vitest run src/editor src/rooms` → 75 files, 925 passed / 1 skipped; `tsc -p tsconfig.app.json --noEmit` → clean.
- i18n: every new `editor.ai.resize.*` key exists in tr and en; all reused keys (`editor.openingSize*`,
  `editor.structures.blocksOpening`, `editor.structureOpeningInvalid`, `editor.ai.blocked`, `common.error`) exist. (Pre-existing
  plural-key parity gaps `deleteGuests`/`hiddenCaptured` are not E6f.)

Implementer deviations — all accepted: product fetched before the BLOCK check (needed so the scene validation sees the product);
neutral other-designs wording (accurate, matches the spec's meaning); second confirm tap when `designCount > 1` (matches
orchestrator default 3 "explicit confirm"); rail union + higher height (never shrinks a user rail, safe); server re-check compares
frame size (stronger than the spec); any-size query drops `roomType` only when the slot was room-type-hidden (consistent with E6d);
contract fixture side window + 2.0×1.3 product (tests updated consistently).

## Findings

1. **[Should fix — medium] An unconfirmed opening draft is persisted by the approval.**
   `apps/web/src/editor/ai/useOpeningResize.ts:93-117`. The PATCH body is `resized.openings` built from the editor `room`, which
   still contains a pending draft opening (`addOpeningDraft` puts it into `room.openings`, `editor.store.ts:2984`; closing the
   openings sheet does not cancel it — only its "Vazgeç" button and `refreshRoom` do). Approving a suggestion then silently
   saves the user's unconfirmed draft, and `setRoom(result.document)` leaves `draftOpeningId` pointing at it, bypassing
   `confirmOpeningDraft`'s finish-id migration. `StyleSheets.persist` handles drafts explicitly (`StyleSheets.tsx:562-585`).
   Suggestion: refuse while `draftOpeningId !== null` (e.g. `editor.ai.blocked` or a dedicated "finish the opening you are
   adding first" text), or drop the draft from the body. Add a hook test.

2. **[Should fix — low/medium] Silent success when the fit is locked after the PATCH.**
   `useOpeningResize.ts:142`. Between the second state check (`:82`) and `fitOpeningProduct` there is the PATCH await; if the
   editor became read-only or `aiPhase` left `idle` meanwhile (e.g. the user started a new proposal from the applied panel),
   `guardEditing` turns `fitOpeningProduct` into a no-op and the hook still returns `{ ok: true, resized: true }` → the card says
   "Pencere değişti ve ürün takıldı" although no product was fitted. Suggestion: after the action, verify
   `scene.openings` has the product (or re-check `readOnly`/`aiPhase` first) and return a failure such as
   `editor.ai.blocked`; the room is then at `to`, so a later tap takes the idempotent `TO` path. Add a test.

3. **[Should fix — low] "Offer only within band" can drop a suggestion that has an in-band alternative.**
   `apps/api/src/ai/propose/pipeline.ts:544-545` (and the revalidation at `:552-557`). The band test and the revalidation are
   applied only to the single best-ranked option; if it is over the band (or changed since the query), nothing is offered even
   when the next-nearest option fits the band. Orchestrator default 5 says "offer only within band", not "only the nearest or
   nothing". Suggestion: pass the remaining band (`bandMax - addedTotal`) into `nearestOpeningProduct` as a filter before
   ranking, and on a failed revalidation fall back to the next option (bounded). Pipeline test: nearest over band, second in
   band → second suggested.

4. **[Suggestion] The any-size pool is the 20 cheapest products, not the nearest sizes.**
   `pipeline.ts:494` with `candidate-query.service.ts:93` (`sort: PRICE_ASC`) and `RELAXED_POOL = 20`. With the live ABO
   catalogue (many windows) the nearest frame size may not be in the pool, so "nearest" means "nearest among the cheapest 20
   in the relaxed window". Acceptable for E6 (eval catalogue is small), but document it in the spec/JSDoc or add a size-range
   pre-filter (`width/height` within the caps) to the product query later.

5. **[Suggestion] Several suggestions are each checked against the band alone.**
   `pipeline.ts:545`. Two cards that individually fit `bandMax` can together exceed it after both approvals. The spec wording
   allows per-suggestion; consider either a cumulative check in slot order or a one-line note on the card. Low impact.

6. **[Suggestion] Approvals on two cards can race.**
   `AiOpeningResize.tsx:54` — each card owns its own `useOpeningResize` (`running` ref and `busy` are per card). Approving two
   cards quickly sends two PATCHes with the same `baseUpdatedAt`; the second gets 409 and shows "Oda değişti, öneri artık
   geçerli değil" although after the refresh the opening is still at `from` and the card offers the buttons again. Recoverable,
   but confusing. Suggestion: lift the hook into `OpeningResizeCards` and disable all cards while one runs.

7. **[Suggestion] Error text contradicts the visible state after a 409 that did not invalidate the suggestion.**
   `useOpeningResize.ts:120-128` + `AiOpeningResize.tsx:58-91`. After a 409 + refresh where the refreshed opening is still
   `from` (someone changed another field) or already `to`, the card keeps the danger alert "öneri artık geçerli değil" next to
   active buttons. Suggestion: after `refreshRoom`, return `stale` only when `openingResizeState` of the refreshed room is
   `STALE`; otherwise a "Oda yenilendi, tekrar deneyin" message. On a 404 the room query keeps its old data, so the card stays
   with live buttons that will 404 again; consider removing the `['room', roomId]` data or hiding the card on 404.

8. **[Suggestion] The `TO` path fits the product and widens rails without the BLOCK check.**
   `useOpeningResize.ts:88-142`. Spec step 1 says to skip steps 2 and 4 for `TO`; skipping the PATCH is right, but the
   `validateEditorScene`/`newBlockIssues` check on the rail widening is cheap and still meaningful (a widened rail can now hit a
   wardrobe placed after the earlier PATCH). Suggest running the step-2 scene check (without `validateOpeningResize`) in
   both paths.

9. **[Nit] Web does not re-check the fetched product's frame against `to`.**
   `useOpeningResize.ts:76`. The server re-checks frame size at propose time, but between proposal and approval a vendor edit
   could change it; `validateEditorScene` does not flag a door/window product that does not fit its opening. Consider
   `productFitsOpening(product, resize.to)` → `editor.ai.resize.unavailable`. (The manual picker also allows non-fitting
   products under "others", so this is a nit, not a rule break.)

10. **[Nit] "Done" texts under-describe the undo.** `tr.json`/`en.json` `editor.ai.resize.done.*` say "Geri al" removes only
    the product; the same undo step also reverts the rail widening (correctly, per M5b). Also "Geri al" here means the editor's
    undo, while the AI panel's own "Geri al" button has just disappeared — consider "düzenleyicideki Geri al". After an
    editor undo the card still shows the success alert because `status.kind === 'done'` sticks (`AiOpeningResize.tsx:58`);
    deriving `done` only from `state === 'TO' && fitted` would re-offer "tak" correctly.

11. **[Nit] Test gaps.** `opening-resize.spec.ts` has no L-room / non-zero `wallIndex` case and no product-narrower-than-
    opening re-centring case; `useOpeningResize.test.tsx` has no draft-opening (F1) or lock-after-PATCH (F2) case. The
    existing tests are meaningful: they assert PATCH body ids/`baseUpdatedAt`, one undo step reverting product + user rail
    while the room stays, 409/404 refresh, BLOCK refusal before PATCH, store lock in `pending`/`review`, card gating on the
    room query and the 404 non-owner case.

## Verified as correct (no action)

- Pipeline isolation: `suggestResizes` runs after the save rules and only feeds `respond(...).openingResizes`; pipeline tests
  assert no cause on the `NO_FIT` row, the suggested product absent from `scene.openings`, and `proposalTotal` equal to the
  run without a catalogue match; replay keeps `openingResizes`, an old receipt without the key replays.
- Caps (0.8 m / 0.4 m with epsilon), ranking (`|Δw|+|Δh|`, price gap, id), re-centring with clamp, per-opening dedupe,
  `MAX_OPENING_RESIZES` slice, outer-wall only (`room.openings.some`), `ANY_SIZE` refused without an opening and keeping the
  type/room-fit/asset/price rules.
- Store: `fitOpeningProduct` is not in `AI_ACTIONS`/`AI_LOCK_EXEMPT`, so it is locked while a proposal is pending or in review
  and free in the applied phase; one `commit`; `setOpeningProduct` refactor to `withOpeningProduct` is behaviour-preserving.
- Rail re-fit matches any rail on the wall covering the old span (user rails included), never shrinks, re-hangs curtains in the
  same commit; doors get no rail patch.
- `AiApplied` undo disappears after an approval (scene comparison); review row is not selectable and not in totals; malformed
  `openingResizes` are dropped by the lenient guard without losing the proposal; product names are prefetched in `ai.store`.
- Mobile WebView: both buttons `min-h-11`, `flex-wrap`, long names `break-words`/`min-w-0`, price `shrink-0`; no navigation.
- `openingInput.ts` extraction is a pure move; `StyleSheets.tsx` behaviour unchanged.
