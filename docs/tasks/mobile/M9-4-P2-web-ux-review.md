# M9-4 P2 web/editor UX + a11y review (independent sub-agent, model sonnet, 2026-11-14)

Verdict: APPROVE WITH CHANGES (0 BLOCK, 6 SHOULD, 7 NIT). Verified correct: no finish or product changes without a tap; a style is never suggested over an explicit user style; the pick recomputes `effectiveFit` from the live room and the real product and passes that patch; the decision is written only after the apply succeeded; removed or retyped openings drop their row; stale is read-only; the banner counts openings and the widened gate is correct; accessible names carry the opening name; 44 px targets; en/tr key parity.

| # | Sev | Finding | Fix applied |
|---|---|---|---|
| 1 | SHOULD | The "swapped" decision was sent to whichever run the store held at flush time; a pick that edits the room starts a new run (no proposal), so the PATCH 404'd and was dropped | `decide(entries, runId)`; the queue remembers the run per decision and `flush` sends each group to its own run; the pick passes the run the sheet showed; test with a run change between the pick and the flush |
| 2 | SHOULD | After a room-editing pick the rows vanish (new run, no proposal): focus drops to the body and nothing is announced | The live status says "Ürün yerleştirildi, öneriler yeniden hesaplanıyor" and takes focus; test |
| 3 | SHOULD | "One pick at a time" covered only the product buttons; the flag was local to the sheet | `pickBusy` in the match store; every opening action and the bulk button are off while a pick runs; a second pick is refused (`busy` note); test |
| 4 | SHOULD | The pressed button became `disabled` at once: focus dropped to the page | The product button uses `aria-disabled` plus a guard; focus moves to the row heading first; `aria-busy` on the row |
| 5 | SHOULD | "Uygulandı" came from the decision alone, so it stayed after the user undid the style or removed the product | "Applied" needs the scene to carry the accepted style / the swapped product; tests |
| 6 | SHOULD | Copy: the reused "other designs" text talks about curtain rails (wrong for doors); a second style vocabulary | New neutral `editor.match.openings.otherDesigns`; style names come from `editor.doorStyles` / `editor.windowStyles` |
| 7 | NIT | SILL text wrong for windows | "Yerden yükseklik ürüne göre değişir" |
| 8 | NIT | Openings-only proposals showed object copy (banner, summary, bulk buttons) | Neutral banner text, no object summary or object bulk buttons when there are no object rows; the PARTIAL footer wording for a failed opening read is left (listed) |
| 9 | NIT | A stored product id is not seen before products load | `!stored?.productId` joins the suggestion test |
| 10 | NIT | Title and silhouette used the run's size | They use the live opening's size; test |
| 11 | NIT | A dead candidate stays tappable after `nofit`; "seçin" wording of `OPENING_PRODUCT_INVALID` | Listed, not changed |
| 12 | NIT | Decimal comma, `shrink-0`, cold room cache hides the other-designs note | `Intl.NumberFormat`, `shrink-0` done; the cache note is listed |
| 13 | NIT | No `collapseSheetAfterPick` on the phone; heading levels | Listed (as the spec) |
