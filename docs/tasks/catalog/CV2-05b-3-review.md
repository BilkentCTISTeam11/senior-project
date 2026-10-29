# CV2-05b-3 review: independent code review and data/storage-security review

Reviewer: Code Reviewer agent (Claude Sonnet 5.5). Date: 2026-10-28. Scope: the uncommitted CV2-05b-3 change on `feature/catalog-v2` (base `02ec1cf`), read from `git diff HEAD` and the new untracked files. Review only: no code edited, no DB command, no runner, no network, no server or tmux contact. Ignored as instructed: `docs/tasks/catalog/CV2-03-assets-handoff.md`, `docs/tasks/catalog/assets/`.

Inputs read: `CV2-05b-seed-import-plan.md` rev 3 (row 05b-3, §2.4, §2.8, §2.11, §2.12, §2.15, R2-2, R5), `CV2-05b-architect-review.md`, `CV2-05b-2-review.md`, `CV2-05b-3-validation.md`, and every source and test file of the change (bundle, measure, derive-mobile, stage, upload, mirror, public-http, report, local-seed, target, profile, apply, rollback, cli, snapshot, fsutil, inspect-core diff, seed-import.ts diff, seed-data generator, eslint, package.json, `.prettierignore`, test support, db-check blocks for purge and the RustFS probe).

## Verdict: CHANGES REQUIRED

Three major findings, all small and local to fix. No blocker (nothing in the change can write to a database or bucket outside the profile guards, and the tar reader, upload writer and network layer are sound). Once M1 to M3 are addressed (or M1 is explicitly moved to the 05c spec), I expect APPROVE without a further full round; a short verification of the fixes is enough.

The three majors:

- **M1.** The bundle path (`upload`, `apply`) never compares the stage output to the committed, pinned metadata, so the pin does not protect the three derived mobile files or the height maps that actually reach R2 and the DB.
- **M2.** `rollback --purge-objects` deletes by key presence only (it never checks that the object is the one the importer uploaded), and the CLI commits the rollback before it validates any purge precondition.
- **M3.** The owner cleanup runbook has expected counts only as comments, predicates not scoped to the owner, no check of the cascades it triggers, and an unscripted, irreversible bucket delete.

## Checks run

| check | result |
| --- | --- |
| `pnpm --filter @keyif/catalog-manifest typecheck` | exit 0 |
| `pnpm --filter @keyif/catalog-manifest test` | 6 files, 251 passed |
| worker unit tests | **not run.** The worker resolves `@keyif/catalog-manifest` through `dist/`, which is stale (`dist/seed-import.js` has no `HeightMapSchema`/`loadSeedMetadata`), so the tests would fail or need the package rebuilt, which the task forbids. The implementer's own run (274 passed against sources) is therefore unverified by me. |

## What is good (keep)

- **Tar reader** (`bundle.ts`). Allowlist by shape (`index.json` or `files/<64 lower hex>`, regex without `m` flag so no trailing-newline slip), checksum recomputed, typeflag 0/NUL only, ustar magic and version exact, link name, prefix, owner names, device fields all zero, uid/gid/mtime zero, octal fields strict (no base-256, 12 digit cap), size caps before any read, member and total caps, duplicates refused, zero padding and zero trailer enforced, trailing data refused, member hash must equal its name, `lstat` + `O_NOFOLLOW` + inode check, whole-tar sha computed in the same pass, `readMember` re-hashes. Nothing is ever extracted to disk, so traversal is moot even beyond the name regex. The test matrix (symlink, hard link, dir, device, PAX x/g, GNU L/K, owner, mtime, prefix, magic, checksum, `..`, absolute, wrong shape, upper-case hash, nested, duplicate, oversize member and index, truncation, trailer, base-256, symlinked tar) plus the compatibility test against the real Python writer is the right evidence.
- **Measurement** (`measure.ts`). Every `AssetFacts` field that is measurable is compared (sha, bytes, triangles, texture px, unreadable flag, all four PBR fields, both bounds within 1e-6); `path`, `origin` and `front` are not measurable and are correctly left to the gate. The manifest value is stored; the measurement only detects a swap. Image format must equal both the decoded format and the index format. A height map failure is a stable error, never a silent NULL.
- **Upload writer** (`upload.ts`). HEAD classification of the whole plan before the first PUT; any `different` stops the run; `If-None-Match: *`; 412 re-classified (equal means a benign lost race, anything else is `object_exists_different`); 501 is `conditional_put_unsupported`; post-PUT HEAD verification and a final whole-plan verification; source bytes re-hashed against the plan before every PUT. No delete, list, policy, CORS or bucket call, asserted by a source test and by the request log. The SDK retry case (first PUT lands, response lost, retry gets 412, HEAD equal) is handled correctly. Pinned `@aws-sdk/client-s3` 3.1129.0 supports `IfNoneMatch`, and the RustFS probe recorded 200 then 412.
- **Bucket and endpoint guards** (`target.ts`, `profile.ts`). Local profiles may only talk to a loopback S3 endpoint with the profile bucket; `live` needs the `<32 hex>.r2.cloudflarestorage.com` https shape with no userinfo, query, hash or path; credentials required. m7 is fixed properly: a local profile writes only a loopback `ASSET_PUBLIC_URL` with path exactly `/keyif-catalog`; remote mode only for `local-catalog` with exactly `https://assets.renoda.app`; `local-seed` outside tests is refused for any profile except `local-catalog`.
- **Network layer** (`public-http.ts`). One reviewed file, no `fetch` anywhere (source test plus lint), per-call protocol and host allowlist, no userinfo, query or fragment, `agent: false` (so no proxy environment is honoured), no redirect is ever followed (a 3xx is returned and then fails the status check), body cap with early destroy, errors normalised to stable codes. The mirror key regex and `..` ban, the R2-only policy for the real source and the `loopbackForTests` seam that no flag can set are all as the spec asks.
- **Determinism of `generate`.** Sorted keys, fixed layout, scalar arrays on one line, `undefined` filtered, `-0` serialises as `0` identically in `stage.json` and in the file, trailing newline; the merge is a pure function with stable codes for missing, extra and inconsistent stage records (all tested); exclusive create of the data file; the marker rewrite is dry-run before the file is created; the cap is checked before anything is written; `.prettierignore` protects the pinned bytes from the `lint-staged` `prettier --write` hook; the embed script formats through prettier so `seed-data:check` is stable.
- **One plan, two sources** (`planSourceOf`). Existing 05b-2 plan tests pass unchanged and a test proves the metadata plan equals the verified plan except for `family_original_key`. `loadSeedMetadata` binds pin, size, strict parse, schema, the `manifestPartSha256` recomputation, the five input pins and the selection count.
- **m3, m6, m7 from the 05b-2 review are really folded in** (one `designs.scene` pass with uuid-only regexp construction and a bound-parameter fallback; height-map shape validated in `stage` and again in `apply`; loopback URL).
- CLI failure output stays a whitelisted, shape-checked stable code; the target print contains database, schema, port and bucket only.

