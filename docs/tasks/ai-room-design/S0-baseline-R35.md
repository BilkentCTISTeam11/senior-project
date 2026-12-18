# S0 Baseline — Case R35 (P0 Mobile: Long Response, Material Warning, Viewports & Keyboard)

**Date:** 2026-12-18  
**Branch:** `feat/rd-s0-mobile` (base commit `517d5d941`, RD-4)  
**Scope:** Baseline measurement and deterministic regression capture only — **no UI redesign or application code changes**.  
**Related specs:** `Renoda-AI/00-plan-tr.md`, `02-experience.md` (§1, §3 _Review anatomy_ and _Accessibility, resilience and tests_), `03-acceptance.md` (§1–4), `04-cases.csv` row **R35**.

## 1. Setup and methodology

- **Components under test:** Real `EditorPage` → `AiPanel` → `Assistant` → `DesignCards` (`RoomDesignCard`) → `AiReview` rendered in Chromium against the local Vite dev server (`apps/web/playwright.r35.config.ts`, isolated port `5376` — verified unique across all `apps/web/playwright*.config.ts`, `VITE_DESIGN_ALTERNATIVES_DEV=off`, `locale=tr-TR`, `reducedMotion=reduce`).
- **Browser coverage:** Playwright Chromium (`1243`, mobile touch/emulation for `< 768 px`, desktop context for `≥ 768 px`). WebKit is not installed on this development machine (`playwright.config.ts:29`).
- **Mocked network (`page.route` on `/api/v1/**`):** Zero backend, database, secrets, or AI provider calls. Unmatched `/api/v1/**` requests are recorded and return HTTP `599`; every passing test and every gap precondition asserts `unmatchedRequests` is empty so mock drift cannot silently satisfy an expected-failure test.
  - Design/room/products from `apps/web/src/editor/ai/__fixtures__/proposal.full-room.json` (22.68 m² living room, 23 products, GLB/thumbnail URLs nulled).
  - Prompts exercised: `"Odayı tasarla."` (6-paragraph 1,488-char Turkish assistant reply + `room_design` card with `budgetMaxTry: 90000`, `roomDesignCost: 2` credits), `"Neleri değiştirdin?"`, and `"Vazgeç."`.
  - Proposal response: `proposal.full-room.json` with `band: null` (matching `roomDesignForm` omitting `priceBand` on wire) and injected material warning `{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [] }` (`data-testid="ai-quality-floor"`).
  - **Financial basis note:** Tests assert that the price basis element (`ai-total`) is present and visible without hard-coding a currency figure. In this fixture the proposed total (`₺206.207`) exceeds the `90.000 TL` brief and `band` is `null`; budget comparison and over-budget enforcement are out of R35 scope (covered by **R17–R19**).
- **Visibility calculation:** Exact intersection area (%) of each matched element's `getBoundingClientRect()` against `visualViewport` (respecting `visualViewport.offsetTop`/`offsetLeft` and `height`/`width`) and every overflow-clipping/scrolling ancestor (and subtracting the sticky footer `ai-footer` when measuring scrollable content).
- **Two viewport/keyboard emulations recorded:**
  1. **Reduced-viewport stress (`setViewportSize`):** Shrinks the full layout viewport height by ~45% (`Math.round(height * 0.55)`), shrinking CSS `dvh` and `window.innerHeight`. Useful as a compact-height stress check, **not** an accurate model of mobile software keyboards.
  2. **`visualViewport` keyboard-overlay emulation:** Keeps the layout viewport fixed (`window.innerHeight` and CSS `dvh` unchanged), overrides `window.visualViewport.height` (`Math.round(height * 0.55)`) and `offsetTop` (`0`) via an init script, and dispatches `visualViewport` `resize`/`scroll` events — with `#assistant-input` focused in chat view. Closer to iOS Safari / Android Chrome keyboard-overlay semantics where the keyboard overlays the fixed layout viewport.
- **Open limitation — real-device keyboard NOT verified:** **Real-device keyboard behaviour (R35 "actual keyboard") is NOT verified by this suite and remains open.** Synthetic Chromium cannot reproduce native iOS Safari / Android Chrome keyboard accessory bars, OS-driven `visualViewport.offsetTop` auto-pan on focused inputs, or physical safe-area inset changes.

