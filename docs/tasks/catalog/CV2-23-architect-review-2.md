# CV2-23 architect review 2 (spec rev 4)

Reviewed: `docs/tasks/catalog/CV2-23-ceiling-types.md` rev 4, against `origin/main` 82253d27 (merged into
`feat/cv2-23-ceiling-types`, merge commit 30194e84). Read-only review; no product code touched. All file:line refs are on
the merged tree.

## Verdict: REVISE

The product design (types, room height = grid face, plenum 15 cm, no auto-black, per-design system plus per-room members,
flag and capability wiring) holds up. The engineering baseline is out of date: P3 / LV-5e is on main, so C0, ADR-23-1
(section 10), section 1.5, the section 3.1 reader table, risk 1, Q3 and C7's dependency are all built on a premise that is
gone. Rewrite them as "extend the existing surface", then the 12 items below.

## What changes now that P3 is on main (verified)

- `packages/scene-engine/src/ceilingSurface.ts` (292 lines) exists with the exact exports the ADR wants to "mirror":
  `CeilingRoomLike`, `CeilingFace` (incl. `wholeRoom`), `ceilingFaces` (field-identity memo, l.60-70),
  `faceHeightAt`, `faceContains`, `minFaceHeightAt`, `FaceClip`, `clipFacesToFootprint`, `minCeilingOverFootprint`
  (l.271). It already contains transitions (CHAMFER/FULL, `kind: 'SLOPE'`). `CeilingTransitionSchema`, `split` and
  `polygon` are in `scene-schema/src/index.ts:244-267`.
- `apps/web/src/editor/lowestCeilingOverItem.ts` exists (33 lines) with `lowestCeilingOverFootprint` and
  `lowestCeilingOverItem`.
- Already switched to the footprint minimum: `ceilingFit.ts:41` `localCeilingOver` (so validator, 61-H, `dropOf`,
  `liftUnderCeiling`, `dropHandle`, `capturedOverflow`), `mountRules.ts:140` `pinnedHeight`, `wallReproject.ts:113`,
  web `buildPlacedItem.ts:101`, `editor.store.ts:3095,4467,4631,5118` and `PlacedItemMesh.tsx:578`.
- The two "behaviour changes" of section 3.1 already shipped with P3. The legacy branch of `ceilingElevationAt`
  (`ceilingAreas.ts:530-543`) is already `Math.min` over areas and frame; the footprint minimum is already exact.
  They are not C0 changes and need no C0 pinning or grandfathering.
- `recessCeiling.ts:270-275` already refuses a ring on or near a `SLOPE` face; `ceilingElevationAt` is already a
  hybrid (faces when any transition exists, else the legacy loop, `ceilingAreas.ts:527-543`).
- CV2-20 and CV2-21 are on main (`curtain-layers-v1` is in `capabilities.ts:9`). The "merge order CV2-20 -> 21 -> 23"
  (section 3.10) is moot: C1 simply rebases on main's registries.
- Slopes are available now, so C7 is no longer gated on a P3 merge. Only the gable question remains.
- Not on main: `mountAllowance`, `ceilingMembers`, `ceilingSystem`, `ceilingCapture`, `CEILING_SYSTEMS_ENABLED` (grep
  clean). That part of the spec is still greenfield.

## Must-fix items

