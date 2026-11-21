# M9-9 "Zemin ne?": the floor question (plan package N3 follow-up, owner question 9)

Status: **rev 2 (2026-11-21)**. It applies the architect review of rev 1 ("ready with changes", items R1–R16 below) and the
owner's answers to O1–O8 of the same day. Plan: `M9-NEXT-plan-2026-11-21.md` (gap row "Floor type, kitchen/salon split").
Owner decision: `M9-SAHIP-NOTLARI.md` question 9 (a). Colour input: `M9-8-scanned-surface-colours-spec.md` rev 1.1 (helper not
built yet).

**Owner decision (2026-11-21).**
- A short question "Zemin ne?" offers Parke / Seramik / Halıfleks / Diğer.
- It is asked on the review screen and in the editor.
- In an open-plan kitchen the two areas are asked separately.
- The answer brings the nearest catalogue floor product, with one "Geri al".
- Owner truth for his flat: parquet everywhere in the salon, cream ceramic in the kitchen.

**Owner answers to rev 1 (2026-11-21).**
- **O1 (b′).** The CV2-19 default laminate **is** Parke's member. Tapping Parke while the floor holds that default writes
  nothing and records "answered Parke" in `localStorage`, like `kept`.
- **"Halı" means wall-to-wall.** The chip is **"Halıfleks"**; rugs stay separate items. Its member is a plain mid-tone
  wall-to-wall carpet, not "Uzun Tüylü Halı".
- **O2 (a)** state from the scene plus `localStorage`.
- **O3 (a)** accept the room-edit lock on test accounts, and show a clear message.
- **O4 (a)** no native question in v1.
- **O5 (a)** aisle 1.20 m, adjustable 0.60–2.40 m.
- **O6 (a)** "Diğer" opens the floor tab.
- **O7 (a)** curated list until a measured swatch exists.
- **O8 (a)** an open floor question counts, through `counts.floor`.

**Summary.**
- The answer is a user tap, and the tap is a floor pick.
- It writes one priced catalogue product to `scene.floor`, plus, for an open-plan kitchen (part 9d), one `FLOOR_ZONE` that
  carries the kitchen's product.
- It is one commit, undone by one "Geri al".
- The product is the type's member from a short curated list (scene-engine literals, pinned by an API spec, as CV2-19 does).
  Lightness within a type is part 9e.
- State is derived from the scene plus a per-design `localStorage` note. There is no decision row, no schema field and no
  API, worker or mobile change.
