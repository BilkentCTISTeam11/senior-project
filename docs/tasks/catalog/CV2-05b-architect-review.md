# CV2-05b architect review — seed import plan (05b–05e)

Date 2026-10-27. Reviewer: independent software architect (did not write the spec). Base `5795212` plus the uncommitted 03c WIP, which I did
not touch. Reviewed `CV2-05b-seed-import-plan.md` against `CV2-05-seed-import.md`, `CV2-05-architect-review.md`, `CV2-05a-manifest-gate.md`,
`CV2-05a7d-validation.md` (S PASS), `CV2-05a7d-selection-freeze-dry-run.md` §3, `packages/catalog-manifest`, `apps/worker`, the Prisma schema and
migrations, `infra/` and `pnpm-lock.yaml`.

No existing file was edited and nothing was committed. Evidence I produced lives in the session scratchpad only: a `git archive HEAD` of the repo,
built with `docker build -f infra/docker/api.Dockerfile` (the scratch image was removed afterwards), and a read-only analysis of
`05a7d-S2/back/report.json`.

## Verdict: APPROVE WITH CLARIFICATIONS

The architecture is sound: pure verified plan, then upload, then one create-only transaction. The split, the pins, the deterministic ids, the
provenance tables and the one-off-container live path are the right shape. Two of the spec's factual claims are wrong (F1 registry coverage, F3
Dockerfile build failure), and four gaps would break the first real run or a live operation (F1, F2, F4, F6). Fold the High findings into the
spec, and split 05b (F7), before it goes to Codex. None of this needs a new owner decision.

## What I verified as correct (no action)

- **Pins.** `seed/catalog.json`, `selection-r3.json`, `selection-r2.json`, `category-overrides-r3.json`, the SAM equivalents and the role table
  (raw sha `2eb2704c…`) all re-hash to the spec's values. The scratch inspector input `selection.json` equals `selection-r3.json`. `report.json`
  re-hashes to `7c15cbcd…`. The manifests and registry hashes (`2d1b38d1…`, `caa0e1c0…`) appear in the server's `S-summary.txt`.
- **S facts.** From `report.gate.records[].identity`: 267 selected, 267 distinct `productKey`, one model per family, exactly 2 `imageKeys` each,
  532 unique image keys, shared only for `268ab937…` and `f4ede2ff…`. All 267 `productKey`s match `^<source>:family:[a-f0-9]{32}$`.
  `mobileDerivationPending` is 3 with the three named SAM ids. All the spec's §0 numbers hold, including the byte totals.
- **Gate recompute (§2.1 step 3).** The call is correct. `a09-cli.ts` passes
  `evaluateGate(manifests, selection, DEFAULT_LIMITS, roles, leaves, verified.parsed.hashes.files['final-manifest-v1.jsonl'])`, and that value
  equals `report.adapter.manifestSha256` (`a09-adapter.ts:916`). Gate and CLI code are unchanged since the S bundle commit `7756073`. The only
  later change to `catalog-manifest` is `de7a812`, which touched the role-table data, and S2 already used it. So the recompute is expected to hold.
  The report's `inputPins.categoryRolesMatchesA` is `false` by design after the widening, so verify must not require it.
- **Placement parity (§2.6).** I parsed `category-roles.json` against `20261024100000_catalog_placement_rules` plus
  `20261027200000_catalog_mount_widening`. For every `object` leaf, `mounts ⊆ allowed_anchors` holds with zero mismatches, including the SURFACE
  guests and the two widened leaves. The five opening and four material leaves are correctly out of scope.
- **Recess (09a1).** No migration sets `default_recess_depth` for any leaf, and the three `accepts_recessed` hosts are set without a depth.
  `recess_depth` and `recess_shape` NULL satisfy all three CHECKs, so "inherit, ordinary" is accurate. `RECESS_ENABLED` defaults to false.
- **03c compatibility.** The new `assets_3d_object_parent_ins` trigger and the deferred surface-profile constraint triggers accept an OBJECT product
  inserted before its asset in the same transaction. `status`/`kind` rules for OBJECT rows are unchanged.
- **UUIDv5 (D1).** There is no UUIDv7-pinned validation in api, web, mobile or scene-engine. `ParseUUIDPipe` and `@IsUUID()` use the default
  "any version". D1 is safe.
- **Moderation trigger (§2.4).** `product_images_content_touch_trg` is AFTER INSERT and bumps `content_version` per image. `products_content_touch`
  is BEFORE UPDATE and ignores moderation columns. Setting `moderated_version` last is correct.
- **`deploy.sh` never seeds.** `migrate` is the only DB write. A one-off importer is therefore needed (see F3).

## Findings

### F1 — High — §2.1 step 4: the registry only covers ABO, so `verify` would fail on 55 real records

`createAboRegistry` emits `source: 'abo'` rows only. Fixture and SAM family keys are not registry members; they are derived as
`${source}:family:${sha256(modelId).slice(0,32)}` (`a09-adapter.ts:514`, `adapters.ts:169`). "Every selected record's `familyKey` exists in the
registry and `modelId` is in its `members`" is false for the 27 fixtures and 28 SAM records.

**Fix.** Rewrite step 4:
- For `abo` records, require `familyKey` in the registry, `modelId` in `members`, and `indexRegistry` to pass.
- For `renoda-fixture` and `renoda-sam3d`, recompute `${source}:family:${sha256(modelId).slice(0,32)}` and require equality with `record.familyKey`.
  Also require that no registry row carries those sources.
