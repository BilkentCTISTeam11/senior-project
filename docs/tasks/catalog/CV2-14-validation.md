# CV2-14b / CV2-14d validation (fixture self-glow, lit-set hint, master switch)

Date: 2026-10-28 (rev 2 after `CV2-14-review.md`, CHANGES REQUIRED small, all findings addressed). Branch `feature/catalog-v2-next`, nothing committed.
Spec: `CV2-14-fixture-light-visibility.md` rev 2 (owner answers binding), review of the spec: `CV2-14-architect-review.md`. 14a (data and seed re-pin) is not part of this step.

## What changed

Engine (`packages/scene-engine/src/lighting.ts`)
- `FixtureProfile.glow` per type (CHANDELIER/PENDANT/FLOOR/TABLE 0.4, SCONCE 0.35, SPOT/LED_STRIP 0.3, NONE 0); `FIXTURE_GLOW_BY_CATEGORY`
  (`tavan-vantilatoru` 0.12); `fixtureGlow()`, `fixtureEmission()` (on, colour, strength = glow x brightness override clamped 0..1, and `brightness` = override clamped 0..1);
  `litFixtureIds()`; `CEILING_PROXY_TYPES`. `INTERIOR_SLOTS` stays 6. (The dead `itemPosition`/`size` fields of `ResolvedFixtureLight` were removed, review 6.)

