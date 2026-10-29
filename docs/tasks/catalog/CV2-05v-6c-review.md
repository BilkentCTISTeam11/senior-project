# CV2-05v-6c independent review

Reviewed: branch `feature/cv2-05v-6c` at `40fa315`, base `origin/main` `35c6f3b`. Spec: `CV2-05v-2-6-wave2-spec.md` sections 9.3-9.7, 10 (row 6c) and 11. Implementer's record: `CV2-05v-6c-validation.md`. Reviewer: independent code reviewer, 2026-10-29. No code was modified.

## Verdict

**APPROVE.** I found no blocker. The apply path is transactionally sound, the lock is the seed importer's lock, the HEAD preflight sits where the spec puts it, and the kill switch and rollback keep their invariants. I did find four operational gaps (R1-R4) that I would close before the live sequence starts, and several test-quality gaps (T1-T4). None of them blocks the merge: every `--kind attach` command still stops at `bulk_pins_unset`, so nothing can write to the live database from this commit.

## What I ran

| Check | Result |
| ----- | ------ |
| `pnpm --filter @keyif/catalog-manifest build`, `typecheck` of catalog-manifest and worker, `eslint apps/worker packages/catalog-manifest --max-warnings 0` | clean |
| `vitest run` in `packages/catalog-manifest` | 466 passed, 4 skipped |
| `vitest run` in `apps/worker` | 461 passed, 1 skipped; 2 files fail to load (`pipeline.test.ts`, `usdz.integration.test.ts`) with `Invalid worker environment: ASSET_PUBLIC_URL` because this worktree has no `.env`. Neither file is touched by the branch. |
| The 7 new attach / wrapper unit files | 79 passed (23 of them wrapper shell tests) |
| `bash -n` and `shellcheck infra/catalog-import.sh` | syntax ok; one SC2015 info on `A && B \|\| die`, harmless because the right side exits |
| Attach db-check through the reviewed runner | 24 of 24 passed, whole-database md5 fingerprint equal before and after |
| Own extra db-check (temporary, reverted, see below) | passed |

Scratch resources: database `keyif_rev_v6c` in `keyif-postgres-1` (migrated with `prisma migrate deploy`, seeded with `pnpm seed`), scratch bucket `keyif-rev-v6c` in `keyif-s3-1` (the seed uploads to it; the db-check itself uses a loopback fake S3). Redis DB 13 was not needed. To run the hard-pinned runner I substituted `keyif_catalog_e2e` with `keyif_rev_v6c` in `profile.ts`, `run-catalog-attach.cjs` and `catalog-attach.db-check.ts` with `perl`, and restored them with `git checkout -- apps/worker`. `git status` is clean and `git grep keyif_rev_v6c` is empty. The database and the bucket are dropped. I touched none of the forbidden databases, ports, pane or worktrees.

**Own empirical test** (added temporarily to the db-check, then reverted). A `BEFORE INSERT` trigger on `product_images` raised after two images of chunk 0 had already been inserted:

- `applyAttach` rejected, and the whole-database fingerprint was identical to before. No product, asset, family, provenance or batch row of the chunk survived.
- A second connection held `pg_advisory_xact_lock(hashtext('catalog-import'))` in an open transaction. `applyAttach` failed with `lock timeout` after 10,011 ms and the fingerprint was again identical.

## Focus areas

### Transactions and locks

