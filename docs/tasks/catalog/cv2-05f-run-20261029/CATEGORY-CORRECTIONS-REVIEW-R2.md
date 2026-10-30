# CV2-05f category rules, round 2: owner review of the new Part A sample (bundle-v2)

Date 2026-10-30. Source: the 160 cards of the new Part A sample (decisions: `tools/catalog-cv2/owner-review-cards-v2.json`): **149 ok, 10 problem, 1 unsure**; every problem is a category or mount problem (no scale, front, geometry or brand problem) and all 22 cards that the round-1 rules changed were confirmed correct. Everything here is computed locally over the 7,299 bulk candidates (abo-mapped minus the 267 seeded ids and the 4 owner-dropped ids) with the same `derive_rows` that `recategorise` and `rebind` use. **Nothing was run on the server.** Rules file: `tools/catalog-cv2/category-rules.json` (version `cv2-05f-category-rules-v2`; the v1 file is kept as `category-rules-v1.json` in this directory). Per-item lists: `category-corrections-preview-r2.json` (full preview, 740 rows = the 677 of the v1 preview + 63) and `category-corrections-r2-delta.json` (the 63 rows v2 adds, with the v1 category). Generator: `helpers/preview_r2.py.txt`.

## Owner answers applied (2026-10-30)

- **#11 serving tray B078JMXRGC stays SURFACE.** No rule, no mount change (a 6 cm tray on the floor is not wanted).
- **#3 bath column B07RMYJWLS: FLOOR is the default, WALL an allowed alternative.** The model already supports this: `lavabo-dolabi` has `mounts = [floor, wall]` with default `floor` in the repository role table (`category-roles.json`, with a `wall` origin rule `back-centre`), so the column can already be placed on the wall in the editor. **No rule and no change is needed**; the card showed FLOOR because the manifest records only the default. The Argenton columns are the exception the owner set earlier (default WALL, a mount rule), unchanged. If a per-item default WALL were wanted for the Dive column, a `mountRules` entry would do it (category lavabo-dolabi, name `Colonna da bagno`); not added because the owner chose floor.
- **#10 vanity sets go to konsol-dresuar**, no new category (rule `vanity-set-in-bathroom`).

## Findings and result

