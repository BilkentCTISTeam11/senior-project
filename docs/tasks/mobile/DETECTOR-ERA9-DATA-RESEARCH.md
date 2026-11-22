# Era9 data research: licence-clean public images for low-box classes

Status: research only, 2026-11-22. Nothing was downloaded into the repo, run on the server or committed. Measurements were taken
2026-11-21/22 from the public Wikimedia Commons API, the Open Images annotation file, the LVIS v1 train file and the pages cited below.
Every number is either measured (marked M), copied from a cited page (marked C) or an estimate (marked E). Where an API call failed
or a page could not be read, the text says so.

Inputs read: `DETECTOR-ERA8B-SPEC.md` (Part B, Run log), `DETECTOR-ERA8-COMMONS-HOLDOUT-SPEC.md`, `DETECTOR-ERA8-EXPORT-SPEC.md`,
`DETECTOR-STAIRS-RESEARCH.md`, `DETECTOR-STAIRS-REVIEW-RULES.md`, `DETECTOR-LIGHTING-EXTENSION.md`, `DETECTOR-ERA7-REVIEW-RULES.md`,
`DETECTOR-ERA7-public-map-proposal.md`, `configs/final-2026-11-era8b-all60.yaml`, `export.py` (`licence_kind`, `KNOWN_LICENCES`),
`commons_holdout.py`. The Commons fetch script of the stairs work was a scratchpad file and is not in the repo (see section 5).

## 0. Headline findings

1. **Commons alone is unlikely to reach 150-300 labelled images for most of these classes.** The relevant Commons root categories hold 14-500 files
   each at depth 0 (M, section 3). A bounded depth-1 walk of 9 priority-A roots (section 3.5) raised the bitmap counts 0.9-8.7x (Showers 248 to 524,
   Radiators 48 to 295, Smoke detectors 163 to 262, Electric fans 51 to 442, Ceiling light fixtures 302 to 639, Waste containers 347 to 596), but the added files are largely junk subcategories
   (communal showers, engine-cooling radiators, centrifugal fans, samovars, "Square photos of waste containers"). After removing diagrams, museum pieces,
   outdoor and product shots, the realistic usable supply is about 20-150 images per class (E, judged from 8 thumbnail contact sheets of 12 files each, so +/- 50%; depth-1 subcategories
   not individually viewed). Deeper walks (depth 2-3) were not run, so this is a lower bound on raw files and the A/B decision should be re-checked after a full walk.
2. **Open Images and LVIS already contain far more boxed images than era8b trains on** for several of the "very few" classes, and
   they need no labelling (M, section 4). Examples (Open Images train boxes / LVIS train boxes): waste container 1,807 / trash_can 2,722
   (era8b train: `trash_can` 6), mechanical fan 681 / fan 737 (train 12), shower 235 (train 0), stool 1,254 / 583 (train 118),
   piano 1,374 / 126 (train 148), whiteboard 1,003 (train 85), window blind 570 (train 133). Either the OI/LVIS class map does not map
   these, or the caps cut them. This is **VERIFY (server)**: `meta/results/class-map.json` and the `public prepare` per-class counts are
   not in the repo. It is the cheapest first step of era9 (section 7, step 0).
3. **LVIS licence caveat (M):** only about 14-47 percent of LVIS images per class carry a licence the policy accepts (COCO licence ids 4, 5,
   7, 8; median about 25 percent). The rest are NC/ND. Example: `trash_can` 1,883 images, 501 allowed.
4. **Commons licences are rarely the limiter (M):** of 2,338 sampled files (43 classes; classes overlap in the sample), 54.5% CC BY-SA, 24.5% CC0/PD, 16.6% CC BY,
   3.5% "No restrictions" (81 files, Flickr Commons style; concentrated in water_heater 20 of 60, heater 14 of 70, floor_lamp 17 of 70, vacuum_cleaner 8 of 70),
   0.9% other (GFDL, OGL, KOGL, "Copyrighted free use", GPL). "No restrictions" and the "other" strings **fail `export.licence_kind` today** and need an owner decision or must be dropped
   (open question 8).
5. **Little or no Commons supply** (M for the counts, E for the usable figures): `troffer_light` (search 0-2 hits for English queries, **but `Category:Grille lamps` holds 106 files,
   and a contact sheet of 12 shows louvred troffers in office and corridor interiors, 11 of 12 contain one, so E 60-90 usable; same-region clustering likely**), `linear_light` (0-1), `surface_spotlight` (14 files in two categories),
   `led_panel` (about 60 usable, E), `combi_boiler` (no such category; 137 files in boiler categories, E 40-60 usable), and nothing public for `tv_upper_module` and `box`. These need owner photos or more home frames.
6. **Rejected sources:** Pixabay and Pexels (terms prohibit bulk copying and scraping "for machine learning purposes"), Unsplash (terms prohibit use of images "in connection with any machine learning and/or artificial intelligence datasets"),
   ADE20K and Objects365 (academic/non-commercial image terms), Places365, SUN RGB-D, Visual Genome (image rights unclear).
   Flickr direct API (storage restriction) is "maybe, not recommended" (section 4.3).
7. **Wikimedia rate limits bite (M):** with a generic User-Agent the API answered HTTP 429 for long stretches, so the survey took about
   3 hours for 43 classes. The real fetch needs the Wikimedia User-Agent policy (client name + contact) and at most 2-3 concurrent requests.

## 1. Summary table

Columns: train boxes = era8b export train split (from the task brief). Commons raw = sum of file counts of the listed categories (M,
`categoryinfo`, includes non-bitmap files). Usable = E (Commons images where the object is clearly visible in an interior or realistic
context, after junk and leakage). OI/LVIS = boxes in the full train annotation files (M), not yet filtered by our caps or licence.
Priority: A = do first, B = second wave, C = skip labelling (existing counts plus OI/LVIS remap are enough) or no source.

