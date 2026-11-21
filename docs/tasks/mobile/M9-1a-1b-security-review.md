# M9-1a Part 1b — security + infra review (private bucket, detector registry, download endpoint, register CLI)

Reviewer: independent AppSec sub-agent, 2026-10-30. Scope: the uncommitted diff on `feature/m9-1a-detector` and its untracked
files. The review was read-only. Unit tests run: `private-storage.config.spec`, `private-storage.service.spec` and
`detector-register.spec`, 26/26 pass. E2E, docker and infra scripts were not run.

**Verdict: APPROVE.** The code has no exploitable issue. Part 1a F2 is satisfied. F1 and F2 below are deploy gates: close
them before the first live `detector-register.sh --yes`. Both are small doc or compose changes and fit in this part.

## Verified

- **Authorization on every call.** `JwtAuthGuard` re-reads the account's `deletedAt` and suspension. `@CustomerOnly` checks
  the token role. The service then re-reads `role`, `deletedAt`, suspension and `features` from the DB, plus the plan's
  `captureEnabled` (`detector-model.service.ts:28-35`). The e2e test covers flag removal and a plan downgrade with the same
  token (`detector-model.e2e.ts:227`). The Part 1a follow-ups F1 (SUPER_ADMIN check in the handler) and F3 (audit `note`)
  have landed (`admin-users.controller.ts:312,324`).
- **Presigned URL scope.** Only `GetObject` on one key is signed. The TTL is clamped to 1–300 s
  (`private-storage.service.ts:114`). The key comes from a regex-checked version, and a DB CHECK pins
  `storage_key = 'models/detector/'||version||'.aar'`. `assertKey` refuses `..`, empty segments and a leading `/`. There is
  no list method and no public-URL method. The e2e test asserts that an unsigned GET returns 403.
- **The bucket stays closed.** There is no CORS rule or policy call, and the bucket is created only outside production.
  `privateStorageProblems` enforces that the private bucket is not `S3_BUCKET`, that the key id and secret are set together,
  and that production has its own token, different from the asset token. The worker gets all three values blanked
  (`docker-compose.prod.yml:137-140`).
- **CLI.**
  - It reads no `.env` file and needs `DATABASE_URL`, `S3_ENDPOINT` and `S3_PRIVATE_BUCKET` set explicitly.
  - It is a dry run unless `--yes` is given.
  - It checks the sidecar schema, the archive sha256 against `archiveSha256`, the `classOrderSha256` digest and the size
    limits.
  - Versions are immutable.
  - Writes run in a Serializable transaction, with the partial unique index as backstop. Prisma queries are parameterised.
  - It prints only host:port/db, never the credentials.
- **Wrapper and compose.**
  - The wrapper has an argument allowlist and a version regex. Paths must be absolute and must not contain `:` or `,`.
  - The archive and sidecar are mounted read-only, one file each. `--expect-database keyif` is fixed.
  - It refuses a dirty tree, checks the image revision label, and for `--yes` also checks the serving image and
    `origin/main` ancestry.
  - It unsets shell overrides and uses no `eval`.
  - The service gets only explicit env (no asset secret), with `read_only`, `cap_drop: ALL`, `no-new-privileges` and
    the operator's uid.
- **Exposure.** The response, DTO and OpenAPI carry no `licenceStatus`, `runId`, `trainingExport` or `storageKey`. The
  endpoint sends `Cache-Control: no-store`. pino logs no response bodies. The endpoint is throttled to 10 calls per hour
  per IP.

## Findings

**F1 — Medium (deploy gate): the token-inequality check does not prove the asset token cannot read `renoda-private`.**
`privateStorageProblems` compares key ids only. Our deploy doc offers an **Admin Read & Write** asset token so that the API
can apply CORS (`deploy-ai-server.md:45`). An Admin token covers every bucket in the account. The asset token is held by
api, worker (which processes untrusted vendor uploads in Blender), importer, migrate and backup. With an Admin asset token,
any of them can read or overwrite the uncleared weights. The new text (`deploy-ai-server.md:62-63`) only says "keep … once
this bucket holds anything sensitive", but the bucket holds something sensitive from the first register.
*Fix:* make it a mandatory step before step 5 of the detector runbook:
1. The asset token must be _Object Read & Write_ on `renoda-demo` only.
2. Prove it, using the backup image as CV2-05h does:
   `aws --endpoint-url "$S3_ENDPOINT" s3api head-bucket --bucket renoda-private` with the **asset** credentials must fail
   with 403.
3. Record the result in the deploy notes.

**F2 — Low: `migrate` and `backup` still receive the private secret.** Both load `env_file: .env.production`
(`docker-compose.prod.yml:34`, `:175-177`), so `S3_PRIVATE_*` reaches them. Neither needs it. `backup` also runs `apt-get`
from the network on every start.
*Fix:* blank the three variables in both services, as the worker does. Update the comment at `.env.production.example`
("The worker never receives them") to name all three services.

**F3 — Low: a new version is uploaded without a conditional write.** `put` overwrites unconditionally
(`private-storage.service.ts:105`; `detector-register.ts:335-345`). If two registrations of the same new version race, or
a stale object is left from a failed insert, the object's bytes can differ from the row's sha256. Phones then fail the
digest check (DoS, not code execution).
*Fix:*
- Add an `ifNoneMatch` option to `put` (`IfNoneMatch: '*'`, which R2 and MinIO honour) and use it in the CLI.
- On 412, `head` the object: if its `metadata.sha256` and size match, continue; otherwise refuse.

**F4 — Low: activation and rollback do not check that the object still exists.** `db.activate` runs without a `head(key)`
(`detector-register.ts:359-361`). The dry run never touches the bucket, so a wrong private token is first found at `--yes`.
*Fix:*
- In both the dry run and the apply, `head(key)` the object. For an existing row, require the stored sha256 and size
  before activating. For a new version, report "object absent".
- This also validates the token without writing anything.

**F5 — Info: the presigned URL discloses the R2 account endpoint, the bucket name and the private key id** (in
`X-Amz-Credential`). This is inherent to SigV4, and the secret is never exposed. Part D must not log the URL on the
phone.

**F6 — Info: the wrapper's `$` refusal regex** (`detector-register.sh:97`) misses `export KEY=…` and indented lines,
which compose's dotenv parser accepts.
*Fix:* use `^[[:space:]]*(export[[:space:]]+)?(DATABASE_URL|S3_[A-Z_]+)=.*[$]`.

**F7 — Info: `runId` and `trainingExport` allow Unicode bidi and format characters** (`detector-register.ts:84`). These
values are printed to the operator's terminal and stored in the DB.
*Fix:* restrict them to printable ASCII, like the labels.

**F8 — Info:** the public `/health` reports whether private storage is `on` or `off`. This discloses little and is
acceptable. Also, the per-IP throttle means team members behind one NAT share 10 calls an hour. That is a functional
limit, not a security one.
