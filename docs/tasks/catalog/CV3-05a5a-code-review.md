# CV3-05a5a code review (52d9a0ba price model, 294349e8 line options)

Reviewer: independent code review, read-only, 2026-11-07. Branch feature/cv3-01a.
Spec: CV3-05a5-catalog-picker.md rev 2 section 5; architect review M3/M4/M5; CV3-05a5-market-options.md (owner-approved).

## Verdict: APPROVE WITH CHANGES

No blocking defects. The integer contract, the opt-in estimate and the add-only manifest are all sound, and I could not make the money maths drift.
Two Major items (handle tier-1 constraint, card tier-0 presence) should be fixed before the card shape is reused by CV3-07, because the vendor card inherits both gaps.

Evidence run: scene-schema 228/228, scene-engine 1724/1724, catalog-manifest 775 passed (4 skipped), API `cost-estimate.guard.spec.ts` + `line-seed.spec.ts` 13/13,
web `materials.test.ts` 24/24, `tsc -b --noEmit` clean in apps/web and apps/api.

## What I verified

- Reference card numbers: all 11 module (base, perMetre) pairs, all four tier tables, plinth 350 and cornice 450 TL, spread 1500 bp equal the market doc section 3 times 100 (kuruş, excl. KDV). Carcass has no tier 3 and handle tier 3 is 650 per piece, as approved.
- Integer contract: `toMm` once; every line is `Math.round(integerRate * integerMm / k)`. The intermediate product is an exact integer far below 2^53 for schema-bounded inputs (width at most 6 m, height 3.2 m, rates at most 1e9: 1e9 x 1.9e7 mm2 is about 2e16 only at the absolute schema maximum, and the error after /1e6 is about 2e-6 kuruş). A true .5 tie is exactly representable, so `Math.round` is deterministic. Sum is of integers; `low/high` use `Math.round(mid * bp / 10000)`.
- `summarizeCost`: `runLines` was hoisted into a local with the identical expression; the `estimate` key is added by a conditional spread, so it is absent (not `undefined`) without a card and key order is unchanged. `total` and `vendors` are computed before and independent of it. No import cycle (referencePrice imports only types from runCost).
- API call sites (all four real ones, plus the fixture): `designs.service.ts:596` and `:981` pass `{ runLines }` only; `messaging.service.ts:366` and `ai/propose/budget.ts:112` pass no options; the public share path uses `new Map()` templates and no card. None leaks an estimate. The web `costOf.ts:37` passes no card yet (05a5d).
- Manifest diff: parsed old vs new JSON. Everything except `note` and the four option arrays is identical, and each old array is a strict prefix of the new one (all 18 old entries unchanged, order kept). Counts 16/9/5/10, options JSON 5,730 bytes of the 32 KiB cap, far below the 64 per kind cap. Tiers are within 0..9.
- Material key lists extended in the same order as the data (carcass.test.ts:100-103 asserts equality of `CABINET_MATERIAL_KEYS` with the data order). Web `CABINET_MATERIALS` has all 22 new keys (materials.test.ts asserts key set equality with engine lists); grain set matches the wood entries.
- Old clients and saved designs: stored designs only reference option ids that already existed, so nothing changes for them. An old web build that meets a new option id falls back in `cabinetLookOf` to the entry's `colourHex` on the slot default surface (flat colour), and `handleStyleOf` defaults to bar; no crash path. The API validates option ids against the line catalogue the server has, which is the new one after seed.
- Golden differences: the explanation is correct. `frontHeightMm('TALL', 2.17)` is 2170 - plinth 100 = 2070 mm, not the doc's 2100. B differs by one fridge tower (2600 TL/m2 x 0.6 x 0.03 = 46.8 TL); C by two (8000 x 0.6 x 0.03 x 2 = 288 TL; asserted exactly as `2 * round(800000*600*30/1e6)`). A matches the doc to the kuruş (33,588). The base front height 720 mm (0.86 - 0.10 - 0.04) confirms the doc's open question (no 19 percent growth).
- Purity: no I/O, no mutation of inputs, no clock. `options` is a local copy; `Object.assign` writes to it, not to `config.options`.

## Blocking

None.

## Major

