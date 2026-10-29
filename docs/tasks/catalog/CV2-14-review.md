# CV2-14b / CV2-14d review (fixture self-glow, bulb proxy, lit-set badge, toolbar marker, master switch)

Reviewer: independent code and web-rendering review. Date: 2026-10-28. Branch `feature/catalog-v2-next`, uncommitted tree.
Review only: no file edited except this one, no commit, no server/tmux/DB touched. CV2-12 and B5/B7 hunks were not reviewed.

Read: spec rev 2 incl. "Owner answers" and the section 7 table, `CV2-14-architect-review.md`, `CV2-14-validation.md`, the diffs of
`lighting.ts` (+test), `PlacedItemMesh.tsx`, `Viewport.tsx`, `Lights.tsx`, `StyleSheets.tsx`, both i18n files, the new files
`fixtureEmission.ts`, `fixtureLights.ts`, `fixtureGlow.test.tsx`, `editor.cv214.test.ts`, `e2e/fixture-glow.spec.ts`, `setAllFixturesOn` in
`editor.store.ts`, and the PNGs in `.../scratchpad/shots-14/` (evening-on, elevation wall0 and wall2, toolbar lit/glow, panel at 390 px and desktop, day-on).

Cheap checks run by me: `apps/web` `pnpm typecheck` clean; `packages/scene-engine` `pnpm typecheck` clean; vitest `fixtureGlow.test.tsx` +
`editor.cv214.test.ts` 12/12 pass; `lighting.test.ts` 19/19 pass. I did not re-run the e2e.

## Verdict: CHANGES REQUIRED (small)

The material work is sound and well tested. One owner-visible rendering defect (finding 1) and one text/engine mismatch the owner explicitly asked
to be correct (finding 2) should be fixed before this is committed; finding 3 is a one-line accessibility fix. Everything else is low or nit.

## What is right (verified, not assumed)

- **Clone ownership.** Every write goes to a per-instance clone: `prepareFixturePart(mesh, next, ...)` is called with the result of
  `material.clone()` (`PlacedItemMesh.tsx:871`), never with the cached GLTF material. A material without `clone` yields `next === undefined`,
  becomes a part with `material: null, inert: true` and is never touched (`fixtureEmission.ts:58-60`). `emissiveMap = map` is assigned on the clone
  before `useRecessMasks` installs its hooks, so the recess `onBeforeCompile` carry-over (`hasOwnProperty`) is unaffected.
- **Disposal.** The existing `model.owned.forEach(dispose)` effect covers the clones. `emissiveMap` and `map` share one `Texture`; `Material.dispose`
  does not dispose textures, so no double free and no leak. Emissive state lives only on the disposed clones, so nothing needs restoring on unmount.
  The proxy geometry/material are R3F JSX children and are released on unmount.
- **No re-clone, no recompile.** `Model`'s `useMemo` deps are `[gltf.scene, fixture, touch]`. The toggle runs only `applyFixtureEmission` (uniform
  writes). The test asserts the same mesh and material objects and an unchanged `material.version` across off/on/off.
- **Tint.** `syncEmissiveTint` runs in the immediate branch and in every transition frame; the emission layout effect is declared after the tint
  effect, so a fresh clone's emissive colour is built from its final tint. The `emissionRef` is updated in that later effect, and
  `applyFixtureEmission` re-syncs, so the stale-ref window on a re-clone closes within the same commit. COLOUR variants glow in their colour (tested).
- **Authored emission** is detected on the clone (`emissiveMap` or non-black `emissive`), left alone, and only its intensity is switched, restoring
  `authoredIntensity` when on (tested, incl. 2 -> 0 -> 2).
- **Glow models** are inert for the map glow, keep the 1/0 convention on the `Glow` mesh, and get no proxy (`modelHasGlow === false` is required
  for the proxy, so `null` while loading also yields none).
- **`castShadow = !lit`** and `shadowChanged` are correct, including multi-material meshes (the second part sees the already flipped flag) and parts
  with a null material (the shadow flag is handled before the material check). `requestLampShadowRefresh()` fires only on a real flip.
