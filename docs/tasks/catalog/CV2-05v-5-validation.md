# CV2-05v-5 validation: pure variant labels, vocabularies, price, names (and the whole-repo checks of 05v-1b + 05v-5)

Date 2026-10-29. Branch `feature/cv2-05v-5` from `origin/main` 3306836, spec cherry-picked (rev 3), `origin/main` f0de0d0 (PR #36, 05v-6a) merged in.
Spec: `CV2-05v-2-6-wave2-spec.md` rev 3, section 8 (and 3.0 for 05v-1b, see `CV2-05v-1b-validation.md`). No push, no live action, no catalogue database touched
(scratch resources only: databases `keyif_v5_e2e`, `keyif_v5`, runner scratch `keyif_v5_s_*`, Redis DB 6, bucket `keyif-v5`).

## What was built

All in `packages/catalog-manifest`, pure, no I/O, its own package entry `@keyif/catalog-manifest/variant-labels` (like `seed-import`; the existing size test
`dist/index.* stay under their cap` showed that exporting the dictionaries from `index.ts` would push the API/web bundle from <170 kB to 205 kB, so the spec's
"export from index.ts" is deliberately replaced by the subpath):

| item | where |
|---|---|
| labels, axis, swatch hex, facet token, material keys, photo chip, hold | `src/variant-labels.ts` `deriveFamilyOptions` / `deriveFamilyOptionSet` |
| colour vocabulary (84 entries, 372 words, TR label + hex + facet token; listing-only words) | `src/data/colour-dictionary-tr.json`, `matchColours`, `nearestColourPart` |
| material vocabulary (27 entries, TR/EN, textile/generic/fallback kinds) | `src/data/material-dictionary.json`, `matchMaterials`, `materialLabel` |
| size (inch/foot/mm to whole cm, seat counts, set/pack, size words, measured size) | `parseSizeText`, `measuredSizePart`, `dimsDiffer` |
| mount phrase | `MOUNT_PHRASE_TR` (`Zemin`, `Duvara monte`, `Tavana monte`, `Yüzey üstü`) |
| photo-chip marker | `FamilyOption.photoChip`, `isOrdinalOptionLabel`, `ordinalLabel` (`Seçenek n`, n = position in the whole frozen family) |
| price rule | `deriveFamilyPrice` |
| names | `deriveSiblingName` (<= 120, cut at a word boundary), `deriveSiblingSlug` (= `seedSlug`, moved to `src/slug.ts` and re-exported by `seed-import.ts`) |
| hold rule | member level, only for photo-chip members whose first image equals an earlier member's |
| facet vocabulary fixture | `src/testing/colour-facet-vocabulary.json` (the 31 tokens of `seed/catalog.json`, sha pinned; recomputed by the test) |
| coverage report tool | `tools/catalog-cv2/report-variant-labels.mjs` (+ `extract-abo-listing-facts.py`, `test_extract_abo_listing_facts.py`) |
| `stripBrandTokens` | `src/names.ts` (brand words never reach the matchers) |

Decisions recorded where the spec left room:

- **Colour source order.** Owner instruction "listing colour fields first": candidates are the listing `color` field, the name tail, and the nearest dictionary colour of
  `color_code`; the source that separates the members best wins, ties go to the earlier one in that order (`COLOUR_SOURCE_ORDER`); a member without a colour in the chosen source falls back to the others. This was the coordinator's instruction, based on the Q1 data analysis (the listing colour separated the most families); the spec text of section 8 was amended accordingly (rev 3a).
- Colour lists are split into items (`,` `;` `/` `&` `+` `and` `with`), a phrase never spans two items, up to three colours are kept (the short form keeps two).
- A bare listing `material` of "stone" is ignored: 689 of the 695 listings with exactly that value are Stone & Beam products (a colour name, on rugs and sofas).
- `Linen` is a colour in listing colour fields (`Keten rengi`) and a material (`Keten`) everywhere else; wood species and finishes are colours only.
- Facet tokens: a colour without a token in `seed/catalog.json` (red, pink, purple, orange, brown, navy ...) gives `facetToken: null` (`Product.colours` stays empty), as the spec requires every token to equal a seed token.
- Not done here (belongs to 05v-6b): `variant-labels-r1.json`, because the frozen `selection-r4-families.json`/image sha256 files are not in the tree.

## Commands and results (merged tree, final)

| check | command | result |
|---|---|---|
| install | `pnpm install --frozen-lockfile` | up to date |
| build | `pnpm --filter './packages/*' build` | 0 errors |
| prisma | `pnpm db:generate`, `pnpm db:deploy` on `keyif_v5_e2e` | ok, all 45 migrations |
| lint | `pnpm lint` | clean (`--max-warnings 0`) |
| typecheck | `pnpm typecheck` | 0 errors in all workspaces |
| unit | `pnpm test` | jobs 13, scene-schema 137, scene-engine 622, catalog-manifest 371 (+4 skipped; 79 are `variant-labels.test.ts`), web 943 (+1), worker 500, mobile 407 (+3): all pass |
| seed data | `pnpm --filter @keyif/catalog-manifest seed-data:check` | clean |
| api-client | `pnpm --filter @keyif/api-client check` | no diff |
| migration chain | `CHAIN_BASE_REF=origin/main pnpm --filter @keyif/api test:migration-chain` | S1 (45), S3 (35), S2 (44 -> 45), S6, S4, S5 PASS; S2b retired (skip) |
| reviewed runner | `test/run-product-family.cjs`, names temporarily pointed at `keyif_v5_e2e` (the committed runner only accepts the catalogue databases), reverted | scratch db-check 71 passed, e2e db-check passed, 1b populated-table apply, 1b reset and 05v-1 reset proofs ok |
| API e2e | worker (`pnpm --filter @keyif/worker dev`) running, `pnpm --filter @keyif/api test:e2e` against `keyif_v5_e2e` | 46 test files passed, 410 tests passed, 1 skipped (merged tree, after the 05v-6a merge) |
| scene packages | `git diff --stat origin/main -- packages/scene-schema packages/scene-engine` | empty |

(The recess e2e suites refuse any database not ending in `_e2e`, so the e2e ran on `keyif_v5_e2e`; a first run on `keyif_v5` passed 44 of 46 files and failed exactly those two guards.)

## Tests of 05v-5 (`variant-labels.test.ts`, 79 tests)

Dictionaries (unique words, valid hex/labels, facet tokens equal the seed's); colour matching (longest phrase, dark/light modifier, lists, listing-only words, brands,
nearest colour); material matching (cap of two, generic fabric dropped, foam fallback, species are not materials, brand stripped); size parsing (inch/foot/foot-inch/mm,
no English unit, seats, sets, packs, size words, measured size, 5% rule); eight axes from the varying dimensions; fixed order colour · material · size; unchanged dimension
not repeated; colour source choice and fallbacks; mount phrase (alone gives OTHER, appended otherwise, all 16 mount pairs); photo chip (ordinal = sort order, anchor never a chip,
colliding siblings all become chips, too-long labels, short forms); hold rule (only chips, never a word-labelled duplicate, chains, never the first); determinism under 20
shuffles; stability under a partial attach; error cases; ten golden real families (`fixtures/variant-label-goldens.json`); price goldens for WALL/FLOOR/CEILING/SURFACE, clamp
0.5-2.5, band, rounding, unchanged price for a mount-differing sibling, invalid dimensions; names (<= 120, word boundary, invalid label) and slugs; parity with the API axis helpers.

## Coverage report (real data)

Inputs (read only, not committed): `abo-families.json` (4,779 families, sha256 9c93...), `abo-mapped.json` (7,515 models), `seed-curated-abo.json`, listing facts extracted by
`extract-abo-listing-facts.py` from the ABO listings archive (the spec's `docs/tasks/catalog/assets/abo-listings.tar` is not in the tree; the copy in the session scratchpad,
sha256 b7f7ceac..., was used) into the eight-field `abo-listing-facts-r1.json` (7,515 models, 7,095 with `color`, 5,807 `material`, 1,343 `fabric_type`, 3,226 `color_code`).
Stand-ins until the frozen bulk files exist: anchor = seeded model else lowest id (188 seeded + 1,154 other anchors), first image = ABO image id, mount = the category's default mount
(so no family mixes mounts: 0 mount-differing families, the mount path is covered by unit tests only), extents x = width, y = height, z = depth.

```
node tools/catalog-cv2/report-variant-labels.mjs --assets docs/tasks/catalog/assets --facts <abo-listing-facts-r1.json> --out <empty private dir>
```

| measure | value |
|---|---|
| families | 4,779 (3,437 single, **1,342 with more than one model**, 4,078 models, 2,736 siblings) |
| family axis of the word-label members | COLOUR 450, COLOUR_SIZE 246, SIZE 240, COLOUR_MATERIAL 175, COLOUR_MATERIAL_SIZE 171, MATERIAL_SIZE 51, OTHER 9 (nothing varies) |
| dimension varies in family | colour 1,042, material 397, size 708 |
| **families that still need a photo chip** | **67 of 1,342 (5.0%)**; 1,275 families have none, 36 have 1 chip, 18 have 2, 13 have 3 or more |
| photo-chip siblings | **130 of 2,736 (4.75%)** |
| by sub-wave | seeded-anchor families 16 of 188 (49 of 730 siblings); other families 51 of 1,154 (81 of 2,006 siblings) |
| reasons (members) | label collision 95, label too long even in short form 23, no distinguishing part 12 |
| by category (families) | hali 13, kanepe 13, moduler-kanepe 11, koltuk 5, bahce-mobilyasi 4, yatak-basligi 4, 12 others 1-2 each |
| held members (duplicate first photo, all are photo chips) | **9 members in 4 families** (6 in seeded-anchor families, 3 in others) |
| unmapped listing values | colour 88 distinct / 164 occurrences (8 on photo-chip members); material 88 distinct / 295 occurrences (9 on photo-chip members); mostly DE/FR/NL/ES words (second synonym round); the list itself is private (`unmapped-tokens.json`, not committed) |
| label length | max 40, 320 labels longer than 30 |
| sibling names | 2,736 built, 0 over 120 characters, 83 anchor names cut at a word boundary |
| price | 2,730 priced (6 without a defaults row): 1,336 same size (anchor price), 702 scaled up, 692 scaled down; 56 clamped to the band minimum, 298 to the maximum |
| determinism | reversed input gives the same result for all 1,342 families; output digest 190bdfc2... |

Compared with the Q1 estimate in the spec (27 families / 61 members that "no word label can tell apart"), the real count is 67 / 130: the estimate counted a member as
ambiguous only when its words were equal, while the label rule also needs every final label to be unique, so members that share the same colour list (three-colour rugs, `Red`
versus `Red Stripe` cushions, sectional components with identical colour but another model number) become chips. Photos exist for all of them. The held count (9 members) is higher than the spec's "about 1 family" (4 families).

Where it can still be reduced (not done): a pattern word set (stripe, floral, geo) as an extra colour qualifier; using the measured size when the text sizes of two siblings are equal but
their extents differ; DE/FR/NL/ES/IT colour and material synonyms (round two); a family-level view of 3-colour rugs.

## Open risks

- Anchors, first-image identity (ABO image id instead of sha256) and mounts are stand-ins; re-run the report on the frozen `selection-r4-families.json` before gate G-L.
- Material labels come from seller data: a wrong listing `material` gives a wrong public word (the "stone" artefact was found; others may exist). Review the sample at G-L.
- Only 40 of the 84 dictionary colours (29 of the 31 seed tokens) map to a seed facet token, so the colour filter finds only those families until more tokens exist in the catalogue.
- The committed `run-product-family.cjs` cannot be run on a stand-in database; the proof above used a temporary local substitution of the database names.

## Review round (CV2-05v-5-review.md, CHANGES REQUIRED) and the fixes

| finding | fix | test |
|---|---|---|
| F1 size parser read `in`/`cm` inside words (`Set 2 Ink Blue` gave `5 cm`) | letter units need a word boundary: `(?![a-z])` | `Set 2 Ink Blue`, `Cushion 3 Individual`, `Rug 5 inside` (+ `4 Indigo`, `3 feeling`, `7 cmx`) give null; `5 in`, `2 ft`, `10 cm.` still parse |
| F2 slug dropped the Turkish dotless i (`k-rm-z`) | `deriveSiblingSlug` only maps ı to i and İ to I before `seedSlug`; `seedSlug` is unchanged | Kırmızı, Açık gri, Kırık beyaz · Yün, İnci / Çok renkli, IŞIK ılık; `seedSlug('Kırmızı')` still `k-rm-z` |
| F3 `slate brown` and `dark brown` shared a label | `slate brown` is `Kahve-gri`; a colour's identity is now its label, and a dark/light word that produces the label of an explicit entry returns that entry (same hex and facet) | all colour, material (TR and EN) labels and mount phrases are unique; every `dark|light <word>` of every dictionary word keeps one hex per label; all labels pass both `isValidOptionLabel` and the API `isAcceptableFamilyLabel` |
| F4 price could be 0, band optional | `band` is required (`price_band_invalid` when missing, below 1, inverted or not finite); a scaled price is at least one step | 40 TL anchor at half area gives 50 (band 1-1000) or 100 (band 100-1000); missing band throws; a height-only difference rounds 1299 to 1300 while the same size keeps 1299 (documented) |
| F5 colour source order | code kept (listing colour first, instruction based on the Q1 analysis); spec section 8 amended (rev 3a) with the reason | existing source tests |
| parity test | compares `FAMILY_PICKER_AXES` (not `FAMILY_AXES`, which 12g extends with `MOUNT`) | parity describe |
| photo chip and mount | `FamilyOption.mountPhrase` is kept for photo chips too; the chip label stays `Seçenek n` so the API's strict `isOrdinalLabel` keeps recognising it | chip with wall mount |
| duplicate word | identical parts of a label are printed once (`Ahşap` colour and `Ahşap` material) | `Ahşap` once |
| Turkish casing | `Açık inci`, `Koyu inci`, `İnci`, no combining dot (U+0307) | Turkish casing describe |
| doc comment | `matchColours` says three colours | - |

Re-run after the fixes: package build, lint, typecheck clean; `catalog-manifest` 383 passed (4 skipped; 91 are `variant-labels.test.ts`); api 500 passed; worker 407 passed (3 skipped).
The coverage numbers above are the re-measured ones (the fixes moved one chip member and one too-long member, nothing else).
