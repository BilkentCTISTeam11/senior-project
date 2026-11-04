# CV3-04 — Independent architect review (spec rev 1)

Reviewer: independent architect sub-agent, 2026-11-04. Source: `feature/cv3-01a` at 3426b625, read-only. No code was
changed and nothing was run against a database.

**Verdict: APPROVE WITH CHANGES.** Nothing is blocking. Six Major findings must be fixed in spec rev 2 before 04a starts.
The direction is sound: ADR-04-1 (a run-level worktop finish), ADR-04-2 (butt joints built from each module's own zone
parts), derived parts with no CSG, and the a/b/c split.

## What was verified and holds

- **Capability wiring.** `requiredSceneCapabilities` is the single source, and it is used in three places:
  - the API guard (`designs.service.ts:482`, stored ∪ submitted, 409);
  - the copy gate (`sharing.service.ts:248`, any key → 422 while the flag is off);
  - the web (`editor.api.ts:227-231`, read-only via `missingSceneCapabilities`, `EditorPage.tsx:35`).

  Adding `'custom-furniture-v2'` to `SCENE_CAPABILITIES` (`capabilities.ts:9`), and returning it from
  `requiredSceneCapabilities` when a run has `worktop`, covers all three. The share path needs no change, because it
  reads and never writes. The worker has no design-render or thumbnail path, and `apps/mobile` has no `kitchenRuns`
  consumer.
- **Rollback floor.** The statement "the floor moves to 04a" is correct. The run is `.strict()` (`index.ts:523-544`), so
  an older API fails to parse it. `capabilities.ts` is not on `origin/main`: nothing from CV3 has been deployed, so the
  first CV3 deploy carries both 03a and 04a, and the floor is the 04a commit.
- **Flag rule.** Runs are compared through `stable(run)` in `changedCustomFurniture` (`customFurniture.ts:372-386`), so a
  `worktop` change while the flag is off is 422, as the spec says.
- **The `inRun` property claim** follows from the code:
  - `standalone()` returns early when `inRun` (`parts.ts:466-470`);
  - `baseCornerL` returns before `plinth-a/b` and `worktop-a/b` (`:578-587`);
  - `endPanel` skips only its stub (`:723-727`).
- **Recess source.** `recessCutoutsByHost` is pure and has no gate (`recessPlacement.ts:2`, `:242-264`). The gate is the
  API's `resolvedRecessDepth`, so building and testing the hole path with fixture dims is sound and reachable in tests.
  Splitting a rectangular part into `u` columns and `w` intervals is correct for axis-aligned holes inside the
  rectangular region of one piece.
- **Autosave after a room edit.** `RUN_PART_INVALID` depends on the scene and the catalogue only, so a room edit cannot
  cause it. `WORKTOP_CUTOUT_UNCUT` is a WARNING. Neither can block an autosave after a room edit.
- **Inquiry exclusion.** `messaging.service.ts:366` calls `summarizeCost` without `templates`, so with the spec's gate
  `runLines` stays empty there.
- **Perf arithmetic.** The perf room has 4 BASE runs (B3, B0, B1 and the partition PB) and 4 WALL runs (W3, W0, W1, PW):
  `perf-kitchen.ts:69-76`, `:247-258`. That gives 4 × 2 + 4 × 1 = 12 new meshes, within the +14 budget. The ≤ 400
  triangle figure is plausible, because modules in a run lose 24–48 triangles each.
- **Fade and picking mechanics.**
  - `applyItemFade` keeps a no-op `raycast` across a fade: it stores whatever `raycast` it finds and restores it
    (`shellFade.ts:59-71`).
  - It calls `requestLampShadowRefresh` on show and hide.
  - The sun map redraws on any non-view store change (`Lights.tsx:106-139`).

  So §8.4–8.6 work with the existing helpers.

## Findings

### Major

**M1 — RunPartsLayer would read a stale layout.** (§8.2, §6 "same runParts call")

