# CV3-05a1b — code review (store and run-action channel)

Commit `befb62f2` on `feature/cv3-01a`. Reviewed against [CV3-05a-kitchen-editor-ux.md](CV3-05a-kitchen-editor-ux.md)
rev 2.1 (§5.1–§5.3, §5.2 table, ADR-05a-1, "As implemented (05a1a)"), [CV3-05a-architect-review.md](CV3-05a-architect-review.md)
and [CV3-05a1a-code-review.md](CV3-05a1a-code-review.md). Reviewer: independent code-review sub-agent, 2026-11-04.

## Verdict

**Approve with changes.** There are no Blocking findings. Fix the three Majors before 05a3 and 05a4 expose module
editing and run deletion in the UI. The Minors can go into the 05a2/05a3 fix rounds.

The channel is well built:
- `commitRun` keeps the server's engine and baselines. The parity test checks this against `validateScene` with the
  server's baselines.
- One action is one undo step, and `expectOneStep` checks the exact history entry plus undo and redo.
- A refusal leaves the scene and history untouched.
- The drag protocol stays transient: no history, no validation, no save. It drops at the last valid position and
  reverts on a new BLOCK.
- The read-only fallbacks return refusals, not `undefined`.
- The flag-off text is unchanged.

The tests are mostly hand-computed layouts (`onWall` strings, K2 vectors), not tautologies.

## Checks run (read-only)

| Check | Result |
|---|---|
| `scene-schema` + `scene-engine` dist rebuilt | ok |
| `apps/web` vitest | 125 files, 1215 passed, 1 skipped |
| `scene-engine` vitest | 61 files, 1055 passed |
| `@keyif/web` typecheck (incl. e2e tsconfig), `@keyif/scene-engine` typecheck | ok |
| eslint `apps/web/src/editor` + `packages/scene-engine/src/runs`, `--max-warnings 0` | ok |

No servers, e2e, DB or edits.

## Major

**MJ1 — `resizeModule` (narrower) and `changeModuleTemplate` pull a chain that ends at a wall off it. This is the R-mn1
defect, which the commit fixed only for `removeModule` and `setCorner`.**
- **Where:** `kitchen.store.ts:392-401` (`widthOffsets`, narrower branch). `changeModuleTemplate` reaches it through
  `kitchen.store.ts:621`.
- **Scenario:** the default K2 plan. P (w3, fixed end at the corner) is `F5 | 45 | drawer 60 | 40` up to the joiner
  reserve. Narrow the drawer 60 → 50:
  - the 45 and the F5 scribe move 10 cm toward the corner;
  - the F5 ends up floating 10 cm off the wall, and a bare stretch opens at the wall end.
- **Why it matters:** the run has no corner at that end, so `fillRun` cannot repair it: `planRunFill` never grows an
  open far end (`plan.ts`, `T1 = maxT1`). There is no warning either, because the stretch lies beyond the extent.
  - `removeModule` already has the right rule (`anchored`, `kitchen.store.ts:647-650`): when the chain beyond reaches
    the far limit, it stays and the gap stays internal.
- **Fix:**
  - in the narrower branch, compute the same `anchored` test. When the chain beyond the member reaches
    `min(wallLength − inset, editLimits.free)` within `FILLER_MIN`, return no offsets. The freed gap is then internal,
    and `fillRun` or an insert can take it.
  - Extract the test into one helper and use it in both places.
  - Add a P-run test: drawer 60 → 50 keeps `F5 [0, 0.05]`.

**MJ2 — `setCorner` silently deletes items standing on or built into the replaced corner module. It also leaves their
light-fixture entries dangling. `removeModule` and `removeRun` leave the same dangling references.**
- **Where:**
  - `kitchen.store.ts:757` (`withoutItems`, `:978-992`);
  - `kitchen.store.ts:652-654` (`removalPlan(...).scene`);
  - `kitchen.store.ts:889`, `:995-999` (`removalPlanAll`).
- **Scenario:**
  - The user puts a lamp (a SURFACE item with `parentItemId` = the L corner module) on the corner worktop, then picks
    "Kör köşe". The L module gets a new id, and the lamp goes with no confirm and no notice. The generic delete asks
    first in this case (runs review m4/m5, `requestRemoveItem`).
  - In all three actions, `scene.lighting.fixtures[]` and `lighting.fixtureItemId` keep the deleted ids.
    `capturedEdits[].replacedByItemId` is not cleared either, and neither is `hoveredItemId`. Generic `removeItem`
    clears all of these (`editor.store.ts:2628-2657`).
