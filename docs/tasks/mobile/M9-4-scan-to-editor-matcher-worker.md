# M9-4: Scan-to-editor matcher worker ("çektiğim ortamın benzerini editörümde görmek") — spec rev 2, 2026-11-11

Status: rev 2. The architect review (APPROVE WITH CHANGES: 3 BLOCK, 7 SHOULD, 3 NIT) is applied; §9 lists the changes. Docs only, nothing in code, DB or bucket was touched. Branch `feature/m9-1a-detector` (HEAD cc0561ba).
Paths are repo-relative unless they start with `~` or name another worktree. "main" means `origin/main` 355f69a7 (checked in
`~/projects/keyif-catalog-v2`). Salon5 is scan `salon5-1794414088720` (`~/m9-match-data/scans/salon5-1794414088720.json`, the raw scan
the owner shared; DB room in `keyif_m9`).

## 0. Summary of the design choices

1. **Proposal, not placement, on the server.** A new `room-match` job runs after Save and writes a *proposal* on the room (top-3 per
   scanned object, scores, tier, reason). It **never writes a design**. The phone creates and edits the first design concurrently
   (`apps/mobile/src/capture/flow.ts:96`), and the AI-window rule is "never auto-change existing items".
2. **"Automatic" = the editor applies the proposal in one commit, with an undo.** When the editor opens a *fresh* design (no items, no
   replacements), it applies every AUTO-tier entry as **one** commit (`origin: 'MATCH'`, `capturedEdits.replacedByItemId`), the same
   shape as `applyAiProposal` (`apps/web/src/editor/editor.store.ts:467`). The save is guarded by a compare-and-set on the design
   version (§3.8). One "Geri al" brings the boxes back. Otherwise it shows "Öneriler hazır · İncele" and changes nothing.
3. **Four tiers per object:** AUTO (catalogue product at or above the owner-calibrated threshold), CHOOSE (top-3 shown, nothing
   applied), GENERIC (the proxy-mesh template), KEEP (the box). No AUTO until the owner signs off a threshold on his salon.
   - **GENERIC is today's look.** The editor already draws the proxy template, tinted with `colorHex`, wherever one matches
     (F7, `capturedProxyModel.ts:33-48`). This is most likely what the owner calls "renkli kutular". The visible gain therefore comes
     from three things: catalogue products (AUTO/CHOOSE), template coverage for the keys without one (P0 count), and better template
     assets (a cv2/m9 asset task). It does not come from relabelling the fallback.
4. **Two passes.** Crops arrive after Save (`flow.ts:79`, fire-and-forget): SIZE (size, category, colour) at Save, PHOTO at the crop
   manifest PUT. Job ids are deterministic over (room, document hash, crop-set hash, matcher version).
5. **A sibling `matcher` container.** The worker has no private-bucket token by design (`infra/docker-compose.prod.yml:148-152`) and
   mounts the Docker socket (`:158`), so it must not read crops. The matcher runs the same image with its own entrypoint, no Docker
   socket and no fal key. It has its **own read-only service-account key** (§3.1); the API's single private key set
   (`apps/api/src/config/env.schema.ts:75-77`) is not shared with it.
6. **Licence-clean embeddings.** SigLIP 2 base (Apache-2.0) via ONNX Runtime for Node (MIT) is preferred, decided by a P0 go/no-go
   spike with a measured fallback (§3.4). Catalogue vectors move to a new pgvector table (a migration: waits for the main merge). No GPL/AGPL.
7. **The matcher does not depend on generation.** fal/SAM 3D stays an optional, separately consented path (M9-3b).
8. **Geometry before detector boxes:** skirting is a scene property from floor/wall geometry, openings get style and colour at the exact
   scanned size, ceiling levels come from LV.

## 1. Verified facts this spec builds on

| # | Fact | Provenance |
|---|---|---|
| F1 | Matching and placement are not in the product: everything the owner saw came from offline scripts on a mirror DB. 40 of 72 matched, owner rating 2/5 | `docs/tasks/mobile/M9-cross-plan-review-2026-11-10.md:29,44` |
| F2 | Offline B-path: group (C) then rank (B). Thresholds and weights: <br>• threshold 0.60, +0.10 when there is no photo <br>• weights photo {cat .10, app .40, mat .10, colour .10, size .30}, no photo {cat .15, colour .25, size .60} <br>• grouping tau 0.80, size tol 10 % <br>• SigLIP 2 chosen over DINOv2 for object cosine | `tools/m9-match/m9_match/trial/plan.py:32-33,178-201`, `trial/score.py:31-32`, `trial/group.py:15-18,41` |
| F3 | The offline size score allows a uniform ±15 % scale (`score.py:22,61-79`), but a placed item is always scale 1 (`packages/scene-schema/src/index.ts:376-380`); the trial build forces `scale: 1` (`apps/api/src/scripts/m9-trial/trial-scene.ts:142-143`). Stretch `params` exists (`index.ts:340-352`) behind `ITEM_PARAMS_ENABLED=false` (`apps/api/src/config/env.schema.ts:46`) | code |
| F4 | `thresholds.json` is absent, so the calibrated engine abstains everywhere. `calibrate` is leave-one-object-out with Clopper-Pearson; labels are appended by `review` | `tools/m9-match/README.md:76-79`, `m9_match/calibrate.py:28,81` |
| F5 | The trial writes a **copy** design (duplicate + PUT) and `--undo` soft-deletes only copies it made | `apps/api/src/scripts/m9-trial/cli.ts:52-76,604-680` |
| F6 | Replace already exists: <br>• `capturedEdits[].replacedByItemId` <br>• editor `startReplaceCaptured`/`replaceCaptured` <br>• refusal rules in `capturedReplaceRefusal` | `index.ts:545-558`; `editor.store.ts:3237,3244,1400` |
| F7 | The generic model already exists: the proxy-mesh templates (`GET /proxy-meshes`, `apps/web/src/editor/editor.api.ts:288`) are picked by capture key, anchor and size range (`packages/scene-engine/src/proxyPicker.ts:35-60`); else the box (`apps/web/src/editor/three/capturedProxyModel.ts:137-148`) | code |
| F8 | Room capture save: <br>• `createCapture` strips DETECTOR boxes without the DETECTOR consent (`apps/api/src/rooms/rooms.service.ts:233-237`) <br>• colour needs the colour consent version (`:240-243`) <br>• it enqueues `validate-room-capture` with a random job id (`:250,668-685`) <br>• worker queue options: `packages/jobs/src/index.ts:82-91`; consumer: `apps/worker/src/main.ts:67-70`; PENDING sweep: `room-capture.ts:96-110` | code |
| F9 | Crops: <br>• `room_object_crops` MATCH 0-7 / GEN 0-3 in the private bucket, test accounts with ROOM_DETECTOR (`apps/api/prisma/schema.prisma:1512-1543`) <br>• upload endpoints `apps/api/src/capture/object-crops.controller.ts:38,49,81,110` <br>• consents DETECTOR / OBJECT_PHOTOS / OBJECT_PHOTOS_GEN / TRAINING (`schema.prisma:172-185`) | code |
| F10 | `ProductImage.embedding` is `vector(512)` and unused; SigLIP 2 base is 768-d (`~/m9-match-data/embeddings/siglip2/meta.json`, revision 75de2d55, 17,832 images / 4,718 products) | `schema.prisma:1072-1073` |
| F11 | Signals that **never reach the server**: <br>• C4 "Hangisi?" conflict groups are logged only, marks carry no field (`docs/tasks/mobile/M9-1d-C4-false-marks-spec.md:6,427`) <br>• `structure.skirting` and `openings.glass_door` are label-only and dropped on save (`apps/mobile/src/capture/detectorClasses.ts:94-96`) <br>• surface suggestions are phone-memory only, and so is the tray (`M9-1f-surface-suggestions-b2.md:193-203,232-238`) | docs + code |
| F12 | RoomPlan object categories: storage, refrigerator, stove, bed, sink, washerDryer, toilet, bathtub, oven, dishwasher, table, sofa, chair, fireplace, television, stairs. **No radiator**. Surfaces give doors (`isOpen`), windows and openings; there is no glass type | `apps/mobile/src/capture/categoryLabel.ts:5`; salon5 raw `doors[0]` keys |
| F13 | Opening finish = `{productId?, variantId?, style?, color?}`, with no size params (`index.ts:534-543`). Products are fixed sizes, bound within 5 cm (`packages/scene-engine/src/openingProducts.ts:16`, `finishes.ts:144-210,292-370`). CV2-16g G2 ships discrete widths 0.6-1.8 m (main `docs/tasks/catalog/CV2-16g-realistic-openings-textiles.md` §2). Sliding is live (`slide_mode`, main `schema.prisma:671-680`) | code + main |
| F14 | Skirting is one room-wide `baseboard {key, height 0.04-0.20, thickness?}` (`index.ts:466-481`); the presets spec CV2-10 is approved but not implemented (main `CV2-10-skirting-presets.md:3`); LV-FP gives the stepped floor profile along walls (roomplan `LV-FP-wall-floor-profile.md`) | code + docs |
| F15 | Radiator: <br>• class `radiator` -> `climate.radiator` (`detectorClasses.ts:17`) -> slug `petek` (`packages/scene-schema/src/taxonomy/catalog.ts:54`) <br>• the ABO import manifest has **0** `petek` rows (`keyif-catalog-v2/docs/tasks/catalog/assets/abo-mapped.json`, 7,515 rows) <br>• radiators are a planned own-capture/generated item (main `CV2-00-catalog-plan.md:99,149,168`) | code + data |
| F16 | Match-only slugs: CV2-22 W0b is live on main. `kitchen.*` and small decor get slugs **for M9 suggestions only** (editor replace stays off) through `MATCH_ONLY_CATEGORY_SLUG` / `matchCategoryForCaptureKey` | main `CV2-22-detector-expansion-categories.md` §0.6, §6.1 |
| F17 | Ceiling/floor levels: <br>• LV-5c-m, LV-5e and LV-4m (manual) are code-complete with owner tests pending <br>• LV-2/3 (depth extractors) are not started <br>• a home scan saves `level: null` | roomplan `docs/tasks/mobile/LV-00-plan.md:22-30`; cross-plan review :17-23 |
| F18 | Ground truth: the truth files hold **detector keys only** (salon5: chandelier 2, AC 1, mirror 1, spotlight 24, fan 0) | `tools/m9-replay/truth/salon5-1794414088720.json` |