- The question lives in the web match review sheet (which is also the phone's review sheet) and in the editor's floor tab,
  behind its own flag `VITE_FLOOR_QUESTION`.

## 0. Slicing

| Part | Content | Ships alone |
|---|---|---|
| **9a** | scene-engine `floorQuestion.ts`: member table, slot rules, state derivation; API pin spec | helpers only |
| **9b** | web store: `applyFloorAnswer`, refused-save repair for members, `localStorage` memory | no UI |
| **9c** | web UI, **whole floor only**: the shared row in `MatchSheet` and the floor tab, `counts.floor`, banner text, copy, the `ROOM_HAS_DESIGN_ZONES` message, Playwright | **yes** |
| 9d | kitchen area: evidence, polygon, `floorq-kitchen` zone, stepper, "Salonla aynı", zone repair, flag-off read-only row | later |
| 9e | lightness within a type: `lStar` measurement, light/dark members, the M9-8 floor Lab | later |

Sections 3 and 4.3 describe 9d and 9e, so the review covers the whole design. 9a–9c implement only what sections 2, 4.1–4.2,
5, 6 and 7 need for one area.

## 1. Verified facts (code, 2026-11-21, branch `feature/m9-2-home-detector`)

| Fact | Where |
|---|---|
| Decision rows accept only keys that are in the run's proposal, and an `answer` only when it is one of that entry's `question.options` (`patchProblem`). There is no key for the room or the floor. | `apps/api/src/capture/room-match/room-match-decisions.ts:65-118` |
| The curtain question (S1c) is a worker-emitted proposal entry. Its answer is stored with `ui().decide(...)` and changes nothing in the scene. | `apps/worker/src/room-match/proposal.ts:92, 209-215`; `apps/web/src/editor/match/matchActions.ts:201-210`; `matchPlan.ts:52` |
| `MatchSheet` shows rows only when `hasContent`. The entry chip hides when `off \|\| visible \|\| sheet === 'match' \|\| !hasContent`. The chip's number is `counts.open`, else `counts.unreviewed`. | `match/useMatchModel.ts:75`; `match/MatchEntryChip.tsx:17-19`; `sheets/MatchSheet.tsx:229` |
| One count definition serves the banner, the chip and the sheet (`matchCounts`). The banner's `ready` text depends on `objectRows` and `counts.surface`. The banner is `off` while the run status is `NONE`. | `match/useMatchModel.ts:11-40`; `match/MatchBanner.tsx:11-35, 66-69` |
| The phone review sheet (commit 1abddaa9) is `MatchSheet` at phone width, inside the app's WebView editor; the commit touches only `apps/web`. The native capture review is a pre-upload screen of cards with no catalogue. | `git show --stat 1abddaa9`; `apps/mobile/src/app/rooms/capture-review.tsx:13-24, 239-287` |
| The floor tab is `FloorTab`: a `SurfacePicker` (FLOOR, `hideLibrary`) plus swatches. A pick is one commit (`setFloor`). `openSheet('floor')` opens the room panel on that tab. | `apps/web/src/editor/sheets/StyleSheets.tsx:200-209, 1741-1760`; `editor.store.ts:6094`; `EditorShell.tsx:363` |
| CV2-19 first open replaces the untouched built-in floor `{key:'floor/oak-light'}` with `{key:'floor/oak-light', productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID}` (Lamine Görünüm Parke – Açık Meşe Tonu, `polyhaven:laminate-floor-02`) in one commit. | `editor.store.ts:6703-6724`; `usePlaceProduct.ts:136-160`; `packages/scene-engine/src/newRoomDefaults.ts:20-53` |
| Default product ids are scene-engine literals derived as `uuid5("surface:<productKey>:product")` and pinned by an API spec through `loadNamedSurfaceSet('w1b')` / `surfaceIds`. | `packages/catalog-manifest/src/new-room-defaults.ts:10-30`; `apps/api/src/catalog/new-room-defaults.spec.ts:35-58` |
| A refused save `SURFACE_PRODUCT_INVALID` (field FLOOR/WALL) calls `restoreBuiltinSurfaces(target)`. It swaps only `NEW_ROOM_SURFACE_PRODUCT_IDS` back to the built-in key, outside history, and retries once per target. | `apps/web/src/editor/EditorPage.tsx:181-186`; `editor.store.ts:6725-6740` |
| Floor surface products have no colour value: `SurfaceSpec.paintHex` is paint-only, and manifest records carry only colour slugs. "Yakın boya" (`nearestPaintProduct`) needs a hex per candidate, so it does not transfer. | `apps/web/src/editor/surfaceProducts.ts:7-23`; `packages/catalog-manifest/data/surface-set-cv216-w1b.json`; `packages/scene-engine/src/paintMatch.ts:133` |
| The w1b set holds 18 `parke`, 16 `fayans` (12 with FLOOR) and 8 `hali-kaplama` records. These are verified in the manifest, not in a database. | `surface-set-cv216-w1b.json` |
| Built-in floor keys: `oak-light`, `oak-dark`, `walnut`, `herringbone-oak`, `grey-laminate`, `white-tile`, `anthracite-tile`, `marble-white`, `concrete`, `carpet-beige`. | `apps/web/src/editor/materials.ts:60-140` |
| `FLOOR_ZONE`: `{id, name?, groupId?, kind, preset?, polygon 3..32, holes? ≤ 8, finish?, elevation?}`. A finish-only zone is not checked against raised areas. A product finish is allowed and priced on the zone's net area, and the base floor loses that area. | `packages/scene-schema/src/index.ts:1048-1084`; `packages/scene-engine/src/designZones.ts:385-410, 1032-1038`; `cost.ts:154, 230-254` |
| Adding or changing a zone needs `DESIGN_ZONES_ENABLED` (default false). Otherwise the save gets 422 `FEATURE_DISABLED`. **Removal and unchanged stored zones are accepted with the flag off.** The web reads `features.designZones` (`designZonesEnabled`) and declares `design-zones-v1`. Stored zones always render. | `apps/api/src/config/env.schema.ts:83`; `apps/api/src/rooms/designs.service.ts:1087-1104`; `editor.store.ts:441-442`; `editor.api.ts:293` |
| The layer write path snaps to 1 cm (`snapDesignZones`) and checks caps. `zoneSplit` is pure. | `apps/web/src/editor/designZones/designZoneActions.ts:60-80`; `packages/scene-engine/src/designZoneEdit.ts:95-120` |
| **A stored floor zone blocks a room frame shift.** `rooms.service.ts:488` calls `assertNoShiftingDesignZones`, which answers 409 `ROOM_HAS_DESIGN_ZONES` while any live design holds a FLOOR_ZONE, CEILING_PRESET, NEW_WALL or CEILING_OPENING (`:896-905`). `shiftDesignZones` exists in scene-engine (`designZones.ts:1120`) but is not wired. The web has no `apiErrors.ROOM_HAS_DESIGN_ZONES` text; `errorText` looks up `apiErrors.<code>`. | `apps/api/src/rooms/rooms.service.ts:486-488, 896-905`; `packages/scene-engine/src/designZones.ts:1120`; `apps/web/src/lib/errorText.ts:18-21` |
| P3-4 room zones (`room.zones`, `roomType` e.g. `KITCHEN`) are confirmed facts. `reflexCuts` / `zonesFromCut` / `validateZones` are pure. The web does not read `room.zones`. | `packages/scene-schema/src/index.ts:481-494, 518`; `packages/scene-engine/src/zones.ts:14-28, 250-345` |
| `scanBoxes(room, boxes, labels, options)` classifies by `box.category` when `labels` is empty (`KINDS`, `:24-41`). It attaches wall-standing boxes with `wall`, `a..b` and the box, and marks `evidence: true` for base/wall/tall cabinets, oven, range, dishwasher and fridge (`:189`). Attached `storage` boxes have `evidence: false`. Sinks go to `sinks`. Hob/microwave (`noTemplate`) and island/bar counter go to `unmatched` with **no wall fit** (`:181-184, 200-203`). `bestWall` is module-private (`:100`). | `packages/scene-engine/src/kitchenFromScan/scan.ts` |
| The worker's kitchen rule: `kitchen.*_cabinet`, or `storage.cabinet` within `ADJACENT_GAP_M = 0.15` of an appliance (`footprintGap`). | `apps/worker/src/room-match/core/objects.ts:14-16, 172-184` |
| Home rooms are `RoomSource.CAPTURE` (same `createCaptureInTx`) with a SIZE match run and no colours. | `apps/api/src/rooms/rooms.service.ts:317, 359`; `apps/api/src/homes/capture/home-capture.service.ts:80-82, 134`; `apps/mobile/src/capture/homeUploader.ts:706` |
| Editor copy uses *siz* ("Yanıtınız: {{answer}}", "Evet derseniz cevabınız kaydedilir"). | `apps/web/src/i18n/locales/tr.json` `editor.match.*` |
| Playwright for the match sheet: `apps/web/playwright.match.config.ts`, port 5674, `testMatch` list. | config lines 9-13 |

**Definition.** `visibleCapturedObjects(room, scene)` is `room.capturedObjects` with `visible !== false` and no
`scene.capturedEdits` entry with `hidden` for that id. Hidden boxes are never evidence.

## 2. Where the question lives

- **Hosts.** The web `MatchSheet` and the editor floor tab render **one shared component** (`FloorQuestionRow`) on the same
  derived state. Answering in one shows as answered in the other.
- **Native capture review: not in v1** (O4 a). It would need a room-level field, schema + API + an app build, and a floor
  finish is a design choice.
- **Gate (R15).** `VITE_FLOOR_QUESTION === '1'`, read in both hosts (`floorQuestionEnabled()` in `floorQuestion.ts` on web),
  plus `room.source === 'CAPTURE'`, a loaded scene, and not read-only.
  - It is independent of `VITE_ROOM_MATCH`: the floor tab shows the card even when the matcher is off.
  - The match sheet itself needs `VITE_ROOM_MATCH`.
  - It never shows in the share view, or for templates and configurator rooms.
- **In `MatchSheet` (R9).** A "Zemin" section at the end of the panel.
  - It shows in every run state that renders the sheet, including `QUEUED` / `RUNNING` and a proposal with no rows: it sits
    outside the `hasContent` branch, next to the running/empty line.
  - The empty text "Şu an incelenecek öneri yok." is suppressed while the floor row shows.
  - `hasContent` includes the floor row, so the chip shows for a run whose rows are all done but whose floor is open.
- **One number (R9).**
  - `matchCounts` gains `floor` (0 or 1), and `open` includes it.
  - The banner, the chip and the sheet summary all read `counts.open`.
  - When only the floor is open (`counts.open === counts.floor`), the banner's `ready` text is its own: "Zemin türünü
    seçebilirsiniz".
  - The floor never counts for AUTO apply or `isFreshDesign`.
  - With no run (status `NONE`) the banner and the chip are off. The floor tab is then the only host.
- **"Diğer" (R12).** It opens the floor tab (`openSheet('floor')`) with an area context. In v1 that is the whole floor; 9d
  adds a kitchen context for the zone's finish. No `SurfacePicker` is mounted inside `MatchSheet`. In the floor tab itself,
  "Diğer" scrolls to and focuses the picker below the card.

## 3. Areas: one floor or two (part 9d)

### 3.1 Derivation order

1. **A stored `floorq-kitchen` zone wins (R3).** If the design holds it, the kitchen area **is** that zone. No other rule
   runs: no re-detection, no reflex cut, no new strip.
2. **A confirmed room zone.** `room.zones` entry with `roomType: 'KITCHEN'`. Not adjustable here.
3. **An L-shaped room.** A `reflexCuts` cut whose one side holds the centres of all evidence boxes and the other none, with
   a kitchen side ≤ 60 % of the floor. Adjustable.
4. **A run strip.** Per wall span (below), a rectangle along the wall from `a − 0.10` to `b + 0.10`, deep as the deepest box
   of that wall (≥ 0.60) plus the aisle (`KITCHEN_AISLE_M = 1.20`, 0.60–2.40). An island is its footprint grown by the aisle
   on every side. Union, intersect with the floor, keep the largest piece. Adjustable.

**Kitchen evidence (R2):**
- Input: `scanBoxes(room, visibleCapturedObjects, new Map(), DEFAULT_KITCHEN_SCAN_OPTIONS)`.
- **Dedupe first.** A RoomPlan box and a detector box (`source: 'DETECTOR'`) of the same kind whose footprints overlap
  ≥ 50 % of the smaller one count once; the RoomPlan box is kept. This happens before any count.
- **Wall spans:**
  - `attached` boxes with `evidence: true`;
  - `sinks`;
  - attached `storage` boxes on the same wall within 0.15 m (gap along the wall) of an evidence box. This is the worker's
    `kitchenCandidates` rule, so the two never disagree on a run.
  - **`appliances.hob`** gets a wall span through `bestWall`, which this part exports from `scan.ts`, when the same
    attachment test as a base box passes.
- **Free footprints:** island and bar-counter boxes from `unmatched`.
- **Required:** ≥ 2 kitchen boxes after dedupe, at least one of oven / range / hob / dishwasher / sink.
- **Fixtures:** a RoomPlan-only salon (no detector boxes; cabinets as `storage.cabinet` next to an oven) must give two
  areas.

**Polygon rules (R13):**
- Holes of the floor (structures) that fall inside the kitchen piece are kept as `holes` (≤ 8; more → refuse the split).
- The piece is simplified to ≤ 32 vertices and snapped to 1 cm.
- After simplify and snap it must pass `ringInsideRoom` against the floor, or the split is refused.
- Raised areas are subtracted from the piece **before** the `DESIGN_ZONE_SPANS_LEVELS` check. A piece that still spans
  levels is refused.

**Single area:**
- no evidence;
- the piece is under 2 m², or the remainder is under 4 m²;
- the kitchen covers ≥ 70 % of the floor (a kitchen room; Seramik is listed first).

### 3.2 Answers per area (R1, R11)

- **The kitchen stays `open` until** one of these:
  - its zone is written (by a kitchen answer);
  - the user taps **"Salonla aynı"** (`localStorage` `m9.floorq.<designId>.kitchen = 'same'`);
  - the user taps **"Böyle kalsın"**.
- Answering the salon never closes the kitchen.
- There is no "İkisini de uygula": each area is answered by its own tap, one commit each.
- If both areas would hold the same product, no zone is written and the kitchen reads `same`.

### 3.3 Moving the split (R4, R5)

- The stepper ("Mutfak alanı: Daralt · Genişlet") shows **only after the kitchen answer**, so no commit happens before
  the answer.
- **Inferring the step.** It recomputes the candidate polygons for every aisle step (0.60–2.40 by 0.30; reflex offsets by
  0.30). It matches the stored zone polygon to one of them within 1 cm per vertex. The match is the current step.
- **No match** (the zone was hand-edited in "Bölgeler", or comes from a room zone): the stepper hides. Only "Tek zemin yap"
  and, with the zone editor on, "Alanı çiz" remain.
- **One undo.** While the answer's result line is live (`result.scene === scene`), a step **amends that history entry**
  (`commit(..., { amendLast: true })`, a new commit option). One "Geri al" then reverts the answer and all its steps.
- After the result line is gone (another edit), a step is its own commit.

### 3.4 Zones unavailable (R6)

- **No stored zone, and the flag is off or the capability is missing:** whole floor only. The hint "Mutfak için ayrı zemin bu
  ortamda seçilemiyor." shows when evidence exists.
- **A stored `floorq-kitchen` zone with the flag off:** the kitchen row is read-only. It shows its answer and offers only
  **"Tek zemin yap"**, because removal is accepted with the flag off. The chips and the stepper are hidden.
- **Existing user `FLOOR_ZONE` (not `floorq-*`):** whole floor only.
- **Layer BLOCK** on write: nothing is written, and the row says why.

### 3.5 Room-edit lock (O3 a, R8)

- A stored floor zone makes a room PATCH that shifts the frame fail with 409 `ROOM_HAS_DESIGN_ZONES`
  (`rooms.service.ts:488, 896-905`).
- v1 adds `apiErrors.ROOM_HAS_DESIGN_ZONES` (tr/en) in **9c**, since `errorText` is generic:
  "Bu odanın bir tasarımında ayrı zemin alanı var. Oda şeklini değiştirmeden önce o alanı kaldırın (Zemin ne? → Tek zemin
  yap)."