`runFade(...).layout` is documented as frames and membership only. Its key leaves out member depth, height, options and
finishes: "member poses here may be older than the scene" (`apps/web/src/editor/runs.ts:157-163`; `fadeKey` at
`:174-180`). If parts and `inRun` are built from it:
- they disagree with the modules after a depth or height change;
- the plinth's default finish (the first member's `frontFinish`) does not follow a finish change;
- guest positions are not part of the key, so cutouts do not follow a moved guest.

The result is missing or doubled zones.

Fix: add one memoised engine-backed selector, `runPartsFor(room, scene, templates, dims)`.
- Key it on the room, templates, dims, `kitchenRuns`, every member's `config` and `runOffset`, and each recess guest's
  id, parent, position and rotation.
- Use it in all four places: `RunPartsLayer`, the `inRun` lookup in `ConfiguredItemMesh`, the CostSheet, and the
  editor's `WORKTOP_CUTOUT_UNCUT`.
- Moving a free item must not recompute it.

**M2 — The `inRun` predicate does not match the module's own proxy path.** (§4.2, §4.8)

The spec puts a member in `inRun` when it is attached, derived, has a known template and has `lineCarcassKnown`. The web,
however, draws a **proxy box** in three other cases:
- the pinned revision is missing;
- `resolveConfig` rejects the config;
- the carcass has issues.

See `ConfiguredItemMesh.tsx:47-65` (`configuredModulePlan` returns null) and `:104-107` (`slotGeometries` returns null on
`layout.issues`). Such a member can count as `inRun` while it yields no cells, or the run can draw cells over a proxy.
That is the double-draw or missing-draw the spec says cannot happen.

Fix:
- Move the plan resolution into scene-engine: pinned revision, `allowedFinishIds(..., {includeHidden: true})`,
  `resolveConfig`, `carcassInputOf`. For example `moduleCarcassInput(entry, productId, config)`.
- Define `inRun := the member produced at least one zone cell from a feasible carcassLayout(inRun:false)`.
- The web uses the same function for the plan.
- Add a test: a rejected config or a missing revision gives a proxy, the member is not in `inRun`, and the run breaks
  there with closed ends.

**M3 — The hidden-finish semantics contradict themselves, and the baseline key is too coarse.** (§6)

The `RUN_PART_INVALID` row says "hidden ids included". The S-class bullet says a hidden finish is a WARNING on a stored
run and a BLOCK on a new one. With hidden ids counted as valid, no issue is raised at all, so the claimed C1 behaviour
never happens. Modules do it the other way round: placement uses visible ids, and only the stored-item path forgives
(`config.ts:43-52`, `customFurniture.ts:262-276`).

Two further problems:
- `details.key = reason:field` does not name the id, so switching a stored run from one invalid finish to another stays a
  WARNING.
- `templateCatalogOf` turns a failed options read into empty lists (`templateCatalog.ts:62`, `EMPTY_OPTIONS`), which would
  make every finish `unknown-finish` in the editor.

Fix:
- Validate against **visible** ids. The stored baseline then turns an unchanged hidden finish into a WARNING.
- Set `details.key = ${reason}:${field}:${id}`.
- Run the finish checks only when the line's reads are known (`lineCarcassKnown`), as `RUN_PLINTH_MISMATCH` already does
  (`structural.ts:109-112`).

**M4 — The cost joint formula and the slab attribution are wrong.** (§7, §4.4)

`joints = slabs − 1 − cornerJoints` goes negative in the simplest L kitchen. The joiner run has one slab and the one
corner joint is counted on the joiner, so 1 − 1 − 1 = −1. Corner joints are between runs, so they must not be subtracted
from the internal ones.

Also, the L leg-B piece lives in the owner run but shares its `slab` with the joiner's first piece. The spec never says
which run line counts that slab's `lengthM`, `areaM2` and `slabs`.

Fix:
- `joints = (slabs attributed to the run) − 1`, and `cornerJoints` is a separate field.
- A shared slab is attributed to the run that holds its longest piece (the joiner, for an L), and its bounding length is
  measured once.
- The greedy 3.6 m split counts the leg-B length in that slab.
- Add a property test: over all runs, Σ(joints + cornerJoints) equals the physical piece-to-piece joints.

**M5 — The closed-end rule at wall ends is wrong for partitions and reflex vertices.** (§4.3)

