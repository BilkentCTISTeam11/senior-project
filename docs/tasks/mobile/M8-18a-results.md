# M8-18a — Clean detector data and licence audit

Completed 2026-10-12 on `feature/mobile-m7`. This is an annotation/metadata audit, not a trained-model result. Sources and snapshot checksums appear below.

**Recommendation:** start with eight broad furniture/electronics keys and **YOLOX-S architecture initialized entirely at random**, using filtered public annotations and explicitly cleared synthetic assets. A COCO-only checkpoint has no documented Objects365 in its selected recipe, but still inherits COCO's mixed image licences. None of the seven released checkpoints below establishes a fully commercial-image-only lineage. D-FINE-S fine-tuning is a conditional alternative if the owner later accepts that provenance; it is not the strict option-C recommendation.

Of 40 target classes, **20 have <300 commercial-OK training boxes**, **six have 300–999**, and **14 have ≥1,000** in the conservative label map. These thresholds are source-box sums before cross-dataset deduplication or semantic reannotation. Fine lighting, wall radiators and glass doors remain manual in the first release, consistent with [M8-00 decision 16](M8-00-plan.md). The dev DB contains **27 VALIDATED versions belonging to 27 products**, with **15** products usable as category candidates for the eight-key scope; vendor ML/rendering rights remain unverified.

## Execution boundaries and exception

Python 3.12.14 was provisioned with `uv` at `/tmp/keyif-clean-audit/.venv`; the only installed audit package was `ijson==3.4.0.post0`. Work files, caches, downloaded metadata and scripts are under `/tmp/keyif-clean-audit/`. The taxonomy draft was read from `feature/mobile-m8` with `git show`, without switching branches. The existing private spike state, video and labels were not accessed or modified. No dataset images, model weights or 3D assets were downloaded; no image URL was followed; no pixels were decoded, viewed or displayed. No training, inference, DB/storage write, server restart or commit occurred. Only this results document was added to the repository.

**Rule exception:** a fetched RF-DETR training-document HTML response contained an embedded `data:image` base64 payload. The response was deleted immediately after detection, without decoding, displaying or viewing it. This violated the absolute no-image-download rule even though no dataset image was fetched. The response's size/checksum and remediation are recorded in the appendix. Subsequent training evidence used the web tool's text-only extraction; the embedded payload is not retained. All 30 retained source files were verified, all ZIP members are JSON, and remaining downloaded documentation text has no embedded base64 image payloads. Markdown/HTML links to external images were never followed.

## Counting protocol and licence rules

Target order is the 24 spike classes, followed by the 16 requested high-value keys. The taxonomy remains a draft. Labels are matched against official vocabularies; presumed labels in the draft are not fabricated. A zero means no accepted mapped boxes in this audit, not proof that no relevant object exists in source photographs. Ambiguous labels are reported separately as proxies. Broad source labels cannot establish mount, room, material or lighting subtype without later authorized annotation review.

