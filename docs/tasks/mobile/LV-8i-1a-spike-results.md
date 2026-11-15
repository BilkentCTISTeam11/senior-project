# LV-8i-1a — browser render spike: results (2026-11-15)

Verdict: **GO** for 8i-1 on desktop WebGPU. Spec: `LV-8i-render-lighting.md` §9. Spike code:
`apps/web/src/dev/render-spike/` (dev-only route `/dev/render-spike`, only with `vite dev` or
`VITE_RENDER_SPIKE=true`; no API, no login). It is an experiment, to be replaced by 8i-1b–d.

> 2026-11-15, 8i-1c/1d: the spike folder and its route are deleted; its tracer code, device request and denoiser set-up now live in
> `apps/web/src/editor/render/` (`renderTracer.ts`, `gpuCapability.ts`), the weights in `apps/web/src/editor/render/weights/`. The
> spike's calibration scene and photometry helpers stay in git history (commit 95083e73); the units are pinned by the engine tests.

## How it was run

Headless Chromium 153 (Playwright) on the owner's Mac with a real WebGPU adapter (vendor apple, metal-3, not a
fallback adapter), against a private `vite dev` on port 5399, `?auto=1&seconds=20&cycles=10`. Not run: any other
machine, Safari, Windows, the phone's WKWebView, a visible browser window.

## Gates

| Gate | Result |
|---|---|
| WebGPU device with the requested limits | pass (all granted as requested) |
| Tracer loads only as a lazy chunk | pass (135 ms in dev) |
| Units, point light 1000 lm at 2 m over a white floor | measured / analytic = 0.986 |
| Units, spot 1000 lm, 60° full cone (uniform-cone candela) | 0.986 |
| Units, rect area light 1000 lm, 0.6 × 0.6 m | 0.986 |
| GPU validation errors, device lost | none |
| Reference room 1280 × 720, 6 spots, 1 window | 300 samples per pixel in 20 s (0.067 s per sample), first sample 37 ms |
| Denoise with self-hosted weights | pass (289 ms first pass, 179 ms second) |
| 10 open/close cycles next to a live WebGL canvas | all completed, no `webglcontextlost`, frame rate recovered, heap flat (497 MB) |
| Third-party network requests | none (tracer and denoiser fetch nothing off-origin) |
| Page errors | none |

Build (`VITE_RENDER_SPIKE=true`): tracer chunk 1.15 MB raw, about 321 kB gzip; denoiser weights 1.84 MB (does not
compress); the entry chunk contains no tracer code; a normal build contains no spike chunk and no weights.

## What it settles

- Units: the tracer reads `intensity` as candela for point and spot lights and as nits for rect lights; the analytic
  values hold within 1.5 % (the constant 0.986 is the same for all three). three's own spot `power` setter must NOT
  be used (it assumes cd = lm/π); 8i-0 passes the uniform-cone candela.
- A second GPU device beside the WebGL editor canvas is safe on this machine when the live frame loop is paused.
- Packages (all MIT, exact pins): three-gpu-pathtracer 0.0.27 (0.0.28 needs three ≥ 0.187), three-mesh-bvh 0.9.16
  (a second copy beside drei's 0.8.3), xatlas-web 0.1.0 (peer of the tracer), oidn-webgpu 0.6.0 with
  @petamoriken/float16. Weights `rt_hdr_alb_nrm.tza`: Apache-2.0, byte-identical to Intel's oidn-weights file,
  bundled same-origin. Recorded in `apps/web/THIRD_PARTY.md`.

## What it does not settle

- The real editor scene (catalogue GLBs, textures, glass, curtains, recesses, coplanar finish layers): 8i-1b.
- Lamp bodies blocking their own light, the daylight model: 8i-0 / 8i-1b.
- Memory and time on weaker GPUs, Safari, and the phone; the texture-array limit of the tracer with many textures.
- Image quality judgement by a person: the reference image shows bounce light and soft spot shadows, on a toy room.
- `WebGPURenderer` can fall back to WebGL2 silently; the spike creates the device itself and checks the backend. The
  product code must do the same.
