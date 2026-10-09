# M7-06a — CaptureResult v2: export more from RoomPlan

Status: open. Branch `feature/mobile-m7`.

Read first: [M8-00-plan.md](M8-00-plan.md) (P1 item 2), [M7-01a-verification.md](M7-01a-verification.md) (the v1
contract), and [M7-01b-verification.md](M7-01b-verification.md).

**Rules:**
- no npm dependencies;
- no physical-device build or install (the owner does that);
- `expo prebuild --platform ios` and the simulator-only pod `xcodebuild` are fine;
- do not commit and do not restart servers;
- only touch the files listed under "Files".

## Why
- The first field scan showed that we drop RoomPlan data we need for hints (06c), review corrections and level
  changes (M8).
- RoomPlan's API is unchanged since iOS 17. The app targets iOS 17.0 (`KeyifCapabilities.podspec:9`,
  `app.config.ts` deploymentTarget), so no `#available` checks are needed.

This task only **exports** the new data, accepts it in the normalizer and carries per-object metadata. It changes
no UI and no API payload.

## Facts (verified against the iOS 27 SDK `RoomPlan.swiftinterface`)
- `CapturedRoom`:
  - `sections: [Section]`, where `Section` has:
    - `label`: livingRoom | bedroom | bathroom | kitchen | diningRoom | unidentified;
    - `center: simd_float3`;
    - `story: Int`;
  - `story: Int`;
  - `version: Int`.
- `Surface`:
  - `confidence`: high | medium | low;
  - `completedEdges: Set<Edge>` (top, right, bottom, left);
  - `curve: Curve?` with `center: simd_float2`, `radius: Float`, and `startAngle` / `endAngle:
    Measurement<UnitAngle>`;
  - `polygonCorners: [simd_float3]`;
  - `story: Int`.
- `Object`:
  - `confidence`;
  - `attributes: [any CapturedRoomAttribute]`, read with `attribute(of:)`;
  - `story: Int`.
- Attribute enums (String raw values):
  - `ChairType` (dining, stool, swivel, unidentified);
  - `ChairLegType` (four, star, unidentified);
  - `ChairArmType` (existing, missing);
  - `ChairBackType` (existing, missing);
  - `SofaType` (rectangular, lShaped, lShapedExtension, singleSeat, unidentified);
  - `TableType` (coffee, dining, unidentified);
  - `TableShapeType` (rectangular, circularElliptic, lShaped, unidentified);
  - `StorageType` (cabinet, shelf).
- `RoomCaptureSession`:
  - delegate `captureSession(_:didProvide: Instruction)` with moveCloseToWall, moveAwayFromWall, slowDown,
    turnOnLight, normal, lowTexture;
  - `CaptureError`: exceedSceneSizeLimit, worldTrackingFailure, invalidARConfiguration, deviceTooHot,
    deviceNotSupported, internalError.
- Today:
  - `RoomCaptureSerializer.swift` writes `"version": 1` and omits all of the above;
  - doors already carry `isOpen` (`:12`), and all walls are already exported;
  - `RoomCaptureHost.captureSession(_:didEndWith:error:)` (`:177-183`) maps every error to `INTERRUPTED`;
  - `capture.tsx:62-74` shows a generic message for unknown codes.

## What to build

### 1. Swift serializer v2 (`RoomCaptureSerializer.swift`)
Keep an explicit whitelist: never encode `CapturedRoom` with `Codable`, and never export USDZ or media.

**Top level:**
- `version: 2`;
- `story`;
- `sections: [{label, center: {x,y,z}, story}]`;
- the existing `walls`, `doors`, `windows`, `openings`, `objects`, `floors`;
- `session` (see item 2).

