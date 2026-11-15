# Third-party code in the web app

Runtime libraries recorded for licence review. No GPL/AGPL code ships in the app.

| Name | Version | Licence | Use |
| --- | --- | --- | --- |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | 2.0.4 | MIT | QR code of the app scan link on the "New room" page (P3-2i), rendered as inline SVG |

## Bundled into `@keyif/scene-engine` (web app and phone app)

`packages/scene-engine/tsup.config.ts` lists `polygon-clipping` and `earcut` in `noExternal`, so tsup copies them
into `packages/scene-engine/dist` (the build output holds one copy of each, and no other `node_modules` package).
`polygon-clipping` depends on `splaytree` and `robust-predicates`; neither is listed in the scene-engine
`package.json`, so tsup bundles them as well. The web app (Vite) and the phone app (Metro: the native JS bundle and the
WebView editor) consume that dist, so all four ship in both. Versions are the ones pinned in
`packages/scene-engine/package.json` and resolved in `pnpm-lock.yaml`. Licence texts below are copied from the
installed packages under `node_modules/.pnpm`. All four are permissive; no GPL/AGPL code.

| Name | Version | Licence | Use |
| --- | --- | --- | --- |
| [polygon-clipping](https://github.com/mfogel/polygon-clipping) | 0.15.7 | MIT | Polygon difference and intersection for room polygons and stairwell openings (P3-6) |
| [earcut](https://github.com/mapbox/earcut) | 3.0.2 | ISC | Triangulation of polygons with holes (P3-6) |
| [splaytree](https://github.com/w8r/splay-tree) | 3.2.3 | MIT | Dependency of polygon-clipping (sweep-line status tree) |
| [robust-predicates](https://github.com/mourner/robust-predicates) | 3.0.3 | Unlicense (public domain) | Dependency of polygon-clipping (`orient2d` robust orientation test) |

### Copyright notices

- **polygon-clipping** 0.15.7, MIT: Copyright (c) 2018 Mike Fogel \<mike@fogel.ca\>, which covers everything not
  specially attributed to others. Copyright (c) 2016 Alexander Milevski \<info@w8r.name\>, which covers all portions
  originally part of [w8r/martinez](https://github.com/w8r/martinez), from which the project was forked on
  2 February 2018 (attribution as stated in its `LICENSE.md`).
- **earcut** 3.0.2, ISC: Copyright (c) 2024, Mapbox.
- **splaytree** 3.2.3, MIT: Copyright (c) 2019 Alexander Milevski \<info@w8r.name\> (from the licence section of its
  `Readme.md`; the package has no separate licence file).
- **robust-predicates** 3.0.3, Unlicense: dedicated to the public domain (the `LICENSE` file has no copyright line;
  the package author is Vladimir Agafonkin).

The MIT, ISC and Unlicense texts are in each package's licence file (`LICENSE.md`, `LICENSE`, `Readme.md`) in the
installed package. The MIT and ISC notices above must stay with any redistribution of the bundle.

### Other earcut copies in the dependency tree

`earcut` 3.2.3 (ISC, Copyright (c) 2024, Mapbox) is a transitive dependency of `maplibre-gl` 6.9.0 (web and mobile
`package.json`). It is not part of the scene-engine bundle. `earcut` 3.0.2, the version scene-engine depends on, is
also resolved for `@cesium/engine` 26.3.0 (`pnpm-lock.yaml`).

## Dev-only render spike (LV-8i 8i-1a), not in the production bundle

Reached only through the route `/dev/render-spike`, which is registered when `import.meta.env.DEV` or `VITE_RENDER_SPIKE=true`; a normal
production build contains none of it (checked: no spike chunk and no `.tza` file in that build). All permissive. Weights are bundled as a
same-origin asset (`apps/web/src/dev/render-spike/weights/`), never fetched from a third-party host.

| Name | Version | Licence | Use |
| --- | --- | --- | --- |
| [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer) | 0.0.27 | MIT | WebGPU path tracer (copyright 2021 Garrett Johnson) |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | 0.9.16 | MIT | BVH the tracer builds on (a second copy beside the 0.8.3 that drei brings) |
| [xatlas-web](https://github.com/mozillareality/xatlas-web) | 0.1.0 | MIT | Peer dependency of the tracer; only its WebGL path uses it, not imported by the WebGPU entry |
| [oidn-webgpu](https://github.com/pissang/oidn-webgpu) | 0.6.0 | MIT | Open Image Denoise network on WebGPU (copyright 2024 pissang) |
| [@petamoriken/float16](https://github.com/petamoriken/float16) | 3.9.3 | MIT | Dependency of oidn-webgpu |
| Open Image Denoise weights `rt_hdr_alb_nrm.tza` (HDR, albedo + normal guides) | from RenderKit/oidn-weights; SHA-256 e586ef2f...59e1a, byte-identical to the copy in pissang/oidn-webgpu | Apache-2.0 | Denoiser network weights; licence text at `apps/web/src/dev/render-spike/weights/LICENSE.txt` |