## Findings

Severity scale: Blocker, Major (fix before commit), Minor (fix or track), Nit.

### M1. Major. The bundle path is not bound to the committed metadata pin (derived mobile files and height maps)

`apps/worker/src/catalog-import/cli.ts:110-148` (`planSources`, bundle branch), `apps/worker/src/catalog-import/stage.ts:80-114` (`loadStage`).

Spec §2.15 says the three derived mobile files "are shipped artefacts pinned by sha256 ... re-hashed against the metadata before upload", and the 05b-3 acceptance says the committed file "equals `generate` output for the real bundle". In the implementation nothing compares them. `upload` and `apply` on the bundle path take `derivedMobile`, `staged.mobile` and `staged.heightMap` from `out/stage.json`, whose only integrity checks are that its input hashes equal the verified inputs, that its record keys match, and that each derived file matches the sha inside `stage.json` itself (self-consistent, not externally anchored). The tar-borne files are anchored by the manifests, but the derived GLBs are not: they come from sharp/meshopt on one machine and travel Mac to server by scp (§2.15). Once the metadata is committed and pinned, a stale or substituted `stage.json` plus `derived/*.glb` would be uploaded to R2 and written to the DB (live 05c/05d use exactly this path) with every check green, and the committed pin would not have been consulted.

Fix (small, same commit): in `planSources`' bundle branch, when `SEED_METADATA_BYTES !== null` (or `deps.metadata` is set), call `loadSeedMetadata()` and require `sha256(serializeSeedMetadata(buildSeedMetadataFile(deriveSeedMetadata(verified, stage.imageFormats), stage))) === pins.seedMetadataSha256`, failing with `stage_metadata_mismatch`. That is one function call, it turns the acceptance sentence into a runtime guard, and it also covers hand-edited height maps. Before the metadata exists (today) skip it. Add a db-check or stage test with a tampered derived sha and a tampered height map. If the owner prefers to keep this out of 05b-3, it must be a named requirement of 05c in the spec; I recommend doing it now.

### M2. Major. `rollback --purge-objects` deletes by key presence, and the CLI commits the rollback before validating the purge

`apps/worker/src/catalog-import/rollback.ts:237-292`, `apps/worker/src/catalog-import/cli.ts:335-352`.

Answer to the review question ("does it only delete objects this batch created?"): it deletes exactly the keys of the plan whose hash equals the batch's `upload_plan_sha256` and whose product row no longer exists, and nothing else, which is a tight set. But it never checks that the object at the key is the one the importer uploaded. `upload` refuses a different object at upload time; between then and the purge, any other writer (an ad-hoc loader re-run, a manual copy, a future vendor flow that happens to reuse the deterministic key) can replace it, and the purge would delete it. `HeadObject` is used only as an existence test (line 275). The key shape is also only `^products/([^/]+)/` (line 254), not the `products/<uuid>/(assets|images)/<file>` shape that the validation doc and the db-check log assertion claim.

Second, in the CLI the rollback transaction commits first (line 336) and only then are the purge preconditions evaluated: `connectStore` (line 343), the `live` refusal and the upload-plan hash check all run inside `purgeObjects`. So `rollback --purge-objects --profile live`, a wrong `--scratch`, or a wrong `S3_*` environment ends in `purge_local_only`, `upload_plan_mismatch` or `unexpected_store` with the DB already rolled back. It is recoverable (rollback of a `ROLLED_BACK` batch is a no-op and the purge is restartable, both tested), but a destructive half-state with an error exit is avoidable.

Fix:
1. Before deleting a key, use the HEAD result you already make: delete only when `ContentLength === object.bytes` and `Metadata.sha256 === object.sha256`; otherwise count it as `foreign` and leave it (report it, exit 3). Add a test with a different object at a plan key.
2. Tighten `productOf` to `^products/([0-9a-f-]{36})/(assets|images)/[A-Za-z0-9._-]+$` and refuse the whole purge (`upload_plan_mismatch`) on any non-matching key before the first DELETE.
3. In `cli.ts`, when `--purge-objects` is set, do everything that can fail before calling `rollback`: refuse `live`, build `connectStore`, compute `planSeedImport(sources.plan).uploadPlan`, and check its hash against the batch row (a read-only `SELECT upload_plan_sha256`). Then rollback, then purge. Add a db-check that `--profile live --purge-objects` and a wrong scratch leave the batch `APPLIED`.

