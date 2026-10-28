# CV2-12 — Mount and placement UX: ask where and how, never in the air

ClickUp: Katalog v2 (parent z8tj1hpghh), follow-up to CV2-07 (mountable), CV2-08 (surface). Source: owner
manual test PR #27 row A10 and follow-ups A10-a..d (`PR27-manual-test-results.md`), plus the owner
finding "wall items float after the room is resized". Status: spec for architect review; nothing implemented.
Verified 2026-10-28 on branch `feature/catalog-v2-next` against the local `keyif_catalog` DB and the dev
web (5273) with a throwaway demo room/design (soft-deleted afterwards).

## 1. Verified findings (evidence)

### 1.1 A10-a — a "bed" under Montelenebilir, hung in the air
- `isMountable` (`packages/scene-engine/src/anchors.ts:41`) is pure anchor capability: effective set
  (category rule `allowedAnchors` ∪ `product.anchorType`) contains WALL and (FLOOR or SURFACE). No product
  or geometry check. API `mountableSql` (`apps/api/src/catalog/placement.ts`) is its twin.
- The 05a7d owner widening (de7a812, migration `20261027200000_catalog_mount_widening`) made
  `yatak-basligi` = `{WALL, FLOOR}` (default WALL) and `ayakkabilik-portmanto` = `{FLOOR, WALL}`.
- The five `yatak-basligi` products are **whole-bed models**, not headboards: sizes 1.26–1.92 m wide,
  2.00–2.51 m deep, 1.33–1.57 m high; the Wolcott/Glenwilde GLBs contain mattress, pillows and frame
  (screenshot-verified). So the widening made five beds "mountable".
- Repro (demo user, 1280x800): Add > Montelenebilir > Wolcott. `addItem` (`editor.store.ts:1317`) places
  it on the FLOOR at the room centre (it uses `product.anchorType`, which is FLOOR for all five; the chip is
  only a list filter and is not passed to `addItem`). The toolbar then shows the `MountSwitch` "Zemin | Duvar"
  because the rule allows WALL. Tapping "Duvar" runs `mountOnWall` (`editor.store.ts:480`): the bed snaps
  to wall 0 and `defaultWallMountHeight` has no table entry for the category, so it uses
  `FALLBACK_WALL_MOUNT_BOTTOM` 1.4 m clamped to the ceiling: saved scene `anchor WALL, y 1.27`, a bed hung in
  the air; server validation returns `ok: true` (no engine rule objects).
- Not reproduced: a bed spawning on the wall straight from the catalogue. `addItem` does spawn a WALL product
  directly on wall 0 centre (`editor.store.ts:1342-1351`, "wall 0, nudged along"), so any product whose own
  `anchorType` is WALL (kitchen wall units, mirrors, the Alkove shelf) skips any choice. The owner's wording
  matches that path; his bed was most likely one of the five headboards with WALL as the rule default, or
  he tapped "Duvar". Either way the cause is the same: classification plus no ask-first step.

### 1.2 A10-c — TV unit placed, TV cannot be placed where wanted
- The TV ("Tv 40 Stand", the only `televizyon` product; `anchor_type SURFACE`, rule `{FLOOR, WALL, SURFACE}`)
  goes through host-pick (`pickSurface`). I verified host-pick starts for all four `tv-unitesi` products
  (Lijoki, Westly, Adour, Alan; rule `carries_items = true`): banner "Bir yüzey seçin. Ok tuşlarıyla gezin,
  Enter ile yerleştirin" with arrows, Yerleştir, Vazgeç, and the TV previewed at the host centre.
  "Yerleştir" commits `anchor SURFACE, parentItemId`.
