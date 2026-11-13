# DETECTOR-ERA8 — Tier B (business spaces) spec and prerequisites

> **Renumbered 2026-11-14: Tier B is now era9** (indices after 87, 88 -> 103), because the stairs group
> (`stairs`, `balustrade`, `handrail`, indices 85-87) cleared its gate first and took era8
> (`DETECTOR-ERA8-STAIRS-SPEC.md`). The class draft is now `era9-classes-v4-draft.json`
> (`append_after_index: 87`). This file name is kept for history; "era8" below means Tier B.

Status: **started 2026-11-12** at the owner's request. Class list, public-data coverage and prerequisites only.
Nothing was labelled, trained or added to `classes.json`. Source plan: `DETECTOR-CLASSES-03-expansion-plan.md`
sections 3.2 and 8 (owner-approved 2026-11-10; `display_fridge` dropped, so 15 classes).

## 1. Scope

era8 takes the detector from 85 to 100 classes (the 15 Tier B classes). Tier C (about 7 more) is a later spec.

| group | classes |
|---|---|
| retail and hospitality | `counter`, `display_shelving`, `display_case`, `coffee_machine`, `banquette`, `mannequin` |
| office, school, warehouse | `locker`, `glass_partition`, `pallet_racking`, `roller_shutter`, `high_bay_light` |
| gym and clinic | `cardio_machine`, `strength_machine`, `treatment_chair`, `treatment_bed` |

Split-of relations (the parent stays; era7 rules apply, a child is only added where the parent box is
re-labelled by a reviewer): `display_shelving` and `pallet_racking` from `shelf`; `banquette` from `sofa`;
`locker` from `wardrobe`/`cabinet`; `glass_partition` from `glass_door`/`room_divider`; `treatment_chair`
from `armchair`/`chair`; `treatment_bed` from `bed`; `coffee_machine` from `small_appliance`;
`high_bay_light` from `pendant_light`/`ceiling_light`. Each needs entries in the review-toolkit ALLOWED
table and in the export `SPLIT_PARENTS`, as for era7.

## 2. Public-data coverage (counts only, 2026-11-12, ai-server metadata, before any licence filter)

Boxes / images in Open Images V7 train+validation boxes and LVIS train annotations.

| class | Open Images | LVIS | verdict |
|---|---|---|---|
| `coffee_machine` | Coffeemaker 344 / 253 | coffee_maker 271 / 238 | usable, small |
| `cardio_machine` | Treadmill 256 / 114, Stationary bicycle 348 / 114 | none | small |
| `strength_machine` | Training bench 196 / 101, Dumbbell 426 / 113 | dumbbell 13 / 6 | partial (dumbbell is not a machine) |
| `locker` | none | locker 95 / 7 | effectively none |
| `counter`, `display_shelving`, `display_case`, `banquette`, `glass_partition`, `treatment_chair`, `treatment_bed`, `mannequin`, `pallet_racking`, `roller_shutter`, `high_bay_light` | none | none | in-house data only |

Notes:
- 11 of 15 classes have no public source; 4 have a few hundred boxes. Per-image licence filtering (reject
  unknown, NC and ND) is still new work and will reduce these numbers (see `DETECTOR-DATA-NEEDS-TV-ON.md` section 6).
- Tier C and candidate additions seen in the same scan: `projector` LVIS 54 / 52; `fire_extinguisher` LVIS
  165 / 141; `signage` Billboard 9860 / 3430 plus LVIS signboard 8091 / 1826 (confused with
  `painting_frame`); `vending_machine` LVIS 65 / 47 (not in the plan, owner may add).
- Open Images `Countertop` already maps to `worktop` (era7); it is not a source for `counter`.

## 3. Hard prerequisite: business-site scans (owner action)

The 60 store videos are one furniture store and do not cover Tier B. Per the plan: 3-5 sites per vertical,
order cafe/restaurant, office, retail, gym; clinic and salon follow. Training scans of other people's
premises need the site operator's consent and the same privacy rules as the store videos (frames stay on the
GPU box, never in artifacts or commits). Held-out sites are needed for the first honest test (era7 has no
home-domain val; all 60 homes are in train).

## 4. What can run now without scans (proposed, none started)

1. Licence-clean coverage report for the four public-source classes (counts per image licence).
2. Draft `classes.json` v3 (100 names, prompts) and class-map rows for `coffee_machine`, `cardio_machine`,
   `strength_machine`; class order must append after the 85 existing names.
