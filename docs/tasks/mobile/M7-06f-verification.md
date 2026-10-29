# M7-06f verification — Scene Viewer GLB repairs

Implemented on `feature/mobile-m7`, starting at HEAD `7ab3acb`. The Architect review and subsequent `M7-06f-review-fixes.md` govern the implementation. Scope is worker implementation/tests and the allowed operations documentation; `apps/api`, web, mobile app code, packages and dependency files are unchanged. The work is uncommitted.

**No backfill command was run against the dev database or storage, including plan-only mode.** All backfill execution tests mock the database, object store and derivative builder. The offline checks read repository seed files and write only `/tmp/keyif-m7-06f-*` artifacts. No servers were started/restarted.

## Implementation

- `glb.ts` repairs a missing default scene on the cloned mobile document: selects the first existing scene, or creates a scene containing root nodes while retaining parent/child relationships. An existing default scene, including a nonzero index, is preserved.
- After simplification and before dedup/prune/meshopt, the in-house normal pass adds area-weighted smooth normals only to `TRIANGLES` primitives missing `NORMAL`. It accumulates unnormalized face cross products over shared indices, then normalizes per vertex. It neither unwelds geometry nor changes indices/vertex count. Unindexed triangles work too; isolated/degenerate vertices get a finite unit fallback. Strips/fans are left alone by this pass. Invalid indices or non-finite/unusable positions are skipped per primitive, without adding partial normals or failing the normal pass; the report counts these as `skippedNormalPrimitives`. Morph targets get no additional target NORMAL deltas (valid glTF). No `functions.normals()` call or dependency was added.
- `MobileDerivativeReport` now includes `addedDefaultScene` and the number of repaired primitives in `addedNormals`, plus `skippedNormalPrimitives`. `GlbReport` includes `hasDefaultScene` and `primitivesWithoutNormals`. These are report fields only, never validation issues; source gaps produce a pipeline warning and do not themselves reject an asset.
- `normalizeGlb` repairs the default scene before normalization, so newly processed full-GLB bytes contain a default scene. Reprocessed full-GLB delivery can still serve stale bytes because the full object key remains fixed and immutable; see the follow-up below. Parametric full GLBs also now receive a default scene when generated.
- The shared `mobileGlbObjectKey(assetId, productId, buffer)` next to `usdzObjectKey` returns `products/<productId>/assets/<assetId>.mobile.<sha256-12>.glb`. Both the regular pipeline and backfill use it, replacing the fixed mobile key.
- The backfill keeps default missing-derivative behavior, adds explicit-ID force regeneration, and uses `--all` / `--confirm` for all eligible assets. Both force and all accept stored GLBs in `VALIDATED` / `ADMIN_REVIEW`; default mode remains `VALIDATED` with `mobile_glb_url IS NULL`. Unknown/conflicting flags and incomplete force selections fail before storage work.
- Every run prints its selected count and IDs before storage work. Each URL update matches `id`, the exact status read, the exact full-GLB key read, and the exact `updated_at` read; default mode also requires the URL still be null. A changed asset is skipped. No old objects are deleted. Failed assets produce JSON error records, processing continues, and the exit code becomes 1. CLI execution is protected by the `import.meta.url` main guard and closes the pool in `finally`.

Existing authored normal accessor bytes are unchanged by the new normal-generation pass, and the source document remains byte-identical when reserialized. The derivative still uses the existing meshopt quantization/reordering, so its final accessor encoding may differ from the authored source. The indexed grid regression checks decoded vertex/index counts and compressed size ≤ 1.3× the original source; that size bound is fixture evidence, not a universal guarantee for every asset.

The only additional existing test file changed is `pipeline.test.ts`, to replace its fixed-key assumption and verify pipeline hashing, reporting and full-GLB scene repair. Proxy-template validation was deliberately not changed under Architect review item 5. Flag behavior is also documented in `docs/ops/mobile.md`.

## Review-fixes verification (latest)

The backfill SELECT now returns `updated_at::text AS updated_at`, preserving PostgreSQL fractional-second precision rather than passing it through pg's JavaScript Date parser. The UPDATE adds `AND updated_at = $5` and passes that selected timestamp unchanged. The strengthened mock test reprocesses an asset with the **same** status/key and advances its timestamp by one microsecond during upload; it must report a skipped update. This fixes the original status/key guard's inability to detect same-key reprocessing.

An injected normal-pass callback in the simplification test asserts it receives fewer triangles than the original and no more than the target budget, so moving it before simplification breaks the test. A round-tripped `KHR_mesh_quantization` fixture with normalized int16 positions checks decoded normal directions, including the asymmetric signed-short endpoints. Invalid-index, NaN and Infinity fixtures verify the healthy primitive receives normals, the bad primitive is unchanged/counts as skipped, and the derivative still exports and reads with meshopt compression.

