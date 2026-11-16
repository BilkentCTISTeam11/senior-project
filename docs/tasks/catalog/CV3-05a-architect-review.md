# CV3-05a — Architect review (spec rev 1)

Reviewer: independent architect sub-agent, 2026-11-04. Branch `feature/cv3-01a` at `2b61a30d` (the spec cites
`ed614267`; the only later commit is the CV3-04 cornice review fix, so nothing changes for this review). The review is
read-only. No code, tests, seeds or DB were touched.

Checked against: `packages/scene-engine/src/runs/{ops,corners,layout,issues,openings,parts,constants}.ts`,
`apps/web/src/editor/{runs.ts,editor.store.ts,EditorPage.tsx,usePlaceProduct.ts}`,
`three/{touchGesture.ts,PlacedItemMesh.tsx,CameraRig.tsx}`, `sheets/Sheet.tsx`,
`apps/api/src/rooms/designs.service.ts`, the line manifest `renoda-standard-line.v1.json`, CV3-03/04 validation,
CV2-13 (gesture spec), and ClickUp `z8tj1hrenu`.

## Verdict

**Approve with changes. Nothing is Blocking.** The overall shape holds:
- one privileged run channel next to the unchanged generic guard;
- corners encoded by offsets, with no new scene field;
- a pure, deterministic planner;
- select-first dragging for members.

Nine Major findings must be fixed in rev 2:
- M3–M7 change 05a1, so they must be fixed before 05a1 starts;
- M1, M2, M8 and M9 must be fixed before 05a2 and 05a3.

## What I verified as correct

- §2 facts hold in the code:
  - the guard and locks (`runs.ts:33-95`, `editor.store.ts:1983-2016`);
  - ops refusals (`ops.ts:14-130`);
  - corner limits only for checked corners (`corners.ts:121`, `:189-199`);
  - gap rules (`layout.ts:108-123`);
  - `RUN_ITEM_LIMIT` per design in validation and per run in the API (`customFurniture.ts:184-191`,
    `designs.service.ts:528-541`);
  - the sheet is 78 % high (`Sheet.tsx:47`);
  - `enabled={!dragging}` on the orbit controls (`CameraRig.tsx:368`).
- §4.1 roles map uniquely onto the 17 manifest templates:
  - `alt-dolap` is the only BASE without slots;
  - `ust-dolap` is `wallFill`, `ust-dolgu` (panelOnly) is `wallFiller`;
  - `acik-raf` is excluded by `doors:[0]`.
- §4.2 pinned values match the engine:
  - L joiner reserve = owner depth 0.90;
  - blind owner minimum = 0.60 + `BLIND_PULL_MIN` 0.055 − `BLIND_PART_W` 0.60 = 0.055;
  - WALL reserves 0.60 / 0.35.
- §4.4: I recomputed every `fillSegment` vector by hand and all of them are right. 4.13 m is a real cost tie:
  - 90 80 60×4 + F3 and 80 80 60×4 + F13 both cost 13 with 7 pieces;
  - the lexicographic rule picks the first. Keep this vector.
- §4.4 kitchen vectors:
  - L and U offsets agree with the corner owner rule (L forces Q) and with `resolvePair`;
  - the "tall at the far end, the WALL run stops at 2.40" case avoids `RUN_STACK_CONFLICT` (`issues.ts:117-131`).
- ADR-05a-2 (no scene field) is sound. The reasons are in m1.
- The config revision rules are followed correctly:
  - moves, swaps and ripples change only `runOffset`, which `customFieldsOf` ignores, so old pins stay valid;
  - `resize`, `setModuleConfig`, `setLook` and `setCorner` pin the current revision.

## Major

**M1 — Touch: "unselected member, moving → orbit (not captured, no hold)" brings back the 03c tap drift.**
- Evidence:
  - `PlacedItemMesh.tsx:1268-1272` and `:1476-1505` hold one-finger rotation for every locked member. This was added
    because "the few pixels every tap moves turned the camera, and damping carried the turn on" (CV3-03 validation,
    round 2, owner-accepted).
  - §6.4 row 2 drops the hold, while §9's phone card still requires "taps do not drift the camera".
  - ClickUp `z8tj1hrenu` / CV2-13 §B already define this model: unselected = orbit, tap < 6 px; selected = drag after a
    6 px slop. The spec does not cite CV2-13 and uses 10 px.
- Fix:
  - Keep `holdOrbitWhileDown` on every member press.
  - For an unselected member, release the hold once travel exceeds the slop, so the gesture becomes an orbit.
  - Verify there is no rotation jump: three-stdlib OrbitControls keeps `rotateStart` from the pointerdown it already
    saw. If it jumps, reset the start point on release.
  - Cite CV2-13 §B and pick one slop for both specs.
  - Add an R3F test: a 9 px tap on an unselected member leaves the camera unchanged.