"Within `RUN_EPS` of the wall end (`u = 0` or `u = L`)" closes the end. That rule does not hold in two cases:
- A face run's wall end is the free end of a partition (03d). Nothing is beyond it, and the perf seed has two runs on
  such a face.
- At a reflex room vertex the wall turns away, so the end is exposed.

In both cases the end needs a plinth return, front-edge banding and the `exposedEnds` END_PANEL suggestion. Conversely, a
run end that abuts a perpendicular tall member at a checked corner is closed, but by the spec's rule it is "exposed".

Fix: a wall end is closed only at a non-reflex room vertex, or where a face end meets another wall. Every other wall end
is open and is tested like any other end. An end within `RUN_EPS` of a checked corner's tall partner is closed. Add
goldens for a partition free end and a reflex end.

**M6 — Corner reach is undefined at obtuse angles, and the owner's extension is unbounded.** (§4.4)

`joinerReserve` clears the owner's whole band (`corners.ts:162`). At an `angle` corner of θ > 90° the joiner's
front-edge cut lies −D·cotθ in front of its member. For D = 0.6 that is more than 0.15 m once θ > ~104°, which includes
135° walls. The joiner end then stays square and leaves an open triangle in the worktop. `CORNER_GAP` does **not** fire,
because both offsets are at their minimum, so the spec's "CORNER_GAP already warns" is false there.

The reverse problem is on the owner side: the owner's corner piece "extends to the joiner wall line" with no limit. When
`CORNER_GAP` holds the owner module 0.5 m off the joiner wall, an unsupported slab bridges empty floor.

Fix:
- Define the reach per edge as the extension beyond the member's face.
- Cap the owner's extension at its geometric minimum (`ownerWallMin`, or the blind pull) plus `WORKTOP_CORNER_REACH`.
- When either side cannot close, either raise a W issue (`WORKTOP_CORNER_OPEN`, `reason: angle|gap`) or state plainly
  that the corner stays open and leave it to 05a.
- Add goldens at 120° and 135°, and an owner-side `CORNER_GAP` case.

### Minor

- **m1 — The i18n strings must land with the codes in 04a.** `issues.test.ts:78-92` uses
  `satisfies Record<IssueCode, true>`, so `pnpm -r typecheck` fails at 04a when §6 adds the two codes and the strings
  only come in 04c. Move the tr/en texts and the test entries into 04a.
- **m2 — `CostSummary.runLines` must be read as optional on the web, and gated by the flag.** An older API and the share's
  `design.cost as unknown as CostSummary` (`SharePage.tsx:52`) may lack it. Read `cost.runLines ?? []`, and show the
  lines only when `customFurnitureEnabled`, like `configuredLines` (`CostSheet.tsx:56-60`). Web test fixtures that build
  a `CostSummary` are touched in 04b.
- **m3 — Capability rollout notes.**
  - Step 4 ("a v1-only web opens it read-only") is true of the in-repo 04a/04b web, which knows the v2 key. A stale
    pre-04 bundle does not know the key: it opens the design editable and gets 409 on the first save
    (`EditorPage.tsx:103`). That is safe, and in production it cannot happen because 03 and 04 deploy together. Say so.
  - A simpler alternative exists: since v1 has never been deployed, `worktop` could be folded into v1. **Keep v2
    anyway.** It is cheap, it follows the written 03 rule, and it keeps the rule credible for 05+.
- **m4 — The absent-`worktop` default drifts.** "The first non-hidden option" changes when an admin hides that option, and
  every run without `worktop` silently changes its look and cost tier. Have 05a write `worktop` explicitly on every new
  BASE run (as it does `plinth`), and keep the default only as a fallback.
- **m5 — Two plinth details.**
  - At a corner, the owner strip should run to the joiner's **plinth front face** (`d_j − recess`), not to the joiner's
    front line, or it pokes into the toe space.
  - Draw the plinth at the line's `plinthH`, not at `plinth.height`. When `RUN_PLINTH_MISMATCH` is a stored WARNING, the
    carcass still starts at `plinthH` (`baseBox`, `parts.ts:476`), which would leave a gap or an overlap.
