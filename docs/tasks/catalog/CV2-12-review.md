# CV2-12 independent code review (12a, 12b-1, 12c-1)

Reviewer: independent code reviewer (code, web editor, DB migration). Date 2026-10-28.
Branch `feature/catalog-v2-next`, uncommitted tree. Spec: `CV2-12-mount-placement-ux.md` rev 2 (section 0 and 11),
`CV2-12-architect-review.md`, evidence `CV2-12-validation.md`. Review only: nothing edited, no DB write, no dev server or tmux touched.
Ignored as instructed: `CV2-14-*`, `CV2-03-assets-handoff.md`, `docs/tasks/catalog/assets/`.

## Verdict: CHANGES REQUIRED (small)

The implementation is careful and closely follows the spec and the architect review. The migration is well guarded, the engine
maths is right, and the tests are meaningful. Two items must be resolved before the commit is cherry-picked or the PR opened:
F1 (a decision about the seed/importer, needed before the live import) and F2 (a dead button in the new recovery UI).
Everything else is a suggestion or nit.

What I ran (read-only):
- `pnpm --filter @keyif/scene-engine typecheck` and `@keyif/web typecheck`: clean.
- `vitest run` in `packages/scene-engine`: 27 files, 461 tests pass. In `apps/web`: 61 files, 642 tests pass.
- Digest check (in the scratchpad, repo untouched): I copied `recessGateOff.test.ts` with the two new codes filtered from the pinned output and the
  OLD digest `e0b80461...71b6`. It passes. So the re-pin to `61d7b73c...e142` is justified only by `WALL_ITEM_DETACHED` / `WALL_TOO_SHORT`;
  the `ROOM_BOUNDARY` downgrade and everything else leave this population unchanged. Confirmed.
