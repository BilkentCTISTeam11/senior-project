# M9-1a Part 1b — review fixes (2026-10-30)

Reviews:
- [code/API](M9-1a-1b-code-review.md): CHANGES REQUESTED, majors 1–2, minors 3–8, nits 9–12;
- [security](M9-1a-1b-security-review.md): APPROVE, F1–F8 (F1 and F2 are deploy gates).

The orchestrator decided the two majors: write the sidecar tool now, and throttle per account.

| Finding | Fix |
|---|---|
| Code 1: the sidecar tool is missing | New `ml/detector-train/tools/make_model_bundle.py` (Mac, stdlib only). It reads `labels`, `class_order_sha256`, `run_id` and `epoch` from the model's own `user_defined_metadata`, using a minimal protobuf reader of `Data/com.apple.CoreML/model.mlmodel`. It requires them to agree with `labels.json` and `parity.json`. It refuses links, devices and `.DS_Store` files, and enforces the phone caps (200 entries, 64 MB per file, 128 MB in total, 64 MB archive). It runs `aa archive -d <parent> -subdir RenodaDetector.mlpackage -include-type df -exclude-field uid,gid,mod,flg,mtm,btm,ctm,xat,acl`, then checks with `aa list` that the first entry is `RenodaDetector.mlpackage` and that every entry is D/F under it. It writes `<version>.aar` and `model.json` (adds `bytes`, which the CLI now checks) and never overwrites. Test: `ml/detector-train/tests/test_make_model_bundle.py` (unittest, fake package). Spec §5 and the deploy runbook name the tool. |
| Code 2: 10/h per IP throttles the team | New `src/rate-limit/per-user-throttle.ts`: `@ThrottlePerUser(20, 1 h)` is a route guard. It runs after JwtAuthGuard and keys on `user:<id>` (falling back to `ip:<addr>`). It honours `skipIf` and sends `Cache-Control: no-store` on 429. The global per-address budget for the route is 120/h. Spec §5 is updated, and spec §6.5 now says: reuse the last answer for 10 min; a 429 behaves like a network error (cache kept, capture never blocked); a stale link is refreshed before any download. The throttle e2e checks that the 21st call of one account gets 429 with `no-store` and `Retry-After`, while a second account on the same address still has 19 calls left. |
| Code 3: `expiresAt` up to 1 s late | The service signs at a whole second (`signingDate`), so `expiresAt` = `X-Amz-Date` + 300 s exactly. The e2e asserts equality; a unit test asserts that the signing date becomes `X-Amz-Date`. |
| Code 4, security F4: the dry run never touches the bucket; health is config only | The dry run and the apply both `head(key)` (read-only) and print `present`/`absent`. Docs step 3 says health `on` means *configured*; the dry run proves reachability. |
| Code 5: `ensureBucket()` in production | The CLI calls `ensureBucket` only outside production. `PrivateStorageService.onModuleInit` makes no bucket-level call in production; the unit test asserts no request is sent. |
| Code 6, security F4: rollback without checking the object | Re-activation requires the stored object's size and `sha256` metadata to match the row; otherwise it refuses (`cannot be activated`). A unit test covers a missing and a different object. |
| Code 7: worker blanking overstated | `.env.production.example`, the compose comment and `deploy-ai-server.md` call it defence in depth, not a boundary (the worker mounts `docker.sock`). |
| Code 8: upload succeeds, insert fails | The error now says the object is stored but no row was written, and that rerunning is safe (it reuses the object). A unit test checks this, then reruns. |
| Code 9: `bytes` typed `number` | `type: 'integer'`; openapi and api-client are regenerated. |
| Code 10: no `Cache-Control` on 429 | The per-account guard sets `no-store` before throwing (e2e asserted). |
| Code 11: port 3000 in the docs, Dockerfile comment | The health command uses `process.env.API_PORT\|\|3000`. The `api.Dockerfile` header names `dist/scripts/detector-register.js`. |
| Code 12: no suspended or deleted case | New e2e: suspended → 403 `ACCOUNT_SUSPENDED`; a passed suspension end → served again; deleted → 401 `TOKEN_INVALID` (JwtAuthGuard refuses first; the service re-checks as well). |
| Security F1: the Admin asset token reaches `renoda-private` | `deploy-ai-server.md` §1 step 3 makes it mandatory that the asset token is Object Read & Write on `renoda-demo` only, with the CORS rule added by hand. Detector step 3 adds a mandatory proof: `aws s3api head-bucket --bucket renoda-private` with the asset credentials, through the `backup` image, must fail with 403, and the result is recorded. `deploy.md` repeats the rule. |
| Security F2: `migrate` and `backup` receive the private secret | The three `S3_PRIVATE_*` values are blanked in `migrate` and `backup`, as in `worker`; checked with `docker compose config`. The `.env.production.example` comment names all three services. |
| Security F3: unconditional put | `PrivateStorageService.put(..., { ifNoneMatch: true })` sends `If-None-Match: *` and maps a 412 to `PrivateObjectExistsError`. On that error the CLI `head`s the object and continues only when its size and sha256 match. An object left by an earlier run is reused only when it is this archive, and refused otherwise. **The local RustFS honours it**: the e2e probe shows the second conditional put is refused and the first object is unchanged. |
| Security F5 (info) | No change. Part 2 must not log the presigned URL on the phone (noted for Part 2). |
| Security F6: the wrapper's `$` regex | Now `^[[:space:]]*(export[[:space:]]+)?(DATABASE_URL\|S3_[A-Z_]+)[[:space:]]*=.*[$]`; tested on `export` and indented lines. `catalog-import.sh` has the same old pattern; it is not changed here (out of scope). |
| Security F7: bidi/format characters in `runId` / `trainingExport` | Both are printable ASCII only (`^[\x20-\x7e]+$`), in the CLI and in the bundle tool. |
| Security F8 (info) | Accepted as is. |