**Every surface** (walls, doors, windows, openings) keeps today's fields and adds:
- `confidence`: `"low" | "medium" | "high"`, from an explicit `switch` with `@unknown default` → `"low"`;
- `story`;
- `completedEdges`: an array of `"top" | "right" | "bottom" | "left"`, **sorted**, so output is deterministic;
- `polygonCorners`: local `{x,y,z}` array, **only when non-empty**;
- `curve`, only when non-nil: `{centerX, centerY, radius, startAngle, endAngle}`.
  - `radius` is in metres.
  - Angles are in **radians** (`.converted(to: .radians).value`).
  - `centerX`/`centerY` are the `simd_float2` in the surface's local plane, as RoomPlan gives them.

**Floors:** `transform`, `polygonCorners` (as today) plus `confidence` and `story`.

**Objects** keep today's fields and add:
- `confidence` and `story`;
- `attributes`: a closed map with only these optional keys:
  - `chairType`, `chairLegType`, `chairArmType`, `chairBackType`;
  - `sofaType`;
  - `tableType`, `tableShapeType`;
  - `storageType`.
- Fill the map with `object.attribute(of: X.self)?.rawValue` per type.
- Omit keys that are nil; omit `attributes` entirely when empty.
- Never use `String(describing:)`.

Optional keys are left out, never written as null; this matches `parentIdentifier` at `:38`. Arrays are always
present.

### 2. Session instructions and error codes (`RoomCaptureHost.swift`)
**Instructions.** Implement `captureSession(_:didProvide:)`. While `phase == .scanning`, track for each instruction
other than `.normal`:
- `transitions`: how many times it became the current instruction;
- `seconds`: total time it was current, measured with `CACurrentMediaTime()`.

Raw callback counts depend on frame rate, so do not store them. Close the open interval when the scan stops (Done).

Pass the result to the serializer as `session: {durationSeconds, instructions: {moveCloseToWall?: {transitions,
seconds}, …}}`:
- round seconds to 0.1;
- omit instructions that never occurred;
- `durationSeconds` runs from `run` to Done.

**Errors.** In `captureSession(_:didEndWith:error:)`, map `error as? RoomCaptureSession.CaptureError`:

| CaptureError | Code |
|---|---|
| `.exceedSceneSizeLimit` | `SCENE_TOO_LARGE` |
| `.deviceTooHot` | `TOO_HOT` |
| `.worldTrackingFailure` | `TRACKING_LOST` |
| anything else, nil-error unexpected stops, backgrounding | `INTERRUPTED` (as today) |

Keep every existing phase guard. Processing failures stay `PROCESSING_FAILED`.

### 3. TypeScript contract (`src/capture/types.ts`)
- Rename today's interface to `CaptureResultV1` (`version: 1`). Add `CaptureResultV2` (`version: 2`) with the fields
  above, typed exactly, including:
  - the confidence union;
  - the edge union;
  - the section label union;
  - `CaptureCurve` with doc comments stating metres / radians;
  - the attribute map type;
  - `CaptureSession`.
- `export type CaptureResult = CaptureResultV1 | CaptureResultV2`.
- Add `SCENE_TOO_LARGE`, `TOO_HOT` and `TRACKING_LOST` wherever native error codes are listed in TS (check
  `capture.ts` / tests). Do **not** add their UI messages yet; 06c does. The generic message already covers them.

### 4. Normalizer (`src/capture/normalizeCapture.ts`)
- Accept `version` 1 **and** 2 (`:170`); anything else stays `UNSUPPORTED_VERSION`.
- The geometry output must be **identical** for a v2 scan and the same scan stripped to v1. Add a test for this.
- Today objects can be dropped (`:336-354`) and the list is cut to 150 (`:366`, `:375`), so normalized indices do
  not match raw indices. Return a third field, `meta: { objects: CapturedObjectMeta[] }`, parallel to
  `input.capturedObjects`:
  - `CapturedObjectMeta = { sourceId: string; confidence?: Confidence; attributes?: CaptureAttributes; story?:
    number }`;
  - `sourceId` is the raw `identifier`; the other fields come from v2 and are absent for v1.
