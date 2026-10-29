# M8-05 verification

Implemented on `feature/mobile-m8` on 2026-10-12, with M8-03 (`b377250`) in the branch history. Both review sections at the end of the task override its body. Existing partial M8-05 edits were preserved and completed. Changes remain uncommitted.

## Contract and capture behavior

- Schema version stays 1. Legacy captured objects parse unchanged. Optional `rawCategory` (1–40 characters), `anchor` and `source` round-trip through JSON. **No attributes field exists in the schema, DTO or capture payload.** Attributes remain sanitized local metadata and local summaries. Confidence, story, sourceId, openingEdited and meta remain excluded from requests.
- Normalization produces a canonical `category`, lowercased/trimmed `rawCategory` and `source: ROOMPLAN`. It does **not** store a derived anchor. The exact per-object request keys are `category, rawCategory, width, depth, height, position, rotationY, visible, userCorrected, source`.
- `toCaptureKey` normalizes input and resolves keys, aliases and dotted future keys before falling back to the legacy RoomPlan mapping. `washerdryer` maps to `appliances.washing_machine`. Presence of `rawCategory` marks canonical data: bare `storage` and `unknown` cannot be reclassified by stale RoomPlan attributes. Legacy storage without that marker can still use its local attributes. Registry lookup uses a Map; all 178 keys fit the 40-character DTO limit.
- `effectiveAnchor` derives the registry default only when an explicit anchor is absent, with FLOOR as its final fallback. A sanitized swivel chair becomes `office.chair` and derives FLOOR on read. Review and summary display canonical TR/EN names; unknown new items use the translated unknown name when rawCategory is `unknown`, and otherwise fall back to their raw label. Summary attributes retain their existing count/category alignment guard, but new-record names ignore them. Flow and visibility edits preserve object counts and fields.
- DTO enum values come from `AnchorTypeSchema.options` and `CapturedObjectSourceSchema.options`. Raw category bypasses implicit conversion, so numeric/null input is rejected. With rawCategory present, category is trimmed/lowercased and accepts any well-formed key of up to three segments and 40 characters, including unknown roots. Invalid syntax is rejected with `VALIDATION_FAILED`. Legacy category strings without rawCategory are stored unchanged. The final rule supersedes the original registry-resolvability check.
- The existing object spreads in `rooms.service.ts` already preserve the new fields at creation and polygon shifting, so no service change was needed. API e2e checks legacy exact preservation and capture → PATCH name/polygon → GET → stored JSON equality, including shifted positions and optional explicit anchor.

**Never tighten these limits.** Existing captured-category strings and geometry bounds in the frozen v1 zod contract remain unchanged. New rawCategory constraints agree between DTO and zod; enum values have one source of truth. Historical rooms are re-parsed in room reads/updates and design evaluation, so tightening stored-document limits can break existing rooms. No Prisma migration was added.

## Obstacle behavior

One exported predicate filters captured boxes before overlap, clearance neighbours and walkway checks:

```ts
visible && position.y < 1.0
  && (effectiveAnchor(object) === 'FLOOR' || position.y <= 0.15)
```

The thresholds are exported as `CAPTURED_OBSTACLE_MAX_BOTTOM` and `CAPTURED_FLOOR_TOUCH`. Elevated WALL TVs, CEILING lamps and SURFACE vases stop blocking those checks. Legacy `television` boxes above 0.15 m no longer count, while a TV unit on the floor still counts. Floor-touching legacy sinks and stoves remain obstacles despite their SURFACE defaults; any anchor at or below 0.15 m counts when below the 1.0 m cutoff. Invisible boxes and FLOOR boxes at or above 1.0 m do not count. Tests exercise both boundaries and all three validation consumers.

## Executed verification

Built scene-schema first, then scene-engine, before consumers. Rebuilt the API client after generation. All temporary logs, caches, worker files and exports use `/tmp/keyif-m8-05-*` paths.

