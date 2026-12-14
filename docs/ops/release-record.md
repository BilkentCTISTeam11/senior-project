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

Filled in from the repository on 14 December 2026. The rows marked **owner** need the server or a decision and are not
known from the code.

### Reviewed commit and current `main`

| | Commit | Migrations in the repo |
| --- | --- | --- |
| Reviewed | `3f097e3b` (PR #236, v1-5 client presentation) | 150 |
| `main` now | `a49db5f3` (PR #238, v1-6 bulk quote request) | 151 |

Between them (first parent): PR #238 only, which adds one migration,
`20261214150000_pro_v1_6_quote_requests` (with its rollback script in `apps/api/prisma/rollbacks/`), the quote request
API, its web screens and the regenerated OpenAPI client.

Re-test of that gap before merge: mirror CI run 49317575831, all four jobs green (job selection; lint, typecheck and
unit tests; API integration tests on the live stack, which include the migration chain from empty and from the base;
mobile bundle), and a smoke test of the quote request flow on the PR branch in a container, 25 of 25 checks passing.
Not run for it: the web Playwright suite (not part of CI; 101 of its DB-backed tests already fail on `main`, a known
leftover).

### What renoda.app runs — owner

The project notes say the last deploy was PR #233 at `e8e13731f`, on 14 December, with `BAKE_UPLOADS_ENABLED=true` and
`LIGHT_PROFILES_ENABLED=true`. **That is unverified.** If it is right, the live system is **older** than the reviewed
commit: it lacks PRs #231 (v1-3 furniture plan), #234, #235 (v1-4 PDF sheet), #236 (v1-5) and, against `main`, #238,
and two migrations (`20261214120000_pro_v1_5_presentations`, `20261214150000_pro_v1_6_quote_requests`). The review's
findings about those features then describe code that is not live yet.

To close this, run section 1 on the server and attach the output here:

- [ ] Running api revision and image ids (owner)
- [ ] Migration state: applied count, no failed or pending rows (owner)
- [ ] Settings as deployed (owner)
- [ ] Target commit for the invite-only demo chosen: the commit that will be deployed next (owner)
- [ ] If the target is newer than `3f097e3b`: the gap above re-tested, or a new review of the gap (owner)

### Owner and rollback — owner

| Role | Person |
| --- | --- |
| Release owner (decides what is deployed) | _to be named_ |
| Allowed to roll back | _to be named_ |
| Rollback method | `infra/deploy.sh <previous tag or commit>`; the last three image builds are kept. Migrations only move forward: across a migration, roll back the schema with its script in `apps/api/prisma/rollbacks/` or restore the backup taken before the deploy ([deploy-ai-server.md](deploy-ai-server.md), Rollback). |

## 3. For every later release

1. Before the deploy: take a backup if data changes, and run the inventory (what runs now).
2. Deploy with `infra/deploy.sh <tag>`; tag releases on `main`.
3. After the deploy: run the inventory with `--reviewed <last reviewed commit>`; exit code 0 or every problem
   explained.
4. Add a dated record like section 2 (target, gap, re-test evidence, owner) to this page or the release notes.
