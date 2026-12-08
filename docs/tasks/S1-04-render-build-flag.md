# S1-04 — Render in a non-production build

Status: in-progress (architect review 1 folded in; owner 2026-12-08: R1 approved with a user-chosen time budget, R2 and
R4 approved; R3 approved for this part, the renoda.app switch-on is a later owner decision, see §2.1)

Source: `~/projects/handoffs/01-cekim-hazirligi/HANDOFF.md` §4; ClickUp https://app.clickup.com/t/z8tj1j2xbc. Base:
`origin/main` `32e3458b9` (S3 landing merged: `infra/docker/web.Dockerfile` now also builds `apps/landing`,
`docker-compose.tunnel.yml`, `Caddyfile.tunnel` and `.env.production.example` changed). This part builds on that state.

## 1. Today (verified 2026-12-08)

- `VITE_RENDER=true` adds a Render action (Kamera menu, walkthrough button) and the lazy WebGPU path tracer; anything else
  strips the render code and denoiser weights from the bundle (gates: `EditorShell.tsx`, `chrome/CameraMenu.tsx`,
  `render/RenderEntry.tsx`, `three/Viewport.tsx:376` RenderBridge; `.env.example:188-191` documents it).
  `renderImports.test.ts` checks the source import graph only, not `dist/`.
- The web image never gets it: `infra/docker/web.Dockerfile` has ARGs for MAPTILER, DEFAULT_SPOTS, ROOM_MATCH(_CALIBRATION),
  SURFACE_HOSTS (+ the landing ARGs), not RENDER; `docker-compose.tunnel.yml` `web.build.args` likewise;
  `infra/deploy.sh` builds through prod + tunnel compose with `--env-file`, so a compose arg is the only way in.
- Render sizes: long side 1280 ("standard") or 1920 ("large") (`render/renderSession.ts:27`), aspect from the live canvas
  (`renderPrepare.ts:38`), camera = the live editor camera. Refusals: plan view, a non-perspective camera, a camera
  outside the room (`buildRenderScene.ts:127-134`). The output is the path-traced scene only (editor overlays are
  `renderExclude`-tagged), so it is already UI-free. Delivery: PNG via save/share (`RenderView.tsx:44`).

## 2. Decisions for the owner

- **R1. Shot size and quality.** Recommendation: a third size "Çekim · 2400 px": width 2400, height from the aspect, rounded
  to even pixels as every render size is today (`exposure.ts:185`; H1 becomes 2400×1276, cropped by one row afterwards if
  exact 1275 matters). Capped at 7.5 MP (2400×3000 fits; taller frames are refused with a message) because one GPU
  buffer of w·h·16 bytes must fit the 128 MiB floor (`renderTracer.ts:88-92`, `gpuCapability.ts:64-67`). The tracer's
  budget is per pass, not per pixel (400 spp or 60 s, `renderSession.ts:25-26`), so a 2400 frame gets 3-8× fewer samples
  per pixel and more noise. Recommendation: the shot size scales the time cap with the pixel count, up to 240 s, and the
  denoise timeout to 120 s. Alternative: keep 60 s and accept more noise.
  **Owner 2026-12-08:** approved, and the time budget is the user's choice because render speed depends on their
  computer: a "Süre" choice in the render view, "Hızlı · 60 sn" (today's budget) or "Yüksek kalite · 240 sn" (the
  pixel-scaled budget above, denoise timeout 120 s), default "Hızlı"; remembered per browser (localStorage, wrapped in
  try/catch). The choice applies to every size; the 7.5 MP cap stays.
- **R2. Render from a saved camera.** Recommendation: the render view gets a "Kamera" choice: "Şu anki görünüm" (default)
  or a saved camera. Only cameras the render accepts are listed: 3D (ORBIT) cameras inside the room (`REFUSED_MODES`
  refuses TOP_3D, DOLLHOUSE, ELEVATION; `CAMERA_OUTSIDE` refuses cameras outside). Picking one cancels any running
  render, restores it **instantly** (a new `instant` flag on the S1-01 restore request; the rig's flyTo already has an
  instant path, `CameraRig.tsx:386-390`), waits until the pose source reports the camera at rest on that pose, then
  prepares the render with the camera's saved `aspect` (the render camera is its own clone with
  `camera.aspect = options.aspect`, `buildRenderScene.ts:275-281`, so no canvas resize is needed; vertical framing is
  exact, horizontal is what was framed at save time).
- **R3. Where a render-enabled build runs.** Recommendation: in this part only the build arg and the documentation; no new
  live service or host. Documented ways: (a) local dev with `VITE_RENDER=true` in `.env`; (b) a local production-like
  build `VITE_RENDER=true pnpm --filter @keyif/web build` + `vite preview`; (c) an image built with
  `--build-arg VITE_RENDER=true` under its **own repository name** (never `renoda/web:*`: `deploy.sh:57-63` keeps the three
  newest `renoda/web` tags for rollback, so a stray tag could push one out). Serving it on an Access-protected host is a
  later owner decision. `renoda.app` stays off: the arg defaults to empty everywhere.