### M3. Major. The owner cleanup runbook does not enforce its own counts, is not scoped to the owner, and leaves the irreversible step unscripted

`docs/tasks/catalog/CV2-05b-3-validation.md`, section D (lines 182-208).

What I verified against `apps/api/prisma/schema.prisma`: the predicates cannot reach the 45 legacy products (they are keyed on the two vendor slugs, and the legacy vendors `lal-ev`, `mera-form`, `odak-nesne` are not named), the delete order products, vendor profile, user is correct for the RESTRICT edges (`VendorProfile` to `User`, `CatalogImportVendor`, `CatalogSourceProduct`; the last two are empty because the migration has just been applied), and `legacy products/<slug>/` keys cannot match a uuid prefix. The intent is sound. Problems:

1. **Only post-conditions are checked, the per-statement counts in the comments are not.** `-- 9`, `-- 267`, `-- 2` are comments. The "checks before COMMIT" list (`products = 45`, demo vendors `= 0`, `designs = 0`, `rooms = 6`) is a list in prose, not SQL that aborts; a hurried copy-paste commits. `users` has no check at all, and `designs = 0` is a whole-table condition that cannot detect a non-demo design that matched the `LIKE`. Use `psql -v ON_ERROR_STOP=1` and a `DO $$ ... RAISE EXCEPTION` block (or `WITH d AS (DELETE ... RETURNING 1) SELECT count(*)` captured with `\gset` and compared with `\if`) so a mismatch cannot reach `COMMIT`.
2. **Predicates are name-only.** `designs` is matched by `name LIKE 'Renoda Örnek Daire%' OR name LIKE 'Renoda Vitrin%'` for every user; `rooms` by exact name for any owner, including platform templates (`user_id IS NULL`, `is_template`). Scope both to `user_id = (SELECT id FROM users WHERE email='demo@renoda.local')` (rooms additionally `is_template = false`), and assert the pre-delete count (9 and 9) inside the same transaction. Also assert that each demo `vendor_profiles.user_id` is one of the two e-mail-matched users, so the profile delete and the user delete refer to the same accounts.
3. **Cascades are not counted.** `products` deletion cascades to `product_variants`, `product_reviews`, `product_questions`, `favorites`, `bundle_members`, `campaign_products`, `model_requests` and `product_surface_profiles`; `vendor_profiles` deletion cascades to `inquiry_threads` (and through them `messages`), `store_reviews`, `campaigns`, `vendor_members`, `vendor_documents`, `vendor_invites`, `vendor_ai_usage` and `model_requests`; `users` deletion cascades to their refresh tokens, consents and more. The doc cites "0 favourites, 0 reviews, 0 vendor_members" from a read-only session, but the SQL does not re-check them in the transaction. Add a pre-delete block that `RAISE`s unless each of these is 0 for the demo product and vendor ids (the `inquiry_threads.product_id` and `interaction_events.product_id` `SET NULL` ones are expected). Note the text "inquiry_threads.product_id become NULL" is only true until the vendor delete, which then removes any thread of those vendors entirely.
4. **`interaction_events` (1,267 rows).** They stay with `product_id` NULL. That is the FK's behaviour, but the owner should decide explicitly whether pointing-at-nothing events are kept or deleted (they will pollute any per-product analytics); the runbook should state the choice.
5. **Step D.3 (bucket) is unscripted and irreversible.** "A list-by-prefix plus delete ... asserting the key shape per object is sufficient" describes a script nobody has reviewed, for the one step with no backup (the `pg_dump` does not cover the bucket). Provide a small reviewed script (dry run by default, `connectStore` for the loopback and bucket guards, ids read from the file and each validated as a canonical uuid, key regex `^products/<uuid>/(assets|images)/[A-Za-z0-9._-]+$`, abort the whole run before the first delete if any listed key does not match, print the count and require it to be near 1,068 before a `--yes` run, final prefix listing). Also make the id file authoritative: compare it to `SELECT id FROM products ...` inside the delete transaction (the `\copy` is a separate, earlier session).
6. **Order and environment.** Say explicitly: run `SELECT current_database(), inet_server_port()` first and stop unless it prints `keyif_catalog`, because the same `DATABASE_URL` is used for `pg_dump`, `migrate deploy` and the psql script; run `prisma migrate status` before `migrate deploy` so only the expected migration is applied; keep the order DB first, bucket second (already the case).
7. **Scratch location.** `CV2_05B` is under `/private/tmp/...`. macOS prunes `/tmp` and it vanishes on cleanup, yet it holds the only built tar, the derived files (non-reproducible across machines) and the pre-import dump. Spec §2.10 says `~/catalog-scratch/` (0700). Copy the set there before the destructive step.

### m1. Minor. `generate` does not re-verify the bundle or bind `stage.json` to it

`apps/worker/src/catalog-import/cli.ts:212-216`, `stage.ts:129-150`. `generate` loads `stage.json` and checks its input hashes only; it never opens the bundle, so a hand-edited or stale stage (height maps cannot be eyeballed in a 1.5 MB diff) becomes the committed, pinned file. The pinned manifests make the bundle's content a function of its hashes, so only operator error or tampering matters, but the reviewer of the metadata diff cannot catch it. Suggest `generate` take `--scratch` as now, re-open the bundle, require `stage.inputs.bundleSha256 === bundle.tarSha256`, and re-run `measureBundle` in memory comparing height maps (cost: one more 0.7 GB pass, done once). Subsumes part of M1.

### m2. Minor. Missing sidecar is silently accepted

