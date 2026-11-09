# CV2-05f category rules, round 2: owner review of the new Part A sample (bundle-v2)

Date 2026-10-30. Source: the 160 cards of the new Part A sample (decisions: `tools/catalog-cv2/owner-review-cards-v2.json`): **149 ok, 10 problem, 1 unsure**; every problem is a category or mount problem (no scale, front, geometry or brand problem) and all 22 cards that the round-1 rules changed were confirmed correct. Revision 2 of this document (same day) adds the owner decisions on ottomans, stools, the salon mat and the Red Hook bench, the kirlent width headroom and the read-only perde research. Everything here is computed locally over the 7,299 bulk candidates (abo-mapped minus the 267 seeded ids and the 4 owner-dropped ids) with the same `derive_rows` that `recategorise` and `rebind` use. **Nothing was run on the server.** Rules file: `tools/catalog-cv2/category-rules.json` (version `cv2-05f-category-rules-v2`; the v1 file is kept as `category-rules-v1.json` in this directory). Per-item lists: `category-corrections-preview-r2.json` (full preview, 787 rows; the 677 of the v1 preview plus 110 new rows (the Red Hook bench was already in the v1 preview for its mount)) and `category-corrections-r2-delta.json` (the 111 rows whose category, mount or family differs from v1, with the v1 category). Generator: `helpers/preview_r2.py.txt`.

## Owner answers applied (2026-10-30)

- **#11 serving tray B078JMXRGC stays SURFACE.** No rule, no mount change (a 6 cm tray on the floor is not wanted).
- **#3 bath column B07RMYJWLS: FLOOR is the default, WALL an allowed alternative.** The model already supports this: `lavabo-dolabi` has `mounts = [floor, wall]` with default `floor` in the repository role table (`category-roles.json`, with a `wall` origin rule `back-centre`), so the column can already be placed on the wall in the editor. **No rule and no change is needed**; the card showed FLOOR because the manifest records only the default. The Argenton columns are the exception the owner set earlier (default WALL, a mount rule), unchanged. If a per-item default WALL were wanted for the Dive column, a `mountRules` entry would do it (category lavabo-dolabi, name `Colonna da bagno`); not added because the owner chose floor.
- **#10 vanity sets go to konsol-dresuar**, no new category (rule `vanity-set-in-bathroom`).
- **Ottomans filed under sandalye go to puf** (rule `ottoman-in-chair`, 24 items). This includes the Lawson ottoman B075X4PT4Q, which the owner had accepted as sandalye in two samples; he revised that on 2026-10-30. The card files carry the note (`revisedOn`, `revisedCategory`, `revisionNote` in `owner-review-cards.json` and `owner-review-cards-v2.json`) and the cards tests expect puf for it.
- **Stools filed under sandalye go to tabure** (rule `stool-in-chair`, 20 items).
- **The anti-fatigue salon mat B08G1VJ34T (typed CHAIR) goes to hali** (item override). hali is a floor object (`mounts = [floor]`, default floor, anchor FLOOR); 799 of its 807 items are 5 cm thick or less (thinnest 0.3 cm, thickest 6.7 cm), the policy has no cap for hali, the mat (137 x 2 x 122 cm) is inside the hali size range (largest dimension median 2.43 m), so scale, geometry and cap screens accept it.
- **The two Dalton listings (B072C8Q9JB, B072FVHP11) are not quarantined: they go to kanepe** (2.19 x 0.94 x 2.18 m sofa model) **and leave the Dalton ottoman family** (item overrides with a `family`; section below).
- **The wall-mirror candidate is left out** (undecided). The perde wall art is not changed (open); see the perde research at the end.
- **Review fix (coordinator): the Red Hook Barcelona wooden bench B07DYJVQZZ** is a real bench with a cushion filed under kirlent (1.259 x 0.491 x 0.401 m): item override to **puf**, so it no longer depends on a 1 cm margin of the kirlent width cap.

## Findings and result