| # | id | shown | owner | result in v2 |
|---|---|---|---|---|
| 1 | B072C8Q9JB | puf | kanepe | **no rule** (listing/model mismatch, see below); owner decision needed |
| 2 | B07GFG2XYC | calisma-masasi | yatak | `bed-foreign` -> yatak |
| 3 | B07RMYJWLS | lavabo-dolabi FLOOR | wall also | already supported, no change (above) |
| 4 | B075X4N4Z5 | sandalye | koltuk (berjer) | `wide-lounge-chair` -> **koltuk** (not berjer: berjer stays for wingbacks, the owner's own words were "koltuk bence, yani berjer") |
| 5 | B07757CQVY | calisma-masasi | sehpa | `accent-table-in-desk` -> sehpa |
| 6 | B07VMLFY9W | sandalye | tabure | `footrest-in-chair` -> tabure |
| 7 | B088F76ZDS | calisma-koltugu | calisma-masasi | `desk-in-office-chairs` -> calisma-masasi |
| 8 | B073P1HZQM | duvar-rafi | tablo | `wall-art-in-shelf` -> tablo (WALL stays WALL) |
| 9 | B07QC85X9C | calisma-masasi | kitaplik | `bookcase-in-desk-or-table` -> kitaplik |
| 10 | B07BL5QBY6 | lavabo-dolabi | bedroom vanity set | `vanity-set-in-bathroom` -> konsol-dresuar |
| 11 | B078JMXRGC | vazo-obje SURFACE | floor | owner: stays SURFACE, nothing to do |

The cards test (`RulesV2` in `test_cv2_05f_categories.py`) asserts all of this from the 160 decision files: every ok card keeps its category and mount, every problem card above reaches its target, and none of the 266 ok cards of the older 337-card set moves either.

## Root cause

`abo-mapped.json` is produced by the main orchestrator window (its mapper is not in this repository), so the cause is read from the product-type x category table of the file. The mapper takes the ABO `product_type` almost literally and uses a name guess only for the generic types:

| category (after v1 rules) | items | by product type |
|---|---|---|
| calisma-masasi | 156 | DESK 129, HOME_FURNITURE_AND_DECOR 24, HOME 2, TABLE 1 |
| sandalye | 446 | CHAIR 443, HOME_FURNITURE_AND_DECOR 2, SOFA 1 |
| calisma-koltugu | 111 | CHAIR 103, HOME_FURNITURE_AND_DECOR 7, HOME 1 |
| duvar-rafi | 82 | HOME 58, SHELF 24 |
| lavabo-dolabi | 11 | HOME_FURNITURE_AND_DECOR 6, CABINET 5 |

- **DESK is a fallback sink for calisma-masasi.** ABO sellers file bookcases (Ravenna Springdale and Sullivan, Stone & Beam Rustic), small tables (Ameriwood Owen, Larson nesting tables), console tables and, for the Movian Italian and Spanish listings, beds ("letto singolo sollevabile") and a wardrobe ("armadio a 2 colonne") under product type DESK. 129 of the 156 items are DESK, and about 12 of those are not desks.
- **CHAIR is the sink for sandalye.** 443 of 446 are CHAIR: ABO also types ottomans, stools, barstools, footrests, sofa beds and lounge chairs as CHAIR, and the mapper splits CHAIR into sandalye / koltuk / berjer / calisma-koltugu only by name words (armchair, living-room chair...), so a plain "Chair" of 86 x 87 cm (Lawson) lands in sandalye.
- **Product type HOME is the sink for wall art under duvar-rafi** (58 items typed HOME, of which about 40 are framed wall art and 14 wall mirrors; the same wall art typed WALL_ART goes to tablo, 586 items).
- The "Mesa ... Escritorio" typed HOME went to calisma-koltugu, and a vanity table set typed HOME_FURNITURE_AND_DECOR went to lavabo-dolabi (very likely through the word "vanity"); the mapper's reason is not visible from the file.

### How many items in the two sink categories look mis-mapped overall (name heuristic, then read by hand)

- **calisma-masasi (156 after v1): 18 look mis-mapped (11.5%)**: bookcases 4, beds 2, accent/nesting tables 2 (these 8 are fixed by v2), and 10 more that no owner card covers: 4 desk chairs (B084T7LRRQ, B084T7GSXM, B07B7GNFYW, B07B7MWMCW), 2 hairpin console tables, 1 filing cabinet (B07QHKPD35; its sibling B07QFB1L2P was kept as dolap by the owner), 1 kids desk-and-chair set, 1 armadio, 1 framed photo (4 x 6 in).
- **sandalye (446 after v1; 422 after v2): about 52 more look mis-mapped (12%)** on top of the 24 fixed by v2: 24 ottomans (but the owner accepted the Lawson ottoman B075X4PT4Q as sandalye in two samples, so ottomans need his decision), 18 barstools/Taburete stools (tabure already holds 318 bar stools), 2 sofa beds, 7 Charles of London loveseats (frozen with their seeded anchor), 1 anti-fatigue salon mat typed CHAIR (not furniture: B08G1VJ34T, 137 x 2 x 122 cm).
- These extra patterns are measured and written down in `category-rules-r2-candidates.json` (9 candidate rules, 69 items, **not wired into the rules file**; 2 of them, ottomans and wall mirrors, contradict an accepted card). 31 items are clean (no conflict). They are label-only too (each keeps its source mount default).

## Rules added in v2 (appended after the v1 rules, so every v1 result is unchanged)

Size conditions `minWidthM` and `minDepthM` (on the row's `ext`) were added to the module `cv2-05f-category-rules.py` for `wide-lounge-chair`; the module accepts both versions (`VERSIONS`), and the v1 file still compiles.

| rule | to | from | measured items | owner card(s) |
|---|---|---|---|---|
| bed-foreign | yatak | kutu-sepet, dolap, calisma-masasi, sandalye, komodin, puf, konsol-dresuar, sehpa | 3 | B07GFG2XYC |
| bookcase-in-desk-or-table | kitaplik | calisma-masasi, sehpa, konsol-dresuar, komodin, dolap | 5 | B07QC85X9C |
| accent-table-in-desk | sehpa | calisma-masasi | 2 | B07757CQVY |
| footrest-in-chair | tabure | sandalye | 2 | B07VMLFY9W |
| desk-in-office-chairs | calisma-masasi | calisma-koltugu | 1 | B088F76ZDS |
| wall-art-in-shelf | tablo | duvar-rafi | 25 | B073P1HZQM |
| vanity-set-in-bathroom | konsol-dresuar | lavabo-dolabi | 3 | B07BL5QBY6 |
| wide-lounge-chair | koltuk | sandalye | 22 | B075X4N4Z5 |
| **total** | | | **63** | |

Each rule's name regex, notName regex and source are in the rules file. Items per rule (10 samples each, all of them when fewer):

#### `bed-foreign`: 3 items (dolap to yatak: 1; calisma-masasi to yatak: 2), shards [15]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B07H8SKPW6 | CABINET | 195x97x208 | Marca Amazon - Movian Saale - Cama doble de 195 x 97 x 208 cm (king size, roble Well |
| B07GFG2XYC | DESK | 90x46x190 | Movian, letto singolo sollevabile in stile moderno, modello Constance, 190 x 90 x 36 |
| B07GFFKVG3 | DESK | 90x53x190 | Movian, letto singolo sollevabile in stile moderno, modello Constance, 190 x 90 x 36 |

#### `bookcase-in-desk-or-table`: 5 items (calisma-masasi to kitaplik: 4; sehpa to kitaplik: 1), shards [12, 22, 24]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B07QC85X9C | DESK | 76x187x36 | Ravenna Home Springdale Modern Bookcase with Decorative Open Sides, 30"W, White |
| B07QF9X1LH | DESK | 105x188x43 | Ravenna Home Sullivan Modern Bookcase, 41.4"W, White |
| B07QTS7BWK | TABLE | 77x114x35 | Movian Martin Geometric Bookcase/Shelving unit with 3-Shelves, 35 x 77 x 114 cm, Oak |
| B07B7DL32H | DESK | 91x188x35 | Stone & Beam Rustic Casual Wood Bookcase with Doors, 36"W, Grey |
| B07QF9Y9D1 | DESK | 61x141x34 | Ravenna Home Springdale Modern Shelving Unit with Decorative Open Sides, 24"W, White |

#### `accent-table-in-desk`: 2 items (calisma-masasi to sehpa: 2), shards [8]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B075Z8629F | DESK | 61x62x66 | Stone & Beam Larson Industrial Wood & Metal Nesting Side End Tables, 24"W, Set of 3, |
| B07757CQVY | DESK | 50x56x50 | Ameriwood Home Owen Retro Accent Table, Espresso |

#### `footrest-in-chair`: 2 items (sandalye to tabure: 2), shards [25, 26]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B07VMLFY9W | CHAIR | 53x41x53 | Movian Galga - Poggiapiedi, 53 x 53 x 42 cm (Lu x La x A), effetto pelle brandy |
| B07VSTPCNF | CHAIR | 53x41x53 | Movian Galga - Poggiapiedi, 53 x 53 x 42 cm (Lu x La x A), grigio/marrone (tessuto S |

#### `desk-in-office-chairs`: 1 items (calisma-koltugu to calisma-masasi: 1), shards [29]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B088F76ZDS | HOME | 120x75x60 | UMI. by Amazon Mesa Ordenador Escritorio de Computadora Escritorio de Oficina Simple |

#### `wall-art-in-shelf`: 25 items (duvar-rafi to tablo: 25), shards [2, 3, 4, 7, 12, 16]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B073P1HZQM | HOME | 66x94x1 | Rivet Patterned Modern Pink and Grey Triangles in White Frame Wall Art, 26" x 38" |
| B07HSGP5Q5 | HOME | 54x64x5 | Rivet Abstract Multicolor Stripes Framed Wall Art Decor - 25 x 21 Inch Frame, Gold |
| B073NZPP5H | HOME | 33x38x3 | Rivet Paradise Palms Palm Tree Wall Art in Silver Frame, 13" x 15" |
| B073P19TLD | HOME | 30x43x1 | Rivet Patterned Modern Pink and Grey Triangles in White Frame Wall Art, 12" x 17" |
| B073P19B53 | HOME | 38x33x1 | Rivet Metallic Palm Tree Silhouette Black on Gold in Black Frame Wall Art, 15" x 13" |
| B073NZQR61 | HOME | 45x55x2 | Rivet Green Botanical Anatomy Print in Gold Frame Wall Art, 18" x 22" |
| B073P1YLCV | HOME | 38x53x1 | Stone & Beam Modern Silver Ink Reprint of Fishing Lure Patent Wall Art, Silver Frame |
| B073NZT5JX | HOME | 38x53x1 | Stone & Beam Modern Gold Ink Reprint of Sailing Ship Patent Wall Art, Black Frame, 1 |
| B075YLTF9P | HOME | 38x33x3 | Stone & Beam Framed Rustic Black and White Cabin Photo Print Wall Art Decor - 13 x 1 |
| B073P1CJXL | HOME | 45x56x3 | Rivet Paradise Palms Palm Tree Wall Art in Silver Frame, 18" x 22" |

#### `vanity-set-in-bathroom`: 3 items (lavabo-dolabi to konsol-dresuar: 3), shards [8, 12]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B076HF56ZC | HOME_FURNITU | 88x163x121 | AmazonBasics Classic Compact Vanity Table Set with Stool and Mirror - White |
| B076HF77HC | HOME_FURNITU | 88x163x121 | AmazonBasics Classic Compact Vanity Table Set with Stool and Mirror - Brown |
| B07BL5QBY6 | HOME_FURNITU | 137x131x112 | AmazonBasics Classic Grand 3-Piece Mirror Table Vanity Set with Stool - Cherry |

#### `wide-lounge-chair`: 22 items (sandalye to koltuk: 22), shards [0, 5, 6, 9, 10, 21, 27]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B075NR8HWJ | CHAIR | 100x86x93 | Amazon Brand Movian Dofsan Chair 100 x 93 x 86 cm Grey |
| B07P5LN1YJ | CHAIR | 102x91x94 | Rivet Andrews Contemporary Chair with Removable Cushions, 40"W, Light Grey |
| B07P9Y5SDP | CHAIR | 102x92x94 | Rivet Andrews Contemporary Top-Grain Leather Chair with Removable Cushions, 40"W, Da |
| B07B4MRV2H | CHAIR | 97x82x86 | Rivet Edgewest Modern Chair, Leather, 34"W, Charcoal |
| B075X4PTS8 | CHAIR | 92x77x86 | Rivet Eva Tufted Mid-Century Velvet Down-Filled Chair, 60.5"W, Hunter Green |
| B075X4PT3G | CHAIR | 87x94x82 | Rivet Lawson Modern Angled Leather Chair, 33"W, Charcoal |
| B07P8STD74 | CHAIR | 127x77x98 | Stone & Beam Bradbury Chesterfield Classic Chair, 50"W, Slate |
| B071J7Q32K | CHAIR | 115x104x94 | Stone & Beam Kristin Round Arm Performance Fabric Chair, 44"W, Stone |
| B075X4T5R9 | CHAIR | 84x88x88 | Rivet Lawson Modern Angled Chair, 33"W, Charcoal |
| B075X4T5RG | CHAIR | 86x93x87 | Rivet Lawson Modern Angled Chair, 33"W, Blue Eclipse |

### False-positive review, per rule

Method: for every rule the regex was also run over all 7,299 names without the `from` restriction, and every name that matches inside a `from` category but did not move was listed with the reason (notName, frozen sibling of a seeded anchor, size condition, earlier rule). None of the 415 ok cards (149 new + 266 older) moves.

- **bed-foreign** (3): the two Italian sofa beds (B07R3TVZRV "Divano letto", B07R3CYQ37 "Sofá cama") match `letto|cama` but stay (notName divano/sofá); 'Poltrona letto', bedside tables (comodino, mesita), headboards (cabecero, testiera) and cots are excluded by name. Outside the `from` list the regex hits 11 items that are already yatak, kanepe or koltuk and stay.
- **bookcase-in-desk-or-table** (5): not caught: "Classic L-Shaped Desk with Open Bookshelves" (2 items, desk in the name), "Side Table with Bookshelf" (table), "Eastport Entertainment Center Bookcase Table" (table/entertainment), "Bookcase headboard" style names (headboard, and yatak-basligi is not in `from`), the Floor Lamp with shelving unit (lambader is not in `from`). Two "Movian Martin Bookshelf" items (B07QVRTT6J, B07PNG69DN) would move but are frozen siblings of the seeded B07PQQRST8.
- **accent-table-in-desk** (2): desks that say "table" (Industrial Desk Table, Table Home Office Computer Desk, Laptop Table Desk) and the two console tables stay (notName desk/console/laptop...). 0 near misses inside calisma-masasi; the other matches (about 310) are real sehpa, komodin and similar items outside `from`.
- **footrest-in-chair** (2): restricted to sandalye, so the 9 footstool ottomans in puf, the footrest stools in calisma-koltugu (drafting stools with foot rest, gaming chairs with "Reposapies"), the modular sofa footrest modules (kanepe, moduler-kanepe) and the tabure bar stool with foot rest are not touched.
- **desk-in-office-chairs** (1): the three French/Spanish office chairs that contain a desk word ("Fauteuil de bureau et de gaming", "Chaise de bureau", "Silla Gaming Escritorio Oficina") stay (a seat word in the name). `from` is calisma-koltugu only, so the 26 sehpa and 11 masa-lambasi items that contain a desk word are not touched.
- **wall-art-in-shelf** (25): the wall shelves (24 SHELF items, names with Wall Shelf/Floating), mirrors, the "Wall Mail Storage Holder", the "Iron Latticework Decorative Hanging Mirror Wall Art" (mirror) and the canoe oar "for Wall Art Decor" stay (notName). 11 more wall art items are frozen siblings of seeded anchors. Not touched on purpose: wall art in vazo-obje (owner Part B: decorative signs stay vazo-obje with WALL) and 12 "Wall Art Mural" items in **perde** (the curtain category is the opening category: `derive_rows` forbids moving into or out of it; they look mis-mapped too, but that is a separate decision).
- **vanity-set-in-bathroom** (3): bathroom vanities with sink, the Argenton/Dive columns and the 3 dressing tables (2 sehpa, 1 dolap; not sets) stay. The two further colours of the Grand set (B07BL1NYC4, B07BL5WPHR) are frozen siblings of the seeded B07BL5VTQX.
- **wide-lounge-chair** (22): name "chair" with a footprint of at least 80 x 80 cm and 60 cm height. Excluded by name: dining, kitchen, bar, counter, desk, office, folding, bed, armless, ottoman, loveseat, sleeper, sofa, stool, zero gravity, floor chair, gaming, task, outdoor. By size: all dining and accent chairs (the widest accepted card is the Fir dining accent chair, 68 cm wide), the Elmore armless chairs (72 cm) and every sub-80 cm chair stay. The 247 other name matches are listed as 'notName/size' near misses in the generator output. Caught by size and nothing else: the **anti-fatigue salon mat** (137 x 2 x 122 cm, typed CHAIR) was caught first and is now stopped by the 60 cm height condition. 4 Aiden chairs (B07P8ST7JQ, B07PBZL51J, B07P5LNYDJ, B07P6JTSYP) are frozen siblings of the seeded B07P5LN3XK and stay.

### Findings without a rule

**#1 Dalton "Ottoman, 23"W" (B072C8Q9JB, and the identical B072FVHP11): the 3D model is not an ottoman.** The name says an ottoman of 23"W (58 cm); the model measures 2.19 x 0.94 x 2.18 m (the two 33"W ottoman siblings B071SLGZ3X and B072635FKJ measure 0.85 x 0.50 x 0.61 m). A square 2.2 m footprint with a 0.94 m height is a sectional/sofa model, so this is a listing-to-model mismatch in the ABO data (the product type is the generic HOME_FURNITURE_AND_DECOR, the two real ottomans are OTTOMAN), not a category-rule problem. A name rule cannot fix it, and a label-only move is blocked by the invariant that a family never splits: the family (4 items, same name) holds two real ottomans. A check of all 7,299 names against their "NN"W" width finds only 10 mismatches of that size, 2 of them these. Options for the owner: (a) quarantine the two items (recommended: the name and the model disagree, neither label would be true for both), (b) move them to kanepe (his reading) with a per-item family-split exemption (new field in `itemOverrides`; needs a code change in `derive_rows` and a review), (c) leave as is. Not applied.

## Totals

- **497 of 7,299 items change category** (6.8%; v1: 434, v2 adds 63, none of them overlapping). The 63 are 38 FLOOR -> FLOOR and 25 WALL -> WALL moves.
- **Default mount changes: unchanged at 354 (v1) -> 354; implied mount changes of round 2: 0.** Every target category has the same default mount as its source (asserted by a test). Mount totals stay floor 5,694 / wall 909 / ceiling 129 / surface 567. No allowed-mount widening is added; the per-item mount rules are unchanged.
- Category table (only categories that change against v1):

| category | v1 | v2 | change |
|---|---|---|---|
| calisma-koltugu | 111 | 110 | -1 |
| calisma-masasi | 156 | 149 | -7 |
| dolap | 73 | 72 | -1 |
| duvar-rafi | 82 | 57 | -25 |
| kitaplik | 77 | 82 | +5 |
| koltuk | 592 | 614 | +22 |
| konsol-dresuar | 96 | 99 | +3 |
| lavabo-dolabi | 11 | 8 | -3 |
| sandalye | 446 | 422 | -24 |
| sehpa | 385 | 386 | +1 |
| tablo | 600 | 625 | +25 |
| tabure | 336 | 338 | +2 |
| yatak | 185 | 188 | +3 |

(calisma-masasi: -8 by rules, +1 from calisma-koltugu; dolap -1 bed; kitaplik +5 = 4 + 1 from sehpa.)

## Live seed: items the v2 rules WOULD move (for the later "live seed correction", seed not changed here)

| seeded id | name | category now | v2 would say | frozen candidate siblings |
|---|---|---|---|---|
| B07P5LN3XK | Rivet Aiden Mid-Century Leather Chair 35"W | sandalye | koltuk (wide-lounge-chair) | 4 |
| B07PQQRST8 | Movian Martin Bookshelf | sehpa | kitaplik (bookcase-in-desk-or-table) | 2 |
| B073P5QKCQ | Rivet Vintage Blue Yellow and Green Chairs in Black Wood Frame Wall Art | duvar-rafi | tablo (wall-art-in-shelf) | 7 |
| B073P648NJ | Stone & Beam 9-Piece Photo Mural of Lakeside Sunset Wall Art | duvar-rafi | tablo | 2 |
| B073P13J54 | Rivet Patterned Color Circles Wall Art in White Frame 26" x 38" | duvar-rafi | tablo | 2 |
| B07BL5VTQX | AmazonBasics Classic Grand 3-Piece Mirror Table Vanity Set with Stool, Black | lavabo-dolabi | konsol-dresuar | 2 |

19 candidate siblings stay frozen in their seeded category (11 wall art, 4 Aiden chairs, 2 Martin bookshelves, 2 Grand vanity colours); they follow the seed correction. Until then the Grand vanity set is split in practice: the Cherry colour (B07BL5QBY6, its own family by name) goes to konsol-dresuar while its Black/Walnut/White siblings keep lavabo-dolabi.

## Which stages the 63 items touch

- The anchor does not change for any of them (FLOOR -> FLOOR 38, WALL -> WALL 25), so **no mount, anchor or geometry effect**: S3 (A-04) and S4 (A-01) output bytes are unchanged by construction (origin translation is the bottom-centre origin for FLOOR anchors, back-centre for WALL; the same for both categories).
- What a category change does touch: S0 (new `candidates-v3.jsonl`: `slug`, `slugMapped`, `categoryRule`), the S2 contract rationale string (`{category}: {anchor} anchor`, so the S2 contract, and the S3/S4 receipts that embed it, name the old category), and everything from S5 (per-category scale, geometry and cap pools, the manifest category, the report). The 63 items are in 20 of 30 shards (0, 2-10, 12, 15, 16, 21, 22, 24-27, 29); with the 476 items of round 1 all 30 shards would be touched.
- The builder (S5) takes the category from the candidates file and recomputes the anchor and mount from it; no consumer re-reads the S2 contract text (checked in `build-cv2-05f-manifest.py` and `stage_s2`).

### Can the round-2 moves be label-only overrides without re-running S2-S4?

**Technically yes.** The rules produce label changes only; the S3/S4 outputs of these 63 items are byte-identical whatever the category; S5 and S6 re-run anyway (S5 is minutes: 2 min 28 s for bundle-v2). The price is provenance only: the S2 contract rationale of 63 items (and the receipts that embed it) would say the old category. A strict re-run of S2-S4 for the 20 shards (Option A style, `supersede --from-stage s2`) removes that and, as for round 1, would be equality-checked against the old S3/S4 hashes; it is not needed for correctness.

**The tooling for a second round was missing and is now added (separate commit).** `derive_rows` refused candidates that are already corrected, and `rebind` re-derives the new candidates from the OLD candidates (control-v2: `candidates-v2.jsonl`, already corrected) and widened the old roles again (which fails on an already widened table). Now: `derive_rows(..., rederive=True)` starts from `slugMapped` when a row has one; `recategorise` takes `--source-file` and `--target-file` (an explicit source means `rederive`; without `--source-file` the source is `candidates-v1.jsonl` and an already corrected input is still refused); an unchanged widened roles file is reused instead of failing the exclusive write; `rebind` re-derives with `rederive=True` and accepts an old roles input that already is the pinned widening. For the v2-to-v3 step: `recategorise --source-file candidates-v1.jsonl --target-file candidates-v3.jsonl` (or from candidates-v2.jsonl, same bytes; tested) -> `control --candidates-file candidates-v3.jsonl --policy-file cv2-05f-policy-v3.json --control-name control-v3.json` -> `rebind`.

## Recommendation

1. **Do not run a separate server re-run for round 2.** Combine round 2 with policy v3 (Task A) into one S5-only step: `recategorise` (candidates-v3 from candidates-v1 with the v2 rules) -> new control-v3 (policy v3) -> `rebind` -> `build --output-name bundle-v3` -> S6 gate. S1-S4 stay (the S1-S4 outputs depend on neither round-2 nor the policy v3). Cost: minutes of build plus the S6 gate (descriptors, inspection facts are unchanged, dry run).
2. Pins to refill after bundle-v3: `cv2-05f-tools.sha256` (changed lines `category-rules.json`, `cv2-05f-category-rules.py`, `run-cv2-05f.py`; the digest on the list file changes; the server must stage the new tool directory; `rebind` allows exactly these files), candidates-v3 sha, policy v3 sha (`248e24c3...`), the additions manifest sha, and `BULK_REVIEWED_PINS` in `packages/catalog-manifest/src/a09-additions.ts` (`policySha256`, `candidatesSha256`, `additionsManifestSha256`; `siblingOfSeededSha256` unchanged), then the inspector rebuild. **Also the frozen reviewed list `category-overrides-r3.json`** of the A09 gate (the `category_override_unreviewed` finding of the bundle-v2 dry run: 379 accepted additions blocked) must contain every category difference against `abo-mapped.json` (that list is a compiled pin of the inspector); round 2 adds 63 differences to it.
3. Optional strict provenance: S2-S4 for the 20 shards after `supersede` (not recommended).
4. A new owner sample is not required for round 2 itself; if wanted, a small sample of the 63 + the 44 cushions of policy v3 (about 107 items) is enough.
5. Decisions for the owner: #1 Dalton (quarantine / kanepe / leave), the candidate rules in `category-rules-r2-candidates.json` (ottomans and wall mirrors conflict with accepted cards), the 12 wall-art murals in perde, the anti-fatigue mat typed CHAIR (B08G1VJ34T, not furniture: quarantine or drop).

## Tool and test changes in this commit

`cv2-05f-category-rules.py` (v2 accepted, `minWidthM`/`minDepthM`), `category-rules.json` (v2), `owner-review-cards-v2.json` (160 cards), tests `RulesV2` (6 tests: v1 unchanged, 415 accepted cards unchanged, the owner problems, 30 look-alike names, size-condition strictness, mount defaults), `cv2-05f-tools.sha256`. All 141 Python tests of `test_cv2_05f_*` pass (1 skipped, the scale test).
