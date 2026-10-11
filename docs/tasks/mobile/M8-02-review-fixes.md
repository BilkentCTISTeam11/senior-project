# M8-02 review fixes (Mobile App Builder)

Apply these to the uncommitted M8-02 work. Same rules:
- no device build;
- `/tmp/keyif-m8-02-*` paths;
- never start servers;
- do not commit.

1. **MEDIUM: no consumers, no tap** (`RoomCaptureHost.swift` ≈ 150, `RoomFrameTap`).
   - `start` returns early, and runs no timer, when there are no consumers. Release currently polls at 2 Hz for
     nothing.
   - Add a test for the "no consumers" decision (pure helper or tap logic).
2. **Fair thermal must not raise the rate** (`CaptureUtilities.swift` `roomFrameRate`): `.fair → min(rate, 1)`.
   Test with configured 0.5 / fair.
3. **No MainActor object off main** (`RoomFrameTap.swift` ≈ 136–139): drop the `tap` parameter from the consumer
   callback, or pass an immutable snapshot of what consumers need. Document it.
4. **`RoomProbeLatestRoom`** (`RoomCaptureHost.swift` ≈ 236–238): remove the no-op main hop and keep the
   lock-protected latest value, or add a one-line comment explaining why the hop stays.
5. **Lock discipline** (`RoomFrameProbe.swift` ≈ 318, 359): read `startedAt` through `locked { }`.
6. **Podspec:** the `[config=Debug] DEBUG` line is redundant; CocoaPods already supplies DEBUG. Keep it with a
   comment ("documents that the probe compiles only in Debug"), or drop it. Your choice; note it.

Then run:
- the Swift typechecks (Debug and Release) and helper tests;
- mobile eslint, typecheck and jest;
- the simulator pod build;
- the Release "no Probe symbols" check.

Update `M8-02-verification.md`.
