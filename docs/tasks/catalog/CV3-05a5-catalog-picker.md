# CV3-05a5 — Catalog-style pickers for the kitchen tool

Status: **spec rev 2, 2026-11-07** (rev 1 + architect review [CV3-05a5-architect-review.md](CV3-05a5-architect-review.md) + owner
decisions). Parent: [CV3-05a](CV3-05a-kitchen-editor-ux.md) (05a1a–05a3 done). Runs **before 05a4**.
Plan: [CV3-00](CV3-00-custom-furniture-plan.md) (D3 indicative range, §5.2 pricing, amended by this spec; CV3-05b/07).
Option list and rates: [CV3-05a5-market-options.md](CV3-05a5-market-options.md). Docs only; no code has changed.

**Owner decision (2026-11-07, from the iPhone test of 05a3).** The module insert palette ("+" → a long list of targets) and the
per-module settings are too long and complex. "Custom" must mean *more options, with price changes*.
- **New part 05a5 "catalog-style picker"**, before 05a4.
- **Module insert:** "+" opens a catalogue-like page that reuses main's catalogue **card layout and tokens** (not its product
  hooks). Category tabs (Alt, Üst, Boy, Köşe, Dolgu ve panel); modules are cards with size and an indicative price. Tapping a
  card then picks the place, in 3D or from the target list (the existing mechanism).
- **Per-part option pickers** for fronts (kapak), handles (kulp), worktop (tezgâh) and carcass colour (gövde) use the same
  layout: swatch plus a price difference ("+₺1.200"). Option counts grow as the Renoda line grows.
- **Prices for now** are Renoda reference rates labelled "tahmini". Real vendor prices come with CV3-07 rate cards.

> Rev 2 note (05a5b review, 2026-11-07): Esc order amended to put the option picker first (see §3.5).

## Rev 2 changes

| Finding | Applied | Where |
|---|---|---|
| M1 delta on the real `setLook` result | Yes. Pure reducer `applyLook` extracted from `setLook`/`setRunParts`, first commit of 05a5b; delta = price(after) − price(before) on its output. Mixed baseline = "Karışık", relative to the most common value. Golden with slotted housing + refused module | §3.2, §5.1, §8, §9 |
| M2 per distinct tier + cache | Yes. ≤ 10 evaluations per kind, cache `(scope, kind, tier)`, invalidated on settle | §3.2, §7 |
| M3 CV3-07 "no rework" | Yes. One Zod `RateCardV1` for Renoda and vendor cards; CV3-00 §5.2 amended (here and in CV3-00 with a dated note); `perDrawer/perShelf/slotFee` kept; deltas and totals always from the same card | §5.1, §5.2, §5.6 |
| M4 integer/rounding | Yes. mm and kuruş integers, per-line `Math.round`, spread in basis points, display rounding outside sums, undefined tier = 0, absent tier = highest defined (never 0), new tier numbers need a card change | §5.1 |
| M5 call sites + opt-in | Yes. Path corrected to `apps/api/src/rooms/designs.service.ts`; estimate only via `options.estimate = card`; save response carries no estimate; tests for share, inquiry and a strict save DTO | §5.3, §6, §8 |
| m1 public anchor | Yes. ≥ 3 vendor cards before a median, bound server-side, `cardVersion` on every estimate, no "güncel" claim | §5.6, §11 |
| m2 tier coarse / "one row" | Yes. §4.1 reworded; new price steps need new tier numbers = card change + deploy | §4.1 |
| m3 reuse of CatalogSheet | Yes. Look only; no coupling to product hooks; shared `CatalogCard` only if importable without them | header, §3.1 |
| m4 glyphs | Yes. Keys per `moduleType`, plain-box fallback, no fixed SVG ids, structural tests, texture CSS dropped unless already bundled | §4.3, §8 |
| m5 a11y | Yes. `ResizeObserver` column count; `aria-labelledby` instead of a built string; duplicate announcements suppressed; focus-trap and Esc-order tests; disabled stays focusable | §3.5, §8 |
| m6 drag freeze | Yes. Estimate derived from the frozen scene; chip uses `useFrozenDuringRunDrag`; render-count test | §7, §8 |
| m7 security | Yes. Strict save DTO rejects `estimate`; CV3-08 recomputes from the saved design (acceptance line); legal approval is a flag-on gate | §6, §5.6 |
| m8 small | Yes. Reuse `IndicativeBadge`; lazy child focus-return check; "+" while an insert is pending replaces it; Q7 and card maintainer added | §3.1, §3.3, §3.5, §12 |
| Parity test | Reworded: same fixture through the exported function, plus byte-identical `total`/`vendors` | §8 |
| Playwright delta test | Uses a kitchen with a slotted appliance and a refused module | §8 |
| Not applied | None | |