**M2 — "Second finger during the drag → cancelDrag(), then pinch" does not work with the current camera rig.**
- Evidence:
  - `CameraRig.tsx:368` sets `enabled={!dragging}`. The second finger's `pointerdown` reaches OrbitControls while it is
    still disabled, because React re-enables it only on the next render. OrbitControls therefore never registers that
    pointer, and the pinch stays dead until both fingers lift.
  - CV2-13 §1.1 c/d found the same problem, and also that `onPointerMove` has no `pointerId` filter.
- Fix:
  - Cancel the drag in a window-capture `pointerdown` listener: extend `touchGesture.ts`, which already sees every
    pointer first.
  - In the same handler, set `controls.enabled = true` imperatively, before OrbitControls' own listener runs.
  - Filter run-drag moves by `dragPointerId`.
  - Call `setPointerCapture` only at drag start, after the slop.
  - Test: Playwright CDP two-finger pinch over a member that is being dragged. Assert that the member's offset is
    restored **and** that the camera distance changed.

**M3 — Mid-drag validity covers only the ops' checks, so a drag that ends over a window or a tall unit reverts entirely.**
- Evidence: `place` (`ops.ts:58-92`) checks only:
  - overflow;
  - corner limits;
  - doors.

  The low-window base conflict (`issues.ts:85-91`), `WALL_UNIT_OVER_WINDOW` (`:92-97`), `RUN_STACK_CONFLICT` and
  `CORNER_MODULE_MISPLACED` (`structural.ts:169`) surface only in the drop validation. §5.2 then reverts to the start
  scene, but §6.4 promises "a refused position keeps the last valid one".
- Fix:
  - Mid-drag, a position is valid only when the ops accept it **and** a cheap per-run check passes. That check uses the
    engine's own window, stack and corner-module predicates, exported from `issues.ts`/`structural.ts`, with no full
    `validateScene`.
  - On drop, commit the last valid position, and revert only when the full check still finds a new BLOCK.
  - Alternative: give `place` an `obstacles` input, the same spans the planner forbids (see M5).

**M4 — The end-panel pass contradicts the planner and is underspecified.**
- Evidence:
  1. Λ does not reserve the 0.018 panel. In the §4.4 "3.60 m, door 0.20–1.10" vector, 90 80 80 fills Λ = 2.50 exactly.
     A panel appended at t 2.50–2.518 lies inside the door span: the span already includes `OPENING_END_MARGIN` 0.05
     (`openings.ts:36`, `issues.ts:72-80`). The result is `RUN_OPENING_CONFLICT`, so the panel is skipped and the
     example's "the door side gets an end panel" is false. The fixed-end variant (`inset −= 0.018`) at a door stretch
     fails the same way.
  2. `openEnds` `start`/`end` are low-u / high-u ends **in wall direction** (`parts.ts:77-81`, `:735-740`), not run
     fixed/far ends. For `fixedEnd: 'END'` they are reversed.
  3. `openEnds` also contains mid-run ends: around a gap below a low window, which the planner itself creates (§4.3), and
     at a worktop step. §4.5 handles only the fixed and far ends.