- Add a synthetic-bundle test for each branch.
- Use the code's name `productKey` for the identity field. `familyKey` is the record field and `productKey` is the `planIdentity` field. Say
  which one the plan carries, and name the DB column accordingly.

### F2 — High — "importer-bound" vendors and users have no binding row

§2.5 and §2.7 depend on a vendor or user being "bound to the importer" (`vendor_unbound`; rollback deletes vendors "only if importer-bound"). No
table or column records it. The batch row carries only hashes and counts, and the four provenance tables bind products, models and images.
Consequences:
- A re-apply after a rollback that removed products but kept an account would hit `vendor_unbound`.
- A rollback cannot tell which `users` and `vendor_profiles` rows it owns.
- A hand-created user with the same slug or email cannot be told apart from an importer account.

**Fix.** Add `catalog_import_vendors(id, batch_id, slug UNIQUE, user_id UNIQUE → users RESTRICT, vendor_profile_id UNIQUE → vendor_profiles RESTRICT,
created_at)`. Define:
- A vendor is bound iff its `slug` is in this table with matching `user_id` and `vendor_profile_id`.
- A same-slug or same-email row without a binding is `CONFLICT vendor_unbound` (as written).
- Rollback deletes a vendor only if it is bound **and** has no remaining products, `inquiry_threads`, `store_reviews`, `vendor_members`,
  `campaigns` or `vendor_documents`.
- A re-apply with vendors bound and products absent re-creates products against the bound vendors.
- Extend the DB-check with "apply, rollback, re-apply" and "unbound same-slug vendor".

### F3 — Medium — the first deploy finding is not reproduced: the Dockerfile builds today; the real gaps are elsewhere (F4, F5)

Spec §0.2 and R1 say the image build "is expected to fail on the first deploy". The `COPY` omission is real, but it does not break the build:
- `pnpm install --frozen-lockfile --filter @keyif/api... --filter @keyif/worker...` succeeds with `packages/catalog-manifest/package.json` absent.
  It prints "Scope: 5 of 6 workspace projects" and links the not-yet-copied directory (a dangling symlink until the later `COPY packages`).
- `pnpm --filter './packages/*' build` builds `catalog-manifest` because tsup and zod resolve through pnpm's hoisted root bin. This works by
  hoisting luck.
- I ran the full `docker build -f infra/docker/api.Dockerfile` on a `git archive HEAD` of this branch (arm64 host) and it exited 0.
- In the runtime image, `/app/worker/node_modules/@keyif/catalog-manifest/{dist,data,package.json}` exist, with all of `data/` present because
  the package's `files` field includes it.
- `import('@keyif/catalog-manifest')` works from `/app/worker`, and `/app/api/node_modules/@keyif/` also has the package.

**Fix.**
- Correct §0.2 and R1: the build passes today; the missing `COPY` is a latent hygiene gap.
- 05b3 should still add `COPY packages/catalog-manifest/package.json packages/catalog-manifest/` to the `deps` stage, so its devDependencies are installed
  deterministically.
- 05b3's "add `data/`" is unnecessary: `data/` ships through `files`. Delete it from the 05b3 row.
- Keep "show a green `docker build`" in 05b3 evidence, and note that my run was on arm64 while the ai-server is likely x86_64.
- The real runtime gaps are F4 and F5.

### F4 — High — the importer cannot find its inputs inside the image (`seed/catalog.json`, data subpaths)

- §2.1 step 3 needs `canonicalLeaves(seed/catalog.json, roles)`. The runtime image has no `seed/` (`ls /seed /app/seed` fails; the Dockerfile copies
  only `packages` and `apps`). A live `plan` or `apply` could not recompute the gate, which §3.2 requires on the live path.
- The package `exports` map exposes only `"."`. `import '@keyif/catalog-manifest/data/selection-r3.json'` fails with
  `ERR_PACKAGE_PATH_NOT_EXPORTED` (tested in the image). The existing readers resolve paths relative to the repo root
  (`freeze-r3.ts: ../../../..`), which is wrong under `/app/worker/dist`. The spec does not say how the importer locates `selection-r3.json`,
  `selection-r2.json`, `category-roles.json`, `category-overrides-r3.json` or the new defaults file.
- The SAM-equivalents file is pinned in `docs/…` and is not in `data/`. The importer only needs its sha, but this should be explicit.

**Fix.**
- Add `data/canonical-leaves.json` to the package. It is the sorted leaf slug list, sha-pinned in `SEED_IMPORT_PINS`. A package test asserts it
  equals `canonicalLeaves(seed/catalog.json, roles)` in the repo, so `seed/` need not be shipped.
- Move the pure `canonicalLeaves` from `apps/worker/src/catalog/a09-cli.ts` into `catalog-manifest`, so `catalog-import` need not import
  `a09-cli`.
- Add to the package exports either a `./data/*` subpath, or (preferred) a generated TS module `src/seed-data.ts` that embeds the byte-pinned JSON.
  The code hashes the embedded bytes against the pins, so there is no runtime path resolution.
- A DB-free container smoke test in 05b3 runs `node dist/catalog-import/cli.js verify` against synthetic inputs inside the built image.

### F5 — Medium — the live execution wrapper is under-specified (one-off container is the right path, but five traps)

