# CV2-05h independent code and security review

Reviewer: independent Code Reviewer sub-agent, 2026-10-28. Tree: `feature/catalog-v2` at `3043374` plus the uncommitted 05h files (the 05g WIP and `CV2-03-assets-handoff.md` / `assets/` were ignored as instructed).
Scope: `infra/catalog-import.sh`, `infra/docker/api.Dockerfile`, the three compose files, `.dockerignore`, `apps/worker/package.json`, the worker `catalog-import` self-check/smoke files, `docs/ops/deploy-ai-server.md`, `CV2-05h-ops-runbook.md`, `CV2-05h-validation.md`.
Review only: nothing edited, committed, built or deployed; no ssh, no network to live; no container, dev server or tmux pane touched.

## Verdict: CHANGES REQUIRED

The code is in good shape and I would approve it as it stands: the wrapper, the compose service, the Dockerfile and the in-image checks are careful, fail closed and match the spec. The verdict is driven by the **runbook**, which has three
copy-paste hazards that can produce a false "precondition holds", a migration run against the **live** database, or a purge of **vendors' live objects**. None needs a code change; all are fixes to the runbook text (plus two one-line wrapper hardenings that I recommend).
Re-review of the runbook diff only is enough once the High findings are fixed.

### What is good

- The wrapper is small, shellcheck-clean (verified, `-x`, exit 0), uses `set -euo pipefail`, quotes everything, builds the importer command from validated values only (arrays, no `eval`, no string concatenation), and has a strict flag allowlist. I exercised 17 bad invocations; every one dies before git or docker is touched with a specific message (`--profile`, `--tool-commit`, `--purge-objects`, `--scratch=/x`, `--`, `--yes` on read-only modes, missing `--yes` on writes, bad hex/uuid/number, `--metadata` with apply/upload).
- Live is forced two ways: the wrapper hard-codes `--profile live`, and the importer's own profile guard still demands the compose host `postgres`, database `keyif`, bucket `renoda-demo`, `https://assets.renoda.app`, an R2 endpoint shape, `CATALOG_IMPORT_LIVE=1`, `--plan-sha256` and a matching `--ack` for any write. Two independent keys.
- `self-check`, `smoke` and `verify` run with `--network none --read-only --cap-drop ALL --security-opt no-new-privileges`, no env file, the operator's uid, scratch mounted `:ro`.
- Compose profile isolation is real (verified with `docker compose config`, see below). The importer gets ten named variables, not `env_file`, so the JWT, mail, Cloudflare tunnel and backup secrets never reach it. The importer's errors are reduced to stable codes (`cliFailure`), so connection strings do not leak into logs.
- Dockerfile: `ARG GIT_SHA` is declared last, so it does not invalidate the cached layers; the missing `COPY packages/catalog-manifest/package.json` is the right fix (R1); the label plus `ENV` give the importer its `tool_commit`, and `unknown` fails closed (`tool_commit_required`).
- The deviation-1 reasoning (03c precondition on a pre-03a live) is sound; see finding 12 for the one thing to tighten.

## Checks I ran (cheap checks only)

