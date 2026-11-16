# CV3-05a3 — accessibility review (code level, WCAG 2.2 AA)

- **Scope:** commits 7be3a7e0, 2835caeb, 9ce787bc on `feature/cv3-01a`: `apps/web/src/editor/{KitchenSheet, KitchenPlanPicker,
  KitchenControls, KitchenModuleSheet, KitchenMemberToolbar, KitchenPalette, KitchenAnnouncer}.tsx`, `editorShortcuts.ts`,
  `sheets/Sheet.tsx`, `three/KitchenTargetChips.tsx`, the `editor.kitchen.*` tr/en strings. Spec: CV3-05a rev 2 §6.
- **Method:** code reading only (no servers, no AT session). Store paths checked in `kitchen.store.ts`, `editor.store.ts`,
  `PlacedItemMesh.tsx`, `FloatingSelectionToolbar.tsx`, `capturedAccessibility.tsx`, `CameraRig.tsx`. Contrast computed from
  the `@theme` tokens in `apps/web/src/styles.css`. Unit tests: `vitest run src/editor/Kitchen src/editor/EditorPage.keyboard`:
  7 files and 80 tests pass. They do not exercise any of the findings below.
- **Still to do:** a VoiceOver pass on iOS in the WebView and on macOS Safari, and a keyboard-only pass on desktop Chrome.
  Run them after the Blocking and Major fixes land.

## Verdict

**NEEDS WORK: 1 Blocking, 7 Major, 11 Minor.** Several parts are good: the chip radio groups, the native checkboxes, the plan
picker's button list, 44 px targets on most controls, reduced motion on camera moves, and the Esc order in the module sheet.
But a keyboard or screen-reader user cannot pick an existing module, so none of the 05a3 module actions can be reached
without a pointer. Some global shortcuts also take over Enter and Delete when focus is outside the canvas.

## Blocking

**B1. Existing modules cannot be selected without a pointer.** WCAG 2.1.1 Keyboard, 4.1.2 Name, Role, Value.
- `select(id)` is only called from 3D mesh clicks (`three/PlacedItemMesh.tsx:1289,1428`), floor-plan SVG clicks
  (`FloorPlanView.tsx:263`), and on the module just inserted (`KitchenPalette.tsx:54`, `three/KitchenTargetChips.tsx:41`).
- After "Oluştur" auto-fills a kitchen, the toolbar (◀ ▶ + Ayarla Sil), the ←/→/Enter keys and the "Konum" stepper can
  only be reached if the user can tap the canvas. VoiceOver users cannot tap it (the canvas has no accessibility tree), and
  neither can keyboard users.
- The spec (§6.5) says "every 3D action has a toolbar, sheet or key equivalent". Selection itself has none.
- **Fix:** in the kitchen sheet's `modules`/`done` step (`KitchenSheet.tsx:236-262`), add a "Dizideki modüller" list per
  run, in run order. Each row is a button that selects the module, with a name like
  `t('editor.kitchen.module.row', { run: 'Dizi 1 · Alt', n: 3, name, cm })` → "Dizi 1 · Alt, 3. modül: Evye dolabı, 80 cm",
  and `aria-current` on the selected row. Add a second button "Ayarla" that calls `openKitchenModule(id)`. This list also
  gives screen-reader users the run order, which they cannot see. Add a UI test: no pointer, Tab to a row, Enter, Ayarla,
  change the width.

## Major

**M1. Enter and ←/→ are taken over on every focused control outside a dialog.** WCAG 2.1.1, 3.2.2 On Input, 2.4.3.
- Where: `editorShortcuts.ts:50-67`.
- While a run member is selected, the window listener calls `preventDefault()` on Enter and on the arrow keys unless focus
  is inside a `[role="dialog"]`.
- `FloatingSelectionToolbar` is not a dialog. So Enter on the toolbar's **Sil**, ◀, ▶ or "+" opens the module sheet
  instead of running that button, and the native click is cancelled.
- The same happens on the target chips (`three/KitchenTargetChips.tsx`) when a module of another run kind is still
  selected, and on the top bar and rail buttons. Arrow keys on those controls move the module.
- **Fix:** handle these keys only when focus has no other owner, for example
  `if (target && target !== document.body && !target.closest('[data-editor-canvas]')) skip`, or skip whenever
  `target.closest('button, a, input, select, textarea, [role="radio"], [role="tab"], [role="slider"]')` matches.
  Add a test: Enter on the toolbar's Sil removes the module and does not open the sheet.

