# M8-22 — Seed catalogue v2: categories, variants and the photo + 3D gate

Status: DRAFT for owner review (2026-10-22). No code yet.

## 1. Why

The live test environment (renoda.app, `main`) has an empty catalogue, and the current seed is too
small and looks like toys:

| Seed (`seed/catalog.json`) | `main` | `feature/mobile-m8` |
| --- | --- | --- |
| Categories | 32 | 77 |
| Products | 45 | 45 |
| Categories with ≥1 product | — | 24 of 77 |
| Photos per product | 1 | 1 (all 45) |
| Products without a 3D model | — | 5 |
| Distinct GLBs | — | 32 (armchair.glb shared by 4 products) |
| 3D source | Kenney Furniture Kit (CC0, low-poly, flat colours) + generated boxes | same |

Owner decisions (2026-10-22):
1. Cover the objects found in practically every home, office and comparable space (target: ≥99 % of
   the objects a scan meets), with distinct variants per category.
2. **Gate:** a product enters the seed only with **≥2 photos** and a **3D model**, both licence-clean.
3. **Real-product look:** prefer models of real products (PBR textures, real proportions) over the
   toy-like Kenney style. Kenney models stay only as room-capture proxy fallbacks, never as products.

## 2. Coverage target

"≥99 % of objects" is measured against what we actually meet, not a guess:
- the 61 detector classes plus the round-3 pending classes (M8-18e), RoomPlan's 16 categories;
- the two field scans (study room, advisor room, M8-01b-field-results.md) and the labelled stores
  (counts only);
- the capture keys in `packages/scene-schema/src/taxonomy/registry.ts`.

Acceptance: every capture key and every detector class that maps to a product category has ≥1 seed
category, and every P0/P1 variant below has ≥2 products that pass the gate.

## 3. Categories and variants

Priority: **P0** almost every home, **P1** most homes or every office, **P2** specific spaces.
"Products" is the target count per variant (different styles/colours/sizes). Slugs reuse the M8
category tree where it exists; new slugs are marked *new*.

