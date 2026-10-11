# M8-03 — Capture taxonomy registry verification

Verified 2026-10-11 in `~/projects/keyif-mobile-m8`, branch `feature/mobile-m8`, following the Architect review in `M8-03-taxonomy-constants.md`. Implementation is complete and uncommitted.

## Registry and helpers

The registry contains **178 keys**: all **160** §2 draft rows, the **17** reviewed missing parents, and `unknown`. A Vitest test reads the draft directly, limits extraction to `## 2. Keys` through `## 3.`, and compares the first table cell against the registry. It also compares every draft row's names, kind/role, anchor order/default and lighting fixture type. No fixture key list replaces the source document.

Added parents:

```text
bathroom, beds, climate, electronics, entrance, kids, kitchen, office,
openings, outdoor, structure, surfaces, surfaces.floor, surfaces.wall,
surfaces.ceiling, textiles, utilities
```

Each parent uses the Architect review's default anchor and kind/role; its allowed anchors are the union of its descendants' anchors. Draft names follow the prescribed primary-name split and English generic-marker removal. Turkish synonyms are written out explicitly, including compound alternatives and the radiator terms petek/kalorifer/radyatör. Only the nine reviewed spike aliases are present.

The implementation is split into `packages/scene-schema/src/taxonomy/registry.ts` (curated data) and `taxonomy/index.ts` (types/helpers), re-exported from the package index. Definitions and their arrays are frozen. `CaptureFixtureTypeSchema` contains the seven existing light types; a test reads Prisma's enum and checks equality excluding NONE. No Prisma code is imported. `lighting` and `lighting.ceiling` have no fixture type.

Helpers cover exact keys, aliases, deprecated replacements, longest valid prefix fallback, parent/ancestor/child/sibling lookup, allowed anchors, labels, role-safe retype candidates and ranked Turkish-folded search. Retype ordering is siblings, parent, other allowed-anchor matches, then `unknown`; optional locale selects name ordering. Item/fixture roles stay together, structures stay together, and opening/surface roles are never offered. FX entries such as `openings.shutter` remain fixtures, as required by the draft's Kind column. No production keys are deprecated yet; a separate test-only registry addition exercises deprecated-key and alias resolution without adding a shipped key.

`resolveCaptureKey` documents that v1 RoomPlan labels use `roomPlanBaseKey`; it does not treat `sofa` as an alias. The base mapper covers all 16 non-unknown legacy object labels plus `unknown`, the reviewed v2 attributes and chair precedence (stool before swivel/star). It applies no context or detector rules.

**Unmapped draft rows:** none of the 160 registry rows were omitted. The §3.2 walls and doors/windows/openings rows are deliberately excluded from the object base mapper, as specified: these are geometry/openings, not captured objects. Context rules, storage S1–S15, detector fusion, catalogue links and proxy flags remain for later tasks.

## Mobile compatibility

`categoryLabel.ts` and its existing tests are unchanged. The new `captureCategoryName.ts` provides a separate display-name function and is not imported by any screen. Legacy categories, including bare `storage` and `unknown`, go through the existing translation-key function first; registry lookup applies after that. Locale selection does not change the app's active language.

`CaptureAttributes` changed from an interface to an equivalent type alias, retaining exactly the same optional properties and enum values. This permits direct structural assignment to `Readonly<Partial<Record<string, string>>>` without adding a broad index signature or weakening the attribute whitelist. A mobile test contains a cast-free `CaptureAttributes → RoomPlanAttributes` assignment, checked by TypeScript, and passes it into the shared mapper.

Before and after SHA-256 for `categoryLabel.ts` are identical:

```text
f35e009d4ae70dace55fd170b67e912e888eb0b30a8adbdeff8cf324bff42e50
```

Evidence: `/tmp/keyif-m8-03-category-label-before.sha` and `/tmp/keyif-m8-03-category-label-after.sha`.

## Checks and build order

Scene-schema was built **before** the mobile typecheck, mobile Jest and API typecheck, because those consumers resolve the ignored `dist/` outputs. Baseline package build/measurement occurred before adding the taxonomy export.

| Check | Result | Evidence |
| --- | --- | --- |
| Scene-schema typecheck | Pass | `/tmp/keyif-m8-03-schema-typecheck.log` |
| Scene-schema Vitest | **4 files, 65 tests passed** | `/tmp/keyif-m8-03-schema-tests.log` |
| Scene-schema build (ESM, CJS, declarations) | Pass | `/tmp/keyif-m8-03-schema-build.log` |
| Scene-schema ESLint | Pass, zero warnings | `/tmp/keyif-m8-03-schema-lint.log` |
| Mobile ESLint | Pass, zero warnings | `/tmp/keyif-m8-03-mobile-lint.log` |
| Mobile typecheck | Pass | `/tmp/keyif-m8-03-mobile-typecheck.log` |
| Full mobile Jest | **60 suites, 889 tests passed, 1 existing todo** | `/tmp/keyif-m8-03-mobile-jest.log` |
| API typecheck | Pass | `/tmp/keyif-m8-03-api-typecheck.log` |
| Whitespace check | Pass | `git diff --check` |

Commands, from the repository root:

```sh
pnpm --filter @keyif/scene-schema typecheck
pnpm --filter @keyif/scene-schema test
pnpm --filter @keyif/scene-schema build
pnpm exec eslint packages/scene-schema/src --max-warnings 0
TMPDIR=/tmp/keyif-m8-03-tmp pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
TMPDIR=/tmp/keyif-m8-03-tmp pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m8-03-tmp pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m8-03-jest-cache
pnpm --filter @keyif/api typecheck
git diff --check
```

