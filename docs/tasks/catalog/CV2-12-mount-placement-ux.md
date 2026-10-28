# CV2-12 — Mount and placement UX: ask where and how, never in the air (rev 2)

ClickUp: Katalog v2 (parent z8tj1hpghh), follow-up to CV2-07 (mountable), CV2-08 (surface). Source: owner
manual test PR #27 row A10 and follow-ups A10-a..d (`PR27-manual-test-results.md`) plus the owner finding "wall
items float after the room is resized". Rev 2 (2026-10-28) folds in the architect review
`CV2-12-architect-review.md` (APPROVE WITH CHANGES, 27 findings; resolution table in section 11). Status: spec,
nothing implemented. Facts below were verified on `feature/catalog-v2-next`, the local `keyif_catalog` DB (read
only) and the dev web (5273) with a throwaway demo room/design that was soft-deleted afterwards. Rev 2 re-checked
the cited code lines and DB values; where the review's DB-derived claims differ or add detail it says so.

## 0. Owner decisions (2026-10-28, binding)

1. Yes: narrow the `yatak-basligi` rule to FLOOR, move the 5 whole beds to `yatak`, add the "Zemine indir" recovery.
2. TV for now: **"Üstüne koy" only** (wall option hidden in the chooser and the switch for TV). The stand-less TV is a
   **variant of the same TV** (ayaklı / ayaksız), not an unrelated product: designed in 12g on the CV2-05v product families
   (section 5): the editor swaps to the wall member when the user mounts on a wall and back when placed on top.
3. Yes: the stand-less model is made with a Blender headless cut. No fal.
4. Face mount applies **only to TV units (`tv-unitesi`), not consoles** (consoles have no upward-extending mountable area).
   Plus an audit of all mountable products: part **12a-0** (table in 1.4, done from the investigation data).