- Fix:
  - When "Açık uçlara yan panel" is on, reserve `panelT` (the line's `panelT`, not a literal) in Λ for every end that
    will be open.
  - Map `u` to `t` through `fixedSideOf` and `sigma`.
  - Define mid-run ends: put a panel on each gap edge when the gap minus 2·panelT stays ≥ 0, else skip and list it.
  - Correct the 3.60 m vector (for example 90 80 60 + F; recompute) and add vectors for a door side and a low-window gap.

**M5 — Gaps that an obstacle explains need one shared predicate. Otherwise "Boşlukları doldur" and the target chips are
refused on every kitchen with a window.**
- Evidence:
  - `fillRun` fills "gaps ≥ 0.03", and the target chips are built on gaps.
  - The ADR-05a-3 window or tall gap is exactly such a gap. Filling it creates a low-window, `WALL_UNIT_OVER_WINDOW` or
    `RUN_STACK_CONFLICT` BLOCK, and commitRun step 4 then refuses the whole action.
  - The planner's forbidden spans (§4.3) restate the engine rules with literals:
    - `0.86 + clearance`, where the engine uses `bottomOf(m) + m.height`, i.e. raised floors;
    - "all windows" for WALL runs, where the engine uses vertical overlap (`issues.ts:92-95`).
- Fix: export one engine function, for example `runObstacles(layout, runsLayout)`, returning `[t0, t1]` spans per run.
  Use it for:
  - the RUN_GAP suppression;
  - the planner's forbidden spans;
  - `fillRun` (skip explained gaps);
  - target chips;
  - the M3 mid-drag check.

  One source keeps the editor, planner and server in step.

**M6 — The commitRun refusal rule needs a defined identity and must match how the server refuses.**
- Evidence:
  - The server rejects a save that has **any** BLOCK left after the S/G baselines (`designs.service.ts:316-323`, with
    baselines built from the stored scene at `:765-772`).
  - "A BLOCK key that is new compared with the current scene" is not defined. Many BLOCKs carry no `details.key`, for
    example `CORNER_MODULE_MISPLACED`, `RUN_MODULE_OVERLAP` and `RUN_STACK_CONFLICT`.
  - `setDragging(false)` (`editor.store.ts:1932-1966`) pushes undo without any check, so it cannot serve as the run-drag
    drop.
  - `doSave` (`EditorPage.tsx:84`) does not look at `dragging`, so Ctrl+S, or autosave after a long hold, can send a
    transient scene that was never validated.
- Fix:
  - Define the identity as `code + details.runId + (details.key ?? sorted itemIds)`.
  - Validate with the full `validateEditorScene`: `skipWalkway` false, same baselines.
  - State that a pre-existing BLOCK still fails the save, and show the existing `editor.blockedSave` path.
  - Add a dedicated `endRunDrag` that performs the M3 drop logic and then pushes one undo entry.
  - Make `doSave` return early while `dragging`.
  - I found no remaining bypass:
    - undo and redo restore states that were validated earlier;
    - `setRoom` writes no run fields;
    - the generic `commit` keeps `changesRunContent`.

**M7 — `setCorner` is ambiguous.**
- Evidence: "The joiner and owner first offsets move to the new minima" moves one member, which opens a gap or causes an
  overlap behind it. Some transitions change the owner and the reserve:
  - L(Q) → BLIND(P, `blindSide R`): Q goes from owner at 0 to joiner at 0.60, and P from joiner at 0.90 to owner at
    0.055;
  - NONE ↔ L likewise.

  The whole run must shift, and a shift away from the corner can overflow the far end.
- Fix:
  - The contiguous chain starting at the corner end shifts by Δ.
  - Δ > 0 ripples and refuses with `overflow`, or offers to drop or refill the far filler; pick one.
  - Δ < 0 closes up.
  - The corner module is replaced through the `changeModuleTemplate` path, with a new config at the current revision.
  - Test every BASE transition (L, BLIND-P, BLIND-Q, NONE-P, NONE-Q) and both WALL ones, at 90° and at 87°.

**M8 — The drag performance path does more than §8 assumes, and is only budgeted on desktop.**
- Evidence:
  - Per change, `commit` derives the runs (`editor.store.ts:1994`).
  - `runPartsFor` then runs `deriveRuns` again, `runParts` for **all** runs, and `runCostLinesOf`
    (`runs.ts:314-337`).
  - So "the rebuild of the changed runs' meshes" is not what happens.
  - The non-modal kitchen sheet (summary, warnings) and the CostSheet subscribe to that data, so they re-render on every
    frame.
  - The phone gate is checked only in 05a4.
- Fix:
  - Measure the per-step cost on the iPhone (normal and Low Power) in **05a3**, when dragging lands.
  - Pre-agree the fallbacks:
    - pass commit's layout into `runPartsFor` so it does not derive twice;
    - skip `runCostLinesOf` mid-drag;
    - freeze the sheet and cost subscriptions while `dragging`;
    - if still over budget, recompute parts every other frame.

**M9 — The non-modal sheet and the WebView.**
- Evidence:
  - `Sheet.tsx:35` wraps the panel in `absolute inset-0` on phones. Removing the backdrop button alone still blocks the
    canvas.
  - The store has a single `sheet` slot, so the modal module sheet opened over the kitchen sheet needs a stacking state.
  - CV2-13 §A (the page-zoom lock: `touch-action`, `select-none`, callout) is **not implemented**: I found no matches
    for `pan-x`, `touch-callout` or `gesturestart` in the editor. A pinch that starts on the 45 % sheet or on the SVG
    plan picker therefore zooms the WebView page, and the app cannot reset it.
  - `requestCamera('focus')` frames the kitchen for the full canvas, so the kitchen can end up under the sheet.
- Fix:
  - With `modal={false}`, the wrapper gets `pointer-events-none` and the panel `pointer-events-auto`.
  - Put `touch-action: pan-y` and `select-none` on the kitchen sheet and the plan picker, or pull CV2-13 A2/A3 into
    05a2.
  - Add a `kitchenModule` overlay state.
  - Focus with a bottom view offset equal to the sheet height.

## Minor

- **m1 ADR-05a-2: accepted.**
  - The server's `normalise` only derives poses (`designs.service.ts:432`), so offsets, and with them the corner
    choice, survive reloads, other clients and server normalisation.
  - The NONE tie goes to Q (`corners.ts:183-186`).
  - Add: the UI reads the current choice from `layout.corners` (`type`, `owner`), and stores nothing.
  - Specify the default WALL NONE owner.
  - Add a save → reload → normalise round-trip test per choice.
- **m2 ADR-05a-3: write out the formula.**
  - The gap is suppressed when it lies within the union of obstacle spans, each widened by `FILLER_RANGE[1]`.
  - The cross-run tall lookup must stay linear (CV3-03b security review 1).
  - Pin with a test that the `straight-door` golden's `RUN_GAP` (w, t0 1.2, width 0.8) stays as it is.
- **m3 `fillSegment` details:**
  - For 30 ≤ N < 40 the DP yields only F15 (15–24 cm left over), which contradicts step 1.
  - For N 76–79 it leaves 1–4 cm (60 + F15), not a "sub-centimetre rest". Say so, and add it to the property test.
  - State the algorithm: a DP over (n, largest allowed width) for the lexicographic (cost, pieces) minimum, then a greedy
    largest-first reconstruction. A plain DP tie-break on the width vector does not have optimal substructure.
  - State that the width set is `{40,45,50,60,80,90} ∩ standards`.
- **m4 `kitchenChain`:**
  - Rename `faceAlone` to `faceMixed` to match the rule.
  - `hasRun` should allow a second run on the same wall when the stretches do not overlap (door splits).
  - Normalise the tap order, and wrap index n−1 → 0.
- **m5 plinth "Kapakla aynı" cannot be stored.**
  - `plinth.finish` is required (`scene-schema/src/index.ts:537-538`) and is written explicitly (CV3-04 m4).
  - `setLook(front)` must also rewrite `plinth.finish`, and the cornice finish, wherever they equalled the old front.
  - Otherwise the UI must say they do not follow the fronts.
- **m6 module sheet steppers:** each ±1 cm press is one undo entry plus a full validation. Coalesce presses into one
  entry about 600 ms after the last press.
- **m7 keyboard and mouse:**
  - Arrow keys clash with the radio-group chips. Ignore them when focus is inside the sheet.
  - Decide the order of Esc against `editorShortcuts`' "Esc closes the panel".
  - A mouse press must hold the orbit during the 3 px slop, because left-drag rotates.
- **m8 ghost preview:** "one merged mesh per run, ≤ 2 draws" contradicts a U kitchen's 6 runs. Merge the meshes by kind
  (BASE, WALL).
- **m9 `reattachRun`:** the new wall's frame can move members. Recompute `inset` from the members' cached poses so they
  stay where they are.
- **m10 toolbar and accessibility:**
  - Disable ◀ ▶ on corner modules (`CORNER_MODULE_MISPLACED`).
  - Add a "Konum" ±1/±5 cm stepper to the module sheet. Touch screen-reader users have no fine move otherwise.
- **m11 perf baseline wording:**
  - CV3-04 validation has no numeric Low Power typical-use p50/p10, only "pass".
  - The phone shows 181 draws, against 73 in the R3F smoke test. Say which baseline "+4" refers to.
- **m12 deviation from CV3-00 §5.3:** the plan names a CV2-12 `requestPlacement` layer, which does not exist
  (`grep requestPlacement apps/web/src` finds nothing). Record the deviation.
- **m13 tests:**
  - Playwright step 7 "wait for autosave" means an idle wait of 2 minutes (`EditorPage.tsx:17`). Use Ctrl+S.
  - Add tests for M1–M7: tap with no drift, pinch during a drag, drag over a window, a door-side panel, `fillRun` with a
    window, `setCorner` transitions, no save while dragging.
- **m14 parts:**
  - Split 05a1 into 05a1a (engine: `plan.ts`, `planCorner` refactor, `editLimits`, `runObstacles`, RUN_GAP) and 05a1b
    (store: commitRun, actions, `buildRunMember`, `loadKitchenCatalog`).
  - 05a1a changes the server's validation path, so add the API/security reviewer for linear complexity.
  - Move the drag perf gate to 05a3.
- **m15 empty slots:** the fridge and oven tall units have slots (06). Confirm that an empty slot raises no issue, or list
  it in the expected issues.
- **m16 `isRunLocked(scene, id, enabled)`:** this is a signature change. List every call site (PlacedItemMesh, store
  guards, toolbar) and keep a test for the flag-off text `editor.run.locked`.

## Answers to the brief

1. **ADR-05a-1**
   - Parity: the same engine and baselines, through `validateEditorScene` and `withGeometry`.
   - Undo: one entry per action, the drag included.
   - Missing: the drop path, the BLOCK identity and the save-while-dragging guard (M6), and mid-drag validity (M3).
   - No bypass found.
2. **ADR-05a-2:** robust across reloads, normalisation and other clients. No v3 field is needed (m1).
3. **ADR-05a-3:** correct classes and no parity risk, because it is a W code from the shared engine. Stored scenes only
   lose warnings. It needs one shared obstacle predicate (M5) and a formula (m2).
4. **Planner:** the vectors are correct. Missing: end-panel reservation and mapping (M4), shared obstacles (M5),
   `setCorner` (M7), the DP algorithm and residues (m3).
5. **Touch:** M1 and M2. Reuse `touchGesture.ts` for the capture-phase cancel. Align with CV2-13 §B.
6. **UI:** M9, m7, m10.
7. **Performance:** M8, m11.
8. **Parts and tests:** m13, m14.

## 05a1a re-check (5d743c3a)

Reviewer: the same architect sub-agent, 2026-11-04. Read-only. `src/runs` passes: 13 files, 237 tests;
`planKitchen` U takes 0.52 ms. Two throwaway probes ran from the scratchpad, outside the repo:
- a straight-wall plan at 90°, 89° and 87°;
- a built-in fridge plan.

**Verdict: approve 05a1a with changes. Nothing is Blocking.** These are already right:
- the RUN_GAP rule on the server path;
- the fill DP;
- the panel reservation;
- `planCorner`;
- `runDragCheck`.

Fix the three Majors below before 05a1b starts, because the store, the drag code and the chips build on them.

### Rev 2 conformance (M3–M7 at the engine level)
- **M5, shared obstacles: partly resolved.**
  - `runObstacles` / `runObstaclesIn` / `gapExplained` exist (`obstacles.ts`), and the planner uses them
    (`plan.ts:623-641`).
  - `validateScene` passes `scene, products, polygon` into `runIssues` (`validation.ts:1030`), so the server and the
    editor share one rule.
  - The cost stays linear: one index per call, ≤ 8 runs × items.
  - What is missing is in R1 below.
- **ADR-05a-3: resolved as specified.**
  - `gapExplained` pads by `FILLER_RANGE[1]` and ignores `tallOnly` spans.
  - The `straight-door` golden is pinned.
  - The `tallOnly` extension is sound, but the spec's `RunObstacle` text does not have it. Add it to ADR-05a-3.
- **M3, drag checks: resolved for the predicates `runObstacles` knows.** `runDragCheck` (`drag.ts`) combines:
  - `moveInRun` in refuse mode;
  - `obstacleHit` (tall-aware);
  - `cornerModuleMisplaced`, now exported from `structural.ts` and used by the structural rule itself.
- **M4, end panels: resolved.**
  - `fillPlanOf` reserves `panelT` per open interval end (`plan.ts:861-871`).
  - `planEndPanels` maps `u` → `t` and handles the far end, the fixed end, `legB`, mid-run gaps, and skips with a
    reason (`plan.ts:1816-1925`).
  - K3 now holds.
- **M7, corner helpers: resolved at the engine level.**
  - `cornerOffsets`, `cornerVertex` and `planCorner` were factored out of `resolvePair`, with no behaviour change; the
    corner goldens are green.
  - The `setCorner` chain shift is 05a1b work. Write it as a pure engine helper (`cornerChangePlan(layout, vertex,
    choice) → offsets | refusal`) next to `planCorner`, so it is unit-tested without the store (see n3).
- **Fill (m3): correct.**
  - The DP minimises (cost, pieces) for each exact sum.
  - The greedy largest-first reconstruction gives the lexicographic optimum: the width it takes is the largest one that
    appears in any optimal multiset, so the remainder never needs a larger width.
  - The outer loop orders coverage → cost → pieces → widths → smaller fillers.
  - A forced filler falls back to none for 31–32 cm.

### Major
- **R1 — `runObstacles` is not yet "exactly the engine's BLOCK predicates".**
  - Three BLOCK sources exist only inside the planner:
    - door-swing arcs of other walls and partitions (`doorArcSpans`, `plan.ts:680-718`, which is `DOOR_SWING`);
    - adjacent-wall opening frames and sill ledges at a wall end (`adjacentOpeningClearance`, `plan.ts:720-738`,
      which is `OPENING_FRAME_COLLISION`);
    - the own-wall sill-ledge overhang (planning only, `obstacles.ts` BASE window branch).
  - So `runDragCheck`, `fillRun` and the insert chips (05a1b/05a3) cannot see them. A drag or fill into a door swing
    passes the mid-drag check and reverts at drop, which reopens M3/M5.
  - Fix: move all three into `runObstaclesIn` as hard spans:
    - door swings as `kind 'door'`;
    - the frame clearances at a wall end as `kind 'window' | 'door'`.

    Keep only the comfort margins under `planning`. Add a drag-check test into an adjacent door's swing.
- **R2 (note 10) — near-90° wall ends become "open" ends.**
  - The planner moves wall-closed ends by the acute sweep (`endMin`, `plan.ts:653-660`, `:1007`, `:1668`). That is
    0.6·tan(90° − α): about 1 cm at 89° and 3 cm at 87°.
  - The parts engine calls an end wall-closed only within `RUN_EPS` of the wall end (`parts.ts:483-497`).
  - Probe: on a plain straight wall at 89° and 87°, `openEnds` gets `{side:'end', u:3.98 / 3.96}`. So the wall end gets:
    - a plinth return;
    - a banded worktop end;
    - an end-panel attempt.

    Scanned rooms are almost never exactly 90°, so this hits most real kitchens.
  - The shift itself is physically right; keep it.
  - Fix: export one `wallEndClearance(room, vertex, depth)`, the `ownerWallMin` sweep, from `corners.ts`. Use it both
    for the planner's `endMin` and for `wallEndClosed`: an end within clearance + `RUN_EPS` of a non-reflex vertex at ≤
    95° is closed.
  - This is a CV3-04 parts change and a W/part-shape change only. Check the parts goldens; they are 90°, so they should
    not move.
  - Add 89° and 87° vectors: no `openEnds` at the wall, and a forced filler against it.
- **R3 (note 16) — the Ankastre scribe filler is a base-height filler beside a 2.17 m tall unit.** Probe (3.43 m wall,
  BUILT_IN):
  - F5 [0, 0.05] is 0.86 high;
  - the run parts then contain a separate **50 mm WORKTOP piece** between the wall and the fridge;
  - above 0.86 there is a 5 cm open slot up to the top of the tall unit.

  This is wrong both in the 3D view and in the cost lines.
  - Fix for v1: do not place a base filler next to a tall unit. Put the tall at the wall with the rest kept as its scribe
    (≤ 5 cm, R2). The summary says "boy dolap duvara sıfır, montajda kesilecek dolgu".
  - Follow-up with the R12 line revision (owner-gated): a FILLER height range up to 2.40. The carcass already treats a
    filler taller than `FLOOR_TALL_MIN_HEIGHT` as a tall-run part with no worktop zone (`carcass/parts.ts:783`). Then
    the forced scribe can be full height.

### Implementer deviations
- **Note 19 (15–30 cm dead stretches): yes, count them as explained.**
  - Today a free part of 0.15–0.30 m between a module and a window or door, which the planner leaves because nothing
    fits (no module < 0.30, no lone filler, R3b), is reported as `RUN_GAP 'module'`. The property test hides it with
    the `userChoice` allowance.
  - Change the pad in `gapExplained` from `FILLER_RANGE[1]` to an exclusive `RUN_GAP_OBSTACLE_SLACK = 0.30`, the
    smallest fill width, `FILL_WIDTHS_CM[0]`. A note says it is a line-v1 assumption.
  - Each obstacle-free part ≥ 0.30 m still warns.
  - The `straight-door` pin is unaffected: its free part 1.2 → door start is ≥ 0.35 m.
  - This is W only, the same code on both sides, so there is no parity risk.
- **Note 20 (`WORKTOP_CORNER_OPEN` "gap" on implicit corners split by a door): suppress it.**
  - Two unlinked runs within `IMPLICIT_CORNER_REACH` of a vertex with a door between one run's end and the vertex are
    not a corner; the warning is a false positive.
  - Fix in `parts.ts` (W only): skip the issue when a hard `runObstacles` span lies between either end member and the
    vertex.
  - Do **not** change `resolveCorners` pairing. That would move G keys, and so the geometric baselines of stored scenes.
  - Then narrow the property test's `implicitOpen` allowance to exactly this case.
- **Note 11 (plain-corner fallback to unlinked / implicit butt): accept, with three conditions.**
  - The engine still checks implicit pairs for collision (`corners.ts:95-106`, `checked`), so the result is safe.
    Unlinking only drops `CORNER_GAP` and corner modules, which is correct when the corner is dead.
  - Condition 1: the summary names it (`corner.leftEmpty`).
  - Condition 2: 05a1b's corner UI lists implicit corners from `layout.corners` (`linked: false`), and `setCorner` on
    one writes the reciprocal `corners` link (state it in §5.2).
  - Condition 3: R9's dead-stretch rule is applied before unlinking, so a choice the user can change still exists.
- **Note 10:** see R2. Keep the shift; align the parts classification.
- **Note 16:** see R3.
- **Note 18 (property-test allowances): narrow them.**
  - `autoFill: false` currently skips **every** warning. Allow only `RUN_GAP`, `CORNER_GAP` and
    `WORKTOP_CORNER_OPEN`.
  - `userChoice` skips every `RUN_GAP` and `WORKTOP_CORNER_OPEN`. After the note 19 and note 20 fixes, drop this
    allowance or restrict it to `RUN_GAP` with an obstacle-free part < 0.30.
  - `implicitOpen`: restrict as in note 20.
  - Coverage gaps: the generator only builds axis-aligned rooms. Add skewed quads at 85–95° and obtuse angles (R2 shows
    why), and a partition face pick.
  - The 2000-plan no-BLOCK sweep is good; keep it.

### Minor
- **n1:** `PLANNED_CORNER_LEGS` (`corners.ts`) hard-codes the Renoda sizes, while the roles come from the catalogue.
  Let `planCorner` take the role templates' width and depth (the planner already reads `roles.cornerL` / `cornerBlind`
  widths) and keep the constants as the default.
