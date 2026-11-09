# CV3-04 O7 cornice returns: code review

Commit `dbb970f6` ("feat(scene-engine): CV3-04 cornice returns at open ends"), branch `feature/cv3-01a`. Independent
code review, 2026-11-04. I read the code and ran checks but changed nothing. Spec: [CV3-04](CV3-04-run-parts.md),
owner decision O7 and the "As implemented (O7)" block. The end classes come from the 04a review fixes.

## Verdict

**Approve with suggestions.** No blockers. The change is small. It reuses the plinth return rule (`stripReturn`) and
the shared `classify` end classes instead of copying them. The goldens changed only where O7 requires, and the
cost, DTO, OpenAPI and client changes agree with each other. There are two suggestions. The first is a ceiling-clip
edge case that only the return has. The second is that the spec's normative §4.3 text was not updated. Neither
needs to block the commit.

## Checks run (read-only)

- `packages/scene-engine`: `tsc --noEmit` passed. `vitest run`: 55 files, 957 tests passed (`src/runs`: 173).
- `eslint` on the 7 changed TS files: clean.
- I did not start any server, run e2e or touch a DB. I read the `kitchen-runs.e2e.ts` expectation change but did not run it.

## What was verified

- **Geometry.** For a `u` strip, `stripReturn` returns `w: 0 → s.w0`, which runs from the wall to the fascia's back
  face. Its `u` is `[u0, u0+panelT]` at `lo` and `[u1-panelT, u1]` at `hi`, flush with the outer side, so it sits on
  the end cabinet's side panel. The `y` comes from `base`, which is the merged strip's band, so the return is exactly
  as high as the fascia after the ceiling clip. The goldens show the expected sizes:
  - `parts-wall-cornice`: `3320x600x180`, `x 0→0.332` at `z 1.182→1.2`.
  - `parts-partition-free-end`: `2.618→2.95`.
- **L leg B** (`axis 'w'`, `hi` only). The return runs from `backU` (the module back) to `s.u0`, with
  `w ∈ [w1-panelT, w1]`. This is the plinth's rule unchanged, and the O7 test expects 2 returns. The leg B `lo` end is
  always closed, and the leg A inner joint is closed because of the `b.axis === 'w' && b.role === s.role` check. That
  check is role-generic, so it already covers CORNICE.
- **End classes.** All come from `classify`, which the plinth and cornice now share:
  - open: return
  - obtuse wall end (`wallEndClosed`): open, so return
  - partition free end: return (golden)
  - legB far end: return
  - corner joint (`ends = 'corner'`): no return
  - wall-closed: no return
  - neighbouring non-merging member: `closed`, no return
  - END_PANEL: `panel`. This cannot be reached for the cornice, because END_PANEL makes no cornice cell, so a
    neighbouring panel resolves to `closed`.
- **Mesh.** `GROUP.CORNICE_RETURN = 'cornice'`. The return has the same `look` as its strip, so it lands in the same
  `cornice:<key>` bucket. The test asserts `runPartsToMeshData(...).size === 1`. ROLE_ORDER puts returns after the
  fascia, which keeps keys and goldens stable.
- **Cost.** `cornice.returns` counts `CORNICE_RETURN`, the same way the plinth does. `lengthM` still counts fascia
  pieces only. The DTO description, `openapi.json` and `schema.d.ts` changed identically. `CostSheet.tsx` does not
  show `returns` for the plinth or the cornice, which is consistent.
- **Goldens.** Only the two files the commit message names changed. Each gained exactly the one expected
  `CORNICE_RETURN` line and nothing else moved.
- **Overlap property.** Grouping `CORNICE_RETURN` with `CORNICE` is correct. It checks that the return does not
  overlap any fascia in the run, including the other run's fascia at an open corner. Touching is allowed.
