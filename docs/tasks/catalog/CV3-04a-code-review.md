# CV3-04a — Independent code review (commit 24b38ff3)

Reviewer: independent code-review sub-agent, 2026-11-04. Scope: commit `24b38ff3` on `feature/cv3-01a` (run parts
engine, `KitchenRun.worktop` + `custom-furniture-v2`, `moduleCarcassPlan` move, worktop line options, three issue codes).
Specs: CV3-04-run-parts.md rev 2, CV3-04-architect-review.md; background CV3-03 rev 2.1, CV3-02 rev 2.2. Read-only: no
source edits, no e2e, no servers, no database.

**Verdict: APPROVE WITH CHANGES.** No blocking finding. One Major finding (a wrong `openEnds` entry at an END_PANEL)
should be fixed before 05a consumes `openEnds`, and it is cheap to fix now. The geometry core is sound. I checked the
merge, gaps, corner reach, L leg B scribe, slab sharing, plinth and cornice corner rules, cutouts and mesh against the
spec and by hand. `inRun` is exactly the cell predicate, the web plan is behaviour-identical, the schema and capability
are correct, and the W codes cannot block a save.

## Checks run

| Check | Result |
|---|---|
| `pnpm --filter @keyif/scene-schema build && … scene-engine build` | OK |
| `packages/scene-engine` vitest | 929 / 929 passed |
| `packages/scene-schema` vitest | 211 / 211 passed |
| `apps/web` vitest: `issues.test.ts`, `materials.test.ts`, `ConfiguredItemMesh.test.tsx` | 50 / 50 passed |
| `pnpm -r typecheck` | green, all packages |
| eslint on the touched engine/schema/web files, `--max-warnings 0` | clean |
| Offline probe (scratch script, not committed): the perf kitchen (`buildPerfKitchenScene` with the frozen line as catalogue, partition included) through `validateScene` + `runParts`; depth step; 135° vertex without a partner; L corner without a joiner; split next to slanted cuts at 80/85/95/100° | see the findings below |

Perf-kitchen probe: `validateScene` issues are exactly `CORNER_GAP:WARNING:perf-06`, so `PERF_EXPECTED_ISSUES` still holds
with the default worktop on every BASE run. There are 17 `inRun` members, and no `WORKTOP_*` warning.

## Major

### MJ1 — An end capped by an END_PANEL module is reported as open (`openEnds`), so 05a would propose a second panel
`packages/scene-engine/src/runs/parts.ts:471-497` (`classify`), `:683-689` (the `openEnds` push).

- The END_PANEL's base-height `WORKTOP_STUB` merges into the worktop strip (spec §4.2). When the panel is the outermost
  member, the strip's end cell is the panel itself.
- `classify` then finds:
  - no non-merged neighbour (the panel is in `own`);
  - no wall end;
  - no corner partner.
- So the end is `'open'`, and an `openEnds` entry is pushed at the panel's outer face.

**Reproduced on the perf kitchen.** Run `perf-run-b3` gives `open=[{"side":"start","u":0.432}]`, which is exactly the outer
face of `yan-panel` perf-10 (from 2750, width 18 on wall 3). The plinth there is correctly closed (the panel is next to
it, so there is no return).

**Why it matters.** `openEnds` is the 04a contract that 05a uses to "propose an END_PANEL at open ends" (O3). Every kitchen
whose user already placed an end panel would be offered a duplicate. The worktop's `widthB` banding at that end is right,
though: the worktop edge above the panel is exposed.

**Fix.**
- Give an end whose end cell belongs to an `END_PANEL` member a separate class, for example `'panel'`, or a flag. It keeps
  the worktop banding and the flush end, gets no `PLINTH_RETURN` (already true) and gets **no `openEnds` entry**.
- Add the perf-b3 case, or a straight run ending in `endPanel`, to the unit tests or a golden. None of the 10 goldens has
  an END_PANEL at a run end.

## Minor

