# M9-1a Part 2 — code + mobile review (2026-10-30)

Scope: the uncommitted Part 2 diff on `feature/m9-1a-detector` (after fc6b12fe), checked against spec §1, §6, §10 and §11
and architect findings 6, 13, 14 and 17.

**Verdict: CHANGES REQUESTED.** There are no blockers, but two medium findings should be fixed before the commit.

What works well:
- The native store is careful work:
  - inputs are validated before any path is built;
  - the sha256 is checked before any header is decoded;
  - the archive is decoded by hand with caps;
  - files are created with `O_EXCL`;
  - the generation counter stops a cleared or superseded flight from publishing;
  - the pin file is written before the atomic rename on the same volume;
  - hashing and unpacking stream in 1 MB chunks, so the archive is never held in memory;
  - the continuation resumes exactly once (`completion` is cleared under the lock).
- The work runs off the actor: `prepare` and `verify` are nonisolated statics.

## Checks run
| Check | Result |
|---|---|
| `typecheck` | Pass |
| Full Jest suite | 86 suites, 1254 tests pass |
| eslint on the changed files | Clean |
| Swift harness, `-D DEBUG` and non-DEBUG, with the real bundle `m9-yolox-s-e150` | Pass |
| `swiftc -typecheck` of every `ios/*.swift` except `CapabilitiesModule` (Expo) for `arm64-apple-ios17.0`, Release and DEBUG | Clean, 0 warnings |

## Findings

**1. Medium — the pre-warm and the once-per-launch re-check never run on a cache hit (interpretation 7).**

The problem:
- `detectorModel.ts:98` returns `ready` as soon as `detectorModelStatus()` reports the pinned version, so
  `ensureDetectorModel` is not called.
- At every launch `answer` is null, so `fresh` is set. On a cache hit the shortcut is still taken.
- As a result, the native cache-hit branch (`DetectorModelStore.swift:260-270`) is reachable only in rare
  `.error`/`.downloading` states.
- The first scan of every launch therefore pays the ~3 s ANE load, which §6.3.8 says to avoid.
- After a fresh download, the warm load runs on the staging path (`:318`) before the rename (`:353`). If Core ML's ANE
  cache is keyed by path, that warm-up is lost too.

Fix:
- Take the shortcut only when `!fresh`. With a fresh answer, always call `ensureDetectorModel`; it is cheap after the
  first call because of `warmed`.
- Optionally, warm from the final path after `publish`.
- Add a Jest case "fresh answer + ready cache → ensure called once".
- Measure the first-scan `loadMs` in device run (a).

**2. Medium — a broken registry entry is downloaded again on every open.**

The problem:
- After `SHA_MISMATCH`, `SIZE_MISMATCH`, `ARCHIVE_INVALID`, `COMPILE_FAILED` or `MODEL_CONTRACT`, the next screen open
  goes to `!fresh` → refetch → ensure (`detectorModel.ts:103-111`), and native downloads again (`:271-275`).
- With the per-user limit of 20 per hour, that is about 330 MB per hour of 16.6 MB downloads, possibly on cellular.

Fix:
- Native: remember terminal failures per `sha256` for the process and return them without fetching. `failure`
  already holds the code.
- JS (or instead): when `status` is an error for the target version with a terminal code, stay `pending` until the
  reuse window ends.
- Add a harness or Jest case for it.

**3. Low — a download, compile or warm-up can overlap a running scan.**

The problem:
- A `me.data` change calls `syncDetectorModel` while a capture is running (`capture.tsx:46-48`).
- The download, compile and ANE warm-up then run alongside RoomPlan.
- `publish` (`DetectorModelStore.swift:355-357`) deletes other version folders, possibly the one a `pending`-without-
  version scan loaded. Unlinked mmapped files stay valid, but a concurrent `MLModel(contentsOf:)` fails with a
  misleading `MODEL_CONTRACT`.

Fix: skip the sync while `captureRunning.current` is set, and retry when the screen next refreshes.

**4. Low — a temporary load failure deletes a good cache.**

The problem:
- `verify` (`:333`) uses `try?`, so every `MLModel.load` error becomes `MODEL_CONTRACT`.
- The cache-hit path then deletes the folder (`:264-266`). Memory pressure or a background load would cost a full
  download.

Fix: map a throwing load to `LOAD_FAILED` and keep the cache; delete only on a real metadata or pin mismatch.

**5. Low — the sign-out hook only exists after the capture screen has loaded.**

