# M9-1a Part 1b — review of the fix round (2026-10-30)

Scope: the code from [the fix round](M9-1a-1b-review-fixes.md): `make_model_bundle.py` and its test, `per-user-throttle.ts`, the conditional put, and the CLI's head, compare and rollback logic.

**Verdict: CHANGES REQUESTED.** There is one major finding (1), and it is a small fix. Everything else is minor or a nit.

## Verified
- **Protobuf field numbers.** They match Apple's `Model.proto`: `Model.description` = 2, `ModelDescription.metadata` = 100, `Metadata.userDefined` = 100, and map entries use key 1 and value 2. The varint reader stops at 10 bytes, and length-delimited fields are bounds-checked.
- **Real model.** The tool reproduces the archive sha256 `29cb4722…e3f8b3` (16,598,384 bytes) into `scratchpad/review-bundle`.
  - Its `model.json` is identical to the earlier run's.
  - Node `sha256(JSON.stringify(labels))` gives `08c9d6eb…0c18c`, the same value as the sidecar, `export_coreml.py` (`json.dumps(..., separators=(',',':'))`) and the CLI.
  - `aa list` shows the expected D/F tree.
- **Subprocess safety.** `aa` runs from an argument list with no shell and stdin from `/dev/null`. The version string is never an `aa` argument, and the output path follows `-o`.
- **Guard order.** The per-user guard is a route guard, so it runs after the global Throttler, JwtAuth, Roles and Tenant guards. A 401 or 403 does not use up the per-account budget. `skipIf` is honoured.
- **CLI logic.** The head/compare logic, the re-check when a conditional put returns 412, the read-back before insert, and the rollback refusal when the object is missing or different are all correct.
- **Tests run.** Python unittest 6/6. Unit tests `detector-register.spec.ts` and `private-storage.service.spec.ts` 26/26. e2e `detector-model-throttle.e2e.ts` 2/2 on `keyif_m9_e2e`, Redis 12.

## Findings

1. **Major: per-account counters stop decaying.** `apps/api/src/rate-limit/per-user-throttle.ts:29-30`
   - **Cause.** The guard writes to the shared in-memory `ThrottlerStorageService` under the throttler name `'default'`. In `@nestjs/throttler` 6.5.0, when any blocked key's block expires, `resetBlockdRequest` calls `clearExpirationTimes(throttlerName)`. That cancels the decrement timers of every key with that name. Hit counts only fall through those timers, so all other counters never go down.
   - **Reproduced.** Script: `scratchpad/thr.js`. Key B had 3 hits. Key A's block expired. After B's ttl had passed, B still had 3 hits.
   - **Effect.** Once any account's block expires, every other account gets 20 calls in total, not 20 per hour, and then a 1-hour block. The global per-address throttler (same name) is also caught up. The phone treats a 429 as a network error, so this fails safe, but it defeats code finding 2.
   - **Fix.** Use a fixed-window counter that does not depend on these timers. One option is Redis `INCR` plus `PEXPIRE` on first hit, which is also shared across replicas. The other is a small `Map` of `{count, windowEnd}`. Either way, give it its own name or prefix. Add a fake-timer unit test: block and unblock A, then B's count decays.
2. **Minor: rate-limit headers overwrite each other.** `per-user-throttle.ts:30`. Because both guards use the same name, the per-account guard overwrites the global guard's `X-RateLimit-*` and `Retry-After` headers. A distinct name gives suffixed headers. Update the e2e assertion (`x-ratelimit-limit`) to match.
3. **Minor: Python `$` accepts a trailing newline.** `make_model_bundle.py:34-37`. In Python, `$` also matches before a trailing `\n`. So `VERSION`, `PRINTABLE` and `LABEL` accept `"abc\n"`. Examples: `--version 'm1\n'` writes a file named `m1\n.aar`, and a `run_id` ending in `\n` passes F7. The CLI's JavaScript regexes reject both, so this fails closed. Fix: use `.fullmatch()` or end the patterns with `\Z`.
4. **Nit: fixed-width fields are not bounds-checked.** `make_model_bundle.py:73-74`. Wire types 1 and 5 slice without checking the length, so a truncated buffer gives a short value silently. Add the same `pos + n > len(buf)` check that wire type 2 has.
5. **Nit: the sidecar write is not exclusive.** `make_model_bundle.py:220-243`. The `exists()` check runs before the write, which leaves a race window. `write_text` can overwrite. If the sidecar write fails, the `.aar` stays behind. Fix: open with `open(path, 'x')`, and remove the archive if writing the sidecar fails.
6. **Nit: `epoch` parsing is loose.** `make_model_bundle.py:168`. `int()` accepts `' 150'`, `'+150'` and `'1_50'`. Check against `^[0-9]+\Z` first.
7. **Nit: the hash check trusts the writer.** `detector-register.ts:332`. `isArchive` trusts the `x-amz-meta-sha256` value that the writer set, so it is not a server-verified hash. This is acceptable with a single trusted writer. Optionally send `ChecksumSHA256` so the store checks the bytes; confirm R2 support first. A `409 ConditionalRequestConflict` from a concurrent conditional put is not mapped to `PrivateObjectExistsError`; it fails, and a rerun is safe.

## Good work
- The tool reads labels, the class-order digest, the run and the epoch from the model's own metadata. It does not trust the sidecar inputs on their own.
- The checks after archiving (`aa list` for the first entry, entry types, path segments and entry count) are thorough.
- The CLI explains each refusal clearly, and every failure leaves a safe rerun path.
