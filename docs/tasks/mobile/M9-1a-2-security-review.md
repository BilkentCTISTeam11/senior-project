# M9-1a Part 2 — security review (uncommitted working tree, 2026-10-30)

Scope: `DetectorModelStore.swift` (new), the de-DEBUGged `RoomDetector*.swift`, `RoomCaptureHost.swift` and
`CapabilitiesModule.swift`, `detectorModel.ts`, `detectorReadiness.ts`, `capture.ts`, `rooms/capture.tsx`.
Checked against spec §6/§9, architect finding 6, 1b review F5 and the M8-01b privacy rules. Read-only review, plus
one scratch probe build of `detectorUnpackArchive`. Nothing was run on a phone or against the network.

## Verdict: APPROVE

No blocking findings. Findings 1–2 are Low and should be fixed in Part 2 if cheap; 3–5 are Info.

Verified as correct:
- **Validation order.** `DetectorModelRequest.init` (`DetectorModelStore.swift:19-30`) checks version, both sha256s,
  bytes (integer, not a Bool, 1…64 MB) and the URL before any path exists. The `detectorVersion` start option is
  re-validated natively (`CapabilitiesModule.swift:244-245`) and is only compared, never used to build a path.
- **Archive decoding.** The first entry must be the root directory. Only `D`/`F` entries are accepted, with no empty,
  `.` or `..` components. The parent must already exist, directories are created without intermediates, and files are
  opened `exclusiveCreate | noFollow` (so duplicates fail). Every DAT size is capped before it is read, the total is
  capped, and any failure removes the staging folder (`:291-326`). The sha256 is computed over the same file, after the
  size check and before any header is decoded.
- **Download.** It uses an ephemeral session with no URL cache and 30 s / 300 s timeouts. The byte cap is enforced
  during the transfer and the size must match exactly. Only 2xx responses are accepted. Redirects are re-checked.
  Release has no http path: `detectorDebugHTTPOrigin()` is nil at compile time, so a downgrade is refused. Only fixed
  codes reach JS: no NSError text, URL or credential. There is no `NSLog`/`print` in the store or the detector, and
  JS swallows errors without logging. The answer, which carries the URL, stays in module memory only.
- **Cache.** The cache is `Application Support/detector`, excluded from backup. A model is published by atomic rename
  only after the class-order pin is checked, and the publish is gated by a generation counter, so a cleared or
  superseded flight never publishes. Each load checks the contract and the pin again (`RoomDetector.swift:105-106`).
- **Release exposure.** The overlay, probe, GPU mode (forced to `.ane`) and bundled model remain DEBUG-only, and
  `deliver` is never set in Release. The raw-scan `detector` block contains only numbers, class names/keys, RoomPlan
  surface UUIDs, model metadata strings and status codes. It is capped below 1 MB, and no pixels, crops or depth are
  included.
  **M9-1d update (2026-11-09):** the block now also holds the camera trajectory (`poses`), camera intrinsics, `liveObjects`
  snapshots and `liveWalls` for offline replay (about 75 KB on the owner scan). Owner decision: test accounts only (detector flag);
  consent text v4 and this review are revised before any customer rollout (KVKK).

## Findings

**1. Low — the sign-out / account-switch clear is not registered until the capture screen loads.**
`detectorModel.ts:137-140` subscribes to `useSession` at module evaluation. The module is imported only by the route
`app/rooms/capture.tsx`. In production, expo-router evaluates route modules lazily
(`node_modules/expo-router/build/getRoutesCore.js:228-240`; eager validation runs in development only, `:499`). So if
a flagged user signs out without having opened the capture screen in that process, the model stays on disk.
Impact is limited: another account cannot run it. Release capture passes the detector only when that account's own
`/me.features` sync has set readiness, the endpoint is gated on the server, and an unflagged account's first capture
open clears the cache. But spec §6.5 requires the clear on sign-out.
*Fix:* add a side-effect import of `../capture/detectorModel` in `app/_layout.tsx` (or move the subscription into an
eagerly loaded module). Add a test that sign-out clears the cache without the capture route loaded.

**2. Low — non-DAT blobs and unknown fields are skipped without any cap.** `detectorUnpackArchive` caps only `DAT`.
Probe result: an archive of 397 KB whose root directory entry declares a 512 MB `XAT` blob was accepted as valid. It
was decoded in 11 ms and nothing extra was written, so this is not a disk bomb, and the archive is sha-pinned.
*Fix (defence in depth):* refuse any header that carries `XAT`, `ACL` or another blob key besides `DAT`, or count
those blob sizes into `totalBytes`. Add a hostile-archive test for this case.

**3. Info — redirects may go to any https host** (`:411-415`). R2 presigned GETs do not redirect, and the sha256
pin protects integrity. *Fix:* refuse redirects, or allow only the original host.

**4. Info — the sha256 is checked by path, then the file is reopened by path to decode** (`:303`, `:105`). The window
is reachable only from inside the app sandbox (random staging folder), so this is acceptable. *Optional:* hash and
decode through one open file descriptor.

**5. Info — leftover files and the protection class.** After a crash, a `.staging-*` folder (archive or partial unpack)
stays until the next publish or `clear()`. It is backup-excluded and never treated as a model. Files keep the default
protection class (`CompleteUntilFirstUserAuthentication`). They hold no user data, so this is acceptable. A flag
revoked on the server takes effect at the next `/me` refetch, plus an offline grace period. This follows the spec
("keep the cache on network errors").
