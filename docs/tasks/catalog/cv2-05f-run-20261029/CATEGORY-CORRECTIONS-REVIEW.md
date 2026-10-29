# CV2-05f category and mount corrections: review table (preview, nothing re-run yet)

Date 2026-10-29. Source: owner review of the sample cards (Part A 160, Part B 83, Part C 30; decisions in `scratchpad/review-decisions*/`). Computed locally over the 7,299 bulk candidates (abo-mapped.json minus the 216 excluded ids) with the committed `category-rules.json`, `category-mount-widening.json` and the changed `bulk-mount-defaults.json`; the same code runs on the server (`recategorise`). The complete per-item list is `category-corrections-preview.json` (678 rows: id, ABO name, category and mount before/after, rule, shard).

## Counts

- **436 of 7,299 items change category** (6.0%); no family is split (every family keeps one category); the 267 seed records are not touched.
- **335 items change default mount** (kirlent default FLOOR to SURFACE for all 292 pillows, 74 of them newly moved from bahce-mobilyasi; plus 24 per-item mount rules and the category moves that carry another default).
- Re-run scope (analysis below): 460 items in 28 of 30 shards have a category or per-item mount that enters the S2 contract.

### Category before to after (all 7,299; only changed categories)

| category | before | after | change |
|---|---|---|---|
| avize-sarkit | 86 | 91 | +5 |
| bahce-mobilyasi | 183 | 78 | -105 |
| bitki | 157 | 187 | +30 |
| calisma-masasi | 162 | 159 | -3 |
| cocuk-mobilyasi | 8 | 17 | +9 |
| dolap | 77 | 74 | -3 |
| duvar-aplik | 46 | 53 | +7 |
| duvar-rafi | 77 | 80 | +3 |
| kanepe | 703 | 740 | +37 |
| kirlent | 218 | 292 | +74 |
| kitaplik | 85 | 81 | -4 |
| koltuk | 530 | 601 | +71 |
| konsol-dresuar | 98 | 96 | -2 |
| kutu-sepet | 40 | 32 | -8 |
| moduler-kanepe | 253 | 291 | +38 |
| plafonyer | 22 | 15 | -7 |
| puf | 460 | 380 | -80 |
| sandalye | 517 | 447 | -70 |
| sehpa | 393 | 387 | -6 |
| sifonyer | 58 | 72 | +14 |
| tv-unitesi | 26 | 31 | +5 |
| vazo-obje | 63 | 60 | -3 |
| vitrin | 5 | 0 | -5 |
| yatak | 180 | 185 | +5 |
| yatak-basligi | 224 | 228 | +4 |
| yemek-masasi | 65 | 59 | -6 |

### Moves (from to)

| move | items |
|---|---|
| bahce-mobilyasi -> kirlent | 74 |
| sandalye -> koltuk | 64 |
| koltuk -> sandalye | 51 |
| puf -> koltuk | 50 |
| sandalye -> moduler-kanepe | 37 |
| bahce-mobilyasi -> bitki | 27 |
| sandalye -> kanepe | 24 |
| puf -> cocuk-mobilyasi | 15 |
| puf -> kanepe | 14 |
| plafonyer -> duvar-aplik | 7 |
| koltuk -> kanepe | 6 |
| kanepe -> koltuk | 6 |
| yatak -> sifonyer | 6 |
| cocuk-mobilyasi -> koltuk | 6 |
| vitrin -> yatak-basligi | 5 |
| bahce-mobilyasi -> avize-sarkit | 4 |
| kutu-sepet -> sifonyer | 4 |
| yemek-masasi -> sandalye | 4 |
| kitaplik -> duvar-rafi | 4 |
| kutu-sepet -> yatak | 4 |
| sehpa -> sifonyer | 3 |
| dolap -> yatak | 3 |
| calisma-masasi -> yatak | 3 |
| sehpa -> tv-unitesi | 3 |
| vazo-obje -> bitki | 2 |
| yemek-masasi -> koltuk | 2 |
| konsol-dresuar -> tv-unitesi | 2 |
| yatak-basligi -> sifonyer | 1 |
| kanepe -> sandalye | 1 |
| puf -> moduler-kanepe | 1 |
| duvar-rafi -> bitki | 1 |
| vazo-obje -> avize-sarkit | 1 |
| sandalye -> yatak | 1 |