- `meta` is never sent to the API:
  - `store.ts` `reviewCapture` spreads the normalizer result into the store (`:32`). Add `meta` to `CaptureState` /
    `empty`.
  - Check `flow.ts` `saveCapture` still sends only `state.input`.
  - Check `setObjectVisible` keeps `meta` aligned (it maps by index and does not remove, so it does).
- Keep `sample.ts` as a v1 sample. Add `sampleScanV2()` derived from it, with sections, attributes on its sofa /
  table, confidence and a session block.
  - The `__DEV__` sample action keeps using v1.
  - Tests use both.

### 5. Golden test (`src/__tests__/captureGolden.test.ts`)
The key checks are a privacy whitelist. Branch them by version; do not loosen them.
- Top-level keys (`:46-55`):
  - v1: exactly today's list;
  - v2: today's list plus `sections`, `story`, `session`.
- Element keys (`:67-75`): v2 adds `confidence`, `story`, `completedEdges`, `polygonCorners`, `curve` (surfaces) and
  `attributes` (objects).
- Floor keys (`:78`): v2 adds `confidence`, `story`.
- Nested objects get exact-key checks too: `session`, attribute keys from the closed list, curve keys.

The synthetic v2 sample is **not** a real golden.
- Test it in a separate test file, `captureV2Contract.test.ts`.
- If it needs a fixture, keep it under `src/capture/__fixtures__/synthetic/`.
- Never add it to `__fixtures__/roomplan/manifest.json`; the 2–3 real recordings rule at `:32-36` stays.

`manifest.json` entries gain an optional `"version": 1 | 2` (default 1); the test checks it matches the file.

### 6. Fixture README (`src/capture/__fixtures__/roomplan/README.md`)
Note that recordings are now v2. In 06b the share becomes a real `.json` file; until then the text share still
works. Keep the instructions short.

## Tests
- **jest:**
  - the v2 contract test: whitelist keys, radians/sorted-edges shape on the sample;
  - normalizer v1 vs v2 equality;
  - `meta` alignment after a dropped object and after the 150 cap;
  - `UNSUPPORTED_VERSION` for version 3;
  - store: `meta` is set by `reviewCapture`, cleared by `discardCapture`, and absent from the save payload (extend
    the existing privacy assertion in `captureFlow.test.tsx`).
- **Swift:**
  - the SDK typecheck with warnings-as-errors (as in M7-01b);
  - prebuild + simulator pod build.

  There is no XCTest target. Keep the serializer's pure helpers (confidence / edge / attribute / curve mapping)
  small, so a reviewer can read them.

## Files
- `apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift`
- `apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift`
- `apps/mobile/src/capture/types.ts`, `normalizeCapture.ts`, `store.ts`, `sample.ts`, `capture.ts` (codes only, if
  listed there)
- `apps/mobile/src/__tests__/captureGolden.test.ts`, `captureNormalizer.test.ts`, `captureFlow.test.tsx`, new
  `captureV2Contract.test.ts`
- `apps/mobile/src/capture/__fixtures__/roomplan/README.md` (and `__fixtures__/synthetic/` if needed)
- new `docs/tasks/mobile/M7-06a-verification.md`

## Verify
Run:
- mobile `eslint src --max-warnings 0`, typecheck and full jest;
- `expo export --platform ios|android|web` (to `/tmp/keyif-m7-06a-export`);
- `pnpm --filter @keyif/mobile exec expo prebuild --platform ios`;
- the simulator-only pod build (command in `M7-01b-verification.md`, with `/tmp/keyif-m7-06a-*` paths);
- the Swift SDK typecheck.

Full `test:e2e:web` is needed only if a web-visible file changed (it should not).

Write `M7-06a-verification.md` with:
- the final v2 TypeScript type;
- the results table;
- the device QA steps for the owner: one real scan → open the review screen → share the raw JSON → check that v2
  keys appear;
