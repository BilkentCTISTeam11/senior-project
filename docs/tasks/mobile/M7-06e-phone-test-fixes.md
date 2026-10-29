# M7-06e — Phone-test fixes: interruption message, object-capture low light, scan summary

Status: open. Branch `feature/mobile-m7` (HEAD `f59afdb`).

Source: [M7-qa-status.md](M7-qa-status.md), phone test of 2026-10-09/10 (B5, D3, B1).

**Rules:**
- no npm dependencies;
- no physical-device build (the owner does it);
- prebuild and the simulator-only pod build are fine;
- `/tmp/keyif-m7-06e-*` paths;
- browser e2e only with a temporary config that does not start servers;
- do not commit and do not restart servers.

## 1. B5: the interruption message is never seen (`src/app/rooms/capture.tsx`)
- **Today:** backgrounding the app during a scan makes native reject with `INTERRUPTED`. The catch block (≈ 70–95)
  shows a `toast`. The toast fires while the app is still in the background and auto-dismisses, so the owner sees
  nothing on return.
- **Fix:** keep the last capture error in screen state and render it as an inline alert card above the Start button.
  - Use the existing card / alert UI; it has `accessibilityRole="alert"` and a live region.
  - It shows the same translated message, until the next Start or until the screen unmounts.
- The toast stays only for errors raised while the app is active. Simplest rule: show the toast only when
  `AppState.currentState === 'active'`; always set the inline message.
- Applies to every native and normalizer error code already mapped there. `CANCELLED` stays silent.
- **Tests:**
  - an `INTERRUPTED` rejection while `AppState` is `background` → no toast, and an inline alert with the message
    after the state returns to `active`;
  - the next Start clears it.

## 2. D3: "Detect" stays disabled in normal light (`modules/capabilities/ios/ObjectCaptureModel.swift`)
- **Today:** ≈ 137–138 sets `detectionBlocked` for `.environmentLowLight`. Apple gives that as a warning; capture
  still works. In normal evening room light the owner could never tap Detect.
- **Fix:**
  - Block detection only on `.environmentTooDark`, `.outOfFieldOfView`, `.objectTooClose` and `.objectTooFar` (and
    the iOS 17.4 `.objectNotDetected` handling as it is).
  - Keep showing the `lowLight` message as a hint.
  - Keep the existing `retryAfter` behaviour.
- **Guidance copy** in the vendor object-capture tips (find the tips screen strings under the object-capture i18n
  block; TR informal), add:
  - **EN:** "Place the item on a plain, matte surface that contrasts with it (not a patterned rug)."
  - **TR:** "Eşyayı düz, mat ve eşyadan farklı renkte bir zemine koy (desenli halı olmasın)."
- If there is a pure helper for the blocking decision, unit-test it in Swift's existing standalone helper tests
  (`modules/capabilities/tests`, added in 06b), or extract a small pure function and test it.

## 3. B1: scan summary after saving (owner decision 2026-10-10)
- The owner wants to see the review summary again after the editor opens.
- **What it shows:** the plan, counts, the object list with visibility and localized names, and the hints.
- **Where:** in **My Rooms**, add a "Scan summary" / "Tarama özeti" action to the ⋯ menu of rooms with
  `source === 'CAPTURE'` (`src/app/(tabs)/rooms.tsx` ≈ 63–66).
- **New route** `src/app/rooms/[id]/scan-summary.tsx` (check the route conventions and the protected group in
  `_layout.tsx`), read-only:
  - **Plan:** `FloorPlanCanvas` with the room document's `floorPolygon`, `openings` and visible `capturedObjects`,
    from the existing room query (`GET /rooms/:id`).
  - **Counts:** walls, openings and furniture; ceiling height; room area.
  - **Object list:** localized names via `categoryLabel`. The server document has no attributes, so attribute
    labels appear only when local metadata exists (below). Visible / hidden shown as text, not checkboxes.
  - **Hints:** the server never receives them, so they come from local storage. Say "Hints are only available on
    the phone that scanned this room" when absent.
- **Local storage:**
  - After a successful capture save (`saveCapture` in `src/capture/flow.ts`, once `roomId` is known), store
    `{ roomId, hints, attributesByObjectIndex, savedAt }` in AsyncStorage, keyed by account:
    `capture-summary:<principalId>:<roomId>`.
  - It holds derived data only: hint codes and params, plus attribute values. No raw geometry or identifiers.
  - Keep at most 50 entries per account, dropping the oldest.
  - Delete them together with the raw scans when capture consent is withdrawn (same place as `deleteRoomScans`), and
    when the room is deleted from My Rooms.
- **Privacy:** the save payload is unchanged (the existing denylist tests must still pass). Add a test that the
  AsyncStorage entry contains only the allowed keys.
