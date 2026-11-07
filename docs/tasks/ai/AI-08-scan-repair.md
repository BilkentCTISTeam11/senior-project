# AI-08 — Deterministic scan analysis, Blender repair and versioned review

Status: implementation specification; documentation only, 2026-10-29.

Approved source: `docs/tasks/ai/AI-00-plan.md`, B1/B3 and owner decisions. Worktree:
`/Users/ulasctmac/projects/keyif-ai`, branch `feature/ai-assistant`. This document proposes changes;
none of the new contracts below exists yet.

## Goal

Analyse a normalized vendor scan, conservatively repair supported missing geometry in Blender, and
submit the result as a **new**, non-current `Asset3D` version for admin review. Preserve both the
uploaded source and its normalized version. Store reproducible six-view previews and analysis for
AI-09; AI-08 makes no LLM calls and does not infer reflective products.

## Scope / out of scope

Include boundary-loop analysis, open-base detection, X/Z reflection scores, a deterministic strategy
selector, bounded base/hole/mirror repairs, colour continuation on newly created faces, before/after
renders, provenance, retry-safe child-version creation and the existing approval/rollback workflow.

Exclude Haiku strategy selection/judging, before/after UI (AI-09), NeRF, raw capture frames, mobile
changes, automatic approval, paid endpoints, remeshing arbitrary damaged objects, and deployment or
enabling Blender on the live server. No new GPL/AGPL dependency is shipped inside the app: run the
already-established external Blender tool; keep its runtime/license handling with existing infra.

## Verified code and reuse points

Line references describe the current checkout, before implementation.

| Current location | Verified behaviour / required change |
| --- | --- |
| `apps/worker/src/pipeline.ts:71` | `handleJob(job: AssetJob, log: pino.Logger): Promise<AssetJobResult>` checks asset/product identity before dispatch. Extend its union dispatch, retaining that guard. |
| `apps/worker/src/pipeline.ts:82` | `processAsset(job: ProcessAssetJob, log: pino.Logger)` converts raw bytes, then reads GLB, normalizes at line 124, writes/inspects at 125–126 and validates at 127. Insert the analysis checkpoint immediately after normalization; retain normal source validation. |
| `apps/worker/src/pipeline.ts:143` | Valid source bytes use `fullGlbObjectKey`, then become `ADMIN_REVIEW`, never current. Lines 158–159 build mobile and USDZ derivatives. Reuse this finalization sequence for the child, recomputing its bounds and height map. |
| `apps/worker/src/glb.ts:640` | `normalizeGlb(doc: Document): Promise<Document>` centres X/Z and sets the lowest point to `y=0`; it does not fill holes. |
| `apps/worker/src/glb.ts:668` | `validateGlb(report: GlbReport, fileSize: number, budget: AssetBudget, declared?: {width:number; depth:number; height:number}): ValidationIssue[]` checks geometry/budgets and declared scale; no topology-quality guarantee. |
| `apps/worker/src/convert.ts:163` | `blenderConvert(input: Buffer, from: string, to: string, python: string, code: string, extraArgs: string[] = []): Promise<Buffer>` is private, writes one output and deletes its temp directory. Generalize internally to return a fixed allowlist of outputs; retain conversion wrappers. |
| `apps/worker/src/convert.ts:173` | Existing runner has local 120-second / Docker 180-second timeouts, a 16 MiB process stdout/stderr cap and Docker `--network none`; preserve these bounds and cleanup. Output files currently use unbounded readFile at line 183; file caps below are new requirements. |
| `apps/worker/src/convert.ts:144` | `fullGlbObjectKey(assetId, productId, buffer)` hashes bytes; use the **child** ID, never overwrite a source key. |
| `apps/worker/src/db.ts:27` | `assertObjectAssetTarget(assetId: string, productId: string): Promise<void>` verifies row ownership and OBJECT kind. Extend repair checks to authoritative tier, source key/hash and parent identity. |
| `apps/worker/src/db.ts:51` | `updateAsset(assetId: string, u: AssetUpdate): Promise<void>` uses plain SQL; Prisma schema changes alone do not update worker persistence. |
| `apps/worker/src/storage.ts:17` | `putObject(key, body, contentType)` currently always uses public immutable cache headers; do not use that default for review-only previews. |
| `packages/jobs/src/index.ts:11` | `ProcessAssetJob` has no tier or repair strategy; `AssetJob` at line 33 currently has only process/generate variants. Re-read tier from DB. Retry options at line 61 allow two attempts. |
| `apps/worker/src/main.ts:25` | Asset queue invokes `handleJob`; add the repair job producer without restarting or changing room-capture processing. |
| `apps/api/prisma/schema.prisma:844` | `Asset3D` has version/status/current flags and geometry metadata, but no parent/repair/preview fields and no unique product/version constraint. |
| `apps/api/src/assets/vendor-assets.controller.ts:122` | Upload currently allocates `count + 1`; new concurrent child versions require serialized version allocation, not copying this arithmetic. |
| `apps/api/src/assets/vendor-assets.controller.ts:194` | `makeCurrent` locks product then a `VALIDATED` target and calls `setCurrent`; an `ADMIN_REVIEW` original cannot be restored until separately approved. |
| `apps/api/src/admin/admin-assets.controller.ts:116` | Admin approval changes `ADMIN_REVIEW` to `VALIDATED`, rechecks recess metadata and calls `setCurrent` transactionally. Keep revision checks and audit. |
| `apps/api/src/storage/storage.service.ts:120` | `presignGet(key: string, expiresInSeconds = 300): Promise<string>` can serve review previews after authorization; cache headers alone do not make an object private. |
| `apps/worker/src/config.ts:28`, `infra/docker-compose.tunnel.yml:46` | Blender defaults to `off`; tunnel explicitly disables it because its API image has no Docker CLI. |

