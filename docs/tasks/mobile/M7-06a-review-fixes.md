# M7-06a review fixes (Mobile App Builder review)

Apply these to the uncommitted M7-06a work. Same rules as the spec:
- no dependencies;
- no physical-device build;
- `/tmp/keyif-m7-06a-*` paths;
- do not commit and do not restart servers.

1. **A single non-finite point must not fail the whole scan** (`RoomCaptureSerializer.swift` ≈ 11, 45; the check is
   at `RoomCaptureHost.swift` ≈ 149).
   - Today a NaN in a surface's `polygonCorners` or a section `center` makes `isValidJSONObject` false, and the scan
     ends with `PROCESSING_FAILED`.
   - Fix:
     - omit `polygonCorners` for a surface when any corner is not finite;
     - drop a section whose `center` is not finite.

     This is the same treatment `curve` already gets.
2. **Attribute values form a closed set** (`RoomCaptureSerializer.swift` ≈ 83–90).
   - Only known raw values may pass: map each attribute enum with an explicit `switch`, and `@unknown default` omits
     the key.
   - Also validate in `normalizeCapture` (drop unknown values before they reach `meta`).
   - Add a jest case: an unknown value such as `sofaType: "sectional"` is dropped.
3. **An unknown instruction closes the open interval** (`RoomCaptureHost.swift` ≈ 208).
   - Treat `@unknown default` like `.normal`: it closes the current interval and counts no transition.
4. **Document only** (`M7-06a-verification.md`):
   - Real Swift output is checked against the contract only after the first device v2 recording is added to the
     golden manifest.
   - The new error-code jest cases cannot prove that Swift emits those codes; that needs the device.

Then run:
- mobile eslint, typecheck and full jest;
- the Swift typecheck with warnings-as-errors;
- the simulator pod build.

Update the verification doc.