| # | id | shown | owner | result in v2 |
|---|---|---|---|---|
| 1 | B072C8Q9JB (and B072FVHP11) | puf | kanepe | item overrides `to: kanepe` with a detached family (owner decision 2026-10-30, see below) |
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
- **sandalye (446 after v1; 377 after round 2): 69 moved by round 2** (22 wide lounge chairs, 2 footrests, 24 ottomans, 20 stools, 1 mat). Left: 2 sofa beds (candidate rule), 7 Charles of London loveseats (frozen with their seeded anchor), 6 Fischer sleeper chairs and 3 bed chairs (judgement calls, kept).
- The remaining extra patterns are measured and written down in `category-rules-r2-candidates.json` (7 candidate rules, 27 items, **not wired into the rules file**; ottomans and stools are wired since the owner decision of 2026-10-30; the wall-mirror candidate, 14 items, contradicts an accepted card and is undecided). They are label-only too (each keeps its source mount default).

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
| ottoman-in-chair | puf | sandalye | 24 | owner 2026-10-30 (includes the revised Lawson ottoman B075X4PT4Q) |
| stool-in-chair | tabure | sandalye | 20 | owner 2026-10-30 |
| item override B08G1VJ34T | hali | sandalye | 1 | owner 2026-10-30 (salon mat) |
| item override B07DYJVQZZ | puf | kirlent | 1 | coordinator review 2026-10-30 (Red Hook bench) |
| item overrides B072C8Q9JB, B072FVHP11 | kanepe (+ own family) | puf | 2 | owner 2026-10-30 (Dalton sofa models) |
| **total** | | | **111** | |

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

#### `ottoman-in-chair`: 24 items (sandalye to puf: 24), shards [6, 7, 9, 10, 22]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B07B4GVMDC | CHAIR | 84x42x84 | Stone & Beam Andover Square Ottoman, 33"W, Charcoal Leather |
| B075X4F5C3 | CHAIR | 69x41x51 | Rivet Lawson Modern Angled Ottoman, 27"W, Blackwood |
| B07QCMB5YK | CHAIR | 79x46x59 | Stone & Beam Hillman Mid-Century Ottoman with Wood Base and Legs, 30"W, Ivory |
| B075X65QPT | CHAIR | 66x43x50 | Rivet Lawson Modern Angled Leather Ottoman, 27"W, Driftwood |
| B07B4NVXK1 | CHAIR | 84x42x84 | Stone & Beam Andover Square Ottoman, 33"W, Driftwood Leather |
| B07B4D8B2S | CHAIR | 80x51x59 | Stone & Beam Bradbury Chesterfield Modern Tufted Leather Ottoman, 30.3"W, Brown |
| B07B4MH9DB | CHAIR | 77x50x57 | Stone & Beam Brandeberry Farmhouse Charles of London Ottoman, 31"W, Sand |
| B07B4D49HD | CHAIR | 77x50x57 | Stone & Beam Brandeberry Farmhouse Charles of London Ottoman, 31"W, Stone |
| B07B4MKSB1 | CHAIR | 77x50x57 | Stone & Beam Brandeberry Farmhouse Charles of London Ottoman, 31"W, Dark Grey |
| B07B4MDG86 | CHAIR | 77x50x57 | Stone & Beam Brandeberry Farmhouse Charles of London Ottoman, 31"W, Charcoal |

#### `stool-in-chair`: 20 items (sandalye to tabure: 20), shards [5, 18, 19, 20, 23, 24, 28]

| id | pt | w x h x d cm | name |
|---|---|---|---|
| B07QFRSC43 | CHAIR | 53x108x49 | Rivet Modern High-Back Barstool, Set of 2, 43.5"H, Blue |
| B07JK8GF1X | CHAIR | 35x39x35 | Movian Arno – Taburete, gris oscuro |
| B07MF1S4YM | CHAIR | 52x110x63 | Stone & Beam Classic Tufted Barstool, Set of 2, 44"H, Navy |
| B07MBFCRD8 | CHAIR | 52x110x63 | Stone & Beam Classic Tufted Barstool, Set of 2, 44"H, Beige |
| B07ML7P8XS | CHAIR | 52x94x63 | Stone & Beam Classic Tufted Counter-Height Barstool, Set of 2, 37.5"H, Navy |
| B0857JWWWS | CHAIR | 54x92x57 | Stone & Beam Wishbone Counter-Height Barstool, 35.5"H, Natural |
| B07JKTR8NC | CHAIR | 34x46x34 | Marca Amazon - Movian Elbe - Taburete, amarillo mostaza |
| B07JKSJNJH | CHAIR | 35x39x35 | Movian Arno – Taburete, gris claro |
| B07JKSL3DB | CHAIR | 36x45x36 | Marca Amazon - Movian Vardar - Taburete, azul lago |
| B07M6PHS9P | CHAIR | 52x94x63 | Stone & Beam Classic Tufted Counter-Height Barstool, Set of 2, 37.5"H, Beige, |