- What fails for the user: (1) only the top plane is hit-tested (`surfaceRayHit` against `rayPlanesOf`).
  Tapping/clicking the unit's body or front, the natural gesture, gives "Vurgulanan bir yüzeye dokunun" and
  removes the preview (reproduced on desktop). (2) The banner copy is keyboard-first ("Ok tuşlarıyla"); on
  390 px it overlaps the right tool rail. (3) The flow never asks how: no wall mount, no vertical-face mount, no
  explanation why the card shows both "Yüzey üstü" and "Duvara monte". (4) There is no concept of a host's
  vertical face: support geometry is the top-down 16x16 `heightMap` max (`surfaceSupport.ts`), which describes
  only top surfaces. (5) The seed TV GLB is one mesh `geometry_0` with materials `Material_0`/`Screen`: no
  named stand part exists to hide (A10-d).

### 1.3 Room resize leaves wall items floating (new owner finding)
- Repro: room 5x4 m with wall items on walls 1 (x=5) and 2 (z=4) (saved via API), then Özelleştir > Odayı
  özelleştir > Ölçüler > 800x600 > save. Room polygon becomes 8x6; the items stay at x=4.98 and z=3.95,
  hanging mid-room. The editor re-saves them as is and validation is empty (`ok`), because the engine's WALL
  check only reports penetration (`d < depth/2`, `validation.ts:~413`), never a gap.
- Shrink to 4x3: all three items become `ROOM_BOUNDARY` + `WALL_PENETRATION` BLOCKs, so the design cannot be
  saved until the user moves each item by hand, while the Ölçüler hint promises "dışarıda kalan eşyalar uyarı alır".
- Root cause: `setRoom` (`editor.store.ts:2077`) only re-levels Y (`pinFixedItems`, FLOOR items,
  `carryAndRelevel`). Nothing re-projects X/Z of `anchor WALL` items from their `wallIndex`. The API
  `rooms.service.update` rewrites the room document only (it does re-anchor structures via `reanchorStructures`
  and keeps openings by absolute offset) and never touches designs, so other saved designs of the same room
  stay stale too. Mobile has no native room-resize (rooms.api.ts only renames); resizing runs in the WebView
  editor, so the web fix covers mobile.

### 1.4 Seed products that are mountable today (19 of 312) and which are wrong
Mountable = in the local DB, ACTIVE OBJECT, effective set has WALL and FLOOR/SURFACE:

| Category (rule) | Product | Verdict |
|---|---|---|
| yatak-basligi {WALL,FLOOR} x5 | Bridgewater, Canton, Glenwilde, Katama, Wolcott "Headboard" | **Wrong**: whole beds (see 1.1) |
| televizyon {FLOOR,WALL,SURFACE} | Tv 40 Stand | Right idea; **FLOOR is wrong** (a TV never stands on the floor) |
| mutfak-dolabi {FLOOR,WALL} | Kitchen Base Oak 800, Base White 600 | **Wrong**: floor-standing base units |
| | Kitchen Tall Anthracite 600, Tall White 600 (2.10 m) | **Wrong**: tall units |
| | Kitchen Wall Gloss 800, Wall White 600 (own anchor WALL) | WALL right; **FLOOR option wrong** |
| lavabo-dolabi {FLOOR,WALL} | Basin Pedestal | **Wrong**: pedestal basin |
| | Argenton bathroom column 30x27x140 | Ambiguous; needs vendor data |
| ayakkabilik-portmanto {FLOOR,WALL} | Sobaski shoe rack 1.22x0.41x0.56 | **Wrong**: floor rack |
| | Idro 163 cm, Inari 128 cm, Indre 179 cm (own anchor FLOOR) | Doubtful: tall cabinets; wall only if vendor says wall-hung |
| | Alkove "Étagère suspendue" (own anchor WALL) | WALL right; FLOOR option wrong |

Root of the table: the capability lives per category, so one kitchen/bath/hall category carries both
floor-standing and wall-hung products (CV2-07 B3 chose "no per-product override for now").
At least 11 of 19 are wrong, 4 doubtful. Rules with other multi-anchor sets (bitki, kirlent, kutu-sepet,
davlumbaz, guvenlik-dedektor) are not "mountable" (no WALL+FLOOR/SURFACE combination in stock) and are untouched.

## 2. Target behaviour (owner intent)

Terms: **Wall mount** (anchor WALL), **Face mount** (new: on a vertical face of another product),
**On top** (existing SURFACE). "Mountable" = the product offers wall mount and/or face mount. A product that is
only "on top" (lamp, microwave) is not mountable.

