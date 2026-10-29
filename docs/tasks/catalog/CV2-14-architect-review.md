# CV2-14 architect review (spec rev 1)

Reviewer: independent architect sub-agent. Date: 2026-10-28. Branch `feature/catalog-v2-next`. Read-only review; nothing committed, no DB write.

Reviewed: `docs/tasks/catalog/CV2-14-fixture-light-visibility.md`, against `packages/catalog-manifest/{data,src}`, `apps/worker/src/catalog-import`,
`packages/scene-engine/src/{lighting,mountRules}.ts`, `apps/web/src/editor/three/{Lights,PlacedItemMesh,Viewport}.tsx`, `StyleSheets.tsx`,
CV2-05b plan and architect review, CV2-05h runbook, and `keyif_catalog` (read-only queries).

## Verdict: APPROVE WITH CHANGES

The diagnosis is correct and the split into 14a/b/c/d is sound. Three things must change before implementation:

1. 14a is incomplete as written. A migration alone never reaches the live import (finding 1), the re-pin chain is larger than the spec lists (finding 2),
   and "seed re-apply" is not a fix path at all (finding 3).
2. 14b has internal contradictions and a geometry error in the bulb/disc proxy (findings 6 to 9).
3. The emissive-from-baseColor approach needs three guards (tint follow, existing emission, models with a `Glow` mesh) (findings 10 to 12).

## Claims verified

| Spec claim | Result |
|---|---|
| 3 `plafonyer` + 2 `tavan-vantilatoru` are `NONE`; seeded (provenance rows exist) | True. All 5 have `catalog_source_products` rows, `ACTIVE`, `content_version = moderated_version = 3`. |
| avize 6 CHANDELIER + 1 PENDANT, `spot` 2, `led-serit` 2 are legacy | True. 5 of the 6 chandeliers are seed (imported); the PENDANT, the 2 spots and 2 led-serit have no provenance. There are zero seed rows in `spot`, `ray-spot`, `led-serit`. |
| `seed-import-defaults.json` has plafonyer/spot/ray-spot/led-serit = NONE and the F13 note | True (sha `b4d34935...5ed0` confirmed with `shasum`). |
| `category_placement_rules.default_fixture` = NONE for all lighting categories | True (9 rows queried). Only the admin placement UI reads it. |
| F13 premise "fixtureType has no other consumer than labels and this rule" is wrong | True. `resolveFixtureLights` (`lighting.ts:285`), `Viewport.tsx:110`, `PlacedItemMesh.tsx:294`, `StyleSheets.tsx:872`, `editor.store.ts:1597,2012` all read it. F13 (`CV2-05b-architect-review.md:250-262`) also said PENDANT is "semantically wrong"; the spec's "PENDANT and NONE behave identically for pinning" is right (`mountRules.ts:25`: only SPOT and LED_STRIP are pinned). |
| `emitsLight` re-clones the model on toggle | True. `PlacedItemMesh.tsx:798` deps are `[gltf.scene, emitsLight, touch]`; `Viewport.tsx:110` derives it from the `on` flag only. |
| Uploaded objects unaffected by a fixtureType change | True. `uploadPlan` holds only `{key, sha256, bytes, contentType}` (`seed-import.ts:846`); `uploadPlanSha256` `8381f047...` and the 1,068-key digest `200bd882...` do not change. |

## Findings

### 14a, data

**1. HIGH. A migration cannot fix the live import; the corrected metadata is mandatory and must land before G-A1.**
`CV2-05h-ops-runbook.md:44-52`: migrations run at step 2 (`infra/deploy.sh`, G-D1), the apply at step 5 (G-A1). A guarded `UPDATE ... WHERE fixture_type='NONE'`
shipped as a Prisma migration finds zero seed rows on live and is spent; step 5 then creates the 5 rows with `NONE` from the pinned metadata. Nothing from
`origin/main` contains the seed yet (`21c4318` is not an ancestor of `origin/main`), so the corrective window is open and cheap: fix defaults, metadata and pins
in one commit before the PR. The migration is then only for databases that already hold the rows (`keyif_catalog` today, `keyif_catalog_e2e`, other dev DBs).
Fix: state this ordering in 14a and keep both (metadata is the live fix, migration is the local fix).
Cross-spec note (not CV2-14): CV2-12a's `20261028150000_catalog_mount_narrowing` moves the five beds and has the same live ineffectiveness ("seed metadata keeps the
original category"). Tell the CV2-12 owner; either regenerate metadata for the bed category too (the same re-pin pass would cover it, see finding 2) or add a
post-apply step to the runbook that re-runs the guarded SQL.