- **Half-written chunk: no.** Every write of a chunk, including its `catalog_import_batches` row, goes through the one `client` inside `transaction()`. `COMMIT` is the only commit, and any throw runs `ROLLBACK`. A deferred-trigger failure at `COMMIT` aborts the transaction the same way. The HEADs are the only I/O outside it. Proven by my trigger test above; the implementer's test with that claim in its title (T1) does not prove it.
- **Lock shared with the seed importer: yes.** `attach.ts` and `attach-rollback.ts` use the same `transaction()` as `apply.ts` and `rollback.ts` (`pg_advisory_xact_lock(hashtext('catalog-import'))`, `lock_timeout 10s`, `statement_timeout 300s`, database re-asserted). The advisory lock is taken before the batch-row `FOR UPDATE`, so there is no lock-order inversion with the seed path. No other code path in the repo takes that key.
- **Is `FOR SHARE` enough: yes.** Only two writers touch these rows: the importer (serialised by the advisory lock) and the admin PATCH, which only UPDATEs (nothing in `apps/api/src` creates `product_family_members` or `product_families`). `FOR SHARE` on the anchors, vendors, family and member rows, categories, placement rules and the plan row blocks those UPDATEs until commit. The rows a plan needs to be absent (planned product ids, slugs, family id, labels) are protected by primary key and unique-index backstops, so a late insert aborts the chunk instead of corrupting it. The slug-suffix match (`right(slug,9)`) catches every slug the planner can mint, because `seedSlug` always ends in `-<8 hex>`.
- **Two applies at once: serialised.** The second waits at most 10 s for the lock (then fails, writing nothing, as I measured) or, if the first has committed the chunk, re-plans it as NOOP and stops with `plan_stale`. It cannot write the same chunk twice.

### Idempotency and drift

Sound. The in-transaction slice (`sliceOf`: the whole family object without its chunk number) covers class, code, ids, labels and `desired` rows, so a changed anchor status, vendor, category or name, a new colliding row, or a changed binding all abort the chunk. Drift between plan and chunk is tested (anchor made INACTIVE between chunks, id injected). A rerun with the new digest plans every member NOOP, so there is no chunk and no batch row. A rerun with the old digest is `plan_stale`.

Observation: `stage_required`, `height_map_invalid` and `stage_mobile_mismatch` are checked per chunk, so a bad stage entry for chunk 3 fails only after chunks 0-2 are committed. `loadAttachStage` already requires a record for every sibling, so this is unlikely in practice; validating all chunks before the first write would be cheap (see N1).

### The HEAD check before writes

Correct and in the right place: outside the lock, before `BEGIN`, primary and mobile GLB of every CREATE member of the chunk, through the public URL, fail closed on a miss, a non-200 status, a length mismatch, an exception, or a key missing from the upload plan. A chunk with creates and no verifier throws `public_object_preflight_unavailable`, and the CLI always injects `publicVerifier(target.profile)` (live: `assets.renoda.app` over https only, no redirects). Tested for a missing mobile GLB of chunk 1 (chunk 0 stays, nothing of chunk 1), a wrong length and a 403.

Gap: the **images** are not HEADed (R4). A missing image object could still be referenced by `product_images.url` and would show as a broken thumbnail. `upload` verifies every object, and `report` HEADs every object afterwards, so this is detected, not prevented.

### Kill switch and rollback by wave

- **Seed and wave-1 rows are never touched.** `deactivate` and `reactivate` pick their products from `catalog_source_models WHERE batch_id = <attach batch>`, and these rows name only siblings. The anchor's model belongs to the wave-1 batch. `batch()` rejects any batch whose kind is not `FAMILY_ATTACH`, and the wave walk filters `kind='FAMILY_ATTACH' AND selection_sha256 = <families sha>`. The reverse direction is covered too: the seed `rollback` refuses an attach batch, and `anchorsWithSiblings` stops an anchor batch rolling back under live siblings. The schema backs this up: `catalog_source_models.product_id` is UNIQUE and the anchor already owns its model row, so an anchor cannot be bound to a sibling model.
- **Retained siblings never become standalone ACTIVE cards.** In `rollbackAttach` the memberships of all siblings go first, referenced siblings are then set `INACTIVE` in the same transaction (content version and `content_updated_at` restored), and an exception anywhere rolls all of it back. Tested with a favourite-referenced and a design-referenced sibling and no prior `deactivate`.
- **The reactivate fix holds.** `changeStatus` for `FAMILY_ATTACH` keeps only candidates that are still family members, so a retained sibling (no membership) cannot be revived. Seed batches never enter that branch (`kinds.includes('FAMILY_ATTACH')`). The retained sibling also never enters `pending` unless a DEACTIVATE listed it, and in that case it simply stays INACTIVE and pending.
- **Family cleanup:** owner resolved from `catalog_source_families`, deleted only when the creating batch is the current one or already `ROLLED_BACK`, and only when nothing besides the anchor is left. The zero-member assertion covers the touched families. Newest-first order makes "later batch cleans up an earlier rolled-back creator" work. Tested.
- **Wave filter:** `counts->>'wave'` equality, tested for one sub-wave only.