- LV wires `shiftDesignZones` (`designZones.ts:1120`) before live.

## 4. Product choice

### 4.1 The member table (v1: one member per type)

`FLOOR_ANSWER_MEMBERS` in `packages/scene-engine/src/floorQuestion.ts`. Each member is `{ type, productId, productKey,
categorySlug, key }`; `key` is the fallback built-in, stored next to the product as a picker pick does.

| Type (chip) | Member | productId | Fallback key |
|---|---|---|---|
| `PARQUET` (Parke) | `polyhaven:laminate-floor-02` Lamine Görünüm Parke – Açık Meşe Tonu (**the CV2-19 default**, O1 b′) | `cf98bd48-181e-5328-85e8-e6d207f7cbc8` | `floor/oak-light` |
| `CERAMIC` (Seramik) | `polyhaven:floor-tiles-08` Porselen Karo 60×60 – Bej | `acb41f5d-7e67-5b18-bced-9a8b4a04ad12` | `floor/white-tile` |
| `CARPET` (Halıfleks) | `ambientcg:carpet016` Yün Görünüm Halı – Krem (plain wall-to-wall; not Uzun Tüylü) | `c9683529-2294-5db0-9ca6-c8cc9a60584d` | `floor/carpet-beige` |
| `OTHER` (Diğer) | none: opens the floor tab | — | — |