#### Item overrides

| id | from | to | name |
|---|---|---|---|
| B08G1VJ34T | sandalye | hali | Amazon Basics 4 ft. x 4.5 ft. Salon & Barber Shop Chair Anti-Fatigue Mat - Black Hexagon (137 x 2 x 122 cm) |
| B07DYJVQZZ | kirlent | puf | Red Hook Barcelona Wooden Bench with Faux-Leather Upholstered Cushion (126 x 49 x 40 cm) |
| B072C8Q9JB, B072FVHP11 | puf (family `puf|beam dalton performance fabric ottoman`) | kanepe (family `kanepe|beam dalton performance fabric sofa charcoal`) | Stone & Beam Dalton Performance Fabric Ottoman, 23"W, Charcoal (2.19 x 0.94 x 2.18 m model) |

### False-positive review, per rule

Method: for every rule the regex was also run over all 7,299 names without the `from` restriction, and every name that matches inside a `from` category but did not move was listed with the reason (notName, frozen sibling of a seeded anchor, size condition, earlier rule). None of the 415 ok cards (149 new + 266 older) moves.

- **bed-foreign** (3): the two Italian sofa beds (B07R3TVZRV "Divano letto", B07R3CYQ37 "Sofá cama") match `letto|cama` but stay (notName divano/sofá); 'Poltrona letto', bedside tables (comodino, mesita), headboards (cabecero, testiera) and cots are excluded by name. Outside the `from` list the regex hits 11 items that are already yatak, kanepe or koltuk and stay.
- **bookcase-in-desk-or-table** (5): not caught: "Classic L-Shaped Desk with Open Bookshelves" (2 items, desk in the name), "Side Table with Bookshelf" (table), "Eastport Entertainment Center Bookcase Table" (table/entertainment), "Bookcase headboard" style names (headboard, and yatak-basligi is not in `from`), the Floor Lamp with shelving unit (lambader is not in `from`). Two "Movian Martin Bookshelf" items (B07QVRTT6J, B07PNG69DN) would move but are frozen siblings of the seeded B07PQQRST8.
- **accent-table-in-desk** (2): desks that say "table" (Industrial Desk Table, Table Home Office Computer Desk, Laptop Table Desk) and the two console tables stay (notName desk/console/laptop...). 0 near misses inside calisma-masasi; the other matches (about 310) are real sehpa, komodin and similar items outside `from`.
- **footrest-in-chair** (2): restricted to sandalye, so the 9 footstool ottomans in puf, the footrest stools in calisma-koltugu (drafting stools with foot rest, gaming chairs with "Reposapies"), the modular sofa footrest modules (kanepe, moduler-kanepe) and the tabure bar stool with foot rest are not touched.
- **desk-in-office-chairs** (1): the three French/Spanish office chairs that contain a desk word ("Fauteuil de bureau et de gaming", "Chaise de bureau", "Silla Gaming Escritorio Oficina") stay (a seat word in the name). `from` is calisma-koltugu only, so the 26 sehpa and 11 masa-lambasi items that contain a desk word are not touched.
- **wall-art-in-shelf** (25): the wall shelves (24 SHELF items, names with Wall Shelf/Floating), mirrors, the "Wall Mail Storage Holder", the "Iron Latticework Decorative Hanging Mirror Wall Art" (mirror) and the canoe oar "for Wall Art Decor" stay (notName). 11 more wall art items are frozen siblings of seeded anchors. Not touched on purpose: wall art in vazo-obje (owner Part B: decorative signs stay vazo-obje with WALL) and 12 "Wall Art Mural" items in **perde** (the curtain category is the opening category: `derive_rows` forbids moving into or out of it; they look mis-mapped too, but that is a separate decision).
- **vanity-set-in-bathroom** (3): bathroom vanities with sink, the Argenton/Dive columns and the 3 dressing tables (2 sehpa, 1 dolap; not sets) stay. The two further colours of the Grand set (B07BL1NYC4, B07BL5WPHR) are frozen siblings of the seeded B07BL5VTQX.
- **wide-lounge-chair** (22): name "chair" with a footprint of at least 80 x 80 cm and 60 cm height. Excluded by name: dining, kitchen, bar, counter, desk, office, folding, bed, armless, ottoman, loveseat, sleeper, sofa, stool, zero gravity, floor chair, gaming, task, outdoor. By size: all dining and accent chairs (the widest accepted card is the Fir dining accent chair, 68 cm wide), the Elmore armless chairs (72 cm) and every sub-80 cm chair stay. The 247 other name matches are listed as 'notName/size' near misses in the generator output. The **anti-fatigue salon mat** (137 x 2 x 122 cm, typed CHAIR) was caught first and is now stopped by the 60 cm height condition (it goes to hali by item override). 4 Aiden chairs (B07P8ST7JQ, B07PBZL51J, B07P5LNYDJ, B07P6JTSYP) are frozen siblings of the seeded B07P5LN3XK and stay.
- **ottoman-in-chair** (24): `from` is sandalye only, so a sofa with a storage ottoman (kanepe), storage ottomans in puf/kutu-sepet and ottoman sets are not touched; "chair and/with" sets, sofas, loveseats and recliners are excluded by name. All 24 are plain ottomans (Lawson 8, Andover 5, Charles of London 8, Hillman 2, Bradbury 1); no frozen sibling is involved. One accepted card moves on purpose: B075X4PT4Q (owner revised, above); no other accepted card of the 415 moves.
- **stool-in-chair** (20): barstools (7), "Taburete" stools (10), "taburetes de bar" (2) and "Movian Stool" (1); footstools, step stools and vanity stools are excluded by name and none sits in sandalye. The same words in tabure (289+), bahce-mobilyasi (10), calisma-koltugu (3) and lavabo-dolabi (5, "stool" of vanity sets) are outside `from` and untouched. No accepted card moves.
- **item overrides**: the mat and the bench are single ids, so there is no regex false-positive surface; the cards test asserts both.

