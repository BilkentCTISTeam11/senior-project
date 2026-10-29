# CV2-12 architect review

Spec reviewed: `docs/tasks/catalog/CV2-12-mount-placement-ux.md` (commit dd7b1c8), branch `feature/catalog-v2-next`.
Reviewer: independent architect sub-agent. Read-only review; code verified at the lines cited. I could not query the
local DB (no `psql` in this environment), so DB-state statements below are derived from migrations and seed files.

## Verdict: APPROVE WITH CHANGES

The diagnosis of A10-c and the room-resize bug is correct and the 12a/12b/12c split is sound. But the root-cause
story of A10-a is partly wrong (the five beds were already "mountable" before de7a812), which changes what the 12a
migration must be, and 12a/12b/12c each have defects that must be fixed in the spec before implementation:
recovery for items already hung on a wall, ordering of the resize normaliser, the wall-too-short placement, the
12a-vs-12g contradiction for the TV, and chooser entry points. 12c should be split: ship the host-pick fixes in
PR #27, move the chooser out unless the owner insists.

## Findings

Severity: B = blocker for the part, H = high, M = medium, L = low.

### 12a. Data fix and engine guard

**1. (B) The spec's root cause for the beds is wrong, so "revert de7a812" is not the fix.**
`packages/scene-engine/src/anchors.ts:35-39` defines the effective set as category rule UNION `product.anchorType`.
Before de7a812 the `yatak-basligi` rule was `{WALL}` (default WALL; `20261024100000_catalog_placement_rules/migration.sql:35`)
and the five bed products have `anchor_type FLOOR`, so they were already `{WALL, FLOOR}` = mountable
(`anchors.ts:41-45`). de7a812 changed nothing for them except the rule row. Consequences:
- Reverting to the pre-de7a812 rule (`{WALL}`) would not fix A10-a. The spec correctly asks for `{FLOOR}`/default FLOOR,
  but it is a new narrowing, not a revert; fix the wording in 1.1, section 4 item 1 and the commit message.
- The real defect is classification: whole beds sit in a headboard category while a floor-only `yatak` leaf exists
  (`category-roles.json:223`). The cure that matches the data is to move the five products to `yatak`
  (`mounts ["floor"]`), which also keeps `yatak-basligi` available for real wall panels. Add this as the preferred
  step of 12a (a data update by product id, guarded by `category = yatak-basligi AND depth > 1.5`), with the rule
  narrowing as the second layer. If only the rule is narrowed, a future real wall headboard (own `anchor_type WALL`)
  becomes `{FLOOR, WALL}` through the union, i.e. still offers floor: acceptable but state it.
- Owner-decision trace: `tools/catalog-cv2/bulk-mount-defaults.json:3` already assigns `yatak-basligi` to FLOOR for the
  bulk importer ("A's four reviewed headboards were floor items"). So the narrowing agrees with the importer, and
  the 2026-10-27 owner decision (headboards may stand on the floor, wall stays default) is reversed only in its
  "wall default" half. Put that precisely in owner question 1.

**2. (H) Migration safety and reversibility: write it the repo's way and guard it on current state.**
- `category_placement_rules_default_allowed_check` (`20261003180000.../migration.sql:95`) requires `default_anchor IN allowed_anchors`.
  Set `allowed_anchors` and `default_anchor` in one UPDATE (the spec says this; keep it).
- The rule is admin-editable (`admin-placement.controller.ts:158-172`, `AdminPlacementPage.tsx`). Do not overwrite blindly:
  `UPDATE ... WHERE allowed_anchors @> ARRAY['WALL','FLOOR'] AND allowed_anchors <@ ARRAY['WALL','FLOOR'] AND default_anchor = 'WALL'`
  (set comparison, not ordered-array equality, so a reordered admin edit still matches; an admin who changed the rule
  keeps their value). Same pattern for `televizyon` (current: `{FLOOR,WALL,SURFACE}`, default FLOOR).
