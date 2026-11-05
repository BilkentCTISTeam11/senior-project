# CV2-05v-6c validation: worker-side attach (plan, upload, apply, report, kill switch, wrapper probe, runbook)

Spec: `CV2-05v-2-6-wave2-spec.md` rev 3b, sections 9.3-9.7, 10 (row 6c) and 11, with architect items A1, A3, B3, B5. Branch `feature/cv2-05v-6c` from `origin/main` 35c6f3b (05v-6a, 6b and 2a/2b are in). Nothing was pushed or deployed; no live, server or R2 access.

All DB work ran on scratch resources of the local `keyif-postgres-1` / `keyif-s3-1` containers: databases `keyif_v6c_e2e` (importer check) and `keyif_v6c_api_e2e` (API e2e), Redis DB 2, bucket `keyif-v6c` (created by the seed), ports 3211 (API probe). The reviewed runners and `profile.ts` hard-pin `keyif_catalog_e2e` / `keyif_catalog` / `keyif-catalog`; for the runs a throw-away `perl` substitution mapped those names to the scratch names in `profile.ts`, the two importer runners, both db-checks, the demo-cleanup rehearsal and `support/fake-s3.ts`, and was reverted before the commit (`git grep keyif_v6c` is empty; `profile.ts` shows no diff). The committed guards are unchanged. Scratch databases, the Redis DB and the bucket are dropped at the end (see "Cleanup").

## What changed