| check | result |
| --- | --- |
| `shellcheck -x infra/catalog-import.sh` | exit 0, no findings |
| `docker compose config --quiet` for `docker-compose.yml`, `prod.yml`, `prod.yml + tunnel.yml` (dummy env file in the scratchpad, `IMAGE_TAG=abc`) | all exit 0 |
| `prod + tunnel config --services`, no profile | `postgres migrate valkey api web cloudflared worker backup`: `importer` absent, so a normal `up`/`build` never starts it |
| `prod + tunnel --profile ops config importer` | `profiles: [ops]` merged from the base file, `renoda/api:abc`, `pull_policy: never`, exactly the 10 env keys (no `JWT_*`), `read_only`, `tmpfs /tmp`, `cap_drop ALL`, `no-new-privileges`, `init`, `restart: no`; `JWT_ACCESS_SECRET` present in my env file did not appear |
| dev `docker-compose.yml --profile ops config importer` | profile `ops`; plain service list `valkey mailpit postgres s3` (importer absent) |
| `pnpm tsc --noEmit` in `apps/worker` | exit 0 |
| `npx vitest run` in `apps/worker` | 24 files, 293 tests passed |
| `env -i ... node --import tsx src/catalog-import/cli.ts verify --self-check` / `--smoke` (empty environment, local, no network) | self-check `ok:true`, 267 records, 1068 objects, 711783057 bytes, `uploadPlanSha256` `8381f047...`, every pin equal to the runbook's; smoke `ok:true`, 13 checks true; `verify --smoke --scratch /x` exits 2 `invalid_arguments` |
| hermeticity by inspection | `packages/catalog-manifest/src/seed-import.ts` and `seed-data.ts` import no `node:fs`, `node:net`, `node:http` or `fetch`; `smoke.ts` imports only the package's pure functions, `profile.js` and the generated fixture. Module load of `cli.ts` pulls in `pg`/`@aws-sdk` but opens nothing. |
| two shell facts I verified because the runbook depends on them | (a) a variable exported in the operator's shell **overrides** `--env-file` in compose interpolation (`DATABASE_URL=postgresql://evil@elsewhere/x ... config importer` printed the evil value); (b) a `$` inside a value is silently truncated (`ab$cd` became `ab`) |
| image id vs container image | on the local Docker 29.8 (containerd snapshotter) `docker image inspect .Id` equals `docker inspect .Image` of a container, so the wrapper's comparison works there; the server's version is unknown |

Not verified (no docker build or run by instruction): the web image, a real `docker compose run` of the importer, anything on the ai-server.

## Findings

Severity: **High** = fix before commit (data-loss or false-safety path); **Medium** = fix before the runbook is used; **Low** = recommended; **Nit** = optional.

### High

**1. Precondition SQL pipelines false-pass when the SQL cannot be read** (High, safety gate)
`CV2-05h-ops-runbook.md:46-47`, `:123-124`, `:161-162` (and the `psql -f -` form generally).
`git show origin/main:<file> | c exec -T postgres psql ... -f -` has no `pipefail` in an interactive shell. If `git show` fails (file not on `origin/main`, ref not fetched, typo), psql reads empty stdin, exits 0 and prints nothing, which is exactly the "zero rows = the precondition holds" signal of the mandatory 03c gate. The same pattern appears for the scratch rehearsal and the post-deploy check.
Fix: first save and prove the file (`git show REF:path > "$HOME/backups/precheck-$UTC.sql" && test -s "$HOME/backups/precheck-$UTC.sql"`, then `psql -f` that file), and/or make the SQL print a positive line (wrap it as `SELECT count(*) AS problems FROM (...) q` and require `0`). Put `set -o pipefail` in the runbook preamble. A positive `0` is also better evidence to paste into the validation doc than an empty output.

**2. Step 1.5 can run `migrate deploy` against the LIVE database** (High, safety)
`CV2-05h-ops-runbook.md:119-121`.
`case "$SCRATCH_URL" in *keyif_restore_rehearsal*) ;; *) echo "scratch URL not built, STOP" >&2 ;; esac` only prints; the next line `time c run --rm --no-deps -e DATABASE_URL="$SCRATCH_URL" migrate` still executes when pasted as a block. If `.env.production` has no `?schema=public` (the `sed` anchors on `/keyif?`), has the value quoted, or has CRLF, `SCRATCH_URL` equals the live URL and `prisma migrate deploy` migrates live, before G-D1 and without the owner's go. Nothing afterwards checks that live was untouched.
Fix: make the guard abort (`[[ "$SCRATCH_URL" == */keyif_restore_rehearsal\?* ]] || { echo STOP; return 1; }` in a function, or run the block as `bash -euo pipefail` script), build the URL with a pattern that also handles no query string, and add a negative check after the run (live `_prisma_migrations` latest row/count unchanged from 1.2). Prefer `export DATABASE_URL="$SCRATCH_URL"; c run ... -e DATABASE_URL migrate` so the password is not in `ps`/argv for the duration.