## Proposed files

- New `apps/worker/src/repair/contracts.ts`, `heuristic.ts`, `analyse.ts`, `repair.ts`,
  `render.ts`, `analyse.py`, `repair.py`, `render.py`, and colocated Vitest tests. Python is invoked
  by the shared runner, not a separate shell/SSH command.
- Modify `apps/worker/src/convert.ts`, `pipeline.ts`, `db.ts`, `storage.ts`, `main.ts`, and their tests.
- Add `apps/worker/scripts/copy-repair-scripts.mjs` and extend `apps/worker/package.json` build to
  copy the three controlled Python files into `dist/repair/` after tsc. Resolve scripts relative to
  import.meta.url in development and built runtime, never cwd. `apps/worker/tsconfig.json:11` includes
  only TS; package deployment ships dist and `infra/docker/api.Dockerfile:32` builds before deploy.
  Verify all three scripts exist in a deployed worker artifact, with no source-tree dependency.
- Modify `packages/jobs/src/index.ts` for `RepairAssetJob` and additive repair result metadata.
- Modify `apps/api/prisma/schema.prisma`; add an additive migration under
  `apps/api/prisma/migrations/<timestamp>_ai_scan_repair/migration.sql` during implementation.
- Modify `apps/api/src/assets/vendor-assets.controller.ts` and
  `apps/api/src/admin/admin-assets.controller.ts` for authorized preview metadata/links; add API tests.
  AI-09 builds the visual comparison UI separately.

## Contracts and persistence

Validate worker/script JSON with strict Zod schemas. Version all reports (`schemaVersion: 1`), reject
unknown strategies and non-finite numbers, and cap arrays/file sizes before parsing.

Strategy input is exactly:

```ts
type RepairStrategy = {strategy: 'cap_base' | 'fill_holes' | 'mirror_x' | 'mirror_z' | 'combo' | 'none'};
```

`combo` expands to an ordered operation list stored in the report; it is not arbitrary Python or a
user-provided sequence. AI-08 sets `selector: 'heuristic-v1'`; AI-09 can later supply the same validated
strategy contract, subject to the same geometry guards.

