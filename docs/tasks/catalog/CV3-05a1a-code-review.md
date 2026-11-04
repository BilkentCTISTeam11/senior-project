# CV3-05a1a — independent code review

Commit `5d743c3a` on `feature/cv3-01a` ("kitchen planner, runObstacles and the RUN_GAP rule"), checked against
[CV3-05a-kitchen-editor-ux.md](CV3-05a-kitchen-editor-ux.md) rev 2 (§3 ADR-05a-3, §4, §10 row 05a1a, OD1–OD7) and the
architect and interior reviews. Reviewer: an independent code-review sub-agent. Date: 2026-11-04.

**Verdict: approve with changes.**
- The server path (`validation.ts` → `runIssues` → `runObstacles` / `gapExplained`) is correct, adds no BLOCK path,
  leaves the baselines alone and stays linear. It can stay as it is.
- The planner does not yet meet the §4.6 promise "plans validate with no BLOCK". Three common room features it ignores
  each produce BLOCKs: floor steps (raised areas), structures next to the wall (columns), and side B of a partition.
  The property test does not generate any of the three. These are **Major** findings. Fix them before 05a2 shows the
  tool to users. 05a1b can start in parallel.

## Evidence (read-only)

- `vitest run` in `packages/scene-engine`: 59 files, 1021 tests passed. `tsc --noEmit` clean. `eslint --max-warnings 0`
  on `runs/`, `validation.ts` and the guard test: clean. U plan benchmark 0.57 ms.
- Probes were scratch vitest files outside the repo, importing `src` and the repo testkits. No repo file was changed
  except this review. Results:
  - **1,500 extra random plans** (raised areas, soffits, low ceilings, `wallHeight` overrides, every `doorSegments` key):
    313 `STEP_STRADDLE` BLOCKs, all of them in the raised-area variant. Every other variant had none.
  - **Hand scenes:**
    - a column against the wall gives 4× `STRUCTURE_COLLISION`;
    - partition side B (free-standing or attached) gives `RUN_DETACHED face-swapped`, `ROOM_BOUNDARY` and
      `WALL_PENETRATION` in the harness, and end panels are silently missing;
    - a Built-in fridge or a tall unit under a 1.90 or 2.00 m ceiling gives `VERTICAL_BOUNDARY`;
    - soffits and radiators/combi boilers are handled correctly.
  - **Adversarial server validation:** a 1000 × 1000 m room, 8 runs, 380 no-go items, gaps on every run: 17 ms.
  - **Property-test allowance tally** (seed `0x5a1a`): the allowances swallowed
    - 101 `CORNER_DEAD`;
    - 8 `CORNER_GAP`;
    - 18 implicit `WORKTOP_CORNER_OPEN`;
    - 31 autoFill-off W;
    - 123 `RUN_GAP 'shift'`, 2–7 mm, plus one of 2.7 cm. 98 of these went through the `userChoice` clause. That clause
      never caught anything except `shift` gaps, which the global `shift` allowance accepts anyway.

## Blocking

None.

## Major

**MJ1 — The planner ignores floor steps: members straddle a raised-area edge (`STEP_STRADDLE` BLOCK).**
- **Where:**
  - `plan.ts:631-672` (`planWalls`): the per-wall obstacles come only from `runObstacles` (openings, talls, no-go),
    door arcs and existing runs;
  - `plan.ts:1453-1502` (`fillRun`): it places members across any `raisedAreas` edge that crosses the BASE band.
- **Scenario:** a rectangular room 4.0 × 2.7, `raisedAreas: [{x: 2, z: 0, width: 1, depth: 0.8, elevation: 0.15}]`,
  picks `w3, w0`, fridge NONE. Several FLOOR members get `STEP_STRADDLE` (BLOCK). In the fuzz, every raised-area plan
  that reached the band had at least one.
- **Why it matters:**
  - §4.6 promises BLOCK-free plans;
  - in 05a1b, `createKitchen`'s parity check refuses the whole action with an unhelpful reason;
  - CV3-04 already supports runs across steps (banded worktop), so the planner only has to keep each module off the
    edge.
