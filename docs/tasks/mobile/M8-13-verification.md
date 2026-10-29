# M8-13 verification — proxy templates

Implemented in `feature/mobile-m8`, this worktree, 2026-10-14. The Architect review and subsequent Owner decisions govern the implementation. No commit was made.

## Delivered

- Additive migration `20261013200000_proxy_capture_keys`: non-null `TEXT[]`, default empty. Admin create/edit stores only live canonical item/fixture keys; multipart accepts JSON arrays or comma-separated keys. The admin form exposes the field in TR/EN.
- Public, unpaginated `GET /api/v1/proxy-meshes`: ACTIVE only, ordered by code, category slug (including null), keys, anchors, fixtures, metre bounds, centimetre ranges and public GLB URL. Private/admin fields are excluded. OpenAPI and api-client types regenerated.
- Pure scene-engine picker: exact key, ancestor key, empty-key category, ancestor category; anchor filter, 25% range tolerance, axis distortion cap and deterministic ranking. Unknown, structure, opening and surface objects retain boxes. Captured yaw has one shared helper used by proxies and captured-product replacement.
- Web: cached template query (`staleTime: Infinity`), cached GLB bounds and colour materials, cloned scenes sharing geometry, measured bottom-centre fitting including off-centre WALL meshes. Opaque materials mix 20% toward grey; only `Tint` materials receive the captured colour when present, otherwise all materials. Models cast no shadow. The named box remains the sole ray target and retains selection edges; GLB nodes cannot enter picking intersections. Loading, errors and missing matches retain translucent boxes. Shared model error boundary extracted.
- Thirty-four Kenney CC0 starter GLBs, manifest and reproducible conversion sources under `seed/proxy-meshes/`. Sixteen existing converted models reused; eighteen additional templates converted from the official kit. After review regeneration, GLBs total **821,716 bytes**; largest **97,368 bytes**, highest **810 triangles**. Each is below 100 KB / 5,000 triangles and the collection below 2 MB. Geometry is baked, bottom-centred (WALL meshes start at their back plane) and texture-free. Fabric materials are named `Tint`. Attribution and per-axis scales are recorded in `seed/assets/LICENSES.md`.
- The official kit has no dishwasher model: dishwasher retains the intended box fallback until the team adds a template. The smaller electric cooker model supplies both oven and range templates; the gas cooker exceeded the byte cap.
- Owner import CLI: shared DTO/key/range/GLB validation, create-only by code, active admin attribution, transactional `proxy_mesh.import` audit entry, upload cleanup on a unique-key race, created/skipped/invalid reporting, offline `--dry-run`, production write refusal without `--yes`. Real imports abort before uploads for invalid entries unless `--allow-partial`. Production checks only `HeadBucket`; dev also checks only `HeadBucket` unless explicitly given `--ensure-bucket`. That dev flag calls shared `ensureBucket`, whose policy permits `products/*` and `proxy-meshes/*`. Admin create/replacement uploads use public immutable cache headers.

## Checks run

Initial implementation checks are recorded below. The latest reruns after review fixes are in **Review fixes**.