Analysis JSON contains normalized input SHA-256, units `m`, bounds, mesh/component counts,
boundary/non-manifold edge counts, bounded boundary loops (`id`, vertex count, perimeter, area,
centroid, plane residual, `baseCandidate`), omitted-loop count, base coverage estimate,
`symmetry: {x: {score, matchedFraction, missingSide}, z: {...}, bestPlane: 'x'|'z'|null}`,
`openBase`, strategy/expanded operations, and structured skip reasons. Scores are in `[0,1]`;
unknown/unmeasurable values are null rather than fabricated zero-confidence geometry.

Add nullable `repairSourceAssetId` self-relation, `repairInputHash`, `repairAlgorithmVersion`,
`repairStrategy` and `repairMetadata Json?` to `Asset3D`. The metadata includes analysis,
operation metrics, render manifests and repair-run state. An additive unique constraint on
`(repairSourceAssetId, repairInputHash, repairAlgorithmVersion)` gives one child for each automatic
attempt; ordinary versions have null repair fields. No retroactive repair/backfill is automatic.

A render manifest has `schemaVersion`, `assetId`, `inputHash`, `phase: before|after`, camera/bounds
revision and six entries `{view: front|back|left|right|top|bottom, objectKey, sha256, width:256,
height:256, contentType:'image/png'}`. Persist keys, not expiring signed URLs. Store skip/error states
separately; an absent image is never reported as rendered.

New queued contract:

```ts
type RepairAssetJob = {
  type: 'repair-asset'; assetId: string; productId: string;
  sourceAssetId: string; inputHash: string; algorithmVersion: 'heuristic-v1';
};
```

`assetId` is the child, allowing existing job logging/results to retain their meaning. Derive input
storage keys, declaration, tier and strategy from persisted rows, never trusted queue-provided paths.

## Pipeline and version lifecycle

1. For `process-asset`, read authoritative asset/product identity and tier. Only
   `TIER3_VENDOR_SCAN` **root** versions are eligible. Team assets, parametric placeholders and
   repair children retain existing processing. Analysis receives bytes from immediately after
   `normalizeGlb`, never unnormalized coordinates. Validate and persist the source using the normal
   pipeline even if analysis/rendering fails; an invalid source remains rejected and is not auto-repaired.
2. With Blender available, analyse normalized bytes and render the before set. Save report/manifest
   against the source. If strategy is `none`, finish with the original review version and no child.
   Do not create a clone solely to attach previews.
3. After source validation succeeds, atomically create/reuse the child under a product row lock,
   allocating `max(version)+1`, `tier=TIER3_VENDOR_SCAN`, `sourceFormat=GLB`, `status=PENDING`,
   `isCurrent=false`, and frozen source hash/declaration/strategy. Copy raw provenance; keep an
   immutable normalized-input key in repair metadata. Never replace the original raw upload.
   Preserve authored recess fields for review, but revalidate against repaired bounds at approval.
4. Add `repair-asset` with a deterministic BullMQ job ID from child ID/algorithm. Persist
   `enqueuePending` with the child transaction, clear only after enqueue. Add a bounded reconciliation
   pass for those rows so a crash between DB commit and enqueue cannot leave permanent PENDING work.
   Use the same transactional product lock/max-version allocation for upload and parametric version
   creation in this controller; otherwise a concurrent upload can collide with a child version.
5. The repair handler verifies parent/child/product/tier/hash and refuses recursive child repairs.
   Claim work by a persisted attempt token and expiring lease, acquired with one conditional DB
   update. Store token, lease expiry and retry state in repairMetadata; use a 300-second lease,
   heartbeat every 30 seconds and a 240-second total task deadline. Live leases prevent duplicate
   processing; queue retry/reconciliation may reclaim an expired lease with a new token after a crash.
   ADMIN_REVIEW, VALIDATED and REJECTED children are terminal for this automatic attempt. FAILED
   infrastructure attempts are retryable within the existing two-attempt budget; record exhausted
   attempts separately. Reconciliation handles expired leases as well as pending enqueues. Heartbeat
   and final writes match token, lease and expected processing state, fencing stale workers.
   Run Blender into a fresh workspace, parse output, read GLB, normalize again, inspect, then
   `validateGlb` with the existing configured budgets and frozen declared dimensions. Reanalyse the
   result and reject worsening topology, non-finite geometry or excessive bounds changes.
