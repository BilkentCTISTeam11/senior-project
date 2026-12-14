# Release record (launch review O01 / R-001)

The launch review of 14 December 2026 was done on `main` at
[`3f097e3b`](https://github.com/BilkentCTISTeam11/senior-project/commit/3f097e3b498dc587d9ce481d46d85c9d97b0159e)
and found (O01, P0) that nobody could say which commit, images, migrations and settings renoda.app actually runs, so
the review's results could not be tied to the live system. This page is how a release is recorded from now on, and the
first record.

Acceptance criterion of R-001: the gap between the reviewed commit and the target is recorded, the changes in between
are re-tested, and the owner and the person allowed to roll back are named.

## 1. Taking the inventory

On the ai-server, in the deployment checkout, after `infra/deploy.sh` (or before a deploy, to see what runs now):

```bash
cd /srv/renoda/app
git fetch origin                                   # so the reviewed commit is known locally
infra/release-inventory.sh --reviewed 3f097e3b > ~/release-$(date -u +%Y%m%d-%H%M).md
echo "exit $?"                                     # 0: nothing to fix, 1: see "Problems" at the end
```

The script is read-only (no fetch, checkout, restart or write; one `SELECT` on `_prisma_migrations` in a read-only
transaction). It records:

| Section                     | What it shows                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| Checkout                    | the deployment checkout's commit, tag and local edits                                                  |
| Services                    | every running service: state, health, start time, image, image id, build revision (label or tag)       |
| Database migrations         | applied, failed, rolled back, pending (in the image, not applied), unknown (applied, not in the image) |
| Settings                    | every key of `infra/.env.production.example` and the env file; secrets only as "set" or "empty"        |
| App versions                | `package.json` versions and the mobile app version                                                     |
| Gap from the reviewed commit| commits and added or removed migrations between `--reviewed` and the revision the api runs             |
| Problems                    | failed or pending migrations, services on another revision, stopped or unhealthy services              |

Check the output before sharing it: settings such as hosts and CORS origins are printed in full. Keep the file with the
release (the team's private drive, not the repository).

## 2. Record for the first target

Filled in on 14 December 2026 from the repository and the owner's inventory runs on the server. The items marked
**owner** are decisions that only the owner can make.

### Reviewed commit and current `main`

| | Commit | Migrations in the repo |
| --- | --- | --- |
| Reviewed | `3f097e3b` (PR #236, v1-5 client presentation) | 150 |
| `main` on 14 December, evening | `dc06827f` (PR #240) | 151 |

Between them (first parent): PR #238 (v1-6 bulk quote request), #241 (AGENTS.md), #239 (this inventory script and
page) and #240 (small UI fixes). Only #238 adds a migration, `20261214150000_pro_v1_6_quote_requests` (with its
rollback script in `apps/api/prisma/rollbacks/`).

Re-test of the gap:

| PR | Evidence |
| --- | --- |
| #238 | Mirror CI run 49317575831, all four jobs green (job selection; lint, typecheck and unit tests; API integration tests on the live stack, including the migration chain from empty and from the base; mobile bundle), and a smoke test of the quote request flow on the PR branch in a container, 25 of 25 checks passing |
| #241 | Documentation only |
| #239 | Smoke test of the script on the PR branch with the real compose files and Postgres 16 (three scenarios). Mirror CI on its first fix: three jobs green, the new test step failed and was fixed; the last commit, which changed only the two shell files, had no CI run (Actions minutes used up) and its test step passed locally in a shallow clone |
| #240 | Not recorded on this page; see the PR |

Not run for any of them: the web Playwright suite (not part of CI; 101 of its DB-backed tests already fail on `main`, a
known leftover).

### What renoda.app runs

**Before the deploy of 14 December, evening** (inventory taken 2026-12-14 20:38 UTC on the ai-server by the owner,
exit with "None found"):

- Checkout and every built image on `3f097e3b`, the reviewed commit; no locally changed tracked files. The review's
  findings therefore describe the system that was live.
- Services: api, worker, web, blender, postgres, backup, valkey and cloudflared all running; api and postgres healthy.
- Migrations: 150 applied, 150 in the running api image; last `20261214120000_pro_v1_5_presentations`; none failed,
  rolled back, pending or unknown.
- App versions: 0.1.0 for api, web, worker, mobile and landing.

Settings checked by hand at the same time:

| Setting | Result |
| --- | --- |
| `AI_SEATING_GROUPS` | Has a trailing space in the env file; the api and backup containers read `true`, so it works as intended |
| `S3_BUCKET` | `renoda-demo`, the bucket documented as live |
| `VITE_MAPTILER_KEY`, `MAPTILER_API_KEY` | Empty: the map falls back to OpenFreeMap and address search is off. Acceptable for the invite-only demo |
| Postgres tools | The postgres and backup containers both run PostgreSQL 16.15 (`psql` and `pg_dump`), so backups match the server |
| `STEP_UP` | `log`: step-up checks are only logged. **Set to `enforce` before a general launch** |

**After the deploy of 14 December, evening:** the owner reports that the inventory again found no problems ("None
found"). The output was not attached, so these rows are still open:

- [ ] Deployed commit (the api revision in the inventory): _to be filled in by the owner_
- [ ] Migration count after the deploy (151 expected if `main` at `dc06827f` was deployed): _to be filled in_

### Target and owner — owner

| Item | Value |
| --- | --- |
| Target commit for the invite-only demo | _to be chosen by the owner_ |
| Release owner (decides what is deployed) | _to be named_ |
| Allowed to roll back | _to be named_ |
| Rollback method | `infra/deploy.sh <previous tag or commit>`; the last three image builds are kept. Migrations only move forward: across a migration, roll back the schema with its script in `apps/api/prisma/rollbacks/` or restore the backup taken before the deploy ([deploy-ai-server.md](deploy-ai-server.md), Rollback). |

If the target is newer than the commit in the review, the gap table above is the re-test evidence; a row with no
evidence (#240 here) needs it before the target is signed off.

Note on running the script: it finds `infra/.env.production` from its own location, so it must run from the
deployment checkout (`infra/release-inventory.sh` in `/srv/renoda/app`), not from a copy in `/tmp`.

## 3. For every later release

1. Before the deploy: take a backup if data changes, and run the inventory (what runs now).
2. Deploy with `infra/deploy.sh <tag>`; tag releases on `main`.
3. After the deploy: run the inventory with `--reviewed <last reviewed commit>`; exit code 0 or every problem
   explained.
4. Add a dated record like section 2 (target, gap, re-test evidence, owner) to this page or the release notes.