**3. The R2 inventory diff and purge list can include vendors' live objects** (High, data loss on a live bucket)
`CV2-05h-ops-runbook.md:148-149`, `:231-237`, `:279-281`; spec `§3.1` says the purge is "list-driven, exactly the plan's keys".
The bucket `renoda-demo` is the live asset bucket and live vendors write under the very same prefix: `vendor-products.controller.ts:341` (`products/${product.id}/images`), `vendor-assets.controller.ts:115` (`products/<id>/raw`), `vendor-model-requests.controller.ts:161`, `vendor-profile.controller.ts:168` (`products/_stores/...`).
Consequences: (a) the 1.6 rule "before 05c none of those uuid keys may exist (any listed uuid key means STOP)" is wrong as soon as any live product has a vendor upload; (b) `r2-added-keys` is "after minus before" of everything under `products/`, so any vendor upload between the two inventories lands in the file that the `aws s3 rm` loop deletes.
Fix: derive the added/purgeable keys from the upload plan (the importer's `report` already HEADs exactly those 1,068 keys; have the owner-approved list be the plan's key list, or print it from the importer), and make the purge intersect with it; make the 1.6 STOP rule "none of the 1,068 plan keys exist" instead of "no uuid key". Keep the inventory as before/after evidence only. State plainly that the purge is never run from the inventory diff.

### Medium

**4. The pre-deploy and pre-apply dumps share one name and can silently overwrite each other** (Medium)
`CV2-05h-ops-runbook.md:15`, `:88-90`, `:241`, `:273`.
`UTC` is exported once at the top; 1.3 writes `~/backups/pre-05d-$UTC.dump` with a plain `>`; §5 step 1 says "repeat 1.3" in what is normally the same shell, overwriting the pre-deploy dump (the only rollback point for the G-D1 migration) with the post-deploy one. The pre-deploy dump is also named `pre-05d`, and §6's restore uses `pre-05d-<UTC>` without saying which one.
Fix: distinct names (`pre-deploy-$UTC.dump`, `pre-apply-$UTC.dump`), `set -o noclobber` (or `[ ! -e "$DUMP" ]`) before the redirect, re-export `UTC` per phase, and say which dump restores which situation. Also record the dump's size and sha256 in the validation evidence, as the spec's G-B1 quotes them.

**5. The last-resort restore drops the live database before a verified copy exists** (Medium)
`CV2-05h-ops-runbook.md:270-275`.
`DROP DATABASE keyif WITH (FORCE)` then `CREATE DATABASE` then `pg_restore --exit-on-error`: if the restore stops half-way, the original is gone and the replacement is partial. Restoring a pre-deploy dump into a post-deploy stack also needs the old image (not mentioned).
Fix: restore into `keyif_restored`, run the 1.4 checks on it, then stop the writers and swap with `ALTER DATABASE keyif RENAME TO keyif_broken_<UTC>` / `ALTER DATABASE keyif_restored RENAME TO keyif` (both need no connections; stop `api`, `worker` and `backup` first), keeping the broken database for forensics and for undoing the restore. Mention which image/tag must run after restoring a pre-deploy dump.

**6. Exit status and TTY handling around `| tee`, and no `-T` on the wrapper's `compose run`** (Medium)
`CV2-05h-ops-runbook.md:203`, `:223`, `:249`; `infra/catalog-import.sh:169`.
The importer encodes outcomes in exit codes (`2` BLOCK/gate, `3` conflict, `4` stale plan, `5` unexpected target) but the runbook pipes `plan`, `upload` and `apply` through `tee` without `pipefail`, so a failed run reads as exit 0 to anyone scripting the steps or glancing at `$?`. Separately, `docker compose run` without `-T` can allocate a TTY (behaviour depends on the compose version and on whether stdin is a terminal; I could not test it without running compose): output then gets CRLF and stderr is merged into stdout, which would put the error code line into the `tee`'d evidence file.
Fix: `set -o pipefail` (and print `${PIPESTATUS[0]}`) in the runbook preamble; add `-T` to the wrapper's `compose run` (no stdin or TTY is needed for any mode). Both are harmless if the behaviour turns out not to occur.

