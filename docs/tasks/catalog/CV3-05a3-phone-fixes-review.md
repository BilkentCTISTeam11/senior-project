# CV3-05a3 phone-test fixes: code review

Commits reviewed: `93aca144` (kitchen UI) and `d38374ba` (run drag snap and perf). Branch `feature/cv3-01a`.
Read-only review; the parallel itemDims / KitchenPalette subscription / kitchen-runs spec fixes were ignored.

## Verdict

**Approve with minor changes. No Blocking and no Major findings.**

The freeze is keyed only on `runDrag`, which only `startRunDrag` sets, so free item drags are never frozen. Every exit
from a run drag (drop, refused drop, `cancelRunDrag`, pointercancel, lost capture, second finger) clears `runDrag` in a single
`set`, so the frozen subscribers always release with the final value. The snap is nearest-wins with strict `<`, applies only
to the drag, and cannot reach a gap below the 3 cm filler minimum. The remaining items below are hardening and polish.

## Checks run

| Check | Result |
|---|---|
| `packages/scene-engine`: `vitest run src/runs` | 16 files, 274 tests passed |
| `apps/web`: `vitest run src/editor` | 141 files passed; 1695 tests passed, 1 skipped |
| `apps/web`: `tsc -b --noEmit` | no errors |

Not run (out of scope): Playwright, phone test, fps measurement (the p10 33 vs 45 gate is not re-verified by this review).

## What I verified (no defect found)

- **Save / autosave.** `doSave` bails on `saveSkipped` (`dragging`), so a stale autosave timer firing mid-drag is a no-op. The
  effect keyed on frozen `dirty` / `lastChangeAt` re-arms when the drop (`write`) bumps `lastChangeAt` in the same `set` that
  clears `runDrag`. `beforeunload` reads `getState()`, not the frozen copy.
- **Undo.** The transient write never touches `past`; `endRunDrag` pushes `d.start` once via `write`. Undo/redo are refused while
  `runDrag` is set (editor.store.ts:4261, 4280).
- **Cost total.** `useCostSummary` releases with the final scene; `runLines` is a memoised lazy getter, so the first read after
  the drop computes once (the drop scene comes from the non-transient derive, so no stale hint is used).
- **Validation warnings.** Transient moves leave `validation` untouched; the drop's `write` sets it from `check(start, next)`;
  the refused-drop and cancel paths recompute it for `d.start`.
- **Room shell.** `MemoRoomShell` gets the pre-drag scene; the drop passes the final one. A run drag changes only kitchen
  items, which `RoomShell` does not read (walls, floor, ceiling, openings, baseboard).
- **Layout hint.** `RunPartsSelection` from the hinted layout (layout of the pre-pose scene) is equivalent to re-deriving: parts
  read `m.pose` and only fall back to `item.position` for members that are not derived (unchanged by poses).
- **Disclosure markup.** `hidden` on a div with no display utility removes the content from tab order and the accessibility
  tree; `aria-expanded` / `aria-controls` ids come from `useId`; the module notice live region (`kitchen-module-notice`) sits
  outside the groups, so it is never inside a collapsed group.

## Findings

### Minor

**m1. No fail-safe when the gesture host unmounts mid-drag; the freeze now makes a stuck drag louder.**
`apps/web/src/editor/three/useRunMemberGesture.ts:64-70` (unmount cleanup releases and disposes the press but does not call
`cancelRunDrag`); `apps/web/src/editor/useFrozenDuringRunDrag.ts:13`; `apps/web/src/editor/EditorShell.tsx:61`.
Scenario: a mouse user holds a run drag and the Canvas remounts (`Viewport.tsx` keys `<Canvas>` on `ortho`, so a switch to or
from TOP_DOWN via a keyboard shortcut or a second-device input remounts every R3F child). The window listeners are removed
but `runDrag` stays set. Before this commit that already blocked save and undo; now `EditorShell` / `EditorPage` hold the
pre-drag `store` snapshot forever, so sheets and buttons look dead.
Suggestion: in the cleanup effect, if `useEditorStore.getState().runDrag?.pointerId === press.current?.pointerId`, call
`cancelRunDrag()`. Add a hook test that cancel (not only the drop) releases the freeze.

**m2. Focus is lost after an insert/remove when the module list is collapsed.**
`apps/web/src/editor/KitchenSheet.tsx:171-180` with `apps/web/src/editor/KitchenModuleList.tsx` (`hidden={!open}`).
Scenario: the user collapses "Modüller (N)" with the new chevron, then removes a module. `kitchenFocus` queries
`[data-module-row="…"] button`; the element exists, so `row ?? root` picks it, but `.focus()` on a `display:none` element does
nothing and the fallback to the dialog root never runs. Focus drops to `<body>` (WCAG 2.4.3). Previously `<details open>`
could be collapsed the same way, but the row query then also failed silently, so this is not a new class of bug; the new
default-open `useState` just makes it easy to hit.
Suggestion: expand the list (lift `open` to the store or dispatch an event) before focusing, or fall back to the root when
`row.offsetParent === null`.

