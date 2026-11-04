# CV3-03d code review — commit 6f628c3a

Reviewer: independent code reviewer (Claude sub-agent), 2026-11-04.
Scope: `git show 6f628c3a`, checked against CV3-03-run-engine.md rev 2.1 §9 (+ "As implemented (03d)"), §6, §11 and §12,
and owner decision O2. Earlier context: CV3-03a/03b code reviews, the 03b API security review and the 03c web review.
This was a read-only review. I did not run e2e, Playwright, servers or databases.

**Verdict: APPROVE WITH MINOR CHANGES.** I found no Blocking or Major issues. The engine change is small and correct:
it removes the `unsupported` flag, so WALL runs on faces are laid out like BASE runs. The one wall resolver closes the
validation gap for face members, which have no `wallIndex`. The softening behaves as §6.3 intends in both directions.
The findings below are about hardening the client-trusted `face-swapped` input before 05a, about guard and test reach,
and a few nits.

## Checks run

- `pnpm --filter @keyif/scene-engine test`: 52 files, 881 tests passed (includes `faces.test.ts` and `itemWalls.guard.test.ts`).
- `pnpm --filter @keyif/scene-engine typecheck` and `build`: clean. `dist` was rebuilt before the web checks.
- `apps/web`: `vitest run src/editor/runs.store.test.ts src/editor/issues.test.ts` passed (27 tests). `pnpm --filter
  @keyif/web typecheck` (app + e2e tsconfig) is clean.
- `pnpm --filter @keyif/api typecheck` is clean. `eslint` is clean on the touched web and API files.
- `git grep RUN_WALL_UNSUPPORTED` outside `docs/`: no matches (engine, web, API, mobile and worker). I found no
  item-wall reads in `apps/mobile` or `apps/worker`.

## Answers to the focus questions

**Face frames and poses.** `resolveWall` (`wallIds.ts:240-244`) considers only `kind === 'WALL'` structures of the
design's own room. `interiorWallFaces` gives A = +normal and B = −normal, and both run along the axis `dir`.
`layoutRun` (`runs/layout.ts:47-90`) now derives BASE and WALL members on both room walls and faces:
- `rotationY = atan2(n)`, so a face-B member's local +X is −dir, as §9.1 says;
- WALL units are top-aligned at `wallUnitBottom + max height`, clamped to the lowest `ceilingElevationAt` over every
  member footprint;
- `wallIndex` is only written when `roomWallIndex !== null`, and `deriveRuns` strips a stale one.

`faces.test.ts` checks these by hand: A/B positions, the facing, a dropped ceiling over one face only, and no
`wallIndex`.

**Structure edits.** A move, resize or thickness change is a pure re-derivation, because the frame is recomputed from
the current structure. A non-π rotation re-derives, and `runs.test.ts:50` covers the path-dependent 60°/120° cases.
- **π turn:** `face-swapped` → `RUN_DETACHED`, and `applyRunPoses` returns the same object.
- **Deletion:** `wall-missing` → `RUN_DETACHED`. The face WALL members then fall back to `wallIndex === undefined`,
  giving `WALL_PENETRATION`.

Both are G or softened codes. `runGeometryBaselineOf(currentRoom, stored)` sees the same detachment with the same
reason. The signature (run frame, `runOffset`, size, `productId`) does not include rotation or pose, so the keys match.

**Can an untouched design BLOCK after a structure edit?** No, for the listed codes:
- `ROOM_BOUNDARY`, `VERTICAL_BOUNDARY`, `STRUCTURE_COLLISION`, `WALL_PENETRATION` and every G code are softened;
- `ITEM_OVERLAP`, `WALL_ITEM_DETACHED`, `WALL_TOO_SHORT` and `DOOR_CLEARANCE` are WARNINGs anyway;
- the API e2e (`kitchen-runs.e2e.ts:439-471`) proves the move and deletion paths on the real server.