## Owner decisions 2026-11-07 (recorded)
- **Q2 delta display.** Option cards show a delta relative to the current selection ("+₺1.200", "Dahil", "−₺300"); the scope
  total is in the picker header.
- **Q3 module cards.** One mid price ("~₺3.400 tahmini"); ranges only on totals (D3).
- **Q4 reference rates.** Claude proposes the reference rate table, the owner approves it. **Nothing is shown in the app until
  approved**; the numbers in this spec and in code are placeholders until then.
- **Q1 option counts.** The owner asked that they be decided from online market research:
  [CV3-05a5-market-options.md](CV3-05a5-market-options.md). The concrete option list and rates are **per that document, owner
  approval pending**.
- **Q5 (orchestrator).** The Renoda reference card ships to the client; vendor cards stay server-only.
- **Q6 (orchestrator).** No estimate on public shares in 05a5; revisit in 08a.

## 1. Goals and non-goals
Goals
- G1 Insert a module by browsing cards, not a text list.
- G2 Choose front, handle, worktop and carcass from visual pickers with a price difference, for the whole kitchen, one run
  or one module.
- G3 Show an indicative ("tahmini") kitchen price that moves when the user changes a module, size or option.
- G4 Scale: the picker grows by adding option rows to the line (reusing existing tiers); no UI change.

Non-goals: vendor prices and rate cards (CV3-07), quotes (CV3-08), orders or payment, a binding price, new 3D assets or
rendered product photos beyond §4.3, new module types, interior layout (D11), changing run planning or the engine.

## 2. As-is (verified at `998698eb`)
| Area | Fact | Source |
|---|---|---|
| Insert palette | A grid of text buttons in 5 groups (Alt/Üst/Boy/Köşe/Dolgu&panel); "no vendor and no price, a test pins it". | `KitchenPalette.tsx:1-5`, `:16-22`, `:124-146` |
| Insert action | A selected member of an accepting run: insert after it now. Else `setKitchenInsert` → "Hedef seçin": hint box, target button list (`useInsertTargets`) and 3D "+" chips. | `KitchenPalette.tsx:65-86`, `:89-123`; `kitchenTargetUi.ts:19-35`, `:49-57` |
| "+" entry | Member toolbar "+" shows the palette (`showKitchenPalette`). | `KitchenMemberToolbar.tsx:72-81` |
| Module sheet | One modal stacked `Sheet` with disclosures Boyut / Konum / Seçenekler / Tür; looks are `ChipRadios` of text labels with "Diziyle aynı". | `KitchenModuleSheet.tsx:168`, `:245-283` |
| "Diziyle aynı" | Not a stored run default: the most common value among the run's members, copied to this module. | `KitchenModuleSheet.tsx:142-151`, `:277` |
| Setup look | Four text chip groups (front, handle, carcass, worktop) in `KitchenSheet`. | `KitchenSheet.tsx:46`, `:434-451` |
| Scopes | `RunScope = 'kitchen' \| { runId }`; `setLook(scope, patch)`, `setRunParts`. `setLook` skips slotted appliance items, modules whose `payload.finishKinds` lack the kind, and modules where `reconfigured` refuses. | `kitchen.ts:64`; `kitchen.store.ts:132-133`, `:931-953` |
| Where looks live | Per module `PlacedItemConfig.frontFinish/handle/carcass`; `worktop` option id is per **run** (`KitchenRun.worktop.finish`), needs `custom-furniture-v2`. | `scene-schema/src/index.ts:292-306`, `:555-559`; `capabilities.ts:48-54` |
| Option data | `ConfigLine.options` JSON: per kind `{id, labelTr, labelEn, colourHex?, materialKey?, tier 0-9?, hidden?}`, max 64 per kind, 32 kB, "add or hide only". `tier` is optional. | `schema.prisma:815-837`; `scene-schema/src/configTemplates.ts:210-235`, `:245-258` |
| Renoda line | 6 fronts, 4 handles, 3 carcass, 5 worktops (tiers: fronts 0-1, handles 0-1, carcass 0-1, worktop 0-2); 18 templates; slug `renoda-standart`. No thumbnails. | `catalog-manifest/data/renoda-standard-line.v1.json` |
| `tier` use | Declared; **no engine code reads it**. | `configTemplates.ts:217` |
| Editor reads | `GET /config-lines/:slug`, `GET /config-lines/:id/options`; authenticated, global ThrottlerGuard. | `config-lines.controller.ts:76-91`; `app.module.ts:64-81`; `editor.api.ts:217-229` |
| Price today | **A configured module has no price**: `summarizeCost` lists it as `configuredLines` and skips totals. `runLines` are quantities only. The running total shows `cost.total`. | `scene-engine/src/cost.ts:129-150`, `:40-46`; `runs/runCost.ts:1-5`, `:14-37`; `EditorShell.tsx:216-224` |
| Cost sheet | Lists `configuredLines` and `runLines`, "Ölçüye özel (fiyat teklifle)"; uses `IndicativeBadge`. | `sheets/CostSheet.tsx:6`, `:38-48`, `:117-121` |
| API cost call sites | `evaluate` already calls `summarizeCost(... templates)` and returns `cost` on every save and read. Public share calls it without templates. | `apps/api/src/rooms/designs.service.ts:226-230`, `:326-402`; `sharing.views.spec.ts:50`; `CostSheet.tsx:17` |
| Main's catalogue | `CatalogSheet`: tabs, 2-col (md 3-col) grid of `renderCard` (4:3 image, name, `formatPrice`, size), skeleton, empty text, scroll memory. Bound to product hooks and a non-stacked `Sheet`. | `sheets/CatalogSheet.tsx:29-149`, `:270-330`, `:485-510`; `catalog.api.ts:307-310` |
| Sheets | `Sheet` has `stacked` (modal, `stackedSnap` default `half`), three snaps, close X. | `sheets/Sheet.tsx:39`, `:68-75`, `:431-432`; `sheetSnap.ts:5-9`, `:37-43` |
| Live region | `KitchenAnnouncer` (`role="status"`). | `KitchenAnnouncer.tsx:47` |

