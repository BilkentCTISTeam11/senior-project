# P3-2c — verification (JS: home capture wrapper, uploader, placement, doors, screens)

Spec: [P3-2-multi-room-capture.md](P3-2-multi-room-capture.md) rev 3 (§2, §4, §5.5, §6, §9 P3-2c), owner decisions
§10 (D1–D5), bridge contract in [P3-2b-verification.md](P3-2b-verification.md), API contract in
[P3-2a-verification.md](P3-2a-verification.md). Date 2026-10-30, branch `feature/p3-0-home-model`. Nothing is
committed. `apps/api`, `packages/api-client` and `apps/mobile/modules` were not touched; no `pod install`, nothing
installed on the phone. The code review and the mobile UX / accessibility review both returned APPROVE WITH CHANGES
(no blockers); every item is applied (see "Review fixes" at the end).

*Update 2026-11-10: committed in `f9261a83` (2026-10-30). The "Nothing is committed" sentence above is the state at writing time.*

## Files
New, in `apps/mobile/src/`:
- `capture/homeCapture.ts`: the native wrapper (`requireOptionalNativeModule`, all seven bridge functions required),
  `isHomeCaptureAvailable()` (iOS + class A + bridge + D4 flag: `__DEV__ || EXPO_PUBLIC_HOME_CAPTURE === '1'`),
  native labels (`{n}`-style placeholders), JSON file read (missing/corrupt → `null`), events, `newSessionId()`.
- `capture/homeCapture.api.ts`: `POST /homes/capture/rooms`, `PUT /homes/:id/capture-layout`, `GET /homes/:id`
  (`useHome`), and the review edits (`PATCH` space / level / room). Types come from `ApiPaths` of the api-client.
- `capture/homePlacement.ts` (pure, §4.2): chip → kind/roomType (D2, 14 chips, no Bahçe), `spacePlacement`
  (`rotationY = ψ − θ`, `(x, z) = rotateY(m, ψ − θ) + t`), `levelElevation = stories[s].floorY`,
  `spaceElevation = placement.floorY − stories[story].floorY` (0 within 5 cm), `placed: false` on the last known
  storey or 0, D3 level names (Zemin kat / n. kat / Bodrum kat / n. bodrum kat), room names ("Yatak odası 2", "Oda n").
- `capture/homeDoors.ts` (pure, §4.3): DOOR/OPENING pairs (mutual nearest, same level ±0.5 m, |cos| > 0.9,
  centre ≤ 0.6 m, tangential ≤ 0.35 m, ≥ 1 door, windows and USER-held openings out, one link per opening) and one
  STAIR per STAIR_HALL (containing space on the next level up, else nearest within 1 m).
- `capture/homeUploader.ts` + `useHomeCaptureStore` (zustand): the §5.5 queue (below).
- `capture/homeCaptureControl.ts`: stop/purge control without the api client (imported by settings and
  `rawScans.ts`).
- `capture/homeReview.ts` (pure): review model, badges.
- `capture/useHomeCaptureUploads.ts`: resume on sign-in/app start and foreground, native nudges → queue; mounted in
  `app/_layout.tsx` (uploader loaded with a dynamic `import()`).
- `app/rooms/home-review.tsx`: the review screen (§2.4).

Changed: `app/rooms/capture.tsx` (entry "Evi tara" + inline intro with the home name, default "Evim"),
`app/_layout.tsx` (route + hook), `app/settings/index.tsx` and `capture/rawScans.ts` (withdraw wiring),
`capture/flow.ts` (`buildCapturePayload` extracted; `saveCapture` unchanged), `capture/normalizeCapture.ts` +
`types.ts` (`meta.frame = {rotation, minX, minZ, floorY}`), `i18n/index.ts` (`CAPTURE_CONSENT_TEXT_VERSION` 3 → 4),
`i18n/locales/{tr,en}.json` (`capture.home.*`, the P7 consent sentence appended to `capture.consentBody`, and
`capture.consentChanges.v4`).

## Uploader (spec §5.5, §6 and the P3-2b review tasks)
- One sequential pass per session (`scheduleHomeUpload`; a nudge during a pass queues one more pass). Per room:
  read file → `normalizeCapture` → `buildCapturePayload` (defaults, no colours) → placement → POST → ledger
  (`saved`, ids, `homeId`) → `markHomeCaptureUploaded`. A saved room whose mark failed is marked on the next pass.