- **R4. Shot S2 (villa bird's-eye) is outside the room**, so the render refuses it (`CAMERA_OUTSIDE`). Recommendation:
  leave the refusal (out of scope); S2 comes from a presentation-mode (S1-02) screenshot at 2400×1500 window size.

## 2.1 When renoda.app could switch it on (owner question, not decided here)

Conditions proposed for the owner, none of them part of S1-04: (1) S1-03 (all of 03a-03c) merged and live, so the editor
and the render agree on light; (2) a real-GPU test on the team's own desktops and laptops at 1280 / 1920 / 2400 in both
time budgets, recording time, samples and outcome; (3) the bundle cost checked (the render chunk and denoiser weights load
only when Render is pressed, so the editor's first load should not change — to be measured); (4) a product decision on who
gets it (everyone, a plan, or vendors/admin only) and how phones and browsers without WebGPU are told; (5) then one
`VITE_RENDER=true` in the live env file and a normal `deploy.sh origin/main`, after the owner's go.

**Owner 2026-12-08:** conditions accepted. (2) The real-GPU test runs on an RTX 4070 Ti desktop and a Mac. (4) Render is
for everyone; devices without WebGPU (phones, unsupported browsers) keep today's refusal message (`gpuCapability.ts`),
to be reviewed in that test. The live switch-on itself still waits for (1)-(3) and the owner's go.

## 3. Changes (R1-R4 as recommended)

- `infra/docker/web.Dockerfile`: `ARG VITE_RENDER=` / `ENV VITE_RENDER=$VITE_RENDER` beside the other VITE args, before
  the web `vite build` (the S3 landing layers stay after it), commented "LV-8i render; empty = off; `true` only for a
  non-production image".
- `infra/docker-compose.tunnel.yml`: `VITE_RENDER: ${VITE_RENDER:-}` in `web.build.args`. Check whether a staging web
  image is built from another args list and extend it too if so.
- `infra/.env.production.example`: `VITE_RENDER=` with "leave empty for renoda.app (owner decision)".
- `infra/deploy.sh`: unchanged (verified by reading).
- Docs: a "Render build" section in `docs/ops/deploy-ai-server.md` §3 (where the tunnel build lives) with R3 (a)-(c), the
  own-repository-name rule and the warning.
- Web: the shot size in `renderSession.ts` (by width, pixel cap, scaled time/denoise budget); the R2 camera choice
  (`restoreCamera(id, { instant: true })`, readiness via `readSavedCameraSource()` matching the pose within 1e-6 with a
  2 s timeout); `RenderServices.prepare` takes `{ width | longSide, aspect }`; `data-width` / `data-height` on the render
  view for tests; i18n tr/en.

## 4. Acceptance

- Bundle check (primary, light on the shared box): `nice vite build` of apps/web twice, with `VITE_RENDER=` and
  `VITE_RENDER=true` set in the process environment (the repo-root `.env` would otherwise leak in, `envDir: '../..'`):
  without the flag no `*.tza` under `dist/assets` and no chunk containing a tracer-only literal (`WebGPUPathTracer`, the
  readback WGSL); with it, both present (match on content, chunk names are hashed).
- Optional image check: `nice docker build -f infra/docker/web.Dockerfile -t s1-render-check:off .` and `:on` with the
  build arg, the same dist assertions inside the image, then `docker image rm` both exact tags. Never `renoda/web:*`,
  never `docker image prune`, never compose against prod/tunnel, never `deploy.sh`.
- `ENV_FILE=.env.production.example docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml
  --env-file infra/.env.production.example config` shows `VITE_RENDER: ""` under web build args (config only).
- Web unit tests: the shot size (2400 wide at 16:9, 4:3, 4:5, the 7.5 MP refusal), the time/denoise budget scaling, the
  camera choice (only renderable cameras listed, instant restore, render waits for the pose, saved aspect passed),
  RenderView tests updated for the new `prepare` signature.
- Playwright with `VITE_RENDER=true` (mocked API, port 5355): open the render view, pick a saved camera, assert
  `data-width`/`data-height` via an injected capability/start stub (headless Chromium has no WebGPU; the tracer is not
  run).
- Manual (owner, real GPU): one render at 2400×1276 and one at 2400×3000 from saved cameras, recording `data-samples`,
  `data-denoised`, `data-outcome`.

## 5. Not touched

The render pipeline itself, the live site, `renoda.app` configuration, Caddyfiles, deploy runs.

## 6. Validation (2026-12-08, branch `s1-04-render`)

Implemented as §3. Decisions made in implementation:

- Quality budget reference: the 1280×720 frame = 60 s (the frame the 60 s default was set for). "Yüksek kalite" cap =
  clamp(round(60 · w·h / 921 600), 60, 240) s, denoise 120 s: 1280×720 → 60 s, 1920×1080 → 135 s, 2400×1276 → 199 s,
  2400×1350 → 211 s, 2400×1800 and taller → 240 s. "Hızlı" stays 60 s / 60 s at every size. Remembered under
  `keyif.render.budget` (read and write in try/catch; falls back to "Hızlı"). At 1280 the two caps are equal (only the denoise timeout differs).
  **Owner 2026-12-08:** "Yüksek kalite" keeps this pixel-scaled budget (60-240 s; option a, not a flat 240 s), and after a
  render from a saved camera the editor stays on that camera (as implemented).
- The 7.5 MP cap applies to every size (only the shot size can reach it); refusal `TOO_LARGE`. A saved camera that does not
  reach its pose within 2 s is refusal `CAMERA_NOT_READY`. The size, time and camera choices are also shown under a refusal or
  a prepare failure, so a refused current view can be left by picking a saved camera.
- Camera list: ORBIT cameras whose eye is inside the effective room (same `insidePolygon` / floor / ceiling test as
  `CAMERA_OUTSIDE`), in `renderCamera.ts`. Restore = `restoreCamera(id, { instant: true })` (new optional `instant` on
  `CameraRestoreRequest`; the rig passes it as the `cut` of `flyTo`), then polling `readSavedCameraSource()` every 30 ms until
  mode, position, target and fov match within 1e-6. `RenderServices` gained `restoreCamera(id)`; `start` takes the budget as a
  third argument; `prepare` takes `{ longSide } | { width }` plus an optional `aspect`.
- After a render from a saved camera the editor stays on that camera and its mode (S1-01 restore semantics: the restore is a
  normal camera change, closing Render does not fly back); covered by `renderCamera.test.ts` and `RenderView.test.tsx`.
- Review fixes: `CAMERA_NOT_READY` has its own Retry (re-picking the same camera fires no change event); the camera wait takes
  `{ isStale, signal }` from the view and stops polling (and clears its timer) when the run ends (another choice, Kapat, unmount);
  the bundle check also asserts that no `.js` of either build contains `__keyifRenderStub`.
- Browser test seam: `window.__keyifRenderStub` (capability / start only), behind a literal `import.meta.env.DEV` ternary. It is
  absent from the production JS (only the `.map` source file mentions it).
- Staging: no other web build-args list exists in the repo (only `docker-compose.tunnel.yml` builds `web.Dockerfile`).
  `infra/deploy.sh` unchanged.

Results:

- `node apps/web/scripts/check-render-bundle.mjs` (two `nice vite build`s, `VITE_RENDER` set in the process env, separate
  out dirs under `$TMPDIR`): off → 48 js files, no `*.tza`, no chunk with the readback-WGSL literals; on → 52 js files,
  `rt_hdr_alb_nrm-*.tza`, both literals in `renderTracer-*.js`. `WebGPUPathTracer` is not used as a marker: the minifier
  renames it (absent from both builds). `--dist <dir> on|off` checks an existing dist (e.g. copied out of an image).
- Optional image check: **skipped**. Load average was about 13 on 16 cores with the live stack running (66 containers), and two
  full image builds would add a lot. Run it later as in §4 with the script's `--dist` mode.
- `env -u VITE_RENDER ENV_FILE=.env.production.example docker compose -f infra/docker-compose.prod.yml -f
  infra/docker-compose.tunnel.yml --env-file infra/.env.production.example config` (config only): `web.build.args`
  includes `VITE_RENDER: ""`.
- `pnpm --filter @keyif/web typecheck`: pass. `npx eslint apps/web --max-warnings 0`: pass.
- `npx vitest run src/editor src/i18n` (apps/web): 410 files passed, 1 skipped; 5055 tests passed, 3 skipped. New or changed tests:
  `renderChoices.test.ts` (2400 wide at 16:9 / 4:3 / 4:5, H1 2400×1276, the 7.5 MP refusal, budget scaling, storage that
  throws), `renderCamera.test.ts` (only renderable cameras, instant request, waiting for the pose, saved aspect, 2 s timeout),
  `RenderView.test.tsx` (new `prepare` signature, shot size and data-width/height, budget, camera order cancel → restore →
  prepare with aspect, CAMERA_NOT_READY), `renderSession.test.ts` (cap and denoise timeout from options),
  `CameraRig.savedCameras.test.tsx` and `editor.savedCameras.store.test.ts` (instant restore), `render.i18n.test.ts`.
- Playwright `pnpm exec playwright test -c playwright.render.config.ts` (port 5355, `VITE_RENDER=true`, mocked API, injected
  capability and start): 1 passed. A saved camera with aspect 1.25 gives `data-width`/`data-height` 1280×1024 (standard) and
  2400×1920 (shot). The live camera is on the saved pose within 1e-6. The session got 60 s / 60 s, then 240 s / 120 s for
  "Yüksek kalite". Added to `testIgnore` of `playwright.config.ts`.
- Manual real-GPU renders (§4 last item): owner, not run here.
- Rerun after the review fixes: typecheck pass; eslint `apps/web` pass; vitest `src/editor src/i18n` 410 files passed, 1
  skipped, 5062 tests passed, 3 skipped; bundle check ok (off: 48 js, no `.tza`, no tracer literal; on: 52 js, `.tza` and both
  literals in `renderTracer-*.js`; `__keyifRenderStub` in 0 js files in both); render Playwright on 5355: 1 passed.