- The ids were computed as `uuid5("surface:<productKey>:product")` over the seed namespace. The check: the laminate gives
  the known `DEFAULT_FLOOR_SURFACE_PRODUCT_ID`.
- `apps/api/src/catalog/floor-answer-products.spec.ts` pins every member:
  - `surfaceIds(record).productId`;
  - the w1b category (`parke` / `fayans` / `hali-kaplama`);
  - a FLOOR target;
  - the Parke member equals `DEFAULT_FLOOR_SURFACE`.
- **Halıfleks member.** The w1b carpets that are plain are Krem (carpet016), Bukle Kiremit and Bukle Saks. Only Krem is
  neutral, and it is light-mid rather than mid. A truly mid neutral plain carpet is a catalog-v2 gap (section 12).

### 4.2 The choice rule (v1)

- The member of the tapped type.
- **Availability:** the member is fetched with `fetchProductsBatch` on mount and is usable as in `usableSurfaceDefault`
  (`apps/web/src/editor/newRoomDefaults.ts:59`): available, `kind: 'SURFACE'`, FLOOR target.
  - Usable → write `{ key: member.key, productId }`.
  - Unusable, or the fetch failed → write `{ key: member.key }` alone, with the row line "Ürün şu an yok; benzer bir doku
    kondu."
