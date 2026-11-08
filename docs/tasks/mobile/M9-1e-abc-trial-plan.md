# M9-1e: A/B/C trial (parametric built-ins, nearest-look catalogue, duplicate grouping) (rev 1, 2026-11-09)

Status: investigation + plan, awaiting architect review. No code, DB, bucket or process was touched (read-only SQL and file reads;
no photos opened). Paths are relative to the repo root unless marked `~` (outside the repo). No new paid model is used.

Test room `01a1bd1f-31d3-76d8-94fb-78ed70fbce5f`, design `01a1bd1f-3287-7098-85ba-d2244740234a`, account `m9-detector@keyif.local`, DB `keyif_m9`.

## 0. Verdict in one table

| Path | Feasible with local data? | Why |
|---|---|---|
| A parametric built-ins | **Kitchen modules only, with size loss.** Wardrobe, TV unit and shelf: **no** | "MOD" is the modular **sofa** system, not cabinets (section 3). Kitchen cabinets are the CV3 custom-furniture line; storage generators are planned CV3-09 and do not exist |
| B nearest-look product | **Yes** for chair, armchair, sofa, coffee table, table (mostly), rug, mirror, bookcase. **No** for TV, dining table, dishwasher, air conditioner, and for most plants and curtains | Catalogue has 4,575 products with GLBs and embeddings; but a placed item is always scale 1, so "fit" means choosing a product whose own size is within tolerance (section 2) |
| C duplicate grouping | **Yes**, trivially for 6 chairs (identical box) and 2 armchairs | Pure category + size + embedding rule |

Coverage limit that dominates B and C: of 64 captured objects only **23 have any crop** (MATCH 16, GEN 21, union 23); 41 have none
(4 of 6 chairs, 5 chandeliers, dining table, 1 of 2 sofas, 5 of 7 cabinets, 6 of 7 curtains, ...). They can only be ranked by category + size + RoomPlan `colorHex`.

## 1. Editor data model (verified)

- **Room vs design.** Scanned objects live in `rooms.document.capturedObjects` (shared by every design of the room; 64 here, 21 of them already carry a `generatedModel`). The design (`designs.scene`) holds only `items[]` (placed catalogue products) plus per-design
  `capturedEdits[]`. The current design has `items: []` and one `capturedEdits` move (query result; `item_count 0`).
- **Replace already exists.** `CapturedEditSchema.replacedByItemId` (`packages/scene-schema/src/index.ts:545-558`): `effectiveCapturedObjects`
  (`packages/scene-engine/src/capturedEdits.ts:24-47`) drops the captured object when that item id exists in `scene.items`, otherwise the scan comes
  back. Editor side: `startReplaceCaptured` / `replaceCaptured` (`apps/web/src/editor/editor.store.ts:3168-3200`) builds the item with
  `buildPlacedItem(room, scene, {...product, anchorType: anchor}, {...object, rotationY: capturedYawToGlbFront(...)})`
  (`apps/web/src/editor/buildPlacedItem.ts:18-36`) and writes `withCapturedEdit(..., {replacedByItemId})` (`apps/web/src/editor/capturedEdits.ts:36-61`).
  Refusals: `capturedReplaceRefusal` (`editor.store.ts:1385-1410`): needs a GLB, a non-bundle product, an allowed anchor, the placement limit,
  and for WALL anchors the wall-mount rule. Permission: `capturedPermissions` (`capturedEdits.ts:9-22`) allows replace only for role `item`/`fixture`
  on FLOOR/WALL/CEILING (so `structure.*` is never replaced).
- **Retype is a different thing.** `retypeCapturedObject` (`packages/scene-schema/src/retypeCapturedObject.ts:19`, API `PATCH rooms/:id/captured-objects/:objectId`,
  `apps/api/src/rooms/rooms.controller.ts:100`) changes the category for **every design of the room** and drops `generatedModel`. The trial must not use it.
- **Rendering.** `chooseCapturedModel` (`apps/web/src/editor/three/capturedProxyModel.ts:137`): generated GLB, else proxy template, else box
  (`CapturedObjectsMesh.tsx:118-130`). A placed item renders its product GLB at scale 1 (`PlacedItemSchema`, `index.ts:380-411`: "Scale is always 1").
- **m9-match "accept" does not write to the editor.** `m9_match review` only appends labels to `~/m9-match-data/labels/<room>.jsonl`
  (`tools/m9-match/m9_match/review.py:46`). Nothing links a match to `replacedByItemId` yet; the trial script is that link.
