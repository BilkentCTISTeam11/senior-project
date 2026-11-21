# CV3-05a5b web/editor + code review

Reviewer: independent web/editor code reviewer, 2026-11-07, read-only. Branch `feature/cv3-01a`, commits `92ae6288`, `20fa27a1`, `84558d19`. Spec: CV3-05a5-catalog-picker.md rev 2 and CV3-05a5-architect-review.md (M1/M2). Accessibility is left to the parallel auditor.

Checks run: `vitest run src/editor` in apps/web: 143 files passed, 1719 passed, 1 skipped, 0 failed. `tsc -b --noEmit` in apps/web: exit 0, no errors. Playwright not run (instructed).

## Verdict: APPROVE WITH CHANGES

The refactor is behaviour-preserving, and the delta maths is sound for uniform scope. One Major finding is a real functional bug in the stacked-sheet integration: the picker target goes stale when the module sheet retargets or closes. It should be fixed before 05a5c. There is no Blocking finding and no data-safety problem.

## Blocking
None.

## Major

**M1. The picker keeps acting on a stale module after the module sheet retargets or closes.**
- Where: `KitchenOptionPicker.tsx:61-65` (the only guard is `moduleGone`), with `KitchenModuleSheet.tsx:93-99` and `EditorShell.tsx` (the picker renders on `store.kitchenPicker` alone).
- Mechanism: the module sheet follows the selection. `kitchenModule` is set to the newly selected run member, or to null when the selection clears. `Sheet` for a stacked picker keeps "the 3D view usable (a tap on another module retargets the sheet)". The picker's `target.moduleId` is frozen at open time. `moduleGone` only fires when the module is deleted, not when it is merely deselected.
- Failure scenario 1: Module sheet for A, open Kapak (scope "Bu modül"). Tap module B in the 3D view. The module sheet underneath now shows B, but the picker's header still says "Bu modül", and a tap on a card writes to A. The user sees B's sheet and changes A.
- Failure scenario 2: Tap empty floor. `openKitchenModule(null)` closes the module sheet but `kitchenPicker` stays non-null. The picker is left orphaned with a module scope and no parent. It is still modal, and focus return goes to a disconnected opener.
- The same applies to a removed run in run scope: `scopesOf` still offers "Bu dizi", `applyLook` runs on a missing run id and is a no-op, and the picker announces "uygulandı" for a change that did not happen.
- Fix: in the picker (or the store), close it when `kitchenModule !== target.moduleId` for module-opened targets, and when `target.runId` no longer exists in `scene.kitchenRuns`. Add a test for "select another module while the picker is open" and "deselect".

## minor

**m1. Mixed baseline: the baseline option shows "Dahil" although it changes the total.** `kitchenPickerData.ts:112-120` prices a mixed scope against a hypothetical scene with every member set to the mode (`baseScene`). This follows the spec ("relative to the most common value"). But in a mixed scope, tapping the mode option itself shows "Dahil" and announces "uygulandı, Dahil" while the real total moves, possibly by a lot. Consider showing the delta of the mode option against the actual scene (so the card that unifies the scope shows its real change), or add a hint line "Karışık: farklar en yaygın seçime göre". The same hole exists when some members have `undefined` for the kind: `mixed` is false but not all members equal `value`.

**m2. Cache key omits the inputs other than the scene.** `kitchenPickerData.ts:94, 104-121`. The `WeakMap` is keyed by scene identity only. `templates`, `room`, `products`, `customFurnitureBaseline` and the card are not in the key. The kitchen catalogue palette merges into `templates` on Mutfak entry, with no scene change. A delta computed before the merge would survive it for that scene object. Low probability because the picker opens after load, but a defensive fix is cheap: key the WeakMap value by `templates` identity (store `{templates, map}`), or drop the cache when `templates` or `customFurnitureBaseline` change. Transient run-drag scenes are safe: the picker reads `useFrozenDuringRunDrag`, so drag frames never reach `optionDeltas`. The scene-keyed `WeakMap` also means no stale entries after a choice (the scene object changes).

**m3. The tier cache can mask a per-option refusal.** `kitchenPickerData.ts:118-130`. Cache hits are returned by tier, so if option X1 (tier 1) was computed and option X2 (tier 1) is refused by a module (`previewScene` null), X2 shows X1's delta and is not disabled. Today refusals come only from `configuredItemProblem` on unresolvable configs, which does not depend on the option id within one line, so this is latent. Add a one-line comment or check refusal separately if per-option refusals ever appear.