Tests cover draft/enum parity, key uniqueness and format, all prefixes, anchors and kind/role pairs, synonyms, alias restrictions, deprecated read compatibility, hierarchy, retype ordering/groups, exact/prefix/substring search ranking, explicit Turkish-letter folding, TR/EN labels and fallbacks, every object base mapping, precedence and absence of context refinement, mobile registry names and all legacy names. Full mobile Jest includes the existing category-label tests unchanged.

## Bundle contribution

Both versions of built `dist/index.js` were minified with the same installed esbuild transform (`minify: true`, `format: esm`, `target: es2022`), resolved from tsup's existing dependencies. No dependency was added. UTF-8 byte sizes:

| Measurement | Before | After | Increase |
| --- | ---: | ---: | ---: |
| Minified package ESM | 3,765 | 21,728 | **17,963 bytes (about 17.5 KiB)** |
| Gzipped minified package | 1,323 | 6,967 | **5,644 bytes (about 5.5 KiB)** |

Artifacts: `/tmp/keyif-m8-03-index-before.js`, `/tmp/keyif-m8-03-index-before.min.js`, `/tmp/keyif-m8-03-index-after.min.js`, `/tmp/keyif-m8-03-bundle-size.json`. This is the requested rough package contribution, not a device bundle measurement; Metro may package unused exports differently.

No new dependencies, native/API/Prisma/editor edits, DB operations, Metro/server processes, `.expo` symlink or `.gitignore` edits were made. No commit was made. `apps/mobile/.expo` remains absent. Unrelated changes to `M8-qa-status.md` and the new `M8-05-captured-object-keys.md` appeared during the task and were left untouched; they are included in the final worktree status.

## Review fixes

All ten items in `M8-03-review-fixes.md` were applied before this documentation update. The results below supersede the initial verification counts and bundle figures above.

- Corrected the Turkish names to “Çocuk karyolası”, “Balkon oturma grubu” and “Taş kaplama”, with exactly three commented parity-test overrides. Changed the AC synonym to “klima iç ünitesi”, added the requested office/recliner suffix synonyms, and removed the redundant radiator synonym “petek” while retaining it as the primary name.
- Search normalizes NFC before explicitly folding Turkish letters and â/î/û in both cases. Regression tests cover “mekan”, decomposed “köşe”, circumflexes and the new synonyms.
- Ordinary `getCaptureKeyDef` lookups return directly; deprecated replacements follow at most eight links without allocating a Set. Tests cover the eight-link boundary, deeper chains, cycles and missing targets.
- Opening and surface source roles now return no retype candidates. Alias resolution also applies to ancestor prefixes (`hob.x` → `appliances.hob`). Key lookups and RoomPlan input normalize whitespace and case, with regression coverage.
- Locale labels are precomputed, sort comparators reuse one lazily created `Intl.Collator` per locale, and folded search terms are cached per locale. Empty queries return all current keys in localized picker order; tests cover repeated calls and independent result arrays.
- Root hierarchy exports are now `captureParentKey` and `captureKeyAncestors`. The mobile helper documents and tests the deliberate unknown-name fallback for `foo.bar`. Draft parity asserts that the `## 2. Keys` section exists with a clear failure message.

The registry still contains **178 keys**. Scene-schema was rebuilt before the mobile checks and API typecheck. All listed checks completed successfully before the interrupted documentation step; they were not rerun during this final documentation-only continuation.

| Check | Result | Evidence |
| --- | --- | --- |
| Scene-schema typecheck | Pass | `/tmp/keyif-m8-03-schema-typecheck.log` |
| Scene-schema tests | **4 files, 70 tests passed** | `/tmp/keyif-m8-03-schema-tests.log` |
| Scene-schema build | Pass: ESM, CJS and declarations | `/tmp/keyif-m8-03-schema-build.log` |
| Scene-schema ESLint | Pass, zero warnings | `/tmp/keyif-m8-03-schema-lint.log` |
| Mobile ESLint | Pass, zero warnings | `/tmp/keyif-m8-03-mobile-lint.log` |
| Mobile typecheck | Pass | `/tmp/keyif-m8-03-mobile-typecheck.log` |
| Full mobile Jest | **60 suites, 892 tests passed, 1 existing todo** | `/tmp/keyif-m8-03-mobile-jest.log` |
| API typecheck | Pass | `/tmp/keyif-m8-03-api-typecheck.log` |

Updated bundle measurement, using the same baseline and minifier as above: **3,765 → 22,327 minified bytes**, an increase of **18,562 bytes (about 18.1 KiB)**. Gzipped sizes are **1,323 → 7,186 bytes**, an increase of **5,863 bytes (about 5.7 KiB)**. Evidence: `/tmp/keyif-m8-03-bundle-size.json`.

`categoryLabel.ts` remains byte-for-byte unchanged. Before/after SHA-256 comparisons also confirmed that `M8-05-captured-object-keys.md` and `M8-qa-status.md` were untouched during the review fixes (`/tmp/keyif-m8-03-review-protected-before.sha` and `/tmp/keyif-m8-03-review-protected-after.sha`). No servers, dependencies, native/API/Prisma/editor edits, `.expo` symlink, `.gitignore` changes or commit were introduced.
