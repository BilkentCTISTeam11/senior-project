# M7-06b — Raw scan library on the device, Settings → Raw scans, consent line

Status: open, after M7-06a. Branch `feature/mobile-m7`.

**Rules:**
- no npm dependencies;
- no physical-device build or install;
- prebuild and the simulator-only pod build are fine;
- do not commit and do not restart servers;
- line numbers below are from before M7-06a; re-check them.

## Why
- M7 phone test B3 failed. The raw RoomPlan JSON lived only in memory on the review screen, and only in `__DEV__`
  (`store.ts:24-37`, `capture-review.tsx:117-131`).
- **Owner decision 7** (`M8-00-plan.md`):
  - raw scans are a **production** feature;
  - the last 10 per account are kept on the device for 14 days, excluded from backup;
  - Settings lists them with share and delete;
  - the consent text gains a line, and "Keyif" becomes "Renoda" in it.
- Raw scans never go to the server; only the user can share them (CON-12: they hold geometry only, no images).

## What to build

### 1. Native store (`modules/capabilities/ios/RoomScanStore.swift`, new)
Follow the `ObjectCaptureStore.swift` pattern: Application Support root, `isExcludedFromBackup`,
`isCapturePathContained` checks. Differences:
- **No simulator guard.** Do **not** wrap the store in `#if !targetEnvironment(simulator)`; it is plain Foundation.
- **Paths.**
  - Root: Application Support `room-scans/`.
  - Each owner folder is `sha256(ownerKey)` as lower-case hex (CryptoKit).
  - Files are `<epochMillis>-<uuid>.json`.
  - Validate `ownerKey` against `^[A-Za-z0-9_-]{1,64}$` and reject otherwise (`INVALID_OWNER`).
  - Every resolved path must pass `isCapturePathContained`.
- **Protection.**
  - Set `isExcludedFromBackup` on the root.
  - Write with `.completeFileProtection` and `.atomic`.
  - Set `FileProtectionType.complete` on the owner directory.
- **`save(ownerKey, json: [String: Any]) -> {id, createdAt, bytes}`.**
  - Called from the host's `finish()` `.preview` branch, right after `isValidJSONObject` succeeds and **before**
    resolving.
  - A JS normalizer failure (e.g. `TOO_COMPLEX`) therefore still leaves the scan on disk.
  - A write failure is **not** fatal: log it and continue with `rawScan: null`.
- **Pruning.**
  - Keep the newest 10 files per owner, plus a device-wide cap of 30 (oldest first).
  - Delete anything older than 14 days.
  - Decide from the file name only (epoch prefix), never by reading the file; it works while the phone is locked.
  - Run it after every save, and in `OnCreate` on a background utility queue.
- **Other functions:**
  - `list(ownerKey)`: newest first, `[{id, createdAt, bytes, version, summary?}]`. The summary (wall, opening and
    object counts) is read from the file and is optional: when the file cannot be read (locked device, corrupt),
    return the entry without it.
  - `fileURL(ownerKey, id)`: the `file://` URL string of an existing file.
  - `delete(ownerKey, id)`;
  - `deleteAll(ownerKey)`.

  `id` is the file's base name, validated against `^\d{13}-[0-9A-F-]{36}$`.

### 2. Bridge (`CapabilitiesModule.swift`, `RoomCaptureHost.swift`, `src/capture/capture.ts`)
**`startCapture`.**
- It takes a new second argument, `options: [String: String]` with `ownerKey`. Do not put it inside `labels`.
- It resolves an envelope instead of the bare result: `{ result: CaptureResult, rawScan: {id, createdAt, bytes} |
  null }`.
- JS `startCapture()`:
  - passes `ownerKey = useSession.getState().principal?.id` (throw `UNSUPPORTED` if there is none);
  - unwraps the envelope;
  - treats a value with a top-level `version` key as an **old dev client** (bare result, `rawScan: null`).
- It returns `{ scan, rawScan }`; update the callers (`capture.tsx`).

**New async functions:** `listRoomScans(ownerKey)`, `roomScanFileURL(ownerKey, id)`, `deleteRoomScan(ownerKey, id)`,
`deleteRoomScans(ownerKey)`.
- They are **not** gated by `activeOperation` / BUSY.
- Run file work off the main queue.
- Reject invalid input with `INVALID_OWNER` / `NOT_FOUND`.

