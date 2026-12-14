# S7-07d — Plain lamps before a bake (lighting is shown only in the bake)

Status: draft spec. Needs an architect review before implementation. Owner decision 2026-12-14 (Ulaş).
Parent: `S7-07-walkthrough-quality-plan.md`. Builds on S7-07a (baked camera, fixture glow gain), S7-07b (probe) and S7-07c
(night share, glow gain `min(4, share/e)/share`). None of them is deployed yet (branch `claude/relaxed-fermi-ykmoll`).

## 1. Owner decision (2026-12-14)

Lighting is shown only in the bake.

- **Before a bake is applied**, a switched-on lamp must not glow. That means no glowing bulb or body (the "balls") and no
  light disc or rectangle under a flush fixture. It looks exactly like the same lamp switched off: the same colour and texture.
- **When a bake is applied**, the glow comes back as it is today, with the S7-07a/07c glow gain.
- There is no replacement indicator: no icon and no ring.
- Rejected: pre-bake preview lights, auto-bake and fake light pools.

## 2. Today (verified 2026-12-14)

### 2.1 What makes a lamp look lit in the live view

The live view has no lamp light objects since S1-03b. The rig is hemisphere + ambient + one directional key light
(`three/Lights.tsx`; asserted in `Lights.fixtures.test.tsx`). A lit lamp is therefore only a look, made of these surfaces:

| # | Surface | Where it is driven | Today's trigger |
|---|---|---|---|
| G1 | Generated `Glow` mesh (SPOT / LED_STRIP models): intensity 1/0 | `fixtureEmission.applyFixtureEmission` → `writeGlow` | `emission.on` |
| G2 | Authored emissive part: only its intensity is switched (`authoredIntensity`/0) | same | `emission.on` |
| G3 | Map glow (ABO lamps): `emissiveMap = map` once (`prepareFixturePart`), intensity `emission.strength`/0 | same | `emission.on` |
| G4 | Flush proxy disc/rect (`fixtureProxyShape`, `FixtureDisc` in `PlacedItemMesh.tsx` ~771): unlit, `toneMapped=false`, always mounted, `colorWrite={brightness>0}`, tag `{}` on / `renderExclude('glow-halo')` off | `PlacedItemMesh` `brightness = on ? glowBrightness : 0` | `emission.on` |
| G5 | Halos: one additive `InstancedMesh` of camera-facing quads (`FixtureHalos.tsx`, `haloSources`), `toneMapped=false`, always mounted, tagged `glow-halo` | scene data | `fixtureOn` |
| L1 | LED strip emissive 2.2/0: wall + recess strips (`WallTreatmentZone`, `userData.ledStrip`) and storage `interior.led` strips (`StorageItemMesh` `materials.led`, **untagged**) | `ledLook.setLedOn` | `builtInLedOn(lighting)` ("Gizli LED") |
| L2 | Wall LED wash: additive `toneMapped=false` quads (`userData.ledWash`), mounted only while the switch is on; opacity × `overlayScale` | `WallTreatmentZone`, `setLedWashScale` | `builtInLedOn` |
| L3 | Storage carcass LED glow (shader uniform `uGlowStrength`) | `ledGlow.setLedGlow` | `builtInLedOn` |
| L4 | Wall LED diffuser face: `visible=false` live, `renderTag('keep', {ledDiffuser:true})`, mounted only while the switch is on. Used only by Render and the bake | `WallTreatmentZone` | `builtInLedOn` |

These are not lamp glow and are not changed: the storage interior lift (`storageInteriorLight.applyInteriorLift`, a
legibility aid for opened cabinets, see D3), the window night sky card, the skylight sky card, selection highlights and
UI lines.

`applyFixtureEmission` also sets `castShadow = !on && !shadowless`. CV2-14 measured the cost: glow-only casters in two
cube-map lamp lights cost +45 % frame time. Those lamp lights were removed in S1-03b. Today the only caster light is the key
light, and it has `castShadow={!lightmapApplied}`.

### 2.2 The "bake applied" signal

`useBakeStore.lightmapApplied` (`bake/bake.store.ts:111`).

- It is set to true in `BakeLightmapLayer.tsx:169`, after `createBakeBinding(...)` and the first `handle.sync(scene)`.
- It is set to false when there is no active bake (stale, none or design switch), when the textures fail to load, on cleanup,
  and by the store reset (line 236).