## 3. UX
### 3.1 Insert flow
1. "+" (toolbar, or the Modüller tab's "Modül ekle") opens the **module picker**: a new stacked `Sheet` (title "Modül ekle",
   close X, snaps small/half/full, `half` on phones, full-width panel on desktop). It reuses the catalogue's card layout and
   tokens; a shared `CatalogCard` is extracted only if it can be imported without the product hooks. Verify the stacked
   `Sheet` snap behaviour after the 05a3 main merge.
2. A sticky **tab row**: Alt · Üst · Boy · Köşe · Dolgu ve panel (`KitchenPalette.tsx:16-22`), only when non-empty;
   `role="tablist"`. The selected tab and per-tab scroll are kept while the kitchen sheet is open.
3. **Grid** (2 columns, 3 from `md`) of **module cards**: glyph (§4.3), name, `60×60×86 cm`, one mid price `~₺3.400` with the
   `IndicativeBadge` ("tahmini"). Modules the run kind does not accept (`runKindAccepts`) are hidden, not disabled. **Rev note (05a5c, 2026-11-07, owner decision):** they stay visible and `aria-disabled` with a reason ("Bu mutfakta bu modül için uygun dizi yok"), for discoverability.
4. Card tap:
   - a member is selected and the run accepts it → insert after it (as today), close the picker, announce "Alt dolap eklendi";
   - else close the picker, `setKitchenInsert` → the existing "Hedef seçin" hint with the target list and 3D chips (logic
     unchanged); the hint shows "Alt dolap · yer seçin". Tapping "+" again while an insert is pending **replaces** the pending
     module (never stacks).
5. The old text palette is removed; its target list moves into a small `KitchenTargetList` component (same code).

### 3.2 Option pickers
- Entry points, each a row with the current choice (swatch + name + delta), opening **one** picker sheet:
  - Mutfak sheet **Dizi** tab (05a4 location) and the setup step: Kapak, Kulp, Gövde, Tezgâh;
  - Module sheet "Seçenekler": Kapak, Kulp, Gövde (Tezgâh is per run: a link row "Tezgâh (bu dizi)" opens run scope).
- **Scope control** at the top, a radio group: "Tüm mutfak" · "Bu dizi" · "Bu modül" (last only from a module). Default: the
  entry point's scope. Worktop offers only the first two. Mapping: kitchen/run → `setLook(scope, …)` and the worktop run part;
  module → `setModuleConfig`.