**Can a NEW, wrong face run slip through as WARNING?** No. A new run, a new member, or a changed `side`, `fixedEnd` or
`inset` changes the key or signature, so it is not in the baseline and blocks:
- a face-swapped new run → `RUN_DETACHED:BLOCK`, plus `WALL_PENETRATION:BLOCK` for its WALL members;
- a stale or other-room `structureId`, or a COLUMN id → `wall-missing` → BLOCK.

One narrow edge is in m1.

**Partition openings.** `openingSpans` (`runs/openings.ts:20-24`) selects `structureOpenings` by `frame.structureId`
and projects them with the shared axis offsets. A door conflicts with all four runs, and a window lies behind both
faces' wall units (tested).

**STRUCTURE_COLLISION for flush members.** There is no code exemption: the commit message's "no STRUCTURE_COLLISION"
comes from the general SAT contact tolerance (`convexPolygonsOverlap`, 1e-4 m, `geometry.ts:73`). It therefore cannot
hide a real collision with another structure or with a non-member: anything deeper than 0.1 mm still blocks. This is
the same rule every flush item has had since task 40.

**Is the stored-rotation rule for `face-swapped` sound?** It is acceptable for 03d, with a caveat (m1):
- The design document is the only memory of the previous structure orientation. A room PATCH does not touch designs,
  and §5.1 deliberately makes the check path-dependent.
- After the first save every member rotation is server-derived (`normalise` → `applyRunPoses`), so for stored content
  the rule compares against server data.
- Only newly added members carry a client value. A wrong value fails closed (BLOCK) except in the majority case
  described in m1.
- Deriving the rotation on the server *instead* is not possible without a reference orientation. Comparing against
  the **stored** members' rotation where one exists is possible, and would remove the client dependency (m1).

**One resolver and the guard.** `itemWallSegment` (`runs/walls.ts:20-31`) returns the frame wall only when
`layout.memberOf.get(id) === item.runId` and the run has a frame. In every other case it returns
`walls[wallIndex]`, built from the CCW polygon as before. For free WALL items the result is therefore identical to the
old reads:
- `WALL_PENETRATION`, `WALL_ITEM_DETACHED` and `WALL_TOO_SHORT`;
- the curtain rules, whose window and rail matching still use `item.wallIndex` (`validation.ts:477-490`, `:531`),
  which is right for free curtains.

I checked each of the 14 allow-listed reads:
- `mountRules.pinnedHeight` is reached only through `pinFixedItems`, which skips run-owned items.
- The `wallReproject` reprojection and the detached-item repair both skip run-owned items (`:171`, `:267`).
- `lighting` reads only fixtures.
- The `editor.store` reads are curtains only (`:503`), and standOnFloor and the replace re-fit are both refused by
  `isRunLocked` (`:2224`).
- `shellFade` is reached only after `fadeWall`.
- The `PlacedItemMesh` wall drag is refused for locked members (`:1264`).

All 14 are safe. The regex has blind spots (n2).

For run members on room walls, the resolver gives the same wall as before, because derivation writes
`wallIndex = roomWallIndex`. A member of a non-derived WALL run (`lineCarcassKnown` false) is now judged against its
run wall instead of a client `wallIndex`. That is more correct.

**`placedItemRotationY`.** It now returns the stored rotation for any WALL item with a `runId`. A dangling `runId` is
`RUN_UNKNOWN` (S, BLOCK; `customFurniture.ts:128`), so client rotation cannot reach a valid saved state that way. The
change fixes face members, which would otherwise render and validate at rotation 0.

**`RUN_WALL_UNSUPPORTED` removal.** The code, the `IssueCode` union, the `unsupported` field, `cornerCapable`, the
fade, the layout, en/tr and the tests are all cleaned. The i18n completeness test stays sound: `ISSUE_CODES` is
`satisfies Record<IssueCode, true>`, so a stale key would fail typecheck, and a missing one too. No persisted state
can hold the old code: baselines are recomputed from the stored scene, and a WALL face run could never have been saved
under 03c.

