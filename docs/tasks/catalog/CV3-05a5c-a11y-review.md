# CV3-05a5c — accessibility review (code level, WCAG 2.2 AA)

- **Scope:** commits f217f0cf, 2044eeb6 and ecd18f53 on `feature/cv3-01a`: `apps/web/src/editor/{KitchenModulePicker.tsx,
  KitchenModuleGlyph.tsx, kitchenCardGlyph.ts, kitchenModuleCards.ts, KitchenTargetList.tsx (KitchenAddModule),
  KitchenMemberToolbar.tsx ("+"), editorShortcuts.ts}`, `editor.kitchen.modulePicker.*` tr/en. Spec: CV3-05a5 rev 2 §3.5.
  Format and standard: CV3-05a5b-a11y-review.md.
- **Method:** code reading and token arithmetic only (no AT session, no browser). Ran
  `vitest run src/editor/KitchenModulePicker.ui.test.tsx src/editor/kitchenContrast.test.ts`: 24/24 pass (jsdom prints a
  harmless canvas `getContext` stack from axe's icon-ligature check).
- **axe:** `vitest-axe` is now in `apps/web` and `KitchenModulePicker.ui.test.tsx:369` runs it on the open picker (colour-contrast
  and `region` disabled, correctly, because jsdom cannot do them). It passes. It covers the default state only: not a
  disabled card, not the loading skeleton, not the empty or unavailable state, not a non-first tab, and not the target step.
  Recommendation: extend the same test to those states (a few lines each). jsdom cannot see `inert`, focus clipping or real speech.
- **Still to do (cannot be done from here):** VoiceOver on iOS in the WKWebView and on macOS Safari, NVDA in Chrome, keyboard pass
  at 320 px width.

## Verdict

**PASS WITH CONDITIONS: 0 Blocking, 2 Major, 7 minor.** The 05a5b lessons were applied well. Checked against the five repeat
risks:

| 05a5b problem | Module picker |
|---|---|
| Focus lost after a choice | Not repeated. No choice changes the cards in place. Every outcome closes the picker (insert, target step) or keeps the focused card mounted (disabled card, `noPlace`). On insert the new module row gets focus (see "Focus" below). |
| Spoken minus / en dash | Not repeated. `~` and `×` are `aria-hidden` in a visible span; a separate `sr-only` span says "genişlik 60, derinlik 60, yükseklik 86 santimetre" and "yaklaşık 3.400 lira, KDV dahil, tahmini" (`:259-260`, `:265-269`). No range, no sign. Exception: the en number format, M1. |
| Dimmed reason text | Not repeated. Only the glyph box and the name get `opacity-60` (`:252,255`); the reason, size and price stay ink-700 / ink-950. The disabled name measures 4.51:1 on white (ink-950 at 60 %), and `kitchenContrast.test.ts:48-59` pins "exactly two `opacity-60`". Narrow, do not lower it. |
| Doubled selected state | Not applicable and not introduced. Cards carry no selected state; the tab has `aria-selected` only, plus the fill. |
| Roving stop by index | Not repeated. The stop is by card id (`activeId`, `:104-106`) with fallback to the first card, so a list change cannot move it. Test `:266` asserts exactly one `tabIndex=0`. |

## Pattern judgements

- **Tabs plus grid: right.** `tablist` with `aria-selected`, `aria-controls`, roving `tabIndex`, Left/Right/Home/End, then Tab
  goes straight into the grid's single stop. The panel content is five precomputed lists of at most ~15 buttons, so
  selection-follows-focus costs one cheap re-render and no price evaluation (prices come from one `useMemo`, frozen during a run
  drag, test `:384`). That is the APG case where automatic activation is correct. The `tabpanel` needs no `tabindex=0`, because
  its first content is focusable.
- **Card names: right.** `aria-labelledby` = name + size + price ids; the visible `aria-hidden` children of a referenced node
  are skipped by accname in Chrome and WebKit, so nothing is read twice. 2.5.3 Label in Name holds (the name starts with the
  visible name).
- **Disabled cards: right.** `aria-disabled`, focusable, reason via `aria-describedby`, no opacity on the button, tap speaks
  the reason.
- **Glyph SVGs: right.** `aria-hidden="true"`, `focusable="false"`, no `<title>`, no ids (`KitchenModuleGlyph.tsx:55-58`); the
  wrapper span is `aria-hidden` too. The meaning (doors, drawers, sink, oven) is also in the module name, so 1.1.1 and 1.4.1 hold.
  The glyph is not the only carrier of any fact.
- **Esc order: right.** `div onKeyDown` (`KitchenModulePicker.tsx:148-153`) closes the picker with `stopPropagation`, so the
  window handler cannot also close the kitchen sheet; `editorShortcuts.ts:96-101` covers Esc with focus on `body`, and sits
  above `kitchenPicker`, `kitchenInsert`, `kitchenModule`. Both are idempotent. Arrow keys inside the picker do not reach the
  member-nudge shortcut: the `aria-modal` dialog early-return (`editorShortcuts.ts:40-44`) plus `stopPropagation` in `onKey`.
- **Target sizes (2.5.8):** tabs `min-h-11` (44 px), cards `min-h-11` and in practice ~140 px, "Bitti" `h-11`, "Modül ekle" `h-11`,
  target-step buttons `min-h-11`/`size-11`. Pass.
- **Reduced motion:** press scale is `motion-reduce:active:scale-100`; the sheet height transition is `motion-reduce:transition-none`.
  One gap, m5.

## Focus

- **After insert (selected member):** `chooseModule` sets `kitchenFocus` and `close()` in one handler. React runs every unmount
  cleanup before any effect, so `Sheet`'s `opener.focus()` happens first and `KitchenSheet.tsx:170-183` then moves focus to the
  new module's row (or the kitchen dialog when the row is hidden). The final focus is therefore the new row, a sensible landing, then
  "{name} eklendi" is spoken by the shell announcer (`announceRun`, `kitchenModulePicker.added`). This relies on effect order and
  is only asserted as store state (`KitchenModulePicker.ui.test.tsx:324` checks `kitchenFocus.target`, not `document.activeElement`).
  See m1.
- **Picker closes without insert (Esc, X, "Bitti"):** `Sheet` returns focus to the element focused at mount. Via the kitchen sheet's
  "Modül ekle" this is the button. Via the toolbar "+" when the sheet was closed, `openSheet('kitchen')` moves focus to the kitchen
  dialog first (the lazy picker mounts later), so Esc lands on the dialog, not on "+": acceptable, the sheet is where the user works. On
  iOS/macOS Safari a button click does not focus the button, so `opener` can be `body` and the guard `opener !== document.body` leaves
  focus on `body` (same behaviour as 05a5b; needs the VoiceOver pass).
- **Into the target step:** `KitchenTargetList.tsx:25-36` focuses the first target once per `productId`. Because React runs the picker's
  unmount cleanup before the target list's effect, the target wins over the opener restore. Correct, but see M2 for what the user hears.

## Major

**M1. In the English UI the spoken price is wrong by a factor of 1000: "about 3.400 lira".** WCAG 1.3.1 Info and Relationships,
3.1.2 Language of Parts, 3.3.2 (the price is the decision data).
- `KitchenModulePicker.tsx:269` formats with `new Intl.NumberFormat('tr-TR', ...)` regardless of UI language, and the en string is
  `priceSr: "about {{amount}} lira, VAT included, estimate"` (`en.json`, `editor.kitchen.modulePicker.priceSr`). "3.400" is a Turkish
  thousands separator. An English voice (the sentence is English, `lang` is `en`) reads it as "three point four hundred" or "three
  point four zero zero". Turkish voices read the tr string correctly. The visible `₺3.400` also comes from a hard-coded `tr-TR` in
  `formatPrice` (`catalog.api.ts:307`), which is a product decision, but the spoken text must not copy it.
- Scenario: an English-language VoiceOver user on a ₺3.400 base module hears "about 3.4 lira" and expects a cheap module.
- Fix: format the spoken amount with the UI language (`i18n.language`) or, better, spell the unit so the digits cannot be misread: tr
  `Intl.NumberFormat('tr-TR')` is fine, en `Intl.NumberFormat('en-US')` → "3,400". Same for any other `Intl.NumberFormat('tr-TR'` used
  in a spoken string (the 05a5b `priceSr`/delta strings: grep). Add a test: with `i18n.changeLanguage('en')` the `data-price="spoken"`
  text contains "3,400".

**M2. Entering "Hedef seçin" is silent: focus drops into a list of places, and nothing says which module is being placed.** WCAG
4.1.3 Status Messages, 2.4.6 Headings and Labels, 3.2.2 On Input.
- `KitchenModulePicker.tsx:135` (`result === 'target'` → `close()`) plus `KitchenTargetList.tsx:25-36,44`. The only text that names the
  module ("{{name}} · yer seçin") and the instruction (`palette.pickTarget`) is a `<p>` that focus skips; the picker's live region unmounts
  with the sheet, and no `announceRun` is made for this branch (spec §3.6 lists `pickPlace` as a string; the code only shows it).
- Scenario: a VoiceOver user without a selected member taps "Çekmeceli alt dolap". The sheet closes, VO announces "Alt dizi, sonrası,
  button" from inside a list named "Hedefler" with no module name and no instruction. They cannot tell whether the tap worked, which module
  is pending, or how to cancel (Cancel is before the list, the Esc path is not announced either).
- Fix: in `chooseModule`'s `'target'` branch (or in `KitchenModulePicker` after `close()`) call
  `announceRun('editor.kitchen.modulePicker.pickPlace', { name })` (the key already exists, text "{{name}} · yer seçin"; make sure
  `kitchenRefusalText` resolves it), and give the list `aria-describedby` pointing at the hint `<p>` so that entering the list reads the
  module and the instruction once. Test: after choosing a card with no selection, `runAnnouncement` carries `pickPlace` with the name.

## Minor

**m1. The "focus ends on the new row" behaviour has no test of the real focus.** WCAG 2.4.3. `KitchenModulePicker.ui.test.tsx:313-324`
asserts `kitchenFocus.target`, not `document.activeElement`, and renders the picker without `KitchenSheet`, so the effect-order argument
above is untested. A refactor that moves `opener.focus()` after the row focus (for example a `requestAnimationFrame` in `Sheet`) would
drop focus to the toolbar "+" or `body`. Add one integration test with `KitchenSheet` plus the picker: choose a card with a selected
member, expect `document.activeElement` inside `[data-module-row="<new id>"]`.

**m2. Double speech on tab change.** WCAG none (usability). `KitchenModulePicker.tsx:87,178`: the arrow already makes the SR say
"Üst, tab, seçili, 2/5"; the debounced live region then adds "Üst, 8 modül". The count is useful, the repeated group name is not. Change
`tabSpoken` to "{{count}} modül" (en "{{count}} modules"). Also the live region speaks on a click on the already-selected tab; skip it
when `key === tab`.

**m3. Tab panel and list both carry the group name.** WCAG 1.3.1 (redundancy). `:213,216`: panel is labelled by the tab ("Alt") and the
`ul` is labelled "Alt" again, so VO reads "Alt, tab panel … Alt, list, 12 items". Label the list with the count only
(`aria-label` = `tabSpoken`) or drop the list label.

**m4. `li` with `display: contents` and Tailwind `list-style: none`.** WCAG 1.3.1. `:230`: older WebKit drops list semantics for
`display: contents` boxes, and `list-style: none` already makes Safari/VoiceOver treat the `ul` as a plain group, so the "12 items" count
and the position are not reliably spoken (the cards have no `aria-posinset`). Add `role="list"`/`role="listitem"` explicitly on the `ul`
and `li` or drop `contents` by letting the `li` be the grid item. Check with VO on iOS.

**m5. Skeleton `animate-pulse` is not gated by `prefers-reduced-motion`.** WCAG 2.3.3 (AAA) / 2.2.2 (A, if the load takes more than 5 s).
`:201`. Add `motion-reduce:animate-none`.

**m6. Tab strip clips the top of the focus ring.** WCAG 2.4.7 (passes), 2.4.13 (AAA). `:162`: `overflow-x-auto` forces `overflow-y` to
`auto`, and the strip has no top padding, so the 2 px outline plus 2 px offset above the pills is cut. Add `pt-1` to the strip.

**m7. Hint says only "Enter" and is read on every entry to the grid.** WCAG 3.3.2 (touch and switch users). `modulePicker.hint`
"Fiyatlar tahminidir, KDV dahil. Eklemek için Enter." is the `aria-describedby` of the list. Space also works and a touch user does not press
Enter. Say "Eklemek için seçin" / "Select to add". Minor: after a refusal (`'refused'` result, `:130-131`) the picker is silent in
the sheet; the message arrives via the shell's `KitchenAnnouncer`, which lives outside the `aria-modal` dialog and may be ignored by VoiceOver
iOS. Verify with VO; if it is, `say()` the refusal text in the picker's own region.

## Not raised

- Text resize is a known open item (ClickUp z8tj1hw55h).
- Cancelling the target step (Cancel, X, Esc) unmounts the focused control and drops focus to `body` (`KitchenTargetList.tsx:47-58`).
  Pre-existing (05a3), not part of this change, but cheap to fix: focus `[data-testid="kitchen-add-module"]` when `kitchenInsert` goes to
  null with focus inside the hint.

## What is working well

- Names built from visible nodes with `aria-labelledby`; size and price have a separate `sr-only` spoken form; no sign, no range.
- Stacked modal: the layer below is `inert`, Tab loops, focus returns, with the document-level Tab catch for `body` focus (from 05a5b).
- A disabled card never disappears under the user's focus; `noPlace` is added in place and spoken.
- Contrast is pinned by `kitchenContrast.test.ts` (white on emerald-500 4.52:1, narrow; ink-700 on white/ink-100 8:1; warning-700 on the
  badge tint 6.2:1). Do not lighten emerald-500.
- Column-aware arrows come from a `ResizeObserver` width, not a CSS breakpoint, and Home/End/Left/Right are all implemented.

## Remediation priority

1. M1 (spoken price in en) and M2 (announce the target step): before the manual phone test.
2. m1 (real-focus test), m2, m3, m5, m6, m7: one small commit.
3. m4 and the iOS focus-restore question after a VoiceOver session in the WKWebView.

## As fixed (2026-11-07, follow-up commit "CV3-05a5c reviews")

- **M1 fixed.** `spokenNumber(language, n)` (`kitchenPrice.ts`) formats spoken amounts in the UI language (en: "3,400"); the module cards and the
  05a5b `deltaSpoken` both use it. The visible price keeps the shared tr-TR lira format of `formatPrice` for every language (one product rule,
  `aria-hidden`). Test: with the UI in English the spoken price reads "3,400".
- **M2 fixed.** Entering the target step announces "{name} · yer seçin" (`announceRun`), and the target list has `aria-describedby` on the hint.
  Tests for both.
- **m1** real-focus integration test (kitchen sheet + picker; `document.activeElement` inside the new module row). **m2** `tabSpoken` is now only
  the count and a click on the selected tab says nothing. **m3** the list label is the count only. **m4** explicit `role=list`/`listitem`, the
  `li` is the grid item (no `display: contents`). **m5** skeleton has `motion-reduce:animate-none`. **m6** tab strip has `pt-1`. **m7** the hint
  reads "Eklemek için bir modül seçin" and a refusal is spoken in the picker's own region.
- axe now also runs on a disabled card, a non-first tab, the target step, loading and empty.
- Not done here (needs devices): VoiceOver/NVDA passes; cancelling the target step still drops focus to `body` (pre-existing, not raised as a condition).
