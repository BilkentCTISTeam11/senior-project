# CV2-05v-5 review (parts 05v-1b and 05v-5)

Date 2026-10-29. Reviewer: independent code reviewer. Branch `feature/cv2-05v-5` at `b959a7c` (spec `CV2-05v-2-6-wave2-spec.md` rev 3, merged with PR #36).
Read: the whole diff against `origin/main`, spec sections 3.0, 8 and "Owner answers", the two validation records.
Run: package build, `catalog-manifest` tests (371 pass, 4 skipped), `product-families.spec.ts` (18 pass), `typecheck` for catalog-manifest and api, `pnpm lint`,
the chain runner `CHAIN_BASE_REF=origin/main` (S1 45, S3, S2 44 to 45, S6, S4, S5 pass; S2b retired), `test_extract_abo_listing_facts.py` (4 pass), plus probes of the built
`dist/variant-labels.cjs` and one scratch database `keyif_rev_v5a` (dropped; no `keyif_rev*` or `chain_*` database is left). No code was changed.

## Verdict: CHANGES REQUIRED (small, all in `variant-labels.ts` / the dictionary; the migration and API helpers are fine)

05v-1b is good to merge as it is. 05v-5 is well built (pure, deterministic, a good test suite, a sensible subpath), but three defects would put wrong or ugly
public strings into the frozen `variant-labels-r1.json` that 05v-6b will pin, so they should be fixed before that freeze. None needs a design change.

## Good

- The enum-in-transaction handling is right: the CHECK compares `axis::text`, so no new value is used in the transaction that adds it. The CHECK swap is one DROP plus one ADD in the same transaction (no window without a constraint).
- `FAMILY_PICKER_AXES` is a real allow-list, `familyUnionAxis` ignores non-picker values, and the flag tables round-trip all eight values.
- Label rules are consistently derived from "dimensions that vary", sortOrder and ordinals are computed over the whole frozen family (stable under a partial attach), and `assertDistinctOptionLabels` is a last safety net.
- Determinism is properly constructed (anchor first, `byteCompare` order, no locale-dependent sorting, `toLocaleLowerCase('tr-TR')` is explicit); the 20-shuffle test and the reversed-input run over 1,342 real families agree.
- Honest validation record: it reports 67 families / 131 chips against the spec's estimate of 27 / 61, and 4 held families against "about 1", rather than hiding it.

## 1. Migration `20261030100000_family_axis_material` (live safety)

APPROVE. Evidence: chain runner passes S1/S2/S4/S5; my own scratch run on PostgreSQL 16.15 applied the file with `psql -1` (one transaction) on a table holding 2 rows: rows
unchanged, `COLOUR_MATERIAL_SIZE` + colour accepted, `MATERIAL_SIZE` + colour refused with `product_family_members_colour_axis`, and a second apply is a no-op (`IF NOT EXISTS`).

- `ADD VALUE` inside a transaction is allowed on PG 12+ (live is PG 16), and there is precedent in four earlier migrations. `SET LOCAL lock_timeout` works because Prisma sends the file as one multi-statement query (same pattern as `20261027213000`).
- Locks: `ADD VALUE` takes no table lock; DROP/ADD CONSTRAINT takes ACCESS EXCLUSIVE on `product_family_members` and validates by a scan, but the table is empty on live (no attach has run) and `lock_timeout` 10 s turns a blocked acquisition into a clean failure. No rewrite.
- 💭 Operational note for the runbook: after this migration an old API image with an old Prisma client cannot read a row whose axis is a new value (enum decode error). It only matters once material members exist, i.e. after attach, which the 2a/2b capability gate and the "never roll back below 05v-2" rule already cover. Worth one line in the 05v-7 runbook.
- 💭 The reset script leaves the four labels in place (documented and tested). Fine.

## 2. Findings in 05v-5

### 🟡 F1. Size parser matches a unit prefix inside a word, so unrelated text becomes a public size

`variant-labels.ts:414`: `UNIT = (cm|mm|inches|inch|in|ft|feet|foot|"|...)` has no word boundary after the alphabetic units. Probes on the built code:

| name tail | result |
|---|---|
| `Set 2 Ink Blue` | `5 cm` |
| `Cushion 3 Individual` | `8 cm` |
| `Rug 5 inside` | `13 cm` |

If a family's tails are like `2 Ink Blue` / `4 Indigo`, the label will carry an invented `5 cm` and (because it differs) make `size` "vary". Real ABO tails contain colour words such as "Ink Blue" (the spec names it).
**Suggestion:** require `(?![a-z])` after the word units (`cm`, `mm`, `in`, `inch`, `inches`, `ft`, `feet`, `foot`), and add the three probes above as tests. Re-run the coverage report afterwards; the chip count may move.

### 🟡 F2. Slug drops the Turkish dotless ı: `Kırmızı` becomes `k-rm-z`

`deriveSiblingSlug = seedSlug(name, key)` and `seedSlug` is NFKD plus strip marks. `ı` (U+0131) has no decomposition, so it is removed and splits the word:

```
Modern Sofa, Kırmızı      -> modern-sofa-k-rm-z-cc969df6
Modern Sofa, Kırık beyaz  -> modern-sofa-k-r-k-beyaz-cc969df6
Modern Sofa, Açık gri · Yün -> modern-sofa-ac-k-gri-yun-cc969df6
Modern Sofa, İnci / Çok renkli / Şampanya -> inci / cok-renkli / sampanya (correct)
```

`İ` is handled (NFKD gives `I` + dot), `ı` is not. Slugs are public URLs and become identity-like once live (the canonical-URL follow-up spec exists for exactly this), so fix before freezing.
**Suggestion:** do NOT change `seedSlug` (it would change the pinned slugs of the 267 seeded products); in `deriveSiblingSlug` (and only there) replace `ı` with `i` (and `İ` with `I`) before calling `seedSlug`, and add a test with `Kırmızı`, `Kırık beyaz`, `İnci`. Affected: 12 colour and material labels contain `ı` (Kırmızı, Kırık beyaz, Kızılcık, Sarı, Altın, Bakır, Adaçayı, Kayın, Kâğıt, ...) and every `Açık <colour>` label (the light modifier plus Açık gri, Açık yeşil, Açık meşe, Açık kahverengi), so a large share of siblings is hit.

### 🟡 F3. Two colours share one Turkish label, so a legitimate pair collapses into photo chips

`colour-dictionary-tr.json` lines 223 and 680 both have `"tr": "Koyu kahverengi"` (words `dark brown / deep brown / chocolate / dark chocolate` versus `slate brown`) but different keys. Probe: a family of colours `Indigo, Ivory, Dark Brown, Slate Brown` gives `Lacivert, Fildişi, Seçenek 2, Seçenek 3`: the two brown members are different colours to the matcher, identical to the reader, and both become chips.
**Suggestion:** give `slate brown` its own label (for example `Kahve-gri` or `Koyu taupe`) or move the words into the first entry; add a dictionary test that TR labels are unique per entry (the current test only checks words). The same test would also catch a modifier collision (`Koyu` + base label equal to an explicit entry).

### 🟡 F4. `deriveFamilyPrice` can return 0 (and has no required band)

`band` is optional. With no band, `Math.round(price*scale/step)*step` returns 0 for a low anchor price (probe: anchor 40 TL, member half the area gives `0`). The report tool always passes a band, but the planner is a different caller and a free 0 TL product is worse than a thrown error.
**Suggestion:** make `band` required, or return `Math.max(step, rounded)` and throw `price_result_invalid` when the result is below 1.
Also (💭): a height-only difference (ratio 1.0, but outside the 5% band) rounds the anchor price to the step (1299 gives 1300) while the anchor keeps 1299. Spec-conformant; mention it in the notes so nobody is surprised.

### 🟡 F5. Colour source order differs from the spec text

Spec section 8: "prefer the name tail". Code: `COLOUR_SOURCE_ORDER = ['listing', 'name', 'code']` (listing first). The validation record says this follows an owner instruction ("listing colour fields first"); I could not verify that instruction from the repo. If it is the owner's, amend the spec text (one sentence); if not, change the constant (the code is one line). Not a code bug.

### 💭 Smaller points

- Held rule (as implemented): only a photo chip, and only when its first image equals an EARLIER member's. This matches "only true duplicate-photo members are held" and "per member". The order dependence is a choice: a chip whose photo equals a LATER word-labelled member's photo is not held. If intended, add one sentence to the validation record.
- A chip loses the mount phrase (`Seçenek n`); `mount_differs` stays in `notes`, which is enough for the planner but the UI will not show the mount for such a member.
- `Ahşap · Ahşap` and `Keten rengi · Keten` appear when a word is both a colour and a material (`wood`, `linen`, `stone`) and both dimensions vary. Cosmetic; a dedupe of identical consecutive parts would remove it.
- `matchColours` doc comment says "At most two distinct colours" but `MAX_COLOURS = 3` (`variant-labels.ts:265`, `:309`).
- `deriveSiblingName` word-boundary cut: when the cut falls exactly before a space it still drops the last whole word (`lastIndexOf(' ')` at `:837`). Harmless, public names are only slightly shorter than possible.
- The Turkish case handling itself is correct: matching folds with NFKD + locale-free `toLowerCase` (so `İ` becomes `i`), the only locale call is `lowerFirstTr` with `tr-TR` (`İnci` gives `Koyu inci`, probed). There is no test for it (no `İnci` case, no `tr-TR` assertion). Add one, because it silently depends on full ICU in the Node build.
- Parity test: good for axes, flags, colour rule and ordinal label, but it asserts `FAMILY_AXES == VARIANT_AXES`. When CV2-12g adds `MOUNT` to `FAMILY_AXES` that line will fail; compare `FAMILY_PICKER_AXES` instead (they are equal today). The label validity rule (`isValidOptionLabel` vs the API's `isAcceptableFamilyLabel` / the DB CHECK) is duplicated and not cross-tested; a loop over every dictionary label and the mount phrases through both would be cheap.
- The Python test is not wired into any workflow (`.github/workflows` does not run it). Fine for a one-off tool; say so in the README or add a step.

## 3. Checklist answers

| Check | Result |
|---|---|
| Label uniqueness inside a family | Guaranteed by construction (colliding siblings become chips, ordinals by sortOrder) plus `assertDistinctOptionLabels`; I found no escaping case, but F3 shows the collision path fires more often than it should. |
| Rounding and clamp | Scale clamp 0.5-2.5 on the ratio, round to step, clamp to band; mount-differing sibling keeps the anchor price; same size (5% on any extent) keeps it. Correct except F4. No float-tie hazard worth fixing (ties need exact decimal ratios of measured metres). |
| Hold rule | Per member, chips only, duplicate with an earlier first image, anchor never held, chains held. Matches the owner answer. See the order note. |
| Axis helper agreement | Parity test passes; flag tables agree for all 8 values; see the `MOUNT` note above. |
| Determinism | Yes (see Good). |
| Subpath, bundles, importer image | `dist/index.js` is 95 kB and contains no dictionary (grep 0 hits); the existing size test passes; `variant-labels.js` is 43 kB and shares small chunks (`MAX_FAMILY_MEMBERS`, `seedSlug`, `byteCompare`). `exports` and the tsup entry are correct, CJS and ESM both build, `files` includes `dist`; the Docker image builds all packages and `pnpm deploy`s, nothing else lists entries. Nobody imports the subpath yet, so the first consumer (6b) must prove the worker typecheck/bundle. |
| Private data | No listing archive, no `unmapped-tokens.json`, no `assets/` content in the diff. The golden fixture does contain 43 real ABO names and eight listing facts per model (CC BY 4.0, noted in the fixture); this matches the precedent of `curated-abo-names.json` and `source-name-samples.json` already on `main`. The field `firstImageSha256` in it holds ABO image ids, not sha256; harmless but misleading. |
| Test quality | Good: 79 tests, shuffles, goldens, price goldens for all four mounts, partial-attach stability, parity. Gaps: F1-F3 and the Turkish casing above. Goldens are generated from the code ("regenerate only on a reviewed rule change"), so they pin current behaviour: a golden for the colour+material+size family has axis `COLOUR_MATERIAL_SIZE` while its first three members carry no material part (spec-conformant: the axis is per family), worth a human look when the pinned file is reviewed. |
| Tools | `extract-abo-listing-facts.py` only reads the tar through `extractfile` (no extraction), refuses to overwrite, keeps eight fields, caps values at 120 characters; safe. `report-variant-labels.mjs` needs an empty private `--out`, writes two files, no network. Not run (needs private inputs). |

## 4. Before 05v-6b freezes `variant-labels-r1.json`

Fix F1, F2, F3, F4 (small), answer F5, re-run the coverage report (numbers will change slightly) and update `CV2-05v-5-validation.md`. The remaining points are optional.

## Verification of the fixes (2cb7a9a)

Date 2026-10-29. Re-run on `2cb7a9a`: package build 0 errors; `catalog-manifest` 383 passed (4 skipped); `@keyif/api` unit 500 passed (49 files); typecheck (catalog-manifest, api) and
`pnpm lint` clean. The `Something went wrong on our side` line in the api test output is an expected logged error of a passing spec. Probes on the rebuilt `dist/variant-labels.cjs`:

| finding | result |
|---|---|
| F1 size word boundary | FIXED. `Set 2 Ink Blue`, `Cushion 3 Individual`, `Rug 5 inside` give no size; `24 in`, `30 in.`, `12 IN`, `55 inch`, `120cm`, `8x10 ft`, `5' 3"` and `16" x 20"` still parse. |
| F2 slug | FIXED. `Kırmızı` gives `modern-sofa-kirmizi-...`, `Açık gri · Yün` gives `acik-gri-yun`, `Kırık beyaz` gives `kirik-beyaz`; `seedSlug` is untouched (and the test pins `seedSlug('Kırmızı')` = `k-rm-z`, so the 267 seeded slugs cannot move). |
| F3 duplicate label | FIXED. `slate brown` is `Kahve-gri`; a colour's key is now its label, and a `dark|light` modifier that yields the label of an explicit entry returns that entry (`dark medium grey` gives `Koyu gri`). The probe family `Blue, Dark Brown, Slate Brown` gives `Mavi, Koyu kahverengi, Kahve-gri`. Uniqueness tests cover colour, material (TR and EN) and mount labels. |
| F4 price | FIXED. `band` is required and validated (`price_band_invalid` for missing, below 1, inverted); 40 TL at half area gives 100 with band 100-900 and 50 with band 1-900; the result is never below one step. |
| F5 colour order | RESOLVED by amending the spec (rev 3a, "coordinator instruction") and the validation record; the code is unchanged. The origin of that instruction is the coordinator, not the owner; acceptable, but the owner should see the sentence at gate G-L. |
| parity test | FIXED (compares `FAMILY_PICKER_AXES`). |
| duplicate parts | FIXED (`Ahşap` once; `Keten rengi · Keten` stays, two different words). |
| Turkish casing | FIXED (`İnci`, `Koyu inci`, no combining dot test). |
| doc comment | FIXED. |

The coverage numbers were re-measured by the implementer (67 families, 130 chip members, 4 held families); I did not re-run the report (it needs the private inputs).

### Mount phrase for a photo chip: separate field or label?

Judgement: acceptable for this pure layer, but only as a recorded decision for 05v-6b, not as the final answer.

- Why the label cannot simply carry it today: `Seçenek n` is a contract. `isOrdinalLabel` in the API (and the UI chip detection that depends on it) is a strict `^Seçenek [1-9][0-9]*$`; the label also becomes the sibling's public name tail and its slug. A label such as `Seçenek 3 · Duvara monte` would stop being recognised as a chip until the API regex, the parity test and the UI are changed together.
- Why the field alone is not enough: `product_family_members` has no column for it, so after the importer writes the member the phrase is gone from everything the public sees (it survives only in the private `notes` of the plan). The owner's answer Q9 says the LABEL gets the mount phrase; for word-labelled members that is met, for a chip member it is not.
- Why it is not blocking: the bulk pipeline gives one mount per category, so today no family mixes mounts (0 in the real report); a mount-differing sibling that is also a chip needs two coincidences. The probe shows the case behaves (`Seçenek 1`, `Seçenek 2`, both with `mountPhrase = Duvara monte`, distinct photos).
- Required follow-up (put it in the 6b spec): choose one of (a) extend the ordinal label to `Seçenek n · <mount phrase>` and make `isOrdinalLabel` (API), the parity test and the UI accept that suffix, or (b) have the planner treat "chip and mount-differing" as a hold with a clear note until (a) exists. I recommend (a): the owner asked for it in the label, and it is a one-regex change with the label still under 40 characters.

### One small regression (non-blocking)

A letter unit directly followed by the separator `x` is no longer read: `Panel 10cmx20cm` now gives `20 cm` (before the fix `10 × 20 cm`). The implementer's test pins `7 cmx` as "not a size" on purpose, but `cmx`/`inx` followed by a digit is a dimension chain. Using `(?![a-wyz])` instead of `(?![a-z])` after the letter units (so `x` may follow) keeps `Ink`, `Individual`, `inside` rejected and restores `10cmx20cm`; add the test. Rare in ABO names (they write `30 cm x 40 cm`), so I would not hold the merge for it.

### Verdict

APPROVE (05v-1b and the fixed 05v-5). Carry two items into 05v-6b: the chip-plus-mount label decision above, and the optional `cmx` boundary tweak.