- **Orientation caveat.** `buildPlacedItem.ts:32-34`: whether scan yaw equals the product's semantic front is still an open phone-QA question.
- **Cleanest way to show results.** A *new design of the same room* with the same account: `POST /designs/:id/duplicate`
  (`apps/api/src/rooms/designs.controller.ts:171`, `designs.service.ts:579-592`, name gets " (kopya)", quota `design.create`; the account is on
  `user_premium_monthly`, design_quota 30, 8 used). The duplicate shares the room (same SAM models for untouched objects), and the original design,
  room document and crops stay byte-identical. Then the trial only rewrites `scene.items` and `scene.capturedEdits` of the **copy**.
  Duplicating the room is not needed and would duplicate crops/keys; avoid it.

## 2. Catalogue availability locally (read-only SQL)

- **DB `keyif_m9`** (API 3500 `.env:10`): 4,773 ACTIVE products (4,620 OBJECT, 153 SURFACE); **4,615 current VALIDATED assets**, 4,575 on
  `https://assets.renoda.app/products/<id>/assets/<id>.glb` (HEAD 200, `model/gltf-binary`), 40 on the local bucket `keyif-m9`
  (`http://ulass-macbook-pro.local:9000/keyif-m9/...`, `.env:16-22`). `ASSET_PUBLIC_URL` is only the local bucket, so catalogue GLBs need the Mac online
  (the live-GLB proxy was accepted by the owner on 11-08). `keyif_m9_catalog` is the 4,718-product snapshot the embeddings were built from
  (all 4,718 ids exist in `keyif_m9`; 4,575 usable). Use `keyif_m9`.
- **Counts with GLB (keyif_m9)** and mean size w x d x h (m):
  kanepe 400 (1.90x0.95x0.88), koltuk 398 (0.85x0.90x0.91), sandalye 260 (0.55x0.61x0.88), sehpa 310, yemek-masasi 61, yatak 156, berjer 27,
  masa-lambasi 188, lambader 85, bitki 72 (0.24x0.20x0.26, **small**), kitaplik 66, dolap 49, gardirop 29, tv-unitesi 26, hali 279, ayna 76, tablo 363,
  avize-sarkit 74, perde 3, **televizyon 1** (0.91x0.30x0.55), mutfak-dolabi 6, buzdolabi 6, firin 1, bulasik-makinesi 1, klima 14, davlumbaz 4.
- **Embeddings**: `~/m9-match-data/embeddings/{siglip2,dinov2}` cover 17,832 images / 4,718 products (768-d), images cached in `~/m9-match-data/images/files`,
  dominant colour per image in `features/images.jsonl`. Both are local files, no network needed for ranking.
- **Size feasibility for this room** (my read-only check, box vs product w/h/d within tolerance, catalogue category from `CAPTURE_CATEGORY_SLUG`,
  `packages/scene-schema/src/taxonomy/catalog.ts:4`): objects with at least one candidate within 20 % / 35 %:
  chairs 6/6, armchairs 2/2, sofas 2/2, coffee tables 4/4, "tables" 1/1, bookcase 1/1, rug 1/1, refrigerator 1/1, oven 1/1, mirror 1/2 (20 %),
  chandelier 3/5 (20 %) and 5/5 (35 %), plants 0/8 (20 %), 3/8 (35 % with w/d swap), wall art 0/3 (20 %), curtain 0/7 (20 %), **TV 0/1, dining table 0/1,
  dishwasher 0/1, air conditioner 0/2, storage.cabinet 0/7 (20 %), kitchen wall cabinet 0/2 (20 %)**. RoomPlan heights look unreliable
  (chairs 1.29 m, base-height cabinets 1.20 m, dining table 1.09 m), which inflates these misses: open question O3.

## 3. The "MOD" configurator and what it can build

- **MOD (`modular-v1`) = modular sofas.** Module types are ARM_LEFT/RIGHT, ARMLESS, CORNER, CORNER_SOFA_*, CHAISE, OTTOMAN
  (`packages/scene-schema/src/modular.ts:31-40`); a `Composition` chains catalogue sofa products by `(moduleKey, finishKey)` (`modular_system_products`),
  no free dimensions. `keyif_m9` has **0** modular systems (`modular_systems`, `modular_system_revs` empty); only `keyif_mod_e2e` has one e2e-only synthetic
  Bagley (`apps/web/e2e/fixtures/modular-bagley.sql`, hard-stops unless the DB name ends `_e2e`). Flag `MODULAR_ENABLED` default off
  (`apps/api/src/config/env.schema.ts:35`). **MOD cannot make cabinets, wardrobes or shelves.** It could in theory assemble the L-sofa (2.44x1.37) but has no
  data locally; skip it for the trial (B covers sofas).