- Follow the existing convention: a frozen `category-mount-narrowing-v1.json` + generator script + sync test
  (`genCategoryMountWidening.ts`, `category-mount-widening.test.ts`), not hand-written SQL. Do NOT edit the frozen
  widening v1 file or its migration (their sync test and "Do not edit" header). Edit `category-roles.json`
  (`yatak-basligi` mounts `["floor"]`, defaultMount `floor`, drop the wall originRule if nothing uses it;
  `televizyon` mounts `["wall","surface"]`, defaultMount `surface`) and fix the catalog-manifest/api tests that pin
  the widened values (`placement-seed.test.ts`, `category-mount-widening.test.ts`). Seed is create-only
  (`catalog.ts:487-495`, `skipDuplicates`), so the json edit affects only fresh rows; the migration is what changes
  existing DBs, in both local and live.
- Timestamp the migration after the latest in `main` plus this branch (currently `20261028120000_product_families`),
  and re-check at merge time.
- Reversibility: Prisma is forward-only here. Say so, and put the inverse UPDATE in the migration header comment and
  the validation doc; no data is lost (2 rule rows).

**3. (H) Existing saved designs: items already on the wall have no way back.**
After narrowing, a bed saved with `anchor WALL` (the owner's own test design, `y 1.27`) validates as
`ANCHOR_NO_LONGER_ALLOWED` WARNING only (`validation.ts:283-307`, baseline requires same product and anchor), so saving
keeps working. But `offersMountSwitch` (`three/MountSwitch.tsx:15-24`) requires two allowed options, so for the bed
(`allowed = {FLOOR}`) the MountSwitch disappears and the user cannot take the bed off the wall except by delete and
re-add. Fix: `offersMountSwitch` (and the `options` list at `MountSwitch.tsx:60`) must include the item's current
anchor when it is not allowed, show it as checked with the "no longer offered" reason, and offer the allowed anchor as
a recovery ("Zemine indir" via `standOnFloor`, `editor.store.ts:508`). Add a test. Also state in the spec that no
automatic migration of saved designs is done (they are user data; a warning is the policy, CV2-07 C1).

**4. (H) Engine wall guard: define it so it does not break real wall products, and note what it misses.**
- `mountOnWall` (`editor.store.ts:480`) has no refusal reason: it returns `null` and `setItemAnchor`
  (`editor.store.ts:1679-1699`) returns `false` silently. The spec's "disabled reason" needs a typed result
  (`{ok:false, reason}`) and a new `DisabledCause` in `MountSwitch.tsx:10`; i18n keys tr/en.
- A flat rule "depth > 0.6 m or (fallback height rule and height > 1.2 m)" would also refuse legitimate wall
  products (awnings `semsiye-tente` project > 0.6 m; mirrors/paintings are > 1.2 m tall; long shelves; hoods).
  Apply the guard ONLY to WALL admitted through the category rule, never when `product.anchorType === 'WALL'`
  (the product itself declares wall). That keeps the guard a safety net for rule-granted mounts, which is its stated
  purpose, and avoids behaviour change for kitchen wall units, mirrors, the Alkove shelf, etc.
- Put the predicate in scene-engine (`wallMountRefusal(product, categorySlug, anchorGrantedBy)`), and reuse it in
  `addItem`/the 12c chooser so the chooser never offers it. Use `geometricSize` (measured GLB bounds), as the rest of
  the engine does (`geometricSize.ts`), not listing dimensions.
- Gaps to document: it does not catch the 11 products in table 1.4 that are wrong but have plausible wall
  dimensions (base units are exactly 0.6 deep, so `> 0.6` misses them; tall kitchen units 2.10 m are in the
  `mutfak-dolabi` table at `mountRules.ts:86-96` so the "generic fallback" clause does not apply). Those remain a 12d
  (per-product override) matter; say so rather than implying the guard covers them. Consider `>= 0.6` or a bottom
  + height check (`y + height > ceiling` after clamp means the item cannot hang), which does catch tall units.
- Server: the guard is editor-only; API clients can still save a WALL bed (`ok: true`, as the spec observed). Fine
  as long as the data fix removes WALL from its allowed set (then the server BLOCKs a new WALL bed through
  `ANCHOR_SURFACE`). Say that the server side relies on the data fix.

**5. (M) 12a contradicts section 9 for the TV.**
12a item 2 sets `televizyon {WALL, SURFACE}`, which still lets users hang the TV on the wall with its stand visible,
while section 9 says "until 12g lands the TV offers only Üstüne koy" and owner question 2 asks whether to hide it.
Setting `{SURFACE}` only makes a TV unplaceable in any room without a carrying host (and S7 forbids the floor
fallback). Decide explicitly: recommended interim = keep `{WALL, SURFACE}`, accept the visible stand until 12g, and
tell the owner (question 2 phrased as "ask owner now: hide wall until 12g, knowing the TV then needs a host"). Remove
the contradictory sentence at section 9 end. Also note the rule default is only an admin/vendor default (not read by
`addItem`, which uses `product.anchorType`), so changing the default to SURFACE has no runtime effect; keep the change
for coherence but do not list it as part of the fix.

**6. (M) The "not reproduced" paragraph (1.1) leaves the owner's literal report unexplained.**
The owner said the bed spawns straight on the wall. `addItem` uses `product.anchorType` (`editor.store.ts:1342-1351`),
and the five beds are FLOOR. Before 12a is declared done, check (SQL on the dev DB, by the implementer) whether any
`yatak*`/`yatak-basligi` product has `anchor_type = 'WALL'`, and whether the Montelenebilir chip result list
contained such a product. If one exists, it needs a data fix too (the migration by category rule would not cover it).
Add an acceptance check: "no ACTIVE product in a bed category has WALL in its effective set".

**7. (L) Seed/import gate (section 4 item 4) is outside this PR; keep it out, but add a unit assertion** in
`category-roles` tests that `yatak-basligi` has no `wall` mount, so a future role edit cannot silently re-introduce it.

### 12b. Room-resize re-projection

Overall: the approach (projection onto the new wall line plus clamp with `wallMountPoint`, same idea as
`reanchorStructures`, `structures.ts:225-263`) is right and the helpers exist (`alongWall`, `wallMountPoint` are already
used by `replaceItem`, `editor.store.ts:1532`). Required changes:

**8. (B) Ordering inside `setRoom`/`load`: snap must run before `pinFixedItems`, not just before `carryAndRelevel`.**
`pinnedHeight` reads `ceilingElevationAt(room, item.position.x, item.position.z)` (`mountRules.ts:44-48`), and dropped
ceiling areas/frames make that depend on x/z. The sequence must be: `snapWallItems` -> `pinFixedItems` -> FLOOR relevel
-> `carryAndRelevel` (`editor.store.ts:2077-2099`), and in `load` (`editor.store.ts:1129-1141`) `snapWallItems` first,
then `pinFixedItems`, then the SURFACE guest re-support loop. Otherwise curtains/spots get the Y of the old x/z.
Also: ceiling-height shrink leaves non-pinned wall items above the ceiling (`VERTICAL_BOUNDARY` BLOCK). That is a
sibling bug to the resize one; either clamp Y in the same normaliser (`min(y, localCeiling - height)`) or list it as a
known gap.

**9. (H) Wall too short: `wallMountPoint` does not centre.**
`wallMountPoint` (`wallMount.ts:92-103`) computes `t = max(width/2, min(length - width/2, along))`; for
`width > length` the `max` wins, so the item is pinned to the wall START and overhangs only past the END, not
"centred on the wall" as the spec says. Spec must define it: `t = length/2` when `width > length`. Implement as a new
helper (do not change `wallMountPoint`'s existing behaviour used by `replaceItem`/`mountOnWall`; `nearestMountWall`
already filters out walls shorter than the item, so those callers never hit it).
`ROOM_BOUNDARY`: the overhang puts the footprint outside the polygon at a convex corner, and the item then also pokes
into the neighbouring wall's space. Softening `ROOM_BOUNDARY` to WARNING for exactly the "wall item on a wall shorter
than its width" case is a validator change in generic `footprintInsidePolygon` handling; scope it narrowly (only when
`WALL_TOO_SHORT` holds for that item, all other boundary failures stay BLOCK) and add a test that a floor item and a
wall item on a long-enough wall still BLOCK.