- **Master switch.** One `commit`, no history entry when nothing changes, keeps brightness/colour/angle via `...current`, ignores non-fixtures.
  The undo test walks two steps in each direction.
- **Engine.** `glow` per type, the category override can only lower a type's glow, `fixtureEmission` clamps to 0..1, `litFixtureIds` reuses
  `resolveFixtureLights` so the viewport, list and toolbar share one source. `INTERIOR_SLOTS` stays 6.
- **390 px layout** (`evening-panel-390.png`, `evening-panel-badge-390.png`): master row, hint, badge and 44 px switch all fit, no horizontal
  overflow, the badge sits under a truncated name without shifting the switch. Badge contrast is about 6:1 (ink-700 on ink-200).

## Findings

### 1. HIGH (owner-visible): the bulb proxy of an open-frame chandelier is a big opaque white ball next to its own bulb
`apps/web/src/editor/three/fixtureEmission.ts:145-146` (`clampNumber(0.3 * base, 0.02, 0.07)`, `offsetY: radius`), used by
`PlacedItemMesh.tsx:759` (`FixtureBulb`).

For any chandelier or pendant whose smaller footprint side is at least 23 cm the radius is the cap, 7 cm, so the proxy is a 14 cm flat-white,
unlit, tone-mapping-free sphere centred 7 cm above the model's lowest point. On the "Industrial Open Rectangle Frame Chandelier" (`evening-elevation-wall0.png`,
`evening-elevation-wall2.png`) it is about half the cage width, sits across the cage's bottom rail, and is larger than and overlaps the model's own filament bulb.
The glass-globe chandelier gets the same flat cream ball in front of its hub. The proxy exists to say "this lights the room" for models that show no
light source, but the ABO lamps that most need it are the ones with a visible bulb; an unlit opaque sphere cannot be correct for both. The validation doc
already flags this as a taste question; it is a defect: the model is not recognisable as the product the vendor sells while lit.

Fix, in order of preference:
1. Do not emit the `bulb` kind at all for now. Keep the `disc` for flush (`height <= 0.3`), which the screenshots show reading correctly, and let hung
   fixtures rely on the emissive glow, with the 14c halo (additive, depth-tested, no opaque body) as the proper answer if the owner wants more.
   Concretely `fixtureProxyShape` returns `null` for `height > 0.3` and `bulbShape` is null then; update the two bulb assertions in
   `fixtureGlow.test.tsx` ("a bulb / disc proxy exists only for ...").
2. If a hung proxy is kept, size it from the item and make it small: `radius = clamp(0.08 * min(w, d), 0.012, 0.03)` (a 25-40 cm cage gives 2-3 cm, below a
   real bulb), centre it at `offsetY = radius` only for categories that are known to have no modelled bulb (an opt-in category set next to
   `FIXTURE_GLOW_BY_CATEGORY`, e.g. a `proxy: 'disc' | 'bulb' | 'none'` per category with default `none` for `avize-sarkit`), because "skip when the model
   has visible bulb geometry" cannot be detected on single-mesh ABO GLBs.
3. Either way, scale the proxy colour by the item's brightness override (see finding 5).

### 2. MEDIUM: the priority sentence does not describe the engine ranking
`apps/web/src/i18n/locales/{en,tr}.json:2611` (`lampPriorityHint`), shown at `StyleSheets.tsx:1093-1095`; ranking in `lighting.ts:352-362`.

The text says "chandeliers and pendants first, then the lamps nearest the room centre". The engine sorts by `shadowRank` first, then distance:
CHANDELIER 0, PENDANT 1, SPOT 2, FLOOR_LAMP 3, TABLE_LAMP 4, SCONCE 5, LED_STRIP 6, with the legacy `fixtureItemId` lamp ahead of all. Consequences the
sentence hides: spots outrank every lamp; a floor lamp in the far corner beats a table lamp next to the room centre; sconces and LED strips only light when
fewer than 6 higher-ranked fixtures exist; chandeliers beat pendants and flush mounts. Distance is measured from the light position, not the item. The
owner (Q7) asked that the rule be shown in the panel, so a wrong rule is a product bug, not copy polish. The implementer noted the simplification in the
validation doc but shipped it in the UI.

