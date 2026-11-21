# CV3-05a5b — accessibility review (code level, WCAG 2.2 AA)

- **Scope:** commits 20fa27a1 and 84558d19 on `feature/cv3-01a`: `apps/web/src/editor/{KitchenOptionPicker, KitchenSwatch,
  KitchenLookRow, kitchenPickerData}.ts(x)`, the entry rows in `KitchenModuleSheet.tsx` / `KitchenSheet.tsx`,
  `sheets/Sheet.tsx` (stacked), `editorShortcuts.ts` (Esc), `editor.kitchen.picker.*` tr/en. Spec: CV3-05a5 rev 2 §3.5 and §8.
- **Method:** code reading and token arithmetic only (no AT session, no browser). `vitest run src/editor/KitchenOptionPicker.ui.test.tsx`:
  15/15 pass. They do not exercise any finding below. **axe:** no `axe-core` / `vitest-axe` / `jest-axe` in `apps/web` or the
  root `node_modules`, so no automated scan was run. The spec's "axe clean" gate (§05a5b) is therefore still open and needs
  `vitest-axe` added, or a Playwright axe pass. jsdom would also miss contrast and `inert` effects.
- **Contrast figures** are computed from `styles.css` tokens (Tailwind default for `emerald-50/700`, which the theme does not override).
- **Still to do:** VoiceOver on iOS in the WebView (the sign/currency and focus-loss findings in particular), NVDA or JAWS
  in Chrome, and a keyboard-only pass.

## Verdict

**NEEDS WORK: 0 Blocking, 3 Major, 8 Minor.** This is a good implementation: names come from visible text through
`aria-labelledby`, the swatches are `aria-hidden` and the name is always visible (1.4.1 passes), refusals stay focusable with a
reason, the stacked sheet is `inert`-ing the layer below with a Tab loop and focus return, the roving tab stop is correct,
the live region is mounted empty and debounced, targets are 44 px, motion honours `prefers-reduced-motion`, and selection is
shown by icon plus word, not colour. The Major items are fixable in an hour each and should land before the manual phone test.

## Judgement: is `role="radio"` the right pattern?

Acceptable, with a documented deviation. For a grid where a choice applies immediately (price, undo step, scene change),
select-on-arrow (the APG radio behaviour) would be wrong: every arrow press would re-price and push an undo step. So arrows
move focus only, and Enter/Space choose.
- The cost: a screen-reader user in forms mode hears "radio button, not checked, 3 of 9" and presses an arrow expecting it to
  select. Nothing happens except focus. This is learnable, and the live region confirms every choice.
- Down/Up jump by the visual column count. This is invisible to a non-sighted user, who hears "4 of 9" after Down from "1 of 9".
  Acceptable (sighted keyboard users need the grid behaviour) but see m1.
- The alternative that matches the behaviour is a `role="listbox"` + `option` with `aria-selected` (APG listbox, selection
  follows Enter), or a group of toggle buttons (`aria-pressed`). Both have the same cost for a 2D grid. I do not recommend
  rewriting; keep the radio pattern, add the hint in m1, and keep the scope control as a real select-on-arrow radio group
  (it is one, via `ChipRadios`, which is consistent with the APG).

## Major

**M1. Choosing the "Diziyle aynı" card (or any choice that removes a card) drops focus to `<body>` inside a modal dialog.**
WCAG 2.4.3 Focus Order, 2.4.11 Focus Not Obscured (indirectly), 3.2.2.
- `KitchenOptionPicker.tsx:106-117,248-253,135-137`. In module scope, `__run` is only built while `same !== baseline.value`.
  Choosing it sets the module to `same`, so on the next render the focused `<button key="__run">` is unmounted.
  The same happens when the card is removed because the baseline moved to its option.
- Scenario: a keyboard or VoiceOver user opens "Kapak" on a module whose run uses Antrasit; Tab lands on the checked card,
  Home goes to "Diziyle aynı: Antrasit", Enter. The label is announced by the live region, but focus is now on `body`.
  The next Tab goes into the page behind (rail, top bar) because `trapTab` only acts when `activeElement` is `first` or `last`
  (`Sheet.tsx:68-86`) and `body` is neither. The sheet's contents are `aria-modal`, so VoiceOver loses its cursor.
  The opposite transition (a normal choice makes `__run` appear at index 0) shifts every index by one while `active` stays,
  so the roving stop moves to the neighbouring card (see m2).
