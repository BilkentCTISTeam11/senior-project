# M8-03 — Capture taxonomy, first draft

Status: **draft for review** (2026-10-11). Not a spec yet; after review it becomes the M8-03 spec ("taxonomy
constants"). Sources: [M8-00-plan.md](M8-00-plan.md) (decisions 2, 3, 12, 14, "Taxonomy candidates"),
[M8-research-report.md](M8-research-report.md) §5, `RoomCaptureSerializer.swift`, `categoryLabel.ts`,
`seed/catalog.json` + `CATEGORY_NAME_EN`, `schema.prisma`, `origin/feature/editor` scene-schema, M8-01a class map.

**Goal (decision 3):** a scanned item and a vendor product of the same kind are interchangeable in the editor, so
RoomPlan, the detector, the catalogue and the proxy templates must speak one canonical key per kind. The owner wants
to cover essentially all furniture, lighting, doors/windows, flooring, paint and decor in the long run, so keys are
hierarchical and variation goes into attributes, not new classes.

---

## 1. Design rules

### 1.1 Keys
- **Format:** `domain.kind`, at most one more level (`surfaces.floor.wood`); ASCII, lower snake_case, English.
- **Generic fallbacks:** every prefix is a valid key (`storage` = "some storage"), so the pipeline never has to
  guess a leaf it is unsure of.
- **Stability:** never renamed or reused; retired keys get `deprecated` + `replacedBy`; stored documents keep their
  key and are mapped on read.
- **A new key only when** (else an attribute): (1) the Turkish market shops it as a separate category (köşe koltuk ≠
  kanepe; havlupan ≠ petek); (2) its anchor or kind differs; (3) it needs a different proxy shape family.
- **Turkish first-class:** each key has required `nameTr` and `nameEn` plus `synonymsTr` for search and the retype
  picker (`climate.radiator`: petek, kalorifer, radyatör). Diacritics live in names, never in keys or slugs.

### 1.2 Kinds
The middle kind is `FIXED` (roles: fixture, structure, opening) to avoid clashing with the Prisma enum `FixtureType`,
which only describes light behaviour (Q1).

| Kind | Code | Meaning | Replace with a vendor product? | Editor representation |
|---|---|---|---|---|
| `PLACED` | P | Movable item (furniture, appliance, decor) | Yes, a product with the same key | `capturedObjects` + proxy template |
| `FIXED`/fixture | FX | Built-in equipment (kitchen units, radiator, combi boiler, AC indoor unit, sanitaryware) | Yes, if a category maps to the key | `capturedObjects` (anchor-aware) + proxy |
| `FIXED`/structure | ST | Building part (column, interior wall, bulkhead, beam, stairs, skirting) | No; only its finish changes | `structures`, `ceilingAreas`, `ceilingFrame`, `raisedAreas`, `baseboard` |
| `FIXED`/opening | OP | Door, window, open passage | Yes, if doors/windows become products (Q4) | `openings` + `OpeningFinish` |
| `SURFACE` | SU | Floor, wall or ceiling material | Yes, if materials become products (Q4) | `floor`, `walls`, `ceiling` material refs |

### 1.3 Anchor, fixtureType, attributes
- **Anchor** = `AnchorType`: FLOOR (F), WALL (W), CEILING (C), SURFACE (S, on another item). A key has a default
  plus allowed anchors (`decor.mirror`: W, F). A linked category's `CategoryPlacementRule.defaultAnchor` must be
  allowed for its key (A11 flags a mismatch).
- **fixtureType** only for `lighting.*`, existing enum (CHANDELIER, PENDANT, SPOT, LED_STRIP, FLOOR_LAMP,
  TABLE_LAMP, SCONCE). `lighting.ceiling` has none today (Q7).
- **Common attributes** (optional; English enum values, Turkish labels via i18n): `style` (modern, classic,
  scandinavian, industrial, rustic, bohemian, minimal, art_deco, ottoman); `material` (wood, metal, glass, fabric,
  leather, marble, stone, ceramic, plastic, rattan, concrete); `colour` (hex from on-device sampling, decision 9,
  plus nearest palette name); `size` (box in metres, plus a market band: bed single/double/queen/king, sofa
  `seats`); `shape` (rectangular, square, round, oval, l_shaped, u_shaped, irregular).
- **Key-specific attributes** are listed under each table as `attr:`.
- **Captured-item record (M8-05, additive):** `category` = key, `attributes` = string map, `rawCategory` =
  RoomPlan's label. v1 documents (`sofa`, `storage`, …) stay valid via `toCaptureKey(category, attributes)`.

---

## 2. Keys

**Legend.** RoomPlan: `category/attribute`. Detector labels: O = Objects365, L = LVIS, OI = Open Images V7; `?` =
believed to exist, verify against the official label files in M8-09. Seed slug: from `seed/catalog.json`; `*` = named
in `CATEGORY_NAME_EN` but absent from the seed. Proxy: y = `ProxyMeshTemplate` needed; n = box or nothing; par =
parametric editor geometry or material.

### Seating and tables (oturma, masa ve sehpa)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `seating` | Oturma elemanı | Seating (generic) | P | F | — | — | oturma-grubu | y |
| `seating.sofa` | Kanepe (ikili/üçlü koltuk) | Sofa | P | F | sofa/rectangular, sofa/unidentified | O Couch · L sofa · OI Couch | kanepe | y |
| `seating.corner_sofa` | Köşe koltuk | Corner sofa | P | F | sofa/lShaped, sofa/lShapedExtension | (as sofa + L-shape box) | — | y |
| `seating.sofa_bed` | Çekyat / yataklı kanepe | Sofa bed | P | F | sofa/* (user retype) | OI Sofa bed | — | y |
| `seating.armchair` | Tekli koltuk | Armchair | P | F | sofa/singleSeat | L armchair | koltuk | y |
| `seating.lounge_chair` | Berjer | Lounge chair | P | F | chair/* + arm existing, w > 0.65 m | L armchair | berjer | y |
| `seating.recliner` | Dinlenme koltuğu | Recliner | P | F | — | L recliner | — | y |
| `seating.chair` | Sandalye | Chair | P | F | chair/dining, chair/unidentified | O Chair · L chair · OI Chair | sandalye | y |
| `seating.stool` | Tabure | Stool | P | F | chair/stool (seat < 0.6 m) | O Stool · L stool · OI Stool | — | y |
| `seating.bar_stool` | Bar taburesi | Bar stool | P | F | chair/stool (seat ≥ 0.6 m) | O Stool · L stool | — | y |
| `seating.pouf` | Puf | Pouf / ottoman | P | F | — | L ottoman | — | y |
| `seating.bench` | Bank / bench | Bench | P | F | — | O Bench · L bench · OI Bench | — | y |
| `tables` | Masa | Table (generic) | P | F | table/unidentified | L table · OI Table | masa-sandalye | y |
| `tables.dining` | Yemek masası | Dining table | P | F | table/dining | O Dining Table · L dining_table · OI Kitchen & dining room table | yemek-masasi | y |
| `tables.coffee` | Orta sehpa | Coffee table | P | F | table/coffee | O Coffee Table · L coffee_table · OI Coffee table | sehpa | y |
| `tables.side` | Yan sehpa | Side table | P | F | table/* small (§3.2) | O Side Table | — | y |
| `tables.console` | Dresuar / konsol masa | Console table | P | F | table/* narrow (d < 0.45 m, wall) | — | — | y |
| `tables.bar` | Bar masası | Bar table | P | F | table/* (h ≥ 0.95 m) | — | — | y |

attr: `shape` from `tableShapeType` (rectangular → rectangular, circularElliptic → round/oval, lShaped → l_shaped),
`extendable`, `seats`.

### Storage and beds (depolama, yatak odası)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `storage` | Depolama | Storage (generic) | P | F | storage/(none) | O Cabinet/shelf | depolama | y |
| `storage.cabinet` | Dolap | Cabinet | P | F | storage/cabinet | L cabinet · OI Cabinetry | — | y |
| `storage.shelf` | Raf / açık raf | Shelving unit | P | F | storage/shelf | L shelf · OI Shelf | — | y |
| `storage.wall_shelf` | Duvar rafı | Wall shelf | P | W | storage/shelf, wall-attached, thin (§3.2) | L shelf | — | y |
| `storage.bookcase` | Kitaplık | Bookcase | P | F | storage/shelf (h ≥ 1.2 m) | L bookcase · OI Bookcase | kitaplik | y |
| `storage.tv_unit` | TV ünitesi | TV unit | P | F | storage/* below a television (§3.2) | (O Cabinet/shelf; no direct label) | — | y |
| `storage.wall_unit` | Duvar ünitesi / TV duvar ünitesi | Wall unit | P | F/W | storage/* tall, behind a TV | — | — | y |
| `storage.sideboard` | Konsol / büfe | Sideboard | P | F | storage/cabinet, living, long and low | — | — | y |
| `storage.display_cabinet` | Vitrin | Display cabinet | P | F | storage/cabinet (user retype) | — | — | y |
| `storage.chest_of_drawers` | Şifonyer | Chest of drawers | P | F | storage/cabinet, bedroom, h 0.6–1.0 m | L chest_of_drawers_(furniture) · OI Chest of drawers | — | y |
| `storage.wardrobe` | Gardırop | Wardrobe | P | F | storage/cabinet, h ≥ 1.8 m, d ≥ 0.5 m, not kitchen | L wardrobe | gardirop | y |
| `storage.built_in_wardrobe` | Gömme dolap | Built-in wardrobe | FX | F | as wardrobe + wall-to-wall or touching ceiling | — | — | y |
| `beds.bed` | Karyola / yatak | Bed | P | F | bed | O Bed · L bed · OI Bed | yatak | y |
| `beds.base` | Baza | Storage bed base | P | F | bed (user retype) | — | — | y |
| `beds.headboard` | Başlık | Headboard | P | W | — | — | — | y |
| `beds.nightstand` | Komodin | Nightstand | P | F | storage/* next to bed (§3.2) | O Nightstand · OI Nightstand | komodin | y |
| `beds.dressing_table` | Makyaj masası | Dressing table | P | F | table/* in bedroom + mirror (user) | — | — | y |

attr: `size` band from width (< 1.2 m single, 1.2–1.5 m double, 1.5–1.7 m queen, > 1.7 m king).

### Kitchen built-ins and appliances (mutfak, beyaz eşya)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `kitchen.base_cabinet` | Alt dolap | Base cabinet run | FX | F | storage/cabinet, kitchen, h 0.8–0.95 m | OI Countertop (top) | — | y |
| `kitchen.wall_cabinet` | Üst dolap | Wall cabinet run | FX | W | storage/cabinet, kitchen, bottom 1.3–1.7 m | — | — | y |
| `kitchen.tall_cabinet` | Boy dolabı | Tall cabinet | FX | F | storage/cabinet, kitchen, h ≥ 1.8 m | — | — | y |
| `kitchen.island` | Mutfak adası | Kitchen island | FX | F | storage/cabinet, kitchen, free-standing (no wall ≤ 0.1 m) | — | — | y |
| `kitchen.countertop` | Tezgah | Countertop | FX | S | derived from base cabinet tops | OI Countertop | — | par |
| `kitchen.sink` | Evye | Kitchen sink | FX | S | sink + section kitchen | O Sink · L sink · OI Sink | — | y |
| `kitchen.bar_counter` | Bar tezgahı | Breakfast bar | FX | F | table/* h ≥ 0.95 m attached to a cabinet run | — | — | y |
| `appliances` | Ev aleti | Appliance (generic) | P | F | — | OI Kitchen appliance | — | n |
| `appliances.refrigerator` | Buzdolabı | Refrigerator | P | F | refrigerator | O Refrigerator · L refrigerator · OI Refrigerator | — | y |
| `appliances.freezer` | Derin dondurucu | Freezer | P | F | refrigerator (user retype) | — | — | y |
| `appliances.oven` | Fırın (ankastre/solo) | Oven | P | F/W | oven | O Oven · L oven · OI Oven | — | y |
| `appliances.range` | Fırınlı ocak | Freestanding cooker | P | F | stove, floor-standing h 0.8–0.95 m | L stove · OI Gas stove | — | y |
| `appliances.hob` | Ocak (set üstü) | Hob / cooktop | P | S | stove, thin, on a counter | O Gas stove · L stove · OI Gas stove | — | y |
| `appliances.range_hood` | Davlumbaz / aspiratör | Range hood | P | W | — | — (spike: no direct label) | — | y |
| `appliances.dishwasher` | Bulaşık makinesi | Dishwasher | P | F | dishwasher | O Dishwasher · L dishwasher | — | y |
| `appliances.microwave` | Mikrodalga fırın | Microwave | P | S/W | — | O Microwave · L microwave_oven · OI Microwave oven | — | y |
| `appliances.washing_machine` | Çamaşır makinesi | Washing machine | P | F | washerdryer (lower or single) | O Washing Machine/Drying Machine · L automatic_washer · OI Washing machine | — | y |
| `appliances.dryer` | Kurutma makinesi | Tumble dryer | P | F/S | washerdryer (upper when stacked) | O Washing Machine/Drying Machine (L: none) | — | y |
| `appliances.small` | Küçük ev aleti | Small appliance (kettle, coffee machine) | P | S | — | L coffee_maker? · OI Coffeemaker, Kettle | — | n |

attr: `mount`: built_in/freestanding (oven, dishwasher, refrigerator, microwave); `refrigerator.type`: single_door/combi/side_by_side/french_door; `fuel`: gas/electric/induction (hob, range).

### Climate and utilities (iklimlendirme ve tesisat)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `climate.air_conditioner` | Klima (iç ünite) | Air conditioner | FX | W/C/F | — | O Air Conditioner · L air_conditioner | — | y |
| `climate.ac_outdoor_unit` | Klima dış ünitesi | AC outdoor unit | FX | F/W | — | — | — | y |
| `climate.radiator` | Petek / kalorifer | Radiator | FX | W | — | O Radiator · L radiator | — | y |
| `climate.combi_boiler` | Kombi | Combi boiler | FX | W | — (often `storage`, see §3.2) | — | — | y |
| `climate.water_heater` | Termosifon / şofben | Water heater | FX | W | — | L water_heater | — | y |
| `climate.fireplace` | Şömine | Fireplace | FX | F/W | fireplace | OI Fireplace | — | y |
| `climate.heater` | Elektrikli ısıtıcı | Space heater | P | F | — | L heater | — | y |
| `climate.fan` | Vantilatör | Fan | P | F | — | O Fan · L fan · OI Mechanical fan | — | y |
| `climate.ceiling_fan` | Tavan vantilatörü | Ceiling fan | FX | C | — | OI Ceiling fan (L: none) | — | y |
| `utilities.water_dispenser` | Su sebili | Water dispenser | P | F | — | L water_cooler? (spike: none) | — | y |
| `utilities.cable_trunking` | Kablo kanalı | Cable trunking | ST | W | — | — | — | par |
| `utilities.duct_box` | Tesisat kutusu / şaft | Boxed pipes / service shaft | ST | F | storage tall + thin in a corner | — | — | par |

attr: `climate.air_conditioner.type`: wall_split/floor/cassette/ducted/portable; `climate.radiator.type`: panel/column/designer; `climate.water_heater.type`: tank/instant.

### Lighting (aydınlatma)
| Key | TR | EN | Kind | Anchor | fixtureType | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `lighting` | Aydınlatma | Light (generic) | P | C/W/F/S | NONE | O Lamp · L lamp · OI Lamp | aydinlatma | y |
| `lighting.chandelier` | Avize | Chandelier | P | C | CHANDELIER | L chandelier · OI Chandelier | avize-sarkit | y |
| `lighting.pendant` | Sarkıt | Pendant | P | C | PENDANT | L lamp, lampshade | avize-sarkit | y |
| `lighting.ceiling` | Plafonyer | Flush ceiling light | P | C | (none, Q7) | L lamp? | — | y |
| `lighting.spotlight` | Spot / gömme spot | Recessed spotlight | FX | C | SPOT | L spotlight, lightbulb · OI Light bulb | spot* | n |
| `lighting.track` | Ray spot | Track light | P | C | SPOT | L spotlight | spot* | y |
| `lighting.led_strip` | LED şerit | LED strip | FX | C/W | LED_STRIP | — | led-serit* | par |
| `lighting.floor_lamp` | Lambader | Floor lamp | P | F | FLOOR_LAMP | L lamp | lambader | y |
| `lighting.table_lamp` | Masa lambası / abajur | Table lamp | P | S | TABLE_LAMP | L table_lamp?, lampshade | masa-lambasi | y |
| `lighting.wall_sconce` | Aplik | Wall sconce | P | W | SCONCE | L lamp | duvar-aplik | y |

RoomPlan has no lights: all come from the detector, anchored by the surface hit (research report §5).

### Bathroom (banyo)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `bathroom.toilet` | Klozet | Toilet | FX | F/W | toilet | O Toilet · L toilet · OI Toilet | — | y |
| `bathroom.basin` | Lavabo | Washbasin | FX | W/S | sink + section bathroom | O Sink · L sink · OI Sink | — | y |
| `bathroom.vanity_unit` | Lavabo dolabı | Vanity unit | FX | F/W | storage/cabinet under a bathroom sink | OI Bathroom cabinet? | — | y |
| `bathroom.mirror_cabinet` | Aynalı dolap | Mirror cabinet | FX | W | storage/cabinet above a basin | — | — | y |
| `bathroom.tall_cabinet` | Banyo boy dolabı | Bathroom tall cabinet | P | F | storage/* in bathroom, h ≥ 1.5 m | — | — | y |
| `bathroom.bathtub` | Küvet | Bathtub | FX | F | bathtub | O Bathtub · L bathtub · OI Bathtub | — | y |
| `bathroom.shower_tray` | Duş teknesi | Shower tray | FX | F | bathtub, h < 0.2 m | OI Shower? | — | y |
| `bathroom.shower_enclosure` | Duşakabin | Shower enclosure | FX | F | — (glass rule, §3.3) | — | — | y |
| `bathroom.shower_set` | Duş seti / tepe duşu | Shower set | FX | W | — | L shower_head | — | n |
| `bathroom.towel_rail` | Havlupan | Towel radiator | FX | W | — | L towel_rack · O Radiator | — | y |
| `bathroom.faucet` | Batarya | Faucet | FX | S/W | — | O Faucet · L faucet · OI Tap | — | n |

### Textiles and window treatments (tekstil ve perde)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `textiles.curtain` | Perde (fon/tül) | Curtain | P | W/C | — | L curtain · OI Curtain (O: none) | perde* | par |
| `textiles.blind` | Stor / jaluzi / zebra | Blind | P | W | — | OI Window blind | — | par |
| `textiles.curtain_rod` | Korniş / perde rayı | Curtain rod / track | FX | W/C | — | — | — | par |
| `textiles.rug` | Halı | Rug | P | F | — | O Carpet (ambiguous) · L: none · OI Carpet? | hali | par |
| `textiles.runner` | Yolluk | Runner | P | F | — | — | — | par |
| `textiles.cushion` | Kırlent | Cushion | P | S | — | O Pillow · L cushion, pillow · OI Pillow | — | n |
| `textiles.throw` | Battaniye / şal | Throw | P | S | — | L blanket | — | n |

attr: `textiles.curtain.type` sheer/drape/blackout; `textiles.blind.type` roller/venetian/zebra/roman. A curtain's
box comes from the window it covers; curtains, rugs and runners are parametric.

### Decor and electronics (dekorasyon, elektronik)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `decor` | Dekor objesi | Decor (generic) | P | S | — | — | dekorasyon | n |
| `decor.wall_art` | Tablo | Wall art | P | W | — | O Picture/Frame · L painting, poster · OI Picture frame | tablo | par |
| `decor.mirror` | Ayna | Mirror | P | W/F | — (behind-wall rule, §3.3) | O Mirror · L mirror · OI Mirror | ayna | par |
| `decor.plant` | Bitki / saksı | Plant | P | F/S | — | O Potted Plant · L flowerpot · OI Houseplant, Flowerpot | — | y |
| `decor.vase` | Vazo / sürahi | Vase / jug | P | S/F | — | O Vase · L vase · OI Vase | — | y |
| `decor.clock` | Duvar saati | Wall clock | P | W | — | O Clock · L wall_clock · OI Wall clock? | — | par |
| `decor.sculpture` | Biblo / heykel | Sculpture / ornament | P | S/F | — | L statue_(sculpture) · OI Sculpture | — | y |
| `decor.candle` | Mum / şamdan | Candle / holder | P | S | — | O Candle · L candle, candle_holder · OI Candle | — | n |
| `decor.room_divider` | Paravan | Room divider | P | F | — | — | — | y |
| `electronics.television` | Televizyon | Television | P | W/S | television | O Monitor/TV · L television_set · OI Television | — | par |
| `electronics.speaker` | Hoparlör / soundbar | Speaker | P | F/S | — | O Speaker · L speaker_(stereo_equipment) · OI Loudspeaker? | — | n |
| `electronics.computer` | Bilgisayar / monitör | Computer / monitor | P | S | — | O Monitor/TV, Laptop · L laptop_computer · OI Computer monitor | — | n |
| `electronics.projector` | Projeksiyon | Projector | P | C/S | — | O Projector? · L projector | — | n |

attr: `decor.mirror.mount` wall/floor; `decor.plant.artificial`; `decor.wall_art.kind` painting/print/poster;
`electronics.television.mounted` (bottom > 0.5 m and depth < 0.12 m), `diagonal`.

### Entrance, kids, office (antre, çocuk odası, çalışma)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `entrance.coat_rack` | Portmanto / askılık | Coat rack | P | F/W | — | L coatrack | — | y |
| `entrance.shoe_cabinet` | Ayakkabılık | Shoe cabinet | P | F | storage/* near the entrance door (§3.2, ask) | — | — | y |
| `entrance.hall_unit` | Vestiyer | Hall unit | P | F | storage/* tall near the entrance door | — | — | y |
| `entrance.doormat` | Paspas | Doormat | P | F | — | L doormat | — | par |
| `entrance.intercom` | Diafon | Intercom panel | FX | W | — | — | — | n |
| `kids.bed` | Çocuk / genç karyolası | Kids bed | P | F | bed (w < 1.0 m, user retype) | L bed | — | y |
| `kids.bunk_bed` | Ranza | Bunk bed | P | F | bed (h ≥ 1.3 m) | L bunk_bed | — | y |
| `kids.crib` | Beşik / bebek karyolası | Crib | P | F | bed (w < 0.8 m) | L crib · OI Infant bed | — | y |
| `kids.changing_unit` | Alt değiştirme ünitesi | Changing unit | P | F | storage/cabinet (user retype) | — | — | y |
| `office.desk` | Çalışma masası | Desk | P | F | table/* next to a swivel chair, or against a wall with a monitor | O Desk · L desk · OI Desk | — | y |
| `office.chair` | Çalışma koltuğu | Office chair | P | F | chair/swivel, chairLegType/star | L chair | — | y |
| `office.filing_cabinet` | Keson / dosya dolabı | Filing cabinet | P | F | storage/cabinet under a desk | OI Filing cabinet | — | y |

### Outdoor and balcony (balkon ve bahçe)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `outdoor.seating` | Balkon / bahçe oturma grubu | Outdoor seating | P | F | sofa/chair on a balcony (user) | — | — | y |
| `outdoor.table` | Balkon masası | Outdoor table | P | F | table (user) | — | — | y |
| `outdoor.lounger` | Şezlong | Sun lounger | P | F | — | L deck_chair? | — | y |
| `outdoor.awning` | Tente | Awning | FX | W | — | — | — | par |
| `outdoor.drying_rack` | Çamaşır kurutmalık | Clothes drying rack | P | F | — | — | — | y |
| `outdoor.barbecue` | Mangal / barbekü | Barbecue | P | F | — | — | — | y |
| `outdoor.light` | Dış mekân aydınlatma | Outdoor light | P | W/F | — | L lamp | — | y |

Balconies are outside RoomPlan's single room: products and "my items" (P3) only, until multi-room capture.

### Structure (yapı elemanları)
| Key | TR | EN | Kind | Anchor | RoomPlan | Editor model | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `structure.wall` | İç duvar / duvar parçası | Interior wall / wall stub | ST | F | walls (interior, not on the floor outline) | `structures` WALL (RECT) | yapi-elemanlari* | par |
| `structure.half_wall` | Yarım duvar / parapet | Half-height wall | ST | F | walls, height < 0.8 × ceiling | none yet (no height on `RoomStructure`, Q5) | — | par |
| `structure.column` | Kolon | Column | ST | F | storage/* floor-to-ceiling, small square or round footprint | `structures` COLUMN (RECT/ROUND) | — | par |
| `structure.beam` | Kiriş | Beam | ST | C | — (ceiling mesh, M8-15) | `ceilingAreas` (long and narrow) | — | par |
| `structure.bulkhead` | Asma tavan kutusu / soffit | Bulkhead | ST | C | storage thin + top touching ceiling (§3.2) | `ceilingAreas` | — | par |
| `structure.tray_ceiling_step` | Asma tavan basamağı | Tray-ceiling step | ST | C | — (ceiling mesh, M8-15) | `ceilingFrame` | — | par |
| `structure.skirting` | Süpürgelik | Skirting board | ST | W | — (image only) | `baseboard` (height, thickness) | — | par |
| `structure.cornice` | Kartonpiyer | Cornice | ST | W/C | — | none yet (team) | — | par |
| `structure.niche` | Duvar nişi | Wall niche | ST | W | — (wall stubs either side) | none yet; approximated by two WALL stubs | — | par |
| `structure.stairs` | Merdiven | Stairs | ST | F | stairs (h ≥ 0.6 m) | none yet (P3 stair voids) | — | y |
| `structure.step` | Basamak / seviye farkı | Floor step | ST | F | stairs (h < 0.6 m) | `raisedAreas` (M8-11) | — | par |
| `structure.raised_floor` | Yükseltilmiş zemin / podest | Raised floor | ST | F | derived from steps + floors | `raisedAreas` | — | par |
| `structure.railing` | Korkuluk | Railing | ST | F | — | none yet | — | y |

attr: `structure.column.shape` rect/round (from the footprint); `structure.wall.role` partition/stub/chimney_breast;
`thickness`.

### Openings (kapı ve pencere)
| Key | TR | EN | Kind | Anchor | RoomPlan | Detector labels | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `openings.door` | İç kapı | Interior door | OP | W | doors | OI Door | kapi* | par |
| `openings.entrance_door` | Çelik kapı / dış kapı | Entrance (steel) door | OP | W | doors (user marks it) | OI Door | kapi* | par |
| `openings.glass_door` | Cam kapı | Glass door | OP | W | doors + behind-wall rule (§3.3) | (spike: none) | — | par |
| `openings.sliding_door` | Sürme kapı | Sliding door | OP | W | doors (user) | — | — | par |
| `openings.balcony_door` | Balkon kapısı | Balcony door | OP | W | windows with sill ≈ 0 and h > 1.9 m, or doors | OI Door, Window | — | par |
| `openings.window` | Pencere | Window | OP | W | windows | OI Window | pencere* | par |
| `openings.roof_window` | Çatı penceresi | Roof window | OP | C | — | — | — | par |
| `openings.opening` | Kapısız geçiş / kemer | Open passage | OP | W | openings | — | — | par |
| `openings.shutter` | Panjur | Roller shutter | FX | W | — | — | — | par |
| `openings.window_sill` | Denizlik | Window sill | FX | W | derived from windows | — | — | par |

attr: `leaves`: single/double (maps to `OpeningStyle` DOUBLE); `style`: FLAT/PANEL/GLAZED/GRID/TRANSOM (the `OpeningStyle` enum); `swing`: `SwingDirection`; `window.type`: casement/tilt_turn/sliding/fixed; `frame_included`: true when the owner measured with the frame (decision 4).

`OpeningType` (DOOR/WINDOW/OPENING) stays the geometry type; the key refines it.

### Surfaces (zemin, duvar, tavan)
| Key | TR | EN | Kind | Anchor | Source | Editor model | Seed slug | Proxy |
|---|---|---|---|---|---|---|---|---|
| `surfaces.floor.wood` | Parke (laminat/lamine/masif) | Wood floor | SU | F | average colour (M8-08) | `floor` MaterialRef | — | par |
| `surfaces.floor.tile` | Seramik / porselen zemin | Floor tile | SU | F | colour; `sections` kitchen/bathroom hint | `floor` | — | par |
| `surfaces.floor.stone` | Mermer / doğal taş | Stone floor | SU | F | colour | `floor` | — | par |
| `surfaces.floor.vinyl` | Vinil / SPC | Vinyl floor | SU | F | colour | `floor` | — | par |
| `surfaces.floor.carpet` | Duvardan duvara halı | Fitted carpet | SU | F | O Carpet covering most of the floor | `floor` | — | par |
| `surfaces.wall.paint` | Duvar boyası | Wall paint | SU | W | colour per wall | `walls` / `defaultWall` | — | par |
| `surfaces.wall.wallpaper` | Duvar kağıdı | Wallpaper | SU | W | — (texture milestone) | `walls` | duvar-kagidi* | par |
| `surfaces.wall.tile` | Duvar seramiği / fayans | Wall tile | SU | W | colour; bathroom/kitchen sections | `walls` | — | par |
| `surfaces.wall.panel` | Duvar paneli / lambri | Wall panelling | SU | W | — | `walls` | — | par |
| `surfaces.wall.stone` | Taş / tuğla kaplama | Stone or brick cladding | SU | W | — | `walls` | — | par |
| `surfaces.ceiling.paint` | Tavan boyası | Ceiling paint | SU | C | colour | `ceiling` | — | par |

**Count:** about 160 keys, about 20 of them generic or domain-level. Backsplash and countertop finishes are a
`zone` attribute of `surfaces.wall.tile` / `kitchen.countertop`, not keys.

---

## 3. Mapping rules

### 3.1 Order of resolution (on device: normalizer → `toCaptureKey`)
1. **RoomPlan category + attribute** → base key (§3.2).
2. **Context rules** (§3.2) refine it using `sections` (CaptureResult v2), neighbours (above/below/next to), ceiling
   height and wall contact.
3. **Detector fusion** (M8-09) refines a key only if the 3D boxes overlap (IoU ≥ 0.5), the anchor is the same, and
   the detector key is a descendant of the RoomPlan key or on the override list (`storage` → refrigerator,
   dishwasher, washing_machine, combi_boiler, tv_unit; `tables` → `office.desk`). Detections with no RoomPlan box
   become new items (all lighting, decor, textiles; AC, radiator, hood).
4. **The user** (M8-06 retype) always wins. The picker offers siblings and the parent first, then all keys with the
   same anchor.
5. **The room-capture worker** (M8-17) re-runs §3.2 as checks; disagreements go to `needsUser[]`, never silent
   changes.

Every refinement records `rawCategory`, the rule id and confidence.

### 3.2 RoomPlan base keys and context rules
| RoomPlan | Base key | Context rules (first match wins) |
|---|---|---|
| sofa / rectangular, unidentified · lShaped, lShapedExtension · singleSeat | `seating.sofa` · `seating.corner_sofa` · `seating.armchair` | — |
| chair / dining, unidentified | `seating.chair` | arm existing and w > 0.65 m → `seating.lounge_chair` |
| chair / stool | `seating.stool` | seat ≥ 0.6 m → `seating.bar_stool` |
| chair / swivel or chairLegType star | `office.chair` | — |
| table / dining, coffee | `tables.dining`, `tables.coffee` | — |
| table / unidentified | `tables` | the first that fits: h < 0.55 m and w ≥ 0.6 m → `tables.coffee`; w < 0.6 m and h ≤ 0.75 m → `tables.side`; d < 0.45 m against a wall → `tables.console`; h ≥ 0.95 m → `tables.bar`; swivel chair within 0.6 m → `office.desk`; h 0.7–0.8 m and w ≥ 0.8 m → `tables.dining` |
| storage / cabinet, shelf, none | `storage.cabinet` / `storage.shelf` / `storage` | see the storage rules below |
| bed | `beds.bed` | h ≥ 1.3 m → `kids.bunk_bed`; w < 0.8 m → `kids.crib` (suggest only) |
| stove | `appliances.hob` | floor-standing with h 0.8–0.95 m → `appliances.range` |
| oven | `appliances.oven` | bottom > 0.3 m → attr `mount=built_in` |
| refrigerator / dishwasher | `appliances.refrigerator` / `appliances.dishwasher` | — |
| washerdryer | `appliances.washing_machine` | stacked on another washerdryer → `appliances.dryer` |
| sink | `kitchen.sink` | section bathroom, or within 2 m of a toilet → `bathroom.basin` |
| toilet / bathtub | `bathroom.toilet` / `bathroom.bathtub` | bathtub h < 0.2 m → `bathroom.shower_tray` |
| fireplace | `climate.fireplace` | — |
| television | `electronics.television` | the `mounted` attribute rule (§2) |
| stairs | `structure.stairs` | h < 0.6 m → `structure.step` (proposes a level change, M8-11) |
| walls (interior) | `structure.wall` | h < 0.8 × ceiling → `structure.half_wall` |
| doors / windows / openings | `openings.door` / `openings.window` / `openings.opening` | window with sill ≤ 0.1 m and h > 1.9 m → `openings.balcony_door` (suggest); behind-wall rule → `openings.glass_door` |
| unknown | `unknown` (kept, shown as raw) | — |

**Storage rules** (the most ambiguous class; field test 1 showed TV units, fridges and bulkheads all as storage).
Applied in this order:

| # | Condition | Key |
|---|---|---|
| S1 | **Below a television:** TV box over the storage top with ≥ 50 % footprint overlap and a vertical gap < 0.15 m, or a wall-mounted TV centred within 1.0 m above it on the same wall | `storage.tv_unit` |
| S2 | **Thin, high, touching the ceiling:** top within 0.10 m of the ceiling, h ≤ 0.6 m, bottom ≥ 1.6 m, touching a wall | `structure.bulkhead` → `ceilingAreas` |
| S3 | Floor to ceiling (both within 0.10 m), footprint ≤ 0.6 × 0.6 m, not touching a cabinet run | `structure.column` (suggest) |
| S4 | Floor to ceiling, thin (d ≤ 0.35 m) in a corner, footprint < 0.5 m wide | `utilities.duct_box` (suggest) |
| S5 | Wall-hung box 0.4–0.5 × 0.3 × 0.7 m at bottom 1.2–1.8 m, not in a cabinet run | `climate.combi_boiler` (suggest; the detector confirms) |
| S6 | Section kitchen (or adjacent to a sink, hob or dishwasher), h 0.8–0.95 m, d 0.5–0.7 m | `kitchen.base_cabinet` (`kitchen.island` if it touches no wall) |
| S7 | Section kitchen, bottom 1.3–1.7 m, d 0.3–0.4 m | `kitchen.wall_cabinet` |
| S8 | Section kitchen, h ≥ 1.8 m | `kitchen.tall_cabinet` |
| S9 | h ≥ 1.8 m, d ≥ 0.5 m | `storage.wardrobe` (`storage.built_in_wardrobe` if wall-to-wall or touching the ceiling) |
| S10 | Within 0.3 m of a bed side, h < 0.75 m, w < 0.7 m | `beds.nightstand` |
| S11 | Section bathroom: under a basin → `bathroom.vanity_unit`; above a basin → `bathroom.mirror_cabinet`; h ≥ 1.5 m → `bathroom.tall_cabinet` | as stated |
| S12 | Within 1.5 m of the entrance door, h ≤ 1.2 m | `entrance.shoe_cabinet` (suggest, low confidence) |
| S13 | storage/shelf: wall-attached with h < 0.4 m and bottom > 0.5 m → `storage.wall_shelf`; floor-standing with h ≥ 1.2 m → `storage.bookcase` | as stated |
| S14 | storage/cabinet in a bedroom with h 0.6–1.0 m and w > 0.8 m → `storage.chest_of_drawers`; in a living room with h 0.6–0.95 m, w ≥ 1.2 m and d ≤ 0.5 m → `storage.sideboard` | as stated |
| S15 | Otherwise | `storage.cabinet` / `storage.shelf` / `storage` |

"Suggest" means the item gets the key with `confidence: low`, and the review screen asks for confirmation (M8-06).
The thresholds are starting values to be tuned on field scans, like M7-06c.

### 3.3 Detector-only rules
- **Generic `Lamp`** (Objects365 has one label for all lights), by anchor and size: ceiling → `lighting.chandelier`
  if ≥ 0.4 m wide or multi-arm, else `lighting.pendant` if it hangs > 0.25 m, else `lighting.ceiling`; floor with
  h > 1.2 m → `lighting.floor_lamp`; on an item → `lighting.table_lamp`; wall → `lighting.wall_sconce`.
- **Mirror/glass** (research report §5): LiDAR points behind the wall plane in a rectangle → `decor.mirror` (mirror
  detection or sill > 0.3 m), `openings.glass_door` (h > 1.9 m, bottom ≈ 0, on a door) or
  `bathroom.shower_enclosure` (bathroom).
- **`Washing Machine/Drying Machine`** → washing_machine; dryer when stacked. **`Monitor/TV`** → television if
  diagonal > 0.8 m, wall-mounted or above a tv_unit; else `electronics.computer`. **`Carpet`** → `textiles.rug` if
  bounded; `surfaces.floor.carpet` if > 80 % of the floor. **`Radiator`** → `bathroom.towel_rail` in a bathroom with
  h > w; else `climate.radiator`.
- **Spike aliases** (M8-01a → canonical): `hob` → `appliances.hob`; `range_hood` → `appliances.range_hood`;
  `painting_frame` → `decor.wall_art`; `potted_plant` → `decor.plant`; `pendant_light` → `lighting.pendant`;
  `recessed_spot`/`spotlight` → `lighting.spotlight`; `tv_unit` → `storage.tv_unit`; `water_dispenser` →
  `utilities.water_dispenser` (the spike's "appliances" super-class stays for metrics). Others: same last segment.

---

## 4. Catalogue linking

### 4.1 Where the list lives
- **Code registry (proposal):** a pure module (`packages/capture-taxonomy` or inside `scene-schema`, Q2) exporting
  per key: `nameTr`, `nameEn`, `synonymsTr`, `kind`, `role`, `defaultAnchor`, `allowedAnchors`, `fixtureType`, a zod
  attribute schema, `proxy`, `aliases`, `deprecated`/`replacedBy`. Mobile (offline), API, worker and editor import it.
- **Why code, not the database:** the detector, the normalizer and stored documents depend on keys; a key deleted in
  an admin screen would break them. Adding a key = code change (+ app release for detection). The catalogue
  *mapping* changes any day, so it lives in the database.

### 4.2 Category ↔ key (options)
| Option | Shape | Pros | Cons |
|---|---|---|---|
| **A (recommended)** | `Category.captureKey String?`, validated against the registry. Admin sets it on the A22 "Kategori eşleşmeleri" screen next to `CategoryPlacementRule`. Children inherit their parent's key unless they set their own. | One column; admin-managed; matches the existing A22 flow; inheritance covers broad categories (`aydinlatma` → `lighting`) | A category maps to one key. A mixed category ("Avize ve Sarkıt") maps to the parent's key or to one child. |
| B | A join table `CategoryCaptureKey(categoryId, key, attributeFilter?)` | Many-to-many; can express "Köşe koltuk = sofa with shape l_shaped" | More UI and more rules; overkill while the catalogue has 23 categories |
| C | `Product.captureKey` | Exact per product | Puts the burden on vendors; easy to get wrong; duplicates the category |

**Replacement lookup (decision 3):** candidates = active products whose category resolves to the item's exact key;
"Show similar" widens to siblings and the parent prefix (`seating.*`). Filters: product `anchorType` allowed for the
key; size within ±25 % of the scanned box (adjustable); optional match on existing `materials`, `colours`,
`styleTags`.

**ProxyMeshTemplate:** add `captureKey` (+ optional attribute filter, e.g. `shape=l_shaped`) beside `categoryId`,
since many keys (radiator, AC, column) have no category. Choice = key + attributes + size range (`*MinCm`/`*MaxCm`
exist); fallback = parent key's template, then a box.

### 4.3 Catalogue categories to add (proposal; tree depth stays ≤ 2)
The 8 slugs marked `*` (yapi-elemanlari, kapi, pencere, duvar-kagidi, perde, spot, led-serit, set) have English names
but are not in `seed/catalog.json`. Confirm whether they exist in staging or production before adding duplicates.

| Parent (new = **bold**) | Children to add (slug — key) |
|---|---|
| oturma-grubu | kose-koltuk — corner_sofa; cekyat — sofa_bed; puf — pouf; bank — bench; bar-taburesi — bar_stool |
| masa-sandalye | yan-sehpa — tables.side; dresuar — tables.console; calisma-masasi — office.desk; calisma-koltugu — office.chair |
| depolama | tv-unitesi; sifonyer; vitrin; konsol-bufe; duvar-rafi; ayakkabilik; portmanto |
| yatak-odasi | baza; baslik; makyaj-masasi |
| **cocuk-odasi** | ranza; besik; cocuk-karyolasi |
| **mutfak** | mutfak-dolabi (base/wall/tall via attribute); mutfak-adasi; evye |
| **beyaz-esya** | buzdolabi; firin; ocak; davlumbaz; bulasik-makinesi; camasir-makinesi; kurutma-makinesi; mikrodalga |
| **iklimlendirme** | klima; petek; kombi; termosifon; su-sebili; vantilator |
| **banyo** | lavabo; klozet; dusakabin; kuvet; banyo-dolabi; havlupan; batarya |
| aydinlatma | plafonyer; ray-spot (plus confirm spot*, led-serit*) |
| dekorasyon | vazo; bitki-saksi; duvar-saati; biblo; perde* / stor (or a **tekstil** root); kirlent; yolluk |
| **balkon-bahce** | bahce-oturma-grubu; sezlong; balkon-masasi; kurutmalik |
| yapi-elemanlari* | kapi* (ic-kapi, celik-kapi, cam-kapi, surme-kapi); pencere*; panjur; supurgelik; kartonpiyer |
| **zemin-duvar** (team decision) | parke; seramik; duvar-kagidi*; boya; duvar-paneli |

Depth 2 is the limit (`yapi-elemanlari > kapi > celik-kapi`); finer door types become attributes.

---

## 5. Open questions for the team

1. **Kind name:** keep `FIXED` (roles fixture/structure/opening), or rename Prisma `FixtureType` → `LightType` so the
   taxonomy can say `FIXTURE`? A rename touches products, editor and seeds.
2. **Registry location:** new `packages/capture-taxonomy`, or a module in `scene-schema`?
3. **§4.2 option A vs B:** is one key per category enough? `avize-sarkit` would map to `lighting` or be split.
4. **Doors, windows, surfaces as vendor products** (plan: team decision): `Product` rows with kind OP/SU and no GLB,
   or a separate catalogue?
5. **Half walls, railings, stairs:** add an optional `height` to `RoomStructure`, or wait for P3?
6. **Cornice and niche:** cornice = the `baseboard` shape at the ceiling joint? Niche = two WALL stubs or its own
   structure?
7. **Plafonyer:** add `CEILING_FLUSH` to `FixtureType`, or PENDANT with zero drop?
8. **Kitchen/bathroom built-ins:** vendors sell configured runs, not boxes. Is replacing a scanned run in M8 scope,
   or only recolouring?
9. **Electronics and white goods:** will furniture vendors list them? If not, keep the keys (appearance, collision)
   but add no catalogue categories.
10. **Thresholds (§3.2):** tune on field-test scans in M8-06, record in the spec, change only with a golden-fixture
    update. Who signs off?
11. **Analytics:** should replacement events (scanned key → product) reach vendor analytics? Plan Q3 default: no.
12. **Columns (G2):** keys assume Arda's `structures` COLUMN/WALL from `feature/editor`; confirm via the owner
    before M8-10.