### mn1 — L leg B's open far end gets a plinth return but no `openEnds` entry
`parts.ts:683` pushes `openEnds` only for `s.axis === 'u'` strips. Probe: an L corner with no joiner run gives a leg-B
`PLINTH_RETURN` (`q=0,8820 5320,8820 5320,9000 0,9000`) and leg-B worktop `widthA` banding. `openEnds` lists only
`end@1.5`.
- **Failure:** 05a never proposes the end panel that the open leg-B side needs. The implementer flagged this.
- **Fix:** emit an entry for leg B too. That needs a way to express a `w`-side end (`side: 'legB'` plus the owner member
  id, or `{runId, memberId}`). Alternatively, record in the spec that an L without a joiner is 05a's job, and have 05a
  derive it from `CornerResolution`. Decide this before 05a.

### mn2 — A run end at an *obtuse* room vertex is classed closed (no banding, no return, no `openEnds`)
`parts.ts:452-463` (`wallEndClosed`): closed whenever the vertex is not reflex.

- At an obtuse vertex without a closing corner, the square end touches the wall only at its back corner. The probe at 135°
  with no partner run shows the `q:WORKTOP:0` low-u end unbanded and no return. The wedge in front is visible:
  0.62·cot(180° − θ), so 0.11 m at 100° and 0.62 m at 135°.
- The same happens on the owner side of an `angle`-open corner (golden `parts-open-135.txt`: `q:WORKTOP:0` has no
  `widthB`).
- **Failure:** the cut list ships an unbanded visible edge, and the toe space shows from the side, in rooms with bay or
  angled walls.
- This follows spec M5 to the letter ("not reflex"), so it is a spec gap, not an implementation slip.
- **Fix:** close a wall end only when the interior angle is ≤ 90° + `CORNER_ANGLE_TOL`. Otherwise classify it open; with
  an obtuse `angle` corner, the `WORKTOP_CORNER_OPEN` warning already covers the joint. Record this in the spec's
  "As implemented" note.

### mn3 — Tests listed in spec §9 that are missing or weaker than stated
`runs/parts.test.ts:404-456` and the goldens.

1. **m7 crossing fallback.** It is never executed. My analysis: under the reach limits and valid layouts the two cut
   lines cannot cross in practice. At acute angles the cut lies within about 0.02 m plus a small slant of the member face,
   and the smallest module is 0.03 m. So the branch is defensive code with no test. Add a direct unit test that builds a
   strip with two crossing cuts, or a narrow U on a trapezoid room. Do not leave it unverified.
2. **The property generator.** It covers only two-run L/NONE kitchens at 80–120°. The spec asks for "pieces cut at both
   ends" (U), and 95°/135° and blind corners are not generated.
3. **"Every `inRun` worktop cell covered once."** This samples only the member's centre point. Corner extensions, trims
   and split joints are not checked for gaps. Sample a grid inside each zone instead, minus the trimmed or cut regions,
   which must be covered by the partner.
4. **No-overlap.** It is checked only between parts of the same role, so `PLINTH` × `PLINTH_RETURN` and plinth versus a
   corner partner's return are never checked. Treat `PLINTH` and `PLINTH_RETURN` as one group.
5. **"Parity: the editor and the server `evaluate`."** Trivially true while both call `validateScene`. If 04c's
   selector becomes a second call site (mn4), add the parity test there.

The goldens are self-generated (`toMatchFileSnapshot`). They are backed by real hand-computed assertions in
`parts.test.ts`. I re-derived these by hand and they agree:
- 2.0 m × (0.6 + 0.02) × 0.04 slab;
- return at u 1.982–2.0, w 0–0.532;
- leg B 0.28 × 0.62;
- 85/95° → 50 deci;
- blind owner to x = 4, joiner from z = 0.62;
- plinth owner strip from 0.55, joiner to 0.532;
- 4.5 m → 3.6 + 0.9, and with a sink → 2.7 + 1.8.