- I did not re-run `run-mount-narrowing.cjs` (it writes to e2e and scratch DBs, outside this review's rules). I read it and its recorded evidence instead.

## Findings

### F1 (High, decision before 05b; no code defect in the diff) - a fresh live import puts the 5 beds back into `yatak-basligi`
- Where: `migrations/20261028150000_catalog_mount_narrowing/migration.sql:57-63` (the product move); validation deviation 1.
- I verified the importer path. `packages/catalog-manifest/src/seed-import.ts:1367-1372` classifies a record with only
  `categories[m.categorySlug]` (leaf and active) and `placementRules[m.categorySlug].includes(anchorType)`.
  The seed metadata still lists the 5 beds as `categorySlug yatak-basligi`, `anchorType FLOOR`. The rule is now `{FLOOR}`.
  So the plan says `CREATE`, and `apply.ts:296-304` creates them in `yatak-basligi`. The importer neither refuses nor re-categorises.
- The live DB has 0 products, so the migration's move matches no rows there (correct and harmless). The consequence is:
  after the live seed import the 5 whole beds sit under "headboards" for good, and no migration will run again.
  `catalog_source_models.category_slug` would then also say `yatak-basligi` (as it already would on a re-import locally).
  The `NOOP` classification (`seed-import.ts:1377-1388`) compares only `recordSha256`, so a later re-run will not notice the mismatch either.
- Risk is wrong catalogue placement, not wrong mounting: the rule is `{FLOOR}` so they are not mountable.
- Fix (pick one and record it in the 05b spec before the live import):
  (a) re-freeze `seed-v2-metadata.json` and `category-roles.json` in one controlled step so the beds are `yatak` records (the re-pin the implementer left to the
  seed owner); this is the cleanest, because the live DB is empty and the provenance then matches;
  (b) keep the pins and add a second, idempotent guarded data migration timestamped after the import, same shape as this one; or
  (c) accept the category as is and write that down for the owner.
  Do not leave it implicit. The implementer's "Open question 1" already points at this; I am promoting it to a gate for 05b.

### F2 (Medium, must fix) - "Zemine indir" is shown, and does nothing, for an item that is already on the floor
- Where: `apps/web/src/editor/three/MountSwitch.tsx:110` (`floorTarget`) and `:204`.
- `stale` is "the current anchor is not in the allowed set". For a TV saved on `FLOOR` (allowed before the narrowing: `{FLOOR,WALL,SURFACE}`; now
  `{WALL,SURFACE}`), `stale` is true, `options` contains FLOOR (kept as current) and `disabled('FLOOR')` is false, so `floorTarget` is true.
  The row "Artık önerilmiyor" plus the "Zemine indir" button appear on an item that is on the floor. The click calls `setItemAnchor(id,'FLOOR')`,
  which returns `false` at `editor.store.ts:1699` (`item.anchor === anchor`): a dead button.
- A TV could reach `FLOOR` in old designs through the old switch, so this is realistic.
- Fix: `const floorTarget = stale && item.anchor !== 'FLOOR' && options.includes('FLOOR') && !disabled('FLOOR');`
  Decide what the stale-FLOOR TV should show (probably just the "not offered" hint with the way to "Üstüne koy"). Add a test for it; the current
  recovery test only covers a WALL bed.

### F3 (Medium, suggestion) - the `tooTall` rule depends on the room's ceiling height, so the 2.10 m kitchen units become wall-mountable in higher rooms
- Where: `packages/scene-engine/src/wallMount.ts:123` (`height > ceilingHeight - 0.6 - EPSILON`); store call `editor.store.ts:~1716`, switch `MountSwitch.tsx:~93`.
- In a 2.7 m room the 2.10 m "Kitchen Tall" units are refused (the case the spec targeted). In a 2.8-3.0 m room (common) they pass:
  2.10 <= 2.2. `mountOnWall` then hangs a floor-standing tall unit with its bottom about 0.7 m above the floor. The guard's behaviour thus changes with the room,
  which will look inconsistent in the retest. Also, the check uses the global `room.ceilingHeight`, not the local ceiling at the wall position (drop ceilings).
- Suggest, until 12d overrides land: add an absolute cap (for example any rule-granted wall item taller than about 1.5 m is refused), or use
  `min(ceilingHeight, 2.7)`. Add a test with a 3.0 m ceiling and the 2.10 m unit.
- Spec/impl wording: the code refuses at exactly 0.6 m clearance (inclusive, documented as deviation 4 and in the code comment "more than this much room").
  The spec text says `height > ceiling - 0.6`. Behaviour is fine; update the spec sentence.

### F4 (Medium, suggestion) - the importer plan check ignores `anchor_type`, so a real wall headboard would be BLOCKed
- Where: `seed-import.ts:1369` (`rule.includes(anchorType)` against the rule only), versus the spec/migration claim
  "`yatak-basligi` stays available for real wall panels (own `anchor_type WALL` becomes `{FLOOR,WALL}` through the union)".
- That union exists in `isMountable`/`effectiveAnchors` and the API's `mountableSql`, but the importer checks the rule alone. After this migration a record
  `{categorySlug: yatak-basligi, anchorType: WALL}` (also: any `yatak-basligi` record that takes the role-table default mount, which is still `wall`)
  gets `placement_anchor_not_allowed`. The bulk ABO defaults pin `yatak-basligi` to `floor`, so nothing in the current sets triggers it.
- Fix: no code change needed now. Record the behaviour in the migration/spec comment ("importer needs an explicit `floor`, or a rule edit, for a wall panel"),
  and give the seed owner the same note as F1.

### F5 (Low) - the product move bumps `content_version` and `content_updated_at` (re-queues moderation for imported beds)
- Where: migration product UPDATE; the `products_content_touch` trigger includes `category_id`. The validation evidence shows `content_version 4 -> 6`
  on the inverse run.
- On live nothing exists yet. On a DB where the beds were already imported (`apply.ts:439` sets `moderated_version = content_version`), the move makes them
  look edited after moderation and they re-enter the A10 queue. The kill-switch code in `rollback.ts` takes care to restore these two columns for exactly this reason.
- Fix (optional): capture and restore `content_version`/`content_updated_at` in the same DO block for the moved rows, or state in the header that a re-moderation is expected.
  Local `keyif_catalog` is the only place this matters.

### F6 (Low) - `addItem` with an explicit point can report "no wall" although a long wall exists
- Where: `editor.store.ts:~1361`. With a drop position the code uses `nearestMountWall(...)`, which only accepts walls whose inward side holds the centre. If that
  returns null (a point at or just outside the outline), the user gets `editor.mount.noWall` even though `walls.find(w => w.length >= width)` would succeed.
  Previously this case used wall 0.
- Fix: fall back to the first wall that fits (or to the nearest by distance), and only refuse when none fits. Add a test for a point outside the polygon.
- Related, by design: `addBundle` keeps its own WALL placement (deviation 6), so "never mid-air" is not guaranteed for bundle members.

### F7 (Low) - minor correctness/robustness nits in `wallReproject.ts`
- `clampUnderCeiling` (`:89`) calls `placedItemRotationY(item, room.floorPolygon)` with the raw polygon; everything else here (and `validateScene`) uses
  `ensureCounterClockwise(...)`. For a clockwise stored polygon the wall index maps to a different wall in this one call. Pass `ensureCounterClockwise(room.floorPolygon)`.
- `wallItemPoint` centres with `size.width > wall.length` (no epsilon) while the validator uses `+ 1e-6`. Harmless today (the centred position is also valid when the
  widths are within 1 micrometre), but share one constant.
- After a shrink, wall items and wall-backed floor items on the same wall keep their order but not their spacing, so two neighbours can overlap (a 40% shrink
  of a wall with a sofa and a cabinet side by side). This follows directly from Q8 and Q6 and is not a defect, but the owner should know; validation will report the overlap
  (and the first pass will not auto-resolve it). Worth one line in the retest notes.

### F8 (Low) - 12c-1 UX details
- Top-face taps still use the exact tap point. In the recorded desktop run, taps at y=425 and y=440 gave "Eşya yüzeye sığmıyor" (the top-plane point near an edge,
  TV overhangs), while a body tap at y=455 placed. Consider clamping a top hit into the support range, as the body path effectively does by using the spot centre.
- A body hit is not occluded by non-host items (a wardrobe in front of the unit does not block the tap). Acceptable for v1.
- `SurfacePlacementUI.tsx:15` reads `window.matchMedia(...)` at render and not reactively, and `matchMedia` is unguarded (the test stubs it). A narrow desktop
  window gets "Tap" wording although the keyboard shortcuts still work. Nit; consider `useSyncExternalStore` or a media-query hook.
- `right-[68px]` is a magic number tied to the tool rail (48 px button at 12 px edge). Measured fine at 390 px (banner 12..322, rail 330..378), and `md:inset-x-3`
  restores the centred layout from 768 px. Consider a CSS variable for the rail width next to the rail component.

### F9 (Low) - test and delivery gaps
- Spec section 9 asks for committed e2e (desktop + mobile) for resize and host body pick; the evidence is from throwaway Playwright scripts in the scratchpad, none
  committed. Fine for the local commit, but PR #27 should carry at least one e2e or list it as open.
- Missing unit cases that I would add: stale-FLOOR TV in `MountSwitch` (F2); Q8 for walls 0, 1 and 3 (only wall 2 is covered) and a floor item against a turned wall
  (the rotation branch of `wallBehind`/`turn` is untested); a non-identity change on the rotated 4-gon (only identity is tested for non-rectangles);
  a window that is resized in the same edit (the ratio branch); the `past`/`future` test also with a Q8 floor item.
- Copy: tr `editor.mount.tooTall` says "uzun" for a product's height; "yüksek" reads more naturally. Nit.

## What I checked and found correct

**Migration `20261028150000_catalog_mount_narrowing`**
- State guards: both rule UPDATEs use `@>` and `<@` (set equality, order- and duplicate-insensitive) plus `default_anchor`, and set `allowed_anchors`
  and `default_anchor` in one statement, so the CHECK `default_anchor = ANY(allowed_anchors)` holds. An admin-edited rule or default is left alone
  (evidenced by the guard cases in scratch A, and by the sync test for the SQL text). Leaf-only lookup, `NOTICE` and skip when a category is missing.
- Bed move: id list AND current category (`p.category_id = from_id`) AND `p.depth > 1.5`. The product ids are the seed's uuid5 ids. The real wall panel and a
  shallow product stay (evidenced). `products.depth` is the product's declared depth, which for these beds is 2.0-2.5 m, so the threshold has margin.
- Inverse: documented in `--|` lines and guarded on the narrowed state; the evidence shows it restores the business columns and re-applies cleanly.
  Note the inverse of the product move has no depth guard (fine, it is by id and by current category).
- Live safety: data only, no DDL, no lock beyond row updates, idempotent (second apply is a no-op), and with 0 products it only narrows two rule rows. The rule rows exist
  on live because earlier migrations create them (`20261024100000`, `20261027200000`), and the narrowing runs after both. It is timestamped after the latest migration on the
  branch (`20261028120000_product_families`); re-check at merge as the spec says. Frozen v1 widening files are untouched.
- Generator/sync test regenerates the SQL byte for byte, so the committed SQL cannot drift from the frozen JSON.

**`wallMountRefusal`**: rule-granted scope is correct (`anchorType !== 'WALL'` for the size rules and `needsVariant`; `noWall` for everyone when `walls` is given); mirrors, awnings, long
shelves and kitchen wall units are unaffected (tested). `geometricSize` is used at both call sites. `tooDeep` is `>= 0.6` (catches the 0.60 deep base units, which the spec
said it would not; a pleasant surprise and tested). `needsVariant` is checked first, hidden in `MountSwitch` and refused with a notice in the store; the reason copy exists in tr and en.

**MountSwitch recovery**: the current anchor is kept as a checked, stale option with `data-stale`, the hint and the title; the switch appears for a bed saved on a wall;
`standOnFloor` runs as one undo step and carries guests (tested). Only F2 above.

**`addItem` WALL width check**: flush point via `wallMountPoint`, nudge kept, `noWall` returns `{ok:false}` with a notice and nothing is added. Only F6.

**12b-1 maths and flow**
- Proportional move: `f = alongWall(oldWall, centre) / oldLength`, `along_new = f * newLength`, clamp to `[w/2, L - w/2]`, flush by `depth/2`, Y kept; all in the wall's
  own frame from the wall start; clamped f; both polygons CCW-normalised. Tested on a rectangle (all four walls), an L-shape and the end clamps.
- Curtains: best-overlap window in the OLD room, followed through the new room by id and wall index, centre ratio kept (equals offset preserved when the window width is
  unchanged); an unlinked curtain is proportional. Tested including a moved window and no window.
- Too short: `wallItemPoint` centres, the item is kept, the validator warns. Wall-count change: `nearestMountWall(width)` then `(0)` fallback, flush, proportion lost as specified.
- Ceiling: `clampUnderCeiling` takes the minimum over the centre and the four corners, same as `VERTICAL_BOUNDARY`; only lowers; a ceiling-only change keeps the position (tested).
  Reproject runs before `pinFixedItems` (tested with a dropped-ceiling curtain, both outcomes).
- Q8: back face within 0.05 m (signed gap, so slight penetration counts), front within about 10 degrees (`cos >= 0.985`), item centre inside the wall's extent, same wall count only,
  gap preserved, same `f`, rotation follows a turned wall, free-standing and wrong-facing and 30 cm away stay put (tested). A floor item against an unmoved but longer wall also slides
  with its wall items, which keeps a sofa and the pictures above it together; consistent with the owner's intent.
- Idempotence: 1e-4 epsilon via `moved()`, the same scene object returned for the same polygon (rectangle, L, rotated quadrilateral) and for a second call; opening/structure edits
  (old = new polygon) are identities, so `setRoom` callers at `StyleSheets`, `StructuresTab`, `confirmOpeningDraft` are unaffected.
- Order and history: `setRoom` does reproject -> pin -> floor relevel -> `carryAndRelevel` for `scene`, `past` and `future`, each entry with its own original; `load` does
  `repairDetachedWallItems` -> pin -> SURFACE re-support, not dirty, baseline from the saved scene. Tested including undo/redo and the first save carrying the repair.
- Non-rectangular: identity tested on L and rotated; a wall item on an L-shape moves along its own wall. Surface guests: carried by translation (wall shelf and sofa tests); the
  documented limit (rotation on a turned wall) is accurate.

**Validation codes**: `WALL_ITEM_DETACHED` uses the existing 0.05 band and only fires where `d > depth/2 + tolerance`; `WALL_TOO_SHORT` is emitted inside the valid-wall branch; the
`ROOM_BOUNDARY` downgrade applies only to a wall item whose own wall is shorter than its width (floor items and long-wall items still BLOCK, tested both ways). tr/en texts interpolate
`details` through `issueText`. No other file enumerates `IssueCode` (grep), so no DTO/OpenAPI change is needed. Note: a running API must be rebuilt with the new engine before a
too-short resize saves (the implementer's open question 2); the deploy ships both together.

**12c-1**: `body: true` only in `previewSurface` (`editor.store.ts:987`); the second `surfaceRayHit` call (`:1059`, dragging a placed guest) does not pass it. `bodyEntry` uses the same rotation
convention as `surfaceContainsPoint`, ignores top-face entries (the top plane already answers them), and the tests cover front, side, slanted, miss, away, top, and nearest-host. The banner,
Cancel row and `data-testid` are fine; touch copy covers `max-width: 767px`.

**Test quality overall**: good. Tests assert behaviour (positions, severity, same-object identity, history entries), not implementation. The gaps are listed under F9.

## Files reviewed
`apps/api/prisma/migrations/20261028150000_catalog_mount_narrowing/migration.sql`, `apps/api/prisma/scripts/genCategoryMountNarrowing.ts`,
`apps/api/prisma/seed/category-mount-narrowing-v2.json`, `apps/api/prisma/seed/category-mount-narrowing.test.ts`, `apps/api/test/run-mount-narrowing.cjs` (read),
`packages/scene-engine/src/{wallReproject.ts,wallReproject.test.ts,wallMount.ts,wallMount.test.ts,validation.ts,surfacePlacement.ts,surfacePlacement.test.ts,recessGateOff.test.ts,index.ts}`,
`apps/web/src/editor/{editor.store.ts,three/MountSwitch.tsx,SurfacePlacementUI.tsx,editor.cv212.test.ts,three/MountSwitch.test.tsx,SurfacePlacementUI.test.tsx,editor.mount.test.ts,editor.recess.store.test.ts}`,
`apps/web/src/i18n/locales/{tr,en}.json`; importer context: `packages/catalog-manifest/src/seed-import.ts`, `apps/worker/src/catalog-import/{apply,snapshot,rollback}.ts`.

---

## Verification of the review fixes (F2-F9)

Date 2026-10-28, read-only. Re-ran: typecheck for scene-engine, web, catalog-manifest (clean); vitest scene-engine 466/466, catalog-manifest 291/291,
web 647/647, api `category-mount-narrowing.test.ts` 5/5 (byte-for-byte regeneration of the edited migration holds; `shasum -a 256` of the file is
`778ace7204d14319ca3838f6b39f276e4290241bdc01ce2aff8e8e30b3468322`, as recorded). I did not re-run the e2e spec or the DB runner. The parallel `replaceItem` work (B5/B7) was ignored.

### F4 - importer admission = rule UNION own anchor: acceptable, but it does remove a defence-in-depth check; a better rule exists

What the old check was protecting. I traced where a wrong own anchor can come from:
- `anchorType` is not free text. It is derived from `mount` (`ANCHOR_TYPES[r.mount]`, `seed-import.ts:723`) and, for the committed metadata, re-asserted by
  `assertMetadataDerivations` (`:1154`) and byte-pinned.
- `gate.ts:282` already BLOCKs any record whose `mount` is not in `roles[category].mounts` (`category_role_mismatch`), before the planner runs, on the verified
  path; the 05f/a09 adapter has the same role check (`a09-adapter.ts:575`).
So "a sofa with WALL" cannot reach `planSeedImport` without failing the gate or the pins. The planner check was therefore not the primary gate for wrong manifest
anchors. What it uniquely did was a target-vs-manifest parity check: it refused (zero writes) when the target DB's rule row had drifted from what the reviewed role table
allows (a target missing a widening/narrowing migration, or an admin who removed a mount from a category). That check is now gone, and the BLOCK code is unreachable.

Is that acceptable? At runtime, yes: `effectiveAnchors`/`allowsAnchorSql` use the same union, so the editor and the server accept the record's own anchor whatever the rule
says, and the 267 records are byte-neutral (suites and pins pass). What is lost is only the drift report. It also means the narrowing from this very migration can no longer be
noticed by the importer (the role table still says `yatak-basligi` = wall,floor, default wall; the DB rule says FLOOR).

Recommended replacement (non-blocking, small, byte-neutral for the 267): keep the BLOCK, but admit an anchor when EITHER the target rule lists it OR the reviewed role table
allows the record's mount for that category:

    admitted = rule.includes(anchorType) || roles[m.categorySlug]?.mounts.includes(m.mount)
    otherwise BLOCK placement_anchor_not_allowed

- A real wall panel in `yatak-basligi` (role table has `wall`) is admitted although the rule is `{FLOOR}`; this is the case F4 wanted to unblock.
- A sofa or any record whose mount the role table does not list is still refused, even if someone bypasses the gate (defence in depth). Wrong content cannot pass because a rule is permissive.
- An unrelated drift (rule narrower than the role table) is admitted instead of refused, which matches the union semantics; surface it as a plan note rather than a BLOCK if a report line is wanted.
- The planner needs the role table: the verified path has `verified.roles`; for the committed-metadata path use the embedded `SEED_DATA.categoryRoles` (parsed once). Bundle size has room (160,955 of 170,000 bytes).
The pure rule-only variant with an explicit allowlist is worse: it needs a maintained list and would again block records the role table already approves.
Decision: the current change is acceptable to merge; the role-table variant is recommended as a follow-up (it can ride with the CV2-14 14a re-pin). Whoever edits the 05b plan text should say
"admitted by rule or by the reviewed role table" instead of "no longer produced".

### F5 - moderation rule and the in-place migration edit: correct
- In an `UPDATE ... SET`, the right-hand side reads the OLD row, so `p.moderated_version = p.content_version` compares old with old; the BEFORE trigger then sets
  `content_version := OLD + 1` once per row (the trigger's watched-column list includes `category_id`; `moderated_version` is not watched), so `content_version + 1` is exactly the new value.
  The recorded before/after covers all three cases: current (3,3 -> 4,4), older (3,2 -> 4,2: stays pending, correct, the move must not approve what was not approved), never moderated (null stays null).
  `moderated_at` is untouched, which is fine for the queue (it compares versions).
- The inverse carries the same CASE and stays guarded on the current category; an older-version or never-moderated row is left as it was. Symmetric.
- In-place edit is acceptable only because the migration is uncommitted and `keyif_catalog` has not applied it. The runner's `--reset-e2e-migration` only runs on the database checked as `keyif_catalog_e2e`
  (inverse is state-guarded; the row delete is by migration name in one transaction), then `migrate deploy` re-applies and the checksum equals the file. Rule to keep: once this is committed/pushed the text is frozen;
  any later change must be a new migration. Product-policy note for the owner: the move now auto-carries an existing moderation approval to the new category.

### F3 - thresholds: correct, with one precision note
`tooTall` is `height > min(localCeiling, 2.7) - 0.6 - 1e-6`, i.e. any rule-granted wall item of 2.10 m or more is refused, in 2.7, 3.0 and 4.0 m rooms, and lower under a drop ceiling. The cap makes the guard room-independent as asked.
- Precision: the 2.10 m kitchen tall units are exactly 2.1 in the seed metadata. The comparison margin is 1e-6; measured GLB bounds are float32 (error about 2e-7), so a unit that measures 2.0999999 is still refused, but the margin is thin.
  Consider `1e-3` for the height comparison (a millimetre is below any real difference).
- Correction to my first review: I wrote that `tooDeep >= 0.6` catches the base units. The seed base units are 0.596 m deep (metadata), so they are NOT refused (0.82 m high, 0.596 deep). That is within what the spec accepted (12d), but
  the owner's retest should expect the two base units to remain wall-switchable until 12d.
- Any item between about 1.4 and 2.09 m (Argenton 1.40, Idro 1.63, Inari 1.28, Indre 1.79) is also still allowed; those are the doubtful rows deferred to 12d.

### F6 - addBundle: correct, one small design note
`wallForNewItem` (nearest wall holding the point, else the first wall that fits) is shared by `addItem` and `addBundle`; WALL members clamp through `wallMountPoint`, and a member with no wall refuses the whole bundle with
`editor.mount.noWall` before anything is committed (the `{}` placeholder in the map is never used because of the early return). Tests cover a point outside the room, a bundle on wall 1 of a 3 x 6 room, and a bundle with no wall.
Note: each WALL member picks its own wall (`wallForNewItem(room, size)` per member), so members of different widths can land on different walls and split the group. Not wrong (the vendor offsets are along one wall), but a bundle
should arguably choose one wall that fits its widest WALL member. Low; fine as a follow-up. `addBundle` does not set `placementNotice` on refusal (it returns the reason); confirm the callers show it.

### F2, F7, F8: correct
- F2: `floorTarget` now requires `item.anchor !== 'FLOOR'`; test added.
- F7: `ensureCounterClockwise` in `clampUnderCeiling`, shared `WALL_LENGTH_EPSILON`.
- F8: `clampSurfaceGuest` before the support check removes the near-edge "does not fit" for both top and body taps; the rail offset is the `--tool-rail-clearance` variable; `useMediaQuery` is guarded and reactive. The touch media query
  `(hover: none), (pointer: coarse)` is wider than before (any no-hover primary pointer); that matches the intent.

### F9 - tests and the new e2e spec: sound as a smoke test, two weaknesses
`apps/web/e2e/room-resize-host-pick.spec.ts` follows the repo's e2e conventions (session via `keyif.auth`, `mobile`/`desktop` project names match `playwright.config.ts`, throwaway rooms and designs deleted in `afterEach`, skips when the seed
products are absent). The resize test asserts the saved position, wall index and validation, which is meaningful. Weaknesses (non-blocking):
1. The tool-rail overlap assertion is silently skipped if the `group` locator does not resolve (`.boundingBox().catch(() => null)`), so it can pass without checking anything. Assert that the rail was found (or fail), then assert no overlap.
2. The host-pick test sweeps eight tap heights and passes as soon as "Yerleştir" is enabled; an early tap on the top edge would also satisfy it, so it does not prove the body path. The unit and store tests do prove it; to make the e2e prove it, tap a point
   known to be on the unit's front only (or assert that the first enabling tap is below the unit's top edge on screen). It also uses `waitForTimeout(2000)`.
3. On the isolated e2e stack (3101/5274) it always skips (no catalogue), and the resize test passes against the old dev-API engine regardless of the new warning code, so the `not.toContain('WALL_ITEM_DETACHED')` assertion is vacuous there.
   Record it as local-dev evidence, as the validation doc already says.

### Final status
**APPROVE.** F2-F9 are resolved. F4 is acceptable as implemented; the role-table admission rule above is the recommended hardening (follow-up, non-blocking). Still open and gating the live import, as before: F1 (beds category on a fresh import), now owned by CV2-14 14a.
