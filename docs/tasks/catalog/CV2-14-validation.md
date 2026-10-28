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
