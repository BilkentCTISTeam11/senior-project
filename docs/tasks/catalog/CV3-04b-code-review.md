# CV3-04b — Independent code review (commits cfd62990 and 4e708d8b)

Reviewer: independent code-review sub-agent, 2026-11-04. Scope:
- `cfd62990`: the CV3-04a review fixes. These are MJ1 and mn1–mn7 of
  [CV3-04a-code-review.md](CV3-04a-code-review.md), plus n1–n5 and nit n7 from the architect re-check.
- `4e708d8b`: CV3-04b. It adds `runs/runCost.ts` and the `summarizeCost(…, dims?)` signature, `CostResponse.runLines`
  with the OpenAPI and client regen, `dims` in evaluate and the share, the perf seed code, and the tests.

Spec: [CV3-04-run-parts.md](CV3-04-run-parts.md) rev 2.1 (As implemented 04a/04b, §7, §9, §11, §14).

Read-only. I made no source edits and ran no e2e, servers or database.

**Verdict: APPROVE WITH CHANGES.** There is no blocking finding.
- **The 04a fixes.** `cfd62990` resolves MJ1, mn1–mn7 and arch n1–n3 as claimed. I found no regression in the goldens
  or the behaviour.
- **The cost lines.** `runLines` is correct for the cases the spec names: slab attribution, joints, corner joints,
  cutouts, units, and keeping run lines out of totals, vendors and inquiries.
- **One Major (MJ-1).** The new engine call on the public share sits outside the share's own "never fail the share"
  guard. The fix is cheap and should land before 04c.
- **The rest.** The other findings are minor: consistency, test strength and spec hygiene.

## Checks run

| Check | Result |
|---|---|
| `pnpm --filter @keyif/scene-schema build && … scene-engine build` | OK |
| `packages/scene-engine` vitest | 946 / 946 passed (55 files) |
| `packages/scene-schema` vitest | 211 / 211 passed |
| `pnpm -r typecheck` | green, all 9 packages (api, web, worker, mobile included) |
| eslint `--max-warnings 0` on runCost(.test), parts, cost, customFurniture, validation, designs.service, room.response, perf-kitchen, kitchen-runs.e2e | clean |
| Hand checks | the new goldens `parts-end-panel`, `parts-l-no-joiner`, and the `open-135` and `l-87` diffs; the open-135 quads for a false corner joint (none: the pieces are 0.26 m apart at the corner) |

## (1) cfd62990: the 04a fixes

| Item | Status | Evidence |
|---|---|---|
| MJ1 END_PANEL end | **Resolved** | A new `panel` class (`parts.ts:523-527`) is checked after the wall, neighbour and corner checks, so a panel against a wall stays closed. It is banded (`banded()`), with no overhang, no return and no `openEnds` entry. The plinth ends at the panel as `closed` (non-merged neighbour). Golden `parts-end-panel`: `open=-`, `e:lengthA+widthA`, plinth 1.2 m with no return. Unit test covers it with and without the panel. |
| mn1 leg-B open end | **Resolved** | `RunOpenEnd` union `{side:'legB', u, w, memberId}` (`parts.ts:81`); pushed once per L module for WORKTOP/PLINTH leg-B strips (`:724-728`). Golden `l-no-joiner`: `legB@0/9000:l`, leg-B return at w 0.882–0.9. No consumer of `openEnds` exists yet (05a), so the union change breaks nothing. |
| mn2 / arch n1 obtuse wall end | **Resolved** | `wallEndClosed` (`:478-481`): reflex → open, else open when interior angle > 90° + `CORNER_ANGLE_TOL`. Interior angle via `acos(−a·b)` is right for a CCW polygon. `open-135` golden updated deliberately (q start now open, banded, second return); unit test at 95/100/135°. |
| arch n2 member buildability | **Resolved** | `carcassLayout(input).issues.length` now gates every member before the recess variant (`:610-612`), the WALL path keeps it. No direct test (see mn-6). |
| mn3 tests | **Resolved** | `cutsCross` exported and tested directly; the generator now covers U, 80–135°, blind and L; there is grid coverage of every zone; PLINTH and PLINTH_RETURN are checked as one group. |
| mn4 precomputed parts | **Resolved** | `ValidationOptions.runParts` (`validation.ts:1033`); test proves the issues come from the passed result. |
| mn5 split guard | **Resolved in code, weakly tested** | `splitWorktop` filters boundaries that would cross an end cut (`:850-853`). The test assertion is vacuous (mn-5 below). The band-only fallback is documented. |
| mn6 step ends | **Resolved** | `step` class when a non-merged neighbour's worktop strip is lower (`y1`) or shallower (`w1`) (`:503-509`); banded only. Unit test shows the higher piece banded at both ends, the lower ones not, `openEnds` unchanged. |
| mn7 empty-run finish | **Resolved, slightly too wide** | `runFinishes` baseline `runId:field:id` softens `unknown-finish` (`customFurniture.ts:197-203, 234-238`). Unit test covers the empty run and a changed finish (BLOCK); e2e covers a hidden-later finish. The softening ignores the line (mn-3). |
| arch n3 leg-B scribe | **Resolved** | `deci()` now applies to `w`-axis pieces; `l-87` leg B `cut=30,0`. The spec documents index 0 as the back scribe. |
| n4 hole edge | **Resolved** (with a nit) | `HOLE_EDGE_MIN = 1 mm` to `w0/w1` (`:744`). On a leg-B piece `w` is the length axis, so the rule guards the ends instead of the front and back there (nit n-1). |
| n5 trim heights | **Resolved** | `trimClear` returns early when the `y` bands do not overlap (`:405`). No test (mn-6). |
| n7 quadratic sort/spread | **Resolved** | `ROLE_ORDER` record; `runPartsToMeshData` pushes in place. |

