# M9-1a Part 1b — code + API review (2026-10-30)

Scope: the uncommitted working tree on `feature/m9-1a-detector`, on top of 5209d92a. Checked against spec §4, §5, §10 and §11,
and against architect findings 5, 8, 15 and 16 and §12 answers 2–3.

**Verdict: CHANGES REQUESTED.** There are no blockers. The private store, the registry, the endpoint and the CLI are careful and
well tested. Two majors need a decision or a small change before the commit: the missing sidecar tool and the throttle budget.
Finding 3 is a small correctness fix.

**Evidence I ran** (e2e DB `keyif_m9_e2e`, Redis 12, bucket `keyif-m9-e2e-private` only):
- `typecheck`: clean.
- eslint on the touched dirs: clean.
- API unit tests: 54 files / 613 tests pass. The three new specs have 26 tests.
- `detector-model.e2e.ts` and `detector-model-throttle.e2e.ts`: 14/14 pass.
- `test:migration-chain`: not run, because it creates `chain_*` databases. CI runs it (`ci.yml:165-170`). The partial-index
  pattern matches `product_family_members_one_default`, so I expect the drift check to pass.

**Verified OK:**
- Env and storage: the env is optional. Empty values count as unset (`env.schema.ts:5-8`). The production rules and the
  dev/e2e fallback come from one rule set, which the API and the CLI share.
- `PrivateStorageService` has no public-URL method and sends no CORS or policy. It creates its bucket only outside
  production, checks keys, caps presigns at 300 s and writes objects with `private, no-store`.
- Endpoint: the user, flag, status and entitlement are re-read on every call, and the e2e test proves the flag change takes
  effect at once. Vendors and admins get 403. The order DISABLED → NONE is correct, and 404 responses carry `no-store`.
- Migration ↔ schema: columns, names and unique indexes are consistent. The CHECKs match `detector-registry.ts`.
- `classOrderSha256` matches export_coreml.py exactly. `export_coreml.py:123,134` hashes `json.dumps(classes,
  separators=(',',':'))` with `ensure_ascii`. The CLI's `LABEL` restriction to `[\x20-\x7e]` excludes DEL and non-ASCII, so
  that string and `JSON.stringify` give the same bytes.
- The wrapper follows `catalog-import.sh` closely: dirty-tree, image-revision, serving-image and origin/main checks,
  scrubbing of the shell env, a `$` guard, and read-only single-file mounts. The compose service has no `env_file`, so it
  never receives the asset secret.
- deploy.sh is unaffected. `up -d` skips the `ops` profile, every interpolation has a `:-` default, the health check does
  not depend on the bucket, and storage failures at boot only log a warning.
- Other windows without `S3_PRIVATE_BUCKET` still boot. Health reports `off`, and the bucket suite is skipped by
  `describe.skipIf`.

## Findings

**1. Major — the sidecar writer from §5 is missing, but the docs send the operator to it.**
- §5 says the `.aar` and `model.json` are produced by "a small tool next to export_coreml.py". `ml/detector-train/tools/`
  has no such tool.
- `deploy-ai-server.md` step 1 still tells the operator to use it.
- The CLI can only prove that the sidecar is self-consistent. The tool is what ties `labels` and `classOrderSha256` to the
  model's own `user_defined_metadata`.
- *Fix:* add the tool. It should read `labels` and `class_order_sha256` from the `.mlpackage` metadata, never re-derive
  them. It should then run `aa archive` and write `archiveSha256`, `epoch` and `contract`. Alternatively, move the tool
  explicitly to Part 2/4 in the spec, and have the docs say so.

**2. Major — 10 calls per hour per IP will throttle team testing.**
- `detector-model.controller.ts:20` limits the endpoint to 10 calls per hour per IP.
- Caddy keys the limit on the `Cf-Connecting-Ip` header (`Caddyfile.tunnel:12-13`), so every phone on one campus or home
  NAT shares a single budget.
- §6.5 calls the endpoint on every capture-screen open. Three phones opening the screen a few times each use up the hour,
  and a phone with no cached model then cannot get its first download for up to an hour.
- The endpoint is cheap: one DB read and a local signature, with no S3 round trip. The weights are gated by the account
  flag, not by the throttle.