**10. (H) Opening alignment: the rationale about "absolute offsets" is only true for wall 0.**
Openings keep their offset measured from `wall.start` (`rooms.service.ts:441 buildOpenings`; `reanchorStructures` works
the same way). For a rectangle whose min corner is fixed, only wall 0 has a fixed start; walls 1-3 have a start corner
that moves. A window at offset d on wall 2 therefore moves with that wall's start (in world X), while a curtain kept at
its world X stays behind: `CURTAIN_NOT_ON_WINDOW` WARNING appears and the curtain no longer covers its window.
Decide per category: curtains (`CURTAIN_CATEGORIES`, `validation.ts:~436`) preserve `along` from the wall start (follow
their window); other wall items preserve world position (spec). One extra branch in `snapWallItems`; add a test with a
window and a curtain on wall 2 growing 5x4 -> 8x6.

**11. (H) Wall count changes and out-of-range `wallIndex`.**
The spec says "items stay, WALL_ITEM_DETACHED shows". Today an item whose `wallIndex` has no wall gets
`WALL_PENETRATION` BLOCK "Choose a wall" (`validation.ts:417-427`), not a warning, and nothing can fix it except moving
the item. Make the normaliser re-attach such items (and only those) with `nearestMountWall` (the same function
`mountOnWall` uses, `wallMount.ts:56-72`) using the old position, then flush-mount. For `setRoom` when the vertex count
differs, re-attach every wall item the same way (no safe index mapping, as in `reanchorStructures`). At load time the
old room is unknown, so only invalid indices are re-attached; a valid index is trusted (needed for the grow case).