Readers today:
- `Lights.tsx`: display rig ×0.08/0.15 and no key shadow.
- `BakedCamera.tsx`: `active = applied && e !== null && perspective`.
- `RenderView.tsx`: `hasBakedLightmap`.

A stale bake is never applied. `bakeFreshnessOf` returns `'stale'` only when `activeBake === null`. The bake signature
includes all lighting fields: per-fixture `on` overrides, the default-spots switch and `builtInLedOn`
(`scene-engine/bakeSignature.ts`). So switching a lamp after a bake makes it stale, the lightmap is removed, and the lamps
are plain until a rebake. If undo returns to a cached signature, the bake is applied again.

### 2.3 Who classifies emitters, and by what

| Site | Rule | Reads |
|---|---|---|
| `bakeReceivers.isEmissiveGlowMesh` (bake receivers, `collectProbeTargets`, `renderKeySamples`) | `Glow` name, `ledDiffuser`, `ledStrip`, or `fixtureGlowBase(m) ?? emissiveIntensity > 0.01` with a non-black emissive | **unscaled base** for fixtures; **live intensity** for the storage LED strip (untagged) |
| `renderMaterials.standardClone` (Render and the bake scene) | `emissiveIntensity = fixtureGlowBase(source)` when defined | base for fixtures; live intensity for everything else (storage LED) |
| `buildRenderScene.lampLook` | `Glow` name or `renderFromBasic` (the former `FixtureDisc`) → `withGlow` (`GLOW_NITS` × light colour), for lights with lumens > 0 | mesh name + the disc's **presence in the render scene** (its tag) |
| `buildRenderScene.builtInLedLook` | `ledDiffuser` → emitter, `ledStrip` → plain | tags |
| The bake's own scene | `bakeSession` builds it with `buildRenderScene(..., {bakeMode:true})` from the live scene | all of the above |

The ordering problem: `createBakeBinding.sync` (receivers and probe targets) runs **before** `setLightmapApplied(true)`. Any
gate on the live glow is therefore still closed when the binding classifies. Whenever a bake is taken, the live scene is
pre-bake, so the gate is also closed when `buildRenderScene` clones it. If classification read the gated live intensity:
- G2/G3 lamp bodies would become lightmap receivers and probe targets;
- Render and the bake would lose map-glow and authored emitters;
- the flush disc would drop out of Render if its tag followed the gate;
- the storage LED strip would become a receiver.

S7-07a already solved the same problem for the gain: `fixtureGlowBase` returns the intensity **before** the gain. This spec
extends that mechanism so that it also covers the gate.

## 3. What counts as "lamp glow" (decision D1)

Recommendation: **G1–G5 and L1–L3 are lamp glow and are gated**. L4 is not a live look (it is invisible) and stays on the
switch. The interior lift is not glow (D3).

Reasoning:
- The owner's rule is "lighting is only shown in the bake", and "Gizli LED" is a lighting switch in the Lighting sheet.
- A glowing LED strip with a fake wash is the same kind of pre-bake light cue as a glowing bulb.
- Gating only lamps would leave the LED strips as the one pre-bake light cue.

Alternative (D1-b): gate only G1–G5, the literal "lamps". This is cheaper by about 0.2 day, but it is inconsistent with the
rule.

## 4. Design

### 4.1 The gate signal (decision D2)

`glowShown = lightmapApplied`. It is a new hook `useLampGlowShown()` in `three/lampGlowGate.ts`, defined as
`useBakeStore((s) => s.lightmapApplied)`, and it is the one definition of the rule.

The gate is **not** `BakedCamera`'s `active`, for these reasons:
- In `TOP_DOWN` and with v1 bakes the lightmap is applied but the baked camera is inactive. The lamps must glow there (at
  gain 1, as today), because the bake is visible.
- `active` also waits for the camera type and the exposure.

The gate opens on the same commit as the lightmap swap. While a bake loads (textures fetching, probe decoding) the lamps are
plain, and they light up together with the lightmap.

### 4.2 One lamp-glow registry: base · gain · gate

Extend `fixtureEmission.ts`'s `glowState` WeakMap from `{base, gain}` to `{base, gain, shown, gainable}`:

```
emissiveIntensity = shown ? base · (gainable ? gain : 1) : 0
```

- `base` is unchanged: the intensity that on/off decides (G1 1/0, G2 `authoredIntensity`/0, G3 `strength`/0, L1 2.2/0). It
  is **recorded regardless of the gate**.
