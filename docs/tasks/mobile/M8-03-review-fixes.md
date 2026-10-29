# M8-03 — Review fixes

Code review (2026-10-11) found no blockers. Apply the items below in the same uncommitted change.

**Rules:** the same as in [M8-03-taxonomy-constants.md](M8-03-taxonomy-constants.md): `/tmp/keyif-m8-03-*` paths,
no servers, do not commit.

## Must fix
1. **Three Turkish names are wrong.** The "/" in the draft splits an adjective there, not two names
   (`registry.ts` ≈ 141, 148, 187).
   - `kids.bed` → "Çocuk karyolası", `outdoor.seating` → "Balkon oturma grubu", `surfaces.wall.stone` →
     "Taş kaplama".
   - The parity test gets a small, commented override map for exactly these three.
   - `climate.air_conditioner`: replace the synonym "iç ünite" with "klima iç ünitesi".
2. **Search folding** (`index.ts` ≈ 96–101).
   - Run `normalize('NFC')` first.
   - Map İ/I/ı → i, then also fold `â/Â → a`, `î/Î → i` and `û/Û → u`.
   - Tests: "mekan" finds "Dış mekân aydınlatma"; an NFD-typed "köşe" (o + U+0308) finds `seating.corner_sofa`.
3. **`getCaptureKeyDef` hot path** (`index.ts` ≈ 35).
   - Look the key up directly and return early unless the definition is deprecated.
   - Only then follow `replacedBy`, with a depth limit of 8 instead of allocating a `Set`.
4. **`retypeCandidates` returns `[]`** when the source role is `opening` or `surface`; never `['unknown']`. Update
   the test at `taxonomy.test.ts` ≈ 151.
5. **Aliases inside the prefix fallback.** In `resolveCaptureKey`'s ancestor walk (≈ 59–61), use
   `aliases.get(prefix) ?? prefix`, so `hob.x` → `appliances.hob`.
6. **Input normalisation.**
   - `resolveCaptureKey`, `isCaptureKey`-based lookups and `roomPlanBaseKey` apply `trim().toLowerCase()` to the
     input, so `'SEATING.SOFA'` → `seating.sofa`.
   - Test it.

## Should fix
7. **Sort and search cost.**
   - Precompute labels once per locale, and use one `Intl.Collator` per locale (built lazily) in the sort
     comparators (≈ 89, 111).
   - Cache the folded search terms per locale.
8. **Synonyms for Turkish suffixes:**
   - add "ofis koltuk" and "çalışma koltuk" to `office.chair`, and "dinlenme koltuk" to `seating.recliner`;
   - remove the redundant "petek" synonym from `climate.radiator`, which already has that name.
9. **Exported names.** Rename the root exports `parentKey` → `captureParentKey` and `ancestors` →
   `captureKeyAncestors`, to avoid collisions in `@keyif/scene-schema`.
10. **Doc comments and tests:**
    - an empty query returns every key, in picker order (comment it);
    - `captureCategoryName('foo.bar')` returns the unknown name, not null (deliberate; test and comment it);
    - the parity test asserts that the `## 2. Keys` section was found, with a clear failure message.

## Verify
- scene-schema typecheck, tests and build;
- mobile eslint, typecheck and full jest;
- API typecheck.

Add a "Review fixes" section to `M8-03-verification.md` with the results.