**Salon5 facts (verified 2026-11-11 from the raw scan and `~/m9-match-data/replay/salon5/report.{md,json}`):**

- **(a) The hood mark is almost certainly the wall AC.** `appliances.range_hood` mark (cluster `ae6587b8`, n 8, score 0.83), centre
  [3.76, 0.70, 6.16], 0.98 x 0.52 m, about 2.35 m above the floor (floor -1.653, `report.md:97`). The stove `A744FECB` and oven
  `78665782` stand at x/z (-1.58, 3.37), 6.0 m away in plan; an `air_conditioner` shadow track sits 0.3 m from it ([3.73, 0.68, 5.84],
  `report.md:213`). Needs a "near a hob" rule and a conflict card.
- **(b) Chandeliers:** there is one chandelier cluster (`2d6b47f7`, entry); truth is 2. The one over the dining table never reached the
  observation threshold. The ceiling-fan cluster `0feb5074` is the same object read twice: C4 group `cg-0feb5074-2d6b47f7`
  (`report.md:129-131`).
- **(c) Radiators:** 0 radiator or heater clusters, although the model has the class and the video shows radiators.
- **(d) Skirting:** 4 `skirting_board` clusters, all `labelOnly`, 0.03-0.36 m wide. These are noise, not skirting runs.
- **(e) Ceiling level:** no detector input; it comes from LV (F17).
- **(f) Spotlights:** 5 marks against 24 in the truth file; reflection rule L6 (`report.md:107`, C4 spec rev 2.5).
- **(g)** RoomPlan doors 4, windows 2, openings 3; objects storage 16, table 7, chair 6, sofa 4, stairs 2, dishwasher/fridge/stove/oven 1
  each. Marks: curtain 10, wall art 6, spotlight 5, plant 5, AC 4, mirror 3, rug 2, basin 2, 1 each of chandelier, ceiling fan, range
  hood, `appliances`, `lighting.ceiling`. Surface lane: cushion 6, decoration 6, table lamp 4, microwave 1, small appliance 1 (`report.md:167-174`).

## 2. Coverage matrix

The table header is in English and is kept short. Abbreviations:
- **Sources:** RP = RoomPlan object or surface, DET = detector mark, LANE = M9-1f surface lane, DEP = LV depth, CROP = MATCH/GEN photo,
  COL = RoomPlan `colorHex` and `surfaceColors`.
- **Modes:** AUTO / CHOOSE / GEN(eric) / KEEP / Q (question card) / GEO (geometry proposal).
- **Windows:** m9 = this window, cv2 = catalog-v2, rp = renoda-roomplan (P3), lv = kot-plan LV, el = editor-light.

| Element | Evidence | Today (salon5 / code) | Editor representation | Catalogue target | Mode | Gap | Owner |
|---|---|---|---|---|---|---|---|
| Sofa, armchair | RP sofa (+attributes), CROP, COL | 4 sofa boxes; B matched in trial | placed product replacing the box | `kanepe` 400, `koltuk` 398 | AUTO/CHOOSE | worker + UI | m9 |
| Chairs (grouped) | RP chair, CROP; C grouping | 6 identical boxes = 1 group | N items of one product | `sandalye` 260 | AUTO (group) | worker | m9 |
| Dining / coffee / side table | RP table | 7 boxes; dining table 0 fit (size) | product | `yemek-masasi` 61, `sehpa` 310 | CHOOSE/GEN | dining sizes are scarce; RoomPlan heights are inflated (abc plan O3) | m9, cv2 |
| Bed, wardrobe, bookcase, TV unit, sideboard | RP bed/storage (+storage attributes) | 16 storage boxes of unknown role | product or GENERIC | `yatak`, `gardirop`, `kitaplik`, `tv-unitesi`, `konsol-dresuar` | CHOOSE/GEN | storage role is ambiguous; no wardrobe generator (CV3-09) | m9, cv2 |
| Kitchen run (base/wall/tall) | RP storage in kitchen section, stove/oven/dishwasher/fridge | A-candidates flagged only (`objects.py:187`) | CV3 configured modules (`config`, `kitchenRuns`) | `mutfak-modulu` templates (hidden) | Q ("Mutfağı modüllerle kur?") | `CUSTOM_FURNITURE_ENABLED` off (`env.schema.ts:29`); depth/height nearly fixed | m9 + CV3 |
| Fridge, oven, dishwasher, washer, hob | RP | 1 each; 0 fit for dishwasher | product, or a slot in the run | `buzdolabi` 6, `firin` 1, `bulasik-makinesi` 1 | CHOOSE/GEN | thin catalogue | cv2 |
| Range hood | DET (WALL) + rule | 1 false hood = AC (fact a) | product above the hob | `davlumbaz` 4 | evidence, else Q (no default) | new plausibility rule R1 (§3.5) | m9 |
| Wall AC | DET | 4 marks for truth 1; glass conflicts | product | `klima` 14 (portable only, CV2-00:168) | CHOOSE/GEN | no split units in the catalogue | cv2 |
| TV | RP television, DET | | product | `televizyon` 1 | GEN | catalogue | cv2 |
| Hinged doors | RP door (size, isOpen, wall) | 4; 0 products fit at 5 cm | `OpeningFinish {style,color}` at the exact size, or `productId` when within 5 cm | `kapi` (G1 widths 76/86/96) | AUTO style + CHOOSE product | no opening size params (F13) | m9, cv2 |
| Sliding / balcony / glass door | RP door + DET `glass_door` (label-only, dropped) + Q | glass type unknown | finish + `slide_mode` product | `kapi` balcony/sliding (G2) | Q "Cam tipi?" | keep the glass_door cluster server-side (§3.4) | m9, cv2 |
| Windows (incl. balcony glazing) | RP window, DET `window` (hard negative), Q | 2 windows; 0 fit | finish style DOUBLE/GRID/TRANSOM, colour | `pencere` (G2 PVC, tilt-turn) | AUTO style + Q glazing | cam balkon types and glass materials need a **cv2 request that has no owner or date yet** | cv2 |
| Curtains, blinds | DET curtain runs (`plan.py:65-131`) | 10 marks; several tiny | product bound to rail or opening (`host` OPENING) | `perde`, `stor` (G3/G4) | CHOOSE | width is fixed until G5 stretch | m9, cv2 |
| Chandelier / pendant | DET | 1 of 2; fan twin | CEILING product | `avize-sarkit` 74 | AUTO/CHOOSE + "Hangisi?" | conflict field not on the server (F11) | m9 |
| Ceiling lights, spots | DET (`lighting.ceiling`, spotlight) | 5 of 24 spots | CEILING products, or default spots (CV2-16c2) | `plafonyer`, spot | CHOOSE count | detector recall; editor-light owns the light look | m9, el |
| Wall sconce, floor and table lamps | DET, LANE (table_lamp 4) | lane only | product on a carrier or the floor | `duvar-aplik`, `lambader` 85, `masa-lambasi` 188 | CHOOSE / tray | needs B1 carriers | m9 |
| Surface items (cushion, vase, decor, books, small appliances) | LANE, CROP (lane crops never uploaded) | 6 cushions, 6 decorations | SURFACE guest (`parentItemId`) or a tray chip | `kirlent`, `vazo-obje`, `kucuk-ev-aleti` (match-only) | CHOOSE / tray | server-side lane storage is an owner decision (Q3) | m9 |
| Rug, mirror, wall art, plants | DET, CROP | rug 2, mirror 3 (truth 1), art 6, plant 5 | product | `hali` 279, `ayna` 76, `tablo` 363, `bitki` 72 | AUTO/CHOOSE | plants are small in the catalogue; mirror false marks | m9 |
| Radiators (kalorifer) | DET (0 clusters), Q under each window | 0 found (fact c) | WALL product, stretchable later | `petek` (0 products) | Q + GEN | catalogue item missing; detector recall | cv2, m9 |
| Skirting (süpürgelik) | geometry (floor/wall junction, LV-FP) | 4 noise clusters (fact d) | `scene.baseboard` (+ CV2-10 presets) | none: a scene property | GEO (on, 10 cm, colour) | presets not built; height not measured | cv2, m9 |
| Ceiling levels, steps, slopes, types | DEP (LV), manual LV-5c/5e | 1 raised rectangle; no ceiling data | `ceilingAreas`, sloped transition | none | GEO from LV | LV-2/3 not started | lv |
| Floor levels, platform | RP stairs box -> raised area, LV-4m | a 1.99 x 0.99 platform (cross-plan :19-23) | `raisedAreas` | none | GEO | LV | lv |
| Floor finish zones | COL + section | one floor material only | `floorFinishes` (proposed) | parquet, tile (SURFACE products) | **not covered in P1–P4** | no schema (cross-plan :28) | editor owner open |
| Wall and floor colours | COL (`surfaceColors`) | stored | paint, floor suggestion (`suggestFloors`, `finishes.ts:554`) | paint, parquet | CHOOSE | | m9 |
| Stairs | RP stairs, P3 home | not drawn in the room editor | home stairs (P3) | none | **not covered in P1–P4** | P3 item 1 | rp |

## 3. The matcher worker

### 3.1 Topology
- **Queue and consumer.**
  - Queue `room-match` in `@keyif/jobs`: `ROOM_MATCH_QUEUE`, `RoomMatchJob {type:'match-room', roomId, pass:'SIZE'|'PHOTO'}`, and
    `ROOM_MATCH_JOB_OPTIONS` with attempts 3, exponential backoff 5 s and the same remove rules as `jobs/src/index.ts:87-91`.
  - The consumer is a new process `apps/worker/src/room-match/main.ts` with concurrency 1.
