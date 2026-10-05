# M4-02 — 3D product preview: an isolated web viewer page and a "3D" mode in the mobile media viewer

Status: done (M4-02 commit)

Branch `feature/mobile-m4`, after M4-01. SRS: FR-CAT-13 (media viewer modes; modes that are not implemented are
absent), FR-DSN-14 (a bounding-box proxy at the correct size while an asset loads; never a blank or zero-scale
object), FR-MOB-05 (touch targets ≥ 10 mm), NFR-USE-08.

## Decision (made by the product owner — do not change)

The 3D preview is a **new, isolated web page**. Dilara's open `feature/editor` branch rewrites `apps/web/src/editor/*`,
so do **not** import or change editor store/scene code. The page may reuse small leaf helpers only when they are
already exported and untouched by that branch (e.g. the GLTF/meshopt loading setup). When unsure, write the few lines
locally.

## Today (verified — read these first)

- The web has no 3D product viewer. `apps/web/src/components/catalog/MediaViewer.tsx` shows photos only.
  `@react-three/fiber`, `@react-three/drei` 10.7.8 and three 0.186 are available. The editor loads GLBs with drei
  `useGLTF` (see `editor/three/PlacedItemMesh.tsx` for the meshopt decoder setup).
- `GET /api/v1/products/{slug}` returns `asset {glbUrl, mobileGlbUrl, usdzUrl, …}` (see
  `packages/api-client/src/schema.d.ts` `ProductDetailAssetResponse`) and the product dimensions in metres. Assets are
  served from `ASSET_PUBLIC_URL` (MinIO/RustFS, CORS already used by the editor).
- Web embed helpers in `apps/web/src/embed/host.ts`:
  - `isEmbedded()`, `postToHost(message)` (zod `WebToHost`: `ready`, `error`, …), `allowedParentOrigins()`;
  - `EmbedHost` (editor-only navigation guard; the viewer does not need it);
  - `main.tsx` `bootstrapEmbed()`.
- Mobile:
  - `src/app/product/[slug]/media.tsx` is the full-screen photo viewer. The M1-03 brief left 3D "absent until M4".
  - `src/editor/bridge.ts` has `createWebViewTrust(origin)`, `originOf`, `hostMessageScript` and the WebView security
    settings used by `src/app/editor/[designId].tsx`. Reuse the same trust rules: origin whitelist, external links in
    the browser, no shared cookies.
  - `src/app/editor/[designId].web.tsx` shows the iframe variant for Expo web.

## What to build

### Web

1. Route `/embed/product/:slug`:
   - Public (no auth), full screen, outside the normal app layout, lazy-loaded so the main bundle does not grow.
   - Render the product GLB. Use `mobileGlbUrl` when the embed host is the app (`?host=app` or `isEmbedded()`),
     otherwise `glbUrl`.
   - Orbit (one finger) and pinch zoom (drei `OrbitControls`, damping, no pan past the model, polar angle clamped
     above the floor).
   - The camera fits the model on load. Use neutral three-point lights and a soft contact shadow; **no network HDR**.
   - A dimension caption "W × D × H cm".
   - While the GLB loads, show a wireframe box at the product's real dimensions (FR-DSN-14).
   - Error state: no asset, 404, or a load error.
   - Post `ready` / `error` to the host via `postToHost` when embedded.
   - Add a route-level test (vitest + testing-library with the canvas mocked) for the loading box, the error state and
     URL selection.
2. The page must work in both parents: the RN WebView (`host=app`) and the Expo web iframe (`host=app-web`). Allowed
   parent origins are the same as for the editor.
3. i18n tr/en for the few strings (loading, error, dimensions label).

### Mobile

4. Media viewer (`src/app/product/[slug]/media.tsx`): a segmented control "Photos / 3D".
   - The **3D segment only exists when the product has a 3D asset**.
   - 3D shows the viewer page in a WebView: `src/product/ProductViewer.tsx` native, `ProductViewer.web.tsx` iframe.
     Use the same trust/security settings as the editor.
   - Loading overlay until `ready`, an error state with retry, and reload on `onContentProcessDidTerminate` /
     `onRenderProcessGone`.
   - While the 3D segment is shown, disable the swipe between photos; one finger orbits. The close button stays.
5. Product detail: the gallery gets a small "3D" badge button that opens the media viewer directly in 3D mode
   (`media?mode=3d`), only for products with 3D.
6. Tests:
   - jest: segment presence with and without an asset, the viewer URL builder, the trust decisions.
   - Mobile web e2e (`e2e/web/product3d.spec.ts`): a product with 3D → the badge → the 3D segment → the iframe loads
     `/embed/product/<slug>` and reports `ready` (the overlay disappears). A product without 3D has no segment and no
     badge.
   - Web Playwright spec for `/embed/product/<slug>`: the canvas renders, no console errors, and the error page for an
     unknown slug.
   - Maestro `product3d.yaml` (iOS simulator).

## Out of scope

AR (M7), editor changes, variant switching inside the viewer, zoom on photos (already done).

## Verify

- `pnpm test`; `pnpm lint` / `pnpm typecheck` (only the known web failures allowed).
- Web Playwright spec (desktop + mobile).
- Mobile: eslint, typecheck, jest, full `test:e2e:web`, Maestro on the booted simulator (Metro
  `http://localhost:8081`).
- Do not restart servers in `keyif:servers` (tell me if Vite needs `--force`). Do not commit.

Report the files (list every web file separately), test output and what to check by hand on the phones (orbit and
pinch feel, loading box, memory on the S24).