- **Fix:**
  - add each raised-area edge that crosses the run's depth band (0 … envelope depth + 0.02) as a `blocks: true` split
    point in the planner's `base` spans (a zero-width span, or a ±1 mm one);
  - `intervalsOf` then splits the fill there. Treat it as kind `'fixed'`-like, so no panel is reserved; the worktop
    step is banded;
  - keep it planner-only, out of `runObstacles` (the engine's BLOCK set does not change);
  - add raised areas to the property generator.

**MJ2 — The planner ignores room structures (columns, pilasters, attached partitions) along the wall
(`STRUCTURE_COLLISION` BLOCK).**
- **Where:** `obstacles.ts:131-228` has no structure term; `plan.ts:644-648` adds none either.
- **Scenario:** a 4.2 × 3 room with a column `{x: 2.0, z: 0.15, 0.3 × 0.3}` against w0. `km2`, `km3`, `km8` and `km9`
  get `STRUCTURE_COLLISION` (BLOCK), for both base and wall units.
- **Why it matters:**
  - columns and boxed-in risers are among the most common kitchen-wall features;
  - the spec's obstacle list (ADR-05a-3) misses them, but §4.6 acceptance requires a BLOCK-free plan;
  - the RUN_GAP rule also cannot explain a gap left beside a column, so the user sees a spurious W.
- **Fix:**
  - in `runObstacles`, add a hard `structure` span for every structure footprint (`structureCorners`) whose projection
    comes within the band depth of the wall (BASE: the envelope depth; WALL: the wall-unit depth) and whose height
    overlaps the band;
  - this widens `RUN_GAP` suppression on the server, which is W-only and so has no parity or BLOCK risk. Note it in
    the spec's as-implemented block;
  - planner: treat it like a door split (a hard span that opens both ends);
  - add a column case to the property generator.

**MJ3 — Planned members carry `rotationY: 0`, so on an interior-wall face whose normal points against +z the planner's
own layouts see the run as `face-swapped`.**
- **Where:**
  - `plan.ts:1758-1763` (`plannedItem`: `rotationY: 0`);
  - it is used by `sceneWithPlan` (`plan.ts:1766-1776`), which feeds `planEndPanels` (`:1119-1120`) and the aisle
    (`:1128-1135`);
  - the vote is in `frame.ts:62-76`.
- **Scenario:** a 4 × 4 room with partition `s` (free-standing or attached), pick `{structureId: 's', side: 'B'}`.
  - `deriveRuns` without a memory detaches both runs (`face-swapped`), so `planEndPanels` skips them silently. Face B
    gets no end panels; face A gets two.
  - `runAisle` skips them too, so a narrow aisle is never warned.
  - `issuesOf` (no memory) reports `RUN_DETACHED`, `ROOM_BOUNDARY` and `WALL_PENETRATION` BLOCKs.
  - With the store's memory a brand-new run would not vote, so the real save may pass. Still, the planner's output
    depends on how 05a1b builds members, and the planner's own end-panel and aisle steps are wrong today.
- **Fix:**
  - set the planned member's `rotationY` to face the run's wall in `plannedItem`: `atan2(n.x, n.z)` of the face's
    `inwardNormal`, the I5 rotation, passing the frame. Then every layout attaches without a memory;
  - add face A and face B cases to the K/rule tests and to the property generator;
  - 05a1b's `buildRunMember` should write the same rotation.

## Minor

**mn1 — A tall unit or Built-in fridge under a ceiling below about 2.02 m gives `VERTICAL_BOUNDARY` (BLOCK).**
- **Where:** `plan.ts:651` (`tallH = min(tallHeightFor, floor_cm(c))`) and `plan.ts:1311-1314` (`clampHeight` raises it
  back to the template minimum: 2.00 for tall/oven, 2.01 for the fridge).
- **Scenario:** ceiling 1.90 or 2.00, `fridge: BUILT_IN` (or the extras).
- **Fix:** in `placeFridge`, drop any tall whose clamped height exceeds `ceiling − floor` at its span. Warn
  `fridgeNoSpace` / a new `tallTooHigh`, or fall back to Solo with a note.
- **Related:** the 1.95 m wall-unit case itself matches the spec. 0.72 gives bottom 1.23 < 1.40, so it steps to 0.54:
  bottom 1.41, top 1.95, flush with the ceiling within validation's 1e-6, so it is valid. Only the tall height breaks
  there.

**mn2 — "Boş başla" can return an empty plan instead of a refusal.**
- **Where:** `plan.ts:1508-1521` (`startEmpty` only tries the fixed-end interval); `plan.ts:1105` drops runs without
  members.
- **Scenario:** a 3.6 m wall, low window `[0.30, 1.10]` sill 0.50, fridge NONE, `autoFill: false`. The result is
  `{runs: [], members: []}` with only `shortWorktop cm 0`. With auto-fill on, the same wall plans a run from 1.14.
- **Fix:**
  - try the intervals from the fixed end until one takes a module;
  - return `{refused: 'nothing'}` when the final plan has no run;
  - list the free stretch.

**mn3 — Request fields set explicitly to `undefined` switch defaults off.**
- **Where:** `plan.ts:931`, `{ wallUnits: true, …, endPanels: true, ...request }`; `exactOptionalPropertyTypes` is
  false.
- **Scenario:** `{ ...req, wallUnits: undefined, autoFill: undefined, endPanels: undefined }` gives one BASE run with a
  single 60. That is "Boş başla" with no wall units and no panels. A store that forwards optional UI state
  (`autoFill: opts.autoFill`) would hit this.
- **Fix:** default per field (`request.wallUnits ?? true`, and so on).

**mn4 — The property test is looser than §4.6 and blind to whole input classes.**
- **Where:** `planProperty.test.ts:85-93`, `:17-38`.
  - The `userChoice` clause allows any `RUN_GAP` and `WORKTOP_CORNER_OPEN`. In practice it only ever caught `shift`
    gaps, which the global clause allows anyway.
  - `RUN_GAP 'shift'` is allowed everywhere. The spec says "only where the test lists it".
  - The generator has no structures, raised or ceiling areas, no-go items, face picks, `wallHeight`, `doorSegments` or
    ceilings under 2.4. That is why MJ1–MJ3 and mn1 were missed.
  - About 120 of 387 plans ship with a 2–7 mm `RUN_GAP 'shift'` warning. A freshly planned kitchen thus shows "There
    is a gap in this kitchen run" in the Uyarılar tab.
- **Fix:**
  - remove the `userChoice` clause;
  - either close the sub-centimetre rests in the planner (most come from the 5 mm wall/corner minimums; give the rest
    to the adjacent filler or the scribe side) or record the accepted `shift` cases in the spec;
  - extend the generator with the classes above. Even a 200-case sweep would have caught MJ1–MJ3.

**mn5 — Unlisted `RUN_GAP` pin change.**
- **Where:** `issues.test.ts:91-92`. `RUN_STACK_CONFLICT` no longer lists `RUN_GAP:WARNING`, because the wall-run gap
  under the tall unit is now explained.
- **Why it matters:** this is correct under ADR-05a-3, but §10 says the goldens are unchanged "except the listed
  `RUN_GAP` pins", and only `straight-door` is listed.
- **Fix:** add it to the spec's as-implemented block.

**mn6 — `runObstacles` uses the run-wide maximum base top for the window rule; the spec says "that member's" top.**
- **Where:** `obstacles.ts:169-174`.
- **Scenario:** on a stepped floor, a window over the lower part can count as hard because a member on the platform
  is higher. A gap under it is then suppressed although the engine would let a module stand there.
- **Impact:** W-only and rare.
- **Fix:** document it as conservative, or use the base-height members' minimum top when deciding suppression.

## Nits

- `plan.ts:664`: `endMin.WALL` recomputes `lowestCeiling` and `wallUnitPlan` twice per side. Reuse the `ceiling` and
  `wallUnit` computed just above.
- `plan.ts:935` takes `panelT` from the END_PANEL template's `width.min` first, while `planEndPanels`
  (`plan.ts:1833`) defaults to `lineCarcass.panelT` (the spec's source). They agree today (0.018). Pick one source.
- `plan.ts:1014-1016`, `:1587`: a no-go item near a vertex is reported once per wall. In the kombi L probe it appeared
  twice as `kind: WALL`. Deduplicate by `itemId` and `kind`.
- `fill.ts:137-163`: the outer loop scans every `s` down to 1. Break once `s + FILLER_MAX_CM·count < best.coverage`.
  This is cheap and bounds the sink/marker search (1 cm grid × `intervalsFeasible`). Today it is fine: a 120 m wall
  plans in 13 ms and is refused at `limit.modules`.
- `fill.ts:126`: `Math.max(0, NaN)` is `NaN`, so a NaN Λ would cache an empty DP. Unreachable today; guard with
  `Number.isFinite`.
- Spec §4.4: the 4.13 m row says "cost tie with 80 80 60×4 +F13". The costs are 67 vs 73 at equal coverage, so it is
  not a tie. The result is right; only the note is wrong.
- `kitchenChain` refuses any multi-wall chain that touches a wall holding a BASE run (`plan.ts:356-361`). That is
  stricter than "overlaps a run". It is acceptable and commented, but say so in the spec.

## Focus answers

**1. Server path**
- **RUN_GAP suppression is correct:**
  - `gapExplained` is a single pass over spans sorted by `t0` with a constant pad, so the union cursor is exact;
  - tall-only spans are skipped;
  - the planning margins are not used.
- **Parity:**
  - the server and the editor both build dims with `productDimsOf`, `categorySlug` included;
  - the obstacle predicates read only the layout, the scene's free items and the polygon.
- **Baselines:** `runGeometryBaselineOf` still calls `runIssues(layout)` without a scene and keeps only G codes, so
  stored designs are unaffected. `RUN_GAP` is W-only, so suppression can only remove warnings: no new BLOCK and no
  autosave break.
- **Complexity:**
  - the index is built once, lazily, only when some run has gaps;
  - per run the cost is openings + same-wall members + all no-go items, with at most 8 runs (schema `max(8)`);
  - `gapExplained` costs O(obstacles) per gap.
- **Termination and robustness:** non-finite footprints are skipped. 1000 m coordinates with 380 items took 17 ms.
- **`cornerModuleMisplaced`:** an exact extraction (`onFace` ≡ `'structureId' in run.wall`).

**2. `fill.ts`**
- The DP plus greedy reconstruction is correct. Taking the largest `w` with `best[s−w] + c(w) = best[s]` cannot strand
  the remainder: any optimal decomposition of `s − w` joined with `w` is optimal for `s`, so it holds no width > `w`.
  The `throw` is therefore unreachable.
- The vector table is pinned verbatim (25 rows) and the residue sweep covers 33–600 cm.
- The forced-filler fallback at 30–32 cm (module alone, 1–2 cm rest at the wall) is reasonable and documented in the
  doc comment.
- The output is deterministic.

**3. `plan.ts`**
- **K1–K5** match the spec vectors exactly, including hinges and the K5 refusal at 56 cm.
- **Corners:** the corner logic is sound on rectangles and L rooms:
  - L blocked with its reason;
  - Kör preselect;
  - the R9 tie-break;
  - sequential corners through `occ` / `occupiedLength`;
  - dead-corner handling;
  - the CORNER_CONFLICT guard.
- **Fridge:**
  - the Solo gap `[wall, wall + 0.05 + W]` is outside the extent and forbidden for wall fill (`fridgeZone`);
  - Ankastre gets its scribe filler and its hinge away from the worktop.
- **Wall units:** the height rule matches OD5. The 1.95 case is correct; see mn1 for the tall height.
- **`editLimits`** follows r4.
- **Gaps:** MJ1–MJ3 and mn1–mn3 above.

**4. `corners.ts` refactor**
- It is behaviour-neutral by construction: `cornerVertex` and `cornerOffsets` are verbatim moves of the old inline
  code, and `assign` maps the same fields.
- The corner and parts goldens are green, and no golden fixture changed in the commit.

**5. Test quality**
- The fill vectors and K1–K5 are external oracles (the spec tables), not self-referential.
- `planCorner` pins the 90° table.
- The property tests use `validateScene` as an independent oracle.
- The weak spots are the generator coverage and the allowances (mn4).

**Implementer notes 5, 8, 10–13, 18–20:** the implementer's report was not available to this reviewer. The behaviour
those notes most likely cover was judged directly from the code:
- the forced-filler fallback: acceptable;
- the `final` optional filler between modules: acceptable;
- the stricter `hasRun`: acceptable;
- the `wallHeight` override stepping through 0.72: acceptable;
- the dead-corner and CORNER_CONFLICT handling: acceptable;
- the property allowances (most likely note 18): not acceptable as they stand (mn4);
- the tall clamp: mn1.

## Re-review (2d0f18ea, 343503be)

**Verdict: approve for 05a2.**
- Every Major from the first review is fixed, and five of the six Minors.
- The server path stays linear. Its new effects are warning-only, and stored designs gain no new BLOCK.
- Three new Minors remain (R-mn1–R-mn3). None of them blocks 05a2. R-mn1 belongs to 05a1b `setCorner`.

### Evidence (read-only)

- **Checks:** scene-engine vitest: 60 files, 1046 tests passed. `tsc` clean. `eslint --max-warnings 0` on
  `packages/scene-engine/src` clean. The U benchmark is now 1.47 ms (was 0.57).
- **Not run:** the API seed e2e and the web `ConfiguredItemMesh` pin (no servers or dist rebuild in this review). I
  read their diffs.
- **First-review probes, re-run on HEAD:**
  - column against the wall: no BLOCK;
  - partition face A and face B, attached and free-standing: no BLOCK, and both faces now get their end panels;
  - soffits: correct;
  - "Boş başla" behind a low window: 2 runs, 3 members;
  - request fields set to `undefined`: the defaults now hold;
  - Built-in fridge and extras at ceilings 1.90, 2.00, 2.02 and 2.05: no BLOCK. A tall that does not fit is dropped
    with `tallTooHigh`.
- **1,480-plan fuzz** (raised areas, soffits, low ceilings, `wallHeight`, `doorSegments`): 0 BLOCKs. Before the fix:
  313 `STEP_STRADDLE`.
- **Server timing:** a 1000 m room with 8 runs and gaps: 18 ms bare; 36 ms with 300 openings and 300 structures added.
- **Residual warnings** in the new property test (563 plans):
  - 4.4 % of plans have a `RUN_GAP 'shift'`;
  - 6.2 % have other run warnings: 18 `RUN_GAP 'filler'`, 11 `WORKTOP_CORNER_OPEN 'angle'`,
    13 `WORKTOP_CORNER_OPEN 'gap'`, 1 `RUN_GAP 'module'`.

### First-review findings

| Finding | Status |
|---|---|
| MJ1 floor steps | **Fixed.** Raised-area edges are 1 mm split points (planner only); the fuzz has 0 `STEP_STRADDLE`. |
| MJ2 structures | **Fixed.** Hard `structure` spans in `runObstacles`, clipped to the band (`bandExtent`); the column probe is clean. |
| MJ3 face B | **Fixed.** Members face their wall (`runMemberRotation`); both faces plan identically, with panels. |
| mn1 low-ceiling talls | **Fixed.** `tallTooHigh` drops talls that do not fit, and `ceilingCheck` is reported. |
| mn2 empty "Boş başla" | **Fixed.** It places the scaffold, and a plan with no run is refused with `'nothing'`. |
| mn3 `undefined` request fields | **Fixed.** Each field is defaulted on its own. |
| mn4 property test | **Fixed.** The generator now covers structures, faces, raised and ceiling areas, no-go items, low and skewed rooms, overrides and door segments. The allowances are narrowed and the residual rates are gated (< 10 % other warnings, < 7 % `shift`). |
| mn5 unlisted pin | **Fixed.** Recorded in the spec's as-implemented block. |
| mn6 run-wide base top | **Open** (nit). `obstacles.ts:254-259` still uses the run-wide maximum, and the as-implemented block does not mention it. Warning-only; one line in the spec would do. |
| Nits | The `fill.ts` early break and the NaN guard are done. The others were not re-checked. |

### Focus points

**1. Server path**
- **Warning-only:** `runIssues(layout, scene, dims, room)` uses the extended obstacles only in `gapExplained`, which
  can only suppress the `RUN_GAP` warning. `runParts` uses them only to suppress `WORKTOP_CORNER_OPEN` (W) at an
  unlinked corner split by an obstacle. `parts.ts` emits no BLOCK at all.
- **Baselines:** `runGeometryBaselineOf` still calls `runIssues(layout)` with no scene and keeps only G codes. The
  `resolveCorners` pairing is unchanged. So a room edit cannot turn a stored design into a BLOCK through this change.
- **Complexity:** the index (door arcs, frame volumes, structures) is built once per call. Each run costs openings ×
  volumes + structures, with at most 8 runs, so it stays linear (36 ms in the stress case above).
- **Slack change:** the RUN_GAP slack grew from 0.15 to 0.30, plus a rule that every obstacle-free part must be
  shorter than 0.30. It explains a little more, and a free part of exactly 0.30 now warns. The `straight-door` pin is
  still green.

**2. `wallEndClearance` shared with `parts.ts`**
- It returns 0 at 90° and above and at reflex vertices, so 90° parts are byte-identical. The corner/parts goldens are
  green, and 2d0f18ea changed no golden fixture.
- **R-mn3:** at acute vertices, stored designs change (details below).

**3. `cornerChangePlan`**
- These are correct, matching the spec matrix:
  - corner modules are removed only at the vertex;
  - the corner-end chain shifts by Δ and ripples;
  - on overflow the far filler is narrowed to 3 cm, then dropped, then the change is refused;
  - L requires owner Q; a blind corner is not allowed on WALL runs; only NONE is allowed off 90°;
  - offsets round up to 0.1 mm;
  - `link` is set for implicit corners.
- Probe on an L kitchen: L → BLIND-Q is correctly refused with `overflow`.
- **R-mn1:** the Δ < 0 case is a problem (details below).

**4. D13 (Boy dolgu and the front-finish end panel)**
- **Line data:** add-only. The new `boy-dolgu` template is a FILLER 0.03–0.15 × 2.00–2.40, and `yan-panel` gains
  `frontFinish` in its finish kinds.
- **Carcass:** `carcassInputOf` reads `frontPanel` from the member's **own** revision payload (`carcass/plan.ts:29`),
  so stored revision-1 panels keep the carcass slot. A test pins both paths.
- **Roles:** the tall filler is classified by `height.max > FLOOR_TALL_MIN_HEIGHT`, so the base filler is unaffected.
- **Snapshots:** the mesh snapshot is additive only. The web perf pin moves by −1 mesh, with the reason given.
- **Planner output:** a Built-in fridge plan (`F5` boy dolgu at 2.35 in the front and carcass finishes, then the
  fridge 60) validates clean.
- **R-mn2:** environments can diverge on what revision 1 means (details below).

**5. Residual warnings: acceptable for 05a2.**
- The flag stays off, the rates are gated so a regression shows, and the angle and obstacle-split worktop corners are
  real information.
- Before the owner phone test (05a4), close the `RUN_GAP 'filler'` cases (18 of 35): a 3–15 cm gap beside a fixed
  module should get a filler, not a warning on a fresh plan.

### New findings

**R-mn1 (Minor, for 05a1b) — When a minimum shrinks (Δ < 0), `cornerChangePlan` moves the whole contiguous chain,
including the far wall-scribe filler, off its wall.**
- **Where:** `cornerChange.ts:110-121`.
- **Scenario:** an L kitchen in a 3.0 × 2.4 room, L → NONE (owner Q).
  - Q's chain shifts −0.90, leaving 0.90 m bare at Q's far wall.
  - P (the joiner) shifts −0.30 (reserve 0.90 → 0.60), and its `F10` floats 0.30 m off the wall.
  - Both stretches lie beyond the run extent, so no warning appears. The kitchen silently loses 1.2 m, the wall end
    becomes an open end, and its scribe filler is pointless.
- **Status:** this is literal to the spec ("Δ < 0 closes up"), but a poor result.
- **Fix:**
  - stop the shifting chain before a member that sits at a wall-closed far end, so the gap stays internal and
    `fillRun` can fill it;
  - or have `setCorner` follow with `fillRun` on the freed span;
  - add the L → NONE round trip to the 05a1b matrix tests.

**R-mn2 (Minor) — `yan-panel`'s finish kinds were edited in place in the seeded v1 line file.**
- **Where:** `renoda-standard-line.v1.json`.
- **Effect:**
  - the live and existing databases get `frontFinish` as revision 2, via `--revise-templates`;
  - a freshly seeded environment (a new e2e database or a re-seed) gets it as revision 1;
  - so `templateRev: 1` of `yan-panel` means different payloads in different environments.
- **Impact:** no stored data changes, but cross-environment fixtures and support debugging can mislead.
- **Fix:** record the divergence in the seed CLI docs and in CV3-02's line-data note, or carry `yan-panel` revision 1
  explicitly in the data.

**R-mn3 (Minor or info, for 05b) — `wallEndClosed` now calls an end closed when it lies within `wallEndClearance` of an
acute vertex.**
- **Where:** `parts.ts:486-493`.
- **Effect on stored designs:** at acute vertices (roughly 1 cm at 89°, 3 cm at 87°), a stored run whose end member
  sits within that distance of the wall:
  - loses its plinth/cornice return and its open-end treatment;
  - gets slightly shorter return lengths in `runCostLines`.
- **Impact:** warning- and cost-only, and intended (R2).
- **Fix:** make sure 05b's price snapshots are taken after this commit, so no stored quote shifts unexplained.
