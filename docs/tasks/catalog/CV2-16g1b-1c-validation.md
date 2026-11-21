# CV2-16g1b-1c validation record

Part G1b-1c (interior-wall face 1 for a SURFACE / barn sliding door) of `CV2-16g1b-sliding-doors.md` (rev 2; section 9 overrides 1-8; 2.8, 9.10, 9.14, 9.15 and the new 9.16 apply).
Branch `feat/cv2-16g1b-1c-face1`, on top of `feat/cv2-16g1b-2-gen` (the g1b set), which sits on the UI and render parts (PR #99), on main 6c9ee0c0.
Local commits only, nothing pushed. No server, no port, no database. No API, worker, DB, manifest or generator change.

## What changed

| Area | Change |
|---|---|
| `slidingDoors.ts` | `slideFaceOf(swing, mode, interior)`: 1 only for a SURFACE door on an interior wall with an `OUTWARD_*` swing, else 0. LEFT/RIGHT stays "seen from face 0". |
| `effectiveFit` (`openingProducts.ts`) | `OpeningFitContext.interiorWall`. With it, a SURFACE door keeps `OUTWARD_<side>` (keeps the current side, flips the side on no free wall, `NO_STACK_SPACE` as before) instead of being forced to `INWARD_<side>`. From `NONE` the default is still `INWARD_*` (face 0). Without the flag, and for POCKET, IN_FRAME and hinged doors, nothing changes. |
| Clearance and validation | `openingProductIssues` takes the SURFACE strip on `host.faces[slideFaceOf(...)]`: `effectiveDoorClearanceOnWall` already works on any face (face 1: same along range, the other side of the wall, `inwardNormal` reversed). `DOOR_SLIDE_CLEARANCE` and the atomic pick (`openingProductRuleIssues`) therefore judge face 1 for an `OUTWARD` barn and face 0 for an `INWARD` one. `OPENING_SLIDE_NO_SPACE` is along the wall, so it is the same on both faces. The quarter arc stays dropped for a slide-mode door on either face. |
| `slidingProduct.ts` | `slidePose(swing, open, spec, face = 0)`: `mirror = (side != authored) XOR (face == 1)` (face 1's frame runs against the wall's along axis), plus `alongMirror` (the face-0 mirror, used for the reported glass bounds) and `face`. Travel, open and anchor z (-0.05 from the face) are unchanged. The hinged pose shape is untouched. |
| `RoomShell.tsx` | `openingProductPose(..., slide, face)` and `OpeningProduct face` prop. For an interior-wall opening the product group is drawn in the frame of the face the swing names (`slideFaceOf`), never on both; the selection outline stays on face 0. The rail (`SlideRail`) is in the same mirror group, so it is on face 1 too, front face at face + `slide_depth`, standoffs back to that face. Glass bounds are reported in the along frame. |
| UI | `slidingDoorUi.ts`: `slideFaceChoice` (SURFACE and interior wall), `faceOfSwing`, `faceAction`, `stackSideAction(swing, side, faceChoice)` (a side button keeps the face). `ShellSelectionToolbar` and the sheet's `DoorSwingControls` show **Bu yüz / Diğer yüz** (tr; "This face / Other face" in en, group "Hangi yüzde" / "Hung on") next to the stack-side buttons, icons `LogIn` / `LogOut` as the interior hinge buttons. From `NONE` a face press sets the face and the effective side. `openingFitContext` and the sheet's two contexts carry `interiorWall: true` for an interior wall only (the key is absent for an outer wall). The aç/kapat button is unchanged. |
| Spec | `CV2-16g1b-sliding-doors.md` section 9.16 (as built) and the section 2.8 line. |

## Tests (new)

- `slidingFace1.test.ts` (scene-engine, 17): `slideFaceOf` table; `effectiveFit` keeps OUTWARD on an interior SURFACE (both sides, resize, side flip keeps the face, `NO_STACK_SPACE`), still INWARD for NONE, and normalises to INWARD for an outer wall, no context, POCKET and IN_FRAME; hinged unchanged; the clearance strip mirror matrix (face 0/1 x LEFT/RIGHT: same along range on both faces, z on each face's own side, depth `slide_depth + 0.02`); validation: OUTWARD judges face 1 and not face 0 (INWARD the reverse), face x side matrix (BLOCK new, WARNING kept), an item on the other face is never in the strip, no `DOOR_SWING` on either face, `OPENING_SLIDE_NO_SPACE` equal on both faces, the atomic pick on face 1, POCKET and IN_FRAME ignore OUTWARD, `slidingDoorSpecs` on both faces.
- `slidingProduct.test.ts` (+3): the pose matrix `0/LEFT [false,false]`, `0/RIGHT [true,true]`, `1/LEFT [true,false]`, `1/RIGHT [false,true]` (mirror, alongMirror), face with `stackHint` RIGHT, `openingProductPose` passes the face, a hinged pose has no face.
- `openingProductSlide.test.tsx` (+9): the real `OpeningProduct` and `Model` on a **synthetic `Slide_*` GLB** (exported and re-parsed), wrapped in the frame of face 0 / face 1 of an interior wall exactly as `RoomShell` does: for face x side, the shut leaf and the guide on the hole (world x 2.45), the open leaf at hole centre -/+ (W+C)/2, the leaf 0.03 off its own face (z 2.08..2.12 / 1.88..1.92), the rail bar span equal to `barnRailSpan` mirrored for RIGHT on both faces, front face at face + 0.095 (toward -z on face 1), standoff at the face, the open leaf inside the span, and the face-1 leaf is the exact mirror image of the face-0 leaf about the wall plane.
- `roomShellSlide.test.tsx` (+4): `RoomShell` draws an interior barn once, in face 1's frame (z 2.35, rotation pi) with `face: 1` for `OUTWARD_LEFT/RIGHT`; face 0 (z 2.65) with `face: 0` for INWARD and NONE; POCKET, IN_FRAME, hinged and NULL-mode doors stay on face 0 for OUTWARD; an outer-wall barn never takes face 1.
- `ShellSelectionToolbar.slideFace.test.tsx` (12) and `StyleSheets.slideFace.test.tsx` (10), **the UI test for the face choice**: the face matrix (four swings press the right face and side), "Diğer yüz" saves `OUTWARD_<same side>` on the structure opening through the room PATCH, "Bu yüz" brings it back, the face already set saves nothing, a side button keeps the face, from `NONE` the far face saves `OUTWARD_<effective side>`, a blocked side stays blocked on the far face with the reason, aç/kapat stays, and no face choice for POCKET, IN_FRAME, an outer-wall barn, a hinged door or a NULL-mode door.
- `slidingDoorUi.test.ts` (+4) and `editor.newRoomDefaults.test.ts` (+2): the pure helpers; `openingFitContext` sets `interiorWall` only for an interior wall; with it a barn keeps OUTWARD (interior) and normalises it (outer).
- Mutation check: dropping the face-1 mirror (`mirror: alongMirror`) fails 5 render tests (both face-1 matrices and the mirror-image test); restored.
- Unchanged and passing: `hinged-doors.json`, `opening-product-pose.json`, `window-rails.json`, `window-door-rails.json` (and the store variants), `live-product-shapes.json` (all in scene-engine, no `__golden__` file touched), `openingProductMirror.test.tsx`, the 1b-UI toolbar, sheet and picker tests, `slidingModes.test.ts`.

## Checks (one package at a time; no server, no port, no DB)

Setup: `pnpm install --frozen-lockfile --offline --ignore-scripts`, builds of scene-schema, scene-engine (rebuilt after the engine commit), jobs, catalog-manifest and api-client, `prisma generate` with a placeholder `DATABASE_URL` (no connection).

| Check | Result |
|---|---|
| scene-engine `tsc --noEmit` | clean |
| scene-engine `vitest run` | 105 files, 2103 tests passed |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| web `vitest run` (all) | 227 files, 2670 passed, 1 skipped |
| api `tsc --noEmit` | clean |
| api `vitest run src/rooms src/ai` (placeholder `DATABASE_URL`, no source change; the engine behaviour it uses changed) | 71 files, 1371 passed |
| eslint `--max-warnings 0` on every changed or new .ts/.tsx file (engine and web) | clean |

Not run: Playwright and the e2e files (they need servers), the worker and catalog-manifest suites (nothing in them changed), the full api suite beyond `src/rooms src/ai`.

## Deviations and notes

1. **The interior-wall flag is in the fit context, not the opening.** `effectiveFit` only sees the opening's type, size and swing, so `OpeningFitContext.interiorWall` carries "two faces". A caller without it (the server does not call `effectiveFit`; its atomic pick takes the client's patch and judges it with `openingProductRuleIssues`, which now knows face 1) keeps today's normalisation. Both web builders (`openingFitContext`, the sheet) set it.
2. **Pose shape.** `SlidePose` gains `alongMirror` and `face`; the hinged pose and its golden are untouched. `mirror` is the mirror in the face frame the model is drawn in; the glass bounds use `alongMirror`.
3. **Selection outline stays on face 0** (it is a box centred in the wall, so it looks the same from either face).
4. **The procedural fallback** (no GLB loaded, or a product with no `glbUrl`) still draws on both faces as before; only the loaded product follows the face.
5. **Interior-wall daylight and the sun caster** are unchanged: the barn caster is built on face 0 and the shut leaf is hole-sized, so its position does not depend on the face; glass bounds are in the along frame on both faces.
6. **Open items (not in this part):** the Playwright run (needs the isolated 3101/5274 servers) and the catalogue product viewer's rail (1b-render note 9) are still open; the interior architect's confirmation of `POCKET_MIN_WALL_DEPTH` and the pocket run (1a-ii) is unchanged.

## Review round (independent review: no blocker; items applied as new commits)

1. **Viewer-relative stack-side labels on face 1.** The stored LEFT/RIGHT stays "seen from face 0" (engine, render, saved swing: unchanged). On face 1 the toolbar and the sheet label the buttons as the viewer at that face sees them: "Sola topla" is the stored RIGHT, "Sağa topla" the stored LEFT (`flipSideForFace`, an involution, identity on face 0 and without the face choice). The pressed state, the `NO_STACK_SPACE` block (button title and the sheet's visible text, which names the viewer's side) and the saved swing all use the stored side. The sheet shows the hint `editor.slideFace.hint` under the face chips (tr "Diğer yüz: duvarın öbür tarafı; sol/sağ o taraftan bakınca.", en "Other face: the far side of the wall; left and right as seen from that side."); the toolbar has no room for it. Tests: toolbar matrix (`OUTWARD_LEFT` presses "Sağa topla"), pressing "Sola topla" on `OUTWARD_LEFT` saves `OUTWARD_RIGHT`, blocked side under the viewer's label (toolbar and sheet), tr and en sheet texts, `flipSideForFace` unit test.
2. **Face buttons: one rule.** A face button is pressed exactly when pressing it is a no-op (`faceButtonPressed`: a side is set and the swing is already on that face). With `swing = NONE` neither face is pressed (the leaf is drawn on face 0, but no face is chosen); "Bu yüz" saves `INWARD_<effective side>`, "Diğer yüz" `OUTWARD_<effective side>`. Previously "Bu yüz" looked pressed with NONE and still saved. Tests (toolbar, sheet, helpers) assert pressed iff no save for all five swings and both faces. The stack-side buttons keep the 1b-UI behaviour (with NONE the effective side shows pressed and a press sets it); not changed here.
3. **A hinged OUTWARD interior door swapped to a barn lands on face 1** (OUTWARD = the other room): `effectiveFit` keeps `OUTWARD_<side>` for an interior SURFACE door, so the pick carries no swing change and `slideFaceOf` is 1. Kept on purpose. A barn swapped back to a hinged door keeps its swing as well. Test in `slidingFace1.test.ts`. An INWARD hinged door stays on face 0.
4. **Comments and naming:** the two stale comments in `validation.ts` (the `slidingDoorSpecs` header and the `itemCheckContext` note) now say the clearance is on the face the leaf hangs on; the `flatMap` parameter that shadowed `face` is `hostFace`.
5. **Tests:** (a) a wall turned 90 degrees (`rotationY` = pi/2): the clearance strip numbers on both faces and the validation hits for face x side (`slidingFace1.test.ts`), and the render matrix in world space (leaf, rail, face, `openingProductSlide.test.tsx`); (b) the `effectiveFit` golden has two new contexts with `interiorWall: true` (`interior`, `interiorTight`; 1056 cases over every hinged, window and NULL-mode shape). The golden was regenerated on `feat/cv2-16g1b-2-gen` head (7b66272c, which has no scene-engine or web difference from this branch's parent 8d219730) in a detached worktree (removed): every earlier entry is byte-identical, only the new keys are added, and the test passes at HEAD, so the flag changes nothing for those shapes.
6. **Not done (optional):** growing the selection outline toward face 1. The outline is a box over the wall's thickness (+2 cm a side) and does not cover a face-0 leaf or rail either, so a face-1 only change would be inconsistent; left as is.

### Checks after the review round

| Check | Result |
|---|---|
| scene-engine `tsc --noEmit` | clean |
| scene-engine `vitest run` | 105 files, 2107 tests passed |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| web `vitest run` (all) | 227 files, 2679 passed, 1 skipped |
| eslint `--max-warnings 0` on every changed or new .ts/.tsx file | clean |
