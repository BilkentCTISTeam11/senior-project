# 28 — Mirrors reflect the room; glass looks like glass

Status: **not implemented — dropped by the user** (2026-09-21); real mirror / glass belongs with the ClickUp task `z8tj1h9n52` (assigned to Dilara).
Kept here as a ready design; it assumes task 27 (which re-seats the window pane) came first. Context:
manual testing of task 18. The user wants "mirrors and glass to look like a real mirror and real glass". Today the mirror is a flat
sage-green plate (`mirror.glb`, material named `glass`: base colour `#b2d3c4`, metallic 0, roughness 0.75 — it does not reflect anything)
and the window pane is a light-blue transparent box (`OpeningMesh`, `#d4e6f5`, roughness 0.12). This is part 3 of 3 (task 26 = movable
exterior light, task 27 = real holes and sun through windows). Do only this part.

## Today (verified — read these first)

- `apps/web/src/editor/three/PlacedItemMesh.tsx` `GlbModel`: `useGLTF(url)`, then **per instance** `gltf.scene.clone(true)`; every mesh gets
  `castShadow = !emitsLight`, `receiveShadow = true`; every material is cloned and, if it has a `color`, registered in `tints` so a product
  **variant colour** re-tints *every* material of the model (`variantValue ? new Color(variantValue) : original`), with a 300 ms lerp.
  That includes the mirror plate — a colour variant of a mirror would paint the glass. Mirror and glass materials must be excluded from tinting.
- Seed: `seed/assets/models/mirror.glb` (Kenney `bathroomMirror`, one mesh `mirror` with three primitives whose materials are named `wood`, `metal`,
  `glass`; the plate is the `glass` primitive, **front = local +Z**, thin box or plane in the ~0.24 × 0.39 × 0.035 m file). Two catalog products use it
  (`kemer-boy-aynasi`, `damla-duvar-aynasi`, `seed/catalog.json` `"asset": { "file": "mirror.glb" }`). The other 15 seed GLBs have no glass or mirror
  material (`cam-ustlu-orta-sehpa`, a glass-top table, has no GLB at all). `seed/assets/LICENSES.md` records the conversion of each model; `pnpm seed`
  (`apps/api/prisma/seed.ts`) uploads them.
- Wall items are placed by `geometry.ts` `placedItemPose` (front always toward the room, task 14 feedback: no turn, no flip), so a mirror plate's
  +Z normal always faces the room interior.
- There is **no** environment map anywhere (`grep Environment` in `apps/web/src/editor` is empty). The light graph is deliberately fixed
  (hemisphere fill + one directional + 4 interior point slots) and tuned; **do not add `scene.environment`** — it would light every PBR material and
  undo the tuning of tasks 18/19/26. Use **per-material** `envMap` on mirror/glass materials only.
- Render regression: `apps/web/e2e/render.spec.ts` (PNG density check) — an unrendered shadow map or a bad extra render pass blanks the whole scene;
  the extra render passes below must never do that. Lamp point-light shadow maps are refreshed via `lampShadows.ts` (`requestLampShadowRefresh`);
  a reflection pass must not trigger or disturb them.
- `OpeningMesh.tsx` (after task 27): the window pane is a see-through, non-casting pane with `GLASS = '#d4e6f5'` (also the door style variants,
  `castShadow={!glass}`).

## What to build

1. **A material-name convention for vendor models (documented, tested).** In a product GLB, a material whose **name** (case-insensitive) starts with
   `mirror` is a *mirror surface*, one that starts with `glass` is *glass*. Implement the detection as a small pure helper (e.g.
   `classifyMaterial(name) → 'MIRROR' | 'GLASS' | 'OTHER'`, in `apps/web/src/editor/three/` next to the code that uses it, unit-tested: prefixes, case,
   `mirror_plate`, `Glass.001`, unrelated names such as `mirrorframe`? — decide, document your choice and test it). Write the convention (with the
   flatness rule below) into `docs/asset-guidelines.md` (new; short, English) and link it from `seed/assets/LICENSES.md`'s intro or the docs README if one
   exists. Vendors follow this; nothing in the vendor UI or API changes.
