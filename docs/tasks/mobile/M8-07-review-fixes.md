# M8-07 review fixes (API Tester + Privacy Engineer)

Apply these to the uncommitted M8-07 work. Same rules:
- no dependencies;
- never run migrations against the dev DB;
- API e2e only through the isolated harness (`/tmp/keyif-m8-07-api-e2e.cjs`);
- never start long-running servers;
- `/tmp/keyif-m8-07-*` paths;
- do not commit.

1. **After OUTDATED, learn the new requirement** (`capture-review.tsx` ≈ 71–73).
   - In the OUTDATED branch, invalidate `['me']` without navigating, so the capture screen's pre-check ("Update the
     app") takes over. Also check `error.details.requiredVersion > CAPTURE_CONSENT_TEXT_VERSION`.
   - Update the test: OUTDATED → `me` is invalidated, and after the refetch the capture screen shows the update
     message with Start disabled. A second visit does not re-post.
2. **Say what changed** (`capture.tsx` ≈ 124–128).
   - Add a "what's new" line under the re-consent banner, chosen from the user's newest active `textVersion`
     (null → 2).
   - It lists one bullet per version after the user's version and up to `CAPTURE_CONSENT_TEXT_VERSION`, from i18n
     keys `capture.consentChanges.v{n}`.
   - No key exists for v2 today, so nothing extra shows now. M8-08 will add `v3` (average colours).
   - Test it with a fake v3 key, mocking the constant or the i18n resources in the test only.
3. **Settings date row** (`settings/index.tsx` ≈ 89–92): move "Given on …" into the consent `ListRow` (subtitle or
   meta), so screen readers announce it with the row.
4. **Settings and capture must agree** (≈ 24): when `required > CAPTURE_CONSENT_TEXT_VERSION`, Settings shows the
   "Update the app to continue scanning" text instead of "Needs your confirmation on the next scan".
5. **Missing tests:**
   - mobile: continuing an existing review with an outdated consent and no tick keeps Start disabled;
   - mobile: the REQUIRED route where the refetched `me` raises the required version above the app's → the update
     message;
   - API e2e: `consentVersion: 5` at required 2 stores `textVersion: 5`.
6. **Accepted and documented only, in the verification doc:**
   - concurrent first consents can create two active rows; this is harmless, because withdraw clears all of them;
   - `RoomsModule` imports `UsersModule` for the token; a small `ConsentModule` can come later.

Then run:
- API lint and typecheck;
- the isolated API e2e;
- mobile eslint, typecheck and full jest;
- `expo export`.

Update `M8-07-verification.md`.