## End-to-end proof with the real model (local only)
- Input: the copy in the session scratchpad (`m9-model/`: `RenodaDetector.mlpackage`, `labels.json`, `parity.json`).
  Nothing is in git.
- `make_model_bundle.py --version m9-yolox-s-e150` produced a 16,598,384-byte archive with sha256 `29cb4722…e3f8b3`.
  - The archive is deterministic: a second run gives the same sha.
  - `aa extract` gives a tree identical to the source (`diff -r`).
  - `classOrderSha256` = `08c9d6eb…0c18c`, which matches the bundled `.mlmodelc` metadata.
  - 61 labels, run `yolox-second-2026-10-all-full`, epoch 150.
- `detector-register` dry run against `keyif_m9` / `keyif-m9-private`: object absent, planned upload and insert, nothing written.
- `--yes --activate`:
  - the row `m9-yolox-s-e150` is active, `INTERNAL_TEST_ONLY`;
  - the object read back with the same sha256;
  - the bucket has no policy;
  - an unsigned GET returns 403.
- The dev API (3500) serves it once `S3_PRIVATE_BUCKET=keyif-m9-private` is in `apps/api/.env`. That setting has not been added yet.

## Checks after the fixes
- api, api-client, web and mobile typecheck pass. eslint `--max-warnings 0` passes on the touched TS files. `git diff --check` is clean.
- API unit: 54 files, 619/619.
- API e2e (`keyif_m9_e2e`, Redis 12, bucket `keyif-m9-e2e-private`):
  - covered: `detector-model`, `detector-model-throttle`, `admin-users`, `capture`, `rooms` and `captured-detector`;
  - result: 6 files, 90/90;
  - afterwards `detector_models` has 0 rows.
- Python: `python3 -I -m unittest discover -s ml/detector-train/tests -p 'test_make_model_bundle.py'`: 6/6 OK. ruff is not
  installed here.
