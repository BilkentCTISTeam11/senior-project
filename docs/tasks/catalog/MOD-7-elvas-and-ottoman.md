# MOD-7 — Elvas series and free modules (ottoman / footrest)

Status: rev 3 (2026-11-11): architect review applied; owner answers in §5a; 7a-1 a5eb598a, 7a-2 89bc18a7 + 0a1f525c.
Branch: `feature/mod-elvas-ottoman` (local, on top of `fix/mod-findings`; rebased on `origin/main` once PR #117 merges).
Owner go: roadmap "Bagley live (MOD-5) → Elvas + ottoman → modular storage (shelves / TV units)" accepted 2026-11-11
(relayed by Dilara).

## 0. Facts
- **Elvas in the live catalogue (MOD-0 survey):** 4 `moduler-kanepe` products, all armless, **one colour per module type**:
  `seat` beige 93×100, `seat` polka-dot 93×100 (Δ 0.5 cm, inside the 1 cm tolerance), `chaise` lime 93×145 (open both
  sides), `narrow-seat` grey 70×100 (membership unconfirmed). MOD-0 test G joins them cleanly; there is no arm unit.
- **Elvas footrest:** "Alkove Elvas – Grand module repose-pieds …, 93 × 93 cm, Turquoise" (ABO B07SGZNFWT, ext
  0.93 × 0.33 × 0.93 m), approved in the owner's catalogue review under category **`kanepe`**. Live status unverified.
  Mapping requires the product to be in the system's category subtree (`modular-systems.service.ts:532`), so in `kanepe`
  it cannot be mapped (Q4).
- **Bagley has no ottoman** (the Stone & Beam ottomans are other series).
- **Already in the code:** `moduleType 'OTTOMAN'` + `free: true` (schema; admin sets `free` for OTTOMAN,
  `admin/modular.logic.ts:217`); `defaultConnectors('OTTOMAN')` = `[]` (`compositions.ts:50`); the configurator picker
  skips free modules (`configurator/modular.logic.ts:191`); presets with a free module fail `preset-layout`; group swatches
  with no mapped module in the draft are already disabled (`swatchEnabled`, `ModularConfigurator.tsx:188-191`); the finish
  fallback (group finish, else the module's first mapped one) exists (`finishFor`). Nothing outside test kits is
  Bagley-specific; by-product / by-slug / public view work for any ACTIVE system.

## 1. Scope
- **7a — Elvas** as a second ACTIVE system: one rule change + local authoring. Live authoring is the catalog-v2 window's job
  after MOD-5.
- **7b — free modules:** an OTTOMAN member placed by a pose, travelling, pricing and counting with its group.
- **Out:** U shapes, reorder in the middle, mirror, series card collapse, Bagley ottomans, modular storage.

## 2. Part 7a — Elvas
### 2.1 7a-1 `rules.openEnd: 'ALLOW'` (code)
The open-end issue is raised only in `catalogueRaw` (`compositions.ts:1070-1079`) with its severity set in
`compositionReport` (`:1218`); API (`assertCompositions` / `evaluate`) and web share it.
- Schema enum `modular.ts:119`: `'WARN' | 'BLOCK' | 'ALLOW'`; default unchanged. No `payloadVersion` bump (old rows parse).
- Engine: skip the push at `:1079` when ALLOW; widen the map type at `:1150`.
- Admin: type `admin/modular.logic.ts:15`, Kurallar select `ModulesTab.tsx:509` (+ tr/en "Uyarma (kolsuz seri)").
- API DTO text `modular-systems.dto.ts:35`, regenerate OpenAPI / api-client.
- **Rollback note:** an older API drops an ALLOW revision via `modularCatalogOf`'s `onDropped`; its compositions become
  `SYSTEM_UNKNOWN`. Do not author ALLOW on live before this ships.
- Tests: ALLOW → no issue; WARN/BLOCK unchanged; admin select round-trip.

### 2.2 7a-2 the partial-finish notice (UX, small)
For Elvas every group-finish swap reports "N modülde yok", because each module exists in one colour only. Change: do not
count a skipped module whose definition has exactly **one** mapped finish (it never could follow the group); the notice
stays for modules that have other finishes but not this one. Applies to every system. Tests in the configurator.

### 2.2b 7a-4 preset coverage for single-colour series (found while authoring Elvas)
The ACTIVE precondition (`uncoveredPresets`, MOD-1b §4) required every preset module to be mapped in the **default
(first) finish**. Elvas maps each module in one colour only (chaise lime, corner navy), so `sezlonglu`, `genis` and `l-sag`
failed `coverage:` and the system could not be activated. Changed: a preset is covered when every chain module is mapped
in **at least one** finish — the engine already builds such a module in its first mapped finish (`finishFor`), and the owner
accepted mixed colours (Q5). Bagley is unaffected (every module is mapped in Dove). E2E test added.

### 2.2c 7a-5 wall clearance for the footprint tolerance (found while placing Elvas)
**Bug.** A mapped product may be up to 1 cm wider/deeper than its module's nominal footprint (`FOOTPRINT_TOLERANCE`, MOD-1b
§4); the live Elvas beige seat is 93.5 cm on a 93 cm module. Every group placement step (`clampComposition`'s wall snap and
room clamp, `findCompositionSpot`, the free-member drag `moveFreeMember`) works on the **module** footprints, but
`validateScene` checks `ROOM_BOUNDARY` on the **product** size. A group snapped flush to a wall therefore pokes up to 5 mm
through it → BLOCK, and the save is refused ("Bu eşyanın bir kısmı odanın dışında"). Reproduced in Node with the saved test
design: Üçlü + footrest snapped into the room corner, seat product 2.5 mm past the x = 0 wall.

**Fix (engine, `compositions.ts`).** New `MODULAR_WALL_CLEARANCE = MODULAR_FOOTPRINT_TOLERANCE / 2` (= 5 mm; a shared
`MODULAR_FOOTPRINT_TOLERANCE = 0.01` exported from the engine, and the API's `FOOTPRINT_TOLERANCE` defined from it). A
member product is centred on its module, so it reaches at most this far past the module footprint on each side.
- `clampComposition`: the snap/clamp rectangle is the group's bounding rectangle **grown by the clearance on every side**; the
  group ends 5 mm off a snapped wall. Fallback: when the grown rectangle does not fit the room, the plain rectangle is used
  (a group that exactly fits a niche behaves as before; validation then reports any product overhang, as today).
- `findCompositionSpot`: the room-inside test uses the grown rectangle.
- `moveFreeMember` (web): the member's inside test and wall stop use its box grown by the clearance.
- Not changed: validation (still exact), `layoutComposition`, stored designs (nothing re-clamps on load).

**Architect review (2026-11-13): approved with changes, folded in here.**
- The padding is per member, in the member's own axes (`compositionBounds(comp, rev, { pad })`: each member box w/d + 2·pad),
  so rotated members (45°) are exact; the group rectangle is the rectangle of the padded boxes.
- Columns and interior walls get the same clearance (`STRUCTURE_COLLISION` also uses product corners): the padded rectangle
  goes to `snapFootprintToWalls`, `clampFootprintClear` and the final inside test. The "current rectangle already overlaps an
  obstacle" (`from`) test stays on the PLAIN rectangle, so a group already flush to a column keeps its avoidance.
- `findCompositionSpot`: padded member boxes against obstacles and the padded rectangle for the room test.
- `reclampGroups` (web): a group is re-clamped when its plain rectangle no longer fits, or when THIS room edit took the
  clearance away (padded rectangle fitted the old polygon, not the new one). An unrelated room edit never moves a stored
  group that is already flush (code review: no undo step from a ceiling edit).
- Code review follow-ups: a group whose plain rectangle at `from` is clear of a column but whose padded one is not moves with
  the plain bounds for that move (collide-and-slide keeps it on its side, B2); the `from` centre uses the same padding as the
  target; `moveFreeMember` falls back to the plain box in a niche narrower than footprint + 1 cm.
- `snap: false` (rotate, remove-module) also clamps the padded rectangle: a group flush to a wall moves 5 mm inward once.
  That removes a possible BLOCK and is accepted; the MOD-FIX-01 C tests are updated accordingly.
- The web admin's `FOOTPRINT_TOLERANCE` copy (`apps/web/src/admin/modular.logic.ts`) also comes from the engine constant
  (`0.01 + 1e-9`).

**Tests.** Engine: a group whose product is 5 mm wider than its module, snapped to a wall / placed as a new group into a
corner, validates without `ROOM_BOUNDARY`; a 45°-rotated group against a wall; a move that starts flush to a column stays
clear of it; the niche-fit fallback; `reclampGroups` after a wall is moved to flush; an ottoman dragged into a wall stops 5 mm
off it. Existing tests that assert a flush wall position move by the clearance.

### 2.3 7a-3 Elvas authoring on the local test env (data, no code)
- Modules: `seat` (ARMLESS 93×100), `chaise` (CHAISE, both sides open, 93×145), `narrow-seat` (Q1), `footrest`
  (OTTOMAN, free, 93×93; after 7b and Q4).
- Finishes (first = default): `beige`, `polka` ("Puantiyeli"), `lime`, `grey` (Q1), `turquoise` (Q4).
- Mapping: each product in its only colour. Presets (Q2): `uclu` seat·seat·seat; `sezlonglu` seat·seat·chaise; `genis`
  seat·chaise·seat. All STRAIGHT. Presets never contain a free module.
- Rules: `maxModules` 6, `openEnd` ALLOW (Q3).
- Smoke: a Playwright pass of one Elvas preset (configurator → place → save).

## 3. Part 7b — free modules (OTTOMAN)
### 3.1 Data model (scene-schema)
- `CompositionModule.pose?: { x: number; z: number; rotationY: number }` — required `rotationY`; x, z bounded to ±30 m (review: covers 8 × 3 m + an ottoman; re-bases refuse instead of clamping) and
  rounded to 1 mm; **in the anchor's local frame** (+Z = front, `modular.ts:8`).
- Structural (catalogue-free, `chainShape` `compositions.ts:305`): a posed member has no `attach`, is not the anchor,
  is not `modules[0]` (the BFS starts there), at least one member is joined, at most **2** posed members. Violations →
  `COMPOSITION_INVALID` reason `chain`. Catalogue level: `def.free ⇔ pose`, else `COMPOSITION_INVALID` reason `free`.
- Counts: a free module counts toward `rules.maxModules` and the 8-member cap. Payload: ~80 B per pose; worst case
  4 compositions × 2 ottomans ≈ 0.7 kB, within the 3,223 B headroom (`MOD-1a-validation.md:28`); add the case to
  `payload.test.ts`.
- **Capability `modular-v2`** (pattern of `custom-furniture-v2`): `capabilities.ts` (`SCENE_CAPABILITIES`,
  `SCENE_CAPABILITY_FLAGS` → `MODULAR_ENABLED`, `requiredSceneCapabilities` adds v2 when any module has a pose);
  `designs.service.ts:128` `SCENE_FEATURE_CHECKS`; `sharing.service.ts:212`; web `SUPPORTED_SCENE_CAPABILITIES`
  (`editor.api.ts:258`). Old web builds open such designs read-only; `CompositionModuleSchema` is `.strict()`, so stale
  clients fail to parse rather than drop the pose. Mobile does not parse compositions. **Correction (review):** an old web
  build does not know `pose`, so it opens such a design editable, shows the BLOCK and every save gets 409 (EditorPage handles
  it); it is not read-only.

### 3.2 Engine (`compositions.ts`)
- **One branch in `layoutComposition` (`:359`)**: a posed member is placed at anchor transform ∘ pose. Bounds,
  `LAYOUT_MISMATCH`, `selfOverlaps`, the rotation pivot, clamp, `findCompositionSpot` and guest carry inherit it.
- Overlap of an ottoman with a joined member: the existing `selfOverlaps` BLOCK (no new WARN).
- Pose in `transformsWith` (`:1138`), not `identityWith` (`:1106`): dragging an ottoman is a transform change (no
  FEATURE_DISABLED); "has a pose" is part of identity.
- `addFreeModule(comp, rev, moduleKey, mapping, ids)` — default pose centred in front (+Z) of the anchor's run with a
  0.25 m gap; `moveFreeModule(comp, itemId, pose)`; `removeModule` of a free member does not re-chain.
- **Re-base poses** whenever the anchor or its transform changes: `removeModule` of the anchor (`:711-716`),
  `diffForReconfigure`, and rebuilds from a chain / `?compose=`. `compositionToChain` must carry free members (today it
  drops them, which would delete the ottoman on reconfigure).
- `compositionDimensions` (`:767`) stays the sofa's W×D (ottoman excluded); bounds include it.

### 3.3 Configurator (MOD-3a)
- "Puf ekle" when the revision has a free module; the ottoman is a strip tile with × and its own finish.
- v1 placement on phones: **left / front / right** buttons plus arrow nudge on the selected ottoman tile; pointer drag on
  desktop is optional (decide after 7b-2 review).
- Codec: optional `o: [[key, x, z, finish?]]` (≤ 2, bounded, cm-rounded) beside `m`; old links decode unchanged, no
  version field.

### 3.4 Editor (MOD-3b guard rows to change)
- `PlacedItemMesh` drag on a free member → pose move (transient commit, `setDragging`, `cancelDrag`).
- `removeModule` for a free member; reconfigure keeps free members; guest carry on an ottoman.
- Arrow nudge and rotate stay group-wide. A pose commit is a new scene, so it ends a rotation series (MOD-FIX-01 D).
- Dağıt and quota: unchanged.
- The ottoman drag keeps the ottoman inside the room and within 2 m of the sofa (a step beyond is projected onto the
  farthest passing point) but does **not** avoid columns or interior walls (only validation reports them), unlike a
  joined-member drag (`avoidStructures: 'slide'`).

## 4. Parts and order
0. **7c** `CONSOLE` module type (schema enum, `defaultConnectors` LEFT/RIGHT, admin type list, labels) — small, can
   go first.
   Done b1ab656b. A console's own free connector is **not** an open end (an end console is a side table); the seat next
   to it is closed by the console. **Rollback:** once a CONSOLE revision is saved, an older API drops it
   (`modularCatalogOf`) and its compositions become `SYSTEM_UNKNOWN` — do not author CONSOLE on live before 7c ships.
1. **7a-1** openEnd ALLOW. 2. **7a-2** notice. 3. **7a-3** local Elvas + smoke.
4. **7b-1** (done, see commit) schema + capability + engine + web capability declaration **together**. **Rollback / release:**
   do not author a free module on live before 7b-1 **and** 7b-2 ship (without 7b-2 the configurator strip and `?compose=`
   do not show the ottoman, and picking another preset drops it); once a design holds a pose, an older API's strict
   `CompositionModuleSchema` fails to parse it., including anchor re-base and
   reconfigure keeping free members (so the editor never loses an ottoman).
5. **7b-2** configurator (Puf ekle, placement buttons, codec). 6. **7b-3** editor (pose drag, guard rows).
Each part: implementation → independent review → checks one at a time → commit.

Highest risks: pose re-basing on anchor change / reconfigure; phone placement UX; the AABB clamp growing by the gap in
front of the sofa (conservative near columns).

### Tests (beyond the per-part ones above)
Structural invalids (posed anchor / head / with attach / all posed / 3 posed); pose survives anchor removal, reconfigure,
`compositionToChain` round-trip; pose change is transform not identity; bounds and clamp include the ottoman; four quarter
turns with an ottoman are invertible; payload worst case; codec old links + `o` bounds; `requiredSceneCapabilities` v1/v2,
API 409 without v2, web read-only fallback; one editor test per changed guard row incl. `cancelDrag` of a pose drag and a
guest on the ottoman.

## 5. Open owner questions
1. **Q1** Is the grey 70 cm "Alkove Modular Sofa" seat part of Elvas? If unsure, leave it out.
2. **Q2** Presets `uclu`, `sezlonglu`, `genis` OK? Should the polka-dot seat appear in one?
3. **Q3** Open ends for Elvas: `ALLOW` (no notice) or keep the WARN notice?
4. **Q4** Is the footrest (B07SGZNFWT) live? It is in `kanepe`; may it move to `moduler-kanepe` so it can be mapped?
   (catalogue change → catalog-v2 window)
5. **Q5** Mixed colours are unavoidable for Elvas. Acceptable?

## 5a. Owner answers (Ulaş, 2026-11-11, relayed by Dilara)
1. **Q1** The grey 70 cm "Alkove Modular Sofa" seat **is** Elvas → module `narrow-seat`, finish `grey`.
2. **Q2** Presets OK. New question from the owner: some series have **modules used as a coffee table between seats** —
   will those be in the app? (No Elvas table module exists in the repo's catalogue data; the only Alkove coffee table is
   the Hayes series. To be checked in the live catalogue. If one exists it is a joined module with LEFT/RIGHT connectors
   and can be authored as ARMLESS with its own label and price, no engine change.)
3. **Q3** "Modularity has nothing to do with arms", but an armed module must not sit in the middle — warn about that.
   → Already impossible: an ARM_LEFT/ARM_RIGHT module has a connector on one side only (`defaultConnectors`), so nothing
   can join on its arm side and it can only be an end. Open ends of an armless series: `ALLOW` (7a-1).
4. **Q4** The footrest is live; the owner will move it to `moduler-kanepe` himself, from the details we give him (§6a).
5. **Q5** Mixed colours are fine. In the editor the modules must **come together** (one group — already the case) and the
   user may recolour each module freely (per-module finish — already the case: configurator tile colour, editor Kaplama).
6. **New scope (owner):** the modular products are separate catalogue cards; they must be **shown together** (one series
   card), and where a product has **variants** the catalogue shows them with a **variant selector**. Calling a modular
   product into the editor brings the same product (the group). This is MOD-00 D4's "series card collapse", moved from
   Later into scope → separate spec **MOD-8** (catalogue series card + variant selector), after 7b.

## 6a. Live Elvas inventory and what the owner moves (read from renoda.app public API, 2026-11-11)
All ten are vendor `renoda-acik-katalog`, have a mobile GLB and **no variants** (each colour is its own product).

| Id (prefix) | Slug (end) | Module | W×D×H m | Colour | Price | Category now |
|---|---|---|---|---|---|---|
| 2d9259dc | …-489b095f | seat | 0.93×1.00×0.83 | beige | 34 200 | moduler-kanepe |
| 8db09453 | …-51a924f1 | seat | 0.93×1.00×0.83 | polka (de lunares) | 35 950 | moduler-kanepe |
| af02e7b8 | …-16edf368 | chaise | 0.93×1.45×0.82 | lime | 24 500 | moduler-kanepe |
| 77a42f5a | (Alkove Modular Sofa) | narrow-seat | 0.70×1.00×0.82 | grey | 29 250 | moduler-kanepe |
| a47d5ef5 | …-3c95659a | narrow-seat | 0.70×1.00×0.82 | polka (à pois) | 19 800 | **kanepe** |
| 00b096a8 | …-790102b9 | chaise (méridienne) | **1.45×1.00**×0.82 | polka (à pois) | 27 600 | **kanepe** |
| 9c185f3a | …-71ce5e13 | **corner** | 1.00×1.00×0.82 | navy (bleu marine) | 26 650 | **kanepe** |
| 3390fc20 | …-0ef97cd3 | footrest (grand) | 0.93×0.93×0.33 | turquoise | 13 950 | **kanepe** |
| 9b8ae1f6 | …-53deaad5 | high footrest | 0.93×0.48×0.47 | beige | 22 800 | **kanepe** |
| 7a36285b | …-cf4d0f10 | high footrest | 0.93×0.48×0.47 | navy (bleu marine) | 38 700 | **kanepe** |

- **Owner action:** move the six `kanepe` rows to `moduler-kanepe` (vendor already matches, `service.ts:530`).
- **Consequences for 7a:** a **corner** module exists → L presets become possible (corner only in navy). The polka
  méridienne is listed 1.45 **wide** × 1.00 deep, unlike the lime chaise (0.93 × 1.45): its model orientation must be
  checked in the admin Doğrula preview before mapping (a MOD-0-style render check), it may need its own module key.
- **Q6 answered (owner photo, 2026-11-11):** the "coffee-table module" sits **between two seats** in the run (a low block
  with a wooden top) → a joined non-seat module. New module type **`CONSOLE`** (part 7c, see
  `MOD-RESEARCH-sofa-module-types.md`). The owner did **not** approve moving the six products yet. Whether the Elvas
  40×93×47 "high footrest" pieces are such consoles needs a model render.
- (original Q6) are the two "high footrest" 40×93 cm modules what the owner means by "modules used as a coffee table
  between seats"? If they sit **between** seats they are joined modules (LEFT/RIGHT connectors); if they stand in front
  they are free modules (7b).
- The "Elvas Hand-Crafted Leather Sofa" products are a different, non-modular line.

## 6. Test environment
Elvas product ids / GLB URLs come from the live public API (Cloudflare Access login in the built-in browser); GLBs are
downloaded read-only from `assets.renoda.app` into the session scratchpad with the user's OK and loaded by an extension
of `modular-testenv.mjs` (series parameter) into `keyif_mod_e2e`.