**m4. `displayTry` rounds half away asymmetrically.** `kitchenPrice.ts:27-29`. `Math.round(-0.5)` is `-0` and `Math.round(0.5)` is `1`, so +₺25 shows "+₺50" but −₺25 shows "Dahil". Use sign-symmetric rounding (`Math.sign(x) * Math.round(Math.abs(x))`). It affects only the 25-lira boundary, but a reversible pair of choices should show equal and opposite figures. Also: a delta under ₺25 displays "Dahil" while being non-zero. This is by design and consistent with the shown total, but the spec should say it.

**m5. Esc order differs from the written order.** `editorShortcuts.ts:96-107`. The spec's order is drag, target ("Hedef seçin"), picker, module sheet, kitchen sheet. The code closes the picker before `kitchenInsert`. The picker is stacked modal over the sheet that hosts the target mode, so picker-first is the more sensible behaviour, but it is a deviation. Update the spec line (and the comment at `:104`) rather than the code. Inside the dialog the wrapper's `onKeyDown` stops propagation, so a double handling does not happen.

**m6. Lazy chunk has no error boundary.** `EditorShell.tsx` (`Suspense fallback={null}`). If the chunk fails to load (offline, stale deploy), React rethrows from `lazy` to the nearest boundary, which may be the whole editor. This matches the existing lazy `CostSheet` pattern, so it is not a regression, but a failing picker chunk is more likely to be hit mid-session. At minimum, confirm a boundary exists above the shell. The empty fallback also gives no feedback on a slow chunk; the row could show a pressed or busy state.

**m7. `lineOptionsFor` for rows without a run or module ignores the scene.** `kitchenPickerData.ts:136-143`. In the kitchen sheet's modules step (`scope: 'kitchen'`, no `runId`), options come from `kitchenCatalog.lineId`. If the catalogue state is `idle` or `lineId` is null (design re-opened, catalogue not yet loaded), the row shows "—" and the picker shows "unavailable" although the scene has run members whose line is known. Falling back to the first run member's line would be more robust.

**m8. Orphaned i18n key.** `editor.kitchen.module.sameAsRun` is no longer used (replaced by `picker.sameAsRun`). Remove it from tr/en, or keep it if other surfaces use it.

**m9. Tests do not cover the M1 scenarios.** There is no test for selection change with the picker open, or for undo while the picker is open (the removed-module path via `moduleGone` is not tested either, as far as I can see). The Playwright test pins `past.length` to 2 with a magic number; use a relative check (before + 1) so a changed setup does not break it.

## Answers to the focus points

**1. Refactor behaviour-preserving: yes.** Compared old `setLook`/`setRunParts` against `applyLook`/`applyRunParts`. Line for line the logic is identical:
- Same skip rules: a slotted guest or a member without `config` returns early without counting; a missing template or revision counts in `skipped`; a refusal from `reconfigure` counts in `skipped`.
- Same plinth and cornice follow-front rule, the same `same` shortcut returning the identical scene object (so no undo entry and no dirty flag for a no-op), and the same `changed` flag in `applyRunParts`.
- `commitRun` is untouched. Undo entries, dirty flag, notices and `lookSkipped` all stay in the store: the `skipped` counter is set from the reducer's return inside the same callback.
- The only reads that moved are `runIdsOf(scene…)` (now from the `scene` that `commitRun` passes, formerly `e.scene` outside) and `templates` (now `e.templates` passed in, identical object). Both are the same scene and catalogue when the callback runs once. `reconfigured` in the store now delegates to `reconfigure`; `isRefusal`, `modeOf`, `round4`, `LOOK_KINDS` moved without change.
- The golden test checks that the store output equals the reducer output with a slotted guest and an unresolvable module.

**2. Delta correctness.**
- Uniform scope: delta is `price(reducer output) − price(scene)` from the same reducer the store commits, and the test pins that it equals the real change for front, handle, carcass, worktop and module scope. `setModuleConfig` and `applyModuleLook` share `reconfigure`, and neither follows the plinth colour, so they agree.
- Mixed baseline: spec-conformant (relative to the mode), see m1.
- Cache: per scene object, per `(scope, kind, baseline value, tier)` and per base; safe with run-drag (frozen selector) and invalidated by any new scene object. See m2 and m3 for the inputs missing from the key.
- Rounding and KDV: sums stay in kuruş; `displayTry` applies ×1.20 and the step once, at display, to the final figure only. `scopedTotal` computes low/high from the mid and then rounds each with KDV once. No double KDV. See m4 for the rounding symmetry.
- "Diziyle aynı": a card whose id is the run's most common value, applied through `setModuleConfig` for this module only (not a stored inheritance). Its delta is priced through `applyModuleLook` against the module's own baseline, so it is right. It is hidden when it equals the module's current value or when the option is hidden in the line.