`cli.ts:89-97`. A missing `seed-export.tar.sha256` returns `null` and the tar is accepted. For `stage` (which records `bundleSha256` as the run identity) and `upload`, require the sidecar and fail `bundle_sidecar_mismatch`/`bundle_sidecar_invalid` on absence; the export tool always writes it.

### m3. Minor. `uploadObjects` leaves workers running after a failure

`upload.ts:117-131`. `Promise.all` rejects on the first failed worker while the other workers keep taking objects off the queue. Every PUT is create-only and verified, so no data is at risk, but the run keeps writing after it reported failure, and the CLI process may exit mid-PUT. Add a shared `failed` flag checked in the loop (and `await Promise.allSettled` before rethrowing).

### m4. Minor. `headObject` "equal" does not look at content headers, and the probe leaves keys

`upload.ts:28-41`, `upload.ts:156-165`. Equality is `ContentLength` plus the `sha256` metadata the writer set; `Content-Type` and `Cache-Control` are not compared, so an object uploaded by another tool with the right metadata but without `immutable` caching counts as equal. Compare `ContentType` (and warn on `CacheControl`). Separately, the probe writes `_probe/<random uuid>` and never deletes it (by design, no delete in this module): on real R2 behind `assets.renoda.app` each probe leaves a public object. Use a fixed probe key (`_probe/if-none-match`) so repeated runs do not accumulate, and note the object in the 05c runbook.

### m5. Minor. `httpRequest` timeout is an idle timeout, not a deadline

`public-http.ts:54`. Node's `timeout` option fires on socket inactivity; a server that trickles bytes defeats it, and the mirror downloads up to 64 MB per object. Add a total deadline (for example `AbortSignal.timeout` or a timer destroying the request) in addition to the idle timeout.

### m6. Minor. Committed-metadata record fields are trusted beyond the pin

`seed-import.ts` `ObjectSchema` (`key: z.string().min(1)`), `loadSeedMetadata`. The pin covers the bytes, so this is defence in depth, but both `upload`/`mirror` and the purge act on `key`. Recompute the expected keys from `ids` (the same `D5` formula the verified path uses) and the content type from the format, and require `key` equality in `loadSeedMetadata`; add the `products/<uuid>/(assets|images)/` regex to `ObjectSchema` for the committed shape. Same for `slug`, `anchorType` against `mount`, and `fixtureType`/`price` against the embedded defaults, since all are derivable.

### m7. Minor. CLI input validation and mode behaviour

- `cli.ts:271`: `Number(flags.get('--sample'))` accepts NaN or a negative number and then silently samples nothing, while `report` still prints `ok`. Require a non-negative integer.
- `cli.ts:225`, `local-seed.ts:64`: `local-seed` is treated as a mutating mode, so its plan-only run opens a read-write session; use `readOnly: !yes`. Conversely, `--yes` without `--plan-sha256` returns a plan and exit 0 (`batchId: null`) instead of `mutation_ack_required`; throw so a forgotten digest is not read as success.
- `stage.ts:75`: a second `stage` run fails on `stage.json` (`EEXIST`), which `cliFailure` prints as the generic `catalog_import_failed`. Map it to a stable code (`stage_exists`) with a hint to clear `out/`.
- `cli.ts:220`/`report`: `report` cannot validate rows written by `local-seed --assets remote` (the profile demands a loopback URL without the remote flag). Fine for now; note it in the runbook.

### m8. Minor. Test quality

- `seed-import.test.ts:1009`: `expect(code(...)).not.toBe('no error')` asserts almost nothing; assert the exact code (by reading `loadSeedMetadata`, a changed `selection.total` with the same bytes should give `selected_count_mismatch`).
- `seed-import.test.ts:819`: the dist cap is raised by `2 * SEED_METADATA_MAX_BYTES` (3 MB) regardless of the actual metadata size, so with a 1.3 MB file the entry may carry 1.7 MB of unrelated bloat before the test fails. Use `400_000 + 2 * metadataBytes + small slack`. (The factor 2 is reasonable: esbuild may switch quote style and escape every `"`.)
- The "real committed file" test and `stage.test.ts` use `not.toMatch(/private|.../i)`; a legitimate licence or attribution text containing the word "private" would fail the real file. Prefer asserting the absence of the `private_name` key and of the specific brand tokens.
- `stage.test.ts` determinism compares `JSON.parse` of both results; compare the serialised strings (the package test already does for the pure function, so this is only about the worker round trip).
- Missing tests: purge of a plan key that holds a different object (M2); `--profile live --purge-objects` and wrong scratch leaving the batch `APPLIED` (M2); tampered derived sha or height map against the pin (M1); `uploadObjects` stopping on first failure (m3); `generate` refusing a stage of another bundle (m1).
- Worker tests were not re-run by me (stale dist, see Checks); the implementer's 274 passed stands as their evidence only.

### m9. Minor. Height-map headroom under the 1.5 MB cap is thin

`computeHeightMap` rounds to 1 mm, so each record carries 512 numbers of about 6 to 7 characters (about 3.3 KB), roughly 0.9 MB for 267 records, plus about 1.5 KB of licence and ids per record (0.4 MB): an estimated 1.3 MB against the 1.5 MB cap. `generate` refuses over the cap before writing, so the failure mode is safe, but the first real run may land close or over. The contingency already in the spec (a separate embedded entry for `height_map`) should be decided now so it is not a surprise at generate time; it also keeps the dist cap rule simple.

### m10. Minor. Family key and the live path

