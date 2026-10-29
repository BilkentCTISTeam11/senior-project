# M8-10 — Review fixes

One read-only review (Mobile App Builder). Apply all items; the M8-10 rules still apply (guarded
`/tmp/keyif-m8-10-e2e.cjs`, never the dev DB or the shared bucket, no seed, no shared harness change, no Metro or
servers, no browser e2e, `/tmp/keyif-m8-10-*`, do not edit `M8-qa-status.md`, no commit).

## MUST-FIX
1. **Manual interior-wall marks must convert** (owner decision 3).
   - `markDefaults.ts` ≈ 30–33: add `structure.wall` = 1.2 × 0.1 × ceiling and `structure.column` = 0.4 × 0.4 ×
     ceiling.
   - `deriveRoomStructure`: for a WALL with `depth > width`, swap them and add π/2 to `rotationY` before validating
     (a 0.1 × 2.0 wall is the same wall turned).
   - Tests: a default-size manual wall mark converts; a 0.1 × 2.0 captured wall converts.
2. **Hide/unhide is not a type confirmation** (owner decision 2). `setObjectVisible` (`store.ts` ≈ 85–88) sets
   `userCorrected` and `objectEdited`, which `structures.ts` ≈ 60 treats as confirmed. Track type confirmation
   separately (`typeConfirmed: boolean[]`, set only by retype or Confirm, remapped in `removeObject`, memory-only) and
   use it for the default. Test: hide then show an S3 low-confidence column → switch stays OFF with the "confirm"
   reason.

## SHOULD-FIX
3. **Same frame as the server:** run the derivation's validation on `floorPolygon.map(round3)` (the server's mm
   rounding) and keep a 2 mm clearance from opening volumes and door-swing arcs. Test: a near-tangent door arc with a
   sub-mm polygon.
4. **Switch back ON never fails silently** (`store.ts` ≈ 213): for an already trusted candidate (MANUAL, confirmed, S2)
   only clear the opt-out; call `applyObjectCorrection` only to confirm an untrusted one. If it still cannot be saved
   as structure, the card shows the reason.
5. **Corner nudge:** cap each axis (max(|dx|, |dz|) ≤ 3 cm), not the hypotenuse. Test: a corner column 3 cm out on both
   axes converts.

## NIT
6. Selecting a converted object highlights its structure / ceiling-area footprint on the plan.
7. Show the building-parts count only when it is above 0 (review and scan summary; older rooms unchanged).
8. For items that will stay objects, the card says "Will stay an object" first, then the reason.
9. Tests: cap priority with confirmed small and unconfirmed large items; turning a low-confidence item ON through the
   switch confirms it; API e2e for a rotated WALL and a structure near a door swing.

## Verify
Rerun: mobile eslint, typecheck, full jest, `expo export`; scene-engine tests if touched; API lint, typecheck, the
whole isolated e2e (unchanged wrapper), `api-client check`. Add a "## Review fixes" section to
`M8-10-verification.md`.