- **Plinth and worktop regressions.** The `bridged` change only removes the cornice exclusion, so the WORKTOP and
  PLINTH logic is byte-identical. `stripReturn` is a rename of `plinthReturn` with an unchanged body. The
  `RunOpenEnd` emission still skips the cornice (`s.role !== 'CORNICE'`), and a `CORNICE_RETURN` piece never reaches
  that path because it is pushed directly. The full suite passes.

## Findings

### Suggestion 1: the return can pierce a lowered ceiling the fascia does not reach

`parts.ts`, `corniceCells`: the ceiling clip samples `ceilingElevationAt` only on the fascia footprint, at
`u ∈ {u0, mid, u1}` × `w ∈ {w0, w1}`, about 0.33 m off the wall. The return now reaches back to `w = 0`, the wall,
at the same `y1`.

**Why:** a `ceilingFrame` border runs along the walls. If it is narrower than the cabinet depth, or a `ceilingAreas`
rectangle covers the strip against the wall, the fascia is clipped to the full ceiling height, but the area near the
wall is lower. The return then runs up into the frame or dropped area. This needs a tall cornice (up to 0.2 m) or high
wall units. Before O7 nothing reached the wall at cornice height, so this case is new with this commit.

**Suggestion:** for cornice cells, also sample the ceiling at `w = 0` (the module back), so the fascia and its return
share one clip. Alternatively, clip each return's `y1` over its own footprint. The first keeps "return as high as
fascia", which is the simpler rule. Add one unit test with a `ceilingFrame` of width about 0.2 m.

### Suggestion 2: the spec's normative §4.3 text still says the old rules

Line ~191 says "bridged by the worktop and the plinth (m9)". The End classes paragraph still reads "An end of a plinth
or worktop piece". The decision table row for m9 (line ~694) also lists only the worktop and plinth. The O7 block
records the change, but a reader of §4.3 gets the old rule.

**Suggestion:** append "and, O7, the cornice" in those three places.

### Product judgement on the < 3 cm cornice bridge

This is the right call. A fitter runs one continuous fascia over a 2 cm slot between wall units. Two 18 mm returns
facing each other across a 2 cm slot would look wrong and cost more. `RUN_GAP` still warns, so the slot itself is not
hidden. The bridge applies only when the `w`/`y` band is the same, so units of different depth or height still break.
The `bridged` member-in-gap guard is unchanged.

### Nit 1: the same-run step ends of the cornice stay without a return

Next to a non-merging neighbour, such as a deeper or taller wall unit or an END_PANEL in a WALL run, the cornice end is
`closed`. The 18 mm edge of the deeper fascia and the void behind it are visible from the side. This matches spec §4.3
("a step breaks every role, with square ends") and is not a regression. If the owner's phone check flags it, a `step`
class for the cornice (like the worktop's review mn6) could return the deeper or higher piece only to the shallower
neighbour's fascia.

### Nit 2: test gaps

The O7 test covers a free end, leg B, the bridge and a joined corner. Two cases are untested:
- the obtuse wall end for the cornice
- a ceiling-clipped return height (`ret.y` equals the fascia's `y` under a low ceiling)

Both follow by construction today. One cheap test would pin each against a later refactor.

### Nit 3: `returns: number` is typed as required on `cornice`

A stored share cost written between 04b and O7 has `cornice` without `returns`. The runLines description already says
an older API or a stored share cost may lack fields, and no consumer reads `cornice.returns` today. For a future
pricer, consider `returns?: number`, or reading it as `?? 0`.

### Nit 4: the quote counts returns but does not give their size

Like the plinth, the quote gives a return count but no length. Each cornice return is about the cabinet depth minus
panelT, for example 0.332 m. The 05b/07 pricer will need the depth, or a `returnsLengthM`. This is a follow-up for
pricing, not for this commit.

## Good

- Turning `plinthReturn` into `stripReturn` with one role switch is the smallest correct change. It brings the
  plinth's reviewed end-class rules over to the cornice for free.
- The goldens and the e2e expectation changed deliberately and minimally, and the commit message explains them.
- The test also checks the mesh merge, so the "at most 1 mesh per WALL run" budget is guarded.