- **"Diziyle aynı"** stays as the first card in module scope ("Diziyle aynı: Beyaz mat"); not a stored inheritance.
- **Baseline and mixed scope.** The baseline is the scope's most common value (the `runMode` rule, `KitchenModuleSheet.tsx:142-151`).
  If members differ, the row and picker show "Karışık" and deltas are relative to that most common value. Ties break by option
  order in the line.
- **Delta computation (M1, M2).** A pure reducer `applyLook(scene, scope, patch)` is extracted from `setLook`/`setRunParts`
  (it keeps the skip rules for slotted items, missing `finishKinds` and refused `reconfigured`); the store action calls it, and
  the picker calls it to preview. Delta = `price(applyLook(scene, scope, {kind: option})) − price(scene)` with the same card.
  Because price depends only on `tier` per kind, evaluate **once per distinct tier** of the visible options (≤ 10 per kind) and
  cache by `(scope, kind, tier)`; options sharing a tier share the number. The cache is dropped on scene settle.
  So a delta equals the change of the displayed total after applying it.
- **Option card**: swatch/glyph (§4.3), label, delta: `Dahil` for equal price, `+₺1.200`, `−₺300`; the selected card shows a check
  and "Seçili". Hidden options are not shown. Options a module cannot take (the existing `resolveConfig` refusal, as
  `optionReasons`, `KitchenModuleSheet.tsx:122-136`) are `aria-disabled` with the reason.
- Tapping a card applies it at once (one undo step) and keeps the picker open; the header shows the scope total
  ("Mutfak toplamı ~₺62.000–72.000 tahmini", Q2/Q3). "Bitti" and X close it.
- No search (non-goal); the grid scrolls. A kind with a single option shows "Tek seçenek".

### 3.3 Phone width, sheets, close X
- Both pickers are stacked `Sheet`s: modal over the non-modal kitchen sheet, `half` by default so the 3D view stays visible.
- Close X is the sheet's own (44 px, `aria-label` "Kapat"); Esc closes the picker before the kitchen sheet (CV3-05a §6.4);
  focus returns to the opener, including when the picker is a `React.lazy` child (checked in 05a5b/c).
- Cards ≥ 44 px, whole card is the button, `touch-action: pan-y`, `select-none`, `-webkit-touch-callout: none` (CV3-05a §6.1).
- Safe-area bottom padding for the "Bitti" row.

### 3.4 States
- Loading: the line catalogue is loaded by `loadKitchenCatalog`; if `loading`, 4 skeleton cards and "Yükleniyor…" (`common.loading`).
- Empty: a tab with no module is hidden; if all are empty (`unavailable`) "Bu hatta modül yok" with Kapat.
- Error: `unavailable` → existing `editor.kitchen.unavailable` text.
- Refusal on insert/apply: the existing notice + announcer text.

### 3.5 Accessibility
- Card = `<button>`; its name comes from `aria-labelledby`/`aria-describedby` on the visible name, size and price nodes (single
  translation source, nothing read twice); the glyph is `alt=""`/`aria-hidden`.
- Option picker is a `role="radiogroup"` of `role="radio"` cards (`aria-checked`); module cards are buttons in a `ul`; tabs have
  `aria-selected` and `aria-controls`.
- Keyboard: grid arrows (←/→ ±1, ↑/↓ ±columns, Home/End), one Tab stop (roving tabindex as `KitchenControls.tsx:19-66`).
  **Column count comes from container width via `ResizeObserver`**, not the CSS breakpoint.
- Live region: price/result changes via `KitchenAnnouncer`, debounced 400 ms; an identical text is not announced twice.
- Colour is never the only cue (check icon + text). Disabled cards stay focusable (`aria-disabled` + `aria-describedby`, as
  `KitchenControls.tsx:62`).
- Focus-trap tests of `Sheet.tsx:92-112` are extended to the sticky tab row and to the Esc order. **Implemented Esc order (05a5b):** drag, option picker, "Hedef seçin", module sheet, kitchen sheet, selection. The picker is the top-most stacked modal, so it closes first (CV3-05a §6.4 listed "Hedef seçin" before it).