| Root | Category (slug) | Variants | Pri | Products per variant |
| --- | --- | --- | --- | --- |
| Oturma | kanepe | 2-seat, 3-seat, corner/L, sofa bed (çekyat) | P0 | 3 |
| Oturma | koltuk (berjer) | lounge armchair, wing/bergère, recliner | P0 | 2 |
| Oturma | puf / bench *new* | pouf, ottoman, upholstered bench | P1 | 2 |
| Masa | orta-sehpa | rectangular, round, nesting set | P0 | 2 |
| Masa | yan-sehpa | round, C-shaped, bedside-style | P0 | 2 |
| Masa | yemek-masasi | 4-seat rectangular, 6-seat, round, extendable | P0 | 2 |
| Masa | konsol-dresuar | narrow console, hallway dresser | P1 | 2 |
| Masa | calisma-masasi | straight desk, L-desk, height-adjustable | P0 | 2 |
| Masa | toplanti-masasi *new* | rectangular, round | P2 (office) | 2 |
| Sandalye | yemek-sandalyesi | wooden, upholstered, plastic/monobloc | P0 | 2 |
| Sandalye | bar-taburesi | fixed, swivel/adjustable | P1 | 2 |
| Sandalye | calisma-koltugu | task chair, executive chair | P0 | 2 |
| Sandalye | misafir-sandalyesi *new* | stacking, cantilever | P1 (office) | 2 |
| Sandalye | tabure | wooden stool, step stool | P1 | 2 |
| Yatak odası | yatak | single, double, queen/king, bed with headboard, bunk, crib | P0 | 2 |
| Yatak odası | komodin | 1-drawer, 2-drawer, open | P0 | 2 |
| Yatak odası | sifonyer *new* | 3–6 drawer chest | P1 | 2 |
| Yatak odası | gardirop | 2-door, 3/4-door, sliding | P0 | 2 |
| Yatak odası | makyaj-masasi *new* | with mirror, without | P2 | 2 |
| Depolama | kitaplik | open bookcase, modular/cube, ladder shelf | P0 | 2 |
| Depolama | duvar-rafi | floating shelf, bracket shelf | P0 | 2 |
| Depolama | tv-unitesi | low unit, wall unit | P0 | 2 |
| Depolama | vitrin | glass-door cabinet | P1 | 2 |
| Depolama | ayakkabilik-portmanto | shoe cabinet, coat stand, wall coat rack | P0 | 2 |
| Depolama | dolap (çok amaçlı) | low cabinet/sideboard, tall cabinet, office storage | P1 | 2 |
| Aydınlatma | avize-sarkit | chandelier, single pendant, multi pendant | P0 | 2 |
| Aydınlatma | plafonyer | round flush, square flush | P0 | 2 |
| Aydınlatma | spot / ray-spot | recessed, surface, track | P0 | 2 |
| Aydınlatma | panel-armatur *new* | 60×60 troffer, linear | P1 (office) | 2 |
| Aydınlatma | lambader | arc, tripod, column | P0 | 2 |
| Aydınlatma | masa-lambasi | bedside, desk/task arm | P0 | 2 |
| Aydınlatma | duvar-aplik | up/down, swing arm | P1 | 2 |
| Aydınlatma | led-serit | ceiling cove, behind TV | P1 | 1 |
| Tekstil/dekor | hali | rectangular, round, runner | P0 | 3 |
| Tekstil/dekor | perde | curtain (fon), sheer (tül), blackout | P0 | 2 |
| Tekstil/dekor | stor | roller, zebra, venetian (jaluzi) | P0 | 2 |
| Tekstil/dekor | ayna | wall mirror, full-length, round | P0 | 2 |
| Tekstil/dekor | tablo | framed print, canvas | P0 | 3 |
| Tekstil/dekor | bitki | floor plant, table plant, planter | P0 | 2 |
| Tekstil/dekor | vazo / obje *new* | vase, decorative object | P1 | 2 |
| Tekstil/dekor | duvar-saati *new* | round wall clock | P1 | 2 |
| Beyaz eşya | buzdolabi | single-door, combi, side-by-side | P0 | 2 |
| Beyaz eşya | firin / ocak | built-in oven, hob, freestanding cooker | P0 | 2 |
| Beyaz eşya | davlumbaz | wall hood, island hood | P0 | 1 |
| Beyaz eşya | bulasik-makinesi | freestanding, built-in | P0 | 1 |
| Beyaz eşya | camasir / kurutma | front-load washer, dryer | P0 | 1 |
| Beyaz eşya | mikrodalga | countertop, built-in | P0 | 1 |
| Beyaz eşya | su-sebili | floor dispenser | P2 | 1 |
| Elektronik | televizyon | 43", 55", 65" (+ wall-mount) | P0 | 1 |
| Elektronik | monitor *new* | 24", 27" | P1 | 1 |
| Elektronik | bilgisayar / yazici *new* | desktop case, printer | P1 (office) | 1 |
| Elektronik | ses-sistemi *new* | soundbar, speaker | P2 | 1 |
| İklimlendirme | klima | wall split indoor unit | P0 (TR) | 2 |
| İklimlendirme | petek | panel radiator (various widths), column radiator | P0 (TR) | 2 |
| İklimlendirme | havlupan | towel radiator | P0 | 1 |
| İklimlendirme | kombi / termosifon | combi boiler, water heater | P1 | 1 |
| İklimlendirme | vantilator | ceiling fan, standing fan | P2 | 1 |
| Banyo | lavabo-dolabi | vanity with basin, wall basin | P0 | 2 |
| Banyo | klozet | wall-hung, floor-standing | P0 | 1 |
| Banyo | dusakabin / kuvet | shower enclosure, bathtub | P0 | 1 |
| Banyo | aynali-dolap | mirror cabinet | P1 | 1 |
| Mutfak | mutfak-dolabi *new* | base, wall, tall unit (+ worktop, sink) | P0 | 2 |
| Ofis | yazi-tahtasi *new* | whiteboard, pinboard | P1 (office) | 1 |
| Ofis | bolme-paneli *new* | desk screen, partition | P2 (office) | 1 |
| Oturma | moduler-kanepe *new* | left/right end, armless module, corner, chaise, console/table insert | P1 | 2 |
| Oturma | armut-koltuk *new* | bean bag | P2 | 1 |
| Yatak odası | yatak-basligi *new* | upholstered, wooden | P1 | 2 |
| Masa | bar-arabasi *new* | bar cart, wine rack | P2 | 1 |
| Bahçe/balkon *new* | bahce-mobilyasi | lounge set, dining set, chair, parasol/canopy | P1 | 2 |
| Çocuk/oyun *new* | cocuk-mobilyasi | kids bed, toy storage, kids table/chair, play mat | P1 | 2 |
| Banyo | lavabo / batarya | basin, tap | P0 | 1 |
| Elektronik | guvenlik / dedektor *new* | security camera, smoke detector | P2 | 1 |
| Ev aletleri | supurge *new* | vacuum, robot vacuum | P2 | 1 |
| Ev aletleri | kucuk-ev-aleti | kettle, coffee machine, toaster | P1 | 1 |
| Dekor | cop-kutusu / kutu *new* | bin, storage box/basket | P2 | 1 |
| Yapı | kapi | flat, panelled, glazed, sliding/barn, entrance (steel) | P0 | 2 |
| Yapı | pencere | PVC single, double, balcony door, roof window | P0 | 2 |
| Yapı | kornis / perde rayı | rod, track | P1 | 1 |
| Yapı | supurgelik | editor property, not a product (§5b-4) | — | — |