### Moves by rule

| rule | items |
|---|---|
| pillow | 74 |
| armchair-in-sandalye | 64 |
| armchair-in-puf-or-sofa | 52 |
| side-chair | 51 |
| sofa-in-puf | 44 |
| sectional | 37 |
| planter | 25 |
| kids-chair | 15 |
| dresser | 14 |
| bed | 11 |
| vanity-light | 7 |
| kids-recliner | 6 |
| planter-pot | 5 |
| pendant-light | 5 |
| headboard | 5 |
| tv-stand | 5 |
| one-seater-sofa | 4 |
| dining-chair-in-table | 4 |
| wall-or-corner-shelves | 4 |
| slipcover-armchair | 2 |
| chaise-sofa | 1 |
| override | 1 |

### Default mount before to after

| mount | items |
|---|---|
| floor -> surface | 296 |
| floor -> wall | 10 |
| wall -> floor | 9 |
| ceiling -> wall | 7 |
| surface -> wall | 5 |
| floor -> ceiling | 4 |
| surface -> floor | 3 |
| surface -> ceiling | 1 |

Mount totals over the 7,299: before floor 5,977 / wall 875 / ceiling 129 / surface 318; after floor 5,679 / wall 888 / ceiling 127 / surface 605.

### Per-item mount rules that fired (name picks the mount inside the widened allowed set)

| rule | items |
|---|---|
| portable-air-conditioner | 8 |
| wall-mounted-storage | 6 |
| sign-or-wall-art-in-vazo | 5 |
| table-and-industrial-fan | 4 |
| ladder-stands-on-the-floor | 1 |