### Dalton "Ottoman, 23"W" (B072C8Q9JB and the identical B072FVHP11): kanepe, own family

Owner decision 2026-10-30: do not quarantine; move to the best-fitting category. The name says an ottoman of 23"W (58 cm) but the model measures 2.19 x 0.94 x 2.18 m (the two real 33"W ottoman siblings B071SLGZ3X and B072635FKJ measure 0.85 x 0.50 x 0.61 m), a sofa model, so **kanepe**. Implemented as two item overrides in `category-rules.json` with a new optional field `family`:

- `to: kanepe`, `family: "kanepe|beam dalton performance fabric sofa charcoal"` (one new family for both, same listing title and colour). The two real ottomans keep `puf|beam dalton performance fabric ottoman` and stay in puf, so no family spans two categories.
- **Where the family comes from.** Not from the rules but from the pinned families input `abo-families.json` (made by the main window): `select` (S0) copies it into every candidate (`family`), the builder writes it as `familyKey`, and the A09 gate builds its family registry from the same file (`createAboRegistry`; an ABO record whose raw `familyKey` is not an alias of the registered family of its model id stops with `family_key_mismatch`, an unregistered model with `family_unknown`). So a detachment has to change all three consistently, and a candidates-only change would stop at the gate.
- **What was added.** (1) `itemOverrides` entries may carry `family` (strict: `<slug>|<name>` form, at most 128 bytes; never on a sibling of a seeded anchor); `apply_to_candidate` sets `family` and keeps the original in `familyMapped`; a later round re-derives from `familyMapped` and can take the detachment back. (2) `amend_families(families, rules)` (pure, deterministic: member lists sorted, new key appended, ids that are in no family of the file ignored): the same moves applied to the families file, which `recategorise` writes next to the candidates as `abo-families-amended.json` (needs `--families`/`--families-sha256` of the pinned original; exclusive write, reused when identical). (3) `rebind` judges the families input of the new control **always when a detachment exists before or after, even if the input did not change**: it must equal the ORIGINAL families (the old file with the old detachments undone from `familyMapped`) with exactly the detachments of the pinned rules applied (`rebind_families_not_the_pinned_amendment`; exact bytes when a detachment is applied; `rebind_families_changed_without_detachment` when the input changed with none). Symmetric: a round whose rules drop the detachment accepts the original file again. (4) The builder requires every candidate `family` to be a key of the control families file (`candidate_family_not_in_families`) and, with detached candidates, that the control families file equals A's pinned `abo_families` file (base INPUTS, kept unchanged) with the pinned detachments applied (`families_not_the_pinned_amendment`); it then adds the amended file to the bundle INPUTS as **`bulk_families`**. (5) `RECATEGORISE_FIELDS` gained `family` and `familyMapped` (seven correction fields). For a run without detachments nothing changes (tested, v1 byte-identical).
- **Gate side (TS, reviewed code, this pass).** The first version of this change did not reach the gate: the bundle pin `abo_families` is A's original file, the gate compares the `--families` file with it (`a09_input_pin_mismatch`), and the manifest `familyKey` of the detached ids is not in the original registry (`family_key_mismatch`). Now: `BulkReviewedPins.familiesSha256` (optional, compiled in with the other bulk pins) and the additions-bundle input `bulk_families`: `mergeA09Additions` requires exactly one such input equal to the pin when the pin is set and none when it is not (`additions_families_pin_mismatch`, `additions_families_unexpected`); `a09-dry-run` then takes the `--families` file as the pinned amended file and proves with `assertFamilyAmendment` that it differs from A's `abo_families` file only in ids of the additions bundle, only into keys the original does not have, with no emptied key (`families_amendment_touches_base`, `families_amendment_invalid`), so the 267 seed records and every other base family are untouched. Without the pin the gate behaves exactly as before.
- **Guards checked.** *Family-split guard:* satisfied (tested; without the detachment `recategorise_family_split_1` stops the plain category move). *Seeded-sibling freeze:* the Dalton family has no seeded member (the two ids are not siblings of a seeded anchor, `sibling_of_seeded.json` and `excluded-families.json` are unaffected); a family override on a sibling is refused. *Sibling attach (wave 2) and the r4 freeze:* `selection-r4-families.json` is not frozen yet (pins null) and is derived from the bundle's `familyKey`, so the new family simply gets its own anchor (one more family and anchor than before; the two real ottomans keep theirs); nothing live is attached to the old family. *A09 gate:* see above; `additions_family_collision` does not apply (the new key is not a base family); the category difference needs the two reviewed override rows like the other category changes.
- **Which stages.** Family is S0 data plus S5/S6 only: S1 to S4 never read it. As a category change it is a normal label change (kanepe has the same FLOOR default and anchor as puf), so no S1 to S4 run is needed; the S2 rationale text of the two items names puf, as for the other 109 moves. **Needs, besides the rebind:** `recategorise --families <original> --families-sha256 <sha>` (writes `abo-families-amended.json`), that file as the control `families` input, as `--families` of the S6 dry run, and its sha as `BULK_REVIEWED_PINS.familiesSha256`.