| Check | Result | Log |
| --- | --- | --- |
| Prisma generate (no database operation) | PASS | `/tmp/keyif-m8-13-prisma-generate.log` |
| `pnpm -r build` (schema, engine, jobs, api-client, worker, API, web) | PASS; Vite large-chunk warning | `/tmp/keyif-m8-13-builds.log` |
| Schema tests | PASS: 119 tests / 8 files | `/tmp/keyif-m8-13-schema-tests.log` |
| Scene-engine tests | PASS: 298 tests / 19 files | `/tmp/keyif-m8-13-engine-tests.log` |
| Scene-engine typecheck | PASS | `/tmp/keyif-m8-13-engine-typecheck.log` |
| Web typecheck | PASS | `/tmp/keyif-m8-13-web-typecheck.log` |
| Web lint (`eslint apps/web --max-warnings 0`) | PASS | `/tmp/keyif-m8-13-web-lint.log` |
| Web unit | PASS: 290 tests / 35 files; 1 existing skipped | `/tmp/keyif-m8-13-web-unit.log` |
| API + scene-engine lint (`eslint apps/api packages/scene-engine --max-warnings 0`) | PASS | `/tmp/keyif-m8-13-api-lint.log` |
| API typecheck | PASS | `/tmp/keyif-m8-13-api-typecheck.log` |
| API unit (manifest, import with stubbed database/storage, bucket policy) | PASS: 36 tests / 8 files | `/tmp/keyif-m8-13-api-unit.log` |
| Whole guarded isolated API e2e | PASS: 228 tests / 26 files | `/tmp/keyif-m8-13-api-e2e.log` |
| `pnpm --filter @keyif/api-client check` | Export/generation succeeded; **exit 1** from its final `git diff --exit-code -- .` because the intended generated API changes are uncommitted | `/tmp/keyif-m8-13-api-client-check.log` |
| API generation repeatability | PASS: both generated files byte-identical before/after repeat check | `/tmp/keyif-m8-13-api-client-repeatability.log` |
| Mobile typecheck | PASS | `/tmp/keyif-m8-13-mobile-typecheck.log` |
| Mobile Jest (`pnpm --filter @keyif/mobile exec jest --runInBand`) | PASS: 995 tests / 66 suites; 1 existing todo; 3 snapshots | `/tmp/keyif-m8-13-mobile-jest.log` |
| GLB baked-transform/texture/cap audit | PASS | `/tmp/keyif-m8-13-asset-audit.log` |
| Local conversion | PASS: 34 templates, caps above | `/tmp/keyif-m8-13-conversion.log` |
| Import CLI `--dry-run --admin owner@example.com` | PASS: 34 valid / 0 invalid / 0 created; no database/storage client instantiated | `/tmp/keyif-m8-13-import-dry-run.log` |
| `git diff --check` | PASS | `/tmp/keyif-m8-13-diff-check.log` |

Focused coverage includes picker aliases and deprecated-key compatibility, ancestor tiers, null categories, distortion limits, WALL anchoring, measured WALL fitting, selective tint/material sharing, GLB raycast exclusion, item/opening/handle picking priority, effective pose/colour, hidden/replaced objects, loading/error fallback, anonymous public API reads, INVALID/ARCHIVED exclusion, safe response fields, `ASSET_PUBLIC_URL`, multipart parsing and rejected keys. Import tests use injected stub storage/database clients for create-only and race-cleanup behavior; no real import writes were performed.

Transient local verification failures were corrected: an alias fixture was outside size limits, a float assertion required approximate comparison, and Jest's extra argument separator treated `--runInBand` as a pattern. One engine test run overlapped a package build deleting/replacing its dist entry; it passed after the completed build. Final results above use corrected runs.

## Isolation evidence

The complete wrapper was shown to the owner before execution: `/tmp/keyif-m8-13-e2e.cjs`. It verifies both URL isolation and live `SELECT current_database()` before migration, worker and suite execution. It never resets migration records and never seeds. `prisma migrate deploy` applied the new migration **only to `keyif_mobile_e2e`**. Redis was db 5. Existing suites used the separate `keyif-m8-13-e2e` bucket, not the shared bucket. The new proxy suite additionally stubs storage.

The temporary worker log is `/tmp/keyif-m8-13-worker.log`; the wrapper reports worker PID 74756 stopped in `finally`. Worker failure logs for intentionally missing test asset keys do not change the passing API suite result. Process checks after execution confirmed the wrapper's worker processes were gone (`/tmp/keyif-m8-13-worker-stopped.log`; header only, neither PID present).

No dev DB `keyif_mobile` operations, seeds, shared-bucket uploads, real import runs, development servers or browser e2e were performed. No shared e2e harness/CI, `.expo` symlink, `.gitignore`, `M8-qa-status.md` or mobile source changes were made. API test applications use only the existing suite harness's ephemeral listeners.

