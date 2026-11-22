# M9 N8: "Spotları tamamla" — complete missed ceiling spots (spec rev 2, 2026-11-22)

Plan: `M9-NEXT-plan-2026-11-21.md` N8. Owner answer to question 4: (a) a grid suggestion by tap. Design-only, one tap,
one undo. No code is changed by this document. Rev 2 applies the architect review (approve with changes: H1–H2,
M1–M6, L1–L6).

## 1. Verified state (branch `feature/m9-2-home-detector`)

- Keys (`packages/scene-schema/src/taxonomy/registry.ts:96-104`): `lighting.spotlight` is a fixture (CEILING, SPOT);
  detector classes `spotlight`/`surface_spotlight` map to it (`apps/mobile/src/capture/detectorClasses.ts:7-9`), max 20
  per scan (:155). A detected spot is a `CapturedObject` `source: 'DETECTOR'`, `anchor: 'CEILING'`, 10×10×5 cm, `y =
  ceilingHeight − height` (`normalizeCapture.ts:570-608`).
- **Why stored rooms have no lights (N4 note).** In single-room capture every DETECTOR box is a memory-only
  *suggestion* (`normalizeCapture.ts:622` `suggested: true`) and `buildCapturePayload` drops suggested indices unless
  the user accepts each one in the review (`flow.ts:121`, `store.ts:180-196`). In `keyif_m9` the owner's 16 Nov scans
  have lane rows in `detection_summary` (so the detector ran with consent) but **0 DETECTOR objects** in
  `capturedObjects`. Home rooms post detected boxes as ordinary objects (`acceptDetectedSuggestions`, `store.ts:204-213`).
  P3 L1 (`M9-4-P3-surface-lights-spec.md:60`): the detector found 5 of 24 salon spots.
- Rendering: captured lights render via `fixtureDrafts` (`scene-engine/src/lighting.ts:599-638`, ids `cap:<id>`,
  `MAX_CAPTURED_LIGHTS = 6` :616, skipped within 0.3 m of an enabled default spot :619,721).
- **Default spots already exist as design items:** `defaultSpotLayout(room, {ceilingObstacles})`
  (`scene-engine/src/defaultSpots.ts:457`; pitch 1.2–1.5 m, 0.6 m wall margin, clears dropped-ceiling edges, structures,
  door swings, :53-68, :171), `defaultSpotCap = clamp(ceil(area)+4, 1, 36)` (:546), quota-exempt via
  `exemptDefaultSpotIds` (:559) and `scene.lighting.defaultSpotIds` (≤ 64, `scene-schema/src/index.ts:1292-1294`).
  Editor: `addDefaultSpots(product, points)` / `withDefaultSpots` (`editor.store.ts:3819`, one commit),
  `removeDefaultSpots` (:6821). Scan rooms get no default spots (`usePlaceProduct.ts:55-70`).
- Match sheet: `MatchLightsSection.tsx` (wired `MatchSheet.tsx:303`) shows counts from visible DETECTOR objects only
  (`match/lightRows.ts:35,63`), a note, a place button and "Varsayılan spotları kaldır" — shown only when
  `ceiling.placed > 0 && defaults > 0` (`MatchLightsSection.tsx:19`), i.e. "real lights replaced the defaults".

## 2. Two parts

**N8a Keep detected spots (phone, roomplan window; small).** In the single-room review's suggestion card
(`ObjectCorrections.tsx`, `capture-suggestions`, `acceptSuggestions(indices)`; review L4), ceiling-spot suggestions get
one chip "Tavan spotları: N bulundu — ekle" that accepts all `lighting.spotlight` suggestions except `tier: 'low'` ones
(their count is shown: "+M belirsiz"). Each stays removable. Default: not accepted (consent semantics unchanged;
DETECTOR consent and the server strip `rooms.service.ts:335-343` apply). After the batch accept, focus moves to the card
header and VoiceOver announces N. Hidden in home rooms (their boxes are already posted). Without this N8b has almost
nothing to complete from on single rooms.

**N8b "Spotları tamamla" (scene-engine + web).**
1. Input (review H1): spots = `effectiveCapturedObjects(room, scene)` of key `lighting.spotlight` that are visible and
   **not replaced** (`capturedEdits[].replacedByItemId`, as `lightRows.ts:50-53`), plus scene items whose product is a
   ceiling SPOT (any origin: MATCH, MANUAL, default). Both feed the fit and the 0.3 m skip. Room = `effectiveRoom(room,
   scene)`, the same room `addDefaultSpots` and validation use (review M5).
2. Placement rule (review M5): scene-engine exports `spotAllowed(room, point, options)` wrapping the private
   `obstaclesOf` (`defaultSpots.ts:176`) — wall margin, dropped-ceiling edges, structures, door swings.
