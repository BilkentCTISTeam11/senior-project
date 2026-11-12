# P3-E22e — Fit a stair pose to hall walls without changing its dimensions

Status: implementation-ready for E22e1; E22e2 follows separately, 2026-11-11.
Baseline inspected: `9837b217`. Architect review: specification author (Software Architect). Covers feedback 5 and the
dimension-integrity prerequisite for feedback 3. E22d collision integration requires its own approved contract.

## Observed behavior and decision

`stairEditorReducer` action `fit` tries the scan pose and then `fitStairBest`. The latter immediately accepts the generic
minimum-area-rectangle placement when it fits, leaving the stair centered across the hall; its fallback samples a coarse grid.
Neither path explicitly seats the stair alongside a real hall wall. Separately, `stairFromScan` calls `shrinkStairToFit` and can
reduce width/tread or change flight split/winder count just to make a suggestion fit. These are distinct paths.

E22e1 changes pose only: preserve every parameter except `origin` and `direction`, retain a valid scan/current heading when
possible, and include exact wall-seated candidates before coarse grid fallback. E22e2 stops modifying scan dimensions to force a
fit. Unknown dimensions remain unknown or estimated under the existing confidence rules; this work cannot recover measured
risers/turns from RoomPlan bounding boxes.

Alternative: silently shrink until a footprint fits succeeds more often but changes the represented stair. Keeping only a
centered generic placement preserves dimensions but misses the requested wall relationship. Choose pose-only wall seating, and
show a truthful no-fit outcome when fixed dimensions cannot fit.

## E22e1 ownership and implementation

- `packages/scene-engine/src/stairFitBest.ts`, `stairFitBest.test.ts`.
- `packages/scene-engine/src/stairEditor.ts`, `stairEditor.test.ts`, `stairFromScanEditor.test.ts` for the `fit` path only.
- A small new pure `stairWallFit.ts` plus tests/export is permitted if candidate generation warrants it.
- `apps/web/src/rooms/StairEditorPanel.tsx`, its focused tests and web strings; `apps/mobile/src/capture/StairEditor.tsx`, its
  focused tests and mobile strings only when needed to expose the no-fit result. No other editor behavior changes.
- Do not change `sharedWalls`, `homeStairs`, schema/API or the renderer. No `fit` caller may silently change width, tread depth,
  count, per-step list, landing, well, railings, turn or split. Deeply nested parameters must be preserved too.

Candidate selection:

1. Retain the candidate heading from current/scan geometry and include headings aligned with actual hall wall axes (plus
   quarter turns for linear stairs). Generate a bounded, deterministic set of translations that brings a stair side to a
   compatible actual wall face, including endpoint/vertex-aligned positions for narrow halls. Use existing wall/contact and
   containment tolerances; tolerances are numerical policy, never presented as captured measurements.
2. Score valid candidates before invalid candidates: real containment of the complete footprint in a concave hall, no overlap
   rejected by the existing `avoid` callback, useful wall-side contact, then smallest change from the scan/current pose. A candidate
   must not be chosen simply because all vertices/edge midpoints are inside; check complete footprint area/edge containment so
   a narrow concave notch cannot be crossed unnoticed. Boundary touching within existing tolerance is legitimate seating.
3. Existing valid scan/current pose with actual side contact should be stable on repeated Fit. A valid pose in a large hall may
   move to a wall when the owner presses Fit. Do not force unrelated radial stairs against a wall; keep radial centering policy.
4. Reuse bounded grid fallback only after analytic wall candidates. Set and test a candidate budget; deterministic tie-breaking
   by heading and wall/translation order. Avoid a new optimizer dependency or a millimeter-scale brute-force search.
5. If all contained poses are blocked by `avoid`, return `fits: false`; do not return the current `fitting` fallback with
   `fits: true`. Do not treat a maximum-overlap-area pose as a successful fit. Preserve the draft if Fit finds no valid candidate;
   expose a transient localized explanation near the control (TR: `Bu ölçülerle alana sığmadı; ölçüleri ve duvarları kontrol edin.`).
   The owner may still manually edit dimensions. No dimensions are altered merely by pressing Fit.
6. Make Fit undoable as one meaningful action if it moves the pose, no entry for a no-op; reset/read-only protections remain.
   New result state is transient and never serialized as `StairParams`.

E22e1 is independently safe before solid collision work. It MUST describe its scope honestly: hall containment plus existing
stair overlap, not column/3D collision certification. E22d later supplies the same solid-conflict predicate to candidate rejection.

## E22e2 ownership and implementation

Own `stairFromScan.ts`, `stairFromScan.test.ts`, `stairFromScanCost.test.ts` and affected scan editor tests only. Remove the
automatic shrink retry and its dimension-adjusting ranking path from suggestion generation. Existing pure `shrinkStairToFit`
may remain exported if another explicit design tool uses it; do not remove a public helper solely for cleanup. Stop emitting
`WIDTH_REDUCED`, `TREAD_REDUCED` and `LAYOUT_ADJUSTED` from automatic scan suggestions; compatibility types/copy may remain.

An out-of-hall reading retains its geometry and `OUTSIDE_HALL` reason/confidence when it meets the existing usability gate;
otherwise offer no suggestion with a specific reason. No new observed-measurement claim. Keep existing `evidence.observed` gates,
raised-area exclusion and manual apply semantics. Do not broaden the scan interpretation algorithm or change unrelated confidence
thresholds in this patch. Independently check whether retaining an out-of-hall suggestion is already save-blocked; E22d owns the
new solid/outside safety contract, and E22e2 must not declare save safety complete before it lands.

## Tests and acceptance

- Geometry-backed unit fixtures: rotated narrow rectangular hall where the original fixed-width L/U stair fits against a wall;
  concave hall with a narrow notch; exact wall contact; impossible width; blocked centered pose with a free wall pose; all poses
  blocked; repeated Fit stability; radial behavior. Assert actual world footprint containment/contact and preserved dimensions,
  not an implementation's candidate order. Translation/rotation of the fixture must transform the result coherently.
- Reducer: Fit changes pose only; nested per-step/landing/rail fields unchanged; no valid pose leaves draft unchanged and reports
  failure; one undo restores a moved pose; read-only is unchanged. Client tests verify failure copy and no false success/save.
- Scan: identical scan input in roomy versus tight hall cannot produce a narrower width/shorter tread or a different split solely
  because the hall is tighter. An outside reading keeps a reason or is refused. Include observed evidence and bounding-box-only
  cases; actual measured values must not be fabricated. Adapt cost test to a bounded pose search without shrink retries.
- Run focused scene-engine tests for fit/default/editor/scan/placement rules and engine typecheck. If clients change, run focused
  web/mobile tests and their typechecks, plus changed-file lint. Do not run DB/E2E setup for e1/e2.
- Browser/device review on the owner's E22 hall: before/after Fit with the same visible width/tread/step settings; inspect the plan
  and 3D. If no pose exists, record the no-fit response. Do not claim its dimensions match tape or scan without independent data.

No migration, native capture change, paid call or DB write. Independent reviewers: geometry/code and web/editor; mobile UX if
the native panel changes. Record E22e1/e2 evidence separately; do not mark the full E22 run passed.
