# M9-1a Part 2 — review fixes (2026-10-30)

Responds to [M9-1a-2-code-review.md](M9-1a-2-code-review.md) (CHANGES REQUESTED, no blockers) and
[M9-1a-2-security-review.md](M9-1a-2-security-review.md) (APPROVE). The changes are uncommitted on `feature/m9-1a-detector`.
Nothing was run on a phone. No Metro server was started. No new dependency was added.

## Code review

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 | Pre-warm and the once-per-launch re-check never ran on a cache hit; the warm load ran on the staging path | JS takes the "ready" shortcut only when the answer is reused (`!fresh`); with a fresh answer it always calls `ensureDetectorModel`. Native checks the contract and pin on staging with `.cpuOnly`, publishes by atomic rename, then warms (`.all`) on the **final** path. A cache hit warms the same way, once per process | Jest: "with a fresh answer and a ready cache, still calls ensure once". Mutating the `!fresh` guard fails 5 Jest cases. Device run (a) measures the first-scan `modelLoadMs` |
| 2 | A broken registry entry was downloaded again on every open | The native store remembers `SHA_MISMATCH`, `SIZE_MISMATCH`, `ARCHIVE_INVALID`, `COMPILE_FAILED` and `MODEL_CONTRACT` per model identity (version, sha256, bytes, class order) for the life of the process, and survives `clear()`. A new sha256 tries again. Network codes, `LOAD_FAILED` and `CANCELLED` are not remembered | Harness: three ensures make one fetch; after `clear()` there are still no fetches; a new sha fetches; the `MODEL_CONTRACT` pin is remembered; `DOWNLOAD_FAILED` is retried |
| 3 | A download, compile or warm-up could overlap a scan; `publish` could delete the folder a scan loaded | `capture.tsx` skips the sync while `captureRunning.current` is set. `RoomDetector` leases its cached model through `DetectorModelLease.acquire`, which looks up and leases in one locked step, and releases it in `stop()`. Old versions are removed by `DetectorModelLease.removeUnheld` and never while leased; a later sync removes them. `clear()` (the kill switch) still removes everything | Jest (captureFlow): a `/me` refresh mid-scan does not sync, and removing the guard fails the test. Harness: a leased folder survives a publish and is removed by the next sync after release |
| 4 | A transient load failure became `MODEL_CONTRACT` and deleted the cache | `verify` maps a throwing `MLModel.load` to `LOAD_FAILED` and keeps the cache. Only a metadata or class-order mismatch gives `MODEL_CONTRACT`, and only that deletes the folder | Harness: an unloadable cached model gives `LOAD_FAILED`, with no fetch and the cache kept |
| 5 (+ security #1) | The sign-out / account-switch hook existed only after the capture route had loaded | The state, the native clear and the hook moved to the API-free `src/capture/detectorState.ts` (it replaces `detectorReadiness.ts`). `app/_layout.tsx` calls `installDetectorModelSessionClear()` at module load; the call is idempotent | Jest: the root layout registers the hook (roleGuard); nothing listens before install; after install, sign-out and account switch clear, while app start and token refresh do not |
| 6 | The model could download on cellular or in Low Data Mode | `allowsConstrainedNetworkAccess = false`; a constrained failure returns `NETWORK_CONSTRAINED`. Ordinary cellular stays allowed (about 17 MB). Recorded in the spec §6.3 download step (the coordinator's "§6.4" note) | Harness: the configuration flags, and the constrained `URLError` mapped to `NETWORK_CONSTRAINED` |
| 7 | Conflict with P3 in `CapabilitiesModule.swift` | **Merge note:** `roomDetectorMode`, `roomDetectorClasses` and `roomDetectorVersion` must stay **outside every `#if DEBUG` block**. If P3 lands first and they end up inside its DEBUG block, the Release build fails (the Release `RoomCaptureHost` init uses them). The orchestrator tells roomplan | — |
| 8 | A refused detector still admitted frames | After `MODEL_MISSING` or `MODEL_CONTRACT`, `RoomDetector` stops admitting and counting frames. The tap keeps serving the colour sampler. The status is still logged and the snapshot still runs | iphoneos typecheck (DEBUG and Release) |
| 9 | Double invalidate in `cancel()`; `warmed.insert` after `clear()` | `cancel()` takes the session out under the lock, so `complete` no longer invalidates it again. `warmed` is updated only while the generation is current | Harness: cancel completes once, and a start after cancel never touches the network |
| 10 | The URLSession path was untested | Tests drive the delegate methods directly, with no resumed task and no network | Harness: redirects to the same https host pass; another host, another port and an http downgrade are refused and complete as `DOWNLOAD_FAILED`; the byte cap trips on written and on expected bytes; exactly the cap is not `SIZE_MISMATCH`; the completion fires once |

## Security review

| # | Finding | Fix | Test |
|---|---|---|---|
| 2 | Non-DAT blobs (XAT/ACL/unknown) were not capped | Any header with a blob other than `DAT` is refused, whatever its size; the real bundle has only DAT blobs | Harness: an XAT on the root entry and an XAT on a file are both `ARCHIVE_INVALID`. The reviewer's probe (`scratchpad/sec-p2/probe.swift`), rebuilt against the fixed code, now refuses both the 1 KB and the 512 MB XAT |
| 3 | Redirects could go to any https host | `detectorRedirectAllowed`: same https host and port as the presigned URL, or the Debug dev origin (DEBUG only) | Harness, see code #10 |
| 4 | Hash by path, decode by reopening | `prepare` opens the archive once (`O_NOFOLLOW`), checks its size (seek to end) and sha256, rewinds, and decodes from the same descriptor (`ArchiveByteStream.fileStream(fd:)`) | Real-bundle e2e and the sha-before-unpack tests pass |
| 5 | Leftover `.staging-*` folders after a crash | The store's init removes `.staging-*` folders (no flight exists yet) | Harness: a crashed staging folder is gone after init |

## Checks

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm --filter @keyif/mobile typecheck` | `tsc --noEmit`, exit 0 |
| ESLint | `npx eslint --max-warnings 0` on the 9 touched TS/TSX files | exit 0 |
| Mobile Jest | `pnpm --filter @keyif/mobile test` | `Test Suites: 86 passed, 86 total`; `Tests: 1 todo, 1257 passed, 1258 total` (the "worker failed to exit" notice also occurs without the detector suites) |
| Swift harness, DEBUG and non-DEBUG, `-warnings-as-errors`, with the local model and `--bundle` | see [M8-01b-verification.md](M8-01b-verification.md); the file list adds `ios/DetectorModelStore.swift` | both compile with exit 0 and run with exit 0: `RoomDetector tests passed …`, `DetectorModelStore tests passed (validation, archive decoding/caps, sha before unpack, single flight, clear, terminal failures, LOAD_FAILED, staging cleanup)`, `DetectorModelDownload delegate tests passed (redirect host rule, byte cap, Low Data Mode, cancel)`, `Real bundle m9-yolox-s-e150: unpack + compile + contract load 0.2 s`, `DetectorModelStore real-bundle test passed (m9-yolox-s-e150, 16598384 bytes)`. The bundle's sha256 is unchanged; no `/tmp` leftovers |
| iphoneos typecheck | `xcrun --sdk iphoneos swiftc -typecheck -D DEBUG\|RELEASE -target arm64-apple-ios17.0` over all `ios/*.swift`; `CapabilitiesModule` is checked against an ExpoModulesCore signature stub | exit 0 in both configurations, no warnings other than the stub's "unused result" |
| Release guard | `python3 -I …/tests/DetectorReleaseGuardTests.py` | `Ran 1 test`, OK |
| Bundle export (CI) | `pnpm --filter './packages/*' build`, then `expo export --platform all` with `.env.example` | exit 0, `Exported` |

Still open for Part 4: device run (a), which covers the live URLSession download, the first-scan load time, Low Data
Mode and redirects, and device run (b), the Xcode Release build and symbol check.