### M-1. The handle tier-1 = per-metre rule is documented only, not enforced anywhere
Where: `packages/scene-schema/src/rateCard.ts:19-21` (comment), `:94` card (`handle.1 = { unit: 'metre' }`), `packages/scene-engine/src/runs/referencePrice.ts:154-156` (`handle.unit` decides the maths); no test or schema check ties a tier number to a handle kind. Market doc section 2 says "the picker must check that all tier-1 options are gola-like".
Failure scenario: an admin adds (add-only, allowed) a handle `knob-brass` with `tier: 1` and `materialKey: handle.knob-brass`. It prices as `rateKurus * wMm / 1000` = 1,100 TL per metre of width, so a 0.9 m door costs 990 TL for one knob instead of 350. Worse, the picker's price delta would show a plausible but wrong number, and because options are frozen after seeding (`sameEntry`), the tier cannot be corrected on that entry; it can only be hidden. A vendor card in CV3-07 that sets `handle.0 = metre` has the symmetric problem on every untiered handle.
Fix (any of, cheapest first):
1. A test in `line-seed.spec.ts` (or an engine test over the line data) that every `handle` option whose tier maps to a `metre` unit has `materialKey === 'handle.gola'` (and the reverse: gola maps to a metre tier), run against `RENODA_REFERENCE_CARD_V1`.
2. A shared `lineOptionsPriceIssues(options, card)` returning `{ kind, id, code: 'metre-tier-not-gola' }`, called from the config-line write path (`configLineOptionsChangeIssues` neighbour) so the API refuses it at write time, and from the vendor-card validation in CV3-07.
3. Longer term: express the unit on the option (`priceUnit`) instead of inferring it from the tier number. That needs a schema addition, so only if the owner accepts it before CV3-07.

### M-2. `RateCardV1Schema` does not require tier "0", but the fallback rule makes tier 0 load-bearing
Where: `rateCard.ts:17` (`tierTable` only checks `>= 1` tier), `referencePrice.ts:59-63` (`tierRate`: undefined or absent tier falls to the highest defined tier).
Failure scenario: a vendor card (CV3-07) that defines `frontFinish` tiers `{ "1": ..., "2": ... }` parses. Every option without a `tier` (undefined is "tier 0" by M4) and every unknown id then prices at tier 2, the dearest tier, silently. `referencePrice.test.ts:165` even pins `tierRate({ '1': 4, '2': 5 }, undefined) === 5` as intended behaviour. The user would see an inflated estimate with no error. Related: `tierRate` on an empty table throws a `TypeError` (reduce without initial value) for a card that was never parsed (hand-built or JSON cast), which would crash the editor render.
Fix: in `tierTable`, refine that key "0" exists (all four tables), and in `tierRate` return/throw a clear error or fall back to 0 for an empty table. Keep the "absent tier prices at highest" rule for tiers above the last, which is what the architect review asked for. Add monotonic-price validation only if the owner wants it (vendor 0.5-2x bounds are CV3-07).

## Minor

### m-1. Numeric options are not bounded in the pricing code (`referencePrice.ts:110-111, 100-103`)
`ConfigOptionValueSchema` accepts any finite number (`configPrimitives.ts:18`). `perDrawerKurus * drawers`, `perShelfKurus * shelves` and `handle.rateKurus * pieces` use the raw value. Scenario: a stored or hand-edited config `options: { drawers: 2.5 }` gives a half-kuruş (non-integer) line and breaks "every line is an integer"; `doors: 1e300` gives a finite but absurd price (and above 9e15 loses integer exactness). Server `validateScene` normally blocks undeclared values, so this is defence in depth for the client path. Fix: `const count = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100 ? v : 0`, or `Math.trunc` plus a clamp, and a one-line test.

### m-2. NaN or non-finite input propagates silently
`toMm(NaN)` returns NaN; a NaN `lengthM` in a hand-built `RunCostLine` (the type is a plain number) makes `mid`, `low` and `high` NaN with no error, and `priceDelta` NaN. Schema-parsed scenes cannot produce it, and `runCostLines` is internal, so the practical risk is low. A cheap `Number.isFinite(mid)` check at the end of `referencePrice` (throw or return zero lines) would stop a NaN reaching the UI as "₺NaN".

### m-3. `effectiveFrom` accepts impossible dates; `cardVersion` has no format
`rateCard.ts:41` is a regex only (`2026-13-45` parses). Use `z.iso.date()` (zod 4.6) or a refine. Cosmetic today; the vendor-card review in CV3-07 will want a real date to sort cards.

### m-4. Vendor reuse: all 11 module types are mandatory
`rateCard.ts:61-65` refuses a card that omits any module type. A vendor who sells only base and wall units must invent rates for FILLER, TALL and so on, or CV3-07 needs a "fallback to reference per module type" layer. Not wrong for 05a5a (and the same shape guarantee is useful for the engine), but record the decision in the spec. Note `card.modules[entry.moduleType]` would throw on an unparsed card missing a type (`referencePrice.ts:96-97`): the type says it cannot, the runtime does not guard.

### m-5. Push-open and profile-black are priced as hardware but drawn as a bar
`materials.ts` (push-open entry comment), `constants.ts` `handleStyleOf`. Push-open is tier 2 at 350 TL per piece (approved) yet shows a visible bar handle, so the picture contradicts the label "Dokun-aç (kulpsuz)". Acceptable as a stated interim (the commit and a test say so), but it is a user-visible mismatch on a phone sheet. Suggest hiding `push-open` in the picker until it has geometry, or drawing it as `gola`-less no-handle (a `none` HandleStyle). Also the doc's own note that push-open has no hardware may mean its price should be a mechanism fee, which the owner approved at 350, so keep the number.

