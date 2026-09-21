# 24 — Transitions: animated camera moves and smooth variant / material changes

Status: done — committed as "feat(web): animated camera and variant transitions (task 24)". ClickUp: "Editör: kamera ve varyant değişimlerinde transition"
(`z8tj1h8x04`): "Kamera açısı değişirken ya da duvar, kapı gibi ürünlerin varyantları değişirken bu değişim bir
transition (geçiş animasyonu) şeklinde gerçekleşecektir."

## Today (verified)

- `three/CameraRig.tsx` `frame(kind)` **teleports** the camera: it sets `camera.position` / `controls.target` and
  calls `controls.update()` on every mode change, elevation-wall change, reset and focus request. Modes:
  ORBIT, DOLLHOUSE, TOP_3D, ELEVATION are **perspective**; only `TOP_DOWN` (the 2D top view) is orthographic
  (`Viewport.tsx`: `<Canvas key={ortho ? 'ortho' : 'persp'}>` remounts the canvas — slow, blank for seconds
  under software WebGL). `FLOOR_PLAN` is an SVG (no camera). WALKTHROUGH has its own rig.
- Variants/finishes change instantly: `PlacedItemMesh.tsx` `Model` tints materials with `material.color.set(variant
  colour)`; wall / floor materials come from `scene.walls[..].material.key`, `scene.defaultWall`, `scene.floor`
  (`RoomShell.tsx`, `surfaceTextures.ts`); door / window finishes via `OpeningMesh.tsx` (`resolveOpeningFinish`).

## What to build

1. **Camera transitions (perspective ↔ perspective).** New pure helpers (e.g. `apps/web/src/editor/three/
   cameraTransition.ts`, unit-tested): `easeInOutCubic(t)`, and `interpolatePose(from, to, t)` where a pose is
   `{ position: [x,y,z], target: [x,y,z], fov: number }` (linear interpolation of position/target/fov with the
   easing applied to `t`). In `CameraRig`: when `frame()` is asked for a new pose — mode change among ORBIT /
   DOLLHOUSE / TOP_3D / ELEVATION, elevation-wall change, reset, focus — **animate from the current pose to the new
   one over 600 ms** in the r3f frame loop (`useFrame`; no React state per frame). While animating, disable the
   orbit controls (re-enable at the end, respecting `dragging`); a new request during a transition restarts from the
   *current interpolated* pose (no jump). The initial framing on mount, and `prefers-reduced-motion: reduce`
   (check `matchMedia`), apply the pose instantly (duration 0). Zoom-button steps and wheel dollies stay immediate.
   The final pose must be exactly the target pose (no drift), and `zoomAtLimit` must be published at the end.
2. **2D top view (orthographic, canvas remount):** keep the remount (do **not** try to convert it), but hide the
   blank/loading frame: cross-fade the viewport container — fade the old canvas out (≈150 ms) when a switch to/from
   `TOP_DOWN` starts and fade the new one in (≈180 ms) as soon as the new `<Canvas>` has rendered its first frame
   (`onCreated` / first `useFrame`), never leaving the container transparent if creation fails (safety timeout).
   Reduced motion → no fade.
3. **Variant / material transitions (≤ 300 ms, no flicker, reduced motion → instant):**
   - item **colour variants**: lerp the tint colour from the previous to the new value in `useFrame`
     (`Model` in `PlacedItemMesh.tsx`); switching back to "Standard" lerps to the original colours;
   - **wall / floor material changes** and **door / window style-or-colour changes**: cross-fade — keep the previous
     material/mesh alive as an overlay whose opacity goes 1 → 0 while the new one is underneath, then remove it
     (or an equivalent approach you judge simpler and stable — say which and why). Must respect the wall fade
     system (`userData.base` / per-wall opacity in `RoomShell.tsx`) and the ceiling/floor rules; the overlay must not
     take part in raycasting.
   - a product variant that swaps geometry (asset version change) may use a short opacity dip instead.
4. **Performance / safety:** no per-frame allocations in the hot loops (reuse vectors), no React state updates per
   frame, no extra render loops when nothing animates (the app renders every frame today — do not make it worse),
   transitions must never leave objects invisible, semi-transparent or with a wrong tint if interrupted
   (rapid variant clicks, mode switches mid-animation, unmounting).

## Tests

- `cameraTransition.test.ts`: easing endpoints (0→0, 1→1, monotonic, symmetric around 0.5), `interpolatePose` at
  t = 0 / 0.5 / 1 (position, target, fov), restart-from-current behaviour if you model it as a pure step function, a
  zero-duration path, colour lerp helper if you add one.
- Playwright: extend `apps/web/e2e/editor.spec.ts` minimally — after switching modes assert the final state is
  reached (the existing checks), and add one run with `page.emulateMedia({ reducedMotion: 'reduce' })` that switches
  a few modes and a variant to prove the instant path works. Both `desktop` and `mobile`; mind the test timeout
  (it is 90 s already).
- All existing tests stay green.

## Out of scope

Walkthrough motion, the 2D floor plan, converting the orthographic view to perspective, animating lights or
measurement labels, page/route transitions, changes to zoom limits or framing maths.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`; `pnpm --filter @keyif/web test:e2e --project=desktop` **and**
`--project=mobile`. Do **not** commit. Report what changed, which approach you took for material cross-fades, and what
I should look at: switching ORBIT ↔ DOLLHOUSE ↔ 3D top ↔ Duvar görünümü (smooth, no jump, ends exactly at the same pose
as before), wall chips, reset view, rapid consecutive switches, the 2D top view enter/exit (no blank flash), a colour
variant on a sofa and on a chandelier, changing the floor and a wall material, door style/colour, and reduced-motion.