| Check | Result | Log suffix under `/tmp/keyif-m8-05-` |
| --- | --- | --- |
| Scene-schema build, typecheck, tests | Pass; 5 files, 93 tests | `schema-build.log`, `schema-typecheck.log`, `schema-test.log` |
| Scene-engine build, typecheck, tests | Pass; 11 files, 114 tests | `engine-build.log`, `engine-typecheck.log`, `engine-test.log` |
| API lint and typecheck | Pass | `api-lint.log`, `api-typecheck.log` |
| Full isolated API e2e | Pass; 23 files, 202 tests | `api-e2e.log` |
| API-client check | Export/generation pass; exit 1 solely for expected uncommitted generated diff | `api-client-check.log` |
| Repeat OpenAPI/client generation | Pass; both SHA-256 hashes unchanged | `client-before.sha`, `client-after.sha` |
| Mobile lint and typecheck | Pass | `mobile-lint.log`, `mobile-typecheck.log` |
| Full mobile Jest | Pass; 60 suites, 904 tests, 1 existing todo | `jest.log` |
| Expo export: iOS, Android, web | Pass; output `/tmp/keyif-m8-05-export` | `export.log` |
| Web typecheck and requested editor tests | Pass; 3 files, 34 tests | `web-typecheck.log`, `web-test.log` |
| Root lint, typecheck and tests | Pass; nonmobile 448 tests, mobile 904; 2 existing worker skips and 1 mobile todo | `root-lint.log`, `root-typecheck.log`, `root-test.log` |
| Expo Doctor | 20/21 checks pass; existing patch-version drift below | `expo-doctor.log` |
| `git diff --check` | Pass | No whitespace errors |

The regenerated client adds only optional rawCategory, anchor and source to CapturedObjectInputDto; attributes are absent. `api-client check` compares against HEAD and therefore cannot exit zero until the authorized generated changes are committed. A second export/generation was byte-identical.

Expo Doctor's final online run reports these existing mismatches: expo 57.0.26 vs ~57.0.27, expo-constants 57.0.20 vs ~57.0.21, expo-linking 57.0.11 vs ~57.0.12, expo-router 57.0.24 vs ~57.0.25. No dependency or exclusion changes were made. The initial sandboxed Doctor attempt could not fetch its remote checks; the retry completed them. Jest emits an existing messaging `act` warning; exports emit NO_COLOR/FORCE_COLOR warnings. All relevant tests and bundles passed.

The editor tests cover captured-box rendering, DimensionsTab and store behavior, including preservation of taxonomy fields through load, scene edits/undo/redo and room updates. Web production code is unchanged. API persistence supplies the save/read coverage. Existing mobile golden counts, geometry and hint expectations pass; additional tests check the exact storage domain, canonical/legacy naming and privacy allow-list.

## Isolation and commands

Only `keyif_mobile_e2e` was recreated, migrated with existing migrations and seeded. Every database-consuming e2e/worker command explicitly used:

```sh
DATABASE_URL=postgresql://keyif:keyif@localhost:5432/keyif_mobile_e2e
REDIS_URL=redis://localhost:6379/5
```

Setup used `docker exec keyif-postgres-1 psql -U keyif -d postgres` with DROP/CREATE targeting **only keyif_mobile_e2e**, followed by `pnpm --filter @keyif/api exec prisma migrate deploy` and `pnpm --filter @keyif/api seed` under those variables. The temporary worker ran `pnpm exec tsx src/main.ts` from apps/worker with `WORKER_TMP_DIR=/tmp/keyif-m8-05-worker-tmp` and `TMPDIR=/tmp/keyif-m8-05-tmp`. The whole suite ran `pnpm --filter @keyif/api test:e2e` under the same isolated variables. The worker was stopped with SIGINT afterward and its PID was confirmed absent. Sandbox connection/IPC failures were retried with approval and the same isolated targets.

No standalone API, web or Metro server was started; only the authorized e2e harness used ephemeral test listeners and its temporary queue worker. No dev database (`keyif_mobile`) was read or written by verification commands. Existing infrastructure/dev processes were left running.

Offline export command:

```sh
CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 \
  LOG_EVENTS=/tmp/keyif-m8-05-export-events.log \
  __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m8-05-expo-home \
  TMPDIR=/tmp/keyif-m8-05-tmp \
  pnpm --filter @keyif/mobile exec expo export --platform all \
  --output-dir /tmp/keyif-m8-05-export
```

This compiles bundles without a listening Metro server. `apps/mobile/.expo` remains absent; no symlink or .gitignore edit was made. No dependencies, native files or Prisma migrations changed. Browser e2e was not run because the existing servers do not serve this worktree. No device verification is claimed. No commit was created; git status was printed.

## Release and follow-up

**Deploy the API before a mobile build sending these fields.** Older API DTOs use forbidNonWhitelisted and reject rawCategory/source. Old mobile builds can still submit legacy labels, but show dotted categories raw when reading new captures.