**JS wrapper `src/capture/rawScans.ts`:**
- typed functions;
- on Android, web or when the native function is missing, `list` returns `[]` and the others no-op or reject with
  `UNSUPPORTED`.

### 3. Store and review screen
- **Store (`store.ts`):**
  - Remove `rawScan` from the store; keep `rawScanId: string | null`.
  - `reviewCapture(raw, consent, name, rawScanId)`.
  - `discardCapture` clears it.
  - The account-switch subscription stays.
- **Review screen (`capture-review.tsx`):**
  - Replace the `__DEV__` "Share raw scan JSON" button with a production **"Share raw scan"**, shown when `rawScanId`
    is set.
  - It calls `Share.share({ url })` with the file URL **only** (no `message`). AirDrop then sends a real `.json` file.
  - Errors show the existing toast.

### 4. Settings → Raw scans
- **Settings row (`settings/index.tsx`):**
  - Add a "Raw scans" row under the privacy section.
  - Show it on **iOS with `capabilityClass === 'A'`**, regardless of consent: a user who withdrew, or never saved,
    can still have files.
  - The privacy section header must render when either row is shown.
- **New route `src/app/settings/raw-scans.tsx`:**
  - The list query is keyed `['rawScans', principalId]`.
  - Each row shows the localized date and time, size, and counts if present.
  - Actions per row: Share and Delete (confirmation).
  - "Delete all" (confirmation).
  - Empty state: "No raw scans on this phone."
  - Add a footnote with the retention rule.
  - Check the route is inside the right `Stack.Protected` group in `_layout.tsx` (any signed-in role that can reach
    Settings; it is harmless for non-customers because the list is empty).
- **Withdraw (`settings/index.tsx` `withdraw()`):**
  - First call `deleteRoomScans(ownerKey)`. Ignore its errors, and do it **before and regardless of** the server
    call.
  - Then the server call as today.
- **Purge on a withdrawn consent:** when `me.consents` contains a withdrawn CAPTURE consent and no active one
  (withdrawn on another device), purge once per session. Put this in a small hook used by the root layout or the
  Settings screen; pick the smaller change and say which.

### 5. Consent text (TR/EN `src/i18n/locales/*.json`, `capture.consentBody`)
- Replace "Keyif" with "Renoda".
- Append:
  - **EN:** "Your last 10 scans stay on this phone for 14 days and are never sent to Renoda. You can share or delete
    them in Settings → Raw scans."
  - **TR:** "Son 10 taraman bu telefonda 14 gün saklanır ve Renoda'ya gönderilmez. Ayarlar → Ham taramalar'dan
    paylaşabilir veya silebilirsin."
- Do not change `NSCameraUsageDescription`. Its own wording change is a separate open item in `M7-qa-status.md`.

### 6. Fixture README
Sharing now produces a `.json` file, so drop the ".txt rename" step.

## Tests
- **jest:**
  - the envelope unwrap, including an old bare result;
  - `ownerKey` passed;
  - the review share button (production, `url` only, hidden without an id);
  - the Raw scans screen: list, share, delete with confirmation, delete all, empty state;
  - the Settings row visibility by class and platform;
  - withdraw deletes local files even when the API fails;
  - the purge on a withdrawn-elsewhere consent;
  - an account switch clears `rawScanId`;
  - the privacy assertions on the save payload still pass.
- **Swift:** keep pure helpers small and testable by reading: name parsing, the pruning decision (given names and
  `now`), owner validation. Typecheck with warnings-as-errors, prebuild, simulator pod build.
- **Web e2e:** the Settings screen on web shows no Raw scans row.

## Files
- **Native:** `modules/capabilities/ios/RoomScanStore.swift` (new), `CapabilitiesModule.swift`,
  `RoomCaptureHost.swift`.
- **Capture:** `src/capture/capture.ts`, `rawScans.ts` (new), `store.ts`.
- **Screens:** `src/app/rooms/capture.tsx`, `capture-review.tsx`, `src/app/settings/index.tsx`, `raw-scans.tsx`
  (new), `_layout.tsx` only if needed.
- **i18n:** `src/i18n/locales/en.json`, `tr.json`.
- **Tests:** `src/__tests__/*` as above.
- **Docs:** the fixture README, a new `docs/tasks/mobile/M7-06b-verification.md`.