| class (train boxes) | best sources | usable images (E) | main difficulty | prio |
|---|---|---|---|---|
| shower (0) | Commons `Showers`, `Shower cabins`, `Shower heads`; OI Shower 235 boxes; LVIS shower_head 450 | Commons 100-140; OI about 200 | head vs enclosure vs fixture: needs a class definition (open question 1); historic photos | A |
| radiator (3), towel_radiator (0), heater (11) | Commons `Radiators`, `Cast iron radiators`, `Heated towel rails`, `Space heaters`, `Electric heaters`, `Fan heaters`; LVIS radiator 195, heater 64; OI Heater 35 | radiator 60-80, towel 15-20, heater 60-80 | cast-iron antiques and museum pieces; heater vs radiator vs towel_radiator; vent grilles | A (one scoped batch) |
| water_heater (1), combi_boiler (0) | Commons `Water heating devices`, `Gas-powered tankless water heaters`, `Domestic boilers`, `Heating boilers`, `Boilers in the Netherlands`; search "wall-hung gas boiler" 129 hits | water_heater 50-70, combi_boiler 40-60 | industrial boilers, cut-aways and diagrams dominate; boiler vs water heater are one look | A (one batch) |
| robot_vacuum (9), vacuum_cleaner (65) | Commons `Robotic vacuum cleaners` 66, `Vacuum cleaners` 175; LVIS vacuum_cleaner 38 | robot 45-55, vacuum 70-90 | robot images are product-like (still on floors, 9 of 12 usable in contact sheet) | A |
| smoke_detector (21) | Commons `Smoke detectors` 163 (31 subcats) | 45-60 | tiny object, ceiling-mounted; many fire-system, heat or sprinkler images; one author gave 14 of 70 sampled | A |
| fan (12), air_cooler (8), ceiling fan is a separate class | Commons `Electric fans`, `Pedestal fans`, `Box fans`, `Evaporative coolers`; OI Mechanical fan 681, Ceiling fan 478; LVIS fan 737 | fan 60-80, air_cooler 15-25 | air_cooler is rare; evaporative cooler category is industrial; fan vs ceiling_fan | A |
| ceiling_light (0), pendant_light (156), led_panel (0), troffer_light (0), linear_light (233), surface_spotlight (37) | Commons `Ceiling light fixtures` 302 (depth 1: 639 incl. `Grille lamps` 106, `Recessed light fixtures` 103, `Hanging ceiling light fixtures` 95, `Flush mount ceiling lights` 42), `LED lighting` 267 | ceiling_light 40-70, troffer 60-90 (`Grille lamps`), led_panel 40-60, surface_spotlight 5-10, linear_light 0-5 | category "Ceiling light fixtures" is mostly pendants and lanterns (contact sheet); troffer/linear almost absent | A for ceiling_light and troffer_light, B rest |
| trash_can (6) | OI Waste container 1,807 / 1,020 images; LVIS trash_can 2,722 boxes, 501 allowed images; Commons `Waste containers` 347 | Commons 40-60 (mostly outdoor) | Commons is street bins (1 of 12 indoor); use OI/LVIS | A via remap |
| computer_case (0) | Commons `Computer cases` 62, `Desktop computers` 210 | 50-80 | product cut-outs and internals; desktop vs monitor vs case | B |
| freezer (16), dryer (35), water_dispenser (38), coat_rack (19) | Commons `Chest freezers` 70, `Freezers` 25, `Clothes dryers` 78, `Water coolers` 74, `Coat racks` 47 + `Coat hooks` 29 | freezer 40-50, dryer 35-45, water_dispenser 35-45, coat_rack 30-40 | small pools; freezer vs refrigerator | B |
| security_camera (92), range_hood (60), hob (92), kitchen_units (25), small_appliance (259), speaker (241) | Commons `Security cameras` 263, `Cooktops` 35 (+ `Cookers`), `Kitchens` 319, `Kitchen cabinets` 58, `Electric kettles` etc. 514, `Loudspeakers` 265; LVIS fume_hood 208, speaker 2,029, stove 1,133 | camera 60-90, range_hood 30-50, hob 40-60, kitchen_units 120-170, small_appliance 150-250, speaker 120-160 | many outdoor cameras; no range-hood category; kitchen_units needs a box rule for whole fitted runs | B |
| floor_lamp (76), table_lamp (81), wall_sconce (209), chandelier (303) | Commons `Floor lamps` 50, `Table lamps` 191, `Desk lamps` 103, `Sconces (interior lighting fixtures)` 316, `Wall lamps` 145, `Chandeliers` 112; OI Lamp 3,663; LVIS table_lamp 81, chandelier 392 | floor 25-35, table 80-110, sconce 120-160, chandelier 50-70 | sconces are mostly historic candle holders; OI/LVIS "Lamp" is not split by type | B (sconce, table), C (chandelier, floor) |
| already covered: whiteboard (85), printer (92), office_chair (105), stool (118), roller_blind (133), piano (148), filing_cabinet (201), glass_door (180) | Commons `Whiteboards` 219, `Printers` 192 (+ laser/inkjet 169), `Office chairs` 52 + `Swivel chairs` 178, `Stools` 178 + `Bar stools` 74, `Window blinds` 200 + `Roller shades` 38 + `Venetian blinds` 137, `Upright pianos` 123 + `Grand pianos` 577, `Filing cabinets` 132, `Glass doors` 130; OI: whiteboard 1,003, printer 263, stool 1,254, window blind 570, piano 1,374, filing cabinet 374 | 50-180 each | OI/LVIS likely already supply; check caps before labelling | C (re-check after step 0) |
| air_conditioner (215), dishwasher (240), box (167), tv_upper_module (181) | Commons `Air conditioners` 184, `Dishwashers` 124; OI Dishwasher 92, Box 5,364; LVIS air_conditioner 1,081 | AC 80-100, dishwasher 55-70 | box and tv_upper_module have no public definition-matching source | C |

Notes: `Water heaters`, `Ceiling lamps`, `Wall sconces`, `Table fans`, `Robot vacuum cleaners`, `Waste bins`, `Roller blinds` and `Coffee makers` are empty on
Commons (0 files, 0 subcategories; likely category redirects, not checked); the populated names are the ones in the table. About 50 other guessed
names returned "missing" (for example `Radiators (heating)`, `Towel radiators`, `Troffers`, `Smoke alarms`, `Hobs`, `Cooker hoods`, `Fitted kitchens`).

## 2. Licence policy and manifest format to reuse

- `export.licence_kind` (`export.py:82-100`) accepts CC0, public domain (`PD`, `PD-*`), CC BY and CC BY-SA of any version and
  jurisdiction suffix, and refuses anything with an `nc` or `nd` token. Commons `LicenseShortName` strings are matched by `_COMMONS`.
  Measured strings that would be **refused** (all from the 2,338-file sample): "No restrictions" (81), "GFDL 1.2" (6), "OGL v1.0"/"OGL 3" (5), "Copyrighted free use" (3),
  "GPL" (2), "KOGL Type 1" (1), bare "Attribution" (5, needs a manual look at the file page).
- Manifest row (the Commons stairs manifest, `commons_holdout.py:MANIFEST_FIELDS`): `file`, `title`, `author`, `licence`,
  `licence_url`, `sha256`, `source_url` (the File: page), `split`, `roots` (the category it was found under), `bytes`. Add for era9:
  `batch`, `query_or_category`, `flickr_id` (from the title pattern `(NNNNNNNNN).ext` or the file page), `width`, `height`.