**12. (M) Idempotence: define thresholds and the dims source.**
- Move an item only when the correction exceeds a small epsilon (suggest 1e-4 m), return the same object otherwise, and
  return the same scene object when nothing moves. This keeps `setRoom` calls triggered by opening or structure edits
  (`StyleSheets.tsx:430`, `StructuresTab.tsx:129`, `confirmOpeningDraft`, `editor.store.ts:2195`) from rewriting items
  and keeps `load` free of churn. Note `setRoom` sets `dirty: true` unconditionally (`editor.store.ts:2093-2095`); that
  is existing behaviour, do not add to it.
- Use the same dims as validation (`productDimsOf`/`geometricSize`) for depth/width, otherwise the normaliser and
  `WALL_PENETRATION` (`validation.ts:429-435`, tolerance 0.05) can disagree.
- The new `WALL_ITEM_DETACHED` check must use the existing `wallTolerance` (0.05) as its band: within +-0.05 of
  `depth/2` nothing is reported or moved, so a normalised scene never warns and a dragged item is never flagged.
- Test idempotence as `snap(snap(x)) === snap(x)` by reference, for rect, L-shaped and rotated-wall polygons.

**13. (M) Undo/redo (`past`/`future`).**
Applying the same normaliser to every entry of `past` and `future` (as `relevel` does, `editor.store.ts:2102-2103`) is
correct because room edits are not in the history (they are persisted to the server first), so every entry must be
consistent with the current room. Two caveats to write down: (a) undo after a resize can never restore the old wall
position (expected; the room cannot be undone from the editor); (b) run `carryAndRelevel` per entry with that entry's
own `original` as `before`, as the existing code does, so SURFACE guests of wall hosts follow in every entry.
Add a test: grow, then undo twice: no entry has a detached wall item.

**14. (M) Guests of wall hosts when a wall's direction changes (non-rectangular edits).**
`carryGuests` (`surfacePlacement.ts:30-60`) derives the rotation delta from `placedItemRotationY(host, room.floorPolygon)`
for BOTH old and new host with the NEW polygon, so for a WALL host it is always 0 even when the wall rotated. For
rectangle resizes (walls keep direction) guests follow correctly; for a polygon edit that rotates a wall the guests
would be carried without rotation. Either restrict the guest-follow guarantee in the spec to "translation only" or pass
the old room to compute the rotation delta. Low severity for 12b (rectangles only); record as known limit.