Fix, either: (a) reword to the real order, "Chandeliers first, then pendants and ceiling lights, spots, floor lamps, table lamps and wall lamps; within a
kind, the nearest to the room centre lights first" (and the Turkish equivalent); or (b) flatten `shadowRank` for FLOOR/TABLE/SCONCE so distance really
decides, with an updated engine test. Add a unit test that pins the order so text and engine cannot drift (see finding 8). Also:
- `total` is passed to `t(...)` at `StyleSheets.tsx:1094` but the string never uses it. The spec wanted "6 of N lamps cast light"; either use it
  ("6 of 11 lamps cast light ...") or drop the argument.
- The sentence is shown even when the room has 2 lamps and nothing is dropped. Show it only when `fixtures.length > INTERIOR_SLOTS` (or when at least
  one badge is visible).
- Use `lightBudget('desktop').interiorSlots` (already computed in that component) instead of `INTERIOR_SLOTS` so the number and the badges share one source.

### 3. MEDIUM (accessibility): `aria-checked="mixed"` is invalid on `role="switch"`
`StyleSheets.tsx:1078`. The ARIA switch role supports only true/false; `mixed` is for checkbox-type roles. Assistive tech may ignore or mis-announce it.
Fix: keep `role="switch"` with `aria-checked={allOn}` and carry the partial state in the accessible name or a description, e.g. `aria-describedby`
pointing to a visually present "3/5 on" text (the visible button text already shows `3/5`), or make the control a plain button with `aria-pressed`
(`aria-pressed="mixed"` is valid on toggle buttons). Note that a click in the mixed state turns every lamp on (never off); that is a reasonable
convention but say so in the validation notes.

### 4. LOW: the toolbar marker is too small to carry the three states for sighted users
`PlacedItemMesh.tsx:434-435`. The "lit" state is a solid 8 px amber dot (readable, `evening-toolbar-lit.png`); the "glow only" state is a 1 px dashed
border on an 8 px white dot, which renders as a faint ring (`evening-toolbar-glow.png`) and is effectively indistinguishable from nothing at 32 px button size.
The accessible name (`Işığı aç/kapat: sadece parlıyor`) and the `title` tooltip are correct and the marker is correctly `aria-hidden`, so
screen-reader users are fine; the issue is purely visual and the spec's point of the marker was that the bulb "says on for a lamp that casts nothing".
Fix: use a different, larger glyph per state instead of dot style, for instance `Lightbulb` filled amber for lit, `Lightbulb` outlined/half-tone for glow only
(or a small "glow" sparkle), `LightbulbOff` for off, and keep `data-light-state`. Check at 32 px and at the 44 px `large` size. Also consider a one-time
`title` on touch (no hover) or showing the state in the toolbar's existing hint area.

### 5. LOW: the proxy ignores the brightness override
`PlacedItemMesh.tsx:759-777`. The `FixtureBulb` colour is the light colour at full strength regardless of `glowStrength`. A lamp set to 0 % (slider min)
still counts as lit, keeps its proxy at full white and takes a slot (the slot part is pre-existing). Scale the colour by `clamp(intensity, 0, 1)` or hide
the proxy at intensity 0. `emission.strength` already carries the brightness (glow x override), so a `proxyOpacity = min(1, strength / profile.glow)`
or passing the raw override as a primitive prop is cheap.

### 6. LOW: `ResolvedFixtureLight.itemPosition` and `size` are dead code
`lighting.ts:318,378-379` (+ the engine test that asserts them). The web proxy derives its pose from `geometricSize(props.product)` at
`PlacedItemMesh.tsx:102`, and nothing reads `itemPosition`/`size` (grep: only `lighting.ts` mentions `itemPosition`). Either use them (and drop the second
`geometricSize` call) or remove the fields and the test. If kept, a short comment on why the two sources agree.