I confirm the shape: `deploy.sh` only builds, migrates and starts. A data import must be a separate operator-run step on the image `deploy.sh`
built, not part of `migrate` (no go-gate, no R2 or bundle there) or a SQL migration (cannot carry 0.75 GB or R2 writes). The traps:
1. `deploy.sh` exports `IMAGE_TAG=$(git rev-parse --short=12 HEAD)` only inside its process. A hand-typed `docker compose run importer` resolves
   `renoda/api:${IMAGE_TAG:-local}`, a stale or missing image.
2. The tunnel overlay must also define `importer`, with `image: renoda/api:${IMAGE_TAG:-local}` and `pull_policy: never`. Otherwise compose tries a
   GHCR pull with the prod file's `ghcr.io/...` name.
3. The image user is `app` (uid 10001). The export directory is `mkdir -m 700` owned by `ulas`, so a read-only bind mount is unreadable.
4. The image contains no commit id (`.git` is in `.dockerignore`), so `catalog_import_batches.tool_commit` cannot be filled.
5. Profile `live` says "database name equal to compose `POSTGRES_DB`", but the container's env comes from `.env.production`. State that
   `POSTGRES_DB` is read from there, or compare against the name in `DATABASE_URL` plus the fixed expectation `keyif`.

**Fix.** 05b3 delivers `infra/catalog-import.sh <mode> …` that:
- Derives `IMAGE_TAG` from `git rev-parse --short=12 HEAD`.
- Refuses if `docker image inspect renoda/api:$IMAGE_TAG` fails or the checkout is dirty.
- Prints the image id.
- Runs `docker compose -f … -f …tunnel.yml --env-file infra/.env.production --profile ops run --rm --no-deps --user "$(id -u):$(id -g)"`
  with read-only mounts.

Also:
- Add `ARG GIT_SHA` to the Dockerfile, set it from `IMAGE_TAG` in the tunnel overlay `build.args`, and expose it as `ENV GIT_SHA`. The importer
  records it as `tool_commit`.
- Define `importer` in both compose files.
- The importer on the Mac must refuse the `live` profile unless the DB host is `postgres` (the compose service). That prevents a tunnelled live
  connection from a laptop.

### F6 — High — create-only plus a wrong public base URL is unrecoverable; the URL mapping is unspecified

`assets_3d.glb_url/mobile_glb_url` and `product_images.url` are absolute URLs. §2.6 lists only `glb_url` and never says how URLs are built. D1 and
D5 promise an environment-independent upload plan. With D4 (never update existing rows), a mis-set `ASSET_PUBLIC_URL` at apply bakes 1,068 wrong
URLs into rows the importer will never fix. The local value is a hostname-based URL (`http://ulass-macbook-pro.local:9000/keyif-catalog`).

**Fix.**
- The plan stores keys only, with no URLs and no environment-specific numbers. `planSha256` therefore excludes URLs.
- At apply, `url = ASSET_PUBLIC_URL.replace(/\/$/, '') + '/' + key`, using the same function the worker uses.
- Profile `live` pins `ASSET_PUBLIC_URL === 'https://assets.renoda.app'` and the bucket `renoda-demo`, else exit 5. Profiles `local-catalog` and
  `e2e` pin the `keyif-catalog` bucket and require the URL to end in `/keyif-catalog`.
- Apply refuses to start unless HEAD of one planned primary key through the public URL returns 200 with the expected length. The local run needs
  this too, since the legacy bucket policy is assumed.
- The DB-check asserts every written URL equals `base + '/' + object_key`.

### F7 — Medium — 05b is too large for one reviewable part; split it

05b bundles: schema and migration, a pure planner and pins package, a Python export tool, a bundle verifier, measurement, mobile derivation, a
snapshot, apply, rollback, upload, profile guard, CLI, lint rules, and a real-data operation. That is several thousand lines across three
languages and three review domains. "One spec per subtask or smaller" and "split large tasks" apply.

**Fix.** Keep the letters 05b/05c/05d/05e. Split 05b into:
- **05b-1 pure plan.**
  - `packages/catalog-manifest/src/seed-import.ts`, the pins, `canonical-leaves`, the defaults file, and `verifySeedInputs`/`planSeedImport` tests.
  - The Python export tool with its tests.
  - No DB.
  - Gates: package tests, Python tests, `lint`/`typecheck`/`build`.
- **05b-2 schema, apply, rollback.**
  - The migration, the profile guard, `snapshot`, `apply`, `rollback`, `deactivate` (F14), and the e2e DB-check on a synthetic 3-family bundle.
  - Rebased on the 03c commit (F12).
- **05b-3 bundle, stage, upload, local operation.**
  - The tar reader (F9), `measure`, `derive-mobile` (F8), upload, `report`, and the operator run on `keyif_catalog`.
- The names 05b2 (attribution) and 05b3 (deploy) are taken. Either call the sub-parts 05b-1/-2/-3 as above, or rename attribution and deploy to
  05f and 05g, so letters and subtask names do not collide.

05e can fold into 05d as its closing verification step. They share one gate (`G-A1`), and §3.2 already says "immediately 05e". Keep the independent
verifier requirement, but not a separate part.

### F8 — Medium — derived mobile files are checked less strictly than the gate checks A's own mobiles

The gate's `inspectAsset(mobile,'mobile')` requires bytes ≤ `maxFileBytes`, nonzero geometry, triangles ≤ `mobileMaxTriangles`, texture ≤
`mobileMaxTexturePx`, `unreadableTexture` false, PBR (`everyPrimitiveHasMaterial`, not unlit, material and primitive counts), origin within
`originEpsilonM` of the declared bottom-centre, and bounds equal to the primary within `dimsMatch`. §2.4 and §2.8 check only triangles, texture and
`dimsMatch`. Simplification with `lockBorder` can move the origin, and WebP conversion can flip `unreadableTexture`.