**2. HIGH. The re-pin chain is longer than the spec lists. Exact set, in dependency order:**

1. `packages/catalog-manifest/data/seed-import-defaults.json`: `plafonyer` PENDANT, `tavan-vantilatoru` PENDANT (if Q2 yes), `spot` SPOT, `ray-spot` SPOT, `led-serit` LED_STRIP,
   `note` text. Bump `revision` (`cv2-05b-defaults-1` -> `cv2-14-defaults-2`). The test `seed-import.test.ts:787-790` uses the old revision string as an "embedded marker"
   and must be updated to the new one. The change in `spot`/`ray-spot`/`led-serit` affects no committed row (zero seed rows) but belongs in this single re-pin, since the file is
   re-pinned anyway and the 05f3 bulk plan extends it later.
2. `src/seed-data.ts`: `pnpm --filter @keyif/catalog-manifest seed-data` (generator `scripts/generate-seed-data.mjs`); `seed-data:check` and `seed-import.test.ts:71` must pass.
3. `seed-import.ts:91` `defaultsSha256` (new sha of the file).
4. `data/seed-v2-metadata.json`: 5 records change `fixtureType`; `derivedFrom.defaultsSha256` and `derivedFrom.manifestPartSha256` change (the manifest part hashes the records,
   including `fixtureType`, `seed-import.ts:764`). Regenerate with the importer's `generate` mode (needs the stage bundle, Mac/local only; `cli.ts:217-250`), not by hand.
5. `data/seed-v2-heightmaps.json`: its own `manifestPartSha256` field must equal the metadata's (`loadSeedMetadata`, `metadata_heightmaps_mismatch`), so the heightmaps file changes by
   exactly that one line and its sha changes too. The spec forgot this: BOTH pins change, not only `seedMetadataSha256`.
6. `seed-import.ts:102` and `:104`: `generate` rewrites both marker lines (`pinSeedMetadataSource`). Data and pins must be one commit (comment at `seed-import.ts:66-70`).
7. `src/seed-data.ts` again (it embeds `SEED_METADATA_BYTES` and `SEED_HEIGHTMAPS_BYTES`), so run step 2 after step 4, not before.
8. `apps/worker/src/catalog-import/testing/smoke-fixture.ts`: GENERATED by `apps/worker/scripts/generate-smoke-fixture.ts`, embeds a full copy of the defaults bytes (line 42) and
   `defaultsSha256` (line 66); `smoke.test.ts` fails on drift. Regenerate, do not edit.
9. Tests: `seed-import.test.ts:117-124` (`plafonyer` NONE assertion), `:398-410` (price/fixture golden), plus any worker test that quotes the fixture of a plafonyer record.
10. `pnpm --filter @keyif/catalog-manifest build`. `dist` is gitignored, but the worker and `infra/catalog-import.sh` import the built subpath, so a stale `dist` runs the old pins.

Sanity checks that make this safe: the regenerated metadata diff must be exactly 5 `fixtureType` lines + 2 `derivedFrom` hashes; the heightmaps diff exactly 1 line; `uploadPlanSha256`
must still be `8381f047...` and the key digest `200bd882...`, `records` 267, `objects` 1068, `bytes` 711783057 (a free invariant that proves nothing touched the objects).

"Dist caps": no change needed. `index.*` cap (170,000) is code size and data-free; `seed-import.*` cap is `400_000 + 2 x metadataBytes + 50_000`, computed from the file, and the data grows by about
15 bytes. Note `index.cjs` is already 160,955 of 170,000; unrelated, but do not add code to `catalog-manifest` in this PR.