### 3.6 Turkish strings (`editor.kitchen.picker.*`, tr + en, key-coverage test)
`title.module` "Modül ekle" · `title.option.{frontFinish,handle,carcass,worktop}` "Kapak", "Kulp", "Gövde", "Tezgâh" ·
`scope.{kitchen,run,module}` "Tüm mutfak", "Bu dizi", "Bu modül" · `sameAsRun` "Diziyle aynı: {{name}}" · `mixed` "Karışık" ·
`delta.included` "Dahil" · `delta.plus` "+{{price}}" · `delta.minus` "−{{price}}" · `selected` "Seçili" ·
`totalEstimate` "Mutfak toplamı yaklaşık {{low}}–{{high}} (tahmini)" · `disclaimer` "Fiyatlar Renoda referans oranlarıyla
hesaplanan tahminlerdir, bağlayıcı değildir. Kesin fiyat için üreticilerden teklif alın." · `single` "Tek seçenek" ·
`done` "Bitti" · `emptyLine` "Bu hatta modül yok" · `added` "{{name}} eklendi" · `pickPlace` "{{name}} · yer seçin".
"tahmini" itself is the existing `IndicativeBadge`. Prices use `formatPrice` (tr-TR, no decimals).

## 4. Data
### 4.1 Where options come from
The line's `options` JSON (`id`, labels, `colourHex`, `materialKey`, `tier`, `hidden`; `configTemplates.ts:210-221`). Adding an
option = one add-only row (`configLineOptionsChangeIssues`, `:250-258`) plus its material, **only when it reuses an existing
tier**. A new price step needs a **new tier number, which is a card change plus a deploy**, not just a row (today's tiers are
coarse: fronts 0-1, handles 0-1, carcass 0-1, worktop 0-2). **Pricing does not live in the option JSON** (§5.4).

### 4.2 Migration and capability
- **No migration**, **no new scene field, no new capability.** The picker writes the existing `config.frontFinish/handle/carcass`
  and `KitchenRun.worktop.finish`; `custom-furniture-v1/v2` already cover them (`capabilities.ts:48-54`); old clients are safe.
- A later optional `thumbUrl` would be a new key that `sameEntry` (`configTemplates.ts:238-243`) treats as a change; avoided.

### 4.3 Thumbnails (cheap path, no paid service)
- **Option cards:** a swatch painted with `colourHex` plus a CSS sheen and a small inline SVG glyph per kind (front panel; handle
  bar/knob/gola chosen by id prefix; worktop slab edge; carcass box). Zero requests. A `materialKey` texture is used as CSS
  background only if it already ships in the bundle (verify in 05a5b; otherwise colour only).
- **Module cards:** a generated **front-elevation SVG** from the template (`apps/web/src/editor/kitchenCardGlyph.ts`): width/height
  ratio, door/drawer/shelf counts, sink/hob marks, filled with the selected front colour. The `doors/drawers/shelves` keys are
  listed per `moduleType`; a template without them falls back to a plain box. No fixed SVG ids (use `useId` or none) to avoid
  gradient collisions across ~30 inline SVGs.
- **Upgrade path (not in 05a5):** Blender renders to `Product.thumbnailUrl` (`apps/worker/src/convert.ts`), glyph as fallback.

## 5. Pricing (reference rates, "tahmini")
### 5.1 Model
**One shared Zod type** (in `packages/scene-schema` or `scene-engine`, used by web and API):
`RateCardV1 = { version: string, source: 'renoda' | 'vendor-median' | 'vendor', spreadBp: int, modules: Record<moduleType,
{ baseKurus, perMetreWidthKurus, perDrawerKurus, perShelfKurus, slotFeeKurus }>, tiers: { frontFinish: Record<tier, {
perM2Kurus }>, handle: Record<tier, { perPieceKurus, perMetreKurus? }>, carcass: Record<tier, { perMetreKurus }>, worktop:
Record<tier, { perMetreKurus }> }, plinthPerMKurus, cornicePerMKurus }`.
`RENODA_REFERENCE_CARD_V1` (line `renoda-standart`) and every vendor card are instances of it, validated on load.

Pure functions in `packages/scene-engine/src/runs/referencePrice.ts`:
`referencePrice(scene, templates, runLines, card) → { lines[], low, mid, high, cardVersion }` (kuruş integers) and
`priceDelta(before, after, templates, runLines, card)`. **Deltas and totals always come from the same card.**

Per configured module: `base + perMetreWidth·w + perDrawer·n + perShelf·n + slotFee (slotted housings)`, plus front
`tiers.frontFinish[t].perM2 · frontArea` (door/drawer types; 0 for open shelf; panels their own area), handle
`tiers.handle[t]` per piece (`doors + drawers`) or per metre for gola, carcass `tiers.carcass[t].perMetre · w`; fillers and end
panels: width only, no handle. Per run (`runCost.ts:18-36`): worktop/m, plinth/m, cornice/m. Joints and cutouts are not priced
("dahil değil" in the sheet).