- **m6 — Two L leg-B details.**
  - At 85–95°, leg B's back edge also needs scribing to the joiner wall line. That is about 26 mm of wedge at 95° over a
    0.3 m leg, and the shape is still a convex quad.
  - Leg B's UV and grain "length" axis is `w`, so it matches the joiner piece it shares a slab with.
- **m7 — Pieces cut at both ends.** A piece can be cut at both ends, for example the middle run of a U that owns one
  corner and joins the other. If the two cut lines cross inside the w-range, fall back to square ends. Add this to the
  property generator.
- **m8 — Internal faces at cutout columns.** The column prisms leave internal coplanar faces. They show while the run is
  faded, because `applyItemFade` turns the material transparent. Emit only the outer faces and the hole walls; the
  per-cutout budget then drops below 48 triangles.
- **m9 — Small gaps.** A gap between `RUN_EPS` and 0.03 m (below `FILLER_RANGE[0]`) splits the worktop into two slabs
  with two returns. Consider bridging such gaps in the worktop only, with `RUN_GAP` still warning, or add this as an
  owner question.
- **m10 — Fade while a member is selected.** At ≥ 0.5, the whole run's parts stay visible while the neighbouring members
  fade out (`PlacedItemMesh.tsx:1206-1210`), so the worktop floats. This is acceptable; document it.
- **m11 — Tap-through outside the modules.** With raycast off, a tap on the 20 mm overhang or on a corner extension falls
  through to the floor, and a surface drop there targets the floor. Document it, and add a corner-tap case to the
  Playwright list.
- **m12 — Misattributed line refs in §2.** The four line numbers given for the `extrude.ts` helpers are mixed up:
  - `facingQuad` is at `:255`;
  - `mergeMeshData` is at `:277`;
  - `baseboardSegment` is at `:1177` and is not exported;
  - `baseboardCorner` is at `:1239` and is not exported.

  For axis-aligned boxes, `carcass/mesh.ts` already has `boxMesh`.
- **m13 — `labelEn` is missing.** `ConfigLineOptionSchema` requires `labelEn` (`configTemplates.ts:216-227`); the §5
  table lists only `labelTr`.
- **m14 — Perf claims to state.**
  - "Partition base run gets worktop" also gets a default plinth, because an absent plinth means the default. The 12-mesh
    count above already assumes it.
  - The 03 Low Power stress gate already fails (p10 13.2, `CV3-03-validation.md`). Keep the 04 claim to "typical use",
    as the spec does, and do not let a stress result block 04.
- **m15 — The 04b e2e needs the worktop options.** The 04b e2e DB (`keyif_cv3_e2e`) needs the new worktop options seeded
  by its own setup. That is separate from the owner-gated dev re-seed in §10; say so explicitly.

## Items asked, in short

1. **ADR-04-1 and capability.** Correct, and every user of the capability is covered (see "What was verified"). The
   rollback-floor statement is correct. A simpler alternative (folding into v1) exists, but keep v2 (m3). Plan drift:
   §3.1 step 5 also allows a per-module override, which ADR-04-1 drops for the worktop. Note it in the next plan
   revision, together with §4.2.
2. **ADR-04-2.** Correct at L/BLIND/NONE at 85–95° and at acute `angle` corners. It needs M6 for obtuse corners and owner
   gaps, M5 for wall ends, and m6 for the leg-B wedge.
   - Fade ownership follows the members' D10 rule: the owner piece and leg B go with the owner run.
   - The convex-quad claim holds for a single cut. Pieces cut at both ends need m7.
   - Cost needs M4.
3. **Cutouts.** Sound to build and test while unreachable in the product. The split is correct; m8 covers the internal
   faces.
4. **`inRun`.** The idea of a single predicate is right, but it must be the engine's actual cell output (M2), computed
   from a fresh layout (M1). The share page uses the same `EditorShell`/`Viewport`, so it inherits the result. There are
   no worker captures and no mobile-native renderer. Old bundles: m3.