I also checked the L-87 and U-blind goldens by hand:
- the leg-B scribe, (0.0325, 0.62) → (0.0472, 0.90), matches the leg-A cut and the joiner's cut at w = 0.90;
- leg-B and joiner plinths meet at (0.58–0.598, 0.90);
- the shared slab is `a:WORKTOP:0`.

### mn4 — `validateScene` now runs `runParts` on every validation, and 04c will run it again in the selector
`validation.ts:1026` (`if (layout.runs.size) issues.push(...runParts(...).issues)`).

- Spec §6 says the editor's W issues come from the §8.2 selector. Here, the editor gets them from `validateEditorScene`
  → `validateScene` (`editor.store.ts:625`), which re-runs `resolveConfig` + `carcassLayout` for every member on every
  validation.
- 04c's `runPartsFor` will compute the same result again for rendering.
- This is correct (same scene, same function), but it doubles the cost and departs from the spec.
- **Fix in 04c:** either let `validateScene` accept a precomputed `RunPartsResult` (an option), or accept the double cost
  after measuring it on the perf kitchen (spec target ≤ 1 ms for 8 runs and 60 members), and update §6 to say where the
  editor's W codes come from.

### mn5 — Slab split: the cutout-band rule is not absolute, and a split piece is not re-checked
`parts.ts:808-812`, `:818-827`.

- When every reachable boundary lies in a cutout band, `pool = reachable` splits inside the band anyway. The result is a
  `WORKTOP_CUTOUT_UNCUT joint` warning instead of the spec's "never inside a cutout band". That is acceptable behaviour,
  but it is undocumented. Say so in the spec, or prefer an earlier boundary (more slabs) before giving up.
- The split pieces keep `s.lo`/`s.hi` on the first and last piece without the `cutValid`/crossing check. Within today's
  reach limits a crossing is not reachable (see mn3.1), so no failure was found. A one-line guard would keep the "convex
  quad" invariant explicit: assert that `cutAt(lo, w) < split − RUN_EPS` at w0 and w1, else square.

### mn6 — Floor-step ends are classed closed (`parts.ts:480-484`)
- A neighbour member that does not merge (a raised-area step, or a depth step on lines that allow other depths) closes
  the end.
- At a floor step the higher worktop's end stands proud by the step height (5 cm in the test), and that edge is
  unbanded.
- On the Renoda line every base depth is fixed at 0.6, so a depth step cannot happen today.
- **Fix:** when the neighbour's band differs (`y` or `w` beyond `RUN_EPS`), band the exposed end. It can stay out of
  `openEnds`. Otherwise record it as accepted.

### mn7 — A finish on an empty run is unchecked, then becomes a BLOCK when the first module is added
`runs/structural.ts:140` (`entry` needs a member) with `:72` (`else if (entry && …)`).
- A run stored with no members and a hidden or unknown `plinth`/`worktop`/`cornice` finish raises no issue, so the
  stored baseline has no key.
- When the first member is added, `unknown-finish` fires as a BLOCK, and the save is 400 until the finish is changed.
- 05a writes visible ids, so this needs an admin to hide the option between the two edits, or a hand-made scene.
- **Fix:** document it. Or, when a run has no member, check the finish against the line named by its first member later,
  and soften `unknown-finish` for an unchanged run field (`stable(run.worktop)` equal to the stored one) rather than by
  the issue key alone.

## Nits

- **n1** `RunPart.frame` (`parts.ts:72`) and the leg-B / return `lengthAxis: 'w'` are not in spec §4.1. They are useful
  for the mesh and the cut list, so add them to an "As implemented 04a" block.
- **n2** The leg-B back-edge scribe is recorded only in `quad`. `endCutsDeci` is `[0, 0]` for `axis: 'w'` pieces
  (`:857`), so a cut list reading only the fields loses the scribe angle. Consider `scribeDeci` or a note.
