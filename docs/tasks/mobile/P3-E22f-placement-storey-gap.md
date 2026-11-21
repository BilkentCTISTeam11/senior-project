# P3-E22f — Reproduce and fix the storey gap after placement edits

Status: investigation-first executable slice, 2026-11-11; baseline `9837b217`. Covers owner feedback 11.

## Known contract / ownership

The manual placement payload contains X/Z/rotation only. `homes.service.updatePlacements` writes those poses and rebases stairs
whose LOWER room moved. It does not intentionally change `level.elevation`, `space.elevation` or room ceiling heights. A visual
storey gap after a placement edit therefore needs a saved-geometry versus rendering/cache diagnosis before a repair is selected.
Do not attribute the screenshot to an elevation write without comparing actual state.

Own a focused synthetic regression fixture/test first in `packages/scene-engine/src/{placementDraft,homeShell}.test.ts`,
`apps/web/src/rooms/placementView.test.ts` and/or `HomeDetailPage.placement.test.tsx` (actual page test is under
`apps/web/src/pages/`). Production fixes may touch matching pure placement/shell helpers and page cache reconciliation only
after the failing path is identified. Coordinate `HomeOverview` renderer changes with E22b. API service changes require E22d
transaction review. No native capture change or migration.

## Procedure and invariant

1. Reproduce two/three storeys with tall hall, differing ceiling heights and nonzero space elevation. Save X/Z move, rotate,
   re-place unplaced room, restore scan pose; compare preview, returned saved home and reload. Include moving only an UPPER room.
2. Compare exact before/after level/space elevations, ceiling heights, stair lower/upper Y and home-frame XZ. Assert an XZ-only
   edit leaves every vertical value unchanged. Check stale cache keys/array identity as well as shell cap heights and top-up
   faces. Compare uncut Outside, selected slice and classic view; E22b exploded offsets must be zero when settled Outside.
3. Determine whether the gap is stale/exploded renderer state, a shell cap/top-up regression after changed footprint, or actual
   incomplete/unequal scan geometry. Fix the demonstrated defect at its owner layer. Do not stretch room walls, alter captured
   heights, invent missing floors or move storeys to hide a gap. An XZ overhang/separated footprint can be real design output;
   preserve it. If scan heights cannot explain a junction, expose an evidence warning and retain measured values.
4. Preserve atomic placement/stair rebase, undo/restore and stale-base behavior. E22d separately blocks new actual collisions.

## Acceptance

Regression test fails before the fix and verifies exact vertical invariants and actual cap/wall/slab Y extents after save plus
reload. Use real geometry rather than DOM source snapshots. Repeated move/restore must not accumulate offsets or mesh separation.
Inspect numeric gap extents and a synthetic browser screenshot; actual owner saved-home/device reproduction remains pending if
the local API/home is unavailable. Record root cause, exact patch files and validation in a separate result section before
claiming fixed. Run only focused placement/shell/page tests, affected typecheck/lint; DB writes need an inspected isolated test
environment. Independent reviewers: geometry/code and web/editor; API review if its save path changes.

Alternative considered: automatically normalize storey heights on placement. Rejected because placement is horizontal and lacks
new vertical evidence. LV-7 is the separate dependency for scan-derived floor elevation corrections.

## Result — renderer worker, 2026-11-11 (uncommitted; owner-home reproduction still pending)

Investigation (synthetic, `packages/scene-engine/src/homeShell.storeyGap.test.ts`):

1. XZ-only placement edits (move, rotate, repeat, restore, only the UPPER room moved) leave every level/space elevation, ceiling height
   and the shell's `floorY/baseY/capTopY/capBottomY` exactly unchanged: placement itself does not change vertical values.
2. Flush, inset, raised (+0.3 m) and lowered (-0.2 m) upper rooms over spacings 2.7/3.0/3.3 m and ceilings 2.4/2.6/2.9 m: the exterior
   face is vertically continuous (shell + baked walls and slab edges).
3. **Demonstrated defect:** when the upper room OVERHANGS the lower outline (placement moves put an upper room 0.1-0.3 m beyond the lower
   wall, which is exactly what "tightening" rooms does), the terrace cap is subtracted under the upper footprint, so its edge faces are
   absent there. Between the lower wall's top-up (`capBottom`) and the upper slab (about 0.2 m, the cap thickness) nothing closed the
   boundary: a horizontal view saw straight into the lower storey (reproduced with horizontal rays at 2.70-2.92 m for a 3.0 m spacing;
   first hit on the lower storey's far wall). Before the fix the overhang tests failed; flush/inset never did.

Fix (`homeShell.ts`): boundary stretches (room outer faces and gap prisms) that the cap does not cover are closed over the cap's own
height (`capBottom` .. `capTop`), computed with `subtractIntervals` against the cap's edge faces. No elevation, ceiling height or
footprint is touched; overhangs are preserved. Engine dist rebuilt after `tsc --noEmit` passed.

Limits: a raised upper room whose floor sits above the median floor can still show a slit of its own raise under an overhang (second
order, not covered); other causes (stale exploded renderer offsets) were checked in code: every settled stage writes exact offsets
(Outside offset 0). The owner's actual saved values are still needed to confirm this is the gap he saw; after E22b isolation there is no
lower storey in the level/room stages, so the gap is an Outside-only artefact.