Totals at these targets (excluding "Yapı"): **64 categories, 153 variants**; products: **P0 209,
P1 57, P2 15 → 281** (266 for P0+P1). Filing cabinet is out (owner, 2026-10-22).

## 4. The gate (enforced by the seed loader, not by convention)

A catalogue entry is accepted only if all hold; otherwise the seed fails with the entry's slug:
1. `images.length >= 2`, each ≥800 px on the short side, product on a clean background or in a room.
2. `asset.file` exists, is GLB, real-world scale in metres (bounding box within 5 % of
   `width/depth/height`), PBR materials, ≤50 000 triangles and ≤5 MB after optimisation
   (`ASSET_MAX_*` in `.env.production.example`), bottom-centre origin, +Z front.
3. A licence record in `seed/assets/LICENSES.md` for the model **and** each photo: source URL,
   author, licence, changes made. Allowed: CC0, CC BY 4.0 (attribution shown in the app), our own
   photos/captures, vendor material with written permission. Not allowed: NC/ND licences, scraped
   shop photos, manufacturer CAD downloads without permission, AI-generated photos of real brands.
4. No real brand or product name in Renoda-visible text (CC BY forbids implying endorsement); demo
   vendors keep fictional names.

## 5. Sources (checked 2026-10-22)

| Source | What | Licence | Fit |
| --- | --- | --- | --- |
| **Amazon Berkeley Objects (ABO)** | 7,953 artist-made glTF models of real Amazon products (PBR) with catalogue photos and 360° spins; 147,702 listings | **CC BY 4.0** (bucket `LICENSE-CC-BY-4.0.txt` and README dated 2023-06/07; the AWS registry page still says the old CC BY-NC) | Primary source: real products, ≥2 photos and a 3D model per listing. Strong for furniture, lighting, rugs, decor; weak for appliances, bathroom, HVAC. Credit: "Amazon.com". |
| **Poly Haven** | 521 photoscanned models (85 furniture, 29 lighting, 22 appliances, 31 electronics, 11 vases, 6 potted plants) | CC0 | Realistic but many vintage/worn pieces. Useful for plants, vases, frames, wall clock, ceiling fan, TV, some chairs/tables. Photos = renders. |
| **Own capture** (iPhone Object Capture, already in the app) | Real products we own or are allowed to scan | ours | Fills gaps (radiator, AC unit, combi boiler, bathroom fixtures) with our own photos. |
| **Sketchfab** CC0 / CC BY (per model) | Photogrammetry scans | per model | Case by case; record each licence; reject NC/ND. |
| Generated geometry (current scripts) | Doors, windows, curtains, skirting, LED strips, spots | CC0 (ours) | Allowed only for structure-like items without a retail look (§3 "Yapı"); still needs 2 rendered photos. |

