# M9-9 "Zemin ne?": the floor question (plan package N3 follow-up, owner question 9)

Status: rev 1 (2026-11-21). The architect review is pending and will be run by the orchestrator. Plan:
`M9-NEXT-plan-2026-11-21.md` (gap row "Floor type, kitchen/salon split"). Owner decision: `M9-SAHIP-NOTLARI.md` question 9 (a).
Colour input: `M9-8-scanned-surface-colours-spec.md` rev 1.1 (helper not built yet).

**Owner decision (2026-11-21).**
- A short question "Zemin ne?" offers Parke / Seramik / Halı / Diğer.
- It is asked on the review screen and in the editor.
- In an open-plan kitchen the two areas are asked separately.
- The answer brings the nearest catalogue floor product, with one "Geri al".
- Owner truth for his flat: parquet everywhere in the salon, cream ceramic in the kitchen.

**Summary.**
- The answer is a user tap, and the tap is a floor pick.
- It writes one priced catalogue product to `scene.floor`, plus, for an open-plan kitchen, one `FLOOR_ZONE` that carries the
  kitchen's product.
- It is one commit, undone by one "Geri al".
- The product comes from a short curated list per type (scene-engine literals, pinned by an API spec, as CV2-19 does). The
  corrected scan lightness picks within the type only where it means something (a single floor with a grounded sample).