"05h self-check digests" and runbook: `CV2-05h-ops-runbook.md:191` and `:194` (metadata pin asserted against `git show origin/main:...`), `:247-249` (self-check expected output: defaults,
seed metadata, heightmaps), `:321` (G-A1 quotes the defaults sha). All four change. `uploadPlanSha256` (`:247`) and the key digest (`:193`) stay. `CV2-05h-validation.md` and the 05b-1/05b-3
validation docs are historical evidence: do not rewrite, append a dated addendum with the new shas.
Safest sequence: (a) edit defaults + tests; (b) `generate` metadata and heightmaps (pins rewritten); (c) seed-data; (d) smoke fixture; (e) build; (f) `typecheck`, manifest tests, worker tests (including
`smoke.test.ts`), `self-check`, `smoke` (expect 13 checks true); (g) runbook and addendum in the same commit; (h) `plan` against `keyif_catalog` (expect 267 NOOP, finding 3).

**3. HIGH. "Seed re-apply" does not update `fixture_type`; use a guarded UPDATE.** The importer is create-only: `apply.ts` only `insert`s (lines 342-358), and `planSeedImport` classifies a bound
product as NOOP on `record_sha256` equality (`seed-import.ts:1389-1391`), where `recordSha256` hashes the manifest record, not the defaults (`:752`). So a changed `fixtureType` is invisible to
`plan`: all 267 stay NOOP (and the old metadata also reads NOOP, so the DB can drift from metadata silently). A rollback + re-apply is worse: rollback keeps referenced products and any
saved design references them, so it is partial by construction. Fix: replace "or a seed re-apply" in the spec with a forward migration like 12a's, shaped as follows.