Not used: 3D-FUTURE (research-only), Kenney for products (toy look), IKEA/manufacturer files.

## 5a. ABO coverage (measured 2026-10-22)

Owner decisions (2026-10-22): ABO is the primary source; 266 products (P0+P1); doors, windows and
curtains should be real products where one can be found; skirting may stay generated.

ABO listings/3D metadata were indexed (models joined to listings, deduplicated by `3dmodel_id`,
product names matched; `scratchpad` only, nothing committed). 7,953 models, **7,930 with ≥2 photos**.
Candidates per detector class (name match, ≥2 photos):

| Status | Detector classes (ABO candidates) |
| --- | --- |
| Covered (≥10) | sofa 859, rug 816, chair 766, painting_frame 602, table 582, decoration 609, armchair 430, bed 398, stool 340, cushion 275, table_lamp 209, potted_plant 183, cabinet 137, mirror 109, shelf 106, pendant_light 82, floor_lamp 82, chandelier 54, tv_unit 49, led_panel/flush ceiling 34, tv_upper_module 33, wardrobe 29, fan 29, box 28, ceiling_fan 20, curtain 17, heater 12 (portable) |
| Weak (1–9) | coat_rack 3, surface_spotlight/spotlight/track_light 1, kitchen_units 2, trash_can 1 |
| None | refrigerator, freezer, hob, oven, range_hood, microwave, dishwasher, washing_machine, dryer, small_appliance, water_dispenser, air_conditioner (only 13 portable units, no wall split), radiator, combi_boiler, water_heater, air_cooler, toilet, bathtub, shower, sink, television, glass_door, room_divider, security_camera, smoke_detector, vacuum_cleaner, robot_vacuum, skirting_board |

Beyond the 61 classes ABO also has: modular/sectional pieces 195 (left/right-facing, armless,
corner, chaise: enough for modular sets), sofa beds 64, nesting tables 17, consoles 52, desks 140,
office chairs 96, dining chairs 262, benches 39, ottomans/poufs 288, bean bags 14, dressers 62,
nightstands 82, bookcases 48, shoe cabinets 21, headboards 206, mattresses 17, bar carts/wine racks
22, outdoor/patio 183, canopies 18, kids 24, home gym 36, vases 50, wall clocks 8. Console/table
insert modules for modular sofas: only 2.

Real brands appear in ABO names (Rivet, Stone & Beam, Ravenna Home, Movian, AmazonBasics…): §4.4
applies, products get our own names and the credit line.

## 5b. Gap sources (the "None" row: appliances, bathroom, heating, structure)

ABO is furniture and decor; these need other real-product sources, in this order:
1. **Manufacturer permission.** Turkish manufacturers publish BIM/3D objects and product photos
   (appliances, sanitaryware, radiators/boilers, doors, PVC windows), but library licences forbid
   redistribution (e.g. Saint-Gobain: personal, non-transferable; Wavin: no distribution to third
   parties). Usable only with written permission; this matches Renoda's vendor model.
2. **Own capture** (Object Capture in the app) of real items at home/office and, with permission, in
   shops: radiator, combi boiler, split AC, toilet, basin, kitchen units, doors. Photos are ours.
3. **Sketchfab CC0/CC BY** per model (photogrammetry scans). "Photos" would be renders; needs
   owner approval per category (§7 Q4).
4. Generated geometry only for skirting (owner) and as a last resort.

### 5b-2. Decision (owner, 2026-10-22): generate the gaps with image-to-3D on fal.ai

Manufacturer permission is not possible now and Object Capture is out. Gaps are generated:

- **Endpoint:** `fal-ai/sam-3/3d-objects` ($0.02 per generation, "commercial use permitted" on
  fal.ai; weights under Meta's SAM License). Input `image_url` + `prompt` (object label, e.g.
  "refrigerator"); output `individual_glbs[]` (per-object GLB) plus Gaussian splats. Budget $10 ≈ 500
  generations.
- **Pilot first ($≈1):** 3 hard items (refrigerator, toilet, panel radiator) × SAM 3D and, for
  comparison, one alternative image-to-3D endpoint on fal suited to clean product shots (TRELLIS,
  MIT weights). Pick per category on rendered results, then batch.