**7. The kill switch is not one copy-paste, and the wrapper's preconditions can block it** (Medium)
`CV2-05h-ops-runbook.md:259-266`; `infra/catalog-import.sh:105`, `:161-166`.
(a) `deactivate`/`reactivate`/`rollback` need the SEED batch's `plan_sha256` (`rollback.ts:111` raises `batch_mismatch` otherwise), but the lookup query selects `id, kind, status, created_at` only, and `apply` prints just `{batchId, counts}`. In an incident the operator has to find the digest in an old `plan-*.json`. (b) The wrapper refuses a dirty checkout, an image not built for HEAD, and a running api on another image, all plausible during a half-failed deploy, which is precisely when the kill switch is wanted; no break-glass path is documented. (c) `rollback.ts:206` documents "run rollback after deactivate"; the runbook does not say so.
Fix: select `id, kind, status, plan_sha256, created_at` in §6 (and save `P` next to the apply log); add one short break-glass paragraph (what a reviewed manual `UPDATE ... status` equivalent is, or "stop `api` and `web` first" as the minimum), and state the order deactivate, then verify, then rollback.

### Low

**8. Ambient shell environment overrides the env file, and `$` in values is silently altered** (Low; bounded by the profile guard)
`infra/docker-compose.prod.yml` importer `environment:`, `infra/catalog-import.sh:158-169`; validation deviation 3.
Verified above: an exported `DATABASE_URL`, `S3_*`, `ASSET_PUBLIC_URL` or `CATALOG_IMPORT_LIVE` in the operator's shell beats `infra/.env.production`; a `$` truncates a value. The profile guard still pins host, database, bucket, R2 host shape and public URL, so the damage is "a wrong credential or a confusing failure", not a wrong target. Cheap hardening in the wrapper before the `exec`: `unset DATABASE_URL S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_FORCE_PATH_STYLE ASSET_PUBLIC_URL CATALOG_IMPORT_LIVE COMPOSE_PROFILES GIT_SHA`, and a `grep -qE '^(DATABASE_URL|S3_[A-Z_]+|ASSET_PUBLIC_URL)=.*[$]'` refusal on the env file so the deviation-3 limitation is enforced, not just commented.

**9. The R2 write token and the DB URL reach modes that do not use them** (Low, least privilege)
`infra/docker-compose.prod.yml` importer `environment:`.
`plan`, `apply`, `deactivate`, `reactivate`, `rollback` (without purge) never call `connectStore` (apply verifies through the public URL), yet the R2 key pair is in the container. The wrapper can blank them with `-e S3_ACCESS_KEY_ID= -e S3_SECRET_ACCESS_KEY=` for those modes, leaving them only for `upload`, `probe`, `report`. The importer uses the Postgres superuser `keyif`; a dedicated, narrower role for the import would be a worthwhile follow-up, not a blocker (the apply is one transaction with an advisory lock and the plan digest).