Web
- `three/fixtureEmission.ts`: per-clone `FixturePart` records; `emissiveMap = map` at clone time (no recompile on toggle); authored emission is never overwritten (only its
  intensity switches); models with a `Glow` mesh are inert (1/0 convention); tint-aware `emissive = colour x light colour`; `fixtureProxyShape()` returns a disc for a flush
  fixture (height <= 0.3 m) and **null for a hung one** (review 1: the stand-in sphere covered the model's own bulb; hung fixtures rely on the emissive glow, 14c halo is the next answer).
- `three/PlacedItemMesh.tsx`: no re-clone on toggle; emission in a layout effect declared after the tint effect; `FixtureDisc` (unlit, `toneMapped: false`, no raycast, no shadow)
  only for a lit flush ceiling fixture, **faded by the brightness override and hidden at 0** (review 5); a `Glow` mesh on a NONE product is dimmed again (review 10);
  toolbar bulb with **one glyph per state** (filled amber bulb = casts light, dashed amber outline = glow only, crossed bulb = off; `data-light-state`; aria-label
  `Işığı aç/kapat: <state>`, review 4).
- **Shadow rule (review 9, measured): an `on` fixture casts no shadow, lit or glow only.** See "Shadow-caster cost" below; this overrides the spec's `castShadow = !lit`.
- `three/fixtureLights.ts`: `resolveLights()` is one single-entry cache keyed on `room, scene, products, tier`, shared by `Lights`, the per-item `lit` flag in `Viewport`,
  the toolbar and the Lamps list, so a scene change resolves once (review 7). The tier is the real device tier (`deviceTier()`, `'desktop'` when `matchMedia` is missing).
- `sheets/StyleSheets.tsx` (Lamps): per-row `sadece parlıyor` badge; the priority sentence, **shown only when at least one on-lamp is dropped**, with `{{total}}` (on-lamps)
  and `{{slots}}` (`lightBudget(tier).interiorSlots`); master control **"Tüm lambalar" is now a toggle button with `aria-pressed` true / mixed / false** (review 3,
  `aria-checked="mixed"` is invalid on a switch). Convention: pressing it in the mixed state turns every lamp on; pressing it when all are on turns every lamp off.
- `editor.store.ts`: one action `setAllFixturesOn(on)` next to `setFixtureLight` (one undo step). The `replaceItem`/`markSaved` area and the CV2-12 hunks are untouched.
- i18n: `glowOnly`, `allLamps`, `allLampsOnOff`, `lampPriorityHint`, `lightState.{lit,off}` (the glow-only state reuses `glowOnly`).

Priority sentence (matches the engine, review 2), tr: "{{total}} açık lambadan yalnızca {{slots}} tanesi gerçekten ışık verir. Sıra: önce “Öncelikli gölge kaynağı” olarak seçtiğiniz
lamba, sonra avize, sarkıt ve tavan lambası, spot, lambader, masa lambası, aplik ve LED şerit; aynı türde odanın merkezine en yakın olan önce gelir. Diğerleri yalnızca parlar."
Pinned by the engine test "pins the priority order the Lamps panel sentence states" (legacy lamp, then CHANDELIER > PENDANT > SPOT > FLOOR > TABLE > SCONCE > LED_STRIP, then
nearest the room centre) and by the e2e text assertions.

## Files

Changed: `packages/scene-engine/src/lighting.ts`, `lighting.test.ts`; `apps/web/src/editor/editor.store.ts` (one action), `three/PlacedItemMesh.tsx`, `three/Viewport.tsx`,
`three/Lights.tsx`, `sheets/StyleSheets.tsx`, `apps/web/src/i18n/locales/{tr,en}.json`.
New: `apps/web/src/editor/three/{fixtureEmission.ts,fixtureLights.ts,fixtureGlow.test.tsx}`, `apps/web/src/editor/editor.cv214.test.ts`, `apps/web/e2e/fixture-glow.spec.ts`, this file.
Not touched: `tools/catalog-cv2`, `CV2-03-assets-handoff.md`, `assets/`, CV2-12 hunks, migrations, dev servers, tmux panes, DB seed/data.
Note: `packages/scene-engine/dist` was rebuilt (`pnpm build`, gitignored) because the web typecheck and the dev web server read the engine from `dist`.

## Checks (exact outputs)

```
apps/web:              pnpm typecheck        -> tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit   (no errors)
packages/scene-engine: pnpm typecheck        -> tsc --noEmit -p tsconfig.json                          (no errors)
repo root:             pnpm lint             -> eslint . --max-warnings 0                              (no output)
apps/web:              pnpm exec vitest run  -> Test Files  65 passed (65) | Tests  676 passed (676)
packages/scene-engine: pnpm exec vitest run  -> Test Files  27 passed (27) | Tests  471 passed (471)
```
New/updated tests:
- `fixtureGlow.test.tsx` (14, real R3F tree, stubbed renderer, procedural GLBs; uniforms only): `emissiveMap === map`, intensity 0 / strength, same mesh and material objects and
  unchanged `material.version` across off/on; brightness clamp; 2700 K emissive equals `kelvinToHex(2700)`; COLOUR variant tint; **cached GLTF material untouched** (emissiveMap null,
  intensity 1, version 0, clone !== source); **clone `dispose` called once on unmount, the shared texture not**; authored emission preserved; `Glow` model inert; **`Glow` mesh on a NONE
  product stays dark**; fan (category `tavan-vantilatoru`) glows less than a flush shade; on fixtures cast no shadow (8 lamps) and all 8 glow; off fixture and non-fixture untouched;
  **dynamic lit set**: switching a lit spot off restores its shadow, the freed slot moves to the nearest glow-only spot (real membership by id, not a count), the static lamp shadow maps are
  asked to refresh and a brightness-only change does not; disc only for a lit flush fixture (none for a chandelier or a lamp), follows brightness (0.5x colour, hidden at 0) and not
  pickable; 7 spots: discs on exactly the 6 nearest.
- `lighting.test.ts` (+6): glow table and category override, `fixtureEmission` (incl. `brightness`), `litFixtureIds` with **exact ids** (chandelier, flush, four nearest floor lamps),
  tier independence, **priority-order pin**.
- `editor.cv214.test.ts` (2): `setAllFixturesOn` one history step each way, keeps brightness/colour, ignores non-fixtures, no-op when unchanged.

E2E (`apps/web/e2e/fixture-glow.spec.ts`, `--project=desktop`, against the running dev web 5273 / API 3100, `FIXTURE_GLOW_SHOTS=<dir>`):
```
luminance whole viewport on/off 194.8 / 152.4        (evening preset only; mean 0..255)
  ✓ evening preset: lamps glow when on and not when off; the panel marks lamps outside the light slots (1.4m)
  ✓ 390 px phone › evening preset at 390 px: glow and the Lamps panel (16.8s)
  ✓ day preset screenshots (manual evidence) (17.2s)
  3 passed (2.0m)
```
It asserts: master `aria-pressed` true / false / mixed and the press-in-mixed behaviour, the rule sentence ("11 açık lambadan yalnızca 6 tanesi gerçekten ışık verir", the order
list, "odanın merkezine en yakın"), 5 badges for 11 lamps, no badges and no hint when all are off, toolbar `data-light-state` lit (chandelier) / glow (sconce, table lamp), evening
luminance on > off. Hardened per review 8: products are looked up by category (the first 3D product of each, `test.skip` when one is missing), no hard-coded UUIDs, no fixed pixel
region, no `waitForTimeout` (ready signal: every GLB request finished, then animation frames), and ONE fixed account `fixture-glow-e2e@test.local` is registered once and reused, so
no new user per run; the room and design are deleted after each run (verified: the account holds 0 designs and 0 rooms). The older `glow-*@test.local` users from the first
revision remain (no account-delete endpoint). One run hit a transient white page (a Vite reload while other files changed in the tree); the rerun passed.

## Shadow-caster cost (review 9)

Measured on desktop Chromium (SwiftShader, 1280x720, evening preset) with 15 fixtures (a chandelier and 14 floor lamps: 6 lit, 9 glow-only), median frame time over 80 frames,
3 alternating rounds, temporary code switch (removed):

| variant | median frame (ms) |
|---|---|
| glow-only lamps cast shadows (`castShadow = !lit`) | 223.5, 244.4, 244.8 |
| glow-only lamps cast none (`castShadow = !on`) | 164.1, 163.6, 163.6 |

About +45 % frame time (software GL, so absolute numbers are not a GPU proxy, but the ratio shows the shadow-pass cost of 9 more casters in two cube-map lights). Significant, so
the rule is: **an `on` fixture never casts a shadow** (the old behaviour; the spec's "sibling bug" fix `castShadow = !lit` is dropped). Consequence: a glow-only lamp casts no shadow
though it also casts no light, which is the pre-existing look, only the Lamps list marks it.

## Screenshots (evening preset = Gece mode, MOON 0.1, 6500 K)

Throwaway design: chandelier, glass-globe chandelier, flush mount (type rewritten to PENDANT in the browser only), floor lamp (+5 spare floor lamps: 11 lamps for 6 slots), table lamp
on a coffee table, sconce. Dir `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/shots-14b/`

- `evening-on.png`, `evening-off.png` (desktop 1280x720; off = master button)
- `evening-on-390.png`, `evening-panel-390.png`, `evening-panel-badge-390.png` (390x844, touch)
- `evening-panel-badges.png`, `evening-panel-off.png` (Lamps list: badge, master, hint)
- `evening-toolbar-lit.png`, `evening-toolbar-glow.png` (toolbar glyphs)
- `evening-elevation-wall{0,1,2,3}.png` (side views: the flush disc under the drum; hung chandeliers glow without a proxy sphere)
- manual evidence, day preset: `day-on.png`, `day-off.png`
- previous revision (with the bulb sphere): `.../scratchpad/shots-14/`

## Open points

- Glow is clear in the evening and modest in daylight (`day-on.png`): shades and the brass dome brighten, dark cages do not. Strengths are start values; 14c halo is the next lever.
- Flush mounts and fans are still `fixtureType NONE` in the DB until 14a: no bulb button and no row; the e2e rewrites the product response in the browser.
- Not done from the review's nits: reordering of `setAllFixturesOn`'s `fixtures` array (touched entries move to the end, harmless), the 4.1:1 hint contrast (same class as the rest of
  the sheet), and a tall (> 1 m) dimension-checked chandelier origin check, which is moot for the disc (flush fixtures only) and belongs to the 14c halo.

---

# CV2-14a validation (combined seed re-pin: fixture types, beds to `yatak`, bed prices)

Date: 2026-10-28. Branch `feature/catalog-v2-next`, nothing committed. Spec: `CV2-14-fixture-light-visibility.md` rev 2 section 14a and "Owner answers", `CV2-14-architect-review.md` findings 1-5;
also the seed side of CV2-12a (deviation 1 in `CV2-12-validation.md`, finding F1 in `CV2-12-review.md`). Run by a Claude agent. No R2, no live system, no write to `keyif_catalog`, no `prisma generate`,
no dev server or tmux pane touched; `tools/catalog-cv2`, `CV2-03-assets-handoff.md` and `assets/` untouched; the files another agent edits (`apply.ts`, `cli.ts`, `snapshot.ts`, `apps/api/src/bootstrap`) untouched.

## What changed

1. `packages/catalog-manifest/data/seed-import-defaults.json`: `plafonyer` and `tavan-vantilatoru` PENDANT (fans lower their glow in code, 14b), `spot` and `ray-spot` SPOT, `led-serit` LED_STRIP; new `note`;
   `revision` `cv2-05b-defaults-1` -> `cv2-14-defaults-2`; new strict optional `categoryRemap` with the five whole beds (`abo:family:580aee19...`, `63cc1b19...`, `6eb92cca...`, `7189806c...`, `c2c47d47...` -> `yatak`).
2. `packages/catalog-manifest/src/seed-import.ts` (importer code only here, `index.cjs` stays 160,955 of 170,000):
   - `SeedImportDefaultsSchema.categoryRemap` (`z.record(string, string).optional()`, inside the strict object);
   - `seedCategorySlug(productKey, manifestSlug, defaults)`, used ONLY in `deriveSeedMetadata` (category and the price band both follow the remapped leaf). `recordSha256` still hashes the unmodified manifest
     record, so provenance stays valid and local `plan` stays NOOP; the manifest record itself still says `yatak-basligi`;
   - `verifySeedInputs`: a remap leaf must be an object leaf of the defaults and of the role table (`category_remap_leaf_missing`), and for a selected product the leaf's role must allow the record's mount
     (`category_remap_mount_mismatch`). A key matching no selected product is inert in `verify` (the synthetic test sets carry none); the REAL metadata is asserted to carry all five by a package test.
   - the `defaultsSha256` pin and, via `generate`, both metadata pins.
3. Regenerated by the importer, not by hand: `data/seed-v2-metadata.json`, `data/seed-v2-heightmaps.json`, the two marker pin lines; `src/seed-data.ts` (`seed-data`); `apps/worker/src/catalog-import/testing/smoke-fixture.ts` (`generate-smoke-fixture.ts`).
4. Tests: `seed-import.test.ts` (defaults golden for the 9 typed leaves and the revision marker, embedded marker `cv2-14-defaults-2`, a new `categoryRemap` describe: strict schema, derived category/price move with an unchanged `recordSha256`
   and unchanged other records, refusals, the committed metadata carries all five beds in `yatak` inside the `yatak` band and no `yatak-basligi` record, 3 plafonyer and 2 fans PENDANT); `category-mount-narrowing.test.ts` (the CV2-12a test
   that expected the beds in the headboard category in the pinned metadata now expects them in `yatak` and none left in `yatak-basligi`).
5. Runbook `CV2-05h-ops-runbook.md`: the metadata pin (`:192`), the confirmation line (`:195`), the self-check expectation (`:300`: defaults, metadata, heightmaps) and the G-A1 defaults sha (`:372`) carry the new values;
   `uploadPlanSha256` and the key digest lines are unchanged. New "DB check after the report" in step 5 (SQL for the 5 plafonyer/fan rows and the 5 bed ids and prices).
6. Local DB migration `apps/api/prisma/migrations/20261028160000_catalog_fixture_types/migration.sql` (after `20261028150000_catalog_mount_narrowing`), generated by `prisma/scripts/genCatalogFixtureTypes.ts` from the frozen
   `prisma/seed/catalog-fixture-types-v1.json` (ids and old/new prices derived from the old and new pinned metadata): (a) `fixture_type NONE -> PENDANT` for the five frozen ids, guarded by `fixture_type = 'NONE'` and "still in
   its category"; (b) bed price old -> new, guarded by `price = <old>` and "in `yatak`". Both UPDATEs carry the moderation rule
   `moderated_version = CASE WHEN p.moderated_version = p.content_version THEN p.content_version + 1 ELSE p.moderated_version END` (SET sees OLD values; `products_content_touch_trg` bumps `content_version` once per row), `--|` inverse
   in the header, `catalog_import_batches` untouched. The optional `default_fixture` update was NOT done (admin metadata only; it would also need `category-placement-v1.json`). Test `catalog-fixture-types.test.ts` (frozen list == pinned
   metadata records of the retyped categories, bed prices == metadata and inside the `yatak` band, from-prices in the old band, regenerates byte for byte, ordering, guards, moderation rule x4, inverse x2).
   Reviewed runner `apps/api/test/run-fixture-types.cjs` (modelled on `run-mount-narrowing.cjs`).

## New pins

| pin | old | new |
|---|---|---|
| `defaultsSha256` (raw bytes) | `b4d3493530285d86e5502c0e2897b8042f8a0588d0619c34d26999b8e7cd5ed0` | `e0b074d6e5a1bd67bb0522a773cb920f0c657c086ba4a2bdd26a118dc3ba591c` |
| `seedMetadataSha256` | `58d60b63228595d8f7bfbf474855d5e8c29f02660d2a5ff7a9fd38bb8a210aab` | `4dc646674581ecf313979e37b4e1946874c119bcbed7a99d6b633f74a8b186c5` (1,093,554 B, was 1,093,575) |
| `seedHeightMapsSha256` | `f003abe628cf4154bd06dc09898469cc6db6acd17fe2fe6d850a65e67e69d875` | `5018b53205e1d85fc4b51a17755933c73f49cc13f23d79ce81a9c03d08a19493` (738,911 B, unchanged size) |
| `derivedFrom.manifestPartSha256` (metadata and heightmaps) | `6e0d79d8fc8ff35ce80d28e33c9cda9262bf1c119d5ff3e2577e7a6ea6bfdb71` | `ae6c5911760be40a8069178fb850f337e117851652c97d02841fdd1e10cb0d0d` |
| unchanged | `uploadPlanSha256` `8381f04777faadcdd2c4109ba2db5d1881f7ce0956a34eae61ef05d2adadd818`, key digest `200bd88237c28f94b4d33c7098b28652bb44440ca36d1e412b817d6fdc9b8660`, report `7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9`, manifests `2d1b38d1...`, registry `caa0e1c0...`, selection `7e78ed6c...`, roles `2eb2704c...`, leaves `4ff6a88e...` | |

## How the data was regenerated

Order (the stage binds the defaults sha, so it had to be redone): defaults + code -> `pnpm --filter @keyif/catalog-manifest seed-data` -> `defaultsSha256` pin -> `build` -> old stage moved aside
(`~/catalog-scratch/cv2-05b-3/out.pre-cv2-14a`) -> `stage` (derived mobile files byte-identical: `e3a7569f...`, `8a49099d...`, `d5febedd...`) -> old data files removed (`generate_exists` otherwise) -> `generate --scratch ~/catalog-scratch/cv2-05b-3 --repo <repo>`
(re-checks the bundle: `recheckStage` passed) -> `seed-data` -> `seed-data:check` -> `build` -> smoke fixture (`generate-smoke-fixture.ts`).

## Proofs

- **Diff is exactly the expected lines.** `git diff -U0` of `seed-v2-metadata.json`: 5 `fixtureType` lines NONE -> PENDANT (3 plafonyer, 2 fans), the 5 beds' `categorySlug` `yatak-basligi` -> `yatak` and `price`
  (`580aee19` 10100 -> 37950, `63cc1b19` 4600 -> 17650, `6eb92cca` 6350 -> 24200, `7189806c` 3550 -> 13800, `c2c47d47` 2550 -> 10150; all inside 10,000 to 45,000), and 2 `derivedFrom` hashes (`defaultsSha256`, `manifestPartSha256`): 17 changed lines,
  **zero `recordSha256` lines**. `seed-v2-heightmaps.json`: exactly 1 changed line (`manifestPartSha256`). `seed-import.ts` pins: `defaultsSha256`, `seedMetadataSha256`, `seedHeightMapsSha256`. `smoke-fixture.ts`: 2 lines (defaults bytes and sha).
- **A second `generate` is byte-identical.** Run against a copy of the repo layout in the scratchpad (a copy of the already-pinned `seed-import.ts`): `cmp` equal for `seed-v2-metadata.json`, `seed-v2-heightmaps.json` and `seed-import.ts` (fixed point of the pin rewrite).
- **Objects untouched.** `plan` (local profile, read-only session, bundle path, stage bound to the new pins): `{"counts":{"CREATE":0,"NOOP":267,"CONFLICT":0,"BLOCK":0},"planSha256":"778f1e9c9a82a42365b9661813b048a9250c32b63130f87b0de2738edd1f17c2","uploadPlanSha256":"8381f047...d818","objects":1068,"bytes":711783057,"issues":[]}`
  and `verify --self-check`: `"records":267,"objects":1068,"bytes":711783057,"uploadPlanSha256":"8381f047...d818"` with the three new pins. The runbook 1.6 python snippet over the new metadata gives 1068 keys with sha256 `200bd882...b8660` (unchanged).
- `verify --scratch`: report `7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9`, manifests `2d1b38d1...`, registry `caa0e1c0...`, 267 selected, bundle `ba21e852...` (the strict proof passes unchanged); `verify --smoke`: `"ok":true`, 13 checks `true`.
- **What `plan` says about the changed records.** All 267 are NOOP, including the ten: `plan` classifies by `recordSha256`, which the re-pin does not change (architect finding 3). So the plan cannot see that `keyif_catalog` still holds `fixture_type NONE`
  for the 3 plafonyer and 2 fans and the old prices for the 5 beds (SELECT, read-only: plafonyer 850/1300/1850 NONE, fans 8250/8600 NONE, beds 2550/3550/4600/6350/10100 in `yatak`). Applying the new migration is what closes that drift
  locally; the live DB gets the values from the regenerated metadata at G-A1.

## Migration test (reviewed runner, e2e and scratch only)

`node apps/api/test/run-fixture-types.cjs` (exit 0, twice): scratch A = clone of `keyif_catalog_e2e`: (1) a fresh database is untouched (fingerprint equal, the live case); (2) ten fixture rows (5 at NONE, 5 beds in `yatak` at the old prices, moderation
states current / older / never) plus 2 decoys; four rolled-back guard cases hold (admin-typed CHANDELIER stays, a product moved to `sehpa` stays NONE, an admin-edited price 12345 stays, a bed back in `yatak-basligi` is not repriced); apply: only `products`
changes, only the ten rows, `content_version` +1 on each, `moderated_version` follows the rule (moderated current 3 -> 4 = 4; older 2 stays 2; null stays null), decoys untouched; second apply no change; the `--|` inverse restores the pre-state; re-apply works.
Scratch B = read-only clone of the real `keyif_catalog` (which already carries the CV2-12a migration): the ten real products end with exactly the pinned metadata values (category, fixture type, price), only `products` changes, every other product row identical,
idempotent (`content_version` 3 -> 4 for the five lamps, 4 -> 5 for the beds, `moderated_version` kept equal). e2e: `prisma migrate deploy` applied it (first run; 34 prior migrations verified), no table changed (no row matches), history OK; scratch databases
dropped, dev listeners (3100, 5273) unchanged. **Not applied to `keyif_catalog`** (its `_prisma_migrations` does not contain it); the orchestrator applies it after review (`pnpm --filter @keyif/api exec prisma migrate deploy` against that database).

## Checks (exact)

```
packages/catalog-manifest: pnpm typecheck / pnpm test        -> 8 files, 296 tests passed (was 292); dist present, so the three dist tests ran
packages/catalog-manifest: pnpm seed-data:check              -> clean
apps/worker:               pnpm typecheck / pnpm test         -> 25 files, 301 tests passed (smoke.test.ts included: smoke fixture equals the generator output)
apps/api:                  pnpm typecheck / pnpm test         -> 576 passed; prisma/seed 9 files, 42 tests (new: catalog-fixture-types 4 tests; category-mount-narrowing updated)
repo root:                 pnpm lint                          -> eslint . --max-warnings 0, no output
dist caps:                 index.cjs 160,955 B (cap 170,000, unchanged); seed-import.cjs 2,021,358 B and seed-import.js 1,970,765 B (cap 400,000 + 2 x 1,093,554 + 50,000 = 2,637,108)
```

## Notes for the orchestrator and the owner

- The CV2-12a migration `20261028150000_catalog_mount_narrowing` is NOT edited (it is applied on e2e and `keyif_catalog`, its checksum is fixed). Its header comment "Seed metadata (byte-pinned) keeps the original category" is now outdated; the move stays a no-op for a fresh DB and still serves older databases.
- Live: the regenerated metadata is the fix; the migration is spent (matches no row) on live. The runbook step-5 DB check proves the result.
- Behaviour change after the local migration (spec 14a.8): saved designs holding a flush mount or fan start emitting light and PENDANT outranks FLOOR/TABLE/SCONCE for the 6 slots. Vitrin before/after screenshots are still to be taken by the one who applies it.
- Open (unchanged): a category-keyed flush set in `mountRules.ts` (F13), so `plafonyer`/`tavan-vantilatoru` stay pinned to the ceiling; never add PENDANT to `FLUSH_FIXTURES`.
- The scratch set was changed on disk: the old `out/` is kept as `~/catalog-scratch/cv2-05b-3/out.pre-cv2-14a`; the new `out/` is bound to the new defaults sha.
