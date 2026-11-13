# CV2-23 architect review 3 (spec rev 5, commit 724c3f31)

Re-check of `CV2-23-ceiling-types.md` rev 5 against review 2 (REVISE, 12 items), on the tree merged with `origin/main`
82253d27 (P3 merged). Read-only; no product code touched.

## Verdict: APPROVE with one clarification folded into C0b (C0b may be dispatched)

All 12 items are resolved; two are resolved with a small residual (items 9, 11). One new defect in the rev 5 cache
design (N1) must be fixed in the C0b brief, not in a new spec revision.

## The 12 items

| # | status | evidence |
|---|---|---|
| 1 Re-baseline C0/ADR | resolved | Mirror, LV gate and merge rule removed; extend in place (spec 1.2, 1.5, 3.1, 10). Existing surface confirmed: `ceilingSurface.ts` `ceilingFaces` l.48-75, `minCeilingOverFootprint` l.271, `CeilingFace.source: 'AREA'\|'FRAME'`. |
| 2 `ceilingElevationAt` fast path | resolved | Option (b) chosen (3.1). Matches code: the transition test and legacy loop are `ceilingAreas.ts:527-543`. Parity test required for rect, polygon, split, frame, `wholeRoom`, boundary points. |
| 3 Narrow `Pick` types | resolved | Enumerated and verified: `ceilingFit.ts:30`, `ceilingAreas.ts:523`, `lowestCeilingOverItem.ts:6,27`, `ceilingSurface.ts:14` (`CeilingRoomLike`), `extrude.ts:760-765` (derived, mesh-only, keeps not passing members), `roomStairwell.ts:159`. Entry-point test specified. |
| 4 Member height reference | resolved | Main plane `ceilingHeight - drop`, INFO `CEILING_MEMBER_HIDDEN`, slope consequence for C7 (2.3). |
| 5 Grandfathering | resolved | Dropped from C0; optional C0e reusing `runGeometryBaselineOf` (Q-A). |
| 6 Web capability registry | resolved | 2.4 lists five registries; `editor.api.ts:262` and `EditorPage.capability.test.tsx:238` confirmed. Sharing `refusals` at `sharing.service.ts:197`, `SCENE_FEATURE_CHECKS` at `designs.service.ts:127` confirmed. No other client list found. |
| 7 `.strict()` | resolved | 2.2/2.3 non-strict, capability bump is the compat mechanism, test at spec l.1190. |
| 8 Stale-client guard | resolved | Plain PATCH semantics, cm-rounded guard withdrawn; `keepStoredCeilingTransitions` claim corrected. |
| 9 Recess parity | mostly resolved | 3.4: member refusal before depth read in `recessCeiling.ts` (SLOPE block at l.270-278), comment update, test. Residual R1 below. |
| 10 Touch caps | resolved | `ceilingSystemBudget(tier)` beside `lightBudget` (`scene-engine/src/lighting.ts:319`, used at `StyleSheets.tsx:1349`, `deviceTier()` at `lib/device.ts:10`); runtime canvas composite specified with memory cost. |
| 11 Reader table | resolved | Switched rows removed; F/P decided per row, deliberate centre-only reads named. Spot-check of listed lines matches. |
| 12 Mobile/WebView | resolved | Narrowed to no-fail/no-wipe, validators not member-aware (Q-E), only scan chip needs a native build. |

## Rev 5 new claims

- **Member branch + parity test: sound, with defect N1.** The branch condition at the existing l.527 test is a clean
  extension, member-less rooms keep the legacy loop byte for byte. See N1 for the cache.
- **`ceilingShapeChanged` gap: confirmed.** `rooms.service.ts:89-92` stringifies
  `[ceilingHeight, ceilingAreas, ceilingFrame, raisedAreas, floorPolygon]` only; call at l.413. Adding `ceilingMembers ?? []`
  is the right and sufficient fix (C6a).
- **Transition-only conditions: confirmed and covered.** `structures.ts:352` (clip-vertex block) and `captureChecks.ts:131`
  (cut list) both gate on `some(transition)`. Spec routes them to `ceilingSurfaceFaces` in C0b (structures) and C0c
  (captureChecks). Note the grid in `structures.ts` already sees members through `ceilingElevationAt`.
- **`ceilingSystemBudget(tier)` via `deviceTier()`: correct** (see item 10).
- **Five registries: complete** (flags record + `FeatureFlagKey` counted as one). `designs-capabilities.spec.ts:498` already
  asserts the check map keys equal `SCENE_CAPABILITIES`, so omission there fails CI; the web array has no such guard, hence
  the pinned test.

## Must-fix (fold into the C0b brief; no rev 6 needed)

- **N1. Member cache key is incomplete.** Spec 3.1 keys the `ceilingSurfaceFaces` cache on the `ceilingMembers` array
  identity plus `ceilingHeight` and `floorPolygon`. The union also depends on `ceilingAreas` and `ceilingFrame`
  (through `ceilingFaces`). If the cached value is the union, editing a dropped area with unchanged members returns stale
  faces. Fix: key on the identity of the `ceilingFaces(room)` result array plus members identity and `ceilingHeight`
  (or cache only `obstructionFaces` and concatenate per call). Add a test: change an area, keep members, expect new heights.

## Should-fix, later steps (not blocking C0b)

- **R1 (C6b).** `mountRules.ts:101` computes recess `available` from `ceilingElevationAt`, which after C0b returns the
  member-lowered height under a beam. The `recess-member` refusal lives in `recessCeiling.ts`; state that the mountRules path
  consults the same refusal (or treats a member footprint as not recessable) so the two cannot disagree. Add to the C6b test.
- **R2 (C0b brief).** `roomStairwell.ts:159` uses faces as outlines for an overlap refusal (a cut/mesh fact more than a
  height fact). The default "height facts use `ceilingSurfaceFaces`" would make a beam refuse a stairwell cut; decide
  deliberately (probably yes) and say so in the brief.
- Line refs drift by 1-3 lines in places (e.g. the `ceilingElevationAt` branch is reported at l.527); re-pin when each step starts.