M8-06 must ignore or clear RoomPlan attributes when a user retypes an item. The canonical key wins over stale scan details. M8-08 raises consent to v3 and must name **item types, details and colours** before sending colours or optional attributes. Consent text is unchanged here; the QA status records both follow-ups.

## Review fixes

Applied every item in [M8-05-review-fixes.md](M8-05-review-fixes.md) to the same uncommitted change on 2026-10-12. The results below supersede the initial verification for the affected checks.

1. New-record keys are validated by `/^[a-z0-9_]+(\.[a-z0-9_]+){0,2}$/` and the existing 40-character bound. Registry membership is not required: `foo.bar` is saved, survives GET, and resolves to `unknown` on read. E2e also accepts a 40-character future root and rejects `Foo Bar!`, `a..b`, `a.b.c.d` and 41-character input.
2. Category is trimmed/lowercased before validation only when rawCategory is present. E2e verifies `' SEATING.SOFA '` becomes `seating.sofa` and legacy `' Sofa Label! '` retains its exact string. Once this API version is deployed, a newer app's new taxonomy root does not require another API deployment. The initial API-first release requirement for rawCategory/source still applies.
3. Legacy base mappings now pass through resolveCaptureKey. effectiveAnchor uses optional lookup and a FLOOR fallback rather than a non-null assertion. Schema tests cover all 25 possible base-mapping outputs across legacy labels and attribute branches, requiring an exact live, non-deprecated registry entry; missing/future categories safely derive FLOOR.
4. A new unknown/unknown record displays `Bilinmeyen eşya` in TR and `Unknown item` in EN. A different raw label still supplies the fallback. Both helpers and both rendered screens test this behavior in both languages.
5. The obstacle predicate tests floor-touching elevation before calling effectiveAnchor, preserving all overlap, clearance and walkway behavior while avoiding a taxonomy lookup for floor-touching objects.
6. Both screens use the shared captureLocale() helper next to captureCategoryName. Locale tests and the existing TR/EN screen tests pass.
7. Removed double blank lines before the new test blocks, including the requested validation and capture-flow blocks. No edits were made to M8-qa-status.md during review fixes; its SHA-256 hash matches the review-start snapshot.

| Re-run check | Final result | Log under `/tmp/keyif-m8-05-review-` |
| --- | --- | --- |
| Scene-schema build, typecheck, tests | Pass; 5 files, 94 tests | `schema-build.log`, `schema-typecheck.log`, `schema-test.log` |
| Scene-engine build, typecheck, tests | Pass; 11 files, 114 tests | `engine-build.log`, `engine-typecheck.log`, `engine-test.log` |
| API lint and typecheck | Pass | `api-lint.log`, `api-typecheck.log` |
| Whole isolated API e2e suite | Pass; 23 files, 203 tests | `api-e2e.log` |
| API-client check | Export/generation pass; expected exit 1 for the uncommitted generated diff | `api-client-check.log` |
| Repeat OpenAPI/client generation | Pass; byte-identical SHA-256 hashes | `client-before.sha`, `client-after.sha` |
| Mobile ESLint and typecheck | Pass | `mobile-lint.log`, `mobile-typecheck.log` |
| Full mobile Jest | Pass; 60 suites, 906 tests, 1 existing todo | `jest.log` |
| Web typecheck and the three requested editor test files | Pass; 34 tests | `web-typecheck.log`, `web-test.log` |
| git diff --check | Pass | No whitespace errors |

Shared packages were rebuilt before consumers. The e2e database was recreated and prepared using only keyif_mobile_e2e and Redis db 5, with the same explicit DATABASE_URL/REDIS_URL values documented above. The temporary worker used `/tmp/keyif-m8-05-review-worker-tmp`; the full suite used `/tmp/keyif-m8-05-review-api-e2e.log`. After the suite exited 0, the worker received SIGINT, logged shutdown, and PID 50931 was confirmed absent. No dev database or dev server was touched. No Metro or standalone server, native change, dependency change, Prisma migration, .expo symlink, .gitignore edit or commit was introduced. Git status was printed after the documentation update.

The web floor plan intentionally still draws every visible captured object, including ceiling lights and TVs; shared validation ignores non-obstacles. Editor feature work remains deferred. For new records, summary naming ignores summary attributes because the canonical key wins.

M8-06 must retain rawCategory on retype because it marks a record as new; ignore or clear stale RoomPlan attributes; clear any explicit anchor that is outside the new key's allowedAnchors; and compare keys only through toCaptureKey/resolveCaptureKey. These follow-up requirements are recorded here without changing M8-qa-status.md.