**API and security.**
- **Perf seed:** the `perfSeedGate` is unchanged (local `keyif_cv3*` on localhost:5432, query overrides refused). The
  partition is added with one room PATCH through `rooms.update`, guarded by `perfPartitionId`. The config-line suite
  asserts that the PATCH happens once across two runs (`config-line-seed.e2e.ts:410`). The design write path is
  unchanged (check, then direct write only when it differs).
- **`structureId` of another room or user:** resolution is per room document, and room PATCH re-mints structure ids
  that are not already in the room (`rooms.service.ts:259-263`). Result: `wall-missing` → BLOCK for new content.
- **Non-WALL kinds:** filtered out → `wall-missing`.
- **Numeric dims:** `RoomStructureSchema` requires finite, positive `width`/`depth` and a finite `rotationY`, and
  `validateStructures` bounds placement. A tiny width becomes `degenerate`. Overflowing values are caught by the
  `runFrame` finite check and the I9 `finitePose` guard. This is not new surface in 03d.

**Web.**
- `itemWallOf` uses `runFade(...).layout` (n1 covers caching).
- The height handle now builds its drag plane on the face normal. For a run member the commit is refused anyway by
  `moveItem`'s `isRunLocked` (`editor.store.ts:2346`), so in 03d this only changes the drag plane before the refusal.
- Face runs never fade: `fadeWall` requires `roomWallIndex !== null`. The Playwright run asserts alpha 1 on both faces.

## Blocking

None.

## Major

None.

## Minor

**m1. `face-swapped` is decided by the submitted members' rotation, so new members can outvote stored ones.**
- **Where:** `runs/frame.ts:46-55`, the mean of `sin`/`cos` over every `isRunMemberItem`, from the scene as submitted.
- **Scenario A (silent):**
  1. A partition is turned by π. Run R (one stored member `a`) is `face-swapped` and detached, softened, and `a` is
     still physically flush on the old side.
  2. A client (05a `buildPlacedItem` or a crafted PUT) adds two members to R with the *new* face's rotation.
  3. The vector sum now points along the face normal, so R re-attaches.
  4. `a` is re-derived to the opposite side of the partition, and its run frame and signature are unchanged.
  The user never asked for `a` to move. Per-item codes at its new pose are new keys, so the result blocks if it is
  wrong; if it is clean it saves.
- **Scenario B (fail-closed but confusing):** on an attached run, two new members with a default rotation of 0 on
  face B flip the mean. The whole run, including the untouched stored members, reports
  `RUN_DETACHED face-swapped` BLOCK.
- **Why it matters:** the spec says the server normalises poses. Here a non-normalised client field decides
  attachment, and the 03d doc already relies on 05a "sending the face's rotation".
- **Fix (before 05a):** take the mean over members whose rotation is server-derived. Options:
  - pass the stored scene, or the baseline, to `runFrame` and use the stored rotations of members that exist there;
  - or ignore members whose rotation is not within ~1° of ±the face normal.
  In both cases a brand-new run has no "memory" and attaches. Add one test per scenario.

**m2. Playwright covers BASE face runs only.**
- **Where:** `apps/web/e2e/kitchen-runs.spec.ts:211-255`.
- **Gap:** the new 03d capability (WALL units on a face, top-aligned and never faded) is covered in the store test
  and the API e2e, but not in the rendered browser path.
- **Risk:** a face WALL member rendered through `PlacedItemMesh` and `placedItemRotationY` could regress at rotation
  0 unnoticed.
- **Fix:** add one WALL face run (`kind: 'WALL'`, `anchor: 'WALL'`) to the scenario. Assert its y top (1.45 +
  height) and fade 1.