Open Images V7 uses the official V6 train and V5 validation/test box files linked by its [V7 download page](https://storage.googleapis.com/openimages/web/download_v7.html). Every box image ID is filtered using the corresponding official image metadata CSV's `License` field. Accept only explicit CC BY 2.0 URLs, normalizing HTTP/HTTPS and a trailing slash; missing/unrecognized licences are excluded. All metadata records actually had the BY 2.0 URL. The annotations have a separate CC BY 4.0 licence; the project's [licence explanation](https://storage.googleapis.com/openimages/web/factsfigures.html) does not warrant every image's rights. Keep attribution and original licence records for any later training selection.

LVIS v1 train/validation image metadata is joined to COCO 2017 `instances_train2017.json` and `instances_val2017.json`, using the numeric image filename from `coco_url`, then COCO's per-image `license` ID. The URL is parsed as text, never fetched. **All 119,979 LVIS images joined; zero missing IDs.** The COCO metadata contains 123,287 image records. LVIS annotation licences are separate from image licences: [maintainer Ross Girshick confirms CC BY 4.0 annotations and COCO image terms](https://groups.google.com/g/lvis-dataset/c/JeWfhD3vioM). The audit uses [official LVIS train](https://dl.fbaipublicfiles.com/LVIS/lvis_v1_train.json.zip), [official LVIS validation](https://dl.fbaipublicfiles.com/LVIS/lvis_v1_val.json.zip), and the [official COCO annotation archive](https://s3.amazonaws.com/images.cocodataset.org/annotations/annotations_trainval2017.zip). Only instance JSON metadata was read from COCO; caption JSON entries were not parsed.

Commercial-OK is the owner's specified image-metadata policy, not an assertion that weights inherit image licences or that every copyright/privacy issue has been cleared. Accept IDs **4, 5, 7, 8**, reject NC/ND IDs **1, 2, 3, 6**; unknown/missing is excluded. BY-SA obligations remain; ID 7 is an absence-of-known-restrictions statement, not a public-domain guarantee. No observed image used ID 8.

| COCO licence ID | Image licence | Rule | LVIS train images | LVIS val images |
| --- | --- | --- | --- | --- |
| 1 | Attribution-NonCommercial-ShareAlike License (2.0) | Exclude | 27,836 | 5,587 |
| 2 | Attribution-NonCommercial License (2.0) | Exclude | 13,887 | 2,717 |
| 3 | Attribution-NonCommercial-NoDerivs License (2.0) | Exclude | 27,306 | 5,326 |
| 4 | Attribution License (2.0) | Accept | 16,470 | 3,329 |
| 5 | Attribution-ShareAlike License (2.0) | Accept | 9,231 | 1,781 |
| 6 | Attribution-NoDerivs License (2.0) | Exclude | 5,039 | 1,008 |
| 7 | No known copyright restrictions | Accept | 401 | 61 |
| 8 | United States Government Work | Accept | 0 | 0 |

Eligible LVIS images across all 1,203 categories: **26,102/100,170 train (26.06%)** and **5,171/19,809 val (26.10%)**. These are dataset-wide licence totals, not the union for our target classes. Total annotation counts: 1,270,141 train and 244,707 val. Dataset vocabulary's embedded category `instance_count` fields were not used for training counts; actual annotation rows were streamed.

Unique image counts are deduplicated within each class/split, including the sink union. Images containing multiple target classes count in multiple rows. Boxes are annotation rows, not unique physical objects. OI raw commercial counts include group, depiction and inside flags. The additional **usable** count excludes rows where `IsGroupOf`, `IsDepiction` or `IsInside` is nonzero; occlusion/truncation is retained. LVIS usable boxes require positive width/height and no crowd flag. This is metadata quality filtering only.

## Official label names → target keys

An em dash means no accepted exact/broad alias in the primary count. Proxies below are excluded from the primary leaf counts. `painting_frame` is deliberately measured as **broad wall-art-compatible supply**, not guaranteed framed painting; the count must not be advertised as exact framed-object coverage.

| Spike/audit key | Draft taxonomy key | OI official labels | LVIS official labels | Qualification |
| --- | --- | --- | --- | --- |
| refrigerator | appliances.refrigerator | Refrigerator | refrigerator | Direct label match |
| oven | appliances.oven | Oven | oven | Oven label is broader than built-in subtype; exclude toaster_oven. |
| hob | appliances.hob | — | — | Gas stove / stove includes a freestanding range; proxy only. |
| range_hood | appliances.range_hood | — | — | fume_hood includes non-kitchen extraction; proxy only. |
| dishwasher | appliances.dishwasher | Dishwasher | dishwasher | Direct label match |
| microwave | appliances.microwave | Microwave oven | microwave_oven | Direct label match |
| washing_machine | appliances.washing_machine | Washing machine | automatic_washer | Direct label match |
| dryer | appliances.dryer | — | — | No clothes-dryer label; hair/hand dryers are excluded. |
| air_conditioner | climate.air_conditioner | — | air_conditioner | Indoor-unit subtype requires later filtering. |
| chandelier | lighting.chandelier | — | chandelier | Direct label match |
| pendant_light | lighting.pendant | — | — | Lamp / lampshade does not prove pendant subtype. |
| spotlight | lighting.spotlight | — | — | LVIS spotlight definition is stage illumination, not recessed ceiling fixture. |
| floor_lamp | lighting.floor_lamp | — | — | Generic lamp is not floor-lamp ground truth. |
| table_lamp | lighting.table_lamp | — | table_lamp | Direct label match |
| painting_frame | decor.wall_art | Picture frame | painting | Label-compatible wall-art supply; frames can be empty and paintings unframed; owner frame requirement needs reannotation. |
| mirror | decor.mirror | Mirror | mirror | Rearview mirrors excluded. |
| curtain | textiles.curtain | Curtain | curtain | Shower curtains excluded. |
| rug | textiles.rug | — | — | LVIS runner_(carpet) maps to separate textiles.runner; use as optional narrow-rug proxy, not exact rug supply. |
| potted_plant | decor.plant | Houseplant | — | Houseplant is a broad plant alias; flowerpot is a container, proxy only. |
| tv_unit | storage.tv_unit | — | — | Generic cabinet/bookcase does not establish TV-unit function. |
| television | electronics.television | Television | television_set | Direct label match |
| glass_door | openings.glass_door | — | — | Door alone does not establish glass material. |
| radiator | climate.radiator | — | — | LVIS radiator definition describes a metal honeycomb heat exchanger, not wall-mounted heating radiator; proxy excluded. |
| water_dispenser | utilities.water_dispenser | — | water_cooler | LVIS definition explicitly includes dispensing drinking water. |
| sofa | seating.sofa | Couch | sofa | Generic sofas include shapes that taxonomy may refine; sofa_bed excluded. |
| armchair | seating.armchair | — | armchair | OI Chair not coerced into armchair. |
| chair | seating.chair | Chair | chair | Broad chair labels; exclude highchair/wheelchair; morphology may need later split. |
| table | tables | Table | table | Generic table key only; named coffee/dining/kitchen tables reported only as separate proxies. |
| bed | beds.bed | Bed | bed | Bunk/infant/dog beds excluded. |
| wardrobe | storage.wardrobe | Wardrobe | wardrobe | Direct label match |
| shelf | storage.shelf | Shelf | — | LVIS bookcase maps storage.bookcase, a refinement/proxy. |
| cabinet | storage.cabinet | Cabinetry | cabinet | Not a claim of kitchen-run or TV-unit subtype. |
| kitchen_units | kitchen.base_cabinet / wall_cabinet / tall_cabinet / island | — | — | Generic cabinetry and countertop do not identify configured kitchen units. |
| toilet | bathroom.toilet | Toilet | toilet | Direct label match |
| sink | kitchen.sink / bathroom.basin | Sink | sink, kitchen_sink, washbasin | Aggregate sink key; room context needed for kitchen vs bathroom subtype. |
| bathtub | bathroom.bathtub | Bathtub | bathtub | Direct label match |
| shower | bathroom.shower_enclosure | — | — | OI Shower is not proof of enclosure/tray; LVIS shower_head is separate fixture. |
| combi_boiler | climate.combi_boiler | — | — | Water heater is not a combi boiler. |
| water_heater | climate.water_heater | — | water_heater | Tank/instant/wall-mounted attributes not guaranteed by label. |
| ceiling_fan | climate.ceiling_fan | Ceiling fan | — | Generic fan excluded. |

This map is conservative rather than an exhaustive hierarchy expansion. It does not automatically relabel sofa beds, every chair subtype, bookcases or coffee/dining tables as their neighbouring generic targets. LVIS `armoire` has a wardrobe-or-cabinet definition and is not folded into `wardrobe`; neither `cupboard` nor generic cabinets establish wardrobe function. Generic source categories can also contain examples that require later correction against our fine keys. The exact mapping is frozen by the class-map checksum below.

## Commercial-OK class coverage

Each split cell is **unique images / boxes**. All OI cells pass the per-image BY 2.0 rule. LVIS cells contain only IDs 4/5/7/8. Train totals sum source boxes, not source images. Flags use train only: **critical <300**, **scarce 300–999**, **volume ≥1,000**; volume does not establish diversity or accuracy. Validation/test are held out rather than added to reach a threshold.

| Class | OI train I/B | OI val I/B | OI test I/B | LVIS train I/B | LVIS val I/B | Train commercial / usable boxes | Flag |
| --- | --- | --- | --- | --- | --- | --- | --- |
| refrigerator | 549 / 592 | 25 / 26 | 110 / 125 | 375 / 415 | 76 / 118 | 1,007 / 997 | volume ≥1,000 |
| oven | 509 / 637 | 35 / 36 | 77 / 79 | 192 / 235 | 22 / 26 | 872 / 847 | scarce <1,000 |
| hob | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| range_hood | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| dishwasher | 88 / 92 | 3 / 3 | 3 / 3 | 88 / 90 | 18 / 19 | 182 / 159 | critical <300 |
| microwave | 432 / 485 | 25 / 30 | 68 / 77 | 290 / 344 | 45 / 49 | 829 / 816 | scarce <1,000 |
| washing_machine | 326 / 655 | 27 / 40 | 90 / 123 | 13 / 17 | 1 / 1 | 672 / 604 | scarce <1,000 |
| dryer | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| air_conditioner | 0 / 0 | 0 / 0 | 0 / 0 | 85 / 263 | 16 / 36 | 263 / 263 | critical <300 |
| chandelier | 0 / 0 | 0 / 0 | 0 / 0 | 67 / 100 | 17 / 19 | 100 / 100 | critical <300 |
| pendant_light | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| spotlight | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| floor_lamp | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| table_lamp | 0 / 0 | 0 / 0 | 0 / 0 | 13 / 17 | 2 / 2 | 17 / 17 | critical <300 |
| painting_frame | 5,536 / 11,957 | 45 / 65 | 143 / 214 | 299 / 775 | 65 / 177 | 12,732 / 12,375 | volume ≥1,000 |
| mirror | 1,146 / 1,572 | 31 / 33 | 103 / 115 | 506 / 986 | 87 / 160 | 2,558 / 2,533 | volume ≥1,000 |
| curtain | 2,616 / 4,872 | 47 / 66 | 155 / 222 | 526 / 1,263 | 91 / 233 | 6,135 / 5,915 | volume ≥1,000 |
| rug | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| potted_plant | 8,932 / 22,834 | 296 / 520 | 801 / 1,323 | 0 / 0 | 0 / 0 | 22,834 / 21,451 | volume ≥1,000 |
| tv_unit | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| television | 2,789 / 3,789 | 39 / 44 | 135 / 145 | 472 / 536 | 83 / 96 | 4,325 / 4,209 | volume ≥1,000 |
| glass_door | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| radiator | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| water_dispenser | 0 / 0 | 0 / 0 | 0 / 0 | 5 / 5 | 2 / 3 | 5 / 5 | critical <300 |
| sofa | 3,321 / 4,259 | 49 / 61 | 125 / 147 | 471 / 592 | 90 / 117 | 4,851 / 4,805 | volume ≥1,000 |
| armchair | 0 / 0 | 0 / 0 | 0 / 0 | 156 / 343 | 24 / 38 | 343 / 343 | scarce <1,000 |
| chair | 25,504 / 132,483 | 311 / 827 | 944 / 2,470 | 512 / 3,687 | 111 / 949 | 136,170 / 129,462 | volume ≥1,000 |
| table | 44,845 / 85,691 | 593 / 949 | 1,714 / 3,011 | 498 / 764 | 93 / 145 | 86,455 / 84,910 | volume ≥1,000 |
| bed | 2,933 / 3,563 | 103 / 125 | 301 / 368 | 495 / 616 | 94 / 111 | 4,179 / 4,012 | volume ≥1,000 |
| wardrobe | 208 / 238 | 8 / 10 | 49 / 52 | 0 / 0 | 0 / 0 | 238 / 227 | critical <300 |
| shelf | 6,011 / 22,899 | 194 / 491 | 592 / 1,918 | 0 / 0 | 0 / 0 | 22,899 / 20,953 | volume ≥1,000 |
| cabinet | 3,001 / 9,191 | 145 / 220 | 366 / 521 | 446 / 2,067 | 91 / 423 | 11,258 / 10,721 | volume ≥1,000 |
| kitchen_units | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| toilet | 862 / 1,099 | 28 / 37 | 62 / 66 | 525 / 631 | 94 / 185 | 1,730 / 1,688 | volume ≥1,000 |
| sink | 1,442 / 1,648 | 49 / 57 | 117 / 135 | 594 / 726 | 124 / 152 | 2,374 / 2,350 | volume ≥1,000 |
| bathtub | 533 / 545 | 17 / 18 | 69 / 70 | 212 / 223 | 35 / 44 | 768 / 745 | scarce <1,000 |
| shower | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| combi_boiler | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | critical <300 |
| water_heater | 0 / 0 | 0 / 0 | 0 / 0 | 1 / 1 | 1 / 1 | 1 / 1 | critical <300 |
| ceiling_fan | 431 / 478 | 11 / 11 | 36 / 42 | 0 / 0 | 0 / 0 | 478 / 476 | scarce <1,000 |

OI metadata coverage: train 1,743,042 image records / 14,610,229 total box rows; validation 41,620 / 303,980; test 125,436 / 937,327. These totals include all boxable classes. LVIS publicly annotated splits are train and validation; no invented test-box count is reported.

### LVIS image/box counts by licence ID

The following two tables retain **excluded as well as accepted** rows. Cells are unique images / boxes per mapped class. IDs 4/5/7/8 sum to the commercial table above; all eight sum to unfiltered mapped annotations. Missing licence ID 0 is zero for every class and split. Source labels absent in our map produce zero cells, even when a proxy category exists.

**Train**

| Class | 1 excluded | 2 excluded | 3 excluded | 4 ✓ | 5 ✓ | 6 excluded | 7 ✓ | 8 ✓ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| refrigerator | 417 / 489 | 231 / 242 | 361 / 460 | 260 / 290 | 115 / 125 | 67 / 96 | 0 / 0 | 0 / 0 |
| oven | 213 / 260 | 114 / 162 | 177 / 230 | 129 / 164 | 63 / 71 | 35 / 42 | 0 / 0 | 0 / 0 |
| hob | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| range_hood | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| dishwasher | 88 / 88 | 48 / 50 | 65 / 66 | 63 / 65 | 25 / 25 | 23 / 23 | 0 / 0 | 0 / 0 |
| microwave | 267 / 289 | 145 / 152 | 239 / 260 | 198 / 244 | 92 / 100 | 58 / 60 | 0 / 0 | 0 / 0 |
| washing_machine | 21 / 28 | 6 / 8 | 11 / 12 | 8 / 11 | 5 / 6 | 3 / 3 | 0 / 0 | 0 / 0 |
| dryer | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| air_conditioner | 111 / 324 | 53 / 124 | 100 / 346 | 59 / 120 | 26 / 143 | 15 / 24 | 0 / 0 | 0 / 0 |
| chandelier | 85 / 121 | 44 / 63 | 56 / 91 | 38 / 58 | 26 / 31 | 11 / 17 | 3 / 11 | 0 / 0 |
| pendant_light | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| spotlight | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| floor_lamp | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| table_lamp | 20 / 33 | 3 / 5 | 16 / 20 | 8 / 12 | 5 / 5 | 4 / 6 | 0 / 0 | 0 / 0 |
| painting_frame | 285 / 744 | 142 / 346 | 250 / 637 | 199 / 476 | 95 / 273 | 60 / 143 | 5 / 26 | 0 / 0 |
| mirror | 537 / 1,009 | 268 / 460 | 487 / 867 | 327 / 652 | 173 / 322 | 103 / 168 | 6 / 12 | 0 / 0 |
| curtain | 527 / 1,254 | 287 / 720 | 457 / 1,016 | 340 / 814 | 172 / 404 | 93 / 253 | 14 / 45 | 0 / 0 |
| rug | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| potted_plant | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| tv_unit | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| television | 609 / 730 | 257 / 284 | 461 / 551 | 316 / 360 | 156 / 176 | 101 / 104 | 0 / 0 | 0 / 0 |
| glass_door | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| radiator | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| water_dispenser | 10 / 13 | 8 / 11 | 7 / 8 | 3 / 3 | 2 / 2 | 1 / 2 | 0 / 0 | 0 / 0 |
| sofa | 542 / 703 | 268 / 338 | 512 / 642 | 303 / 386 | 165 / 202 | 106 / 133 | 3 / 4 | 0 / 0 |
| armchair | 160 / 297 | 83 / 147 | 128 / 244 | 103 / 214 | 51 / 125 | 34 / 81 | 2 / 4 | 0 / 0 |
| chair | 548 / 2,912 | 273 / 1,525 | 502 / 2,959 | 314 / 2,438 | 193 / 1,227 | 92 / 466 | 5 / 22 | 0 / 0 |
| table | 519 / 786 | 270 / 405 | 496 / 720 | 319 / 484 | 177 / 278 | 77 / 129 | 2 / 2 | 0 / 0 |
| bed | 505 / 610 | 230 / 286 | 450 / 518 | 327 / 405 | 158 / 184 | 85 / 107 | 10 / 27 | 0 / 0 |
| wardrobe | 0 / 0 | 1 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| shelf | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| cabinet | 447 / 1,857 | 263 / 1,180 | 390 / 1,729 | 310 / 1,462 | 135 / 601 | 113 / 538 | 1 / 4 | 0 / 0 |
| kitchen_units | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| toilet | 550 / 677 | 277 / 313 | 476 / 565 | 350 / 441 | 174 / 189 | 97 / 109 | 1 / 1 | 0 / 0 |
| sink | 575 / 727 | 351 / 443 | 493 / 671 | 397 / 480 | 197 / 246 | 117 / 149 | 0 / 0 | 0 / 0 |
| bathtub | 223 / 232 | 121 / 127 | 215 / 228 | 151 / 160 | 60 / 61 | 52 / 58 | 1 / 2 | 0 / 0 |
| shower | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| combi_boiler | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| water_heater | 4 / 4 | 2 / 2 | 0 / 0 | 1 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| ceiling_fan | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |

**Validation**

| Class | 1 excluded | 2 excluded | 3 excluded | 4 ✓ | 5 ✓ | 6 excluded | 7 ✓ | 8 ✓ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| refrigerator | 97 / 124 | 49 / 59 | 74 / 82 | 46 / 51 | 30 / 67 | 15 / 23 | 0 / 0 | 0 / 0 |
| oven | 31 / 34 | 17 / 18 | 22 / 28 | 13 / 15 | 9 / 11 | 4 / 5 | 0 / 0 | 0 / 0 |
| hob | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| range_hood | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| dishwasher | 24 / 24 | 14 / 14 | 14 / 14 | 12 / 13 | 6 / 6 | 3 / 3 | 0 / 0 | 0 / 0 |
| microwave | 52 / 53 | 27 / 30 | 53 / 55 | 26 / 27 | 19 / 22 | 4 / 4 | 0 / 0 | 0 / 0 |
| washing_machine | 3 / 3 | 2 / 2 | 4 / 4 | 1 / 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| dryer | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| air_conditioner | 22 / 63 | 8 / 19 | 18 / 26 | 8 / 20 | 8 / 16 | 1 / 2 | 0 / 0 | 0 / 0 |
| chandelier | 11 / 11 | 6 / 6 | 13 / 29 | 11 / 13 | 6 / 6 | 1 / 1 | 0 / 0 | 0 / 0 |
| pendant_light | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| spotlight | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| floor_lamp | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| table_lamp | 4 / 8 | 1 / 1 | 5 / 9 | 2 / 2 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| painting_frame | 59 / 134 | 41 / 105 | 50 / 123 | 41 / 115 | 24 / 62 | 15 / 35 | 0 / 0 | 0 / 0 |
| mirror | 95 / 157 | 46 / 90 | 89 / 133 | 53 / 87 | 34 / 73 | 19 / 33 | 0 / 0 | 0 / 0 |
| curtain | 112 / 265 | 53 / 199 | 92 / 225 | 55 / 136 | 35 / 95 | 16 / 54 | 1 / 2 | 0 / 0 |
| rug | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| potted_plant | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| tv_unit | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| television | 117 / 121 | 53 / 59 | 97 / 100 | 53 / 53 | 30 / 43 | 19 / 21 | 0 / 0 | 0 / 0 |
| glass_door | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| radiator | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| water_dispenser | 5 / 6 | 1 / 1 | 1 / 2 | 1 / 2 | 1 / 1 | 0 / 0 | 0 / 0 | 0 / 0 |
| sofa | 127 / 164 | 72 / 90 | 98 / 123 | 60 / 78 | 30 / 39 | 27 / 34 | 0 / 0 | 0 / 0 |
| armchair | 31 / 56 | 15 / 23 | 32 / 73 | 17 / 26 | 7 / 12 | 9 / 17 | 0 / 0 | 0 / 0 |
| chair | 121 / 584 | 46 / 214 | 102 / 498 | 74 / 766 | 37 / 183 | 12 / 123 | 0 / 0 | 0 / 0 |
| table | 104 / 149 | 53 / 86 | 93 / 170 | 61 / 88 | 31 / 56 | 28 / 45 | 1 / 1 | 0 / 0 |
| bed | 108 / 140 | 54 / 59 | 93 / 109 | 68 / 81 | 26 / 30 | 14 / 16 | 0 / 0 | 0 / 0 |
| wardrobe | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| shelf | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| cabinet | 99 / 437 | 54 / 259 | 91 / 414 | 61 / 282 | 29 / 134 | 17 / 84 | 1 / 7 | 0 / 0 |
| kitchen_units | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| toilet | 105 / 267 | 54 / 64 | 91 / 97 | 60 / 100 | 34 / 85 | 13 / 16 | 0 / 0 | 0 / 0 |
| sink | 129 / 158 | 77 / 94 | 109 / 140 | 84 / 107 | 40 / 45 | 18 / 26 | 0 / 0 | 0 / 0 |
| bathtub | 44 / 46 | 29 / 30 | 45 / 46 | 23 / 29 | 12 / 15 | 4 / 4 | 0 / 0 | 0 / 0 |
| shower | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| combi_boiler | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| water_heater | 0 / 0 | 0 / 0 | 1 / 1 | 0 / 0 | 1 / 1 | 0 / 0 | 0 / 0 | 0 / 0 |
| ceiling_fan | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |

### Proxy labels: possible reannotation supply, not exact leaf ground truth

Counts below are **commercial-OK train boxes only**, before usable filtering. Do not add these rows to the main totals: several reuse the same source boxes. Photographs were not inspected, so subtype purity is unknown.

| Target/proxy | OI labels | OI boxes | LVIS labels | LVIS boxes | Why separate |
| --- | --- | --- | --- | --- | --- |
| additional_tables | Coffee table, Kitchen & dining room table | 7,441 | coffee_table, dining_table, kitchen_table | 265 | Named table kinds can be coarsened to tables in a future broad-scope label policy. |
| glass_door | Door | 19,256 | — | 0 | Door label does not establish glass. |
| hob | Gas stove | 526 | stove | 297 | Stove/range is not necessarily a countertop hob. |
| kitchen_units | Cabinetry, Countertop | 12,304 | cabinet | 2,067 | Cabinetry/countertop does not establish cabinet-run/island subtype. |
| lighting_generic | Lamp | 3,663 | lamp, lampshade | 1,876 | Neither pendant nor floor-lamp subtype is established. |
| potted_plant | Flowerpot | 22,760 | flowerpot | 1,087 | Flowerpot is a container and need not contain a plant. |
| radiator | — | 0 | radiator | 36 | LVIS definition is a metal-honeycomb heat exchanger; wall-heating subtype is unconfirmed. |
| range_hood | — | 0 | fume_hood | 59 | Fume extraction is not necessarily domestic kitchen extraction. |
| rug | — | 0 | runner_(carpet) | 6 | Runner is the separate textiles.runner kind, not broad rug ground truth. |
| shelf | Bookcase | 5,307 | bookcase | 17 | Bookcase maps storage.bookcase; optional coarsening must be explicit. |
| shower | Shower | 235 | shower_head | 128 | Shower/shower head is not an enclosure. |
| spotlight | Light bulb | 1,816 | spotlight, lightbulb | 2,246 | LVIS spotlight denotes stage illumination; light bulbs are not recessed fixtures. |

## Released checkpoint lineage

Verdicts are under a **commercial-image-provenance** requirement: **OK** requires a supported usable artefact licence and an adequately attested approved-data lineage; **grey** means the artefact may be permissively licensed but source-data provenance/weight-specific terms remain unresolved; **no** means the documented recipe includes the currently excluded Objects365 path. These verdicts do not claim that a dataset's NC term legally transfers to every learned weight. They identify whether this audit can substantiate the owner's clean-training requirement. All selected project code licences are Apache-2.0; no weight binary was downloaded or hash verified.

| Selected checkpoint | Code / declared weight licence | Backbone and pretraining | Detector pretraining / Objects365 | Verdict |
| --- | --- | --- | --- | --- |
| RF-DETR Nano, 30.5M, 384px | Apache-2.0 / Apache-designated Nano weights | DINOv2 ViT-S, LVD-142M self-supervised lineage, distilled from larger DINOv2 teacher | Published RF-DETR recipe pretrains on Objects365 with SAM2 pseudo-labels, then COCO; no hash-specific COCO-only attestation | **no** for published recipe; an unidentified historical binary remains unverified |
| RF-DETR Small, 32.1M, 512px | Apache-2.0 / Apache-designated Small weights | DINOv2 ViT-S, same LVD-142M ancestry | Same published family recipe; no hash-specific COCO-only attestation | **no**, same limitation |
| D-FINE-S `dfine_s_coco.pth`, ~10M, 640px | Apache-2.0 / Apache-2.0 on official community COCO card | HGNetV2 B0; config loads PPHGNetV2_B0_stage1; SSLD uses ImageNet-1k + mined ImageNet-22k | Selected detection recipe COCO-only, distinct from `obj2coco`; no Objects365 documented in selected recipe | **grey**: mixed-licence COCO plus ImageNet ancestry |
| D-FINE-N `dfine_n_coco.pth`, ~4M, 640px | Apache-2.0 / Apache-2.0 on official community COCO card | HGNetV2 B0 stage1 SSLD; reduced detector width/layers, same pretrained backbone family | COCO-only detection recipe; no Objects365 documented | **grey**, same provenance issue |
| RT-DETRv2-S `rtdetrv2_r18vd_120e_coco_rerun_48.1.pth`, ~20M, 640px | Apache-2.0 / Apache-2.0 on PekingU converted-weight card | ResNet18-vd, ImageNet-1k Paddle bootstrap; exact R18 recipe, not HGNet/R50 SSLD | Selected official COCO-only 120-epoch recipe; separate COCO+Objects365 checkpoint explicitly excluded | **grey**: COCO mixed licences and ImageNet; no supported R18-specific ImageNet-22k claim |
| YOLOX-S `yolox_s.pth`, ~9M, 640px | Apache-2.0 repo; separate weight-specific grant not located in official release documentation | CSPDarknet/PAN trained from random initialization, no external ImageNet backbone in documented recipe | COCO from scratch; no Objects365 documented | **grey**: unfiltered COCO ancestry; weight-specific licence clarity also unresolved |
| YOLOX-Nano `yolox_nano.pth`, 0.91M, 416px | Apache-2.0 repo; same weight-specific qualification | Depthwise CSPDarknet, documented scratch-training family | COCO from scratch; no Objects365 documented | **grey**, same qualifications |

RF-DETR's [official licence/size table](https://github.com/roboflow/rf-detr#license) identifies Nano/Small as Apache sizes; Plus/PML sizes are outside this audit. Its [paper, Appendix A](https://arxiv.org/html/2511.09554v1#A1), explicitly describes Objects365 detection/segmentation pretraining. This is recipe evidence, not a checksum attestation for every earlier distribution. The [DINOv2 model card](https://github.com/facebookresearch/dinov2/blob/main/MODEL_CARD.md) identifies LVD-142M and Apache-2.0 model licensing; that does not provide a per-image commercial-only licence manifest for LVD-142M.

D-FINE evidence: [official COCO-only/Objects365 model table](https://github.com/Peterande/D-FINE#coco), [S config](https://github.com/Peterande/D-FINE/blob/master/configs/dfine/dfine_hgnetv2_s_coco.yml), [N config](https://github.com/Peterande/D-FINE/blob/master/configs/dfine/dfine_hgnetv2_n_coco.yml), [shared pretrained setting](https://github.com/Peterande/D-FINE/blob/master/configs/dfine/include/dfine_hgnetv2.yml), and [backbone bootstrap URLs](https://github.com/Peterande/D-FINE/blob/master/src/nn/backbone/hgnetv2.py). Cards: [Small COCO](https://huggingface.co/ustc-community/dfine-small-coco), [Nano COCO](https://huggingface.co/ustc-community/dfine-nano-coco). Paddle's [HGNetV2 source model card](https://github.com/PaddlePaddle/PaddleClas/blob/develop/docs/zh_CN/models/ImageNet1k/PP-HGNetV2.md) describes stage1 ImageNet-1k plus mined ImageNet-22k SSLD. The [B0 conversion card](https://huggingface.co/timm/hgnetv2_b0.ssld_stage1_in22k_in1k) agrees; it is supporting family evidence, not a binary identity claim for the bootstrap file.

RT-DETRv2 evidence: [official selected COCO and separate Objects365 variants](https://github.com/lyuwenyu/RT-DETR/tree/main/rtdetrv2_pytorch), [R18 config](https://github.com/lyuwenyu/RT-DETR/blob/main/rtdetrv2_pytorch/configs/rtdetrv2/rtdetrv2_r18vd_120e_coco.yml), [PResNet bootstrap code](https://github.com/lyuwenyu/RT-DETR/blob/main/rtdetrv2_pytorch/src/nn/backbone/presnet.py), and [PekingU card](https://huggingface.co/PekingU/rtdetr_v2_r18vd). The exact conversion and original `.pth` binaries were not compared. YOLOX evidence: [official repository/model releases and Apache licence](https://github.com/Megvii-BaseDetection/YOLOX), [authors' scratch-training description](https://arxiv.org/html/2107.08430v2). Training-data restrictions and artefact licences need separate assessment: [ImageNet access terms](https://www.image-net.org/download.php) limit database access to noncommercial research/education, while [Objects365 download terms](https://www.objects365.org/download.html) are the path deferred by decision 16.

**Operational consequence:** resetting detector heads or fine-tuning on filtered boxes does not erase backbone or detector ancestry. RF-DETR `pretrain_weights=None` still loads DINOv2; it is not full random initialization. For a strict clean run, create YOLOX-S with **no pretrained weights, no resume checkpoint, no externally pretrained teacher** and retain the actual selected-image licence/attribution manifest. A YOLOX-Nano student may later learn only from our own cleared teacher. This is a future recipe recommendation; no model was instantiated here.

## Synthetic asset supply: dev DB SELECT-only snapshot

Observed at **2026-10-12 12:04:52 UTC (15:04:52 Europe/Istanbul)**. Connection startup set PostgreSQL `default_transaction_read_only=on`; `SELECT current_setting('transaction_read_only')` returned **on**. Four hardcoded SELECT statements read mode, totals, category aggregates and fixture aggregates. Credentials were read in memory from the existing local environment and not printed. No storage URL, asset body, texture or product image was fetched.

Totals: **24 categories, 35 products including deleted, 33 live products, 29 asset versions, 27 VALIDATED versions and 27 distinct VALIDATED products**. All 27 validated products have a current validated GLB reference and are active in this snapshot. Counted GLB reference presence is not a fetch/integrity check, and distinct products do not guarantee distinct geometry. All validated rows declare `TIER3_VENDOR_SCAN` and `GLB`; neither field proves vendor ownership or permission for rendered ML training. Seed/dev placeholders are possible. Require explicit render/augmentation/training rights and geometry diversity checks before using them.

| Catalogue category | Target key | Live products | VALIDATED versions | Distinct validated products | Current validated GLB products |
| --- | --- | --- | --- | --- | --- |
| avize-sarkit | lighting.chandelier (1), lighting.pendant (1), by fixture_type | 2 | 2 | 2 | 2 |
| aydinlatma | lighting (group) | 0 | 0 | 0 | 0 |
| ayna | decor.mirror | 2 | 2 | 2 | 2 |
| berjer | seating.lounge_chair; optional armchair coarsening | 2 | 2 | 2 | 2 |
| dekorasyon | decor (group) | 0 | 0 | 0 | 0 |
| depolama | storage (group) | 0 | 0 | 0 | 0 |
| duvar-aplik | lighting.wall_sconce | 1 | 1 | 1 | 1 |
| gardirop | storage.wardrobe | 1 | 1 | 1 | 1 |
| hali | textiles.rug | 1 | 1 | 1 | 1 |
| kanepe | seating.sofa | 7 | 4 | 4 | 4 |
| kitaplik | storage.bookcase; optional broad shelving coarsening | 2 | 2 | 2 | 2 |
| koltuk | seating.armchair | 2 | 2 | 2 | 2 |
| komodin | beds.nightstand | 2 | 1 | 1 | 1 |
| lambader | lighting.floor_lamp | 1 | 1 | 1 | 1 |
| masa-lambasi | lighting.table_lamp | 1 | 1 | 1 | 1 |
| masa-sandalye | tables (group) | 0 | 0 | 0 | 0 |
| mobilya | furniture grouping, no single target key | 0 | 0 | 0 | 0 |
| oturma-grubu | seating (group) | 0 | 0 | 0 | 0 |
| sandalye | seating.chair | 2 | 2 | 2 | 2 |
| sehpa | tables.coffee | 2 | 1 | 1 | 1 |
| tablo | decor.wall_art | 1 | 0 | 0 | 0 |
| yatak | beds.bed | 2 | 2 | 2 | 2 |
| yatak-odasi | bedroom grouping, no single target key | 0 | 0 | 0 | 0 |
| yemek-masasi | tables.dining | 2 | 2 | 2 | 2 |

The lighting split is verified from metadata: avize-sarkit = one `CHANDELIER` + one `PENDANT`; duvar-aplik = one `SCONCE`; lambader = one `FLOOR_LAMP`; masa-lambasi = one `TABLE_LAMP`.

No validated models/categories supply our white goods, AC, wall radiator, water dispenser, combi boiler, water heater, ceiling fan, sanitaryware (toilet/sink/bathtub/shower), kitchen units, recessed spotlight, curtains, potted plants, TV, TV unit or glass door. Wall-art has one live product but zero validated assets. Generic cabinets also have no direct validated category supply. Missing categories are zero supply, not evidence that the parent category's furniture is a suitable fixture.

For the proposed first scope: sofa **4**, chair **2**, tables **3** (one coffee + two dining), bed **2**, shelving **2** (bookcases only, with explicit coarse label policy), cabinet **0**, mirror **2**, television **0** = **15** product candidates. Two lounge chairs and two armchairs are outside the first generic-chair synthetic label set unless the owner explicitly chooses to merge kinds. Fifteen product shapes are too few to establish coverage; rendering them many times does not create new physical-object diversity.

## First training scope and dataset preparation

Use **seating.sofa, seating.chair, tables, beds.bed, storage.shelf, storage.cabinet, decor.mirror, electronics.television** as eight proposed broad outputs. Keep the mapping stable and permit owner retyping to finer catalogue keys. `storage.shelf`/`storage.bookcase` are sibling draft keys: treating bookcases as broad shelving is an explicit training-label coarsening, not a claim that the draft already makes bookcase a child of shelf.

The exact conservative primary-label train pool is **71,597 usable OI images / 252,357 usable mapped boxes**, plus **2,991 LVIS images / 9,248 boxes**. Those image IDs map to 71,597 and 2,991 distinct Flickr IDs; **73 Flickr IDs overlap**, giving **74,515 unique source IDs**. No pixel-level duplicate or semantic-quality check occurred, and different IDs may still be duplicates. The candidate count uses only primary labels; coffee/dining-table and bookcase proxy boxes are not added to it. All later split assignment must group repeated Flickr IDs together, including checking overlap against reserved validation/test.

Plan a balanced **40,000 real training-image cap**, sampled from this pool, rather than letting abundant chair/table photographs dominate. A future synthetic sensitivity arm can add **0–7,500** images (up to 15 cleared product candidates × 500 varied poses/views/backgrounds). This is a planning cap, not a count of generated or legally cleared images. Use public commercial-OK or procedural backgrounds; do not reuse held-out home frames or unlicensed textures. Compare real-only and real+synthetic with a public validation split. Record selection IDs, label policy, licences, attribution and deterministic seeds.

Open Images and LVIS are not exhaustive eight-class ground truth in every image. Use OI verified-negative/image-level metadata and LVIS `neg_category_ids`/`not_exhaustive_category_ids` for safe loss masking or obtain complete authorized annotations. The OI image-level negative file was not downloaded in this box-count audit. A vanilla YOLOX export that treats every missing target box as background is therefore **not ready to train**. Resolve ignore/masking or complete annotation before training. Exact-class mismatch, incomplete labels and photographic domain shift are material risks, not solved by the box counts.

Defer scarce appliance fine keys, recessed lighting, radiator, rug, glass-door and kitchen-configuration subtypes until suitable labelled data exists. Refrigerator's 1,007 nominal boxes are only just above the volume threshold (usable filtering leaves 997 boxes, below 1,000); do not inflate counts with proxies. Initial broad furniture training is a separate option-C experiment and does not turn the failed spike paths into a release gate pass.

## Compute and time estimates — no training performed

There is no matched published training benchmark for the chosen YOLOX-S/D-FINE-S eight-class job on all three requested machines. The [official RF-DETR COCO2017 training cookbook](https://rfdetr.roboflow.com/latest/cookbooks/train-coco2017/) supplies a reference: Nano 384px, 118,287 train + 5,000 val, torch 2.11.0+cu128, September 11–12 2026, BF16 with compile. It reports **7.2 min/epoch on RTX PRO 6000 Blackwell 96GB (batch 128, 289 img/s)** and **35 min on L4 24GB (batch 32, 56 img/s)**. Older software takes 65/97 min respectively. Its A100 settings are unmeasured starting points; it has no matched RTX 4090 or M4 Pro result. The same text confirms RF-DETR's backbone still initializes from DINOv2 when detector weights are disabled.

The throughput ranges below are **explicit budgeting assumptions**, informed by that 56–289 img/s reference but widened for a different model at 640px, smaller batches, software and host decoding. They are not measured transfer factors. Requested rates cannot be derived accurately from inference FPS or GPU FLOPs. MPS support/performance for the eventual training implementation has not been verified; the M4 numbers are a hypothetical FP32-compatible scenario, not a supported recipe. No hardware was benchmarked.

Conditional fine-tuning example: D-FINE-S COCO-only, **40,000 real + 7,500 synthetic = 47,500 images × 50 epochs = 2,375,000 image-visits**, assuming the owner later accepts grey checkpoint provenance and clears assets. Formula: `hours = image_visits / (assumed_images_per_second × 3,600) × 1.25`. The 25% reserve covers validation, startup and checkpoint overhead, not labelling, rendering, export or cloud transfer. Resolution 640; CUDA mixed precision, approximate batch 16–32 on RTX 4090 24GB / 32–64 on A100 40/80GB, reduce batch if memory requires. Batch is a proposal, not an observed fit.

| Hardware | Assumed train img/s | 50-epoch fine-tune hours | 150-epoch scratch hours | 300-epoch scratch hours | Evidence status |
| --- | --- | --- | --- | --- | --- |
| RTX 4090 24GB | 40–100 | 8.2–20.6 | 24.7–61.8 | 49.5–123.7 | CUDA planning assumption |
| A100 40/80GB | 50–150 | 5.5–16.5 | 16.5–49.5 | 33.0–99.0 | CUDA planning assumption |
| M4 Pro MPS | 2–8 | 103.1–412.3 | 309.2–1237.0 | 618.5–2474.0 | Hypothetical FP32-compatible implementation; unverified |

The recommended strict recipe uses YOLOX-S with full random initialization: **150 epochs as a capped exploratory run; up to 300 if public validation supports continuing**, rather than pretending 50-epoch warm-start costs apply. The original YOLOX recipe uses a 300-epoch schedule; our smaller class/data scope does not guarantee convergence sooner. With synthetic excluded, multiply the table by **40,000/47,500 = 0.8421**. Real-only and real+synthetic, three seeds each, require six runs: multiply a per-run budget accordingly (and budget data preparation separately). Multi-scale/Mosaic/MixUp and worker performance may move times outside these ranges.

Prefer a CUDA pilot if approved: a later short throughput-only training pilot must measure actual epochs and validate compatibility before a full run. For a 300-epoch strict first run reserve roughly **50–125 RTX 4090 GPU-hours** or **35–100 A100 GPU-hours**, with an explicit stop/cost cap; no GPU rental was started. Monetary budget = chosen provider's GPU-hour rate × approved hours + storage/egress; no current price quote was obtained. Keep original consented-home video and labels local even if public filtered data is eventually trained in the cloud. M4 Pro may be useful for data tooling; weeks-long training and implementation compatibility remain unproven. Synthetic render time for 7,500 views is unmeasured and excluded.

## Held-out real-home evaluation plan

The go/no-go dataset requirement is **≥20 distinct relevant physical instances per evaluated class across ≥3 independent homes**. Twenty repeated boxes of one fixture do not satisfy it. This audit does not weaken that rule. The prior [spike results](M8-01a-results.md) provide one-home labelled-object counts, not a survey of prevalence or every item in that home. The reviewed set contained 35 identity-reliable physical objects; spotlight IDs were reused and are unusable for density estimates.

| Classes observed in the spike | Reliable objects in the one-home labelled set | Homes if that density repeated: max(3, ceil(20/n)) |
| --- | --- | --- |
| refrigerator, oven, hob, range_hood, dishwasher, dryer, air_conditioner, pendant_light, mirror, tv_unit, television, water_dispenser | 1 | 20 |
| chandelier, potted_plant, glass_door, radiator | 2 | 10 |
| curtain, rug | 3 | 7 |
| painting_frame (broad wall art) | 9 | 3 |

These are arithmetic lower planning counts, not prevalence estimates. Microwave, washing_machine, floor_lamp and table_lamp had **zero labelled positive objects**, so no finite home count can be inferred from this home. Washer-dryer units were labelled as dryer by the owner. The 16 new high-value classes were not part of the spike inventory; their density is **unmeasured**, not zero. Spotlight requires fresh unique physical fixture IDs and exhaustive visibility review; do not reuse its old IDs as distinct spots.

For the proposed eight classes, mirror and TV each had one labelled object; **20–25 consenting held-out homes** is a realistic starting recruitment target, with prescreening for at least one of each and at least 20 physical objects per class overall. Furniture-density assumptions to confirm in a separate 3–5-home pilot: sofa 1–2/home, chair 4–8, table 2–4, bed 2–3, shelving 1–3, cabinet 4–10. These are proposed capture assumptions, not measured counts. Ensure each class occurs in at least three homes and spread object styles/mounts/sizes; extend recruitment if a class misses 20. Keep 3–5 calibration homes separate from the blind test, and do not count the original spike home as unseen test data after repeated model decisions.

Capture **8–12 minutes per test home** across living room, bedrooms, kitchen/bathroom where consent permits: **160–300 test-video minutes** for 20–25 homes. At 60 reviewed keyframes/home this gives 1,200–1,500 labelled frames; keyframes are views, not additional instances. Pilot/calibration recruitment and footage are additional to this test allocation. At the spike's **202.61 active owner minutes per 60-frame home** (12.43 inventory + 190.18 labelling), budget roughly **67.5–84.4 active labelling hours** for the test set. Eight broad classes may reduce annotation effort; exhaustive dense fixtures may increase it. This rate is a one-owner, teacher-assisted planning anchor, not a guaranteed throughput.

For all 40 classes, the minimum is **800 distinct physical objects**, with every class represented in ≥3 homes. Twenty-five generic homes will not guarantee rare appliances, ceiling fans, combi boilers or water dispensers. Prescreen consenting homes by inventory, intentionally recruit homes containing scarce targets, and continue per-class collection until every threshold is met. Classes absent from the pilot need a prevalence survey, not an invented fixed 25-home sufficiency claim. A provisional 30–50-home recruitment envelope (240–600 video minutes at 8–12 min/home) is only a budget scenario and may still fail rare-class quotas. Do not authorize a full 40-class release on the eight-class test.

Privacy: obtain informed home-owner consent for evaluation, record without people where practical, process locally with scripts, and keep all pixel review owner-only. Do not upload private video/frames to cloud training, use them for synthetic backgrounds, or treat evaluation consent as training consent. Agent work uses annotation/metadata only. Keep timestamped label backups and stable home/object IDs; document ignored reflections, severe truncation and unlabelled regions. Delete transient frames/crops after metrics and show absence while retaining private labels/inventory/scalar results under the owner's retention policy. The prior spike's original-video deletion/retention decisions remain unchanged by this audit.

Freeze score thresholds on calibration homes; evaluate AP50, per-class precision/recall and physical-object recall using the existing ≥30%-of-labelled-views match rule, with a predefined matching/ignore protocol. Preserve negatives and false positives; no-GT class metrics are N/A where appropriate. Report fine-key and broad-group results separately, whole-object/home bootstrap intervals and Wilson intervals for object recall. At only three homes, home-level uncertainty is large. Include dense/occluded views and a separate spotlight slice when that class is ready; real phone latency is a later test, not inferred from desktop speed. No test homes enter training, tuning or synthetic scene construction.

## Owner decisions before a separate training task

| Decision | Proposed starting point | Unresolved condition |
| --- | --- | --- |
| Meaning of clean base weights | Full random YOLOX-S initialization | Decide whether permissive weights with mixed-source training ancestry are acceptable after review; D-FINE/RT-DETR are grey alternatives, RF-DETR's documented Objects365 recipe is excluded |
| First label scope | Eight broad keys listed above | Confirm coarsening for shelving/bookcases and table types; retain manual rare fixtures and framed-art subtype |
| GPU location | CUDA GPU; public filtered/procedural data only on any cloud host | Choose local RTX 4090 versus cloud A100, host/storage policy, credentials and private-data boundary |
| Experiment budget | One strict 150–300-epoch capped run, then validation-driven follow-ups | Approve GPU-hour/monetary stop cap; benchmark actual throughput before reserving six-run ablations |
| Training data rights and completeness | OI BY2 + LVIS allowed IDs, licence/attribution ledger | BY-SA/ID7 policy, incomplete-label masking or annotation budget; no unconditional legal-clearance conclusion |
| Synthetic data | Up to 15 category-matching dev products, after clearance | Confirm actual nonplaceholder shapes, vendor ML/render rights and texture/background licences; zero assets cleared by status alone |
| Consented evaluation collection | Pilot 3–5, separate calibration 3–5, blind test 20–25 homes for eight keys | Prescreen and fill ≥20 instances/≥3 homes for every class; rare 40-class extension may need targeted recruitment beyond generic home quota |

## Verification and reproducibility

All data checks passed: 40 unique class keys and valid source label IDs; usable ≤ commercial ≤ raw box counts; image counts ≤ mapped boxes; every per-class licence subtotal reconciles for train and val; zero LVIS-to-COCO join gaps; exact threshold buckets 20/6/14; selected scope image union/Flickr deduplication reconciles; read-only mode and SELECT-only query strings verified; all 30 retained source sizes and SHA-256 checks match; annotation ZIP members are JSON-only; offending documentation response is absent. This validates counting consistency, not pixel semantics, model performance, vendor rights or full commercial legality.

Local evidence is retained under `/tmp/keyif-clean-audit/results/` (`class-map.json`, `coverage-summary.json`, metadata summaries, `dev-catalogue.json`, `scope-deduplication.json`, `verification.json`, manifests and exception record). The `/tmp` files are temporary and not a durable repository dataset. No app/build/e2e tests apply to this document-only audit. The source downloads are checksum-frozen below; mutable repo documentation URLs describe the inspected 2026-10-12 snapshot, not immutable future content. Pinned HF card revisions are in the appendix URLs. Web text-only sources have no local downloaded-file checksum.

Actual local scripts/commands (directory explicit; these count already-downloaded annotations, not training):

```sh
cd /Users/ulasctmac/projects/keyif-mobile
UV_CACHE_DIR=/tmp/keyif-clean-audit/uv-cache /opt/homebrew/bin/uv venv --python /tmp/keyif-spike/python/cpython-3.12.14-macos-aarch64-none/bin/python3.12 /tmp/keyif-clean-audit/.venv
UV_CACHE_DIR=/tmp/keyif-clean-audit/uv-cache /opt/homebrew/bin/uv pip install --python /tmp/keyif-clean-audit/.venv/bin/python ijson==3.4.0.post0
/tmp/keyif-clean-audit/.venv/bin/python /tmp/keyif-clean-audit/scripts/freeze_class_map.py
/tmp/keyif-clean-audit/.venv/bin/python /tmp/keyif-clean-audit/scripts/count_coverage.py oi
/tmp/keyif-clean-audit/.venv/bin/python /tmp/keyif-clean-audit/scripts/count_coverage.py lvis
/tmp/keyif-clean-audit/.venv/bin/python /tmp/keyif-clean-audit/scripts/aggregate_coverage.py
/tmp/keyif-clean-audit/.venv/bin/python /tmp/keyif-clean-audit/scripts/dedupe_scope_metadata.py
/tmp/keyif-clean-audit/.venv/bin/python /tmp/keyif-clean-audit/scripts/verify_audit.py
```

The duplicate-count script's arithmetic is checked against the retained results; the preserved report uses the verified complete Flickr mapping, not an unverified pixel-duplicate claim. The annotation downloader was an explicit metadata/card/licence allowlist. Do not refetch the deleted cookbook HTML or follow Markdown image links. Model lineage configs and training-speed documents were inspected through text-only web output; their code examples were not executed.

DB query statements executed (connection startup is read-only; no BEGIN/SET/SHOW/writes):

**mode**

```sql
SELECT current_setting('transaction_read_only') AS read_only, current_database() AS database_name, now() AS observed_at
```

**totals**

```sql
SELECT (SELECT COUNT(*)::int FROM categories) AS categories,
 (SELECT COUNT(*)::int FROM products) AS products_all,
 (SELECT COUNT(*)::int FROM products WHERE deleted_at IS NULL) AS products_live,
 (SELECT COUNT(*)::int FROM assets_3d) AS asset_versions_all,
 (SELECT COUNT(*)::int FROM assets_3d WHERE status='VALIDATED') AS validated_versions_all,
 (SELECT COUNT(DISTINCT product_id)::int FROM assets_3d WHERE status='VALIDATED') AS validated_products_all
```

**categories**

```sql
SELECT c.slug,c.name, c.name_en, c.status::text AS category_status, pc.slug AS parent_slug,
 COUNT(DISTINCT p.id)::int AS live_products,
 COUNT(DISTINCT p.id) FILTER (WHERE p.status='ACTIVE')::int AS active_products,
 COUNT(a.id) FILTER (WHERE a.status='VALIDATED')::int AS validated_asset_versions,
 COUNT(DISTINCT p.id) FILTER (WHERE a.status='VALIDATED')::int AS validated_products,
 COUNT(a.id) FILTER (WHERE a.status='VALIDATED' AND a.is_current)::int AS current_validated_versions,
 COUNT(DISTINCT p.id) FILTER (WHERE a.status='VALIDATED' AND a.is_current AND (a.glb_url IS NOT NULL OR a.glb_object_key IS NOT NULL))::int AS current_validated_products_with_glb,
 COUNT(DISTINCT p.id) FILTER (WHERE p.status='ACTIVE' AND a.status='VALIDATED' AND a.is_current AND (a.glb_url IS NOT NULL OR a.glb_object_key IS NOT NULL))::int AS active_current_validated_products_with_glb
 FROM categories c LEFT JOIN categories pc ON pc.id=c.parent_id
 LEFT JOIN products p ON p.category_id=c.id AND p.deleted_at IS NULL
 LEFT JOIN assets_3d a ON a.product_id=p.id GROUP BY c.id,pc.slug ORDER BY c.slug
```

**fixture_supply**

```sql
SELECT c.slug,p.fixture_type::text AS fixture_type,p.anchor_type::text AS anchor_type,a.tier::text AS asset_tier,a.source_format::text AS source_format,
 COUNT(*)::int AS validated_versions,COUNT(DISTINCT p.id)::int AS validated_products,
 COUNT(*) FILTER (WHERE a.is_current)::int AS current_validated_versions,
 COUNT(DISTINCT p.id) FILTER (WHERE a.is_current AND (a.glb_url IS NOT NULL OR a.glb_object_key IS NOT NULL))::int AS current_products_with_glb
 FROM assets_3d a JOIN products p ON p.id=a.product_id JOIN categories c ON c.id=p.category_id
 WHERE a.status='VALIDATED' AND p.deleted_at IS NULL
 GROUP BY c.slug,p.fixture_type,p.anchor_type,a.tier,a.source_format ORDER BY c.slug,p.fixture_type,p.anchor_type,a.tier,a.source_format
```

## Appendix — downloaded-file bytes and SHA-256

Thirty retained annotation/metadata/card/licence/documentation files, **3,727,430,562 bytes total**. This excludes uv package/cache/runtime files, generated audit summaries and the deleted response exception. Package version is pinned above. Links identify the exact downloaded source; hashes cover file bytes on disk, not remote weights or images. No archive member was an image.

| Local file under downloads/ | Bytes | SHA-256 | Source |
| --- | --- | --- | --- |
| oi-classes.csv | 12,064 | `1839e0e7e84130ae281f7f67413768601b031581c0c42e7fc17527b8e2a99aa9` | [metadata/text](https://storage.googleapis.com/openimages/v7/oidv7-class-descriptions-boxable.csv) |
| oi-train-boxes.csv | 2,258,447,590 | `dfc9637907a6b105f87e435bac91a5ee9b29af3ff8391168f86c1d63879786b6` | [metadata/text](https://storage.googleapis.com/openimages/v6/oidv6-train-annotations-bbox.csv) |
| oi-validation-boxes.csv | 25,105,048 | `d8bbd59410af14835d7733165a7bb8a3f0213981b22dd5077b0b9f7878991ff2` | [metadata/text](https://storage.googleapis.com/openimages/v5/validation-annotations-bbox.csv) |
| oi-test-boxes.csv | 77,484,237 | `fe22e579b9453875601576859d14ef3304058165de139c66b725e599202bd7b1` | [metadata/text](https://storage.googleapis.com/openimages/v5/test-annotations-bbox.csv) |
| oi-train-images.csv | 638,407,721 | `05f3d68dbbb03728d1a37e51479f4f35c062b871e1a6cae8c4cefbe0e0c80ed0` | [metadata/text](https://storage.googleapis.com/openimages/2018_04/train/train-images-boxable-with-rotation.csv) |
| oi-validation-images.csv | 15,245,485 | `ed93a0e121fe345effdfc7359b848dbc64a1ff6778c8c73563157cb500b33a17` | [metadata/text](https://storage.googleapis.com/openimages/2018_04/validation/validation-images-with-rotation.csv) |
| oi-test-images.csv | 45,227,339 | `de55c6b8cbda32a79f4a20f28572d54e9c49d527a4006725675764074a51a36d` | [metadata/text](https://storage.googleapis.com/openimages/2018_04/test/test-images-with-rotation.csv) |
| lvis-train.json.zip | 350,264,821 | `334a4caa374030a7817cf050364525e910f7960f9b6968cef47cffbf3893f8ba` | [metadata/text](https://dl.fbaipublicfiles.com/LVIS/lvis_v1_train.json.zip) |
| lvis-val.json.zip | 64,026,968 | `5cae9a3c79aadb667550c2b5dcf7f4d86e059a41ec91ef690225b667e28e9ba5` | [metadata/text](https://dl.fbaipublicfiles.com/LVIS/lvis_v1_val.json.zip) |
| coco-annotations-2017.zip | 252,907,541 | `113a836d90195ee1f884e704da6304dfaaecff1f023f49b6ca93c4aaae470268` | [metadata/text](https://s3.amazonaws.com/images.cocodataset.org/annotations/annotations_trainval2017.zip) |
| oi-download-v7.html | 76,552 | `6d71544e85e5205878573bf489736927e9cc2c552e56878b5c8ff3a24803954a` | [metadata/text](https://storage.googleapis.com/openimages/web/download_v7.html) |
| oi-facts.html | 34,327 | `c3df3356e90f93b44c464241308506f335109e3b90a608ccf14553a37821a7d3` | [metadata/text](https://storage.googleapis.com/openimages/web/factsfigures.html) |
| dfine-README.md | 27,586 | `d723d80814f51790fde117a021de6a04e5ab2884d5992a46b8605a6578fbb218` | [metadata/text](https://raw.githubusercontent.com/Peterande/D-FINE/master/README.md) |
| dfine-LICENSE.txt | 11,357 | `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4` | [metadata/text](https://raw.githubusercontent.com/Peterande/D-FINE/master/LICENSE) |
| rfdetr-README.md | 27,901 | `c926dfdd1d5b325f291b302c90cf7c25ba4bb742beb0907093272b64e8aa0178` | [metadata/text](https://raw.githubusercontent.com/roboflow/rf-detr/develop/README.md) |
| rfdetr-LICENSE.txt | 11,345 | `8cabf52c61130fc97a7e5da5e3685ccf44841c0c53d6f881189369b136603cca` | [metadata/text](https://raw.githubusercontent.com/roboflow/rf-detr/develop/LICENSE) |
| rtdetr-README.md | 8,247 | `599e90b38354c7c5cb7f7f1679454fd0537a608b5feab5703210ba79353f30c9` | [metadata/text](https://raw.githubusercontent.com/lyuwenyu/RT-DETR/main/README.md) |
| rtdetr-LICENSE.txt | 11,357 | `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4` | [metadata/text](https://raw.githubusercontent.com/lyuwenyu/RT-DETR/main/LICENSE) |
| yolox-README.md | 13,314 | `023dbf0a5f2c48c944cc6220f9c4750febe2ceafc535445278455186bec7ec6b` | [metadata/text](https://raw.githubusercontent.com/Megvii-BaseDetection/YOLOX/main/README.md) |
| yolox-LICENSE.txt | 11,371 | `0ec3668d3274bcf29e8a29e9576d5a2cd96fc78d3c5bec4387355a796e5d9088` | [metadata/text](https://raw.githubusercontent.com/Megvii-BaseDetection/YOLOX/main/LICENSE) |
| dinov2-MODEL_CARD.md | 9,152 | `70ca59606bee0a5fbb1baec80e7e29a93cd7cfbe26ca1910c52a852c4aab09d0` | [metadata/text](https://raw.githubusercontent.com/facebookresearch/dinov2/main/MODEL_CARD.md) |
| dinov2-LICENSE.txt | 11,359 | `600cc67cc4cb2f5ea317dcfc687ad1c74dc4bec8782bbe9db0afd83513b935b7` | [metadata/text](https://raw.githubusercontent.com/facebookresearch/dinov2/main/LICENSE) |
| ustc-community--dfine-small-coco-MODEL_CARD.md | 2,811 | `b776f99f32e6419c5cecc4578b2ae176f59bdef5c72c10a89340530ac82a4f32` | [metadata/text](https://huggingface.co/ustc-community/dfine-small-coco/raw/f79e65b5fbb33ceb9d3ebba042955d7410c608f8/README.md) |
| ustc-community--dfine-nano-coco-MODEL_CARD.md | 2,809 | `49aff1e9de08165807d9581bc728f7d1a0f7944ba8a1913c3a2251e24cfbfaf9` | [metadata/text](https://huggingface.co/ustc-community/dfine-nano-coco/raw/066438d3d8f0da137a37b38fdf3368fd4afceced/README.md) |
| PekingU--rtdetr_v2_r18vd-MODEL_CARD.md | 3,542 | `4a26a3a6de73500f181e4edbc75b3f3f19ca6dde0fdaceeeb78167f223973305` | [metadata/text](https://huggingface.co/PekingU/rtdetr_v2_r18vd/raw/5650961749fa93567c0d46fc7f43ea4f9e914107/README.md) |
| timm--hgnetv2_b0.ssld_stage1_in22k_in1k-MODEL_CARD.md | 7,570 | `f7c9dc7b907ebb3172c5665eea2217095f7ecb48425e9e9241305d3da81c8bc6` | [metadata/text](https://huggingface.co/timm/hgnetv2_b0.ssld_stage1_in22k_in1k/raw/2f32985d843b1e415572adb1694056db376b76c6/README.md) |
| Paddle-HGNetV2-MODEL_CARD.md | 17,881 | `92e17ca05e02e40e6ce41464c2b79d50a2d8fe88c4e09686c2d95e6eb097a997` | [metadata/text](https://raw.githubusercontent.com/PaddlePaddle/PaddleClas/develop/docs/zh_CN/models/ImageNet1k/PP-HGNetV2.md) |
| rtdetrv2-README.md | 9,072 | `43c4b95deb8976111cf75129cb8bea38a678b82038eb3c4f7a99be1ed130ec93` | [metadata/text](https://raw.githubusercontent.com/lyuwenyu/RT-DETR/main/rtdetrv2_pytorch/README.md) |
| yolox-training-notes.md | 1,807 | `33886c8b1626c1f9df8024592b656128c4d889b91638df9a5858588af44567be` | [metadata/text](https://raw.githubusercontent.com/Megvii-BaseDetection/YOLOX/main/docs/updates_note.md) |
| lvis-README.md | 2,388 | `88a6e7fee2963bb43b6269d3dad94f57b56cf0f37c54199b0de51dbac9800847` | [metadata/text](https://raw.githubusercontent.com/lvis-dataset/lvis-api/master/README.md) |

**Annotation JSON members streamed from the archives** (not extra image downloads):

| Archive / JSON member | Uncompressed bytes | SHA-256 |
| --- | --- | --- |
| coco-annotations-2017.zip / annotations/instances_train2017.json | 469,785,474 | `610fce4944abdeb15354cc765333805529359d12d88f2f711393ca586901d01d` |
| coco-annotations-2017.zip / annotations/instances_val2017.json | 19,987,840 | `e8c7f7908f1d7278341fae127d0da654f102f11bd7b21d8aeefa635b8c810b6f` |
| lvis-train.json.zip / lvis_v1_train.json | 1,097,154,875 | `3741bead824ff960d4f3780a33988588289a58fa3505ee8a6fb7d6a7b1629487` |
| lvis-val.json.zip / lvis_v1_val.json | 201,235,232 | `2bf946b92c3037f53c172d80017f5b74ea035f00a21b20e0766b3b638b2363f9` |

**Deleted documentation-response exception:** source [RF-DETR training cookbook](https://rfdetr.roboflow.com/latest/cookbooks/train-coco2017/), former file `rfdetr-training-cookbook.html`, **734,302 bytes**, SHA-256 `8e94855ce57233b8bb178404936840b84a5cf1c4364333aa108b2a8328744755`. Embedded image payload never decoded/viewed/displayed; file deleted and absence verified. This is disclosed as a rule breach, not counted as a compliant retained metadata file.

**Frozen mapping and local evidence checksums:**

| Generated metadata evidence under results/ | Bytes | SHA-256 |
| --- | --- | --- |
| class-map.json | 54,465 | `6581b0c96025aaec041b5aa4df1b0c21830787e0529a865587b08a5869ff67eb` |
| coverage-summary.json | 151,310 | `b40433b50caf89186cd67c757655d953d9d7d9d35b8d163c1b60b6c5de40ae5e` |
| oi-metadata-summary.json | 600 | `8867ed0033fe7babda41d866ba8e3ea6b3639cd7d7af5a9f9b4b17f423f164f6` |
| lvis-metadata-summary.json | 504 | `369250ebfd04f6aec98222f1d8baf76452f6a21bfaee42fcf9e0f32e5f1bafd5` |
| dev-catalogue.json | 19,593 | `f820636e398249cb7768e31673d8f37fb6ef0bb4769390e0cbcbe737a591fc55` |
| scope-deduplication.json | 474 | `6c319d58545ab86d5a92234914959072145e96781a65373f7399f774fc0ff36d` |
| training-speed-evidence.json | 1,080 | `254c18106dac00a5fe4c8d37146fc9e82cb4072a23770e0a74a97cdccd58844e` |
| verification.json | 1,043 | `ed54d04b4ee0b5febb5358fe683483e74d082d5e87d066a14da8fed8ee65b589` |
| download-manifest.json | 8,071 | `52df4ff8567551dbb23c6ccd6c81a5ede57c94040d0dfc95e431a2f18b91eece` |
| documentation-response-exception.json | 377 | `bacf1bb1b187e9e3e85b4dbc5921b827d4e3aa5769832c53eaf72aa3cc42f6b3` |

Taxonomy draft read from `feature/mobile-m8:docs/tasks/mobile/M8-03-taxonomy-draft.md`: SHA-256 `6d595ad77608efaae28b15fe1fead593489e26132339370b8d36017f22a24721`. No branch checkout or draft mutation occurred.