- ND images (CC BY-ND) are not allowed by `licence_kind`. Measured ND share in the Commons samples: 0 files (Commons does not host ND/NC).
- **"No restrictions" is refused by the code (M, read from `export.py`):** `KNOWN_LICENCES` knows only the URL `http://flickr.com/commons/usage/` (COCO id 7), and the plain string
  "No restrictions" matches neither `_CC_URL` nor `_COMMONS`, so `licence_kind` raises `DisallowedLicence`. The stairs research listed it as "needs per-image check". 81 of 2,338 sampled files carry it.
  The survey's own classifier had counted them as PD, so the first draft of this file overstated CC0/PD; the figures here are corrected. Needs an owner decision (open question 8).
  ND would only matter for Flickr/Openverse; list as "maybe, no" there.

## 3. Wikimedia Commons (measured)

### 3.1 Method
- API: `commons.wikimedia.org/w/api.php`, generic User-Agent `research-bot/1.0 (open-licence image survey; read-only API use)`, no personal data sent.
- Category sizes: `prop=categoryinfo` for 130 candidate names in 4 batched calls (`files`, `subcats`; the count excludes subcategory files).
- Pool and licence sample: `list=categorymembers&cmtype=file` on the largest listed category (up to 500 per call), bitmap extensions only
  (`jpg jpeg png webp tif tiff`), 35 random files, plus the top 40 hits of the first English search query (`srsearch=... filetype:bitmap`,
  namespace 6), 35 random of those. Licence and size from `prop=imageinfo&iiprop=extmetadata|size`. So **n = 35 category sample + up to 35 query
  sample per class** (some classes have fewer because the query returned fewer hits; n is in the table). **Where n < 30 (troffer_light 2, linear_light 1, surface_spotlight 9) the whole pool was smaller than the sample**, so those rows are not a licence estimate.
- Search hit counts are CirrusSearch word matches (`totalhits`). Multi-word English phrases give small, believable numbers; single words,
  and especially non-English single words (`Mülleimer` 132,823, `beyaz tahta` 232,173, `Warmwasserspeicher` 721,319), match page text across
  languages and are noise. Counts below use English phrases only. Search hits are not verified photographs.
- Not done: recursive walks of every subcategory except the bounded depth-1 pass of 9 A roots in section 3.5 (the first full walk hit rate limits; the stairs work did depth 3 and found that
  "by country/by century" subtrees are mostly junk). So the depth-0 sizes in 3.2 are lower bounds of what a walk finds and upper bounds of what is usable. An earlier depth-1 attempt in the survey's first script
  (4 radiator categories unioned) saw 328 bitmap files against 69 at depth 0 for the largest one; section 3.5 gives the single-root figure (295).
- Images viewed: 8 contact sheets of 12 category-sample files each (shower, smoke_detector, robot_vacuum, radiator, water_heater, trash_can,
  ceiling_light, `Grille lamps`); only to judge relevance, nothing stored in the repo. They are public Commons images.

### 3.2 Per-class measurements
`Lic%` = share of the pooled sample (category + query) as CC0-PD / CC BY / CC BY-SA / other-or-"No restrictions" (the last group fails `licence_kind` today, see section 2). `Mpix` = median megapixels of the sample (range in
the raw data: 0.01-122 Mpix). Search = English phrase hits (M).