`family_original_key` is NULL for metadata-sourced rows (deviation 4, accepted for `local-seed`). §2.15 says the live apply (05d) uses "the same code path with `--assets none`". If 05d follows that literally, live rows also get NULL, which defeats the family linkage 05v needs. Record in the 05d spec that live apply runs the bundle path (run directory mounted, where `familyOriginalKey` exists) or that the key must be committed in a form the owner accepts.

### n1. Nit. Dead and odd code

`fsutil.ts:3,24` (`import { dirname }` kept alive by `void dirname`), `inspect-core.ts` `void _format` after a destructure that already ignores it, `stage.ts:151-154` (`writeRewritten` uses a dynamic import of `writeFile`; a plain top-level import is enough). The pin rewrite is not atomic (write to a temp file in the same directory then `rename`), and the data file and the pin are two writes (a crash between them leaves a file without a pin, which the package test catches, so this is cosmetic).

### n2. Nit. Other

`measure.ts` re-reads and re-hashes a model for every record that shares it (cache stores only facts); keep the buffer cache or skip the read when cached. `bundle.ts` `zeroField` regex accepts spaces and `0` digits in device fields (harmless). `report.ts` does not check `products.vendor_id` against the bound vendor profile; cheap to add to the report.

## Deviation 1: `inspect-core.ts` edit. Recommendation: KEEP

Facts checked:

- The change is a pure extraction. `inspectModelInProcess` now calls `inspectModelBuffer(await readUnderRoot(...), path, options)`; the buffer variant repeats the same read-cap test (`inspectionError(new Error('read_cap_exceeded'))`, same wrapper, same default cap) and then runs the unchanged body. `inspectImageInProcess` calls `inspectImageBuffer` and strips the added `format` key, so the inspector's strict output schema is unaffected; the file read path (`readUnderRootUnchecked`, symlink, hard link, root escape, size and mtime checks) is untouched.
- Nothing in the repository pins the inspector bundle bytes. `f5c6a8c8…` appears only in docs (`CV2-05b-seed-import-plan.md:75` as an "S-summary" evidence row, `CV2-05a7d-validation.md`); no code, test or script compares a bundle hash to it. The bundle is built by `apps/worker/scripts/build-catalog-inspector.mjs` from `bundle-entry.ts`, and every authoritative inspection run (S, and 05f2c) builds and records its own bundle sha.
- CV2-05f's F17 is about the container flags: `container_argv`, `run_container` and `bounded_execute` of `run-cv2-05a7.py`, shared by pinned bytes or factored into `cv2_container.py` with an argv-equality test (`CV2-05f-bulk-abo-pipeline.md:302,472`, `CV2-05f-architect-review.md:176-177`). It does not pin `inspect-core.ts` or the inspector bundle. So the edit does not touch F17.
- The alternative (revert and extract 0.7 GB of tar members into a scratch directory) is worse for this change's own security goals: it writes unverified-then-verified bytes to disk, duplicates the data, and needs a cleanup step, while the buffer route keeps the whole path in memory behind the hash gate.

Conditions for keeping it: (a) state in the 05f spec that the inspection bundle is rebuilt from the commit that contains 05b-3 and its sha recorded (the S-run bundle `f5c6a8c8…` stays valid historical evidence for the S run, not for new runs); (b) add one test asserting that `inspectModelInProcess` and `inspectModelBuffer` return deep-equal facts for the same file, and that `inspectImageInProcess` returns no `format` key (the validation says the inspector tests pass, but I found no test that pins this equivalence directly); (c) re-run `pnpm --filter @keyif/worker test` after the package rebuild, since the worker tests were not exercised by me.

## Other deviations (2 to 11)

- **2 (no `fetch`, `node:http(s)` in one file):** accepted and better than the spec; the lint rule plus `boundary.test.ts` make it enforceable.
- **3 (`--only mobile` not implemented):** accepted; the apply preflight HEADs a primary, so a mobile-only mirror would write dead URLs. Note that the preflight checks only the first CREATE record's primary; `report` is what proves the rest, so the runbook for `local-seed --assets none` must require a `report` run.
- **4 (`family_original_key` NULL on `local-seed` rows):** accepted for local; see m10 for live.
- **5 (custom serialisation, `.prettierignore`):** accepted; the claim "prettier-stable" cannot hold, and the exclusion plus the lint-staged behaviour is correct (an explicitly staged but ignored file is skipped by `prettier --write`).
- **6 (`generate` writes into the repo, exclusive create):** accepted; add the m1 and n1 improvements.
- **7, 8 (rollback needs plan inputs; upload digest is the upload-plan digest):** accepted; fine and clearly documented. See M2 for the ordering.
- **9 (05b-2 fixture changed):** accepted; the replaced test is covered by the stronger "no inputs, no connection" tests.
- **10, 11:** accepted. m8 migration hygiene, m9 (vendor password provenance), n1 to n3 of the 05b-2 review remain open; m9 must be closed before the first live apply, as the validation already says.

## R5 and the three mobile derivatives (not a finding on this change)

The diagnosis in the validation is right and the stop is the correct behaviour. The simplifier fails because these SAM meshes are fully unwelded (about three vertices per triangle, flat normals, UV seams), so no edge connects. `buildMobileDerivative` (`apps/worker/src/glb.ts:70-93`) has no position-only weld before `simplify`, so the same failure will hit any large, unwelded generated model in the production `mobile-backfill` path, not only these three. Of the owner options, (d) (a weld on position, then simplify) fixes the shipped builder for everything and is the cleaner long-term answer, but it changes a shipped derivative and needs its own review and gate re-check; (a) and (b) keep this commit independent. That decision stays with the owner (§2.8). Nothing in this review depends on it.

## Required before the local commit

