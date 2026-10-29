# CV2-09a2 independent code review (engine + editor wiring)

Reviewer: Code Reviewer sub-agent (did not write the code), 2026-10-27, worktree `feature/catalog-v2`, base `458c18b`.
Scope: the uncommitted CV2-09a2 change (7 modified, new untracked engine/web/worker/API test files), against
`CV2-09a2-recess-engine.md`, the index, D1-D8/E1/E2, `CV2-09-split-review.md` and `CV2-09a2-validation.md`.
No existing file was edited, nothing committed, no DB/server touched (the API check used only the mocked unit specs).

## Verdict: ACCEPT WITH FIXES

No blocker. The geometry is correct and matches the spec on every threshold I checked, gate-off is inert (independently
re-verified, below), the root-geometry override does not leak, and the deviations are acceptable. The required fixes are
test and hardening items (F1, F2) plus keeping 09b1's inputs honest (F5). None needs a design change.

## What I ran

| Check | Result |
| --- | --- |
| `pnpm typecheck` | all 9 packages Done, no errors |
| `pnpm lint` | exit 0, no output |
| scene-engine `vitest run` | 25 files, 424 passed |
| web `vitest run` | 46 files, 403 passed |
| worker `vitest run` | 16 files, 174 passed |
| api unit specs `recess-gate.spec.ts` + `src/rooms` (mocked, no DB) | 4 files, 44 passed |
| **My own gate-off differential** (HEAD `scene-engine/src` via `git archive` vs working tree, 20 000 seeded scenes, richer than the implementer's: raised area, captured object, door + window, FLOOR/WALL hosts incl. kitchen/vanity slugs, flat/holed/uneven/absent maps, duplicate ids, unknown parents/products, saved bindings on/off, populated-but-inert recess metadata) | 76 999 issues (69 517 BLOCK), **0 differences** in `JSON.stringify(result)` |
| Targeted probes against the real source (shape, cap, spot, tap, feed) | results quoted in the findings |

## Geometry verification (all correct)

- `recessGeometry` (`recessPlacement.ts:136`): original-root support first (map, else bounds), then the 3 cm margin on all four root-local edges
  with the same local-axis convention as `surfaceSupport` (`dx*c - dz*s`, `dx*s + dz*c`), 2 cm clearance
  (`depth <= topY - host.y - 0.02`), `baseY = topY - depth`, inset 1.5 cm per local axis, `cutout-size` for non-positive extent, depth
  `0 < d < geometricHeight`. Epsilon 1e-7 is applied only on the margin and clearance round-off, never on the ordinary 0.02 overhang or the
  0.01 base tolerance (those stay in `surfaceSupport`/`validation.ts`). Verified inverse rotation in `recessMaskContainsPoint` algebraically
  against `footprintCorners` (x = dx cos - dz sin, z = dx sin + dz cos); inclusive on every face, NaN-safe.
- WALL root: `footprint()` goes through `placedItemRotationY(host, polygon)` with a CCW-normalised polygon in all three entry points
  (`validateScene`, `recessCutoutsByHost`, `recessPlacement`); the four-wall test pins it. Cutout rotation is the guest's own stored rotation.
- Pair overlap: `convexPolygonsOverlap(a, b, 1e-7)` requires projection overlap >= 1e-7 on every axis, so exact edge contact (and 5e-8) passes and
  2e-7 blocks; the global 1e-4 default is untouched and the legacy warning is still raised/suppressed correctly (both tested).
- Cap: validator counts positive-depth children by the strict host relation only; `recessGroups` uses the same relation plus `products.has(host)`,
  so the validator `itemIds` (host + all children, ascending) and the feed `overflow` cannot disagree. Probe: five stacked sinks give exactly one
  `cutout-limit` with `host+a+b+c+d+e` plus the pairwise `recess-overlap` BLOCKs (and no `ITEM_OVERLAP`).
- Candidate query: cap is checked before pair overlap. The spec is silent; both orders are defensible (cap is root-wide, overlap is pairwise, and
  `validateScene` reports both independently). Accept as is.
- Tap over sink: one `ITEM_OVERLAP` WARNING, `details.kind = 'surface-guests'`, never a BLOCK (probe P5 and the committed test).

## Gate-off inertness

Verdict: convincing for `validateScene`, and I reproduced it independently with a richer generator (0 / 76 999). Read of the diff agrees:
every new branch is guarded by `isRecessGuest` (needs `recessEligible === true` and finite positive depth) or `recessPlacementReason` non-null, both
impossible under the inert triple; the pair loop `if (a-host !== b-host) continue; ... else if (convexPolygonsOverlap)` is logically the old
condition; `surfaceGuestBase(topY, 0)` is `topY - 0`; `clampSurfaceGuest`'s `reach` is `SURFACE_OVERHANG` for ordinary guests; `productDimsOf` produces
the same `width/depth/height/heightMap` as before (`geometricSize` is fed the same fields). The weak points of the implementer's harness: it is
throwaway (not reproducible from the repo), its first 20 000-scene loop is dead code (computes and discards), it never exercises `surfaceSpot`/
`clampSurfaceGuest`, and it never passes `recessRootGeometry`. See F3.

## Findings

### F1 - 🟡 Engine trusts `recessEligible` and never re-checks RECTANGLE
`packages/scene-engine/src/recessPlacement.ts:96` (`isRecessGuest`), `productDims.ts:55`.
Scenario: the engine is the trust boundary on both server and browser, and the spec requires an authored RECTANGLE assertion. Probe: with
`recessEligible: true, resolvedRecessDepth: 0.2` and `recessShape: null` or `'ELLIPSE'`, `validateScene` returns zero issues and the feed draws a
rectangular hole. Today this is unreachable because 09a1's `resolveRecessMetadata` only returns eligible for RECTANGLE and server and web read the
same row, so this is hardening, not a live bug. It matters if a later producer (05c variants, a cached/stale editor product, a bundle-member path)
fills the dims with `recessEligible` but another shape.
Fix: do it once in the shared mapper so server and web agree and the failure is loud, not a silent downgrade: in `productDimsOf`, when
`resolvedRecessDepth > 0` and `current?.recessShape !== 'RECTANGLE'`, emit `{resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-shape'}`.
(Do not just add `&& shape === 'RECTANGLE'` to `isRecessGuest`: that would degrade to an ordinary sink with no BLOCK, which the spec forbids.)
Add one test per shape (null, ELLIPSE). Gate-off stays byte-identical (resolved depth is 0 there).

### F2 - 🟡 Root-geometry override is untested on the candidate query and on spot/clamp; no "does not mutate shared dims" pin
`recessPlacement.ts:287` (`rootGeometry` param, applied at `:313`), `surfacePlacement.ts:77`.
Scenario: `recessPlacement(..., rootGeometry)` is the authorising query for 09b1. No test passes a non-empty override to it (the override is covered only
for the feed in `recessPlacement.test.ts` and for `validateScene` in `productDims.test.ts`). Deleting the argument at `:313` leaves every test green,
and 09b1 would then authorise on historical geometry while the server blocks. Separately, S-04 asserts "shared dims keep today's geometry" only
at the mapper level; nothing runs `validateScene`/`recessPlacement`/`recessCutoutsByHost` with `Object.freeze`d dims and proves the entry is not
touched. By code reading there is no leak (`withRootGeometry` returns a fresh `{...dims, ...override}` used only as a local; no result object keeps a
dims reference), so this is a missing pin, not a defect.
Fix: (a) a `recessPlacement` test with a `tall`/`narrow` override flipping supported/`recess-margin` against the unoverridden call; (b) a test that
deep-freezes the shared dims map (and the override map) and runs all three entry points; (c) one `surfaceSpot` test with an overriding `hostDims`.

### F3 - 🟡 The gate-off differential is not reproducible from the repo
`CV2-09a2-validation.md` ("Gate off is byte-identical"), `recessValidation.test.ts:45`.
Scenario: the 20 000-scene proof lives in a scratchpad file, and the committed test is five scenes comparing inert-populated vs pristine dims (it
cannot compare against pre-change code once this commit lands). A future edit that makes an inert field matter (for example reading `acceptsRecessed`
in an ordinary path) would be caught by only five shapes.
Fix: commit a small seeded generator test (about 300 scenes, the generator from the harness, plus WALL hosts, holes and raised areas as in my
re-run) asserting `JSON.stringify` equality between inert-populated and pristine dims, and cover `surfaceSpot`/`clampSurfaceGuest` with inert dims too.
Also state in the validation doc that the first loop of the throwaway harness is dead code and the numbers come from the second loop (the
conclusion stands; I re-ran it independently).

### F4 - 🟡 `RECESS_BAND` (and indirectly `RECESS_INSET`) are asserted through their own constants
`recessPlacement.test.ts:46-47`, `:178`, `:180` (expected values are `... - RECESS_BAND`, `0.9 + RECESS_BAND`).
Scenario: changing `RECESS_BAND` from 0.001 to anything else passes every test because the expectation moves with the constant; the spec fixes the
band at 0.001 and the shader (09b2) will mirror it. The implementer's mutation list does not include the band. `RECESS_INSET` is pinned through the
0.03/0.031 width tests, so that one is fine.
Fix: assert the literals (`yMin: baseY - 0.001`, `yMax: topY + 0.001`) in the descriptor test and add `expect(RECESS_BAND).toBe(0.001)` next to the other pinned constants.

### F5 - 🟡 Spec drift and 09b1 duties created by deviations 1, 2 and 9
`CV2-09a2-recess-engine.md:52` still states `recessCutoutsByHost(scene, dimsById)`; the code is `(scene, dimsById, polygon, rootGeometry?)`.
Scenario: 09b1 writes `recessSelectors.ts` from the spec text and either cannot compile, or omits the polygon/override and gets a different `baseY`/
`topY` band from the validator for a WALL root, a raised floor or a no-current root.
Fix: amend 09a2 §2 and 09b1 §5 with the real signatures, and add these to the 09b1 checklist (probes confirm each):
1. the selector passes `room.floorPolygon` and `recessRootGeometryMapOf(products)`;
2. `supportGuest` (`editor.store.ts:539-560`) still uses `itemSurfaceSupport` and `surfaceGuestBase(result.topY)` with no depth, and the `hd` it passes carries
   the shared (not strict-current) geometry; with the gate on it would resnap a saved recessed sink to the ordinary top. Gate-off today, so inert;
3. `surfaceSpot` does not avoid existing sinks (probe: a second sink gets exactly the first sink's centre, `{x:4, y:0.7, z:4}`), so it must be followed by
   `recessPlacement`, which owns the cap and pair rules;
4. for a recess root the `hostDims` given to `surfaceSpot`/`clampSurfaceGuest` must be `withRootGeometry(dims, override)` (exported) so a no-current root matches the server.

### F6 - 💭 Web validator builds a second per-product map on every call
`editor.store.ts:381-395` (`recessRootGeometryMapOf(products)` next to `dimsOf(products)`).
`validateEditorScene` runs on the drag path (`:962`) and `products` can grow with the catalogue import. This doubles an already-linear allocation per
move. It cannot be filtered by `acceptsRecessed` (geometry runs for disabled hosts too, deviation 7, and must match the server). Consider memoising per
`products` identity (a `WeakMap`) or building it lazily only when some product has `resolvedRecessDepth > 0`. Not needed for correctness.

### F7 - 💭 Saved ordinary sink that later becomes recess-eligible keeps a capability WARNING after relevel
`validation.ts:329-335`. `previousSurfaceBindings` proves persistence only (stated in `surfaceBindings.ts`), so a saved ordinary-top sink on a root without
`acceptsRecessed` gets WARNING instead of `recess-host-disabled` once the sink is re-levelled to `baseY`. This is exactly what D5/§4 specify, and
`base-height` still BLOCKs until relevelled. Only note it for the enable-step preflight (list sinks whose host lacks `acceptsRecessed`).

### F8 - 💭 Small hygiene items
- `validation.ts:556-565` rebuilds the `cutout-limit` `itemIds` by hand while `recessOverflowOf` exists for that purpose; keep them in step (tests compare
  literals today) or call `recessOverflowOf`.
- Five stacked openings yield ten pairwise `recess-overlap` BLOCKs plus `cutout-limit`; fine for the engine, but 09b1's issue UI should group them.
- `index.ts` now exports internal helpers (`withRootGeometry`, `recessCutoutOf`, `RECESS_NUMERIC_EPSILON`); acceptable, but they become public API for the web.
- Untracked files that are not part of 09a2 must stay out of the commit: `docs/tasks/catalog/CV2-03-assets-handoff.md`, `docs/tasks/catalog/assets/`.

## Deviations 1-10

| # | Verdict | Notes |
| --- | --- | --- |
| 1 `recessCutoutsByHost(..., polygon, rootGeometry?)` | Accept | Required for WALL rotation and raised floor parity; shape matches `recessPlacement`/`footprintOf`. Needs the spec text fixed and 09b1 to pass both arguments (F5). The spec's own `polygon`-free signature could not match validation. |
| 2 `recessPlacement` `candidateHost` is an id carrier, extra `rootGeometry` | Accept | Canonicalising by unique id is the stated rule and the clone test pins it. Adds graph/support reasons and `not-recessed`; 09b1 must map those reasons (all are existing keys except `not-recessed`, which is "use the ordinary path"). |
| 3 Web store touched | Accept | The change is `dimsOf` -> `productDimsOf`, two `export`s and one option; no behaviour change gate-off (verified by the differential on engine and by `editor.recess.test.ts`). Expect a trivial merge with 09b1 in the same region; `geometricSize` is still used elsewhere in the file (lint passes). |
| 4 Overhang reports `recess-margin` | Accept | Ordinary 2 cm allowance does not apply, so "not on this unit" is a margin failure and "spanning units" is in the spec's `margin` row. `geometry/no-support/hole/uneven` keep their meaning. No new i18n key needed; copy for `margin` should say "keep 3 cm from every edge". |
| 5 09a1 test rewritten | Accept | The old assertion encoded "09a2 does not read the metadata", which this slice intentionally changes. The replacement still pins gate-off identity and the gate-on effect. |
| 6 Mixed pairs use the legacy full-footprint test | Accept | One WARNING, details as specified. A tap on the 1.5 cm rim also warns (probe P5), which equals today's behaviour; revisit in 09d. |
| 7 Check order; geometry always runs; reasons are additive | Accept | Keeps server and web verdicts identical and lets the cap feed ignore other BLOCKs. 09b1 should expect several BLOCKs per guest (e.g. disabled host plus margin). |
| 8 `cutout-limit` counts by strict relation only | Accept | This is what keeps `overflow`, the `itemIds` and the feed in agreement; probe confirms identical id lists. Side effect: the feed draws holes for children of a disabled or wall-kitchen host (probes P7/P8), consistent with "hole follows the model drawn". |
| 9 `surfaceSpot`/`clampSurfaceGuest` recess-aware by dims | Accept with duty | Gate-off identical. Does not apply cap/pair rules; 09b1 must call `recessPlacement` afterwards (F5.3). |
| 10 Fixture bounds record measured height | Accept | The worker test regenerates the JSON byte for byte; the script writes only that file and does no network/env/DB access (inspected). |

Open questions in the validation doc: cap-before-overlap in the candidate is acceptable (see above); the 3101/5274 real-API harness is
correctly deferred until after this review, per the spec.

## Style and consistency

Consistent with surrounding code: pure functions, `ensureCounterClockwise` at each entry, existing constants reused (`SURFACE_BASE_TOLERANCE`,
`SURFACE_NUMERIC_EPSILON`), single mapper shared by server and web, no circular runtime imports (`recessPlacement` imports only a type from
`validation`). The `validation.ts` block is long but readable; a small helper for the recess branch would help later, not now.

## Test quality

Strong: real worker-rasterised fixtures; exact and just-failing thresholds on all four edges for rotated root and guest; four wall normals; raised
floor; micro-overlap on both sides of 1e-7; shuffled-order feed and reversed-order validator; graph strictness including cloned references; parity matrix now
includes the web column and a second matrix on `validateScene` verdicts; gate-off byte identity. Gaps are F1-F4 only.
