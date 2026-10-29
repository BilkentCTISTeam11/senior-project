# M7-03a — Accept USDZ as a vendor scan source (API + worker)

Status: implemented and verified on 2026-10-09; dev DB migration remains owner-run

Branch `feature/mobile-m7`, after M7-02. Read `docs/tasks/mobile/M7-00-plan.md` and `M7-02-ar-preview.md` (same Blender
plumbing). SRS: FR-AST-01/02 (vendor scan upload and conversion), NFR-SEC-04 (content sniffing), CON-06 (asset budget),
CON-07 (metres, Y-up).

## Decisions (product owner, 2026-10-09 — do not change)
1. Object capture (M7-03b) uploads the scan as a **vendor product asset**: tier `TIER3_VENDOR_SCAN`, through the
   existing `POST /vendor/products/:productId/assets/upload`. It then goes to admin review like any vendor scan (V26).
   No customer-owned objects.
2. The iPhone produces USDZ. **The worker converts USDZ to GLB with Blender** (same `local` / `docker` / `off` modes as
   FBX). Nothing converts on the phone.
3. This is the backend owner's area: keep the change small and mirror FBX. It is announced in the PR.

## Today (verified)
- `apps/api/prisma/schema.prisma`: `enum AssetSourceFormat { GLB GLTF OBJ FBX GENERATED }`.
- `apps/api/src/assets/vendor-assets.controller.ts`:
  - `detectFormat()` sniffs the content (glTF magic, FBX header, glTF JSON, OBJ lines) and falls back to the extension;
  - unknown → 400 `ASSET_FORMAT` ("Upload a .glb, .gltf (embedded), .obj or .fbx…");
  - `MAX_RAW_UPLOAD` is 60 MB;
  - the job gets `sourceFormat`.
- `packages/jobs/src/index.ts`: `sourceFormat: Exclude<AssetSourceFormat, 'GENERATED'>`.
- `apps/worker/src/pipeline.ts` `processAsset`: `switch (job.sourceFormat)` → `fbxToGlb` etc., then
  `normalizeGlb` / `validateGlb` against the budget (triangles, file size, `TEXTURE_OVER_BUDGET` when a texture is
  larger than `ASSET_MAX_TEXTURE_PX`, declared dimensions), then `ADMIN_REVIEW`, the mobile derivative and (M7-02) the
  USDZ derivative.
- `apps/worker/src/convert.ts`: `blenderConvert()` and `ConversionError` codes (`FBX_UNAVAILABLE`, `FBX_CONVERSION`,
  `USDZ_UNAVAILABLE`, `USDZ_CONVERSION`).
- Admin model review (web) and the vendor asset list show `sourceFormat` and tier.

## What to build
1. **Prisma:** add `USDZ` to `AssetSourceFormat`.
   - Write the migration by hand: put `ALTER TYPE "AssetSourceFormat" ADD VALUE 'USDZ';` alone in a new folder dated
     after the newest one (`20261006190000`), the same way as `20260930170000`. Do not run `migrate dev`.
   - Regenerate the Prisma client and `@keyif/api-client` (its `check` must pass).
2. **API sniffing** (`detectFormat`):
   - Check for USDZ right after the glTF and FBX magic checks and **before any text check**. The OBJ regex can match
     a line inside a binary zip.
   - USDZ is an uncompressed zip whose **first** local file entry ends in `.usdc`, `.usda` or `.usd`, the same check as
     `ARUsdzDownload.validFile` in M7-02:
     - the buffer starts with `PK\x03\x04`;
     - the name length is at offset 26;
     - the name is at offset 30;
     - require `buffer.length >= 30 + nameLength`.
   - Only the content decides. A `.usdz` extension on any other content stays `ASSET_FORMAT`, and other zips are
     rejected.
   - Update the `ASSET_FORMAT` message and the Swagger summary to list `.usdz`.
3. **Jobs:** `packages/jobs/src/index.ts` declares its own union (`'GLB' | 'GLTF' | 'OBJ' | 'FBX' | 'GENERATED'`).
   - Add `'USDZ'` there and in `apps/web/src/vendor/products.api.ts` (≈104).
   - Run `pnpm --filter @keyif/jobs build`, because the API and the worker import `dist`.