### 7. LOW: the lit set is recomputed four times per scene change, and the tier is hard-coded
`Viewport.tsx:61`, `PlacedItemMesh.tsx:332` (toolbar), `StyleSheets.tsx` (own `resolveFixtureLights`), and `Lights.tsx` (own). Each calls `fixtureDimsOf(products)`
(a `geometricSize` per product) and a sort, keyed on `scene`, so every drag frame that touches the scene pays it up to three extra times. It is small
(tens of items) but trivial to share: expose one memoised selector (for example a `useResolvedFixtureLights(tier)` used by `Lights`, the list and the
toolbar, with `litIds` derived from it), or compute the lit set once in `Viewport` and pass it down. `useLitFixtureIds` also defaults `tier = 'desktop'`
(`fixtureLights.ts:38`): correct today because slots are 6 on both tiers (unit-tested), but it is an unstated coupling; pass `deviceTier()` or document
the invariant in the hook.

### 8. LOW: test gaps
- No assertion that the **cached GLTF is untouched**. Add: after mount, `cache.get(url).scene.children[0].material.emissiveMap` is `null`,
  `emissiveIntensity` unchanged, `version` unchanged, and `material !== clone`. This is the one ownership property the review focus lists that has no direct test.
- No test that **unmount disposes** the clones (spy on `dispose`) and that the proxy does not leak a stale mesh after the lit set changes
  (proxy test checks add/remove only through the on/off path, not through a lit-set change caused by another lamp).
- `castShadow = !lit` is tested for a static 8-lamp set only. Add the dynamic case: switch one lit lamp off and assert a previously glow-only lamp now
  has `castShadow === false`, and that `requestLampShadowRefresh` was called once (spy on `lampShadows`).
- `lighting.test.ts` "litFixtureIds ..." asserts only the **count** of lit floor lamps (`toHaveLength(4)`, line 462), not which ones. Assert the ids
  (the four nearest the room centre) and add one test that pins the full rank order (CHANDELIER, PENDANT, SPOT, FLOOR, TABLE, SCONCE, LED_STRIP, legacy
  item first) so the UI sentence in finding 2 has a test behind it.
- Weak assertion: `emissive.r >= emissive.b` for 2700 K (fixtureGlow.test.tsx, colour-temperature test); compare against `kelvinToHex(2700)` instead.
- `ceiling fans glow less than shades` duplicates an engine test inside a web file and exercises no component; drop or turn it into a mounted
  `tavan-vantilatoru` product check.
- **E2E**: it is a useful smoke, but it hard-codes seed product UUIDs and a fixed pixel region (`shade = {x: 468, y: 366, ...}` at line 179) tied to the
  1280x720 camera, uses `waitForTimeout(6000)` (line 109) instead of a render-ready signal, and leaves throwaway users in whichever DB the dev stack
  points at (the validation notes confirm `glow-*@test.local` rows remain; there is no account deletion). Add `test.skip` when the seed product is not
  returned by `/products/batch`, and prefer a store/DOM signal for "GLBs loaded". The day-preset test asserts nothing by design; fine as evidence.

### 9. LOW (behaviour note): glow-only lamps now cast shadows
`PlacedItemMesh.tsx:851` + `applyFixtureEmission`. Previously every `on` fixture had `castShadow = false`; now only lit ones do (the architect's
"sibling bug", intended). In a Vitrin-like design with 22 lamps, 16 more meshes join the shadow passes of the two shadow-casting lights (on desktop the
cube maps are redrawn every frame, 6 faces each). It is the physically right result, but it is a rendering cost change the validation doc does not
mention. Measure once on the Vitrin design (frame time or draw calls in the shadow pass) before the PR, and record the number.