- `fixtureGlowBase(material)` keeps returning `base` (name kept to limit churn; its doc says "lamp glow base: fixtures and
  LED strips, without gain or gate"). Every classifier in §2.3 already reads it, so `bakeReceivers`, `renderMaterials`,
  `collectProbeTargets` and `renderKeySamples` need **no logic change**.
- `applyFixtureEmission(parts, emission, shown)` takes the gate. A fresh clone (GLB load, re-clone) gets the right gate on
  its first layout effect, because the gate comes from React and not from a scene traversal. That is unlike the gain, which
  needs the `onLampShadowRefresh` re-apply.
- `setFixtureGlowGain` / `applyFixtureGlowGain` keep their behaviour: they store `gain` for gainable entries only and
  rewrite the intensity with the formula. A gain set while the gate is closed is kept and shows when the gate opens.
- New export `writeLampGlow(material, base, shown, { gainable })` for the LED strips (L1), with `gainable: false`. The LED
  strips do not take the S7-07a fixture gain today, and that stays (`BakedCamera` scales only fixtures; the LED wash follows
  `overlayScale`).
- The gate changes only uniforms (`emissiveIntensity`, `uGlowStrength`) and `colorWrite`. Neither is a program key, so a
  bake apply or removal compiles nothing new. That matters because `BakedCamera` holds the frame loop and compiles on enter,
  and it matters even more in `TOP_DOWN`, which has no compile step.

### 4.3 Per surface

| # | Change |
|---|---|
| G1–G3 | `PlacedItemMesh` reads `useLampGlowShown()` and calls `applyFixtureEmission(model.parts, emission, shown)` in the existing layout effect (deps `[model, emission, shown]`). The emissive tint (`syncEmissiveTint`) is unchanged, so a plain on lamp has exactly the off lamp's material state: intensity 0, same colour, same map. |
| G4 | `FixtureDisc` gets `shown`. `drawn = brightness > 0 && shown` drives `colorWrite`. **The tag stays on `brightness > 0`** (ON → `{}`, OFF → `glow-halo`), so Render and the bake scene still get the disc as a `renderFromBasic` emitter while it is invisible live. The disc stays always mounted with `depthWrite=false` (review M1 is unchanged), and nothing caches `colorWrite` (`applyItemFade` caches only depthWrite; verified by grep). |
| G5 | `FixtureHalos`: `sources = shown ? haloSources(...) : []`, which gives instance count 0. Always mounted as today, so no compile. The tag is unchanged (Render already drops halos). |
| L1 | `setLedOn(material, on, shown = true)` → `writeLampGlow(material, on ? 2.2 : 0, shown, {gainable:false})`. `WallTreatmentZone` and `StorageItemMesh` pass `useLampGlowShown()`. The storage strip (untagged) keeps being classified as an emitter through the recorded base, and Render clones it at 2.2 as today. |
| L2 | The wash mesh stays mounted on the switch (`ledOn`) as today. Its material gets `colorWrite = shown` (no program change, same pattern as the disc). `setLedWashScale(wash, overlayScale)` is unchanged. Not mounting it on the gate instead would compile its program at the first apply, which is bad in `TOP_DOWN`. |
| L3 | `setLedGlow(carcass, cells, ledSwitchOn && shown)` (uniform only). Render never saw this shader glow, so nothing changes there. |
| L4 | Unchanged: mounted on the switch, invisible live, an emitter in Render and the bake. |
| Proxy boxes (no GLB yet) | See §5: `castShadow` stops depending on `emits`. |

### 4.4 What does not change

- The bake's own scene, Render and the probe:
  - every emitter is classified from the base, the name, or a tag that follows on/off and the switch, never the gate;
  - Render shows glowing lamps before and after a bake (`withGlow` at `GLOW_NITS`, unscaled base);
  - `nightHasLitFixtures` and `lampLook` read scene data.
- The bake signature: this is a live look only, so there is no new field and no invalidation of existing bakes.
- The S7-07a/07c glow gain, `bakedOverlayScale`, the halo day/night strength and the disc brightness, once applied.
- `BakeLightmapLayer` ordering: no change is needed, because the binding classifies from the base. A unit test pins this
  (§9).

## 5. castShadow of an "on" lamp before a bake (decision D4)

Today an on lamp casts no shadow. Before a bake the key light casts shadows, so a plain on pendant would show no floor shadow
while an off one does. That breaks "looks like the same lamp switched off".

Recommendation (D4-a): **lamps always cast like any model**, `casts = !part.shadowless`, independent of on/off and the gate.
`SimpleProxyBox`/`PhotoProxyBox` take `castShadow` without `!emits`.
- Before a bake this equals the off lamp, and the caster set equals today's all-lamps-off scene. That scene is already the
  common case, so frame time does not rise beyond it. The CV2-14 +45 % figure was for cube-map lamp lights, which no longer
  exist.
- With a bake applied the key light casts nothing (`castShadow={!lightmapApplied}`), so lamp `castShadow` has no visible
  effect.
- Render and the bake do not read `castShadow`; housing uses `visibleToShadowRays`.
- Switching a lamp never changes the shadow set again, so it no longer triggers `requestLampShadowRefresh`.

Alternative (D4-b): gate it, `casts = !(on && shown) && !shadowless`. The visible result is the same, but it flips
`castShadow` on every apply and removal (a lamp-shadow refresh, and a binding re-sync through `onLampShadowRefresh`) and
keeps the on/off coupling.

D4-a changes a CV2-14 rule (spec L5 / review 9), so the architect should confirm. Perf acceptance: in the S1-03b 20-fixture
room, frame time with all lamps on equals all off. This holds by construction under D4-a and is also measured in Playwright.

## 6. Modes and states

| State | Lamps / LEDs |
|---|---|
| No bake, any perspective mode (ORBIT, TOP_3D, DOLLHOUSE, ELEVATION, WALKTHROUGH), day or night | Plain. The display rig and night look (`DISPLAY_GL`, night sky card) are unchanged. At night the room is lit only by the legibility rig, with no glow cue. This is accepted by the owner's rule. |
| `TOP_DOWN`, no bake | Plain. |
| Bake loading or decoding the probe | Plain until `setLightmapApplied(true)`, then glow and lightmap together. |
| Bake applied, perspective, v2 | Glow × S7-07a/07c gain (as today). Walkthrough Day/Night override: as today, because the gain follows `useBakeViewMode`. |
| Bake applied, `TOP_DOWN` or a v1 bake | Glow at gain 1 (as today). |
| Bake stale (banner "Işık güncel değil · Yeniden pişir"), including right after a lamp switch | Not applied, so plain. The banner is the only cue (no new indicator). |
| Texture load failed | Not applied, so plain. |
| Rebake running | Plain until the new bake applies. |
| Render view (path-traced) | Glowing emitters, before and after a bake (unchanged). |
| Captures and thumbnails (`CaptureView`) without a bake | Plain lamps (the live canvas). This is a consequence; the architect should confirm it is acceptable. |
| Shared or read-only viewer with a fresh bake | Glow (the bake applies as usual). |

Product note, no change in this spec: before any bake, switching a lamp on has no visible effect in the live view. The
toggle state in the Lamps panel is the only feedback. The owner accepted this ("no replacement indicator").

## 7. Multi-canvas caveat

`lightmapApplied` is one global flag, written by each mounted `BakeLightmapLayer`. Today one Viewport canvas is live at a
time (the TOP_DOWN ↔ perspective switch remounts it). The gate inherits this assumption and adds no new risk. If two canvases
ever coexist, the flag must become per canvas for `Lights` and `BakedCamera` as well.

## 8. Performance

- No new programs, objects or traversals. The gate is one store selector per `PlacedItemMesh`, `FixtureHalos`,
  `WallTreatmentZone` and `StorageItemMesh`.
- On apply and removal, every fixture's layout effect rewrites a few uniforms (O(parts)).
- Pre-bake draws get lighter: halos count 0, and the disc and wash write no colour. The shadow casters equal the all-off scene
  (§5).

## 9. Tests (GPU-free)

New or extended unit tests:

1. `three/fixtureEmission.test.ts` (new, pure materials):
   - on + gate closed: G1/G2/G3 intensity 0, and `fixtureGlowBase` = 1 / `authoredIntensity` / `strength`;
   - gate open: base · gain;
   - gain set while closed is kept and shows on open;
   - off: 0 and base 0 regardless of the gate;
   - inert parts untouched;
   - the emissive tint is identical for on+closed and off;
   - `writeLampGlow` with `gainable:false` ignores `applyFixtureGlowGain`;
   - D4-a: `castShadow = !shadowless` for on, off, closed and open, and `shadowChanged` false on a gate flip.
2. `bake/bakeReceivers.test.ts`, the ordering pin:
   - a map-glow (G3) and an authored (G2) on part with the gate closed → `isEmissiveGlowMesh` true;
   - the same parts off → false;
   - a storage LED strip material (untagged) on with the gate closed → true.
   - `collectBakeReceivers` and `collectProbeTargets` exclude them while the gate is closed. This is the state at
     `createBakeBinding.sync`.
3. `render/renderMaterials.test.ts`: `standardClone` of an on+closed G3 material → `emissiveIntensity = strength`, and of a
   gated storage LED → 2.2.
4. `render/buildRenderScene.test.ts`: a live tree with an on flush fixture whose disc has `colorWrite=false` and the ON tag
   → the disc is kept, `renderFromBasic` → `withGlow`, `out.glow` counts it. With the OFF tag → dropped (as today).
5. `three/ledLook.test.ts`: `setLedOn(m, true, false)` → intensity 0, base 2.2; `setLedOn(m, true, true)` → 2.2;
   `setLedOn(m, false, true)` → 0, base 0.
6. Mounted R3F harness (`Lights.fixtures.test.tsx` / `fixtureGlow.test.tsx`, stubbed renderer):
   - the 20-fixture room, all on, `lightmapApplied=false`: halo `count === 0`; every disc has `colorWrite === false` with
     the ON tag; every G1/G3 material has intensity 0.
   - Then `useBakeStore.setState({ lightmapApplied: true })`: halos count 20, discs draw, intensity = base.
   - Same program/material identity before and after (no re-clone, no new material).
   - Shadow casters before = all-off scene.
7. `WallTreatmentZone.mount.test.tsx` / `StorageItemMesh.test.tsx`:
   - pre-bake, switch on: strip intensity 0, wash mounted with `colorWrite=false`, carcass `uGlowStrength` 0, diffuser
     present (tagged);
   - applied: as today.
8. `BakedCamera.test.tsx`: the gain applies to gated fixtures only, never to LED strips; leaving restores gain 1 and keeps the
   gate.

Existing tests to update: they assume glow without a bake. Set `lightmapApplied: true` in their setup where they test the
glow itself.
- Unit: `fixtureGlow.test.tsx` (~17 cases, including the CV2-14 shadow cases → D4-a), `Lights.fixtures.test.tsx`,
  `ledLook.test.ts`, `ledGlow.test.ts`, `StorageItemMesh.test.tsx`, `WallTreatmentZone.mount.test.tsx`,
  `presentation.canvas.test.tsx` and `liveScene.lint.test.tsx`. The last two only if they assert glow or disc colour.
- E2E that assert pre-bake glow: `fixture-glow.spec.ts`, `display-lighting.spec.ts`, `default-spots.spec.ts`,
  `cv216-taxonomy.spec.ts`, `object-spot-cv216.spec.ts`, `storage-editor.spec.ts`, `cv220-baseline.spec.ts`.
  - Each first asserts **plain** before a bake.
  - The glow and halo assertions then run after `useBakeStore.setState({ lightmapApplied: true })`, through the same
    dev-module import these specs already use for `editor.store.ts`. This is a test-only gate flip with no lightmap.
  - One real-bake e2e (an existing bake spec, if one runs) checks the true apply path.

Manual check (owner):
1. Without a bake, ORBIT and walkthrough, day and night: switched-on lamps look exactly like off ones, with no balls, discs,
   halos or LED glow.
2. Bake: the glow returns with the lightmap, with the same gain as before.
3. Switch a lamp after the bake: the banner appears and the lamps become plain.
4. Undo: the bake and the glow return.
5. Render before a bake: the lamps glow.

## 10. Files and estimate

| File | Change |
|---|---|
| `three/fixtureEmission.ts` | registry `{base, gain, shown, gainable}`, `applyFixtureEmission(..., shown)`, `writeLampGlow`, castShadow D4-a, docs |
| `three/lampGlowGate.ts` (new) | `useLampGlowShown()` |
| `three/PlacedItemMesh.tsx` | gate into the emission layout effect; `FixtureDisc` `shown` (colorWrite) vs tag; proxy `castShadow`; drop the shadow-refresh-on-toggle path if D4-a |
| `three/FixtureHalos.tsx` | sources empty while not shown |
| `three/ledLook.ts` | `setLedOn(material, on, shown)` through the registry; wash colorWrite helper |
| `three/WallTreatmentZone.tsx`, `three/StorageItemMesh.tsx` | pass the gate (L1–L3) |
| `bake/bakeReceivers.ts`, `render/renderMaterials.ts` | comments only (the base now also covers the gate and LED strips) |
| tests and e2e | §9 |
| this spec | implementation notes |

Estimate:
- implementation: about 0.5 day;
- unit tests: about 0.5 day;
- e2e updates (7 specs): about 0.5–0.75 day;
- total: about **1.5–2 days** plus review.

There is no schema, API or migration change and no new dependency.

## 11. Decisions for the architect

- **D1. Scope of "lamp glow".** Recommended: gate G1–G5 (fixture glow, disc, halos) and L1–L3 (LED strips, wash and storage
  carcass glow); L4 (invisible diffuser) stays on the switch. Alternative D1-b: lamps only.
- **D2. Gate signal.** Recommended: `lightmapApplied` (shows glow in `TOP_DOWN` and with v1 bakes too), not `BakedCamera`
  active.
- **D3. Storage interior lift (incl. its `interior.led` boost).** Recommended: unchanged. It is a legibility aid for opened
  cabinets, not a glow, and Render already treats it as it does today. Alternative: gate only the LED boost
  (`interiorLiftIntensity(lum, led && shown)`), written as an intensity update rather than the memo rebuild.
- **D4. castShadow.** Recommended D4-a: always cast (`!shadowless`), with no on/off coupling. Alternative D4-b: gate-aware.
  D4-a overrides the CV2-14 "on ⇒ no shadow" rule.
- **D5. Mechanism.** Recommended: a gate factor inside the existing glow registry, so all classifiers keep reading the
  ungated base and nothing in bake or render changes. Rejected: classifying in bake and render by fixture data (`fixtureOn`
  + product), because it duplicates `fixtureProps` logic in three places and still needs the storage LED case.
- **D6. Disc tag.** It stays on on/off, not on the gate, so Render keeps the flush emitter. The disc stays mounted and stops
  drawing (`colorWrite`).
- **D7. Captures and thumbnails** without a bake show plain lamps. Accept (recommended), or open the gate during capture,
  which would contradict the owner's rule.
- **D8. E2E strategy.** A test-only `lightmapApplied` flip for glow assertions, plus one real-bake path. Alternative: real
  bakes in each spec, which is slow.

## 12. Out of scope / rejected by the owner

- A replacement indicator (icon, ring, badge).
- Pre-bake preview lights.
- Auto-bake on lamp switch.
- Fake light pools.
- Any change to Render's lamp look, the bake itself, the glow gain or the night share.

## 13. Architect review (2026-12-14): approve with changes, no blockers

Verified against the code: every emitter classifier (bake receivers, probe targets, Render clones,
key samples, bake tracer, Render glow) reads the ungated base (`fixtureGlowBase`) or scene data,
never the live intensity. The binding-sync-before-`setLightmapApplied(true)` order is safe.
`renderKeySamples` runs on Render clones (base via `standardClone`), not the live registry; §2.3
wording is corrected by this note.

### Decisions

| | Decision | Kind |
|---|---|---|
| D1 | Gate G1–G5 and L1–L3; L4 unchanged. Owner confirmed hidden LED gating (2026-12-14). | Owner |
| D2 | Gate = `useBakeStore.lightmapApplied`. | Technical |
| D3 | Gate the `interior.led` +0.12 lift too, as an intensity update; drop `led` from the `liftedCarcass` memo deps (removes a material rebuild and re-sync). Base lift stays. | Technical |
| D4 | D4-a, simplified: the clone already sets `castShadow = !shadowless`; remove castShadow handling and `shadowChanged` from `applyFixtureEmission` and the `emits` prop from proxies. The key shadow map is on demand, so the steady-state cost is zero (CV2-14's +45 % was per-frame cube maps). | Technical |
| D5 | As specced. | Technical |
| D6 | Disc render tag stays as today. Extra reason: the disc counts toward the v2 item-mesh index, so a gated tag would shift receiver keys between syncs. | Technical |
| D7 | Accepted. Render's baked snapshot exists only with an applied bake (always glowing). Share captures taken before a bake show plain lamps. Owner is informed, no question. | Technical |
| D8 | As specced, plus the e2e details below. | Technical |

### Required changes (should-fix)

1. **Live lint contract** (`renderSceneLint` `color-write` rule):
   - L2 wash: do not use `colorWrite`; use `setLedWashScale(wash, shown ? overlayScale : 0)`
     (additive black adds nothing).
   - ON disc before a bake: tag `{gatedGlow: true}` and exempt it in the lint rule; update
     `liveScene.lint.test.tsx`.
2. **Glow blink on a lamp switch in a baked room.** `computeSceneBakeSignature` is async, so a lamp
   just switched on glows for 1–3 frames before the bake goes stale. Decision: close the gate
   synchronously on a non-transient scene change that alters the signature input, and reopen it
   when the signature resolves and still matches. Add a test.
3. **Halos:** keep the `sources` memo and capacity ungated; set instance `count = 0` in `useFrame`
   while the gate is closed (no `key={capacity}` remount).
4. **Spec accuracy:** the emission layout effect lives in `Model` (`PlacedItemMesh.tsx` ~1021);
   `Model` reads `useLampGlowShown()`. Test 6's halo count is 23 (19 lamps + 4 strip quads).
5. **e2e (D8):**
   - The test-only `lightmapApplied` flip also dims the rig and removes the key shadow; note this
     per affected spec (`default-spots.spec.ts:321`, `display-lighting` halo patches).
   - Import `bake.store.ts` through the same `?t=`-stamped module lookup as `editor.store.ts`
     (helper in `cv220-20b-flake.spec.ts`), or the test gets a second store.
   - Add `cv220-20b-flake.spec.ts` to the check list (reads disc `colorWrite`).
   - Real-bake e2e: add one on-fixture item to `light-invalidation.spec.ts`, recompute
     `initialSignature`, assert `fixture-halos` count 0 → N on apply, 0 on stale, N on undo.
6. **Phones / non-WebGPU devices** cannot bake: lamps there never look lit unless the design was
   baked on a computer. Owner question.
7. `setLedGlow`: add a strength-only setter so a gate flip does not re-upload the cell texture.
8. `fixtureEmission.ts` documents the invariant: every gated emissive write goes through the
   registry (the `?? emissiveIntensity` fallback in `bakeReceivers` relies on it).
9. `setFixtureGlowGain` writes `shown ? base·gain : 0` and returns `false` for `gainable: false`.

### Added tests

- `buildRenderScene` bake mode: an on, gate-closed G3 body is not flattened and keeps its map.
- `collectBakeReceivers` keys identical with the gate closed and open, disc included.
- TOP_DOWN with applied v1 and v2 bakes: intensity equals the base (gain 1).
- No halo remount when the gate opens with more than 64 sources.
- Lint exemption and wash scale-0 path.
- Blink test (should-fix 2).
- D3: lift intensity with LED on, gate closed/open, no material rebuild.

### Nits (recorded, not in scope)

- `/dev/render-harness` has no `BakeLightmapLayer`: its live view shows plain lamps.
- AI preview lamps glow over the real scene's bake (existing mismatch class, rare).
- Multi-canvas cleanup ordering (§7) is more visible with the gate.
- S7 backlog: live `isEmissiveGlowMesh` treats an opened cabinet's interior-lift carcass as glow
  while the bake clone zeroes it; that carcass gets no lightmap or probe in the live binding.

### Estimate

2–2.5 days (was 1.5–2): lint contract, blink fix, halo `useFrame` gate, D3, real-bake e2e.

### Owner answers (2026-12-14)

- Phones / non-WebGPU devices: accepted. The rule is the same on every device; lamps there look
  lit only when the design was baked on a computer.
- Hidden LED (D1, L1–L3): gated like the lamps (plain before a bake, glowing after).

## 14. Implementation notes (2026-12-14)

- **Gate selector.** `useLampGlowShown()` (`three/lampGlowGate.ts`) reads
  `lightmapApplied && !signaturePending`, not `lightmapApplied` alone. `signaturePending` is the
  blink fix (§13 item 2):
  - `useBakeInvalidation` calls `holdSignature()` synchronously when a non-transient change alters
    `canonicalBakePayload`.
  - `setCurrentSignature` keeps the hold only while an applied lightmap is about to go (its
    `activeBake` changes). It clears the hold when the resolved signature still matches.
  - `setLightmapApplied(false)`, a hash error (`releaseSignature()`) and `reset()` clear it too.
- **Classification never reads the gate.** `fixtureGlowBase` (the ungated base) is what
  `isEmissiveGlowMesh`, `renderMaterials`, the bake scene and `collectProbeTargets` read. The
  binding syncs before `setLightmapApplied(true)`.
- **Storage LED.** `setLedGlow(material, cells, false)` uploads the cells. The new
  `setLedGlowStrength(material, on)` sets only `uGlowStrength`, so a gate flip does not re-upload
  the texture. The interior lift goes through `setInteriorLift(material, luminance, led)`, an
  intensity write. `led` has left the `liftedCarcass` memo deps.
- **Disc.** ON → `GATED_GLOW_TAG`; OFF → `renderExclude('glow-halo')`.
  `colorWrite = on && shown`. The renderSceneLint color-write rule excuses `gatedGlow` only at
  the live stage, never in strict mode.
- **D4.** The lamp clone sets `castShadow = !shadowless` once. `applyFixtureEmission` no longer
  touches shadows. The proxy `emits` prop is gone (proxies always cast).
- **e2e helper.** `e2e/lampGlowGate.ts`:
  - `setLampGlowGate` imports `bake.store.ts` through the `?t=`-stamped resource entry.
  - `haloCount` reads the live `fixture-halos` count.
- **Specs updated:** `fixture-glow`, `display-lighting`, `default-spots`, `cv216-taxonomy`,
  `object-spot-cv216`, `cv220-20b-flake` (disc `colorWrite` recorded and asserted false) and
  `light-invalidation`. `light-invalidation` adds one floor lamp, recomputes `initialSignature`,
  holds the bake images, and asserts halos 0 → N → 0 (stale) → N (undo).
- **Not run here:** Playwright. This container has no WebGPU or browser run for these suites.

### 14.1 Review fixes (2026-12-14, two independent reviews, no blocker)

- **Drags in a baked room.** A transient run holds the gate once, at its start, and only while
  `lightmapApplied` is true. No payload is computed per move.
  - Starting the run also invalidates any in-flight resolution (`seq`). Only the run's debounced
    compute, or the committed edit that ends it, settles the hold.
  - A drag that ends back at its start reopens the gate.
  - Unmounting or disabling the hook releases a pending hold.
- **Bound-bake identity.** `setLightmapApplied(true, bakeId)` stores `appliedBakeId`.
  - The gate is now `lightmapApplied && !signaturePending && (activeBake?.id ?? null) === appliedBakeId`.
  - `signaturePending` is cleared only by a resolution, a hash error or `reset`. A false→true
    rebind (hydrate / finish) while the hash is pending keeps the hold.
  - A second resolution before the layer cleanup (stale again, or another bake) keeps the gate
    closed.
- **Perf.** Only `FixtureDisc` and `LampGlow` read the gate. `LampGlow` is a `Model` child,
  mounted only for a model with lamp parts. A gate flip re-renders lamp items only (Profiler test).
- **Nits.**
  - The LED wash has `fog: false`.
  - `setLedOn` takes `shown` as a required argument.
  - The halos skip the instance upload while the count stays 0.
- **e2e.**
  - Halo counts are polled (`expectNoHalos` / `expectHalos`).
  - `setLampGlowGate` waits for the canvas root and frames, binds the active bake's id, and fails
    loudly if `BakeLightmapLayer` resets the flag.
  - The plain on/off comparison in `fixture-glow` uses canvas-only shots, taken after the sheet
    is hidden.
  - `light-invalidation` waits for the lamp product before asserting 0 over frames.

### 14.2 Re-review of the fixes (2026-12-14)

Independent re-review of `196bc96c..d913af78`: no correctness bugs. No stuck-closed gate in a baked,
non-stale room (drag pauses, Escape, undo mid-drag, unmount, Canvas remount, rebake, hydrate, v1);
the tint reorder is correct; `LampGlow` mount/unmount leaves no stale intensity; no e2e logic errors.
Vitest bake/three/render: 158 files passed, 1 skipped; 1512 tests passed, 2 skipped. Mutations on
the drag hold, `seq` bump, unmount release, hash-error release, bound-id clause and tint re-sync all
fail tests. Known, by design: hovering a drag near its start point can blink the lamps. Not run: any
Playwright spec (no WebGPU here); pixel thresholds and the light-invalidation `initialSignature`
match need a real browser.