- **Only final rooms**, or every room once the session is not `active`.
- After each saved room and at the end: `GET /homes/:id`, doors over the `saved` keys (USER-held openings out),
  `PUT capture-layout`; `skipped[]` is logged (dev only), never shown. Revisions are coalesced; no PUT once the
  session ended and `sentRevision` equals the layout revision with nothing new (R4).
- Errors: network / 0 / 429 / 5xx → backoff retry (2 s doubling, max 60 s) with the same key; `QUOTA_EXCEEDED` →
  pause `quota`; `HOME_LIMIT` → `limit`; `CAPTURE_CONSENT_*` → `consent`/`outdated`; `FEATURE_NOT_IN_PLAN` →
  `capture` (POSTs stop, layouts continue, R5); `404 HOME_NOT_FOUND` (POST or PUT) → reset (homeId null, saved →
  deleted, pending posted into a new home); `410` → deleted; PUT `404 CAPTURE_SPACE_NOT_FOUND` +
  `details.captureKey` → that room deleted, PUT again; normalisation error or other 4xx (unknown codes tolerated) →
  `failed` ("Tekrar dene" / "Kaldır" in review).
- Ledger loss (R3): tombstones with ids are rebuilt as `saved` without a replay; scans still on disk are replayed.
- "Son odayı sil": saved → `DELETE /rooms/:id` → `deleted`; pending → `removed`.
- **Consent:** the queue runs only with an active CAPTURE consent, or a consent accepted for this scan (on the capture
  screen or in the review's consent card; sent with the first POST only) with no withdrawal at or after its
  `consentAcceptedAt`. Withdrawal in Settings and the
  withdrawn-elsewhere purge (`usePurgeWithdrawnRoomScans`) both call `purgeHomeCaptures` → stop queues +
  `deleteAllHomeCaptures(ownerKey, cutoff)`.
- **Principal:** after every await the pass re-checks `status === 'authenticated'` and `principal.id`; a sign-out or
  switch stops it without writing. The root hook stops all queues on sign-out.
- **Anchor:** when `layout.json`'s `anchor` differs from the ledger's, the cached level names are reset.
- The session folder is deleted after "Bitti" once every room is terminal and the final layout acknowledged;
  otherwise the 14-day native retention applies.

## Results (real output)
| Command (from `apps/mobile`) | Result |
|---|---|
| `npx tsc --noEmit` | pass, 0 errors |
| `npx eslint src` | clean |
| `npx jest` (full, after the re-review fixes) | **91 suites passed; 1330 passed, 1 todo** (baseline before P3-2c: 86 suites, 1238 passed) |
| `npx jest src/__tests__/homeUploader.test.ts` | 37 passed |
| `homePlacement.test.ts` / `homeDoors.test.ts` / `homeCapture.test.ts` | 10 / 10 / 11 passed |
| `homeCaptureScreens.test.tsx` + `rawScans.test.tsx` (2 withdraw tests) + `captureFlow.test.tsx` (v4) | 178 passed (22 + 33 + 123) |
| `git diff --check apps/mobile` | clean |

Coverage against spec §8.3:
- placement: round trip of a rotated + translated synthetic scan through `normalizeCapture` and the gauged
  placement, within 1 mm (also through the server's origin re-anchor); heights with datumY ≠ 0; a basement scanned
  after the ground floor; R2 (room 1 a stair / removed: elevations unchanged); default names TR/EN;
- doors: mutual nearest, parallel filter, 0.6 m / 0.35 m bounds, windows ignored, one link per opening, USER-held
  openings, stairs (containment, 1 m fallback, next level only);
- uploader: sequential order and ledger-before-mark; same key after a network retry; quota pause with layouts over
  saved keys (R5); HOME_LIMIT pause; resume from files + ledger; ledger rebuild from tombstones (R3); 404 reset on
  POST and on PUT (moveSpace); 410; stale key in the PUT; coalescing and no PUT after the final ack (R4);
  "Son odayı sil" after upload; anchor change; consent inactive → no POST/PUT; accepted consent only on room 1;
  principal switch mid-POST writes nothing; non-final rooms wait; normalisation failure; folder cleanup; resume toast;
  purge;
- screens: entry hidden when unavailable, consent and entitlement gating, intro with "Evim", start → review route,
  native error message; review grouping (lowest level first), states, all four badges, accessibility labels, door
  footer, R4 lock, chip/level/level-name/delete edits, quota upgrade, interrupted notice, retry, "Bitti".

## Deviations
1. **Consent version 4.** `CAPTURE_CONSENT_TEXT_VERSION` is now 4 (spec §6). The matching API change is committed
   separately as `fbdbea1f` (`CAPTURE_CONSENT_LATEST_VERSION = 4`; `capture.e2e` rejects 5; `homes-capture.e2e`
   accepts v4 and rejects v5). Users with an active v3 consent are asked to re-consent (the v4 change is listed).
2. **Ledger extras** beyond §5.5: per room `chip`, `storyHint`, `name`, `frame`, `origin`, `dismissed`; top level
   `consentVersion`, `consentAcceptedAt`, `consentRecorded`, `reviewed`; `layout.anchor`, `levels`, `dirty`,
   `errorRevision`, `error`; per room also `deleteAttempts`, `removeFailed`.
   The tombstone drops the chip and the scan, so these keep naming, badges and re-placement possible.
3. A room rebuilt from a tombstone has no `frame`, so later PUTs send it as `placed: false` (stored placement kept)
   and it takes no part in door matching.
4. Door matching uses the stored (server-anchored) polygon with the placement compensated by the submitted polygon's
   minimum corner (the server's origin shift); a room edited in the room screen mid-session may skew its doors (the
   server still places it correctly through its anchor).
5. The intro is an inline card in `capture.tsx`, not a separate route.
6. Review edits unlock at the final ack even if quota-paused rooms remain; a later save sends one more PUT and the
   server's R4 guard skips edited spaces. A `HOME_LIMIT` pause says what to do (delete rooms, then "Tekrar dene").
7. A PUT that fails for good (e.g. `HOME_LIMIT`, `CONNECTION_INVALID`) is settled at its revision: R4 counts it as
   acknowledged, the review shows the error with "Tekrar dene", and nothing is retried until then, a new revision or
   a newly saved room.
8. "Olası tekrar" overlap is computed by grid sampling (≈1600 points) of the smaller polygon in the home frame.

## Open points
- P3-2d phone protocol (`pod install` still required, see P3-2b).
- Nit left alone (existing component): `ui/Chip.tsx` has no `maxFontSizeMultiplier`, so the chip rows in the review
  editor scale without the app's font-scale cap.
- Release builds need `EXPO_PUBLIC_HOME_CAPTURE=1` in their env to show the entry (D4); dev builds show it.
- Quota: premium `room_quota = 10` stops a home scan at room 10 (P3-2a open point).
- A quota-paused queue resumes on app start, foreground or opening the review (no push after a plan upgrade).

## Review fixes (2026-10-30: code review and mobile UX / accessibility review, both APPROVE WITH CHANGES)
| # | Finding | Change | Test |
|---|---|---|---|
| Code 1 | Consent margin of startedAt − 5 min | `consentAcceptedAt` stored at capture start (store `{version, at}`) and when the review's consent card continues; withdrawals compared with it | `consentAllows` cases (before/after acceptance, legacy fallback); ledger records the time |
| Code 2 | `updateHomeLedger` lost update | review edits are queued (`pendingMutations`) and applied at the start of the next pass inside the queue; optimistic view published meanwhile | edit during an in-flight POST plus a nudge: the stored ledger keeps it |
| Code 3 | A permanent PUT error locked the review | `errorRevision === revision` counts as acknowledged (R4 unlocks, "Bitti" cleans up); review card with the error and "Tekrar dene" (clears it, marks dirty) | uploader: HOME_LIMIT settles, no repeat PUT, cleanup; screen: card, unlock, retry |
| Code 4 | A nudge cancelled the backoff | `scheduleHomeUpload` keeps the timer and attempts; only `force` (user actions, review open) runs now | three nudges during a backoff: one POST until the timer |
| Code 5 | Non-ApiError retried forever | a non-ApiError is a local bug: logged, retried at most 3 times, then the room fails `LOCAL_ERROR` (or the pass stops with a review notice and a retry); `attempts` also reset after a successful PUT | TypeError ×3 → failed, next room saved, warning logged |
| Code 6 | Live ledger in the store | `publish` stores a JSON clone | mutating the published ledger leaves the stored one |
| Code 7 | Retry on 409 | `canRetry` false for `CAPTURE_KEY_CONFLICT`, with an explanation; "Listeden kaldır" stays | uploader 409 → failed; screen hides retry |
| Code 8 | Non-404 4xx on DELETE of a removed room | up to 3 attempts with backoff, then `removeFailed` shown as "Kaydedilemedi" with "Tekrar dene" | 403 ×3 → `removeFailed`, no 4th call |
| Code 9 | Performance | parsed room files of a non-active session are cached by index (a mark drops the entry); bounding-box pre-check in `overlapShare`; one `GET /homes/:id` per pass, then PUT results and the POST response's document | 3 rooms → 1 GET; a later pass reads no room file |
| Code 10 | Verification doc vs the API commit | deviation 1 updated for `fbdbea1f` | — |
| Code 11 | Missing tests | mark-failure fix-up, 409, FEATURE_NOT_IN_PLAN with layouts continuing | added |
| UX 1 | "siz" in TR | every `capture.home.*` / `native.*` TR string uses "sen" (the native strings are JS labels in `tr.json`), with the reviewer's copy | screen tests use the new copy |
| UX 2 | Interrupted count | uses `model.savedRooms` | expects 3 of 4 rows |
| UX 3 | EN plurals, "· 0 kat" | `_one`/`_other` for interrupted, door links, room/floor counts, drained-failed; native EN counts as "rooms: {n}"; floors hidden while 0 | plural and summary tests |
| UX 4 | Delete confirmation | app Modal with `accessibilityViewIsModal` (as in Settings); the Save button no longer spins on delete | modal text, save not busy |
| UX 5 | "Kaldır" | "Listeden kaldır", confirmed in the modal: "…kaydedilmeyecek ve taraması telefondan silinecek" | dismiss modal test |
| UX 6 | Focus, announcements | focus moves to the intro header and back to "Evi tara"; `announce` after save/rename/delete/dismiss ("Salon kaydedildi" / "… silindi") | announce spy |
| UX 7 | Drain announcement | "Tüm odalar kaydedildi" / "N oda kaydedilemedi" when the pending count reaches 0 | drain test |
| UX 8 | Badge hints | hint line under every badge with the given copy, also in the row label | hint test |
| UX 9 | Waiting note, HOME_LIMIT copy | note under "Bitti" while rooms wait; HOME_LIMIT says "delete rooms, then Tekrar dene" with a retry button (the uploader retries on a forced pass) | waiting-note test |
| UX 10 | Withdraw copy | TR/EN `withdrawConfirm` mention the pending home-scan rooms | — |
| UX 11 | Nits | editor "Vazgeç" with testIDs; `editRoom` "Düzenle: {{name}}"; unused keys removed (`noLevel`, `close`, `summary`), every `capture.home` key is used; consent text behind "Ayrıntılar"; spec §10 D3 now reads "Zemin kat / 1. kat / Bodrum kat", as §2.4. Chip font-scale nit left (open points) | details toggle test |

### Re-review (2026-10-30), remaining items
| # | Finding | Change | Test |
|---|---|---|---|
| 1 | Queued edits lost when `ensureMe` or storage failed before the first save | edits are saved right after they are applied; on any failure in that step they go back on the queue. A stop (sign-out) keeps queued edits; a purge drops only the purged owner's | consent check fails → edit on disk; save fails → edit applied on the next pass; purge drops the owner's edits only |
| 2 | `saved` + `removeFailed` counted as terminal | `roomTerminal` is false for it: "Bitti" keeps the folder, the retry stays visible | unit + reviewed pass keeps the folder, no DELETE |
| 3 | A nudge during a pass skipped the backoff | the queue leaves its loop when the pass set a backoff, unless a user action (`force`) asked for the re-run, which clears the timer | nudge during a failing POST: one POST until the timer; forced: immediate second POST |
| Nit 5 | "Bitti" waited for the forced pass | navigates at once; the `reviewed` edit is queued in the uploader, which outlives the screen | existing "Bitti" test |
| Nit 6 | (reviewer: leave as is) | a delete that keeps failing shows as "Kaydedilemedi" with "Tekrar dene"; no separate "could not delete" wording | — |