- **Container.**
  - Compose service `matcher` uses the api image with entrypoint `node /app/worker/dist/room-match/main.js`.
  - It has no Docker socket, a read-only root filesystem, `cap_drop: ALL` and its own DB role (SELECT on rooms, crops, products and
    vectors; INSERT/UPDATE on `room_match_runs` only).
  - **Private-bucket key.** Today there is one private key set, used by the API (`env.schema.ts:75-77`). The matcher gets a **separate
    R2 service-account token** with Object Read only, as new env vars `S3_MATCHER_ACCESS_KEY_ID` / `S3_MATCHER_SECRET_ACCESS_KEY`.
    - If R2 can scope the token to the prefix `u/*/rooms/*/crops/`, use that; otherwise it is bucket-read only.
    - The read-only boundary is real only because this key is separate: the API's read-write key never enters the matcher env.
    - Rotation goes into the ops runbook.
  - It has no fal key and no JWT secret.
  - **Network.** The compose default network does not restrict egress. P1a adds an explicit step:
    - put the matcher on an internal network with postgres and valkey;
    - give it egress only to the bucket endpoint and `assets.renoda.app`, through a host firewall (nftables) rule on the matcher's
      container network, written in `infra/` and verified with a curl test in the deploy check.
    - Until that step ships, the spec claims **no** egress restriction.
  - **Memory.** The limit is set from the P0 measurement (peak RSS of a 64-object room plus 50 % headroom). The 2 GB figure is a
    placeholder; the ONNX model is about 375 MB fp32 (int8 about 95 MB, only if parity holds).
- **Why not the API?** Embedding would block the request path. **Why not the worker?** F8/F9: the worker is the one place that should
  never see private objects.

### 3.2 Trigger, idempotency, retries
- **Pass SIZE.** `RoomsService.createCapture` enqueues it next to `enqueueCapture` (`rooms.service.ts:250`), only when
  `ROOM_MATCH_ENABLED` is on and the account has ROOM_DETECTOR.
- **Pass PHOTO.** The manifest PUT is the completion signal: the phone sends it after the crops are uploaded
  (`ObjectCropsService.setManifest`, `apps/api/src/capture/object-crops.service.ts:155`; route `object-crops.controller.ts:38`).
  `setManifest` enqueues PHOTO after its transaction. A delayed PHOTO job (10 min after Save) is only the fallback for a manifest that
  never arrives; it runs with whatever crops exist.
- **Re-run.** A retype (`rooms.controller.ts:100`) or a room geometry edit enqueues SIZE again. Unchanged objects keep their entries
  (keyed by `capturedId` + object hash).
- **Job id.** `room-match-<roomId>-<pass>-<md5(document)>-<cropSetHash>-<MATCHER_VERSION>`. For the SIZE pass `cropSetHash` is the
  literal `none`; for PHOTO it is the md5 of the sorted `storage_key:sha256` list of the room's crop rows. The id uses dashes like
  `rooms.service.ts:673`, because custom ids must avoid `:` in BullMQ 6.3.4 (`apps/worker/package.json:34`). The hash follows the pattern
  of `room-capture.ts:32`; the random UUID of `:673` is not used. A duplicate enqueue is a no-op.