2. **Seed data.** Rename the plate material in `seed/assets/models/mirror.glb` from `glass` to `mirror` (edit the GLB's JSON chunk, keep the binary chunk
   intact and 4-byte padding correct; a tiny Node script under `apps/api/prisma/` or `scripts/` that you keep and that is idempotent is welcome — or
   `@gltf-transform` if it is already a dependency; do not add a heavy dependency for this). Give the plate a sensible neutral base colour
   (`#c9d0d6`-ish) — the reflector will replace its look anyway. Note the change in `LICENSES.md` (derived file, still CC0). Re-seeding is a dev step:
   say in your report how the running dev DB / storage picks up the new file (`pnpm seed`), and check that already-uploaded copies still work (the
   old name simply means the plate falls back to plain glass; nothing may crash on an old file).
3. **Real mirror (planar reflection).** For every mesh **primitive** whose material is classified `MIRROR` and whose geometry is essentially flat (the
   thin axis of its bounding box is < ~5 cm and the largest face normal is its ±local axis — define "flat" in code and in the guidelines):
   - Render the room in it with three's `Reflector` (`three/examples/jsm/objects/Reflector.js`) or drei's equivalent, built **from the plate's own
     geometry** (so a rounded or drop-shaped mirror keeps its outline) with the reflector's origin on the plate's front plane (the class defines the
     mirror plane through the mesh origin and its local +Z — translate the geometry, not the plane). The original plate primitive is hidden or kept as
     a thin dark backing behind the reflection (no z-fighting: a small polygon offset or a 1 mm gap).
   - Reflection quality: texture size ≈ 512 desktop / 256 touch (`deviceTier()`), a slight tint (mirror glass is not perfectly neutral: multiply by a
     cool-grey `#dfe6ea`-ish colour, ~92 % reflectivity), and mirror-correct (left/right swapped the way a real mirror does; the picture must not be
     upside-down or mirrored twice). It must show the room interior, furniture, the walls and the sun patches from task 27, **not** the mirror itself, the
     selection outline / toolbar / dimension labels / `SunHandle` / drag ghosts (put those on a layer the reflection camera does not render, or hide
     them in `onBeforeRender`).
   - **Budget.** A reflector costs one extra scene render per frame. Only mirrors actually **in view** render (three's `Reflector` renders from
     `onBeforeRender`, which fires only for visible, frustum-passing meshes — verify that, and stop rendering when the plate faces away from the camera,
     since a mirror seen from behind or edge-on shows nothing). Allow at most **2 live reflectors on desktop and 1 on touch**, chosen per frame or on
     change by proximity / projected size to the camera; the rest use the fallback below. Reflection resolution and update rate must not drop the desktop
     canvas below ~50 fps or a 390 px phone below ~30 fps with one mirror (report what you measured); the reflection pass must not re-render the interior
     lamps' cube shadow maps (`shadowMap.autoUpdate` is switched off inside three's `Reflector`, confirm) and must not touch `lampShadows`.
   - **Fallback (no reflector).** A mirror that is not one of the live ones, is not flat, or in the walkthrough when the budget is exhausted, uses a
     `MeshStandardMaterial` / `MeshPhysicalMaterial` with `metalness 1`, `roughness ≈ 0.04`, colour `#dfe6ea` and a **per-material** `envMap` from a
     procedural environment (`RoomEnvironment` from `three/examples/jsm/environments/RoomEnvironment.js` through a `PMREMGenerator`, generated once per
     `WebGLRenderer`, shared, disposed on unmount; no downloads, no HDR files). This is also the look on the very first frame before a reflector has
     rendered.
   - Raycasting: the reflector plate must keep item selection and drag working exactly like before (pointer events go to the item as today; the
     `Reflector` mesh must not swallow clicks nor make the hit box larger); it never casts a shadow; `receiveShadow` false.
   - Variant tinting must skip mirror and glass materials.
