# CV2-14 — Fixture light visibility (flush mounts give no light, ABO lamps do not look lit)

Status: spec rev 2 (rev 1 + `CV2-14-architect-review.md`, all 15 findings folded in; each cited fact re-verified, deviations marked "verified:").
Investigation only, no code changed. Branch `feature/catalog-v2-next`. Owner finding from PR #27 testing: in "Renoda Örnek Daire" the two
round ceiling lights ("Classic Linen Fabric Flushmount", "Casual Flush Mount") and the dining pendant ("Industrial Open Rectangle Frame
Chandelier") do not give visible light.

## 1. Findings (root cause, with evidence)

### 1.1 The two flush mounts emit no light at all (data, not rendering)
- DB (`keyif_catalog`, read-only): the 3 `plafonyer` and 2 `tavan-vantilatoru` (fan) products are `fixture_type NONE`, seeded (1 provenance row
  each), `ACTIVE`, `content_version = moderated_version = 3`. Light-giving: avize-sarkit 6 CHANDELIER + 1 PENDANT, duvar-aplik 6 SCONCE, lambader 7,
  masa-lambasi 7, spot 2, led-serit 2 (spot/led-serit/the PENDANT are legacy, no provenance; zero seed rows in `spot`, `ray-spot`, `led-serit`).
- `fixtureType !== 'NONE'` is the only light switch: `resolveFixtureLights` (`lighting.ts`), the toolbar bulb (`PlacedItemMesh.tsx:294,383`), the Lamps
  list (`StyleSheets.tsx:871`) and `emitsLight` (`Viewport.tsx:110`). A NONE item has no light, no on/off button, no slider.
- NONE was chosen on a wrong premise: CV2-05b F13 ("fixtureType has no other consumer than labels and this rule"). PENDANT and NONE pin ceiling height
  identically (`mountRules.ts:25`, only SPOT and LED_STRIP are pinned). `seed-import-defaults.json` also has `spot`, `ray-spot`, `led-serit` = NONE.
  `category_placement_rules.default_fixture` is NONE everywhere (seeded by `apps/api/prisma/seed/catalog.ts:488`; admin metadata only; verified: not in
  `category-placement-v1.json`, the review's pointer there is wrong).

### 1.2 The fixtures that do emit never look lit (rendering)
- Light graph: point light per fixture at base-bottom -5/-6 cm (PENDANT, CHANDELIER), top -8/-12 cm (TABLE, FLOOR), 0.6 h and 12 cm off the wall
  (SCONCE); 6 cd x type gain, distance 3-10 m; 6 slots on both tiers (`INTERIOR_SLOTS`), shadows on 2 (desktop) / 1 (touch).
- `on` changes only: the point light exists, fixture meshes stop casting shadows (`PlacedItemMesh.tsx:767`), a mesh named `Glow` gets emissive 1/0.
  Only generated SPOT/LED_STRIP GLBs have `Glow`. Audited seed ABO lighting GLBs: ONE mesh, ONE textured material, `metallicFactor` unset, no
  emissive, no named parts. So the fixture body is identical on and off; the light only shows where it lands.
- An opaque shade does not block the light (emitting fixtures cast no shadow) but faces away from it: the floor-lamp dome is black while its wall is bright.
- Not intensity: evening (MOON 0.1, hemisphere 0.315) shows 6 cd clearly on walls; in daylight a lamp is physically invisible, so only a glow on the
  fixture can say "on". Raising gains would glare without making the fixture look switched on.
- Slot limit: "Renoda Vitrin" has 22 fixtures; only 6 light (verified). The other 16 show "on" and cast nothing. In the owner's room: 5 fixtures, fine.

### 1.3 Interaction with e2b6c5c (unmapped full metal -> non-metal)
Independent and correct. It runs on clone before the `Glow` branch (Glow is metalness 0) and emissive is added after the lighting equation, so
metalness 0 vs 1 does not change approach B. It only made fixtures readable under hemisphere light. Keep its regression test. Its threshold
(`> 0.5`) also flattens real ABO metals: out of scope.

## 2. Options compared

| Option | Unnamed ABO GLB | Looks right | Mobile cost | Verdict |
|---|---|---|---|---|
| A. Bulb sphere / disc diffuser at the emitter | yes, for CEILING types only | disc under flush mounts, bulb of open frames; lamps' bulbs are hidden inside shades | 1 tiny unlit mesh per lit ceiling fixture | keep, ceiling types only |
| B. Emissive = own baseColor map x strength when on | yes (not on `Glow` models) | light shades glow, dark frames do not; body visibly changes | 0 draws; 1 more sampler + 1 program variant (~100-300 ms once) | keep, primary |
| C. Halo sprite (additive) | yes | strong "on" read, hidden bulbs; can bloom | 1 quad per lit fixture | optional |
| D. Per-type intensity | n/a | does not make it look lit; glare | none | no change to gains |
| E. Clear toggle feedback | n/a | A+B(+C) plus per-row/toolbar markers (14d) | none | keep |

## 3. Decisions and parts

**What glows (resolves rev 1 contradiction):** emissive (B) for EVERY `on` fixture (cheap, no jump when a drag changes the lit set). The light proxies
(A bulb/disc, C halo) only for the LIT set (`resolved`, <= 6) so they never promise light that is not cast. 14d marks which rows are lit.

### 14a — Data re-pin (ONE commit, before the PR; also carries the CV2-12a seed change)
Why a migration alone is not enough (verified): migrations run at runbook step 2 (G-D1), the importer applies at step 5 (G-A1, create-only: `apply.ts`
inserts, and `plan` classifies by `recordSha256`, which hashes the manifest record, not the defaults, so all 267 stay NOOP and drift is invisible).
On live the guarded SQL finds zero rows and is spent; step 5 then creates the rows from the pinned metadata. **So the regenerated metadata is the live
fix; the migrations are the local fix and are no-ops on live.** Nothing from this seed is on `origin/main` yet (`21c4318` is not an ancestor), so
the window is open and cheap. Do not "re-apply" or roll back to change `fixture_type`.

Content of the commit:
1. `seed-import-defaults.json`: `plafonyer` PENDANT; `tavan-vantilatoru` PENDANT (if Q2 = yes); `spot` SPOT; `ray-spot` SPOT; `led-serit` LED_STRIP;
   new `note`; `revision` `cv2-05b-defaults-1` -> `cv2-14-defaults-2` (update the embedded-marker string in `seed-import.test.ts:~787`).
2. **CV2-12a bed move (CV2-12-validation.md deviation 1; verified).** The category comes from the pinned A manifest record (`r.categorySlug`);
   `selection-r2/r3.json` hold no category (0 hits) and `category-roles.json` already has both leaves (`yatak` floor-only), so those two need NO change.
   `category-overrides-r3.json` only picks winner a|b. No committed input can say "this product goes to `yatak`". Add one: a strict optional
   `categoryRemap: { <productKey>: <leaf> }` in `seed-import-defaults.json` (already pinned, embedded and in the smoke fixture, so no new pin or file) for
   the 5 whole beds (`abo:family:` 580aee19..., 63cc1b19..., 6eb92cca..., 7189806c..., c2c47d47...), validated against `leaves`, applied in
   `deriveSeedMetadata` only. `recordSha256` keeps hashing the UNMODIFIED manifest record, so provenance stays valid and local `plan` stays NOOP. Confirm with
   the main window that A's manifests keep `yatak-basligi`; if they re-issue A's manifests instead, the whole pin chain moves (not recommended).
   Side effect (verified): `price` follows the leaf band, `yatak` 10,000-45,000 vs `yatak-basligi` 2,500-12,000 (Q7).
3. Order (dependency): defaults + tests (`seed-import.test.ts:117-124`, `:398-410` golden) -> importer `generate` (rewrites metadata, heightmaps and both pin
   lines `seed-import.ts:102,104`; needs the stage bundle, Mac only) -> `pnpm --filter @keyif/catalog-manifest seed-data` (after generate; it embeds the bytes;
   `seed-data:check` passes) -> `seed-import.ts:91` `defaultsSha256` -> regenerate `apps/worker/.../testing/smoke-fixture.ts` with
   `apps/worker/scripts/generate-smoke-fixture.ts` (embeds defaults bytes and sha; `smoke.test.ts` fails on drift) -> `pnpm --filter @keyif/catalog-manifest build`
   (stale `dist` runs old pins) -> typecheck, manifest + worker tests, `self-check`, `smoke` (13 checks true).
4. Re-pin all of: defaults sha, `seedMetadataSha256`, `seedHeightMapsSha256` (the heightmaps file carries the metadata's `manifestPartSha256`, so BOTH
   change), metadata `derivedFrom.defaultsSha256` and `.manifestPartSha256`. Data and pins in one commit (`seed-import.ts:66-70`).
5. Invariants to prove in the commit message: metadata diff = only `fixtureType` lines (3, or 5 with fans), the 5 beds' `categorySlug` + `price`, and 2
   `derivedFrom` hashes; zero `recordSha256` lines; heightmaps diff exactly 1 line; `uploadPlanSha256` still `8381f047...`, key digest still `200bd882...`,
   records 267, objects 1068, bytes 711783057. Local `plan` against `keyif_catalog`: 267 NOOP.
6. Runbook `CV2-05h-ops-runbook.md`: new sha at `:191`, `:194`, `:248-249`, `:321`; `uploadPlanSha256` (`:248`) and key digest (`:193`) unchanged. Add a **step 5
   DB check** after the report (`:327`): `SELECT slug, fixture_type, count(*) ... JOIN categories` for the plafonyer/fan ids, and the 5 bed ids in `yatak`
   (`plan`/`verify` cannot see this drift). Historical `CV2-05h-validation.md`, 05b-1/05b-3 validations: append a dated addendum with the new shas, do not rewrite.
7. Migration `apps/api/prisma/migrations/2026102816xxxx_catalog_fixture_types/` (after 12a's uncommitted `20261028150000_catalog_mount_narrowing`, which stays
   its own commit; both are no-ops on live and idempotent): frozen product ids generated from the metadata by a script, with a unit test asserting list ==
   metadata records whose `fixtureType` is non-NONE (as `category-mount-narrowing.test.ts`); `UPDATE ... AND p.fixture_type = 'NONE'` and category slug in
   (`plafonyer`, `tavan-vantilatoru`); a fresh DB matches 0 rows. Moderation rule in the same UPDATE:
   `moderated_version = CASE WHEN p.moderated_version = p.content_version THEN p.content_version + 1 ELSE p.moderated_version END` (SET sees OLD values; verified:
   `products_content_touch` bumps `content_version` on `fixture_type` AND `category_id`/`price`). Header gets a `--|` inverse. Optional `default_fixture` update with
   `default_fixture = 'NONE'` guard. Do not touch the `catalog_import_batches` row (audit); record the correction in the validation doc.
   Cross-spec: 12a's bed move changes `category_id` too, so it needs the same `moderated_version` rule (not yet committed). Bed `price` follows Q7 with the
   same `price = <old>` guard, or stays.
8. Behaviour change (finding 4): after 14a every saved design holding a flush mount or fan starts emitting (default `on`), and PENDANT outranks FLOOR/TABLE/SCONCE
   for the 6 slots and takes a desktop shadow slot after chandeliers. Take before/after Vitrin screenshots. No new FLUSH_MOUNT type just for rank.
9. F13 follow-up stays open: a category-keyed flush set in `mountRules.ts` (like `CEILING_HUNG_CATEGORIES`) for `plafonyer`/`tavan-vantilatoru`. Never "fix" flush
   by adding PENDANT to `FLUSH_FIXTURES` (pins real pendants). `index.cjs` is 160,955 of 170,000: put importer code in `seed-import.*` only.

### 14b — Emission (core), then proxy
Core (`PlacedItemMesh.tsx`, new `three/fixtureEmission.ts`, `Viewport.tsx`):
- Split `emitsLight` into a memoised `emission = {on, color, strength}` (strength = type strength x brightness override, clamped) and `lit` (in resolved set).
  Both come from one pure `litFixtureIds` (shared with `Lights.tsx` and `StyleSheets.tsx`, same `lightBudget`).
- **No re-clone on toggle**: drop `emitsLight` from the `Model` `useMemo` deps (`:798`). At clone record `{mesh, material, isGlow, authored}`; apply `castShadow`,
  `emissiveIntensity` and colour in a `useLayoutEffect` keyed `[model, emission, lit]`; call `requestLampShadowRefresh()` only if the shadow flag changed.
  This also stops the toggle re-installing recess hooks, disposing materials and aborting a tint transition.
- **Shadow sibling bug**: `castShadow = !lit`, not `!on`: an `on` lamp outside the 6 slots neither lights nor shadows today (`Viewport.tsx:110`, `:767`).
- At clone time (before `useRecessMasks`) assign `emissiveMap = map` so the toggle never sets `needsUpdate`. **Tint-aware**: keep
  `emissive = material.color x lightColour`, updated in the same tint loop (and the immediate branch) so COLOUR variants glow in their colour.
- **Authored emission wins**: if a material has `emissiveMap` or a non-black `emissive`, do not overwrite; only scale `emissiveIntensity` on/off.
- **Skip B on models with a `Glow` mesh** (generated SPOT/LED_STRIP): they keep the 1/0 convention. Transparent glass needs no special case.
- Strength: `glow` per type in `FIXTURE_PROFILES` (default 0.35, start value, tuned from screenshots) plus a category override set
  `{ 'tavan-vantilatoru': low }` (fans are PENDANT; blades must not glow like shades). No second table.
Proxy (after owner sees the core): CEILING types only (CHANDELIER, PENDANT/flush, SPOT without `Glow`) and only in the lit set; TABLE/FLOOR/SCONCE rely on
emissive (+ optional halo). Pose from the item, not `light.position`: extend `ResolvedFixtureLight` with `itemPosition` and `size` (pure engine change). Disc:
centre `(x, y - 0.004, z)`, radius `0.4 x min(w, d)`, only if `height <= 0.3`; hung chandelier: sphere at the model bottom (centre `y + r`), r = clamp(0.3 x min(w,d), 0.02, 0.07).
`MeshBasicMaterial`, `toneMapped: false`, not in the clone, `castShadow` off, `raycast` disabled. Skip when the model has `Glow` (`Model` reports `hasGlow` in a
small ref map). Verify ceiling origin on dimension-checked seed fixtures incl. a tall chandelier (`fixture-policy.ts` `ceiling_origin_unattested`).

### 14c — Halo (optional, after Q3)
Shared 64 x 64 radial texture, additive `Sprite`, `depthTest: true` (hidden behind walls and furniture), `depthWrite: false`, `toneMapped: false`, no raycast, not in
shadow passes; lit set only; 0.5 m + 0.4 x brightness (cap 0.9 m), opacity 0.5, touch 0.7x; hidden within 0.4 m of the camera and when sun intensity > 0.6.

### 14d — Markers and hint (keep 6 slots)
- Lamps list rows not in `resolved` get a "glow only" badge; keep the shadow-caster marker; the list's `lightBudget('desktop')` is fine (slots are 6 on both tiers).
- The selection-toolbar bulb shows the same state (lit / glow only / off), because it says "on" for a lamp that casts nothing.
- Hint: "6 of N lamps cast light: chandeliers first, then nearest the room centre" (rank, then distance, `lighting.ts`); moving one lamp can switch another off.
- Optional master "all lamps" switch (Q5), one undo step. **Do not raise slots to 8**: `Lights.tsx` keeps a point and a spot light per slot, so +2 slots = +4 lights in
  every fragment shader on every device.

## 4. Evidence (Playwright, throwaway design, deleted; rev 1 shots, not re-run)
Dir `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/shots/`: `orbit-{day,evening}-{on,off}.png`,
`low-{day,evening}-{on,off}.png` (flush mounts identical in all four; fixture bodies identical on/off), `flushPENDANT-evening-{on,off}.png` (response rewritten in the
browser, no DB write: room lights up but drum and frame still do not look on).

## 5. Tests
- engine: `litFixtureIds` / glow list (off, over-budget, NONE excluded; PENDANT flush included); `ResolvedFixtureLight` carries `itemPosition`/`size`.
- web unit (assert uniforms, not pixels): `applyFixtureEmission` sets `emissiveMap`, `emissiveIntensity` 0/k, tint-follow colour, authored emission preserved, `Glow`
  model skipped, no re-clone on toggle (same `model.scene`), `castShadow` follows `lit`; proxy only for lit ceiling types and not on `Glow` models.
- manifest/worker: defaults test (`plafonyer`, `spot`, `ray-spot`, `led-serit`, `categoryRemap`), embedded markers, `seed-data:check`, `smoke.test.ts`; migration test
  (frozen list == metadata; guard leaves an admin-edited row alone; moderation rule).
- e2e `fixture-glow.spec.ts` (desktop + mobile): flush mount shows the bulb button and a Lamps row; **evening preset only**: region luminance of a mid-tone fixture rises
  when on (tone mapping is ACES, SwiftShader is no GPU proxy); day-preset screenshots are manual evidence. Owner set: flush mount, chandelier, glass globe, fan, brass
  chandelier, white sconce, floor lamp.
- Regressions: `editorMaterial.test.ts`, recess masks/picking, lamp-shadow refresh, mobile shader compile (Pixel 7 emulation, no console errors).

## 6. Risks
- Whole-texture glow cannot separate parts: light stems, fan blades and sconce back plates glow like shades. Mitigated by per-type strength and the owner screenshot set.
- Black ABO frames barely glow with B; A (and C) carry it. One extra program variant per lamp material (compile stall once).
- The remap in 14a is a new importer input: needs the main window's agreement, and the beds' price changes unless Q7 says otherwise.
- Working-tree WIP touches `editor.store.ts`, MountSwitch and both i18n files (CV2-12); this spec also edits `Viewport.tsx`, `StyleSheets.tsx` and i18n: merge carefully.

## 7. Findings resolution (architect review)

| # | Sev | Resolution |
|---|---|---|
| 1 | H | 14a intro: metadata is the live fix, migrations are local and no-ops on live; one commit before the PR. 12a bed move folded into the same commit (14a.2). |
| 2 | H | 14a.1-6: full re-pin chain, order, both pins, smoke fixture, build, runbook lines, addendum, invariants. Verified; extra: `recordSha256` stays (remap) and bed price moves. |
| 3 | H | 14a.7: no re-apply/rollback; guarded frozen-id migration, `fixture_type='NONE'`, moderation rule, `--|` inverse, audit row untouched, step-5 DB check. |
| 4 | M | 14a.8: behaviour change and rank stated; Vitrin before/after screenshots. |
| 5 | L | 14a.9: F13 follow-up and the `FLUSH_FIXTURES` warning. |
| 6 | H | Section 3 intro: emissive for all `on`, proxies for lit set; 14b shadow sibling bug (`castShadow = !lit`). |
| 7 | H | 14b proxy: ceiling types only, pose from item, `Glow` skip, origin check. |
| 8 | M | Section 5: uniform assertions, luminance only in evening. |
| 9 | M | 14b core: no re-clone, effect keyed `[model, emission, lit]`, memoised `emission`, brightness in strength. |
| 10 | M | 14b: tint-aware `emissive = color x lightColour`. |
| 11 | M | 14b: authored emission wins; glass globe in screenshot set. |
| 12 | M | 14b: skip on `Glow` models; per-type + category strength; fan/brass/sconce screenshots. |
| 13 | L | Section 2 cost column and 14b order (assign `emissiveMap` before recess hooks); no change needed. |
| 14 | L | 14c flags (`depthTest`, `depthWrite`, `toneMapped`, no shadow/raycast, lit set, day suppression). |
| 15 | M | 14d: per-row badge, toolbar marker, priority sentence; 6 slots kept (8 rejected). |

## 8. Sorular (Ulaş için, hepsi hâlâ açık)

1. Plafonyer için yeni bir `FLUSH_MOUNT` tipi mi, yoksa mevcut `PENDANT` mı? Öneri: `PENDANT` (migration yok, davranış aynı; mimar da onayladı).
2. Işıklı tavan vantilatörü (2 ürün) da ışık versin mi? Öneri: evet, ama kanatları az parlasın (kategoriye özel düşük parlama).
3. Lambanın etrafında hafif hale olsun mu, yoksa yalnızca parlayan gövde/ampul mü? Öneri: önce 14b, sonra bakıp karar.
4. Sonraki ABO importunda `spot`, `ray-spot`, `led-serit` yaprakları SPOT/SPOT/LED_STRIP olsun mu? Öneri: evet (tavana sabit, yükseklik değişmez).
5. Işık listesinin başına "tüm lambaları aç/kapat" anahtarı eklensin mi? (Vitrin tasarımında 22 lamba var.)
6. Aynı anda ışık veren lamba sınırı 6 kalsın mı? Öneri: kalsın (8 her materyali yavaşlatır); aşan lambalar yalnızca parlar ve satırda "yalnız parlama" etiketi görünür.
7. Tam yatakların fiyatı yeni `yatak` kategorisinin bandına (10.000-45.000 TL) geçsin mi, yoksa şimdiki fiyatlar (2.550-10.100 TL) kalsın? Öneri: yatak bandına geçsin.

## Owner answers (2026-10-28, binding)
- Q1: Yes. Flush mounts (plafonyer) emit light as PENDANT.
- Q2: Yes. Ceiling-fan lamps are lit, at a lower per-type strength.
- Q3: Agreed. 14b (self-glow) first; the halo (14c) is decided after the owner sees 14b.
- Q4: Yes. spot / ray-spot get SPOT and led-serit gets LED_STRIP.
- Q5: Yes. Add a master on/off switch for all lamps.
- Q6: The limit stays at 6 lit slots. Which lamps get real light is decided automatically; the others only glow, and the list marks them.
- Q7: Yes. Priority is chandeliers/pendants first, then nearest the room centre, and the rule is shown in the panel.
- Seed metadata re-pin (14a combined with CV2-12a beds → `yatak`, bed prices in the `yatak` band): approved as the way to make the live import carry these decisions.