**Integer and rounding contract (M4).**
- Lengths convert once: `mm = Math.round(metres · 1000)`; area in mm² (`wMm · hMm`).
- Each line is computed as `Math.round(rateKurus · quantity)` with the unit conversion inside (per m² = `rate · mm² / 1e6`,
  per metre = `rate · mm / 1000`), producing an **integer-kuruş line**; totals are sums of those integers, never of floats.
- `spreadBp` in basis points: `low = mid − Math.round(mid · spreadBp / 10000)`, `high` likewise (default 1500 bp).
- Display rounding (₺100 for totals, ₺50 for deltas) happens **only in the UI layer**, never inside a sum, so a displayed delta
  stays consistent with the underlying integer change.
- **Tier undefined** (optional field, `configTemplates.ts:217`) = tier 0. **Tier absent from the table** = the highest defined
  tier of that kind (never 0). Both pinned by tests.
- **New tier numbers need a card change** (and a deploy); an admin option row alone cannot introduce a price step.

The numbers are placeholders until the owner approves the table proposed in [CV3-05a5-market-options.md](CV3-05a5-market-options.md)
(Q4); nothing is shown in the app before that.

### 5.2 Shared by API and web, and the amendment to CV3-00 §5.2
The function is pure TypeScript in `scene-engine`, like `summarizeCost`. The web computes it locally for instant card prices and
deltas (O(modules), on settle). The API uses the same function when it must (quote request in 08a, CV3-07 estimate endpoint).

> **Amendment to CV3-00 §5.2 (CV3-05a5, 2026-11-07).** CV3-00 §5.2 said the rate card is evaluated server-only and never reaches
> clients. Now: (1) the card is one Zod `RateCardV1`; the single `finishTier·k` is replaced by per-kind tier tables; `perDrawer`,
> `perShelf`, `slotFee` are kept; gola handles are priced per metre. (2) Integer mm / kuruş / basis-point contract (§5.1).
> (3) The **Renoda reference card ships to the client** (public Renoda data, owner Q5); **vendor cards stay server-only**, the
> 0.5-2x bound stays server-side, and a median band needs ≥ 3 vendor cards. CV3-00 §5.2 carries a dated "Amended by CV3-05a5" note.
> CV3-05b shrinks to the admin edit of the reference card and the server endpoint.

### 5.3 Display and the opt-in estimate
- `summarizeCost(scene, templates, options?)` gains `options.estimate?: RateCardV1`. The estimate (`estimate?: { low, mid, high,
  cardVersion, lines }`) is attached **only when a card is passed explicitly**, never inferred from `templates`. The web
  (`costOf.ts:37`) passes the reference card. **`total`, `vendors` and inquiry snapshots do not change** (an estimate never
  enters a vendor subtotal or an inquiry; same reason as `cost.ts:130-131`).
- **The API does not pass a card** in `apps/api/src/rooms/designs.service.ts` (`evaluate`, `:226-230`, `:326-402`): the save and
  read responses carry no `estimate` (the client recomputes it anyway; saves stay lean). Public share (`sharing.views`) shows none (Q6).
- Running total (`EditorShell.tsx:216-224`): unchanged `₺18.600` plus, when a kitchen exists, a second chip "+ Mutfak ~₺62.000–72.000
  tahmini". No single combined number (it would mix a vendor price with an estimate).
- `CostSheet`: a "Mutfak (tahmini)" group replaces the "fiyat teklifle" rows: per module a mid price, per run worktop/plinth/
  cornice, the range at the bottom, the disclaimer.
- Module and option cards show the **mid** price and delta; only totals show a range (Q3).

### 5.4 Why rates are not in the option JSON
Option rows are add-or-hide only; every field except labels/`hidden` is frozen (`configTemplates.ts:237-258`) because stored designs
depend on them. A price in the row would freeze prices. A tier-keyed card keeps options immutable and prices editable.

### 5.5 Server recompute rule
Prices are never trusted from the client. The client sends scenes only; the save DTO is strict and **rejects an `estimate` key**. Any
estimate stored or sent later (quote request in 08a) is recomputed on the server from the saved design with the card `version`,
and the stored value carries `cardVersion`. A mismatch with the client's displayed number is harmless (display only); no save is
refused for price. No new write endpoint. CV3-08 acceptance line: the quote request never reads a client number.

### 5.6 Hand-over to CV3-07
- The function takes the card as an argument; vendor cards are the same `RateCardV1` (`source: 'vendor'`), medians are built on
  the server (`source: 'vendor-median'`), only when **≥ 3 approved vendor cards** cover the region, bounded 0.5-2x the reference
  **server-side only** (the bound is not in the bundle). CV3-07 adds `GET /designs/:id/estimate` → `{low, mid, high, source,
  cardVersion}`.