4. **Real glass.** Every `GLASS` material in a product GLB, and the **window pane** in `OpeningMesh` (one shared material factory, used by both), becomes a
   proper glass material: `MeshPhysicalMaterial`, `transparent`, low opacity that rises with grazing angle (a Fresnel-like look: mostly clear head-on,
   more reflective at the edges — achieve it with `opacity ≈ 0.18–0.3`, `ior 1.5`, `specularIntensity`, `roughness ≈ 0.02`, `clearcoat`, and the shared
   per-material environment map so the panes carry crisp highlights and a faint reflection of the room), a faint cool tint (`#e6f2f7`-ish, not the
   current blue box), `depthWrite = false`, correct sort order against walls that fade, `side = FrontSide` for windows (double-sided panes double the
   reflection), never `castShadow` (the sun goes through, as in task 27), `receiveShadow` false. Optional, only if the FPS budget allows it and it does
   not break the fading walls: `transmission` on desktop for at most the nearest pane (`transmission` renders an extra pass that ignores transparent
   objects such as fading walls — if that makes the wall behind the pane vanish, do not use it). Default is the non-transmissive look. Say what you chose.
   - Glass tables / glass shelves in vendor GLBs work through the same convention (a `glass*` material).
   - The frame's glass in door styles that have a glass leaf (`OpeningMesh`) uses the same material; the opaque leaf does not.
5. **Shared environment helper.** One small module (e.g. `three/reflectionEnv.ts`) that owns the PMREM environment, exposes
   `useReflectionEnv(): Texture | null`, is created lazily and only when the scene contains at least one mirror or glass (a room with neither pays
   nothing), and is disposed with the canvas. Because there is no `scene.environment`, remember to set `material.envMapIntensity` sensibly (mirror ≈ 1,
   glass ≈ 0.6) and check that the exterior light / lamps do not blow the highlights out (the room's hemisphere fill is already 1.6 — measure).
6. **Nothing else may break:** the wall fade / corner blocks, the elevation and top views, the walkthrough (reflection updates while walking, no
   flicker), hover / selection outline of a mirror, undo/redo, the camera transitions (task 24: switching camera mode must not leave a reflector
   rendering with a stale camera or an orthographic 2D camera — reflectors are off in `TOP_DOWN` (orthographic) and the plan), no console warnings
   (`THREE.WebGLRenderer: ...`, feedback loops), no leaks (dispose reflector render targets and geometry when the item is removed or the model re-clones).
   `render.spec.ts` stays green.

## Tests

- Unit: `classifyMaterial` (names, case, prefixes), the flatness / plate-plane helper (a thin box gives its +Z front plane and size; a curved or thick mesh
  is rejected), the live-reflector chooser (max 2 / 1 by tier, nearest first, stable when the camera barely moves — no flip-flopping every frame).
- e2e (`apps/web/e2e/`, both projects): open a design with a wall mirror (the seed has `kemer-boy-aynasi` / `damla-duvar-aynasi`; the existing
  `wall-mirror.spec.ts` shows how to add one), assert the canvas still draws (density) and that the mirror item is still selectable by clicking and
  draggable exactly as before; a design with a window still draws. Visual correctness (that the mirror really shows the room) is checked by me with
  renders, so please also leave a small dev hook or a documented URL / store state that puts the camera in front of a placed mirror (a test helper is
  fine) and say how to reach it.
- All existing tests stay green (`pnpm lint && pnpm typecheck && pnpm test`, both Playwright projects).

## Out of scope

Curved / non-planar mirrors with true reflections (they get the environment-map fallback), blurred or frosted glass, refraction and dispersion, dirt / fingerprints,
mirrors on the floor or ceiling, reflections of the sky (there is none), screen-space reflections, changing product prices / catalogue, vendor upload validation,
task 27's holes and shadows, the lighting UI.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `pnpm --filter @keyif/web test:e2e --project=desktop` **and** `--project=mobile`. Do **not** commit. Report your design
choices and what I should look at: a wall mirror seen head-on (it shows the room behind the camera and the furniture, correctly oriented, with a slight
cool tint and a crisp edge), from an angle, from behind the wall (nothing weird), while dragging it along a wall, in the dollhouse and top views, with two
and with three mirrors (the third falls back to the env-map look), the colour-variant sheet on a mirror (the plate keeps its look), a window pane (clear
head-on, brighter at grazing angles, no sun blocked, the room visible through it) in 3D and dollhouse, a glass GLB (make a scratch one if needed) — and the
frame rate desktop and 390 px phone.