5. Answered by the audit table (1.4).
6. Yes, with a change: wall items move **proportionally** along their wall when the room is resized (relative position
   along the wall in the wall's own frame, from its start, kept); items linked to an opening (curtains) follow their
   opening; too-short wall keeps the rule (keep, warn, never delete). Section 8.
7. Yes: a single placement mode places without asking; several modes ask.
8. (Q8, 2026-10-28) Yes: floor items standing against a wall that moves on resize ALSO move with that wall: translated
   perpendicular to the wall by its displacement (the back-face gap is kept) and slid along it proportionally, by the same
   `f = along_old / L_old` rule as wall items. "Against a wall" = back face within 0.05 m of the wall (`WALL_CONTACT_BAND`) with
   the front facing into the room (within about 10 degrees); free-standing floor items keep their world position. Same wall count
   only. Implemented in 12b-1 (`reprojectWallItems`).
9. (Q9) The chooser (12c-2) goes in the next PR, not PR #27.
10. (Q10) The stand-less TV is a family member (MOUNT axis, 12g): a separate product row in the family, price equal to the default.
11. (Q11) The four doubtful products (Argenton column, Idro, Inari, Indre) are FLOOR-only until a source says wall-hung (12d).
    The TV-back LED strip becomes a separate task (not part of CV2-12).
12. (Q12) Face mount applies only to TV units that really have an upright (declared faces); a unit without one offers no face mount.

## 1. Verified findings

### 1.1 A10-a — a "bed" under Montelenebilir, hung in the air
- `isMountable` (`packages/scene-engine/src/anchors.ts:41`) is pure anchor capability: effective set = category rule
  `allowedAnchors` UNION `product.anchorType` (`anchors.ts:35-39`) contains WALL and (FLOOR or SURFACE). No product or
  geometry check. API `mountableSql` (`apps/api/src/catalog/placement.ts`) is its twin.
- **The five beds were mountable before de7a812.** The original rule row was `yatak-basligi = {WALL}`, default WALL
  (`20261024100000_catalog_placement_rules/migration.sql:35`), and the five products are `anchor_type FLOOR`, so the
  union was already `{WALL, FLOOR}`. de7a812 (`20261027200000_catalog_mount_widening`) only rewrote the rule row to
  `{WALL, FLOOR}` and `category-roles.json` to `mounts ["wall","floor"]` (before: `["wall"]`). (Rev 1 wrongly said it
  made them mountable; reverting it would not fix anything.) Local DB now: rule `{WALL,FLOOR}` default WALL.
- The five `yatak-basligi` products are **whole-bed models in a headboard category**: 5 rows, all `depth > 1.5`
  (2.00–2.51 m deep), 1.26–1.92 m wide, 1.33–1.57 m high, GLBs with mattress and pillows (screenshot-verified). A
  floor-only `yatak` leaf (`mounts ["floor"]`, `category-roles.json:223`) already exists (11 beds). So the cure is
  classification, not only the rule.
- `tools/catalog-cv2/bulk-mount-defaults.json` (bulk importer, read only here) already maps `yatak-basligi` to FLOOR
  ("A's four reviewed headboards were floor items"). Narrowing agrees with the importer and reverses only the
  "wall default" half of the 2026-10-27 owner widening.
- Repro (demo user, 1280x800): Add > Montelenebilir > Wolcott. `addItem` (`editor.store.ts:1317`) puts it on the FLOOR at
  the room centre (it uses `product.anchorType`; the chip is only a list filter). The toolbar `MountSwitch`
  "Zemin | Duvar" appears because the rule allows WALL. "Duvar" runs `mountOnWall` (`editor.store.ts:480`); with no
  height-table entry the fallback bottom is 1.4 m: saved scene `anchor WALL, y 1.27`, a bed in the air; server
  validation `ok: true`.
- The owner's literal "spawns on the wall": `addItem` places any product whose own `anchorType` is WALL straight on
  wall 0 (`editor.store.ts:1342-1351`, no choice, no width check). Verified read-only on the local DB: **no ACTIVE product
  in a bed category (`yatak`, `yatak-basligi`, `ranza`) has `anchor_type WALL`** (all FLOOR: 11 / 5 / 2). So the owner
  most likely tapped "Duvar". Acceptance check kept in 12a so this stays true.

### 1.2 A10-c — TV unit placed, TV cannot be placed where wanted
- "Tv 40 Stand" (only `televizyon` product, `anchor_type SURFACE`, rule `{FLOOR,WALL,SURFACE}`) goes through host-pick
  (`pickSurface`). Verified for all four `tv-unitesi` products (rule `carries_items = true`): banner with arrows /
  Yerleştir / Vazgeç, TV previewed at the host centre, "Yerleştir" commits `SURFACE + parentItemId`.
- Failures: (1) only top planes are hit-tested (`previewSurface` -> `surfaceRayHit` over `rayPlanesOf`); clicking the
  unit's body gives "Vurgulanan bir yüzeye dokunun" and removes the preview (reproduced). (2) Keyboard-first copy;
  on 390 px the banner (`SurfacePlacementUI.tsx:80`, `top-20 inset-x-3`) collides with the right rail. (3) The flow never asks
  how (wall / face / top). (4) No concept of a host's vertical face: support is the top-down 16x16 `heightMap`. (5) The seed
  TV GLB is a single mesh `geometry_0` with materials `Material_0`/`Screen`: no named stand part (A10-d).

### 1.3 Room resize leaves wall items floating
- Repro: 5x4 m room, wall items on walls 1 (x=5) and 2 (z=4), Özelleştir > Odayı özelleştir > Ölçüler > 800x600. Room
  becomes 8x6; items stay at x=4.98 / z=3.95, hanging mid-room; validation empty, because the WALL check only reports
  penetration (`d < depth/2 - wallTolerance`, `validation.ts:430`), never a gap.
- Shrink to 4x3: `ROOM_BOUNDARY` + `WALL_PENETRATION` BLOCKs on all three; the design cannot be saved although the
  Ölçüler hint promises "uyarı".
- Root cause: `setRoom` (`editor.store.ts:2077`) re-levels Y only (`pinFixedItems`, FLOOR items, `carryAndRelevel`);
  nothing re-projects X/Z of WALL items from `wallIndex`. `rooms.service.update` rewrites the room document only (it
  re-anchors structures via `reanchorStructures`, `structures.ts:225`) and never touches designs. Mobile has no native
  resize (`rooms.api.ts` renames only); resizing runs in the WebView editor, so the web fix covers mobile.

### 1.4 12a-0 — audit of every currently mountable product (read-only, local DB 2026-10-28)

Mountable today = ACTIVE OBJECT, not a bundle, effective set (rule UNION own anchor) has WALL and FLOOR/SURFACE: **19 of 312
products**. Columns: allowed today (effective set) -> correct allowed set, with the reason. "Own" = the product's own
`anchor_type`. Bounds are measured GLB bounds (W x D x H, m). Descriptions are empty in the seed, so verdicts rest on
name, bounds and (beds, TV) rendered models; "doubtful" rows need a vendor/source statement before WALL is granted.

| # | Product (id prefix) | Category | Own | Allowed today | Correct | Reason |
|---|---|---|---|---|---|---|
| 1 | Bridgewater Curved Queen Headboard (8bef46dc) | yatak-basligi | FLOOR | FLOOR, WALL | **{FLOOR}**, move to `yatak` | GLB bounds 1.74x2.51x1.44: whole bed |
| 2 | Canton Twin Button-Tufted Headboard (ba16a3e2) | yatak-basligi | FLOOR | FLOOR, WALL | **{FLOOR}**, move to `yatak` | 1.26x2.00x1.57: whole bed (by bounds) |
| 3 | Glenwilde Queen Headboard (596bd265) | yatak-basligi | FLOOR | FLOOR, WALL | **{FLOOR}**, move to `yatak` | 1.92x2.28x1.33; mattress seen in editor |
| 4 | Katama Slipcover Queen Headboard (58be37f2) | yatak-basligi | FLOOR | FLOOR, WALL | **{FLOOR}**, move to `yatak` | 1.72x2.14x1.33: whole bed (by bounds) |
| 5 | Wolcott Adjustable Arched Headboard (cea79442) | yatak-basligi | FLOOR | FLOOR, WALL | **{FLOOR}**, move to `yatak` | 1.64x2.15x1.57; mattress and pillows seen |
| 6 | Tv 40 Stand (7800c1ca) | televizyon | SURFACE | FLOOR, SURFACE, WALL | **{SURFACE, WALL}**; editor shows SURFACE only until 12g | TV with stand: floor meaningless; wall needs the stand-less member (section 5) |
| 7 | Kitchen Base Oak 800 (bfaa9e3e) | mutfak-dolabi | FLOOR | FLOOR, WALL | **{FLOOR}** | base unit 0.80x0.60x0.82, floor-standing |
| 8 | Kitchen Base White 600 (e74ae82f) | mutfak-dolabi | FLOOR | FLOOR, WALL | **{FLOOR}** | same |
| 9 | Kitchen Tall Anthracite 600 (c8b86381) | mutfak-dolabi | FLOOR | FLOOR, WALL | **{FLOOR}** | tall unit 2.10 m, cannot hang with 0.6 m clearance |
| 10 | Kitchen Tall White 600 (e4cf6393) | mutfak-dolabi | FLOOR | FLOOR, WALL | **{FLOOR}** | same |
| 11 | Kitchen Wall Gloss 800 (e7bb99c4) | mutfak-dolabi | WALL | FLOOR, WALL | **{WALL}** | wall unit 0.80x0.37x0.72; FLOOR only from the category rule |
| 12 | Kitchen Wall White 600 (0e95694b) | mutfak-dolabi | WALL | FLOOR, WALL | **{WALL}** | same |
| 13 | Basin Pedestal (6daf1b4a) | lavabo-dolabi | FLOOR | FLOOR, WALL | **{FLOOR}** | pedestal basin 0.63x0.57x0.79 stands on the floor |
| 14 | Argenton bathroom column (fc40d4f7) | lavabo-dolabi | FLOOR | FLOOR, WALL | **{FLOOR}** (doubtful) | 0.30x0.27x1.40; floor until the source says wall-hung |
| 15 | Sobaski Wood Shoe Rack 48"W (9da56828) | ayakkabilik-portmanto | FLOOR | FLOOR, WALL | **{FLOOR}** | open floor rack 1.22x0.41x0.56 |
| 16 | Idro 4-Door Shoe Cabinet (c939309b) | ayakkabilik-portmanto | FLOOR | FLOOR, WALL | **{FLOOR}** (doubtful) | tall 1.63 m cabinet; wall only with a vendor wall-hung statement |
| 17 | Inari 3-door Shoe Cabinet (e6d1bb9c) | ayakkabilik-portmanto | FLOOR | FLOOR, WALL | **{FLOOR}** (doubtful) | 0.75x0.25x1.28 flip-drawer cabinet; slim units are sometimes wall-fixed, source needed |
| 18 | Indre 1-Door Shoe Cabinet with Mirror (2dd78fd7) | ayakkabilik-portmanto | FLOOR | FLOOR, WALL | **{FLOOR}** (doubtful) | tall 1.79 m slim cabinet; source needed |
| 19 | Alkove "Étagère suspendue" (954ca958) | ayakkabilik-portmanto | WALL | FLOOR, WALL | **{WALL}** | name says hanging shelf; FLOOR only from the category rule |

Summary: **0 of 19 are right today.** 15 have a definitely wrong set (rows 1-13, 15, 19), 4 are doubtful and default to
`{FLOOR}` until the source confirms (14, 16-18). After the fixes only the TV stays mountable (SURFACE + WALL via its family
member, section 5); the Montelenebilir list shrinks from 19 to 1 until vendors add real wall-hung products, which is the honest state.
Fix routing: rows 1-6 by 12a (move, rule narrowing, TV hiding); rows 7-19 by 12d (per-product override, since their categories
legitimately hold both kinds).

Not mountable today but worth a look (outside this list): "TV Arkası LED Şerit" (own WALL, rule `{CEILING}` only; effective
`{CEILING, WALL}` and rule default CEILING does not match a TV-back strip: set the rule or product to WALL in 12d); the
"Window-Mounted Air Conditioner" in `klima` (own WALL; a window unit is not wall-hung: vendor/category review).
Other multi-anchor rules (bitki, kirlent, kutu-sepet, davlumbaz, guvenlik-dedektor, ses-sistemi) have no WALL+FLOOR/SURFACE
combination in stock and are untouched.

Root: capability lives per category and one category holds floor-standing and wall-hung products (CV2-07 B3 deferred a
per-product override).

## 2. Target behaviour (owner intent)

Terms: **Wall mount** (anchor WALL), **Face mount** (on a vertical face of another product), **On top** (SURFACE).
"Mountable" = the product offers wall and/or face mount plus another mode; a top-only product (lamp) is not mountable.
1. A product with more than one mode first asks WHERE/HOW (chooser listing only supported modes); a single-mode product is
   placed without asking (owner decision 7), but step 2 still applies. For TV the wall mode is hidden until 12g (decision 2).
2. Then a target pick: valid targets (walls / host faces / host tops) highlighted, the user taps one. No target: say why,
   offer to add a host first; never fall back to the floor or mid-air (WALL and FACE extend CV2-08 S7).
3. A wall-mounted TV hides stand/legs (section 6). 4. The Montelenebilir chip is a filter only; card badges read the real
   mode set. 5. Room resize keeps wall items attached (section 8).

## 3. 12a — Data fix and engine guard (before PR #27)

12a-0 is the audit (1.4). The data steps below implement rows 1-6 of it; rows 7-19 wait for 12d.

All data steps are append-only forward migrations written the repo's way: a frozen
`apps/api/prisma/seed/category-mount-narrowing-v2.json` (second mount-rule revision after widening-v1), a generator
`prisma/scripts/genCategoryMountNarrowing.ts`, a sync test (pattern: `genCategoryMountWidening.ts`,
`category-mount-widening.test.ts`). The frozen widening v1 file and its migration are NOT edited (their header and sync
test forbid it). `category-roles.json` is edited (`yatak-basligi` mounts `["floor"]`, defaultMount `floor`, wall
originRule dropped; `televizyon` mounts `["wall","surface"]`, defaultMount `surface`) and the tests that pin the
widened values (`placement-seed.test.ts`, `category-mount-widening.test.ts`, catalog-manifest) are updated. The seed is
create-only (`catalog.ts` `skipDuplicates`), so the JSON edit only affects fresh DBs; the migration changes existing ones
(local and live).
1. **Move the 5 beds to `yatak`** (preferred fix): one UPDATE of `products.category_id` by product id guarded by
   `category = yatak-basligi AND depth > 1.5` (local DB: exactly the 5). `yatak-basligi` stays available for real wall
   panels. Check the import-provenance snapshot (`20261028090000_catalog_import_provenance`) so a rollback does not move
   them back (implementer verifies; owner-visible: category counts 11 -> 16 / 5 -> 0).
2. **Narrow the rules, state-guarded and set-compared**, so an admin edit survives and reordering still matches:
   `yatak-basligi`: `WHERE allowed_anchors @> ARRAY['WALL','FLOOR'] AND allowed_anchors <@ ARRAY['WALL','FLOOR'] AND
   default_anchor = 'WALL'` -> `{FLOOR}` default FLOOR (set both in one UPDATE; CHECK `default_anchor = ANY(allowed)`,
   `20261003180000.../migration.sql:95`). `televizyon`: guarded on `{FLOOR,WALL,SURFACE}` default FLOOR -> `{WALL,SURFACE}`
   default SURFACE (default has no runtime effect, `addItem` reads `product.anchorType`; kept for coherence only). A future
   real wall headboard (own `anchor_type WALL`) becomes `{FLOOR,WALL}` through the union: accepted.
3. **Reversibility.** Prisma is forward-only here; the inverse UPDATEs (2 rule rows, the 5 product ids) are in the migration
   header comment and the validation doc. No data lost. Timestamp after the latest migration on this branch
   (`20261028120000_product_families`), re-checked at merge.
4. **Saved designs and recovery.** No automatic migration of saved designs (user data; policy = WARNING, CV2-07 C1:
   `ANCHOR_NO_LONGER_ALLOWED`, `validation.ts:283-307`, same product + anchor in the baseline). But `offersMountSwitch`
   (`MountSwitch.tsx:15-24`) needs two allowed options, so a bed saved on the wall (the owner's test design) would lose the
   switch and could only be deleted. Fix: `offersMountSwitch` and the options list (`MountSwitch.tsx:60`) include the item's
   **current** anchor when not allowed, shown checked with the reason "artık önerilmiyor", and offer "Zemine indir"
   (`standOnFloor`, `editor.store.ts:508`). Test included.
5. **Wall guard** `wallMountRefusal(product, categorySlug, size, ceilingHeight)` in scene-engine, typed result
   `{ok:false, reason}` (today `mountOnWall` returns `null` and `setItemAnchor` `false` silently, `editor.store.ts:1679-1699`;
   add a `DisabledCause` in `MountSwitch.tsx:10` and tr/en keys). Applies **only to WALL admitted by the category rule**,
   never when `product.anchorType === 'WALL'` (mirrors, awnings, long shelves, kitchen wall units are unaffected). Uses
   `geometricSize` (measured GLB bounds), reasons: `tooDeep` (depth >= 0.6 m), `tooTall` (height >= min(local ceiling, 2.7 m) - 0.6 m, inclusive:
   it needs MORE than 0.6 m clearance, and the 2.7 m cap keeps the 2.10 m kitchen tall units refused in a 3.0 m room too; the local
   ceiling is read at the item's position, drop ceilings included), `needsVariant` (below), `noWall`. The
   chooser (12c-2) reuses it so it never offers a refused mode. It does not catch every wrong product in 1.4 (base units
   are 0.6 deep and 0.82 high); those wait for 12d. Server side the guard does not exist: the server relies on the data fix
   (a new WALL bed is then an `ANCHOR_SURFACE` BLOCK).
6. **TV interim (owner decision 2, binding).** Data stays `{WALL,SURFACE}` (server accepts WALL). The editor hides the WALL
   option for `televizyon`/`monitor` products whose family has no WALL (stand-less) member (`needsVariant`: a small scene-engine
   category list until 12g makes it family-derived), in `MountSwitch` now and in the chooser later. Interim result: "Üstüne
   koy" only; a TV is placed on a TV unit (host-pick) and needs a host; with no host the existing no-host notice appears.
   Wall mount returns with 12g (family swap, section 5).
7. **`addItem` WALL path** (`editor.store.ts:1342-1351`): use `nearestMountWall` / the width filter instead of wall 0
   unclamped; no wall wide enough -> `editor.mount.noWall` refusal (also guarantees "never mid-air" for WALL).
8. Acceptance/tests: SQL check "no ACTIVE bed-category product has WALL in its effective set"; role-table assertion that
   `yatak-basligi` has no `wall` mount; migration idempotency and guard tests (admin-edited rule untouched); guard tests
   (mirror, awning, kitchen wall unit unaffected; bed refused; tall unit refused); recovery test.

## 4. Data model for later parts (12d, 12e)

### 4.1 12d — per-product override
Nullable `Product.allowedAnchors`; `effective = override ?? (rule UNION anchorType)`. Change all three twins together:
`effectiveAnchors` (`anchors.ts:30`), `allowsAnchorSql` (`placement.ts:19`, `COALESCE`), web `allowedAnchorsOf`
(`editor.store.ts:541`). DB CHECK `anchor_type = ANY(allowed_anchors)` when set. Written only by admin/importer (never
vendor-editable, or a vendor could self-declare mountable); included in the import provenance snapshot and kill switch.
Narrowing yields the C1 WARNING path for saved designs. Importer fills it only when the source says wall-hung /
floor-standing. A one-off data migration sets rows 7-19 of the audit (1.4) by id. Alternative (a category split, owner Q5 answered by the audit): split
`mutfak-dolabi` into base/wall/tall leaves; the override is the more general tool and is recommended.

### 4.2 12e — face mount without a new enum value (TV units only)
Rev 1 added `FACE` to `AnchorType`. Rev 2 does not: the enum is enumerated by `AnchorTypeSchema`
(`scene-schema/src/index.ts:32`), Prisma, `ANCHOR_ORDER`, the `label` map (`validation.ts:716`) and the generated client, and
`ALTER TYPE ADD VALUE` is irreversible; an older strict client would fail to parse catalogue or scene. Chosen: **keep
`anchor: 'SURFACE'`, add an optional `faceId`** on the item next to `parentItemId`. Without `faceId` = on top (unchanged);
with `faceId` = bound to that vertical face of the host. DTOs, enum and old parsers are unaffected; carry/cascade, delete
confirm and `carryGuests` are reused. Cost: `supportGuest`/surface validation branches on `faceId`, and an old validator
would treat a face guest as a top guest (BLOCK) until updated; web, API and the mobile WebView ship from one repo and the
native app only reads the catalogue, so no gate is needed beyond additive DTO fields. `mountModes()` reports the face mode.
- **Scope (owner decision 4): hosts are `tv-unitesi` only; consoles (`konsol-dresuar`) and cabinets are not hosts.** Rule column
  `carries_face_items` (twin of `carries_items`), seeded true for `tv-unitesi` only; additive DTO `carriesFaceItems`;
  guests are TVs (and monitors later). `mountModes(product, rule, family)` in scene-engine returns the ordered modes the
  chooser shows (one helper for API, web, mobile).
- **Faces are declared, not derived (v1).** A 16x16 heightMap gives 5-10 cm error on a 1.8 m unit and cannot tell an upright
  from a tall neighbour. Each of the four seed TV units (Lijoki, Westly, Adour, Alan) gets explicit faces (manifest `faces` per
  record, stored as `assets_3d.faces`, JSON `{id, normalAxis, width, height, y0, origin}` in host-local metres), authored by
  looking at each GLB; a unit without a real upward extension declares none and then offers no face mount. Heightmap
  derivation is a later fallback.
- Validation (`ANCHOR_SURFACE` family, shared web/server): unknown `faceId`, host without `carriesFaceItems`, or guest
  rectangle outside the face (<= 0.02 m overhang) BLOCK; stale after a host/asset change WARNING (no silent move); host FLOOR
  or WALL only; no nesting; self/cycle BLOCK. Guest back face on the face plane, centre height from `DEFAULT_WALL_MOUNT`
  (TV 1.10 m) clamped into the face. The guest uses the wall (stand-less) family member (4.3).

### 4.3 12g — stand-less TV as a family member (owner decision 2)
Built on CV2-05v families (`product_families` / `product_family_members`, DDL committed in `8c4eb8e`, migration
`20261028120000_product_families`; not yet applied to the local DB, 0 tables). Today a family member is an ordinary product
with its own asset, bounds, price, moderation and slug, grouped by a membership row `{label, axis, colour_hex, is_default}`;
a placed item references the sibling by its own `productId`, and swapping in the editor is the existing `replaceItem` path
(pose kept, dims re-validated, one undo step). 12g adds **one axis value** and **one swap rule**:
- `FamilyAxis` gains `MOUNT` (forward migration `ALTER TYPE "FamilyAxis" ADD VALUE 'MOUNT'`; the 05v-1 migration is not edited).
  A MOUNT member is the same product shown for a different placement: label "Duvara monte (ayaksız)". Family invariants
  to add: at most one MOUNT member per default member; the MOUNT member is never `is_default`; its own `anchor_type` is WALL and
  the default member's is SURFACE/FLOOR; same vendor (already enforced).
- **Swap rule (store, one undo step):** `setItemAnchor` to WALL on a TV whose family has a MOUNT member whose allowed set contains
  WALL replaces `productId` with that member (pose rules of `replaceItem`: wall back-face flush, height from the category table,
  `assetVersion` of the member, variant bounds from the member's own asset); back to SURFACE/FLOOR/top swaps to the default
  member. The face mount (4.2) is a wall-style mount and uses the MOUNT member too. If a family has no such member the mode is
  hidden (`needsVariant`). A saved design stores the member's own `productId`; opening it needs no logic (it is a normal product).
- MOUNT members are excluded from the product-page/editor option picker and from catalogue cards (the family collapse shows the
  default member); they are listed only as an informational line. Price: the importer/attach step sets the MOUNT member's price
  equal to the default member's (checked at attach; an admin may override); cost, favourites, reviews and inquiries stay on the
  default member (a placed wall member resolves to its family for those views).
- Production: the Blender headless worker cuts the stand off the seed TV (one product) on the ai-server through the owner's SSH
  pane (owner-assisted); the exported GLB becomes a new product row (id uuid5 of `modelKey + ':product'`, same vendor, same
  category, `anchor_type WALL`, VALIDATED asset with its own bounds) attached as a MOUNT member by a family-attach step that
  rewrites nothing existing (05v `FAMILY_ATTACH` rules).
- Dependency: needs the 05v read/API/editor-picker parts (05v-2 onward) so `replaceItem`-style swaps and family reads exist;
  12g is therefore scheduled after them. No fal. Vendor-uploaded pairs (ayaklı/ayaksız) use the same mechanism later (12h).

## 5. Wall-mounted TV hides its stand (A10-d): options

| Option | Cost / risk | Fit |
|---|---|---|
| (1) mount-keyed asset variant on the same product (`assets_3d.mount`) | Reopens the asset version/`isCurrent` domain, `setCurrent` (clears all other assets of a product), six asset writers, moderation per variant, variant-aware bounds in engine and scene (the 05v option A, rejected there for the same reasons) | Honest geometry but invasive |
| (2) named parts hidden in WALL mode | Needs named nodes; seed GLBs have one `geometry_0` mesh, split only by material | Not viable |
| (3) fal SAM wall variant | Paid, owner approval; owner decision 3: **no fal** | Rejected |
| (4) **family with a mount axis**: the stand-less TV is a MOUNT member of the TV's family | One extra product row per mounted product; swap rule + enum value + price parity check; MOUNT members hidden from pickers/cards | Reuses reviewed machinery |

**Recommendation: (4), family with MOUNT axis (section 4.3), not (1).** Reasons: (a) the scene already references products by
`productId`, so engine, validation, cost, lighting, recess and the version domain need no change (05v measured ~25 engine call
sites and ~15 web consumers for the tuple-keyed alternative); (b) per-member moderation, availability and takedown come free;
(c) it is the owner's own framing (ayaklı / ayaksız of the same TV) and the same swap the editor already does for colour/size
families; (d) vendor-uploaded stand-less models fit with no new asset logic. Its costs are the duplicate product row,
the price-parity rule and keeping MOUNT members out of pickers/cards, all small and local. The mount-keyed variant (1) is only
better if one URL/one review pool per product is non-negotiable, which owner decision 2 does not require.
Blender runs on the ai-server through the owner's SSH pane only (owner-assisted). Not recommended stop-gap: a per-product
renderer clip plane for the one TV (no assets, but the cut is open and bounds are hand-adjusted).

## 6. UX (12c-2, 12f)

- Entry: the chooser is a **store-level layer above `addItem`**, not a UI dialog: `requestPlacement(product)` returns
  `{ok:true, pending:true}` when a choice is needed, so `CatalogSheet`, `usePlaceProduct` (`?place=<id>`, `usePlaceProduct.ts:44`)
  and mobile WebView flows all get it. `placeDecision` (3D model, quota) runs before the chooser; quota is consumed
  only when the item is committed. Callers that close on `{ok:true,value:id}` handle the pending contract. Bundles:
  members keep their default anchors, no chooser (as today). `replaceItem` keeps the anchor.
- Chooser: "Nereye ve nasıl yerleştirmek istersiniz?" (sheet on phone, popover on desktop), only supported modes, from
  `mountModes`. Then a new **`placementPick` state** (not `wallPick`/`hoveredWall`/`wallTarget`, which belong to the
  wall-finish sheet and reset on sheet changes): WALL = highlight eligible walls (long enough, width fits), tap -> `mountOnWall`
  at the point; face = highlight faces; top = host-pick. One "valid target" colour, invalid hover shows the reason chip.
- TV: `mountModes` omits WALL (and the face mode) while the TV's family has no MOUNT member, so the chooser shows only "Üstüne koy",
  which is a single mode: the TV goes straight to host-pick, no question.
- Interim until 12d: a product allowed FLOOR+WALL only because of a wrong category rule (rows 7-19 of the audit) still shows a chooser;
  tell the owner so the retest is not read as a regression.
- `MountSwitch` stays for already placed items; four options on 390 px are tight, so 12f uses the same chooser for
  "change mounting" instead of growing the radiogroup. Card badges from `mountModes`.
- i18n/a11y: tr/en `editor.place.*`; dialog with focus trap and radiogroup; target pick `role="status"`; arrows cycle
  targets, Enter places, Escape cancels; names/modes as text, not colour only; 44 px targets.

## 7. 12c-1 — host-pick fixes (before PR #27; independent of data and chooser)
Whole-host hit-test (tap on the body or front selects that host, previews at its top), touch copy as the default on touch
devices, banner position/z-order clear of the tool rail at 390 px, Vazgeç always visible. Files: `SurfacePlacementUI.tsx`,
the 3D pick component, `previewSurface`/`surfaceRayHit`. Tests: unit (body tap selects host, copy per input mode), e2e
desktop and mobile viewports. This is the owner's A10-c retest target.

## 8. 12b — Room resize keeps wall items attached, proportionally (before PR #27)

Owner decision 6: a wall item keeps its **relative position along its wall**. New pure
`reprojectWallItems(oldRoom, newRoom, scene, products)` in scene-engine (beside `wallMount.ts`), using the same dims as
validation (`productDimsOf`/`geometricSize`).
- **Rule.** For an item on wall `i` (same vertex count): `f = alongWall(oldWall_i, centre) / oldLength_i` (from the wall's
  start, in the wall's own frame), `along_new = f * newLength_i`, then clamp with `wallMountPoint` to
  `[width/2, length - width/2]` and flush the back face (`depth/2` in front of the new wall). Y is kept. `f` is clamped to
  [0,1] first. Same wall index, old and new polygons both CCW-normalised. This replaces the world-frame
  projection of the architect-review draft: the owner prefers the item to stay at the same relative spot (a mirror at the middle of the wall stays at the
  middle); `reanchorStructures` (world-frame) keeps its own rule for interior walls.
- **Opening-linked items follow their opening.** Curtains (`CURTAIN_CATEGORIES`, `perde`) overlapping a WINDOW on the same wall
  in the **old** room are linked to the best-overlapping window; in the new room the curtain keeps its offset relative to that
  window, `along_new = window.offset_new + (along_old - window.offset_old)` (openings keep absolute offsets from `wall.start`,
  `rooms.service.ts` `buildOpenings`; if the window was resized by the same edit its centre ratio is kept). An unlinked
  curtain is proportional like any wall item. Windows themselves are unchanged by this part.
- **Order, in both `setRoom` and `load`:** reproject -> `pinFixedItems` -> FLOOR relevel -> `carryAndRelevel`
  (`editor.store.ts:2077-2099`); in `load` (`:1129-1141`) reproject first, then pin, then the SURFACE re-support loop
  (`pinnedHeight` reads `ceilingElevationAt(x, z)`, `mountRules.ts:44-48`). Ceiling-height shrink: also clamp Y to
  `localCeiling - height` in the same pass (else `VERTICAL_BOUNDARY` BLOCK).
- **Wall too short (`width > length`):** keep the item, never delete. `wallMountPoint` would pin it to the wall start (the
  `max` wins), so use a separate centring helper (`t = length/2`; `wallMountPoint` unchanged, its other callers never hit this)
  and emit `WALL_TOO_SHORT` WARNING. Soften `ROOM_BOUNDARY` to WARNING only for an item where `WALL_TOO_SHORT` holds; other
  boundary failures and floor items still BLOCK (tests both ways).
- **Wall count change / invalid `wallIndex`:** an index with no wall is a `WALL_PENETRATION` BLOCK "Choose a wall" today
  (`validation.ts:417-427`). When the vertex count differs there is no index mapping: re-attach every wall item with
  `nearestMountWall` (old position, then flush), proportion is lost (no index mapping).
- **Where the old room is known, and where not.** Proportionality needs the old polygon. (a) The open editor: `setRoom` has
  `s.room` (old) and the server room (new) -> exact. It applies to `scene`, `past` and `future` (room edits are not in the
  history; each entry is consistent with the old room), with `carryAndRelevel` per entry using that entry's own `original`.
  (b) **Other saved designs of the same room** (the server never rewrites them today): `rooms.service.update` knows the old and
  new polygon, so **12b-2** applies the same function to every other non-deleted design of that room in the same transaction
  (version bump per design, the existing optimistic-conflict path handles an open second tab); the PATCH carries the
  `currentDesignId` of the editor so that design is skipped (the editor reprojects and saves it itself, avoiding a conflict
  with its own save). (c) **Load-time fallback** (no old room, e.g. a design left stale before 12b-2 or a resize by another
  client): only items that are detached (`d > depth/2 + 0.05`) or have an invalid index are repaired, by **flush-only**
  projection + clamp (keeps the world along-wall position, proportionality is unrecoverable); not dirty (like `pinFixedItems`),
  baseline from the saved scene, not undoable; first user change makes it dirty and the first save carries it.
- **Idempotence:** move an item only when the correction exceeds 1e-4 m; otherwise return the same item and the same scene
  object (calls from openings/structures edits, `StyleSheets.tsx:430`, `StructuresTab.tsx:129`, `editor.store.ts:2195`, with
  old = new polygon, are identity; `setRoom`'s unconditional `dirty: true` is existing behaviour, untouched).
  `WALL_ITEM_DETACHED` WARNING uses the existing `wallTolerance` 0.05 as its band (`d > depth/2 + 0.05`), so a normalised or
  dragged scene never warns. New codes are added to `IssueCode` (`validation.ts:102-121`), `issues.ts`, tr/en keys, OpenAPI
  enum if published.
- **Known limits:** `carryGuests` takes both rotations with the NEW polygon (`surfacePlacement.ts`), so for a WALL host the
  delta is 0 when a polygon edit rotates a wall: the guest guarantee is translation for rectangles (rotation needs the old room,
  follow-up). If a polygon edit moves the min corner (`buildDocument` re-bases), FLOOR items shift too: existing gap outside 12b;
  the dimension tab keeps the min corner at (0,0) (precondition test). FLOOR items against a moved wall follow it (owner decision 8); free-standing ones stay put. A wall
  item may now land on a window that kept its absolute offset: the existing overlap checks report it.
- **Tests:** proportional grow and shrink (item at 40% stays at 40%, on walls 1-3 whose start corner moves), clamp at the ends,
  too-short keeps and warns, corner wall, guest on a wall shelf follows (translation), curtain + window on wall 2 growing
  5x4 -> 8x6, wall-count change, drop-ceiling order, grow then undo twice (no detached item, proportions per entry),
  fallback flush-only load (`dirty === false`, first save carries it), idempotence `reproject(x, x) === x` by reference for
  rect, L-shaped and rotated-wall polygons, server fan-out (other design updated, current design skipped, deleted design
  untouched, WARNING not BLOCK on save), e2e desktop and mobile viewport, mobile WebView smoke.

## 9. Tests (rest)
scene-engine: `mountModes`, `wallMountRefusal`, face validation, `snapWallItems`. API: migration guards, DTO fields, `?mountable`
SQL twin truth table incl. override, design save with face items. Web unit: chooser per mode set, single mode skips, no-target
reasons, keyboard flow, i18n parity, recovery switch. E2E (isolated stack, mobile + desktop): bed never offers Duvar and an old
wall bed can be lowered; TV unit then TV via host-pick incl. body tap; chooser (12c-2); resize 5x4 -> 8x6 and 4x3.

## 10. Delivery split

Before PR #27 merges (bug fixes):
- **12a-0** audit (this document, 1.4: done) feeding 12a/12d.
- **12a** data fix (beds to `yatak`, guarded narrowing, TV rule + editor hiding), wall guard, recovery switch, `addItem` WALL path.
- **12b-1** room-resize reprojection in the editor (`setRoom`, load fallback, new warnings). **12b-2** server fan-out to the other
  designs of the room with `currentDesignId` skip: in PR #27 if the architect finds it small, else the next change; until then the
  load-time flush-only fallback covers other designs.
- **12c-1** host-pick fixes.
Next change (first of the next PR, unless the owner wants the chooser retested in PR #27, Q9):
- **12c-2** chooser (`requestPlacement`, `placementPick`, wall pick, no-target messages, entry points).
Follow-ups: **12d** per-product override + importer field + migration for rows 7-19 of the audit (+ LED strip and window AC
review); **12g** family MOUNT axis + swap rule + Blender-cut stand-less TV (after the CV2-05v read/editor parts); **12e** face
mount (`faceId`, declared faces, `carries_face_items` for `tv-unitesi` only); **12f** face UX (face highlight pick,
change-mounting via chooser, badges, e2e); **12h** vendor/admin variants and faces (fal only with explicit owner approval, currently
excluded by decision 3). Order: 12a, 12b-1, 12c-1 | 12b-2, 12c-2, 12d, 12g, 12e, 12f.

## 11. Architect findings resolution

| # | Sev | Finding | Resolution (rev 2) |
|---|---|---|---|
| 1 | B | Beds already mountable before de7a812 | Fixed 1.1; 12a moves 5 beds to `yatak` + narrowing (3.1-3.2) |
| 2 | H | Migration safety, reversibility | State-guarded set-compared UPDATE, frozen v2 JSON + generator + sync test, inverse documented, timestamp rule (3) |
| 3 | H | No way back for hung items | Recovery switch + "Zemine indir" + test (3.4) |
| 4 | H | Guard design | Rule-granted WALL only, typed reasons, `geometricSize`, tall-unit check, gaps and server reliance stated (3.5) |
| 5 | M | 12a vs TV contradiction | Data `{WALL,SURFACE}`, editor shows "Üstüne koy" only until a stand-less family member exists (owner decision 2); default has no runtime effect (3.2, 3.6) |
| 6 | M | Owner's "spawns on wall" unexplained | DB check done (no WALL bed product), acceptance check kept (1.1, 3.8) |
| 7 | L | Gate outside PR | Only the role-table assertion added (3.8) |
| 8 | B | Snap before pin | Order reproject -> pin -> relevel -> carry in setRoom and load; ceiling-shrink Y clamp (8) |
| 9 | H | Too-short not centred | Separate centring helper, narrow ROOM_BOUNDARY softening (8) |
| 10 | H | Curtains vs openings | Opening-linked curtains keep their offset to their window; others proportional (8; owner decision 6) |
| 11 | H | Wall count / bad index | `nearestMountWall` re-attach; load only invalid indices (8) |
| 12 | M | Idempotence | 1e-4 epsilon, same-object return, same dims, 0.05 band, identity when old = new polygon (8) |
| 13 | M | Undo/redo | Normalise past/future per entry; limits stated (8) |
| 14 | M | Guest rotation | Translation-only guarantee, limit recorded (8) |
| 15 | M | Load self-heal | Load is only a flush-only fallback (old room unknown); exact proportional reprojection in `setRoom` and server fan-out 12b-2; not dirty, baseline from saved (8) |
| 16 | L | Non-rect origin shift | Precondition test, gap recorded (8) |
| 17 | L | FLOOR items vs moved wall | Owner Q8 |
| 18 | L | Extra tests, issue codes | Added (8, 9) |
| 19 | H | Split 12c | 12c-1 in PR #27, 12c-2 next, separate `placementPick` (6, 7, 10) |
| 20 | H | Entry points | Store-level `requestPlacement`, `?place`, bundles, quota timing (6) |
| 21 | M | Wall 0 spawn | `addItem` uses `nearestMountWall`/width, `noWall` refusal (3.7) |
| 22 | L | Interim chooser for audit rows 7-19 | Stated for the owner (6) |
| 23 | H | FACE enum risk | `SURFACE` + `faceId`, no enum change; host scope `tv-unitesi` only (4.2) |
| 24 | H | heightMap faces too coarse | Declared faces for the 4 TV units, derivation later (4.2) |
| 25 | M | Override requirements | Three twins, CHECK, admin-only, provenance, saved-design path (4.1) |
| 26 | M | Variant | Re-decided with owner decision 2: family MOUNT member instead of a mount-keyed asset variant; reasons in 5, details 4.3; clip plane noted; owner SSH for Blender |
| 27 | L | Four-option switch | Chooser reused for change-mounting (6) |

Owner decisions (section 0) mapped: D1 -> 3.1-3.4; D2 -> 3.6, 4.3, 5; D3 -> 4.3, 5; D4 -> 1.4, 4.2; D6 -> 8; D7 -> 2, 6.

## 12. Soru / Owner questions (Türkçe)

Yanıtlananlar (2026-10-28, bölüm 0): 1 evet; 2 TV'de şimdilik yalnızca "Üstüne koy", ayaksız TV aynı TV'nin varyantı; 3 Blender
ile kesim, fal yok; 4 dikey yüze montaj yalnızca TV üniteleri (konsol değil) + tüm montelenebilir ürünlerin denetimi; 5 denetim
tablosunda; 6 evet, orantılı hareket; 7 evet.

Açık sorular (8–11 sonradan yanıtlandı, bkz. bölüm 0 madde 8–12):
9. "Nereye/nasıl" seçim ekranını PR #27'ye alalım mı (12c-2), yoksa önce yalnızca yüzey seçimi düzeltmeleri (12c-1) ile test
   edip seçim ekranını sonraki PR'a mı bırakalım? Önerim: sonraki PR. (Yalnızca TV çok seçenekli kaldığı için ekran şu an
   neredeyse görünmez olur: yatak/dolap düzeltmeleri sonrası "montelenebilir" listesi 19'dan 1'e iner.)
10. Ayaksız TV, ailede ayrı bir ürün satırı olur (fiyat varsayılan TV ile aynı, sayfada/kartta görünmez, yalnızca duvara
    monte edince editörde devreye girer). Bu şekilde olması uygun mu?
11. Denetimdeki şüpheli 4 ürün (Argenton kolon, Idro, Inari, Indre) şimdilik "yalnızca zemin" olacak; satıcı/kaynak "duvara
    monte" derse 12d ile geri açılır. Uygun mu? Ayrıca LED şerit ve pencere tipi klima için ayrı bir inceleme yapılsın mı?
12. Dikey yüz montajı için 4 TV ünitesini (Lijoki, Westly, Adour, Alan) tek tek modelde inceleyip yalnızca gerçekten yukarı
    uzanan dikey yüzü olan üniteye yüz tanımlayacağım; hiç olmayan ünitede özellik görünmez. Doğru mu?