1. M1: bind the bundle path to the committed metadata pin (or record it as a hard 05c requirement).
2. M2: purge identity check, key shape, and validate every purge precondition before the rollback commits.
3. M3: make the runbook SQL self-enforcing and scoped, count the cascades, script the bucket delete, move the scratch.
4. Deviation 1: keep, with the equivalence test and the 05f bundle note.
5. Minors m1 to m10 and nits: fix what is cheap in this commit (m2, m3, m7, m8 first); track the rest.

## Not verified by me

Worker unit tests, the db-check, the RustFS probe and the real-data `verify`/`stage` results are the implementer's evidence; I read the tests and the evidence text but did not run them (stale package `dist`, and I may not rebuild it, run the runner or touch any DB or server). No network or DB call was made.

---

# Verification (second round, 2026-10-28)

Reviewer: Code Reviewer agent. Scope: the implementer's fixes for M1 to M3, m1 to m9 (m10 as a spec note), deviation 1 conditions, the new areas listed by the coordinator, and extra scrutiny of `simplifyWelded`. Read-only again: no code edited, no DB command, no runner, no server or tmux contact, no network. I only wrote scratch files under the session scratchpad (a symlinked copy of `glb.ts` at HEAD and at the working tree, used for the byte-identity experiment below).

## Checks run (all read-only, on the rebuilt package `dist`)

