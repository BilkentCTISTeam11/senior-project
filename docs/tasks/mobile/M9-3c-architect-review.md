# M9-3c architect review (independent, opus)

Reviewed: `M9-3c-consent-screens-spec.md` rev 1 against HEAD 534f7591. Reviewer output saved verbatim below, followed by the
disposition of each finding.

VERDICT: APPROVE WITH CHANGES (1 BLOCK, 9 SHOULD, 6 NIT)

Note: the worktree already had uncommitted 3c WIP (package.json `@keyif/legal`, `detectorConsent.ts`, `consentDeclines.ts`, edits to
`detectorModel.ts`, `objectCropUpload.ts`, `surfaceLane.ts`), so spec §1's "not yet used by mobile" is true at HEAD only. Most code claims
in §1 hold (fetchAnswer maps only the 404s, `objectPhotosGranted` uses `===`, `cropsFlagged` checks flag+plan, `startCapture` runs the
detector whenever readiness is not off, the native recorder is always built when the detector runs, `deleteObjectCrops` deletes the whole
owner folder, API errors and gates as described).

## Findings

1. BLOCK: deleting pending home scans on a DETECTOR withdrawal destroys data without a reason (spec §4.6, row DETECTOR). Home capture on
   this branch has no detector (`homeCapture.ts:143`, `HomeCaptureHost.swift` has no detector code), yet `purgeHomeCaptures(owner, now)`
   calls `stopHomeUploads()` then `deleteAllHomeCaptures` (`homeCaptureControl.ts:30-34`). A user who withdraws object recognition loses
   home scans that have not uploaded and hold no detector data; T5 does not say this. Fix: drop `purgeHomeCaptures` from both the in-app
   DETECTOR purge and the sweep; add it in 3h.
2. SHOULD: the GEN row in §4.6 is factually wrong: GEN views do upload (`genFiles` + `uploadGenViews`, route `object-crops/{obj}/gen/{i}`).
   "None" locally is acceptable only because GEN files sit under the OBJECT_PHOTOS sidecar and there is no per-kind delete; the in-app
   withdrawal must set a stop flag before the API call. Also: native writes GEN views whenever the detector runs (`objectPhotosGen` is
   never passed, `RoomCropRecorder.swift:82`), so OBJECT_PHOTOS-without-GEN users keep generation views for up to 14 days; T3 describes
   only matching photos. Add to the native `crops:false` owner item.
3. SHOULD: owner item §8.5 misstates enforcement. `DETECTOR_CONSENT_ENFORCED` unset means enforced when NODE_ENV=production
   (`consent-state.service.ts:24-26`) and `infra/.env.production.example:61` sets true. On renoda.app the model endpoint already answers
   403 to every tester, while every grant is refused (draft texts, `consents.service.ts:237-239`): the detector cannot work on renoda.app
   until the lawyer approves, with or without 3c. Today's phones map the 403 to 'unavailable' and keep the cached model. 3c can only be
   tested end to end against a non-production API where server gates only log; the client gates are then the only protection. Rewrite
   §8.2/§8.5; ask the owner whether the test API should run with `DETECTOR_CONSENT_ENFORCED=true` for the device test (config, not code).
4. SHOULD: withdrawal races an in-flight crop/GEN upload: until the `/me` refetch lands, `deps.flagged()`/`genAllowed()` read the old
   cache; a crop already read can be PUT after the server purge (accepted when enforcement is off). Fix: synchronously mark the types as
   withdrawn before any purge (optimistic `setQueryData` or module flag), roll back only if the API call fails; consider a
   `fetchQuery(['me'])` right before `uploadObjectCrops` starts (withdrawal on another device during a scan).
5. SHOULD: the JS crop clean-up (§4.5) runs at the wrong points: capture-review is not reached when the normaliser fails (the raw scan and
   crops are still committed); the fixed 5 s re-run assumes the encoder queues finish; the sweep runs once per key and misses later scans.
   Fix: run it right after `startCapture` settles, success and error; poll `objectCropStats` until the manifest exists (bounded ~60 s),
   then delete; keep settings-mount and launch runs as backstops. State plainly in §8.3 that until the native fix T2's "Saklanmaz" (and the
   missing photo line in T4) is not literally true for DETECTOR-only users; owner choice (a) accept the JS clean-up for test accounts,
   (b) send the detector to native only when OBJECT_PHOTOS is also current until the rebuild.
6. SHOULD: sweep key, cutoff and re-grant behaviour unspecified. `withdrawnAt` is a server timestamp, scan ids carry phone epoch times;
   CAPTURE's purge uses a 5-minute skew; `purgedOwners` is in memory so `deleteRoomScans(cutoff)` reruns every launch, and after a re-grant
   plus clock skew a scan made under the new consent could be deleted; if the user re-grants on another device before this phone opens the
   purge must still run (T5 promises it). Fix: persist a marker per owner and DETECTOR `withdrawnAt` so each withdrawal is purged exactly
   once whatever the current state; state the skew rule; for privacy prefer cutoff = withdrawnAt + margin.
