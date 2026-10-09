# M7-03a implementation and verification — 2026-10-09

Implemented on `feature/mobile-m7`. **The migration has not been applied to the dev DB `keyif_mobile`.**
No dev DB writes, new dependencies, commits or server restarts were performed. The API e2e harness started and
stopped only its own temporary worker. The Object Capture prototype directory was read-only; proof fixtures
and helper scripts were written only under `/tmp`.

## Final behavior

USDZ is now an `AssetSourceFormat` in Prisma, the jobs contract and the web vendor asset type. The hand-written
migration is `apps/api/prisma/migrations/20261009150000_usdz_source_format/migration.sql`, dated after the existing
`20261006190000` migration. Its entire contents are:

```sql
ALTER TYPE "AssetSourceFormat" ADD VALUE 'USDZ';
```

The Prisma client was regenerated locally; generated Prisma sources remain ignored. `@keyif/jobs` was built so
API/worker imports of `dist` see USDZ. The OpenAPI document and API client schema were regenerated.

API detection checks ZIP content immediately after GLB/FBX magic, before glTF/OBJ text checks. It requires
`PK\x03\x04`, a stored (compression method zero) first entry, a non-empty name length at offset 26, sufficient
bytes for the filename beginning at offset 30, and a `.usdc`, `.usda` or `.usd` first filename. Other ZIPs return
ASSET_FORMAT even if their binary payload contains OBJ-looking lines or the filename says `.usdz`. A `.usdz`
extension cannot enable a text/extension fallback. Existing GLB/FBX magic still takes precedence as instructed.
Swagger and ASSET_FORMAT now list USDZ; the existing 60 MiB raw upload cap is unchanged.

`usdzToGlb` mirrors FBX's local/docker/off plumbing. Disabled conversion rejects with the exact user-facing
USDZ_SOURCE_UNAVAILABLE message. Failures use USDZ_SOURCE_CONVERSION. The Blender script reads/prints stage
`metersPerUnit` and up-axis through `pxr`, including USD's unauthored 0.01 default. It supplies `scale=mpu` and
sets `apply_unit_conversion_scale=False` only when the importer exposes that property, preventing double scaling
on Blender 5.2 while retaining 4.2's scale option. The stage metadata line is forwarded to the worker stdout log.

Triangle and texture limits are passed as script arguments from the worker's asset budget. Over-budget geometry
gets a collapse Decimate modifier with `0.98 * maxTriangles / count`, applied during GLB export. Oversized images
are scaled with aspect ratio retained and repacked; export uses JPEG, GLB, applied modifiers and Y-up.
Timeouts remain 120 s local / 180 s Docker, and Docker uses the same mount and `--network none` as FBX.
Production Docker 4.2.3 was not executed locally; options were guarded and the 4.2 importer source's scale
property was checked. Actual conversion proof used installed Blender **5.2.2 LTS**.

The new USDZ switch case feeds the existing normalization, validation, ADMIN_REVIEW and derivative path unchanged.
This remains a vendor scan, tier TIER3_VENDOR_SCAN; admin approval is still required before it can become live.
This API/worker change is the backend-owner area explicitly authorized by M7-03a and should be announced in the PR.

The web's two asset displays render the raw **USDZ** source value beside file size; no label map was added.
VendorModelPage already displays GENERATED as GLB and otherwise prints sourceFormat. VendorProductEditPage prints
sourceFormat directly. English/Turkish asset-issue messages now handle both USDZ source errors, and ASSET_FORMAT
mentions USDZ. **Upload inputs remain `.glb,.gltf,.obj,.fbx`**: USDZ is intended to come from M7-03b's native app.
No changes were made to those page components.

## Verification output

| Check | Result | Output |
| --- | --- | --- |
| Prisma client generation | Passed; no DB migration run by this command | [log](/tmp/keyif-m7-03a-prisma-generate.log) |
| `pnpm --filter @keyif/jobs build` | Passed | [log](/tmp/keyif-m7-03a-jobs-build.log) |
| API unit tests | 5 files, 24 tests passed | [log](/tmp/keyif-m7-03a-api-unit.log) |
| API typecheck / ESLint | Passed | [types](/tmp/keyif-m7-03a-api-types.log), [lint](/tmp/keyif-m7-03a-api-lint.log) |
| Full isolated API e2e | 23 files, 189 tests passed (33.28 s) | [log](/tmp/keyif-m7-03a-api-e2e.log) |
| Worker tests, `BLENDER_MODE=off` | 33 passed; 2 existing opt-in Blender cases skipped | [log](/tmp/keyif-m7-03a-worker-tests.log) |
| Worker typecheck / ESLint | Passed | [types](/tmp/keyif-m7-03a-worker-types.log), [lint](/tmp/keyif-m7-03a-worker-lint.log) |
| Root `pnpm lint` | Passed, zero warnings | [log](/tmp/keyif-m7-03a-lint.log) |
| Root `pnpm typecheck` | Whole workspace passed | [log](/tmp/keyif-m7-03a-typecheck.log) |
| OpenAPI export and API client generation | Passed | [export](/tmp/keyif-m7-03a-openapi.log), [generation](/tmp/keyif-m7-03a-client-generate.log) |
| `pnpm --filter @keyif/api-client check` | Passed against intended uncommitted artifacts using temporary Git index/object directory; real index/history unchanged | [log](/tmp/keyif-m7-03a-client-check.log) |
| Local Blender seed round-trip | Passed, zero bounds drift and asset budget passed | [log](/tmp/keyif-m7-03a-blender-proof.log) |
| Additional USD default-unit proof | 100-unit Z-up cube becomes 1-metre GLB; budget passed | [log](/tmp/keyif-m7-03a-default-unit-proof.log) |