Official download used one approved curl command into `/tmp/keyif-m8-13-kenney/furniture-kit.zip`. The archive was treated as untrusted data: path, symlink and size checks before extraction into that directory; nothing from it was executed. The committed repository converter alone read the model data. The original licence remains in the downloaded archive and extracted `/tmp/keyif-m8-13-kenney/extracted/License.txt`; the repository's existing licence register is retained and extended.

## Owner commands — dev

Run from this worktree with the intended dev `.env` configuration and an existing active admin email. These commands are **owner actions, not executed here**. No seed is needed.

```sh
cd ~/projects/keyif-mobile-m8
pnpm --filter @keyif/api prisma:deploy
pnpm --filter @keyif/api prisma:generate
PROXY_ADMIN_EMAIL='replace-with-your-active-admin@example.com'
pnpm --filter @keyif/api proxy-meshes:import --admin "$PROXY_ADMIN_EMAIL" --dry-run
pnpm --filter @keyif/api proxy-meshes:import --admin "$PROXY_ADMIN_EMAIL" --ensure-bucket
```

Inspect the dry-run output before the real import. Dry-run validates local assets offline, so it does not check whether the email exists or which codes already exist. Real import pre-checks the `capture_keys` column with an "apply the migration first" error, verifies the active admin and category slugs, skips existing codes without overwriting edits, uploads checked GLBs, and records each created row with its audit entry. It validates all entries before any upload and aborts on invalid entries unless explicitly given `--allow-partial`.

Use `--ensure-bucket` only when you intend to create/configure the dev bucket: it replaces the MinIO/S3 policy with the public `products/*` and `proxy-meshes/*` policy. Omit that flag for an already provisioned bucket whose policy should be preserved; the default is a `HeadBucket` check only. Running again should print skipped entries. Categories must already exist from the normal migration history (including M8-20); renamed/missing slugs cause a clear error. Team models can be added in the admin proxy library with canonical capture keys.

## Owner commands — prod

In the production release environment, supply its actual `DATABASE_URL`, `S3_*`, `ASSET_PUBLIC_URL` and required API configuration using the existing deployment secret mechanism. Use an active production admin email. The API package's existing dev tools (`tsx`/`@gltf-transform/core`) must be available in the owner maintenance checkout.

```sh
pnpm --filter @keyif/api prisma:deploy
pnpm --filter @keyif/api prisma:generate
PROXY_ADMIN_EMAIL='replace-with-your-active-production-admin@example.com'
NODE_ENV=production pnpm --filter @keyif/api proxy-meshes:import --admin "$PROXY_ADMIN_EMAIL" --dry-run
NODE_ENV=production pnpm --filter @keyif/api proxy-meshes:import --admin "$PROXY_ADMIN_EMAIL" --yes
```

Production imports only check the existing bucket with `HeadBucket` and fail clearly if it is missing/inaccessible. They never create a bucket or write a policy, even if `--ensure-bucket` is supplied. Provision the bucket and public asset serving separately through the existing deployment process. `--yes` is required for production writes; offline dry-run needs no acknowledgement.

For reproducible local asset conversion, the owner can use the extracted official kit path:

```sh
pnpm --filter @keyif/api proxy-meshes:convert /tmp/keyif-m8-13-kenney/extracted
```

## Browser and phone checks — pending owner