- File `apps/api/prisma/migrations/2026102816xxxx_catalog_fixture_types/migration.sql`, timestamp after the (uncommitted) 12a migration `20261028150000`.
- Frozen product ids (the 5 deterministic uuid5 productIds from the metadata; generate the list from the metadata file with a script and a unit test that asserts the list equals the metadata's
  records whose fixtureType is non-NONE, as `category-mount-narrowing.test.ts` does for 12a), guarded `AND p.fixture_type = 'NONE'` (an admin's own choice is not overwritten) and category slug
  in (`plafonyer`, `tavan-vantilatoru`). A fresh DB matches zero rows: a no-op, idempotent, safe to replay.
- Keep the moderation state truthful. `products_content_touch` bumps `content_version`/`content_updated_at` when `fixture_type` changes (verified in `pg_proc`), which would put 5 reviewed
  seed products back in the post-publication queue. In the same statement set
  `moderated_version = CASE WHEN p.moderated_version = p.content_version THEN p.content_version + 1 ELSE p.moderated_version END`
  (SET expressions see OLD values; the trigger then sets `content_version = OLD + 1`). Do not copy `rollback.ts:372`'s restore trick; here the content really did change.
- Optional `category_placement_rules.default_fixture` for the same categories, with the same state guard (`default_fixture = 'NONE'`), in the same file. Admin metadata only, harmless.
- Add an `--|` inverse in the header comment (12a convention).
- Do not edit the `catalog_import_batches` row (`f3c21fa7...`, metadata digest `f7eed04e...`): it is audit evidence of what was applied. Record the later correction in the validation doc.

Provenance, vendor fingerprint, rollback: none are touched. `vendorFingerprint` hashes only `vendor_profiles` + `users` rows (`apply.ts:169-175`); `catalog_source_*` rows carry
`record_sha256` of the manifest record, which does not change; `rollback`, `deactivate` and `reactivate` select by provenance and ignore `fixture_type`. The only observable effect is that
the batch's stored `metadata_sha256` no longer matches a fresh digest; nothing compares it.
Add one runbook check to step 5 (live verification): `SELECT fixture_type, count(*) ... WHERE category in (...)` for the 5 ids, because `plan`/`verify` cannot detect this drift.

**4. MEDIUM. Behaviour change for saved designs.** Fixture defaults are `on !== false` (`Viewport.tsx:110`, `PlacedItemMesh.tsx:296`), so after 14a every existing design holding a flush mount or fan starts
emitting light without user action, and, because candidates are sorted by type rank (`lighting.ts:300-305`: CHANDELIER 0, PENDANT 1, ..., FLOOR 3, TABLE 4, SCONCE 5), flush mounts now outrank floor and table lamps
for the 6 slots and, on desktop, take one of the 2 shadow slots after chandeliers. In "Renoda Vitrin" (22 fixtures) this shifts which 6 light up. Acceptable, but state it in the spec and screenshot
the Vitrin design before and after. Rank is a separate knob from type; do not add a FLUSH_MOUNT type just for ranking.

**5. LOW. Keep the F13 follow-up alive.** F13 also asked for a category-keyed flush set in `mountRules.ts` (`CEILING_HUNG_CATEGORIES` style) so `plafonyer` and `tavan-vantilatoru` are pinned to the ceiling;
it is still open. Choosing PENDANT is fine only while that rule keys on category slug, not on `fixtureType`. Add one sentence to 14a so nobody "fixes" the flush case later by adding PENDANT to `FLUSH_FIXTURES`
(that would pin real pendants and chandeliers).

Q1 (PENDANT vs FLUSH_MOUNT): agree with PENDANT. A new enum value costs a Prisma migration, an OpenAPI/api-client regeneration, i18n labels in three places (`admin.placement.fixtures.*`, vendor form, proxy mesh admin)
and `FIXTURE_TYPES` in `seed-import.ts:105`, for no behavioural difference. Revisit only if a flush profile needs its own offset/gain.
Q2 (fans): yes for the light, but see finding 12 (blades would glow).
Q4 (`spot`, `ray-spot`, `led-serit`): yes. Side effect to state: SPOT and LED_STRIP are pinned to the ceiling and non-liftable (`mountRules.ts:25`) and a SPOT aims straight down at 50 degrees; for track "ray-spot" heads that is an approximation, fine.

### 14b, emission and proxy

**6. HIGH. The spec contradicts itself on what glows.** `CV2-14...md:67-69`: "the glow derives from the same `resolved` list ... never appears on a fixture that casts nothing", then "Emissive (B) applies to every
fixture that is `on`". And 14d says "the rest only glow". Decide explicitly. Recommendation: emissive for every `on` fixture (cheap, consistent look, no jumpiness when a drag changes the lit set), bulb/disc/halo
(the "light proxies") only for the lit set, and the Lamps list marks which rows actually cast light. Also fix the pre-existing sibling bug while moving emission to an effect: `Viewport.tsx:110` and
`PlacedItemMesh.tsx:767` stop an `on` lamp from casting shadows even when it is outside the 6 slots (it neither lights nor shadows). Feed `castShadow` from the lit set, or accept and document.

**7. HIGH. The proxy position is wrong for most types because the light origin is chosen for illumination, not for where the emitter is.** `FIXTURE_PROFILES` (`lighting.ts:34-70`) places the light 5-6 cm below
the model's bottom (CHANDELIER, PENDANT), 8-12 cm below the top (TABLE, FLOOR lamp: inside the shade), and 12 cm in front of the wall at 0.6 h (SCONCE). Placing a sphere "at `light.position`" therefore gives:
a floating ball under a chandelier or flush mount; an invisible ball inside an opaque lamp shade (no gain over B alone); a ball hovering 12 cm off a sconce that may be shallower than 12 cm. The disc case is worse: the spec says
"4 mm under the fixture" but the only position available from `ResolvedFixtureLight` is 5 cm lower, and the disc size needs `width`/`depth`/`height`, which `ResolvedFixtureLight` (`lighting.ts:258-272`) does not carry.
Fix:
- Restrict the proxy to CEILING-anchored emitters (CHANDELIER, PENDANT/flush, SPOT without a `Glow` mesh). TABLE_LAMP, FLOOR_LAMP and SCONCE rely on emissive (+ optional halo). Do not draw spheres for them.
- Derive pose from the item (`item.position`, the product's `geometricSize`, `anchorType`) rather than from `light.position`; or extend `ResolvedFixtureLight` with `itemPosition`/`size` (pure engine change, unit-testable).
  Disc: centre `(x, item.position.y - 0.004, z)`, radius `0.4 x min(w,d)`, only when `height <= 0.3`. Sphere for a hung chandelier: at the model bottom, not 6 cm below.
- Skip the proxy when the loaded GLB already has a `Glow` mesh (legacy SPOT/LED_STRIP generators): either `Model` reports `hasGlow` into a small store/ref map, or the proxy is keyed to "no `Glow` found".
  Otherwise a legacy spot shows a bulb plus its own glow.
- Verify with ABO origin conventions: CV2 selection excluded some ceiling fixtures because the ceiling origin is "unattested" (`fixture-policy.ts`, `ceiling_origin_unattested`). If any ABO ceiling GLB is not bottom-origin the proxy
  position is wrong by its whole height. Use the dimension-checked seed fixtures in the screenshot test, including a tall chandelier.

**8. MEDIUM. Pin tests to the evening preset, not both.** The canvas uses R3F's default ACES filmic tone mapping (`Viewport.tsx:173`, no `toneMapping` override). A white drum shade already reads near saturation under
hemisphere 0.9 + sun 1; adding `0.35 x texel` moves it little after ACES, so "mean luminance of the fixture rises when on in both presets" (spec section 5) will be flaky or false in the day preset, and SwiftShader luminance is not a
real-GPU proxy. Assert material uniforms (`emissiveIntensity` 0 / k, `emissiveMap` set) in unit tests, and luminance deltas only in the evening preset on a mid-tone fixture; keep day-preset screenshots as manual evidence.
`MeshBasicMaterial` with `toneMapped: false` for the proxy is right.

**9. MEDIUM. Re-clone on toggle: the proposed fix is right; specify it.** Today a toggle rebuilds the clone (`PlacedItemMesh.tsx:748-798`), disposes the old owned materials, re-runs `useRecessMasks` for the new
target (reinstall of the onBeforeCompile hooks, `:181-200`), fires `requestLampShadowRefresh`, and aborts a running tint transition (`initialized.current !== model.scene` makes the next tint immediate).
Fix: drop `emitsLight` from the `useMemo` deps; at clone time record `{mesh, material, isGlow, hadEmission}` in `model`; apply `castShadow`, `emissiveIntensity` and emissive colour in a `useLayoutEffect` keyed on
`[model, emission]`; call `requestLampShadowRefresh()` from that effect only when the shadow flag changed. Pass a memoised `emission = {on, color, strength}` prop (not three separate `Viewport` props) so unrelated
scene changes do not re-run the effect. Strength should include the item's brightness override (clamped), otherwise the brightness slider changes the cast light but not the body.

**10. MEDIUM. `emissiveMap = map` interacts with variant tints.** Tints write `material.color` per frame (`:813-835`); the standard shader computes diffuse as `color x map` but emissive as `emissive x emissiveMap`. With
`emissive = lightColour` and `emissiveMap = map`, a COLOUR variant (vendor products have them; the 267 seed products have none) changes the lit surface but the glow keeps the original texture colour. Cheap fix: keep
`emissive = material.color x lightColour` and update it in the same `useFrame` tint loop (and in the immediate branch) when emission is on; the cost is one Color multiply per tinted material per frame during a 300 ms transition only.

**11. MEDIUM. Guard authored emission.** A bulk ABO import (about 7,500 models) will contain GLBs with their own `emissiveFactor`/`emissiveTexture` (and KHR_materials_emissive_strength). The audit covered 7 GLBs. Rule: if a
material already has `emissiveMap` or a non-black `emissive`, do not overwrite it; scale its intensity by on/off only. Transparent (BLEND) shades need no special case: emissive is added to `outgoingLight` and the alpha still applies;
just include one glass-globe fixture in the screenshot set.

**12. MEDIUM. Skip B on models that have a `Glow` mesh, and warn about whole-texture glow.** The generated SPOT GLB has `Housing` + `Glow`; "emissive = color if no map" would make `Housing` glow at k. Apply B only when
no mesh in the model is named `Glow`. Second, `emissiveMap = baseColor` masks dark vs light, not part vs part: a light-finish chandelier, a white sconce back plate, the wooden blades of a ceiling fan or a floor-lamp stem
glow as much as the shade. At k = 0.35 this is plausible for lamps with a fabric shade but wrong for fans and mixed-finish fixtures. Include a fan, a brass chandelier and a white sconce in the owner screenshot set before
accepting k, and keep an escape hatch (per-type strength in `FIXTURE_PROFILES`, e.g. `glow: number`, default 0.35, fans lower) rather than a second table (the spec's own risk, section 6).

**13. LOW. Cost and compatibility, verified.**
- Mobile GPU: one extra sampler of an already-bound texture per lamp material. Sampler budget on touch: map + emissiveMap + 1 point shadow + 1 spot shadow + 1 directional shadow = 5 of the 16 guaranteed
  fragment units; desktop 2+2+1+2 = 7. Fine. The real cost is one extra program variant (`USE_EMISSIVEMAP`) for lamp materials: one compile stall of about 100-300 ms on the first lamp, once per session; no warm-up needed.
  Not zero-cost when off: the sampler is still read at intensity 0, still negligible.
- Always assign `emissiveMap` at clone time (before first render) so the toggle never sets `needsUpdate`; the spec says this and it is right. Do it before `useRecessMasks` installs hooks.
- Texture reuse: `emissiveMap` and `map` share one `Texture`, so colour space (sRGB from the glTF loader), `channel` and KHR_texture_transform match (three keeps a per-map transform uniform since r151; the repo is on 0.186).
  Material disposal does not dispose textures, so the owned-material cleanup is safe.
- e2b6c5c (`editorMetalness`, `PlacedItemMesh.tsx:783`): independent. It runs on clone before emission, and emissive is added after the lighting equation, so metalness 0 vs 1 does not change B. With metalness kept at 1 (metalnessMap present) the
  base stays dark under no environment map and B is what makes the fixture readable; keep a regression in `editorMaterial.test.ts` only as the spec says.
- Recess cloning (`useRecessMasks`): emission fields are independent of the `onBeforeCompile` hooks; the existing `hasOwnProperty` carry-over (`:778-781`) needs no change. Lamps are not recess hosts; a SPOT recessed guest is
  the only overlap and is covered by finding 12.

### 14c / 14d

**14. LOW. 14c scope is right (optional, after owner sees A+B).** Add `depthTest: true` (halo hidden behind walls and furniture), `depthWrite: false`, `toneMapped: false`, and exclude the proxy and halo from the lamps'
shadow passes and from raycasting. Same lit-set rule as finding 6. The suggested day-preset suppression threshold (sun > 0.6) is a good guard; keep it.

**15. MEDIUM. The "N of M lamps cast light" hint alone is not enough; add a per-row marker.** The Lamps list (`StyleSheets.tsx:872-890`) already computes `resolved` and a `shadowCasters` set but treats the
tier as 'desktop'. Slot count is 6 on both tiers (`lightBudget`), so the lit set is tier-independent and the count is accurate. A count tells the user something is dropped, not which. Add a "glow only" badge on rows not in `resolved`,
keep the shadow-caster marker, and bring the same marker into the selection toolbar's bulb button (it currently shows "on" for a lamp that casts nothing). The lit set is also unstable under edits (rank, then distance to room
centre, `lighting.ts:300-310`): moving one lamp can switch another off. One sentence in the hint ("lamps nearest the room centre and chandeliers first") prevents bug reports.
Q5 master switch: fine, one undo step; low priority. Q6 raising slots to 8: do not. `Lights.tsx` mounts a point light and a spot light per slot permanently, so every fragment shader loops over 6 + 6 lights; two more slots add four lights
to every material on every device. Keep 6, measure first if the owner insists.

## Other notes

- Spec section 4 evidence (screenshots under the scratchpad) was not re-run; I verified code paths and data only.
- The spec's working-tree overlap claim (section 6) holds for `PlacedItemMesh.tsx`/`Lights.tsx`, but `Viewport.tsx:110` and `StyleSheets.tsx` are also touched (findings 6 and 15), and the `i18n` JSON files are
  already modified in the working tree by CV2-12: merge carefully.
- `apps/api/prisma/seed/category-placement-v1.json` seeds `default_fixture`; if the optional rule update is done, change the seed too or fresh DBs diverge from migrated ones.

## Recommended order

1. 14a as one commit: defaults + tests, regenerated metadata and heightmaps with both pins, seed-data, smoke fixture, build, runbook edits, addendum, and the guarded migration for existing DBs. Gate: the invariants in finding 2.
   Local DB: apply the migration to `keyif_catalog` only, then `plan` (expect 267 NOOP) and a DB query for the 5 ids.
2. 14b-core: emission effect with no re-clone, tint follow, authored-emission and `Glow` guards, evening-preset test. Owner screenshots (flush mount, chandelier, fan, sconce, floor lamp).
3. 14b-proxy (ceiling types only) and 14c only if the owner still wants them; then 14d (badge + hint; master switch optional).