**Fix.**
- Export from `gate.ts` a pure `assetFactsViolations(facts, role, originRule, limits)`, factored out of `inspectAsset` (no behaviour change; the
  gate recompute test stays green). The importer applies it to each derived file, with `role = 'mobile'`.
- Include the PBR, origin, bytes and texture-readability checks in the stage failure codes (`mobile_derivation_failed:<modelId>:<code>`).
- Reuse `inspectModelInProcess` and `inspectImageInProcess` from `catalog/inspect-core.ts` for measurement instead of re-implementing it in
  `measure.ts` (importing from `catalog/` is allowed; the reverse rule only forbids `catalog/` importing the importer).
- §2.8 option (b), accept `mobile_glb_url NULL`, is not authorised by the owner and must stay out of the spec until confirmed. Keep the default as
  "block, owner decides". The stage output is a Mac-only artefact moved to the server by owner scp, so the server-side `upload` must re-hash the
  three files against the plan's pinned sha256.

### F9 — Medium — the tar reader is unspecified and a new dependency would be needed

The bundle is a tar, but Node has no tar reader. The spec mentions none, and `pnpm-workspace.yaml` enforces `minimumReleaseAge` plus an
allow-list, so a new dependency needs its own vetting.

**Fix.** Pick one and state it:
- (a) A hand-written strict ustar reader (about 60 lines, no new dependency), accepting only regular-file entries named `index.json` or
  `files/<64-hex>`, with sizes capped. It refuses PAX, GNU long names, links, devices, absolute paths and non-zero uid/gid or mtime, and it streams
  through sha256 and never buffers 0.7 GB.
- (b) Drop the tar. The exporter writes `files/<sha256>` plus `index.json` plus a `SHA256SUMS`, and the owner copies the directory with
  `scp -r`, with a single parent hash printed by the tool.

Recommendation: (a). The reader tests then include a flipped byte, a symlink member, an oversize member, a duplicate member and a name with `..`
(these tests are already in §2.13).

### F10 — Medium — image object-key extension and content type are undefined

D5 keys use `images/<imageId>.<ext>`, and `PutObject` needs a `ContentType`. `ImageFactsSchema` carries only `path`, bytes, width, height and role.
Taking the extension from `path` is untrusted, and mismatched types matter for `immutable` caching.

**Fix.** Derive the format from the verified bytes (sharp metadata `format`) and allow only `jpeg→image/jpeg,.jpg`, `png→image/png,.png`,
`webp→image/webp,.webp`. Anything else is `image_format_unsupported`. Pin the format in the plan so `upload_plan_sha256` covers
`{key, sha256, bytes, contentType}`. GLB uses `model/gltf-binary`, as the worker does.

### F11 — Medium — raw SQL needs a schema-drift guard

The importer writes through raw `pg` into `users`, `vendor_profiles`, `products`, `assets_3d` and `product_images`. Every `@updatedAt` column is
NOT NULL without a DB default, ids have no default, and `product_images` triggers bump `content_version`. A later migration that adds a NOT NULL
column (03c already added triggers) would make the importer fail in the live transaction, or worse, insert wrong defaults.

**Fix.** The DB-check introspects `information_schema.columns` for those five tables and fails if any NOT NULL column without a DB default is not in
the importer's `INSERT` column list. Run it as part of the importer's check, so a future migration breaks CI rather than the live apply. Assert the
trigger-maintained values (`content_version`, `search_vector` non-null) after the insert.

### F12 — Medium — shared `keyif_catalog_e2e` and the 03c ordering (spec Q4 point)

- Both 03c's `surface-admission.db-check.ts` and the planned 05b DB-check use `keyif_catalog_e2e`. The 05b assertions "fingerprints of
  products/assets/images/vendors/categories unchanged" are global and flake if the other check writes concurrently.
- The migration order is not a correctness issue. 05b's migration has no DDL dependency on 03c (FKs only to existing tables), and
  `prisma migrate deploy` applies unapplied migrations regardless of order. The real dependencies are textual: `schema.prisma` is edited by both,
  and the 05b DB-check must run on a DB that has the 03c migration applied, so the importer's rows go through its triggers.

**Fix.**
- Do not start the 05b-2 schema work until 03c is committed. Rebase on it, take a timestamp greater than the last committed migration
  (currently `20261027213000`), and never edit 03c files.
- Re-run the 05b DB-check after the rebase.
- Scope all fingerprints to the run's own ids or slug prefix, never whole tables. Serialise the two DB-checks with a Postgres advisory lock on the
  e2e DB or a documented "one DB-check at a time" rule (as `asset-target.db-check.ts` does with `runId`).
- 05b2 (attribution) edits `products.service.ts`, which 03c is also changing. Sequence 05b2 after the 03c commit.

### F13 — Medium — the `plafonyer` fixture mapping is wrong, and ceiling height-pinning is an engine gap

The spec asked the architect to check `plafonyer`. `isHeightAdjustable` pins a ceiling item only when `fixtureType ∈ {SPOT, LED_STRIP}`. Every
other ceiling item, including `CHANDELIER`, `PENDANT` and `NONE`, is "keeps its rod, can be lowered" by design. A `plafonyer` is a flush or
semi-flush ceiling light, so `PENDANT` is semantically wrong, and `NONE` is just as unpinned. The same holds for the two `tavan-vantilatoru`
items (CEILING items with `NONE`).