## (2)–(5) 4e708d8b: the cost lines

### What holds

- **Slab attribution.** `slabRun` maps each piece key to its run, so a slab goes to the run whose piece key it carries.
  - A shared L leg B carries the joiner's key, so it goes to the joiner. The unit L case gives q `1.5 m / 1 slab /
    0 corner joints` and p `1.48 m / 1 slab / 1 corner joint`: 1.2 m plus the 0.28 m leg B, counted once.
  - Sharing requires the same look, so `finish` taken from `own[0]` matches the slab's finish.
- **Joints.** A joint is a pair of touching pieces of different slabs, at overlapping heights. It is internal when
  both slabs belong to one run, and otherwise a corner joint on the corner's joiner.
  - **The deviation from the spec is justified.** `max(0, slabs − 1)` would count a joint across a tall unit or a
    gap.
  - The spec's rev 2.1 text records it, and it equals `slabs − 1` on a continuous worktop.
  - An unshared leg B (sharing skipped over 3.6 m) gives one internal joint (leg A to leg B) plus one corner joint
    (leg B to the joiner). Both are physically right.
- **Units.**
  - `sizeMm` is in 1/10 mm (`PART_UNITS_PER_METRE = 10 000`); dividing by `UNITS = 10 000` and `m3` gives metres to
    1 mm.
  - `areaM2` is Σ `polygonArea` (absolute) of the world quads, to 0.0001 m². That is gross area: holes are not
    subtracted, which suits a per-m² hook.
  - The cornice `heightM` is the max `sizeMm[1]`, after the ceiling clip.
- **Exclusions.**
  - A detached run has no `result.runs` entry, because `runParts` skips runs without a frame. There is a unit test.
  - A run without a known line gives no line (`lineId === undefined`, so `continue`).
  - `runLines` never reaches `lines`, `vendors` or `total`.
  - `messaging.service.ts:366` passes no templates, so `runLines` is empty there. The `DesignSnapshot` copies named
    fields only, so the inquiry snapshot cannot carry run lines even if that changes. The e2e asserts it.
- **The share.**
  - `priced`, `templates` and now `dims` are filtered to published products (`designs.service.ts:470-474`).
  - Cutout rects come from `recessCutoutsByHost(scene, dims)`, so an unpublished guest yields no rect and no
    `guestId`.
  - A run whose templates are all unpublished has no `lineId` and gives no line.
- **Callers.**
  - API: evaluate (save, check, GET) and the share pass `dims`.
  - Messaging: no templates, by design.
  - Web: the CostSheet is unchanged (see mn-2).
  - Worker and mobile: no callers.
  - Tests: positional args, so they are still valid.
  - Typecheck is green everywhere.
- **Backward compatibility.**
  - No server path stores a `CostSummary`. The inquiry snapshot is a separate named-field type, and the share computes
    its cost live.
  - `SharePage` casts `design.cost`, and nothing reads `runLines` yet. 04c must read it as `cost.runLines ?? []`, as
    the spec says.
- **DTO.**
  - `CostResponse implements CostSummary` with `runLines!: CostSummary['runLines']`, so the TypeScript types match the
    engine exactly.
  - OpenAPI has untyped objects, like `configuredLines` and `lines`. The client is regenerated.
- **Perf seed code.**
  - `buildPerfKitchenScene` throws a clear message unless both `oak` and `white-quartz` are visible worktop options.
    The e2e asserts the message.
  - `CAPABILITIES` holds v1 and v2.
  - B3/B0/B1 get the plinth and oak; PB gets white quartz and the default plinth; the wall runs get cornices.
  - The e2e checks that the issues are exactly `PERF_EXPECTED_ISSUES` and lists the run finishes.
  - No seed was run. Nothing in the diff touches `keyif_cv3`.

### Major

#### MJ-1 — The public share now runs `deriveRuns` + `runParts` outside its "never fail the share" guard
`apps/api/src/rooms/designs.service.ts:474` → `cost.ts:249` → `runs/runCost.ts:77-78`.

- **The contract.** `shareView` wraps normalisation (`deriveRuns`) in a try/catch on purpose (03b review m2,
  security 3). Its doc comment says "A normalisation failure never fails the share".
- **What changed.** Before 04b the share's `summarizeCost` did no run-engine work. Now it calls `deriveRuns` again and
  then `runParts`, with no guard.
- **Why this input is risky.** The share uses a catalogue filtered to published products. That input never passes
  through `validateScene` on save: the save validated the full catalogue.
  - A member whose template is unpublished turns into a non-template member mid-run.
  - Stored scenes from before 04a never went through `runParts` at all.
- **Failure.** Any throw in this untested combination, or a future regression in `runParts`, turns a public share
  link into a 500 for the viewer. Today the same fault would only drop the poses.
- **Fix (either option).**
  - Wrap the run-lines part. For example, add a `runLines` option to `summarizeCost` and compute the lines in
    `shareView` inside the existing try/catch, falling back to `runLines: []` with the same class-only log line.
  - Or catch inside `summarizeCost` when the caller asks for it.
  - Add a unit test with a run whose template is missing from `templates` and whose `dims` lack it. The test should
    show that `runCostLines` returns no line for it and does not throw.

### Minor

#### mn-1 — Cutouts follow the run that owns the piece, not the run that owns the slab
`runs/runCost.ts:109-115`.

- **The inconsistency.** `cutouts` is built from `own` pieces, which includes the owner's L leg-B piece. That piece's
  slab, however, is attributed to the joiner (`slabs`, `lengthM`, `areaM2`). `runParts` does accept a hole on a
  `w`-axis leg-B piece (`parts.ts:734-747`).
- **Failure.** A hob or sink on an L module's leg B is listed on the owner's line while its slab is priced on the
  joiner's. A 05b quote that prices per slab, or a cut list built per run line, then puts the hole on the wrong slab.
- **Fix.** Collect cutouts from the attributed `slabs` pieces, the same set as `lengthM`. Add the L-with-a-sink-on-leg-B
  case to `runCost.test.ts`.

#### mn-2 — The editor now runs `deriveRuns` + `runParts` for every scene change, without `dims`, through `useCostSummary`
`apps/web/src/editor/sheets/CostSheet.tsx:44`, used by the always-mounted `EditorShell.tsx:60`.

- **Cost.** `summarizeCost(scene, priced, room, templates)` now computes `runLines` on every scene change in the shell,
  while the sheet is closed too. That is a third `runParts` per edit, after `validateEditorScene`.
- **Divergence.** It runs without `dims`, so there are no cutout rects. The slab split (cutout bands, `splitWorktop`)
  and `cutouts` then differ from the server's.
- **Failure.**
  - Edits on a large kitchen get slower: §9's budget assumes one `runPartsFor` selector.
  - If 04c reads `runLines` from this hook, the client shows different slab and joint counts from the server.
- **Fix.**
  - Until 04c, keep run lines off in the web: add an option such as `summarizeCost(…, { runLines: false })`, or pass a
    precomputed `RunPartsResult`, as mn4 did for validation.
  - In 04c, feed the lines from the `runPartsFor` selector with the editor's dims. Record this in §8.

#### mn-3 — The `runFinishes` softening ignores the line, so a run moved to another line keeps a foreign finish as a WARNING
`packages/scene-engine/src/customFurniture.ts:234-238`.

- **The mechanism.** The baseline key is `runId:field:id`. A stored run on line A with `worktop: oak` gets its
  members replaced by modules of line B.
  - If `oak` is not a visible option of B, `unknown-finish` is softened to a WARNING and the save goes through.
  - Before `cfd62990` this was a BLOCK, because the stored scene had no issue key.
- **Failure.** The scene stores a finish the run's line does not offer. `runLines[].worktop.finish` then names an
  option that 05b cannot price by tier.
- **Fix.**
  - Include the line in the key: `runId:lineId:field:id`, with the line from the run's first template member, as
    `runStructuralIssues` already resolves it. An empty stored run has no line, so keep the key without a line for it.
  - Or soften only when the run's line is unchanged.
  - Add a unit case for the line switch.

#### mn-4 — The share's run lines are re-derived from the filtered catalogue, not from the poses the share shows
`runs/runCost.ts:77` (as called from `designs.service.ts:474`).

- **The intent.** `shareView` derives poses with the whole catalogue "so the share shows exactly what the owner sees"
  (the WALL top uses every member).
- **What happens.** `runCostLines` then calls `deriveRuns` again on that scene with the published-only `dims` and
  `templates`.
- **Failure.** When an unpublished member affects the derivation, the share's cornice `heightM` and lengths can differ
  from the geometry the share draws. One example is a WALL run's top alignment from an unpublished tall unit.
- **Fix.** Let `runCostLines` accept a precomputed `{derived scene, layout}` (or a `RunPartsResult`). In `shareView`,
  derive with the full catalogue and filter only the parts and cutouts of published members. Or document that the
  share's quantities cover published modules after re-derivation. This touches the same lines as MJ-1, so the two can
  be fixed together.

#### mn-5 — Test assertions that cannot fail
- **`parts.test.ts:435` (mn5 "never meets an end cut").** `cutsCross(null, null, …)` returns `false` by definition.
  - The loop asserts nothing, and the run in that test has square ends anyway.
  - Use a case where a split happens next to a slanted corner cut, for example the 80° L with a long joiner. Assert
    `!cutsCross(lo, null, {…, u1: joint})` on the real cut, or check that each piece's quad is convex.
- **`runCost.test.ts:94-110` (M4 property).** The "physical" count uses the same predicate as `worktopJoints`
  (`convexPolygonsOverlap(…, -1e-4)` on different slabs).
  - So it only proves that every touching pair is partitioned across runs. That is still useful, but it does not prove
    that the count is physically right.
  - It also omits the `y`-overlap filter. That makes no difference without steps, but the two would drift apart with
    steps.
  - The generator stays at 85–95° with L only at 90°, so U kitchens and 120/135° corners are never summed.
  - Fix: reuse `randomKitchen` from `parts.test.ts` (U, blind, 80–135°), and add one hand-counted U case: 3 runs, 2
    corner joints, 0 internal joints.
- **`config-line-seed.e2e.ts:392`.** `total === Σ vendor subtotals` is true by construction (`cost.ts:252`). Asserting
  that `runLines` adds nothing would need a scene where run lines exist and the priced lines are known.

#### mn-6 — Fixes with no test of their own
The following fixes have no direct unit test; each needs a small one:
- arch n2: a member with a buildable run recess but an unbuildable own layout is not `inRun`;
- n5: `trimClear` at different heights;
- the share's published filter for `runLines`: an unpublished sink guest gives no cutout, and an unpublished-only run
  gives no line. The e2e share case has everything published.

The e2e "a new run with a hidden finish → 400" (`kitchen-runs.e2e.ts:597-599`) uses a **new design**. It never tests
the scoping that matters for mn7: a new run id, in a design that already holds the hidden finish on another run, must
still be a BLOCK. Add that case.

#### mn-7 — OpenAPI marks `runLines` required while its description says "read as optional"
- **Where.** `room.response.ts:73-80` and `openapi.json` `required: [..., "runLines", ...]`.
- **Effect.** The generated type is `runLines: {…}[]`, which is non-optional, so typed clients get no prompt to guard.
  Spec §7 and m2 want web clients to read it as optional.
- **Why it matters.** It is harmless today: the API always sends `runLines`, and the share is computed live. Mobile or
  web code written against the client could still skip the `?? []` that the stored-cost case needs.
- **Fix.** Use `required: false`, or drop the "absent" wording and state that the field is always present from 04b on.
- **Optional.** A typed DTO class (`RunCostLineResponse`) would give 05b and mobile real types instead of
  `{[key: string]: unknown}`.

### Nits

- **n-1** `parts.ts:744`: on a leg-B piece (`lengthAxis: 'w'`), `HOLE_EDGE_MIN` guards the length ends (`w0/w1`). The
  front and back are `u`-sides, and they are checked with `1e-9`. This hardly matters for an L leg B; noted for
  consistency.
- **n-2** `parts.ts:724-728`: the `legB` entry's `w` comes from whichever leg-B strip comes first (worktop or plinth).
  Both reach w = 0.9 in the `l-no-joiner` golden, but nothing ties the plinth's leg end to the worktop's. Pin it to the
  worktop strip, or to the module's leg end.
- **n-3** `runCost.ts:63`: the fallback `[ra, rb].sort()[1]` covers two touching slabs of runs with no corner between
  them. That can only happen with partition and wall runs meeting without a corner. Adding a `corner: false`-like flag
  or a W issue there would be clearer than an arbitrary run.
- **n-4** `runCost.ts:77`: the comment above `deriveRuns` could say why no `memory` is passed. The scene is already
  normalised, so the stored rotations equal the derived ones. `validateScene` passes `runPoses`.
- **n-5** `perf-kitchen.ts:175-183`: the new `PERF_RUN_PARTS` block was inserted between `buildPerfKitchenScene`'s doc
  comment (`* seeded template at its envelope size …`) and the function. That comment now documents the constant.
- **n-6** Spec §14 row "M4 negative joints" (`CV3-04-run-parts.md:637`) still says `max(0, slabs − 1)` and "the run with
  its longest piece". Add "(superseded by rev 2.1 §7)" so the table does not contradict §7.
- **n-7** Save, check and GET now run `deriveRuns` + `runParts` twice: once in `validateScene` and once in
  `summarizeCost`. This is fine at kitchen sizes. If it shows up in the perf-kitchen timings, `evaluate` can pass the
  validation's result through (the same option as mn-2/mn-4).

## The 9 new e2e cases: do they assert what they claim?

| Case | Judgement |
|---|---|
| runLines in save, check, GET and share | **Yes.** A full `toEqual` against hand values: 1.8 m × 0.62 = 1.116 m², 1 slab, 1 return, cornice 1.2 m × 0.06. The total and vendors are 0 and empty. The share scene's runs are checked too. It does not exercise the published filter (mn-6). |
| inquiry snapshot | **Yes, structurally.** It proves the named-field copy (`runLines` and `configuredLines` absent). The "no templates" half is proven by the unit test. |
| capability 409 / v1+v2 | **Yes.** It covers the submitted v1-only scene, an unchanged version, and a stored v2 scene overwritten v1-only even without a worktop. |
| flag off 422 | **Yes.** A worktop change is 422 `FEATURE_DISABLED`; an unchanged stored scene saves. `flagOn` is restored in `finally`. |
| 4 × `RUN_PART_INVALID` reason → 400 | **Yes.** Each case checks the reason and the BLOCK severity. |
| stored hidden finish → WARNING; new → 400 | **Partly.** The WARNING path is right and exercises the new `runFinishes` baseline, since the stored scene had no issue. The "new run" half is a new design (mn-6). The line options are restored in `finally`. |

The perf-seed e2e additions (finish list, refusal message, v1+v2) and the payload worst case with `worktop` are sound.

## Summary of findings

| Id | Severity | One line |
|---|---|---|
| MJ-1 | Major | The public share's new `runCostLines` (`deriveRuns` + `runParts` on the filtered catalogue) is outside the share's try/catch, so an engine throw is a 500 on a public link. |
| mn-1 | Minor | Cutouts on an L leg B are listed on the owner run while the slab is attributed to the joiner. |
| mn-2 | Minor | The web `useCostSummary` (always mounted) now runs `runParts` per edit without dims, so it is slower and its slabs and cutouts diverge from the server's. |
| mn-3 | Minor | The `runFinishes` softening ignores the line: a run moved to another line keeps a foreign finish as a WARNING. |
| mn-4 | Minor | The share's run lines are re-derived with the published-only catalogue, not the poses the share shows. |
| mn-5 | Minor | Vacuous or self-referential assertions: the mn5 end-cut check, the M4 joint property, the total equals Σ vendors. |
| mn-6 | Minor | No direct tests for arch n2, n5 or the share filter; the e2e "new run" hidden finish is really a new design. |
| mn-7 | Minor | OpenAPI marks `runLines` required while documenting it as optional. |
| n-1…n-7 | Nit | Leg-B hole edge axis, the legB `w` source, the corner fallback, the memory comment, the perf doc-comment placement, spec §14 M4 row, the double run computation in evaluate. |