**10. The wrapper does not tie the checkout to `main`, and a failed `compose ps` is fail-open** (Low)
`infra/catalog-import.sh:105`, `:161`.
AGENTS.md allows live changes only through `main` plus `deploy.sh origin/main`. The wrapper accepts any clean HEAD that has a matching image (for example the detached commit that 1.5 leaves checked out, or a branch commit built by hand). For mutating modes add `git merge-base --is-ancestor HEAD origin/main || die ...`. `git status --untracked-files=no` also lets untracked files in `apps/` or `packages/` enter an image built from a "clean" checkout (same as `deploy.sh`; the pins make this harmless for the importer's data, but the label then overstates what is in the image). `api="$(... ps -q api 2>/dev/null | head -n 1 || true)"` turns a compose failure into "no api container", which skips the serving-image check; distinguish the two (compose exit status) before treating it as "api is down".

**11. 1.1 and the deviation-1 decision: tighten the wording and the gate** (Low)
`CV2-05h-ops-runbook.md:50-62`.
The deviation is sound: on a pre-03a live the trigger is created by the same deploy, so the real preventive control is the migrated scratch copy in 1.5, and the post-deploy 3.1 run only confirms (it cannot prevent anything, the migration has already run). Say that explicitly, and make "zero rows on the 1.5 scratch copy" an explicit go/no-go line in the G-D1 request. The sentence at `:51-52` ("errors with `relation public.products...` only on a database without `products`, but...") is garbled; the claim that it never errors on a pre-03a live (it returns the one "missing" row) is correct, since `'public.products'::regclass` resolves there.

**12. Read-only scratch mount is only exercised for `verify`** (Low, untested, fails closed)
`infra/catalog-import.sh:127`.
`upload`, `apply` and `report` read the scratch directory through the same `:ro` mount, but the validation evidence runs only `verify` under it (and `plan`/`apply` only with a shim). If any code path writes under `--scratch` the run fails with a stable error, never unsafely. Worth one rehearsal against the local `keyif_catalog_e2e` stack before G-R1, with the compose `run` form rather than the shim (validation item 8 already lists this).

### Nits

**13.** `infra/docker-compose.prod.yml` importer: its image falls back to `ghcr.io/.../api:latest`, so a hand-typed `docker compose -f infra/docker-compose.prod.yml --profile ops run importer ...` (without the tunnel overlay) would pull or use an unpinned image with no revision label. The importer's guards still apply, so this is documentation only: one sentence "the importer is only ever started by `infra/catalog-import.sh`" next to the service (already there) plus "never with the prod file alone".
**14.** `catalog-import.sh:127`: `-v "$scratch:/scratch:ro"` would misparse a directory name containing `:`; reject `:` and `,` in `--scratch`. Offline modes run the image by tag; using `$image_id` closes the tiny inspect-to-run window.
**15.** `cli.ts` comment says the in-image checks open "no file"; they read the embedded `seed-data` module and the package's own data (no filesystem path at runtime). Harmless, but say "no scratch directory".
**16.** Runbook: `$INSPECT_HOST` at `:195` is undefined in that context; `c logs --since 24h backup | grep 'backup: uploaded'` (`:87`) will occasionally miss because the service sleeps 86400 s after the dump and its log drifts later than 24 h (it fails safe, an STOP, but an operator may chase a ghost); 1.5's `c build api` is a large build on the shared demo box, and `deploy-ai-server.md` says not to build during a demo; `--ack "${P:0:12}"` is derived mechanically from the digest, so it proves transcription, not consent (the owner's go is the real gate; fine as the spec's design).

## Per-area answers

- **Wrapper shell safety.** Sound. Quoting, arrays, `set -euo pipefail`, flag allowlist, `--yes` coupling, dirty-tree, missing-image and revision-label refusals, uid:gid, `:ro` scratch and forced `live` all work as described. Residual items are 6 (`-T`), 8, 10 and 14.
- **Secret exposure.** No secret is placed on a command line by the wrapper, none is printed (stable error codes only, `plan` prints database/schema/port/bucket), offline modes get none. Gaps: ambient env precedence (8), R2 token in modes that do not need it (9), and the runbook's `-e DATABASE_URL="$SCRATCH_URL"` (2).
- **Compose profile isolation.** Verified: `importer` is `profiles: [ops]` in the base file and survives the overlay merge; absent from the default service list, from `deploy.sh`'s `build` and `up`; default command is the benign `verify --self-check`; `CATALOG_IMPORT_LIVE` defaults empty. Even `--profile ops up` would run only the self-check. The dev compose importer has `network_mode: none` and cannot reach anything.
- **Dockerfile, `.dockerignore`, `"files": ["dist"]`.** No defects found. The api build context needs none of `docs`, `tools`, `seed`, `apps/mobile`, `.github`, `.husky` (grep over `apps/{api,worker,web}/src`, `packages/*/src` and build configs found no path into them; `freeze-r3.ts` reads `seed/catalog.json` but is a host tool, not imported by `main.ts`); those patterns are root-anchored, so `apps/api/prisma/seed*` still ships. `files: ["dist"]` is safe: the worker reads nothing outside `dist` at runtime (only `WORKER_TMP_DIR`), and the host-run scripts (`mobile:backfill`, `catalog:import`) never ran from the image (tsx is a dev dependency). The web image uses only `apps/web`, `packages` and manifests, so the new ignores do not touch it; I could not build it, so that rests on reading its `COPY` lines. `**/.env.*` swallowing `.env.production.example` is pre-existing and irrelevant to the image.
- **Hermetic self-check and smoke.** Confirmed by running both with an empty environment, by reading the import graph, and by the unit tests; both reject extra flags; smoke fixtures are synthetic and generated reproducibly (`smoke.test.ts` fails on drift).
- **Runbook order.** Backup (1.3), restore rehearsal (1.4), migrate rehearsal (1.5), R2 inventory (1.6), deploy (G-D1), importer preflight, upload (G-R1), fresh backup and rehearsal, apply (G-A1) is the right order and matches the spec row. The defects are in the commands, not the sequence (1 to 7).
- **Could anything touch live by accident?** Through the wrapper and importer, no: two independent keys plus the digest ack, and `plan`/`snapshot`/`report` run in read-only sessions. Through the runbook as pasted, yes in two places: finding 2 (live migration) and finding 3 (purge). Finding 1 can turn a failed precondition into a pass.

## Next steps

1. Fix findings 1 to 7 in `CV2-05h-ops-runbook.md` (and the one-line `-T` in the wrapper); 8 to 12 are recommended in the same pass.
2. Re-run the runbook's rehearsed commands locally against the `keyif-postgres-1` scratch flow once more after the edits (as the implementer did), and do the compose `run` rehearsal of finding 12.
3. Send the runbook diff back for a short re-review; the code itself needs none.

## Verification (re-review of the fixes, 2026-10-28)

Scope: `CV2-05h-ops-runbook.md` (rewritten), `infra/catalog-import.sh`, and the comment-only changes in `docker-compose.prod.yml` and `cli.ts`. Read-only, no network, no containers touched. Checks: `shellcheck -x infra/catalog-import.sh` exit 0; `docker compose config --quiet` for dev and prod+tunnel exit 0, default service list still without `importer`; wrapper argument checks still refuse as before. I also recomputed the plan key list two ways (see 3).

### Verdict: APPROVE

All twelve findings are resolved in substance. The three High findings are fixed correctly. Two small hardenings remain; they are not blockers and can be folded in before the runbook is first used (V1, V2).

### The three High findings

1. **precheck cannot pass on empty input: fixed.** `precheck()` (runbook lines 25-37) writes the SQL from git to a uniquely named file and requires it to be non-empty and to name `products_kind_immutable_trg`; any failure returns 2. The reviewed SQL is wrapped unchanged in `SELECT count(*) AS problems FROM (...) q`. I reproduced the wrapped text: the file ends in a newline and has one trailing `;`, which the `sed` strips, so the result is valid SQL (a syntax problem would fail closed anyway, since the output must match `^[0-9]+$`). A pass needs a printed `problems=0` and `[[ "$out" == 0 ]]`; a failing `git show`, `psql`, or an unreadable result each returns 2. Used consistently in 1.1, 1.5 and 3.1. The 03a-not-live case is handled by history, with 1.5 as the preventive gate.
2. **Step 1.5 can never migrate the live database: fixed.** The block is a `set -euo pipefail` subshell with no `||`/`&&` attached to its closing parenthesis (`$?` is read afterwards). `migrate` is reached only after: the scratch DB exists; live's migration fingerprint is recorded; `LIVE_URL` is parsed with `^(.+)/keyif(\?[^/]*)?$` (handles a missing query string, quotes and CR via `tr -d`), failing with exit 1 otherwise; and `SCRATCH_URL != LIVE_URL` and matches `/keyif_restore_rehearsal(\?...)?$`. `DATABASE_URL` is exported and passed with `-e DATABASE_URL` (not on argv), which overrides the service's `env_file`; the assertions afterwards compare live's fingerprint to the recorded one. The only path to live is a wrong proof, and the proof is explicit and aborts. The final GO/NO-GO line is unambiguous.
3. **Purge and inventory keyed only on the 1,068 plan keys: fixed.** The key list is derived from `seed-v2-metadata.json` on `origin/main`. I verified independently that the file's sha256 equals the `seedMetadata` pin (`58d60b63...`), that the runbook's python snippet yields 1,068 keys with sha256 `200bd882...8660`, and that the importer's own `planSeedImport(...).uploadPlan` keys (run locally in an empty-network `tsx` eval) give the identical count and digest. So the list is exactly the plan. The STOP rule and the post-upload checks use `comm` against that list only; 4 says in bold that a purge is never derived from a before/after difference; 6.3 builds the purge list as `comm -23 PLAN_KEYS before`, a subset of the plan keys by construction, only after `rollback` removed the rows (a partial rollback leaves the batch `APPLIED`, so the "never while APPLIED" rule covers retained products), and the deletion itself is deliberately a one-at-a-time manual step.

### Other fixes checked

- **Restore-then-rename (6.2): correct.** Restore into `keyif_restored`, checksum verified, comparison, typed confirmation, `c stop api worker backup`, then `ALTER DATABASE keyif RENAME TO keyif_broken_<UTC>` (no FORCE, so it fails while anything is connected and nothing has changed), then the second rename with a rename-back on failure. The live database is never dropped. The dump-to-image guidance (pre-apply vs pre-deploy) is right.
- **Break-glass SQL (6.1): matches the importer.** The predicates (`ACTIVE`, `deleted_at IS NULL`), the `INACTIVE` update, the restoration of `content_version`/`content_updated_at` and the saved ids are the same as `changeStatus` in `rollback.ts`. The batch id goes through `psql -v` and `:'batch'` (quoted), an empty id touches nothing, and the output file is `noclobber`-safe. The runbook states that it bypasses the audit row. `c stop web` as containment is sound.
- **Dump names, pipefail/PIPESTATUS, kill-switch lookup with `plan_sha256`, deactivate-then-rollback order, wrapper `-T`:** all done as described.
- **Wrapper:** the `$` refusal, the `unset` of ambient variables, the R2 key blanking only for `plan`/`apply`/`deactivate`/`reactivate`/`rollback` (those modes never call `connectStore`), `origin/main` ancestry for writes, `compose ps`/`docker inspect` failures stopping writes, `:`/`,` rejection in `--scratch`, and offline modes pinned to `$image_id` are all correct. No new shell-safety issue found; shellcheck is clean.
- Comment-only changes in `docker-compose.prod.yml` and `cli.ts` are comment-only.

### Remaining non-blocking items

- **V1 (Low, should fix before first use): the plan-key list is not asserted.** 1.6 (runbook lines 182-192) writes `$M` and `$PLAN_KEYS` and only prints `sha256sum`/`wc -l` for the operator to compare. If `git show` or `python3` fails, `PLAN_KEYS` is empty and "plan keys already present: 0" would read as a pass. Same class as the original finding 1, but bounded (the importer's `upload` is create-only with `If-None-Match`, and `plan`/`report` classify existing keys). Fix: add `[[ "$(sha256sum < "$M" | cut -d' ' -f1)" == 58d60b63228595d8f7bfbf474855d5e8c29f02660d2a5ff7a9fd38bb8a210aab && "$(wc -l < "$PLAN_KEYS")" == 1068 && "$(sha256sum < "$PLAN_KEYS" | cut -d' ' -f1)" == 200bd88237c28f94b4d33c7098b28652bb44440ca36d1e412b817d6fdc9b8660 ]] || echo "STOP: plan key list is not the reviewed one"`. Also note that after a partial upload the "already present" STOP must be evaluated against the original `BEFORE` inventory, not a fresh listing.
- **V2 (Low): break-glass lock.** The manual SQL captures `content_version` without row locks (the importer uses `FOR UPDATE`), so a vendor edit committed between the capture and the update would have its version overwritten by the restore. Add `FOR UPDATE OF p` to the `CREATE TEMP TABLE bg` select.
- **V3 (Nit): 6.2 failure path.** If the first rename fails (a connection remains) the subshell exits with `api`, `worker` and `backup` stopped and `keyif_restored` left behind; add one sentence telling the operator to `c start api worker backup` and drop `keyif_restored`.

Still unverified, as the implementer states: every step on the ai-server, a real `compose run`/`build`/`migrate`, the R2 listing/purge commands, and the web image build.