- **Why it matters:**
  - user content disappears silently on a run setting;
  - the dangling references are saved for good, since the schema does not check them.
- **Fix:**
  - Factor `removeItem`'s clean-up into one pure helper, `withoutItemsClean(scene, removedIds)`. Use it in
    `removeItem`, `removeModule`, `removeRun` and `setCorner`.
  - In `setCorner`, either keep SURFACE guests by re-parenting them to the new corner module (same vertex, similar
    worktop), or return `removedGuests` in the result so 05a4 can confirm first, as the generic delete does.
  - Test: an L → BLIND change with a lamp on the L module.

**MJ3 — `removeRun`, and `removeModule` of a run's last member, are refused when the partner keeps a corner module
(`CORNER_MODULE_MISPLACED`). The user hits a dead end with a raw BLOCK text.**
- **Where:**
  - `kitchen.store.ts:883-905`;
  - `kitchen.store.ts:639-661` (both variants refused);
  - the test pins it at `kitchen.store.test.ts:490-500`. The implementer flagged it "for 05a2/05a3".
- **Scenario:** K2. Delete the P wall run (or its last wall unit). Q keeps `WC60` at the vertex, and the action is
  refused. The only way out is a two-step workaround: first set the corner to NONE, then delete.
- **Fix (decide before 05a4 exposes "delete run"):**
  - Make `removeRun` and the last-member removal one step that also clears the partner's corner at that vertex. Remove
    its corner module through the same path as `setCorner(…, NONE)`. With R-mn1, the freed span is filled, or left
    open when it is an open end now.
  - Or at minimum, refuse with a dedicated key, for example `editor.kitchen.refuse.cornerFirst`, that names the
    corner. Do not refuse with the issue text.
  - The spec's §5.2 row for `removeRun` should say which one was chosen.

## Minor

**mn1 — `removeModule` with a gap beyond the deleted module pulls a later wall-anchored group off its wall.**
- **Where:** `kitchen.store.ts:648-650`, together with `removeFromRun` (`runs/ops.ts:100-107`). `removeFromRun` shifts
  **every** member beyond the deleted one, while `anchored` looks only at the contiguous chain.
- **Scenario:** `[x | m | panel]` (gap) `[… | F4 at the wall]` in one run. Here `reach` is the panel and the run is
  not anchored, so `close: true` also moves the far group and its scribe off the wall.
  - The 4.20 m window test is only saved because the window refuses the move; a user-made gap would not refuse it.
- **Fix:** close only the contiguous chain (as `widthOffsets` does), or apply `anchored` to the last group.

**mn2 — An undo after a refused stepper chain undoes two steps.**
- **Where:** `editor.store.ts:3022-3026`.
- **Scenario:**
  - `flushRunSteps()` is refused: the transient presses carry no parity check, so a press can add, for example, a
    `CORNER_COLLISION`.
  - The flush reverts to `pending.start`. `undo` then also pops the previous action, so one Ctrl+Z reverts the chain
    and an earlier edit.
- **Fix:** in `undo`/`redo`, return when `flushRunSteps()` returns `ok: false`.

**mn3 — Undo or redo during a run drag turns into a new edit.**
- **Where:** `undo`/`redo` do not look at `runDrag`.
- **Scenario:** Ctrl+Z while the mouse is held (desktop). The scene becomes `prev`, then `endRunDrag` writes `prev` as
  a new step from `d.start` and clears `future`. The drag position is lost, and the history no longer matches.
- **Fix:** `undo`/`redo` either return while `get().dragging`, or call `cancelRunDrag()` first.

**mn4 — A pending stepper chain is not flushed when a generic drag starts. It can then be flushed, or reverted, in the
middle of that drag.**
- **Where:** `setDragging(true)` (`editor.store.ts:1959-1972`); the generic `commit` flushes only non-transient commits
  (`:2027-2028`).
- **Scenario:** a stepper press, then within 600 ms a free item is dragged.
  - The timer's flush checks a scene that contains the half-dragged free item.
  - A refusal resets the scene to `pending.start` under the pointer.
  - On success, the history ends up as `[pending.start, transient]`.
