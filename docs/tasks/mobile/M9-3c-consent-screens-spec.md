# M9-3c: phone consent screens for the detector (single room)

Status: spec rev 4 (2026-11-15; audit fixes C1-C7 applied, see §9); rev 3 (2026-11-14; architect review applied, see `M9-3c-architect-review.md`; rev 3 applies the owner decisions of the same day: detector only with OBJECT_PHOTOS, strip-only withdrawal of raw scans, raw-scans screen waits for the sweep, local test API enforced). Parent: `M9-3-detector-consent-and-release.md` (§3.3, §4, §5.2, §9 step 3c, §13 task 6) and its
Turkish drafts `M9-3-consent-texts-tr.md`. Owner decisions in force (2026-11-14): weights come by runtime download after
consent; detector boxes stay after a DETECTOR withdrawal (lawyer L7 pending); **TRAINING (3t) is not built now**; no Release,
no TestFlight, no store change. **All legal wording is a lawyer draft: it is used verbatim, `[...]` placeholders stay, nothing
is invented.** Branch `feature/m9-5-consent` (cut from `origin/main` 534f7591). Scope: `apps/mobile` only.

## 1. Verified facts (against the code on this branch)

- **API is done (3b/3W/3D).**
  - `POST /api/v1/users/me/consents/:type` for `DETECTOR | OBJECT_PHOTOS | OBJECT_PHOTOS_GEN | TRAINING`;
    body `{textVersion, textSha256, locale: 'tr'|'en', client?: 'mobile'|'web'}`; 200 `{type, textVersion, grantedAt, created}`
    (`users/consents.controller.ts`, `dto/consents.dto.ts`). `POST .../:type/withdraw` -> 202 `{purge: 'done'|'pending'}`; the server
    cascades DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN and purges crops and generated models.
  - Grant errors (`consents.service.ts`): 403 `DETECTOR_DISABLED` (no `ROOM_DETECTOR` flag); 400 `VALIDATION_FAILED` (unknown
    version, locale or hash); 400 `CONSENT_OUTDATED`; 400 `CONSENT_TEXT_NOT_APPROVED` (**production refuses every grant whose
    text is a draft or has no `effectiveAt`**); 409 `CONSENT_PREREQUISITE`; 409 `PURGE_PENDING`; 429 throttle.
  - `/me` already returns `consents[]` (`type, grantedAt, withdrawnAt, textVersion`) and `consentRequirements`
    `{CAPTURE, DETECTOR, OBJECT_PHOTOS, OBJECT_PHOTOS_GEN, TRAINING}`. `packages/api-client/src/schema.d.ts` already has the routes.
  - Gates: `DetectorAccountGate.assertConsent` -> 403 `DETECTOR_CONSENT_REQUIRED` / `CROPS_CONSENT_REQUIRED` / `GEN_CONSENT_REQUIRED`,
    **enforced only when `DETECTOR_CONSENT_ENFORCED`** (unset = true in production, false elsewhere; the env doc says "turn it on once
    the phone ships the consent screens (3c)"). Validity is `textVersion >= required` over the whole chain.
  - **No API change is needed for 3c.**
- **Texts.** `packages/legal` (`@keyif/legal`, used by api and web, not yet by mobile) holds `DETECTOR`, `OBJECT_PHOTOS`,
  `OBJECT_PHOTOS_GEN`, `TRAINING` and `PRIVACY` as **Turkish only**, `v1`, `draft: true`, `effectiveAt: null`, each with the sha256 of
  the Markdown bytes. There is **no `en` entry**, so a grant with `locale: 'en'` is a 400. T4 and T5 are not in the package (they
  are not consents and are never hashed). The package files contain neither the `[Avukat: ...]` notes nor the `Düğmeler:` lines
  (checked), so those are UI chrome. `/privacy` and `PrivacyPage` exist on `main` (3P), still serving the draft T1 with its banner.
- **Mobile today.** Read gates only: `objectPhotosGranted` (`capture/surfaceLane.ts`, compares `=== required`),
  `cropsFlagged` (`objectCropUpload.ts`, flag + entitlement only), `startCapture` (`capture/capture.ts`, detector goes to native when
  `detectorReadiness() !== 'off'`, i.e. for every `ROOM_DETECTOR` account), `syncDetectorModel` (`capture/detectorModel.ts`, no consent
  check; `fetchAnswer` maps only the 404s `DETECTOR_DISABLED`/`DETECTOR_NONE` to "disabled", so a 403 would keep the cached model).
  CAPTURE withdrawal: `settings/index.tsx` + `capture.api.ts withdrawCaptureConsent`, plus `usePurgeWithdrawnRoomScans` (mounted
  only in settings, raw-scans and scan-summary; 5-minute skew). No consent cards, no T4, no per-type settings rows.
- **Native crop recording is not switchable from JS.** `RoomCaptureHost` always builds a `RoomCropRecorder` when the detector runs;
  the only option is `surfaceCrops` (lane thumbnails). MATCH/GEN JPEGs are written to the owner sidecar whenever the detector is on.
  Phone-side mitigation is in §4.5; a native `crops:false` option needs a rebuild and is an owner item.
- **No native call strips only the detector block of a raw scan today.** `deleteRoomScans(owner, before)` and `purgeHomeCaptures` remove whole files; rev 3 adds a native `stripRoomScanDetector` (§4.6). `deleteObjectCrops(owner)` removes the whole owner sidecar, which also holds the surface-lane thumbnails (same folder).
- i18n: `i18next`, `tr.json`/`en.json` with a **key-parity test** (`i18n.test.ts`). Root `RootLayout` is the `QueryClientProvider`.
- Baseline before changes: `tsc` clean; Jest 159/160 suites, 2958 tests passed, 1 failed in the full run
  (`homeStairs.test.tsx` "caps the list at 40 rows", a timeout; passes 38/38 when run alone, so flaky under load).

## 2. Decisions

1. **One text source, Turkish only.** T2/T3/T3b are rendered from `@keyif/legal` (`getCurrentLegalDocument(type, 'tr')`); the grant sends
   that entry's `version`, `sha256`, `locale: 'tr'`, `client: 'mobile'`. A Jest test asserts `sha256(markdown) === entry.sha256`.
   English UI: the legal body stays Turkish (the binding text, per spec §2 NIT 17) inside a `accessibilityLanguage="tr"` view; only the
   chrome (screen titles, errors, a one-line "the text below is the binding Turkish text") is English. English renderings need the
   lawyer and package entries: **owner item**. T4/T5/button wording is kept in `tr.json` verbatim; `en.json` carries the same Turkish
   strings for the legal keys (parity test), flagged by a test that lists them.
2. **Single gate helper** `capture/detectorConsent.ts`, server semantics: type is current when the account is flagged
   (`ROOM_DETECTOR` + `captureEnabled`), the whole prerequisite chain has an active row, `textVersion !== null` and `>= required` from
   `/me.consentRequirements` (missing requirement = not current). `objectPhotosGranted` is re-expressed with it (`>=` instead of `===`;
   identical today).
3. **No new build constant for BLOCK 3.** `/privacy` is routed on `main`; the cards link to `${WEB_URL}/privacy`. The cards show only
   for flagged test accounts (the same condition the server applies), and production refuses draft texts (400
   `CONSENT_TEXT_NOT_APPROVED`, handled in §4.1). Releasing to non-test users stays blocked by the lawyer, not by a phone flag.
4. **Declining is not stored.** "Şimdi değil" hides the card for this app process (in-memory set keyed owner+type+version, reset on
   sign-out); it comes back at the next launch and is always reachable from Settings. No negative record, no server call.
5. **Withdrawal order:** (1) cancel running `/me` fetches and mark the type and its dependants withdrawn in the cache (a running upload
   re-reads the cache per crop and stops; the sweep waits while this provisional mark lives), (2) the API call, (3) invalidate `['me']`,
   (4) the phone purge. If the API call fails nothing is deleted locally, `/me` is refetched (rev 4: the provisional mark is taken back before the sweep may run: exactly the rows
   still carrying the mark's timestamp are active again; the refetch is the truth) and the user can retry. A grant writes its new row into the cache (same owner only) before the refetch. A grant writes its new row into the
   cache before the refetch, so the model sync never reads a stale `/me`.
6. **The evidence binds to the source document:** the grant sends the package entry's sha256 of the Markdown bytes, not a hash of the
   rendered `Text` nodes; the link row and the buttons are chrome. The privacy link has no `?locale=` (as `PrivacyConsent.tsx`). The
   parent §11.5 "cards hidden while `/privacy` is a placeholder" is superseded by decision 3.

## 3. Screens and states

### 3.1 Consent card (`DetectorConsentCard`, T2 / T3 / T3b)
- **Where.** (rev 4: only on iOS class A devices, `detectorDeviceSupported`) `app/rooms/capture.tsx`, below the CAPTURE checkbox block and above the Start buttons, only when `/me` is loaded, the
  account is flagged, and the card is not dismissed. **One card at a time, in order:** T2 (DETECTOR) while DETECTOR is not current;
  T3 (OBJECT_PHOTOS) once DETECTOR is current; T3b (OBJECT_PHOTOS_GEN) once T3 is current. It does not depend on the CAPTURE
  checkbox and never blocks Start: scanning works with the cards open ("İzin vermezsen tarama yine çalışır").
- **Content.** While the package entry is a draft (`draft: true`, today all of them) the verbatim line **TASLAK — avukat onayı gerekir.** is
  shown first. The package Markdown (heading as `accessibilityRole="header"`, paragraph, bullets level 0/1, `**bold**`; a small
  `LegalText` renderer, one `Text` per paragraph/bullet so VoiceOver reads in order), then a "KVKK aydınlatma metni" link row (T2
  wording; `Linking.openURL(`${WEB_URL}/privacy`)`, a separate 44 pt control as in `PrivacyConsent`), then **İzin ver** (primary)
  and **Şimdi değil** (secondary). The `[...]` placeholder in T3 (`[30]`) is shown as is.
- **States.** `idle`; `granting` (both buttons disabled, spinner, `accessibilityState.busy`); `error` (inline `ErrorText`,
  `accessibilityRole="alert"`, card stays open); `updateRequired` (the server `required` is higher than the shipped text version, or a
  `CONSENT_OUTDATED` answer: message "update the app", no grant button, "Şimdi değil" stays; a `VALIDATION_FAILED` answer is a retryable error, Allow stays, rev 4).
- **Grant flow.** POST grant -> `await queryClient.invalidateQueries(['me'])` -> for DETECTOR call `syncDetectorModel(me)` (the model
  download starts only now) -> next card appears, announce "izin kaydedildi" (`announce`). The grant is idempotent (`created:false`
  is a success), so a retry after a lost response is safe.
- **Errors (message key per code).** `NETWORK_ERROR`/status 0 -> "bağlantı yok, tekrar dene", card stays; 403 `DETECTOR_DISABLED` ->
  refetch `/me` (the flag is gone) and hide the cards; 409 `CONSENT_PREREQUISITE` -> refetch `/me` (the card order self-corrects);
  409 `PURGE_PENDING` -> "önceki silme işlemi sürüyor, kısa süre sonra tekrar dene"; 400 `CONSENT_TEXT_NOT_APPROVED` -> "bu metin henüz
  onaylanmadı, şimdilik kullanılamıyor" (production only; **every text is a draft today, so a production grant cannot succeed**);
  429 and anything else -> generic error + retry.
- **Decline.** Hides the card (decision 4). Detector, crops and GEN stay off for that scan (see §4.2-4.4).

### 3.2 Scan notice (T4)
- Before **every** single-room scan on which the detector will run (`DETECTOR` current and `detectorReadiness() !== 'off'`), the Start
  button first opens a modal sheet with the T4 text (`accessibilityViewIsModal`, focus to its heading) and one button **Anladım**; it
  starts the scan. Not stored, not sent. T4's line "[Fotoğraf izni varsa:] Eşyaların küçük fotoğrafları çekilecek." is a **condition,
  not a placeholder**: shown only when OBJECT_PHOTOS is current. Without the detector no sheet is shown (nothing to warn about).
  "Vazgeç"/back closes the sheet without scanning. The dev probe/sample buttons keep their direct path.

### 3.3 Settings rows (`DetectorConsentSettings`, inside the existing Privacy group of `settings/index.tsx`)
- (rev 4) A row is shown for every active consent of its type whatever the flag, plan or device (withdraw), and for a missing one only to a flagged account on an iOS class A device (grant). **Three rows** (DETECTOR, OBJECT_PHOTOS, OBJECT_PHOTOS_GEN; TRAINING is 3t). Row title = the card
  heading (first line of the package text). Granted: subtitle "verildi: <date>" (`consentGiven` style), meta **İzni geri çek**.
  Not granted: subtitle "verilmedi", meta **İzin ver** when the prerequisite is current (opens the same card in a modal), disabled
  otherwise. A row whose version is behind `required` shows "güncelleme gerekli" and no grant action; a stale-version row (this build has the newer text) offers Allow and, in a second row, Withdraw (rev 4).
- **Withdraw.** Tapping (any active row, also an outdated one) opens a confirm modal with the **T5 text of that type** (verbatim) and **Geri çek** (danger) / **Vazgeç**.
  Confirm -> cache mark -> `POST .../:type/withdraw` -> invalidate `['me']` -> phone purge (§4.6 table) -> a result card: `done` -> "İznin geri
  çekildi. Silme işlemi başlatıldı; Renoda'daki dosyaların silindi."; `pending` -> "İznin geri çekildi. Bazı dosyalar şu an
  silinemedi; kısa süre içinde yeniden denenecek." (T5, verbatim, live region + `announce`). API failure -> the existing
  `toast`/error, modal stays for retry. The detector boxes already saved in rooms stay (Q4) and T5 says so.
- Existing CAPTURE row and raw-scan row are untouched.

## 4. Gates and withdrawal effects

### 4.1 Grant payload and errors: §3.1. API module `capture/detectorConsent.api.ts` (`grantDetectorConsent`, `withdrawDetectorConsent`, `markWithdrawnInCache`), plain
`client.POST` + `unwrap`, `ApiError` codes as above.

### 4.2 Model download. `syncDetectorModel(me)` clears the model and returns `off` unless `consentCurrent(me, 'OBJECT_PHOTOS')` (the whole chain: DETECTOR and OBJECT_PHOTOS, rev 4), before any call
(covers every caller). `fetchAnswer` maps 403 `DETECTOR_CONSENT_REQUIRED` and `DETECTOR_DISABLED` to `disabled` (clear), so enforcement
on the server removes a cached model. `DetectorMe` gains `consents`/`consentRequirements`. Existing `detectorModel.test.ts` fixtures get
consents; the gate is not weakened for them.

### 4.3 Scan start (`capture/capture.ts`). **Owner decision 2026-11-14:** the detector is handed to native **only when DETECTOR and
OBJECT_PHOTOS are both current** (`consentCurrent(me, 'OBJECT_PHOTOS')`, the whole chain), because native records crops whenever the
detector runs. A detector-only consent therefore means no detector run (no model is downloaded after DETECTOR alone (rev 4); the next card,
T3, follows at once and the OBJECT_PHOTOS grant starts the download). The `['me']` cache is read at call time (readiness is process memory and can be a stale `ready`). `surfaceCrops`
follows the detector run. The `__DEV__` detector switch cannot bypass the consent for a flagged account (an unflagged developer account
keeps it). T4 uses the same decision. **Follow-up:** a native `crops:false` option (and no GEN views without OBJECT_PHOTOS_GEN) will
separate detection from photos; then the rule can relax to DETECTOR alone. Tests: `detectorModel.test.ts` (both `__DEV__` values,
detector-only, withdrawn, outdated), `detectorReleaseLoad.test.ts`.

### 4.4 Crops and GEN upload (`objectCropUpload.ts`). `cropsFlagged` additionally requires OBJECT_PHOTOS current for the MATCH pass; the
GEN pass requires OBJECT_PHOTOS_GEN current (else `gen.skipped`/no views). Nothing is uploaded without the consent, whatever the manifest holds.

### 4.5 Phone-side crops without OBJECT_PHOTOS. With 4.3 the detector does not run without OBJECT_PHOTOS, so native writes no crops for such
a scan; `purgeCropsWithoutConsent()` (`deleteObjectCrops(owner)` for a flagged account without a current OBJECT_PHOTOS) stays as a
backstop: `startCapture` schedules it when a scan settles (success or failure) at 5 / 20 / 60 s (never 0 s: the sidecar commits behind
the encoder queues; timers `unref`ed), and the root sweep component repeats it on every foreground. It never runs while a scan runs
(`isScanRunning`). Residual: users with OBJECT_PHOTOS but without OBJECT_PHOTOS_GEN keep native-written GEN views for up to 14 days
(never uploaded: `genAllowed`); the native follow-up above closes it.

### 4.6 Withdrawal effects and the client sweep (spec §4 table, phone column)

| Withdrawn | Phone purge (after the API answer) | Same by sweep when `/me` shows it |
|---|---|---|
| OBJECT_PHOTOS_GEN | none locally (GEN views sit in the OBJECT_PHOTOS sidecar; no per-kind delete). Uploads stop through the cache mark | none |
| OBJECT_PHOTOS | `deleteObjectCrops(owner)` (MATCH, GEN, lane thumbnails; M9-1f B2) + `clearDetectorModel()` (rev 4: the detector needs both consents) | yes (no current OBJECT_PHOTOS) |
| DETECTOR | the above + `clearDetectorModel()` + **detector data stripped from the raw scans** | model and crops: no current DETECTOR; scans: each withdrawal once |

- **Raw scans are not deleted** (owner decision 2026-11-14). `stripRoomScansDetector(owner, before)` (`capture/rawScans.ts`) removes only the
  `detector` block (votes, camera poses) and the `surfaceSuggestions` lane rows of every scan made before the cutoff; the room geometry,
  marks and the boxes already in the scan stay (Q4). JS has no file-write capability (no `expo-file-system`; the files are
  `completeFileProtection`), so the strip is a **new additive native function `stripRoomScanDetector`** (`RoomScanStore.swift`, modelled
  on `stripRoomScanColors`, host-tested with `swiftc`: `modules/capabilities/tests/RoomScanStripDetectorTests.swift`; **not built or
  run on a device**). JS feature-detects it. **A build without it (every build until the next rebuild) falls back to deleting only the
  scans that carry detector data** (read through `fetch(file://)`, unverified on a device: a failed read rejects and the sweep retries; an unparseable body counts as carrying it); scans without detector data stay. The native strip removes a corrupt or non-object file instead of leaving it; the DEBUG-only `probe` block is left.
- **Pending home scans are not touched** (the home capture has no detector yet; 3h adds its purge). Capture summaries are not touched.
- The server cascade is mirrored by the cache mark and the refetch.
- **The raw-scans screen waits for the sweep:** `useDetectorSweepSettled(me)` runs `sweepDetectorData` and reports true once it settled
  (a failed attempt settles too, like the CAPTURE purge; an unreachable `/me` does not block the screen); the list and the share action are enabled only then.
- **Sweep** `sweepDetectorData` runs from a null component `DetectorConsentSweep` in `RootLayout` (customers, authenticated; it uses
  `useMe`, so `/me` is fetched on every foreground: accepted). Model and crops follow the current state, once per owner and state; it
  also acts for a person who withdrew and then lost the flag. **Raw scans:** for the latest DETECTOR `withdrawnAt` newer than a
  **persisted per-owner marker** (AsyncStorage), whatever the current state; cutoff = `withdrawnAt` + 5 min (server vs phone clock),
  **capped at a later re-grant's `grantedAt`**. The marker is written only after every job succeeded. Never touches scans of a person who
  never withdrew. Skipped while a scan runs or a withdrawal is in flight.

## 5. Accessibility (WCAG 2.2 AA, VoiceOver)
Every control >= 44 pt; headings `accessibilityRole="header"`; the legal text is one `Text` per paragraph/bullet, `accessibilityLanguage="tr"`
when the UI is English; modals use `accessibilityViewIsModal` and move focus to their heading (as `capture-home-intro` does);
inline errors are `alert` and announced; busy buttons expose `busy`; text honours `MAX_FONT_SCALE`; no colour-only state (status is
words); the privacy link is its own link control (not nested in a label).

## 6. Tests (Jest, `jest-expo`, `@testing-library/react-native`)
- `detectorConsent.test.ts`: helper semantics (flag, entitlement, withdrawn, stale version, `>=`, chain, missing requirement); legal
  entry sha256 equals the Markdown hash for the three types; card order function.
- `detectorConsentCard.test.tsx`: renders the package text (heading, bullets, bold, `[30]`); grant sends `{textVersion, textSha256,
  locale:'tr', client:'mobile'}`; success invalidates `/me` and (DETECTOR) syncs the model; decline hides the card and sends nothing;
  every error code in §3.1; `updateRequired`; English UI keeps the Turkish body with `accessibilityLanguage`.
- `captureConsentScreen.test.tsx`: cards appear in order for a flagged account only, are absent for unflagged ones, never disable Start;
  T4 sheet before a detector scan (with/without the photo line), none without the detector; Start works after decline.
- `captureDetectorGate.test.ts`: `startCapture` passes `detector` only with consent (withdrawn, outdated, missing, `__DEV__=false`);
  `syncDetectorModel` clears without consent and maps 403; `cropsFlagged`/GEN upload refuse without OBJECT_PHOTOS/GEN.
- `detectorConsentSettings.test.tsx`: rows per state; withdraw confirm shows the T5 text; local purge calls per type in order, then the API,
  then `/me`; `done`/`pending` messages; API failure keeps the modal; grant from settings.
- `detectorConsentSweep.test.ts`: purge per type (no home scans), crop clean-up retries, sweep once per state, persisted marker, re-grant
  cap, skew margin, no scan deletion without a withdrawal, skipped while a scan runs, failure retried.
- `i18n.test.ts` parity stays green; a test pins the legal keys as verbatim T-draft strings.
- Commands: `pnpm --filter './packages/*' build` (needs `@keyif/legal` dist), `pnpm --filter @keyif/mobile typecheck`,
  `pnpm exec eslint apps/mobile --max-warnings 0` (mobile has no lint script), `pnpm --filter @keyif/mobile test`.

## 7. Out of scope
TRAINING card/row/T8 (3t, after the lawyer); home capture and the `__DEV__` gate flip (3h); account deletion and CAPTURE v4 text (3D, T6);
English legal texts and `en` package entries; native Swift changes (`crops:false`, detector-block strip); Release/TestFlight/deploy (3e);
changing the web or API; turning `DETECTOR_CONSENT_ENFORCED` on anywhere.

## 8. Owner decisions applied and open items
**Decided 2026-11-14 (applied above):** (1) the local test API runs enforced, (2) the detector runs only with OBJECT_PHOTOS too, (3) the
withdrawal strips detector data from raw scans instead of deleting them, and the raw-scans screen waits for the sweep.

1. **Runbook: local test API.** Set `DETECTOR_CONSENT_ENFORCED=true` in the test API's `apps/api/.env` (`.env.example` ships `false`;
   `apps/api/test/m9-e2e.env` already has `true`; unset means enforced only in production). **Grants of draft texts work there:**
   `consents.service.ts` refuses a draft (`CONSENT_TEXT_NOT_APPROVED`) only when `config.isProduction`, so a non-production API accepts
   the draft texts and the device test can grant. On renoda.app (production, `infra/.env.production.example:61` sets true) every grant is
   refused and the model endpoint answers 403: the detector cannot work there until the lawyer approves, with or without 3c. Enforce
   only after the build with these screens is on the testers' phones.
2. **Lawyer list** (rev 4 additions: §9 items (a)-(e)). T5 (DETECTOR) says the detector data in the scan files and the model are deleted "uygulamayı bu telefonda bir dahaki
   açışında"; the phone purge is now immediate (after the API answer) and a withdrawal made elsewhere is applied at the next launch or
   foreground. Also: English consent texts and `en` package entries; the privacy link on the T3/T3b cards (the drafts have it only in
   T2/T8); `@keyif/legal` bundles the TRAINING and PRIVACY drafts (inert).
3. **Native follow-ups (need a rebuild):** `crops:false` and no GEN views without OBJECT_PHOTOS_GEN (then the 4.3 rule can relax);
   the new `stripRoomScanDetector` takes effect only in the next build (until then the fallback deletes only scans with detector data).
4. Existing `ROOM_DETECTOR` testers get no detector until they grant T2 and T3 (client gate). Unverified without a rebuild: whether native
   `ensureDetectorModel` stops when `clearDetectorModel` runs mid-download (residual: weights could land until the next sync).
5. CI's package build already covers `@keyif/legal`; EAS/Metro builds must build it too (`apps/mobile` now depends on it).
6. Device-only checks: VoiceOver focus and announcement order; the native scan presents cleanly 400 ms after the T4 sheet closes.

## 9. Rev 4 (2026-11-15): fixes for the independent audit of PR #151 (phone consent, C1-C7 and LOW)
- **C1.** The code rule stays (detector only with DETECTOR **and** OBJECT_PHOTOS). Everything else agrees: no model download until both are
  current (`syncDetectorModel`; the card syncs after DETECTOR and OBJECT_PHOTOS grants, the gate decides); the sweep and the OBJECT_PHOTOS
  withdrawal also clear the model; the OBJECT_PHOTOS withdraw dialog says recognition stops too; a DETECTOR row without OBJECT_PHOTOS says
  "does not run". Package text `object_photos/tr/v1.md`: "tarama ve nesne tanıma yine çalışır" became "tarama yine çalışır; nesne tanıma
  çalışmaz" (hash regenerated; the hash is only in the package, the API reads it from there).
- **C2.** Withdrawal rows show for every active row of the three types, whatever the flag, plan or device; grant actions only for a
  flagged account on a device that can run the detector.
- **C3.** Provisional withdrawal mark, restored on failure (`restoreWithdrawalMark`); tests: failure followed by the sweep and by the
  raw-scans screen.
- **C4.** A stale-version row offers Allow and Withdraw (two rows); "Şimdi değil" (capture screen set or Settings card) never blocks Settings.
- **C5.** No internal tag in any string; the draft banners of the withdraw dialog and the scan notice follow the package `draft` flag.
- **C6.** Cards only on iOS class A (`detectorDeviceSupported`); Settings: no grant actions elsewhere. **Decision:** withdrawal of an
  active grant stays reachable on any device (C2 wins over "no rows" there: a person must always be able to take a consent back).
- **C7.** The 400 ms scan-start timer is tracked and cleared on unmount.
- **LOW.** Owner/flag/consent re-checked after each backoff and before both manifest PUTs; `VALIDATION_FAILED` no longer hides Allow;
  Android announcements for the grant confirmation; per-owner serial queues around native strip/delete of raw scans and crops; the
  tautological `new ApiError(...).statusCode` assertion removed. Left as is (not in the fix list): B1 `===` vs `>=`, `detectionSent`.
- **Lawyer list additions.** (a) T3 OBJECT_PHOTOS "İzin vermezsen" line changed as above (and `M9-3-consent-texts-tr.md`); (b) T5
  OBJECT_PHOTOS gained the item "Nesne tanıma da çalışmaz: nesne fotoğrafı izni olmadan eşyalar otomatik tanınmaz."; (c) T5 DETECTOR lost
  the internal tag "[Q4, L7]" from its last line (a note for the lawyer, not user text); (d) the `[30]` gün placeholder in T3 stays
  verbatim and is still open; (e) T2 DETECTOR does not say that recognition also needs the object-photos consent: consider a line.
- **Privacy review (2026-11-15) applied.** The post-scan crop clean-up waits while a withdrawal is in flight; the sweep reads a `/me`
  captured with a taken-back provisional mark as active (`withdrawalMarks.ts`); owner/consent are re-checked right before every upload PUT
  (after the read and the backoff); a row this account cannot use says so instead of "new text needed". Open for the owner/lawyer:
  (f) an OBJECT_PHOTOS-only withdrawal leaves the detector block (camera poses) in older raw scans (only a DETECTOR withdrawal strips
  them; the detector cannot run without OBJECT_PHOTOS any more, but the T3 text says nothing about poses); (g) the OBJECT_PHOTOS v1 text
  changed in place without a version bump (still a draft, `effectiveAt` null: bump when approved); (h) the API model endpoint checks DETECTOR
  only, the both-consents rule is enforced on the phone; (i) a failed withdrawal that interrupted a running upload leaves its photos without
  a manifest (data quality only).
