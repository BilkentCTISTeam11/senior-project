# M9-1a Part 2 — fix-round review (commit c9d544a1)

Independent review of the review-fix mechanisms only ([M9-1a-2-review-fixes.md](M9-1a-2-review-fixes.md)). Read from the
commit (`git show c9d544a1:`), not the working tree. One host probe was run against the committed store
(`scratchpad/p2-fixreview/probe/main.swift`). No phone, Metro or pod install.

**Verdict: CHANGES REQUESTED.** One small native fix (1). Items 2–6 are optional follow-ups.

## Findings

**1. Medium — `install` deletes a leased folder, before the download, and outside the lease lock.**
`DetectorModelStore.swift:332` (and `publish` at `:429`, `MODEL_CONTRACT` at `:340`) remove `<root>/<sha256>` without
asking `DetectorModelLease`. It is reached when the registry serves the **same archive sha256 under another version or
class-order pin**. Probe: folder `aaa…` (pin `v1`) leased, then `ensure(v2, same sha)` with a failing fetch. Result:
`DOWNLOAD_FAILED`, and the leased folder no longer exists. So the "never while leased" rule is broken. Also, a
network failure destroys the only usable cache. The JS capture-running skip hides this during a scan. The lease is
meant to be the native backstop.
Fix: do not delete before `prepare`. Stage into `.staging-*` as now. In `publish`, take the lease lock (for example a new
`DetectorModelLease.replace(staged:destination:)`). If the destination is held, discard the staging and return a
non-terminal code such as `IN_USE`, and the next sync retries. Otherwise remove and rename. Use the same check before
the `:340` delete. Add a harness case.

**2. Low — some local I/O failures are remembered as terminal for the process.**
In `detectorUnpackArchive`, the catch-all at `:175` turns write or mkdir errors (ENOSPC, EDQUOT) into
`ARCHIVE_INVALID`. `MLModel.compileModel` failing on low disk becomes `COMPILE_FAILED`. A read error inside the
`try?` at `:375-376` becomes `SIZE_MISMATCH` or `SHA_MISMATCH`. Each is then stored in `terminal` until the next
launch. Network codes, `LOAD_FAILED` and `CANCELLED` are correctly excluded (`:349-352`).
Fix: map `Errno`/`CocoaError` raised by our own writes to `STORAGE_FAILED`, which is not terminal. Let the size and
sha reads throw `STORAGE_FAILED` instead of hiding the error behind `try?`.

**3. Low — RoomDetector still reports a load throw as `MODEL_CONTRACT`.**
In `RoomDetector.swift`, the `start()` catch reports `MODEL_CONTRACT` for a throwing `MLModel(contentsOf:)`. That
covers memory pressure, or `clear()` deleting the folder between `acquire` and the load. Review fix 4 corrected this in
the store but not here, so scan telemetry is mislabelled. Nothing is deleted, and stopping frame admission is still
correct. Fix: `refuse("LOAD_FAILED")` in that catch.

**4. Low / info — work already in flight still overlaps a scan.**
`capture.tsx:47-49` only stops a *new* sync. A first-time sync started when the screen opened keeps downloading,
compiling and warming on `.all` (Neural Engine, about 3 s) while RoomPlan runs. This is what original finding 3 asked
for, but it is not "no overlap". Record it for device run (a), or have `startCapture` defer native work.

**5. Nit — two endpoint calls on one failed sync.** In `detectorModel.ts:59-74`, a stale answer whose first `refetch`
returns `unavailable` falls through to a second `refetch` (`:72`). Skip the second call when the first one in this run
already failed.

**6. Nit — the unsubscribe returned by `installDetectorModelSessionClear` (`detectorState.ts:68-73`) does not reset
`unsubscribe`.** Any later install is then a silent no-op. This only matters in tests. Fix: wrap it to set
`unsubscribe = null`.

## Verified correct

- **Lease lifecycle.** `acquire` looks up and increments under one lock. `removeUnheld` runs under the same lock.
  Acquire and release both run on the detector's serial queue, so release always follows acquire. A `start()` after
  `stop()` returns before acquiring. Every host exit (cancel, background, `viewDidDisappear`, failure, success) goes
  through `tearDown` and then `detector?.stop()`. No lock is held across an `await`, so there is no deadlock.
- **`clear()` during a scan.** The loaded `MLModel` stays valid, because unlinked mmapped files remain usable. Later
  `acquire` calls return nil, so the scan gets `MODEL_MISSING`. A cleared or superseded flight never publishes:
  `publish` checks the generation, and the generation is checked again after the warm-up and before `removeUnheld`.
- **Terminal memory.** It is keyed on the identity without the URL and survives `clear()`. A new sha256 retries.
- **Staging check, rename, warm on the final path.** If the warm-up fails, the result is `LOAD_FAILED`, the cache is
  kept and the model is not marked warmed. JS stays `pending` with the target version, and the next sync retries.
- **Single descriptor.** The size is checked by seeking to the end, the sha256 is computed from offset 0 to EOF, the
  descriptor is rewound, and the decoder reads from the same descriptor (`automaticClose: false`). `closeAfter`
  closes it on every path.
- **Other mechanisms.** Non-DAT blobs are refused. The redirect rule requires the same scheme, host and port. Init
  cleans up staging folders. `allowsConstrainedNetworkAccess = false` maps to `NETWORK_CONSTRAINED`.
- **JS.** The `!fresh` guard and the capture-running skip are guarded by tests that fail when they are removed. The
  hook is installed at module scope in the root `_layout` (loaded eagerly), is idempotent through `??=`, and never
  fires on app start or token refresh.
