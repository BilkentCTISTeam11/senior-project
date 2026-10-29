# M7-03b part 2 review fixes (Code Reviewer)

Apply these to the uncommitted M7-03b part 2 work. Same rules:
- no new dependencies (`@react-native-async-storage/async-storage` is already installed);
- no native changes;
- no device build or install;
- do not commit;
- do not restart servers.

Line numbers are from the review; re-check them.

## Must fix
1. **An upload the server already accepted can be uploaded again** (`upload.ts` ≈106–110, `ScanScreen.tsx` ≈204–207).
   - The problem: after a 202, a failed `discardObjectCapture`, or killing the app before the discard, leaves the
     folder with `hasModel=true`. The next resume offers "Continue" → "Upload", which creates a duplicate vendor scan.
   - Fix:
     - before calling discard, persist `{ captureId → { assetId, productId } }` in AsyncStorage;
     - in the resume list, an uploaded capture never offers Upload. Retry its discard silently. If that fails, show it
       as "Already uploaded", with Discard and "View status" (the status screen for that asset);
     - clear the marker after a successful discard.
   - Correct the claim in `M7-03b-verification.md`.

## Should fix
2. **Possible duplicate after the body was sent** (`upload.ts` ≈64–70, `ScanScreen.tsx` ≈248).
   - Once upload progress reaches 1, hide or disable Cancel and show "Finishing…".
   - After a `TIMEOUT` or `NETWORK` error that happened after the body was fully sent, check before offering Upload
     again: call `GET /vendor/products/:productId/assets` and look for an asset created after the upload started with
     `fileSize === model.bytes`.
     - If there is one, record it as in item 1 and go to its status.
     - If the check itself fails, say the upload may have reached the server, and offer "Check again" before "Upload
       again".
3. **A short network failure is reported as an expired session** (`upload.ts` ≈81–86).
   - If `refresh()` throws, raise `NETWORK`.
   - Use `UNAUTHORIZED` (with `onUnauthorized()`) only when `refresh()` resolves `null`.
   - Fix the test that asserts the old behaviour (`objectCaptureUpload.test.ts` ≈76).
4. **A suspended account is not signed out on upload** (`upload.ts` ≈93–96).
   - Mirror `api/client.ts` ≈37: capture `getSessionVersion()` before sending, and on 403 `ACCOUNT_SUSPENDED` call
     `signOutSuspended(version)`.
   - Keep `refetchVendorStatus` for the vendor status codes.
5. **Tests that would pass with the feature broken.** Add:
   - the overview rendered on iOS with support and status `PENDING` / `SUSPENDED`: no card;
   - a double tap on Start and on Upload: one native call or request;
   - a mixed resume list (own capture plus another account's): only the own capture can be continued;
   - an uploaded capture (item 1) is not offered for upload;
   - the scan and status routes redirect a vendor that is not approved;
   - screen tests that use the real `uploadErrorMessage` mapping instead of a fixed mock string.

## Nice to have (do them; they are small)
6. **Polling retries.** Tolerate up to 3 failed polls in a row, at the same 3 s interval, before showing the error.
7. **Parse `rejectionReason` like the web** (`assetReason.ts` ≈202). Localize each known code and use
   `assetIssues.UNKNOWN` for unknown ones, as in web `lib/assetReason.ts`. Use the English `text` only if there are
   no issues at all.
8. **Back button.**
   - Back steps back: tips → picker, review → resume list or picker.
   - During reconstructing or uploading, ask for confirmation before leaving. Leaving cancels the work, as it does
     now.
9. **After a cancelled or failed capture,** return to tips with the same product. Go to the resume list only on
   `INTERRUPTED`.
10. **Accessibility.**
    - Mark the picker thumbnail as decorative: VoiceOver reads the name twice today.
    - Give the resume list's Retry a specific label, e.g. "Reload saved scans".

Then run:
- mobile eslint, typecheck and jest;
- the full `test:e2e:web`;
- `expo export --platform ios|android|web`.

Update `M7-03b-verification.md`. Report files and results.