- **i18n:** TR/EN for the action, screen title, labels and the "only on this phone" note.

## 4. Docs
- Write `docs/tasks/mobile/M7-06e-verification.md` with results and owner device steps:
  - **B5:** background during a scan → return → inline message.
  - **D3:** object capture in evening light on a plain surface → Detect enabled.
  - **B1:** save a capture → My Rooms ⋯ → Tarama özeti shows the plan, list and hints.
- Mark F7 in `M7-qa-status.md` as accepted by the owner: blur-commit stays, owner decision 2026-10-10. (I update the
  QA doc myself; do not edit it.)

## Tests and verify
- **jest:** the cases above, plus the existing suites.
- **Swift:** typecheck with warnings-as-errors, prebuild, simulator pod build.
- **Browser e2e:** the full suite (no-server config). The scan-summary route renders for a sample capture room in
  dev.
- `expo export --platform ios|android|web`.

## Architect review (must follow; overrides anything above)

**Route and data**
1. **Route.**
   - Add `<Stack.Screen name="rooms/[id]/scan-summary" />` inside `Stack.Protected guard={customer}`
     (`src/app/_layout.tsx` ≈ 35–58).
   - The screen also redirects guests.
   - Test that guests cannot reach it.
2. **Room data.**
   - Mobile has no single-room hook. Add `useRoom(id)` in `src/rooms/rooms.api.ts` (`GET /api/v1/rooms/{id}`).
   - `Room.document` is `Record<string, unknown>`: parse it with the scene-schema `RoomDocumentSchema.safeParse` and
     show an error state when it fails.
   - The wall count comes from the `floorPolygon` edges; the area from `Room.area`.
   - The summary shows the room as it is **now** (after editor changes), not as scanned. Say so in one line on the
     screen.

**Local storage**
3. **One key per account:** `keyif.capture-summary.<principalId>`, holding a list of at most 50 entries, oldest
   dropped. Each entry is `{ roomId, savedAt, hints, warnings, objects: [{ category, attributes? }] }`, with warning
   codes and params only. The AsyncStorage mock has no `getAllKeys` / `multiRemove`, which is why there is one key.
4. **Purge.**
   - Run it inside `deleteRoomScans`' `finally` (`rawScans.ts` ≈ 53–62): drop entries with
     `savedAt < beforeEpochMs`, or all entries when there is no cutoff.
   - It runs even when the native module is missing or throws.
   - "Delete all raw scans" also clears summaries.
   - Test the purge with a cutoff and with the native module absent.
5. **Withdrawn elsewhere.** The scan-summary screen calls `usePurgeWithdrawnRoomScans`, and hides hints whenever
   CAPTURE consent is not active.
6. **When to write.**
   - Upsert the entry right after `roomId` is set in `saveCapture` (`flow.ts` ≈ 39–40), not after `createDesign`.
   - Guard it with the existing `input === state.input` check.
   - Fire-and-forget with a catch: a storage error never fails the save.
   - The upsert is idempotent per `roomId`.
7. **Attribute safety.** Show an attribute label only when the stored `category` matches the room document's object
   at the same index **and** the array lengths match; otherwise use the plain category label.
8. **Orphans.** When My Rooms loads, prune entries whose `roomId` is not in the rooms list. Deleting a room from My
   Rooms removes its entry. Logout and account deletion keep the entries (per account, like raw scans); document
   this.

**D3 (object capture)**
9. **Copy.** Replace the existing `objectCapture.flow.tips.surface` (en ≈ 1080, rendered at `ScanScreen.tsx` ≈ 301)
   with the new wording instead of adding a key.
10. **Helper.**
    - Put the blocking decision in a pure helper in `CaptureUtilities.swift` that takes mapped string keys
      (`ObjectCaptureSession.Feedback` cannot compile in the host-side tests).
    - Test it in the existing standalone Swift tests (added in 03b).
    - While `lowLight` shows and Detect is enabled, also show `detectHint` (`ObjectCaptureModel.swift` ≈ 154).

**B5 (interruption message)**
11. **Alert UI.**
    - Use `Card` + `<Text accessibilityRole="alert">` (like `raw-scans.tsx` ≈ 86).
    - When `AppState` returns to `active` with a pending message, call
      `AccessibilityInfo.announceForAccessibility(message)`.
    - The toast is shown only while `AppState.currentState === 'active'` (so not while `inactive` or `background`).
    - Test: active → toast + inline; background → inline only.

**Other**
12. **i18n parity** must pass for all new keys.
13. **Hypothesis wording.** In the verification doc, describe the B5 cause as "plausible, unproven": the toast
    timer runs while backgrounded, or the toast is hidden under the native modal. The inline fix covers both.