- Fix: after a choice, keep focus on the card for the chosen option id. Either keep the `__run` card rendered when it is
  focused (render it checked, and drop it on the next scope or kind change), or after `choose` run
  `queueMicrotask(() => buttons.current[cards.findIndex(c => c.id === card.id && c.key !== '__run')]?.focus())`.
  Add a UI test: Tab, Home, Enter on `__run`, expect `document.activeElement` to be inside `[data-kitchen-picker]`.
  Also in `trapTab`: when `activeElement` is not inside the dialog, Tab should pull focus back to `first`.

**M2. A price decrease can be read as an increase: "−₺300" with U+2212.** WCAG 1.3.1 Info and Relationships, 3.3.2 Labels or
Instructions (the information is needed to decide), 1.1.1 for the symbol.
- `tr.json`/`en.json` `editor.kitchen.picker.delta.minus` = `"−{{price}}"`; consumed at `KitchenOptionPicker.tsx:33-37,263,283-291`
  and again in the live region (`:186`).
- U+2212 is spoken as "eksi" by Apple Turkish voices in most contexts, but is often skipped by NVDA/eSpeak and by Android
  TalkBack's Turkish voice in a run like "Antrasit mat, −₺300"; the user then hears "₺300", the same as a positive change
  ("+" is also dropped by several voices). The currency symbol is spoken inconsistently ("₺300", "300 Türk lirası", "lira 300").
  This is the price the user decides on.
- Fix: keep the visible glyph, give the spoken text words. Render
  `<span aria-hidden>{visible}</span><span className="sr-only">{spoken}</span>` with spoken strings
  `delta.plusSr` = "{{price}} daha pahalı" / "{{price}} daha ucuz" / "fiyat farkı yok" (en: "{{price}} more", "{{price}} less",
  "no price change"), where `price` is `formatPrice` (or `Intl` with `currencyDisplay: 'name'` for "1.200 Türk lirası").
  Use the spoken form in the live region too. Then `aria-labelledby` reads "Antrasit mat, 1.200 lira daha pahalı". (A name
  built from two spans stays one `aria-labelledby` reference, so the price is still read once.)
  Add a test that the radio's computed name contains "daha ucuz" for a negative delta.

**M3. The reason text on an unavailable card is 2.48:1.** WCAG 1.4.3 Contrast (Minimum).
- `KitchenOptionPicker.tsx:274,294-298`: the whole button gets `opacity-50`, including `<span id=reasonId class="text-xs text-ink-700">`.
  ink-700 (`#4f4840`) at 50% over white is `#a7a4a0`, 2.48:1, at 12 px. Disabled-control text is exempt from 1.4.3, but
  this sentence ("Bu seçenek bu modül için uygun değil.") is not the control's label, it is the explanation. The existing
  `kitchenContrast.test.ts` forbids `opacity` only on working buttons and does not check this.
- Scenario: a low-vision user with a refusing module sees six greyed cards, each carrying a nearly invisible sentence, and cannot
  tell whether the grey means "unavailable", "loading" or "not selected". Screen-reader users are unaffected (they hear it
  via `aria-describedby`).
- Fix: dim only the swatch and the name, e.g. `opacity-60` on the `OptionSwatch` and on `nameId`, not on the button. Keep the
  reason at `text-ink-700` and add a non-colour marker (a small "ban" icon, `aria-hidden`). Also drop the repeated sentence on every
  card when all cards refuse: show it once above the grid and point `aria-describedby` of each card at that single paragraph.
  Add the reason span to the contrast test.

## Minor

**m1. No hint that arrows only move focus, and no hint that prices are a difference.** WCAG 3.3.2, 1.3.1.
- `KitchenOptionPicker.tsx:240-244`. The group's name is "Kapak seçenekleri". The delta is the difference against the current
  choice, but nothing says so except the unrelated disclaimer at the bottom (`:305`, "Fiyatlar ... tahminlerdir"); "+₺1.200"
  alone is read as "this option costs 1.200". KDV is stated only next to the total.
