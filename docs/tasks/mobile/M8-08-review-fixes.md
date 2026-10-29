# M8-08 — Review fixes

Two read-only reviews (Mobile App Builder: native + mobile; Privacy Engineer: consent, API, privacy) found no
MUST-FIX defects. Apply all items below; the M8-08 rules still apply (isolated e2e only, `/tmp/keyif-m8-08-*`, no
servers, no commit, do not edit `M8-qa-status.md`). Then rerun the affected checks and add a "## Review fixes" section
to `M8-08-verification.md`.

## Privacy and consent
1. **Fail closed when the raw-scan strip fails** (`RoomColorsCard.tsx` ≈ 33–36, 96; both reviewers).
   - On rejection keep `saveColors: false`: nothing is sent.
   - Show a specific error: TR "Telefondaki ham taramadan renkler silinemedi. Tekrar dene." / EN "Couldn't remove
     the colours from the raw scan on this phone. Try again." with a Retry action that calls the strip again.
   - Save stays allowed (colours are not sent). Update the test "restores the switch if stripping fails" to assert
     `false` and a save without `surfaceColors` / `colorHex`. Update the verification doc's wording.
2. **The switch follows the raw scan, not the normalized input** (`RoomColorsCard.tsx` ≈ 87, 105). Store a boolean
   `rawHasColors` computed from the raw result (any `colorHex` or `surfaceColors` anywhere, marks included). Show the
   switch whenever it is true, even if normalization kept no colour; the empty-state text then reads TR "Bu taramada
   gösterilecek renk yok." / EN "No colours to show for this scan." with the switch below it.
3. **Cap the consent version** (`rooms.service.ts` ≈ 153, `consent.ts`). Add `CAPTURE_CONSENT_LATEST_VERSION = 3`.
   A `consentVersion` above it → 400 `VALIDATION_FAILED`, nothing written. e2e: `consentVersion: 4` writes no row
   and no room.
4. **Owner decision (2026-10-13): the checkbox label names what is sent.** `capture.accept`:
   - TR: "Oda taramamın (geometri, eşya türleri ve renkler) işlenmesine ve kaydedilmesine izin veriyorum."
   - EN: "I consent to processing and saving my room scan (geometry, item types and colours)."
   - Part of consent text v3 (no further version bump). Update any test that asserts the old label.
5. **No empty `surfaceColors`** after a polygon PATCH (`rooms.service.ts` ≈ 186–188): omit the key when floor and
   ceiling are both absent. e2e for a room whose only colours were wall colours.
6. **e2e:** `consent: true, consentVersion: 2` plus colours for a user with no consent rows → 400 OUTDATED, nothing
   written (add to the `it.each` ≈ 349).
7. Concurrent duplicate v3 rows: accepted, no change (same as the existing first-grant race). Note it in the
   verification doc.

## Native
8. **Wall colour matching within 0.3 m** (`RoomColorSampler.swift` ≈ 135, 143). An identifier match stays. A
   non-identifier match from `matchRoomWalls` is kept only if the fitted live wall centre is within 0.3 m of the
   processed wall (`placementWallPoint` distance); otherwise drop the colour. Swift test: a 1.8 m corridor whose wall
   id changes must not give its colour to the opposite wall.
9. **Performance** (`RoomColorSampler.swift` ≈ 60–95, `RoomColorMath.swift` ≈ 296).
   - Cache wall, floor and ceiling grids and object faces; rebuild only when the live room revision (identifiers +
     dimensions + transforms) or the mark list changes.
   - Occlusion: no per-sample arrays; early-exit loops (`contains(where:)`) and inline floor/ceiling plane tests.
   - Keep DEBUG timing. Add a Swift test that the cache is reused for an unchanged room and rebuilt after a change
     (no timing assertions).
10. **DEBUG rejection counters** (`RoomColorSampler.swift` ≈ 48–50): pixel format, plane count, tracking, `peek` nil,
    and per-point reasons (margin, range, angle, occluded, dark/bright). Print them in the `result()` log.
11. **Clear the reservoirs** after `result()` and in `tearDown` (via the sampler queue). Fix the comment at ≈ 8 to
    say what survives (aggregates only, until cleared).
12. **Grid sampling** (`RoomColorMath.swift` ≈ 307–310): stride rows and columns independently
    (`s = ceil(sqrt(count / limit))`), fix the "centre-out" comment, test a skinny grid.

## Mobile
13. **Edge colour from the longest wall** (`colors.ts` ≈ 27–47): rank all contributing walls (with or without a
    colour) by overlap; if the winner has no colour, the edge gets none. Test the 0.4 m coloured stub + 4 m uncoloured
    wall case.
14. **Colour names:** add brown and beige to the name table (TR "Kahverengi", "Bej"; EN "Brown", "Beige") so wood
    floors and beige walls are not called orange. Test reference hexes (e.g. `#8b5a2b` brown, `#d8c8a8` beige).
15. **Accessibility:** one accessible element per swatch (no double "Floor"); `maxFontSizeMultiplier` on the empty
    state; editor swatch label "Colour: X" / "Renk: X".

## Tests
16. Swift: move mark pruning and result mapping by id into a pure function and test undo + re-add (the replacement
    mark never gets the old colour); strip test with a well-formed but absent scan id, using a temporary directory,
    not the real Application Support; 600-point budget and round-robin fairness.

## Verify
Rerun: scene-schema build/test if touched; API lint, typecheck, whole isolated e2e, api-client check; mobile eslint,
typecheck, full jest, expo export; standalone Swift tests, full Swift typecheck Debug and Release, simulator pod builds
Debug and Release, Release symbol audit.
