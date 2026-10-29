# M7-06f — Mobile GLB derivatives that Scene Viewer can load and light correctly

Status: open. Branch `feature/mobile-m7`.

**Scope:** worker only, plus the API's admin GLB inspection; announce in the PR. Files allowed:
- `apps/worker/src/glb.ts`, `glb.test.ts`;
- `apps/worker/src/mobile-backfill.ts` (+ a test);
- `apps/worker/src/pipeline.ts` only if needed;
- `apps/api/src/admin/glb-inspect.ts` (+ its test).

**Rules:**
- no dependencies;
- no DB or storage writes by you: you may **write** the backfill script, but **do not run** it; I review and run it;
- `/tmp/keyif-m7-06f-*` paths;
- do not commit and do not restart servers.

## Evidence (phone test C5, 2026-10-10)
A temporary HTTPS tunnel and `adb am start` opened Scene Viewer on the Galaxy S24 directly:

| File | Result | Finding |
|---|---|---|
| `ince-ahsap-sandalye` mobile GLB (meshopt + quantized) | "Couldn't load object" | The JSON has `scenes` but **no default `scene` index**. Normals present. |
| The same chair's source GLB (Kenney, no extensions) | "Couldn't load object" | **No `scene` index.** |
| "Spike sofa-1024" (meshopt + quantized + WebP) | Loads, but looks flat and washed out | Default scene present; primitives have **no `NORMAL` attribute**. |

So meshopt, quantization and WebP work in Scene Viewer. The two defects are a missing default scene and missing
normals. iOS Quick Look uses the Blender USDZ and is not affected.

## What to build

1. **`buildMobileDerivative`** (`glb.ts` ≈ 68–125), on the cloned document:
   - **Default scene.** If `getDefaultScene()` is null, set it to the first scene. If there is no scene, create one
     holding all root nodes.
   - **Normals.** For primitives that lack `NORMAL`, generate them with `@gltf-transform/functions`
     `normals({ overwrite: false })` (4.5.0 has it), **before** `meshopt()`. Keep existing normals.
   - Never change the validated source document (it is already cloned).
   - Add both facts to `MobileDerivativeReport`: `addedDefaultScene: boolean` and `addedNormals: number` (the number
     of primitives).
2. **`validateGlb` / `inspectGlb`.** Report `hasDefaultScene` and `primitivesWithoutNormals`.
   - Neither blocks validation of the full asset; the mobile derivative fixes them.
   - Log a warning in the pipeline.
3. **Admin GLB inspection** (`apps/api/src/admin/glb-inspect.ts`, proxy templates).
   - Add a `defaultScene` check next to `normals`: a template without a default scene is `INVALID`, with a clear
     reason.
   - Keep the existing normals check.
4. **Backfill regeneration** (`mobile-backfill.ts`), mirroring `usdz-backfill.ts`'s `--force --asset-id=` pattern:
   - Default mode stays: assets with `mobile_glb_url IS NULL`.
   - New `--force --asset-id=<id>…`: regenerate the given assets.
   - New `--all-validated`: regenerate every VALIDATED asset with a stored GLB. Require an explicit `--confirm` flag
     too; print the planned asset count and exit without it.
   - Write to a **new content-hashed key**, `products/<productId>/assets/<assetId>.mobile.<sha256-12>.glb`, so
     caches and Scene Viewer never see a stale object at the old key.
   - Update `mobile_glb_url` with a WHERE on `id` and `status = 'VALIDATED'`. Never delete old objects.
   - Print one JSON line per asset (assetId, key, added normals / scene, bytes) and a summary. Exit code 1 on any
     failure.
   - Export a pure function for the planning step and test it: which assets, which SQL, the flag validation.

## Tests
- **glb.test.ts:**
  - a document without a default scene → the derivative has `scene: 0`;
  - a primitive without normals → the derivative has `NORMAL`;
  - existing normals are untouched;
  - the report flags;
  - still meshopt-compressed.
- **Backfill planning:** flag validation (`--force` without ids fails; `--all-validated` without `--confirm` plans
  only), and the key format.
- **API:** a glb-inspect check for a template without a default scene.

## Verify
- Worker: `pnpm --filter @keyif/worker test` and typecheck.
- API: lint, typecheck, and the glb-inspect unit test.
- The isolated API e2e only if an admin e2e covers proxy uploads: DB `keyif_mobile_e2e`, Redis db 5, as in
  `docs/ops/mobile.md`.
- Write `docs/tasks/mobile/M7-06f-verification.md` with:
  - the results;
  - the **exact backfill commands** for me to run: a dry-run plan first, then the real run with `--all-validated
    --confirm`;
  - the expected output;
  - the C5 retest steps.

## Architect review (must follow; overrides anything above)
1. **Do not use `@gltf-transform/functions` `normals()`.** It unwelds the whole document and writes flat Float32
   normals, which drops indices, triples the size and breaks strips and fans.
   - Write a small in-house smooth-normal pass in `glb.ts`: area-weighted, over indices, and only for `TRIANGLES`
     primitives that lack `NORMAL`.
   - Run it **after `simplify`** and before `dedup` / `meshopt`.
   - Test that indices survive, the vertex count does not change, bytes stay within 1.3×, and existing normals are
     byte-identical.
2. **Backfill statuses.**
   - `--all-validated` covers `status IN ('VALIDATED','ADMIN_REVIEW')`.
   - The UPDATE requires `id = $1 AND status = <status read> AND glb_object_key = <key read>`, so it never
     overwrites an asset reprocessed during the run.
   - Rename the flag to `--all` (keep the `--confirm` requirement).
3. **Content-hashed key everywhere.**
   - Add a shared `mobileGlbObjectKey(assetId, productId, buffer)` next to `usdzObjectKey` (`convert.ts` ≈ 138).
   - Use it in `pipeline.ts` (≈ 38) and the backfill. Storage marks objects `immutable`, so fixed keys must go.
   - Old objects are kept; record cleanup as a follow-up in the verification doc.
4. **Report-only.** `hasDefaultScene` and `primitivesWithoutNormals` go into `GlbReport` only, never as a
   `ValidationIssue`: any issue means REJECTED (`pipeline.ts` ≈ 114).
5. **Drop the proxy-template `defaultScene` check (item 3).** It would spread to web, i18n and e2e files outside
   this scope, and the editor's three.js falls back to scene 0. `apps/api` is not touched in this task.
6. **Also fix the default scene in `normalizeGlb`** (`glb.ts` ≈ 214), so newly stored full GLBs carry `scene: 0`.
   Android falls back to `glbUrl` when there is no derivative. Existing stored full GLBs stay as they are; list this
   as a follow-up.
7. **`mobile-backfill.ts`.**
   - Add the `import.meta.url` main guard and `pool.end()` in `finally` (like `usdz-backfill.ts` ≈ 57–61), so the
     planner can be imported in tests.
   - The real run prints the plan (count and asset ids) before any write.
8. **Docs.** Add the new flags to `docs/ops/mobile.md` (allowed for this task). The C5 retest also covers the
   WebView editor, which now gets the new derivative.