**15. (M) Load-time self-heal: semantics and conflicts.**
- Not marking `dirty` is consistent with `pinFixedItems` (`editor.store.ts:1131`) and avoids an autosave on open
  (silent version bump, two-device races). But the persisted scene stays stale until the user edits, and every
  non-editor reader still sees the detached state: share/vendor inquiry views (`Message` relates to `Design`),
  thumbnails, cost export, mobile previews. State this limit; it is acceptable because `WALL_ITEM_DETACHED` is only a
  WARNING on the server.
- The baseline must be computed from the saved scene (`previousAnchorsOf(saved)`, as today), not the healed one.
- The healed scene is not undoable (empty `past` at load); fine, but cover with a test that `dirty === false` after
  load of a stale scene and `true` after the first user change, and that the first save carries the healed items.
- Optional (not required for PR #27): the same pure function can be applied on the server read path of a design
  (room and products are available there) to cover all readers without writing; list it as a follow-up.
- `rooms.service.update` rewrites the room first, so a design opened in a second tab keeps its old in-memory room; the
  existing version conflict handling covers it, no new action.

**16. (L) Non-rect polygons and the origin shift.**
`buildDocument` re-bases the polygon so its min corner is the origin (`rooms.service.ts:152-158` shifts areas into the
new frame; `reanchorStructures` handles `ox/nx`). If a polygon edit moves the min corner, ALL items (floor items too)
shift relative to the walls, which is an existing bug for FLOOR items, not part of 12b. For rectangles edited by
width/depth the min corner stays at (0,0) so projection is exact. Add a precondition check or a test that proves the
frame is unchanged for the dimension tab; list the frame shift as a known gap if wall-length edits can move the min.

**17. (L) FLOOR items against a moved wall.** A sofa snapped to wall 1 stays mid-room after growth, while the wall
items follow. This is expected (spec scope) but the owner may report it next; mention in the owner questions.

**18. (L) Tests to add beyond the spec list:** opening-plus-curtain case (finding 10), wall-count change (11), drop
ceiling item order (8), wall item with a SURFACE guest in the undo stack (13), 12b e2e on mobile viewport as well.
New issue codes must be added to `IssueCode` (`validation.ts:104-121`) and tr/en keys; the web `issues.ts` mapping and
the API OpenAPI enum (if the code list is published) must be updated in the same PR.

### 12c. Chooser: scope and ordering

**19. (H) Split 12c; the host-pick fixes ship in PR #27, the chooser ships only if the owner needs it there.**
- 12c-1 (small, independent of data and of the chooser): whole-host hit-testing (`surfaceRayHit` against `rayPlanesOf`
  currently top-only), touch copy as default, banner position on 390 px, cancel always visible. This is exactly A10-c
  and the owner's retest target. It touches `SurfacePlacementUI.tsx` (banner at `top-20 inset-x-3`, copy via
  `isTouchFirst()`) and the 3D pick component.
- 12c-2 (large): chooser dialog, a NEW wall-pick state (target highlighting on walls, tap handling, keyboard), the
  no-target messages, entry-point rewiring. It is a new editor interaction plus engine helpers plus i18n plus e2e on
  two viewports. After 12a, the multi-mode products in stock are the TV and the kitchen/bath/shoe-unit products, so the
  user-visible benefit inside PR #27 is small and the risk of a late regression is high. Recommend: PR #27 gets 12a,
  12b, 12c-1 and the "no mid-air" guarantee (finding 21); 12c-2 follows as the first change of the next PR, unless the
  owner explicitly wants the chooser retested in PR #27.
- Do not reuse the store's `wallPick`/`hoveredWall`/`wallTarget` for item placement: they belong to the wall-finish
  sheet (`editor.store.ts:167`, `1217`) and are reset on sheet changes. Add a separate `placementPick` state.

