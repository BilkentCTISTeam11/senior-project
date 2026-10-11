# M8-03 — Capture taxonomy constants (registry)

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

The owner accepted the taxonomy draft on 2026-10-11: [M8-03-taxonomy-draft.md](M8-03-taxonomy-draft.md). That draft
is the source of truth for the keys, names, kinds, anchors, aliases and mapping rules. This task turns it into code.

**Rules:**
- no new npm dependencies;
- no native changes;
- no API, Prisma or editor change;
- `/tmp/keyif-m8-03-*` paths;
- never start Metro or any server from this worktree;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

## Decisions for the draft's open questions (only those this task needs)
- **Q1 (kind name):** keep `FIXED` with the roles `fixture`, `structure` and `opening`. Do not rename the Prisma
  enum `FixtureType`.
- **Q2 (where the registry lives):** a module in `@keyif/scene-schema`, at `packages/scene-schema/src/taxonomy.ts`
  (split into a folder if it grows past ~600 lines), exported from the package index. Mobile, API and web already
  depend on this package, so no new package or wiring is needed.
- **Q7 (plafonyer):** `lighting.ceiling` gets no `fixtureType` for now. Do not change the enum.
- **Every other open question** (catalogue linking, products for doors, windows and surfaces, columns, thresholds)
  is for later specs. This task adds no catalogue or database link.

## What to build

### 1. The registry (`packages/scene-schema/src/taxonomy.ts`)
Add one entry per key in draft §2 (about 160 keys). Use these types:

```ts
type CaptureKind = 'PLACED' | 'FIXED' | 'SURFACE';
type CaptureRole = 'item' | 'fixture' | 'structure' | 'opening' | 'surface';
interface CaptureKeyDef {
  key: string;                      // 'seating.corner_sofa'
  nameTr: string; nameEn: string;   // from the TR / EN columns
  synonymsTr: readonly string[];    // for search and the retype picker; may be empty
  kind: CaptureKind;
  role: CaptureRole;                // P → item, FX → fixture, ST → structure, OP → opening, SU → surface
  defaultAnchor: AnchorType;        // the first anchor in the Anchor column
  allowedAnchors: readonly AnchorType[];
  fixtureType?: FixtureType;        // lighting.* only, the existing enum values
  aliases: readonly string[];       // spike / detector aliases from draft §3.3
  deprecated?: true; replacedBy?: string;
}
```

**Content rules:**
- Copy the names and the kind / anchor columns from draft §2.
- Synonyms come from the TR column (e.g. "Kanepe (ikili/üçlü koltuk)" → name "Kanepe", synonyms "ikili koltuk",
  "üçlü koltuk") plus the synonyms the draft names, e.g. `climate.radiator`: petek, kalorifer, radyatör.
- If a key in the draft is a leaf but its parent prefix has no row (e.g. `beds`), add the parent as a generic key:
  the domain name in TR and EN, kind and anchor of its most common child, and "(genel)" / "(generic)" in neither
  name. Every prefix of every key must be a key.
- Add `unknown` (TR "Bilinmeyen eşya", EN "Unknown item", PLACED, F).
- **Keys:**
  - format: lowercase ASCII `[a-z0-9_]`, segments joined by `.`, at most 3 segments;
  - no diacritics in keys;
  - keys are never reused.
- Seed slugs, detector label lists and proxy flags stay in the draft. They are not part of the registry yet:
  M8-09 brings the detector labels and M8-13 the proxies.

### 2. Helpers (same module)
- `CAPTURE_KEYS: readonly string[]`, `isCaptureKey(s)`, `getCaptureKeyDef(key)`. A deprecated key resolves through
  `replacedBy`.
- `parentKey(key)`: `'seating.sofa'` → `'seating'`, top level → null. `ancestors(key)`.
- `resolveCaptureKey(s)`: an exact key, an alias or a deprecated key gives the canonical key. Otherwise the longest
  valid prefix. Otherwise `'unknown'`.
- `childrenOf(key)` and `siblingsOf(key)`.
- `keysForAnchor(anchor)`: keys whose `allowedAnchors` include it.
- `retypeCandidates(key)`, ordered as in draft §3.1 step 4: siblings and the parent first, then every other key
  with the same default anchor, sorted by locale name. Structure and opening keys are only offered for structure
  keys, so a sofa is never retyped into a door. Openings are corrected in M8-04, not here.
- `searchCaptureKeys(query, locale)` matches names, synonyms and keys. It ignores case and folds Turkish letters
  (`ı/i/İ`, `ş/s`, `ğ/g`, `ç/c`, `ö/o`, `ü/u`), so "kose" finds "Köşe koltuk". The result is ranked: exact name
  first, then prefix, then substring.
