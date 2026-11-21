# CV3-05a6 — Phone round 3 fixes (rev 1, 2026-11-10)

Owner iPhone round 3 on 8d2339e4: magnet passes; the rest passes except the four items below.

## Findings (owner words, condensed)

| # | Finding | Branch-related |
|---|---|---|
| F1 | "x butonu mutfak ürünlerinde yok" — a selected kitchen module's floating toolbar has no deselect X; ordinary items have one (`ShellSelectionToolbar` `deselect`). | yes |
| F2 | "modül katalogunda bitti butonuna gerek yok" — the module picker's "Bitti" button is redundant with the sheet X. | yes |
| F3 | "+ seçiliyken yapıyorsam burada replace olması gerekir; ekleme dışarıdaki + ile" — the selected module's toolbar "+" inserts a new module; with a module selected it must replace that module. Adding stays on the kitchen sheet's "Modül ekle" (which already asks for a target). | yes |
| F4 | "mutfak değil de custom design tarzı bir şey" — the editor menu entry "Mutfak" (under Özelleştir) should be named for custom design in general, not only kitchens. | yes |

## Changes

### F1 — deselect X on the kitchen member toolbar
- `apps/web/src/editor/KitchenMemberToolbar.tsx`: add the same deselect control as `ShellSelectionToolbar.tsx` (label
  `editor.shell.deselect`, X icon, `announceShell('editor.shell.deselected')`, focus moves to the same stable control
  that ShellSelectionToolbar uses). Last in the toolbar. Reuse — extract a shared `DeselectButton` if the two copies
  would otherwise be identical; do not change ShellSelectionToolbar behaviour.

### F2 — no "Bitti" in the module picker
- `KitchenModulePicker.tsx`: remove the `kitchen-module-done` button. The sheet X ("Kapat") and Esc remain the close
  paths. The option picker's "Bitti" (`kitchen-picker-done`) stays (not reported).
- Update tests that click `kitchen-module-done` to use the sheet X.

### F3 — toolbar "+" becomes "Değiştir" (replace)
- Toolbar button: icon `Replace` (lucide) or `RefreshCw`, label `editor.kitchen.module.replace` = "Değiştir".
  It opens the module picker in **replace mode** for the selected module. No insert from the toolbar any more.
- Store: `openKitchenModulePicker(open: boolean)` gains an optional mode: `{ replaceId: string } | null`
  (e.g. `kitchenModuleReplaceId: string | null` beside `kitchenModulePicker`). Opening from "Modül ekle" clears it.
- Picker in replace mode:
  - Title "Modülü değiştir"; the tab opens on the selected module's kind (Alt/Üst/Boy/Köşe/Dolgu).
  - Card tap calls the existing `changeModuleTemplate(replaceId, productId)` (same reducer as "Türünü değiştir" in the
    module sheet; one undo step), closes the picker, announces "{name} ile değiştirildi". The module keeps its run
    position; width follows `changeModuleTemplate`'s existing rule.
  - Cards that `changeModuleTemplate` would refuse (kind/run mismatch, does not fit) are shown unavailable with the
    reason, using the existing refusal text — compute availability with the same check the reducer uses (dry run),
    not a second rule.
  - The current module's own card is marked "Seçili" and is a no-op.
  - Price on cards: the card's own estimate (unchanged); no delta in this task.
- "Türünü değiştir" in the module sheet may switch to opening this replace picker (follow-up already listed in
  CV3-05a5); do it here only if it is a direct reuse — otherwise leave it.
- Kitchen sheet "Modül ekle" is unchanged (add with target step).

### F4 — menu entry name
- `tr.json` `editor.kitchen.entry`: "Mutfak" → "Özel tasarım"; `en.json` likewise "Custom design". Icon: `PencilRuler`
  (lucide) instead of `ChefHat`. The sheet title stays "Mutfak" (it is the kitchen tool); the menu entry is the
  umbrella that later lists other custom types (see CV3-CD research). The Mutfak catalogue-branch card
  "Mutfak tasarla" stays.

## Tests
- Unit/UI: toolbar has X and "Değiştir", no "+"; X clears selection and announces; replace mode tap calls
  `changeModuleTemplate` once and closes; refused card shows reason; own card "Seçili"; module picker has no "Bitti".
- Playwright kitchen spec: update steps using toolbar "+" and `kitchen-module-done`; add one replace step.
- a11y: vitest-axe on the replace-mode picker.

## Out of scope
The broader "custom design" hub (wardrobes, wall panelling, TV units…) — separate research/plan doc.

## Rev 2 (2026-11-10) — architect review accepted in full
All findings in `CV3-05a6-architect-review.md` (B1–B3, S1–S9, nits) are accepted and override rev 1 where they differ:
replace-mode availability via `changeModuleTemplate(id, pid, {preview:true})` (dryRun), line from the member's own
template (+ reducer refuses a cross-line template), store `openKitchenModulePicker(open, replaceId?)` +
`kitchenModuleReplaceId`, shared `ToolbarButton`/`DeselectButton` files, icon `Repeat2` + key `editor.replace`,
picker closes when the replace target or selection changes. Correction to rev 1: "Modül ekle" with a module selected
inserts after it (no target step); only without a selection does it ask for a target.