The three generic rules (`name-says-floor-standing`, `name-says-tabletop`, `name-says-wall-hung`) fire for 0 items today: every name they match already has that mount as the category default (they are guards for the owner's name rule, tested).

## Rules and their source cards

| rule | to | from | source |
|---|---|---|---|
| pendant-light | avize-sarkit | bahce-mobilyasi, vazo-obje, plafonyer, duvar-aplik, masa-lambasi, lambader | Part A card B082JHXMHL |
| pillow | kirlent | bahce-mobilyasi | Part A cards B07JL5PLPK (outdoor pillow), B074VLRN76, B07BMQ657W, B07BMTXJ6B, B07JKJSM2S (mount) |
| planter | bitki | bahce-mobilyasi | Part A card B07QB8L1TK (planters stay in bitki); Part C card B078JLC1L8 (planter pot); the outdoor planters follow |
| planter-pot | bitki | bahce-mobilyasi, vazo-obje, duvar-rafi | Part C card B078JLC1L8 (Planter Pot goes to bitki, indoor/outdoor) |
| tv-stand | tv-unitesi | sehpa, konsol-dresuar, dolap, ayakkabilik-portmanto, kitaplik, gardirop, calisma-masasi | Part A card B07DYV7WNN |
| dresser | sifonyer | yatak, kutu-sepet, yatak-basligi, dolap, komodin, sehpa, konsol-dresuar | Part A card B075Z93N8N; Part C card B07B4Z2WDQ (dresser in kutu-sepet); chests of drawers follow |
| bed | yatak | kutu-sepet, dolap, calisma-masasi, sandalye, komodin, puf, konsol-dresuar | Part A card B07GFRWJS7 |
| wall-or-corner-shelves | duvar-rafi | kitaplik, tv-unitesi, sehpa, konsol-dresuar, dolap, gardirop, ayakkabilik-portmanto, calisma-masasi | Part C card B088HBRF7Y (rounded corner shelves, 31x31x5 cm, hang on the wall) |
| headboard | yatak-basligi | vitrin, dolap, sehpa, kitaplik, konsol-dresuar, kutu-sepet, puf, komodin, gardirop | Part B cards B07B4SCB53, B07B4YC7MT (Katama slipcover headboards in vitrin) |
| kids-recliner | koltuk | cocuk-mobilyasi | Part B card B07DYV7WN2 (kids recliner is a single armchair) |
| vanity-light | duvar-aplik | plafonyer | Part B cards B07B4W24JT, B07B4YVX5Q (vanity fixtures are wall lights) |
| kids-chair | cocuk-mobilyasi | puf, sandalye, koltuk | Part A principle: puf only for real ottomans and poufs |
| wingback | berjer | puf, sandalye, kanepe | Part A card B082VLJR5V, Part B cards B0746H7RL8, B075X467QG (berjer stays) |
| sectional | moduler-kanepe | sandalye, koltuk, puf | generalisation of the Part A chair findings (sectional pieces filed as chairs) |
| chaise-sofa | moduler-kanepe | sandalye, koltuk, puf | Part C card B07BWMSLWY (Andover sofa-chaise sectional filed as sandalye); chaise sofas follow (the Rockwood chaise sibling is moduler-kanepe) |
| sofa-in-puf | kanepe | puf, sandalye, koltuk | Part A principle: puf only for real ottomans and poufs |
| one-seater-sofa | koltuk | kanepe | Part A card B07RG6ZCZ5 |
| slipcover-armchair | koltuk | yemek-masasi, sandalye | Part B card B07HSKB7M9 (Candice slipcover chair, owner: berjer or armchair) |
| dining-chair-in-table | sandalye | yemek-masasi | Part B pattern: chairs filed under the dining table category |
| side-chair | sandalye | puf, koltuk, berjer, kanepe | Part A cards B072FVHSZQ, B075YMY27C, B08568W12Z |
| armchair-in-puf-or-sofa | koltuk | puf, kanepe | Part A cards B071ZLXZQ7, B07P5LM3KH, B07QJX1JYR |
| armchair-in-sandalye | koltuk | sandalye | Part A cards B07HZ72LZ9, B082QD9P8H |

| mount rule | mount | categories | source |
|---|---|---|---|
| portable-air-conditioner | floor | klima | Part B cards B07N6RT9SM, B07YPV3KTC, B07YPXCY4Q; confirmed by Part C cards B07N6PKKWJ, B07N6Q9JB1, B07N6RTLP7, B07YPV3KSY, B07YPV7SN6 (portable air conditioners stand on the floor) |
| wall-mounted-storage | wall | dolap, lavabo-dolabi, kitaplik, gardirop, komodin, tv-unitesi, ayakkabilik-portmanto, yatak-basligi | Part B cards B07B8FHTJ4 (wall mounted cabinet, WALL allowed for dolap), B07RMJPJM6 (wall-mounted bathroom cabinet) |
| table-and-industrial-fan | surface | vantilator | Part B cards B07XGQ9QJF, B07XJB28C7, B07XMV34PX (surface, FLOOR also allowed) |
| sign-or-wall-art-in-vazo | wall | vazo-obje | Part B card B07HSK7RLZ (decorative sign: WALL + SURFACE allowed) |
| ladder-stands-on-the-floor | floor | vazo-obje | generalisation of the owner's name rule (floor-standing) |
| name-says-floor-standing | floor | * | owner rule 2026-10-29: the name picks the default anchor inside an allowed set |
| name-says-tabletop | surface | * | owner rule 2026-10-29: the name picks the default anchor inside an allowed set |
| name-says-wall-hung | wall | * | owner rule 2026-10-29: the name picks the default anchor inside an allowed set |

Item override: B07DW16RH2 to sandalye (Part A, armless accent chair).

Kept as they are (owner decisions): wingback chairs stay berjer (Part A B082VLJR5V, Part B B0746H7RL8 and B075X467QG), planter B07QB8L1TK stays bitki, buffet B07B78G1BW stays konsol-dresuar, filing cabinet B07QFB1L2P stays dolap, wall hook B07B8NY189 stays ayakkabilik-portmanto, bean bag chairs stay puf, loveseat recliner sofa and chair-and-a-half sleeper sofa stay kanepe.

## Allowed-mount widening (data, not the repository role table)

| category | added mounts | source |
|---|---|---|
| klima | floor | Part B cards B07N6RT9SM, B07YPV3KTC, B07YPXCY4Q: portable air conditioners stand on the floor |
| dolap | wall | Part B card B07B8FHTJ4: wall-mounted storage cabinet with doors |
| vantilator | surface | Part B cards B07XGQ9QJF, B07XJB28C7, B07XMV34PX: table and desk fans |
| vazo-obje | floor, wall | Part B cards B075HWX46K, B07QC8CB15 (vases: surface + floor), B07HSK7RLZ (decorative signs and wall art: wall + surface) |

Defaults and every other role row stay as they are. The widened table is derived by `recategorise` into `control-v1/category-roles-widened.json` and becomes the `roles` input of the run (builder and dry-run); `packages/catalog-manifest/data/category-roles.json` (pinned by the seed import: `2eb2704c...`) is NOT edited. **Open before the import (05f3):** the live category placement rules need the matching widening migration (precedent CV2-05a7d-role-widening.md), otherwise the editor does not allow these mounts for the products.

## Which stages the change touches

| stage | affected | why |
|---|---|---|
| S0 select | yes (new `candidates-v2.jsonl`) | the corrected `slug`, `slugMapped`, `categoryRule`, `mountOverride`, `mountRule` per row; ids, hashes and shards unchanged (asserted) |
| S1, S1f | no | the primary and the photos do not depend on the category (hashes unchanged) |
| S2 contracts | the rationale text and the anchor of the contract row | 460 items (category changed or per-item mount); the A-04 anchor value changes for 36 of them (FLOOR to WALL 15, WALL to FLOOR 9, CEILING to WALL 7, FLOOR to CEILING 5) |
| S3 A-04 / S4 A-01 | **the output bytes do not change** (A-04 translates to the bottom-centre origin for every anchor and only validates the anchor value, `normalize-origin.mjs` lines 272-278), but the receipts embed the S2 contract, so they would name the old category | see the two options below |
| S5 builder / S6 gate | yes (category, mount, role, caps, scale pool, front consensus per category, mount defaults) | always rerun |
| inspection facts | only if S2-S4 are re-run (new receipt paths) | descriptors list files, not categories |

**Option A, correct provenance (recommended):** `recategorise` -> new control -> `rebind` -> `supersede --from-stage s2` for the 28 shards that contain affected items -> `drive` (S2-S4 for those shards, about 85 minutes, about 20 GB more disk with the old directories kept as `*-superseded-1`) -> build -> descriptors and a full re-inspection (about 90 minutes; the new paths need new facts) -> dry-run -> new Part A sample.
**Option B, S5-only:** the same `recategorise` + `rebind`, but no supersede: S3/S4 files stay byte-identical, only the evidence receipts of the 460 items keep the old category text in their A-04 contract; no re-inspection (facts reusable), dry-run in minutes; the bundle report lists the corrections so a reader sees the difference. Saves about 3 hours; costs a documented provenance inconsistency.
Both need the tool change below to be reviewed first.

## What changed in the tools (for the reviewer)

- new pinned files: `cv2-05f-category-rules.py` (pure engine), `category-rules.json`, `category-mount-widening.json`; the tools list is regenerated.
- `run-cv2-05f.py`: `compute_candidates`/`select` apply the rules at S0 (fresh runs get corrected candidates), new commands `recategorise` (candidates-v1 to candidates-v2 + widened roles; only the five correction fields may differ, no family may split, nothing may move into the opening category), `rebind` (verifies the chain under the OLD control with the OLD tools directory read-only, allows only the candidates, roles input, tools-list sha and worker identity to differ, then re-points STATE with one hash-chained observation), `supersede` (moves the S2.. outputs of the shards that contain given ids to `*-superseded-N`, never deletes); `Ctx` reads the candidates file name from the control; `make_control` can write `control-v2.json` for `candidates-v2.jsonl`.
- `cv2-05f-contracts.py`: `anchor_for`/`build_contract` take the per-item mount (SURFACE keeps the FLOOR anchor with the hint).
- `build-cv2-05f-manifest.py`: uses the per-item mount, pins the rules and widening files and the candidates file actually used, and the report gains `categoryCorrections` and `mountOverrides`.
- `bulk-mount-defaults.json`: kirlent mount `surface` (anchor FLOOR, hint kept).
- tests: `test_cv2_05f_categories.py` (73 review cases from the owner's cards, negative cases, widening, the whole recategorise/rebind/supersede/drive/build flow on the synthetic world), the mount-table tests updated for kirlent.

