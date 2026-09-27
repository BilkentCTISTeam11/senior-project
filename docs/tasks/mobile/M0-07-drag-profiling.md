# M0-07 — Find and fix what makes dragging an item drop to ~6 fps on phones

Status: done (M0-07 commit)

## Facts (iPhone 17 Pro, WebView editor, design "Spike — sofa-2048": 12 × sofa, mobile derivative
25k tris, 4 × 1024² WebP textures, meshopt)

- idle 60 fps; orbit p50 ~58 / p10 33–45; **dragging one item: p50 6–8 fps** for the whole drag.
- "Spike — typical" (12 tiny seed models) is 60 fps during orbit (drag not yet measured there).
- Already tried: touch-tier lamp (point light cube) shadows no longer refresh while `dragging` — uncommitted change in
  `apps/web/src/editor/three/Lights.tsx` (keep it). Drag still ~6 fps → something else runs per pointer move.
- The walkway search is already skipped while dragging (`editor.store.ts` `validateScene(..., { skipWalkway })`).

Suspects to confirm or rule out (do not guess — measure): React re-rendering every `PlacedItemMesh` on each move
(`scene.items` identity), per-render model/material cloning in `apps/web/src/editor/three/PlacedItemMesh.tsx`
(`useGLTF` clone, variant tint material clones), drei `Html` measurement overlays (`MeasurementOverlay.tsx`),
the sun (directional) shadow being re-rendered on every change on touch, `validateScene` overlap checks,
`snapFootprintToWalls`, raycasting against 12 × 25k-tri meshes for the drag plane.

## What to do

1. **Profile reproducibly on desktop Chrome with phone emulation**: a Playwright script (temporary, under
   `apps/web/e2e/tmp-*`, deleted afterwards) that signs in as `spike@keyif.local` / `spike12345`, opens the web
   editor directly at `http://127.0.0.1:5173/editor/01a0dde7-2f82-7716-bfcf-3634a972453e` with
   `isMobile: true, hasTouch: true`, viewport 390×844, CDP `Emulation.setCPUThrottlingRate({ rate: 6 })`, waits for
   the models, starts a CDP performance trace (`Tracing.start` or `page.context().tracing` + Chrome
   `Profiler`), performs a 5-second touch/pointer drag of one sofa, stops, and prints: average frame time and fps
   during the drag (use the `?perf=1` meter or rAF timing), and the top 15 self-time JS functions / scopes
   (from the CPU profile) plus GPU/raster time if available. Also run the same drag on "Spike — typical"
   (`01a0dcfa-e454-77df-acab-efb790c83bbd`) for comparison. Paste both tables in your report.
2. **Fix the dominant cost(s)** for the touch tier with the smallest possible change in the editor code (teammates
   are actively editing it: keep diffs tiny and local, no refactors, desktop behaviour unchanged). Typical fixes:
   memoise per-item components so only the dragged item re-renders; avoid cloning per render; skip overlays /
   shadow refresh / expensive checks while `dragging` and do them once on drop.
3. Re-run the profile after the fix and report before/after fps for both designs.

## Verify

`pnpm test`; scoped eslint on changed files; web typecheck (only the known `favorites.api.ts` errors);
`cd apps/web && npx playwright test e2e/editor.spec.ts --project=mobile --reporter=line` and `--project=desktop`
(behaviour unchanged). Delete the temporary profiling spec. Do not restart the tmux servers. Do not commit.
Report the profile tables, the root cause, the diff (`git diff --stat`), and anything I should re-test on the phone.