**Fix.**
- In the defaults map use `plafonyer → NONE` (and keep `avize-sarkit → CHANDELIER`). `fixtureType` has no other consumer than labels and this
  rule (`apps/web` and `scene-engine` usage checked).
- Record a follow-up outside 05b: add a flush category set to `mountRules.ts` (like `CEILING_HUNG_CATEGORIES` for `perde`) covering `plafonyer`
  and `tavan-vantilatoru`. Until then those five products can be lowered in the editor, which is a known limitation, not an importer fault.
- The editor smoke in §2.13 should include one `plafonyer` and state the observed behaviour.

### F14 — Medium — no kill switch for a bad live batch; D8 is misread in places

- Public visibility is `status = ACTIVE`, not deleted, not taken down and vendor `APPROVED` (`products.service.ts`). `moderated_version` only
  affects the admin moderation queue (post-publication review). So "ACTIVE + pre-moderated" publishes all 267 immediately, and pre-moderating
  only silences the queue. Q3 should say so plainly.
- The rollback keeps any product that a design already references, and a live apply is followed by user traffic. The admin UI has no bulk action.
  The spec mentions "INACTIVE via the admin tool" for retirement of the legacy 45 (Q2) and for referenced products, which would be 267 manual
  edits.

**Fix.** Add importer modes `deactivate --batch <id>` and `reactivate --batch <id>` (and `--legacy-slugs` for Q2, behind its own gate). Each:
- Is a single transaction that sets `status` for exactly the batch's provenance-bound products.
- Never touches `deleted_at`, moderation or content.
- Is recorded with a row in `catalog_import_batches` (kind `DEACTIVATE`/`REACTIVATE`) or an `AdminAuditLog` entry with a documented system actor.

State in the `G-A1` go text: "the 267 products become publicly visible immediately". Keep the default ACTIVE (reversible with `deactivate`).

### F15 — Medium — missing risk: two vendor accounts nobody serves

The importer vendors are public store profiles (`APPROVED`). Customers can open inquiries and ask product questions, and the store page shows
`contactPrefs` switches. Messages would go to `@renoda.invalid` and nobody reads them.

**Fix.** At creation, set `vendor_profiles.contact_prefs = {"inquiry": false}` (the existing JSON, defaults in
`vendor-profile.controller.ts`). Have 05b2 verify the web and mobile product pages hide the contact CTA when `inquiry` is false. If they do not,
list that as a 05b2 requirement. Q&A and reviews remain open; ask in the Q3 wording whether that is acceptable.

### F16 — Low — RESTRICT on image and asset provenance blocks ordinary admin or vendor image deletion

`catalog_source_images.product_image_id` and `catalog_source_models.asset_id` are `ON DELETE RESTRICT`. `vendor-products.controller.ts:379` deletes
`product_images` rows and would surface a raw FK failure for an imported product. Importer vendors cannot log in, but an admin acting through the
vendor API could hit it.

**Fix.** Use `ON DELETE CASCADE` on the image-provenance FK (the provenance row dies with the image; re-apply classifies the record NOOP because
the product is bound). Keep `RESTRICT` on `product_id` and `asset_id`, whose deletion would orphan identity. Add one DB-check line for the
cascade, and map `P2003` to 409 in the delete handler only if the product controller is touched anyway.

### F17 — Low — local DB guard hardening

Local Postgres on `localhost:5432` also serves `keyif_mobile`, `keyif_mobile_e2e` and `keyif_editor`, and the `.env` URL ends in
`?schema=public`.

**Fix.** After connecting, assert `SELECT current_database(), current_schema(), inet_server_port()` equals the resolved profile (the URL parse is not
trusted alone). Print the three values before the first write. Redis is not used.

### F18 — Low — measurement versus manifest facts

§2.4 stores the "re-measured" numbers and tolerates differences ("within the gate's own tolerance"). The gate attested the manifest numbers.

**Fix.**
- Integer facts (triangles, bytes, image width and height) must be exactly equal, else `facts_mismatch`.
- Float bounds are compared with a `1e-6` epsilon, and the **manifest** value is what is stored. The re-measurement exists only to detect a swapped
  file, not to substitute numbers.
- `height_map` (not in the manifest) is stored from the measurement. If `computeHeightMap` throws, do not write NULL silently: stage fails with
  `height_map_failed:<modelId>`. The worker's tolerant fallback is a runtime convenience, not an import contract.

### F19 — Low — rollback reference list and vendor deletion

§2.12 checks `designs.scene`, `favorites`, `inquiry_threads`, `interaction_events`, `product_reviews`, `product_questions`, `campaign_products` and
`bundle_members`. Also check `model_requests` (product FK). For vendor deletion, see F2's list of vendor-level references.

**Fix.** Add `model_requests` to the reference scan. State that rollback never deletes `users` or `vendor_profiles` unless F2's conditions hold.

### F20 — Low — storage specifics

- The local store is RustFS (`infra/docker-compose.yml`), not MinIO, so the conditional-put probe (R9) targets RustFS.
- R2's `If-None-Match: *` support on `PutObject` is unverified here. The probe on real R2 is correct. State that the probe key lives under a
  dedicated prefix (for example `_probe/`), is part of the G-R1 approval, and the 05c report lists it.
- The AWS SDK default checksum (CRC32 on PutObject) already works against R2 in the live API path (no `requestChecksumCalculation` override in the
  repo). No change needed, but the upload step should log the first HEAD's status on R2 before the batch starts.