- *Fix (one of these):*
  - (a) Key the throttle by user. Add a guard subclass whose `getTracker` returns `req.user?.id ?? req.ip`. Check that
    `JwtAuthGuard` runs before it, because `APP_GUARD`s are registered in both `auth.module.ts` and `app.module.ts`.
    Suggested budgets: 30/h per user, plus a looser per-IP cap.
  - (b) Raise the limit to about 60/h per IP, and in Part 2 reuse the last answer for about 10 min while the cached model
    is ready. `/me.features` still clears the cache on every open.
- Either way, §6.5 must say that **429 keeps the cache**, like a network error, and never clears it.

**3. Minor — `expiresAt` can be up to 1 s later than the link's real expiry.**
- `detector-model.service.ts:41-50` sets `signedAt = Date.now()` in milliseconds.
- SigV4 truncates `X-Amz-Date` to whole seconds, so the link really expires at `floor_s(signTime) + 300 s`. That can be
  before `signedAt + 300 s`.
- The e2e upper bound does not catch this.
- *Fix:* use `const signedAt = Math.floor(Date.now() / 1000) * 1000`, or pass `signingDate: new Date(signedAt)` to
  `getSignedUrl`. Add a unit test that asserts `expiresAt <= X-Amz-Date + X-Amz-Expires`.

**4. Minor — a dry run never contacts the bucket, and health only reports config.**
- A wrong token or bucket shows up only at `--yes`. That fails safely before any row is written, but late.
- `deploy-ai-server.md` step 3 ("prints `on`") reads as a reachability check.
- *Fix:* in the dry run, call `storage.head(key)`, which is read-only. That proves the token and the bucket, and reports
  any orphan object left by an earlier failed run. Reword step 3 as "configured".

**5. Minor — the CLI's `ensureBucket()` sends HeadBucket in production.**
- At `detector-register.ts:337`, HeadBucket is a bucket-level call. Confirm that an R2 *bucket-scoped Object Read & Write*
  token is allowed to make it.
- If it is not, every live `--yes` fails, and the API logs a warning at every boot.
- *Fix:* skip `ensureBucket` when `production`. The put plus the read-back already prove access.

**6. Minor — rollback re-activates without checking the object.**
- `detector-register.ts:359-361` activates an existing row without looking at its object. If the object was lost, phones
  get a link that returns 404 and loop on downloads.
- *Fix:* call `head(storageKey)` and compare `bytes` and `metadata.sha256` before `db.activate`. Refuse on a mismatch.

**7. Minor — the docs overstate how isolated the worker is.**
- `.env.production.example` says "The worker never receives them", and `deploy-ai-server.md` says the values are blanked.
- But the worker mounts `/var/run/docker.sock` (`docker-compose.prod.yml` worker volumes), so it can `docker inspect` the
  api container and read its environment.
- Blanking is still worth keeping as defence in depth, but it is not a boundary.
- *Fix:* say that in both files. Optionally record it as a known limitation.

**8. Minor — the partial failure between upload and insert is safe but not explained.**
- If the insert fails after the upload, the object is left behind and a rerun overwrites it. That is correct, because no
  row points at it.
- *Fix:* add a line to the failure message: "the object may exist without a row; rerunning the same command is safe".

**9. Nit — `bytes` is typed as `number` in OpenAPI.**
- At `dto/detector-model.response.ts:8`, use `type: 'integer'` and regenerate the api-client.

**10. Nit — 429 responses carry no `Cache-Control`.**
- `@Header` does not apply to throttled responses, as the e2e log shows. This is harmless, because nothing caches a 429.

**11. Nit — the health check in the docs hard-codes port 3000.**
- Step 3 of `deploy-ai-server.md` uses port 3000. `catalog-import.sh` uses `process.env.API_PORT||3000`.
- Also, the comment at the top of `api.Dockerfile` could mention `dist/scripts/detector-register.js` next to the importer.

**12. Nit — no test for suspended or deleted accounts.**
- `DETECTOR_DISABLED` is not tested for a suspended or deleted account (`detector-model.service.ts:30`). One e2e case
  would cover it.

## Next steps
Fix 3 and 6. Decide 1 and 2 with the orchestrator; 2 also changes §6.5. Then run `test:migration-chain`, or rely on
CI, before the PR. Findings 4, 5 and 7 should be closed before the first live registration.