- **Parke on the default (O1 b′):** if the slot already equals `{ key: 'floor/oak-light', productId: <default> }`, or the
  built-in `{ key: 'floor/oak-light' }` when the product is unusable, nothing is committed. Only the memory records
  `answered:PARQUET`.
- **No colour:** never a `colorHex`, so `MATERIAL_COLOR_ENABLED` is not involved.

### 4.3 Lightness within a type (part 9e)

- Light/dark members are added, and their `lStar` is measured from the colour texture (linear mean → L*) by a read-only
  script.
- **Interface requirement on M9-8a:** it returns the corrected `floor.lab` even when the class is `unreliable`.
- Lightness is used only for a single-area floor with a grounded sample (≥ 2 coloured walls), using L* only; the nearest
  `lStar` wins, and ties go to the mid member.
- Two areas, home rooms and rooms with no sample keep the mid member.

## 5. Commits, undo and interplay with CV2-19 and M9-8

- **Never automatic.** CV2-19 (and M9-8 when built) keep their first-open commit. The answer is a later tap and makes its own
  commit with its own "Geri al".
- **Store action** `applyFloorAnswer({ type, product, force? })`:
  - **one** `commit()` writing `scene.floor`;
  - `addProducts([product])` when a product is used;
  - returns `{ status: 'applied' | 'unchanged' | 'own' | 'none', scene? }`;
  - `'own'` means the slot is user-owned and `force` was not given: nothing is written.
- **Writable slot** (`floorSlotWritable(ref)`):
  - **default-like**: `{key:'floor/oak-light'}` with no product and no colour, or `{key:'floor/oak-light', productId:
    DEFAULT_FLOOR}` (CV2-19);
  - **answer-owned**: `productId` is a member's id. **Product ids only**: a key-only ref other than the built-in is never
    answer-owned;
  - M9-8's floor plan ref, once M9-8 ships.
- **User-owned** (anything else: another product, another key, a colour): the row reads "Kendi seçiminiz: <name>". The chips
  appear only after "Yine de değiştir", whose tap passes `force`.
- **Undo.** Both hosts show the row's own status line with "Geri al", valid while the scene is still the answered one (the
  `undoAutoApply` guard, `matchActions.ts:188-196`). Implementation note (9c): the sheet's shared result line is not used,
  because the floor row also renders outside the sheet's rows branch (section 2).
- **Refused save (R7).** `restoreBuiltinSurfaces('FLOOR')` also repairs a floor whose `productId` is a member. It is
  restored to `{ key: member.key }`, outside history, as today. 9d extends the repair to zone finishes named by
  `details.zoneId`.