**M2. Delete, Backspace and R still act on the selection while focus is in the non-modal kitchen sheet.** WCAG 3.2.2,
3.3.4-adjacent (unexpected destructive action).
- Where: `editorShortcuts.ts:17-23,78-86`.
- The early return only skips `[role="dialog"][aria-modal="true"]`. The kitchen sheet sets `aria-modal="false"`
  (`sheets/Sheet.tsx:47`).
- Backspace on a palette button or a setup chip therefore calls `requestRemoveItem` on the selected module, which can
  remove the whole run and its partner corner (see m11). R calls `rotateItem` and announces a refusal.
- Spec §6.4 m7 says these keys work only when "focus not inside a sheet".
- **Fix:** with focus inside any `[role="dialog"]`, allow only Escape, Ctrl/⌘+Z and Ctrl/⌘+S. Add a test.

**M3. The "Hedef seçin" target chips are not usable with a screen reader or keyboard.** WCAG 2.4.4/2.4.6, 1.3.1, 2.4.3,
2.1.1.
- Where: `three/KitchenTargetChips.tsx:32-43`, `KitchenPalette.tsx:64-70`.
- Up to 12 buttons share one name, "Buraya ekle (60 cm)", with nothing that says which run, which end or which gap.
- They are drei `<Html>` nodes inside the canvas container, so their DOM and Tab order follow `insertTargets`, not their
  place on screen, and they sit before the sheet. The user has to Shift+Tab back across the editor chrome to reach them.
- The hint "3D görünümde + işaretine dokunun" tells the user to touch.
- After an insert the chip unmounts and focus falls to `<body>`.
- **Fix:**
  - Render the same targets as a button list inside the palette hint (`KitchenPalette.tsx:64`), with descriptive names
    such as "Dizi 1 sonuna, 60 cm" / "Buzdolabı ile evye arasındaki boşluğa, 45 cm". Move focus to the first one when the
    mode starts.
  - Give the 3D chips the same names.
  - After an insert, move focus to the new module's row (B1) or to the toolbar's "Ayarla" button.
  - Change the hint to "Aşağıdan bir yer seçin ya da 3D görünümde + işaretine dokunun."

**M4. Focus is lost on step changes and after actions, and results are not announced.** WCAG 2.4.3 Focus Order,
4.1.3 Status Messages.
- Where: `KitchenSheet.tsx:219-226` (Oluştur → `done`), `:251-254` (Yeni mutfak), `:280` (Devam), `:449` (Geri);
  `KitchenMemberToolbar.tsx:69` (Sil); `three/KitchenTargetChips.tsx:35-43`.
- In each case the activated button unmounts, so focus goes to `<body>`. VoiceOver on iOS jumps to the top of the page.
- "Mutfak oluşturuldu: 2 dizi, 14 modül." is plain text and is never spoken.
- Sil clears the selection, so `EditorAnnouncements` says nothing.
- **Fix:**
  - Give each step a heading with `tabIndex={-1}` and focus it on step change. In the `done` step, put the result line in
    the persistent `kitchen-refusal` status region.
  - After Sil, announce "{{name}} kaldırıldı" (a success notice next to `runNotice`). Move focus to the next module's row
    (B1), or else to the kitchen sheet.

**M5. The stacked module sheet claims `aria-modal="true"` but does not trap focus.** WCAG 2.4.3, 1.3.2; APG dialog pattern.
- Where: `sheets/Sheet.tsx:41-54` (`stacked`), used by `KitchenModuleSheet.tsx:115`.
- On desktop, Tab leaves the dialog into the kitchen sheet underneath (same position, hidden behind), the toolbar and the
  canvas.
- VoiceOver on iOS honours `aria-modal` and hides everything outside. Keyboard users get the opposite: focus moves to
  controls they cannot see.
- **Fix:** while `stacked` or `modal`, loop Tab and Shift+Tab within the panel. Or set `inert` on the kitchen sheet and the
  editor chrome while `kitchenModule` is set. That is simpler, and it also stops the duplicate announcements in m1.