- **n2:** `planEndPanels`' fixed-end branch checks obstacles and frames but not `panelInside` (`plan.ts:1858-1866`). At
  an acute fixed wall end, a panel at `inset − panelT` can cut into the wall. Apply the same `panelInside` check as the
  far end.
- **n3:** put the `setCorner` chain-shift and refusal logic in the engine (`cornerChangePlan`), not the store, and test
  every BASE and WALL transition at 90° and 87° there.
- **n4:** a public share computes `dims` with `productFilter`. A no-go item whose product is not published drops out of
  `runObstacles`, so a share can show a `RUN_GAP` the owner does not see. This is W only; accept it and note it in
  ADR-05a-3.
- **n5:** update the spec for the deviations that stay:
  - `tallOnly`;
  - the `runObstacles` options (`baseTop`, `wallBand`, `polygon`);
  - `endMin` / wall-end clearance;
  - fixed-end and implicit-corner fallbacks;
  - the R3 interim.

## 05a1b re-check (befb62f2)

Reviewer: the same architect sub-agent, 2026-11-04. Read-only. The web store tests pass: `kitchen*`, `runs*` and
`buildRunMember` (5 files, 63 tests). Re-read:
- `kitchen.store.ts`, `kitchen.ts`;
- the `editor.store.ts` / `EditorPage.tsx` / `runs.ts` / `PlacedItemMesh.tsx` diffs;
- the engine's `cornerChange.ts` after 13b61494.

