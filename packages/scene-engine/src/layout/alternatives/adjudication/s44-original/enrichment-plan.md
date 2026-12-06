# Furniture appearance metadata enrichment plan (S4.4, plan only)

Status: proposal. No migration, no data change, no paid call, no fabricated values. Every "ASSUMPTION" is unverified.
Evidence was gathered read-only in `/Users/utkukaya/renoda/senior-project-ai-design-rules`.

## 1. Current state, with evidence

**Schema.** `Product` in `apps/api/prisma/schema.prisma` (line 858) carries `materials String[]`, `colours String[]` and `styleTags String[]` (`style_tags`), all `@default([])`. They are flat free-text arrays with no provenance, confidence, vocabulary version or reviewer. `ProductVariant` (line 1174) has `type` and `value` ("hex colour or texture asset key"), so variants may hold a colour, but the visual layer does not read them. `ProductImage` (1200) holds `objectKey`, `url`, `width`, `height`. `Asset3D` (1249) holds `glbUrl`, `mobileGlbUrl`, `thumbnailUrl`, bounds and triangle counts.

**Seed (the 267).** `packages/catalog-manifest/data/seed-v2-metadata.json` has 267 records: 212 `abo`, 28 `renoda-sam3d`, 27 `renoda-fixture`. Counts measured with a script:
- `materials`, `colours` and `styleTags` are absent from all 267 (0 present, 0 non-empty).
- Each record has a `licence` block (ABO is CC-BY-4.0, "Amazon.com", `termsUrl` creativecommons.org/licenses/by/4.0/), `images` (534 images in total), a `primary` GLB with bounds, a `mobile` GLB, `categorySlug` (65 distinct), `publicName` and `dimensions`.
- The larger category counts are tablo 15, yatak 14, kanepe 11, koltuk 10, hali 9, bitki 8, petek 8, sehpa 7.
- Categories where visual compatibility matters most: kanepe 11 + moduler-kanepe 6, koltuk 10, berjer 3, hali 9, sehpa 7, yemek-masasi 4, calisma-masasi 5, konsol-dresuar 4, kitaplik 6, komodin 6, gardirop 6, tv-unitesi 4, dolap 3, sifonyer 4, vitrin 1. That is about 100 records (hand count from the category tally; ASSUMPTION that this category list is the right priority set).

**Contrast, so the numbers are not conflated.** The older hand-written `seed/catalog.json` has 45 products and all 45 have all three fields filled, with Turkish free text (36 distinct material strings, 31 colour strings, 37 style strings, for example "kadife", "kiremit", "iskandinav"). The object importer (`packages/catalog-manifest/src/object-import.ts`, lines 153-155 and 462-464) already requires closed enums for generated objects: `OBJECT_MATERIALS` (alüminyum, çelik, plastik, cam), `OBJECT_COLOURS` (beyaz, siyah, gri, altın, krom) and `OBJECT_STYLE_TAGS`. The surface importer uses `SURFACE_COLOUR_FAMILIES` (`surface-import.ts` 189-218). So three incompatible vocabularies exist today, and none cover the ABO furniture records.

