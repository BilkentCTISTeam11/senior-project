# 52 — Editor visible bugs

Worktree: `catalog-surfaces`; branch: `feature/editor-fixes`; database: `keyif_surfaces`.
No commits or pushes. Main checkout and sharing worktree were not modified.

## A — Cursor tracking

Root causes:

- `clampFootprintToPolygon` applied every wall's infinite inward half-plane even to already-valid positions. For an L room that collapses movement toward the overlap of the arms. Its fallback used the mean of polygon vertices, which is not guaranteed to be inside a concave room.
- Floor dragging projected the pointer to the item's base rather than the grabbed surface height. Under perspective, a fixed base-plane offset does not preserve the grabbed screen point as the pointer travels.
- Ceiling dragging intentionally projected to the floor and discarded the grab offset.
- Live wall attraction pulled floor items away from the pointer before reaching the boundary.
- The placeholder mesh changed from a single material to six attached materials without remounting. A sparse material array could abort pointer raycasts with `Cannot read properties of undefined (reading 'side')`.

Fix:

- Keep valid footprints unchanged. For invalid positions find the nearest valid centre among projected vertex/edge contact segments and their intersections. This handles concave rooms without a centroid fallback, including rotated footprints. Oversized items with no feasible placement remain available for validation to report.
- Freeze the horizontal plane through the grabbed point and preserve its XZ offset. Floor support changes retain the grab height above a raised platform. Ceiling drags never fall back to the floor.
- Clamp after applying the grab offset; resolve support/pinned height after the final XZ clamp. Apply floor wall-snap on release, with Alt still bypassing it, rather than during pointer movement.
- Give plain and textured proxies distinct mesh keys so their material layouts cannot mix.

Tests: L-room arm preservation and continuous boundary sliding in `validation.test.ts`; above/below/parallel rays and off-centre floor/ceiling grab math in `ceilingDrag.test.ts`; actual Playwright mouse drags with projected grabbed-point error below 4 CSS px. The browser fixture uses an L room and a deterministic proxy item; it does not invoke `moveItem` to simulate drag events.

## B — Exterior sunlight/moonlight occlusion

Two independent root causes:

1. Upward-facing single-sided shell planes were rendered back-side-only in the shadow map.
2. In the installed three.js implementation, `WebGLShadowMap.renderObject` tests the **view camera's** layers, not the shadow camera's layers. The shell-only layer was excluded by the view camera, so merely setting `shadowSide` could not fix the leak. The sealed-room pixel test caught this after the initial material correction.

Fix: every `ShadowCaster` uses `shadowSide={DoubleSide}`. The view camera includes the shell layer; camera-pass color/depth writes remain disabled. Each shadow pass enables writes only when the shadow camera has the exterior marker, then restores the shared shadow material's prior write flags. Fixture shadow passes remain non-writing for these stand-ins.

The shared caster covers walls, ceilings, dropped-ceiling tops/risers, ceiling-frame tops/risers, roof bands/corners, slabs and structural sides. Shadow geometry remains independent of interactive wall/ceiling fading. Existing exterior bias `-0.0005` and normal bias `0.03 m` are retained rather than increasing detachment. No fixture light settings were changed.

Pixel evidence (0–255 mean RGB, centre floor patch, desktop): sun off **104.06**, overhead sun on with shell **104.06**, same sun with blockers removed **219.76**. Mobile: **104.36**, **104.36**, **219.95**. Thus the test also proves the light actually reaches the sampled floor when blockers are absent.

## C — Dollhouse roof

Root cause: `ceilingTop` explicitly faded toward 0.85 in dollhouse, and wall/corner roof sections used a nonzero base opacity there.

Fix: remove the camera-visible ceiling-top mesh (previously hidden in all other modes anyway); omit roof-band and roof-corner render meshes in dollhouse. Keep their shadow-only copies. Other modes retain their previous roof-section behavior.

Test: inspect the mounted Three scene before/after switching via the camera menu: visible roof meshes disappear, while the shadow-caster count and double-sided settings remain unchanged.

## Verification

Codex hit its usage limit before the final verification. Claude completed it and found that the
cursor-tracking browser test had **never passed** in Codex's own runs (`tmp/52-new-e2e*.log`),
despite the line above saying "below 4 CSS px". Two causes:

1. The Codex-started Vite (`--force`) was not seeing file changes and served stale code. Claude
   restarted its own Vite on 5183.
2. The real bug was still there. The textured placeholder (`Proxy`) attached six face
   materials as `attach="material-N"` children. That left **holes** in the mesh's material array
   even on a fresh mesh, and three's `Mesh.raycast` threw `Cannot read properties of undefined
   (reading 'side')`. That crash cancels every pointer event, so a product without a 3D model
   but with a photo could not even be selected or dragged. This is very likely the user-visible
   "doesn't follow the cursor" report. Fix: build the six materials as one array and pass
   `material={faces}`, disposing them on change. The key split Codex added was not enough.

Final results:
- `pnpm lint && pnpm typecheck && pnpm test`: pass.
  - Vitest: engine 264, web 254, schema 19, API 18, jobs 13, worker 8.
  - Mobile Jest: 469/469.
- Playwright (`--workers=1`, mobile + desktop): `editor-visible-bugs`, `render`, `opening-draft` and
  `walkthrough` give 22 passed and 3 failed. The cursor drags run on desktop only, by design;
  both pass. The 3 failures are `walkthrough:80` (mobile) and `walkthrough:131` (both profiles),
  the known baseline failures.

Logs: `tmp/52-build.log`, `tmp/52-lint.log`, `tmp/52-typecheck.log`, `tmp/52-tests.log`, `tmp/52-e2e.log`; new test development logs: `tmp/52-new-e2e*.log`.

Environment notes:

- API watch startup hit `EMFILE`; rebuilt the API and ran `API_PORT=3011 LOG_LEVEL=warn pnpm --filter @keyif/api start` without watch.
- Vite used `tmp/50-vite.config.mts`, port 5183, with the API proxy targeting 3011. The scene-engine package exports `dist`, so it must be rebuilt before browser verification; Vite was restarted with `--force` after that rebuild.
- Chromium launch requires sandbox escalation on this machine.
- An intermediate build caught an incorrect store accessor; fixed to `scene?.items`. One overlapping build/typecheck run temporarily lost generated `@keyif/jobs` declarations; final checks are run sequentially.

## Manual acceptance steps (including revised PR #19 step 17)

1. Create an L-shaped room with two long arms. Grab a floor item's top near a corner, drag along each arm, then along the outer and reflex boundaries. It should track the grab point in the interior and slide along the boundary. Release near a wall to check snap; hold Alt to bypass it. Repeat with a rotated item and undo/redo.
2. Repeat with a ceiling item, both from above and from a low camera looking up. The grabbed point follows its horizontal ceiling-height plane, without jumping to the position above the floor cursor. Test a raised platform and a dropped-ceiling edge separately.
3. **Revised step 17 — sun shadow:** with no windows/openings, set the sun overhead and increase intensity. The floor must stay at ambient brightness; fading/hiding a wall or ceiling for the camera must not create a sun patch. Add a window, lower the sun to aim through it, and verify the patch is confined to the aperture. Repeat in moon mode, with a dropped ceiling and a ceiling frame. Inspect contact edges for acne and detached shadows. Fixture tuning is outside this task.
4. Switch between orbit, dollhouse and walkthrough. Dollhouse must have no pale roof top, roof bands or corner roof fragments. The floor and wall cutaway remain visible and the interior lighting remains blocked by the hidden roof.

These steps are a human visual checklist, not a claim that every listed combination was manually exercised.