**Verdict: approve 05a1b with changes. Nothing is Blocking.** The channel matches ADR-05a-1:
- one path, `commitRun → check → write`;
- full validation with the server's baselines;
- one undo step per action;
- a refusal changes no scene state.

One Major finding (setCorner silently deleting surface guests) should be fixed before 05a4 exposes the corner chips.
The other findings are Minor.

### Your earlier findings
- **M1/M2, store side: resolved.**
  - `startRunDrag` / `moveRunDrag` / `endRunDrag(pointerId)` / `cancelRunDrag` exist.
  - `setDragging(false)` and `cancelDrag` route to them when `runDrag` is set (`editor.store.ts` diff).
  - The window-capture cancel and the imperative `controls.enabled` remain 05a3 work, as planned.
- **M6: resolved.**
  - `blockIdentity` = code | runId | key ?? sorted itemIds, and `newBlocks` (`kitchen.ts:85-96`).
  - `deps.validate` is the full `validateEditorScene`, walkway included, memoised per scene and inputs.
  - Dedicated `endRunDrag`: the last valid position is checked against the pre-drag scene, and a new BLOCK reverts
    (`kitchen.store.ts:930-948`).
  - `saveSkipped` includes `dragging`, and `doSave` flushes a stepper chain first (`EditorPage.tsx` diff).
