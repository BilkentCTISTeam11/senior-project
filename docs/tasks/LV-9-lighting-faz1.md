# LV-9 Faz 0 + Faz 1: one light model for Render and bake

Task: Duet u8c8c2cc1e7472159b51716c306235dc0. Plan: `bake-review/isik-plani.md` (Faz 0 and Faz 1 only; Faz 2 and Faz 3 are out of scope).

## Why

Render (path tracer) and bake both read the same `RenderLighting` inventory. Before this change:

- a chandelier was ONE point light at its centre, so a 5-bulb fixture lit the room from one point;
- the sun only existed inside the window rect emitter, so there was no sun patch on the floor and no hard sun shadow;
- IES profiles reached the bake but not Render;
- bulb and shade glow used one fixed luminance (`GLOW_NITS`) whatever the lamp.

## What changed

### Faz 0: reference bedroom (`packages/scene-engine/src/lightReference.ts`)

- Room 3.2 x 3.6 m, ceiling 2.7 m. Window on the south wall (wall 2): offset 1.0, 1.2 x 1.4 m, sill 0.9. Door on wall 1: offset 2.7, 0.8 x 2.05 m.
- Chandelier centred under the ceiling; optional bed (north wall), wardrobe (west wall), rug (centre).
- 4 fixed cameras: `lref-cam-door`, `lref-cam-bed`, `lref-cam-window`, `lref-cam-ceiling`.
- Sun times: 09:00 (az 120, el 25), 12:00 (az 180, el 45), 16:00 (az 240, el 25); default az 180 el 35.
- `lightReferenceScene(roomId, products, exterior)` builds the scene document. No dev seed yet (needs product ids from a local DB); the room can be drawn by hand with the numbers above.

### Faz 1a: real sun (`apps/web/src/editor/render/renderSun.ts`)

- When daylight is on, mode is SUN, elevation > 0.5 deg and at least one glazed opening faces the sun (`openingSunLux > 0`), Render and the bake day pass add a `DirectionalLight`: intensity = sun lux x 0.85 (glass transmission), linear sun colour.
- The opening rect then carries only the sky (`openingSkyEmission`), plus the sun share a curtain diffuses: `max(0, curtainFactor - (1 - coverage)) x glass x 0.85`.
- Window glass inside an opening gets `visibleToShadowRays = false` so the sun passes; other glass and lamp shades keep shadowing.
- The night pass removes the sun with the other daylight lights.
- Report: `counts.directionalLights`, `sun {on, lux, elevationDeg, glassMeshes, curtainUnoccluded}`.

### Faz 1b: chandelier bulbs (`renderLights.ts`, `renderBulbs.ts`, `renderLightRig.ts`)

- A POINT light with `bulbs` becomes one light per bulb at lumens / N (total flux unchanged).
- Bulb positions come from the GLB when it has them, else a ring of 5 (max 8) at 35% of the fixture width (0.08 to 0.5 m radius).
- **Catalogue rule** for model authors: name each bulb node `bulb_01` ... `bulb_NN` (regex `^bulb[_-]?\d*$`, case-insensitive). If there are no bulb nodes, 2 or more meshes named `Glow` are used. Name emitting parts or their materials `lamp*`, `bulb*`, `glass*`, `glow*` or `diffuser*`; with GLB bulbs only those parts stop casting shadows, so arms and frames keep their shadows.
- The seed `chandelier.glb` has one node, so it uses the ring.

### Faz 1c: IES in Render (`iesResolve.ts`, `renderPrepare.ts`)

- `resolveIesMapsForLights` is shared by bake and Render: one fetch per URL, 3 s timeout in Render (15 s in bake), a failed or slow fetch falls back to the analytic cone.
- `prepareRender` is now async; `RenderView` drops a stale prepare.

### Faz 1d: physical glow (`renderMaterials.ts`)

- Glow luminance = lumens / (pi x glow area), clamped 500..30000 nits.
- The analytic light gives up the share the glow already bounces (capped at the 2000-nit indirect clamp), never more than half its lumens.

### Bake signature

`BAKE_SIGNATURE_VERSION = 4`: every old bake reads as out of date.

## Known limits

- Interior doors and seam leaks (exposure UNKNOWN) can still let the sun in.
- Tinted glass does not tint the sun.
- The ring fallback gives no per-arm shadows; GLB bulb nodes are needed for that.
- A GLB bulb change does not change the bake signature.
- A curtain with no measured coverage lets the sun through (`sun.curtainUnoccluded`).
- Not checked on a real GPU in the container (software WebGPU crashes during bake).

## Checklist (Mac Safari, real GPU)

Before = `main`, after = this branch. Same room, same camera, same time.

1. Draw the reference room (numbers above), add a chandelier, a bed and a rug. Set exterior to SUN, az 180, el 35 so the sun faces the south window.
2. Render from each of the 4 camera positions. Expect after: a sharp sun patch on the floor and its window frame shadow; chandelier light coming from several points around the centre; less blown-out bulb glow.
3. Switch to night (MOON). Expect: no sun patch, chandelier only.
4. Bake (day + night). Expect the bake to say it is out of date first, then the same sun patch in walkthrough.
5. Turn the sun to az 0 (behind the house). Expect: no sun patch, softer sky light only.
6. Close the curtains. Expect: sun patch gone or much weaker.