- `shellcheck infra/detector-register.sh`: clean.
- `docker compose ... --profile ops config`: valid. `S3_PRIVATE_*` reach only `api` and `detector-register`.
- Not run: `test:migration-chain`. It creates scratch `chain_*` databases outside the allowed list; CI runs it.

## Fix-review round (2026-10-30)

Review: [M9-1a-1b-fix-review.md](M9-1a-1b-fix-review.md), CHANGES REQUESTED (major 1, minors 2–3, nits 4–7).

| Finding | Fix |
|---|---|
| 1 (major): the per-account guard shared `@nestjs/throttler`'s in-memory storage under `default`. In 6.5.0 an expiring block cancels the decay timers of every key with that name. | `per-user-throttle.ts` no longer touches that storage. `PerUserRateCounter` is its own fixed-window counter: an in-process `Map` of `{count, resetAt}` with a lazy sweep of expired windows at most once a minute, one instance per application (a `RateLimitModule` provider, now `@Global`). The API has no injectable Redis client (Redis is only BullMQ's connection), so Redis `INCR` was not used; the API runs one replica. `PerUserThrottlerGuard` is a plain `CanActivate`. It keeps `RATE_LIMIT_ENABLED` (off outside production only) and the 429 with `Retry-After` and `Cache-Control: no-store`. New fake-timer unit tests: key A blocks and its window expires without touching key B; B's count resets after its own window; refused hits do not extend a window; the sweep works; the guard sets headers, refuses, skips. **Pre-existing, out of scope:** the global per-IP `ThrottlerGuard` uses the same library storage and has the same behaviour (an expiring block anywhere stops the decay of other `default` counters until their own windows end). |
| 2 (minor): headers overwrite each other | The per-account guard sends `X-RateLimit-Limit-Account`, `X-RateLimit-Remaining-Account` and `X-RateLimit-Reset-Account`. The global `X-RateLimit-*` stay as they are. The throttle e2e asserts both sets (20/19 for the account, 120/98 for the address) and the 429 body code `RATE_LIMITED`. |
| 3 (minor): Python `$` accepts a trailing newline | `VERSION`, `PRINTABLE`, `LABEL` and `SHA256` are used only with `fullmatch()`. Tests cover `--version 'm42\n'`, a `--training-export` and a `run_id` ending in `\n`, and a label with `\n`. |
| 4 (nit): fixed-width protobuf fields | Wire types 1 and 5 are bounds-checked like type 2; tested with truncated buffers. |
| 5 (nit): the sidecar write is not exclusive | `model.json` is opened with mode `'x'`; if writing it fails, the archive is removed (tested with a failing `open`). |
| 6 (nit): loose `epoch` | Digits only (`[0-9]{1,9}`) before `int()`; tested with `' 42'`, `'+42'` and `'4_2'`. |
| 7 (nit): writer-trusted hash; 409 | `isArchive` keeps the writer's `sha256` metadata, with a one-line comment (single trusted writer; no `ChecksumSHA256`). A `409 ConditionalRequestConflict` on a conditional put now maps to `PrivateObjectExistsError` like 412, so the CLI re-reads the object (unit tested). |

### Checks after the fix-review round
- api typecheck passes. eslint `--max-warnings 0` passes on the touched TS files. `git diff --check` is clean. The api-client is unchanged in this round.
- API unit: 55 files, 625/625 (new `per-user-throttle.spec.ts`: 6 tests).
- API e2e (`keyif_m9_e2e`, Redis 12, bucket `keyif-m9-e2e-private`):
  - covered: `detector-model`, `detector-model-throttle`, `admin-users`, `capture`, `rooms` and `captured-detector`;
  - result: 6 files, 90/90;
  - afterwards `detector_models` has 0 rows.
- Python `test_make_model_bundle.py`: 8/8 OK.
