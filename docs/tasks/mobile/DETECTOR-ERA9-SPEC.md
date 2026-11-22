# Era9: feed the low-box classes from Open Images / LVIS, then from Wikimedia Commons (spec)

Status: rev 1 draft, 2026-11-22. Nothing here is implemented, run or committed. Needs an architect review before any code.
Inputs: `DETECTOR-ERA9-DATA-RESEARCH.md` (counts), `DETECTOR-ERA8B-SPEC.md` (Part B and run log), `DETECTOR-ERA8-EXPORT-SPEC.md`,
`DETECTOR-ERA8-COMMONS-HOLDOUT-SPEC.md`, `DETECTOR-STAIRS-REVIEW-RULES.md`, and the code read for this spec: `public_meta.py`
(`build_stairs_manifest`, `_build`, `_oi`, `_lvis`, `_select`), `export.py` (`licence_kind`, `load_commons_train`, `drop_holdout`,
`write_outputs`, `check_image_paths`), `commons_holdout.py`, `cli.py`, trainer `data.py` (`_declare_commons_train`), `configs/final-2026-11-era8b-all60.yaml`.
Paths: `D` = `ml/detector-data/src/renoda_data`, `T` = `ml/detector-train/src/renoda_train`.
**[server]** = ai-server, run by the owner/orchestrator. **VERIFY (server)** = not provable from the repo. Counts marked (R) come from the research file (E = estimate there).

## 0. Situation, owner decisions, goal

- era8b trains 88 classes; many have almost no non-owner boxes (trash_can 6, fan 12, heater 11, radiator 3, shower 0, ...).
  `manifest-era8.jsonl` (124,576 rows, LVIS 6,284 images) never fetched images for most of them; the class map already maps their LVIS/OI ids.
  So the first, cheapest lever is to fetch the already boxed OI/LVIS images; Commons labelling is only for what is still short afterwards.
- Owner decisions 2026-11-22 (fixed):
  1. Commons licence "No restrictions" is accepted. If source/author is unclear, investigate the file page; if provenance still cannot be
     established the file is USED anyway but carries `provenance_unverified: true` in the manifest and the licence ledger (counsel can filter).
  2. Order: OI/LVIS extension first (Part A), then Commons labelling for classes still short (Part B).
  3. Wikimedia requests: generic User-Agent (no personal or project detail, no e-mail), at most 2 concurrent requests, honour 429/Retry-After with backoff.
- Standing rules: CC0/PD/CC BY/CC BY-SA train; NC/ND excluded; real photos only; stairs-style from-scratch labelling with a mandatory
  independent auditor pass; no teacher suggestions or prelabels; the Commons eval holdout (`eval/commons-holdout-2026-11`, 155 images, val sha256
  512db992...) is never trained on; private data never leaves the server; no push/PR/deploy without owner approval; the E02 owner home review stays the real gate.
- Goal: `final-2026-11-era9` (88 classes, same recipe as era8b, only the data changes) and a per-class before/after on the fed classes.
  Not a ship decision: M9 stays on era7 until the owner decides.

## Part A: Open Images / LVIS manifest extension

### A1. What the code does today (verified in the repo)
- `_build` (`D/public_meta.py`) only reads manifest rows whose `classes` list names a mapped label; the image must exist at
  `images/<source>/<split>/<id>.jpg`; OI rows with `rotation != 0` and any image with EXIF orientation != 1 are dropped and counted.
  Boxes, exhaustive scope and ignore regions are then computed from the OI/LVIS annotation files for **every** mapped class on every manifest image.
- Unfetched images therefore simply do not exist for the model. No code change is needed for a class that is already mapped; what is missing is
  (a) rows + image files, (b) caps that let them in, (c) the look-alike (`related-classes.json`) audit.
- `build_stairs_manifest` is the template: reads only local CSV metadata, writes a NEW manifest, refuses to overwrite, supports `rows_out`
  (fetch manifest for the existing downloader, which is not in the repo: **VERIFY (server)**), keeps CC BY 2.0 + rotation 0 only.
  It is OI-only and takes one MID; era9 needs a label list and LVIS.

### A2. Target classes
Rule (so nobody hand-picks): a class is a **fetch target** when it has a non-proxy OI or LVIS mapping in `class-map.json` and era8b had fewer than
250 train boxes in total (owner + public; numbers from the research table). `shower`, `towel_radiator`, `combi_boiler`, `robot_vacuum`, `smoke_detector`,
`freezer`, `dryer`, `security_camera`, `coat_rack` (LVIS 2 images), `ceiling_light`, `led_panel`, `troffer_light`, `linear_light`, `office_chair`,
`glass_door`, `tv_upper_module` have no usable OI/LVIS source (R section 4) and go to Part B or the owner.

| tier | class | LVIS category (accepted-licence images / train images, R) | OI class (MID; train images, R) | era8b train boxes |
|---|---|---|---|---|
| 1 | trash_can | `trash_can` (501 / 1,883) | Waste container `/m/0bjyj5` (1,020) | 6 |
| 1 | fan | `fan` (151 / 575) | Mechanical fan `/m/02x984l` (589) | 12 |
| 1 | stool | `stool` (77 / 297) | Stool `/m/0fqt361` (576) | 118 |
| 1 | heater | `heater` (15 / 57) | Heater `/m/03qhv5` (32) | 11 |
| 1 | radiator | `radiator` (35 / 180) | none | 3 |
| 1 | water_heater | `water_heater` (1 / 7) | none | 1 |
| 1 | vacuum_cleaner | `vacuum_cleaner` (15 / 37) | none | 65 |
| 2 | piano | `piano` (35 / 114) | Piano `/m/05r5c` (1,246) | 148 |
| 2 | whiteboard | none | Whiteboard `/m/02d9qx` (899) | 85 |
| 2 | roller_blind | none | Window blind `/m/031b6r` (397) | 133 |
| 2 | printer | `printer` (49 / 194) | Printer `/m/01m4t` (210) | 92 |
| 2 | filing_cabinet | `file_cabinet` (15 / 32) | Filing cabinet `/m/047j0r` (275) | 201 |
| 2 | speaker, hob, range_hood, air_conditioner, table_lamp, water_dispenser, spotlight | `speaker_(stero_equipment)`, `stove`, `fume_hood`, `air_conditioner`, `table_lamp`, `water_cooler`, `spotlight` | per class-map | 241 / 92 / 60 / 215 / 81 / 38 / 37 |