**m3. No test asserts that a NEW face-swapped run blocks.**
- **Where:** `faces.test.ts:84-93`.
- **Gap:** the test shows the softened path, and shows BLOCK only for `wall-missing` without a baseline. The
  fail-closed half of the face-swapped rule ("a new face run with the wrong rotation is `RUN_DETACHED:BLOCK`") is not
  pinned. The same is true for "a member added to a softened detached face run blocks".
- **Fix:** add `codes(turned, stored)` (no baseline) → contains `RUN_DETACHED:BLOCK`. Add a case where the stored
  scene has the detached run and the submitted scene adds a member → `RUN_DETACHED:BLOCK` for that member.

**m4. Detached members' poses are client-controlled.** This was not introduced by 03d, but 03d makes it common.
- **Where:** `runGeometrySignatures` (`validation.ts:686+`) leaves out positions. Detached runs are not derived.
- **Scenario:** after a partition is deleted, its WALL units float with `WALL_PENETRATION` softened. A crafted PUT
  can move them anywhere inside the room where only already-softened codes or WARNINGs arise. The web locks them, so
  only a crafted client can do this.
- **Impact:** low. Stored poses are still validated, and nothing escapes the room or a structure without a BLOCK.
- **Fix (optional, 05a or a follow-up):** include the cached pose in a detached member's signature, or keep the
  stored pose for detached members in `normalise`.

## Nits

**n1. `RunFade.layout` is a partially stale cache.**
- **Where:** `apps/web/src/editor/runs.ts:170-176`, `:198-211`.
- **Problem:** `fadeKey` includes every input that `itemWallSegment` reads (kitchen runs, member ids and run fields,
  rotation, config presence and width). It leaves out member depth and height. On a key hit, `layout.members[].pose`,
  `.depth` and `.height` describe an older scene, while `frame` and `memberOf` are still right.
- **Risk:** today only the resolver reads it. A future consumer of `runFade(...).layout.members` would get stale
  poses.
- **Fix:** narrow the field to `Pick<RunsLayout, 'runs' | 'memberOf'>` with a doc comment ("frames only"), or add
  depth and height to the key.
- **Memory:** a single layout per room `WeakMap` entry is negligible.

**n2. The guard regex has blind spots.**
- **Where:** `itemWalls.guard.test.ts:12`.
- **Problem:** it misses:
  - optional chaining (`item?.wallIndex`);
  - other receiver names (`member.`, `entry.`, `sel.`);
  - indirect reads such as `const onWall = wallIndex ?? item?.wallIndex; wallsOf(...)[onWall]`
    (`editor.store.ts:2391-2392`, safe today because it is locked).
- **Fix:** allow `\??\.` in the pattern, and add a note that the guard is a tripwire, not a proof.

**n3. A `faces.test.ts` test title does not match its body.**
- **Where:** `faces.test.ts:58`.
- **Problem:** the title says "a detached member its own wall index", but the body passes a `null` layout, not a
  detached run.
- **Fix:** add the detached case (a member of a `wall-missing` run that has a `wallIndex` falls back to it) or rename
  the test.

**n4. The perf seed finds the partition by exact position.**
- **Where:** `perf-kitchen.ts:86-88`.
- **Problem:** if a developer moves or rotates the partition in the perf room, a re-seed adds a second partition and
  the expected issues change. This is dev only.
- **Fix:** match by kind and length, or document it.

**n5. The height handle on locked run members.** This is pre-existing and 03c territory. The handle is still shown
for locked run members and only refused at commit, so the 03d `itemWallOf` routing only gives the doomed drag the
correct plane. Consider hiding the handle when `isRunLocked`, as the replace button already does.

## Praise

- The single resolver is used through `ItemCheckContext.wallOf`, so the live check and the baseline judge with the
  same function and the same layout. This matches the m6 "judge alike" rule from 03b.
- Removing the flag rather than adding a face branch kept `layoutRun` simpler than before.
- The API e2e exercises a real structure PATCH, a re-save and deletion on the server, which is the claim §6.3.5
  makes.
- The allow-list records the reason for each line, so a future reviewer can re-check it.