### m-6. The API guard spec is a source grep with two blind spots (`cost-estimate.guard.spec.ts:24-29`)
(a) A card reaching `summarizeCost` through a variable that is not named `RENODA_REFERENCE_CARD*`/`RateCardV1` (a vendor card read from the DB in CV3-07) is not caught; (b) `summarizeCost\([^;]*\bestimate\b` scans up to the next `;`, so an unrelated later word "estimate" in a statement without a semicolon could false-positive. It also hard-codes the exact caller list, which is intentional but means 05a5d must edit the test when it adds the first legitimate call. The commit message already says a payload-level test follows in 05a5d; make that a hard acceptance line, together with the strict-DTO rejection of an `estimate` key (architect m7a).

### m-7. `itemDims.guard` allowlist entry is accurate but very generic (`itemDims.guard.test.ts:41`)
The key is the whole line text `const entry = templates.get(item.productId);` for `referencePrice.ts`, and the reason ("template tier/size of a configured module") is slightly off: the code reads the template for module type, line options and revision, and takes the size from `config.width/height` (correct per the guard's rule). Suggest the reason read: "module type, line options and revision; the size comes from item.config". Behaviour is correct.

### m-8. Unknown option id vs rendering
`optionTier` prices an unknown or removed id as tier 0 (`referencePrice.ts:67-69`), while the renderer shows the slot default. They agree only while the slot default is a tier-0 entry (true for the Renoda line: white-matt, white carcass, bar-steel, white-stone are all tier 0). A line whose default is not tier 0 would show a default look priced at tier 0. Add a one-line comment or test pinning that the slot defaults are tier 0 in the reference line data.

### m-9. Hidden options
`optionTier` resolves hidden entries too (right, a stored design may still use a hidden option). Worth a one-line test: a hidden option still prices at its tier, so hiding an option never changes an existing design's price.

### m-10. Performance note for 05a5b (not a defect)
`referencePrice` rebuilds the guests map and the `optionsOfLine` map on each call, O(items + templates); `priceDelta` calls it twice. Fine at kitchen sizes. With the architect M2 plan (price per distinct tier, at most 10 evaluations), pass a precomputed `optionsOfLine` if profiling shows it.

## Praise

- The per-line parts record (`parts`) with an integer-sum invariant test makes the price auditable and gives 05a5d a ready breakdown.
- Opt-in estimate with a byte-identical test (`JSON.stringify(rest) === JSON.stringify(plain)`) is exactly the M5 fix.
- The merge test proving the 22 new entries are a pure addition (`conflicts [] / hidden []`, `stableJson(next) === stableJson(data)`) and the explicit, arithmetically verified golden explanations make the doc-to-code link trustworthy.

## Answers to the brief, condensed

- `RateCardV1` strictness: `.strict()` at every level, ints only, 0..1e9 kuruş, tier keys 0..9, all module types required. Good. Gaps: tier "0" not required (M-2), date not validated (m-3).
- CV3-07 reuse: shape is reusable as is; add M-1 and M-2 validation first, decide on partial module coverage (m-4).
- Numbers vs approved doc: exact.
- Opt-in estimate and call sites: correct and unleaked today; guard spec adequate as an interim (m-6).
- Manifest: add-only, order and prefix intact; old clients degrade to flat colour.
- Golden tests: differences correctly explained.
- Handle tier-1 constraint: only documented (M-1).

## As fixed (2026-11-07)

- **M-1 fixed.** `lineOptionsPriceIssues(options, card)` (scene-schema, `rateCard.ts`) returns `metre-tier-not-gola` for a handle whose tier resolves to the per-metre rate without being `handle.gola`, and `gola-not-metre` for gola outside it. It runs in `ConfigLinesService.parseOptions` (line create and every option change, admin write time) and in `mergeLineOptions` (seed conflict). The code notes that CV3-07 calls it with a vendor card's handle table. A test pins the manifest (no issues; gola is the only per-metre handle) and the seed conflict; no existing dev or manifest option is rejected.
- **M-2 fixed.** Every tier table must contain key "0" (all four, tested). `tierRate` moved to scene-schema (re-exported by the engine): a non-finite tier is tier 0, an empty unparsed table throws a clear `RangeError`.
- **m-1.** Counts (doors, drawers, shelves) must be whole numbers 0..100, else 0. **m-2.** `referencePrice` throws `RangeError` on a non-finite total. **m-3.** `effectiveFrom` is `z.iso.date()`. **m-7.** Guard reason text corrected. **m-8, m-9.** Tests pin that the reference line's slot defaults are tier 0 and that a hidden option still prices at its tier.
- **Left on purpose.** m-6 (API guard blind spots), the payload-level tests (share and inquiry never carry `estimate`) and the strict save DTO rejecting an `estimate` key are hard acceptance lines of 05a5d. m-4 (all 11 module types mandatory) stays, to be decided with partial vendor cards in CV3-07. m-5 (push-open drawn as a bar) and m-10 (performance) stay as follow-ups.