**m3. A drag that returns to its start offset records an undo step and marks the design dirty.**
`apps/web/src/editor/kitchen.store.ts:1192-1209` (`endRunDrag`). `s.scene === d.start` is the only no-change test, but any
move creates a new scene object. The magnet makes "away and back to the same edge" much more frequent (the module lands
exactly on its old offset), so a no-op gesture adds a `past` entry and triggers an autosave of an identical scene.
Suggestion: compare the dragged item's `runOffset` with `d.start` (within `EPS`) and treat equal as the `set(clear)` branch.

**m4. A refused transient write still advances `runDrag.offset` and clears `invalid`.**
`kitchen.store.ts:1187-1188`. If `commitRun` refuses for a reason other than `runDragCheck` (member/placement limit), the
scene stays put but `d.offset` becomes `snapped` and the outline turns valid. The next move back to the real position is then
"unchanged" and writes nothing, so the module can stay where the user did not leave it. Pre-existing in spirit, but the new
`!moved` early return makes it sticky. Suggestion: on `!written.ok`, set `invalid: true` and keep the old offset.

**m5. The snap only knows member edges, the fixed end, corner limits and the free wall end; obstacles are not magnets.**
`packages/scene-engine/src/runs/ops.ts:32-37`. A module dragged next to a door/window obstacle or a partner-run reserve can
still end 1-3 cm short of it without a magnet, and `RUN_GAP_OBSTACLE_SLACK` gaps can still raise RUN_GAP warnings (the same
class as the owner's 2 mm / 5 mm findings). Not a regression; note for the phone retest. Also the wall-end candidate is
offered blind: if the exact wall-end position collides with an obstacle in a sliver of at most 3 cm, the snapped position is
invalid while the unsnapped one would be valid (the module "sticks" red). Suggestion: skip a candidate whose
`runDragCheck` fails and try the next nearest.

**m6. The 3 cm threshold is float-fragile at exactly 3 cm.**
`ops.ts:44-47`: `d < distance - 1e-12` with `distance = threshold + 1e-12` is `d < 0.03` in effect. Neighbour edges are on a
0.1 mm grid while the drag is on a 1 cm grid, so an exactly-3.0 cm gap is rare, but the doc comment ("3 cm and more stays
possible") and `RUN_DRAG_SNAP === FILLER_RANGE[0]` couple two meanings. A scribe filler of exactly the minimum 3 cm cannot be
dragged to reliably (it snaps or not by rounding noise). Gaps below 3 cm are not fillers (a "shift" in RUN_GAP), so the
design intent holds. Suggestion: either document that drag fillers start at 4 cm on the grid, or snap to `< RUN_DRAG_SNAP - 5e-4`.

**m7. Close X duplicates Cancel and both are announced as "Kapat"/"İptal" with the sheet's own "Kapat".**
`apps/web/src/editor/KitchenPalette.tsx:90-104`. The X is labelled `common.close`, the same name as the sheet's close button,
but it only leaves target picking. A screen-reader user hears two "Kapat" buttons with different effects, and the e2e uses
`getByRole('button', { name: 'Kapat' }).first()` (apps/web/e2e/kitchen-editor.spec.ts:105, 191, 285, 347) so it is order
dependent. Suggestion: label the X with the cancel-picking text, or drop the redundant "İptal" text button.

**m8. Press feedback on the primary create button changes nothing visually but the scale.**
`KitchenSheet.tsx:500`: base `bg-emerald-600` with `PRESS_ON` (`active:bg-emerald-600`). Use `active:bg-emerald-700` for
that button (or make `PRESS_ON` darker than 600). Also confirm on the phone that `:active` fires on iOS Safari for these
buttons (it needs a touch listener on some iOS versions; the owner's retest will show).

**m9. Disclosure details.**
`KitchenControls.tsx:102-117`, `KitchenModuleSheet.tsx`. (a) The group heading is an `h3` and the inner section titles are
also `h3`: the nested headings should be `h4`. (b) The "Daha fazla" group renders (heading, empty body) when the payload has
no options; render it only when it has content. (c) `optionReasons` runs a preview `setModuleConfig` per option value on every
settle even while "More" is collapsed (cost only, pre-existing).

**m10. Test gaps.**
`useFrozenDuringRunDrag.test.tsx` covers only the drop; add cancel, and a free-drag (`dragging` without `runDrag`) case that
shows it is not frozen. `kitchen.store.test.ts` asserts that the hinted layout is reused but not that
`runPartsFor` with and without the hint returns deep-equal parts; add that equivalence test since the fixed-point claim is
asserted only by a comment (runs.ts:395-397).

## Answers to the review questions

- **Freezing keyed only on the run drag?** Yes: `state.runDrag` is set only by `startRunDrag`; free drags use `dragging` and
  stay live.
- **Stale after the drop?** No for save, dirty, autosave, undo, cost, shell and warnings (see "What I verified"). Cancel paths
  (pointercancel, lostpointercapture, second finger) all end in `cancelRunDrag` / `endRunDrag`, each clearing `runDrag` in one
  `set`. The one gap is an unmount without settle (m1).
- **3 cm snap vs scribe fillers?** Fillers start at 3 cm, so nothing legitimate is below the range. See m6 for the exact-3 cm
  edge and m5 for obstacle edges.
- **Jump across a neighbour?** No: candidates are the dragged module's own two edges against each neighbour edge, nearest wins
  within 3 cm, and an overlapping position is refused by `runDragCheck`. A neighbour narrower than 6 cm is the only theoretical
  case; the smallest module is far wider.
- **Non-90 degree corners?** The snap only consumes `cornerLimits`; the angle handling is `editLimits` / `cornerOffsets`
  (statuses `ok` and `angle`), unchanged. `preferMoving` swaps only the leg used for a `NONE` corner, so the limit is computed
  for the dragged module even when another member currently stands at that end; correct for the snap, and the member-sized limit
  is still enforced by the drop check.
- **Drop offset equals what the user saw?** Yes: `settle` flushes the pending frame before `endRunDrag`; the drop keeps the
  last valid scene, whose `runOffset` is the same `round4` value shown by the outline (but see m4 for the non-geometric refusal).
- **`moveRunDrag` single write / undo / restore.** One `set` per changed move (the test counts 1 write; 2 unchanged moves 0).
  `endRunDrag` restores `d.start` when the full check refuses; `cancelRunDrag` restores `d.start` and its validation. `dirty` is
  not restored on cancel or refusal (pre-existing; see m3 for the related no-op case).
- **A11y of the disclosures.** Hidden bodies are out of the tab order and tree; ids unique via `useId`; no live region inside a
  collapsed group. Regressions: m2 (focus), m7 (duplicate names), m9 (heading levels).

## Praise

Single-write drag, the lazy `runLines`, and the layout hint are small, well-commented, and tested for their invariants. The
`Disclosure` is a correct WAI-ARIA pattern with reduced-motion handling. Keeping `preferMoving` as an opt-in flag with its own
unit test avoided changing the other edit actions.

## As fixed

| Finding | Fix |
|---|---|
| m1 | `useRunMemberGesture` unmount cleanup calls `cancelRunDrag()` when the store's run drag belongs to this press's pointer, so the freeze always releases. |
| m2 | `KitchenSheet` focus: a target row inside a `[hidden]` (collapsed) list is skipped and the dialog root takes focus. The list is not auto-expanded. |
| m3 | `endRunDrag` compares the dragged item's `runOffset` with the start (within `EPS`); equal means restore the start scene, no undo step, no dirty flag, `{ ok: true, changed: false }`. Test added; the older "away and back" test now expects `changed: false`. |
| m4 | `moveRunDrag`: a refused `commitRun` sets `invalid: true` and keeps the old `d.offset`. Test covers the geometric refusal (the limit refusals share the branch). |
| m5 | **Not done.** Obstacle edges as magnets and "try the next candidate if `runDragCheck` fails" change the snap contract (candidates would need the obstacle list and a per-candidate check inside `snapAlongRun`, which is pure layout today) and need their own phone retest. Left for a separate spec; the symptom is a red outline in a sliver of at most 3 cm. |
| m6 | `snapAlongRun` range is inclusive with a 1e-6 m tolerance (a gap of exactly 3 cm snaps). Engine test added. |
| m7 | The target-bar X (still 44 px) is named "Hedef seçmeyi kapat" / "Stop picking a place" (`editor.kitchen.palette.closeTargets`); "İptal" stays. The e2e selector for the sheet close is now `{ name: 'Kapat', exact: true }.first()` (the sheet has a second exact "Kapat"; the sheet close comes first). |
| m8 | The create button adds `active:bg-emerald-700` (twMerge overrides `PRESS_ON`'s 600). iOS `:active` still to be confirmed on the phone. |
| m9 | Inner section titles are `h4`; the "Daha fazla" group renders only when it has an option or a look kind. (c), the preview cost while collapsed, is unchanged (pre-existing). |
| m10 | Tests: frozen hook releases on cancel and does not freeze a free drag; `runPartsFor` with the hinted layout equals a fresh derivation; inclusive snap; m3 and m4 store tests. |