- **CV3 custom furniture = kitchen modules.** `PlacedItem.config` (`index.ts:309-322`: `templateRev`, `width`, `height`, `depth`, `options`, `frontFinish`,
  `handle`, `carcass`, `worktop`) on a template product; module types BASE, BASE_SINK, BASE_DRAWER, BASE_CORNER_*, WALL, WALL_CORNER, TALL, TALL_APPLIANCE,
  FILLER, END_PANEL (`configTemplates.ts:30-43`). Wardrobe/TV unit/bookcase are "STORAGE later" (`docs/tasks/catalog/CV3-00-custom-furniture-plan.md:143,330`, CV3-09).
- **Inputs per template** (`packages/catalog-manifest/data/renoda-standard-line.v1.json`, 17 templates + options): width free in 0.01 steps (BASE 0.3-1.2,
  BASE_DRAWER 0.4-0.9, WALL 0.3-1.2, TALL 0.4-0.6) but **depth and height are nearly fixed**: base h 0.86 / d 0.6; wall d 0.35, h in {0.36, 0.54, 0.72, 0.9};
  tall h 2.0-2.4, d 0.6. Options: `hinge` L/R, `shelves`, `drawers` 2-4 + `drawerSplit` equal/top-small, `glass`; finishes `frontFinish`/`handle`/`carcass`/`worktop`
  from the line catalogue (each with `colourHex`, so a colour pick from a photo is a nearest-Lab lookup among the line's `frontFinish` entries).
- **Storage in the design.** `scene.items[]` entries with `productId` = the template product, `config`, and optionally `runId`/`runOffset`; `scene.kitchenRuns[]`
  for wall-tied rows. A run-less single configured item is allowed (`packages/scene-engine/src/customFurniture.ts:152-170` only requires `config` for run members).
  Rendered procedurally by the carcass engine (`packages/scene-engine/src/carcass/`, web `ConfiguredItemMesh.tsx`), no GLB.
- **Local blockers for A:** (1) `keyif_m9` has **0** `product_config_templates` (`keyif_cv3` has the 18 seeded ones). Needs `pnpm --filter @keyif/api config-line:seed
  --actor-email <admin> --expect-database keyif_m9 --apply --activate` (`apps/api/src/config-lines/seed/cli.ts`, runbook `docs/tasks/catalog/CV3-02c-seed-runbook.md`;
  idempotent; a local write, needs the owner's go and an active admin in `keyif_m9`: O4). (2) `CUSTOM_FURNITURE_ENABLED` is off by default and not in `apps/api/.env`
  (`env.schema.ts:29`; PUT of new config content is refused, `designs.service.ts:807-817`): API restart on 3500 (owner's call). (3) Size loss, see below.
- **What A can do in this room.** `kitchen.wall_cabinet` 2.42x0.39x0.93 (bottom 1.71) -> 3 WALL `ust-dolap` of 0.8 m, h 0.9, d 0.35 (error: d +4 cm, h -3 cm, fits);
  0.71x0.39x0.93 -> one 0.7 m WALL. `kitchen.tall_cabinet` 0.92x**0.13**x2.47 has a bogus depth: skip or treat as `boy-dolap`/two 0.45 modules at d 0.6 (flag).
  The 7 `storage.cabinet` boxes (0.41-2.30 wide, 0.58-0.67 deep, **0.72-1.30 high, four at 1.20-1.21**) are of unknown role; base modules force h 0.86, so only
  width and rough depth survive. Wardrobes, TV units, shelves: none of these exist in the room as typed, and no generator exists anyway.
  If exact box fidelity is wanted, a **line v2 with wider ranges** (new data file, not editing v1; the file note forbids editing once seeded) is a separate task.

## 4. Trial pipeline

Inputs (read only): room JSON (DB), `room_object_crops` rows (MATCH + GEN, 45 rows here), the cached crops (`~/m9-match-data/gen/<room>/<obj>/views/gen-*.jpg`,
`runs/<room>/crops`), embeddings, `features/images.jsonl`, `keyif_m9` products. Output dir `~/m9-match-data/trial/<room>/<utc>/` (mode 700).

Step 0, backup (script refuses to continue without it): `pg_dump -t designs -t rooms --where` equivalent as JSON dump of the room row, the original design row and
`room_object_crops` rows into `<out>/backup/` (same pattern as `gen place`: `tools/m9-match/m9_match/gen/place.py:101-105`). Dry-run is the default; `--apply` writes.

Step 1, `m9_match trial plan` (Python, no network, no DB write):
1. Load objects; skip non-replaceable (`structure.*`, `capturedPermissions`), suggested/detector junk can be switched by `--include-detector`.
2. **Vectors per object** = SigLIP 2 (and DINOv2 for a second opinion) of tight-cropped MATCH + GEN images, L2-normalised, mean of the top-3 views. Caveat: `run_room`
   (`tools/m9-match/m9_match/run.py:90-130`) merges both kinds and writes `crops/<obj>/<index>.jpg`, so a MATCH and a GEN image with the same index **overwrite each other**;
   the trial must key files by `kind-index`. Objects with no crop get `appearance=None`.
3. **Group (C).** Union-find over objects of the same capture category (and same catalogue slug) where every axis of the sorted box is within 10 % and, when both have vectors,
   cosine >= tau_g (start 0.80, calibrate on the 6 chairs and 2 armchairs). A member without crops joins a group only by size (flagged `inherited`). Coffee tables (0.69-1.35 m wide)
   stay separate; the 6 chairs (identical 0.53x0.64x1.29) become one group.
4. **Rank (B).** For each group: candidates = all validated products of the mapped slug (`catalog.capture_slug_map`, `catalog.py:151`), with the size gate **relaxed** from
   `gates.py:21-31` (tolerance 0.20 per axis, w/d swap allowed for non-wall items, `bounds_agree` kept). Score = 0.6 * appearance (mean cosine over group members with crops, SigLIP 2) +
   0.25 * size closeness (1 - mean relative axis error) + 0.15 * colour (CIEDE2000 of the object `colorHex` or crop dominant colour vs `features/images.jsonl`). No crops: appearance weight
   is moved to size/colour and the row is labelled `size-only`. Family de-dup via `families.dedupe_family_candidates` (`engine.py:198`).
   Decision per group: `exact` only when the existing engine says ACCEPT_CANDIDATE (none expected: `thresholds.json` absent), `benzer` when best score >= floor (start 0.55) *and* every member within
   tolerance, otherwise `kept` (leave the box/SAM model). Weights, floor and tau are starting values, owner-rate and adjust on the first run.
   Recolouring is **not available**: a placed item has no tint field (only `variantId`); colour is part of the score instead. Scaling is not available either (scale 1, no `product_param_specs`
   in `keyif_m9`); size is a selection criterion.
5. **A rows.** Objects typed `kitchen.*` (and `storage.cabinet` in the kitchen section, `captureClassify.ts` `sections`) get a CV3 plan: split width into modules <= 1.2 m, pick template by
   module type from the box (WALL/TALL/BASE; `bottom y >= 1.3` -> WALL), clamp height/depth to the template range and record the deltas, `hinge` from side nearest the wall,
   `shelves` default, `drawers` only for `storage.cabinet` with width <= 0.9 and height <= 0.9; finishes: nearest Lab among the line's `frontFinish` to the crop dominant colour (or
   `colorHex`), handle default. A rows are produced only if the line is seeded; otherwise the table says `A-unavailable`.
6. Write `plan.json` and the per-object table rows (section 5).

Step 2, `trial build` (TypeScript, runs with the repo's scene packages; proposed home `apps/api/scripts/m9-trial/` or `tools/m9-trial/`, run via `tsx`):
1. Read `plan.json`, room, the original design scene. Build the copy: for each decided object create `PlacedItem` exactly as `replaceCaptured` does (reuse `buildPlacedItem` logic, anchor from
   `effectiveAnchor`, `capturedYawToGlbFront`), plus `capturedEdits[{capturedId, replacedByItemId}]`; for A create config items (and `kitchenRuns` only if wall-tied is wanted; default run-less).
   Keep existing `capturedEdits` (the move on `cb01014b`).
2. Validate with `SceneDocumentSchema.parse` and `validateScene` (BLOCK issues abort; WARNINGs go into the table), and `capturedReplaceRefusal` equivalents (GLB, anchors, wall mount).
3. Write: **preferred** API `POST /designs/:id/duplicate` then `PUT /designs/:id` (server normalisation, capability header, quota), name `"<original> A/B/C deneme <utc>"`; needs a login for the
   m9-detector account (password not in the repo: O5). **Fallback** `INSERT INTO designs` in `keyif_m9` copying `duplicate()` fields. Either way only a **new** row is added.
4. Output `built.json` with the new design id, item ids and issues.

Undo: `trial undo --design <id>` soft-deletes the new design (`DELETE /designs/:id` or `UPDATE designs SET deleted_at`), nothing else to revert (room, original design, crops untouched; the backup
JSON is only a safety net). If the line was seeded for A, the seed is idempotent and additive; it stays (templates are hidden from vendors until published, per runbook).

Per-object table (CSV + JSON + HTML): `object_id8, category, w x d x h, source(ROOMPLAN/DETECTOR), crops(match/gen), path(A|B|C|kept), group_id, group_size, product_id, product name,
product w x d x h, size_err(w,d,h %), s_app (SigLIP 2), s_dino, colour_dE, score, label(benzer|size-only|exact|kept), reason_if_kept, issues(validateScene)`.

## 5. Owner comparison view

- Static `compare.html` in the trial output dir (single file, Turkish labels, no JS needed, thumbnails inlined as base64 so it can be opened from disk or
  served by the existing `m9_match review` server, `127.0.0.1` only). **Thumbnails stay local**: object photo = first GEN/MATCH crop, product photo = cached
  `~/m9-match-data/images/files/<image_id>.jpg`; nothing is uploaded, no network.
- Header: links to the old design and the new design in the editor (`http://<mac-host>:5573/...` with the two design ids; exact route: O6) and the phone note
  "Tasarımlar listesinde '... A/B/C deneme' adıyla".
- Body: one row per object (sorted by path, group), columns: crop thumb, box size, chosen product thumb + name + size, path badge (A / B "benzer" / C group colour / korundu),
  scores, reason. Footer: counts per path, items placed, objects kept, validateScene warnings.
- Phone check list generated from the table (what to look at: 6 chairs identical, kitchen wall units, 2 armchairs).

## 6. Effort and split (sub-agent sized)

| Part | Scope | Effort |
|---|---|---|
| P1 `trial plan` (Python, `tools/m9-match`) | grouping, relaxed ranking, colour, kind-safe crop handling, A planner as pure function (template choice, split, finish), pytest | 1.5 d |
| P2 `trial build` + undo (TS) | scene construction (B/C items + `capturedEdits`, A config items), validation, write via API/SQL, backup, dry-run, vitest on pure builder | 2 d |
| P3 compare view + runbook + QA | HTML generator, thumbnails, Playwright/phone check, docs | 1 d |
| Prereq (owner decisions) | seed kitchen line into `keyif_m9`, `CUSTOM_FURNITURE_ENABLED=true` + API restart, login for the account | 0.5 d |
Total about 4.5-5 days of agent work (P1 and the A planner can run in parallel with P2's scene builder; P3 after both). Not included: line v2 with wider ranges (about 2 d), and real
wardrobe/TV unit/shelf generators (CV3-09, large, not for this trial).

## 7. Risks and open questions

- O1. Is "MOD ... Bagley" meant as sofas only? If the owner expects wardrobes/TV units/shelves from "the configurator", they do not exist; A is kitchen modules only. Decision: accept A = kitchen modules, or defer A.
- O2. 41 of 64 objects have no photo (the crop recorder cap). B/C for them is category+size only. Is a re-scan with more GEN/MATCH views wanted before the trial?
- O3. RoomPlan heights (chairs 1.29, "cabinets" 1.20, dining table 1.09, oven/dishwasher 1.19) look inflated; what are the seven `storage.cabinet` boxes really (kitchen base run, bar counter, sideboard)? Needs the owner's eyes (I did not open photos).
- O4. Is there an active admin account in `keyif_m9` for `config-line:seed`? (`admin_members` has 1 row; role enum has no VENDOR; not checked further.)
- O5. Login for `m9-detector@keyif.local` (API path) or accept the SQL fallback.
- O6. Exact editor URL for a design on 5573, and whether the phone lists the new design (the phone shows the account's designs; unverified).
- O7. Orientation of placed GLBs vs scan yaw (`buildPlacedItem.ts:32-34`) is unverified; chairs may face the wrong way. Mitigation: a per-category yaw offset in `plan.json` after the first phone look.
- O8. Does `run_room` need GEN images treated differently from MATCH (they are full-object views, not tight crops with `boxInCrop`)? Use the GEN `mask` for a tight crop if present (`gen-0.json`).
- O9. Catalogue GLBs load from `assets.renoda.app`; the phone must have internet, and the models are ABO-licensed catalogue products already in the seed (no new licence work).
- R1. A "benzer" label has no field in the scene; it lives in the HTML table, the design name and the product name shown in the editor. A visible in-editor badge would need web code (not in this trial).
- R2. 5 ceiling "chandelier" detector boxes are mispositioned (M9-1d spec section 2.2); the trial leaves them `kept` unless the owner says otherwise.