**What the ABO importer reads or discards.**
- `tools/catalog-cv2/extract-abo-listing-facts.py` (CV2-05v-5) reads only eight ABO listing fields from the listings archive: `color`, `color_code`, `material`, `fabric_type`, `finish_type`, `pattern`, `style`, `item_shape`. It deliberately does not read `item_keywords` or bullet points (seller search text shared across a listing's variants). Its output is documented as a private input that must not be committed.
- That output is consumed by `packages/catalog-manifest/src/variant-labels.ts`, using `src/data/colour-dictionary-tr.json` and `src/data/material-dictionary.json`. Result: family option labels, swatch hex, a `facetToken` ("a token of seed/catalog.json for `Product.colours`") and `materialKeys`. These are per family member. `variant-labels.ts` returns `unmapped` listing values for a private report only.
- No file that writes `Product.materials`, `colours` or `styleTags` for the ABO records was found in `seed-import.ts`, `bulk-import.ts` or `seed-data.ts`.
- The extracted facts file is not in the repo and I found no `abo-listing-facts*` file or `listings_*.json.gz` locally (searched the repo and `find /`). **So the number of the 267 with a usable source colour/material is unknown from local data: 0 verifiable here.** Counting it requires running the existing extractor on the owner's ABO archive (offline, no network).

**API that could carry the fields.**
- Vendor create/update DTO `apps/api/src/catalog/dto/vendor-product.dto.ts` (lines 180-205) already accepts `materials`, `colours` and `styleTags` (max 12 strings each, no vocabulary check).
- `ProductsService` selects them (`products.service.ts` 177, 328-333, 669-671) and filters on them (`p.materials && ...`); public response and facets expose them.
- The vendor CSV import is in `apps/api/src/vendor/csv.ts` and `vendor-imports.service.ts` (not inspected in detail; ASSUMPTION that it can carry the columns).
- Neither the API nor the DTO stores provenance. There is no admin curation endpoint dedicated to these fields (not found).

**How the engine consumes them.** `packages/scene-engine/src/layout/visual-composition/appearance.ts` (71 lines) takes caller-resolved `AppearanceTags` with `source: 'catalogue-tag'` (stated to be "vendor or curator claims, never observed properties"), lowercases, NFC-normalises, de-duplicates and sorts them (`norm`), and drops items with no tag at all (`appearanceOf`). `appearanceAvailability` reports counts per field and `sharedTags`, which are verbatim overlaps and are explicitly not a compatibility judgement. A typed `AppearanceObservationV2` (measured colour hex with coverage, finish, texture scale, `provenance`) is exported but "nothing produces or consumes it". With 0 records populated, `withAny` is 0 and the layers correctly report unavailable. No vocabulary or synonym mapping exists in the engine: "kahverengi" and "brown" would never match.

## 2. Sources by trust tier

| Tier | Source | What it can give | Licence / cost | Notes |
|---|---|---|---|---|
| T1 | Vendor-provided (vendor editor, CSV) | all three fields, per product | vendor's own claim; terms of service | Highest relevance, but only exists for live vendors. Unverified claim until reviewed; store as `vendor` source. |
| T2 | Source dataset fields (ABO listing: color, material, fabric_type, finish_type, pattern, style) | colour and material hints, weak style | ABO listings are the same CC BY 4.0 dataset as the models (stated in the extractor docstring; attribution "Amazon.com" already in each record's `licence`). Verify the listings licence text before storing derived values. | English text and sometimes seller keyword noise; `item_keywords` stay excluded as today. Style values in ABO are sparse and not designer-grade (ASSUMPTION). Map through a versioned dictionary, never store raw text. Free, offline. |
| T3 | Deterministic derivation from the model | dominant colour clusters from GLB base-colour textures/factors (primary GLB exists for all 267) | free, offline, reproducible | Candidate. Yields measured colour only (hex, coverage), matches the `AppearanceObservationV2.colour` slot. Cannot give material or style. Risks: baked lighting, multi-material meshes, textures stripped by brand-removal tooling (`tools/catalog-assets/remove-brand-textures.py`), untextured models with only a factor. Must report coverage and refuse when coverage is low. |
| T4 | Manual curation (owner or a named reviewer, spreadsheet round-trip) | all three fields | labour cost only | Required for style, and as the review step for T2 and T3. |
| T5 | Image-model inference | all three fields | paid, uncertain | Optional, future, off by default. Requires explicit owner approval, a named model, a spend cap and a pilot. Output is only a suggestion queue, never auto-accepted, never written to the live field without T4 review. Not part of S4.4. |

Style is the hardest field: no deterministic or dataset source gives it reliably. ASSUMPTION: style stays mostly manual for the priority categories, and may stay unknown for the rest.

## 3. Per-field provenance and confidence schema (proposal only, no migration in S4.4)

Additive and non-breaking: keep `Product.materials/colours/styleTags` as the published, reviewed values. Add one side table or a JSON column later; the design below is a data shape, not a migration.

```
AppearanceClaim {            // one row per (productId, field, value)
  productId, field: 'materials'|'colours'|'styleTags',
  value: string,             // canonical vocabulary id, never free text
  vocabVersion: string,      // e.g. "colours-v1"
  source: 'vendor'|'dataset-abo'|'derived-model'|'manual'|'model-suggestion',
  method: string,            // e.g. "abo-listing-dictionary-r1", "glb-basecolor-kmeans-v1", "csv-import"
  methodVersion: string,
  evidenceRef: string|null,  // e.g. asset id and texture hash, listing field name (never raw seller text)
  confidence: 'high'|'medium'|'low',  // ordinal on purpose; no fake probabilities
  coverage: number|null,     // derived colour only: fraction of surface area
  status: 'proposed'|'accepted'|'rejected'|'superseded',
  reviewedBy: string|null, reviewedAt: timestamp|null,
  createdAt
}
```
- Published arrays are a projection of `status = accepted` claims; the engine keeps reading arrays, so nothing breaks.
- Vocabularies are versioned JSON files (in the style of `colour-dictionary-tr.json`): `materials-v1`, `colours-v1`, `styles-v1`, each entry with a stable id, Turkish label, English synonyms, parent family (for example "meşe" under "ahşap") and `deprecatedBy`. Today's three vocabularies (seed/catalog.json, object-import enums, surface colour families) must be reconciled into one superset with an explicit mapping table; that mapping is itself reviewed.
- Colour is stored as a family id plus, when derived, an sRGB hex and coverage. Do not store a hex as a "colour tag".
- Confidence rules (proposal): vendor + matching dataset = high; one reviewed source = medium; unreviewed single dictionary hit or derived colour with coverage below a threshold = low and not published.
- API change later (not S4.4): vocabulary check in the vendor DTO, an admin-only claims endpoint, and `confidence` and `source` returned only to admin clients.

## 4. Validation

Automated (per run, blocking):
1. Every value is in the pinned vocabulary version; no raw free text reaches the published arrays. Unmapped source values go to a private report (as `variant-labels.ts` already does with `unmapped`).
2. Cardinality: materials at most 4, colours at most 3, styles at most 3 (same caps as `object-import.ts`).
3. Conflict detection between sources for the same product and field: disjoint colour families, or a material that contradicts the category (a fabric sofa listed as "mermer"), or a derived dominant colour that matches no vendor/dataset colour family. A conflict sets both claims to `proposed` and sends the record to manual review. No automatic winner.
4. Family consistency: members of one product family should differ only on the axis the family declares (`variant-labels.ts` axes); flag members whose colour is identical when the axis is colour.
5. Idempotence: re-running a method with the same inputs gives byte-identical claims (same property as the existing manifest tooling).

Sampling review (manual, before any batch is published):
- Stratify by category and source; sample 20% or at least 30 records per batch (ASSUMPTION; adjust after the pilot). Two independent reviewers check a 10-record overlap to estimate agreement.
- Acceptance thresholds (proposal, owner to confirm): per-field error rate in the sample at most 5% for colour, at most 10% for material, at most 15% for style, with the 95% upper bound reported (with n=30 the bound is wide, so state it rather than claim a rate). Any batch that fails is rejected whole and its method is revised. Reviewer agreement (Cohen's kappa) at least 0.6 on the overlap, else the vocabulary definitions are revised first.

## 5. Incremental rollout

1. **Pilot (about 30 records).** Mix of sofa, rug, table and storage records from the 267. Run T2 (needs the owner's ABO archive and the existing extractor) and T3 offline; compare them with each other and with manual labels from T4. Output: measured agreement, unmapped rate, and the share where the derived colour was unusable. Decide from the data whether T3 is worth keeping.
2. **Priority categories of the seed (about 100 records).** Sofas, armchairs, rugs, coffee/dining/work tables, console, bookcase, chest, wardrobe, TV unit. Publish only accepted claims.
3. **Rest of the seed (to 267).** Skip categories where compatibility is weak (tablo, bitki, petek, appliances) unless cheap; unknown is acceptable.
4. **Live import (about 7,500 ABO).** Only after step 2 shows the pipeline meets the thresholds; dictionary coverage and review sampling scale by batch, not by manual review of every record. Writes to the live DB follow the existing rule (`main` plus `infra/deploy.sh`, manual backup, owner go); this plan authorises none.
5. **Vendor-entered data.** Add vocabulary validation and an "unreviewed vendor claim" status; vendors get pick-lists, not free text. The vendor claim stays distinguishable from reviewed values.

## 6. Missing-data handling

- Unknown stays unknown: empty array means "no accepted claim", not "none" and not "neutral". Never write a category-based default (for example "sofa => fabric").
- The engine reports the field as unavailable per item and per pair (`appearanceAvailability.withAny`, `byField`). A pair is judged on a field only when both items have an accepted value in the same vocabulary version; otherwise the result for that field is unavailable.
- Unavailable fields carry no weight in scoring and must not be imputed, averaged, or penalised. Explanations must say "not assessed", not "mismatch".
- Low-confidence or `proposed` claims are not exposed to the engine.
- `sharedTags` equality is not compatibility (already documented in `appearance.ts`). Compatibility rules (for example, warm wood with cool grey) need their own versioned, human-validated rule set, separate from this enrichment.

## 7. Evaluation of actual compatibility

No claim that the layers judge compatibility well until a human-judged benchmark supports it. Proposed blinded pairwise study:
- **Stimuli.** For each of about 40 scenes or item sets, render two variants that differ only in the appearance dimension under test (for example two rug colours next to the same sofa). Use the same camera, lighting, layout, and neutral surroundings. Randomise left/right and order.
- **Raters.** At least 8 raters (design-literate or the target users, to be decided), blinded to engine output and metadata, 3 to 5 raters per pair. Include duplicated pairs (about 10%) and swapped-order repeats to measure rater consistency, plus a few attention-check pairs with an obvious answer.
- **Task.** "Which room looks more visually coherent?" with a "no preference" option, and a separate low-confidence flag.
- **Metrics.** Engine-vs-majority agreement on decided pairs with a bootstrap 95% CI; agreement on pairs with a strong human majority (at least 80%) reported separately; "no preference" rate; inter-rater reliability (Fleiss kappa or Krippendorff alpha); intra-rater repeat agreement; and a per-category breakdown. Compare against baselines: random, the previous arm without appearance, and a colour-only hue heuristic.
- **Reporting.** State n, CIs, and the rate of "unavailable" pairs (unavailable pairs are not counted as correct). With about 40 pairs the CIs are wide; the result supports "better than baseline or not", not a fine-grained quality figure. Keep the benchmark held out; never tune dictionary or rules on it.
- **Ethics and cost.** Rater consent and compensation are owner decisions (section 8).

## 8. Risks, owner decisions and cost

Risks:
- ABO listing values may be wrong or unrelated to the rendered model (a listing's variants share text); the dictionary may map ambiguous words wrongly (for example "natural", "multi").
- Derived colours reflect textures and baked lighting, and may be removed or altered by the brand-texture removal tooling.
- Three existing vocabularies disagree; merging may change `facetToken` values and live filters or facet counts (`products.service.ts` facets).
- Style is subjective; inter-rater agreement may be low, in which case style stays unknown.
- Licence: storing derived values from ABO listings is probably covered by CC BY 4.0 with attribution (ASSUMPTION; confirm against the listings terms). Raw seller text must not be committed or published, as the extractor already requires.
- Overclaiming: publishing enriched tags without the human benchmark would let the engine appear to judge compatibility.

Owner decisions needed:
1. Approve the pilot: run the existing ABO listing extractor on the local archive (read-only, no network) and the offline GLB colour derivation.
2. Approve the unified vocabulary owner and review authority (who reviews and signs off, and the thresholds in section 4).
3. Approve the schema direction (claims table versus JSON column) before any migration is written; migration timing and live DB writes follow the usual gates.
4. Decide whether image-model inference is ever allowed, with model, spend cap and review policy; default is no.
5. Rater recruitment, consent and compensation for the study in section 7.
6. Confirm the priority category list.

Cost (estimates, not measured):
- Compute: free for T2, T3 (local scripts).
- Manual labour: about 30 pilot + about 100 priority records, a few reviewer-hours each batch (ASSUMPTION: 1 to 2 minutes a record, so roughly 4 to 6 hours for the 100-record tier plus review sampling). Live import review is sampled, so it scales with batches, not records.
- Human study: rater time only (about 8 raters at about 1 hour); no paid model calls.
- Image-model inference: $0 in this plan; a future spend cap is an owner decision.