- **AUTO and `isFreshDesign`** ignore surfaces (`matchPlan.ts:39`; `isFreshScene` reads items and `capturedEdits` only).

## 6. State and persistence (O2 a)

**Memory.**
- Key: `localStorage` `m9.floorq.<designId>.<area>`, with area `floor` (9d adds `kitchen`).
- Values:
  - `answered:<TYPE>`, written on every answer, including an unchanged Parke;
  - `kept` ("Böyle kalsın");
  - for the kitchen only (9d), `same`.
- Every read and write is wrapped in `try/catch`, and a failing storage means "no memory".
- A small zustand store mirrors it, so both hosts re-render together.

**Derived state** (`floorAnswerState(ref, memory)`, pure, scene-engine):

| Slot | Memory | State |
|---|---|---|
| `productId` = a member other than the default | any | `answered {type}` (also when the product was delisted since, R7) |
| `productId` = the default (Parke member) | `answered:PARQUET` | `answered PARQUET` |
| `productId` = the default | other or none | `open` (or `kept` when `kept`) |
| `{key:'floor/oak-light'}`, no product or colour | `answered:PARQUET` | `answered PARQUET` (fallback write) |
| key-only `= member(T).key`, no product or colour | `answered:T` | `answered T` (fallback write) |
| default-like | `kept` | `kept` |
| default-like | none, or a stale `answered:T` | `open` |
| anything else | any | `own {ref}` |

Consequences:
- An undo of a Ceramic answer leaves the memory at `answered:CERAMIC`. The slot holds the default product, which reads
  `open`, so undo needs no memory write.
- On another device a Parke-on-default answer reads `open` again. This is accepted.

**Old servers and capabilities.**
- v1 adds no field and no capability. A floor product is the existing surface ref.
- 9d's zone is `design-zones-v1` (declared by the web).

**Share view.**
- `SharePage.tsx` was not read for rev 2. The implementation reads it before writing Playwright.
- The share view renders stored refs. No question is shown there (gate: not read-only).

## 7. Copy, accessibility and phone layout

**Copy** (`editor.floorQuestion.*`; tr, with en mirrored). *Siz* form, plain words.

| Key | Turkish |
|---|---|
| `title` | Zemin ne? |
| `help` | Taramadan zeminin türü anlaşılamıyor. Seçerseniz katalogdan en yakın zemin konur. |
| `type.PARQUET` / `CERAMIC` / `CARPET` / `OTHER` | Parke / Seramik / Halıfleks / Diğer |
| `answered` | Yanıtınız: {{type}} |
| `answeredProduct` | Yanıtınız: {{type}} · {{product}} |
| `own` | Kendi seçiminiz: {{name}} |
| `changeAnyway` | Yine de değiştir |
| `change` | Yanıtı değiştir |
| `keep` | Böyle kalsın |
| `kept` | Zemin böyle kalacak. |
| `fallback` | Ürün şu an yok; benzer bir doku kondu. |
| `applied` | Zemin değişti: {{product}} |
| `unchanged` | Zemin zaten parke; yanıtınız not edildi. ("not edildi": the memory lives only in this browser) |
| `unchangedType` | Yanıtınız zaten {{type}}. (re-tapping a pressed Seramik or Halıfleks) |
| `undo` | Geri al |
| `areaSalon` / `areaKitchen` / `sameAsSalon` / `kitchenArea` / `narrow` / `widen` / `single` / `drawArea` / `noZones` (9d) | Salon tarafı / Mutfak tarafı / Salonla aynı / Mutfak alanı / Daralt / Genişlet / Tek zemin yap / Alanı çiz / Mutfak için ayrı zemin bu ortamda seçilemiyor. |
| `editor.match.readyFloor` (banner) | Zemin türünü seçebilirsiniz |
| `apiErrors.ROOM_HAS_DESIGN_ZONES` | Bu odanın bir tasarımında ayrı zemin, tavan ya da duvar alanı var; oda şekli bu yüzden değiştirilemiyor. Önce o alanları tasarımdan kaldır. (Implementation note: the 409 covers every frame-shift zone kind, and `apiErrors` uses the *sen* form.) |

**Accessibility (R10).**
- Each area's chips are a `role="group"` labelled by the area title ("Zemin ne?" for the whole floor). Each chip is a
  `<button aria-pressed>`, pressed for the answered type.
- They are buttons, not radios, so **arrow keys never commit**. Tab moves between chips, and Enter or Space answers.
- **Focus rules:**
  - after an answer, focus stays on the pressed chip;
  - the result text goes to the host's live region (`match-live` in the sheet, the card's own `role="status"`);
  - "Yine de değiştir" moves focus to the first chip;
  - "Geri al" keeps focus on itself until it disappears, then returns it to the chip group.
- Targets are ≥ 44 px (`min-h-11`).

**Phone.**
- At 360 px the four chips wrap 2×2: `grid grid-cols-2` below 400 px, one row of four above.
- At the 33 % sheet stop the row stays compact (title + state).

