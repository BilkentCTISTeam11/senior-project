# M8-11 — Review fixes

One read-only review (Mobile App Builder). Apply all items; the M8-11 rules still apply (guarded
`/tmp/keyif-m8-11-e2e.cjs`, never the dev DB or the shared bucket, no seed, **no `pnpm install`** (the modules are
restored; never `--offline`), no shared harness change, no Metro or servers, no browser e2e, `/tmp/keyif-m8-11-*`, do
not edit `M8-qa-status.md`, no commit).

## MUST-FIX
1. **Real footprints are not flush** (`levels.ts` ≈ 67). Accept the nearest axis-aligned wall when the footprint's near
   edge is within −0.10…+0.15 m of the wall line and its along-range overlaps the wall segment; snap the near edge to
   the wall (depth = far-edge distance), clamp along/length to [0, wall length]. Tests: a 3 cm gap, 1 cm into the wall,
   a footprint past the end of the wall segment (falls back to the manual default).

## SHOULD-FIX
2. **Convert the source only while the platform covers it** (`levels.ts` ≈ 97–98): the source object is removed from
   the POST only while its footprint centre lies inside the saved area. Test: move the platform to another wall → the
   stairs stay in the payload.
3. **One headroom rule everywhere:** export `MIN_HEADROOM = 1.8` and `HEADROOM_EPSILON = 1e-9` from scene-engine and use
   them in `raisedAreas.ts` and all three checks in `ceilingAreas.ts` (≈ 100, 109, 127). Boundary tests: a 2.8 m ceiling
   with a 1.0 m drop passes; 2.6 m with a 0.20 m bulkhead and a 0.60 m platform passes (exactly 1.80 m); the frame
   check too. This changes the team's shared code: note it in the verification doc's merge notes.
4. **Hiding the source keeps the platform** (orchestrator decision; the owner may revise): `setObjectVisible` and
   `applyObjectCorrection` no longer switch the level off when the source is hidden; a hidden source under the platform
   is still removed from the POST. Retyping the source away from stairs/step clears `sourceIndex` (unchanged). Test.

## NIT
5. Elevation from the object's top: `cm(position.y + height)`, clamped to 2–100 cm.
6. A candidate that first appears after normalize (e.g. a retype to "stairs") starts with `enabled: false`. Test.
7. `maxFontSizeMultiplier={MAX_FONT_SCALE}` on the two missing card texts (`LevelChangeCard.tsx` ≈ 20, 27).
8. Tests: a screen test for `RAISED_AREA_INVALID` (toast, stays on review); server-side rounding with a non-whole-cm
   wall coordinate next to an L concavity (e2e).

## Native
9. `RoomFrameProbe.swift` was only syntax-parsed. Run the full Swift typecheck (Debug and Release, warnings as errors)
   and the simulator pod builds (Debug and Release, signing off, `/tmp/keyif-m8-11-*` outputs), and the Release symbol
   audit (no probe symbols), using the M8-08 build-script pattern.

## Verify
Rerun: scene-engine tests; mobile eslint, typecheck, full jest, `expo export`; API lint, typecheck, the whole isolated
e2e (unchanged wrapper), `api-client check`; the native checks in item 9. Add a "## Review fixes" section to
`M8-11-verification.md`.