6. On success store child GLB under `fullGlbObjectKey(childId, productId, bytes)`, update measured
   bounds/heightMap and status `ADMIN_REVIEW`, then build child mobile/USDZ derivatives using the
   existing helpers. Record after renders from the final stored GLB. Never call `promoteAsset`.
   Original source ID remains the response/polling ID; add an optional `repairedAssetId` and child
   state to vendor asset metadata so clients need not guess version numbers.
7. A repair validation error marks **only the child** REJECTED with structured issues. Infrastructure
   failures mark only the child FAILED and use existing bounded BullMQ retry policy. Retrying uses
   the same child ID and immutable input; do not duplicate versions or overwrite a version already
   approved/rejected by an admin. Conditional final writes must match attempt token and processing
   state. Derivative/preview failures are recorded warnings; they never approve or reject good GLB.
8. Admin reviews source and child independently through existing approval. Old versions and object
   keys remain; a previously validated original can be restored through existing `make-current`.
   No automatic current-version switch or deletion occurs.

## Analysis and deterministic heuristic

Work in metres in the normalized glTF Y-up frame. Blender imports glTF into its own Z-up coordinates:
explicitly transform to/from the glTF frame for analysis, plane tests and metadata; glTF `y=0` is
Blender ground `z=0`, and glTF `mirror_z` is not Blender's vertical axis. Test this mapping.

Use evaluated world-space mesh geometry, excluding lights/cameras, with a bounded welded analysis
copy (epsilon `1e-5 m`, never destructively weld across material/UV seams in the output). Walk edges
with exactly one adjacent face into closed loops; branched/open chains and non-manifold edges are
reported, not blindly capped. Cap analysis at 500,000 input triangles, 128 detailed loops and 10,000
deterministically sampled surface points. Report truncation and choose `none` when safety limits hit.

Base candidates must be simple, nearly horizontal loops within `max(0.005 m, 0.01 * height)` of the
normalized base. Estimate bottom coverage from projected downward-facing triangles and candidate
loops, accounting for disconnected legs; do not close the convex hull between furniture legs.
Symmetry compares deterministic reflected samples with nearest-surface distances normalized by
bounds diagonal; report overlap score and one-sided missing coverage separately. A balanced,
already-complete object is not a mirror candidate just because it is symmetric.

Use named, tested constants: fill simple non-base loops only when diameter is ≤5% of bounds
diagonal and ≤0.05 m, and cumulative new area ≤5% of original area. Base caps require planarity
residual ≤0.002 m and cannot bridge components. Mirror is opt-in to the heuristic only when matched
score ≥0.95, overlap coverage ≥0.9 and one-sided missing area is ≤15% of the estimated full surface;
otherwise report `MIRROR_UNCERTAIN`. Do not mirror a whole half-object or reconstruct unknown backs.
These are initial conservative engineering thresholds, to be evaluated on the five scan fixtures.

Choose: safe base only → `cap_base`; safe small holes only → `fill_holes`; safe asymmetric missing
patch only → `mirror_x`/`mirror_z`; multiple safe operations → `combo`; no safe operation → `none`.
Tie-break plane by higher score then X. Combo order: mirror missing patch, small-hole fill, base cap.
After each operation reanalyse; skip any subsequent operation whose guard no longer holds.

## Blender repairs and colour continuation

- **Base:** project only the eligible component's near-ground boundary to the glTF `y=0` plane;
  triangulate its simple polygon, preserve concavity and downward normals, and leave separate foot
  loops separate. Reject self-intersections or a cap intersecting retained geometry.