- **n3** The spec text in §4.4 names `ownerWallMin (which includes the blind pull)`. The code uses
  `corner.ownerOffsetMin` (`:370`), which is the field that actually includes the pull (`corners.ts:160`). The code is
  right; fix the spec wording.
- **n4** `partsMesh.ts:62-77, 93-96`. A cutout touching `w0`/`w1` exactly, which the `outside` check allows with
  equality (`parts.ts:704`), leaves the outer side face spanning the hole plus a coplanar hole wall. The outer side
  faces also form T-junctions with the column caps. Either reject a hole closer than about 1 mm to the edge as `outside`,
  or split the side face.
- **n5** `trimClear` (`parts.ts:397`) tests plan overlap only and ignores the `y` bands. Two pieces at different heights
  (a floor step at an open corner) would be trimmed although they do not collide.
- **n6** The cornice ceiling clip samples 3 × 2 points (`:248`). A narrow ceiling drop between the samples is missed. This
  is fine for v1.
- **n7** The `ROLE_ORDER.indexOf` inside the sort comparator and `groups.set(key, [...spread])` in `runPartsToMeshData`
  are O(n²). This is irrelevant at kitchen sizes.

## The implementer's notes, judged

| Note | Judgement |
|---|---|
| New `RunPart.frame` field | Fine. It is additive and needed by the mesh (`localPlan`) and the cut list. Record it in the spec (n1). |
| `ownerOffsetMin` as the reach base | Correct, and what M6 intends: it includes the blind pull. The spec wording is off (n3). Verified: blind golden, perf blind 5 mm pull, 80° acute case (extension 0.105 − min 0.105 = 0). |
| Plinth/cornice corner rules | Correct against m5:<br>• the owner strip is cut on the joiner's plinth front face (`jStrip.w1`), and the joiner on the owner's back face (`oStrip.w0`);<br>• at an L the joiner runs to leg B's end (`legB.w1`), and leg A closes on leg B through the inner-joint rule (`:478`);<br>• hand-checked on the L-87 and U-blind goldens. |
| Open-corner joiner trim | A sensible extension: no overlap is left at an open corner. Only plan overlap is used (n5). The trimmed strip is covered by the owner piece, so no zone goes missing. |
| END_PANEL breaks the plinth | Correct: the panel goes to the floor, so both sides are closed and there is no return. The outer end of a panel at a run end is wrong in `openEnds` (MJ1). |
| Leg B open-end return without an `openEnds` entry | The return is right. The missing entry needs a decision before 05a (mn1). |
| `RUN_PART_INVALID` details | Match §6: `{runId, reason, field, id, key: reason:field:id}` and `itemIds: []`, so `issueKey` carries runId + reason + key. A wrong-kind reason takes precedence over the finish check (one issue per field). Gated on one line + `lineCarcassKnown`. The baseline WARNING/BLOCK behaviour is tested (`parts.test.ts:355-365`). |
| Crossing-cut fallback untested | Confirmed. It is practically unreachable under valid layouts, but must get a direct test (mn3.1). |
| Slab-sharing rule | Fine. The leg-B length counts against the corner piece's budget only when the corner is the fixed end. Otherwise sharing is skipped when it would pass 3.6 m, and the leg stays its own slab. Cost (04b) must count that case as two slabs, which the attribution rule already does. |
| Default worktop on every BASE run → `WORKTOP_*` warnings on existing scenes | Acceptable, with no autosave BLOCK risk:<br>• both codes are `severity: 'WARNING'`;<br>• the softening loop (`validation.ts:1034-1043`) touches only BLOCKs;<br>• `ok` counts only BLOCKs;<br>• the API e2e (`kitchen-runs.e2e.ts`) asserts BLOCK lists only;<br>• the perf-seed e2e exact list still holds (offline probe: `CORNER_GAP` only);<br>• nothing is deployed and the flag is off.<br>A throw inside `runParts` would turn every run-scene save into a 500. I found no unguarded `!` on a path that can be undefined: ctxs exist only with a frame, `inRun` implies a pose, and the pools are non-empty before `Math.max`. |