3. Pure helper `completeSpotGrid(room, spots, options) → {regions: [{points, pattern, pitch, residual}], fallback}`:
   - Regions (review M4): partition spots by ceiling region (`ceilingAreaRings` / tray frame bands; the main field
     otherwise) and, in an L or concave room, by convex wing. Fit each region with ≥ 3 spots separately; a region or wing
     with < 3 spots gets no completion and is never extended into.
   - Axis (review M2): candidates = polygon edge directions mod 90° (plus `roomFrame` if present); pick the one with the
     lowest lattice residual.
   - Pitch (review M1): candidate p ∈ [0.6, 2.0] m in 0.05 m steps per axis; score the share of pairwise axis
     differences within ±0.12 m of an integer multiple of p; take the **largest** p that explains ≥ 80 % (so sparse
     detections give p, not 2p). An axis with one distinct row has no pitch (pattern `line` if all spots are within
     0.15 m of one line, else no fit).
   - Origin (review M2): per axis the circular mean of (coord mod p).
   - Residual = RMS distance of the spots to their nearest node / p; fit accepted when residual ≤ 0.2 and ≥ 70 % of
     spots lie within the node tolerance (0.15 m, to calibrate on the owner's rescan, review L5).
   - Completion area (review M3): fill the whole region (not only the span), clipped by `spotAllowed` with margin =
     clamp(min(0.6, the detected spots' smallest wall distance − 0.05), 0.3, 0.6) so real grids near walls survive.
     `line`: the line extended to that margin. Nodes within 0.3 m of an input spot are skipped.
   - Cap (UX, not quota; review L2): existing + new ≤ `defaultSpotCap(room)`; new ≤ 32.
   - Fallback: no region fits → `fallback = defaultSpotLayout(room)` points, minus points within 0.3 m of an input spot
     (review L6).
4. Row in `MatchLightsSection`: "Spotları tamamla: +N spot (öneri)" or, on fallback, "Spot yerleşimi öner: N spot".
   Gates: `VITE_ROOM_MATCH`, `VITE_DEFAULT_SPOTS` on, the default spot product usable (`usableDefaultSpot`,
   `usePlaceProduct.ts:149-156`), and the scene has no default spots yet. This deliberately overrides "scan rooms get
   no default spots" (`NEW_ROOM_SOURCES`) by a user tap; the server quota (`designs.service.ts:434`,
   `countedPlacements`) has no source check, so the exemption applies (review M6).
5. Apply = `addDefaultSpots(product, points)`: one commit, items in `defaultSpotIds` (quota-exempt),
   `defaultSpotsOn: true`. Undo = editor undo.
6. Removal (review H2): on a scan room, default spots can only come from this row, so the row turns into
   "Tamamlanan spotları kaldır (N)" whenever the scan room has default spots → `removeDefaultSpots` (one commit). The
   existing "Varsayılan spotları kaldır" hint is not shown on scan rooms (its meaning, "real lights replaced the
   defaults", would invite deleting the completed grid after one MATCH spot). No schema change.
7. Matcher (review L1): completed spots are default spots, so `isFreshDesign` (`matchPlan.ts:39`) and the server's
   fresh-scene check stay true and AUTO apply stays eligible.
8. Rendering (review L3): captured lights stay capped at 6 (`MAX_CAPTURED_LIGHTS`); completed spots use the item budget
   and `defaultSpotStamps`; the default product is the slim surface spot, not a recessed one. Turning "Varsayılan
   spotlar" off leaves only captured lights lit. Said in the owner test notes.
9. Report to the detector window: per room, detected spot count and completed count (local log only; no upload).

## 3. Tests

- scene-engine: 3×3 grid with 4 detected → 5 new at the nodes; sparse 5-of-24 (6×4, p = 1.2) recovers p, not 2p; a
  line of 3 extended to the margin; irregular spots (residual > 0.2) → fallback; two-region ceiling (band + field) fitted
  separately; an L wing without spots stays empty; dropped-ceiling edge excludes nodes; margin from near-wall spots;
  cap; 0.3 m skip against captured spots and spot items; a replaced captured spot is excluded.
- web: row per gate (incl. `VITE_DEFAULT_SPOTS` off); apply → one undo step; "Tamamlanan spotları kaldır" on a scan room
  after reload; old hint hidden on scan rooms; complete, then AUTO apply places a MATCH spot on a detected position
  without overlap.
- phone: the accept-all chip accepts only non-low `lighting.spotlight` suggestions; hidden in home rooms; focus and
  announcement; dismiss one after accept; payload carries
  them as DETECTOR objects with consent and not without.

## 4. Owner items and risks

- Test data: the owner's salon (24 spots) scanned once more with the spot chip accepted; compare the completed grid to
  the real one in the test round (a screenshot is enough).
- R1 Wrong pitch from few spots → mitigated by the spread and confidence tests and the default fallback.
- R2 The completed spots are a suggestion, not the real fixtures: row text says "öneri"; design-only items.
- Out of scope: track and LED strips, pendant layouts, lumen planning, home rooms (they already post visible boxes;
  the same row works there).
