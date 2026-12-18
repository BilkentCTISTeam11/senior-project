# S0 Baseline — Case R35 (P0 Mobile: Long Response, Material Warning, Viewports & Keyboard)

**Date:** 2026-12-18  
**Branch:** `feat/rd-s0-mobile` (base commit `517d5d941`, RD-4)  
**Scope:** Baseline measurement and deterministic regression capture only — **no UI redesign or application code changes**.  
**Related specs:** `Renoda-AI/00-plan-tr.md`, `02-experience.md` (§1, §3 _Review anatomy_ and _Accessibility, resilience and tests_), `03-acceptance.md` (§1–4), `04-cases.csv` row **R35**.

## 1. Setup and methodology

- **Components under test:** Real `EditorPage` → `AiPanel` → `Assistant` → `DesignCards` (`RoomDesignCard`) → `AiReview` rendered in Chromium against the local Vite dev server (`apps/web/playwright.r35.config.ts`, isolated port `5375`, `VITE_DESIGN_ALTERNATIVES_DEV=off`, `locale=tr-TR`, `reducedMotion=reduce`).
- **Browser coverage:** Playwright Chromium (`1243`, mobile touch/emulation for `< 768 px`, desktop context for `≥ 768 px`). WebKit is not installed on this development machine (`playwright.config.ts:29`).
- **Mocked network (`page.route` on `/api/v1/**`):** Zero backend, database, secrets, or AI provider calls.
  - Design/room/products from `apps/web/src/editor/ai/__fixtures__/proposal.full-room.json` (22.68 m² living room, 23 products, GLB/thumbnail URLs nulled).
  - Prompts exercised: `"Odayı tasarla."` (6-paragraph 1,488-char Turkish assistant reply + `room_design` card with `budgetMaxTry: 90000`, `roomDesignCost: 2` credits), `"Neleri değiştirdin?"`, and `"Vazgeç."`.
  - Proposal response: `proposal.full-room.json` with `band: null` (matching `roomDesignForm` omitting `priceBand` on wire) and injected material warning `{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [] }` (`data-testid="ai-quality-floor"`).
- **Visibility calculation:** Exact intersection area (%) of each element's `getBoundingClientRect()` against `visualViewport` / `innerHeight` and every overflow-clipping/scrolling ancestor (and subtracting the sticky footer `ai-footer` when measuring scrollable content).
- **On-screen keyboard simulation:** Visual viewport height shrunk by ~45% (`Math.round(height * 0.55)`).

## 2. Measurements per viewport

### 2.1 Normal viewport height