| class | categories (files) | pool bitmap files | n | Lic% PD/BY/SA/oth | Mpix | search hits (phrase) | random sampled titles (not curated) |
|---|---|---|---|---|---|---|---|
| radiator | Radiators 48, Cast iron radiators 69, Sheet metal radiators 20, Finned tube radiators 9 | 69 (largest cat) | 70 | 14/13/67/5 | 8.0 | "radiator heating room" 705; "panel radiator wall" 88 | Radevormwald Dahlerau - Wülfingmuseum 43 i; Venice, Castello, Arsenale, radiator; Turning on a thermostat |
| towel_radiator | Heated towel rails 24 | 23 | 51 | 4/24/67/6 | 6.8 | "heated towel rail" 28 | Полотенцесушитель; Master radiator (1); Handtuchwärmer - Badheizkörper |
| heater | Space heaters 33, Electric heaters 68, Fan heaters 40, Convection heaters 11, Oil heaters 4 | 67 | 70 | 30/14/36/20 | 3.0 | "electric space heater" 95; "fan heater" 309; "oil-filled radiator" 66 | Küttekaabel1; Small Chicken Egg Incubator overhead; Piper PA-12 Super Cruiser - DPLA - b7e0d4c |
| water_heater | Water heating devices 138, Gas-powered tankless 68, Hot water storage tanks 38, Immersion heaters 23 | 137 | 60 | 40/3/23/33 | 3.5 | "electric water heater boiler tank" 25 | Handyman project to disassemble hot water ; REA, "Woman turning the nozzle" - NARA - 1; Thermosiphon solar water heating system |
| combi_boiler | Domestic boilers 53, Heating boilers 43, Condensing boilers 12, Boilers in the Netherlands 29 | 52 | 70 | 26/6/63/5 | 6.4 | "wall-hung gas boiler" 129; "combi boiler" 14; "chaudiere murale" 33 | EcoCute; 20150913 boiler of the vegetable tallow fa; Caldaia 4 |
| shower | Showers 248, Shower cabins 17, Shower heads 52 | 237 | 60 | 37/17/45/2 | 5.5 | "shower cabin bathroom" 25; "shower enclosure glass" 14 | GD 廣東省 Guangdong DG 東莞市 DongGuan 家具大道 Jiaj; Shower 2 Belgium; Fehérváristrasse 63G, 2026 Érd |
| led_panel | LED lighting 267 | 262 | 70 | 4/30/66/0 | 10.1 | "LED panel light ceiling" 541; "recessed LED panel office" 522; "flat LED ceiling panel" 44 | Blue LED Photoelectric Effect; AERO Friedrichshafen 2018, Friedrichshafen; Rubens, Sir Peter Paul - Saint Barbara fle |
| troffer_light | none by that name; `Grille lamps` 106 (found later, section 3.5) | 106 | 2 (query only) | - | - | "troffer light" 2; "louvre fluorescent light fixture" 0; "Rasterleuchte" 1 | none |
| ceiling_light | Ceiling light fixtures 302, Recessed light fixtures 103, Hanging ceiling light fixtures 95, Dome lights 6 | 302 | 60 | 22/15/58/5 | 8.7 | "ceiling light fixture flush mount" 25 | RAS lamp; Lamp ampudia; Flush Mount, John Pierpont Morgan residenc |
| surface_spotlight | Spotlights 5, Track lighting 9 | 9 | 9 | 11/22/67/0 | 12.7 | "track lighting spotlight interior" 3 | 赤を基調とした (53324032285); Per by David Levine; Track lighting |
| linear_light | none found | - | 1 | 100/0/0/0 | - | "linear LED light fixture" 1 | Fluorescent light strip 2 tube |
| wall_sconce | Sconces (interior lighting fixtures) 316, Wall lamps 145 | 316 | 70 | 16/17/67/0 | 10.0 | "wall sconce interior" 1,526 (noise); "wall lamp bedroom" 54 | Paris - Passage des princes; BE Kursaal dark lamp 2; FIRST FLOOR, CLARK ROOM, DETAIL OF WALL SC |
| chandelier | Chandeliers 112 | 110 | 70 | 26/24/49/1 | 12.2 | "chandelier living room" 111 | David Cohen 2016-12-29 (Unsplash); OpticalMetaphor; Group Listening to the Piano, Living Room  |
| pendant_light | Pendant lights 70, Hanging ceiling light fixtures 95 | 95 | 36 | 28/19/53/0 | 2.7 | "pendant lamp dining table" 1 | Cut glass pendant light fitting (Forty Yea; Fotothek df roe-neg 0006511 005 Besucher a; Detalj sa ulazne kapije |
| floor_lamp | Floor lamps 50 | 49 | 70 | 21/16/37/25 | 5.4 | "floor lamp living room" 71 | LC-LU-02-A "Diabolo" floor lamp designed b; Luminaria Serpente; Gordon-Van Tine homes (1921) (14759379456) |
| table_lamp | Table lamps 191, Desk lamps 103 | 189 | 55 | 20/22/55/4 | 6.8 | "table lamp bedside" 20 | Carnegie Museum of Art - lamp 2; Tischlampe di Carl Jakob Jucker (left, 192; White desk light |
| computer_case | Computer cases 62, Desktop computers 210 | 206 | 44 | 27/9/64/0 | 4.0 | "computer tower case desktop PC" 9 | SCO office interior Murray Hill New Jersey; Acer Acerpower ST - 2; Antec ISK110 mini-PC rear |
| robot_vacuum | Robotic vacuum cleaners 66 | 58 | 70 | 10/23/64/3 | 8.0 | "robot vacuum cleaner floor" 114 | Robot Vacuum - Charging (50841204983); Robotic vacuum cleaner in the Church of th; Legee-7d---gif-в-разборе (1).gif |
| vacuum_cleaner | Vacuum cleaners 175 | 165 | 70 | 21/24/41/12 | 5.0 | "vacuum cleaner household" 35 | GER — BW — Uhldingen-Mühlhofen — Unteruhld; Out-of-place artifact (23391932509); - panoramio - Gizerlerbosch (1) |
| trash_can | Waste containers 347, Wheelie bins 110 | 344 | 69 | 32/10/57/1 | 7.7 | "waste bin kitchen" 34; "trash can indoor" 6 | Kilby Hotel site in High Point; Seagull scavenge trash bin; Pig Food- Women's Voluntary Service Collec |
| fan | Electric fans 51, Pedestal fans 86, Box fans 32 | 86 | 47 | 30/13/53/4 | 7.8 | "pedestal fan room" 12; "electric table fan" 90 | Old electric fans in a store window, Utrec; 금성 냉장고 GR-120; Thai Charoen Phat Thai - 2017-04-15 (009) |
| air_cooler | Evaporative coolers 50 | 46 | 36 | 14/17/69/0 | 8.0 | "evaporative air cooler portable" 1; "air cooler room" 86 | Aledo Opera House evaporative cooling fan; Raffrescatori evaporativi Electroline e In; Room cooler |
| air_conditioner | Air conditioners 184 | - | 35 | 17/17/60/6 | 5.0 | phrase counts 0 | FEMA - 14188 - Photograph by Mark Wolfe ta; Ventilatore centrifugo impianto climatizza; Snow covering outdoor air conditioning uni |
| smoke_detector | Smoke detectors 163 | 152 | 70 | 39/27/33/1 | 8.0 | "smoke detector ceiling" 35 | Rilevatore fumo 2; Smoke detector 02; Horse Trailer with Living Quarters Video W |
| security_camera | Security cameras 263 | 258 | 70 | 10/4/86/0 | 15.0 | "security camera indoor" 57 | CCTV control room monitor wall; CCTV Cameras; Dülmen, Kirchspiel, ehem. Sondermunitionsl |
| water_dispenser | Water coolers 74 | 73 | 38 | 24/13/63/0 | 9.9 | "water dispenser bottle" 22 | National Museum of African American Histor; Hotelo Neo (Krasnojarsko) 11; 0819 water cooler (3049711548) |
| freezer | Freezers 25, Chest freezers 70 | 70 | 70 | 16/19/61/4 | 9.0 | "chest freezer" (noise) | Cold storage (3458256320); En masque de protection; Taux de possession de congélateur des ména |
| dryer | Clothes dryers 78 | 77 | 70 | 16/16/67/1 | 6.0 | "tumble dryer" 225; "clothes dryer laundry room" 19 | Lehorgailua-115; TEW TCD-4.5NS 20130528; Secador de ropa Mocama b |
| dishwasher | Dishwashers 124 | 115 | 43 | 7/30/60/2 | 8.0 | "dishwasher kitchen built-in" 8 | Christmas Diswasher 2005; Exemple d'installation d'un conduit de lum; City Light truck poster, circa 1963 (52689 |
| range_hood | no category (`Range hoods` 1 file) | - | 35 (query) | 26/3/69/3 | 8.0 | "range hood kitchen" 262 | Traces of range and hood, interior of kitc; Long-uncleaned kitchen hood filter; Long-uncleaned kitchen hood filter, close- |
| hob | Cooktops 35 (also `Cookers` 159, `Cooking stoves` 520, not sampled) | 35 | 35 | 20/9/71/0 | 6.0 | "gas hob cooktop" 1 | HK Central IFC 21th Floor - Double Cove Sh; Myrstugan kök 2012a; Fuoco! |
| kitchen_units | Kitchen cabinets 58, Kitchens 319 | 313 | 70 | 43/40/17/0 | 5.5 | "modern kitchen cabinets" 310; "fitted kitchen interior" 81 | The First Thanksgiving Dinner - A Play for; Changelings Here; EFTA00000961 - Modern kitchen with white c |
| coat_rack | Coat racks 47, Coat hooks 29 | 46 | 35 | 17/17/60/6 | 9.6 | "coat rack hallway" 0 | Charles Johnson untitled self-portrait; Palácio Cruz e Sousa 014; Wrought iron coat stand and umbrella stand |
| whiteboard | Whiteboards 219 | 218 | 38 | 18/8/74/0 | 5.2 | "whiteboard meeting room" 3 | Brightened-3-whiteboard; Science! I (18307578); Mobile surveillance primer (14265626824) |
| printer | Printers 192, Laser printers 101, Inkjet printers 68 | 172 | 70 | 51/7/37/4 | 0.9 | "laser printer" 683; "office printer desk" 136 | Divinity Mall, Nayandahalli, Bangalore (20; Mutoh 3; EFTA00000030 - Small office nook with shel |
| office_chair | Office chairs 52, Swivel chairs 178 | 169 | 70 | 63/16/21/0 | 2.8 | "swivel office chair" 214 | GT vs NC A&T basketball Dec 2016 - Buzz on; Thomas Alva Edison using his dictating mac; Desk chair (fauteuil de bureau) MET 73129 |
| stool | Stools 178, Bar stools 74 | 177 | 70 | 34/19/46/1 | 2.9 | "bar stool kitchen" 51 | Guhl tabourets; Petal5 stacking stools 1; EFTA00002072 - Hallway with gray wood floo |
| roller_blind | Window blinds 200, Roller shades 38, Venetian blinds 137 | 196 | 70 | 27/13/60/0 | 5.0 | "roller blind window" 64 | No1StPaulsWindow; 休日出勤 - panoramio; Interior of the Tokyo International Forum  |
| piano | Upright pianos 123, Digital pianos 54, Grand pianos 577 | 571 | 44 | 39/9/52/0 | 3.2 | "upright piano living room" 9 | Friedenau Kammersaal; Piano 2023; Piano (86177415) |
| glass_door | Glass doors 130 | 130 | 70 | 13/10/77/0 | 10.0 | "sliding glass door" 692 | Fitness centre at Tara Angkor Hotel (59179; QingDaoJinJing brand on Glassdoor of Benga; Heiligengrabe, Kloster Stift zum Heiligeng |
| filing_cabinet | Filing cabinets 132 | 131 | 70 | 31/13/50/6 | 5.5 | "metal filing cabinet drawers" 46 | Macey Vertical Filing Cabinet 1903; Indeksering; Cabinet Intelligence and Research Office L |
| speaker | Loudspeakers 265, Bookshelf speakers 33, Smart speakers 10 | 260 | 35 | 17/14/69/0 | 9.5 | "smart speaker home" 65 | Ampex 620 speaker-amplifier; Daniel Schultz uses a bolt to make a DIY a; Rockville RAM12BT Speaker |
| small_appliance | Electric kettles 143, Toasters 42, Blenders 104, Rice cookers 134, Food processors 50, Sandwich makers 41 | 136 | 70 | 10/27/63/0 | 9.2 | "electric kettle kitchen" 393 | Electric kettle controller 5; JugElectric; Deleted Teakettle Geyser (late afternoon,  |

Observations:
- Pool sizes are small (median about 130 raw files). The stairs work had 505 labellable images only because the roots (`Staircases`, `Handrails`)
  hold thousands of files; no class here has that.
- **Category leakage:** `Ceiling light fixtures` is mostly hanging fixtures (contact sheet: 7 of 12 pendants/lanterns), so ceiling_light
  vs pendant_light labels must be decided per image. `Water heating devices` and `Boilers` are dominated by industrial boilers, cut-aways and
  diagrams (3 of 12 usable). `Waste containers` is street furniture. `Radiators` includes many antique cast-iron and museum photos but
  about half are plain interiors. `Smoke detectors` includes sprinkler pipes and fire alarm panels.
- **Same-author clusters (M):** led_panel 19 of 70 sampled files by one author (`w_lemay`); smoke_detector 14 of 70 by one uploader of
  trailer photos; small clusters (4-5) in shower, robot_vacuum. Cap per author (suggest 8 per class) to keep variety.
- **Licence share:** CC BY-SA dominates (about 55%); CC BY is highest for kitchen_units (40%), CC0/PD for office_chair (63%), water_heater (73%).
- **Typical size:** median 3-10 Mpix (fine for 1280 px long side). Minimum 0.01 Mpix exists (icons and scans): filter at 0.3 Mpix (about 600x500).

### 3.5 Depth-1 walk of nine priority-A roots (M, one process, up to 15 categories per root, bitmap files only)
| root | depth 0 files | depth-1 bitmap union | largest subcategories (files) | comment |
|---|---|---|---|---|
| Showers | 248 | 524 | Communal showers 145, People in showers 38, Shower icons 38, Hand showers 33 | communal and people categories: leakage, icons are not photos |
| Radiators | 48 | 295 | Radiators (engine cooling) 89, Cast iron radiators 69, Heated towel rails 24 | engine radiators are junk; real heating about 150 |
| Heating devices | 275 | 461 | Bed warmers 73, Aircraft engine heaters 26, Brasero 24, Heat sources for cooking 24 | mostly not our classes |
| Smoke detectors | 163 | 262 | Disassembled smoke detectors 60, Beam smoke detectors 13 | internals are not usable |
| Electric fans | 51 | 442 | Desk fans 139, Centrifugal fans 106, Air curtains 51, Box fans 32 | desk fans are relevant (+139), centrifugal and air curtains are not |
| Robotic vacuum cleaners | 66 | 58 | Valetudo (software) 3 | no extra files |
| Ceiling light fixtures | 302 | 639 | Grille lamps 106, Recessed light fixtures 103, Hanging ceiling light fixtures 95, Flush mount ceiling lights 42 | troffer candidates and flush mounts appear here (a 30-file sample of Grille lamps: 28 CC BY-SA, 2 CC0/PD; Flush mount ceiling lights: 23 CC BY-SA, 4 CC BY, 2 CC0/PD, 1 GFDL) |
| Domestic boilers | 53 | 211 | Samovars 87, Kondenzacni kotel Wolf 19, Junkers boilers 15 | samovars are junk; boiler brand categories give real wall-hung units |
| Waste containers | 347 | 596 | Square photos of waste containers 119, Quality images of waste containers 90, Waste containers in art 31 | quality/square sub-sets are the same files re-categorised, mostly street bins |

The union was counted without a licence or relevance filter. Subcategories beyond the first 15 per root and any depth 2+ were not walked. `Water heating devices`, `Air conditioners`,
`Freezers`, `Kitchens` and the B-priority roots were not depth-walked (they are in section 3.2 at depth 0 only). The depth-0 pool (`pool bitmap files` in 3.2) is the largest single category only.

### 3.3 Turkish, German and French queries
- Commons category names are English; Turkish, German and French words only match file titles and descriptions. Measured examples:
  `Heizkörper` 5,025, `radyatör` 28,902 (noise from page text), `chaudière murale` 33, `Rauchmelder` 445, `Dunstabzugshaube` 162, `Saugroboter` 114
  (equal to the English count, so mostly the same files), `davlumbaz` 4, `duş kabini` 0, `ofis koltuğu` 0, `havlupan` 0, `sebil su sebili` 2.
- Conclusion: foreign-language queries add little beyond English categories except for German and French hits on boilers and detectors; use
  them only to feed the manual candidate list, not as counts.

### 3.4 Junk categories seen
Diagrams and patent drawings (water heaters, boilers), museum objects (radiators, sconces, chandeliers), aircraft and car "radiators"
(under `Radiators`), computer fans and CPU coolers (`Electric fans`, `air cooler` search: Noctua/AMD coolers), street litter bins, holy-water
dispensers (`water dispenser` search), CCTV poles in streets, grand pianos in concert halls. Exclude by category blocklist plus the review tool's
`drop` for an image with no valid object.

## 4. Other sources

### 4.1 Open Images V7 (measured on the V6/V7 train box file)
- Licence: images CC BY 2.0, annotations CC BY 4.0; Google gives "no representations or warranties" about each image's licence, so verify
  per image (C: https://storage.googleapis.com/openimages/web/factsfigures_v7.html). The era8 code already pins the exact URL in `KNOWN_LICENCES`.
- Caveat: the counts include all box flags (`IsDepiction`, `IsGroupOf`, `IsOccluded` ...). The pipeline probably drops depictions and group boxes, so these are upper bounds.
- Train boxes total 14,610,229 (C, same page) and my count of `oidv6-train-annotations-bbox.csv` is exactly 14,610,229 (M), so the V7 box set
  equals V6.
- Boxable class list: 601 rows, https://storage.googleapis.com/openimages/v7/oidv7-class-descriptions-boxable.csv (M). Mapping (boxes / images with that label,
  train, all box sources):

| our class | OI class (mid) | boxes / images | note |
|---|---|---|---|
| shower | Shower /m/02f9f_ | 235 / 206 | shower fixtures; era8b train 0 |
| heater | Heater /m/03qhv5 | 35 / 32 | tiny |
| fan | Mechanical fan /m/02x984l | 681 / 589 | includes ceiling fans? separate class Ceiling fan /m/03ldnb 478 / 431 exists |
| trash_can | Waste container /m/0bjyj5 | 1,807 / 1,020 | outdoors and indoors mixed |
| whiteboard | Whiteboard /m/02d9qx | 1,003 / 899 | |
| piano | Piano /m/05r5c | 1,374 / 1,246 | era8b train 148 |
| printer | Printer /m/01m4t | 263 / 210 | |
| stool | Stool /m/0fqt361 | 1,254 / 576 | |
| roller_blind | Window blind /m/031b6r | 570 / 397 | |
| filing_cabinet | Filing cabinet /m/047j0r | 374 / 275 | |
| box | Box /m/025dyy | 5,364 / 2,212 | era8b train 167 |
| dishwasher | Dishwasher /m/0ky7b | 92 / 88 | |
| hob | Gas stove /m/02wv84t 526 / 473; Wood-burning stove /m/04169hn 300 / 287 (not hob) | | stove vs hob definition |
| small_appliance | Kettle 657 / 464, Coffeemaker 323 / 233, Blender 235 / 149, Toaster 73 / 60, Hair dryer 27 / 27 | | |
| lamps | Lamp /m/0dtln 3,663 / 1,565 | | not split into floor/table/sconce; ambiguous |
| none in OI | air_conditioner, smoke_detector, robot_vacuum, vacuum_cleaner, freezer, dryer, security_camera (Camera is a photo camera), radiator, towel_radiator, water_heater, combi_boiler, coat_rack, ceiling_light, led_panel, troffer, office_chair, glass_door (Door 19,256 is all doors), speaker, water_dispenser | | no boxable class |

### 4.2 LVIS v1 (measured on `lvis_v1_train.json`, 1,097,154,875 bytes)
- Licence: LVIS annotations are separate from COCO's images, which come from Flickr with a per-image licence id. The file's `licenses` list
  (M): 1 BY-NC-SA, 2 BY-NC, 3 BY-NC-ND, 4 BY, 5 BY-SA, 6 BY-ND, 7 no known copyright restrictions, 8 US government work. `KNOWN_LICENCES`
  accepts 4, 5, 7, 8. The COCO terms page text could not be fetched; a search shows the COCO site says the Consortium does not own the images and use must follow Flickr
  Terms (secondary sources only). The Flickr licence IDs are from https://www.flickr.com/services/api/flickr.photos.licenses.getInfo.html (C).
- Counts (train images with the category / boxes / images with an accepted licence):

| our class | LVIS category | images / boxes | accepted-licence images |
|---|---|---|---|
| radiator | radiator | 180 / 195 | 35 |
| heater | heater | 57 / 64 | 15 |
| water_heater | water_heater | 7 / 7 | 1 |
| vacuum_cleaner | vacuum_cleaner | 37 / 38 | 15 |
| trash_can | trash_can | 1,883 / 2,722 | 501 |
| fan | fan | 575 / 737 | 151 |
| air_conditioner | air_conditioner | 364 / 1,081 | 85 |
| shower | shower_head | 381 / 450 | 109 |
| range_hood | fume_hood | 193 / 208 | 55 |
| hob | stove | 1,037 / 1,133 | 268 |
| speaker | speaker_(stero_equipment) | 994 / 2,029 | 266 |
| printer | printer | 194 / 217 | 49 |
| piano | piano | 114 / 126 | 35 |
| stool | stool | 297 / 583 | 77 |
| filing_cabinet | file_cabinet | 32 / 53 | 15 |
| coat_rack | coatrack | 14 / 16 | 2 |
| dishwasher | dishwasher | 312 / 317 | 88 |
| chandelier | chandelier | 263 / 392 | 67 |
| table_lamp | table_lamp | 56 / 81 | 13 |
| water_dispenser | water_cooler | 31 / 39 | 5 |
| spotlight | spotlight | 60 / 403 | 17 |
| box | box | 1,828 / 7,855 | 481 |
| small_appliance | kettle 100, toaster 224, blender 243, coffee_maker 238, toaster_oven 105 images | | 28 / 53 / 65 / 68 / 39 |

- No LVIS category for: robot_vacuum, smoke_detector, freezer, dryer, security_camera, towel_radiator (towel_rack is a bath towel rail, 987
  boxes, 144 accepted images, but it is not the heated radiator: `related-classes.json` already uses it as an ignore relation), ceiling_light,
  led_panel, troffer, linear_light, office_chair, combi_boiler, tv_upper_module.
- The existing code already maps several of these (era7 proposal); the low counts in the brief (trash_can 6, fan 12, heater 11) mean the
  mapping or the caps drop them. Raising the cap would also raise the number of images of classes that are not in the 88-class set, so the
  class-level selection in `public_meta._select` (`train_per_class_cap` 6000, `train_total_cap` 12300) must be read first.

### 4.3 Sources checked and judged
| source | licence terms (primary source) | verdict |
|---|---|---|
| Pixabay | Section 8: "Bulk, large-scale or systematic copying of Content is strictly prohibited", scraping barred "including ... for machine learning purposes" (https://pixabay.com/service/terms/) | no |
| Pexels | Terms of Service section 8: "Bulk, large-scale or systematic copying of Content is strictly prohibited" and scraping "strictly prohibited ... including ... for machine learning purposes" (https://www.pexels.com/terms-of-service/; the licence page https://www.pexels.com/license/ is silent) | no |
| Unsplash | Terms section 8 prohibits use of the Images "in connection with any machine learning and/or artificial intelligence datasets" and bots/scrapers outside the API (https://unsplash.com/terms); API terms section 12 sends ML use to https://unsplash.com/data (https://unsplash.com/api-terms) | no (a separate Unsplash data agreement would be needed; not pursued) |
| Flickr via API | API terms bar caching or storing photos "other than for reasonable periods" and require compliance with owner restrictions (https://www.flickr.com/services/api/tos/) | maybe, not recommended; OI and LVIS already carry the Flickr CC subset with a stable licence record |
| Openverse | aggregates Flickr and Wikimedia CC images; API works (M: `result_count` 240 for "wall radiator") but anonymous queries are capped at the first 240 results per search (secondary source: Apify description of Openverse limits), so counts are not meaningful | usable as a candidate finder only; images still come from Commons or Flickr |
| Objects365 | annotations CC BY 4.0, images "must abide by the Flickr Terms of Use", "available for the academic purpose only", no redistribution (https://www.objects365.org/download.html) | no |
| ADE20K | image terms: research and education, non-commercial; request form (secondary source via search; the official page refused the connection) (https://ade20k.csail.mit.edu/terms) | no |
| Places365 | "copyright of all the images belongs to the image owners" (https://github.com/CSAILVision/places365) | no (unclear) |
| SUN RGB-D | no licence statement found in search | no |
| Visual Genome | annotations CC BY 4.0 per a Purdue mirror; images from YFCC100M/COCO with their own licences (secondary) | no (unclear); overlaps COCO |
| Smithsonian Open Access | CC0 for designated items, 2.8 million images at launch (https://www.si.edu/newsdesk/releases/smithsonian-releases-28-million-free-images-broader-public-use); the open-access page returned HTTP 403 to WebFetch | low value: objects are museum pieces; no interiors with our classes |
| Europeana | reuse labels incl. PDM, CC0, CC BY, CC BY-SA; API key needed; the API page returned HTTP 403 to WebFetch (secondary: https://pro.europeana.eu/blog/can-i-use-it) | low value (cultural heritage), skip |
| Roboflow Universe | licence set per dataset by the uploader (CC BY 4.0, PD, others); provenance of images not guaranteed (forum posts, secondary) | maybe: only datasets with CC BY/CC0, one by one, with a legal check; not for bulk |
| manufacturer press images | normally all rights reserved | exclude |
| owner photos | owner's decision | best for troffer, linear, led_panel, surface_spotlight, combi_boiler, tv_upper_module |

## 5. Estimated labelling effort

Reference (C, ERA8B-SPEC run log): 505 Commons images labelled for 3 classes; 11 sequential ranges of 50 (the last 55); each range had one
Sonnet labeller and one independent Sonnet auditor; 1,934 boxes (3.8 per image) plus 320 ignore regions; 33 images empty. **Labeller hours were
not recorded in the docs**, so effort below is counted in ranges and agent sessions (2 per range), not in hours. Human-equivalent time, if
wanted, is an assumption of 1-2 minutes per image per pass (E).

Plan by priority (images = labelled images after dropping empties; E):

| batch | classes in scope | images | boxes per image (E) | boxes (E) | ranges of 50 | sessions (labeller + auditor) |
|---|---|---|---|---|---|---|
| A1 | shower | 130 | 1.3 | 170 | 3 | 6 |
| A2 | radiator, towel_radiator, heater | 200 | 1.5 | 300 | 4 | 8 |
| A3 | water_heater, combi_boiler | 100 | 1.2 | 120 | 2 | 4 |
| A4 | robot_vacuum, vacuum_cleaner | 130 | 1.1 | 140 | 3 | 6 |
| A5 | smoke_detector | 55 | 1.5 | 80 | 1 | 2 |
| A6 | fan, air_cooler (+ ceiling_fan as scope) | 90 | 1.3 | 120 | 2 | 4 |
| A7 | ceiling_light, pendant_light, led_panel, troffer_light, linear_light, surface_spotlight (lighting group, one scope) | 150 | 2.5 | 375 | 3 | 6 |
| **A total** | | **855** | | **about 1,300** | **18** | **36** |
| B1 | freezer, dryer, water_dispenser, coat_rack | 160 | 1.2 | 190 | 4 | 8 |
| B2 | computer_case, security_camera | 150 | 1.3 | 195 | 3 | 6 |
| B3 | range_hood, hob, kitchen_units | 230 | 2.0 | 460 | 5 | 10 |
| B4 | wall_sconce, table_lamp, floor_lamp | 220 | 1.8 | 400 | 5 | 10 |
| B5 | small_appliance, speaker | 250 | 2.0 | 500 | 5 | 10 |
| **B total** | | **1,010** | | **about 1,750** | **22** | **44** |
| A+B | | **about 1,865** | | **about 3,050** | **40** | **80** |

For comparison the stairs job was 11 ranges and 22 sessions. With the supply measured here, a target of 150-300 labelled images per class
is reachable only for: kitchen_units, small_appliance, wall_sconce, speaker, table_lamp, roller_blind, piano, ceiling_light (loosely).
Everywhere else expect 30-130 per class from Commons, so combine with OI/LVIS (step 0) and owner photos.
Class-specific effort drivers: confusable pairs inside one scope (ceiling_light/pendant_light/led_panel; radiator/towel_radiator/heater;
water_heater/combi_boiler) need the auditor to check class choice, not just boxes; shower and kitchen_units need a box rule first (open question 1).

## 6. Risks and rules

1. **Overlap with training images.** Commons uploads often are Flickr copies; OI and LVIS use the same Flickr photos. Exclude by the order the stairs work used
   (as `commons-train-init` does): same sha256; Flickr id (title pattern `(NNNNNNNNNNN).jpg`, 16 of 155 holdout titles had it); dHash distance <= 10 against
   (a) the frozen holdout images, (b) all existing OI, LVIS and commons-train images (`public_meta.dhash`, both stored and EXIF-transposed hashes). The holdout path
   and the 6/10 distance constants already exist (`HOLDOUT_TRAIN_DISTANCE`, `drop_holdout`).
2. **Eval holdout `eval/commons-holdout-2026-11`** (155 images, stairs only, val sha256 512db992..., never trained on). Exclude every era9 candidate that matches any holdout
   entry by sha256, Flickr id (`doubts/commons-holdout.json`), dHash <= 10, or title series (`title_series` rule). Run this before labelling so no work is wasted.
   New eval idea: keep a small Commons era9 holdout (about 20-25 images per class, from a separate author set) before choosing training images, because the existing
   holdout cannot measure any of these classes. Not specified here.
3. **Same-author clusters** (section 3.2): cap per author (suggest 8 per class and 5 per category), record `author` in the manifest; the stairs init only reported same-author + same-category pairs.
4. **Category leakage:** a Commons category name is not a class label. Keep `roots` in the manifest and treat it as a hint only; the labeller sees no model output and decides from pixels.
5. **Licences:** record exact `licence` string, `licence_url`, author (HTML stripped), source URL per image; refuse GFDL, OGL, KOGL, GPL, "Copyrighted free use" and bare "Attribution" until reviewed.
   Release of any model trained on CC BY-SA remains gated by the lawyer pack (owner decision, ERA8B-SPEC).
6. **Domain gap:** Commons images are often historic, outdoor or museum scenes; the owner homes are modern interiors. Prefer categories with `interior`/`room` words and
   drop pre-1960 black-and-white scans unless the object is clear. Use the labeller's drop for non-realistic images (drawings, diagrams, renders).
7. **Scope rule.** In the stairs job the scope was exactly the three new classes (exhaustive = those classes); other classes in the image were federated (neither positive nor negative).
   Proposal per era9 batch: scope = **all classes of the batch plus the confusable neighbours that the batch images are likely to contain** (the batches in section 5 already group
   them). Everything outside the scope stays unlabelled and federated, so the other 80+ classes receive no false negatives. Do not claim exhaustive scope for the whole 88 classes.
   Because the review tool and `commons-train-*` commands assert `latest_classes()[0][85:88]` (the three stairs names, `NAMES` in `commons_holdout.py`), they must take the batch's class list as a parameter.
8. **Negatives:** an image with exactly the batch scope and no object teaches only that scope; keep around 10 percent empty images from the same categories as scoped negatives.
9. **Rate limits and etiquette:** Wikimedia asks for a User-Agent that identifies the client and contact, at most 2-3 concurrent requests; unauthenticated API clients get HTTP 429 (M, long delays with the
   generic UA; secondary: https://www.mediawiki.org/wiki/Wikimedia_APIs/Access_policy). The fetch job should use a fixed documented UA with a project contact chosen by the owner, 1 request per second, and
   original-size downloads only for chosen candidates (thumbnails 1280 px if enough).

## 7. Recommended pipeline

0. **Step 0, no labelling (server, read-only first; the mapping edit itself is cheap, but new OI/LVIS classes mean downloading their images into the public pool and re-running `public prepare`, which has disk and time cost):** list `class-map.json` rows and `public prepare` counts per class for the classes in section 1; compare with section 4. If trash_can, fan,
   heater, shower, stool, piano, whiteboard, window blind, filing cabinet, box are unmapped or capped, extend the map and raise or restructure caps (`train_per_class_cap`). Review the related-classes
   ignore rules for each new mapping (see ERA7 public-map proposal sections 2-3). This can give hundreds of boxed images for these classes at zero labelling cost.
1. **Candidate fetch:** new module (or extend `commons_holdout.py`) `public commons-fetch --config <yaml>` with config keys
   `public.commons_era9: {batches: [{name, classes: [...], categories: [...], queries: [...], depth: 1, max_files: N, min_mpix: 0.3, max_per_author: 8, block_categories: [...]}], user_agent, delay_s}`.
   It writes `commons-era9/<batch>/manifest.jsonl` (fields in section 2) and `images/` (JPEG q92 baked, as `commons-train-init`).
2. **Filter:** licence through `export.licence_kind`; dedupe vs holdout, OI/LVIS/owner (section 6, items 1-2); author cap; blocklist.
3. **Review roots:** reuse `public commons-train-init/-review/-freeze` generalised to a class list per batch (`names` param instead of `[85:88]`), source name `commons-train` (or `commons-era9`; if a new
   name is chosen, `public_meta._source` and `export.py` must learn it, as for `commons_train`). Pilot 50 images per batch, then labeller + independent auditor per range of 50.
4. **Export:** `public.commons_train` accepts one frozen dir today. Make it a list, keep the per-batch `exhaustive_category_ids`, no caps on commons images (as now).
5. **Order:** A1-A7 first (about 855 images, 18 ranges), measure with a small Commons era9 holdout and the store val; then B1-B5 only if the A results show the method helps.
   Do step 0 before A so that Commons effort goes only to classes OI/LVIS cannot supply (smoke_detector, robot_vacuum, ceiling_light group, boilers, radiators).

## 8. Open questions for the owner

1. **Class definitions for new batches.** The docs under `docs/tasks/mobile/` define the lighting classes (`DETECTOR-LIGHTING-EXTENSION.md`) but I found no written definition for shower, water_heater,
   combi_boiler, radiator vs heater, kitchen_units (one box per run of units?), small_appliance, box, tv_upper_module. Which parts count (shower head only, enclosure, whole cubicle)?
2. Is a Commons era9 holdout wanted (about 25 images per class, kept out of training), and who labels it?
3. Approve the User-Agent with a project contact for the real fetch (the survey used a generic UA and was rate limited).
4. Should OI/LVIS be re-mapped first (step 0), accepting that this changes the era8b-to-era9 comparison?
5. Owner photos for troffer, linear light, led panel, surface spotlight, combi boiler, tv_upper_module, water_heater (Commons has about 0-60 usable): can the owner shoot or collect them, and under which licence?
6. Roboflow Universe datasets (CC BY 4.0) as a labelled shortcut: allowed after legal review, or never?
7. Should pre-1960 historic photos be accepted for a class when the object is clear?
8. Accept "No restrictions" (Flickr Commons, 3.5 percent of the Commons sample, 33 percent of the water_heater sample) as public domain? It needs a `licence_kind` change; today it is refused.

## 9. Could not verify
- Which OI/LVIS classes the live `class-map.json` maps (server file, not in the repo); the fetch script of the stairs work (scratchpad, not in repo).
- Official COCO terms-of-use text (page body not returned by fetch tool); ADE20K official page (connection refused); Smithsonian and Europeana API pages (HTTP 403 to the fetch tool);
  Openverse anonymous rate limit (unofficial figures conflict); Wikimedia 2026 rate-limit numbers (secondary mirror).
- Usable-image fractions for classes without a viewed contact sheet are estimates by analogy.
- Category walks deeper than depth 1, and any walk outside the 9 A roots (not completed because of rate limits), so raw counts are lower bounds for subcategory content and upper bounds for usable images.
- Labeller hours for the stairs job (not recorded).