| Requested check | Latest result / evidence |
| --- | --- |
| Worker eslint | Passed, zero warnings: [log](/tmp/keyif-m7-06f-review-worker-lint.log) |
| Worker typecheck | Passed: [log](/tmp/keyif-m7-06f-review-worker-typecheck.log) |
| Full worker tests | Passed: 7 suites, 72 tests; 2 existing opt-in Blender cases skipped: [log](/tmp/keyif-m7-06f-review-worker-test.log) |

Only these worker checks were rerun for the review. The earlier API and offline-file results below remain initial-implementation evidence. No CLI backfill invocation, database/storage writes, server restarts, dependency changes or commits were performed during this review.

```bash
pnpm exec eslint apps/worker/src --max-warnings 0
pnpm --filter @keyif/worker typecheck
TMPDIR=/tmp/keyif-m7-06f-tmp pnpm --filter @keyif/worker test
```

Skipping a malformed primitive in the normal pass does not repair or remove its original geometry. The tested malformed fixtures still export/read; this does not certify their device rendering or guarantee that unrelated transforms can process every malformed input.

## Initial implementation verification (before review fixes)

| Check | Result / evidence |
| --- | --- |
| `pnpm --filter @keyif/worker test` | Passed: 7 suites, 68 tests; 2 existing opt-in Blender tests skipped: [log](/tmp/keyif-m7-06f-worker-test.log) |
| Worker typecheck | Passed: [log](/tmp/keyif-m7-06f-worker-typecheck.log) |
| Worker eslint | Passed with zero warnings: [log](/tmp/keyif-m7-06f-worker-lint.log) |
| Unchanged API GLB-inspect unit test | Passed: 4 tests: [log](/tmp/keyif-m7-06f-api-inspect-test.log) |
| Unchanged API typecheck / eslint | Passed: [typecheck](/tmp/keyif-m7-06f-api-typecheck.log), [eslint](/tmp/keyif-m7-06f-api-lint.log) |
| Offline seed + synthetic GLB checks | Passed: [log](/tmp/keyif-m7-06f-offline-final.log), [script](/tmp/keyif-m7-06f-offline.mts) |
| Diff whitespace check | `git diff --check` passed |

Geometry tests cover default scene selection/creation/preservation, full normalization, source immutability, report-only validation, normals after simplification, area weighting, shared-index and vertex preservation, authored normal bytes, unindexed/degenerate faces, strip/fan exclusion, ≤1.3× compressed size for an indexed grid, and retained meshopt/WebP behavior. Backfill tests cover pure flag/SQL planning, import safety, default/force/all selection, confirmation gating, exact hashed keys, plan-before-write ordering, status/key conditional updates (strengthened with timestamps in the review above), skipped concurrent changes, incomplete force selections, and read/build/upload/update failures. They use mocks throughout.

Offline results (repository fixtures, not the dev storage versions):

| Local input | Source bytes | Mobile bytes | Added default scene | Added NORMAL primitives | Meshopt |
| --- | ---: | ---: | --- | ---: | --- |
| `seed/assets/models/dining-chair.glb` | 15,644 | 5,364 | yes | 0 (already present) | retained |
| `seed/assets/models/sofa.glb` | 14,896 | 5,492 | yes | 0 (already present) | retained |
| Synthetic sofa: default scene present, normals removed | 14,936 | 5,484 | no | 2 | retained |

All resulting offline derivatives have a default scene and zero primitives without normals. The chair and sofa full-normalization artifacts also have a default scene. Seed transforms printed the existing “No qualifying primitives found; may need to weld first” reorder diagnostic because these seed meshes are unindexed, plus prune diagnostics; they still export/read successfully with meshopt compression. The first offline attempt hit a sandbox restriction on tsx's local IPC socket; the approved retry succeeded. The API unit test emits its existing Vite config-loader notice. No API e2e or real backfill was run: the proxy-template change was dropped, and this task reserves DB/storage writes for the owner.

Commands used for automated checks, from the repository root:

```bash
TMPDIR=/tmp/keyif-m7-06f-tmp pnpm --filter @keyif/worker test
pnpm --filter @keyif/worker typecheck
pnpm exec eslint apps/worker/src --max-warnings 0
TMPDIR=/tmp/keyif-m7-06f-tmp pnpm --filter @keyif/api test src/admin/glb-inspect.spec.ts
pnpm --filter @keyif/api typecheck
pnpm exec eslint apps/api/src --max-warnings 0
TMPDIR=/tmp/keyif-m7-06f-tmp pnpm --filter @keyif/worker exec tsx /tmp/keyif-m7-06f-offline.mts
```

## Exact backfill commands — owner only, not executed