1. **Re-baseline C0 and the ADR.** Delete the "main-native mirror", the LV signature-check gate, the merge-resolution
   rule (section 10), the type-level "equals LV's signatures" test and rev-4 point 1/5. Replace with: extend
   `ceilingSurface.ts` in place (add `'MEMBER'`/`memberId` to `CeilingFace.source`, `obstructionFaces`,
   `ceilingSurfaceFaces`, a member cache). Keep the LV window informed (they still own the file's semantics), but no
   gate. Update section 1.5, risk 1, Q3, C0 and C7 rows.

2. **`ceilingElevationAt` is not a "one-line hunk".** Today it has a fast legacy path that bypasses faces when no
   transition exists (`ceilingAreas.ts:527`). Members must enter that path. Decide: (a) always read
   `ceilingSurfaceFaces` (memoised; then add a perf test, because it is the hottest point reader) or (b) add a member
   branch. Either way, add a parity test legacy-loop vs faces for polygon areas, split areas, frame and `wholeRoom`
   before removing the fast path (that is the byte-identity claim).

3. **Narrow room types silently drop members.** Many signatures are `Pick<RoomDocument, ...>` without
   `ceilingMembers` (`ceilingFit.ts:30` `CeilingRoom`, `ceilingAreas.ts:523`, `lowestCeilingOverItem.ts`), and
   `extrude.ts:765` builds a derived object for `ceilingFaces`. These compile after widening but members vanish
   whenever a caller passes a rebuilt subset (and the memo key then misses). Enumerate and widen every `Pick`/derived
   room (also `roomStairwell.ts:159`, `structures.ts:355-361`, `captureChecks.ts:134`, which use `ceilingFaces`
   directly), add `ceilingMembers` to `CeilingRoomLike`, and add a test that builds a room through each entry point
   with a beam.

4. **Member height reference is contradictory.** Section 2.3 says `drop` is below the local ceiling surface; section
   3.1 `obstructionFaces` uses `ceilingHeight - drop`. With dropped areas and frame on main (and slopes), local surface
   differs from `ceilingHeight`. Pick one. Recommendation: reference = main plane `ceilingHeight` (absolute, flat
   face), and add a WARNING/INFO `CEILING_MEMBER_HIDDEN` when the member bottom is not below the local face at its
   centre. State the slope consequence explicitly for C7 (a member on an inclined face needs a plane face, which the
   face type already supports, so C7 can share C6's face type).

5. **Grandfathering (`legacyCeilingBaseline`) is mis-scoped.** Its two behaviours already shipped; members are
   room-level and already refused by 61-H (`rooms.service.ts:423` `assertDesignsFit`, `newCeilingOffenders`). Main has a
   baseline mechanism (`runGeometryBaselineOf`, `RUN_SOFTENED_ITEM_CODES`, `validation.ts:881-960`) computed under
   the **current** room, which is the only meaningful definition ("identical to stored" must be judged against the new
   room, as there). Drop it from C0. If the owner wants it for P3's regression, it is a separate step that reuses the
   existing baseline shape, not a new id-set API.

6. **Web capability registry is missing.** `apps/web/src/editor/editor.api.ts:262` `SUPPORTED_SCENE_CAPABILITIES` (and
   the pinned list in `EditorPage.capability.test.tsx:238`) must gain `ceiling-system-v1`, otherwise every non-FLAT save
   409s. Add to C1, alongside `SCENE_CAPABILITIES`, `SCENE_CAPABILITY_FLAGS`, `FeatureFlagKey`, `SCENE_FEATURE_CHECKS`
   (`designs.service.ts:127`, `satisfies Record`) and the sharing `refusals: Record<SceneCapability, ...>`
   (`sharing.service.ts:197`). All four are compile-time exhaustive, which is good. Note that the same list currently
   omits `item-params-v1`/`item-host-v1`; flag to the owner of that work, not this spec.

7. **`.strict()` on stored scene sub-objects is a forward-compat hazard.** `CeilingSystemSchema` variants and
   `CeilingMemberSchema` reject unknown keys. A rollback, a cached older web bundle or an API rolled back reading a
   design written with a future key fails the whole `SceneDocumentSchema` / room parse (scenes do not load). The "old
   client" argument in section 2.2 is the reverse case (reader sees unknown key). Prefer non-strict (strip) and make the
   capability bump (`ceiling-system-v2`) the compatibility mechanism, as `RoomDocumentSchema` (`z.object`, no strict)
   and the LV transition fields do.

8. **Stale-client guard text overclaims.** Section 2.3 says the members guard works "like `keepStoredCeilingTransitions`".
   That function (`rooms.service.ts:~1425-1438`) only restores a key that is absent per id; it does not compare rounded
   values. For members, an omitted `ceilingMembers` already keeps stored (PATCH semantics, `rooms.service.ts:346-360`
   pattern). State whether the cm-rounded equality is really needed (who rounds, why equality vs absent) and specify
   it once; otherwise delete it.

9. **Recess parity comment will become false.** `recessCeiling.ts:69-72` documents `planeKeyAt` as the same rule as
   `ceilingElevationAt`. After members enter `ceilingElevationAt`, a point under a beam differs between the two
   (`mountRules.ts:101` reads `ceilingElevationAt` for recess `available`). Order the member refusal before any
   depth read and add a test that a spot under a beam is refused with `recess-member` and never yields a depth. Update
   the comment.

10. **Touch-tier caps need the real mechanism.** Use `deviceTier()`/`isTouchFirst()` (`apps/web/src/lib/device`) and
    put caps beside `lightBudget(tier)` (`StyleSheets.tsx:1349`). The "T-bars baked into the tile texture by UV" is
    undefined: tile textures are product assets, so lines must be composited at runtime (canvas per
    tile map + lineWidth + colour, 1024 max, cached) or done in a material shader. Specify one, with its memory cost,
    before C2.

11. **Reader table (3.1) is stale and misclassified.** Delete rows already switched (list above). Remaining point
    readers that stay `ceilingElevationAt`: `editor.store.ts:1755,1822,5074` (commented "footprint unknown, centre"),
    `FamilyOptionsSection.tsx:44`, `MountSwitch.tsx:100`, `PlacedItemMesh.tsx:573`, `captureChecks.ts:154,256,314`,
    `curtainRails.ts:128`, `defaultSpots.ts:357`, `layout/candidates.ts:471,620,672`, `livingPair.ts:204`,
    `runs/layout.ts:81`, `runs/parts.ts:258,267`, `structures.ts:361`, `mountRules.ts:101`. The spec marks many as F; a
    beam across the middle of a footprint is missed by every one that stays a point read. Decide per row, and say which
    are deliberately left centre-only (the wall-remount ones are, per their own comment).

12. **Mobile and WebView statements need narrowing.** Verified: mobile parses `RoomDocumentSchema` non-strictly, and its
    write paths build partial payloads (`HomeRoomOpenings.tsx:561`, `interiorWallEdits.ts:97` builds a validation-only
    object), so old builds neither fail nor wipe members. But those mobile validators (`validateCeilingAreas`,
    `validateStructures`, `captureChecks`) are not member-aware, so scan review will not flag a beam. Say so. The
    editor in the WebView is the served web bundle, so its capability header comes from `editor.api.ts` (item 6); only the
    C8 scan chip needs a new native build.

Minor: `CEILING_EDGE_THICKNESS = WALL_THICKNESS` (`extrude.ts:43`), not a literal 0.10; re-verify the "0.08 on a flat
ceiling" figure against `WALL_THICKNESS` before quoting it. `ceilingVisible(cam.y, room.ceilingHeight, ...)` is still at
`RoomShell.tsx:1088` (the spec's l.1018-1040 and l.60 refs drifted; re-pin all line numbers when rewriting).

## Recommended C0 scope split (reviewable steps)

- **C0a, spec rev 5 (docs only).** Re-baseline per items 1-5, 7-11. No code.
- **C0b, engine surface (no schema, no API, no behaviour change).** Widen `CeilingRoomLike` with optional
  `ceilingMembers`; add `'MEMBER'`/`memberId`, `obstructionFaces` (returns `[]` until C6), `ceilingSurfaceFaces`,
  separate member cache; route `ceilingElevationAt` and `minCeilingOverFootprint` through the surface (item 2);
  widen the `Pick` types and derived rooms (item 3). Tests: legacy parity and byte identity, memo identity, a unit-level
  fake member (test-only room object) proving the readers see it. Single commit; reviewer: code.
- **C0c, point -> footprint reader conversions (engine).** The rows decided F in item 11 for `layout/candidates`,
  `livingPair`, `defaultSpots`, `runs/layout`, `runs/parts`, `curtainRails` crossings, `captureChecks`. One commit
  per family so each parity test stays small. Reviewer: code + the owning area (CV3 runs, curtains).
- **C0d, point -> footprint reader conversions (web).** `FamilyOptionsSection`, `MountSwitch`, `PlacedItemMesh:573`,
  store rows. Reviewer: web/editor.
- **Grandfathering:** not in C0 (item 5); only a separate step if the owner asks.
- **C1** unchanged apart from item 6 (web capability list) and rebasing on main's registries.
- **C6 split** (it is the largest step): C6a schema + room carry + DTO + 61-H + openings + flag/422 + api-client
  (API reviewer + security reviewer for the PATCH paths); C6b engine members (geometry rules, `obstructionFaces`
  populated, recess refusals, validators); C6c web render/pick/drag/list UI and dollhouse outlines.
- **C7** is unblocked after C6 (slopes are on main); only the gable decision with the LV window remains.
- **Order:** C0b -> C1 -> C2 -> C3 stays the owner-visible path; C0c/C0d can run in parallel with C1/C2 because they
  do not depend on the system schema.
