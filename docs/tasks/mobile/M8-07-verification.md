# M8-07 — Consent text version verification

Verified 2026-10-11 in `~/projects/keyif-mobile-m8`, branch `feature/mobile-m8`.
PART 1 (API) and PART 2 (mobile) are complete. The task's **Architect review** controls the implementation.
The interrupted API changes were reviewed and retained; the API client was regenerated and the mobile changes completed.
The API Tester / Privacy Engineer fixes in `M8-07-review-fixes.md` have also been applied and all listed checks rerun. No commit was made.

## Behaviour

- The additive migration `20261011120000_consent_text_version` adds nullable `user_consents.text_version`, without backfill. Its timestamp follows all existing migrations.
- The shipped API requirement is 2, provided through the `CAPTURE_CONSENT_REQUIRED_VERSION` DI token. A null legacy row and a missing request version both mean **2**. No production environment override exists.
- Capture accepts any active current CAPTURE row. Without one, it returns REQUIRED unless `consent: true`; an effective version below the requirement returns OUTDATED. Both errors expose `{ code, message, details: { requiredVersion } }`. `consentVersion` accepts integers 1–1000 and rejects string coercion.
- Successful re-consent creates a new row in the room transaction and preserves older active rows. Consent checks still precede quota/geometry processing. Withdrawal still withdraws every active CAPTURE row.
- `/users/me` returns nullable integer `consents[].textVersion` and `consentRequirements.CAPTURE`, with consent history ordered newest first. OpenAPI and generated client types match.
- The mobile displayed text version is 2, beside the TR/EN locale imports in `src/i18n/index.ts`, with a comment to bump it for substantive consent-copy changes. Consent body copy itself is unchanged.
- `hasActiveCaptureConsent` governs Settings withdrawal and saved scan hints. `hasCurrentCaptureConsent` governs capture, using fixed legacy version 2. `captureConsentRequiredVersion` reads the API requirement and falls back to the displayed text version when an older API omits it. The old `hasCaptureConsent` helper and every caller were replaced.
- Active outdated consent shows the localized re-consent banner and checkbox. Under the banner, published `capture.consentChanges.v{n}` keys produce one bullet per version after the newest active grant (null → 2), up to the displayed version. No v2 change key exists today, so no additional bullet appears at release version 2. A fresh user retains the existing flow. Grants send `consent: true, consentVersion: 2`; saves using existing consent do not add a grant.
- A requirement above the displayed version blocks native and sample scanning, even if an existing row is current. OUTDATED checks numeric `ApiError.details.requiredVersion` against the displayed version, blocks saving immediately when newer text is required, and invalidates/refetches `me` without navigating. Review preserves geometry, metadata, hints, name and raw-scan reference. Capture and remounted review also check the refreshed requirement, so a second visit cannot re-post. REQUIRED retains the refresh-and-return-to-consent flow and also blocks Start if the refetch reveals a higher requirement.
- Settings uses the newest **active** grant for a locale-formatted date inside the consent ListRow subtitle and accessible label, so the date is announced with the row. It displays the update-app notice when the requirement exceeds the displayed text version; otherwise it shows the next-scan confirmation note when outdated. Withdrawal remains available. `ListRow` gained an optional wrapping subtitle for this purpose. The purge hook is unchanged: active outdated consent does not trigger a withdrawal purge. Existing hints stay visible with active outdated consent.

## PART 1 — API checks

| Check | Result | Evidence |
| --- | --- | --- |
| Prisma client generation | Pass | `pnpm --filter @keyif/api prisma:generate` |
| Shared package build | Pass | `pnpm --filter './packages/*' build` (existing build scripts; no install) |
| API ESLint | Pass, zero warnings | `/tmp/keyif-m8-07-api-lint.log` |
| API typecheck | Pass | `/tmp/keyif-m8-07-api-typecheck.log` |
| Whole isolated API e2e | **23 files, 199 tests passed** | `/tmp/keyif-m8-07-api-e2e.log` |
| API client check | Expected exit 1 from its final uncommitted-diff check; export/generation succeeded | `/tmp/keyif-m8-07-api-client-check.log`, `/tmp/keyif-m8-07-api-client-check-repeat.log` |
| Repeat client generation | Identical SHA-256 hashes | `/tmp/keyif-m8-07-client-before.sha`, `/tmp/keyif-m8-07-client-after.sha` |

The first API typecheck found missing built `@keyif/jobs` declarations; building the existing shared packages resolved it. No dependency or lockfile changes were needed.

The full API run followed `docs/ops/mobile.md` using `/tmp/keyif-m8-07-api-e2e.cjs`. It loaded the local environment without printing credentials, replaced the database path with **keyif_mobile_e2e**, set **redis://localhost:6379/5**, and asserted both values before any database operation. It recreated only that e2e database, ran `prisma migrate deploy` and seed there, then ran the suite with a temporary worker. Worker scratch files used `/tmp/keyif-m8-07-worker-tmp`, its log is `/tmp/keyif-m8-07-worker.log`, and its process group stopped in the harness's `finally` block. The harness exited 0; the latest rerun logged temporary worker PID 90205 and confirmed its shutdown before exit. No dev-database migration was run.