Run from `/Users/ulasctmac/projects/keyif-mobile`. The worker loads its configured database, bucket/public URL and credentials from the intended root `.env`. Existing `MOBILE_MAX_TRIANGLES` / `MOBILE_MAX_TEXTURE_PX` settings apply; their defaults are 25,000 and 1,024. The read-only plan is:

```bash
pnpm --filter @keyif/worker mobile:backfill --all
```

Review the printed count and asset IDs. Then run:

```bash
pnpm --filter @keyif/worker mobile:backfill --all --confirm
```

The confirmed run reselects the eligible set and prints its own plan before any storage work, so its count/IDs may differ if assets changed since the dry-run. `--all` includes existing mobile URLs and both `VALIDATED` and `ADMIN_REVIEW` rows with a non-null full-GLB object key. The old proposed name `--all-validated` is rejected.

The unchanged default command processes only missing validated derivatives and **does write**:

```bash
pnpm --filter @keyif/worker mobile:backfill
```

For a targeted run, copy actual IDs from the plan into the following variables, then execute the command (force requires explicit IDs and is a real write):

```bash
ASSET_ID_1='replace-with-an-actual-asset-id'
ASSET_ID_2='replace-with-another-actual-asset-id'
pnpm --filter @keyif/worker mobile:backfill --force \
  --asset-id="$ASSET_ID_1" --asset-id="$ASSET_ID_2"
```

### Expected output

The script emits JSON lines. The following shapes are illustrative; no real asset count or outcome has been observed by this agent:

```json
{"type":"plan","mode":"all","planOnly":true,"count":2,"assetIds":["asset-a","asset-b"]}
{"type":"summary","mode":"all","planOnly":true,"planned":2,"updated":0,"failed":0,"skipped":0,"bytes":0,"durationMs":0}
```

A confirmed run first prints the same plan shape with `planOnly:false`, then one asset record per attempted asset, for example:

```json
{"type":"asset","assetId":"asset-a","result":"updated","key":"products/product-a/assets/asset-a.mobile.0123456789ab.glb","url":"https://cdn.example/products/product-a/assets/asset-a.mobile.0123456789ab.glb","addedDefaultScene":true,"addedNormals":2,"skippedNormalPrimitives":0,"trianglesBefore":186,"trianglesAfter":186,"maxTexturePxBefore":0,"maxTexturePxAfter":0,"bytesBefore":14936,"bytesAfter":5484,"bytes":5484,"durationMs":12}
{"type":"summary","mode":"all","planOnly":false,"planned":2,"updated":2,"failed":0,"skipped":0,"bytes":10968,"durationMs":25}
```

An asset whose status/key/timestamp changed after selection reports `result:"skipped"`, leaving the current row unchanged and retaining the uploaded object. A failure prints `type:"asset", result:"failed"` with its error on stderr; the summary has `failed > 0`, and the process exits 1. Invalid arguments, SELECT failures or incomplete force selections produce a top-level JSON error and exit 1. The pool is closed in every CLI outcome. Summary `bytes` counts only successfully updated derivatives. Dependency/transform tooling may print separate diagnostics alongside the script's JSON records.

## C5 owner retest — pending

1. Run and review the plan, then the confirmed backfill. Record the summary counts, failures/skips and the per-asset records for `ince-ahsap-sandalye` and “Spike sofa-1024”. Confirm the mobile URLs use `.mobile.<12 hex>.glb`; wait for/retry skipped or failed assets as appropriate.
2. Refresh the mobile catalog/product details so cached responses no longer contain the old fixed URL. On the Galaxy S24, open Scene Viewer using the new reachable HTTPS mobile GLB URLs, repeating the earlier tunnel/adb procedure if needed. The chair should load rather than show “Couldn't load object”; the sofa should show surface lighting and form rather than the old flat/washed-out appearance. Verify scale/orientation, orbit and placement. Capture screenshots and actual URLs/results.
3. Open a room containing these products in the mobile **WebView editor**. Inspect the requested model URL to confirm the new hashed derivative is used, then verify the models load, light correctly and keep their scale, materials and placement. A previously open editor may need reopening to fetch the refreshed asset URL.
4. For a newly processed full GLB, check the exported JSON has a default scene and test Android's `glbUrl` fallback where practical. Existing stored full GLBs were not rewritten by this backfill.

Phone Scene Viewer, lighting, the real storage/DB backfill and WebView rendering were not exercised here. Local GLB read/write and unit checks establish the repairs and safety guards, not device acceptance.

## Follow-ups