1. Deploy/reload API and web with this migration and import. Request `/api/v1/proxy-meshes` without a token: ordered ACTIVE rows only, public GLB URLs load, no storage keys or admin metadata. Open both vendor/admin read-only editors and the user editor.
2. Open a captured room containing a **sofa, fridge and bed**. Each should resemble its kind, fit the scan's width/depth/height, rest at the scanned elevation and face the room. Repeat after captured rotation and after replacing the scan with a catalogue product: both paths use the same yaw helper. Facing has no guessed correction offset.
3. Compare corner sofa versus ordinary sofa and coffee versus side table. Retyped/unknown/structure/opening/surface objects and unmatched or excessively distorted sizes should retain translucent boxes. Dishwasher currently falls back to a box.
4. Recolour the sofa: fabric changes, wood keeps its base hue; all proxy colours are slightly greyed, opaque, and cast no shadow. Clear the override to restore the template's base colours with the same desaturation.
5. Select the scan: outline and toolbar remain attached to its captured box. A placed item, opening or editor handle under/behind it retains click priority. Check hide/show, rotate, nudge, replace, delete replacement, undo/redo and a second design of the same room.
6. Block a proxy GLB request and reload: loading/failure retains the selectable translucent fallback box. A GLB that fails once stays a box until reload because of the drei loader cache, as with product models. Restore networking and reload. Archive/edit a template in admin, then reload the design and confirm the new appearance/fallback. Template changes are not pinned per design.
7. On a real iPhone, open the same room in the editor WebView and repeat the sofa/fridge/bed size, facing, colour, selection, fallback and replacement checks. Also inspect a crowded room for load time and interaction responsiveness.

Not verified here: real dev/prod migration/import, shared-bucket policy/public reads, browser/phone appearance and facing, live WebView performance, and the dishwasher proxy that the kit does not supply. The no-server/no-browser-e2e restrictions leave these owner checks pending. Raw api-client check remains nonzero until its intended generated changes form the comparison baseline; regeneration itself is repeatable.

## Review fixes

Completed all 18 items in `M8-13-review-fixes.md` on 2026-10-14, continuing the interrupted worktree changes. No commit was made.

- **1, 5, 9, 10:** Bucket preparation is `HeadBucket` only in production (even with `--ensure-bucket`) and in dev by default. Only the explicit dev flag permits bucket creation/policy replacement. Stub-client tests cover all three paths and missing buckets. Invalid manifest entries or assets abort before uploads unless `--allow-partial`; tests cover both kinds of failure, partial success and the migration pre-check. Production dry-run works without `--yes`. Owner commands above reflect these behaviors.
- **2, 4, 12, 13:** Corrected table lamp to SURFACE and basin to WALL, regenerated all 34 GLBs and the manifest with the repository converter. Every template anchor belongs to its keys' `allowedAnchors`; basin geometry starts at the WALL back plane and all `proxyChecks` pass. Manifest ranges are rounded measured bounds in cm, with the picker supplying the sole 25% tolerance. Converter extrema use loops. The licence register names all 16 reused files. The updated asset audit reports 821,716 bytes total, 97,368 bytes maximum and 810 triangles maximum.
- **3, 11:** Thin axes (both object and template below 5 cm) are excluded from the distortion cap and score, while range tolerance still applies. Mirror/rug tests cover both ranking and the threshold. Capture keys are deduplicated for JSON, CSV and array inputs.
- **6, 14, 16:** Proxy material clones write depth, use opacity 1, disable transparency, and preserve only explicit MASK cutouts. Desaturation mixes 20% toward `#808080` in sRGB space. Tests cover source preservation, MASK behavior and the numeric colour mix. A global 64-entry LRU disposes evicted clones; mounted instances retain their materials until unmount. Template source changes evict old clones, with disposal tests for both paths.
- **7:** Admin forms expose a multi-select of live canonical item/fixture keys, display saved keys, reset from current mesh data when editing begins, and translate `PROXY_CAPTURE_KEYS` in TR/EN. DOM unit tests exercise the real mutation hooks with stubbed transport: create sends JSON in multipart, edit sends an array, refreshed keys reset correctly, and both forms display localized errors.
- **8, 15, 18:** The parent and per-object child are memoised; picker results depend only on `[objects, templates]`. The named picking box uses raycast layer 2, enabled on the editor raycaster and excluded from the default camera layer. Tests verify layer separation, selection Edges on that box while a GLB template is present, GLB subtree raycast exclusion and overlapping item/handle priority.
- **17:** The browser/phone instructions now state that a failed GLB remains a box until reload due to the drei cache, as with products.