1. Adding a product that offers more than one placement mode first asks WHERE/HOW: a chooser with only the
   modes the product supports ("Duvara monte et", "Ürünün dikey yüzüne monte et", "Üstüne koy", plus "Zemine
   koy" where allowed). A product with exactly one mode skips the question but still follows step 2.
2. After the mode, the editor enters a target pick: valid targets (walls / host faces / host tops) are
   highlighted, the user taps one, it is placed on it. If no target exists, say why and offer to add a host first;
   never fall back to floor or mid-air (extends CV2-08 S7 to WALL and FACE).
3. Wall-mounted TV hides stand/legs (section 5). On top shows the stand; face mount shows the wall variant.
4. "Montelenebilir" chip = a filter only; it never decides placement. Its card badges become "Duvara monte",
   "Ürüne monte", "Yüzey üstü" from the real mode set.
5. Room resize keeps wall items attached (section 7).

## 3. Data model

### 3.1 Anchor kind for a host's vertical face
- scene-schema: add anchor `'FACE'` (`AnchorTypeSchema`, Prisma enum `AnchorType` + migration + OpenAPI), with
  `parentItemId` (the host, like SURFACE) and `faceId` (string, one of the host's declared faces). Items store
  world position/rotation like today; `faceId` is only the binding. Old scenes unaffected.
- Category rule: new column `carries_face_items boolean default false` (twin of `carries_items`), seeded true for
  the TV-unit/console leaves that really have an upright or back panel (`tv-unitesi`, `konsol-dresuar`,
  `dolap`, `vitrin` optional: owner question). `allowedAnchors` of `televizyon` becomes `{WALL, FACE, SURFACE}`
  (FLOOR removed). Product DTO/editor batch expose `carriesFaceItems` next to `carriesItems`.
- `effectiveAnchors`/`isMountable` (scene-engine) and `mountableSql` stay twins: mountable = WALL or FACE allowed
  and at least one other mode (FLOOR, SURFACE, FACE or WALL). Add `mountModes(product, rule)` returning the ordered
  mode list the chooser shows; one pure helper for API, web and mobile.

### 3.2 Support geometry of a vertical face
- v1 derivation, no new asset work: from the asset's existing top-down `heightMap` (16x16 min/max per cell,
  worker `glb.ts`) find an **upright**: a connected block of cells whose `max` exceeds the surrounding top by
  ≥ 0.30 m and whose width ≥ 0.5 m (back panel / tower). Each exposed edge of that block gives a face rectangle
  in host-local space: `{ id: 'front' | 'back' | 'left' | 'right', origin, normalAxis, width, height, y0 }`.
  Computed in scene-engine (`faceSupport.ts`, twin of `surfaceSupport.ts`), cached per asset version, never
  stored. Hosts without an upright simply expose no faces (the mode is not offered), so a plain sideboard
  never invites a TV on its side.
- Later (not v1): vendor/admin-declared faces on the asset (`assets_3d.faces` JSON) overriding the derivation,
  needed for hosts whose upright is not visible in a 16x16 top-down map.
- Guest side: the mounted item's back face (local −Z, same convention as WALL) sits on the face plane;
  position clamp: guest footprint inside the face rectangle with the CV2-08 tolerance (≤ 0.02 m overhang), centre
  height chosen by category (`DEFAULT_WALL_MOUNT` table, TV centre 1.10 m above floor clamped into the face).

### 3.3 Validation rules (scene-engine, shared by web and server)
- `ANCHOR_FACE` BLOCK: FACE item without a resolvable host, host not `carriesFaceItems`, unknown `faceId`,
  guest rectangle not inside the face, host is itself a guest (no nesting), cycle or self-reference. Host
  anchor FLOOR or WALL (wall-hung unit with an upright: allowed), never SURFACE/FACE.
- Host later loses `carriesFaceItems` or its asset changes: WARNING `ANCHOR_FACE_STALE` (CV2-07 B5 policy), no
  silent move. Collisions: a FACE guest is exempt against its own host only; guest vs other floor items as for
  WALL items.
- New for wall items (section 7): `WALL_ITEM_DETACHED` WARNING when `d > depth/2 + tolerance` (gap to its wall)
  and `WALL_TOO_SHORT` WARNING when `wall.length < item.width`.
- Host move/rotate/delete carry or cascade FACE guests exactly like SURFACE guests (`carryGuests`, delete confirm).

## 4. Fixes for wrong mountable classification

Data (migration, append-only like 05a7d, idempotent, respects the CHECK default ∈ allowed):
1. `yatak-basligi` back to `{FLOOR}`, default FLOOR (reverts the bed part of de7a812). Real wall-hung
   headboard panels return as a separate wall product later. Owner confirms (his 2026-10-27 decision).
2. `televizyon`: `{WALL, SURFACE}`, default SURFACE (FACE joins in 12d).
3. `mutfak-dolabi`, `lavabo-dolabi`, `ayakkabilik-portmanto`: category-wide WALL stays for now (changing it
   would unmount good wall units) and the per-product gap is closed by a **nullable `Product.allowedAnchors`**
   override (CV2-07 B3 revisited): effective set = `override ?? (rule ∪ anchorType)`; `anchorType` must be in it.
   Seed/import fills it from the manifest `mounts` of each record (the role table already carries `mounts` per
   leaf; per record it needs the same field), and a one-off data migration sets the 11 products in 1.4 by id.
   Owner-visible rule: the importer sets `allowedAnchors` only when the source says so (wall-hung, floor-standing).
4. Gate: manifest/seed check that no record whose bounds are bed-sized (depth > 1.5 m) lands in
   `yatak-basligi`; headboard records need depth ≤ 0.3 m. Report in CV2-05 validation (importer is outside this spec;
   `tools/catalog-cv2` is under review, so only the rule is specified here).
5. Engine guard (no data needed): `mountOnWall` / chooser refuse WALL for an item whose footprint depth > 0.6 m
   or whose category default height is the generic fallback and whose height > 1.2 m (a fridge or bed cannot hang);
   shown as the disabled reason "Bu ürün duvara monte edilemez". Safety net only; the data fix is the cure.

## 5. Wall-mounted TV hides its stand (A10-d): options

| Option | Cost / risk | Fit |
|---|---|---|
| (1) Per-product mount variant GLB (`assets_3d.mountVariant = WALL`, same product, same specs) | One extra asset per mounted product; asset-version and moderation logic must understand variants | Generic, honest geometry; works for vendors too |
| (2) Named parts ("Stand") hidden in WALL mode | Zero extra assets, but needs named nodes | Not viable: seed GLBs from ABO/SAM have one `geometry_0` mesh; the TV is split only by material (body vs Screen) |
| (3) fal SAM generation of a wall variant | Paid per image, needs owner approval, result quality varies, licence check | Reject for now |
| (4) Separate wall-mount product per TV | No schema change, but two products for one TV breaks price, favourites, search | Only as a stop-gap |

**Recommendation: (1).** The seed has exactly one TV, so the variant is produced once by the existing Blender
headless worker (CV2-05 / ai-server): cut the geometry below the screen-bezel height (or delete the loose stand
mesh), re-export, store as the product's `WALL` variant. The same pipeline splits (2)-style parts later for
vendor uploads. Mechanics: `assets_3d` gets `mount_variant` (`DEFAULT | WALL`, unique per product+version);
editor batch returns `wallAsset`; `PlacedItemMesh` renders `wallAsset` for WALL and FACE items and the default
asset for FLOOR/SURFACE; bounds for validation come from the variant (back-face flush). A product with a WALL/FACE
mode but no wall variant and `category.requiresMountVariant` (televizyon, monitor) does not offer those modes
(chooser shows only "Üstüne koy" until the variant exists), so no TV is ever hung with its feet on show.

## 6. Editor UX

### 6.1 Chooser then pick (web; mobile editor is the same WebView)
- `addItem` no longer decides for multi-mode products. CatalogSheet closes, store sets `placementChoice =
  {product, modes}`; a bottom sheet (mobile) / popover (desktop) "Nereye ve nasıl yerleştirmek istersiniz?" lists
  the modes with icon, one-line explanation and thumbnail of the target kind. Single-mode products go straight to
  their pick; FLOOR-only products place as today.
- Pick states reuse existing machinery: WALL = `wallPick`-style highlight of eligible walls (long enough, width
  fits), tap wall -> `mountOnWall` at the tapped point; FACE = highlight faces of eligible hosts; SURFACE = existing
  host-pick. Highlight colour is the single "valid target" colour, invalid hover shows the reason chip.
- Fix existing host-pick gaps: hit-test the whole host (tap on body/front selects that host, previews at its top or
  face), touch copy ("Vurgulanan yüzeye dokunun, ardından Yerleştir'e basın" already exists on mobile, make it the
  default on touch), banner no longer collides with the rail on 390 px, cancel always visible.
- The `MountSwitch` stays for changing an already placed item (radio group, adds "Ürüne" option when FACE allowed).
- The card badge reads from `mountModes`; the Montelenebilir chip keeps filtering.

### 6.2 i18n and a11y
- tr/en keys under `editor.place.*` (chooser title, each mode label + hint, no-target reasons: noWall, noHost,
  noFace, noVariant). tr is the master text; no hard-coded strings.
- Chooser = `role="dialog"` with focus trap and a radiogroup; target pick banner `role="status"`, keyboard: arrows
  cycle targets, Enter places, Escape cancels, same as CV2-08b E5/E6; every target highlight also exposes its
  name/mode in text (not colour only); 44 px touch targets.

## 7. Room resize keeps wall items attached (bug fix, small)

Behaviour:
- Wall items and their SURFACE/FACE guests follow their `wallIndex` wall when the room polygon changes (dimension
  tab, wall-length edit, future polygon edit). The item keeps its Y and its **world-frame along-wall position**:
  project the old centre onto the new wall line, then clamp with the existing `wallMountPoint(wall, along, size)`
  to `[width/2, length − width/2]`. Only the distance to the wall changes (back face flush again).
- Why projection+clamp and not proportional: the rectangle tool keeps the min corner fixed, so the near side of
  the room does not move and items there should not slide; proportional scaling would move every item on a
  widened wall and break doors/windows alignment (openings keep absolute offsets, `buildOpenings`);
  `reanchorStructures` already uses projection+clamp for interior walls, so the engine stays consistent.
- Wall too short for the item: keep the item, centre it on the wall, WARNING `WALL_TOO_SHORT` (never delete).
  Soften `ROOM_BOUNDARY`/`WALL_PENETRATION` BLOCK to this WARNING only for the lateral overhang of a WALL item;
  everything else stays BLOCK. Wall count changes (no safe mapping): items stay, `WALL_ITEM_DETACHED` shows.
- Idempotent normaliser, not only at resize: the same function runs on editor load (like `pinFixedItems`, no dirty
  flag), so stale designs of the same room self-heal when opened, and a `WALL_ITEM_DETACHED` WARNING covers the
  server save path. No design fan-out on room PATCH (avoids version races); mobile follows because it opens the WebView.

Code: `snapWallItems(room, scene, products)` in scene-engine (beside `wallMount.ts`), called from `setRoom` for
`scene`, `past`, `future` (like `relevel`) before `carryAndRelevel` so guests follow, and on load.
Tests: grow, shrink, wall-too-short, corner wall, guest on a wall shelf (follows), undo/redo, load of a stale scene,
idempotency, server WARNING (not BLOCK).

## 8. Tests

- scene-engine: `mountModes`, `faceSupport` (upright detection with real heightMaps incl. no-upright host),
  `ANCHOR_FACE*` rules, `WALL_ITEM_DETACHED`, `WALL_TOO_SHORT`, `snapWallItems`, depth/height wall guard.
- API: migration idempotency (rules + override column), DTO `allowedAnchors`/`mountable`/`carriesFaceItems`/
  `wallAsset`, `?mountable` SQL twin truth table incl. override, design save with FACE items.
- Web unit: chooser per mode set (single/multi, no target, no variant), keyboard flow, host-pick body tap, i18n tr/en
  parity, MountSwitch third/fourth option, resize store test.
- Web e2e (isolated stack, mobile + desktop): bed never offers Duvar; TV with unit: chooser -> on top; wall: tap wall,
  stand hidden; face: tap upright; resize room 5x4 -> 8x6 and 4x3 with wall items; no console errors.
- Mobile: WebView smoke of the chooser on a phone viewport; bridge needs no change.

## 9. Delivery split (each own spec/architect/review/commit)

Before PR #27 merges (bug fixes, small):
- **12a** Data fix: migration items 1-2 above (beds, TV rule) + engine wall guard (item 5) + tests; owner confirms 1.
- **12b** Room-resize re-projection (section 7), web+engine, with load-time normaliser and the two warnings.
- **12c** Placement chooser (WALL / On top / Floor with the existing anchors, no FACE) + host-pick body tap and
  touch copy + the no-target messages. This is what the owner asked for in A10 and is expected to be retested.
  (If the architect judges 12c too large for PR #27, ship its host-pick fixes and the chooser as the immediate next PR.)

Follow-ups (new PR):
- **12d** `Product.allowedAnchors` override + importer/manifest field + data migration for the 11 wrong products.
- **12e** FACE anchor: schema/Prisma/OpenAPI, `faceSupport`, validation, store, carry/cascade.
- **12f** FACE editor UX: face highlight pick, MountSwitch option, badges, e2e.
- **12g** Wall variant: `assets_3d.mount_variant`, batch field, renderer, Blender cut for the one TV, `requiresMountVariant`.
- **12h** Vendor/admin-declared faces and variant upload (later; fal only with explicit owner approval).

Order: 12a, 12b, 12c, then 12d, 12g, 12e, 12f. Until 12g lands the TV offers only "Üstüne koy".

## 10. Soru / Owner questions (Türkçe)

1. Yatak başlığı kategorisindeki 5 ürün aslında komple yatak modeli. Duvar seçeneğini bu kategoriden kaldırıp
   (05a7d kararını geri alarak) yatak/yatak başlığı ayrımını yeni verilerle düzeltelim mi? Gerçek duvara monte
   başlık paneli sonra ayrı ürün olarak mı gelsin?
2. TV için duvar seçeneğini, ayaksız (duvar) model hazır olana kadar gizleyelim mi (sadece "Üstüne koy")? Yoksa
   geçici olarak ayakları görünen TV'yi duvara asmaya izin verelim mi? Önerim: gizlemek.
3. Ayaksız duvar modeli için önerim Blender ile ayağı kesmek (ek maliyet yok, tek TV). fal ile üretim (ücretli)
   şimdilik kapalı kalsın, uygun mu?
4. "Ürünün dikey yüzüne monte" hangi ürünlerde açılsın: sadece TV ünitesi/konsol (arka panel, dikey uzantı) mi,
   yoksa dolap/vitrin de olsun mu? İlk sürümde yalnızca televizyon (ve monitör) misafir olsun mu?
5. Yanlış "montelenebilir" mutfak alt/boy dolapları, lavabo ayaklığı, ayakkabılık rafı için ürün bazlı bir
   "izinli yerleşimler" alanı eklemeyi (12d) onaylıyor musun? Alternatifi kategoriyi bölmek (alt dolap / üst dolap /
   boy dolabı).
6. Oda büyütülürken duvar eşyaları duvarla birlikte hareket etsin ve yerinde (duvar boyunca) kalsın; duvar eşyadan
   kısa kalırsa eşya silinmez, uyarı gösterilir. Bu davranış tamam mı?
7. Seçim ekranı: eşya eklerken her seferinde sormak yerine, ürünün tek bir yolu varsa (yalnızca zemin) sormadan
   yerleştirelim; birden fazla yolu varsa mutlaka soralım. Doğru mu?