- **Fix:** call `flushRunSteps()` in `setDragging(true)` (and `startRunDrag` already does).

**mn5 — Keyed per-member issues hide a newly blocking member behind a pre-existing one.**
- **Where:** `kitchen.ts:84-88`, together with `runs/issues.ts:64`, `:75`, `:81`.
- **Scenario:** a door added after the plan already conflicts with member A (`RUN_OPENING_CONFLICT|run|door:door`).
  `setCorner` with Δ > 0 then ripples member B into the same door. The identity is unchanged, so the parity check does
  not refuse it.
  - `insert`/`swap`/`resize`/`remove` catch this through `obstacleRefusal`, and drags through `runDragCheck`.
    `setCorner`'s offsets have no obstacle check.
- **Effect:** the save already fails on the pre-existing BLOCK, so this only makes the state worse.
- **Fix (either):**
  - for `RUN_OPENING_CONFLICT` and `WALL_UNIT_OVER_WINDOW`, add the item id to the identity (they are already one
    issue per member);
  - or run `obstacleRefusal` on both runs in `setCorner`.

**mn6 — `transient: true` is a public bypass.**
- **Where:**
  - `commitRun(…, { transient: true })` and `moveModule(id, t, { transient: true })` (`kitchen.store.ts:537`) write a
    scene with no parity check and no `runDragCheck`;
  - nothing flushes it except a later drag drop.
- **Effect:** nothing in the UI uses them yet: the drag uses `commitRun` internally. A 05a3 caller could leave an
  unchecked scene for autosave.
- **Fix:** refuse `transient` unless `runDrag` or `runSteps` is active, or make it internal (drop the `transient` option
  from `moveModule`).

**mn7 — `loadKitchenCatalog` has no guard against a design switch.**
- **Where:** `kitchen.store.ts:451-475`.
- **Scenario:** `load()` of another design while the fetch is in flight. The response merges its products and templates
  into the new design and sets `ready`, but `load` had reset the status to `idle`.
- **Fix:** capture `designId` (or a load sequence) before the `await`, and drop the result when it changed. Also
  de-duplicate concurrent calls while `status === 'loading'`.

**mn8 — The generic delete still bypasses the channel with the flag on.**
- **Where:** `PlacedItemMesh.tsx:351`, which goes `requestRemoveItem` → `removeItem` → `commit`. Deletion is allowed by
  `changesRunContent`.
- **Effect:** a member deleted from the toolbar gets no close-up and no parity check. This is the MJ3 case: a stranded
  corner module is left as a BLOCK, and only the save shows it.
- **Fix:** with `runEditingEnabled()`, route a member's delete (toolbar and the 05a3 Delete key) to `removeModule`.
  - Record in §6.2 that 05a3 owns the routing, if it is deferred.

**mn9 — `reattachRun` keeps `run.corners`.**
- **Where:** `kitchen.store.ts:880`.
- **Effect:** reattaching to a wall that is no longer next to the partner gives a new `CORNER_MISMATCH` (`not-adjacent`).
  The whole repair is then refused, although the run itself fits.
- **Question:** is that intended?
- **Possible fix:** drop the corner entries (both sides) that do not meet the new wall's vertex.

**mn10 — `addEndPanels` with every panel skipped returns `refuse.nothing` and drops the reasons.**
- **Where:** `kitchen.store.ts:824-828`.
- **Fix:** return the `panelSkipped` warnings with the refusal (or as `ok: true, changed: false, warnings`), so the
  sheet can say why.

## Nits

- `lookSkipped` counts only members whose reconfiguration failed. The doc on `kitchen.ts:46` says "members whose
  template does not take the finish", and those are not counted (`kitchen.store.ts:677-678`). Align the doc or the
  count; the spec wording ("Skipped members are counted") fits either.
- `removeModule` validates the closed variant twice (`check` at `:659`, then again in `commitRun`): `check` derives a
  new object, so the memo misses. Pass the checked result through, or memoise by the mutated input.
- `buildRunMember` runs `layoutRuns` once per new member (`buildPlacedItem.ts:133`). That is fine for 60 members, but
  callers could pass a frame instead.
- `write()` does not clear `hoveredItemId` for removed items.
- `moveItem` calls `runLockNotice` twice (`editor.store.ts:2408-2409`).

## Focus answers