### 10. NIT: `Glow` mesh on a non-fixture product is no longer dimmed
`PlacedItemMesh.tsx:869-871`: `parts` is only built when `fixture` is true, so a GLB with a `Glow` mesh on a `fixtureType NONE` product used to get
`emissiveIntensity = 0` (since `emitsLight` was false) and now keeps its authored value, i.e. it glows permanently. Zero seed rows are affected
today (the spot/ray-spot/led-serit leaves are empty and 14a pins them), but the old behaviour was the safer one. Either build `parts` for any model with
a `Glow` mesh (treated as off when `fixture` is false) or note the change.

### 11. NIT: smaller points
- `StyleSheets.tsx` hint colour `text-ink-500` (#7d746a) on the sheet background is about 4.1:1 at 12 px, just under 4.5:1. The same class is used
  elsewhere in the sheet, so this is consistency, not a regression.
- The master switch visible name is "Tüm lambalar" and its `aria-label` is "Tüm lambaları aç/kapat"; the per-row switches already use the same label
  pattern, so it is consistent, but WCAG 2.5.3 (label in name) is only met because the visible text "Açık/Kapalı/3/5" is a state, not a label. Fine.
- `lightState.glow` and `glowOnly` are the same string in both locales; reuse one key.
- `setAllFixturesOn` rewrites the `fixtures` array order (touched entries move to the end). Harmless, but it makes scene diffs noisy; map in place instead.
- Spec order: the proxy pose should be verified against a tall dimension-checked chandelier (spec 14b "verify ceiling origin"). The e2e chandelier is the
  only data point and its proxy sits at the model bottom in the screenshots; no tall (>1 m) fixture was shown. Add one before 14c.

## Daylight and tuning (information only)

`day-on.png` confirms the validation note: in the day preset the flush drum, shades and brass domes brighten slightly but a lit and an unlit room are
hard to tell apart, and the dark cage chandelier does not glow at all. That is the documented limit of approach B plus per-type strengths
(0.4/0.35/0.3, fans 0.12); it is why the proxy question (finding 1) matters and why the 14c halo is still open. Not a defect of this change.

## Summary table

| # | Severity | Where | One-line fix |
|---|---|---|---|
| 1 | HIGH | `fixtureEmission.ts:145`, `PlacedItemMesh.tsx:759` | Drop the hung `bulb` proxy (keep the flush disc), or shrink to 2-3 cm and opt-in by category |
| 2 | MEDIUM | `en/tr.json:2611`, `StyleSheets.tsx:1093`, `lighting.ts:352` | Reword to the real rank order (or flatten the ranks), pin with a test, use `total`, show only when lamps are dropped |
| 3 | MEDIUM | `StyleSheets.tsx:1078` | No `aria-checked="mixed"` on a switch |
| 4 | LOW | `PlacedItemMesh.tsx:434` | Distinct glyph per state instead of a 1 px dashed dot |
| 5 | LOW | `PlacedItemMesh.tsx:759` | Scale or hide the proxy with brightness |
| 6 | LOW | `lighting.ts:318,378` | Use or remove `itemPosition`/`size` |
| 7 | LOW | `Viewport.tsx:61`, `PlacedItemMesh.tsx:332`, `fixtureLights.ts:38` | One shared lit-set computation, explicit tier |
| 8 | LOW | tests and e2e | Add cached-GLTF-untouched, dispose, dynamic shadow, rank-order tests; harden e2e |
| 9 | LOW | `PlacedItemMesh.tsx:851` | Measure the extra shadow casters on Vitrin |
| 10 | NIT | `PlacedItemMesh.tsx:869` | Keep `Glow` meshes off on non-fixtures |
| 11 | NIT | various | Contrast, duplicate string, array order, tall-chandelier check |

## Verification (round 2, 2026-10-28)

Re-read the changed code (`fixtureEmission.ts`, `fixtureLights.ts`, `Lights.tsx`, `StyleSheets.tsx` hunks, `PlacedItemMesh.tsx` disc/toolbar/shadow hunks, i18n hint)
against `CV2-14-validation.md` rev 2. Read-only; I did not re-run the e2e or inspect every shots-14b PNG pixel by pixel.

Checks I ran: `apps/web` typecheck clean; `scene-engine` typecheck clean; full `apps/web` vitest 65 files / 676 tests pass; `scene-engine` vitest 27 files / 471 tests pass.
`MountSwitch.test.tsx`: 13/13 pass, both in the full run and alone. I could not reproduce the earlier MountSwitch failures. The lighting work touches neither the file
nor its subject (the only `MountSwitch` files in the diff are the CV2-12 hunks), so they were most likely stale `scene-engine/dist` (the implementer rebuilt it) or a
concurrent edit by another agent; if they recur, capture the failing assertion.

| Review # | Status |
|---|---|
| 1 hung bulb sphere | Fixed: `fixtureProxyShape` returns null for height > 0.3; only the flush disc remains. |
| 2 priority sentence | Fixed: sentence now lists the engine order (legacy priority lamp, chandelier, pendant/ceiling, spot, floor, table, wall, LED strip, then nearest the centre), uses `total`, shows only when a lamp is dropped, uses `lightBudget(tier).interiorSlots`; pinned by an engine order test. |
| 3 aria mixed on switch | Fixed: toggle button with `aria-pressed` true/mixed/false (valid); mixed press turns all on, documented. |
| 4 toolbar marker | Fixed: one glyph per state, `data-light-state`, label with state. |
| 5 proxy vs brightness | Fixed: disc colour scaled by brightness, hidden at 0. |
| 6 dead fields | Fixed: removed. |
| 7 four-fold computation, tier | Fixed: single-entry reference-keyed cache `resolveLights`, shared by Lights, Viewport, toolbar and list; real device tier (desktop fallback without `matchMedia`). The module-level cache holds one stale scene reference at most; acceptable. |
| 8 tests/e2e | Fixed: cached-GLTF-untouched, dispose once, dynamic lit set by id, exact ids, order pin, `kelvinToHex` comparison; e2e uses category lookup with `test.skip`, no UUIDs, no pixel region, no fixed wait, one reused account. |
| 9 shadow cost | Measured, see below. |
| 10 Glow on NONE | Fixed (`fixture \|\| isGlow` builds the part; stays dark). |

### Shadow rule deviation: `castShadow = !on` instead of `!lit` -- ACCEPTABLE

- It is exactly the pre-change behaviour (`mesh.castShadow = !emitsLight`, `emitsLight` = on), so this change adds no shadow-pass cost and no behaviour change; the spec's
  `!lit` was a "sibling bug" fix the architect offered as an option ("feed from the lit set, or accept and document"), not an owner requirement.
- The measurement is sound for the decision: 9 extra casters in two cube-map lights, +45 % median frame time over 3 alternating rounds (223-245 ms vs 164 ms, software GL).
  SwiftShader is not a GPU proxy, but the ratio and the mechanism (cube maps redrawn every frame on desktop) are real, and phones are the more constrained target.
- Visible cost of the choice: a glow-only lamp casts no shadow though it casts no light either, so nothing is physically wrong in the image; the list and toolbar still say
  "glow only". The cheap middle ground (glow-only lamps cast shadow only on non-touch, or only when the room has at most N lamps) is not worth the complexity now.
- Code is consistent: `applyFixtureEmission(parts, emission)` flips `castShadow` on `emission.on` only, refreshes the static lamp shadow maps only on a real flip, and
  the proxy boxes use `!emits`. Nits (non-blocking): the `fixtureProps` doc comment still says "lit (a real light slot: no own shadow)"; `lit` now only drives the disc, so
  reword it; and add one line to the spec (section 3, 14b) recording the deviation so rev 2 is not read as `!lit`.

### Verdict: APPROVE

No blocker remains. Open items are the two comment/spec nits above and the previously listed not-done nits (array order in `setAllFixturesOn`, hint contrast 4.1:1, tall
chandelier origin for 14c). 14a is still outside this change, so flush mounts and fans stay invisible to the editor until the data re-pin lands.
