# OC-03 — Metals reflect in the editor

Status: implemented and committed locally (2026-11-13); not yet seen in the real editor or on a phone. Umbrella: [OC-00-plan.md](OC-00-plan.md) (owner decision 4). Branch `feature/object-capture`.

## Goal

A product GLB whose material is a metal (chrome legs, steel handles, brass frames) looks like metal in the editor.
Today the editor has no environment map, so `editorMetalness` sets an unmapped metal's metalness to 0 and chrome
renders as flat grey. Every other material must look exactly as it does now.

## Out of scope

- `scene.environment`. Never set it in the editor: it lights every PBR material and undoes the tuned light graph
  (`docs/tasks/28-real-mirror-and-glass.md`, "Today").
- Mirrors and glass (planar reflection, transmission): ClickUp `z8tj1h9n52`, another owner.
- The configured kitchen modules (`ConfiguredItemMesh`, `editor/materials.ts` handle looks): they are non-metal by
  design and stay so.
- The product viewer (`ProductViewerCanvas.tsx`): unchanged.
- API, worker, mobile native code, seed assets.

## Verified code

| Location | Today |
| --- | --- |
| `apps/web/src/editor/three/editorMaterial.ts` | `editorMetalness(material)` returns 0 for metalness > 0.5 without a `metalnessMap`, else the metalness. |
| `apps/web/src/editor/three/PlacedItemMesh.tsx` ~L900–912 | Each GLB material is cloned per instance inside a memo; `next.metalness = editorMetalness(next)` is applied to `MeshStandardMaterial` clones. |
| `apps/web/src/components/catalog/ProductViewerCanvas.tsx` ~L401–423 | `RoomLighting`: three's `RoomEnvironment` through `PMREMGenerator.fromScene(room, 0.04)`, set as `scene.environment`, re-made after a context restore, disposed on unmount. |
| `apps/web/src/editor/three/Viewport.tsx` ~L285 | The editor `<Canvas>` is re-mounted when the camera mode changes (`key={ortho ? 'ortho' : 'persp'}`), so a renderer does not live as long as the page. |
| `apps/web/src/editor/three/editorMaterial.test.ts` | Unit tests of `editorMetalness`. |

Re-verify these before building on them; line numbers drift.

## Design

1. **One environment per renderer** — new `apps/web/src/editor/three/editorEnvironment.ts`.
   - `editorEnvironment(gl: WebGLRenderer): Texture` returns the prefiltered `RoomEnvironment` of that renderer,
     creating it on first use (synchronously) and caching it per renderer (`WeakMap`).
   - `disposeEditorEnvironment(gl)` disposes and forgets it.
   - A small component mounted once inside the editor `<Canvas>` disposes it when the Canvas unmounts and after a
     WebGL context restore (follow how `RoomLighting` learns of a restore), so the next use builds a fresh one.
   - No download, no HDR file: `RoomEnvironment` is built in-process, as the product viewer does.
2. **Per-material use** — `editorMaterial.ts`.
   - Replace the call site's `editorMetalness` with one function that takes the cloned material and the environment
     (or null) and:
     - for a metal (metalness > 0.5, or any `metalnessMap`): keeps its metalness, sets `envMap` to the environment
       and `envMapIntensity` to a named constant;
     - when there is no environment (null): falls back to today's behaviour (unmapped metal → metalness 0);
     - for every other material: changes nothing, and in particular sets no `envMap`.
   - Keep `editorMetalness` exported if anything else imports it; otherwise remove it with its tests replaced.
3. **Assign at load, never late.** The environment must be on the material when the clone is made, so that no shader
   is compiled twice. Get the renderer where the clone memo runs and call `editorEnvironment(gl)` there; do not add
   the texture through a later effect. Do not change what triggers a re-clone.
4. **Intensity.** Start with one constant. Check how the editor's day/night or lamp level is represented; if a metal
   visibly glows in a dark room, scale the intensity with that level in the simplest way and say what you chose. If
   there is no cheap hook, leave the constant and report it as an open point.

## Risks to check and report

- Phones (the mobile editor is a WebView on this web editor): one PMREM render at start-up, one more shader variant
  for metals. Report what you could measure; say plainly if you could not measure on a phone.
- Variant tinting re-colours every material, metals included: it must keep working.
- A material shared by several meshes of one model is cloned per mesh today; do not change that.
- Existing catalogue items with metal parts will look different (that is the point). Nothing non-metal may change.

## Tests and checks

- Unit tests (vitest, next to the code): a metal with an environment keeps its metalness and has the `envMap`; the
  same metal without an environment gets metalness 0; a mapped metal gets the `envMap`; a non-metal is untouched (no
  `envMap`, same metalness and roughness); the source material is never mutated.
- `pnpm --filter @keyif/web test`, `pnpm --filter @keyif/web typecheck`, `pnpm exec eslint apps/web/src/editor/three`.
- The e2e suite needs the whole dev stack; this worktree has none. Do not try to start it. List the e2e specs that
  cover editor rendering (`apps/web/e2e/render.spec.ts` and any other that screenshots items) so they can be run
  where the stack exists.

## Acceptance

- The checks above pass.
- A short report: files changed, the intensity chosen and why, what was verified and what was not.
- No commit, no push. No change outside `apps/web/src/editor/three/` and its tests, except this document's status
  line.

## Result (2026-11-13)

- Built as designed: `editorEnvironment.ts` (one prefiltered RoomEnvironment per renderer, made by the first metal),
  `EnvironmentLifecycle.tsx` (rebuild after a context restore, dispose with the Canvas), `applyEditorMaterial` in
  `editorMaterial.ts`, called where `Model` clones its materials. `Model` is also what door and window products
  render with (`RoomShell.tsx`), so their metal handles reflect too. `components/catalog/ModelCanvas.tsx` has its own
  `Model` and is unchanged.
- **Intensity.** 0.3 by day (`EDITOR_METAL_ENV_INTENSITY`). At night it follows the interior base light:
  `0.3 × INTERIOR_BASE_NIGHT / INTERIOR_BASE_DAY` = 0.14 (`editorMetalEnvIntensity`). `Model` reads the
  exterior mode from the store and sets `envMapIntensity` in a layout effect: a uniform, no re-clone, no recompile.
- **How the values were chosen.** A stand-alone three.js page (chrome and brass spheres, chrome legs, ACES tone mapping
  as R3F's default, ambient 0.15 with a sun and ambient 0.07 without) rendered at 0.14, 0.3 and 0.6. By day 0.3 reads
  as chrome and 0.14 is near black; in the night scene 0.3 visibly glows and 0.14 does not. This is not the editor's
  light graph (no window fill, no lamps), so the values are a starting point.
- **Checks.** `pnpm --filter @keyif/web test` 4129 passed, `typecheck` clean, eslint on `apps/web/src/editor/three`
  clean.
- **Not verified.** The look in the real editor; the cost on a phone (one PMREM render when the first metal loads, one
  more shader variant); the e2e specs that screenshot items (`apps/web/e2e/render.spec.ts`), which need the dev stack
  and may need new baselines for products with metal parts.
- **Open.** A lamp switched on at night does not raise the reflection; only the day/night mode does.