## 8. Tests (R16)

**9a, `packages/scene-engine/src/floorQuestion.test.ts`:**
- member table shape, and ids unique;
- `floorSlotWritable` for each case;
- `floorAnswerState` for every row of the section 6 table, including a delisted member (state by id only) and a stale
  memory.

**9a, `apps/api/src/catalog/floor-answer-products.spec.ts`:** each member against `surfaceIds`, w1b category, FLOOR target;
the Parke member equals the CV2-19 default.

**9b, store tests:**
- one commit and one undo;
- Parke on the default → `unchanged`, no history entry;
- `own` without force, and with force;
- the fallback key when unusable;
- `restoreBuiltinSurfaces('FLOOR')` repairs a member to its key;
- memory: reload (a new store reads `localStorage`), and storage throwing.

**9c, UI (vitest):**
- the row in both hosts;
- chips are a group of `aria-pressed` buttons, and arrow keys do not commit;
- `counts.floor` in banner, chip and summary (one number);
- the banner's `readyFloor` text when only the floor is open;
- the floor row during `RUNNING`;
- "Diğer" opens the floor tab;
- the flag off → nothing renders;
- the `ROOM_HAS_DESIGN_ZONES` text through `errorText`.

**9c, Playwright** `apps/web/e2e/floor-question.spec.ts`, desktop and phone (360 px). Implementation note: it runs from its own
config `apps/web/playwright.floor.config.ts`, a copy of the match config on the same port 5674 with `VITE_FLOOR_QUESTION=1`. It
is not added to the match config's `testMatch`, so the match specs keep their counts with the flag off. Covered:
- Seramik in the sheet → the floor product changes, and "İşlemi geri al" restores the default;
- Parke on the default → no change, answered;
- a user floor product → "Kendi seçiminiz";
- the floor-tab card without a run;
- reload keeps the answer;
- 2×2 chips at 360 px.

**9d (later):**
- RoomPlan-only fixture, duplicate boxes, hob span, storage joiner;
- stored zone wins;
- stepper inference after reload, and hidden on a hand edit;
- undo after a step;
- flag-off read-only zone;
- kitchen open after the salon answer;
- the 409 message;
- zone repair.

**Checks:**
- the touched suites;
- the full web vitest (`PERF_BUDGET_SCALE=5 --maxWorkers=3`; `useCookieSlots` and `FloorPlanView.stairs` are known flaky
  under load, so rerun them alone);
- scene-engine tests, the API unit pin spec;
- `typecheck` and `lint`;
- Playwright on 5674.

## 9. Owner test step (Turkish, for 9c)

**Ön koşul:** web derlemesinde `VITE_FLOOR_QUESTION=1` (ve sheet için `VITE_ROOM_MATCH=1`).
1. Test hesabıyla bir odayı tara, editörde aç.
2. "Taranan eşyalar"ın sonunda (telefonda alttaki inceleme) "Zemin ne?" satırını bul.
3. Seramik'e dokun: zemin bej porselen olmalı. "İşlemi geri al" eski parkeye döndürmeli.
4. Parke'ye dokun: zemin değişmemeli, "Yanıtınız: Parke" yazmalı.
5. Oda paneli → Zemin: aynı soru orada da cevaplı görünmeli. Sayfayı yenile, cevap durmalı.
6. Not al: soru anlaşılır mı, ürünler doğru tür mü (1–5), ekran görüntüsü.

## 10. Open questions (after the owner's answers)

- **Q1. Halıfleks member.** Accept `carpet016` Krem (light-mid, plain) until catalog-v2 adds a mid neutral plain
  wall-to-wall carpet. Recommended: yes.
- **Q2. Kitchen dedupe threshold** (≥ 50 % footprint overlap, same kind). Recommended as stated; to confirm on the owner's
  scans in 9d.

## 11. Review items applied (R1–R16)

| Item | Section |
|---|---|
| R1 kitchen open until zone / "Salonla aynı" / "Böyle kalsın" | 3.2 |
| R2 storage joiner, hob span, dedupe, RoomPlan-only fixture | 3.1 |
| R3 stored zone wins | 3.1 |
| R4 stepper inference and hiding, no commit before the answer | 3.3 |
| R5 steps amend the answer's history entry | 3.3 |
| R6 flag off with a stored zone → read-only | 3.4 |
| R7 refused-save repair for members (zones in 9d); a delisted member keeps its type | 5, 6 |
| R8 `ROOM_HAS_DESIGN_ZONES` copy and test | 3.5, 7, 8 |
| R9 `counts.floor`, banner text, one number, floor row while running | 2 |
| R10 group + `aria-pressed`, focus, 2×2 | 7 |
| R11 no "İkisini de uygula" | 3.2 |
| R12 "Diğer" opens the floor tab | 2 |
| R13 holes, `ringInsideRoom` after snap, raised areas clipped | 3.1 |
| R14 lightness to 9e | 4.3 |
| R15 `VITE_FLOOR_QUESTION` | 2 |
| R16 tests | 8 |