The problem:
- `useSession.subscribe` (`detectorModel.ts:137-140`) is a module side effect.
- The module is imported only by `app/rooms/capture.tsx`, and expo-router evaluates route modules lazily.
- So a sign-out or account switch before the capture screen has opened in that process does not clear the cache.
  The next open does clear it through the `/me` gate, so the impact is small, but §6.5 says "on sign-out".

Fix: register the subscription from the session module or the root layout.

**6. Low — the model downloads automatically on cellular or Low Data Mode.**

The session (`DetectorModelStore.swift:384-388`) downloads up to 64 MB in the background with no network constraint.
That is acceptable for the team phase, but must be decided before real users.

Fix: `allowsConstrainedNetworkAccess = false` (and consider `allowsExpensiveNetworkAccess`), or record this as an
accepted decision in the spec.

**7. Low — conflict with P3 (interpretation 13).**

- A `patch --dry-run` onto `feature/p3-0-home-model` applies 3 of the 4 `CapabilitiesModule` hunks. The `:207-215`
  hunk fails because P3 puts `multiRoomProbe` and these vars inside its own `#if DEBUG`.
- All `RoomCaptureHost` hunks apply cleanly.

Fix: whoever lands second keeps `roomDetectorMode`, `roomDetectorClasses` and `roomDetectorVersion` outside every
DEBUG block. If they end up inside one, the Release build fails loudly. Tell roomplan.

**8. Nit — a refused detector keeps the frame tap running.**

With `MODEL_MISSING`, the consumer stays registered, so the frame tap runs for nothing and the preview waits on
`whenIdle`/snapshot. Logging the code is what the spec asks for (interpretation 1 is OK). Optionally, stop admitting
frames after a refusal.

**9. Nit — small tidy-ups.**
- `cancel()` (`:397-401`) calls `invalidateAndCancel`, then `complete` calls `finishTasksAndInvalidate` on the same
  session. This is harmless; clear `session` inside `cancel`.
- `warmed.insert` (`:268`) can run after `clear()`. This is harmless.

**10. Nit — the URLSession path is untested.** The redirect refusal and the in-transfer byte cap
(`DetectorModelDownload`) have no test. Exercise them in device run (a), or add a `URLProtocol` stub to the harness.

## Implementer interpretations
| # | Interpretation | Judgement |
|---|---|---|
| 1 | MODEL_MISSING logged while pending | OK (§6.5); see 8 |
| 2 | `detectorVersion` pin; newest cache used offline only when no answer is known | OK |
| 3 | `model.json` pin, class order checked at pre-warm and load | OK; matches finding 13. `RoomDetector.swift:106` enforces it at load |
| 4 | Status codes, never rejects | OK (finding 17) |
| 5 | Single flight keyed without the URL | OK; `version` is `@unique` and immutable in the registry |
| 6 | `captureEnabled=false` counts as off | OK; the server answers `DETECTOR_DISABLED` in the same case (`detector-model.service.ts:33`) |
| 7 | Pre-warm on cache hit | **Not effective**; see 1 |
| 8 | Release raw-scan `detector` block | OK: numbers and class names only; `detectorBoundedJSON` keeps it under 1 MB (`RoomDetectorMath.swift:306`); raw scans stay on the phone with `.completeFileProtection` and are shared only by the user; §6.7 allows it. Consent v4 must name it before real users |
| 9 | Debug http from `KeyifARAssetOrigin` | OK: DEBUG-only, matches host and port, and is re-checked on every redirect |
| 10 | Clear on sign-out and switch, not on start or refresh | OK; see 5 |
| 11 | Podspec unchanged | OK. CryptoKit already links in Release with no `s.frameworks` (`ARQuickLookPresentation`, `RoomScanStore`). CoreML and Accelerate linked through Swift autolink in the Debug field builds of this `static_framework`. AppleArchive and System use the same LC_LINKER_OPTION path. Confirm with device run (b) |
| 13 | P3 overlap | See 7 |

## Other checks (no finding)
- **Compute units:** `.all`, and `gpu`→`ane` in Release (`RoomDetectorMath.swift:6-15`).
- **Thermal:** the frame tap already throttles: rate 0 at serious and critical (`CaptureUtilities.swift:126-133`).
- **DEBUG-only parts:** the overlay, the probe, the bundled model and the http origin all stay DEBUG-only. The `deliver`
  path is nil in Release.
- **Bridge:** the Expo async functions need no main queue, and the actor serialises them.
- **429:** handled like a network error. Tests cover DISABLED/NONE, network errors, 429, 5xx, the 10-minute reuse, the
  fresh link, the account switch mid-flight, the Release-like `__DEV__=false` path and "never blocks capture".