API unit tests cover USD-first ZIP variants, OBJ-looking bytes inside binary ZIPs, non-USD/compressed ZIP rejection,
truncated headers/names and existing formats. Isolated e2e covers a complete stored ZIP beginning with model.usdc:
202, sourceFormat USDZ, tier TIER3_VENDOR_SCAN and a real queue add; a PNG-first ZIP named `.usdz` returns
400 ASSET_FORMAT. The sniffing fixture's USD payload is synthetic, so that case verifies upload/queue acceptance,
not USD geometry validity. Actual valid source conversion is covered by the Blender proof and worker pipeline test.
Worker unit tests mock execFile for local/docker arguments, texture/triangle limits, version guards, metadata
logging, off mode and typed failure. Pipeline tests assert a USDZ source ends in ADMIN_REVIEW after validation,
and unavailable/failed conversion ends in REJECTED with the source error code in the structured rejection reason.
No real Blender is started by the default unit-test run.

### Isolation and client check

A task-specific copy of the existing `/tmp/keyif-m7-api-e2e.cjs` harness rewrote DATABASE_URL to
`keyif_mobile_e2e`, set **REDIS_URL=redis://localhost:6379/5**, asserted both before any operation, and started
its own temporary worker with BLENDER_MODE=off. Only that isolated DB received `prisma migrate deploy` and seed
writes. The log explicitly identifies `keyif_mobile_e2e` before applying the new migration. The existing servers
and worker were not restarted. The initial sandboxed attempt could not reach Postgres; the approved retry passed.

The client `check` ends in `git diff --exit-code`; comparing against the original index would reject the intended
new uncommitted Swagger/schema comments. To verify deterministic regeneration without a commit or staging in the
real checkout, the actual check command ran with a temporary index and object directory under `/tmp`, containing
only the two intended generated artifacts over HEAD. Git objects were read from the worktree's resolved object
directory. Regeneration matched exactly, and a before/after hash verified the real Git index stayed unchanged.
The check script itself was not modified. Normal Git status still shows the intended uncommitted generated files.
The existing Vitest/Vite CommonJS configuration notice appeared; it is unrelated and does not fail tests.

## Local Blender proof (fixtures only under `/tmp`)

The source is the repository sofa seed, normalized through the existing worker path. M7-02 `glbToUsdz` generated
`/tmp/keyif-m7-03a-proof/seed.usdz`; `usdzToGlb` converted it to `seed-roundtrip.glb`.

| Fixture | Stage metres/unit | Stage up-axis | GLB bounds min → max (metres, X/Y/Z) | Triangles | Max texture px | GLB bytes | Budget |
| --- | ---: | --- | --- | ---: | ---: | ---: | --- |
| Seed GLB → USDZ → GLB | 1.0 | Y | (-0.950000, 0, -0.430000) → (0.950000, 0.900000, 0.430000) | 186 | 0 | 16352 | PASS |
| Additional unauthored-unit cube | 0.01 | Z | (-0.500000, -0.500000, -0.500000) → (0.500000, 0.500000, 0.500000) | 12 | 0 | 1476 | PASS |

Seed bounds match the source exactly: **maximum delta 0 metres**, within the requested 1 mm. This seed has no
textures, hence the reported maximum texture dimension is zero. The additional synthetic cube intentionally
omits authored metres/unit and contains a 100-unit cube; its converted size is approximately 0.99999998 m on each
axis, proving the 0.01 fallback is applied once. The budget used is 50,000 triangles, 2048 px and 5,242,880 bytes.
The emitted `KEYIF_USDZ_SOURCE` lines are in the proof logs and include both required stage values.

Read-only recursive searches with hidden/ignored files included found **no `.usdz` files** under
`/Users/ulasctmac/projects/object capture 3d`. There is therefore no real Object Capture model proof to claim.
The owner's M7-03b device QA must supply/verify a real model.usdz; no prototype files were edited.

## Files added/changed

- `apps/api/prisma/schema.prisma`.
- New `apps/api/prisma/migrations/20261009150000_usdz_source_format/migration.sql`.
- `apps/api/src/assets/vendor-assets.controller.ts` and new `vendor-assets.controller.spec.ts`.
- `apps/api/test/assets.e2e.ts`.
- `packages/jobs/src/index.ts`.
- `apps/worker/src/convert.ts`, `pipeline.ts`, `pipeline.test.ts` and new `usdz-source.test.ts`.
- `apps/web/src/vendor/products.api.ts`.
- `apps/web/src/i18n/locales/en.json`, `tr.json`.
- Regenerated `packages/api-client/openapi.json`, `src/schema.d.ts`.
- `docs/tasks/mobile/M7-03a-usdz-source-format.md` and this verification document.

Generated Prisma and jobs dist files are local/ignored artifacts. No package manifest or lockfile changes.

## Owner-run dev migration

Please apply the migration to `keyif_mobile` yourself when ready, from the configured checkout:

```bash
pnpm --filter @keyif/api prisma:deploy
```

The task's Rules explicitly say: “Apply the new migration to the dev DB only with `prisma migrate deploy`, after
asking in your report; I run it.” That is why this step is reserved for the owner and remains unapplied to dev.
No `migrate dev` was run anywhere. Server restarts are also left to the owner.