E2e additionally proves `consentVersion: 5` at requirement 2 stores `textVersion: 5` without reducing it. It covers legacy null at requirement 2 (including alongside v1), no-version grants at requirement 2, v1 REQUIRED, v2 re-consent with history retained, explicit low-version OUTDATED, invalid DTO types/ranges, every-active-row withdrawal, response shape/order, REQUIRED/OUTDATED writing no row, geometry failure retaining the old v1 row with no new row, and requirement 3 through a test-only DI override. Existing entitlement/quota/geometry capture checks pass in the whole suite.

`api-client check` ends with `git diff --exit-code -- .`, so exit 1 is expected until the owner commits the regenerated files. The only client diff adds `consentVersion`, nullable `textVersion`, and the consent requirements response. Two complete export/generate runs from PART 1 produced identical files. Review fixes do not change DTOs or the generated client; its hashes are unchanged:

```text
fc6895fecaa5f7e194c103e1c570f7e18d4b2521c98253bda45947fd1414fba4  packages/api-client/openapi.json
2acca4ee0bbc938369a2708274a6a894f876eab05453366ad77fea4f988d3f66  packages/api-client/src/schema.d.ts
```

## PART 2 — Mobile checks

| Check | Result | Evidence |
| --- | --- | --- |
| Mobile ESLint | Pass, zero warnings | `/tmp/keyif-m8-07-mobile-lint.log` |
| Mobile typecheck | Pass | `/tmp/keyif-m8-07-mobile-typecheck.log` |
| Full mobile Jest | **59 suites, 883 tests passed, 1 existing todo** | `/tmp/keyif-m8-07-mobile-jest.log` |
| Expo export: iOS, Android, web | Pass | `/tmp/keyif-m8-07-export.log`, `/tmp/keyif-m8-07-export` |
| Whitespace check | Pass | `git diff --check` |

Commands:

```sh
pnpm --filter @keyif/api-client build
TMPDIR=/tmp/keyif-m8-07-tmp pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
TMPDIR=/tmp/keyif-m8-07-tmp pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m8-07-tmp pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m8-07-jest-cache
CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 \
  LOG_EVENTS=/tmp/keyif-m8-07-export-events.log \
  __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m8-07-expo-home \
  TMPDIR=/tmp/keyif-m8-07-tmp \
  pnpm --filter @keyif/mobile exec expo export --platform all --output-dir /tmp/keyif-m8-07-export
```

Jest verifies both helpers, fixed null legacy mapping, outdated/withdrawn/other-type rows, mixed history, missing requirements fallback, TR/EN re-consent and update-error messages, reusing review data for re-consent, the versioned save payload, update blocking with no/outdated/current consent, OUTDATED refetching requirements while retaining review with no route or retry (including capture and review revisits), REQUIRED learning a higher requirement, continuing existing review without a fresh checkbox tick staying disabled, locale dates skipping newer withdrawn rows and included in the row accessibility label, Settings choosing the update notice, outdated withdrawal, purge behavior and hint visibility. A test-only displayed version 3 and temporary v2/v3/v4 resources verify change-bullet ordering and range, legacy null mapping, newest-active selection and missing-key omission; all mocks/resources are restored and the shipped constant stays 2. The existing exact payload allowlist adds **only `consentVersion`**; the raw-data denylist still passes for both capture contract versions.

Expo batch export compiled all three platforms without starting a listening dev server. It emitted NO_COLOR/FORCE_COLOR warnings. `apps/mobile/.expo` remains absent; no symlink or `.gitignore` edit was made. No dependencies were installed and no long-running server was started.

Browser e2e was not run: process paths show existing Expo PID 73386 and Vite PID 16124 serve `~/projects/keyif-mobile`, not this worktree. No physical-device, browser-layout or screen-reader verification is claimed.

## Accepted review observations

- Concurrent first grants can create two active consent rows. This is harmless for consent validity; withdrawal clears every active row. No concurrency constraint or deduplication change was requested or added.
- `RoomsModule` imports `UsersModule` to obtain the required-version token. A small dedicated `ConsentModule` can be introduced later; this review keeps the existing module arrangement.

## Owner migration and release order — NOT RUN

From the repository root, replace `<dev-password>` with the local database password and run this **owner-only** dev migration command:

```sh
DATABASE_URL='postgresql://keyif:<dev-password>@localhost:5432/keyif_mobile' \
  pnpm --filter @keyif/api exec prisma migrate deploy
```

Do **not** use `prisma migrate dev` or `pnpm db:migrate`: PR #18 edits an applied migration, so `migrate dev` would detect drift and could offer a destructive reset. This task only wrote the new additive migration and deployed it to the isolated e2e database; the owner must apply it to dev.

Deploy the migration and new API **before** releasing mobile builds that send `consentVersion`; older APIs use `forbidNonWhitelisted` and reject the new key. Existing mobile builds continue to work with the new API at requirement 2 because omitted versions count as 2. M8-08 must raise the API requirement and displayed consent text version to 3 together with the substantive average-colour consent line; legacy/null and v2 users will then re-consent once.