## Verify
- Run:
  - mobile eslint, typecheck and full jest;
  - full `test:e2e:web`;
  - `expo export --platform ios|android|web` (to `/tmp/keyif-m7-06b-export`);
  - prebuild and the simulator pod build (`/tmp/keyif-m7-06b-*`);
  - the Swift typecheck, with the exact command recorded.
- In the verification doc, write the owner's device QA steps:
  1. Scan, then Use scan: the review offers Share raw scan, and AirDrop gives a `.json` file.
  2. Leave review: Settings → Raw scans lists the scan; share and delete work.
  3. Eleven scans: only the newest 10 remain.
  4. Withdraw: the list is empty.
  5. Another account sees none.
  6. Lock the phone right after a scan: the list still opens without a crash; summaries may be missing.

## Architect review (must follow; overrides anything above)

**Must**
1. **Purge cutoff.**
   - A user whose consent was withdrawn can scan again before the save sends the new consent.
   - So the purge deletes only files **older than the latest `withdrawnAt`**:
     `deleteRoomScans(ownerKey, beforeEpochMs?)`; file names start with the epoch.
   - `withdraw()` uses `beforeEpochMs = Date.now()`.
   - The withdrawn-elsewhere purge hook lives in **Settings** (not the root layout, which renders the
     `QueryClientProvider` itself) and runs once per session.
2. **Old dev clients.**
   - Expo 57 rejects calls with more arguments than declared (`InvalidArgsNumberException`).
   - Detect an old native module by the **absence of `listRoomScans`**. Call it with one argument then, and keep the
     bare-result branch.
   - New clients: `startCapture(labels, options)`, where `options: [String: String]`.
3. **Route.**
   - Settings routes are plain top-level screens (`_layout.tsx` ≈ 76–79), not in a `Stack.Protected` group. Add
     `<Stack.Screen name="settings/raw-scans" />` next to them.
   - With `principal === null`, the screen shows the empty state and never calls native.

**Should**
4. **Queues.**
   - The four new functions leave out `.runOnQueue(.main)`, so they run on Expo's default serial queue.
   - They never touch `activeOperation` or other main-isolated state, and never call `MainActor.assumeIsolated`.
5. **Plumbing.**
   - `ownerKey` travels `startCapture` → `presentCapture` → `RoomCaptureHost.init`.
   - The envelope is built where `.success` is resolved in `finishCapture`.
   - The save in `finish()` may run on main; pruning after it goes to a utility queue.
   - Wrap all file access in `try?`, since the app can launch before the first unlock.
6. **After withdraw or delete:**
   - clear `rawScanId` in the capture store when its file is deleted;
   - invalidate `['rawScans', principalId]`.

   The list query uses `staleTime: 0` / refetch on focus.
7. **Consent wording.** Keep the curly apostrophe used in `tr.json`.
   - **TR:** "Son 10 ham taraman bu telefonda 14 gün saklanır; bu ham tarama dosyaları Renoda’ya gönderilmez.
     Ayarlar → Ham taramalar’dan paylaşabilir veya silebilirsin."
   - **EN:** "Your last 10 raw scans stay on this phone for 14 days; these raw scan files are never sent to Renoda.
     You can share or delete them in Settings → Raw scans."
8. **Simulator.** The store intentionally runs on the simulator. Keep CryptoKit and the regex helpers simulator-safe.
9. **Existing tests to update (not just add):**
   - `captureNative.test.ts` ≈ 41 (`resolves.toBe(raw)`) and ≈ 43 (one-argument call);
   - `captureFlow.test.tsx`, where it references `rawScan` / `__DEV__` (≈ 145–168, 277, 326, 340). It may need a
     session mock.
   - The withdraw test (≈ 370–383) must pass with the native module absent.

**Omissions**
10. When the 06a normalizer rejects a scan (`capture.tsx` error path), the toast adds: "The raw scan was kept; you can
    share it from Settings → Raw scans" (TR/EN). Show it only when `rawScan` is not null.
11. **Logout** keeps the files (they are per account). This is intended; say so in the verification doc.
12. **Web e2e:** extend `e2e/web/account.spec.ts` (or the settings spec that exists) to assert there is no Raw scans
    row on web.