- Inventory and eventually clean up old fixed-key **`.mobile.glb`** objects and superseded mobile hash objects, including unreferenced uploads from skipped updates. Retain objects until references/retention requirements have been checked; this implementation deletes nothing.
- **Full-GLB immutable-key follow-up:** `pipeline.ts` still writes `products/<productId>/assets/<assetId>.glb`, and `storage.ts` gives it `public, max-age=31536000, immutable`. Reprocessing at that fixed key can leave full GLBs and Android's `glbUrl` fallback serving stale cached bytes. Version/hash full-GLB keys and update references in a separate task.
- Existing stored **full** GLBs can still lack a default scene. Plan a separate source/full-GLB regeneration if the Android fallback remains necessary; this backfill changes only mobile derivatives and their URLs.
- Missing normals on strips/fans or other unsupported draw modes remain report-only unless simplification converts them to triangles. Any additional topology conversion needs separate review.

No dependencies, commits, server restarts or dev DB/storage writes were performed.

## M7-06g — indexed mobile geometry (2026-10-10)

Implemented on `feature/mobile-m7`, starting at `8c6c251`. Changes are limited to
`apps/worker/src/glb.ts`, `apps/worker/src/glb.test.ts` and this appended section.

### Owner phone evidence

The owner tested on a Galaxy S24 with Scene Viewer over an HTTPS tunnel. The regenerated
chair still showed “Couldn't load object” despite `addedDefaultScene: true`. Its two
Kenney primitives had no indices. The same file loaded after `weld()` added indices and
meshopt was reapplied. The regenerated sofa with normals added by 06f now renders correctly.
This evidence identifies missing TRIANGLES indices as the chair failure; the default scene
was not its cause. The default-scene repair remains in place. This supersedes the earlier
chair diagnosis above; these phone results were supplied by the owner, not reproduced here.

### Implementation and verification

`buildMobileDerivative` now indexes non-indexed TRIANGLES on the cloned document before
simplification, smooth-normal generation and meshopt. It calls `weldPrimitive`, the
per-primitive implementation used by the installed `weld()` transform, so only eligible
TRIANGLES are processed. Bitwise comparison includes all vertex attributes, including
authored normals, preserving hard-edge splits. Morph-target primitives receive sequential
indices instead, preserving their existing vertex correspondence without compacting streams.
Already-indexed primitives are skipped by this pass. `MobileDerivativeReport` now includes
`indexedPrimitives`, counting primitives indexed by this pass.

The source document/full GLB remains unchanged, verified by serialized source comparisons.
`normalizeGlb` is unchanged. Indexing full GLBs remains a separate follow-up alongside
immutable full-GLB keys; existing stored full GLBs and Android's full-GLB fallback can still
have unindexed geometry.

Four new tests cover welding before the normal pass, unchanged triangle counts, authored
per-face normals surviving welding and compressed readback, already-indexed geometry
remaining untouched by the indexing pass (`indexedPrimitives: 0`), sequential morph-target
indexing, source immutability and retained `EXT_meshopt_compression`.

All requested checks passed:

- Worker tests: **76 passed, 2 skipped** (7 test files passed, 1 skipped). The existing opt-in
  Blender integration tests remain skipped; backfill unit tests use mocks.
- Worker typecheck: passed.
- Worker ESLint with zero warnings: passed.
- `git diff --check`: passed.

Commands run from the repository root:

```bash
mkdir -p /tmp/keyif-m7-06g-tmp
TMPDIR=/tmp/keyif-m7-06g-tmp pnpm --filter @keyif/worker test
pnpm --filter @keyif/worker typecheck
pnpm exec eslint apps/worker/src --max-warnings 0
git diff --check
```

Logs: `/tmp/keyif-m7-06g-worker-test.log`, `/tmp/keyif-m7-06g-worker-typecheck.log`,
`/tmp/keyif-m7-06g-worker-lint.log`.

### Backfill rerun after the owner commits — not executed

From `/Users/ulasctmac/projects/keyif-mobile`, run the plan and review its asset IDs/count:

```bash
pnpm --filter @keyif/worker mobile:backfill --all
```

Then regenerate the selected derivatives:

```bash
pnpm --filter @keyif/worker mobile:backfill --all --confirm
```

Refresh catalog/product responses and repeat the chair/sofa Scene Viewer and WebView checks
above using the newly generated hashed mobile URLs. The chair should now load with indexed
TRIANGLES, and sofa shading should remain correct. Record the backfill summary and device
results; this new implementation has not yet been retested on the phone.

No backfill command (including the plan), dev DB/storage operation, dependency addition,
server restart or commit was performed for M7-06g. `M7-qa-status.md` was not edited.

### M7-06g review follow-ups (Code Reviewer, non-blocking)
- **Morph-target primitives:** sequential indexing may stop `simplify` from reducing an over-budget morph-target
  primitive under `lockBorder: true`. No catalogue asset has morph targets today. Add an over-budget morph test
  before vendors upload animated models.
- **Coverage gaps:** strip, fan and line primitives staying untouched; the >65535-vertex `Uint32Array` branch; two
  primitives sharing one POSITION accessor.
