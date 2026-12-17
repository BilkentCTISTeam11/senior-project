# S7-06f — Safari light bake: WASM WebP fallback, clear errors

Owner request 2026-12-14 (after S7-06a, which moved the bake to lossless WebP).

## Problem

On Safari, "Işığı pişir" fails at upload with `Invalid WebP lightmap for dayShell (format must be WebP and dimensions <=
1024px)`. Safari's canvas cannot encode WebP: `toBlob` / `convertToBlob({ type: 'image/webp' })` silently return PNG,
which the API (sharp metadata check) rejects. The message mixes two causes, so the user cannot tell what went wrong.

The 1024 in the message is **not a hard-coded limit**: `validateWebp` compares the image with the bake's requested
`resolution`, which the web takes from the plan (`entitlements.bakeMaxResolution`, 2048 on paid plans) and the atlas planner
reduces to the smallest power of two that fits. The only fixed cap is the item atlas (`min(1024, plan)`, S7-06c), by design.

## Changes

1. **Web encoder** (`apps/web/src/editor/bake/webpEncode.ts`, `webpEncode.worker.ts`):
   - `encodeLightmapToWebp` tries the canvas first and checks the bytes (RIFF … WEBP). If the canvas returns anything
     else (or throws), it encodes with `@jsquash/webp` (libwebp compiled to WASM, Apache-2.0; libwebp BSD-3) in a module
     worker. The result is remembered for the page, so later images go straight to the worker.
   - Same output contract as the canvas path: `quality >= 1` → lossless (`lossless: 1, exact: 1`), so the decoded pixels
     are identical to the canvas path's; `quality < 1` (the 3.8 MB fallback) → lossy at `quality × 100`.
   - The worker and its WASM are loaded only on that fallback (dynamic `new Worker(new URL(...))`); Chrome/Edge never
     download them. Vite: `optimizeDeps.exclude: ['@jsquash/webp']` so the WASM URL (`new URL(…, import.meta.url)`)
     resolves in dev; production bundles the worker and WASM as assets.
   - The pre-trace probe (`assertWebpEncoder`) goes through the same function, so Safari passes it via WASM. If both fail
     (no module workers / WASM), the bake stops before tracing with `editor.bake.webpUnsupported` (Turkish text).
2. **API errors** (`design-bakes.service.ts` `validateWebp`), separate codes, each with `field`:
   - `BAKE_FILE_INVALID` — empty or over 4 MB (unchanged).
   - `BAKE_FILE_NOT_WEBP` — readable image of another format (`details.format`, e.g. `png`).
   - `BAKE_FILE_UNREADABLE` — not a decodable image.
   - `BAKE_FILE_DIMENSIONS` — WebP larger than the bake's resolution (`details: { width, height, maxDimension }`).
3. **Web messages**: `startClientBake` maps the three new codes to Turkish/English i18n texts
   (`editor.bake.uploadNotWebp`, `uploadUnreadable`, `uploadDimensions`).

## Tests

- Web: the WASM path round-trips a lightmap losslessly (decode = input bytes) and produces `VP8L`; the encoder falls back
  when the canvas returns PNG and remembers it; the probe passes with the fallback.
- API: PNG → `BAKE_FILE_NOT_WEBP`, oversize WebP → `BAKE_FILE_DIMENSIONS`, garbage → `BAKE_FILE_UNREADABLE`.
- Manual (owner, not possible in this container): bake on Safari (macOS) after deploy.

## Licences

`@jsquash/webp` 1.5.0 — Apache-2.0 (bundles libwebp, BSD-3-Clause); dependency `wasm-feature-detect` — Apache-2.0. No
GPL/AGPL.

## Architect review (2026-12-14) — decisions

- **Blocker, fixed:** Vite's default `iife` worker format cannot code-split jSquash's dynamic glue import →
  `worker: { format: 'es' }`. Verified with `vite build`: `webpEncode.worker-*.js`, `webp_enc{,_simd}-*.js` and both
  `.wasm` assets are emitted. The MapLibre worker (`?worker&url`) builds as one self-contained file either way.
- **Accepted:** lossless requests require a `VP8L` canvas result (a lossy WebP at 1.0 falls back to WASM); worker jobs
  are queued one at a time with the timeout starting at post, a timeout terminates the worker and fails the queue, and the
  worker is released after every bake (done, failed, cancelled) and after a failed probe; API puts `field` inside
  `details` when `details` is set (the exception filter keeps only `details`); the API sniffs magic bytes before libvips
  (only RIFF/WEBP is parsed; PNG/JPEG/GIF → `BAKE_FILE_NOT_WEBP`, anything else → `BAKE_FILE_UNREADABLE`); probe pixels
  opaque; `BAKE_FILE_INVALID` mapped to a Turkish text; `webpUnsupported` now says "update your browser".
- **No CSP today** blocks WASM or workers (no app CSP in `index.html` or `infra/Caddyfile*`). If one is added it needs
  `script-src 'self' 'wasm-unsafe-eval'` and `worker-src 'self'`.

## Evidence

- Node: WASM lossless round-trip is byte-exact and `VP8L`; fallback and queue/timeout behaviour unit-tested.
- Chromium (dev server, real module worker + WASM): 1024² encoded in 324 ms, `VP8L`, decoded pixels identical (0 diffs).
- Safari itself could not be run in this container (no WebKit); the owner checks a bake on Safari after deploy.
