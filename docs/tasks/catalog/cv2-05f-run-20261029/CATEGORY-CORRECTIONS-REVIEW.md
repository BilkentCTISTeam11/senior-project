# CV2-05f category and mount corrections: review table (preview, nothing re-run yet)

Date 2026-10-29, revision 3 (revision 2 applied the independent code review `CATEGORY-CORRECTIONS-CODE-REVIEW.md`; revision 3 adds the flag-sheet and sibling-smoke decisions, review-decisions-5). Source: owner review of the sample cards (Part A 160, Part B 83, Part C 30, flag sheet 34, sibling smoke 30 = 337 cards; decisions in `scratchpad/review-decisions*/`, copied into `tools/catalog-cv2/owner-review-cards.json` for the tests). Computed locally over the 7,299 bulk candidates (abo-mapped.json minus the 216 excluded ids) with the committed `category-rules.json`, `category-mount-widening.json` and `bulk-mount-defaults.json`, through the same `derive_rows` that `recategorise` and `rebind` run on the server. The per-item list is `category-corrections-preview.json` (675 rows: id, ABO name, category and mount before/after, rule, shard).

## Counts

- **434 of 7,299 items change category** (5.9%). The 267 seed records are untouched, and the **720 siblings of seeded anchors are frozen** (they keep the category of their seeded anchor, no rule fires; only the mount of the seeded kirlent siblings is pinned to the seeded anchor's FLOOR: 17 items). No family is split in any category or mount (asserted by `derive_rows`).
- **354 items change default mount** (kirlent FLOOR to SURFACE for the 270 non-seeded pillows, plus 25 per-item mount rules and the category moves that carry another default).
- Re-run scope: 476 items in 28 of 30 shards have a category or per-item mount that enters the S2 contract (see the stage analysis).

### Category before to after (all 7,299; only changed categories)

| category | before | after | change |
|---|---|---|---|
| avize-sarkit | 86 | 91 | +5 |
| ayakkabilik-portmanto | 32 | 34 | +2 |
| ayna | 119 | 118 | -1 |
| bahce-mobilyasi | 183 | 71 | -112 |
| bitki | 157 | 179 | +22 |
| calisma-masasi | 162 | 156 | -6 |
| cocuk-mobilyasi | 8 | 21 | +13 |
| dolap | 77 | 73 | -4 |
| duvar-aplik | 46 | 71 | +25 |
| duvar-rafi | 77 | 82 | +5 |
| gardirop | 22 | 29 | +7 |
| kanepe | 703 | 733 | +30 |
| kirlent | 218 | 287 | +69 |
| kitaplik | 85 | 77 | -8 |
| koltuk | 530 | 592 | +62 |
| konsol-dresuar | 98 | 96 | -2 |
| kutu-sepet | 40 | 32 | -8 |
| lambader | 78 | 95 | +17 |
| masa-lambasi | 255 | 238 | -17 |
| moduler-kanepe | 253 | 291 | +38 |
| plafonyer | 22 | 17 | -5 |
| puf | 460 | 387 | -73 |
| sandalye | 517 | 446 | -71 |
| sehpa | 393 | 385 | -8 |
| sifonyer | 58 | 72 | +14 |
| tablo | 599 | 600 | +1 |
| tv-unitesi | 26 | 31 | +5 |
| vazo-obje | 63 | 60 | -3 |
| vitrin | 5 | 0 | -5 |
| yatak | 180 | 185 | +5 |
| yatak-basligi | 224 | 228 | +4 |
| yemek-masasi | 65 | 64 | -1 |

### Moves (from to)

| move | items |
|---|---|
| bahce-mobilyasi -> kirlent | 69 |
| sandalye -> koltuk | 60 |
| koltuk -> sandalye | 41 |
| puf -> koltuk | 40 |
| sandalye -> moduler-kanepe | 37 |
| bahce-mobilyasi -> bitki | 19 |
| bahce-mobilyasi -> duvar-aplik | 19 |
| masa-lambasi -> lambader | 17 |
| sandalye -> kanepe | 17 |
| puf -> cocuk-mobilyasi | 15 |
| puf -> kanepe | 14 |
| koltuk -> kanepe | 6 |
| kanepe -> koltuk | 6 |
| yatak -> sifonyer | 6 |
| kitaplik -> duvar-rafi | 6 |
| plafonyer -> duvar-aplik | 6 |
| vitrin -> yatak-basligi | 5 |
| bahce-mobilyasi -> avize-sarkit | 4 |
| kutu-sepet -> sifonyer | 4 |
| kutu-sepet -> yatak | 4 |
| sehpa -> sifonyer | 3 |
| dolap -> yatak | 3 |
| calisma-masasi -> yatak | 3 |
| sehpa -> tv-unitesi | 3 |
| vazo-obje -> bitki | 2 |
| calisma-masasi -> gardirop | 2 |
| cocuk-mobilyasi -> koltuk | 2 |
| konsol-dresuar -> tv-unitesi | 2 |
| kitaplik -> gardirop | 2 |
| puf -> sandalye | 2 |
| dolap -> gardirop | 2 |
| yatak-basligi -> sifonyer | 1 |
| bahce-mobilyasi -> plafonyer | 1 |
| kanepe -> sandalye | 1 |
| puf -> moduler-kanepe | 1 |
| duvar-rafi -> bitki | 1 |
| sehpa -> ayakkabilik-portmanto | 1 |
| yemek-masasi -> koltuk | 1 |
| sehpa -> gardirop | 1 |
| vazo-obje -> avize-sarkit | 1 |
| puf -> tablo | 1 |
| sandalye -> yatak | 1 |
| calisma-masasi -> ayakkabilik-portmanto | 1 |
| ayna -> dolap | 1 |

### Moves by rule

| rule | items |
|---|---|
| pillow | 69 |
| armchair-in-sandalye | 60 |
| armchair-in-puf-or-sofa | 42 |
| sofa-in-puf | 37 |
| sectional | 37 |
| side-chair | 27 |
| outdoor-wall-light | 19 |
| planter | 17 |
| kids-chair | 15 |
| armless-accent-chair | 14 |
| floor-lamp-by-name | 14 |
| dresser | 14 |
| bed | 11 |
| vanity-light | 6 |
| planter-pot | 5 |
| pendant-light | 5 |
| headboard | 5 |
| tv-stand | 5 |
| one-seater-sofa | 4 |
| wall-or-corner-shelves | 4 |
| wardrobe | 4 |
| override | 4 |
| tall-lamp | 3 |
| armario-tall | 3 |
| wall-shelf-board | 2 |
| kids-recliner | 2 |
| shoe-cabinet | 2 |
| outdoor-ceiling-light | 1 |
| slipcover-armchair | 1 |
| chaise-sofa | 1 |
| storage-cabinet-in-ayna | 1 |

### Default mount before to after

| mount | items |
|---|---|
| floor -> surface | 274 |
| floor -> wall | 34 |
| surface -> floor | 20 |
| wall -> floor | 10 |
| ceiling -> wall | 6 |
| floor -> ceiling | 5 |
| surface -> wall | 4 |
| surface -> ceiling | 1 |

Mount totals over the 7,299: before floor 5,977 / wall 875 / ceiling 129 / surface 318; after floor 5,694 / wall 909 / ceiling 129 / surface 567.

### Per-item mount rules that fired

| rule | items |
|---|---|
| seeded-family-follows-anchor | 17 |
| portable-air-conditioner | 8 |
| wall-mounted-storage | 6 |
| sign-or-wall-art-in-vazo | 4 |
| table-and-industrial-fan | 4 |
| argenton-bathroom-column | 2 |
| ladder-stands-on-the-floor | 1 |

The three generic name rules (`name-says-floor-standing`, `name-says-tabletop`, `name-says-wall-hung`) fire for 0 items today (every name they match already has that mount as default): guards, tested.

## R4: the seeded (live) families, a later "live seed correction" for the owner

A family must never split between the live seed and the bulk run, so the siblings of a seeded anchor are not recategorised in this run. The same rules WOULD move these seeded items (the seed data is NOT changed here; deciding and applying it is a separate, owner-approved live correction with its own plan):

| seeded id | name | category now | rule would say | sibling candidates kept frozen | mount now to would be |
|---|---|---|---|---|---|
| B07TMH6289 | AmazonBasics LeatherSoft Kids/Youth Recliner with Armrest Storage, 5+  | cocuk-mobilyasi | koltuk (kids-recliner) | 3 | floor to floor |
| B07B4SC2KW | Amazon Brand – Stone & Beam Vintage Bathroom Vanity Fixture With 4 Lig | plafonyer | duvar-aplik (vanity-light) | 1 | ceiling to wall |
| B07B4MHTP5 | Amazon Brand – Stone & Beam Brandeberry Farmhouse Charles of London Lo | sandalye | kanepe (sofa-in-puf) | 7 | floor to floor |
| B07QHJPJFX | Amazon Brand – Rivet Rustic Stoneware Crosshatch Indoor Outdoor Flower | bahce-mobilyasi | bitki (planter) | 3 | floor to floor |
| B07RR3RFHT | Marchio Amazon - Movian Argenton - Colonna da bagno, 30 x 27 x 140 cm, | lavabo-dolabi | (unchanged) | 0 | floor to wall |
| B07JKJSTL4 | Amazon Brand – Rivet Modern Geometric Throw Pillow - 18 x 18 Inch, Blu | kirlent | (unchanged) | 3 | floor to surface |
| B07B4YXNRL | Amazon Brand – Stone & Beam Katama Slipcover Queen Headboard, 66"W, Cu | vitrin | yatak-basligi (headboard) | 0 | floor to floor |
| B07DBGJ4KD | Amazon Brand – Ravenna Home Darian Oversized Pillow Sofa, 92"W, Charco | kirlent | (unchanged) | 6 | floor to surface |
| B07JM6H88P | Amazon Brand – Rivet Westline Modern Indoor Outdoor Hand-Painted Stone | bahce-mobilyasi | bitki (planter) | 5 | floor to floor |
| B074VLQDJX | Amazon Brand – Stone & Beam French Laundry Stripe Decorative Throw Pil | kirlent | (unchanged) | 4 | floor to surface |
| B075X5TN2K | Amazon Brand – Stone & Beam Marin Studded Chair, 33"W, Tan | puf | koltuk (armchair-in-puf-or-sofa) | 7 | floor to floor |
| B075YMQC72 | Amazon Brand – Stone & Beam Decorative Cork Bulletin Board with Rustic | vazo-obje | (unchanged) | 1 | surface to wall |
| B07THSQFHW | AmazonBasics Kids/Youth Gaming Recliner with Headrest and Back Pillow, | cocuk-mobilyasi | koltuk (kids-recliner) | 1 | floor to floor |
| B07JY3BQH7 | Amazon Basics Tufted Outdoor Square Seat Patio Cushion - Pack of 2, Bl | bahce-mobilyasi | kirlent (pillow) | 5 | floor to surface |
| B074VKVP98 | Amazon Brand – Rivet Mudcloth-Inspired Decorative Throw Pillow, 12" x  | kirlent | (unchanged) | 4 | floor to surface |
| B07HSK7YD9 | Amazon Brand – Stone & Beam Candice Slipcover Dining Room Kitchen Chai | yemek-masasi | koltuk (slipcover-armchair) | 1 | floor to floor |
| B07HYYJKMC | Amazon Brand – Stone & Beam Clayton Reclining Contemporary Fabric Livi | sandalye | koltuk (armchair-in-sandalye) | 4 | floor to floor |
| B07B8PXMQT | Rivet Modern Metal Shelf, 36"W, Black | kitaplik | duvar-rafi (wall-shelf-board) | 2 | floor to wall |
| B084T7BP46 | Amazon Brand - Movian Arendsee, Set of 2 Dining chairs, 55 x 48.5 x 85 | yemek-masasi | sandalye (dining-chair-in-table) | 4 | floor to floor |

(The seeded KIRLENT anchors are live with default FLOOR; the owner decision "kirlent default SURFACE" therefore also belongs in that live correction.)

## R5: owner decisions recorded

- **Wingback chairs stay berjer.** The owner decided this explicitly after the cards ("berjer kategorisinde kalsin", 2026-10-29); it overrides his earlier card notes on B082VLJR5V ("koltuk, berjer degil"), B0746H7RL8 and B075X467QG.
- **B07QJX1JYR** (and B07QFP4ZSV, the other colour of the same chair) follow the owner's note and become **sandalye** (item overrides, like B07DW16RH2).
- **B073P5Y9LN** ("Chairs in Gold Wood Frame") is framed wall art: item override to tablo (WALL); the chair rule also never matches the words frame, print or wall art.
- **Accepted cards that a rule moves on purpose** (listed so the owner can object): B07HZ7HP3W (Clayton reclining living-room chair, accepted as sandalye, rule: koltuk), B07TJWWPJS (kids gaming recliner, accepted as cocuk-mobilyasi, rule: koltuk), B07JPGPBL2 (patio lounger cushion, accepted in bahce-mobilyasi, rule: kirlent, kept as decided). The two 32"W St. Cloud armless chairs, which the owner accepted as koltuk, do NOT move (armless chairs of 29"W and wider stay).
- The cards test now derives its expectations from the 337 decision files (`owner-review-cards.json`): an accepted card must not change category or mount unless listed above, every category or mount problem must move, and the explicit targets of the notes and the later decisions are asserted with their source.