- **M7: resolved.**
  - `cornerChangePlan` shifts the contiguous corner-end chain by Δ, ripples, narrows and then drops the far forced
    filler, and refuses `overflow`.
  - With R-mn1 a chain that reaches its far wall does not slide: the span goes to `freed`, and `setCorner` fills it
    with `planRunFill`.
  - An implicit corner gets the reciprocal `corners` entries (`plan.link`).
- **m5: resolved.** `setLook` moves the plinth and cornice finishes that equalled the run's old (modal) front.
- **m6: resolved, with a note (n4).** Stepper presses coalesce for 600 ms. Undo, redo, save, every commit and a drag
  start flush first.
- **m9: resolved.** `reattachRun` takes `inset` from the mean of the members' cached poses.
- **m16: resolved.** `runLockNotice` / `runContentNotice` are used in:
  - `replaceItem`, `swapFamilyMember`, `moveItem`, `setItemAnchor`, `setRotation`;
  - the toolbar and `Draggable`.

  Slot guests and flag-off keep `editor.run.locked`. No bare `isRunLocked` gate is left except the toolbar's layout
  flag.

### Implementer choices
- **fillRun never grows an open far end: accept.**
  - Extending a run toward a door or into open floor is a design decision, and the insert chips cover it.
  - The `free` result lets the sheet name what is left.