5. **Validation.**
   - The S/W classes are right, and autosave is safe.
   - `worktop` counts as CV3 content for the 422.
   - The hidden-finish semantics need M3, and the i18n must move into 04a (m1).
6. **Cost.**
   - The shape needs M4.
   - Inquiry exclusion holds by the missing `templates`. Keep the planned test.
   - The numeric bounds are fine, with lengths rounded to 1 mm.
   - The DTO goes on `CostResponse` (`room.response.ts:65-77`), and its type must be optional on the web (m2).
7. **Perf.** The budget fits plan §8 and the measured baseline (m14). Tap-through and shadows: m10 and m11. Shadows reuse
   the on-demand map correctly.
8. **Parts.**
   - Order a → b → c is right, with two moves: i18n into 04a (m1) and the e2e options seed in 04b (m15).
   - The seed steps are gated on the owner's go, and the flag stays off until 06. Both are correct.

## 04a re-check (24b38ff3)

Reviewer: the same independent architect sub-agent, 2026-11-04. Read-only. I read the commit diff against spec rev 2
(§3, §4, §6 and §14) and ran `vitest run src/runs src/carcass` in `packages/scene-engine`: 11 files, 215 tests, all
passing. I also read four goldens: `parts-l-90`, `parts-open-135`, `parts-partition-free-end` and `parts-u-blind`.

**Verdict: PASS. 04a may stand as committed.** ADR-04-1 and ADR-04-2 match spec rev 2. M1–M6 are resolved at the engine
level; M1 is resolved on the engine side only, and the web selector is still 04c's job. The implementer's six deviations
are all sound. Two of them need a one-line spec correction. Five small follow-ups remain, and none needs a 04a fix
commit before 04b.

### ADR-04-1: the run worktop and `custom-furniture-v2`

- The schema has `worktop: {finish}` and it is strict (`scene-schema/src/index.ts:542-547`). The tests reject an empty
  worktop, an upstand and a non-id finish.
- `SCENE_CAPABILITIES` holds both keys. `requiredSceneCapabilities` returns v1 and v2 only when some run has `worktop`,
  and v2 always comes with v1 because any run makes the scene custom (`capabilities.ts:20-28`).
- The API guard, the copy gate and the web read-only check need no change, because all three call that function. The
  web still declares v1 only (`editor.api.ts:227`), as §3 intends until 04c.
- Flag rule: unchanged. `worktop` is part of `stable(run)`.
- `RUN_PART_INVALID` sits inside `runStructuralIssues` (`runs/structural.ts:46-75`, `:140-143`), so the stored-scene
  baseline applies (S class).

### M1–M6 at the 04a level

| Finding | Status | Evidence |
|---|---|---|
| M1 stale layout | **Resolved, engine side.** `validateScene` calls `runParts` with its own current-scene `layout` (`validation.ts:1026-1027`), and `runParts` documents that it must never be fed the fade layout. The memoised `runPartsFor` web selector is 04c. | `parts.ts:574-578` |
| M2 `inRun` vs proxy | **Resolved.** `carcass/plan.ts` `moduleCarcassPlan`/`moduleCarcassInput` is the single decision, and the web's `configuredModulePlan` now calls it. `inRun` means the member produced at least one zone cell from a carcass layout with no issues. | `plan.ts:23-53`; `ConfiguredItemMesh.tsx:46-59`; `parts.ts:600-607` |
| M3 hidden finishes, key, empty options | **Resolved.** Only visible ids are valid. The key is `reason:field:id`, and `issueKey` includes `details.key`. The finish checks run only when one line is known with `lineCarcassKnown`. The kind checks (`*-on-wall`, `cornice-on-base`) run regardless. | `structural.ts:56-74`, `:140` |
| M4 cost groundwork | **Groundwork in place.** Leg B carries the joiner piece's `slab` key. `shareSlab` refuses to share past 3.6 m, and the greedy split subtracts the leg length when the shared end is the fixed end. The joint counts themselves are 04b. | `parts.ts:820-835`, `:779-784`; golden `parts-l-90` `q:WORKTOP:1 slab=p:WORKTOP:0` |
| M5 end classes | **Resolved, with one residual (n1).** A room-wall end closes only at a non-reflex vertex, using the same orientation contract as `corners.ts`. A face end closes only at the attached end of an attached partition. A non-merging neighbour closes an end, and so does a checked corner partner's member found by probe. The goldens include a partition free end and a reflex end. | `parts.ts:458-478`, `:480-505` |
| M6 reach caps | **Resolved.** The owner's reach is measured beyond its member face and, for an L, includes the leg-B back scribe. It is capped against `ownerOffsetMin` + `WORKTOP_CORNER_REACH`. The joiner is capped at the reach. If either side fails, `WORKTOP_CORNER_OPEN` is raised as a WARNING with `angle` or `gap`, and the m7 crossing loop also falls back to open. The 135° golden is open with the issue. | `parts.ts:357-403`, `:609-643` |

