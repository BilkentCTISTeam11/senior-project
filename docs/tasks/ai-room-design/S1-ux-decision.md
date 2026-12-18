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

## Update S1-UX phase A: concept chat panel (web desktop panel + phone sheet)

Scope (owner clarification): only the assistant panel/chat part follows the concept images; the canvas and plan are untouched, and the
"Mevcut / Öneri" canvas toggle was dropped (implemented once, removed cleanly before commit).

- **Phone sheet**: the AI panel opens at about half height (`Sheet` got `fillHeight`, so the panel fills the sheet instead of sizing it, and
  `expandable`, a 44 px chevron that toggles half/full with `aria-expanded`; the drag handle stays). Home and proposal views open half; the chat
  thread, a short viewport (`max-height: 600px`) and the home view with the pending-proposal strip open full (half cannot hold the footer there).
  Text-field focus still raises the sheet; the visualViewport keyboard logic is unchanged (the body no longer has its own `dvh`/kb cap, the sheet height already carries it).
- **Header**: only "Renoda AI" (plain `AiPanelHero`: no icon tile, subtitle or illustration; a `logo` slot is left empty for the brand logo). Back/close/expand are functional buttons.
- **Review anatomy** (`AiReview.tsx`): eyebrow (`YERLEŞİM ÖNERİSİ` / `ODA TASARIMI`), bold headline = `summary.title`, one-line subtitle ("Diğer N nesne yerinde kalır", counted from saved vs merged scene), then
  a card. FULL_ROOM: summary card (new item count from the merged scene, new purchases total, roomType/style chips). Other modes: comparison card only with real data, first a targeted move's asked vs
  achieved distance (`intentOutcome`), else the room total before/after when it changes; otherwise no card. The item list, notes and groups sit under one collapsible "Ürünleri ve notları incele" (open on desktop, closed on phone).
  "Yeniden öner" is a tertiary text button in the eyebrow row.
- **Footer**: amber warning row directly above the buttons, one line (`truncate`, full text in the same `ai-quality-floor` node) with an "Ayrıntı" toggle that shows all of it; totals/credit lines kept; "Vazgeç" (secondary) + large "✓ Uygula" (first tap on a material warning still only acknowledges).
- **Desktop**: user message bubble above the proposal only when the request really carries the user's wording (`request.body.userRequest`); the room-design chat card does not, so the fixture screenshot has none.

Not yet like the concept (open): no dimension callouts / plan overlay (phase B); the comparison card shows "İstenen → Öneri" distance, not a measured "Mevcut" gap (the response carries no before-distance);
panel surface is the plain light sheet instead of the old copper/sage hero; the footer still carries the totals and credit lines (R35 financial basis); the chat thread header (history/new chat) is unchanged;
`e2e/ai-panel.spec.ts` (real backend) was not run; it expects review rows visible, which holds on desktop (detail open) but not on a phone.

Tests: R35 Playwright 57/57; vitest src/editor + src/assistant green except the pre-existing `renderImports.test.ts`; new tests: half default + chevron expand (`Sheet.test`, `AiPanel.test`), FULL_ROOM summary card, comparison card, warning/detail toggles (`AiPanel.r35.test`).
Screenshots: `s1-ux/phaseA-390x844-review.png`, `phaseA-390x844-review-expanded.png`, `phaseA-1440x900-review.png`.