| Item | Where |
| ---- | ----- |
| `attachSnapshot(client, locked, scope)` fills `AttachSnapshot` exactly: categories, placement rules (cast to `text[]`: the enum array arrives as the string `{FLOOR}` otherwise), `vendor_free`, per family key the source product, anchor models (`product_id = source product's product`), anchor row (status, deleted, taken down, vendor and status, kind, bundle, live category and name), the family row of the anchor with all member rows, provenance models by model key, ids / slug-suffix matches / family ids that could collide; `FOR SHARE` only when locked | `apps/worker/src/catalog-import/attach-snapshot.ts` |
| Disk glue: pinned run-2 inputs, families and labels, sibling bundle (exact file set), stage output; fail-closed `bulk_pins_unset` while the pins are empty | `attach-inputs.ts` |
| `planAttach`, `applyAttach` (digest recompute, BLOCK / CONFLICT refusal, HEAD of primary + mobile GLB of every CREATE member before each chunk's BEGIN, one transaction per chunk under the advisory lock, in-transaction re-plan with `FOR SHARE` and slice equality, `--max-chunks`, one `FAMILY_ATTACH` batch row per chunk with `counts.wave` / `counts.chunk`, inserts only) | `attach.ts` |
| `rollbackAttach` (memberships of all batch siblings first, referenced siblings retained **and set INACTIVE in the same transaction**, FK-ordered deletes, family cleanup rules, zero-member assertion), `attachKillSwitch` (`--batch` or wave-level over one families sha, `--wave seeded\|new`) | `attach-rollback.ts` |
| `report --kind attach` | `attach-report.ts` |
| CLI dispatch (`--kind seed\|attach`, `--max-chunks`, `--wave`; unknown kind exits 2; `plan_conflict` exits 3) | `attach-cli.ts`, `cli.ts` |
| `rollback.ts`: helpers exported; `changeStatus` REACTIVATE of an attach batch revives only products that are still family members (a rollback-retained sibling must not come back as a standalone card) | `rollback.ts` |
| Planner: `AttachAnchorSnapshot` gains `kind` / `isBundle`; new STAGED code `anchor_not_object` (a bundle or non-OBJECT anchor would fail the chunk at the deferred 05v-1 trigger) | `packages/catalog-manifest/src/family-attach*.ts` |
| Wrapper: `--kind`, `--max-chunks`, `--wave`; capability probe for `apply --kind attach` (api container running, on this image, `GET /api/v1/health` reports `family-read@1` and `family-collapse@1`, verdict required, fail closed) | `infra/catalog-import.sh` |
| Runbook section 8 with the live gate sequence (G-D1, G-L, G-S, G-R1, G-B1, G-A1 canary, G-A2) and the commands, kill switch, CONFLICT remedies, quota note; break-glass and wrapper-refusal sentences | `CV2-05h-ops-runbook.md` |
| Tests: 8 unit files, db-check + runner + config | see below |

## Tests and checks (mirror of CI)

| Check | Command | Result |
| ----- | ------- | ------ |
| install, build | `pnpm install --frozen-lockfile`, `pnpm --filter './packages/*' build`, `pnpm db:generate` | ok |
| lint | `pnpm lint` | 0 problems |
| typecheck | `pnpm typecheck` (all workspaces) | ok |
| unit tests, all workspaces | `pnpm test` | 7 workspace runs, 3,200 passed, 8 skipped (new: 8 worker files incl. 23 wrapper tests, 1 planner test) |
| attach db-check | `node apps/worker/test/run-catalog-attach.cjs` (scratch substitution) | 24 passed, whole-database fingerprint equal before and after |
| existing importer db-check | `node apps/worker/test/run-catalog-import.cjs --with-legacy-seed --rustfs-probe` | 32 passed (no regression) |
| seed + API e2e with the worker | `pnpm db:deploy`, `pnpm seed`, `pnpm --filter @keyif/worker dev` (background), `pnpm --filter @keyif/api test:e2e` on `keyif_v6c_api_e2e`, Redis 2, bucket `keyif-v6c` | 48 files, 450 passed, 1 skipped |
| chain runner | `CHAIN_BASE_REF=origin/main pnpm --filter @keyif/api test:migration-chain` | S1 (45 migrations), S3 (35 cases), S2 base 35c6f3b 45 -> 45, S6, S4 "no difference detected", S5 45 base directories untouched; S2b retired (skip) |
| generated client | no OpenAPI change in this part | not applicable |
| `git diff origin/main -- packages/scene-schema packages/scene-engine` | | empty |

Not run: web/mobile suites beyond `pnpm test` (no web or mobile file changed).

## Attach db-check (`apps/worker/test/catalog-attach.db-check.ts`, 24 tests)

Synthetic anchors are inserted the way wave 1 would have left them (product, asset, source product, anchor model, `BULK_ABO` batch); one family is anchored on a product created by the real SEED `apply`. Fixture set `MIX`: 7 families (4 seeded incl. a mount-differing sibling, a COLOUR_SIZE family and a photo-chip family; 3 new), 12 siblings, two chunks (canary = seeded wave).

* `attachSnapshot` (4): every field against the database; unbound family has no entry; sibling bound under the anchor's source product key; family rows with all members; collisions (a foreign product with a sibling's id -> `id_taken`, with a sibling's slug -> `slug_taken`, a family row holding the deterministic family id -> `family_id_taken`); INACTIVE / taken down / deleted / bundle anchors and a not-yet-imported anchor map to `anchor_inactive`, `anchor_withdrawn`, `anchor_not_object`, `family_not_bound`.
* plan, upload, canary, rest (8): `plan` prints counts / chunks / G-R1 figures and writes nothing; upload (If-None-Match, rerun uploads nothing, a different object stops, wrong digest refused); canary `--max-chunks 1` writes exactly chunk 0 (exact row counts for products, assets, images, models, source images, families, batch row and `counts`), anchors and their provenance are byte-identical (row fingerprints), the old digest is `plan_stale`, the resume plan has `canary.alreadyRun` and applies the second wave; `report` (empty -> `nothing_attached` exit 2; after the canary and after the rest ok with 25-sample style public re-hash and object HEADs; label edit, inactive sibling and a missing object are found); rerun idempotency (all NOOP, no chunk, no batch row, whole-database fingerprint equal); seed snapshot sees anchor models only; refusals (`mutation_ack_required`, `plan_stale`, `invalid_arguments`, `stage_required`, `public_object_preflight_unavailable`, `plan_conflict` for `member_changed`, `plan_blocked` for a forbidden mount).
* B3 and drift (5): a missing mobile GLB of the second chunk -> `public_object_preflight_failed`, chunk 0 stays, nothing of chunk 1; wrong length / non-200 status stop with zero writes; an anchor made INACTIVE between chunks -> `plan_stale`, one batch only; a product injected with a sibling's id between plan and chunk -> `plan_stale` and the resume plan reports `id_taken`; two concurrent applies are serialised.
* real seed anchor (1): siblings attach to an anchor the SEED apply created; seed plan stays `NOOP`/0 CONFLICT; the anchor row is unchanged.
* kill switch (6): `--wave` deactivate / reactivate touch one sub-wave only (anchors, families and memberships untouched, content versions restored, idempotent); digest and flag checks; **rollback without a prior deactivate** with one favourite-referenced and one design-referenced sibling: both retained, INACTIVE, no membership, model and image provenance kept, content version unchanged, ids in `counts.rollback.retained`, zero visible standalone cards, exit 3, repeat identical, removed once the references are gone, then `ROLLED_BACK` and a no-op; reactivate never revives a retained sibling; wave-level rollback undoes one sub-wave and is idempotent; creator-batch / later-batch family cleanup; the seed `rollback` refuses an attach batch.

## Wrapper tests (`wrapper.test.ts`, 23 tests)

The real script runs in a throw-away checkout with stub `git` and `docker`; the probe snippet is the real one executed against a loopback HTTP server. Probe refusals: api down, not running, other image, `compose ps` failing, no `capabilities` key (old image), only one of the two, other versions, non-array, 503, garbage, closed port, silent exit 0. Flag refusals for every misuse; non-attach and read-only attach modes are not probed (the kill switch works with the api down).

Probe snippet against the **real built API** (`node dist/main.js` on 3211, scratch DB): `{"capabilities":["family-read@1","family-collapse@1"],"missing":[]}` exit 0; with a third required key exit 3; nothing listening exit 4. An old API image could not be started locally; its answer (`{"status":"ok"}` without `capabilities`) is covered by the stub server.

## Findings fixed while testing

1. `placement_rules.allowed_anchors` is an enum array that `pg` returns as the string `{FLOOR}`; a substring `includes` would have hidden it. The attach snapshot casts to `text[]` (the seed snapshot has the same latent shape; unchanged, its names are not substrings of each other).
2. A planner gap: an anchor that is a bundle / not an OBJECT would have failed every chunk at COMMIT; now STAGED `anchor_not_object`.
3. `changeStatus` REACTIVATE could revive a rollback-retained sibling as a standalone duplicate card; fixed and tested.
4. The wrapper treated "exit 0 with no output" as a passing probe (found by the stub test); a printed verdict is now required.

## Open points and risks

* **Inputs do not exist yet.** `FAMILY_ATTACH_PINS` are all null, so every `--kind attach` command stops with `bulk_pins_unset`. The producer of the sibling bundle and of `out/stage.json` for the siblings (05f3 generalisation of `export-cv2-05b.py` and `stage`, AS-1) is not in the tree; the scratch layout 6c reads is documented in runbook 8 and may need adapting to what 05f3 produces. Anchor image formats are not needed by the attach; `jpeg` stands in when no stage knows them.
* `rollback --kind attach --purge-objects` is refused (upload plans are per run, not per batch); R2 purge stays manual (6.3).
* `plan` does not scan the 6-8 GB bundle; `upload` does, before the first PUT. The tar sha check by the operator is in runbook 8.4.
* Performance on ~7,500 products / ~2,700 siblings is untested: the early plan and the report run a handful of batched queries; the per-chunk transaction plans only its own families. Chunk HEADs run 8 in parallel.
* Report treats a family as "applied" when at least one sibling is attached; a rollback-retained sibling is reported (`membership`, `not_active`), by design.
* Everything on the live host (wrapper with real docker, compose exec, R2) is untested; the probe URL assumes the container's own health check (`API_PORT`, default 3000, `/api/v1/health`).

## Cleanup

Scratch databases `keyif_v6c_e2e`, `keyif_v6c_api_e2e` dropped, Redis DB 2 flushed, bucket `keyif-v6c` emptied and deleted, ports 3211 / 5411 free; chain runner's `chain_*` databases are dropped by the runner itself.

## Review follow-up (round 2, after `CV2-05v-6c-review.md`, APPROVE)

Branch merged with `origin/main` b0ae8a3. Changes, all on the same branch:

| Review item | Change | Proof |
| ----------- | ------ | ----- |
| R1 | a wave-level `deactivate | reactivate | rollback` whose digest matches no `FAMILY_ATTACH` batch, or a `deactivate` / `reactivate` with nothing to walk, exits 2 `no_matching_batches` and sets nothing; one `{"batch"}` line per batch as it completes (N4) and a `{"summary"}` line | unit (`attach-rollback.test.ts`), db-check R1 |
| R2 | persistent latch: `deactivate` and `rollback` write a `system_settings` mark `catalog_import.attach_halted.<families sha>.<all|seeded|new>` (no migration; the settings service ignores unknown keys); `apply` checks it before reading anything, before each chunk and again inside the lock; `reactivate` clears it (a whole-file mark is not lifted by a wave-level reactivate); runbook 8.7 says "stop the running apply first" and "do not resume after a kill" | unit `attach-latch.test.ts`; db-check: latch blocks apply with zero writes, partial clear keeps the file mark, a kill thrown from a second session while chunk 1 is being HEAD-checked stops chunk 1 with `attach_halted` (earlier chunks stay) |
| R3 | a run of more than one chunk needs `--after-canary BATCHID`, a committed (not rolled back) canary batch of the same families file (`counts.canary`, now written per chunk); otherwise `canary_required` / `canary_unacknowledged`; wrapper passes and validates the flag (apply --kind attach only) | db-check R3 (3 tests incl. rolled-back canary and plain chunk batch as acknowledgement), wrapper tests |
| R4 | the per-chunk HEAD preflight covers every image too | db-check R4 (a missing second image stops with zero writes), unit |
| N1 | stage facts of every chunk validated before the first write | code; existing refusal tests |
| N2 | wrapper header and runbook say "immediately before the write" (one probe) | text |
| N3 | `anchor_not_object` added to the spec table 9.3 | spec diff |
| N4 | per-batch output, SQLSTATE `55P03` / `57014` mapped to `lock_timeout` / `statement_timeout` | unit + db-check |
| N5 | note: `plan_conflict` now exits 3 for the seed `apply` too (documented exit code; behaviour change of the seed path) | `cliFailure` unit test |
| N6 | `catalog_source_products` removed from the reference-scan ignore list of `rollbackAttach` | db-check rollback tests still pass |
| N8 | runbook 8.6: measure the canary's duration before sizing the remaining chunks | text |
| N9 | first wrapper test's alternation regex replaced | wrapper tests |
| T1 | a real failure inside a chunk: a `BEFORE INSERT` trigger on `product_images` raises on the third sibling's image, after two complete siblings and the family were written; the whole-database fingerprint is identical and no batch row exists; after dropping the trigger the same plan applies | db-check T1 |
| T2 | two concurrent applies of a one-chunk resume plan: exactly one fulfils, the loser's reason is exactly `plan_stale` (never a unique violation), exactly two batch rows; a second session holding the importer lock makes the apply fail after the bounded wait (>= 9 s) with `lock_timeout` and no write | db-check T2 (2 tests) |
| T3 | every upload PUT carries `If-None-Match: *` and there is one per object; a rerun sends no PUT; a different object at a key stops with zero PUTs and keeps its other bytes | db-check upload test |
| T4 | attaching to a family the importer did not create: `createdFamily=false`, no `catalog_source_families` row, the family row and anchor membership are byte-identical, the report accepts it, rollback removes only the siblings and leaves the family; a later batch adding a sibling to an importer-created family writes no second provenance row | db-check T4 (2 tests) |

Interpretation note for R3: the review asks for an acknowledgement "for that plan digest and wave". After the canary the plan digest changes (the resume plan carries no canary), so the acknowledgement is tied to the families file (`selection_sha256`) and to the batch being a committed canary, not to one plan digest or wave.

Not done / unchanged: N7 (a report line for a family without a default after rollback), the per-product N+1 of `rollbackAttach` (N8, measure at G-A1).

### Checks of this round (fresh scratch resources, dropped afterwards)

Scratch: databases `keyif_v6c_e2e`, `keyif_v6c_api_e2e`, Redis DB 2 (unused), ports 3211 / 5411 (unused). Same temporary name substitution as above, reverted before the commit.

| Check | Result |
| ----- | ------ |
| `pnpm lint` | 0 problems |
| `pnpm typecheck` | ok |
| `pnpm test` (all workspaces) | 7 workspace runs, 3,287 passed, 8 skipped |
| attach db-check (`run-catalog-attach.cjs`) | 35 passed (24 before, 11 new), whole-database fingerprint equal before and after |
| existing importer db-check (`run-catalog-import.cjs --with-legacy-seed --rustfs-probe`) | 32 passed |
| API e2e, chain runner | not re-run: no API, schema or migration file changed in this round (the API e2e and chain results above stand) |