- Add a preflight: a legacy object under `products/` is anonymously fetchable through `ASSET_PUBLIC_URL`. The importer never writes policy, so
  the local "20 GLB fetches" operation check would otherwise fail late (F6).

### F21 — Low — backup procedure wording

§3.2 calls `pg_dump -Fc` "a pattern from `docs/ops/deploy-ai-server.md` §5". That section documents the daily `backup` service (plain SQL, restore with
`psql`), not `-Fc`. `-Fc` plus `pg_restore --list` plus a scratch-DB restore is a good choice, but it is a new procedure.

**Fix.** Say so in the spec, and have 05b3 add the exact commands (dump, size and `--list` check, scratch restore with extensions `vector`/`postgis`
available) to `docs/ops/deploy-ai-server.md`. Keep the "restore rehearsal before G-A1" gate as written.

### F22 — Low — apply is a no-op when nothing changes

Make explicit that an all-NOOP apply inserts no batch row, so "second apply = zero changes" holds on every table. Also state the isolation. The
snapshot happens before the transaction, so inside it re-read the `categories`, `category_placement_rules` and `plan_definitions` rows with
`FOR SHARE`, not just recompute the digest. Otherwise an admin hiding a category between snapshot and apply is only caught by the digest comparison.

### F23 — Info — scope reading of the earlier architect condition

The earlier architect review required "no real A family/variant apply before the variant-consumer contract". The spec's narrow reading
(one selected model per family, no variants, enforced by `multi_model_family_unsupported`) is correct for the 267. Products with zero variants
are an ordinary supported shape (vendor products without variants, and a nullable `variantId` in scenes). Keep the refusal, and keep the rule that
any sibling of a bound family becomes `family_has_unseen_child` until 05v exists. State in the 05b validation doc that the full ~7,500 import
cannot extend these 267 products with their siblings until 05v is done.

### F24 — Info — gap in ordering of public objects and notices

R2 objects become publicly reachable at the deterministic URL as soon as 05c runs, before 05b2's credit surface is deployed. Practically they are
unlinked until 05d, so the "notices before publication" rule is met at product activation. Say so in 05c to avoid a reviewer flagging it.

## Answers to the review questions

1. **Deploy findings.**
   - Finding 1 as stated is wrong: the API Dockerfile lacks the `COPY`, but the image builds and ships `@keyif/catalog-manifest` (F3).
   - The real image problems are the missing `seed/catalog.json`, the non-exported `data/*`, the uid versus 0700 export directory, the unset
     `IMAGE_TAG` and the missing commit id (F4, F5).
   - A one-off importer container of the deployed image, gated by `--profile ops`, is the right live path. Alternatives (the `migrate` step or a
     data migration) are worse (F5).
2. **Split.** The 05b/05c/05d/05e shape and the gate order are right and minimal. The additions 05b2 (attribution) and 05b3 (deploy) are
   justified. Split 05b internally, fold 05e into 05d, and fix the letter collision (F7).
3. **05b detail.**
   - Inputs and pins are verified, and the gate recompute call is exact. Fix F1 and F4.
   - Deterministic ids are safe (F6 for URLs). The per-product keys avoid the shared-image delete hazard, but the extension and content type must
     be derived from bytes (F10).
   - The `If-None-Match` fallback is adequate (F20).
   - One-transaction create-only apply, idempotency and rollback need F2, F11, F16, F19 and F22.
   - The mobile derivation for the 3 pending items needs F8. They block the stage, not the 264 others.
   - SURFACE and wall placement maps correctly onto the 08/09a1 data (verified), except F13.
   - Licence and attribution are recorded verbatim and nothing is exposed before 05b2. Add F15 and F24.
   - Local-only safety is good once F17 is added.
4. **03c and 09a1.** There is no DDL ordering dependency, only textual and test-DB ones (F12). 09a1 columns stay NULL, which is verified.
5. **Owner questions.** See below.
6. **Missing risks.** F2, F6, F11, F14, F15, F24, plus the minor ones above.

## Owner questions Q1–Q5

None blocks local work or a Codex dispatch. The spec is right that local work proceeds on defaults.

| Q | Needed now? | Default safe? | Note |
|---|---|---|---|
| Q1 price | Before `G-A1`, not before local apply | Yes: prices are invented, so the live table is approved first | Put the defaults-file sha in the `G-A1` go text. |
| Q2 legacy 45 | No; ask at `G-L` | Yes (do nothing) | Do not ask now. Retirement is a separate gated step using `deactivate --legacy-slugs` (F14). |
| Q3 status and vendor text | Before `G-A1`; the vendor copy is pinned in code, so a later edit means a new pin | Acceptable with the go-text wording of F14 | Ask it together with F15 (contact CTA, open Q&A and reviews). |
| Q4 push/PR and run location | Run location before 05b3; PR timing at `G-P1` | Yes | The "run in the owner's pane from the deployed image" half is a genuine owner decision, because AGENTS says live changes go through `deploy.sh`. Ask it when 05b3 starts. |
| Q5 seed package | No | Yes | It is a statement of the existing decision (CI keeps the legacy seed), not a question. Offer the small dev bundle later only if the owner asks. |

So the minimal set to put to Ulaş now is: Q4 (run location, because 05b3 depends on it), and Q1 plus Q3 before `G-A1`. Q2 and Q5 should not be asked yet.