- **Holes:** apply `bmesh.ops.holes_fill` only to selected eligible boundary edges; grid fill may be
  used for compatible simple loops. Never call a mesh-wide fill over every boundary. Recalculate
  normals and remove degenerate **new** faces, preserving source faces and materials.
- **Mirror:** copy only the inferred missing patch from the reliable side, reverse winding and
  merge the seam with the bounded epsilon. Preserve existing geometry on both sides. Abort on
  duplicate/intersecting output or failed post-repair quality checks.
- **Texture:** preserve original material/image/UV data. Give new faces UVs tied to adjacent source
  boundary samples and dilate neighbouring texture colour into a dedicated repaired-face atlas
  region. Avoid painting over existing texels or inventing a complex hidden texture. When valid UV
  sampling is impossible, use a new material with the area-weighted neighbouring base colour;
  record `COLOUR_FALLBACK` and the affected face count for review. Keep output textures within the
  existing budget. Do not substitute large black/uninitialized patches or claim photorealistic recovery.

## Six-view rendering and storage

Render source and repaired GLBs at the same framing, cameras and exposure: orthographic front
`-Z`, back `+Z`, left `-X`, right `+X`, top `+Y`, bottom `-Y` in glTF coordinates. Centre cameras on
the source bounds; expand the common frame if valid repaired bounds require it. Use fixed neutral
background and lights, transparent-free 256×256 PNGs, modest sample count and no external resources.
Use a consistent up-vector for top/bottom. A test must detect flipped/mismatched views.

Generalize the private runner into an internal multi-output workspace helper reused by conversion,
analysis, repair and render wrappers. Accept only known relative output names, validate file signatures
and new per-file caps (GLB 60 MiB before configured validateGlb budget, JSON 2 MiB, PNG 1 MiB each,
all outputs 70 MiB total); stat and reject oversize files before reading them. Read results **before**
temp cleanup, and preserve `execFile` argument arrays, timeouts,
network isolation and log limits. Never interpolate product names, strategy JSON or storage keys
into Python source/shell commands. Limit simultaneous repair Blender work to one per worker initially.

Store PNGs in a review-only, non-public prefix/bucket policy with immutable content-hashed keys;
extend the worker storage helper to set explicit cache headers and use the private storage route.
`CacheControl: private` alone cannot override a public CDN route. Do not expose previews via
`ASSET_PUBLIC_URL`. Authorize owner vendor/admin access, then return 300-second `presignGet` links
through existing asset-list/admin-list response metadata. Include six ordered before/after views,
analysis summary and child/source IDs. Public product responses receive no review-only keys/URLs.
AI-09 consumes these stored bytes/keys and builds the UI; no UI is part of AI-08.

## Blender disabled / operational limits

When `BLENDER_MODE=off`, preserve current source handling: GLB/OBJ can still follow the existing
validation/review path, while FBX/USDZ conversion retains its existing `*_UNAVAILABLE` rejection
behaviour (`convert.ts:54`, `convert.ts:103`). Record repair state
`SKIPPED_BLENDER_UNAVAILABLE`, no fabricated mesh report/render manifest and no child version.
Do not claim scans were repaired. If an already-enqueued repair reaches a disabled worker, record a
non-retrying unavailable state on its repair run and leave the valid source untouched; an explicit
retry after capability restoration can reuse the same pending child. Do not spin in queue retries.

Enabling Blender in the tunnel requires a separate reviewed deployment change, not changing the
env value alone. This spec neither edits the live composition nor dispatches to the owner's SSH pane.

## Acceptance criteria and tests

1. Tier gate tests prove root vendor scans alone enter analysis; team/parametric/repair-child assets
   do not. Normalization precedes analysis; source and child independently use `validateGlb`.
2. Pure heuristic unit tests cover each strategy, exact threshold boundaries, ties, unsafe/branched
   loops, disconnected legs, uncertain symmetry, safety caps and `none`. No SDK/network calls.