- Fix: `aria-describedby` on the radiogroup pointing at a visible line "Fiyatlar şimdiki seçime göre fark, KDV dahil. Seçmek için Enter."
  Also change `Dahil` to a meaning-bearing word: "Antrasit mat, Dahil" reads as "included" with no object; use "fark yok" (spoken and visible).

**m2. Roving tab stop drifts when the card list shifts.** WCAG 2.4.3. `:96-119,135-137`: `active` is an index; the `__run` card
appearing or disappearing at position 0 moves every card by one while `active` is unchanged. After Enter on a card, Shift+Tab out
and Tab back lands one card off. Fix: store the active `key`, derive the index. (Related to M1.)

**m3. The selected state is announced twice.** WCAG 4.1.2 (verbosity, not a failure). `:261,263,284-288`: `aria-checked` plus a name
that ends in "Seçili" gives "Antrasit mat, Seçili, radio button, checked". Fix: make the "Seçili" span `aria-hidden` and leave
its id out of `aria-labelledby` (the check icon plus word stays visible); only the delta goes into the name.

**m4. A repeated refusal is silent.** WCAG 4.1.3 Status Messages. `:159-166`: a text equal to `lastSpoken` is never re-spoken.
Enter on a refusing card twice gives the reason once; the second press has no feedback. The same applies to choosing the
option that is already current. Fix: reset `lastSpoken.current = ''` when the user performs a new activation (clear on `choose`),
and keep dedupe only for the render-driven re-announce the spec targets.

**m5. The live message omits the scope.** WCAG 4.1.3 / 3.3.1. `:182-188`: "Kapak: Antrasit mat uygulandı, +₺1.200" does not say
"Tüm mutfak" vs "Bu modül". With scope "Tüm mutfak" one Enter changes the whole kitchen. Fix: add `{{scope}}` to
`applied`/`appliedDelta` ("Tüm mutfak, Kapak: ...") and the new scoped total ("Mutfak toplamı yaklaşık ..."). Changing the
scope radio also silently changes the total and the checked card; announce the new total or add it to the group's description.

**m6. The price range is read as two numbers.** WCAG 1.3.1. `tr.json` `range`: `"yaklaşık {{low}}–{{high}}"`. The en dash is
silent in several readers: "yaklaşık ₺1.200 ₺2.000". Fix: `"yaklaşık {{low}} ile {{high}} arası"` (en: "about {{low}} to {{high}}"),
or keep the dash visible and add an `sr-only` "ile". "tahmini" and "KDV dahil" are present and fine (the badge has `sr-only` text);
the badge's `title` is hover-only but its `sr-only` copy is the real source.

**m7. Dialog name and close affordance.** WCAG 2.4.6 Headings and Labels, 1.4.11 Non-text Contrast. `Sheet.tsx:312-315,430`: the
dialog and its `h2` are both "Kapak", which does not say what is being edited. Fix: `title` = "Kapak seçimi" or "Kapak seçimi, 3. modül".
The 44 px X is `text-ink-500` on ink-50 (4.18:1, passes 3:1). It has no explicit `focus-visible` style and relies on the UA outline.
The whole project has no `:focus-visible` rule in `styles.css`; cards and the X rely on the browser default (OK in Chrome and
Safari, but unverified against the emerald-50 selected card and the 20 px rounded corners). Add one project rule, e.g.
`:focus-visible { outline: 2px solid var(--color-emerald-600); outline-offset: 2px }` (emerald-600 on white is above 3:1).

**m8. Smaller items, no action needed unless cheap.** (a) Unselected card border `ink-200` is 1.5:1 and the swatch ring `ink-300` is
2.16:1. The visible name identifies the control, so 1.4.11 is met, but a light-grey swatch on a white card is faint; use
`ring-ink-500` (≥3:1) on swatches. (b) `KitchenLookRow` shows "—" when no option matches (`:108`); SRs say "dash". Use "Seçilmedi".
(c) On `aria-haspopup="dialog"`, the row name "Kapak, Antrasit mat" does not say whether it reads module or kitchen scope.
(d) Esc order is correct: the picker's React handler stops the event; the `editorShortcuts.ts` branch covers focus on the canvas.
No change needed.

## Checked and passing