- `captureKeyLabel(key, locale: 'tr' | 'en')`: the name. An unknown key falls back to the parent's name, then to
  `unknown`.

### 3. RoomPlan base mapping (same module)
Add `roomPlanBaseKey(category, attributes?)`: the **Base key** column of draft §3.2 only, with no context rules.
- The input is the label the app stores today (normalizer: lowercased RoomPlan category) plus the v2 `attributes`
  map (`CaptureAttributes`), so that v1 documents (`sofa`, `storage`, `table`, …) and v2 ones resolve the same way.
- Check `apps/mobile/src/capture/types.ts` and `normalizeCapture.ts` for the exact attribute names and values
  (`sofaType`, `chairType`, `tableType`, `storageType`, …) and match those spellings.
- An unknown label gives `'unknown'`.
- Openings and walls are not objects in the capture payload. Skip those rows; M8-04 already handles openings.

The context rules (§3.2 right column, storage rules S1–S15, §3.3) need neighbours, sections and the ceiling. They
come in M8-05 as a separate classifier. Do not implement them here.

### 4. Mobile labels
`apps/mobile/src/capture/categoryLabel.ts` keeps its signature. Do not change any call sites.
- If the input is already a registry key (any `isCaptureKey`), it returns the registry name in the app language.
- Otherwise it keeps today's behaviour.
- If the function cannot reach the locale, export a sibling `captureCategoryName(category, attributes, locale)` and
  leave `categoryLabel` untouched.

Today's labels must not change for today's data.

## Tests (vitest in scene-schema, jest in mobile)
- **Registry integrity:**
  - unique keys;
  - key format;
  - every prefix is a key;
  - `defaultAnchor ∈ allowedAnchors`;
  - `fixtureType` only on `lighting.*`;
  - `kind` / `role` pairs are valid (PLACED → item, FIXED → fixture | structure | opening, SURFACE → surface);
  - aliases are unique, never equal to a key, and resolve to existing keys;
  - `replacedBy` points to a non-deprecated key;
  - non-empty `nameTr` / `nameEn`.
- **Count:** between 150 and 200 keys, and the key list matches draft §2. Write a test that extracts the
  backticked keys from the draft tables and compares them with the registry; the added parents and `unknown` are
  the only allowed extras. If reading the doc from the test is awkward, generate a fixture list once and say so.
- **Helpers:**
  - `resolveCaptureKey` for an exact key, an alias, a deprecated key, a prefix fallback (`seating.foo` →
    `seating`) and garbage;
  - `retypeCandidates` ordering, and that it never mixes openings in;
  - Turkish search folding ("kose", "KÖŞE", "petek" → `climate.radiator`);
  - labels in both locales, and the fallback.
- **`roomPlanBaseKey`:** every row of §3.2 that applies to objects, including the v1 labels with no attributes and
  unknown input.
- **Mobile:** the existing `categoryLabel` tests still pass unchanged; add one case for a registry key.

## Verify
- `pnpm --filter @keyif/scene-schema typecheck`, its tests and its build (mobile and API consume `dist`).
- Mobile: eslint, typecheck and full jest.
- `pnpm --filter @keyif/api typecheck`, to confirm the new export breaks nothing.
- Bundle note: report the minified size of `taxonomy.ts`'s contribution, roughly. It ships in the app.

Write `docs/tasks/mobile/M8-03-verification.md` with:
- the commands and results;
- the final key count;
- the list of parent keys you added;
- any draft row you could not map, with the reason.

## Architect review (must follow; overrides anything above)
The draft's §2 tables hold **160 keys**. With 17 added parents and `unknown`, the registry has **178**.

1. **`FixtureType` is not in scene-schema.** It exists only in Prisma (`apps/api/prisma/schema.prisma` ≈ 495).
   - Add `CaptureFixtureTypeSchema = z.enum(['CHANDELIER','PENDANT','SPOT','LED_STRIP','FLOOR_LAMP','TABLE_LAMP','SCONCE'])`
     in the taxonomy module. Never import Prisma.
   - Omit `fixtureType` where the draft says `NONE` (`lighting`) or `(none, Q7)` (`lighting.ceiling`).
   - A vitest test reads `../../../apps/api/prisma/schema.prisma` and checks the enum values match, NONE excluded.
2. **`categoryLabel` returns an i18n key, not a name.** Callers wrap it in `t()` (`capture-review.tsx` ≈ 173/179,
   `scan-summary.tsx` ≈ 50).
   - Leave `categoryLabel.ts` **byte-for-byte unchanged**.
   - Add `captureCategoryName(category, attributes, locale): string | null` in a new file,
     `apps/mobile/src/capture/captureCategoryName.ts`. Do not wire it into any screen.
   - Legacy labels (the set in `categoryLabel.ts` ≈ 3–6, which includes `storage` and `unknown`) go through the
     existing path first. Registry lookup is used only for dotted keys or keys not in the legacy set.