| Viewport       | Container (`w × h`, %H)        | Modal `<dialog>` | Card arrival: CTA / Budget / Cost | Review scroll (`client / total` px) | Review `Uygula` (`ai-apply`) | Warning (`ai-quality-floor`) while `Uygula` visible & enabled |        Price basis (`ai-total`) | Horiz. overflow |     Cancel keeps thread?     |
| -------------- | ------------------------------ | :--------------: | --------------------------------: | ----------------------------------: | ---------------------------: | ------------------------------------------------------------: | ------------------------------: | --------------: | :--------------------------: |
| **390 × 844**  | Bottom sheet `390 × 725` (86%) |        No        |       **0% / 0% / 0%** (`y=2052`) |                        `426 / 3099` |  **100%** (enabled, `y=780`) |                                             **0%** (`y=3324`) | **100%** (`Önerilen: ₺206.207`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **360 × 780**  | Bottom sheet `360 × 677` (87%) |        No        |       **0% / 0% / 0%** (`y=2148`) |                        `378 / 3115` |  **100%** (enabled, `y=716`) |                                             **0%** (`y=3308`) | **100%** (`Önerilen: ₺206.207`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **768 × 1024** | Modal `420 × 1000` (98%)       |       Yes        |       **0% / 0% / 0%** (`y=1722`) |                        `783 / 3013` |  **100%** (enabled, `y=947`) |                                             **0%** (`y=3048`) | **100%** (`Önerilen: ₺206.207`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **1280 × 720** | Modal `420 × 696` (97%)        |       Yes        |       **0% / 0% / 0%** (`y=1722`) |                        `479 / 3013` |  **100%** (enabled, `y=643`) |                                             **0%** (`y=3048`) | **100%** (`Önerilen: ₺206.207`) |          `0 px` | **No** (→ `AiForm` / `home`) |
| **1440 × 900** | Modal `420 × 876` (97%)        |       Yes        |       **0% / 0% / 0%** (`y=1722`) |                        `659 / 3013` |  **100%** (enabled, `y=823`) |                                             **0%** (`y=3048`) | **100%** (`Önerilen: ₺206.207`) |          `0 px` | **No** (→ `AiForm` / `home`) |

### 2.2 Simulated on-screen keyboard (~45% height shrink)

| Base → Keyboard viewport    | Panel (`w × h`, %H) | Review scroll (`client / total` px) |                Review `Uygula` (`ai-apply`) | Review footer (`ai-footer`) | Warning (`ai-quality-floor`) | Price basis (`ai-total`) | Composer (`#assistant-input`) |
| --------------------------- | ------------------- | ----------------------------------: | ------------------------------------------: | --------------------------: | ---------------------------: | -----------------------: | ----------------------------: |
| **390 × 844 → 390 × 464**   | `390 × 392` (84%)   |                        `138 / 3099` |           **33% clipped** (`y=448`, `h=48`) |             **58% clipped** |            **0%** (`y=3277`) |       **100%** (`y=400`) |            **100%** (`y=318`) |
| **360 × 780 → 360 × 429**   | `360 × 357` (83%)   |                        `111 / 3115` | **0% clipped off-screen** (`y=448`, `h=48`) |             **32% clipped** |            **0%** (`y=3277`) |       **100%** (`y=400`) |            **100%** (`y=271`) |
| **768 × 1024 → 768 × 563**  | `420 × 539` (96%)   |                        `322 / 3013` |                          **100%** (`y=486`) |               95% (`-mx-5`) |            **0%** (`y=3048`) |       **100%** (`y=438`) |            **100%** (`y=383`) |
| **1280 × 720 → 1280 × 396** | `420 × 372` (94%)   |                        `155 / 3013` |                          **100%** (`y=319`) |               95% (`-mx-5`) |            **0%** (`y=3048`) |       **100%** (`y=271`) |            **100%** (`y=216`) |
| **1440 × 900 → 1440 × 495** | `420 × 471` (95%)   |                        `254 / 3013` |                          **100%** (`y=418`) |               95% (`-mx-5`) |            **0%** (`y=3048`) |       **100%** (`y=370`) |            **100%** (`y=315`) |

> Note: `ProposalStrip` (`ai-panel-proposal-strip`) occupies a fixed `133 px` above the review scroll area on every viewport, duplicating `İncele` / `Vazgeç`. On phones under keyboard shrink, `AiPanel`'s `h-[min(76dvh,52rem)]` inside `Sheet` pushes the sticky footer below the visual viewport bottom, clipping `Uygula` to **33%** at `390 × 464` and **0%** at `360 × 429`.

## 3. Passing behaviors vs. reproduced R35 gaps

### Passing current behaviors (normal `test(...)` / `it(...)`)

1. **Review primary action and price basis at full height:** `ai-apply` (`Uygula`) and `ai-total` (`Önerilen: ₺206.207` + `Toplam tasarım: ₺223.707`) are 100% visible on all 5 viewports at full height, with `0 px` horizontal overflow.
2. **Card financial basis (once scrolled into view):** `room-design-card` displays both `Bütçe: en çok ₺90.000` (`room-design-budget`) and `2 kredi` (`room-design-cost`) before submission.
3. **Warning exists in DOM:** `LAYOUT_QUALITY_FLOOR` (`ai-quality-floor`) renders and becomes visible if the user manually scrolls ~3,000 px down.
4. **Multi-turn prompts & panel Back draft preservation:** `"Odayı tasarla."`, `"Neleri değiştirdin?"`, and `"Vazgeç."` all work in the thread; clicking the panel Back button (`Renoda AI başlangıcına dön`) keeps the unsent draft in `#assistant-input` because `Assistant` remains mounted.
5. **Non-phone keyboard shrink:** At `768 × 563`, `1280 × 396`, and `1440 × 495`, `ai-apply` and `ai-total` remain 100% visible (desktop `<dialog>` uses `h-[calc(100dvh-1.5rem)]`).

### Reproduced R35 gaps (pinned with `test.fail(...)` / `it.fails(...)`)

1. **R35-G1 — Card CTA and credit/budget basis off-screen on arrival (all 5 viewports):** `Assistant.tsx:344-352` scrolls the user question to the top and sets `stuck = false`, pushing the `room_design` card CTA (`Odayı tasarla`), budget, and credit lines to **0% visible** (`y=1722–2148 px`) on arrival.
2. **R35-G2 — Material warning hidden while Apply is enabled (all 5 viewports, normal + keyboard):** `AiReview.tsx:674` places `ai-quality-floor` below all item groups (~`3048–3324 px`), leaving it **0% visible** while `ai-apply` (`Uygula`) is 100% visible and enabled — violating R35's must-not rule (_allow Apply while critical decision information is out of view_).
3. **R35-G3 — Phone on-screen keyboard clips primary Apply action (`390 × 464` and `360 × 429`):** `ai-apply` drops to **33% visible** on `390 × 464` and **0% visible** on `360 × 429` (footer `58%` and `32%`).
4. **R35-G4 — Cancel leaves the chat thread (all 5 viewports):**
   - Review footer `Vazgeç` (`ai-discard` → confirm) resets `phase='idle'` while staying in `view='proposal'`, landing on `AiForm` (`ai-submit` visible, thread hidden) and dropping focus to `document.body`.
   - `ProposalStrip` `Vazgeç` calls `panel.show('home')`, hiding the thread messages behind the Home view.
5. **R35-G5 — Focus lost to `document.body` on Back, and draft lost on Escape/reopen:** Clicking Back (`Renoda AI başlangıcına dön`) unmounts the Back button and drops `document.activeElement` to `document.body`; closing the panel (`Escape`) and reopening via `ai-fab` unmounts `AssistantSession` and clears the unsent draft (`""`).

## 4. Test files and commands

- **Playwright layout + E2E baseline:** `apps/web/e2e/ai-review-r35.spec.ts` + `apps/web/playwright.r35.config.ts`
  ```bash
  pnpm --filter @keyif/web exec playwright test -c playwright.r35.config.ts
  ```
- **Vitest jsdom behavioral baseline:** `apps/web/src/editor/ai-panel/AiPanel.r35.test.tsx`
  ```bash
  pnpm --filter @keyif/web exec vitest run src/editor/ai-panel/AiPanel.r35.test.tsx
  ```