## Required changes before dispatch (in priority order)

1. F1, F2, F4, F6: spec edits only.
2. F7: split 05b and fix part names.
3. F3 and F5: correct the deploy statement and specify the wrapper script and compose files.
4. F8–F12, F13–F15: fold into the relevant sub-part specs.
5. F16–F22: record as acceptance items.

No re-review is needed for the Low and Info items. A re-review of F1, F2, F4 and F6 after the spec is edited is recommended, since they change
tables and the verify contract.

---

# Re-review (revision 2)

Date 2026-10-27. Reviewed revision 2 of `CV2-05b-seed-import-plan.md` (598 lines): the four named findings (F1, F2, F4, F6), the new §2.15
local seed, §3.3 (05L), and the renamed split. I made no edits to the plan, ran no code and wrote no other file. Where I checked something
against the tree I say so.

## Verdict: APPROVE WITH CLARIFICATIONS

F1, F2, F4 and F6 are correctly resolved, with two small gaps (R2-1, R2-5). The renamed split is consistent. The new material has one real
design contradiction (R2-2: the committed metadata cannot be "derived purely from the verified manifests") and one size problem (R2-3). Neither
needs an owner decision. Fix R2-1 to R2-4 in the spec text before 05b-1 is dispatched, and note that R2-2 moves part of the metadata work
out of 05b-1.

## Resolution of the four findings

- **F1 resolved.** §2.1 step 4 now splits the check: registry membership for ABO, and recomputation of
  `` `${source}:family:${sha256(modelId).slice(0,32)}` `` for fixtures and SAM, plus a check that no registry row has a non-`abo` source. The test
  branches are listed. `productKey` is used in the plan and in the DB column (`product_key`), and `family_original_key` is ABO-only. This matches
  the code (`a09-adapter.ts:514`; `createAboRegistry` emits ABO rows only).
- **F2 resolved, one small gap (R2-1).** `catalog_import_vendors` exists with the right uniques and RESTRICT FKs. The binding rule, the
  `vendor_unbound` conflict, the re-apply-after-rollback path and the rollback deletion conditions are all stated. The DB-check covers "apply, rollback,
  re-apply" and "unbound same-slug vendor".
- **F4 resolved, with a size caveat (R2-3).** `canonical-leaves.json` is pinned, `canonicalLeaves` moves into the package, and the embedded
  `seed-data.ts` removes runtime path resolution. A test keeps the embedded module equal to `data/*`. Remaining gap (R2-5): the in-image smoke
  `verify` needs synthetic inputs inside the image.
- **F6 resolved.** The plan is keys-only and `planSha256` excludes URLs. `url = ASSET_PUBLIC_URL + '/' + key` is built at apply. The `live`
  profile pins `https://assets.renoda.app`, bucket `renoda-demo` and the `postgres` host. Apply does a public HEAD pre-check of one primary key, and the
  DB-check asserts `url == base + '/' + key`. The `local-seed` variants (mirror and remote) respect the same pins.

## New issues

### R2-1 — Low — vendor rollback ordering

`catalog_import_vendors.user_id` and `vendor_profile_id` are RESTRICT FKs, so a vendor rollback must delete the binding row first, then
`vendor_profiles`, then `users`. §2.12 says "deleted only if bound and with no remaining…" but not the order. Also give `catalog_import_vendors.batch_id`
an explicit FK to `catalog_import_batches` (RESTRICT, and the batch row is kept after `ROLLED_BACK`). **Fix:** one sentence in §2.12 and in the table.

### R2-2 — High — §2.15 metadata cannot be derived purely from the verified manifests

§2.15 says the committed `seed-v2-metadata.json` comes from the pure `deriveSeedMetadata(verified)` in 05b-1, includes `height_map`, measured facts and
the pinned sha, and is re-derived and compared in a live `plan` with only the run directory mounted. But:
- `height_map` is not in the manifests. §2.4 (`measure.ts`) computes it from the GLB bytes with `computeHeightMap`. A pure function of the manifests
  cannot produce it.
- The three derived mobile files (sha256, bytes, triangles, bounds, key) are outputs of `stage`, not of the manifests.
- Consequently the metadata's own sha is in `SEED_IMPORT_PINS` before the bundle exists, and 05b-1 (no storage, no bundle) cannot finish `generate`.

**Fix.**
- Split metadata production. Pure `deriveSeedMetadata(verified)` yields the manifest-derived part. A new bundle-dependent step (`generate` in 05b-3,
  after `measure` and `stage`) adds `height_map` and the three derived-mobile records and writes the committed file.
- Move "committed metadata, its pin and the byte-equality test against the real bundle" from 05b-1 to 05b-3. 05b-1 keeps the pure part, the schema
  and the synthetic-bundle test.
- Live `plan` re-derives and compares the sha only when the **bundle** is mounted (the run directory alone is not enough), or compares only the
  manifest-derived sub-hash. State which.
- The pin for the metadata file is added to `SEED_IMPORT_PINS` in the 05b-3 commit that adds the file, never earlier.
- Note that the derived mobile files are shipped artefacts pinned by sha, not reproducible on another platform (sharp/meshopt output can differ
  between arm64 and x86), so nothing may re-derive them.

### R2-3 — Medium — embedded metadata inflates the package every consumer loads

`seed-data.ts` embeds the metadata, and tsup builds `index.js` and `index.cjs` from the single entry `src/index.ts`. The API also depends on
`@keyif/catalog-manifest`, so every API start would parse a few megabytes of constants it never uses (267 records, each with a 16x16 min and max height map plus
licence blocks, and the spec itself only promises "well under a megabyte per hundred products"), duplicated in the ESM and CJS bundles.