## Rules and their source cards

| rule | to | from | source |
|---|---|---|---|
| pendant-light | avize-sarkit | bahce-mobilyasi, vazo-obje, plafonyer, duvar-aplik, masa-lambasi, lambader | Part A card B082JHXMHL |
| hanging-light | avize-sarkit | bahce-mobilyasi | owner reasoning on B082JHXMHL (nereye asabilir bunu): lights that hang belong to avize-sarkit, indoor or outdoor |
| outdoor-ceiling-light | plafonyer | bahce-mobilyasi | review finding R-yellow: B082JHGQYP (outdoor flush-mount ceiling light) is a plafonyer |
| outdoor-wall-light | duvar-aplik | bahce-mobilyasi | review finding: outdoor wall sconces and security lights (12 + 7 items) hang on the wall, as the owner decided for vanity fixtures |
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
| armless-accent-chair | sandalye | puf, koltuk, berjer, kanepe | Part A card B072FVHSZQ (21.6"W armless accent chair: sandalye); the owner accepted the 32"W St. Cloud armless chairs (cards B075X463FR, B075X4YDCS) as koltuk, so armless chairs of 29"W and wider stay |
| armchair-in-puf-or-sofa | koltuk | puf, kanepe | Part A cards B071ZLXZQ7, B07P5LM3KH, B07QJX1JYR |
| armchair-in-sandalye | koltuk | sandalye | Part A cards B07HZ72LZ9, B082QD9P8H |
| floor-lamp-by-name | lambader | masa-lambasi | Flag-sheet cards B073P2MNHW (Arc lámpara), B075X2XZDD, B07B4Z9PL9 (Lámpara de pie), B07K54LSM8 (Lámpara de pie): owner 'zemine konur'; Spanish, Italian, French and German floor-lamp wording |
| tall-lamp | lambader | masa-lambasi | Flag-sheet cards B073P2MNHW (2.4 m) and B075X2XZDD (1.2 m): 'bu kadar uzun bir urun yuzeye konmaz'; owner/coordinator rule: a masa-lambasi taller than 1.0 m is a lambader |
| wardrobe | gardirop | kitaplik, calisma-masasi, sehpa, dolap, komodin, konsol-dresuar, tv-unitesi | Flag-sheet cards B07QTKCH2J and B07QZ77FGN (Movian Arga Guardaroba in kitaplik: 'gardirop olcak'); Spanish, Italian, French and German wardrobe wording; small chests sold as '3-Drawer Wardrobe' stay |
| shoe-cabinet | ayakkabilik-portmanto | calisma-masasi, sehpa, dolap, kitaplik, komodin, konsol-dresuar, tv-unitesi | Flag-sheet card B077HZ23BG (3-Door Shoe Cabinet in calisma-masasi: 'cabinet'); Spanish, Italian, French and German shoe-cabinet wording |
| storage-cabinet-in-ayna | dolap | ayna, tablo, vazo-obje | Flag-sheet card B07K7K4CRV (2-Door 1-Drawer Storage Cabinet in ayna/WALL: 'bu bir cabinet, duvara asili da olmaz'); door/drawer cabinets in a mirror, picture or vase category are dolap (FLOOR) |
| wall-shelf-board | duvar-rafi | kitaplik | Sibling-smoke card B07B8P1JCT (Rivet Modern Metal Shelf 24in, 60 x 5 x 10 cm in kitaplik/FLOOR: 'bence duvara asiliyodur'): a name saying Shelf, no bookcase/etagere/ladder word, and a board geometry (height up to 25 cm, depth up to 30 cm) is a wall shelf |
| armario-low | dolap | sehpa, calisma-masasi, kitaplik, komodin, konsol-dresuar, tv-unitesi, ayna | Coordinator decision 2026-10-29: a Spanish 'armario de N puertas' of 150 cm or less is a cabinet (dolap) |
| armario-tall | gardirop | sehpa, calisma-masasi, kitaplik, komodin, konsol-dresuar, tv-unitesi, ayna, dolap | Coordinator decision 2026-10-29 on Spanish 'armario de N puertas' (B07JGZP16S, B07H8VCM68, B07H8SM6Q4): taller than 150 cm is a wardrobe (gardirop) |

| mount rule | mount | categories | source |
|---|---|---|---|
| portable-air-conditioner | floor | klima | Part B cards B07N6RT9SM, B07YPV3KTC, B07YPXCY4Q; confirmed by Part C cards B07N6PKKWJ, B07N6Q9JB1, B07N6RTLP7, B07YPV3KSY, B07YPV7SN6 (portable air conditioners stand on the floor) |
| argenton-bathroom-column | wall | lavabo-dolabi | Part B card B07RMJPJMX (same owner note and family line as B07RMJPJM6: WALL default, FLOOR allowed) |
| wall-mounted-storage | wall | dolap, lavabo-dolabi, kitaplik, gardirop, komodin, tv-unitesi, ayakkabilik-portmanto, yatak-basligi | Part B cards B07B8FHTJ4 (wall mounted cabinet, WALL allowed for dolap), B07RMJPJM6 (wall-mounted bathroom cabinet); Part B card B07B8NY189 (wall hook: WALL) |
| table-and-industrial-fan | surface | vantilator | Part B cards B07XGQ9QJF, B07XJB28C7, B07XMV34PX (surface, FLOOR also allowed) |
| sign-or-wall-art-in-vazo | wall | vazo-obje | Part B card B07HSK7RLZ (decorative sign: WALL + SURFACE allowed) |
| ladder-stands-on-the-floor | floor | vazo-obje | generalisation of the owner's name rule (floor-standing) |
| name-says-floor-standing | floor | * | owner rule 2026-10-29: the name picks the default anchor inside an allowed set |
| name-says-tabletop | surface | * | owner rule 2026-10-29: the name picks the default anchor inside an allowed set |
| name-says-wall-hung | wall | * | owner rule 2026-10-29: the name picks the default anchor inside an allowed set |

Item overrides: B07DW16RH2 to sandalye (owner review 2026-10-29 (Part A card B07DW16RH2): armless accent chair, not kolt); B07QJX1JYR to sandalye (owner note on card B07QJX1JYR (Part A): 'bence bu sandalye sinifina girer'; coor); B07QFP4ZSV to sandalye (same family as B07QJX1JYR (Adrienne swivel-base chair, other colour): a family n); B073P5Y9LN to tablo (code review finding: 'Chairs in Gold Wood Frame' is framed wall art (its sibling).

Kept as they are (owner decisions): wingback chairs stay berjer, planter B07QB8L1TK stays bitki, buffet B07B78G1BW stays konsol-dresuar, filing cabinet B07QFB1L2P stays dolap, wall hook B07B8NY189 stays ayakkabilik-portmanto (now with WALL mount), bean bag chairs stay puf, loveseat recliner sofa and chair-and-a-half sleeper sofa stay kanepe, patio seat/bench/lounger cushions go to kirlent.

## Allowed-mount widening (data, not the repository role table)

| category | added mounts | source |
|---|---|---|
| klima | floor | Part B cards B07N6RT9SM, B07YPV3KTC, B07YPXCY4Q: portable air conditioners stand on the floor |
| dolap | wall | Part B card B07B8FHTJ4: wall-mounted storage cabinet with doors |
| vantilator | surface | Part B cards B07XGQ9QJF, B07XJB28C7, B07XMV34PX: table and desk fans |
| vazo-obje | floor, wall | Part B cards B075HWX46K, B07QC8CB15 (vases: surface + floor), B07HSK7RLZ (decorative signs and wall art: wall + surface) |

Defaults and every other role row stay as they are. The widened table is derived by `recategorise` into `control-v1/category-roles-widened.json` and becomes the `roles` input of the run (builder and dry-run, pinned as `bulk_roles` in the bundle); `packages/catalog-manifest/data/category-roles.json` (pinned by the seed import) is NOT edited. **Open before the import (05f3):** the live category placement rules need the matching widening migration (precedent CV2-05a7d-role-widening.md).

## Which stages the change touches

| stage | affected | why |
|---|---|---|
| S0 select | yes (new `candidates-v2.jsonl`) | corrected `slug`, `slugMapped`, `categoryRule`, `mountOverride`, `mountRule`; ids, hashes and shards unchanged (asserted twice: `recategorise` and `rebind`) |
| S1, S1f | no | the primary and the photos do not depend on the category |
| S2 contracts | the rationale text and the anchor of the contract row | 476 items; the A-04 anchor value changes for 60 of them (FLOOR to WALL 38, WALL to FLOOR 10, FLOOR to CEILING 6, CEILING to WALL 6) |
| S3 A-04 / S4 A-01 | **output bytes unchanged** (A-04 translates to the bottom-centre origin for every anchor, `normalize-origin.mjs` lines 272-278), but the receipts embed the S2 contract | Option A re-runs them and compares the new primary/mobile sha256 per item with the superseded ones (evidence for "unchanged"); Option B is not recommended (60 old items would carry an anchor different from the manifest mount) |
| S5 builder / S6 gate | yes | always rerun |
| inspection facts | only if S2-S4 are re-run (new receipt paths) | descriptors list files, not categories |

**Option A (recommended):** `recategorise` -> control-v2 -> `rebind` -> `supersede --from-stage s2` (ids derived from the candidates) -> `drive` S2-S4 for the 28 shards (about 85 minutes, about 20 GB more disk, old directories kept as `*-superseded-1`) -> build -> descriptors and full re-inspection (about 90 minutes) -> dry-run -> new Part A sample. Operator note: the runner reads its tools only from `base/tools-reviewed-v1`, so the current tools directory must be moved aside (`--old-tools-dir`, `--old-tools-sha256`) before the new list is staged under that name.

## Flag-sheet and sibling-smoke decisions (revision 3)

Owner review of the flag sheet (34 cards: 23 ok, 11 problem) and the sibling smoke (30 cards: 25 ok, 4 problem, 1 unsure); the decision set (337 cards) is complete.

- **The numeric front-flip screen no longer quarantines.** 0 of the 34 flag-sheet cards were marked as a front problem (the 11 problems were category and mount only). New run policy `cv2-05f-policy-v2.json` (`frontScreen.blocking = false`, status text and `calibration.frontScreenNote` updated): a flagged item is accepted, carries the manifest information flag `front_unscreened` (detail names the suspected flip) and is listed in the build report (`frontFlagged`, `frontFlaggedAccepted`) and in the margins file (`frontFlagged: true`). The A09 gate vocabulary has no dedicated information code for it (an unlisted flag would block as `source_flag_unknown`), so the existing information flag `front_unscreened` carries it. **Released by this change: 33 items** (the 36 flagged items are all quarantined today; 33 have `front_suspect_flipped` as their only reason). The policy difference is rebindable (`rebind` allows only `status`, `frontScreen.blocking` and `calibration.frontScreenNote`; S1-S4 never read them).
- **New category rules**, with English, Spanish, Italian, French and German wording: `floor-lamp-by-name` (lámpara de pie, floor lamp, arc lamp, lampada da pavimento, piantana, lampadaire, lampe sur pied, Stehlampe; masa-lambasi to lambader), `tall-lamp` (a masa-lambasi taller than 1.0 m is a lambader (the name rule also needs a height of at least 90 cm and a name without para mesa / de mesa / table / desk, after the misfire on B073P3WGZZ, a 64 cm table lamp called "lámpara de pie ... Lámpara para mesa"); geometry condition `minHeightM` on `ext`), `wardrobe` (wardrobe, guardaroba, armoire, Kleiderschrank, garde-robe; to gardirop; small "3-Drawer Wardrobe" chests stay), `shoe-cabinet` (shoe cabinet/rack/organizer, scarpiera, zapatero, Schuhschrank, meuble à chaussures; to ayakkabilik-portmanto), `storage-cabinet-in-ayna` (door/drawer cabinets filed under ayna, tablo or vazo-obje to dolap, FLOOR; mirrors, medicine, bathroom, vanity and jewellery cabinets excluded), `wall-shelf-board` (kitaplik to duvar-rafi, WALL, when the name says Shelf without bookcase/etagere/ladder/unit/cube/tier/rack words and the geometry is a board: height up to 25 cm, depth up to 30 cm).
- **Rule chosen for B07B8P1JCT** (Rivet Modern Metal Shelf, 60 x 5 x 10 cm in kitaplik/FLOOR): the geometry rule `wall-shelf-board` (a board 5 cm high and 10 cm deep, name "Shelf"). It touches **2 free items** (B07B8VJQG1 and B07B8PXSD2, the Modern Wood Shelf 3.5"H). B07B8P1JCT itself, and its siblings in that family, are **siblings of a seeded anchor and therefore frozen** (they stay kitaplik/FLOOR, as the family rule demands); the seeded anchor of that family is one of the 19 items in the R4 list above, so the correction is part of the later live seed correction.
- **Already covered, now asserted by name in the tests:** Chest of Drawers and Bedroom Dresser to sifonyer (B07B4SC7DG, B075Z8THYY; rule `dresser`), Kids Chairs to cocuk-mobilyasi (B07Y33F9KX; rule `kids-chair`), throw pillows to kirlent/SURFACE (B07JLZJFVL), Desk stays calisma-masasi (B07B7DKRW4), End Table stays sehpa (B07MBFDJWL; "yan sehpa" is a side or end table), the rolling cart / desk extender stays calisma-masasi (B08DW4FPM7, unsure card, no change).
- Cards moved by the new rules: lambader B073P2MNHW, B075X2XZDD, B07B4Z9PL9, B07K54LSM8 (and 14 more floor lamps in the pool; FLOOR); gardirop B07QTKCH2J, B07QZ77FGN (+2 open wardrobes); ayakkabilik-portmanto B077HZ23BG (+ the Spanish "armario zapatero" B07RMYYSYT); dolap B07K7K4CRV (FLOOR). Spanish "armario de N puertas" (coordinator decision): taller than 150 cm is gardirop (`armario-tall`: B07JGZP16S, B07H8VCM68, B07H8SM6Q4, all three are 200-237 cm), otherwise dolap (`armario-low`, 0 items today; laundry-hamper and shoe armarios are excluded by name). Both rules carry a height condition on `ext`.

## What changed in the tools (for the reviewer), revision 2

- `derive_rows` is the single derivation (used by `recategorise` and re-run by `rebind`): refuses already-corrected rows, unknown rule/override/mount targets, moves into or out of the opening category, any move of a seeded sibling, a mount outside the widened allowed set, and family splits in category or mount.
- `rebind`: verifies every file of the old tools directory against the old list and its exact file set; the old and new tool lists may differ only in `REBIND_ALLOWED_TOOL_CHANGES`; the new control may differ only in candidates file/sha, roles input, tools-list sha and worker identity; the new candidates must equal the derivation of the old ones, the new roles input must equal the old one plus the pinned widening; crash-safe (observation first, STATE second; a repeat resumes without logging twice).
- `supersede`: ids come from the candidates (`correction_ids`), no typed list; the intent (entries dropped, renames pending) is saved in STATE first, `drive` refuses while it is pending, a repeat finishes it; nothing is deleted.
- builder: pins the ACTIVE control file (`ctx.control_path`) and the widened roles file (`bulk_roles`), the rules and widening files and the candidates file in use.
- the committed `__pycache__` is removed and ignored.