**20. (H) Entry points: the spec only mentions the CatalogSheet.**
`addItem` is called from at least three paths: CatalogSheet, `usePlaceProduct` (`?place=<id>` from the catalogue page,
`usePlaceProduct.ts:46`), and the bundle path (`addBundle`, members placed together); `replaceItem` is separate and
keeps the anchor. The chooser must be a layer above `addItem` in the store (e.g. `requestPlacement(product)` returning
`{ok:true, pending:true}`), not a UI-only dialog, so the `?place` deep link and mobile WebView flows get it too. Keep
`placeDecision` (3D model and quota) before the chooser, and do not consume quota until the item is committed. The
callers that currently close the sheet on `{ok:true,value:id}` need the pending contract. Bundles: define whether the
chooser applies (recommend: members use their own default anchors, no chooser, as today).

**21. (M) "Never fall back to floor or mid-air" is not true today for WALL.**
`addItem` places a WALL product at wall 0's centre with a nudge and no clamp against the item's width
(`editor.store.ts:1346-1351`), so a wide item on a short wall 0 overhangs. Make that path use `nearestMountWall` /
the width filter and refuse with `editor.mount.noWall` when no wall fits; this is a one-function change that belongs
with 12a/12c-1.

**22. (L) Chooser content.** Single-mode products skip it (agreed, owner question 7). A product with FLOOR+WALL allowed
purely because of a wrong category rule (the 11 in 1.4) will still show a chooser until 12d: acceptable but mention
the interim to the owner so the first retest is not mistaken for a regression.

### 12d-12h (lighter review)

**23. (H, 12e) FACE as a new `AnchorType` value is a contract and rollout risk.**
`AnchorTypeSchema` (`scene-schema/src/index.ts:32`), the Prisma enum, `ANCHOR_ORDER` (`anchors.ts:9`), the label map in
`validation.ts` (~717, a `Record` over the enum) and the OpenAPI client all enumerate it. Product DTO `allowedAnchors`
would then contain `'FACE'` for the TV and units; any strictly typed older client build (the native mobile app uses the
generated client; WebView editors load the current web bundle) can fail to parse the catalogue responses or the scene.
Postgres `ALTER TYPE ... ADD VALUE` is also irreversible. Option B: keep `anchor: 'SURFACE'` and add an optional
`faceId` binding (plus the existing `parentItemId`), so enum, DTOs and old parsers are unaffected, and carry/cascade,
delete confirm and `carryGuests` are reused instead of duplicated. Trade-off: the SURFACE validation path
(`supportGuest`, top-down support) must branch on `faceId`, and an old validator would treat a face guest as a top
guest (BLOCK) until it updates. Pick one explicitly; if FACE stays, bump the scene schema version and gate the
`'FACE'` value in DTOs behind a client capability/version.