Tier 1 is fetched unconditionally. Tier 2 is fetched only for a class whose A0 gap (A3 step 1) is >= 50 images (many may already be in the manifest).
Final names/MIDs are whatever `class-map.json` holds (`OI_ids`/`LVIS_ids`); LVIS names above are from the research and are resolved by name in `_resolve_lvis`.

**Excluded on purpose**
| item | why |
|---|---|
| shower (OI Shower `/m/02f9f_`, LVIS `shower_head`) | proxy-only in the class map: a shower head or fixture is not proof of an enclosure (class definition open, Q1). Not mapped, not fetched. Part B batch A1 supplies `shower`. |
| OI Box `/m/025dyy`, LVIS `box` (5,364 / 7,855 boxes) | `box` has no definition-matching public source (R); would teach "any carton". |
| OI Lamp `/m/0dtln` | not split into floor/table/sconce. |
| LVIS `towel_rack` | already an ignore relation for radiator; not the heated towel radiator. |
| OI Gas stove / Wood-burning stove for hob | stove vs hob definition; keep the existing mapping, do not widen. |
| LVIS categories of other classes of the 88 | untouched; no new positives for classes not in the target list. |

### A3. How the new rows are produced (never mutating anything existing)
0. **A0 read-only report [server], counts only** (new command `public coverage-report --config <yaml>` or a script run by the orchestrator, output kept private): per target
   class: OI train/validation/test images with the label, of which CC BY 2.0 and rotation 0; LVIS train/val images, of which licence id in {4,5,7,8};
   how many are already rows of `manifest-era8.jsonl`; `to_fetch`. Also the era8b `public prepare` per-class selected counts. This replaces the
   research's unverifiable "mapped or capped?" question and decides tier 2.
1. **Look-alike audit** before any fetch (cheap, repo + server metadata): regex over LVIS `categories[].name` and OI `oi-classes.csv` for
   `bin|trash|waste|garbage|basket|fan|stool|heat|radiat|boiler|vacuum|shower|piano|board|blind` and list every hit that is neither mapped nor in
   `related-classes.json`. Each hit is decided as positive synonym, `related` ignore, or nothing. Expected additions to `D/related-classes.json` (committed,
   reviewed): `heater` <-> `radiator` <-> `towel_radiator` (radiator currently lists only `towel_rack`), a wastebasket/recycling bin synonym for `trash_can`
   if LVIS has one, `fan` <-> `ceiling_fan`. Edits to `class-map.json` are allowed only to add ids to an unmapped target class; first copy it to
   `class-map.era8.json` and record both sha256 (it is a `_inputs` path and part of the cache key).