3. Synthetic mesh fixtures cover an open-bottom box, one small hole, concave base, independent feet,
   asymmetric furniture, missing X/Z patches, mirrored UVs and invalid topology. Assert coordinates,
   triangle/texture limits, source-face preservation, repaired normals/colour and post-analysis metrics.
4. Runner tests mock `execFile`/storage: local/docker/off, fixed args, timeout, malformed JSON/GLB/PNG,
   missing/oversized output, cleanup, Y-up conversion, bounded logs and manifest ordering.
5. Pipeline/DB tests prove source preservation on every repair failure, no current promotion,
   retry/concurrent-delivery idempotency, upload-versus-repair version allocation, pending-enqueue
   recovery, lease-expiry recovery after worker crash, exhausted retries, wrong-parent/tier/hash
   rejection, stale final writes after reclamation/admin decision and child-only
   derivative updates. Mock S3, queue and Blender; do not require Blender or a key in ordinary CI.
6. API tests prove vendor ownership/admin authorization, signed preview expiry, no public review
   leakage, independent source/child approval, and rollback to a **validated** original. Use the
   existing `apps/api/test/helpers/app.ts:29` `createTestApp` pattern in an isolated e2e database.
7. A separately enabled Blender integration run uses five known incomplete-base scans with recorded
   third-party licences/provenance. Produce before/after contact sheets and JSON metrics; check
   geometry visually, then require `validateGlb` success and `ADMIN_REVIEW`, never `VALIDATED`.
   Record cases conservatively skipped; a skipped case does not count as repaired.
8. Build/package verification checks analyse.py, repair.py and render.py in dist/repair and the
   deployed worker artifact, then resolves each from the compiled runner without a source checkout.

## Verification commands (for implementation; not run for this docs task)

```sh
pnpm --filter @keyif/jobs build
pnpm --filter @keyif/worker typecheck
pnpm --filter @keyif/worker test
pnpm --filter @keyif/api typecheck
pnpm --filter @keyif/api test
pnpm --filter @keyif/api test:e2e -- assets.e2e.ts
```

Before any e2e/migration/storage-writing command, inspect its setup and explicitly select this
worktree's isolated AI test resources; do not inherit mobile/catalog DBs or production storage.
Add an opt-in `repair.integration.test.ts` with `RUN_BLENDER_REPAIR_INTEGRATION=1` for the five-scan
run, and document its exact invocation/evidence after implementation. CI's ordinary worker tests
mock Blender; no packages are installed or migrations executed as part of this specification.

## Plan corrections

- `blenderConvert` is private and single-output; reusing it for JSON plus six PNGs requires a shared
  multi-output runner, not calling an already-exported repair/render API.
- Decimation/texture downscaling occurs in the USDZ import script (`convert.ts:64`); it is not a
  universal Blender preprocessing step for every GLB/OBJ/FBX upload.
- `process-asset` currently updates the uploaded version in place. New child creation/provenance,
  idempotency and queue contracts must be implemented; no repair version flow exists today.
- `validateGlb` checks budgets/scale, not boundary closure or symmetry. Add explicit topology
  postconditions rather than treating its success as proof of repair quality.
- Blender's internal Z-up frame differs from normalized glTF Y-up. Base and mirror planes must be
  mapped explicitly; applying literal Blender Y-plane operations would repair the wrong surfaces.
- Existing `make-current` accepts only `VALIDATED` versions. Keeping an original in `ADMIN_REVIEW`
  alone is insufficient for immediate rollback; approve it independently before restoring it.
- AI-08 uses `none` with deterministic skip reasons. The plan's Haiku `rescan`, reflective flag,
  confidence judgement and `NEEDS_REFLECTIVE` queue belong to AI-09/AI-10, not this task.
- Tunnel Blender is disabled and cannot be enabled merely by flipping the environment value;
  analysis, repair and six-view previews are unavailable there until separate deployment work.