### Display name (`publicName`): reviewed override added

The public name is derived: the A09 adapter takes `privateSourceName` from the pinned `abo-mapped.json` row and calls `derivePublicName` (brand tokens removed), and the admission gate recomputes it from the record and requires `record.publicName` to match, so an override has to live in the record. Added (TS, reviewed code): a record field `publicNameOverride` (schema), `derivePublicName` uses it after an explicit `nameTr`; the pinned side file `packages/catalog-manifest/data/public-name-overrides.json` (strict schema `PublicNameOverridesSchema`, `loadPublicNameOverrides(bytes, sha)`, sha **`6bd8f5ed671c3941246b84ad94df9ffbfab9b22355e6b824bd9c4dd7ade05115`**) maps `abo-B072C8Q9JB` and `abo-B072FVHP11` to **"Dalton Performance Fabric Sofa, Charcoal"** (both listings are Charcoal); the adapter (`ctx.publicNameOverrides`) applies a name only to a record of the additions bundle (`public_name_override_not_bulk`, `public_name_override_unknown`), refuses a name with a brand token (`public_name_override_branded`; the gate's `public_name_unusable` check runs on the derived name as before) and keeps `privateSourceName` as the true source title; the dry run takes `--public-name-overrides` and `--public-name-overrides-sha256`, which must equal `BulkReviewedPins.publicNameOverridesSha256` (flags without a pin: `public_name_overrides_pin_mismatch`; a pin without the flags: `public_name_overrides_missing`). The compiled pin is still `null` in `BULK_REVIEWED_PINS` and is filled in with the bundle-v3 pins.

## Totals

- **545 of 7,299 items change category** (7.5%; v1: 434, round 2 adds 111, none of them overlapping): 63 + 24 + 20 rule moves and 4 item overrides (salon mat, Red Hook bench, the two Dalton sofa models). The 111 are 86 FLOOR -> FLOOR and 25 WALL -> WALL by default mount; 2 of them also change family.
- **Default mount changes: 354 (v1) -> 353; implied mount changes of round 2: 1** (the Red Hook bench, kirlent SURFACE -> puf FLOOR; its anchor stays FLOOR, only the S2 hint text differs). All other target categories have the same default mount as their source (asserted by a test). Mount totals after: floor 5,695 / wall 909 / ceiling 129 / surface 566 (v1: 5,694 / 909 / 129 / 567). No allowed-mount widening is added; the per-item mount rules are unchanged.
- Category table (only categories that change against v1):

| category | v1 | v2 | change |
|---|---|---|---|
| calisma-koltugu | 111 | 110 | -1 |
| calisma-masasi | 156 | 149 | -7 |
| dolap | 73 | 72 | -1 |
| duvar-rafi | 82 | 57 | -25 |
| hali | 807 | 808 | +1 |
| kirlent | 287 | 286 | -1 |
| kanepe | 733 | 735 | +2 |
| kitaplik | 77 | 82 | +5 |
| koltuk | 592 | 614 | +22 |
| konsol-dresuar | 96 | 99 | +3 |
| lavabo-dolabi | 11 | 8 | -3 |
| puf | 387 | 410 | +23 |
| sandalye | 446 | 377 | -69 |
| sehpa | 385 | 386 | +1 |
| tablo | 600 | 625 | +25 |
| tabure | 336 | 358 | +22 |
| yatak | 185 | 188 | +3 |

(calisma-masasi: -8 by rules, +1 from calisma-koltugu; dolap -1 bed; kitaplik +5 = 4 + 1 from sehpa; sandalye -69 = 22 koltuk + 24 puf + 22 tabure + 1 hali; puf +23 = 24 ottomans + the Red Hook bench - the 2 Dalton sofa models; kanepe +2 = those.)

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

## Which stages the 111 items touch

- The anchor does not change for any of them (FLOOR -> FLOOR 86, WALL -> WALL 25), so **no anchor or geometry effect**: S3 (A-04) and S4 (A-01) output bytes are unchanged by construction (origin translation is the bottom-centre origin for FLOOR anchors, back-centre for WALL; the same for both categories). The one **mount** change is the Red Hook bench (SURFACE -> FLOOR default, same FLOOR anchor): the S2 rationale loses the "catalogue anchor hint SURFACE" text; the A-04 result is identical.
- What a category change does touch: S0 (new `candidates-v3.jsonl`: `slug`, `slugMapped`, `categoryRule`, `mountOverride`), the S2 contract rationale string (`{category}: {anchor} anchor`, so the S2 contract, and the S3/S4 receipts that embed it, name the old category), and everything from S5 (per-category scale, geometry and cap pools, the manifest category, the report). The 111 items are in 27 of 30 shards (0-10, 12, 14-16, 18-29); with the 476 items of round 1 all 30 shards are touched, 587 items in total.
- The builder (S5) takes the category from the candidates file and recomputes the anchor and mount from it; no consumer re-reads the S2 contract text (checked in `build-cv2-05f-manifest.py` and `stage_s2`).

### Can the round-2 moves be label-only overrides without re-running S2-S4?

**Technically yes** (the family detachment of the two Dalton items additionally needs the amended families file in the control and in the gate, see above, but no stage run). The rules produce label changes only (plus one default-mount change with the same anchor); the S3/S4 outputs of these 111 items are byte-identical whatever the category; S5 and S6 re-run anyway (S5 is minutes: 2 min 28 s for bundle-v2). The price is provenance only: the S2 contract rationale of 111 items (and the receipts that embed it) would say the old category. A strict re-run of S2-S4 (`supersede --from-stage s2`) removes that, but note that `correction_ids()` is cumulative: it takes every candidate with a `categoryRule` or `mountOverride` in the candidates file of the active control, so after rebinding to control-v3 it covers **587 items in all 30 shards** (the 476 of round 1 plus the 111 of round 2), not only the new ones; it would redo S2-S4 for all of them (about 85 minutes for 28 shards in round 1) and is not recommended.

**The tooling for a second round was missing and is now added (separate commit).** `derive_rows` refused candidates that are already corrected, and `rebind` re-derives the new candidates from the OLD candidates (control-v2: `candidates-v2.jsonl`, already corrected) and widened the old roles again (which fails on an already widened table). Now: `derive_rows(..., rederive=True)` starts from `slugMapped` when a row has one; `recategorise` takes `--source-file` and `--target-file` (an explicit source means `rederive`; without `--source-file` the source is `candidates-v1.jsonl` and an already corrected input is still refused); an unchanged widened roles file is reused instead of failing the exclusive write; `rebind` re-derives with `rederive=True` and accepts an old roles input that already is the pinned widening. For the v2-to-v3 step: `recategorise --source-file candidates-v1.jsonl --target-file candidates-v3.jsonl` (or from candidates-v2.jsonl, same bytes; tested) -> `control --candidates-file candidates-v3.jsonl --policy-file cv2-05f-policy-v3.json --control-name control-v3.json` -> `rebind`. With the Dalton detachment add to `recategorise` `--families <original abo-families.json> --families-sha256 <sha>` (writes `control-v1/abo-families-amended.json`); when the families sha is A's production pin the command also stops on any override id missing from that file (`recategorise_override_id_not_in_families`), and the operator asserts `out['families']['detached'] == ['B072C8Q9JB', 'B072FVHP11']`, put that file as `families` in the `--inputs-json` of `control`, and run the S6 dry run with `--families` = the amended file, `--public-name-overrides packages/catalog-manifest/data/public-name-overrides.json --public-name-overrides-sha256 6bd8f5ed...` (both pins compiled into the refreshed inspector). **`--roles` of `recategorise` must be the unwidened repository table** (`packages/catalog-manifest/data/category-roles.json`, with its sha), never `category-roles-widened.json`: the widening is applied from it, and a second round reuses the identical widened file.

## Recommendation

1. **Do not run a separate server re-run for round 2.** Combine round 2 with policy v3 (Task A) into one S5-only step: `recategorise` (candidates-v3 from candidates-v1 with the v2 rules) -> new control-v3 (policy v3) -> `rebind` -> `build --output-name bundle-v3` -> S6 gate. S1-S4 stay (the S1-S4 outputs depend on neither round-2 nor the policy v3). Cost: minutes of build plus the S6 gate (descriptors, inspection facts are unchanged, dry run).
2. Pins to refill after bundle-v3: `cv2-05f-tools.sha256` (changed lines `category-rules.json`, `cv2-05f-category-rules.py`, `run-cv2-05f.py`; the digest on the list file changes; the server must stage the new tool directory; `rebind` allows exactly these files), candidates-v3 sha, policy v3 sha (`974ce569...`, widths 1.32), the additions manifest sha, and `BULK_REVIEWED_PINS` in `packages/catalog-manifest/src/a09-additions.ts` (`policySha256`, `candidatesSha256`, `additionsManifestSha256`; `siblingOfSeededSha256` unchanged), then the inspector rebuild. **Also the frozen reviewed list `category-overrides-r3.json`** of the A09 gate (the `category_override_unreviewed` finding of the bundle-v2 dry run: 379 accepted additions blocked) must contain every category difference against `abo-mapped.json` (that list is a compiled pin of the inspector); round 2 adds 111 differences to it.
3. Optional strict provenance: S2-S4 for all 587 corrected items in 30 shards after `supersede` (cumulative, see above; not recommended).
4. A new owner sample is not required for round 2 itself; if wanted, a small sample of the 111 + the 44 cushions of policy v3 (about 155 items) is enough.
5. Decisions for the owner: the Dalton display name (above), the remaining candidate rules in `category-rules-r2-candidates.json` (the wall-mirror one conflicts with an accepted card), the perde wall art (research below), the other kirlent-filed furniture (12 Darian sofas, 2 executive chairs, the Joanna chair).

## Read-only research: what blocks moving the perde wall art to tablo (not implemented, owner decision open)

The mapping has **17 ABO items in perde, all pt CURTAIN, all wall art** (murals, framed prints, canvas): 14 bulk candidates and the 3 ids of `REVIEWED_ABO_CURTAIN_MODEL_IDS` (B073P1RDKL, B075HXBCKQ, B075YLTF7Q). The 14 candidates are B073P648NH, B073P5Y9TC, B073P5DMVR, B075HX4VFC, B075YLKDMG, B075HRFFQ3, B075HWJ43H, B075HXMGZB, B075YLSBHW, B075HWJ43W, B075YL2S65 (11 free) and B073P1JNWZ, B075HWTLKF, B073P1KFGS (3 siblings of those seeded ids, frozen).

What stops it, in the order it bites:

1. **The opening-category invariant** in `derive_rows` (`cv2-05f-category-rules.py`: `recategorise_opening_category` when a row moves into or out of perde) and the test that no rule may have perde in `from`/`to`. This is the one that makes `recategorise` and `rebind` refuse.
2. **The pre-quarantine is decided at select, not by the rules.** `perde` has `role = opening` in the role table and `unsupported: role_unsupported` in `bulk-mount-defaults.json`, so `select` writes `prequarantine = role_unsupported` into the candidates (all 14 are quarantined `role_unsupported` in bundle-v2). `prequarantine` is not one of the five fields `recategorise` may change, and S1, S1f and S2-S4 never ran for these 14 items (their stage entries are terminal "skipped"). Changing the category is therefore not enough: S1 to S4 would have to run for them, and `supersede` refuses `--from-stage s1`. This is a bigger obstacle than the invariant.
3. **The seed side:** for the 3 seeded ids the A-09 reviewed override file (`category-overrides-r3.json`) already says tablo ("A-09 reviewed category tablo; B maps perde"), while `selection-policy.ts` excludes exactly those 3 ids from the seed as openings (owner 2026-10-24), and `validateSelectionPolicyCandidates` throws `selection_exclusion_mismatch` if the set of selected perde records differs from those 3. So there is no live seed record to follow, but the sibling freeze (`siblingOfSeeded`) still keeps their 3 siblings in the mapped category. The importer/gate itself has no perde rule for bulk additions: a changed category only needs a reviewed override row like the other 497+ (the `category_override_unreviewed` finding), i.e. an r4 reviewed list entry.

Narrowest reviewed way, in order of size: (a) **a separate mini run** for these 14 ids: a candidates file made by `select` with an explicit id-listed override (to tablo) and their own base directory, S1-S4 and a bundle of 14, merged into the import as a second additions bundle; no change to the pinned invariant and no change to the main run; (b) in the main pipeline, an id-listed exception: an optional `fromOpening: true` on `itemOverrides` entries (strict schema, the 11 free ids with names that say Wall Art / Print / Mural), `derive_rows` accepting a perde move only for those ids and only to an `object` leaf, `prequarantine` recomputed for them, and `supersede` allowed to start at s1 for their shards; the 3 siblings need the seed-exclusion decision first (their anchors are excluded openings by owner policy). Option (b) touches four reviewed places for 11 items; (a) touches none. A rule by name/pt (pt CURTAIN plus a wall-art name) is not recommended: it would keep the invariant weaker for every future run.

## Tool and test changes in this commit (round-2 decisions)

`category-rules.json` (rules `ottoman-in-chair`, `stool-in-chair`; item overrides B08G1VJ34T to hali and B07DYJVQZZ to puf), `cv2-05f-policy-v3.json` (kirlent `maxWidthM` 1.32), `category-rules-r2-candidates.json` (ottomans and stools removed: wired), `owner-review-cards*.json` (revision note for B075X4PT4Q), `compile_rules` rejects `minWidthM`/`minDepthM` in a v1-labelled file, family detachment tooling and the TS gate/importer side (`packages/catalog-manifest`, `apps/worker`), tests (`RulesV2`, `SecondRound`, the CLI path of `recategorise --source-file`, half-widened `is_widened`, policy v3 cap noise), `cv2-05f-tools.sha256`.