- background and Cancel still work;
- force `SCENE_TOO_LARGE` if possible by scanning a very large space, else mark it "not observed".

## Architect review (must follow; these override anything above)

**Swift**
1. **Library evolution.** RoomPlan is built with library evolution and none of its enums are `@frozen`. Every
   `switch` over a RoomPlan enum needs `@unknown default`:
   - `Confidence` → `"low"`;
   - `Surface.Edge` → drop the edge;
   - `Instruction` → ignore;
   - `CaptureError` → `INTERRUPTED`.

   `Edge` and `Confidence` have no raw value, so map them with explicit switches.
2. **Concurrency.** `RoomCaptureHost` is MainActor-isolated, and its other delegate methods are `nonisolated` and hop
   to main (`RoomCaptureHost.swift` ≈ 146–183).
   - Declare `nonisolated func captureSession(_:didProvide:)`.
   - `Instruction` is not `Sendable`. Map it to `String?` (nil for `.normal`) and read `CACurrentMediaTime()` inside
     the nonisolated method. Capture only those values in `DispatchQueue.main.async { [weak self] in … }`.
   - Read `phase` and the timers only on main.
   - In `didEndWith`, map the error to a code string before the hop.
3. **Instruction timing.**
   - Count a transition only when the instruction differs from the current one. `.normal` closes the open interval.
   - Ignore instructions when `phase != .scanning`.
   - Record the start time where `run(configuration:)` is called.
   - Freeze the stats in `finish()`'s `.scanning` branch and keep them in a property. Pass them at confirm through a
     new signature, `RoomCaptureSerializer.serialize(_ room:, session:)`.
   - Reset them in `tearDown()`.
4. **Non-finite values.** Guard `curve` with `isFinite` (radius and angles) and omit the curve when it is not finite.
   A NaN would fail `isValidJSONObject` and end the scan with `PROCESSING_FAILED`.
5. **Two versions.** `CapturedRoom.version` (RoomPlan's own) is **not** exported. Top-level `version` is always our
   contract version, `2`.
6. **Typecheck command.** Record the exact Swift SDK typecheck command (`swiftc -typecheck … -warnings-as-errors`)
   in the verification doc.

**TypeScript**
7. **Version check:** `if (raw.version !== 1 && raw.version !== 2)`. The version-3 test casts
   `as unknown as CaptureResult`.
8. **Sample return types:** `sampleScan(): CaptureResultV1` and `sampleScanV2(): CaptureResultV2`, not the union.
9. **Store `meta`:** `CaptureState` declares `meta: CaptureMeta | null`, with `null` in `empty`. Add a comment that
   `meta.sourceId` keeps raw RoomPlan ids in memory only, until discard or save.
10. **Native error codes.** There is no TS list of them; `capture.ts` keeps `string`. Instead:
    - add the three codes to the list in `captureNative.test.ts` (≈ 53);
    - add a `captureFlow.test.tsx` case showing they display `capture.scanError`.

    `captureNative.test.ts` is added to Files.
11. **Privacy denylist** in `captureFlow.test.tsx`:
    - The body denylist (≈ 317–331) gains `meta`, `sourceId`, `sections`, `session`, `confidence`, `attributes`,
      `story`, `completedEdges`, `curve`, `polygonCorners`.
    - The per-geometry denylist (≈ 333–340) gains `sourceId`, `confidence`, `attributes`.
12. **Golden test.**
    - `manifest.json` is empty, so the golden file runs only `test.todo`. **`captureV2Contract.test.ts` is the only
      test that exercises the v2 whitelist.**
    - Still update the golden file: add `version?: 1 | 2` to `GoldenRoom`, branch `expect(raw.version).toBe(1)`
      (≈ 55), and use one allowed key list per element category (surface / door / object / floor). Objects get
      `confidence`, `story`, `attributes`.
13. **Equality test:** the v1-vs-v2 test compares both `input` and `warnings`.