| check | result |
| --- | --- |
| `pnpm --filter @keyif/catalog-manifest typecheck` | exit 0 |
| `pnpm --filter @keyif/catalog-manifest test` | 6 files, 253 passed |
| `pnpm --filter @keyif/worker typecheck` | exit 0 |
| `pnpm --filter @keyif/worker test` | 23 files, 289 passed (matches the implementer's number) |
| `npx eslint apps/worker packages/catalog-manifest --max-warnings 0` | exit 0 |
| `npx prettier --file-info` on both committed data files | `seed-v2-metadata.json` ignored; **`seed-v2-heightmaps.json` NOT ignored** (finding V1) |
| `buildMobileDerivative` HEAD vs working tree, byte comparison (below) | identical sha256 on 3 models |

Not run by me, as instructed: the db-check runner (including the cleanup SQL rehearsal and the RustFS probe). Those results remain the implementer's evidence.

## Status of the first-round findings

| finding | status | notes |
| --- | --- | --- |
| M1 stage not bound to the pin | **Fixed** | `assertStageBoundToMetadata` (`seed-import.ts:1167`) rebuilds both committed files from `verified + stage` and compares their sha256 with both pins; it loads the committed bytes through `loadSeedMetadata` first, so a pin without bytes is `seed_metadata_unavailable` and one pin set but not the other is `seed_metadata_unpinned`, never silently skipped. It is a no-op only when both pins are `null` (today). `cli.ts:140` calls it in `planSources` before `plan`, `upload`, `apply`, `report` and `rollback --purge-objects` on the bundle path. |
| M2 purge | **Fixed** | `purgeObjects` deletes only when `ContentLength` and the `sha256` metadata equal the plan, else `foreign` (left alone, exit 3); `PURGE_KEY` is the exact `products/<uuid>/(assets\|images)/<file>` shape and the whole plan must match before the first delete; `assertPurgePreconditions` (live refusal, bucket equality, `upload_plan_sha256` equals the plan hash, key shape) plus `connectStore` run in `cli.ts:389-396` before `rollback` commits, and the rerun case (`gone`) is kept. |
| M3 runbook | **Fixed, one residual note** | see "Cleanup script" below. |
| m1 to m9 | **Fixed** | verified in code: `recheckStage` (bundle sha, measurement, height maps, formats), sidecar required, upload failure flag and `allSettled`, `Content-Type` in equality and a fixed probe key, total deadline, `assertMetadataDerivations` (ids, keys, slug, anchor, fixture, price, vendor re-derived), CLI hygiene, test fixes, and the height-map split (m9) with its own pin, cap and embedded constant. |
| m10 | **Recorded** | `CV2-05b-seed-import-plan.md` line 466 states that the live apply runs the bundle path or the key must be committed with owner consent. |
| Deviation 1 conditions | **Met** | `inspect-equivalence.test.ts` asserts deep equality of the path and buffer variants for models and images, that the path image result has exactly the six strict keys (no `format`), and the same read-cap and garbage codes; the 05f note about rebuilding the bundle from the 05b-3 commit is in `CV2-05f-bulk-abo-pipeline.md` (line 468); the worker tests ran against the rebuilt package (289 passed). Keep stands. |

## New or changed areas

### Split metadata (`seed-v2-metadata.json` + `seed-v2-heightmaps.json`)

Sound. Each file has its own pin line, marker, embedded constant, 1.5 MB cap and error code (`input_pin_mismatch:seed_heightmaps`, `seed_metadata_too_large`); the height-map file carries `manifestPartSha256` and must cover exactly the metadata's records (`metadata_heightmaps_mismatch`); `generate` creates both files exclusively, refuses either one existing (`generate_exists`), dry-runs the pin rewrite for both markers first, and rewrites the source atomically (temp + rename); `planSourceOf` takes the staged height maps from the second file; the dist cap test sums both embedded sizes (`400 000 + 2 x bytes + 50 000`). The real sizes (1 093 575 and 738 911 bytes) leave comfortable headroom. **One defect: V1 below.**

### Cleanup script (`apps/worker/scripts/cleanup-demo-data.sql`, `demo-cleanup.ts`, `cleanup-demo-objects`, `test/cleanup-demo-rehearsal.cjs`)

Verified by reading. The script is one transaction under `ON_ERROR_STOP`; every demo set is derived by identity (the two vendor slugs, the two `@renoda.invalid` e-mails, `demo@renoda.local` as the owner of the designs, rooms restricted to `is_template = false`); it asserts 2/2/267/1/9/9 pre-delete counts, that the profiles belong to the two matched users, that designs sit in the demo rooms, that the saved id file equals the database set in both directions (267), and 1267 events; a generic `pg_constraint` scan then requires that every foreign key pointing at a demo product, vendor, user, design or room is one of the listed expected edges or has zero rows (this closes the cascade gap I raised: `model_requests`, `campaign_products`, `inquiry_threads`, `store_reviews`, favourites, reviews and so on abort the run if any exists); each delete is checked with `GET DIAGNOSTICS` against its exact count, and whole-table post-conditions are compared with a snapshot taken before the first delete (which also catches a non-demo design cascaded out through a demo room). The 45 legacy products and their vendors cannot be matched by any predicate. The bucket helper is local-profile only (profile guard plus `connectStore`), reads ids from a file with each id a canonical lower-case uuid and an exact expected count, lists `products/<id>/` per id, refuses the whole run before the first delete on any key not matching `products/<that id>/(assets|images)/<file>` or a count outside 900 to 1200, is dry-run by default, needs `--yes` plus the exact dry-run count, and re-lists every prefix afterwards (`cleanup_leftover`). `boundary.test.ts` confines `DeleteObject` to `rollback.ts` and `demo-cleanup.ts` and `ListObjects` to `demo-cleanup.ts`. Residual, minor notes (V5): the `expect_db` guard is caller-supplied (a typo guard only; the 267/9/9/1267 counts are the real guard); grandchildren of the expected edges (children of `assets_3d` and `product_images`) are not scanned; a demo user that ever logged in has refresh tokens and the scan will abort the run (fail-safe, but the owner should know the abort is expected in that case).

### `.local` allowlist, per-vendor password hash

- `LOCAL_PUBLIC_HOSTS` is exactly `localhost`, `127.0.0.1`, `[::1]` and `ulass-macbook-pro.local`, used by the profile guard and by `LOCAL_HTTP_POLICY` (HEAD preflight and `report` GET) only; `live` still pins `https://assets.renoda.app`, `--assets remote` the same, and the S3 endpoint stays loopback only. Tests cover other `.local` names, a look-alike suffix and `live`. A mDNS name can in principle be answered by another LAN host, but the only uses are a read-only HEAD/GET and the URL written into local rows; acceptable for a local dev profile.
- `randomUnusablePasswordHash` draws 32 random bytes and a 16-byte salt from `crypto`, hashes with `hash-wasm` argon2id with the API's parameters (64 MiB, 3 passes, 4 lanes, 32-byte tag, encoded), never returns or logs the plaintext, runs before `BEGIN` for each `absent` vendor, and a re-apply draws new ones; the vendor fingerprint (md5 of the whole rows taken after insert) still protects an edited vendor. `hash-wasm` 4.12.0 is the exact version `apps/api` already pins (MIT, same lockfile entry); no new licence class. Fine.

## `simplifyWelded` (apps/worker/src/glb.ts)

### Claim: it only runs when the plain simplifier cannot reach the budget, so earlier outputs keep identical bytes

**Confirmed, by code reading and by experiment.** In `buildMobileDerivative` the only changes outside the new function are `const doc` becoming `let doc`, two locals, a spread of `{ weldedFallback, weldedError }` into the report only when the fallback produced the result, and a block that runs only after the plain loop has finished and `inspectGlb(doc).triangleCount` still exceeds the budget; before this change that state threw. So every input that previously succeeded takes exactly the old code path. To check rather than trust, I ran HEAD's `glb.ts` and the working tree's `glb.ts` side by side (symlinked `node_modules` in the scratchpad) on three indexed, welded, textured UV spheres: 60 k triangles (plain simplify needed), 27 k (plain simplify nearly at budget), and 800 triangles (under budget). The resulting GLB sha256 prefixes were identical for all three (`eb8194076e15b676` / 25 000 triangles, `5c6ca2d1c60c41f4` / 24 968, `9ad8ba6a768c0376` / 800) with `weldedFallback` undefined. The one behavioural change for existing callers is the intended one: models that used to fail with `Could not simplify ...` (and so stayed without a mobile file in `mobile-backfill`) may now get a derivative. The report gains optional keys only on that path; `mobile-backfill` does not validate the report shape.

### Determinism

Deterministic by construction: vertex ids by first use over a fixed corner order, a `Map` keyed on float32 bit patterns (`-0` normalised), fixed error ladder (0.01, 0.05, 0.25, 1), no randomness, float32 output, `kept` order from the simplifier (itself deterministic). `mobile-weld.test.ts` asserts identical bytes on two runs, and the implementer reports identical hashes from two real `stage` runs. As the spec already says, the shipped derived file is the pinned artefact across architectures, so cross-machine variance is covered by the new `assertStageBoundToMetadata`.

### UV seams, normals, attributes

- **UV seams:** every attribute other than the normal (all `TEXCOORD_n`, `COLOR_n`, custom) is part of the weld key, so a seam stays two vertices; `LockBorder` then locks the seam edges as borders of the welded index topology, and the first two UV sets enter the error metric (weight 0.5). The test checks that u = 0 and u = 1 vertices both survive, UV values stay in range, and the surface stays closed (every position-welded edge shared by exactly two triangles). Correct approach.
- **Flat normals:** a primitive with at least 95 % face-normal triangles has its normal dropped from the key, and exact per-triangle face normals are rebuilt after simplification (one vertex per corner, so flat stays flat); smooth primitives keep the normal in the key so distinct normals stay distinct. Both branches are tested. The rebuilt-normal winding follows the simplifier's output, which preserves orientation.
- **Dropped data:** `TANGENT` is removed in `writePrimitive`; a material with a normal map then relies on the renderer to derive tangents (three.js does; say so in the 05g notes). Non-float source formats are written as float32 (valid, slightly larger before meshopt).
- **Bail-outs:** non-TRIANGLES modes, morph targets, `JOINTS_*`/`WEIGHTS_*` and a missing `POSITION` return `ok: false` and the original error is thrown (tested for morph targets); the source document is untouched because the fallback works on a fresh clone.

### Edge cases and gaps

1. **Evidence does not cover normals or textures (V2, minor).** The render sheets I read are flat-shaded, untextured orthographic views of the original and the derivative side by side. For the toilet, the espresso machine and the basin, the silhouettes, openings (toilet bowl outlet, seat gap, grill slots, basin drain) and facet structure are visually indistinguishable at this scale, which agrees with the numeric evidence (bounds within 5e-5 m, silhouette mismatch at most 0.04 %). But because they are rendered with face normals and no texture, they say nothing about (a) the 3 % of coffee-machine triangles that were not flat and therefore lose their authored normal under the 95 % rule, or (b) UV stretch from collapsing across textured regions. Neither is likely to be large, but they are exactly the two things the weld changes. Suggested: one textured, vertex-normal-shaded side-by-side of the coffee machine (the 97 % case), or a numeric check (maximum angle between each derived triangle normal and the authored normal at the nearest original vertex, and UV displacement), recorded in the validation doc; the owner's editor smoke on a floor item and one of these three also covers it.
2. **Test gap (V3, minor).** The "no fallback" test uses a 12-triangle box that never enters the simplify branch, so nothing in the suite pins "plain-path outputs unchanged". My experiment above shows it holds today; please add a test with a welded 60 k-triangle sphere asserting `weldedFallback` is undefined and `trianglesAfter <= 25000` (and, if you want a regression anchor, the sha256 of the output on this platform).
3. **Zero-triangle primitive (V4, nit).** An empty primitive in a mesh that otherwise needs the fallback takes the "flat" branch (0 >= 0.95 x 0) and writes zero-length accessors, which glTF forbids. Skip empty primitives (leave them untouched) or return `ok: false`. Such a primitive would already have failed other gates; low risk.
4. **Budget split.** The ratio is `maxTriangles / totalBefore` applied per primitive with a floor and a 3-index minimum, so many tiny primitives can overshoot; the code then escalates the error and finally returns `ok: false`, so the budget is never exceeded silently (the post-check `inspectGlb(welded) <= budget` is repeated in the caller). Fine.
5. The error ladder ends at 1 (whole-mesh extent), the same upper bound as the plain loop. `weldedError` is recorded in the report, but `stage` does not persist it; recording it per derived record in the validation evidence would let a reviewer see how hard the simplifier worked.

## New findings

### V1. Major. `seed-v2-heightmaps.json` is not in `.prettierignore`

`/Users/ulasctmac/projects/keyif-catalog-v2/.prettierignore` lists only `packages/catalog-manifest/data/seed-v2-metadata.json`. `npx prettier --file-info packages/catalog-manifest/data/seed-v2-heightmaps.json` reports `"ignored": false`. The file consists of long one-line number arrays; at commit, `lint-staged` runs `prettier --write` on `*.json`, which will re-wrap them, so the committed bytes will no longer hash to `seedHeightMapsSha256` and the package test "the committed file equals the embedded bytes and its pin" (and every `loadSeedMetadata()` at runtime, `input_pin_mismatch:seed_heightmaps`) fails after the commit. This is the same trap the first round closed for the metadata file, missed for the new sibling file.
Fix: add `packages/catalog-manifest/data/seed-v2-heightmaps.json` to `.prettierignore`, and add a package test that runs the equivalent of `prettier --file-info` (or simply reads `.prettierignore`) for both data files so a third file cannot be missed.

### V5. Minor (cleanup SQL notes). See "Cleanup script" above: `expect_db` is a typo guard, grandchildren of `assets_3d`/`product_images` are not scanned, a demo user with refresh tokens aborts the run by design. Add one sentence each to the runbook.

### V6. Nit. `generateMetadata` writes the two data files and then the source as three separate steps; a crash between them leaves a half-committed state that the package test catches. Acceptable; cleaning up on failure (delete the files this call created) would make it tidy.

## Verdict

The first-round fixes are real: M1, M2 and M3 are closed with tests and, for the SQL, with a rehearsal I could read but not run; the dependency, allowlist and password-hash changes are acceptable; deviation 1 stays as KEEP with its conditions met; `simplifyWelded` is correct, deterministic and, as claimed, leaves every previously successful output byte-identical (verified), and the render sheets show no visible difference. One real defect remains and is a one-line fix with a test (V1: the height-map file would be rewritten by prettier at commit). The V2 and V3 evidence and test gaps should be closed in the same commit but are not blockers.

**Final: CHANGES REQUIRED** (V1 only is required; I expect APPROVE as soon as `.prettierignore` covers `seed-v2-heightmaps.json` with a guarding test. V2 to V6 may be fixed in the same change or tracked.)

### V1 closure (orchestrator, 2026-10-28)

`packages/catalog-manifest/data/seed-v2-heightmaps.json` added to `.prettierignore` (`prettier --file-info` now reports `ignored: true`); guard test `packages/catalog-manifest/src/prettierignore.test.ts` asserts both pinned data files are excluded (passes). With V1 closed the reviewer's stated condition for APPROVE is met; V2–V6 remain minor follow-ups.