### The implementer's deviations

1. **`RunPart.frame`** (origin, u and w axes, length axis). Accepted. It is a derived output that is never stored or sent
   over the API, and the cut list and UVs need it.
2. **`ownerOffsetMin` as the minimum.** Accepted, and it is the correct choice. `ownerWallMin` *excludes* the blind pull
   (`runs/types.ts:110`) and `ownerOffsetMin` includes it (`corners.ts:160`). The spec text in §4.4 ("`ownerWallMin`,
   which includes the blind pull") is wrong and should say `ownerOffsetMin`.
3. **Plinth and cornice corner reach rules.** Accepted. The owner strip is cut at the joiner strip's front face, and the
   joiner strip at the owner strip's back face. Both go through the same cap. In a 90° corner without an L the owner
   plinth is *shortened*, so its extension is negative and it never enters the toe space (m5); the L-shaped toe joint is
   visible in `parts-u-blind`, `b:PLINTH:2` and `c:PLINTH:0`.
4. **Open-corner joiner trim** (`trimClear`). Accepted. The joiner's square end is pulled back just enough that the two
   slabs never overlap, and the end is then classified open (banding, return, `openEnds`).
5. **END_PANEL breaks the plinth.** Accepted. This follows from the rule that a member with no plinth zone ends the
   plinth (it reaches the floor), and the neighbouring ends are closed by the neighbour rule.
6. **A default worktop on every BASE run.** Accepted. It is §3's "absent means the first visible option". The
   consequence is that `WORKTOP_CORNER_OPEN` and `WORKTOP_CUTOUT_UNCUT` can now appear on any CV3 scene with a BASE run.
   Both are WARNINGs, so they never block. The 04b perf-seed e2e must still show `CORNER_GAP` as the only issue (§9),
   which also exercises the blind corner's 5 mm pull on the owner cap.

### Follow-ups (minor, none blocking)

- **n1 — An end at an obtuse vertex is classed closed.** `wallEndClosed` closes any end at a non-reflex vertex. At an
  obtuse vertex (beyond `CORNER_ANGLE_TOL`) the next wall leans away, so the module side is partly exposed. In
  `parts-open-135`, `q`'s corner end gets no banding, no return and no `openEnds` entry. Fix: close a wall end only when
  the vertex angle is ≤ 90° + `CORNER_ANGLE_TOL` (for room walls), else classify it open. Fold this into 04b or 04c,
  with one golden change.
- **n2 — Feasibility is checked on a different input than the module renders.** Cells come from the layout with
  `toeRecess := plinth.recess`, while the module's proxy decision uses the line's own `toeRecess`. Admin-side checks make
  a mismatch practically unreachable. For exactness, also require the unmodified `carcassLayout(input)` to have no
  issues before adding the member to `inRun`.
- **n3 — Leg B's back-edge scribe is not recorded.** `endCutsDeci` is 0 for `w`-axis pieces, so the scribe angle is lost
  for a future cut list. Record it now, for example as `scribeDeci`, or note it for CV3-10.
- **n4 — Slab attribution in the spec.** §7 says a slab goes to "the run with its longest piece"; the code always gives
  the joiner's key. Amend §7 to "the joiner run". It is simpler, deterministic, and the same in practice.
- **n5 — Spec wording in §4.4.** Replace `ownerWallMin` with `ownerOffsetMin` (deviation 2).