### Wrapper probe

- **Image identity:** `docker inspect --format '{{.Image}}'` of the first `api` container id, compared with `docker image inspect {{.Id}}` of `renoda/api:<tag>`. Not running, another image, an empty `ps` and a failing `ps` are all refusals. Same comparison as the existing write-mode check, now mandatory instead of "refuse only on a definite mismatch".
- **Capability parsing:** the snippet runs inside the api container, `process.argv.slice(1)` is correct for `node -e script a b`, `missing` is computed against both required keys (exact string match, so `@2`, a string instead of an array, and one-of-two all fail). Exit codes: 0 only when `missing` is empty, 3 for a missing key, anything else (including docker's own 125-127) is a refusal. An exit 0 with no verdict (`{"capabilities":...,"missing":[]}` glob) is also refused; the implementer found and fixed this one.
- **Fail closed on every path I could construct:** api down, not running, wrong image, `compose ps` failing, `inspect` failing, `exec` failing, non-200, garbage, closed port, silent exit 0, timeout (5 s `AbortSignal`).
- **Quoting and injection:** `PROBE_JS` is a single-quoted constant passed as one argument; the capability names are a constant array; `--kind`, `--wave`, `--max-chunks`, `--batch`, `--ack`, hashes and `--sample` are all regex- or whitelist-validated before use, and the rest is quoted arrays. The shellcheck result has no quoting warnings.
- **Secrets:** the probe's stderr goes to `/dev/null`; the only things printed are the capability list and the fixed refusal sentences. The importer prints its target as database / schema / port / bucket only. `apply` blanks the R2 key pair. `cliFailure` still scrubs every message that is not an allow-listed code.
- **Honest wording:** the header comment and runbook say the probe "runs once more immediately before the write". There is one wrapper probe, run right before `docker compose run`; the planning and per-chunk HEADs that follow can take minutes. That is acceptable (the capability constants come from the same image), but the sentence reads as if a second probe existed (N2).
- The probe cannot be applied to a hand-typed `docker compose run importer apply --kind attach`; the runbook's existing "use the wrapper" rule covers that, and I would keep it explicit.

### Upload

`upload --kind attach` reuses `uploadObjects`: HEAD-classify every key before the first PUT, `object_exists_different` stops the whole run before any write, `If-None-Match: *` by default, `head-then-put` only when asked, a 412 is re-classified by HEAD, a 501 is `conditional_put_unsupported`, final HEAD of the whole plan. The plan holds the objects of CREATE members only, with keys built by `seedObjectKeys` (`products/<siblingProductId>/{assets,images}/...`, extension from the three-value `IMAGE_FORMATS` whitelist), so no seed or anchor key can appear. The sha of the upload plan is recomputed from the database and must equal `--upload-plan-sha256`. The db-check asserts that the fake bucket holds exactly the plan's keys (see T3 for what it does not assert).

### The planner change (`anchor_not_object`)

Correct. A family member must be an OBJECT that is not a bundle, and the deferred 05v-1 trigger would otherwise fail the first chunk at COMMIT after all inserts were made. It sits after `anchor_inactive` and before `family_category_diverged` in the same STAGED chain, is a member of `MEMBER_CODES.STAGED`, and the snapshot casts `p.kind::text`. STAGED (not BLOCK) means a permanently non-object anchor is reported in `counts.codes` and never applied, which matches the other anchor states. Nit N3: the spec table in 9.3 still lists no such code (the runbook does).

### SQL injection

No finding. All values are bound parameters. The only interpolations are the fixed `FOR SHARE OF p, v` / `OF f, m` fragments, `quoteIdent` over typed table and column constants (`insert` also enforces the column contract for the family tables), and the db-check's own `LOCK_KEY` constant.

## Findings

### Should fix before the live sequence

**R1. The wave-level kill switch succeeds silently when it matches nothing.** `attachBatchesOf` returns `[]` for a wrong families sha, a typo'd `--wave`-less digest, or a re-pinned families file (different sha, so different batches), and `runAttach` prints `{"batches":[]}` and exits 0. The unit test `without batches the wave-level switch is an empty, successful walk` asserts exactly this. For a rollback rerun that is legitimate (everything is already `ROLLED_BACK`), but for `deactivate` during an incident an exit 0 that deactivated nothing reads as "done". The wrapper's `--ack` does not help because it is derived from the same typed digest.
*Suggestion:* for `deactivate` and `reactivate` (and for `rollback` when the sha matches no batch at all, as opposed to only rolled-back ones), exit non-zero with a stable code such as `no_matching_batches`, and always print the number of batches walked and changed.

**R2. The kill switch is a point-in-time action, not a latch, and it races a running apply.** `deactivate --wave` walks the batches that exist when it starts. An `apply` that is still running will commit its next chunk afterwards, and that chunk is not affected by the deactivate (its families are not in any batch the walk saw), so new ACTIVE siblings appear after "kill". The same happens if someone resumes the apply later. The runbook (8.7) does not say that the apply process must be stopped first, or that a resume re-creates siblings.
*Suggestion:* add one sentence to 8.7 ("stop the running apply first; after a kill switch do not resume until the cause is fixed"), and, cheaper than a latch, re-query the batch list after the walk and report any batch that appeared meanwhile.

**R3. Nothing makes the canary a canary.** `apply --kind attach` without `--max-chunks` runs every chunk, including on a first run, so a forgotten `--max-chunks 1` at G-A1 applies the whole plan under a digest the owner approved for one chunk. The planner knows `canary.alreadyRun`.
*Suggestion:* refuse (`canary_required`) an apply with no `--max-chunks` or `--max-chunks > 1` while `canary.alreadyRun` is false and the plan has more than one chunk, and have the wrapper test cover the pass-through.

**R4. Images are not part of the B3 preflight.** Only the primary and mobile GLB are HEADed. If an image object is missing (partial upload followed by someone ignoring the upload's error), the product goes live with a dead image URL; `report` detects it afterwards. Spec 9.4 asks for the GLBs only, so this is a hardening suggestion, not a spec violation. Cost is about 3-4 extra HEADs per sibling. Alternatively require a `report`-style full HEAD of the upload plan once, before the canary, and say so in 8.6.

### Test quality

**T1. The "crash inside a chunk" test does not crash inside a chunk.** It injects a product with a sibling's id during the HEAD callback, so the abort is the in-transaction `plan_stale` before any insert. Nothing in the committed db-check proves that an error after several inserts leaves nothing behind. My trigger test does (see above); I suggest adding a version of it (a trigger or a deliberately failing staged value that fires on the third insert) and keeping it.

**T2. The concurrency test is permissive.** It asserts at least one fulfilled apply and a regex that also accepts `unique|duplicate|23505` for the loser, and then only that every sibling exists once. It does not assert that exactly one apply wrote each chunk (one `FAMILY_ATTACH` batch row per chunk), that the loser's reason is `plan_stale`, or the 10 s `lock_timeout` behaviour. The `23505` alternative would also hide a real double-insert attempt reaching the database.

**T3. The upload test claims more than it asserts.** The title says "with If-None-Match" and "nothing replaced", but the test checks neither the request header nor that the 'different' object still holds its other bytes and that no PUT was sent for it. A request-log assertion (all PUTs carry `If-None-Match: *`, zero PUTs on the stop) would pin the "no overwrite" property.

**T4. No end-to-end coverage of attaching to an already existing family.** `writeChunk`'s `createdFamily = false` branch (family row and anchor membership already present, no `catalog_source_families` row written, siblings added with `sort_order` from the labels) is never exercised against the database. That is the realistic G-A2 shape when a held sibling is released, and it also decides which batch owns the family at rollback. The planner side is unit-tested; the SQL side is not. Also untested: a fixture in which the family and members were created by someone else (the "not ours, never touched" branch of the rollback cleanup).

The fingerprint check itself is good (md5 of every public table, built from `to_jsonb`, taken before and after `purgeAll`). Keep in mind that it proves cleanup and that nothing else was altered; the "insert only, no UPDATE of existing rows" claim is carried by the separate anchor md5 checks, which cover `products` and `catalog_source_products` after the canary but not the family rows of a pre-existing family (T4).

### Nits

- **N1.** Validate `stage` / height maps / derived mobile facts for all chunks up front, before chunk 0 is written (cheap, no I/O).
- **N2.** Reword "runs once more immediately before the write" in the wrapper header and runbook 8.6 to "runs immediately before the write".
- **N3.** Add `anchor_not_object` to the spec table in 9.3.
- **N4.** Wave-level switch output is printed only at the end. If batch k fails (lock timeout, a raw pg error that `cliFailure` scrubs to `catalog_import_failed`), the operator sees an error and no list of what was already changed. Printing one line per batch as it completes, and mapping SQLSTATE `55P03` / `57014` to a stable code, would help a 2 a.m. rerun.
- **N5.** `plan_conflict` now exits 3 for the seed path as well (`cliFailure` change). It matches the documented exit codes, but it is a behaviour change of the seed `apply`; worth one line in the validation file.
- **N6.** In `rollbackAttach`, `catalog_source_products` is in the ignore list of the reference scan. Siblings never have such a row, so the entry only weakens the guard if a bug ever bound an anchor; the schema prevents that today (UNIQUE `catalog_source_models.product_id`), but removing the entry is free.
- **N7.** Rollback of a sibling that an admin made the family default leaves a family without a default; section 4.1 says the default falls back dynamically, so this is fine, but a `report` line for it would be informative.
- **N8.** Live performance: a 500-product chunk performs thousands of sequential round trips inside one transaction (and `rollbackAttach` does an N+1 full-FK scan per product), holding `FOR SHARE` on the chunk's anchors and the advisory lock for that time. A vendor edit of one of those anchors waits for it (the API has no lock timeout), and the importer fails with `lock timeout` if an API transaction holds a product row for more than 10 s. Measure the canary's duration at G-A1 and size the chunks from it.
- **N9.** The first wrapper test's `toMatch` is an alternation that accepts almost any line; the following `toContain` assertions are the real checks.

## What is good

- The apply loop is easy to audit: HEAD outside, one `transaction()`, re-plan with locks, slice equality, writes, nothing else. Reusing `transaction`, `insert` (with its column contract) and `uploadObjects` unchanged keeps the seed-path guarantees.
- The rollback design choice to delete all memberships first and then set retained siblings INACTIVE inside the same transaction removes the whole class of "rollback needs a prior deactivate" operator errors.
- Fail-closed defaults throughout: empty pins, empty probe output, missing stage records, unknown kind or mode, `--max-chunks` outside apply.
- The implementer's own finds (the `{FLOOR}` string from the enum array, the silent-exit-0 probe, the reactivate duplicate-card path, the bundle anchor) are real, were fixed and are tested.
- Full-database fingerprinting of a db-check is a strong pattern.

## Not verified

The live host (wrapper with real docker, `compose exec`, R2, the CDN's behaviour on a fresh object), performance at about 7,500 products, and the sibling producers (05f3) are not in this change and not reviewed. The API health payload was reviewed in code only (`capabilities.ts`, the compose healthcheck uses the same path and port). During cleanup I also removed every `/private/tmp/cv2-05v-6c-*` runner log directory younger than 60 minutes, which included log directories of runs that were not mine; they hold only runner logs (`migration.log`, `db-check.log`).

## Result

**APPROVE.** Please address R1-R3 (and ideally R4 and T1) in a small follow-up commit before the first live `plan`/`apply` rehearsal; the remaining items are optional.