4. **Worker `usdzToGlb(usdz: Buffer): Promise<Buffer>`** in `convert.ts`.
   - **Blender off:** `off` → `ConversionError('USDZ uploads need the 3D converter, which is not available here. Upload
     a GLB instead.', 'USDZ_SOURCE_UNAVAILABLE')`. It is user-facing like FBX: the vendor sees it as the rejection
     reason.
   - **Failures:** use `blenderConvert(raw, 'usdz', 'glb', USDZ_IMPORT_SCRIPT, 'USDZ_SOURCE_CONVERSION')`.
   - **Script arguments:** `maxTriangles` and `maxTexturePx` from the asset budget.
   - **Scale and axis:**
     - open the stage with `pxr` and read `UsdGeom.GetStageMetersPerUnit` and `UsdGeom.GetStageUpAxis`; print both
       (the job log shows them);
     - USD falls back to 0.01 when `metersPerUnit` is not authored, so do not assume 1;
     - import with `bpy.ops.wm.usd_import(filepath=src, scale=mpu)`, and set `apply_unit_conversion_scale=False` when
       that property exists (Blender 4.2 and 5.2 differ);
     - the result must be in metres.
   - **Triangle budget:** if the triangle count is over `maxTriangles`, add a Decimate (collapse) modifier with
     `ratio = 0.98 * maxTriangles / count`; `export_apply=True` applies it.
   - **Texture budget:**
     - scale every image larger than `maxTexturePx` down, keeping the aspect ratio;
     - then call `img.pack()` (otherwise a packed image can export its original bytes);
     - export with `export_image_format='JPEG'` so two 2K maps stay well under 5 MB.
   - **Export:** `export_scene.gltf(export_format='GLB', export_apply=True, export_yup=True, export_image_format='JPEG')`.
   - It must run on **Blender 4.2.3** (production docker image) and on **5.2** (local). Guard version-specific options
     the same way M7-02 does (check `get_rna_type().properties`).
   - Same timeouts and `--network none` as FBX.
5. **Pipeline:** `case 'USDZ': glb = await usdzToGlb(raw)`. Everything after it stays unchanged: normalise, validate,
   ADMIN_REVIEW and the derivatives.
6. **Web texts and display** (facts: the web shows the raw `sourceFormat` and has no label map; the upload inputs in
   `VendorModelPage.tsx` ≈179 and `VendorProductEditPage.tsx` ≈1080 accept `.glb,.gltf,.obj,.fbx`):
   - add `USDZ_SOURCE_UNAVAILABLE` and `USDZ_SOURCE_CONVERSION` to the web `assetIssues` (tr/en);
   - mention `.usdz` in `apiErrors.ASSET_FORMAT`;
   - do not change the upload inputs. USDZ comes from the app.

## Tests
- API (isolated e2e only, see Rules):
  - an upload of a minimal valid USDZ (a zip whose first entry is `model.usdc`) → 202 with `sourceFormat: 'USDZ'` and a
    queued job;
  - a zip with a `.png` first entry and a `.usdz` filename → 400 `ASSET_FORMAT`;
  - unit tests for `detectFormat` (USDZ, `.usda` first entry, a non-USD zip, a truncated header).
- Worker vitest (no real Blender in CI):
  - `usdzToGlb` args and script for local and docker (mock `execFile`), including the texture limit argument;
  - `off` → `USDZ_SOURCE_UNAVAILABLE`, user-facing;
  - a pipeline test: a USDZ job converts, validates and ends in `ADMIN_REVIEW`; a Blender failure ends in `REJECTED`
    with `rejectionReason` holding `USDZ_SOURCE_CONVERSION`, like FBX.
- Local proof (Blender 5.2), with fixtures only under `/tmp`, for two files:
  - a USDZ that `glbToUsdz` (M7-02) exports from a seed GLB;
  - a real Object Capture `model.usdz` from the owner's prototype, if one exists on disk under
    `~/projects/object capture 3d` (read only; search for `*.usdz`). If there is none, say so; the owner's device QA
    covers it.

  For each, run `usdzToGlb` and report:
  - the stage `metersPerUnit` and up axis;
  - the GLB bounds (within 1 mm of the source for the first file);
  - the triangle count, the maximum texture px and the bytes;
  - whether `validateGlb` passes the budget.

## Rules
- API e2e only against the isolated DB `keyif_mobile_e2e` with `REDIS_URL=redis://localhost:6379/5` and a temporary
  worker (the existing `/tmp/keyif-m7-api-e2e.cjs` setup). **Never** run e2e or migrations against the dev DB
  `keyif_mobile` without asking. Apply the new migration to the dev DB only with `prisma migrate deploy`, after asking
  in your report; I run it.
- No new npm dependencies.
- Do not restart servers. Do not commit.

## Verify
- API: typecheck, lint, unit tests, isolated e2e.
- Worker: tests, typecheck, lint.
- `pnpm --filter @keyif/api-client check`.
- `pnpm lint` and `pnpm typecheck` at the root.

Report files, test output, the local Blender proof and anything the web shows for `sourceFormat`.

Implementation, file inventory, isolated e2e output and local Blender proof: [M7-03a verification](M7-03a-verification.md).