- **Deltas and totals always come from the same card.** When a server band exists and the client has only the Renoda card, the
  picker shows the server total in the header but **hides numeric deltas** and shows "Dahil / fiyat farkı var" per option; it never
  mixes a vendor total with Renoda deltas. A client-available vendor-aware card is out of scope (vendor cards stay server-only).
- Every estimate carries `cardVersion`; the UI shows "tahmini" only, never a "güncel" claim (the bundle can be stale).
- **Legal wording (D8):** every price surface carries the `IndicativeBadge` and the disclaimer; avoid "fiyat", "sipariş", "satın al";
  no currency without the caption. **Legal approval of the sentence is a gate for turning the flag on in production**, not only
  a 05a5d item.

## 6. API changes and security
- **No new endpoints.** Config-line reads stay authenticated and under the global `ThrottlerGuard`
  (`config-lines.controller.ts:76-91`, `app.module.ts:64-81`); the reference card ships in the bundle.
- **Call sites (corrected):** `apps/api/src/rooms/designs.service.ts:226-230, 326-402` already call `summarizeCost(... templates)`;
  after the opt-in change they stay estimate-free. Public share keeps `summarizeCost(scene, new Map())` and is now enforced by test,
  not by accident.
- No price from the client is stored: the strict save DTO rejects `estimate`; option ids stay validated by `resolveConfig`; i18n
  strings contain no HTML.

## 7. Performance
- Cards are inline SVG (no network); any later `thumbnailUrl` uses `loading="lazy"` and `decoding="async"`.
- ≤ ~30 module cards and ≤ 64 options per kind; no virtualisation; memoise cards by `(id, look, width)`.
- `referencePrice` runs on scene settle, from the **frozen scene** (the selectors of `useCostSummary`, `CostSheet.tsx:18-22`); the
  running-total chip uses `useFrozenDuringRunDrag` (as `EditorShell` already does) and is not recomputed during a run drag or a
  stepper chain (`KitchenModuleSheet.tsx:97-99`, `kitchenTargetUi.ts:11-22`). The 3D drag budget (CV3-05a §8) is untouched.
- Deltas: ≤ 10 evaluations per kind (one per distinct tier) with a `(scope, kind, tier)` cache, dropped on settle; budget < 5 ms for
  40 modules on an iPhone-class CPU (measured in 05a5b).
- Pickers are `React.lazy` chunks.

## 8. Tests
- **Unit (scene-engine):** `referencePrice` goldens per module type and tier; integer contract (mm conversion, per-line rounding,
  basis points, no float drift); `priceDelta == price(after) − price(before)`; **tier undefined prices as tier 0 and a tier absent
  from the card never prices at 0**; range ordering; `RateCardV1` Zod accepts the Renoda card and rejects malformed ones;
  `summarizeCost` leaves `total`/`vendors` byte-identical with and without `estimate`; no card → no `estimate`.
- **M1 golden:** a kitchen with a slotted housing and a refused module: `applyLook` skips both, and the delta equals the real
  total change after `setLook`; mixed-scope baseline = most common value.
- **API/security:** the save DTO rejects an `estimate` key; save responses carry no `estimate`; **share and inquiry payloads never
  carry `estimate`**; parity reduces to the same fixture through the exported function.
- **UI (vitest):** card accessible name and no duplicate reading; tab filtering and hiding by `runKindAccepts`; insert direct vs
  "Hedef seçin", "+" while pending replaces; scope radio mapping; "Diziyle aynı"; "Karışık"; disabled card focusable with reason;
  grid keyboard with `ResizeObserver` columns (mocked widths); announcer debounce and duplicate suppression; Esc order and
  focus trap with the tab row; lazy-child focus return; glyph structural facts (door count, aspect ratio, per-type keys, fallback);
  tr/en key coverage; the old "no price in the palette" pin is replaced by "price shows as tahmini".
- **Render-count test:** no estimate recompute (selector or chip render) while a run drag is active.
- **Playwright (mobile + desktop):** "+" → picker → card → place; change Kapak for the whole kitchen on a kitchen **with a slotted
  appliance and a refused module** and see the total move by exactly the shown delta; module-scope override; close X and Esc;
  axe on both pickers; screenshot at 390 px.
