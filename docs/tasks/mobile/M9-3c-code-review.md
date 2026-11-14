# M9-3c code review (independent, sonnet)

Reviewed commits e0876e7a and 6d6b9367 (`git diff 534f7591 HEAD`); tsc clean; 16 suites (461 tests) passed in the reviewer's run.
Verified OK: hook order in `capture.tsx`, no import cycle through the lazy `detectorConsentPurge` import, `consentCurrent` equals the server
rule, T2/T3/T3b/T4/T5 verbatim (incl. `[30]`, `[Q4, L7]`), 403 mapping, `scanStarted`/`scanEnded` try/finally. No BLOCK. Verdict: fix or
accept SHOULD 1-3 and tighten the two weak tests before the device test.

## Findings and disposition

| # | Finding (reviewer) | Disposition |
|---|---|---|
| 1 | SHOULD: "Anladım" starts the native scan in the tick the RN Modal fades out (iOS can drop the present) | Fixed: the scan starts 400 ms after the sheet closes (test pins that it is deferred). Device check needed. |
| 2 | SHOULD: crop clean-up only by 4 timers; none while suspended; settings mount did not call it; the 0 s attempt may delete under the encoders | Fixed: no 0 s attempt (5/20/60 s), the sweep component repeats `purgeCropsWithoutConsent` on every AppState `active`; sweep memo cleared when everything is granted. Settings-mount call dropped from the spec (the launch and foreground runs replace it). |
| 3 | SHOULD: local purge before the API call deletes every raw scan even when the POST then fails | Fixed: API first, phone purge after the answer; the cache mark stops running uploads meanwhile. |
| 4 | SHOULD: grant writes the cache without an owner check | Fixed (owner captured before the POST). |
| 5 | SHOULD: an in-flight `/me` refetch overwrites the mark; the undo restores a stale snapshot | Fixed: `cancelQueries(['me'])` before the mark; no undo at all (a failure refetches `/me`; the mark stays until then, fail closed). |
| 6 | SHOULD: sweep memo not cleared on all-granted (a later withdrawal of the same shape is skipped) | Fixed + test. |
| 7 | The sweep reacts to the synthetic withdrawal and runs concurrently | Fixed: `isWithdrawalInFlight()` (set from the mark to the API answer) makes the sweep wait; test. |
| 8 | Weak tests: screen grant test proved nothing (mount effect), dev-gate branch untested, no sweep component / schedule tests, one T5 string pinned | Screen test now clears the mock and asserts call arguments; the `__DEV__` true/false gate cases are in `detectorModel.test.ts` ("startCapture passes the detector only with a current consent", both `__DEV__` values, flagged account without consent + `detector:'ane'`); sweep component test added; T4, all T5 items and the after-messages pinned as literals. The post-scan `schedulePurge` call itself is covered through `detectorConsentSweep.test.ts` (timers), not through `startCapture`. |
| 9 | `CONSENT_OUTDATED`/`VALIDATION_FAILED` kept the Allow button | Fixed: the card switches to the update-required state; test. |
| 10 | An outdated active row could not be withdrawn | Fixed: withdraw is offered whenever an active row exists; test. |
| 11 | NIT: readiness read twice (T4 vs `startCapture`) | Accepted: the notice is shown on the first read; a model finishing in between would run without T4 (rare; native logs MODEL_MISSING otherwise). |
| 12 | NIT: sweep guard on `me.data.id` | Fixed + test. |
| 13 | NIT: `cropsFlagged` unused | Removed with its test. |
| 14 | NIT: `focusOnMount` stays true | Reset when no card is left. |
| 15 | T5's "bir dahaki açışında" literally false (purge immediate, whole scans) | Kept as owner item 4 (text is the lawyer's). |

## Delta review of dd0d6041 (owner decisions 2026-11-14), sonnet
Swift (`stripScanDetector`) sound and host-tested (mirror of `stripScanColors`, only `detector` and `surfaceSuggestions` removed, no rewrite
without detector data); the main strip path correct. Findings and disposition:
1. SHOULD offline `/me` kept the raw-scans screen on a spinner: fixed (`me.isError` counts as settled) + test.
2. SHOULD the fallback delete did not forget a pending review's raw scan id: fixed (deleted ids passed to `afterDelete`) + test.
3. SHOULD fallback deleted an unreadable scan: fixed (a failed read rejects and the sweep retries; only an unparseable body or detector data deletes) + tests.
4. SHOULD native strip threw forever on a corrupt/non-object file: fixed (the unusable file is removed; host test cases added).
5. SHOULD no screen test for the wait: added in `rawScans.test.tsx` (waits for the strip, strips instead of deleting; offline case).
6. NIT cosmetic list blink on a `/me` refetch: accepted. 7. NIT `probe` block left: comment added. 8. NIT spec line 39: updated.
`fetch(file://)` in React Native iOS is reasonable but unverified on a device (add to the device runbook).