## 2. Measurements per viewport

### 2.1 Normal viewport height

| Viewport       | Container (`w × h`, %H)        | Modal `<dialog>` | Card arrival: CTA / Budget / Cost | Jump-to-latest (`En yeniye git`) | Review scroll (`client / total` px) | Review `Uygula` (`ai-apply`) | Warning (`ai-quality-floor`) while `Uygula` visible & enabled | Price basis (`ai-total`) | Horiz. overflow | Cancel keeps thread? |
| -------------- | ------------------------------ | :--------------: | --------------------------------: | -------------------------------: | ----------------------------------: | ---------------------------: | ------------------------------------------------------------: | -----------------------: | --------------: | :------------------: |
| **390 × 844**  | Bottom sheet `390 × 725` (86%) |        No        |       **0% / 0% / 0%** (`y=2052`) |               **100%** (`y=629`) |                        `426 / 3099` |  **100%** (enabled, `y=780`) |                                             **0%** (`y=3324`) |       **100%** (`y=732`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **360 × 780**  | Bottom sheet `360 × 677` (87%) |        No        |       **0% / 0% / 0%** (`y=2148`) |               **100%** (`y=543`) |                        `378 / 3115` |  **100%** (enabled, `y=716`) |                                             **0%** (`y=3308`) |       **100%** (`y=668`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **768 × 1024** | Modal `420 × 1000` (98%)       |       Yes        |       **0% / 0% / 0%** (`y=1722`) |               **100%** (`y=774`) |                        `783 / 3013` |  **100%** (enabled, `y=947`) |                                             **0%** (`y=3048`) |       **100%** (`y=899`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **1280 × 720** | Modal `420 × 696` (97%)        |       Yes        |       **0% / 0% / 0%** (`y=1722`) |               **100%** (`y=470`) |                        `479 / 3013` |  **100%** (enabled, `y=643`) |                                             **0%** (`y=3048`) |       **100%** (`y=595`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **1440 × 900** | Modal `420 × 876` (97%)        |       Yes        |       **0% / 0% / 0%** (`y=1722`) |               **100%** (`y=650`) |                        `659 / 3013` |  **100%** (enabled, `y=823`) |                                             **0%** (`y=3048`) |       **100%** (`y=775`) |          `0 px` | **No** (→ `AiForm` / `home`) |

### 2.2 Reduced-viewport stress (~45% `setViewportSize` height reduction)

| Base → Reduced viewport     | Panel (`w × h`, %H) | Review scroll (`client / total` px) | Review `Uygula` (`ai-apply`)                | Review footer (`ai-footer`) | Warning (`ai-quality-floor`) | Price basis (`ai-total`) | Focused composer (`#assistant-input`) |
| --------------------------- | ------------------- | ----------------------------------: | ------------------------------------------: | --------------------------: | ---------------------------: | -----------------------: | ------------------------------------: |
| **390 × 844 → 390 × 464**   | `390 × 392` (84%)   |                        `138 / 3099` |           **33% clipped** (`y=448`, `h=48`) |             **58% clipped** |            **0%** (`y=3277`) |       **100%** (`y=400`) |                    **100%** (`y=318`) |
| **360 × 780 → 360 × 429**   | `360 × 357` (83%)   |                        `111 / 3115` | **0% clipped off-screen** (`y=448`, `h=48`) |             **32% clipped** |            **0%** (`y=3277`) |       **100%** (`y=400`) |                    **100%** (`y=271`) |
| **768 × 1024 → 768 × 563**  | `420 × 539` (96%)   |                        `322 / 3013` |                          **100%** (`y=486`) |               95% (`-mx-5`) |            **0%** (`y=3048`) |       **100%** (`y=438`) |                    **100%** (`y=383`) |
| **1280 × 720 → 1280 × 396** | `420 × 372` (94%)   |                        `155 / 3013` |                          **100%** (`y=319`) |               95% (`-mx-5`) |            **0%** (`y=3048`) |       **100%** (`y=271`) |                    **100%** (`y=216`) |
| **1440 × 900 → 1440 × 495** | `420 × 471` (95%)   |                        `254 / 3013` |                          **100%** (`y=418`) |               95% (`-mx-5`) |            **0%** (`y=3048`) |       **100%** (`y=370`) |                    **100%** (`y=315`) |

### 2.3 `visualViewport` keyboard-overlay emulation (layout viewport fixed, `visualViewport.height` ~55%, `offsetTop=0`)

| Fixed layout (`innerHeight`) → `visualViewport.height` | Panel (`w × h`, unchanged) | Review `Uygula` (`ai-apply`) | Review footer (`ai-footer`) | Warning (`ai-quality-floor`) | Price basis (`ai-total`) | Focused composer (`#assistant-input`) |
| ------------------------------------------------------ | -------------------------- | ---------------------------: | --------------------------: | ---------------------------: | -----------------------: | ------------------------------------: |
| **390 × 844** → `vv.height=464`                        | `390 × 725` (86%)          |           **0%** (`y=780`)   |          **0%** (`y=719`)   |            **0%** (`y=3324`) |         **0%** (`y=732`) |                      **0%** (`y=699`) |
| **360 × 780** → `vv.height=429`                        | `360 × 677` (87%)          |           **0%** (`y=716`)   |          **0%** (`y=655`)   |            **0%** (`y=3308`) |         **0%** (`y=668`) |                      **0%** (`y=613`) |
| **768 × 1024** → `vv.height=563`                       | `420 × 1000` (98%)         |           **0%** (`y=947`)   |          **0%** (`y=886`)   |            **0%** (`y=3048`) |         **0%** (`y=899`) |                      **0%** (`y=844`) |
| **1280 × 720** → `vv.height=396`                       | `420 × 696` (97%)          |           **0%** (`y=643`)   |          **0%** (`y=582`)   |            **0%** (`y=3048`) |         **0%** (`y=595`) |                      **0%** (`y=540`) |
| **1440 × 900** → `vv.height=495`                       | `420 × 876` (97%)          |           **0%** (`y=823`)   |          **0%** (`y=762`)   |            **0%** (`y=3048`) |         **0%** (`y=775`) |                      **0%** (`y=720`) |

> Notes:
> - `ProposalStrip` (`ai-panel-proposal-strip`) occupies a fixed `133 px` above the review scroll area on every viewport, duplicating `İncele` / `Vazgeç`.
> - Under **reduced-viewport stress**, `AiPanel`'s `h-[min(76dvh,52rem)]` inside `Sheet` pushes the sticky footer below the viewport bottom on phones, clipping `Uygula` to **33%** at `390 × 464` and **0%** at `360 × 429`, while focused `#assistant-input` stays at **100%** (`y=318` / `y=271`).
> - Under **`visualViewport` keyboard-overlay emulation**, neither `AiPanel`, `Sheet`, `AiReview`, nor `Assistant` listens to `visualViewport` `resize`, so the fixed-layout bottom sheet / modal stays anchored to the full layout viewport and **both** the focused `#assistant-input` composer and the entire review sticky footer (`ai-apply`, `ai-total`, `ai-footer`) are **0% visible** beneath the simulated keyboard overlay.

## 3. Passing behaviors vs. reproduced R35 gaps

### Passing current behaviors (normal `test(...)` / `it(...)`)

1. **Card financial basis & jump-to-latest affordance:** On arrival after a long reply, `"En yeniye git"` is 100% visible on all 5 viewports (`y=470–774`); scrolling the `room-design-card` into view exposes both budget (`90.000`) and credit cost (`2 kredi`) before submission.
2. **Review primary action and price basis at full height:** `ai-apply` (`Uygula`) and `ai-total` are present and 100% visible on all 5 viewports at full height, with `0 px` horizontal overflow.
3. **Warning exists in DOM:** `LAYOUT_QUALITY_FLOOR` (`ai-quality-floor`) renders and becomes visible once manually scrolled ~3,000 px down.
4. **Reduced-viewport stress on non-phone + composer:** Under `setViewportSize(height * 0.55)`, `ai-total` and focused `#assistant-input` measure 100% visible across all 5 viewports, and `ai-apply` stays 100% visible at `768 × 563`, `1280 × 396`, and `1440 × 495`.
5. **Multi-turn prompts & panel Back draft preservation:** `"Odayı tasarla."`, `"Neleri değiştirdin?"`, and `"Vazgeç."` work in the thread after manually navigating back to chat; clicking the panel Back button (`Renoda AI başlangıcına dön`) keeps an unsent draft in `#assistant-input` while the panel stays mounted.

### Reproduced R35 gaps (pinned with guarded `test.fail(...)` / `it.fails(...)`)

Each gap is isolated to a single assertion per test, with preconditions verified before expecting failure (so selector breakage, missing elements, or unmatched API calls fail loudly instead of satisfying `test.fail`/`it.fails`):

1. **R35-G1 — Card CTA, budget, and credit cost off-screen on arrival (all 5 viewports, split into 3 tests per viewport):** `Assistant.tsx:344-352` scrolls the user question to the top and sets `stuck = false`, leaving the `room_design` card CTA (`Odayı tasarla`, selected by role/name), budget line (`room-design-budget`), and credit cost (`room-design-cost`) at **0% visible** (`y=1616–2148 px`) on arrival, even though `"En yeniye git"` is visible.
2. **R35-G2 — Material warning hidden while Apply is enabled (all 5 viewports):** `AiReview.tsx:674` places `ai-quality-floor` below all item groups (`y=3048–3324 px`), leaving it **0% visible** while `ai-apply` (`Uygula`) is 100% visible and enabled — violating R35's must-not rule (_allow Apply while critical decision information is out of view_).
3. **R35-G3 — Viewport/keyboard occlusion on phones (`390 × 844`, `360 × 780`):**
   - **Reduced-viewport stress (`390 × 464`, `360 × 429`):** `ai-apply` drops to **33% visible** at `390 × 464` and **0% visible** at `360 × 429` (footer `58%` and `32%`).
   - **`visualViewport` keyboard-overlay emulation (`vv.height=464`, `vv.height=429`, layout viewport fixed):** both `ai-apply` (**0%**) and focused `#assistant-input` (**0%**) are covered beneath the simulated keyboard overlay (as are `ai-total` and `ai-footer`, 0%).
4. **R35-G4 — Cancel leaves the chat thread:**
   - Review footer `Vazgeç` (`ai-discard` → danger confirm, all 5 viewports) resets `phase='idle'` while staying in `view='proposal'`, landing on `AiForm` (thread hidden).
   - `ProposalStrip` `Vazgeç` (`390 × 844`, `1280 × 720`, plus jsdom) calls `panel.show('home')`, hiding the thread messages behind the Home view.
5. **R35-G5 — Back focus drop and Escape/reopen draft loss (split into separate tests at `390 × 844` and `1280 × 720`, plus jsdom Back focus):**
   - Clicking Back (`Renoda AI başlangıcına dön`) unmounts the Back button and drops `document.activeElement` to `document.body`.
   - Closing the panel via `Escape` and reopening via `ai-fab` unmounts `AssistantSession` and clears the unsent draft (`""`).

## 4. Test files, expected-failure semantics, and CI status

- **Intended red-on-fix behavior:** Tests marked with `test.fail(...)` (Playwright) and `it.fails(...)` (Vitest) are expected-failure regression pins — **they will intentionally go red once UX-1/UX-2/UX-3 fixes resolve the corresponding gaps**, signaling that the fix should flip those tests into normal passing assertions.
- **CI wiring:** The Playwright R35 suite (`apps/web/playwright.r35.config.ts`) is **not wired into default CI** (`.github/workflows/ci.yml` and `apps/web/package.json` `test:e2e` do not invoke it; run it explicitly with `-c playwright.r35.config.ts`). The fast jsdom suite (`AiPanel.r35.test.tsx`) is a standard `*.test.tsx` Vitest file and runs with `@keyif/web` Vitest as well as standalone.
- **Playwright layout + E2E baseline:** `apps/web/e2e/ai-review-r35.spec.ts` + `apps/web/playwright.r35.config.ts` (port `5376`)
  ```bash
  pnpm --filter @keyif/web exec playwright test -c playwright.r35.config.ts
  ```
- **Vitest jsdom behavioral baseline:** `apps/web/src/editor/ai-panel/AiPanel.r35.test.tsx`
  ```bash
  pnpm --filter @keyif/web exec vitest run src/editor/ai-panel/AiPanel.r35.test.tsx
  ```