- **Supersede.** A newer run marks older READY runs of the room SUPERSEDED.
- **Sweep.** Every 10 min, re-enqueue runs stuck QUEUED or RUNNING for more than 15 min (`room-capture.ts:96` pattern).
- **Budget per room.**
  - CPU: set from the P0 spike (ms per image × crops per room on the prod host's CPU count); no figure is claimed before it.
  - At most 8 crops per object, 64 objects and 3 candidates kept per object.
  - **Zero paid calls.**
  - Over budget, the run ends PARTIAL with what it has.

### 3.3 Run record and status (migration, after the main merge)
- **Table `room_match_runs`.** Columns: `id uuid7`, `room_id` (FK cascade), `user_id` (FK cascade), `pass`,
  `status QUEUED|RUNNING|READY|PARTIAL|FAILED|SUPERSEDED`, `doc_hash`, `crop_hash`, `matcher_version`, `catalogue_version`
  (max `updated_at` of ACTIVE products + vector table version), `params jsonb` (thresholds and weights used), `proposal jsonb`
  (≤ 256 KB, CHECK), `counts jsonb`, `error_code`, `created_at`, `finished_at`, and `decisions jsonb` (per design: accepted, rejected,
  swapped, conflict answers).
- **API.**
  - `GET /rooms/:id/match` (owner only) returns the latest non-superseded run with its status and proposal.
  - Crop thumbnails for the editor are a **separate** owner-only path: short signed URLs (60 s) made by the API's object-crops service
    (`object-crops.controller.ts:110`). The matcher never makes or uses signed URLs.
  - `PATCH /rooms/:id/match/decisions` with `{designId, entries}` is idempotent.
- **Status surfaces.**
  - Phone rooms list chip: "Eşleştiriliyor…", "Öneriler hazır (12)", "Eşleştirme yapılamadı".
  - The editor polls every 5 s while the run is QUEUED or RUNNING, at most 5 min.

### 3.4 Inputs
- **Room document.**
  - `capturedObjects` (role item/fixture, `visible`, `source` ROOMPLAN/DETECTOR/MANUAL, `userCorrected`, `colorHex`, `rawCategory`).
  - `openings`, `surfaceColors`, `raisedAreas`/`ceilingAreas`, sections.
  - RoomPlan attributes when present (the phone already sends them to the capture summary, `flow.ts:81-93`, but not to the room:
    small DTO addition, optional).
- **Crops.** `room_object_crops` MATCH and GEN, read directly from the private bucket with the matcher's own read-only key (§3.1).
  GEN uses its mask for a tight crop (abc plan O8).
- **Detection summary (new optional DTO field, Phase 3).** A compact `detectionSummary` on the capture payload, ≤ 16 KB:
  - conflict groups `{rule, default, members[clusterId, key]}`;
  - the `glass_door` and `window` cluster positions snapped to openings;
  - lane items `{class, count, room-local x/z, carrier id}`.
  It is keys and numbers only, never a photo, and gated by DETECTOR consent. Owner question Q3 decides the lane part, because M9-1f
  promised lane positions never reach the server (F11).
- **Catalogue.** ACTIVE products with a VALIDATED GLB, sizes, family ids, slug tree, dominant colour per image, and SigLIP 2 vectors
  from table `product_image_vectors (image_id FK, model, revision, vec vector(768), lab real[3])`.
  - Primary key `(image_id, model, revision)`.
  - An HNSW index (`vector_cosine_ops`) is used for the cross-category "show all" search. The per-slug ranking filters by product
    first and stays brute force (at most about 1.6k images per slug).
  - The backfill is an ops CLI (`infra` profile `ops`, like `detector-register`). It fetches public catalogue images and embeds them
    with the same model; every catalogue import run triggers it for new images.
  - **Re-embed policy:** a new model revision is written as new rows next to the old ones (about 17.8k images, one ops run). The
    matcher reads only `MATCHER_VERSION`'s revision. Old rows are deleted once no READY run references that revision.
- **Embedding runtime: P0 spike with a go/no-go.**
  - Export the SigLIP 2 vision tower to ONNX.
  - On the prod host, record the CPU count, ms per image (fp32 and int8), peak RSS, and parity (cos ≥ 0.999 on 200 images vs
    `~/m9-match-data/embeddings/siglip2`).
  - **Go:** ORT in the matcher.
  - **No-go fallback 1:** a Python sidecar (torch BSD-3, transformers Apache-2.0, the pinned set of `tools/m9-match/README.md:51-64`;
    pg8000 rather than LGPL psycopg).
  - **No-go fallback 2:** vectors computed at crop ingest by the same sidecar, if the per-room latency is too high.

### 3.5 Algorithm (port of `tools/m9-match/m9_match/trial` to TypeScript, golden-tested against salon5 `plan.json`)
- **L0 eligibility.**
  - Skip `structure.*` and objects that are hidden or not replaceable (`capturedPermissions`, `packages/scene-engine/src/capturedEdits.ts:9`).
  - Skip DETECTOR marks of tier low unless they are in a conflict group.
  - `kitchen.*` and small decor are match-only (F16): they get CHOOSE at most, never AUTO.
- **L1 category.**
  - Capture key -> `matchCategoryForCaptureKey` (main), else `catalogCategoryForCaptureKey`. Candidates are the slug and its
    descendants.
  - The RoomPlan category and attributes refine it: table shape, storage type, chair type.
  - A sink is decided by the kitchen section (class map step 0, `sink` row).
- **L1b plausibility rules** (new; every rule only demotes to Q, it never deletes):
  - **R1 hood (owner 2026-11-14: evidence, never a fixed default).** A hood box with a hob, oven or range within 1.5 m horizontally and 0.5-1.2 m
    below it is a hood (no card). Otherwise the matcher sums named evidence terms (`R1_WEIGHTS` in `core/objects.ts`; positive favours the wall air
    conditioner): cooktop within 1.2 m (C4 L8 is this one term, +1 when none), height of the box centre (+0.5 above 2.1 m, -0.5 up to 1.9 m), top within
    0.3 m of the ceiling (+0.5), depth (+0.5 up to 0.3 m, -0.5 from 0.35 m), a separate AC object within 0.8 m (+1), wall cabinets flanking it (-0.5 one
    side, -1.5 both), and, when crops exist, the PHOTO term `(best AC cosine - best hood cosine) / 0.05` clamped to +-1.5. Beyond `R1_DECIDE_MARGIN`
    (3.0, tuned in P1d) the box is decided (an AC is matched as an air conditioner, a hood as a hood; the entry carries `conflict.decision 'decided'` and
    the evidence); otherwise a `question` entry `which-one` (hood / AC / none) with `conflict.default` null: nothing is preselected. The detector's confidence
    for the box is not in the room document (phase 3 `detectionSummary`), so it is not a term yet. Salon 5 regression: the hood box alone is a question
    (score 2.5), never an automatic hood; with a separate AC beside it or a crop that looks like air conditioners it is decided as an AC.
  - **R2** C4 conflict groups (fan/chandelier, vacuum/plant) become "Hangisi?" cards, each with its default.
  - **R3** A curtain box over a door is dropped (`trial-scene.ts:376-420`).
  - **R4** A DETECTOR item fully inside a RoomPlan box is demoted (C4 A1c).
- **L2 grouping (C).** `group.py` rules: same category, every axis within 10 %, SigLIP 2 cosine ≥ tau (0.80). A group is chosen as one
  product.
- **L3 size.** Scale 1, w/d swap for non-wall items, `fits_raw` with tolerance (0.15, 0.50, 0.15) and height weight 0.6. RoomPlan heights
  are inflated (F3), so heights are loose. Curtains compare width only (`score.py:36-38`). Stretchables use `params` only when
  `ITEM_PARAMS_ENABLED` is on.
- **L4 appearance.** SigLIP 2 cosine, crop vs catalogue images: mean of the top 3 views, mapped through the cosine range (0.45-0.80).
  DINOv2 is not shipped (view-sensitive, `group.py:41`).
- **L5 colour.** CIEDE2000 between the `colorHex` (or masked-crop Lab) and the product's dominant Lab, scale 30.
- **L6 material.** Zero-shot text vectors, optional. Weight 0.10 only when both sides have it; otherwise it moves to appearance.
- **Score.** F2 weights; family de-dup (`tools/m9-match/m9_match/families.py:103`).
- **Tier.**
  - AUTO: `score ≥ T_auto(cat)`, `fits_raw`, a photo-based score, and not match-only.
  - CHOOSE: `score ≥ T_choose`.
  - GENERIC: a category is known and a proxy template exists (F7).
  - KEEP: otherwise.
- **Explainability.** Every entry stores its components (category, app, colour, size, material), size deltas in cm, and the reason in
  Turkish for the UI ("ölçü 18 cm farklı", "fotoğraf yok: sadece ölçü ve renk").

### 3.6 Threshold and calibration (owner decision 4, cross-plan :76-78)
- **Start values.**
  - `T_choose` = 0.60, +0.10 without a photo (F2).
  - `T_auto` = **disabled** (null) until step 4 below.
- **Procedure.**
  1. Run PHOTO on salon5 (and salon2/salon3 for spread), test account, `keyif_m9`.
  2. Show the owner a side-by-side page, an artifact or the extended `trial/html.py`, with one row per group:
     - the scan photo;
     - the box size;
     - the top-3 products, each with its thumbnail, size delta and score;
     - the GENERIC proxy render;
     - "kutu kalsın".
     He labels each row: "aynı / benzer / idare eder / kötü".
  3. Labels go to `labels/<room>.jsonl` (the existing `review.py:46` format, extended with the tier).
     `calibrate` (leave-one-object-out) returns `T_auto` per category family: the lowest score at which the **point** precision of
     "aynı"|"benzer" is ≥ 0.90, with at least 5 labelled objects (a grouped decision such as 6 identical chairs counts once).
     The Clopper-Pearson bound (`calibrate.py:28-39`) is printed beside each value **for information only**. A one-sided 95 % lower
     bound ≥ 0.90 needs about 29 straight successes in one family, which a few salons cannot give. That bound becomes the gate for the
     customer release, after more scans.
  4. The owner approves the table (numbers per family). AUTO for any **non-test** account stays off behind the flag
     `ROOM_MATCH_AUTO_PUBLIC` (default false). It may be turned on per family only when the one-sided Clopper-Pearson lower bound
     is ≥ 0.90. The values are stored in `params` of the matcher config (a code constant with a
     version, never a home-directory file). `MATCHER_VERSION` bumps, so all rooms re-run.
- **Amendment (P1d, 2026-11-14):** the owner's approval of the per-family `T_auto` table is recorded as a DB row (`room_match_threshold_configs`, status APPROVED), because a code constant plus a `MATCHER_VERSION` bump would orphan every label (derivations never mix versions). The matcher does not read the row until a later phase (P1d-2) with its own approval; see `M9-4-P1d-calibration-spec.md` 8.4.
- The GENERIC cut-off (decision 4, "belli bir eşiğe kadar") is set the same way: GENERIC is offered when the best product is below
  `T_choose`. The owner chooses per family whether GENERIC is shown by default or only on request.

### 3.7 Output model (`proposal` JSON, versioned)
`{version, roomId, docHash, entries:[...]}`.

Each entry: `capturedId`, `groupId`, `kind` (`replace` | `opening-finish` | `surface-guest` | `baseboard` | `kitchen-config` | `question`), `tier`,
`candidates[≤3]` {`productId, variantId, score, components, sizeDeltaCm{w,d,h}, imageId`}, `generic {templateId}`,
`conflict? {rule, decision 'decided'|'question', chosen|null, default|null, alternatives[], members[], evidence[], score}`, `question? {key, options[]}`, `reasonTr`.
The proposal holds **no photo bytes and no world coordinates**, only ids, scores and room-local numbers.

### 3.8 Editor decision UI (web, also inside the phone WebView)
- **Fresh design auto-apply.**
  - A design is fresh when it has no items, no `replacedByItemId` and no proposal decision yet.
  - The editor applies all AUTO entries (and, if Q2 = a, the "yaklaşık" products) in **one commit**, via `buildPlacedItem` +
    `withCapturedEdit` (`trial-scene.ts:214-310` mirrors the editor helpers).
  - The new origin value is `PlacementOriginSchema` `'MATCH'` (today `['MANUAL','AI']`, `packages/scene-schema/src/index.ts:282`). This
    is a schema enum addition with a capability key, so an older web refuses the scene rather than misreading it.
  - **Race protection (BLOCK 1).**
    1. Apply only when the editor store is clean (not dirty, no pending autosave).
    2. Claim the apply on the server first: `POST /rooms/:id/match/apply {designId, runId, designVersion}`. It writes
       `decisions[designId].applied = {runId, at}` only if no claim exists and `designs.version = designVersion` (one conditional
       UPDATE). Otherwise it answers 409 and the editor shows "Öneriler hazır" instead.
    3. Save through the existing compare-and-set PUT: `baseVersion` must equal the stored version, else `VERSION_CONFLICT`
       (`apps/api/src/rooms/designs.service.ts:301-307,390-401`).
    4. If that save fails, the claim stays. The editor reverts the local commit and shows the review sheet; nothing is applied twice.
  - Two editors (phone WebView + web) on one design: only the editor that wins the claim applies. The other gets 409, reloads at the
    new version and shows the badges.
  - A banner then shows "12 eşya katalogdan yerleştirildi · İncele · Geri al". Undo is the normal undo (one step).
  - It never runs while the user is editing; a proposal that arrives mid-session only shows "Öneriler hazır".
- **Review sheet "Taranan eşyalar".**
  - One row per group, sorted with conflicts first, then CHOOSE, AUTO, GENERIC, KEEP.
  - Left: **the scanned object's photo**, or the box silhouette with its size when there is no photo (this answers the owner's "what is
    being matched?").
  - Right: the 3 candidates, then "Genel model" and "Kutu kalsın".
  - Tapping a candidate swaps it in one commit (the existing `replaceCaptured` flow).
  - Selecting a row highlights the box or item in 3D.
- **Badges.**
  - Items placed by the matcher show an "önerildi" chip until the user taps "Tamam", swaps, or deletes. The state is in
    `decisions[designId]`.
  - Bulk actions: "Tümünü kabul" (keeps the current picks, clears the chips), "Tümünü geri al" (removes every matcher item in one
    commit, so the boxes return).
- **"Hangisi?" cards.** Chandelier vs ceiling fan, vacuum vs plant, hood vs AC (R1). Each card offers its two or three choices plus
  "Hiçbiri" (hides the captured object in this design via `capturedEdits.hidden`, never a room change).
- **Tray (M9-1f).**
  - `surface-guest` entries with a carrier that the matcher placed are applied as SURFACE guests of the replaced carrier (B1).
  - Entries without a carrier become `pendingPlacements` chips with the product pre-chosen (`editor.store.ts:2694-2705`).
  - Because the tray is memory-only, the proposal is the durable source: a reload rebuilds the chips from undecided entries.
- **Questions.** "Cam tipi?", "Bu pencerenin altında petek var mı?", "Mutfağı modüllerle kuralım mı?", "Süpürgelik ekleyelim mi?".
  Each is a one-tap card; the answer is stored in `decisions`.
- **Undo across sessions.** "Taramaya dön" removes every item whose capturedEdit came from the matcher (the decisions list) in one
  commit. It replaces the trial's `--undo` for product use.

## 4. Openings (doors, windows, glass)
- **Phase 2a: exact size, no product (S-M).**
  - For every RoomPlan door, window and opening, propose an `OpeningFinish {openingId, style, color}` without `productId`. The opening
    stays at its scanned size and renders procedurally (`apps/web/src/editor/three/OpeningMesh.tsx:100-200`).
  - Door style: PANEL by default; GLAZED when a `glass_door` cluster is on that opening (needs §3.4). An exterior wall + width ≥ 1.4 m +
    a glass cluster means a sliding/balcony candidate.
  - Window style: DOUBLE when width ≥ 1.2 m (`finishes.ts:269`), else SINGLE; GRID or TRANSOM only by choice.
  - Colour: white, unless the crop or `colorHex` says otherwise.
- **Phase 2b: product within 5 cm.** Bind the product with `bindDoors`/`bindWindows` (`finishes.ts:144,292`), shown as CHOOSE with the
  size delta.
- **Phase 2c: size-parametric openings (request to cv2).** The goal is an `OpeningFinish.params` (or opening `product_param_specs`) so a
  catalogue look (G1/G2) is built at the scanned size. Until then the procedural finish is the honest answer, because more fixed SKUs do
  not fit (F1, cross-plan :31-32).
- **Glass and glazing question.** One card per window and balcony door: "Cam tipi?"
  - Options: Düz (ısıcam) / Buzlu / Cam balkon katlanır / Cam balkon sürme / Giyotin / Bilmiyorum.
  - The answers map to style plus a `glass` material key. Cam balkon types are not in the catalogue yet (cv2 request).
  - Detector `window` is a hard negative; `glass_door` only presets the card.

## 5. Geometry-derived features
- **Skirting.**
  - Propose `scene.baseboard = {key: <wall paint or white>, height: 0.10}` (default of `editor.store.ts` per CV2-10 §1) on a fresh
    design, as a question card ("Süpürgelik ekleyelim mi?"). It is not auto-applied, because the skirting height is not measured.
  - Detector `skirting_board` marks are ignored (fact d).
  - When CV2-10 presets exist, the card offers the 7 materials and 3 profiles. LV-FP keeps strips correct on platforms.
- **Radiators.**
  - RoomPlan has none (F12) and the detector found 0 (fact c).
  - Add a question per window on an exterior wall: "Altında petek var mı? (genişlik ≈ pencere)". A yes places a GENERIC radiator at the
    window width, 0.6 m high, 0.10 m deep, centred, 0.10 m off the floor.
  - Use a `petek` product once cv2 has one; a stretchable one per z8tj1hpgxy later.
  - In parallel, file a detector-recall task: frames with radiators exist in the owner's video (detector window, consent rules apply).
- **Ceiling levels.** The matcher reads `ceilingAreas`/`raisedAreas` and does not produce them. LV owns the extraction; until LV-2/3 the
  manual LV-5c/5e/4m tools are the path. Ceiling spots respect sloped regions (LV-5e refuses recessed spots on slopes).
- **Stairs.** P3 item 1 (cross-plan :50-51); out of this spec.

## 6. Privacy, consent, legal, flags
- **Flags.**
  - Env `ROOM_MATCH_ENABLED` (default false), plus the account feature ROOM_DETECTOR (test accounts only until M9-3 legal review and
    consent v4).
  - The web reads `match` capability from `GET /rooms/:id/match`; no proposal means no UI.
- **Consent.**
  - Pass SIZE uses only room geometry and `colorHex`, which already require CAPTURE plus the colour consent version (F8).
  - Pass PHOTO requires OBJECT_PHOTOS (crops exist only then).
  - Nothing needs OBJECT_PHOTOS_GEN; the matcher never calls fal.
  - Labels from the owner's calibration are his own test data. Re-using any customer's labels for training needs the separate TRAINING
    consent.
- **Retention.** Runs cascade with the room and user; thumbnails only via short owner-only signed URLs; the proposal holds ids only;
  revoking OBJECT_PHOTOS re-runs SIZE and drops the photo components.
- **Security review items:** the matcher key, the owner-only signed-URL endpoint, the proposal size cap, parameterised SQL (pg), and the ONNX
  model pinned by sha256 in the image.
- **Licences.**
  - SigLIP 2 weights (Apache-2.0) and ONNX Runtime (MIT) go into `THIRD_PARTY_NOTICES`; so do the sidecar packages if the fallback
    is used.
  - **Licence decision for the vector backfill (owner, final 2026-11-14), per source.** Catalogue photos may be embedded for `abo` (CC-BY-4.0) and our
    own renders `renoda-fixture`, `renoda-blender`, `renoda-sam3d` (CC0), and only when the image has its own provenance row
    (`catalog_source_images`) whose licence id (`spdx`, else `id`) is `CC-BY-4.0` or `CC0-1.0`. **Excluded** until separately approved: texture and paint
    swatch sources (`ambientcg`, `polyhaven`, `renoda-paint`) and vendor uploads (a product with no `catalog_source_products` row), for which a
    vendor-terms rights clause must be approved first; any new or unknown source is NO. This supersedes an earlier same-day answer that had also allowed
    swatches and vendor uploads. Implemented as an explicit allowlist in code (`apps/worker/src/room-match/licence.ts`); a missing licence row is NO.
    Each vector stores its source key (`product_image_vectors.source`, migration 20261114130000) next to model and revision, so a source's vectors can be
    deleted by one statement if the decision changes, and the matcher reads only allowed sources, so narrowing the list also takes effect without a delete.
    Imports of precomputed vectors take the source from the catalogue, never from the file. Consequence for ranking: vendor products have no vectors, so
    the matcher scores a product without a vector without appearance (category, colour, size) and holds it to the size-only threshold (0.70)
    (`missingVector: 'size-only'`, `Candidate.scoredWithPhoto`), instead of the reference's "appearance 0", which would bury every vendor product behind
    products that have vectors. The CC-BY-4.0 attribution duty stays with the catalogue's own credits for ABO; vectors are derived numbers and are not shown.

## 7. Phasing

| Phase | Content | Size | Depends on |
|---|---|---|---|
| P0 | <br>• Owner fills truth for salon5: furniture, openings, radiators and lights per category (Q1) <br>• count proxy-mesh template coverage per capture key <br>• ONNX spike with go/no-go (§3.4): prod-host CPU count, ms/image, peak RSS, parity; fallback chosen if no-go | S | none |
| P1-interim | **Owner demo before the merge:** an ops CLI (extends `apps/api/src/scripts/m9-trial`) runs the matcher core on `keyif_m9` for his test account and stores the proposal JSON on the room (a JSON file next to the room id under `~/m9-match-data/trial/<room>/proposal.json`, served to the editor by a dev-only read route on the local API 3500; no migration. It is not stored in `rooms.capture_report`, because the capture worker rewrites that column, `room-capture.ts:67`). The editor UI (P1c) reads it the same way. It is replaced by the run table after the merge | M | P0; the P1b core |
| P1a | Migration (`room_match_runs`, `product_image_vectors`), jobs constants, enqueue points, `matcher` service and compose, vector backfill CLI | M | **main merge** (M9 PR 1 API; migration timestamps renamed, cross-plan :62-63) |
| P1b | TS port of group/score/plan with golden tests on salon5 `plan.json`, R1-R4 rules, SIZE + PHOTO passes | L | P1a |
| P1c | Editor: proposal fetch, fresh-design auto-apply, review sheet with photos, badges, bulk, undo, "Hangisi?" (R1 + chandelier/fan from the room only) | L | P1b; web deploy before the app |
| P1d | Calibration session with the owner (§3.6), then `T_auto` on | S | P1c on the owner's account |
| P2 | Openings: 2a procedural finishes + 2b products within 5 cm + glass card; cv2 request for opening params | M | P1c; cv2 for 2c |
| P3 | Surface items + lights: `detectionSummary` DTO (after Q3), B1 carriers, tray rebuild, lamp and spot counts | M-L | M9-1f B1 spec, Q3 |
| P4 | Geometry: skirting card (+ CV2-10 presets when live), radiator questions + GENERIC radiator, LV areas read | M | cv2 (CV2-10, `petek`), lv |

**Fastest visible result.** P1 on the owner's salon: chairs, sofas, armchairs, coffee tables, rug and fridge/oven appear as products in
the first editor open after a scan (AUTO after P1d, CHOOSE before it). Kitchen modules stay a question (`CUSTOM_FURNITURE_ENABLED`).

**Acceptance on salon5 (and one new scan by the owner).**
- Per-category counts vs truth: every truth object is AUTO/CHOOSE/GENERIC/Q, or KEEP with a reason; no false hood (fact a); the
  chandelier/fan question appears once.
- Precision: AUTO "aynı/benzer" ≥ 90 % by the owner's labels.
- Owner rating on his 1-5 scale ≥ 4 (today 2/5, F1).
- Visible change: count the salon5 objects that render differently from today (product instead of a template or box); P1 target is
  ≥ 60 % of the replaceable objects.
- Time: proposal READY ≤ 2 min after the crop upload ends.
- Safety: zero writes to existing items or the room; "Tümünü geri al" restores every box (Playwright + phone).
- The replay harness (`tools/m9-replay`) scores counts automatically.

**Other windows:**
- catalog-v2: `petek`, cam balkon, opening params, CV2-10.
- roomplan/P3: home rooms get SIZE only (no detector or crops).
- LV: levels.
- editor-light: lights.
- AI window: the review UI pattern and the "never change existing items" rule.

**Risks:**
- Inflated RoomPlan heights.
- A thin catalogue (dining table, TV, dishwasher, AC, plants, curtains).
- Only 23 of 64 objects had crops (abc plan :16).
- ONNX parity, Apple Silicon vs x86.
- GLB front vs scan yaw (abc plan O7): a per-category yaw offset.
- Main moves about 80 commits a day: P1a must be in the first M9 API PR.

## 8. Open owner questions
1. **Truth list for salon5**: fill counts per category (furniture, doors and windows by type, radiators, lamps), (a) now from memory,
   (b) on the next visit with tape, (c) skip and use only the 1-5 rating.
2. **Objects below the threshold** (today they show the tinted proxy template or the box): (a) place the nearest-size catalogue product
   anyway, marked "yaklaşık"; (b) keep today's generic model or box; (c) decide per family on the calibration page.
3. **Surface items and conflicts to the server**: M9-1f promised lane positions stay on the phone. To place cushions and lamps
   automatically, room-local positions (no photos) must be stored with the room. (a) yes for test accounts, (b) only counts, no
   positions, (c) keep it phone-only (tray only).
4. **Auto-apply on a fresh design**: (a) yes, with one "Geri al", (b) never, always review first, (c) only for furniture, not lights or
   decor.
5. **Glass type card** options as listed in §4: (a) OK, (b) add or remove options (please list).
6. **Radiator question under each exterior-wall window**: (a) ask every time, (b) ask once per room with a count, (c) no question, wait
   for the detector fix.

## 8a. Owner answers (placeholder)
Q1: — · Q2: — · Q3: — · Q4: — · Q5: — · Q6: — (fill with date when answered).

## 9. Rev 2 changes (architect review 2026-11-11: APPROVE WITH CHANGES)
BLOCK:
1. Auto-apply is a server claim plus the existing `baseVersion` compare-and-set, only on a clean store, and covers two editors (§3.8).
2. The manifest PUT (`object-crops.service.ts:155`) triggers PHOTO; the delayed job is a fallback only (§3.2).
3. An explicit egress step and a separate read-only matcher key (`env.schema.ts:75-77` holds one key set today) (§3.1).

SHOULD:
4. Crop reads and editor thumbnails are separate paths.
5. ONNX P0 spike with go/no-go and fallbacks; no unmeasured budget.
6. HNSW index and a re-embed policy for the vector table.
7. New flag `ROOM_MATCH_AUTO_PUBLIC`.
8. Interim pre-merge route for the owner demo.
9. Stairs and floor zones marked "not covered"; the glass cv2 request marked as having no owner or date.
10. Licence notes.

NIT:
11. `cropSetHash` defined for both passes.
12. The memory limit is measured.
13. Placed items get origin `'MATCH'`.

### Owner answers recorded 2026-11-11 (M9 window)
- **Q1 salon truth list:** built from the owner's own salon video (IMG_0943.MOV, 2:55): one frame every 3 s, inspected like labelling by a sub-agent,
  frames deleted afterwards; inventory in `~/m9-match-data/truth/salon-video-inventory-2026-11-11.md` (outside the repo); uncertain items go to
  the owner for confirmation.
- **Q2 below the threshold:** (a) the nearest-size catalogue product, marked "yaklaşık", one tap to change; no coloured box.
- **Q3 surface items on the server:** (a) yes for test accounts: room-local positions (no photos) stored with the room.
- **Q4 auto-apply on a fresh empty design:** (a) yes, with a single "Geri al"; still only after the owner approves the thresholds
  (`ROOM_MATCH_AUTO_PUBLIC` stays off for others).
- **Q5 glass type options:** (a) the six options as listed are enough (Düz ısıcam / Buzlu / Cam balkon katlanır / Cam balkon sürme / Giyotin / Bilmiyorum).
- **Q6 radiator question:** (c) do not ask; wait for the detector fix (radiators come from the detector/RoomPlan once reliable).
- **Salon truth (Q1) note:** the video inventory covers what the video shows (it missed ceilings, the upper floor): the owner's own counts win where they differ (2 chandeliers, 16 recessed spots in the salon + 8 in the kitchen, 15 plants).

## 10. P1a implementation notes (2026-11-14, branch `feature/m9-5-matcher`, cut from `origin/main` 534f7591)

What P1a built: migration `20261114120000_room_match_runs` (`room_match_runs`, `product_image_vectors`), the `@keyif/jobs` contracts, the
enqueue points and `GET /rooms/:id/match`, the `matcher` process (`apps/worker/src/room-match/`), the compose service and the vector backfill
CLI. The algorithm (§3.5) is P1b: `apps/worker/src/room-match/engine.ts` exports the typed seam `runMatch(input, ctx) => MatchResult`; the P1a
stub ends every run FAILED / `NOT_IMPLEMENTED` without a retry. Deviations from the spec and from its file:line cites (verified against the code):

1. **Stale facts.** The worker no longer mounts the Docker socket (OC-02: Blender runs through a socket of its own, `docker-compose.prod.yml`);
   the reason for a separate `matcher` container stands on the private-bucket key alone (the worker has `S3_PRIVATE_*` blanked, the API's
   key set is `env.schema.ts:116-118`). `createCapture` enqueues at `rooms.service.ts:248-252`, `setManifest` is `object-crops.service.ts:158`.
   The capture worker hashes with `md5(document::text)`; P1a uses exactly that SQL expression on both sides (never a JS digest).
2. **Run table.** Status and pass are `TEXT` with CHECKs (the repo's `room_object_crops.kind` style) rather than Prisma enums; added `attempts`
   (sweep re-opens) and `updated_at` (the sweep's clock); `catalogue_version` and `lab` are nullable. Unique run identity
   `(room_id, pass, doc_hash, crop_hash, matcher_version)` is a DB index, so idempotency does not depend on Redis retention. CHECKs: 256 KB
   proposal, READY/PARTIAL needs a proposal, SIZE has `crop_hash = 'none'`, error codes only.
3. **HNSW index is partial** (`WHERE model = 'siglip2-base'`): Prisma has no HNSW index type and the migration-drift check flags a plain one;
   a partial index is also correct, because one index must not mix embedding spaces. A query must repeat the predicate and filter the revision.
4. **Who writes the run row.** The API writes the QUEUED row before it queues the job (so the matcher sweep also recovers a lost enqueue). The
   matcher creates a row only for the delayed PHOTO fallback, whose crop set is unknown at Save (`runId` is absent in that job's payload; its id
   is `room-match-<room>-PHOTO-fallback-<docHash>-<version>`). `RoomMatchJob` therefore has an optional `runId` (spec §3.1 had none).
5. **Enqueue points** (all via `RoomMatchEnqueuer`, all no-ops unless `ROOM_MATCH_ENABLED` and the owner has `ROOM_DETECTOR`, none can fail a
   save): Save (SIZE, PHOTO if crops exist, delayed PHOTO fallback), home capture (SIZE), geometry edit and retype (SIZE, PHOTO if crops exist),
   crop manifest PUT (PHOTO). A PHOTO run is never created without crops. A FAILED run is not retried for the same input (same document, same
   crops, same matcher version would fail the same way); a document or crop change or a `MATCHER_VERSION` bump is a new run.
6. **Supersede** happens when a newer run becomes READY/PARTIAL (not when it is queued), so an older proposal is not dropped until the newer
   one exists. `GET` still returns the latest non-superseded run, which while a new run computes is that QUEUED/RUNNING run (spec §3.3 wording kept).
7. **Read route.** Only `GET /rooms/:roomId/match` (owner, `no-store`, 600/h per account). 404 `MATCH_DISABLED` while the flag is off or without
   `ROOM_DETECTOR`; `{run: null}` when the room has no live run. The proposal is returned only for READY/PARTIAL. `PATCH .../decisions` and
   `POST .../apply` belong to P1c.
8. **Flags.** `ROOM_MATCH_ENABLED` exists twice by design: in the API env (queues, route) and in `infra/.env.matcher` (the process idles and
   touches neither Redis nor the database while it is off). Compose puts the matcher in profile `matcher`, so `deploy.sh up -d` never starts it.
9. **Matcher boundary.** Own zod config that refuses to start when a JWT, mail, fal, asset-write or API private-key variable is present; own
   `pg.Pool`; eslint forbids `room-match/**` from importing the asset worker's `config`, `db`, `storage`, `pipeline`. The crop reader refuses any
   key outside `u/<user>/rooms/<room>/crops/` of the run's own account and room and objects over 2 MB. `S3_MATCHER_*` live only in
   `infra/.env.matcher` (never in `.env.production`, which the api and worker load). `infra/matcher-db-role.sql` (verified on a scratch database:
   it cannot read users, designs or consents, and can write only `room_match_runs`) is run by the operator once; no migration creates a role.
10. **Egress is NOT delivered as a claim.** `infra/matcher-egress.sh` (nftables on `br-kmatcher`, `apply`/`remove`/`check`) is written and
    shell-checked but was not run on Linux (development host is macOS). Until `apply` and `check` pass on the server, the matcher has no egress
    restriction (§3.1 wording stands). The memory limit stays the 2 GB placeholder until P0.
11. **Vector backfill.** `vectors-cli.ts` (compose `vector-backfill`, profile `ops`): `plan`, `run` (pluggable `ImageEmbedder`; **none is
    registered**, the runtime is the P0 go/no-go) and `import` (precomputed `{imageId, vec[768], lab}` JSONL). Dry-run by default; a write needs
    `--yes --expect-database <name>`. Image fetch is same-origin to `ASSET_PUBLIC_URL`, no redirects, 5 MB, 15 s. The Lab column is a baseline
    (sharp's dominant colour of a 64 px copy flattened on white); P1b may recompute it with the reference method of `tools/m9-match`. Whether
    the catalogue images may be embedded at all stays the licence question of §6 and is not answered here.
12. **For P1b.** Replace `runMatch` in `engine.ts` (same name and signature). Input: validated `RoomDocument`, crop metadata rows, `limits`
    (8 crops per object, 64 objects, 3 candidates), `ctx.crops` (read-only crop reader, undefined without bucket settings). Output: a proposal
    (ids, scores, room-local numbers, <= 256 KB), `counts`, `params`, optional `catalogueVersion` and `partial`. Return `{kind:'failed'}` for a
    deterministic refusal; throw only for infrastructure trouble (3 attempts, then FAILED / `RETRIES_EXHAUSTED`). Bump `MATCHER_VERSION`
    (`@keyif/jobs`) in the same commit. The consumer lock is 120 s: a CPU-bound pass must yield to the event loop. Add tables to
    `infra/matcher-db-role.sql` only when the algorithm needs them. Catalogue vectors are read with `model = 'siglip2-base'` and the revision
    of the matcher version.

### 10a. Changes after the P1a reviews (docs/tasks/mobile/M9-4-P1a-code-review.md, M9-4-P1a-security-review.md)

- **Crop set hash** now includes the azimuth bin and the manifest `meta` (not only key and sha256), so a late or revised manifest is a new PHOTO
  run. MATCH crops only: GEN photos (OBJECT_PHOTOS_GEN, 3D generation) are neither read nor hashed; this narrows §3.4, which named GEN.
- **Consent and purge.** PHOTO runs are queued only while the owner holds OBJECT_PHOTOS. Deleting crops, purging a room or an account, the
  retention sweep and a room delete drop the PHOTO runs whose crops are gone (all runs of a deleted room); the matcher re-reads room and crops
  after the engine and supersedes the run instead of writing a proposal for photos that are gone.
- **Run life cycle.** A SUPERSEDED run moves back to QUEUED when the room returns to that exact input (undo); a FAILED run with an infrastructure
  code (`RETRIES_EXHAUSTED`, `STUCK`) opens again on the next enqueue; a retained completed or failed BullMQ job is removed before the same id is
  added; each pass of one Save has its own failure scope; a superseded run leaves a QUEUED row for the room's current document (the sweep queues
  it); the fallback job's exhausted run is found by the room's current hashes. The sweep leaves a run alone while its job waits, is delayed or
  active, and resets a retried job's attempts.
- **GET** returns the newest run that holds a proposal for the current document (a newer failed PHOTO run does not hide a usable SIZE proposal),
  else the newest run; `stale: true` marks a run made for an older document (the editor must not apply it).
- **Matcher hardening.** The matcher checks its own database role at start (refuses a superuser or a role that reads `users` or `designs`);
  credential-looking variables are refused in production; `DATABASE_URL` is needed only while the matcher is on; `pg.Pool` error handler; column
  grants only (rooms: five columns, crops: metadata columns, runs: insert identity columns and update result columns, `statement_timeout`);
  the role script asks for the password. Catalogue grants arrive with P1b. Backfill: raster formats only (jpeg, png, webp) before any decode, `--model` limited to
  `siglip2-base`. `infra/matcher-egress.sh`: one atomic nft transaction, an `input` chain for the bridge gateway, probes require a timeout and
  include the gateway, and the boot-time unit is documented. Still not run on Linux.
- **Not done in P1a, to carry forward.** (1) A Valkey ACL for the matcher (its `REDIS_URL` reaches every queue: the compose Valkey has no
  users); (2) an internal-only compose network with just postgres and valkey (the matcher is on `default` plus the egress bridge); (3) run
  retention (a cap per room and a prune of old SUPERSEDED/FAILED rows; P1a runs end FAILED anyway) ; (4) a re-run trigger after a
  `MATCHER_VERSION` bump (runs are created on save and manifest only; P1b needs a sweep or CLI that creates the missing runs); (5) the
  matcher does not re-read ROOM_DETECTOR or consent at run time (it cannot read `users`): a fallback job queued before a revocation still runs
  on geometry and colour; (6) the eslint import ban is a literal-pattern lint (`../../src/config.js` slips through); the env refusal, the own
  env file and the role check are the boundary; (7) log lines carry the run and room id (as the API logs do).

## 11. P1b implementation notes (2026-11-14, branch `feature/m9-5-matcher`, after P1a 12d93e55)

What P1b built: the algorithm (`apps/worker/src/room-match/core/`: colour, group, score, plan, curtain runs, rules; a TypeScript port of
`tools/m9-match/m9_match/trial`), the engine (`engine.ts` `runMatch`, `proposal.ts`, `catalogue.ts`, `photo.ts`), the ONNX SigLIP 2 embedder
(`onnx-embedder.ts`), the re-run trigger after a `MATCHER_VERSION` bump (`sweep.ts`) and run retention (API). `MATCHER_VERSION` is `p1b.0`; the
embedding space is `MATCHER_EMBEDDING` in `@keyif/jobs` (model `siglip2-base`, revision `75de2d55...`). Flags are unchanged (everything off by default).

### 11.1 Golden test (substitution: salon 5 has no plan.json)
- **No salon 5 plan exists.** The offline trial ran on two rooms before salon 5 was scanned (`~/m9-match-data/trial/01a1bd1f...` 64 objects,
  `01a1c1dc...` 72 objects, the "40 of 72" room of F1); salon 5's scan is a later raw scan. The Python reference reads the off-limits `keyif_m9`
  and the catalogue mirror, so it was not re-run. The golden is `01a1c1dc` (`core/__fixtures__/golden-salon2-plan.json`, 110 KB): boxes, classes,
  sizes (3 decimals), colours, the reference's pair cosines, catalogue ids with their recorded appearance cosines, and the expected scores and
  decisions of all 63 groups. Derived numbers only: no photo, crop, 768-d vector or pose. Expected values come from the reference's `plan.json`.
  Salon 5 is used for the R1 hood regression only, as derived boxes and classes (`core/core.test.ts`).
- **Result:** all 63 groups reproduce (partition, basis, ids), all 63 decisions (`benzer`/`keep-box`) and the same top-3 products for every group.
  Scores (`score`, `score_raw`, `score_tinted`) agree within 0.01, size components within 0.02, colour within 0.002.
- **Accepted differences** (all caused by what plan.json cannot carry): (1) sizes are rounded to 3 decimals, so six identical chairs tie on volume
  and the group order is ambiguous: one box carries a 1e-6 m nudge so that 777d5e76 sorts first, as the reference's unrounded sizes did (its partition
  proves it); (2) two candidates whose reference scores are within 0.003 may swap places; (3) the best scale step can move by up to 0.05 where the
  error curve is flat; (4) curtain runs cannot be rebuilt (no positions in plan.json; the plan merged none): `runDims` hook, runs are unit-tested on
  synthetic geometry; (5) the full ranking of a photo group cannot be replayed (only the top 3 carry cosines): the fixture injects the recorded
  per-candidate cosines (SigLIP 2 and DINOv2) and material, which is sound because the pool only adds products that score lower; (6) the no-photo
  groups are ranked over the union of the 130 recorded products (the ABO manifest uses other ids), which reproduces the top 3 for the same reason;
  (7) the kitchen adjacency flags need positions, which plan.json lacks (the category-based ones and the adjacency rule are unit-tested).
- **Production mode differs from the reference on purpose.** The reference ranks by the best uniform scale within +-15 % (`score_scaled`,
  `fits_scaled`); the editor always places scale 1 (F3), so production ranks by `score_raw` and gates on `fits_raw` (`rankBy: 'raw'`, a parameter).
  On this room 11 of 63 groups change decision (`benzer` 38 -> 29); the golden test runs the reference mode and asserts that raw never gains a match.
  Below the bar the nearest product is kept as `approximate` (owner Q2a) instead of "keep-box".

### 11.2 Deviations from the spec text
1. **L4 appearance** is the reference's (best catalogue photo per product, mean over members), not "mean of the top 3 views". **DINOv2 is not shipped**
   (appearance = SigLIP 2 only); the scoring code is generic over models, which is what lets the golden replay use both.
2. **L6 material is not produced** (it needs the SigLIP 2 text tower, which the vision-only ONNX file does not hold). The reference renormalises over the
   components that exist (the 0.10 goes proportionally to the rest); the spec text says it "moves to appearance". The reference behaviour is kept
   (golden parity). The hook `materialFor` stays for a later text tower.
3. **Colour**: the object side is `colorHex` only (no masked-crop Lab: that used GEN crops, which P1a excluded for consent). The product side is the
   `lab` column of the catalogue vectors, now computed with the reference's method (`dominant-colour.ts`: border-ring background removal, then
   k-means, k = 3, deterministic seed; see 11.7: the P1a baseline took the backdrop colour). Golden colours were taken from the reference's own
   features. The `lab` column and every vector exist only for the sources allowed in section 6, so until the backfill ran colour does not take part (and a vendor product never has one)
   (`counts.productsWithColour` says how many products had one).
4. **Families** come from `product_family_members` (the reference derived shared-image families from a local file). Curtain inheritance uses them.
5. **Catalogue filter** adds `taken_down_at IS NULL` and vendor `APPROVED` (the public listing rule); the reference's SQL had neither.
6. **L0 low-tier skip and R2** need detector tiers and C4 conflict groups, which are not in the room document (F11). R2 is the room-only part: a
   chandelier and a ceiling fan within 0.4 m (or footprint IoU >= 0.5), default chandelier. Replaceable = not `structure.*` and `capturedPermissions().replace`.
7. **R1** (evidence-based, 3.5: no fixed default; undecided is a `which-one` question with no preselected answer, no candidates and no generic model),
   **R3** (a DETECTOR curtain box over an interior door narrower than 1.2 m, at least half its width), **R4** (a DETECTOR box fully
   inside a RoomPlan box of another class, grown 0.05 m) demote to KEEP or a question; R3/R4 objects are left out of the groups. R3 is re-derived from
   `apps/api/src/scripts/m9-trial/trial-scene.ts` of the M9 worktree (that file is not in this branch).
8. **No `variantId`** in candidates (the matcher reads no variant data); **no names, URLs or storage keys** in the proposal (ids and numbers only).
9. **Tiers:** `AUTO` is never produced (`T_auto` null until the owner signs it, 3.6); `CHOOSE` for a passing product or an `approximate` one (Q2a); `GENERIC`
   through scene-engine's `pickProxyTemplate` on the `proxy_mesh_templates`; `KEEP` otherwise. Q6(c): no radiator questions. A curtain group without a
   photo and without a photographed curtain in the room stays a box (reference rule), also under Q2a.
10. **Objects over 64** keep the 64 largest by volume and end PARTIAL; the proposal stays far below 256 KB (64 entries x 3 candidates, about 50 KB).

### 11.3 PHOTO pass and the embedder (P0 evidence: GO, `~/m9-match-data/spike/p0-onnx-results.md`)
- **Real embedder, not a test double.** SigLIP 2 base vision tower exported to ONNX fp32 (372 MB, sha256 `d3392bfb...eed50`, Apache-2.0), run with
  `onnxruntime-node` 1.31.1 (MIT, CPU). int8 stays NO-GO (parity 0.94). The file is never in the repo or the image: the operator mounts it
  (`MATCHER_MODEL_DIR` -> `/models:ro`, compose `matcher` and `vector-backfill`) and pins the hash (`ROOM_MATCH_EMBEDDER_MODEL` /
  `_SHA256`, both or none); a different hash refuses to start. Without it a PHOTO run ends PARTIAL carrying the SIZE result (nothing is faked).
- **TypeScript preprocessing parity (the open P0 caveat) is closed.** sharp has no Pillow-equivalent bilinear (its `linear` kernel gave cosine mean 0.997, min 0.986 on 20 images, 20 % of them >= 0.999), so Pillow's bilinear (fixed point, horizontal then vertical pass) is ported (`resizeBilinearPil`): bit-exact against Pillow on the unit
  fixtures. Measured on the P0 spike's 200 catalogue images against the stored Python vectors: **cosine min 0.99981, mean 0.9999984, all 200 >= 0.999**
  (largest pixel difference 0.0078 = one grey level, PNGs with alpha). Latency on an M4 Pro (preprocess + model, one image at a time): 35 ms median
  (20 images), 67 ms median (200 images); the prod host's CPU is still unmeasured, so no budget is claimed beyond the 90 s photo budget in `photo.ts`
  (over it the run is PARTIAL). Peak RSS ~600 MB per P0.
- **Cost of the dependency:** `onnxruntime-node` unpacks to ~300 MB (all platforms; the linux x64 and arm64 libraries are ~70 MB). Its install script
  only fetches optional CUDA libraries and is disabled in `pnpm-workspace.yaml` (`allowBuilds`).
- **Vectors are not written anywhere yet** (the licence decision is in section 6: abo and our renders only). The catalogue vector table is empty in dev; the backfill CLI now has `--embedder siglip2-onnx`. Until the
  vectors exist, a PHOTO run finds no gallery and, like the reference, scores with the no-photo weights (basis `photo` only when a gallery exists).
  The licence answer (section 6, final 2026-11-14) allows abo and our renders only; writing vectors on live still needs the owner's go for the live write.
- **Reading crops:** at most 8 MATCH crops per object, objects not in the room never read, tight crop from `meta.boxInCrop`/`objectRectInCrop`, one
  vector per object = L2-normalised mean. A crop that fails is counted (PARTIAL); a run where no crop at all embeds throws (infrastructure, retried).

### 11.4 Re-run after a version bump and retention (P1a items 3 and 4)
- **Re-run:** each matcher sweep tick (10 min) opens the current version's run for at most 20 (room, pass) pairs that have runs of an older version and
  none of this one, for the room's current document and crops (`rerunAfterVersionBump`). Only rooms that already have runs qualify, so the API's gate
  (ROOM_DETECTOR, consent) still decides who is matched; deleted rooms and PHOTO without crops are never selected. Known gap (unchanged from P1a item
  5): the matcher cannot re-read the flag or the consent, so an account that lost ROOM_DETECTOR after its first run is re-matched on geometry and colour.
- **Retention:** done in the API (the matcher role has no DELETE and was not widened): when the API adds a run it deletes the room's FAILED and
  SUPERSEDED rows beyond the newest 8 or older than 30 days. READY, PARTIAL, QUEUED and RUNNING rows are never pruned.

### 11.5 Database role
`infra/matcher-db-role.sql` now names every catalogue column read: `products` (13), `categories` (3), `vendor_profiles` (id, status), `assets_3d` (7),
`product_family_members` (2), `product_images` (3), `product_image_vectors` (5), `proxy_mesh_templates` (16). Verified on `keyif_m95` with the
real role: the catalogue queries run; `users`, `designs`, `products.name`, `products.price`, `product_images.url` and an UPDATE are denied. (Finding:
the catalogue id columns are `text`, not `uuid`; the first draft's `uuid[]` casts failed there and are fixed.)

### 11.6 Proposal JSON for P1c (`apps/worker/src/room-match/proposal.ts`, version 1)
`{version:1, roomId, docHash, pass:'SIZE'|'PHOTO', entries[]}`; one entry per matched or demoted captured object, sorted by group then id:
`capturedId, groupId|null, kind ('replace'|'question'|'kitchen-config'), tier ('CHOOSE'|'GENERIC'|'KEEP'; AUTO reserved), approximate?:true,
basis ('photo'|'size'), candidates[<=3] {productId, score, components{category, appearance|null, colour|null, size, material|null}, sizeDeltaCm{w,d,h},
fits, imageId|null, colourDE|null}, generic?{templateId}, conflict?{rule 'R1'|'R2', decision, chosen, default (null for R1), alternatives[], members[], evidence[], score}, question?{key
'which-one'|'kitchen-modules', options[]}, mergedInto?, place?{x,z,width,members[]}, reasonCode, reasonTr`. Run record: `counts`, `params` (thresholds,
weights, `partialReasons`), `catalogue_version`, `partial` -> status PARTIAL. Group members share candidates; an editor applies a group as one choice.

### 11.7 After the P1b reviews (docs/tasks/mobile/M9-4-P1b-code-review.md, M9-4-P1b-ml-review.md)
ML review, 2 BLOCK and 5 SHOULD; code review, 10 SHOULD; all applied unless listed under "open".
- **Product colour (ML BLOCK 1):** sharp's `stats().dominant` is the most frequent histogram bucket, i.e. the white backdrop of most catalogue photos. `dominantLab`
  is now the reference method (`dominant-colour.ts`); a brown object on white gives L about 30, not 100 (test). Rows written by the P1a baseline hold the backdrop
  colour and must not be read: none exist on live (the vector table is empty), and `ON CONFLICT DO NOTHING` means a rewrite needs a new revision.
- **Vertical convention (ML BLOCK 2):** `position.y` of a captured object is the box BOTTOM (`normalizeCapture`). R1 and R4 used the centre. Fixed (gap = hood
  bottom minus hob top; R4 compares `y .. y + height`); boundary tests added. Also fixed on the way: the hood matched itself as a cooking appliance
  (`appliances.range` is a prefix of `appliances.range_hood`).
- **R1 (ML SHOULD 5, owner answer 2026-11-14):** not a fixed default: evidence terms and a decision margin (see 3.5 R1); undecided means a question with no
  preselected answer. Margin and weights are named constants for P1d.
- **Q2a (ML SHOULD 4):** below the bar the product offered is the nearest in SIZE (not the best look) and only when its raw size score is at least
  `APPROX_MIN_SIZE` 0.5 (a named constant, confirmed by the owner as the rule, its value tuned in P1d); otherwise GENERIC or the box (no more "TV 1.6 m box, 0.9 m product" cards). Raw mode only; the golden reference mode is unchanged.
- **Thresholds (ML SHOULD 3):** the production configuration (raw size, SigLIP 2 only, no material) on the golden room gives 30 `benzer` against the
  reference's 38, 10 decision flips (pinned in `golden.test.ts`), and re-orders the top-1 of about 38 % of groups. 0.60 / 0.70 were calibrated for the
  reference: P1d must re-derive them for this configuration, and `T_auto` stays null until then. The spec sentence "material moves to appearance" is wrong
  for the code (proportional renormalisation, as the reference); read 11.2 item 2.
- **Embedder inputs (ML SHOULD 6):** the tight crop is no longer re-encoded as JPEG (lossless PNG, `.raw()` size checked for 8-bit RGB); the 200-image parity
  was on catalogue images only, so parity on crops is still unmeasured (needs non-private test crops). sharp converts an embedded ICC profile to sRGB where
  Pillow ignores it: both sides now go through the same path for crops, recorded here, not removed.
- **Golden (ML SHOULD 7):** assertions on the weight basis, boundary tests for the ported constants (size tolerance, cosine bar, colour bar, scale grid,
  height flag), a production-configuration snapshot.
- **Liveness (code S1):** a hung socket cannot hold the job: 20 s per crop read and per embedding, a 110 s per-job deadline (`ctx.signal`, checked at every
  yield), pg pool timeouts. **Retry semantics (S2):** an undecodable or refused crop is that crop's problem (PARTIAL with the SIZE result); only
  an all-infrastructure failure throws. **Queue fairness (S3):** re-run jobs carry BullMQ priority 10 and a tick queues nothing while more than 5 jobs
  wait; one failing pair no longer stops the tick, and the stuck sweep and the re-run fail separately.
- **Grants (S6):** `room_match_runs` is read by column (no `proposal`, `counts`, `params`, `decisions`). A full SIZE job was run under the real role on
  `keyif_m95` (READY, proposal written; `proposal`, `decisions`, `users`, `products.name` and DELETE denied). **CPU (S7):** compose `cpus: 2` and 2 ONNX
  threads (`ROOM_MATCH_EMBEDDER_THREADS`). **Cap (S9):** only replaceable objects count toward the 64. **Ids (S10):** an object id with a control character
  or over 64 characters is `INVALID_INPUT`; the JS-side proposal limit is 235 KB (jsonb's text form is longer than compact JSON). The ONNX binding is
  imported lazily; `.env.matcher.example` ships the embedder variables commented out.
- **Open (known, not fixed here):** (a) **S4:** nothing re-runs when the catalogue or the embedder changes, only on a `MATCHER_VERSION` bump: after the
  vector backfill finishes or the model is mounted, the operator bumps `MATCHER_VERSION` (or a later phase adds a `catalogue_version` trigger), or existing
  rooms keep their size-only or PARTIAL proposals. (b) The re-run cannot see a revoked ROOM_DETECTOR (P1a item 5). (c) The wall-clock photo budget makes a
  PARTIAL cut host-dependent (objects are now embedded largest first, so the cut drops the smallest). (d) `RoomPlan attributes refine the category` (spec
  L1) is not implemented; crops are the first 8 by index. (e) The prod host's CPU and latency are unmeasured.
- **Found after the reviews (advisor):** BullMQ keeps jobs that carry a priority in the `prioritized` set, outside `wait`, so a back-pressure gate on
  `getWaitingCount()` never sees its own (prioritized) re-runs: the gate counts `wait` plus `prioritized` (checked against the real Redis in the db-check). A crop
  whose bytes differ from its row's sha256 is refused (as in the reference), not embedded.
- **R1 review fixes (docs/tasks/mobile/M9-4-P1b-r1-review.md):** an undecided R1 question carries no candidates, no `approximate` and no `generic` (they were an implicit
  hood choice); a hood decided as an AC while a separate AC object stands beside it stays a box (`R1_AC_DUPLICATE`) and the real AC carries the match (no two AC
  cards for one unit); height, ceiling distance and depth are one fact and count at most 1.0 together; the photo term has a dead band of 0.02 cosine and a scale of
  0.05 (a 0.025 difference no longer decides); the cabinet term counts wall cabinets only, on the same wall line, beside (not overlapping) the box; a decided
  reason says "matched" only when a product exists. For P1d: the `cooktop` term gives +1 for "no cooking appliance within 1.2 m", but a built-in hob is often
  undetected, so that term can over-favour the AC; weights, margin 3.0, dead band and `APPROX_MIN_SIZE` 0.5 are named constants to tune on real scans.