**M6. Text contrast below 4.5:1.** WCAG 1.4.3 Contrast (Minimum).
- `warning-600` #b7791f is **3.32:1** on ink-50 and **3.64:1** on white. It is used at 12–13 px for every refusal, warning
  and quota text: `KitchenSheet.tsx:86,275,408,412,417,431,435`, `KitchenModuleSheet.tsx:239`. Use a darker token for text
  (#8f5d14 is 5.11:1 on ink-50) or ink-950 with a warning icon. Keep #b7791f for icons and borders only.
- `ink-500` #7d746a at 12 px is **4.18:1** on ink-50. It is used for the reason under a disabled chip
  (`KitchenControls.tsx:62`) and for "Yükleniyor" (`KitchenSheet.tsx:229,427`). Use ink-700 (8.2:1).
- Plan-picker walls that already hold a run use `opacity-60` (`KitchenPlanPicker.tsx:184`): **3.0:1** unpicked and
  **2.37:1** picked (white on emerald-500 at 60 %). These buttons still work, so the inactive-control exemption does not
  apply. Show the state with a dashed border or icon plus the existing "· mutfak var" text, not with opacity.
- (OK: white on emerald-500 is 4.52:1, a narrow pass. Do not lighten it.)

**M7. Text resize inside the WebView.** WCAG 1.4.4 Resize Text, 1.4.10 Reflow.
- The non-modal panel sets `touch-action: pan-y` (`sheets/Sheet.tsx:67`, `KitchenPlanPicker.tsx:114`), and the canvas is
  `touch-none`. On a phone the editor screen therefore never lets the user pinch-zoom the page.
- Desktop browser zoom and Safari's aA page zoom are unaffected, so the web app passes.
- Inside the app's WKWebView there is no aA menu, and the kitchen text uses fixed px (`text-[13px]`, `text-xs`), so iOS
  Dynamic Type has no effect. Low-vision users then have no way to enlarge the text. This is a 1.4.4 failure risk in the
  WebView.
- The 45 % height cap also leaves about 150 px of content in landscape at large text.
- **Fix:**
  - Keep `pan-y`; blocking pinch on the panel is correct for drag safety.
  - Use rem sizes for the kitchen sheets and have the host pass its content-size category (or `UIFontMetrics` scale) to set
    the root font size. This is a small bridge addition, so the owner must decide on it (spec §6.4 says "no new bridge
    messages").
  - Let the panel grow (for example `max-h-[70%]`) when the text scale is above 1.3 or in landscape.
  - Test at 200 % text in Safari's aA menu and in the WebView.

## Minor

- **m1. Duplicate and missed announcements.** WCAG 4.1.3.
  - A refused action in the module sheet is announced twice: once by `KitchenAnnouncer` (`runNotice`, which comes from
    `fail`/`failWith` in `kitchen.store.ts:190-198`) and once by the sheet's own `role="status"`
    (`KitchenModuleSheet.tsx:239`). It is shown twice as well: as a toast and inline.
  - The same refusal twice in a row is not announced the second time: `KitchenAnnouncer.tsx:28` renders the same text, so
    the DOM does not change.
  - **Fix:** while `kitchenModule` is set, suppress the announcer. Clear the text for one frame before showing a repeated
    `seq`.
- **m2. Live regions mounted together with their text.** WCAG 4.1.3.
  - The `chainRefusal` region (`KitchenSheet.tsx:272-276`) and the palette hint's `role="status"`
    (`KitchenPalette.tsx:64`) appear with their text already inside. VoiceOver on iOS often does not speak live regions
    created this way.
  - The shape result "L mutfak" (`KitchenSheet.tsx:269`) is never announced.
  - **Fix:** use one persistent polite region under the picker that holds the shape and any refusal.
- **m3. The "Konum" stepper does not say which way it moves.**
  - "Konum −1 cm" and "Konum +5 cm" (`KitchenModuleSheet.tsx:26,32,156-162`) do not tell the user whether minus is left or
    right. The value "120 cm" gives no reference point.
  - **Fix:** use the screen sign (`screenStep`) for the labels: "1 cm sola", "5 cm sağa". Read the value as
    "Dizi başından 120 cm".
  - The keyboard ←/→ moves (`editorShortcuts.ts:54-60`) give no spoken feedback. Announce the new position through the
    announcer, debounced.
- **m4. The toolbar's disabled reason is only in `title`.**
  - `KitchenMemberToolbar.tsx:27-38`: `aria-label` overrides `title`, so "Köşe modülü yer değiştiremez" is never spoken
    and is never shown on touch.
  - **Fix:** add an sr-only element and reference it with `aria-describedby`.
- **m5. Group names are read twice.**
  - A visible `<p>`/`<h3>`/`<legend>` and a radiogroup `aria-label` carry the same text: `KitchenSheet.tsx:75-77,293-309,393-395`,
    `KitchenModuleSheet.tsx` h3 + `ChipRadios label`. VoiceOver reads "Buzdolabı, grup; Buzdolabı, radyo grubu".
  - **Fix:** give `ChipRadios` a `labelledBy` prop that points at the visible text. Inside a fieldset with one group, drop
    the group's own name.
- **m6. Width labels.**
  - The width chips are "60", "70" with no unit (`KitchenModuleSheet.tsx:124`), so they depend on the group name
    "Genişlik (cm)".
  - The stepper labels then read "Genişlik (cm) −1 cm", with the unit twice.
  - **Fix:** label the chips "60 cm" and use a stepper label without "(cm)".
- **m7. Plan picker meaning.** WCAG 1.3.1, 1.4.1 Use of Color, cognitive.
  - Unpicked walls have no number in the SVG, and picked walls show their chain order ("1"). The list says "1. Duvar 2",
    so sighted users cannot match list items to drawn walls (`KitchenPlanPicker.tsx:149-154` vs `:187-188`).
  - Doors and windows are told apart only by red and blue (`:164`), with no legend.
  - The screen-reader list leaves out doors, windows and no-go items, which change what fits.
  - **Fix:** draw the wall number on every wall and show chain order as "①" only in a separate badge. Add a small legend.
    Add "· kapı, pencere, kombi" to each list item's name.
- **m8. The sheet's close button and small targets.**
  - The X is named "Vazgeç" (`common.cancel`, `sheets/Sheet.tsx:58,78`), but it closes the sheet and keeps the draft. Use
    "Kapat" (`common.close`).
  - The X is 36 px (`Sheet.tsx:79`) and the palette's Vazgeç is 36 px (`KitchenPalette.tsx:67`). Both pass 2.5.8 (24 px)
    but miss the spec's 44 px rule for the WebView (§6.4).
- **m9. Esc order leaves out "Hedef seçin".**
  - With the target mode on, Esc closes the whole kitchen sheet (`editorShortcuts.ts:90`).
  - **Fix:** use the order drag → `kitchenInsert` → `kitchenModule` → kitchen sheet → selection.
- **m10. Turkish wording.**
  - "Hedef seçin … dokunun" uses the formal "siz" form; the rest of the tool uses the informal "sen" form ("dokun", "seç").
    Pick one form.
  - The "·" in accessible names may be read aloud as "orta nokta". Use commas in `aria-label` and plan-list names.
  - "Yanına modül ekle" only opens the palette. Say so in the name ("Yanına eklenecek modülü seç").
- **m11. Silent removal of a whole run.**
  - Sil on a run's last member removes the run and its partner corner (`kitchen.store.ts:872-880`) with no confirmation or
    announcement.
  - **Fix:** announce "{{n}} modül kaldırıldı · Geri almak için Ctrl+Z" / "Geri al", or confirm when more than one item goes.

## What already works (keep)

- `ChipRadios` (`KitchenControls.tsx`): real `radiogroup`/`radio` with `aria-checked` and a roving tabindex (one Tab stop).
  Arrow keys skip disabled chips. Each disabled chip has its reason both as visible text and through `aria-describedby`.
  Targets are 44 px.
- `Toggle`: native checkbox inside its `<label>`, 44 px row.
- Plan picker: the SVG is `aria-hidden`, and screen readers get a button list with `aria-pressed`, length and "mutfak var".
  This is the right pattern; extend it as in m7.
- The module sheet's Esc closes it before the kitchen sheet. `stopPropagation` on the wrapper plus the aria-modal guard
  keep the window shortcut out.
- Steppers are named groups with labelled −/+ buttons and a polite value. The cm field is a labelled `type=number` input.
- Selection changes are announced by the existing `EditorAnnouncements`, so a palette insert is spoken as "selected …".
- Motion: camera framing is instant under `prefers-reduced-motion` (`CameraRig.tsx:246`). The phone sheet offset uses
  `setViewOffset` with no animation. The ghost and the toast do not animate.
- Toolbar, palette, chips, steppers and target chips are 44 px. Icons are `aria-hidden` and buttons have Turkish names.

## Suggested order

B1 → M1/M2 (one change in `editorShortcuts.ts`) → M4/M5 (focus) → M3 → M6 (tokens) → M7 (needs the owner's decision on the
bridge) → Minor items in 05a4. Then run the VoiceOver checks on iOS WebView and macOS: create a kitchen, select the 3rd
module from the list, set its width to 70, move it +5, delete it, insert a filler at the run end.