- Names and descriptions: `aria-labelledby` of visible text; the price is read once (name = label + delta, the delta span is
  not also in `aria-describedby`); refusals use `aria-disabled` and stay focusable, with `aria-describedby` to the reason.
- Swatches: `aria-hidden`, SVG without ids, name always visible (1.4.1).
- Contrast: `ink-950` on white and on emerald-50 16:1; `ink-700` on white 9.0:1; "Seçili" `emerald-700` on emerald-50 5.2:1;
  selected border `emerald-500` 4.5:1 on white and 4.3:1 on emerald-50 (≥3:1); white on emerald-500 chips 4.52:1 (a narrow
  pass already pinned by `kitchenContrast.test.ts`; do not lighten).
- Focus: dialog gets focus on open, `inert` on the layers under, Tab loop, focus returns to the opener row, `aria-modal`.
- Targets: cards `min-h-11` and ≥96 px wide with 8 px gaps; X 44 px; Done 44 px; scope chips `h-11`; entry rows `min-h-14` (2.5.8 met, 2.5.5 met).
- Motion: `motion-reduce:transition-none` on the sheet height, `motion-reduce:active:scale-100` on cards. Nothing animates otherwise.
- Live region mounted empty, `role="status"`, 400 ms debounce, one message per choice (m4/m5 above are about content).

## Re-test after fixes

1. UI tests for M1 (focus after `__run`), M2 (computed name has "daha ucuz"/"daha pahalı"), M3 (reason spans have no `opacity` ancestor).
2. Add `vitest-axe` (or a Playwright axe pass) on the open picker and fix any new violations.
3. VoiceOver iOS in the WebView: open Kapak, swipe through the grid, double-tap an option, listen for the price, the "−" word,
   focus after the choice, and the scope change. Desktop: Tab, arrows, Home/End, Enter, Space, Esc, X, Done with the keyboard only.

## As fixed (2026-11-07)

- **M1** fixed. After a choice, focus goes to the card of the chosen option (`focusAfter`), also when the "Diziyle aynı" card vanishes. `Sheet.trapTab` pulls focus back into the dialog when it is outside; a document-level Tab listener covers keys from `<body>` (only for the top-most, non-`inert` stacked sheet). Test: Home, Enter on `__run`, focus inside; Tab from `<body>`.
- **M2** fixed. The visible `+`/`−` glyph is `aria-hidden`; each card carries an `sr-only` spoken form ("300 lira daha ucuz", "daha pahalı", "fiyat farkı yok"), used in the name (`aria-labelledby`) and in the live region. m6: the range reads "yaklaşık X ile Y arası" (en: "about X to Y").
- **M3** fixed. Only the swatch and the name are dimmed (`opacity-60`), never the button or the reason. The reason has a "ban" icon and `text-ink-700` (9:1). When every card refuses, the reason is shown once above the grid and each card's `aria-describedby` points at it. `kitchenContrast.test.ts` pins this and now includes the picker and row sources.
- **m1** fixed. The radiogroup is described by a visible line: "Fiyatlar şimdiki seçime göre farktır, KDV dahil. Seçmek için Enter." The spoken form of "Dahil" is "fiyat farkı yok".
- **m2** fixed. The roving stop is a card key, not an index.
- **m3** fixed. The checked card's "Seçili" is `aria-hidden` and not in the name.
- **m4** fixed. Each activation is announced (including a refusal or "Değişiklik yok.") even when the text equals the previous one; only render-driven repeats are suppressed.
- **m5** fixed. The live message starts with the scope ("Tüm mutfak, Kapak: … uygulandı …"), and a scope change announces the new scope total.
- **m7** partly fixed. The dialog title is now "Kapak seçimi", and the cards got their own `focus-visible` outline. The project-wide `:focus-visible` rule in `styles.css` is NOT added. It would restyle every non-kitchen control, so it is a follow-up for the whole editor.
- **m8** fixed. (a) Swatch ring is `ring-ink-500`. (b) The empty row says "Seçilmedi". (c), (d): no change.
- **axe:** `vitest-axe` and `axe-core` were added as web devDependencies. The open picker (module scope) scans with no violations (`color-contrast` and `region` disabled: jsdom has no layout, and contrast is pinned by `kitchenContrast.test.ts`). Still open: VoiceOver iOS and NVDA passes.