7. SHOULD: offer a JS-only middle option for raw scans: `roomScanFileURL` plus a JS read of the JSON can tell which scans hold a detector
   block; delete only those with `deleteRoomScan` (also removes their crops, `RoomScanStore.swift:232`). Put to the owner next to a native
   strip function. `settings/raw-scans.tsx` must wait for the DETECTOR sweep before listing/sharing (as for the CAPTURE purge,
   `raw-scans.tsx:30`).
8. SHOULD: T4 must use the same decision as `startCapture` (one pure function, tested together); skip T4 on the "continue review" path;
   the `__DEV__` switch runs the detector and crop recorder without consent (owner testing is on Debug builds): gate devMode on DETECTOR
   being current or show T4 for it, and say so in §4.3.
9. SHOULD: grant then model sync must use fresh data: write the grant response into the cache (`setQueryData`) and pass the cache to the
   sync, else a failed refetch makes the new gate clear the model right after a successful grant. The `me.data` effect on the capture
   screen also fires; the in-flight sync is deduplicated; document it.
10. SHOULD: the card must show that the text is a draft (every package entry has `draft: true`; the web page shows a banner): show the
    existing verbatim line "TASLAK — avukat onayı gerekir." when `entry.draft`.
11. NIT: §2.3 replaces the parent's "build constant + e2e" BLOCK-3 gate (parent §3.3, acceptance §11.5): mark acceptance 5 superseded and
    tell the owner. Parent §6.2 asks for `?locale=<lang>` on the privacy link; spec and `PrivacyConsent.tsx:19` omit it: say so.
12. NIT: "skipped while a capture runs" needs shared state (`captureRunning` is a local ref in `capture.tsx:43`).
13. NIT: the settings Privacy group renders only when `activeConsent || showRawScans`: add "flagged"; check the owner is unchanged before
    the API call as for CAPTURE.
14. NIT: `useMe()` in RootLayout keeps `/me` active everywhere (one call per foreground for every customer): acceptable, note it, or read
    the cache.
15. NIT: check whether native `ensureDetectorModel` stops when `clearDetectorModel` is called mid-download; else weights can land after a
    withdrawal until the next sync clears them. Test or note the residual.
16. NIT: record that the evidence binds to the source Markdown (package hash), not the rendered `Text` nodes; link row and buttons are
    chrome.

No API change is needed. Owner/lawyer decisions: 3 (production state, test-API enforcement), 5 (DETECTOR-only crops vs T2 "Saklanmaz"),
7 (how much to delete on DETECTOR withdrawal), 2 (GEN views on the phone without T3b).

## Disposition (author, 2026-11-14)

| # | Action |
|---|---|
| 1 | Applied: `purgeHomeCaptures` removed from the DETECTOR purge and the sweep (3h). |
| 2 | Spec corrected; optimistic withdrawal marker (see 4) stops uploads; native GEN item added to owner items. |
| 3 | Spec §8 rewritten; owner question added. |
| 4 | Applied: the in-app withdrawal writes the withdrawal into the `/me` cache before any purge and rolls back on API failure. A pre-upload `/me` refetch is not added (uploads re-read the cache per crop; the server gate answers 403 once enforced). |
| 5 | Applied: bounded retries after every scan (success and error) in `startCapture`, at 0/5/20/60 s; settings/launch sweep stay as backstops. Honest disclosure in §8. |
| 6 | Applied: persisted per-owner marker (AsyncStorage) of the last purged DETECTOR `withdrawnAt`; cutoff = `withdrawnAt` + 2 min, capped at a later re-grant's `grantedAt`; runs whatever the current state. |
| 7 | Option (b) (JS-only selective delete) put to the owner, not built; raw-scans screen waiting for the sweep not built (the root sweep runs at launch before navigation): listed in owner items. |
| 8 | Applied: devMode needs DETECTOR consent on flagged accounts; T4 shares the `consentCurrent` + readiness decision and is skipped on "continue review". |
| 9 | Applied: grant writes the new row into the `/me` cache before the refetch; the model sync reads the cache. |
| 10 | Applied: the draft line is shown on the card when `draft`. |
| 11 | Noted in the spec. The locale query on the privacy link is not added (same as the registration link). |
| 12 | Shared flag lives in `detectorState.ts` (`isScanRunning`). |
| 13 | Applied (flag condition and owner check). |
| 14 | Noted. |
| 15 | Noted as a residual (native behaviour unverifiable without a rebuild). |
| 16 | Noted in the spec. |