**Fix.** Put `seed-data.ts` and `seed-import.ts` behind their own subpath export (`@keyif/catalog-manifest/seed-import`, a second tsup entry), and keep
`src/index.ts` free of them. The importer imports the subpath, and the API and web builds do not pull it in. State the hard size cap in the spec rather
than "the architect may set it": suggest 1.5 MB for the metadata file, and drop `height_map` into a separate embedded entry only if it breaks the cap.

### R2-4 — Medium — what the committed metadata exposes, and what `local-seed` rows lack

- §2.9 stores `private_name` (the un-debranded source name, which for ABO can carry brand tokens) and the metadata lists "the licence/attribution
  block". The plan says private names are never public, but committing them to git publishes them with the repo. Decide explicitly: either exclude
  `private_name` from the committed file and have `local-seed` rows store NULL (so the column must be nullable), or confirm the repo stays private.
  Default: exclude.
- `local-seed` rows are created without receipts and with `record_sha256` taken from the metadata. State that `record_sha256` on a local-seed row still
  equals the live value (so a later live diff is meaningful), and that provenance JSON on a local-seed DB is the reduced form.
- `pnpm seed:v2` followed by the legacy `pnpm seed` must be safe: the legacy seed recreates the 45 Kenney slugs and resets their vendor credentials, as
  documented. After 05L this is a contradiction (see R2-7).

### R2-5 — Low — in-image smoke test inputs

05h's "in-image smoke `verify`" needs inputs inside the runtime image, but `src/testing/a09-synthetic.ts` is not in the tsup entry and
`apps/worker` builds with plain `tsc` (including `src/**`, so the worker copy ships). **Fix:** name the synthetic fixture the smoke test uses and where
it lives in the image (worker `dist/testing/…` is acceptable), and keep it out of any `exports` surface.

### R2-6 — Info — `mirror.ts` and `local-seed` scope

Reasonable as specified: single allowlisted host, https only, no redirects, caps, streaming hash, create-only writes. Two notes:
- `mirror` writes with `If-None-Match: *` to local RustFS, so the first-run probe (§2.12) must run before `local-seed` is documented as working.
- `--assets remote` is correctly marked as not working for localhost browsers (CORS). Keep it out of any default script.

## 05L (Kenney replacement) spot-check

Sound as a contract, and correctly deferred to its own spec and architect (G-L). The reference inventory is nearly complete. `seed/rooms/*.json` and
the platform template rooms contain no product references (I checked the files; the room seed has no `product` keys), so templates need no rewrite.
Additions for the 05L spec:
- **R2-7 (Medium).** The legacy seed is the re-creation vector. `docs/ops/deploy.md` documents `pnpm seed` for first deploy and CI runs it, and it upserts
  the 45 slugs and resets credentials of its three vendors. After 05L deletes the Kenney products, any rerun against live or a local DB resurrects
  them and reapplies the former public dev vendor password. 05L must (a) refuse the legacy seed on the live profile, or remove the Kenney products from the
  legacy seed for non-CI use, and (b) state what happens to the three legacy vendors (kept, retired or deleted), since the plan only mentions products.
- **R2-8 (Low).** Include `product_variants` explicitly in the inventory (scenes carry `variantId`, which the plan sets to NULL), and any cached product
  snapshots in saved designs or inquiries (name/price/size), not only ids. State how aggregates (`average_score`, `review_count`, `place_count`) on the
  mapped v2 product are treated: they should not absorb a legacy product's counts.
- **R2-9 (Low).** The mapping needs a size-compatibility rule, not just "nearest footprint". A mapped replacement with a larger footprint at the same pose
  can collide, and the plan already says an invalid placement is reported, not moved. Add a numeric threshold in the 05L spec (for example mapped footprint
  within 25 percent per axis, otherwise the row is "no acceptable target"), so the "reported and not deleted" set is deterministic.
- Rewrite and delete as separate transactions with a verification between them, and a local-first run, are the right shape. No change.

## Renamed split spot-check

Consistent. Ordering is satisfiable and each gate matches the dependencies:
05b-1 (pure) → 05b-2 (needs 03c committed) → 05b-3 → 05h → 05c/05d; 05g needs 05b-2 and 03c and blocks 05d. 05e is correctly folded into 05d with its
verification made mandatory. 05f and 05v are correctly out of scope and named. The only inconsistencies, both small:
- The status line still says "ready for dispatch of 05b-1 after a short re-review of F1, F2, F4, F6". This re-review is that gate. Update the status
  line, and move the metadata/`generate` deliverable per R2-2.
- 05h's gate says "05b-3 committed", but the in-image smoke test and `importer` service exercise 05b-2's profile guard and apply code too. That is implied
  by 05b-3 coming after 05b-2. No change needed beyond noting it.

## Remaining changes before dispatching 05b-1

1. R2-2 (move bundle-dependent metadata to 05b-3; fix the "pure derivation" claim and the pin timing).
2. R2-3 (subpath export; hard size cap).
3. R2-4 (`private_name` decision and nullable column).
4. R2-1 and R2-5 (one sentence each).
5. R2-7 to R2-9 go into the 05L spec, not 05b.

No further re-review is needed after these edits unless R2-2 changes the 05b-1/05b-3 boundary materially, in which case a quick read of that one
section is enough.