3. **Attributes type.** `CaptureAttributes` lives in mobile (`types.ts` ≈ 52–61), and attributes sit in
   `meta.objects[i].attributes`, not in `CapturedObjectSchema`.
   - Declare a structural `RoomPlanAttributes = Readonly<Partial<Record<string, string>>>` in scene-schema.
   - Prove with a mobile type test that `CaptureAttributes` is assignable to it.
4. **`roomPlanBaseKey` precedence.**
   - Chair: `chairType` `stool` → `seating.stool`; `swivel` → `office.chair`; else `chairLegType` `star` →
     `office.chair`; else `seating.chair`.
   - Storage with no `storageType` → `storage`. Table with none or `unidentified` → `tables`.
   - Cover all 16 non-unknown legacy labels plus `unknown`.
5. **Aliases are only the strings named in draft §3.3 "Spike aliases":** `hob`, `range_hood`, `painting_frame`,
   `potted_plant`, `pendant_light`, `recessed_spot`, `spotlight`, `tv_unit` and `water_dispenser` (9 strings).
   - Do **not** generate the "same last segment" aliases (`chair`, `bed`, `sink` and `table` would be ambiguous).
   - No alias may equal a v1 RoomPlan label (test it).
6. **The 17 missing parents.** `allowedAnchors` is the union of the children's anchors. Default anchor and
   kind/role for each:

   | Parent | Default anchor | Kind / role |
   |---|---|---|
   | `bathroom` | F | FIXED/fixture |
   | `beds` | F | PLACED |
   | `climate` | W | FIXED/fixture |
   | `electronics` | S | PLACED |
   | `entrance` | F | PLACED |
   | `kids` | F | PLACED |
   | `kitchen` | F | FIXED/fixture |
   | `office` | F | PLACED |
   | `openings` | W | FIXED/opening |
   | `outdoor` | F | PLACED |
   | `structure` | F | FIXED/structure |
   | `surfaces` | F | SURFACE |
   | `surfaces.floor` | F | SURFACE |
   | `surfaces.wall` | W | SURFACE |
   | `surfaces.ceiling` | C | SURFACE |
   | `textiles` | W | PLACED |
   | `utilities` | F | FIXED/structure |
7. **Names and codes.**
   - Strip " (generic)" from the EN names.
   - TR: the text before " / " or "(" is `nameTr`; the remaining fragments become synonyms, written out by hand.
   - Anchor cells such as `W/C/F` split on "/". The first value is the default, and the order is kept
     (F = FLOOR, W = WALL, C = CEILING, S = SURFACE).
   - Kind codes: P → PLACED/item, FX → FIXED/fixture, ST → FIXED/structure, OP → FIXED/opening,
     SU → SURFACE/surface.
   - Derive the role from the Kind column, not from the domain: `openings.*` contains FX rows and `utilities.*`
     contains ST rows.
8. **The draft-parity test** reads `../../../docs/tasks/mobile/M8-03-taxonomy-draft.md`, the same way
   `templates.test.ts` reads `seed/rooms`.
   - Extract only between `## 2. Keys` and `## 3.`, and match only the first cell (`^\| \`([a-z0-9_.]+)\` \|`).
   - Expect exactly 160 draft keys and 178 registry keys; the only extras are the 17 parents and `unknown`.
9. **Build order.** `dist/` is gitignored, and mobile jest, Metro and tsc resolve `@keyif/scene-schema` through
   `dist`. Run `pnpm --filter @keyif/scene-schema build` before the mobile typecheck and jest, and before the API
   typecheck. Record the order in the verification doc.
10. **Retype rule (clarifies §2):**
    - Candidates stay in their role group: item and fixture together, structure with structure.
    - Opening and surface keys are never offered. `unknown` is always offered last.
    - "Same anchor" means `allowedAnchors` contains the source's `defaultAnchor`.
11. **Folding** uses explicit character maps, not `toLocaleLowerCase('tr')`. `İ`, `I` and `ı` all fold to `i`.
12. **`resolveCaptureKey` gets a comment:** it does not map v1 RoomPlan labels (`sofa` → `unknown`); use
    `roomPlanBaseKey` for those. `toCaptureKey` belongs to M8-05.
13. **Layout.** Split from the start: `src/taxonomy/registry.ts` (data) plus `src/taxonomy/index.ts` (types and
    helpers), re-exported from the package index.
14. **Bundle size:** compare the minified `dist/index.js` size before and after, using `/tmp/keyif-m8-03-*`.