Citation fixes:
- `MatchEntryChip.tsx:17-19`;
- `designs.service.ts:1087-1104`;
- `rooms.service.ts:488` (call) and `:896-905` (assert);
- `shiftDesignZones` exists at `designZones.ts:1120` but is unwired;
- `visibleCapturedObjects` is defined (section 1).

## 12. Touches other windows

- **kot-plan / LV:**
  - 9d writes one `FLOOR_ZONE` with the reserved prefix `floorq-` (`floorq-kitchen`) and needs `DESIGN_ZONES_ENABLED` on
    test environments;
  - the room-edit lock (`ROOM_HAS_DESIGN_ZONES`) stays until `shiftDesignZones` is wired;
  - the new `commit` option `amendLast` (9d) touches the shared store.
- **catalog-v2:**
  - confirm the three members and their availability on live;
  - a mid neutral plain wall-to-wall carpet is a gap;
  - 9e needs light/dark members and the `lStar` measurement, or a measured `swatchHex` (O7).
- **roomplan:**
  - nothing in v1;
  - a native question is later (O4);
  - P3-4 `room.zones` `KITCHEN` from home capture is a split source (3.1 rule 2).

## 13. Code review of 9a–9c (2026-11-21), applied in 9c-fix

- **H1.** An answered floor may hold a member's key alone, after a fallback write or a refused-save repair. The slot rule does
  not count that key as writable, so the answering row now passes `force` for an `answered` state too.
  - An `own` or `none` outcome is never swallowed: the own line and "Yine de değiştir" show again.
- **H2.** "Yine de değiştir" is granted for one floor ref only (`grantedFor === scene.floor`). Any other floor change takes
  the grant back, and so does an undo, a redo or a pick in the catalogue. The row's result line clears when the floor changes
  outside its own answer. Undo no longer re-opens the chips.
- **M1.** Re-tapping a pressed type says "Yanıtınız zaten {{type}}."; the "zaten parke" text is used for Parke only.
- **M2.** `applyFloorAnswer` has a `{ status: 'none' }` fallback in the store's read-only / AI-lock guard, and the row handles
  it.
- **M3.** With the floor and other open rows, the banner uses the general `editor.match.ready` text with the shared count.
- **L2.** A free-colour floor is named "Serbest renk #hex" in the own line.
- **L6.** A web test pins every member key against `FLOOR_MATERIALS`.
- **L7.** Added tests:
  - one number with rows and the floor, including the sheet summary;
  - QUEUED;
  - undo and redo.
  - The vacuous arrow-key test is dropped: native buttons carry the semantics.
- **L3, L4, L5, L8:** noted from the review record, with no code change in 9c. They are carried to 9d/9e review.


## 14. 9d as built and its review (2026-11-21)

- **Hallway rule (review H1).** `kitchenHall`: the floor-reaching WALL structures `W` (no columns); the default candidate minus `W` grown by
  0.25 m falls into parts; parts holding a kitchen box centre or footprint are the kitchen; what they reach again (grown back 0.25 m, inside
  the candidate) is kept; every other part ≥ 0.5 m² is the hall `E`, cut from **every** step (fixed from the default step). Divergence from the
  review's formula: the wall's own footprint is not added back (`∪ W`), so the piece ends flat at the wall's face; with it, the wall ends next
  to the salons' skewed room edges folded under the 1 cm snap. A doorway wider than 0.5 m keeps the hall (documented limit).
- **Owner's salons (offline, read-only):** salon 1 9.25 m² (18.5 %), salon 2 9.48 m² (18.9 %), both L-cut; every step accepted by the layer and
  found again after the save's snap.
- **Steps** are strictly larger (Genişlet) or smaller (Daralt) outward from the default; a saturated step is dropped.
- **UI (M2–M4, L8–L10, L12):** "Mutfak alanı: 9,3 m² · Daralt · Genişlet"; every step announces the area (an amended step after the answer's
  text); a refused picker pick for the kitchen says why; one module cache for the derivation shared by every host, and the plan outline reads
  it only while a kitchen row is on screen; a designed rise is not a user floor zone; the zone name comes from the locale; the stepper hands
  the focus to the other button at its end; a 360 px check for the kitchen row; `amendLast` clears `future` and redo works after the undo.
- **Other 9d choices:** storage joiner by gap along the same wall to any kitchen box (the worker: 2D gap to appliances); run join gap 0.60 m;
  reflex offsets ±0.90 m; a 2 cm opening and an edge-aware 1 cm snap; a refused reflex piece falls through to the strip; a room zone needs no
  evidence; a podium inside the piece is a hole; "Salonla aynı" is a fifth chip; `commit({ amendLast })` is a new option of the shared store.
- Review items 6, 7 and 11 are to be recorded here with the reviewer's wording.