- **Pilot result (2026-10-22): SAM 3D wins, TRELLIS dropped.** Same photo, same Blender studio
  render:
  | Item (photo source) | TRELLIS | SAM 3D |
  | --- | --- | --- |
  | Top-load washer (ABO catalogue, white background) | squashed proportions | correct shape, 12.5k tris, 1.1 MB |
  | Toilet (Open Images, in a bathroom) | cistern and lid lost | complete with cistern, 28k tris, 1.6 MB |
  | Panel radiator (Wikimedia, oblique room view) | failed (flat plane) | correct long panel, 5.7k tris, 1.1 MB |
  SAM 3D textures are slightly soft; all three are under the triangle and size limits before
  cleanup. Spend: $0.189 (9 image-to-3D calls + 3 discarded generated photos). Lessons: Wikimedia
  blocks fal's downloader (send a data URI); record `request_id` before polling.
- **Photo sources that work without paid APIs:** ABO listings without 3D models (real catalogue
  photos, CC BY 4.0: fridge, washer, dishwasher, microwave, split AC, TV, fans, water heater, small
  appliances, blinds, taps) and Open Images validation/test (CC BY 2.0, filtered: not truncated,
  not occluded, not a depiction, box ≥35 % of the frame: toilet 24, sink 24, bathtub 25, oven 28,
  hob 19, washer 39, fridge 38, TV 74, door 74, window 188). Pexels/Unsplash keys unavailable.
- **Input photos must be licence-clean:** Openverse/Wikimedia Commons CC0, CC BY or public domain
  (no SA/NC/ND), or Pexels/Unsplash (free commercial use with modification). No shop or manufacturer
  photos, no visible brand logos. Each photo's URL, author and licence go to the register.
- **Two photos per product:** the licensed source photo and a Blender studio render of our final
  GLB (white background, 3/4 view), or two licensed photos of the same item.
- **Cleanup (Blender headless, `/Applications/Blender.app`, script in the repo):** import GLB →
  orient (+Z front, Y up in glTF), bottom-centre origin, scale to the variant's real dimensions,
  remove floaters, decimate to ≤50 000 triangles, textures ≤2048 px, export GLB ≤5 MB → render the
  QA/product image. Rejects are regenerated (max 2 attempts) or fall back to Sketchfab CC0/CC BY
  (glass/thin items: shower enclosure, glass door, windows).
- **Dimensions:** a photo carries no scale, so every generated product gets target dimensions from
  its variant (standard/catalogue ranges, e.g. freestanding fridge 0.60 × 0.65 × 1.85 m, panel
  radiator 1.00 × 0.10 × 0.60 m) before generation; the model is scaled to them and rejected if its
  aspect ratio deviates >10 %. Photos are chosen so the whole object is visible from a 3/4 view.
- **Cost discipline:** every fal call is logged (endpoint, input, cost, result) in a local ledger;
  inputs are checked (licence, whole object visible, size known) before a call; at most 2 attempts
  per product; pilot ≤ $1 before any batch; budget $10.
- **Where Blender runs:** the tech stack puts Blender in the worker on the ai-server; seed cleanup
  runs there with the same image (ClickUp z8tj1hpghq). The Mac is only for script development.
- **Key handling:** `FAL_KEY` lives outside the repo (`~/.config/renoda/fal.env`, 0600); never in
  chat, logs or commits.

### 5b-3. Vendors

- ABO products go to one demo vendor that does **not** carry Amazon's name or logo (CC BY forbids
  implying endorsement; trademark). Working name "Renoda Açık Katalog"; its profile and every
  product carry "Model ve fotoğraflar: Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi".
- Generated products go to a second vendor, working name "Renoda Stüdyo", marked as generated 3D.
- ABO has no prices: prices are indicative (`temsili`) per category range.

### 5b-4. Skirting