- **Owner phone card (iPhone):** (1) "+" opens at half height, 3D visible; (2) tabs/cards readable, one-thumb scroll; (3) a card
  puts the module in place; (4) Kapak / Kulp / Gövde / Tezgâh deltas look right and the total moves; (5) "Bu modül" changes only
  that module; (6) close X works everywhere; (7) drag fps same as 05a3.

## 9. Parts (reviewable, local commit after each)
| Part | Content | Acceptance | Reviewers |
|---|---|---|---|
| **05a5a** price model | Shared Zod `RateCardV1`, `RENODA_REFERENCE_CARD_V1` (placeholder numbers), `referencePrice`, `priceDelta`, integer/rounding contract, opt-in `summarizeCost` estimate, goldens | Unit tests green; `total`/`vendors` unchanged; typecheck | code + architect; API/security |
| **05a5b** option pickers | **First commit: pure `applyLook` reducer (or `preview`) extracted from `setLook`/`setRunParts` + the slotted/refused golden.** Then swatch/glyph components, picker sheet, scope control, mixed baseline, per-tier delta cache, entry rows (module sheet, setup, Dizi tab), strings, a11y | UI tests; axe clean; delta == total change on the golden kitchen | code + web/editor + accessibility |
| **05a5c** module picker | Tabs + module cards + front-elevation glyph; insert flow; remove the text palette | UI tests; Playwright insert flow | code + web/editor + accessibility |
| **05a5d** estimate display | Running-total chip (frozen), CostSheet group, disclaimer, share/inquiry/save exclusion tests | Playwright cost steps; no vendor/inquiry regression; owner phone card | code + web/editor + API/security |
Order: a → b → c → d (c may follow b in parallel after a). No deploy; flag stays off until 06. Numbers and the option list are shown
only after the owner approves [CV3-05a5-market-options.md](CV3-05a5-market-options.md).

## 10. Impact on 05a4
- **Moves out of 05a4 into 05a5b:** the "Dizi" tab's fronts, handle, carcass and worktop controls (CV3-05a §6.3 first bullet) become
  the option pickers; 05a4's scope "Tüm mutfak / Bu dizi" is the picker's scope control.
- **Simplifies:** the setup step's four chip groups (`KitchenSheet.tsx:434-451`) and the module sheet's look chips
  (`KitchenModuleSheet.tsx:262-283`) become summary rows; "Türünü değiştir" (`:287-300`) may reuse module cards (optional in 05a5c).
- **Stays in 05a4:** plinth (finish follows fronts, recess, height display), cornice, `setCorner`, fill / end panels / wall run
  actions, planner warnings, Uyarılar tab, detached/empty states, room-edit warning, floor-plan outline, onboarding, perf re-check.
  Plinth and cornice finish pickers use the option picker's front list.

## 11. Risks
- **Placeholder prices read as real.** Mitigation: nothing shown until the owner approves (Q4), `IndicativeBadge` everywhere,
  disclaimer, legal gate before the flag (§5.6).
- **Running total mixes meanings.** Estimate shown separately from the vendor total (§5.3).
- **Delta cost.** Per-distinct-tier evaluation with a cache, on settle, measured budget (§7).
- **Glyphs look generic.** Accurate in proportion and options; Blender renders as a later upgrade (§4.3).
- **Option growth (64/kind, 32 kB cap):** raise the cap by a spec if the line exceeds it.
- **Public reference card as an anchor.** A vendor can see the reference and set up to 2x; mitigation: the 0.5-2x bound stays
  server-side, a median needs ≥ 3 vendor cards, admin moderation (CV3-00). The bundle can be stale: every estimate carries
  `cardVersion`; "tahmini" only, no "güncel".
- **`tier` was unused so far:** no stored design depends on it, but a tier meaning is now API for admins; document it in the admin
  line editor help, with the rule that new price steps need a card change.
- **Stacked picker over 3D:** drag-through and focus-trap risks as for the module sheet (`Sheet.tsx:92-112`); reuse its tests.

## 12. Open questions
Q1 (option counts), Q2–Q6 are decided (see "Owner decisions 2026-11-07"). Remaining, with recommendations:
- **Approvals pending:** the option list and reference rate table in [CV3-05a5-market-options.md](CV3-05a5-market-options.md)
  (Q1/Q4). Needs the owner before any number is shown.
- **Q7 Unit prices ("birim", per m² / per piece) anywhere in the UI?** Recommend no; only mid price and delta.
- **Q8 Who maintains the reference card after launch?** Recommend: the owner via the CV3-05b admin edit (versioned `RateCardV1`),
  with a review each quarter.