- Otherwise each type has a mid-tone member.
- The question's state is derived from the scene: no decision row, no schema field, no API, worker or mobile change.
- v1 lives in the web match review sheet (which is also the phone's review sheet) and in the editor's floor tab.

## 1. Verified facts (code, 2026-11-21, branch `feature/m9-2-home-detector` 0ea319ab)

| Fact | Where |
|---|---|
| Decision rows accept only keys that are in the run's proposal, and an `answer` only when it is one of that entry's `question.options` (`patchProblem`). Objects, `o-` openings and `s-` surface items are decidable. There is no key for the room or the floor. | `apps/api/src/capture/room-match/room-match-decisions.ts:65-118` |
| The curtain question (S1c) is a worker-emitted proposal entry (`kind: 'question'`, `question.key: 'curtain-behind'`). The web stores its answer with `ui().decide([{state:'answered', answer}])`, and the answer changes nothing in the scene. | `apps/worker/src/room-match/proposal.ts:92, 209-215`; `apps/web/src/editor/match/matchActions.ts:201-210`; `matchPlan.ts:52` |
| `kitchen-config` entries are worker-only and are dropped from the review rows. The sheet shows only a count line (`match-kitchen`). | `proposal.ts:217-222`; `matchPlan.ts:111`; `sheets/MatchSheet.tsx:302` |
| `MatchSheet` shows rows only when `hasContent` (objects + openings + surface + lights + kitchen > 0). The entry chip hides without `hasContent`. With no run, the sheet is unreachable. | `match/useMatchModel.ts:75`; `match/MatchEntryChip.tsx:11`; `sheets/MatchSheet.tsx:229` |
| The phone review sheet (commit 1abddaa9, "33 % / 70 % stops, compact rows") is `MatchSheet` at phone width. It runs inside the app's WebView editor, and that commit touches only `apps/web`. | `git show --stat 1abddaa9`; `MatchSheet.tsx:87-93` (`phone`, `compact`) |
| The native capture review is a pre-upload screen of cards (`RoomColorsCard`, `LevelChangeCard`, `BuildingPartsCard`, hints). It has no catalogue and no design. | `apps/mobile/src/app/rooms/capture-review.tsx:13-24, 239-287` |
| The editor floor tab is a `SurfacePicker` (target FLOOR, `hideLibrary`) plus library swatches. One pick is one commit (`setFloor`). | `apps/web/src/editor/sheets/StyleSheets.tsx:200-209` |
| CV2-19 first open replaces only the untouched built-in floor `{key:'floor/oak-light'}` with `{key, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID}` (Lamine Görünüm Parke – Açık Meşe Tonu, `polyhaven:laminate-floor-02`), in one commit with the wall and the spots. | `apps/web/src/editor/editor.store.ts:6703-6724`; `usePlaceProduct.ts:136-160`; `packages/scene-engine/src/newRoomDefaults.ts:20-53` |
| Default product ids are literals in scene-engine, derived in `@keyif/catalog-manifest` (`surfaceProductIdOf = uuid5("surface:<productKey>:product")`) and pinned by an API spec. | `packages/catalog-manifest/src/new-room-defaults.ts:10-30`; `apps/api/src/catalog/new-room-defaults.spec.ts` (cited by the header of `newRoomDefaults.ts`) |
| Floor surface products have **no colour value**. `SurfaceSpec.paintHex` is paint-only. Manifest records carry Turkish colour slugs (`colours: ['bej','krem']`) but no hex. | `apps/web/src/editor/surfaceProducts.ts:7-23`; `packages/catalog-manifest/data/surface-set-cv216-w1b.json` |
| The w1b set holds 18 `parke`, 16 `fayans` (12 with FLOOR), 8 `hali-kaplama`, 13 `tas` and 8 `beton-mikrocement` records. These ids are verified in the manifest file, not in a database. | `surface-set-cv216-w1b.json` (count by `categorySlug`) |
| The catalogue listing filters by `category` (comma-separated slugs, each with its descendants) next to `kind=SURFACE&surfaceTarget=FLOOR`. Live leaves: `parke` "Parke ve Laminat", `fayans` "Fayans ve Seramik", `hali-kaplama`, `tas`. | `apps/api/src/catalog/dto/product-query.dto.ts:48-51`; `products.service.ts:138-141`; `apps/api/prisma/seed/catalog-v2-tree.json`, `catalog-cv216-tree-v1.json:160-170` |
| Built-in floor keys and their families: `oak-light` #d9b98a, `oak-dark`, `walnut`, `herringbone-oak` (planks/herringbone); `white-tile`, `anthracite-tile`, `marble-white` (tiles/marble); `concrete`; `carpet-beige`. | `apps/web/src/editor/materials.ts:60-140` |
| `FLOOR_ZONE` = `{id, name?, groupId?, kind, preset?, polygon 3..32, holes? ≤ 8, finish?: MaterialRef, elevation?}`. A finish-only zone (no `elevation`) is not checked against raised areas. A catalogue product on a floor zone is allowed and priced on the zone's net area, and the base floor loses that area. | `packages/scene-schema/src/index.ts:1048-1084`; `packages/scene-engine/src/designZones.ts:385-410, 1032-1038`; `packages/scene-engine/src/cost.ts:154, 230-254` |
| Adding or changing a zone needs `DESIGN_ZONES_ENABLED` (422 `FEATURE_DISABLED` otherwise). The web learns this from `features.designZones` (`designZonesEnabled` in the store). The web declares `design-zones-v1`. **Stored zones always render**, and only the zone editor UI is behind `VITE_DESIGN_ZONES_EDIT`. | `apps/api/src/rooms/designs.service.ts:322, 1094`; `apps/web/src/editor/editor.store.ts:441-442`; `editor.api.ts:293`; `designZones/designZonesGate.ts` |
| The design-layer write path is `commitLayer`: snap to 1 cm (`snapDesignZones`), cap check, then one commit. Zone splitting is the pure `zoneSplit(zone \| {polygon: floorPolygon}, line)`. It refuses pieces under 0.05 m² and lines that cross a hole. | `apps/web/src/editor/designZones/designZoneActions.ts:60-80`; `packages/scene-engine/src/designZoneEdit.ts:95-120` |
| The curtain "Evet" path gates its design-layer write on `features.*` and a declared capability (`designWallOpeningsAvailable`). | `apps/web/src/editor/designWallOpenings/designWallOpeningActions.ts:25-35`; `match/matchActions.ts:57-71` |
| **A stored floor zone blocks a room frame shift.** A room PATCH whose new polygon moves the origin is refused while any design holds a floor or ceiling zone (`assertNoShiftingDesignZones`), because `shiftDesignZones` is not wired. | `apps/api/src/rooms/rooms.service.ts:486-488` |
| P3-4 room zones: `room.zones` (≤ 8, `roomType` e.g. `KITCHEN`, source `SECTION`/`GEOMETRY`/`USER`) are confirmed facts of an open-plan room. Pure helpers exist: `zonesFromCut`, `reflexCuts` (L-shaped cuts, both parts ≥ 4 m² and ≥ 1.8 m wide) and `validateZones`. Nothing in `apps/web` reads `room.zones`. | `packages/scene-schema/src/index.ts:481-494, 518`; `packages/scene-engine/src/zones.ts:14-28, 250-345` |
| Kitchen run geometry from a scan already exists, pure, in scene-engine. `scanBoxes(room, boxes, labels, options)` reads `box.category` when `labels` is empty. It attaches wall-standing kitchen boxes (`attached`, each with `wall`, `a..b` along the wall and the box itself) and marks `evidence: true` for base/wall/tall cabinets, oven, range, dishwasher and fridge. Sinks go to `sinks`. A hob or microwave (`noTemplate`) and an island or bar counter go to `unmatched` with their box and category (`NO_TEMPLATE`, `ISLAND_NOT_IN_V1`). `buildGroups` forms per-wall chains from `attached`. | `packages/scene-engine/src/kitchenFromScan/scan.ts:24-41` (`KINDS`), `146-226` (`evidence` at 189, island 181-184, noTemplate 200-203); `group.ts:48` |
| The worker's kitchen rule (`kitchenCandidates`): `kitchen.*_cabinet`, or `storage.cabinet` within 0.15 m of an appliance. | `apps/worker/src/room-match/core/objects.ts:14-16, 172-184` |
| Home rooms are created as `RoomSource.CAPTURE` (the same `createCaptureInTx` as single rooms) and get a SIZE match run. They have no colours (`saveColors: false`). The editor does not know a room's type (no `roomType` reader in `apps/web/src/editor`). | `apps/api/src/rooms/rooms.service.ts:317, 359`; `apps/api/src/homes/capture/home-capture.service.ts:80-82, 134`; `apps/mobile/src/capture/homeUploader.ts:706`; grep |
| "Yakın boya" (`nearestPaintProduct`) ranks paint products by CIEDE2000 against each candidate's `paintHex`. Floor products have no such hex, so the pattern does not transfer as it is; section 4.1 uses a measured L* per curated member instead. | `packages/scene-engine/src/paintMatch.ts:133`; `apps/web/src/i18n/locales/tr.json` `nearPaint` |
| The match banner and the entry chip are off while the run status is `NONE` (`off = disabled \|\| readOnly \|\| walking \|\| status === 'NONE'`). | `apps/web/src/editor/match/MatchBanner.tsx:11-25`; `MatchEntryChip.tsx:11` |
| Editor copy uses the *siz* form ("Yanıtınız: {{answer}}", "Yanıtınız gerekiyor", "Evet derseniz cevabınız kaydedilir"). | `apps/web/src/i18n/locales/tr.json` `editor.match.*` |
| `scanSurfaceColours` (M9-8a) is not in code. Its floor rule classes every spike floor `unreliable`. Corrected floor L* in the spike: salon 1 81, salon 2 74, bedroom 68, owner 07.11 72, stairwell 73. | M9-8 §3.5, §9; `git grep scanSurfaceColours` (spec only) |
| Playwright for the match sheet: `apps/web/playwright.match.config.ts`, port 5674, `testMatch: ['match-review.spec.ts', 'match-phone.spec.ts']`. | config lines 9-13 |

## 2. Where the question lives (decision)

"İnceleme ekranı" in the owner's words is the scan review the user sees after a scan. On the phone that is `MatchSheet` in
the WebView: the "phone review sheet" of this branch is that sheet. The native `capture-review` screen is a pre-upload form.

| Option | What it costs | Verdict |
|---|---|---|
| **A. Web `MatchSheet` section "Zemin" + a card at the top of the editor floor tab** | Web only. The two hosts share one component. | **v1** |
| B. Native capture review card | A room-level field (schema + API + mobile build), and the answer would be a room fact while a floor finish is a design choice (one room, several designs). No catalogue on that screen. Needs an app release. | Later (open question O4) |
| C. A worker proposal entry `floor-type` (like S1c) | Matcher version bump. Old runs and rooms without a run (match off, no crops) never get it. The decision row would hold the answer. | Rejected for v1 |

Why A is enough:
- **The sheet.** A "Zemin" section after the openings section, before the surface ("Masa/raf üstü") section.
  - It counts in `hasContent`, so a design whose proposal has nothing else still opens the sheet.
  - While unanswered it adds 1 to the entry chip's open count. The chip's number is the banner's (`useMatchBannerState`),
    and how a +1 changes the banner's texts is **for the web reviewer to confirm** (O8).
  - It is **not** counted by AUTO apply or `isFreshDesign`.
  - With no run (status `NONE`) the banner and the chip are off, so the sheet is unreachable whatever `hasContent` says.
- **The floor tab.** A card at the top of `FloorTab` (`StyleSheets.tsx:201`), above the picker. This is the editor place the
  owner named. It also covers every case the sheet cannot reach: no run, home rooms without a proposal, a closed banner.
- Both hosts render the same component on the same derived state (section 6). Answering in one shows as answered in the
  other.
- **Gate:** `matchWebEnabled()` (`VITE_ROOM_MATCH=1`), `room.source === 'CAPTURE'`, and not read-only. The share view and
  template or configurator rooms never show the question.

## 3. Areas: one floor or two

### 3.1 When there are two areas

`floorAreas(room, scene, { zonesAvailable })` is a pure scene-engine helper (`packages/scene-engine/src/floorQuestion.ts`). It
returns `{ areas: [{id:'floor'}] }` or `{ areas: [{id:'floor', label:'salon'}, {id:'kitchen', polygon, source, adjustable}] }`,
plus a `refused` reason when a split was considered and not made.

**Kitchen evidence** (`kitchenEvidence(room)`):
- Call `scanBoxes(room, visibleCapturedObjects, new Map(), DEFAULT_KITCHEN_SCAN_OPTIONS)`. With empty labels it classifies by
  `box.category`.
- **Wall spans:** the `attached` boxes with `evidence: true`, plus the `sinks`. Each gives a wall index, its `a..b` span and
  its box depth. `buildGroups` is not needed: the strip in rule 3 below unions per wall anyway.
- **Extra evidence and free footprints:** `unmatched` entries whose category is `appliances.hob` / `appliances.microwave`
  (`NO_TEMPLATE`) or `kitchen.island` / `kitchen.bar_counter` (`ISLAND_NOT_IN_V1`).
- **Require** ≥ 2 kitchen boxes in total, and at least one of oven / range / hob / dishwasher / sink.
- A room whose cabinets all fail wall attachment has no wall spans. It is refused unless an island is present.
- It reads the room document only, so it works without a match run and for home rooms.
- **Unit-test it on the spike salon layout** (hob, oven, dishwasher, fridge, 6 wall cabinets): the wall cabinets must attach
  in the `WALL` band, or rule 3 has no spans.

**The kitchen polygon, first rule that applies:**
1. **A confirmed room zone.** If `room.zones` has an entry with `roomType: 'KITCHEN'`, use its polygon. Source `ZONE`, not
   adjustable here; the room's own zone is the user's fact.
2. **An L-shaped room.** Try each `reflexCuts(floorPolygon)` cut. Use one whose one side contains the centres of all
   evidence boxes and whose other side contains none, and whose kitchen side is ≤ 60 % of the floor. Source `REFLEX`,
   adjustable.
3. **A run strip.** For each evidence chain on wall *w* (span `a..b`), build the rectangle along *w* from `a − 0.10` to
   `b + 0.10`. Its depth from the wall is the deepest box of the chain (≥ 0.60) plus `KITCHEN_AISLE_M = 1.20`. An island is
   its footprint grown by the aisle on every side. Union the pieces, intersect with the floor polygon (`unionMulti`,
   `intersectMulti` in `offsetRing.ts`), and keep the largest piece. Simplify it to ≤ 32 vertices. Source `RUN`, adjustable.

**Single area instead of two:**
- no evidence;
- the kitchen piece is under `ZONE_LIMITS.minArea` (2 m²);
- the remainder is under `ZONE_THRESHOLDS.cutMinArea` (4 m²);
- the kitchen covers ≥ 70 % of the floor. That is a kitchen room: one area, and the chips list Seramik first.

**Owner's flat (spike):** salon 1 and salon 2 hold a hob, an oven, a dishwasher, a fridge and 6 wall cabinets (M9-8 §9), so
both give two areas. Rule 3 applies unless the room has a P3-4 kitchen zone or is L-shaped around the kitchen.

### 3.2 How the user moves the split

- An adjustable kitchen area has a stepper in the question row: **"Mutfak alanı: Daralt · Genişlet"**.
  - `RUN`: the aisle steps between 0.60 and 2.40 m, by 0.30 m.
  - `REFLEX`: the cut moves along its normal, by 0.30 m, while both sides stay ≥ 4 m² and ≥ 1.8 m wide.
  - Each step is one commit (an edit, not part of the answer's undo).
- When the zone editor is on (`designZonesEditEnabled()` and `designZonesEnabled`), a link **"Alanı çiz"** opens "Bölgeler"
  on this zone for a free polygon edit. It is not required.
- **"Tek zemin yap"** removes the question's kitchen zone in one commit. The kitchen then follows `scene.floor`.
- Before the kitchen answer is given, the proposed kitchen area is outlined in the plan view while the row is focused (a
  small new overlay, plan view only, with no write). The zone is created only by the kitchen answer.
  - A zone without a finish is a no-op.
  - Creating it early would also lock the room's frame (section 3.4).

### 3.3 The zone the question writes

- One `FLOOR_ZONE`: `id: 'floorq-kitchen'` (reserved prefix `floorq-`), `name: 'Mutfak'`, `polygon`, and
  `finish: {key, productId}`. There is no `elevation`, so it is finish-only and never re-levels items.
- It is written through a new store action that sets `scene.floor` and the layer in **one** commit (section 5). The action
  snaps with `snapDesignZones` and checks with `designLayerIssues`, as `commitLayer` does.
- If both areas get the same product, no zone is written, and the row says "İki alan aynı: tek zemin".

### 3.4 Refused cases: whole floor only

Each case falls back to one area with no error. A hint line appears only where the user could act.
- `features.designZones` is false, an old server has no `features.designZones`, or the build does not declare
  `design-zones-v1`. This mirrors `designWallOpeningsAvailable`.
- The design already has a `FLOOR_ZONE` that is not `floorq-*`. A user's zones are never overlapped.
- The proposed polygon fails `designLayerIssues` with a BLOCK (outside the room, the vertex or byte caps,
  `DESIGN_ZONES_OVER_CAP`).
- The room has levels or steps that the kitchen polygon would span (`DESIGN_ZONE_SPANS_LEVELS` from the validator).
- **Trade-off named:** a stored floor zone makes the API refuse a later room edit that shifts the room frame
  (`rooms.service.ts:486-488`). Two areas on a scanned room therefore make some later room-shape edits fail until LV wires
  `shiftDesignZones`. That is acceptable on test accounts (O3). "Tek zemin yap" removes the lock.

## 4. Product choice

### 4.1 The curated list (scene-engine literals, API-pinned)

- `FLOOR_ANSWER_PRODUCTS` in `packages/scene-engine/src/floorQuestion.ts`: per type, three members `{ productId,
  productKey, key (fallback built-in), lStar, role: 'light' | 'mid' | 'dark' }`.
- The `productId` literals mirror `surfaceProductIdOf(productKey)`.
- A new `apps/api/src/catalog/floor-answer-products.spec.ts` pins each id to its derivation, to its w1b record (category,
  FLOOR target) and to the seed, exactly as `new-room-defaults.spec.ts` does.

Proposed members (all FLOOR-target records of the w1b set). The `lStar` order is a guess until measured (below).

| Type (chip) | light | **mid (no-colour member)** | dark | Fallback keys (light / mid / dark) |
|---|---|---|---|---|
| Parke (`parke`) | `ambientcg:woodfloor047` Plank – Kum Beji | **`ambientcg:woodfloor051` Plank – Açık Doğal** | `ambientcg:woodfloor046` Plank – Koyu Ceviz Tonu | `floor/oak-light` / `floor/herringbone-oak` / `floor/walnut` |
| Seramik (`fayans`) | `ambientcg:tiles107` Seramik Karo 12,5×12,5 – Beyaz | **`polyhaven:floor-tiles-08` Porselen Karo 60×60 – Bej** | `ambientcg:tiles052` Porselen Karo 60×60 – Antrasit | `floor/white-tile` / `floor/marble-white` / `floor/anthracite-tile` |
| Halı (`hali-kaplama`) | `ambientcg:carpet016` Yün Görünüm Halı – Krem | **`polyhaven:curly-teddy-natural` Uzun Tüylü Halı – Doğal Bej** | `ambientcg:carpet004` Desenli Halı Noktalı – Antrasit | `floor/carpet-beige` (all) |

- **Why the Parke mid member is not the CV2-19 default** (`laminate-floor-02`): the answer must be visible and derivable
  (section 6). With the default product in the list, a fresh design would read as "answered Parke". The cost is that
  "Parke" changes a light laminate into another light parquet (O1).
- **`lStar` measurement.** The mean of the colour texture, averaged in linear RGB as the sampler does and converted to L*.
  It is measured once by a read-only script over the manifest textures and written as literals.
  - Done in this window if the w1b textures are on disk, else by catalog-v2.
  - When a measurement reorders a type, the roles follow the measured L*.
- **Why not "nearest by colour" over the live listing:** products carry no hex, the colour slugs are too coarse, and the
  scan floor colour is unreliable (M9-8 §9). A curated list is deterministic, testable and priced. It favours the seeded
  products over vendor products, which is accepted for test accounts. A `swatchHex` on surface products (catalog-v2) would
  allow a listing-wide nearest match later (O7).

### 4.2 The choice rule

`chooseFloorProduct(type, { lightness?: number })`:
- **Lightness is used only for a single-area floor**, and only when `scanSurfaceColours(room).floor` has a corrected Lab and
  the room has ≥ 2 coloured walls (the M9-8 §3.5 gain condition).
  - **Interface requirement on M9-8a:** the helper returns the corrected `floor.lab` even when the class is `unreliable`.
  - Only L* is used. Hue is the cast (M9-8 §3.2).
  - The member with the nearest `lStar` wins; a tie goes to the mid member.
- **Two areas: no lightness.** The one sample is a blend of both floors (M9-8 §9), so each area takes its type's mid member.
- **Home rooms** (no colours) and rooms with no floor sample take the mid member.
- **Availability.** Members are fetched with `fetchProductsBatch` when the row mounts. A member is usable as in
  `usableSurfaceDefault` (`apps/web/src/editor/newRoomDefaults.ts:59`): available, `kind: 'SURFACE'`, `surface.targets` includes FLOOR.
  - If the chosen member is unusable, the next member of the same type is tried (mid, light, dark).
  - If none is usable, the fallback key is written alone `{key}` with no product, and the row says "Ürün şu an yok; benzer
    bir doku kondu". A fetch failure writes the fallback key.
  - **A fallback write is not an answer** (section 6). Afterwards the area reads `own`, or `open` when the fallback is
    `floor/oak-light`. This is accepted: it happens only when the catalogue fails, and the user can answer again.
- **Priced product kept.** The written ref is `{key: fallbackKey, productId}`, the same shape as a picker pick
  (`productSurfaceRef`). It is never a `colorHex`, so `MATERIAL_COLOR_ENABLED` is not involved.
- **"Diğer"** writes nothing. It opens a floor `SurfacePicker` inline in the row, for that area:
  - whole floor → `setFloor`;
  - kitchen area → the zone's finish (creating the zone in the same commit as the pick).
  - It is the same "the answer opens the catalogue" pattern as the R1 answer (`answerQuestion`, `openCatalogForCaptured`).
  - Category-filtered picking ("Başka parke seç") needs a `category` on `surfaceCatalogQuery` and is v2.

**Paper check against the owner's truth.**
- Salon 1 / salon 2 give two areas (3.1). Salon → Parke mid (Açık Doğal); kitchen → Seramik mid (Porselen 60×60 Bej, a
  cream-beige). This matches "parquet everywhere, cream ceramic in the kitchen".
- If zones are unavailable (3.4), one area: Parke with lightness L* 81 / 74 → the light or mid member (light parquet).
  That is correct for the salon. The kitchen then shows parquet, which the hint line names: "Mutfak için ayrı zemin bu
  ortamda seçilemiyor."

## 5. Commits, undo and interplay with CV2-19 and M9-8

- **The answer is never automatic.** CV2-19 (and M9-8 when built) keep their single first-open commit. The question runs
  later, on a tap, as its own commit with its own "Geri al".
- **One commit per answer.** New store action `applyFloorAnswer({ floor?: MaterialRef, kitchenZone?: FloorZone | null })`.
  - It sets `scene.floor` and/or puts or removes `floorq-kitchen` in one `commit()`, and adds the product to `products`.
  - Both areas answered in one go ("İkisini de uygula", when both have a selected chip) is still one commit.
  - The sheet uses its existing result line with "İşlemi geri al" (`result.undo`, valid while `result.scene === scene`). The
    floor-tab card has its own "Geri al" with the same guard (`undoAutoApply` pattern, `matchActions.ts:188-196`).
- **What a write may replace** (`floorSlotWritable(ref, ctx)`):
  - a slot that is **default-like**: the built-in `floor/oak-light` with no product and no colour; the CV2-19 default
    product with its key; or, once M9-8 is built, a ref equal to the M9-8 plan's floor;
  - or a slot that is **answer-owned**: its `productId` is in `FLOOR_ANSWER_PRODUCTS`. Product ids only: a key-only ref is
    never answer-owned;
  - for the kitchen, an absent zone or `floorq-kitchen`.
- **A user-owned slot** (any other product, key or colour) puts the row in state "Kendi seçiminiz: <name>". The chips appear
  only after **"Yine de değiştir"**: an explicit tap, a pick like any other.
- Re-answering writes only the area being answered. The salon answer never touches the kitchen zone, and the reverse.
- Walls, ceiling, items and the user's zones are never touched.
- **M9-8:** it never writes the floor in v1 except the `wood` class, which the spike never reaches. The `default-like` rule
  above treats an M9-8 floor as machine-written. Floor answers never change M9-8's chip state, because its plan has no floor
  entry in practice.
- **AUTO and `isFreshDesign`:** surfaces and finish-only zones do not count (`matchPlan.ts:39-44`;
  `room-match-decisions.ts` `isFreshScene` reads items and `capturedEdits` only), so answering never blocks or re-triggers
  AUTO.

## 6. State and persistence (no new storage)

**Derived per area** (`floorAnswerState(scene, area)`):
- `answered {type, productId}`: the slot's `productId` is a list member. **Only a product id counts.**
- `own {name}`: not default-like and not answer-owned. This includes every key-only ref other than the built-in
  `floor/oak-light`, so a user's library pick of walnut or white tile is never replaced without "Yine de değiştir". It also
  includes a fallback write (4.2).
- `open`: default-like.
- `kept`: the user tapped **"Böyle kalsın"** on an open row. Stored in `localStorage` per design and area
  (`m9.floorq.<designId>.<area>`), and only hides the row. This is a per-viewer convenience, as the surface tray's placed
  keys are; a new device asks again. Every read and write is wrapped.

Why there is no decision row or scene marker:
- The scene already carries the answer's effect.
- A decision row needs an API change to `decidableObjects` / `patchProblem` and a run to hang on.
- A marker needs a scene-schema field and a capability (the M9-8 O4 question).

Old servers and capabilities:
- No new field or capability. A floor product is the existing surface ref.
- A floor zone is `design-zones-v1`, which the web declares (`editor.api.ts:293`).
- On an environment with `DESIGN_ZONES_ENABLED` off (live today), only the whole-floor question exists.

**Share view.**
- It renders the stored floor product and the zone finish. Stored zones always render, and zone products are on the share
  allow-list through `designZoneProductIds`. This is inferred from the gate comment and `designZones.ts`. `SharePage.tsx`
  itself was not read; Playwright confirms it (section 8).
- No question is shown there.
- A share **copy** of a design with a floor zone is refused while `DESIGN_ZONES_ENABLED` is off (`sharing.service.ts:269`).
  That is existing behaviour and matters only on test environments where the flag differs.

## 7. Copy, accessibility and phone layout

**Copy** (tr; en in `en.json`). The editor's *siz* form; plain words, no "zon".

| Key (`editor.floorQuestion.*`) | Turkish |
|---|---|
| `title` | Zemin ne? |
| `help` | Taramadan zeminin türü anlaşılamıyor. Seçerseniz katalogdan en yakın zemin konur. |
| `areaSalon` / `areaKitchen` | Salon tarafı / Mutfak tarafı |
| `twoAreas` | Mutfak tarafını ayrı sorduk. Sınırı kaydırabilirsiniz. |
| options | Parke · Seramik · Halı · Diğer |
| `answered` | Yanıtınız: {{type}} · {{product}} |
| `own` | Kendi seçiminiz: {{name}} |
| `changeAnyway` | Yine de değiştir |
| `keep` | Böyle kalsın |
| `narrow` / `widen` | Daralt / Genişlet |
| `kitchenArea` | Mutfak alanı |
| `single` | Tek zemin yap |
| `drawArea` | Alanı çiz |
| `sameBoth` | İki alan aynı: tek zemin |
| `noZones` | Mutfak için ayrı zemin bu ortamda seçilemiyor. |
| `fallback` | Ürün şu an yok; benzer bir doku kondu. |
| `applied` | Zemin değişti: {{product}} |

**Accessibility.**
- Each area is a `role="radiogroup"` labelled by its area title, with four `role="radio"` chips (`aria-checked` from the
  derived state).
- The stepper buttons carry `aria-label` with the new depth ("Mutfak alanı 1,5 m").
- The result line goes to the sheet's existing `role="status"` live region (`match-live`).
- Targets are ≥ 44 px (`min-h-11`, as the existing rows), and focus outlines are as in the sheet.

**Phone.**
- At the 33 % stop the row is one compact line (title + state) like the other compact rows (`isCompactRow`). Focus expands
  it.
- Chips wrap in one line of four at 360 px (short labels).
- The stepper and "Tek zemin yap" sit under the kitchen chips.
- The plan outline (3.2) is drawn only while the row is focused, the same rule as the existing row highlight.

## 8. Tests

- **Unit, `packages/scene-engine/src/floorQuestion.test.ts`:**
  - kitchen evidence on a fixture of the spike salon layout (hob, oven, dishwasher, fridge, 6 wall cabinets) → two areas,
    source `RUN`;
  - a room-zone `KITCHEN` → `ZONE`;
  - an L room with all evidence on one side → `REFLEX`;
  - one cabinet only → single area;
  - a kitchen covering ≥ 70 % → single area, Seramik first;
  - pieces under the area limits → single;
  - aisle stepper bounds;
  - polygon ≤ 32 vertices;
  - determinism;
  - `chooseFloorProduct`: lightness only for a single area, nearest `lStar`, ties to mid, next-member and fallback-key order;
  - `floorAnswerState` for each state, including that the CV2-19 default reads `open` and a `floorq-kitchen` zone reads
    per area.
- **API spec, `apps/api/src/catalog/floor-answer-products.spec.ts`:** each literal equals `surfaceProductIdOf(productKey)`,
  exists in w1b with the stated category and a FLOOR target, and is seeded.
  - No decision or room-match change, so `room-match-decisions.spec.ts` is unchanged.
- **Store, `editor.store` tests:**
  - `applyFloorAnswer`: one commit; one undo reverts floor and zone together;
  - it refuses a user-owned slot unless `force`, including a key-only library pick and a fallback-key write;
  - "Tek zemin yap" removes only `floorq-*`;
  - same product on both areas → no zone;
  - zones unavailable → no zone is ever written;
  - a user `FLOOR_ZONE` present → whole floor only;
  - a layer BLOCK → nothing written.
- **UI (vitest):** the shared row in both hosts; radiogroup semantics; `hasContent` with only the floor row; the entry chip
  count +1 while open; "Böyle kalsın" with storage throwing.
- **Playwright, `apps/web/e2e/floor-question.spec.ts`** (added to `testMatch` in `playwright.match.config.ts`, port 5674,
  mocked routes as in `match-review.spec.ts`), desktop and phone:
  - the spike-like salon: two areas; Parke on salon, Seramik on kitchen → plan and 3D show two finishes; "İşlemi geri al"
    restores both;
  - the stepper moves the kitchen edge;
  - `features.designZones: false` → one area and the `noZones` line;
  - a user floor product → "Kendi seçiminiz";
  - the floor-tab card on a design with no run;
  - the share view renders both finishes and no question.
- **Checks:** `pnpm -C packages/scene-engine test`, `pnpm -C apps/web test`, `pnpm -C apps/api test -- floor-answer`,
  `typecheck` and `lint` in all three, then the Playwright run. No DB writes. E2E only on 5674.

## 9. Implementation parts (one reviewable commit each)

1. **M9-9a** (scene-engine + API spec): `floorQuestion.ts` (evidence, areas, choice, state), the measured `lStar` literals,
   and `floor-answer-products.spec.ts`.
2. **M9-9b** (web store and actions): `applyFloorAnswer`, `floorSlotWritable`, the zone gate, member fetch and fallback.
3. **M9-9c** (web UI): the shared row component, the `MatchSheet` "Zemin" section with `hasContent`/chip count, the
   `FloorTab` card, the plan outline, copy tr/en, and Playwright.

Reviewers: code, web/editor, interior architect (members, aisle depth, kitchen rule), API (one spec file only). Privacy: no
new data. The answer is a finish in the design, and nothing about the room is stored.

## 10. Owner test step (Turkish)

**Prerequisite (not the owner's step).** The test API must run with `DESIGN_ZONES_ENABLED=true`; it defaults to false
(`apps/api/src/config/env.schema.ts:83`). With it off, step 2 shows a single area. The orchestrator arranges the flag on the
test environment with the window that owns that API. This window does not touch the running servers on
3500/5573/8085/8095.

1. Test hesabıyla salonu (mutfak dahil) tara, editörde aç.
2. "Taranan eşyalar"da (telefonda alttaki inceleme) "Zemin ne?" satırını bul: Salon tarafı ve Mutfak tarafı ayrı sorulmalı.
3. Salon için Parke, mutfak için Seramik seç. Salonda parke, mutfakta krem/bej seramik görünmeli.
4. "Daralt / Genişlet" ile mutfak sınırını kaydır; sınır doğru yere gelince bırak. "İşlemi geri al" iki zemini de eski
   haline getirmeli.
5. Oda panelinde "Zemin" sekmesini aç: aynı soru orada da cevaplı görünmeli.
6. Not al: sınır doğru mu (cm), ürün tonu yakın mı (1–5), ekran görüntüsü.

## 11. Open questions (recommended option first)

- **O1. Parke mid member.**
  - (a) `woodfloor051` Açık Doğal, which differs from the CV2-19 default so the answer is visible and derivable.
  - (b) Keep the CV2-19 laminate as Parke's member. That needs a stored marker (O2 b/c).
- **O2. Where the answer lives.**
  - (a) Derived from the scene, plus `localStorage` only for "Böyle kalsın".
  - (b) A decision row, with an API change to `decidableObjects` and a key outside the proposal.
  - (c) A scene marker under a capability (kot-plan/LV, same as M9-8 O4).
- **O3. Frame-shift lock from a floor zone** (`rooms.service.ts:486`).
  - (a) Accept it on test accounts; "Tek zemin yap" removes it. LV wires `shiftDesignZones` before live.
  - (b) Wait for `shiftDesignZones` before writing zones.
- **O4. Native capture review.**
  - (a) Not in v1. Later, a native "Zemin ne?" card stores a room hint that the editor pre-selects.
  - (b) Now. That means schema + API + an app build.
- **O5. Kitchen aisle depth.**
  - (a) 1.20 m from the counter front, adjustable 0.60–2.40 m.
  - (b) 0.90 m.
  - The owner's tape measure in his kitchen settles it.
- **O6. "Diğer".**
  - (a) Opens the floor catalogue for that area.
  - (b) Also offers Taş / Beton chips.
- **O7. Long-term colour match.**
  - (a) Keep the curated list until catalog-v2 adds a measured `swatchHex` to floor surface products, then nearest-by-L* over
    the listing.
  - (b) Curated list only.
- **O8. Entry chip count.**
  - (a) The open floor question adds 1, so a scan whose other rows are done still shows the chip.
  - (b) It does not count.

## 12. Touches other windows

- **kot-plan / LV (design layer owner):**
  - the question writes one `FLOOR_ZONE` (`floorq-kitchen`, reserved prefix `floorq-`) through the store's layer path;
  - test environments need `DESIGN_ZONES_ENABLED`;
  - the frame-shift lock and `shiftDesignZones` (O3);
  - the scene-marker option (O2 c).
- **catalog-v2:**
  - confirm the 9 members and their availability on live;
  - the `lStar` measurement if the textures are not local;
  - the pin spec next to `new-room-defaults.spec.ts`;
  - the later `swatchHex` (O7). The N4 gap list is unaffected.
- **roomplan:**
  - nothing in v1: the phone review is the web `MatchSheet` in the WebView;
  - O4 later;
  - P3-4 `room.zones` with `KITCHEN` from home capture becomes the best split source (3.1 rule 1).