Not a seed product. The editor already draws a skirting as a scene property
(`BaseboardSchema`: paint `key`, height 4–20 cm, thickness 0.8–3 cm, flat profile, whole room).
Market variants: material (MDF lacquered/painted, PVC/polymer, solid wood, laminate matching the
parquet, aluminium with LED channel, ceramic/granite/marble), profile (flat, chamfered, rounded,
classic moulded), height 6–15 cm, surface or flush/shadow-gap. Follow-up (editor, separate task):
material presets (wood/stone textures), 2–3 profiles, per-wall on/off; M8-09 sets it from the scan.

### 5b-5. Seed vs. catalogue import (owner, 2026-10-22)

- **Seed** (`seed/catalog.json`, runs in every environment, dev/e2e/CI): the curated ~266 products of
  §3 — ~200 picked from ABO (variants grouped, best per variant), the generated fixtures (radiators,
  boiler, water heaters, doors, windows, showers, hoods, oven, hobs, kitchen units, towel radiators)
  and the SAM 3D items (toilets, basins, front-load washer with the logo removed). Assets stay small
  enough for the repo.
- **Catalogue import** (live DB on the ai-server only, never part of `pnpm seed`): all ABO models
  mapped to our categories (7,515 on 2026-10-22; colour/size duplicates grouped as variants of one
  product), under the vendor "Renoda Açık Katalog". A repo script + manifest (ABO id, category,
  licence, Turkish name/description template) drives it; assets are prepared on the ai-server with
  the worker's own gltf-transform code (`apps/worker/src/glb.ts`: models within budget untouched,
  others reduced) and uploaded to R2. Idempotent upsert by source id; never overwrites admin/vendor
  edits; manual backup before the first run. Dev machines may import a small subset on request.
- Mapping script result: 7,515 mapped, 272 excluded on purpose (cables, car accessories, pans,
  dumbbells, covers, mattresses…), 166 unmatched misc items left out.

## 5c. Materials (not objects)

Parquet, tiles, wall finishes and worktops are materials (textures), not products. Poly Haven and
ambientCG provide CC0 photoscanned PBR textures (wood floors, tiles, stone, plaster). Separate track:
editor floor/wall materials, not seed products.

## 5d. Room types the catalogue must serve

Living room, dining room, kitchen, bedroom, kids' room/playroom, bathroom, WC, hallway/entrance,
home office/study, laundry, balcony/terrace/garden, office (open plan, private office, meeting
room, reception), retail/showroom. Each P0/P1 category is tagged with the room types it serves so
the coverage check can be repeated per room type when new scans bring new objects.

## 6. Plan

1. **Coverage scan (needs a download):** ABO listings metadata (16 × ~5.4 MB) and 3D model metadata
   (0.3 MB). Count, per variant above, listings that have a 3D model and ≥2 images. Output a table:
   variant → candidates → gap.
2. Owner reviews the gap table; gaps go to Poly Haven, own capture or Sketchfab.
3. Pick products; download only the chosen models and photos (ABO models are fetched one by one,
   not the 165 GB archive); optimise GLBs (gltf-transform: scale, origin, decimate, texture 2048);
   write the licence register.
4. Seed loader: add the gate (§4) and an attribution field per product; extend categories.
5. Review (architect for the schema/loader change, code reviewer, licence check), local test on the
   dev DB, then live: seed on renoda.app after a manual backup.

## 7. Open questions for the owner

- Q1: ABO as the primary source (CC BY, credit "Amazon.com" in the app's licence page and product
  detail)? 
- Q2: Product count: 266 (P0+P1) or a smaller first batch (P0 only, 209)?
- Q3: Structure items (doors, windows, skirting, curtains) may keep generated geometry?
  → Answered: real products where possible; skirting may stay generated.
- Q4: For gap categories without real photos, are renders of a CC0/CC BY scan acceptable as the two
  "photos", or must they wait for manufacturer material / own capture?
- Q5: Which manufacturers/shops to ask for permission (appliances, sanitaryware, heating, doors,
  windows, modular sofa modules)?

> **Update 2026-10-28 (CV2-03r):** surface and opening products live on main's `product_surface_specs` / `product_opening_specs` (PR #25); the catalogue branch adds only the integrity migration `20261027213000_surface_integrity_on_specs`. See [CV2-03r](CV2-03r-surface-rebase-on-main.md).