**24. (H, 12e) Deriving faces from the 16x16 top-down `heightMap` is too coarse for placement accuracy.**
A 1.8 m unit gives cells of about 11 cm; the face plane location has up to a cell of error, so the TV back would float
or sink 5-10 cm, and an "upright" cannot be told from a tall adjacent item. The seed has only four TV-unit products.
Declare faces explicitly for the curated seed hosts (manifest `faces` per record or `assets_3d.faces`, today's 12h) and
make derivation the later fallback, not the reverse. This also removes the engine heuristics (+-0.30 m, 0.5 m width)
from 12e.

**25. (M, 12d) Per-product `allowedAnchors` override.** Sound, with these requirements:
- `effective = override ?? (rule union anchorType)` must change all three twins together: `effectiveAnchors`
  (`anchors.ts:30`), `allowsAnchorSql` (`placement.ts:19`; `COALESCE(p.allowed_anchors, ...)`), and the web
  `allowedAnchorsOf`. Add a DB CHECK `anchor_type = ANY(allowed_anchors)` when the column is set.
- Write access: admin/importer only (not vendor-editable); otherwise a vendor can self-declare mountable. Include the
  column in the import provenance/rollback snapshot (`20261028090000_catalog_import_provenance`) and the kill switch.
- Saved designs: narrowing yields the C1 WARNING path; no migration of designs.
- Category split (owner question 5 alternative) is a legitimate alternative for `mutfak-dolabi` (base/tall/wall are
  different taxonomy for shoppers); the override is the more general tool. Recommend the override, with the importer
  filling it only when the source says so (as the spec states).

**26. (M, 12g) Wall-variant GLB.** Direction is right (honest geometry, works for vendors). Review notes:
- Model the variant by `mount` (FLOOR/WALL/SURFACE use cases) rather than a `DEFAULT|WALL` enum, because the role table
  already carries per-mount `originRules` (`category-roles.json`: wall = back-bottom, floor = bottom-centre) and FACE
  will reuse the WALL variant.
- A variant must carry its own bounds (a TV without a stand is shorter) and must be pinned to the same `assetVersion`
  as the placed item (`PlacedItem.assetVersion`), or a re-uploaded asset swaps geometry under saved designs. Validation
  and `geometricSize` must read the variant bounds for WALL/FACE items; the editor batch must return both assets.
- `category.requiresMountVariant` is yet another category flag; a product-level derived flag ("has WALL variant")
  plus a list of categories that need one is simpler. Moderation (variants of uploaded assets) is the cost driver for
  vendors; keep vendor variants out of scope (12h) as the spec says.
- Cheap stop-gap not in the options table: a per-product clip plane in the renderer (hide below `y`) for the one TV;
  zero assets, but the cut is not capped (open mesh), validation bounds must be adjusted manually, and it does not
  scale. Mention as an option, do not recommend over Blender.
- Blender work runs on the ai-server through the owner's SSH pane only; plan it as an owner-assisted step.

**27. (L, 12f) UX.** `MountSwitch` is a radiogroup with `FLOOR|WALL|SURFACE` hard-coded (`MountSwitch.tsx:11`);
adding FACE needs a fourth option, i18n, and a pick state for faces. Four options inside the item toolbar on 390 px is
tight; consider the same chooser dialog for "change mounting" rather than growing the radiogroup.

## Answers to the review questions

- 12a data fix: safe if guarded on current state with set comparison, generated from a frozen v2 file, and paired with
  moving the five beds to `yatak`; reversible only by an inverse forward migration (documented). Engine guard: define
  it for rule-granted WALL only (finding 4). Saved designs: warning only, but recovery UI is missing (finding 3).
- 12b: approach right; fix ordering (8), too-short centring (9), opening/curtain alignment (10), wall-count
  reattachment (11), epsilon-based idempotence (12). Undo stacks consistent (13). Self-heal acceptable with stated
  limits (15). Surface guests follow for translation, not rotation (14). Non-rect polygons: OK with frame precondition (16).
- 12c: split; ship host-pick fixes now; chooser as the next step unless the owner insists; entry points must include
  `?place` and bundles (20).
- 12d-h: override and variant are sound with the listed constraints; FACE as an enum value and heightMap-derived faces
  are the two decisions to revisit before 12e starts (23, 24).

## Required spec edits before implementation (checklist)

1. Rewrite 1.1/section 4 item 1: beds were already mountable before de7a812; add "move 5 beds to `yatak`" and the
   guarded v2 narrowing migration with set-comparison guards and inverse documented.
2. Add MountSwitch recovery for items whose anchor is no longer allowed (finding 3).
3. Redefine the wall guard (rule-granted WALL only, typed refusal reason, `geometricSize`, tall-unit check).
4. Resolve the 12a vs section 9 TV contradiction; tell the owner the interim behaviour.
5. 12b: order snap -> pin -> relevel -> carry in both `setRoom` and `load`; centre rule for too-short walls;
   curtains follow their window; out-of-range `wallIndex` re-attach via `nearestMountWall`; epsilon and tolerance
   definitions; extra tests (finding 18).
6. Split 12c into 12c-1 (host-pick, ship in PR #27) and 12c-2 (chooser); chooser as a store-level request covering
   `?place` and bundles; separate `placementPick` state.