3. Extend `era7_review_toolkit.js` ALLOWED and the export `SPLIT_PARENTS` for the splits above.
4. A review-rules document for the new classes (definition, edge cases, merges from plan section 3.4).

## 5. Phases once scans exist

1. Ingest and extract the scans on the GPU box, then pre-label with the existing 85-class model plus
   OWLv2/Grounding DINO prompts for the new classes.
2. Review every frame through the gateway as in era7 (pass 1 per object, pass 2 per frame).
3. Export with strict scope and `pass2_doubts`; retrain with the pretrained recipe; evaluate on held-out
   sites per class, and public val separately.
4. Core ML conversion; fix the ANE precision problem first (the 85-class model fails it).

## 6. Open decisions

1. Owner: which verticals and which sites first, and who arranges consent.
2. Owner: add `vending_machine`, or leave it for Tier C.
3. Whether era8 waits for the era7 home-domain result from the M9 salon test.

## 7. Dataset licence review (2026-11-12, from official pages; not legal advice)

| source | annotations | images | use for era8 |
|---|---|---|---|
| Open Images V7 | CC BY 4.0 | listed CC BY 2.0; Google makes no warranty per image; our manifest records the per-image licence | yes, keep the per-image record |
| LVIS | CC BY 4.0 | COCO/Flickr per-image licences (IDs 1-3, 6 are NC or ND); only ID 4, 5, 7 eligible = 26% of images (M8-18a) | yes with the filter; COCO/LVIS legal item still open, keep the with/without switch |
| COCO | CC BY 4.0 (secondhand) | same Flickr per-image licences | same as LVIS; official terms page could not be fetched, verify |
| V3Det | CC BY 4.0 ("allow commercial use") | Flickr terms, URL lists only, **no per-image licence shipped** | blocked until per-image Flickr licences are fetched and filtered (Flickr API) |
| Objects365 | CC BY 4.0 | "academic purpose only", no redistribution | **no** |
| BigDetection | not verified (repo page not reachable) | inherits source datasets (includes Objects365) | **no** until checked |
| Wikimedia Commons | per file | only CC0, CC BY, CC BY-SA, public domain (NC/ND not accepted) | yes, attribution and ShareAlike recorded per file |

Rule: only per-image CC0 / CC BY / CC BY-SA / public domain; reject unknown, NC, ND. CC BY-SA on training images is
an open question for the lawyer pack (it concerns the model, not only the images).

## 8. Wikimedia Commons candidate counts (2026-11-12, text-search hits only)

Commons full-text search over files (namespace File, bitmaps), one query per term. These are **search hits, not
verified photos of the class and not boxes**; every candidate still needs pre-labelling and review. Commons
accepts only free licences (section 7). The API rate-limited three queries (pallet racking, roller shutter,
high bay light); rerun them with a longer delay.

| class (term) | hits | class (term) | hits |
|---|---|---|---|
| `display_case` (display case) | 341,681 | `mannequin` | 103,593 |
| `counter` (retail counter) | 50,636 | `glass_partition` (glass partition office) | 25,093 |
| `coffee_machine` (coffee machine espresso) | 22,505 | `locker` (lockers) | 9,949 |
| `treatment_bed` (hospital bed) | 4,824 | `reception desk` | 2,983 |
| `banquette` (banquette seating) | 2,449 | `cardio_machine` (exercise bike 2,174; treadmill 1,031) | 3,205 |
| `treatment_chair` (dental chair 723; barber chair 387) | 1,110 | `strength_machine` (weight machine gym) | 98 |
| `display_case` narrow (glass showcase) | 439 | massage table | 169 |

Broad terms such as "display case" and "mannequin" include museum and fashion photos; expect a low class hit rate.

## 9. Decisions recorded 2026-11-12

- Owner: use several public sources together ("diğerlerini de kullanırız").
- Objects365 stays out of the commercial training mix: its page says academic purpose only and forbids
  redistribution. Using it needs a separate owner and lawyer decision; BigDetection stays out until verified.
- V3Det needs its annotation file (size not yet known) plus Flickr per-image licence lookups; the download
  needs explicit owner approval (filename, source and size stated first).

## 10. V3Det annotations (downloaded 2026-11-12 on ai-server, owner approved)