| Rerun | Result | Log |
| --- | --- | --- |
| `pnpm -r build` | PASS; existing Vite chunk-size warning | `/tmp/keyif-m8-13-review-builds.log` |
| Scene-engine tests | PASS: 299 tests / 19 files | `/tmp/keyif-m8-13-review-engine-tests.log` |
| Scene-engine typecheck | PASS | `/tmp/keyif-m8-13-review-engine-typecheck.log` |
| Web typecheck | PASS | `/tmp/keyif-m8-13-review-web-typecheck.log` |
| Web, API and scene-engine lint (`--max-warnings 0`) | PASS | `/tmp/keyif-m8-13-review-lint.log` |
| Web unit | PASS: 299 tests / 36 files; 1 existing skipped | `/tmp/keyif-m8-13-review-web-unit.log` |
| API typecheck | PASS | `/tmp/keyif-m8-13-review-api-typecheck.log` |
| API unit | PASS: 40 tests / 8 files | `/tmp/keyif-m8-13-review-api-unit.log` |
| Whole guarded isolated API e2e | PASS: 228 tests / 26 files | `/tmp/keyif-m8-13-review-api-e2e.log` |
| `pnpm --filter @keyif/api-client check` | Export/generation PASS; final `git diff --exit-code -- .` exits 1 for intended uncommitted generated changes | `/tmp/keyif-m8-13-review-api-client-check.log` |
| API generation repeatability (SHA-256 before/after check) | PASS: both files unchanged | `/tmp/keyif-m8-13-review-api-client-repeatability.log` |
| Converter | PASS: 34 templates | `/tmp/keyif-m8-13-review-conversion.log` |
| Production import `--dry-run --admin owner@example.com`, without `--yes` | PASS: 34 valid / 0 invalid / 0 created; offline | `/tmp/keyif-m8-13-review-import-dry-run.log` |
| Regenerated GLB audit | PASS: baked geometry, no textures, all caps | `/tmp/keyif-m8-13-review-asset-audit.log` |
| Mobile typecheck | PASS | `/tmp/keyif-m8-13-review-mobile-typecheck.log` |
| Mobile Jest (`--runInBand`) | PASS: 995 tests / 66 suites; 1 existing todo; 3 snapshots | `/tmp/keyif-m8-13-review-mobile-jest.log` |
| `git diff --check` | PASS | `/tmp/keyif-m8-13-review-diff-check.log` |

Sandbox restrictions initially blocked tsx IPC and local e2e infrastructure access; the permitted commands passed after escalation. A missing partial mock export and preview-canvas setup in the new admin test were corrected before the final passing run. Lint's type-import findings were corrected; the final lint run is clean.

The e2e wrapper was left byte-identical to its saved baseline: SHA-256 `d6f712ab8cad6516c3e68ef2551ff717ae19531adff15b183c96a85e85dbbcea`. Its URL and live database guards passed before each operation. Migration deploy reported no pending migrations on `keyif_mobile_e2e`; Redis remained db 5 and the bucket `keyif-m8-13-e2e`. The wrapper stopped temporary worker PID 5878 in `finally`; the subsequent read-only process listing contains neither that worker nor a worker from this worktree (`/tmp/keyif-m8-13-review-processes.log`).

`M8-qa-status.md` retains its external edit byte-for-byte (SHA-256 `33dfff4d39aa082252fca927103260719349d1f99c3dd8a6fc82fa7cafa16fc5`). No dev database operation, shared-bucket access, seed, real import, server startup, browser e2e, shared harness/CI change, `.expo` symlink, `.gitignore` edit or commit was performed. Owner dev/prod and browser/phone checks remain pending as listed above.