- **removeModule keeps the gap when the tail is wall-anchored: accept.**
  - It matches R-mn1: a delete never pulls a scribed chain off its wall.
  - Update the owner phone card ("delete closes the gap" → "closes it unless the run ends at a wall; then 'Boşluğu
    doldur' is offered").
  - The 05a4 sheet should offer that fill inline next to the RUN_GAP.
- **setCorner creates a new corner member id: change it (Major B1, below).**
- **Quota and the 60-module limit refuse only on growth; the 8-run limit is absolute: accept, with one caveat.**
  - 8 is the schema maximum (`kitchenRuns.max(8)`), so absolute is right.
  - The 60-module growth rule matches the server's count baseline (C1).
  - The quota is different: the server checks `used > limit` on every save, with no growth rule
    (`entitlements.service.ts:99-100`, `designs.service.ts:312`). So an over-quota design accepts edits the server will
    not save.
  - That is pre-existing behaviour for downgraded plans. Keep the growth rule, so the user can still delete, and make
    sure the sheet shows the quota banner: it already exists via `QUOTA_EXCEEDED` → `/plans`. Fix the comment in
    `check()`, which says the design "may still be edited", so nobody reads it as saveable.
- **Generic commit notice selection: accept.**
  - `runContentNotice` returns `locked` when only slot guests changed or the flag is off, else `useKitchen`.
  - When `changesRunContent` trips on a new or re-run item rather than a changed one, it returns `useKitchen`, which is
    the right pointer.
- **removeRun is refused when the partner holds the wall corner unit: accept as safe; improve in 05a4.**
  - The refusal comes from parity: the partner's corner module would lose its link, which raises
    `CORNER_MODULE_MISPLACED`.
  - The UX is opaque. The delete confirm should offer "köşe modülü de kaldırılır". Implement it as
    `cornerChangePlan(..., NONE)` on that vertex, then the removal, in one `commitRun`.
- **Two separate straight kitchens meeting at a vertex are refused via parity: accept for now.**
  - The second kitchen's run reaching the existing run's vertex creates an implicit `CORNER_COLLISION`, and the parity
    check refuses it.
  - Better (05a2 or 05a4): the planner sees a same-kind run on the adjacent wall that reaches the vertex
    (`IMPLICIT_CORNER_REACH`). It then either stops the new run short by the plain-corner joiner reserve, or offers to
    link it as a corner. The summary says which.

### Major
- **B1 — `setCorner` silently deletes user items standing on the replaced corner module.**
  - `withoutItems` removes the old corner module and, transitively, every slot or SURFACE guest on it
    (`kitchen.store.ts:960-975`). A vase or plant on the L corner's worktop disappears without the confirm that
    `requestRemoveItem` gives elsewhere.
  - The new module always gets a fresh id, even when the choice keeps the module type and owner, so re-picking the
    same choice also deletes those items.
  - Fix:
    1. Return `{ok: true, changed: false}` when the choice equals the current one.
    2. When the replacement stays in the same run, keep the old id: reconfigure it (width, `blindSide`, product) the way
       `changeModuleTemplate` does.
    3. Otherwise re-host SURFACE guests onto the new module, or carry them to free placement, and return a count. If a
       guest cannot be kept, the UI confirms first.
  - Add a store test: a vase on an L, L → BLIND (same owner), and the vase is kept.

### Minor
- **n1:** `moveModule(id, t, {transient: true})` and `commitRun(…, {transient: true})` are public, and outside a drag or
  stepper chain they write an unchecked scene with no undo entry, which autosave can then send. Accept `transient`
  only while `runDrag` or `runSteps` is active (else refuse `dragging`), or make them internal.
- **n2:** undo and redo during a run drag restore `past` while `runDrag` is still set; the next `endRunDrag` then checks
  against a stale start. Ignore undo and redo while `dragging`, or cancel the drag first.
- **n3:** `setCorner` with the same choice as now still removes and re-adds the module, and adds an undo step. It is
  covered by B1 (1).
- **n4:** a refused stepper chain reverts **every** press of the chain at flush. Run the full check per press (it is
  memoised) and coalesce only the undo entry. The stepper can then disable the next press with its reason, as the
  module sheet spec wants.
- **n5:** `cornerChangePlan` ripples without obstacles; a door or window in the way becomes a generic "new BLOCK"
  refusal. Return `obstacle` from the engine for a clearer text (`runObstacles` is at hand).