Files in `~/renoda/data/public/meta/downloads/v3det/` (annotations only, no images): `v3det_2023_v1_train.json`
(288,569,653 bytes, sha256 58137546b2e7d199d7d59184646badbf29f3227865d55120d29cc4ad7fbd1abd),
`v3det_2023_v1_val.json` (62,645,953 bytes, sha256 86326c26df2fd39b0fadd0c9d6a7ff779583cc80d556ab64f1825b3f79a4522f),
`category_name_13204_v3det_2023_v1.txt` (224,060 bytes, sha256 f85169608aa6315fd677ecdfd38970b2ca650b07eb4595e0e4fbe109b6d0f1f9).
Source: HuggingFace `yhcao/V3Det_Backup`. Train 183,354 images / 1,357,377 boxes; val 29,821 / 220,429.

Boxes (train+val) for Tier B related categories: mannequin 472; dumbbell 377 (+ dumbbell stand 42); treadmill 91;
stationary bicycle 49 and exercise bike 32; flat bench 89 and gymnasium bench 40; coffee maker 81; massage chair 97;
hospital bed 48; fire extinguisher 203 (Tier C); billboard 3132 and signboard 93 (Tier C); lcd projector 35 and home
projector 29 (Tier C). No category found for counter, display case, locker, pallet racking, roller shutter,
glass partition, banquette, high-bay light. Small numbers: V3Det adds about hundreds of boxes per class at most.

**Licence blocker.** The annotations carry only a file name that embeds the Flickr photo id (`<farm>_<server>_<photoid>_<secret>_c.jpg`);
no per-image licence. Looking up the licence needs the Flickr API (`flickr.photos.getInfo`), which needs a Flickr API
key. The owner would have to register the key; it must never be pasted in chat or committed (key file under
`~/.config/renoda/` on the GPU box like the fal key). Until then V3Det images are unusable for training.

## 11. Trial start (2026-11-12): licence-clean public boxes for the three pilot classes

Open Images V7 train+validation: every one of these images carries CC BY 2.0 (checked per image in the
`oi-*-images.csv` License column), so the counts need no further filter. Boxes / images:
`coffee_machine` Coffeemaker 344 / 253; `cardio_machine` Treadmill 256 / 114 plus Stationary bicycle 348 / 114;
`strength_machine` Training bench 196 / 101 plus Dumbbell 426 / 113 (dumbbells are not machines; decide the
mapping in the review rules). LVIS adds coffee_maker 271 (only the CC BY / CC BY-SA images).

Flickr API (for V3Det and any other Flickr-sourced list): a standard key is for non-commercial projects;
"commercial use of the API is allowed only with prior permission" (Flickr staff approval). Our use is a
licence lookup for training data of a commercial product, so a standard key may not cover it; ask Flickr before using one.
Key file convention if approved: `~/.config/renoda/flickr.env` with `FLICKR_API_KEY=...` (mode 600), like `fal.env`.

## 12. Commons and synthetic pipeline plan (draft, nothing built)

**Commons track.** (1) Query Commons by category and term per class, keep only per-file CC0, CC BY, CC BY-SA and public
domain, and write licence, author and file URL per image to `ATTRIBUTION.csv`. (2) Download only the shortlisted
files to the GPU box, outside any repo. (3) Pre-label with OWLv2 / Grounding DINO prompts from
`era8-classes-v3-draft.json`. (4) Human review of every box through the gateway, as in era7. (5) Cap images
per class so a class with 300k search hits does not dominate; keep a hard-negative share (museum, fashion, toy
photos that match the search term but not the class).

**Synthetic track.** Render catalogue 3D models (CC0 / CC BY, licence recorded per asset) in Blender on the
ai-server with randomised camera, lighting, clutter and backgrounds; boxes come from the renders. Best for
`counter`, `locker`, `mannequin`, `display_case`, `banquette`, `roller_shutter`. Real-image fine-tuning data is
still needed; keep synthetic images in a separate source tag so it can be switched off in the export.

**Evaluation.** A small real held-out set of business-site images is required before any quality claim; public
val and synthetic val do not establish it.

## 13. Decision 2026-11-12: V3Det dropped

The owner dropped V3Det. Reasons: it adds at most a few hundred boxes per class, 8 of 15 classes have no category,
and its image licences cannot be checked without a Flickr API key, which needs Flickr Pro and, for commercial
use, prior Flickr approval. The three downloaded annotation files (about 352 MB) were deleted from
`~/renoda/data/public/meta/downloads/v3det/` on ai-server at the owner's request. Sections 7, 10 and 11 stay as the
record of what was found (the sha256 values identify the files if they are ever fetched again). Era8 public
sources are now Open Images, licence-filtered LVIS, Wikimedia Commons and synthetic renders.
