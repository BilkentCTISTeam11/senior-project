# M8-07 — Capture consent text version and re-consent (G4)

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

Read first: [M8-00-plan.md](M8-00-plan.md), decision 10. Colours (M8-08) and detection (M8-09) send new kinds of
derived data. The CAPTURE consent therefore gets a **text version**, and users who accepted an older text accept the
new one once.

**Rules:**
- no dependencies;
- **API e2e only the isolated way** (DB `keyif_mobile_e2e`, Redis db 5, `docs/ops/mobile.md`);
- **never run migrations against the dev DB `keyif_mobile`**: write the migration file only; the owner applies it to
  dev;
- never start servers from this worktree;
- `/tmp/keyif-m8-07-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

## Today (verified)
- **Prisma:** `UserConsent { id, userId, type, grantedAt, withdrawnAt? }`, with no version (`schema.prisma`).
- **API:**
  - `rooms.service.ts` ≈ 131–144 (`createCapture`): looks for an active CAPTURE row (`withdrawnAt: null`). With no
    active row and `consent !== true` it returns 400 `CAPTURE_CONSENT_REQUIRED`; otherwise it creates the row inside
    the room transaction.
  - `room.dto.ts` ≈ 196: `consent?: boolean`.
  - `users.controller.ts` ≈ 58 / 104 / 121: `/users/me` returns `consents: { type, grantedAt, withdrawnAt }[]`.
  - `users.controller.ts` ≈ 138–148: withdraw sets `withdrawnAt` on every active row.
- **Mobile:**
  - `capture/flow.ts` `hasCaptureConsent` (any active row) is used by `capture.tsx`, `settings/index.tsx` and
    `rooms/[id]/scan-summary.tsx`.
  - `rawScans.ts` `usePurgeWithdrawnRoomScans` purges when a withdrawn row exists and no active one.
- The consent text lives in the app (`capture.consentBody`, TR/EN).

## Design
**Versions**
- **v1:** the M7-01a text.
- **v2:** the current text, M7-06b: the raw-scan line, "Renoda", "up to 14 days".
- **v3:** comes with M8-08, adding the average-colour line.

**Legacy rows** (`textVersion` null) are treated as **version 2**. Nobody re-consents when M8-07 ships; everyone does
once when M8-08 raises the required version to 3. This follows decision 10.

**Who owns which number**
- The API owns `CAPTURE_CONSENT_REQUIRED_VERSION` (2 in this task).
- The app owns `CAPTURE_CONSENT_TEXT_VERSION`: the version of the text it shows, 2 here.

**Validity**
- A consent is **current** when it is active and `(textVersion ?? 2) ≥ required`.
- The API checks current, not just active.

## What to build

### API
1. **Migration.** Add `textVersion Int? @map("text_version")` to `UserConsent`.
   - Migration `20261011…_consent_text_version`: `ALTER TABLE "user_consents" ADD COLUMN "text_version" INTEGER;`.
     Additive, nullable, no backfill.
   - Give it a timestamp after the newest existing migration on this branch.
2. **Constant.** `CAPTURE_CONSENT_REQUIRED_VERSION = 2` in one place in the API, e.g. `src/users/consent.ts`, with
   a helper `isCurrentConsent(row, required)` that maps null to 2.
3. **`POST /rooms/capture`.**
   - New optional body field `consentVersion?: number` (int, 1–1000). It is only meaningful with `consent: true`.
   - If there is no **current** consent:
     - `consent !== true` → 400 `CAPTURE_CONSENT_REQUIRED` with `requiredVersion` in the body;
     - `consent === true` and `consentVersion` missing or below required → 400 `CAPTURE_CONSENT_OUTDATED` with
       `requiredVersion` (an older app is showing older text);
     - otherwise create a **new** row `{ type: CAPTURE, textVersion: consentVersion }` in the same transaction.
   - Keep the old active rows: do not withdraw them, so the history stays and withdrawn-elsewhere purges do not
     fire.
   - Keep the check order and atomicity from M7-01a.
4. **`/users/me`.**
   - `consents[]` gains `textVersion: number | null`.
   - Add top-level `consentRequirements: { CAPTURE: number }`.
   - Regenerate `@keyif/api-client` (OpenAPI DTOs).
5. **Withdraw:** unchanged. It still withdraws every active row.

### Mobile
6. **Constant.** `CAPTURE_CONSENT_TEXT_VERSION = 2` next to the consent copy. Add a comment: bump it whenever
   `capture.consentBody` changes in substance.
7. **Two helpers** (`capture/flow.ts`):
   - `hasActiveCaptureConsent(consents)`: today's behaviour, for the Settings withdraw row and purges.
   - `hasCurrentCaptureConsent(consents, required)`: active with `(textVersion ?? 2) ≥ required`. `required` comes
     from `me.consentRequirements.CAPTURE`, falling back to the app constant if the field is missing on an older
     API.
   - Replace the uses:
     - `capture.tsx` → current;
     - `settings/index.tsx` withdraw row → active;
     - `scan-summary.tsx` hints visibility → active (hints are derived data the user already has).
8. **Capture screen (`capture.tsx`).**
   - When the user has an active but outdated consent, show the consent checkbox again, with a short banner above
     the text:
     - EN: "The room scan consent text has changed. Please read it and confirm again."
     - TR: "Oda tarama onay metni değişti. Lütfen oku ve yeniden onayla."
   - A fresh user sees today's flow.
   - Saving sends `consent: true, consentVersion: CAPTURE_CONSENT_TEXT_VERSION`.
9. **Error handling** (`flow.ts` `captureErrorRoute` / `capture-review.tsx`).
   - `CAPTURE_CONSENT_REQUIRED` keeps today's behaviour: invalidate `me` and go back to consent.
   - `CAPTURE_CONSENT_OUTDATED` (the app shows older text than the server requires) shows: "Update the app to
     continue scanning." / "Taramaya devam etmek için uygulamayı güncelle." Keep the review data; do not loop.
10. **Settings:** the consent row shows when the consent was given, e.g. "Given on 11.10.2026". If the consent is
    outdated, add "Needs your confirmation on the next scan".

## Tests
- **API e2e (isolated only):**
  - legacy row (null) at required 2 → 201 without consent;
  - row with `textVersion: 1` → 400 `CAPTURE_CONSENT_REQUIRED` with `requiredVersion: 2`;
  - then `consent: true, consentVersion: 2` → 201 and a new row (the old row still active);
  - `consent: true` with no or low `consentVersion` → 400 `CAPTURE_CONSENT_OUTDATED`;
  - withdraw withdraws every active row;
  - `/users/me` exposes `textVersion` and `consentRequirements`;
  - atomicity: a geometry failure writes no consent row.

  Simulate a higher required version only through a test-only override, e.g. an env var read in tests. Never
  change the shipped constant.
- **Mobile jest:**
  - both helpers, including the null legacy row, an outdated row and a missing `consentRequirements`;
  - the capture screen shows the banner and checkbox when outdated;
  - the save payload sends `consentVersion`;
  - the `OUTDATED` error message, with no loop;
  - Settings still offers withdraw for an outdated consent;
  - the purge is unaffected.
  - The privacy denylist still passes, and `consentVersion` is the only new allowed key.

## Release order
The API must deploy before a mobile build that sends `consentVersion`; `forbidNonWhitelisted` rejects unknown keys.
Write this in the verification doc.

## Verify
- **API:** lint, typecheck, the isolated e2e (whole suite) and `api-client check`.
- **Mobile:** eslint, typecheck, full jest and `expo export`. Browser e2e only if the existing servers serve this
  worktree (they do not).

Write `docs/tasks/mobile/M8-07-verification.md` with the exact dev-DB migration command for the owner (not run).

## Architect review (must follow; overrides anything above)

**API behaviour**
1. **A missing `consentVersion` counts as 2,** the same rule as null rows. OUTDATED fires only when the
   **effective** version (sent, or 2) is below the required one. Today's builds send `consent: true` with no
   version, and must keep working after the API ships.
   - The existing e2e calls with `consent: true` alone keep passing.
   - Rewrite the "no or low version" test: no version at required 2 → 201; version 1, or required raised by the
     test override → OUTDATED.
   - With this rule, any app build works against the new API; only new app builds need the new API.
2. **Error body.** Throw `{ code, message, details: { requiredVersion } }`; the exception filter moves extra keys
   into `details` (`http-exception.filter.ts` ≈ 49–51). Mobile reads `ApiError.details.requiredVersion`, and the e2e
   tests assert `body.details.requiredVersion`.
3. **Current-consent query.** Fetch the active CAPTURE rows and use `isCurrentConsent` (null → 2), or encode the
   null → 2 mapping in the Prisma `where`. A bare `findFirst({ withdrawnAt: null })` is wrong.
4. **DTO.**
   - `consentVersion` uses the same `@Transform(({ obj, key }) => obj[key])` pattern as `consent` (`room.dto.ts`
     ≈ 196), plus `@IsInt() @Min(1) @Max(1000)`, so `"2"` is rejected.
   - Response DTOs:
     - `ConsentResponse` (`users/dto/me.response.ts` ≈ 15–19) gains `textVersion` as a nullable integer;
     - add a `ConsentRequirementsResponse { CAPTURE: number }`;
     - `MeResponse` and `users.controller.ts` ≈ 57 are updated to match.
5. **Test override, no env var in production code.** Provide the required version through a DI token
   (`CAPTURE_CONSENT_REQUIRED_VERSION`). `createTestApp` (`test/helpers/app.ts` ≈ 29) gains an optional
   `overrides` parameter that applies `.overrideProvider()`.

**Migration and tooling**
6. **Migration.** Hand-write the SQL, or use `prisma migrate diff … --script`; **never** `migrate dev`, which
   connects to the dev DB. The owner's dev command is `prisma migrate deploy`, not `migrate dev`: PR #18 edits an
   applied migration, so `migrate dev` would detect drift and offer a reset. Write this warning in the verification
   doc.
7. **`api-client check`** ends with `git diff --exit-code`. Without a commit, report the regenerated diff as the
   expected result (as M7-01a did), and show that generation is reproducible.

**Mobile**
8. **Pre-check.** If `me.consentRequirements.CAPTURE > CAPTURE_CONSENT_TEXT_VERSION`, show "Update the app to
   continue scanning" on the capture screen before scanning; Start is disabled.
9. **Error route.**
   - `captureErrorRoute` (`flow.ts` ≈ 22) returns `'outdated'` for `CAPTURE_CONSENT_OUTDATED`.
   - `capture-review.tsx` ≈ 64–71 shows the update message, stays on review and keeps the data.
10. **Privacy denylist.** Add `consentVersion` to the exact allowed body keys in `captureFlow.test.tsx` ≈ 431–438,
    and update `createCaptureRoom` (≈ 557).
11. **Settings date.** Use the newest **active** row (`/users/me` sorts by `grantedAt` desc) and a locale date
    format.
12. **Helper rename.** Remove `hasCaptureConsent` in favour of the two new helpers and update every caller.
    `settings/raw-scans.tsx` uses only the purge hook and needs no change.
13. **Atomicity tests.**
    - OUTDATED and REQUIRED write no row.
    - A geometry failure during re-consent leaves the old v1 row untouched and adds no row.
