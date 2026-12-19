# S9 audit fixes before the batch deploy

Source: independent audit of live `c637447fcbf8` → `origin/main` (owner's `denetim-raporu.md`, 2026-12-13). Owner decisions
(Ulaş, 2026-12-13): fix should-fix S1 and S3 in this deploy (done in the first commits of this branch), and then also
**S6 (light profiles): the permanent seed path** and **S2 (KVKK): bake cleanup on account deletion**, both in this PR.

## Done (commits 1–3)

- `20261213100000_s9_bake_limits_fix`: 2048 px / 5 bakes on the six paid END_USER codes (idempotent, additive).
- `BAKE_UPLOADS_ENABLED` (default `false`): `POST /designs/:id/bakes` → 422 `FEATURE_DISABLED`; list and delete keep working.
- Env examples: production writes `LIGHT_PROFILES_ENABLED=false` and `BAKE_UPLOADS_ENABLED=false`.

## Part A — S6: light profiles can be seeded in production

### Problem

`LIGHT_PROFILES_ENABLED` defaults to `true`. With an empty `light_profiles` table the web falls back to the built-in catalogue
(`FALLBACK_LIGHT_PROFILES_CATALOGUE`, the same 24 ids as `prisma/seed/ies/profiles.json`), but the vendor product save
(`catalog/light-spec.ts:138-145`) checks the table and answers 400 `LIGHT_SPEC_INVALID "Light profile … does not exist"`.
The documented production step (`seed:light-profiles` after `migrate deploy`) cannot run from the prod image:

1. `infra/docker/api.Dockerfile:40` deletes `/out/api/prisma/seed`, and the seeder reads the IES files from
   `../../prisma/seed/ies` relative to `src/catalog`.
2. The CLI is `prisma/scripts/seedLightProfiles.ts`, TypeScript outside `src/`; the image has no `tsx`.
3. The seeder itself is not production-safe:
   - the stored `ies_url` is built from `S3_PUBLIC_URL`, which is not in the env schema. In production it would fall back to
     `${S3_ENDPOINT}/${S3_BUCKET}/key`, the private R2 API endpoint, so the browser could not fetch the files. The app's
     `StorageService` uses `ASSET_PUBLIC_URL` (`config.s3.publicUrl`);
   - it always calls `ensureBucket` (HeadBucket, CreateBucket, PutBucketPolicy), which throws on a 403 from HeadBucket
     (`ensure-bucket.ts:14-18`). The R2 asset token may be object-scoped. (`StorageService.onModuleInit` tries the same at boot
     but swallows the errors.)
   - with settings missing it silently uses development defaults (`keyif` bucket, `keyifadmin` credentials, localhost).

### Change

1. **IES files become a runtime asset of the image**, like the room templates. The files stay in `prisma/seed/ies` (seven
   dev/test references read them there). The Dockerfile copies them to `/out/api/assets/light-profiles` before deleting the seed
   directory, and asserts `assets/light-profiles/profiles.json` exists.
2. `defaultIesSeedDir()` returns the first existing directory of `../../assets/light-profiles` (image: `/app/api/assets/...`)
   and `../../prisma/seed/ies` (repo).
3. `createEnvLightProfileStorage(env)`:
   - the public URL is `ASSET_PUBLIC_URL/<key>`, the same base `StorageService.publicUrlFor` uses. Without it (dev scripts
     only) it falls back to `S3_ENDPOINT/S3_BUCKET` as today. `S3_PUBLIC_URL` is dropped (never configured anywhere);
   - `ensureBucket` only when `NODE_ENV !== 'production'`;
   - in production, missing `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` or `ASSET_PUBLIC_URL` is a
     refusal (CLI exit 2, dry run included), never a fallback;
   - `Cache-Control: public, max-age=86400` instead of a year `immutable`: the keys are fixed, so a corrected file must be able
     to reach browsers.
4. **New compiled CLI** `src/catalog/light-profiles-cli.ts` → `/app/api/dist/catalog/light-profiles-cli.js`:
   - `--expect-database <name>` is required (existing `assertExpectedDatabase`);
   - `--dry-run`: validates the manifest and all 24 IES files (`validateIesFile`), prints the target database, bucket,
     public base and counts, and writes nothing;
   - otherwise runs `seedLightProfiles` (idempotent: upserts 24 profiles, replaces the 47 type mappings in one transaction,
     re-uploads the same bytes under the same keys) and prints the counts.
   - like `bootstrap/cli.ts` it loads no `.env`; `prisma/scripts/seedLightProfiles.ts` (dev, `pnpm seed:light-profiles`)
     loads `.env` and calls the same `main`.
5. **Production runbook** (deploy report, not code). Deploy with `LIGHT_PROFILES_ENABLED=false`, then run the CLI from the
   image just deployed. Use the `migrate` service: it has `pull_policy: never` and the same env file. A bare `c run api` can
   rebuild (`pull_policy: build`) or run `renoda/api:local`, because `IMAGE_TAG` is only set inside `deploy.sh`:
   ```
   T=$(git rev-parse --short=12 HEAD)
   IMAGE_TAG=$T c run --rm --no-deps -T migrate node /app/api/dist/catalog/light-profiles-cli.js --expect-database keyif --dry-run
   IMAGE_TAG=$T c run --rm --no-deps -T migrate node /app/api/dist/catalog/light-profiles-cli.js --expect-database keyif
   ```
   Check `GET /api/v1/light-profiles` (24 profiles, `iesUrl` on the public asset host, one file opens), then set
   `LIGHT_PROFILES_ENABLED=true` and redeploy. The flag stays the switch: off again is always safe.

### Tests

- Unit: the storage factory uses `ASSET_PUBLIC_URL` and skips `ensureBucket` in production; `defaultIesSeedDir` prefers the
  asset directory; the CLI refuses without `--expect-database`, and dry-run writes nothing.
- Existing `light-spec.spec.ts` seeder idempotency stays green.
- Image: a local `docker build` of `api.Dockerfile`, then a dry run of the CLI inside the image against a local database.

## Part B — S2 (KVKK): account deletion removes the bake objects

### Problem

S7-03 bakes are public WebP objects under `bakes/<designId>/<bakeId>/*.webp` (`Cache-Control: public, max-age=31536000, immutable`).
`DesignBakesService.purgeForDesignIds` is called on design and room deletion only. Account deletion soft-deletes the designs
(`account-deletion.service.ts:185`). At the hard delete the `design_bakes` rows cascade with the user, but nothing ever
deletes the objects. Home design set deletion (`home-designs.service.ts:184`) soft-deletes member designs without a purge too.

`AccountDeletionService` (UsersModule) cannot inject `DesignBakesService` (RoomsModule imports UsersModule: cycle).
`purgeForDesignIds` swallows storage errors (`storage.delete`), so a purge cannot tell "gone" from "still there". The
account-deletion flow relies on that difference: it keeps `data_purged_at` open and defers the hard delete while object data
remains.

### Change (revised after the architect review)

1. New `src/rooms/design-bakes-purge.ts`, plain functions with no Nest provider, like `capture/room-match/surface-purge.ts`.
   **Listing-driven, not row-driven.** An upload that crashed before its commit, a failed best-effort cleanup, or an eviction
   whose delete failed leaves objects without a row. `capture/generated-models-purge.ts` handles the same problem on this bucket
   by listing.
   - `purgeBakesOfDesigns(prisma, storage, designIds)`: for each design, `listKeys('bakes/<designId>/')` and `deleteStrict` every
     key; only when all went, `deleteMany` the design's rows. A list or delete failure keeps the rows and makes it `pending`.
   - `purgeAccountBakes(prisma, storage, userId)`: every design of the account, live or soft-deleted (rows stay until the hard
     delete), in pages, through the above. Counts only in logs.
2. `AccountDeletionService` (gets `StorageService`, which is global):
   - step 2: `purge` becomes `pending` if the bakes are `pending` (same evidence, same `data_purged_at` rule);
   - **after step 3 commits, the purge runs once more**, best effort. The access token works until step 5, so an upload could
     commit between step 2 and the soft delete. Step 3's `updateMany` waits for that upload's `FOR UPDATE` on the design, so
     nothing can follow it;
   - the daily sweep retries the bakes of anonymised accounts whose data purge is still open and that are not due yet. Unlike
     crops, bakes have no retention sweep of their own and are public;
   - `hardDeleteDue` deletes the user only when crops, training and bakes are all `done`. The `stuck` alert carries `bakes`.
3. `DesignBakesService.purgeForDesignIds` (design delete) goes through `purgeBakesOfDesigns`. It stays best effort and never
   throws: the person keeps the account there.
4. The room bake purge moves into `RoomsService.afterRoomRemoved`, so room delete and the **P3-4d merge**
   (`merge.service.ts:97`, B's designs soft-deleted) share it. It covers only soft-deleted designs, so a design moved to A keeps
   its bakes.
5. `HomeDesignsService.remove`: selects the live member ids inside the transaction, soft-deletes them, and after the commit
   purges their bakes through an optionally injected `DesignBakesService` (RoomsModule exports it).
6. **Edge cache:** new bake uploads get `Cache-Control: public, max-age=86400`. Deleting from R2 does not evict Cloudflare's copy
   of a public URL. This bounds the time only if no zone Cache Rule or Edge TTL overrides origin headers, which the repo cannot
   show, so the runbook checks one bake URL with `curl -I` (`cache-control`, `cf-cache-status`). Bakes are not live yet
   (uploads off by default), so no one-year objects exist. Purge-by-URL through the Cloudflare API is the stronger lever if ever needed.

### Tests

- `design-bakes-purge.spec.ts`: rowless orphans are deleted; a sibling prefix (`bakes/d10/` vs `bakes/d1/`) and another account
  are untouched; a failed delete or list keeps the rows and is `pending`, and a rerun finishes; paging.
- `account-deletion.service.spec.ts`: purge in step 2 and again after the content soft delete; pending on failure (marker open,
  rows kept, still anonymised); the hard delete defers while bakes are pending; the daily retry runs for open purges.
- `design-bakes.spec.ts`: `purgeForDesignIds` lists and never throws; new uploads carry the one-day header.
- `bake-purge-paths.spec.ts`: room removal (and so the merge) and home-set removal purge the right designs, after the commit.
- e2e `account-deletion.e2e.ts` is guarded to Redis DB 12 (M9 runner). Run it if the owner allows; otherwise CI covers it.

### Follow-up (not in this PR)

- `src/scripts/purge-user.ts` (M9-3W operator purge for crops and models) does not purge bakes. Account deletion, the path a
  user triggers, does.

## Out of scope

- Hiding the web bake button while `BAKE_UPLOADS_ENABLED=false`: moot, the owner decided (2026-12-13) that bake uploads ship
  **on** in this deploy.
- Vendor product path gating for light profiles: unnecessary once the table is seeded.

## Owner decision and edge-cache check (2026-12-13)

- `BAKE_UPLOADS_ENABLED=true` in production for this deploy. The schema default stays `false` (an environment without the line is off).
- Read-only check of `assets.renoda.app` (an existing catalogue WebP, `curl` GET three times): `cf-cache-status` MISS, then HIT
  with `age`. The edge caches these objects, and the origin `cache-control` (`public, max-age=31536000, immutable` on that old
  object) reaches the client unchanged, so no Browser TTL override applies. Response headers cannot show whether a Cache Rule
  overrides the **Edge** TTL. That needs a look at the zone's Cache Rules, or a `max-age=86400` object observed for more than a day.
  No bake object exists on live yet. (A HEAD request answered `DYNAMIC`; only GET reflects the cache.)