**3. Scope semantics.**
- Kitchen and run scope go through `setLook`, which overwrites every member of the scope including modules with a per-module override. This matches the spec ("Tüm mutfak / Bu dizi" apply to the scope; the module scope is the override). The override is lost without confirmation, but one undo step restores it. The scope is visible and the baseline reads "Karışık" when overrides exist. Consider noting in the announcement how many modules changed.
- Worktop is per run: `applyRunParts` sets `{ finish }` on each BASE run in scope; WALL runs are skipped (the cornice is not touched). The baseline for worktop considers only BASE runs. The worktop picker never offers module scope. Correct.

**4. Store and sheet integration.**
- Stacked sheet, snap (`stackedSnap` defaults to half), `inert` on the lower dialogs and focus return: reused unchanged from `Sheet`; focus return goes to the opener row captured at mount, which works with the lazy chunk because the opener is still active when the chunk resolves.
- Esc order: fine except m5. Picker state is cleared when the kitchen sheet closes (`editor.store.ts` openSheet patch) and on load.
- Picker stays open after a choice, one undo step per choice (`commitRun` once; `setKitchenDraft` for the draft).
- Selection/module changes and undo while open: see M1; undo re-renders from the new scene and `moduleGone` closes on a removed module, but a removed run or a retargeted module is not handled.

**5. Perf.** No price evaluation is on a hot path. Rows (`KitchenLookRow`) only call `baselineOf` (cheap, no pricing) on the frozen scene. `EditorShell` only gains a conditional lazy mount. `countedPrice` and `optionDeltas` run only inside the open picker, per settled scene, at most one base plus one evaluation per distinct tier plus the total. The render-count test covers the drag.

**6. Deviations the implementer listed.**
- Draft mode shows no prices: acceptable. The draft has no scene in the store, and the spec prices scene diffs. A preview price in the setup step could come later; say so in the spec.
- Arrows move focus only: justified, because a selection here is an undoable store write, so select-on-arrow would flood the history. Accessibility auditor to confirm the radio semantics.
- Per-option refusal (disabled with a reason, focusable): good, except the tier cache note in m3.
- Prices unconditional: they appear wherever `customFurnitureEnabled` and the picker are present. The spec's legal gate is "flag-on in production"; as long as `customFurnitureEnabled` is that flag, this is consistent. Confirm that no production flag defaults on before the legal sentence is approved.

**7. Old-client and data safety.** Only existing config fields are written: `frontFinish`, `handle`, `carcass` on `PlacedItemConfig`, `templateRev` through `reconfigure`, and `KitchenRun.worktop.finish`, as before. No new field is written to a scene, no migration is needed, and no estimate is stored. Capability handling is unchanged (`custom-furniture-v1/v2`).

## Praise
- Extracting the reducers so the displayed price is the price of the exact scene the action writes is the right answer to M1, and the golden kitchen (slotted guest plus an unresolvable module) makes the test meaningful rather than trivial.
- Pricing by distinct tier with a per-scene `WeakMap` is simple and cheap, and the render-count test for the drag case is exactly what the architect asked for.
- Keeping rounding and KDV at the display edge is clean; the Playwright test that compares the shown delta with the real price is a good guard.

## As fixed (2026-11-07)

- **M1** fixed. The picker closes when `kitchenModule` no longer equals its module (retarget, deselect), when the module is gone, or when its run no longer exists (`stale` selector in `KitchenOptionPicker`). A choice that writes nothing says "Değişiklik yok." and never "uygulandı". `applyLook` now reports a no-op as the identical scene (the plinth `map` always built a new array, which had made "choose the current option" an empty undo step). Tests: retarget, deselect, `removeRun` then undo, no-op.
- **m1** fixed. A member without a value next to members with one makes the scope "Karışık". A visible hint line explains that, in a mixed scope, deltas are against the most common option.
- **m2** fixed. The cache entry is keyed by the scene and by `templates`, `room`, `products`, `customFurnitureBaseline` and the card. Test: a re-merged catalogue recomputes.
- **m3** fixed. The refusal is checked per option before the tier cache is read.
- **m4** fixed. `displayTry` rounds sign-symmetrically. The sub-₺25 "Dahil" rule stays by design.
- **m5** fixed. The Esc order in CV3-05a5 §3.5 now reads: drag, option picker, "Hedef seçin", module sheet, kitchen sheet, selection. A rev note was added, and the comment in `editorShortcuts.ts` is updated.
- **m6** fixed. `PickerBoundary` closes the picker if the lazy chunk fails; the editor stays up.
- **m7** fixed. `lineOptionsFor` uses the line of the scene's first run member when there is no module or run, before the catalogue line.
- **m8** fixed. The `editor.kitchen.module.sameAsRun` key was removed from tr and en.
- **m9** fixed. Tests cover the M1 scenarios. The Playwright test uses a relative `past.length`.
- **Not changed:** the draft-mode and legal-gate notes (no code needed).