## What was verified and holds

- **Cells and `inRun` (M2).**
  - Cells come only from `carcassLayout({...input, toeRecess: plinth.recess, inRun: false})` of a derived, posed,
    feasible member (`parts.ts:574-585`), and `inRun` gets exactly the members with at least one cell.
  - `toeRecess` (R) changes only the two plinth boxes (`carcass/parts.ts:468, 583-584`), and no issue reads it.
  - So the run's feasibility verdict equals the web's, and the run draws exactly the removed parts.
  - The new carcass property test (`carcass.test.ts:163-171`: every config × handle, `inRun` parts = standalone minus
    `PLINTH`/`WORKTOP_STUB`) closes the module side. A zone can therefore not be drawn twice. It can go missing only where
    a corner cut or trim hands it to the partner piece.
- **Web parity.** `configuredModulePlan` is behaviour-identical. It has the same `lineCarcassKnown`, revision,
  `includeHidden` and `resolveConfig` gates, and the handle style from the resolved config. `inRun` is still `false`.
- **Geometry.**
  - Front overhang +0.02 on `+Z`, or on leg B on `+X` with the start at leg A's overhung front.
  - Bridging below 0.03 m when no member stands in the gap. END_PANEL and filler gaps are not bridged.
  - A tall unit breaks the worktop only.
  - The 3.6 m split is greedy from the fixed end at member boundaries.
  - A butt joint goes owner → joiner wall line and joiner → owner front (or leg-B end).
  - Reach is measured beyond the member face, and the owner's reach less `ownerOffsetMin`.
  - `angle`/`gap` classification.
  - Reflex, not-adjacent and detached ends are square.
  - Partition free ends are open, and attached face ends closed.
  - The cornice sits on WALL runs only, with its height clipped to the ceiling and dropped below 0.02 m.
  - The plinth is drawn at the line's `plinthH`.
- **Cutouts.**
  - Alignment is taken modulo 90° against the host pose, with the quarter-turn swap.
  - The `joint` test uses the rectangular part (inside both end cuts), and `outside` uses the overhung `w` range.
  - The mesh emits columns between the hole edges, with solid `w` intervals per column. There are no internal faces;
    test: one hole = 32 tris, that is +20 over a plain prism, within the ≤ 32 budget.
- **Schema and capability.**
  - `worktop: {finish}` is strict and optional.
  - `requiredSceneCapabilities` returns `[v1, v2]` only when a run has `worktop`, else `[v1]` for CV3 scenes.
  - The in-repo web still declares v1 only, so it opens a worktop scene read-only until 04c, as spec §3 step 4 says.
  - The flag-off rule covers `worktop` through `stable(run)` (`customFurniture.ts:386`).
- **Validation.**
  - `RUN_PART_INVALID` sits inside `runStructuralIssues`, so it is S class with the stored-baseline softening.
  - Only visible ids are accepted.
  - The `RUN_PLINTH_MISMATCH` refactor is semantics-preserving.
  - The i18n entries are present, and typecheck is green.
- **Line data.**
  - The five options have `labelTr`/`labelEn`, `tier` 0/0/0/1/2 and `worktop.*` material keys.
  - `colourHex` matches the web definitions.
  - The change is add-only, and the frozen-file note is updated.

## Recommended before 05a / during 04b–04c

1. Fix MJ1 and add its test. This is a few lines in `classify` and the `openEnds` push.
2. Decide mn1 (leg-B `openEnds`) and mn2 (obtuse wall ends), and record them in an "As implemented 04a" block of the
   spec, together with n1 and n3.
3. Close the test gaps in mn3:
   - a direct crossing test;
   - the U / 95° / 135° / blind generator;
   - grid coverage;
   - plinth × return overlap.
4. In 04c, either feed the selector's result to `validateScene` or measure the double cost (mn4).