2. **Rows builder**: generalise `build_stairs_manifest` into `build_manifest_rows` (new function and CLI `public build-era9-manifest`; `build-stairs-manifest` stays as is):
   `--labels <file>` (private-relative list of `{class, source, label_id_or_name, splits}` produced from the target table and A0), `--source manifest-era8.jsonl`,
   `--rows-out manifest-era9-new-rows.jsonl`, `--out manifest-era9.jsonl`, `--dry-run`.
   - OI: same filters and row schema as stairs (CC BY 2.0 only, rotation 0, `classes` = display names, `url` = the dataset's S3 URL, attribution fields from `oi-<split>-images.csv`);
     splits **train, validation and test** (validation/test become public `val` rows, see A6).
   - LVIS: rows for images with a target category in `lvis_v1_train.json` / `val.json`, licence id in {4,5,7,8}; `licence` = the `licenses[id].url` string
     (these four URLs are already in `export.KNOWN_LICENCES`), `flickr_url`, `flickr_id`, `source: 'lvis'`, image from `coco_url`. Copy the exact field set of an existing LVIS row of
     era8 (**VERIFY (server)**; the repo has no LVIS row writer).
   - `manifest-era9.jsonl` = every line of era8 byte-for-byte + new rows sorted by (split, id); refuses to overwrite (`ManifestExists`), exclusive link as the stairs builder does;
     prints source and output sha256 and re-checks the era8 manifest sha256 unchanged. New rows already in era8 (by `source:split:id`) are counted, not duplicated.
3. **Fetch** (the existing downloader on the `rows_out` file, [server]): public hosts only (OI S3 bucket, `images.cocodataset.org`), throttled like the earlier fetches;
   into `~/renoda/data/public/images/<source>/<split>/<id>.jpg` (same layout as today; era8 files untouched, a file that already exists is never rewritten).
   After download, per file (new `public verify-fetched` step, counts only): decodes with PIL, size <= `MAX_PIXELS` (60 M), width/height equal the annotation file's, EXIF
   orientation 1 (else dropped, as `_build` does), sha256 recorded in a sidecar `manifest-era9-shas.jsonl`. Failures are dropped from the final manifest and counted, never retried silently.
4. **Dedupe** (same step, before the final manifest is written):
   - exact: sha256 against all files named by the era8 manifest rows that are in the era8b selected set, plus OI `OriginalMD5` / Flickr id groups (`_flickr`) against the same set;
   - near: dHash (stored and EXIF-transposed) distance <= 6 against the era8b selected train+val records (`cached_public` already stores `dhash`) and between new rows (keep the first by key);
   - leakage: dHash distance <= 10 (stored and transposed) and same Flickr id / OI id / sha256 against **every frozen holdout**: the 155 stairs holdout
     (`doubts/commons-holdout.json` plus baked images) and each era9 Commons holdout once it exists (Part B). `export.drop_holdout` (distance 6) still runs at export as the backstop.
   Drops are written as counts per reason and class.
5. **Rows count expected (E, from R; real numbers come from A0).** Tier 1 about 2,900 images: trash_can about 1,450 (OI ~950 + LVIS 501), fan ~700, stool ~620, heater ~45, radiator ~35,
   vacuum_cleaner +15, water_heater +1. Tier 2 up to about 3,000 more (piano, whiteboard, roller_blind, printer, filing_cabinet) before the gap rule trims them.
   OI "CC BY 2.0 and rotation 0" share is not measured; assume 85-95 percent until A0.

### A4. Selection caps
`_select` takes rarest class first (by available box count), then shuffled images, until `train_per_class_cap` (boxes) or `train_total_cap` (images). Facts: era8b's
public train is 12,262 images against a cap of 12,300, so **the total cap already binds**; adding ~3-6k images without raising it would evict common-class images
(late in the rarest-first order), silently changing the 85-class baseline.
| item | change |
|---|---|
| `train_total_cap` | config only: new `configs/final-2026-11-era9-all60.yaml` = era8b file with `train_total_cap` = 12,300 + (images selected for the new classes), measured by a `public prepare` with an uncapped total (as the O4 measurement did for stairs: 2,287), then rounded. No code. |
| `train_per_class_cap` | stays 6,000 boxes. trash_can (about 4.5k boxes in OI+LVIS, E) fits. An image is skipped entirely when ANY of its classes would exceed the cap (`_select` rule); expect common-class-heavy new images (chairs, tables) to be partly skipped. Report `available / selected` per class. |
| rarest-first order | keep. New rare classes are taken first, which is what we want. No per-class floor/quota code (not needed: floors are met by rarest-first as long as the total cap is raised). |
| val rows | never capped (existing). |
| stability | the selection will NOT be a superset of era8b's (availability counts change the class order and the shuffle sequence). Gate GA reports the share of era8b train keys also in era9 train; below 85 percent the owner decides whether a "keep all era8b rows, add only new rows" selection mode is worth a code change (not specified here). |
Optional second cap (open Q5): `train_per_class_image_cap` to stop trash_can dominating; default off.

### A5. Exhaustiveness and negatives (why new rows must not create false negatives)
Existing rules do the work; this spec adds checks, not code:
- `_lvis`: class X is exhaustive on an image only if X's id is in `neg_category_ids`, or X is annotated and not in `not_exhaustive_category_ids`, and no related class was seen
  (`related_seen`). `_oi`: only when the image-level label is verified (confidence 0, or 1 with a box). So a fetched image taught nothing about classes nobody verified.
- New images are chosen **because** they contain class X. That biases X's prevalence (known, accepted; the objectness background needs `fully_exhaustive` on all 88 bits, which these rows almost never have).
- Real risk is look-alike confusion, e.g. `heater` boxes on an image whose radiator panel is unboxed: that would make `radiator` a false negative. Mitigation = the A3.1 `related-classes.json`
  edits, which turn the related class's boxes into ignore regions and block the exhaustive bit (`related_seen`).
- OI `IsDepiction/IsGroupOf/IsInside` boxes already become ignore regions (`_oi`). Boxes below `min_box_px` 4 become ignore regions.
- Gate GA.3: per target class, count of images with the class exhaustive-negative AND a related-class annotation present = 0; and a spot count of exhaustive ids on 20 random new images per class
  (counts only, by script; nobody views frames beyond public images).

### A6. Held-out slice for the fed classes (never trained on)
Primary (no new code): the **official OI validation and test splits and the LVIS val split** for the target classes are fetched in A3 and enter the export as public `val` rows
(`_build` maps `validation`/`test`/`val` to `val`, caps do not apply, `_drop_flickr` removes any train row sharing a Flickr group with them, `drop_near_duplicates` removes train rows
within dHash 6 of them). They are group-safe by construction. Expected size (E): OI validation+test is about 9-10 percent of train, LVIS val about 20 percent; trash_can, fan, stool
get roughly 60-150 images, heater/radiator/water_heater/vacuum_cleaner a handful (flag `insufficient` below 20 boxes, as `T/evaluate.py:316`).
Fallback only if the owner wants a number for a tiny class: a deterministic 12 percent carve by group key (`sha256(group_key) % 100 < 12`) needs a `_build` change (OI rows pick the box CSV by
`split`, so the split cannot be faked in the manifest); not planned (open Q4).

## Part B: Wikimedia Commons for classes still short after Part A

### B0. Which classes
After A, run `public prepare` on the era9 config and list non-owner train boxes per class. **Short** = fewer than 100 non-owner boxes. Expected (from R, to be replaced by the real list):
shower, radiator (maybe), towel_radiator, heater (maybe), water_heater, combi_boiler, robot_vacuum, smoke_detector, air_cooler, ceiling_light, led_panel, troffer_light,
linear_light, surface_spotlight. B-priority batches (freezer, dryer, water_dispenser, coat_rack, computer_case, security_camera, range_hood, hob, kitchen_units, wall_sconce,
table_lamp, floor_lamp, small_appliance, speaker) start only after batch A results are measured (R section 7 step 5). No Commons supply: tv_upper_module, box, linear_light (0-5), surface_spotlight (5-10);
these need owner photos (Q6), not this spec.

### B1. Batches (scope = exactly the classes labelled in the batch)
| batch | scope (exhaustive for exactly these) | category roots (Commons `Category:`; depth <= 1, block list in the config) | queries (feed the candidate list only) | block (examples) | R usable (E) |
|---|---|---|---|---|---|
| A1 | shower | Showers, Shower cabins, Shower heads | "shower cabin bathroom", "shower enclosure glass" | Communal showers, People in showers, Shower icons, Hand showers | 100-140 |
| A2 | radiator, towel_radiator, heater | Radiators, Cast iron radiators, Sheet metal radiators, Finned tube radiators, Heated towel rails, Space heaters, Electric heaters, Fan heaters, Convection heaters, Oil heaters | "radiator heating room", "panel radiator wall", "heated towel rail", "electric space heater", "oil-filled radiator" | Radiators (engine cooling), aircraft/car, Bed warmers, Brasero, museum series | 135-180 |
| A3 | water_heater, combi_boiler | Water heating devices, Gas-powered tankless water heaters, Hot water storage tanks, Domestic boilers, Heating boilers, Condensing boilers, Boilers in the Netherlands, Kondenzacni kotel Wolf, Junkers boilers | "wall-hung gas boiler", "combi boiler", "chaudiere murale" | Samovars, patent drawings, cut-aways, industrial boilers | 90-130 |
| A4 | robot_vacuum, vacuum_cleaner | Robotic vacuum cleaners, Vacuum cleaners | "robot vacuum cleaner floor", "vacuum cleaner household" | software/Valetudo | 115-145 |
| A5 | smoke_detector | Smoke detectors | "smoke detector ceiling" | Disassembled smoke detectors, Beam smoke detectors, sprinkler/fire-panel files | 45-60 |
| A6 | fan, air_cooler, ceiling_fan | Electric fans, Pedestal fans, Box fans, Desk fans, Evaporative coolers | "electric table fan", "pedestal fan room", "air cooler room" | Centrifugal fans, Air curtains, computer fans/CPU coolers, industrial coolers | 75-105 |
| A7 | ceiling_light, pendant_light, led_panel, troffer_light, linear_light, surface_spotlight, spotlight, track_light | Ceiling light fixtures, Recessed light fixtures, Hanging ceiling light fixtures, Flush mount ceiling lights, Grille lamps, LED lighting, Spotlights, Track lighting | "LED panel light ceiling", "recessed LED panel office", "flat LED ceiling panel", "track lighting spotlight interior" | lanterns, candle fixtures, icons | 150-250 |
Notes: `Grille lamps` (106 files) is the only troffer candidate source; one author (`w_lemay`) gave 19 of 70 sampled LED-panel files (author cap below). Class rules for confusable pairs (ceiling_fan vs fan, pendant vs
ceiling light, boiler vs water heater, radiator vs heater) and for shower (head only vs enclosure) are written first in `DETECTOR-ERA9-REVIEW-RULES.md`
(new, stairs-rules style; owner signs off, Q1). An instance of an out-of-scope look-alike gets no box; a real doubt gets a class-specific ignore region (as stairs).

### B2. Fetch and candidate list (new module `D/commons_fetch.py`, CLI `public commons-fetch`; the stairs fetch script was never in the repo)
- Config `configs/commons-era9-batches.yaml` (batches as in B1 plus `depth`, `max_files`, `min_mpix: 0.3`, `max_per_author: 8`, `max_per_category: 5`, `block_categories`), outputs under the private root
  `public-candidates/<batch>/` (never inside the repo, never under `eval/` or `exports/`): `manifest.jsonl`, `images/`, `journal.jsonl`.
- **Request policy (decision 3).** One fixed generic User-Agent string, no personal or project name, no e-mail, e.g. `open-licence-image-fetch/1.0 (read-only, non-commercial research)`;
  <= 2 concurrent requests (one semaphore for API and downloads together), `maxlag=5` on API calls, HTTP 429/503 honour `Retry-After` (seconds or HTTP date), else exponential backoff 5 s doubling to 300 s with jitter;
  after 8 consecutive throttled responses the run stops resumable (journal) and reports, it never hammers. Downloads: `iiurlwidth=1600` thumbnails for chosen candidates only (originals not needed; trained at 1280 px long side);
  record the served bytes' sha256. Risk: Wikimedia asks for a contact in the UA; if the generic UA is blocked, stop and ask the owner (do not add contact data).
- Manifest row fields: `file, title, author (HTML stripped), licence (LicenseShortName), licence_url, sha256, source_url (File: page), split, roots, bytes, width, height, batch,
  query_or_category, flickr_id`, plus `licence_raw`, `provenance_unverified` (bool), `provenance_reason` (enum), `provenance_checked_at`.
- Filters in order: bitmap extensions (jpg jpeg png webp), `min_mpix`, licence (B3), category block list, dedupe (below), author cap, then the contact-sheet review (B4).
- Dedupe: sha256, Flickr id (`flickr_id()` rules), dHash <= 10 (stored and transposed) vs (a) all frozen holdouts (stairs 155 + era9 holdouts), (b) already frozen Commons sets, (c) the era9 selected OI/LVIS train+val records, and title-series stems vs holdouts
  (`title_stem`). Same-author clusters beyond the cap are dropped, counted per class.

### B3. Licence change and provenance (decision 1)
| item | change |
|---|---|
| `export.licence_kind` | accept the exact Commons string "No restrictions" (case-insensitive, whitespace-collapsed; also "No known copyright restrictions" if the survey sees it, open Q7) -> kind `'pd'`. Everything else unchanged: NC/ND, GFDL, OGL, KOGL, GPL, "Copyrighted free use", bare "Attribution" stay refused. `KNOWN_LICENCES`/`_COMMONS` otherwise unchanged. OI/LVIS never produce that string. |
| why `'pd'` | downstream code (`licence_counts`, `write_outputs` guard) only knows three kinds; the raw string and the flag below carry the difference. |
| `provenance_unverified` | new boolean on every Commons row: `false` only when (a) the licence is CC0/PD/CC BY/CC BY-SA from a licence template and (b) the author is a named person/institution (not empty/"Unknown"). Rows with licence "No restrictions", empty/unknown author, or an unclear source are investigated (next row) and are `true` unless the investigation succeeds. |
| file-page investigation (only for rows needing it; same request policy) | fetch for the File: page: `extmetadata` (`ImageDescription, Credit, Artist, Permission, UsageTerms, AttributionRequired, LicenseUrl, Restrictions, Categories`) and the wikitext of the page. Provenance is **established** if one of: a category matching `PD-USGov*`/`Flickr Commons`/an institution upload project, a `Source` naming a known holding institution with an accession id, a Flickr Commons member as author, or `Permission` quoting an explicit release. Record `provenance_reason` as an enum (`flickr_commons`, `pd_usgov`, `institution`, `permission`, `none_found`) and a sha256 of the evidence text, not the text. If none: `provenance_unverified: true`, the file is **still used**. |
| propagation | manifest row -> review `sources.json` -> frozen `sources.json` -> `labelled.json` count (`provenance_unverified_count`) -> `ATTRIBUTION.csv` new column `provenance_unverified` (written only when a commons-train set carries the flag, so era7/era8/era8b exports stay byte-identical) -> `export.json` `commons_train.provenance_unverified` per set and total. |
| ledger | `LICENCE-LEDGER.md` section in the era9 run log: counts by `licence_kind`, by raw string, by `provenance_reason`; the filtering recipe for counsel (`provenance_unverified == true`). |
Release of any model trained on CC BY-SA or unverified-provenance images stays gated by the lawyer pack (owner decision, ERA8B-SPEC); this spec only records the data.

### B4. Review, labelling, freeze
1. **Candidate triage (contact sheets).** Tool `public commons-sheets <batch>` builds 4x4 sheets (256 px thumbnails, id captions) of the candidates; a Sonnet reviewer keeps/drops per image with an enum reason
   (`diagram, museum_object, product_cutout, outdoor_street, historic_scan, wrong_object, duplicate_look, too_small`). This is triage of public images, not labelling: no boxes, no model output. The decision file is private and hashed.
2. **Holdout cut before labelling.** 12 percent of the kept images (by author group: `sha256(author or title_stem) % 100 < 12`) become batch rows `split: 'test'`; they are labelled with the same tool and frozen as
   `eval/commons-holdout-era9-<batch>` (generalised `commons-review-init`/`commons-eval`, scope = the batch classes). The rest are `train`. Holdout and train never share an author group.
   Tiny classes will have < 20 holdout boxes: reported `insufficient` (indicative only).
3. **Range rules** (as era8b): 50 images per range; for each range one Sonnet labeller (from scratch) and one independent Sonnet auditor with a separate session; the auditor checks missed boxes and class choice (class choice matters most in
   confusable pairs). Pilot: first 50 images of each batch, edge cases to the owner before the rest. Keep about 10 percent images with zero objects from the same categories (scoped negatives).
   Orchestrator check per range (lesson of the run log): **duplicate `instance_id` per frame**, boxes outside the image, boxes < 4 px, `frame['exhaustive_classes'] == scope`.
4. **Exhaustive scope rule.** Every frame of a batch has `exhaustive_category_ids` = exactly the batch scope (stored in `meta.json` `scope`, `labelled.json` `scope`); the other 80+ classes are neither positive nor negative.
   Never claim 88-class exhaustive scope.
5. **Freeze** per batch to `public-labelled/<name>` (one set per batch, scope differs per set) with the existing refusals plus: scope subset of the 88 names; every frame reviewed and exhaustive for exactly the scope; `provenance_unverified` carried; `licence_kind` re-run.

### B5. Export path: one list, same source name (smallest safe change)
`commons_holdout.py`, `export.py` and the trainer hard-code the three stairs names (`NAMES`, `COMMONS_TRAIN_NAMES`, `latest_classes()[0][85:88]`, `len(classes) != 88 or classes[85:88]`)
and one set (`public.commons_train` is a single string, `export.json commons_train` a single `{name, labels_sha256}`).
| option | verdict |
|---|---|
| (a) append a second frozen set to the existing single `commons-train` set | not possible without merging scopes: `load_commons_train` stamps one scope on every image of a set. |
| (b) `public.commons_train` becomes a string OR a list of `public-labelled/<name>`; scope per set; source name stays `commons-train` | **chosen**: no new source name (`write_outputs`, `check_image_paths`, trainer branch, `new_class_positives` already know it); era8b config (a string) behaves byte-identically. |
| (c) new source name `commons-train-era9` | rejected: touches `_source`, `write_outputs`, `check_image_paths`, trainer and tests for no gain. |
Concrete changes:
- `D/public_meta.py` `load_export_config`: accept a list of unique `public-labelled/<name>` entries (same regex); still requires `holdout_dhashes`.
- `D/commons_holdout.py`: `commons-train-init`, `commons-review-init`, `-review`, `-freeze`, `-eval` take `--classes a,b,c` (default the three stairs names; stored in `meta.json` `scope`); replace the `[85:88]`/`88` asserts by "scope is a subset of `latest_classes()[0]`"; `--holdout-eval` repeatable
  (a train init is separated from every frozen holdout); `commons-holdout-list` accepts several manifests to write one union sidecar (new file, e.g. `doubts/commons-holdout-era9.json`; the stairs sidecar sha stays pinned).
- `D/export.py` `load_commons_train` loops over the sets: scope from `labelled.json['scope']` (absent = legacy stairs names, so the existing set loads unchanged) must equal `labels.json['classes']`; `exhaustive_category_ids` = that scope; the holdout check covers the
  union of holdouts named in each `labelled.json`; `COMMONS_TRAIN_NOTICE` is built from the scopes present; `export.json` `commons_train` = `{sets: [{name, scope, labels_sha256, images, boxes, licence_counts, provenance_unverified, holdout_dropped, flickr_val_dropped, near_duplicate_dropped}], total_*}`.
- `T/data.py` `_declare_commons_train`: accept `sets` (every declared folder's `labels.json` sha must match; image parent must equal one of the declared folders) or the legacy `{name, labels_sha256}`; all other conditions unchanged (training only, `exports/<x>/train.json`, `train_sha256`).
- Commons rows stay exempt from `_select` caps (appended after `_select`), as in era8b.

## Part C: Export, training, evaluation, gates

### C1. Export and training
- Config `configs/final-2026-11-era9-all60.yaml`: era8b file + `public.manifest: ~/renoda/data/public/manifest-era9.jsonl`, raised `train_total_cap` (A4), `public.holdout_dhashes: doubts/commons-holdout-era9.json`,
  `public.commons_train: [public-labelled/commons-train-2026-11, public-labelled/<A1>, ...]`; owner codes M01-M60, `exclude_classes_by_home` E01 stairs group, `pass2_doubts`, seed, `min_box_px`, `strict_scope` unchanged. Classes: the same 88.
- `public prepare` -> `export final-2026-11-era9` -> gates -> 1-epoch smoke -> `fit --export final-2026-11-era9 --profile full --run-suffix pretrained-v1 --init yolox_s_coco` (run `yolox-final-2026-11-era9-full-pretrained-v1`; about 7-8 h, E: era8b 6.5 h plus +30-45 percent images). No active run may touch checkpoints.
- An era9 export that lacks any new set (Part B not done yet) is a valid interim **era9a** (Part A only): train it first if Part B is slow; Part B then yields era9b. Names `final-2026-11-era9a` / `-era9b` (open Q8).

### C2. Gates (all counts only; any failure is a stop)
| gate | check |
|---|---|
| G1 holdout leakage | 0 train rows within dHash <= 10 (stored and transposed) of any baked holdout image, 0 same sha256 / Flickr id / OI id / title series; `dropped.holdout_*` at export == 0 for commons-train rows (init already removed them; non-zero means the filters disagree); `val_sha256` of the stairs holdout unchanged. |
| G2 near duplicates | `drop_near_duplicates` and `_drop_flickr` counts reported per source; era9 train vs era9 val near-dup drops < 5 percent of new rows, else investigate (not auto-accept). |
| G3 scope proofs | per commons-train set: every image has `exhaustive_category_ids` == set scope; no annotation or ignore region outside the scope; no commons-train record in `val.json`; no `commons` (eval) image in `train.json`; owner 88-scope frame count equals era8b (540 frames, run log); positives per class by source. |
| G4 licence ledger | every non-owner record passes `licence_kind` in `write_outputs`; `ATTRIBUTION.csv` rows == non-owner images; `provenance_unverified` count in the ledger == flagged rows in the frozen `sources.json` == column count; per-set `licence_counts` and `provenance_reason` counts printed; no NC/ND/GFDL/OGL string. |
| G5 regression of old exports | `final-2026-11-era7-all60`, `era8` and `era8b` configs re-export byte-identical (`test_export_golden.py` extended to the new config keys and the ATTRIBUTION column rule). |
| GA selection | `available / selected` per class; share of era8b train keys kept (A4); per-class images and boxes by source; the A5.3 false-negative counts. |
| GB manifest | `manifest-era8.jsonl` sha256 unchanged; `manifest-era9.jsonl` first N lines == era8 lines; class-map sha256 recorded (original kept). |

### C3. Evaluation plan
| question | method | bar / report |
|---|---|---|
| stairs group must not regress | `evaluate --split eval/commons-holdout-2026-11` with era9 vs the era8b numbers in the run log (stairs 0.381, balustrade 0.320, handrail 0.230 AP50 obj_cls) | stop if any drops by > 0.05 AP50 or handrail falls below AP50 0.20 / recall 0.30 @ .30. The holdout is optimistic (shares a pool with commons-train); label it "commons holdout". |
| 85 classes vs era7 | `shared-compare --run era9 --baseline era7-pass2 --classes 85`; the near-dup limit is a CLI option `--near-dup-limit` (default 5 percent; the 8 percent used for era8/era8b is passed explicitly, not patched in code) | stop if the mean AP50 delta < -0.02 (`ab_verdict` tolerance). Era8b was -0.0062 (CI -0.0235..+0.0228); per-class swings on < 20-box classes are noise. Note the era8b near-dup 7.2 percent. |
| per-class before/after on fed classes | new `shared-compare --val-from <export> --baseline era8b --classes 88`: scores BOTH models on the era9 public val images of the target classes (A6), after the A2.5 leakage checks against **each model's own** train (key + dHash <= 10; era8b never saw these images, so expected drops are small). Per target class: images, boxes, AP50 era8b, AP50 era9, delta, `insufficient` flag. | report only; no pass/fail except "a class that is still at AP50 0 with >= 20 val boxes" goes to the owner. Paired image bootstrap as in A2.10. |
| Commons-fed classes | `evaluate --split eval/commons-holdout-era9-<batch>` for era9 vs era8b (era8b scores near zero on shower etc.) | indicative only (about 15 images per class): never an adopt/reject argument. |
| false alarms | detections per 100 images at .30 of trash_can, fan, stool, heater, radiator (the over-fed classes) on public val images without those classes (counts only) and on the E02 test export (counts only for agents) vs era8b | stop and report if a fed class fires > 2x era8b's rate with no AP gain. The three stairs classes need ~0.85-0.9 thresholds (run log); same likely for new classes: thresholds to be fixed on home frames. |
| real gate | **E02 owner home review** (test home, never trained; `export-test` path), owner looks at frames; agents see counts only | owner decision; M9 stays on era7 meanwhile. |

## Part D: Work breakdown

Implementation by Sonnet agents (medium effort) under the usual loop: spec -> independent architect review (Opus, this file) -> implement -> independent code review AND independent security review per code step -> fix -> checks -> local commit
(trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`; no push/PR/deploy without the owner). Server actions only by owner/orchestrator.

| step | what | owner | depends |
|---|---|---|---|
| S0 | A0 coverage report + look-alike audit, counts only [server]; decide tier 2 and `related-classes.json` edits | orchestrator + owner SSH | spec approved |
| S1 | code: `build_manifest_rows` + CLI `build-era9-manifest` (OI+LVIS, 3 splits, dedupe hooks, holdout leak filter), `public verify-fetched`, `public coverage-report`; tests T1-T6 | Sonnet impl; code + security review | S0 |
| S2 | `related-classes.json` edits; era9 config (cap placeholder); `shared-compare --near-dup-limit` and `--val-from`; tests T7-T9 | Sonnet impl; code review | S0 |
| S3 | deploy [server]; build rows (dry run, then real); fetch (existing downloader); verify; write `manifest-era9.jsonl`; `public prepare` uncapped -> set the cap; `public prepare` real; GA/GB report | orchestrator | S1, S2 |
| S4 | **interim era9a**: export, gates G1-G5, smoke, full fit, evaluation C3 (stairs, shared-85, fed-class before/after, false alarms) | orchestrator | S3 |
| S5 | code: `licence_kind` + provenance; `commons_fetch.py`; contact-sheet tool; tests T10-T13 | Sonnet impl; code + security review (request policy, path safety, UA content) | S3 may overlap |
| S6 | code: commons-train generalisation (B5: scope param, list of sets, repeatable holdout, union sidecar, trainer declaration, ATTRIBUTION column, NOTICE); tests T14-T20 | Sonnet impl; code + security review | S5 |
| S7 | `DETECTOR-ERA9-REVIEW-RULES.md` (class rules incl. shower, confusable pairs) -> owner sign-off | orchestrator + owner | S0 |
| S8 | deploy; Commons fetch per batch [server]; provenance investigation; triage; holdout cut; pilot 50 per batch; owner answers on edge cases | orchestrator | S5, S6, S7 |
| S9 | label ranges of 50 (labeller + auditor), orchestrator checks, freeze per batch; holdout sets frozen as `eval/commons-holdout-era9-<batch>` | Sonnet label agents (not the implementation agents), orchestrator | S8 |
| S10 | era9b export, gates, smoke, full fit, evaluation, report, E02 owner review | orchestrator + owner | S9 |

### D1. Tests (repo, `ml/detector-data/tests/`, `ml/detector-train/tests/`)
- T1 manifest builder: refuses to overwrite; era8 lines copied byte-for-byte; OI keeps only CC BY 2.0 and rotation 0; LVIS keeps only licence ids 4/5/7/8; row already in era8 counted not duplicated; `rows_out` and `out` exclusive; dry run writes nothing.
- T2 splits: OI validation/test and LVIS val rows become public `val`; a train row sharing a Flickr group with a val row is dropped by `_drop_flickr`.
- T3 verify-fetched: size mismatch, undecodable, EXIF != 1, over `MAX_PIXELS` -> dropped and counted; no retry; sha sidecar written.
- T4 dedupe: sha256, Flickr id, OI md5 group, dHash <= 6 vs existing and new rows; holdout dHash <= 10 (stored and transposed), Flickr id, OI id, sha -> dropped with the right reason; a distance-11 pair is kept.
- T5 exhaustiveness: a fetched image with the target class positive and a related class (new `related-classes.json` entry) annotated gets no exhaustive bit for the related class; an unverified OI label gives no exhaustive bit for any class other than the verified ones; a proxy-only class (shower) produces no positives.
- T6 selection: with the cap too low the rarest-first order keeps the new rare classes and the report shows the evicted common-class images; with the raised cap all candidates are kept; boxes per class never exceed `train_per_class_cap`; seed reproducible.
- T7 `shared-compare --near-dup-limit`; `--val-from` scores both models on the same renumbered payload, refuses a leaked key, counts near-dup drops, flags `insufficient`.
- T8 era7/era8/era8b configs export byte-identical (golden); T9 `related-classes.json` schema test (symmetry for the new heater/radiator/towel_radiator entries).
- T10 `licence_kind`: "No restrictions" (and spacing/case variants) -> `'pd'`; GFDL, "OGL v1.0", "KOGL Type 1", "GPL", "Copyrighted free use", bare "Attribution", any nc/nd token still raise; OI/LVIS URL strings unchanged.
- T11 commons-fetch (offline fixtures, no network): generic UA header exact and contains no e-mail/host/user name; semaphore never exceeds 2; 429 with `Retry-After` seconds and date waits that long; backoff capped; 8 consecutive throttles stop resumably; author cap, `min_mpix`, block list, extension filter; journal resumes without refetching.
- T12 provenance: each `provenance_reason` rule (fixture file pages); "No restrictions" + unknown author + no evidence -> `provenance_unverified: true` and the row is still kept; flag reaches `sources.json`, `labelled.json`, `ATTRIBUTION.csv`, `export.json`.
- T13 candidate separation: holdout cut is deterministic and author-group-safe (no author in both splits); a candidate matching a frozen holdout by dHash <= 10, sha, Flickr id or title series is excluded.
- T14 init/freeze with `--classes`: scope stored; scope not a subset of the 88 names refused; legacy default equals the stairs names; planted `prelabels.json` still refused; frame exhaustive for other than the scope refused; duplicate `instance_id` in a frame refused.
- T15 export: two sets with different scopes -> each image's `exhaustive_category_ids` equals its own set scope, no annotation outside it; stale `labels.json` sha of any set refused; planted holdout-close row dropped and counted; commons rows exempt from the cap; era8b single-string config identical to today.
- T16 trainer: `sets` declaration accepted; a folder not declared, a wrong sha, `val.json`, evaluation mode, `exports/<x>/train.json` mismatch all refused; legacy declaration still works.
- T17 `ATTRIBUTION.csv` has the `provenance_unverified` column only when a set carries it; NOTICE text lists the scopes present; `write_outputs` still refuses a non-allowed licence before any file is written.
- T18 head/mosaic: an image whose zone has only scope bits gives no loss for out-of-scope classes (extend `test_head.py` to a non-stairs scope).
- T19 no network in any test (monkeypatch socket); T20 console output of every new command contains counts and hashes only.

## Risks
| risk | mitigation |
|---|---|
| Part A shifts the 85-class baseline (cap binding, reshuffle) | A4 cap measurement; GA keeps-share report; shared-compare stop rule; interim era9a isolates Part A from Part B |
| trash_can/fan/stool dominate and over-fire | rarest-first + 6000 box cap; false-alarm check; optional image cap (Q5); thresholds per class on home frames |
| look-alike false negatives (heater/radiator) | A3.1 audit, `related-classes.json`, GA.3 counts |
| OI depiction/group boxes and "Mechanical fan" containing ceiling fans | existing ignore logic; **VERIFY (server)** the OI hierarchy for `/m/02x984l` vs `/m/03ldnb` |
| Commons supply smaller than R (20-150 usable per class, lower bound) | B0 only runs for still-short classes; depth-2 walk after the first batch; owner photos for the rest |
| Wikimedia throttling or block with the generic UA | policy in B2; stop and ask, never add contact data silently |
| unverified-provenance files | flag + ledger + counsel filter; counted in G4 |
| domain gap (museum, historic, outdoor) | contact-sheet triage; block lists; pre-1960 scans dropped unless clear (Q3) |
| leakage into the Commons or public val | G1/G2; holdout cut before labelling; union sidecar; `drop_holdout` backstop |
| labelling quality (shared instance ids, class choice in confusable pairs) | independent auditor on every range; orchestrator duplicate-id check; pilot with owner |
| tiny holdouts overinterpreted | `insufficient` flag; E02 is the real gate; no adopt verdict from these numbers |
| generalising the stairs path breaks era8b | G5 golden tests; legacy `labelled.json` without `scope` = stairs names |

## Order of work and stop conditions
Order: this spec -> architect review -> S0 + S7 in parallel -> S1/S2 -> S3 -> S4 (era9a) while S5/S6 are built and reviewed -> S8 -> S9 -> S10.
Stop: any G1-G5/GA/GB failure; a licence string outside the allowed set at export; an era8 manifest/class-map sha change; shared-85 mean AP50 drop > 0.02; stairs holdout regression (C3); throttling stop in B2;
pilot yield of a batch < 40 usable images (stop that batch, ask: owner photos?); the `public prepare` per-class report shows a fed class with < 20 train images after A (look for a mapping bug, `PublicMappingSuspect`).

## Open questions for the owner
1. Class definitions: shower (enclosure/cabin vs head vs both), radiator vs heater vs towel_radiator, water_heater vs combi_boiler, ceiling_light/pendant/led_panel/troffer. Needed before S9 (S7).
2. Tier 2 (piano, whiteboard, roller_blind, printer, filing_cabinet, speaker, hob, ...): fetch only when A0 shows a gap (proposed), or all?
3. Pre-1960 historic photos when the object is clear: accept (R Q7)?
4. Is a 12 percent group-hash carve from OI/LVIS train for tiny classes wanted (needs a `_build` change), or are the official val/test splits plus E02 enough (proposed)?
5. Per-class image cap for trash_can/fan/stool (default off)?
6. Owner photos or extra home frames for troffer, linear_light, led_panel, surface_spotlight, combi_boiler, tv_upper_module.
7. Exact "No restrictions"-style strings: accept only the measured "No restrictions", or also "No known copyright restrictions"?
8. Two stages (era9a Part A only, then era9b) or one export after Part B (proposed: two; the first is cheap and isolates the effect)?
9. Roboflow Universe CC BY datasets as a labelled shortcut (R Q6): still no.

## Could not verify (needs the server)
- `class-map.json` contents (LVIS/OI ids per class), the real LVIS category ids, the existing LVIS manifest row schema and the existing downloader (neither is in the repo).
- OI licence/rotation shares per class, the A0 gap per class, the era8b per-class selected counts, whether OI "Mechanical fan" includes "Ceiling fan" in the hierarchy.
- Which classes truly lack mappings versus caps (R item 2): the premise "never fetched" is the orchestrator's verification, not the repo's.
- Commons figures are the research's (lower bounds raw, +/- 50 percent usable, depth > 1 not walked); the generic-UA throttling behaviour; the exact `LicenseShortName` spellings beyond "No restrictions".

## Run log
(empty; filled when steps run)
