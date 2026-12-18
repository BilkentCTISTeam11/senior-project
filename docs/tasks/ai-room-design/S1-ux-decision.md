# S1-UX: one decision in one place, visible warning (R35 gaps G1-G5)

**Branch:** `feat/rd-s1-ux` (from `ee5ab7e1d`). **Scope:** `apps/web` UI only; no backend, API, DB or AI-provider change.
Spec: `Renoda-AI/00-plan-tr.md` s3, `02-experience.md` (review anatomy, "One decision footer", resilience). Baseline: `S0-baseline-R35.md`.

## What changed

| Gap | Change | Where |
| --- | --- | --- |
| G2 warning + basis with Apply | The `LAYOUT_QUALITY_FLOOR` warning is shown in full inside the sticky review footer, next to the totals and Apply (aria-live note). The first Apply tap only acknowledges it (button becomes "Uyarıyı gördüm, uygula" + status line); the second tap applies. Totals are labelled by meaning: "Yeni alınacaklar" (new purchases) vs "Oda toplamı" (whole room), plus "Kalan AI kredisi". | `sheets/AiReview.tsx`, `i18n/locales/{tr,en}.json` |
| One decision place | With the review open in the proposal view the top "Öneri hazır / İncele / Vazgeç" strip is no longer rendered (the footer is the only Apply/Vazgeç pair). The strip stays in the chat/home views as the way back into a pending proposal. | `ai-panel/AiPanel.tsx` |
| G4 Cancel keeps the thread | Footer discard, review-exit discard and strip discard all call `afterDiscard()`: the proposal is dropped, the panel returns to the same chat thread (draft and history intact) and the thread ends with a status note "Öneri atıldı. Odada hiçbir şey değişmedi." | `ai-panel.store.ts`, `AiReview.tsx`, `AiPanel.tsx`, `assistant/Assistant.tsx` |
| G5 focus + draft | Back moves focus to the first home action (heading fallback) instead of `<body>`. The unsent composer draft is kept in memory per user and design (`assistant/draftMemory.ts`, never persisted) so Escape/FAB close and reopen keeps it. | `AiPanel.tsx`, `Assistant.tsx`, `draftMemory.ts` |
| G1 card reachable | When a turn ends with a room-design card and the user has not scrolled, the log scrolls to bottom-align the card so action, budget and credit lines are visible. If the user scrolled away, the jump button reads "Yeni öneri kartı · En yeniye git" and an `aria-live` line announces it. | `Assistant.tsx`, `DesignCards.tsx` |
| G3 short viewport / keyboard | Phone sheet listens to `visualViewport`: with a soft-keyboard-sized gap (>120 px) it rides on the keyboard and is capped to the visible height. The AI panel body is height-capped by `100dvh` and the visible height (no dependence on the sheet's own height, so no layout feedback loop). Footer sticky offset follows the panel padding (it was 4 px too low there), footer and hero are tighter under 520 px height, illustration hidden. | `sheets/Sheet.tsx`, `AiPanel.tsx`, `AiReview.tsx`, `assistant/AiPanelHero.tsx` |

## Test changes (assertions not weakened)

- All `test.fail` / `it.fails` pins flipped to regular tests (Playwright and 3 jsdom tests). Playwright file: 57 tests, all pass.
- Two baseline tests were adapted because the intended behavior changed, not loosened: the "card arrival" test now asserts the CTA is 100 % visible instead of the old "En yeniye git visible" (the button is no longer needed when the card is revealed); the ProposalStrip cancel test first goes Back into the chat thread, because the strip no longer exists in the review view. `AiSheet.test` home-indicator class string follows the footer padding (`max(0.75rem, safe-area)`).
- New jsdom tests: warning sits in the footer and first Apply only acknowledges; draft memory is per user/design and not persisted. `Assistant.test` clears draft memory in `beforeEach`.

## Screenshots (mocked Playwright setup, review state with `LAYOUT_QUALITY_FLOOR`)

- Before: `s1-ux/before-390x844-review.png`, `s1-ux/before-1440x900-review.png`
- After: `s1-ux/after-390x844-review.png`, `s1-ux/after-1440x900-review.png`
- Capture: `R35_CAPTURE_PREFIX=before|after pnpm exec playwright test -c playwright.r35.config.ts`

## Remaining gaps / open

- **Real devices not verified.** The keyboard fix is verified only with the `visualViewport` emulation (layout viewport fixed, `visualViewport.height` ~55 %) and `setViewportSize`; iOS Safari / Android Chrome keyboards, accessory bars, safe-area changes and auto-pan are still open.
- **Phone sheet size.** Review still opens near full height; the 02-experience target (about half by default with expand and a "Planı göster" return, plan view + old/new switch visible with the warning) is not done. It touches sheet snap logic and the plan preview and needs its own spec.
- Only `LAYOUT_QUALITY_FLOOR` has the acknowledge-before-apply step; other notes (`ROOM_OVER_CAPACITY`, `TV_RETARGETED`) stay low-priority notes in the list. The server-side precondition on the commit (02-experience "release dependency") is backend work.
- Manual a11y checks not run: screen reader pass for the new aria-live lines, 200 % zoom and 320 px visual check (layout uses wrapping text and 44 px targets; not measured at 320 px).
- No interaction telemetry added; the draft memory is not shared between tabs.
- Pre-existing failure, unrelated: `src/editor/render/renderImports.test.ts` (`dev/visual-eval/CatalogueProxy.tsx` imports the tracer).