**`commitRun` parity.**
- It uses the same engine (`validateEditorScene` → `validateScene` with `withGeometry(customBaseline)`, templates and
  the editor's `runParts`), walkway included.
- The limits are design-wide 60 and 8 runs, refused only when the count grows (the C1 downgrade rule).
- The quota is `placementCount(next) > limit && > placementCount(start)`. Run-creating actions always grow the count,
  so this matches the server's absolute 403 for every action that passes `limit`.

**BLOCK identity.**
- A genuinely new BLOCK slips through only in the keyed per-member case (mn5).
- An unchanged design is never refused: `mutated === start` short-circuits, and identities are stable under re-derive.
- An action that only moves which member sits inside a pre-existing door is refused by `obstacleRefusal`. That is
  stricter than "a pre-existing BLOCK never refuses", but acceptable: it never allows worse.

**Action writes vs §5.2.**
- Consistent, except MJ1 (narrower), MJ3 (`removeRun`) and `setCorner`'s guests (MJ2).
- `setCorner`:
  - `cornerChangePlan` → remove, offsets, widths at the current revision, reciprocal links (P.end = Q, Q.start = P,
    matching the engine's `runs[1]` = Q convention);
  - a new corner member with a new id, at the role's `width.min` (the planner's size);
  - blind side from the owner;
  - freed spans filled with `planRunFill` in the same step.
- `fillRun`: implementation note 1 is sound. It fills only up to the last member unless a corner closes the far end, so
  a solo fridge gap is never filled. The cost is that a removed wall scribe cannot be refilled; that is acceptable once
  MJ1/mn1 stop the actions from creating that state.
- `setLook`: one parity-checked step, so all or nothing for parity. Per member, a reconfigure failure is skipped and
  counted. Plinth and cornice follow the run's old front mode.

**Drag protocol.**
- Correct:
  - start (flushes steppers, builds the layout, limits and obstacles once);
  - move (1 cm quantise, 5 cm snap, `runDragCheck`, transient write only on change, red state without a write);
  - end (pointer filter, full check against `d.start`, revert with the reason);
  - cancel;
  - `setDragging(false)` and `cancelDrag` route to it;
  - `doSave` returns while dragging and flushes steppers first.
- The per-move pointer filter and the once-per-frame throttle are left to the 05a3 caller. Note that in 05a3.
- See mn3 and mn4.

**Locks.**
- `runLockNotice` is used at the store guards and in the toolbar, the Draggable notices and `runContentNotice`.
- Slot guests and flag-off keep `editor.run.locked` (tested).
- `PlacedItemMesh.tsx:100`/`:270` still use the boolean `isRunLocked` for gating, which is correct.

**Read-only.** Every run action answers `{ ok: false, refusal: editor.run.locked }`; `moveRunDrag` answers `null` and
`previewKitchen` answers `unavailable` (tested).

**`loadKitchenCatalog`.**
- The dynamic import is fine.
- `mergeCatalogs` keeps the pinned revisions; the fresh entry wins the other fields.
- The baseline is rebuilt with the merged catalogue.
- On failure the status is `unavailable` and nothing is written.
- See mn7.

**i18n test.** Real: every refusal key and warning code is checked in tr and en, with missing-key capture and no `{{`
left; the sample strings are compared literally.

**Implementer notes.**
- The numbered notes 1–9 are not in the repository (not in the commit, the spec or the code comments). Only the
  points visible in the code and tests are judged:
  - note 1 (`fillRun` open end): agree;
  - the `removeRun` refusal: see MJ3;
  - stepper coalescing for the Konum stepper: fine.
- "Two straight kitchens at a vertex are refused": agree that it must not reach the owner as a raw BLOCK.
  - `planWallRunsFor` already keeps a plain-corner reserve from a WALL run on the neighbouring wall.
  - 05a2 should give `planKitchen` the same reserve for an existing BASE run at a chain end, or offer to join them as an
    L.

## Files

- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/kitchen.store.ts`
- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/kitchen.ts`
- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/editor.store.ts`
- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/EditorPage.tsx`
- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/runs.ts`
- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/buildPlacedItem.ts`
- `/Users/ulasctmac/projects/renoda-custom-furniture/apps/web/src/editor/three/PlacedItemMesh.tsx`
- `/Users/ulasctmac/projects/renoda-custom-furniture/packages/scene-engine/src/runs/plan.ts`
  (`planRunFill`, `planWallRunsFor`)
