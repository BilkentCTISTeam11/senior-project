# M8-01b — review fixes (Swift/mobile + privacy reviews, 2026-10-20)

Apply all of the fixes below in `~/projects/keyif-mobile-m8`. The task file's restrictions still apply: no commit,
no device build, no Metro on 8081, and the model folder stays ignored.

**Reviewer verdicts:** no blockers, no pixel leaks.

## Must fix
1. **Model in Release builds (privacy).** The podspec currently adds the model whenever the file exists, so a
   Release or TestFlight archive built on this Mac would ship the weights.
   - Gate the resource on `File.exist?(...) && ENV['KEYIF_DETECTOR'] == '1'`, evaluated at `pod install`.
   - Keep the `Pod::UI.warn` when the model is included.
   - Add a guard script phase or a podspec `script_phase` that **fails a Release-configuration build** when
     `RenodaDetector.mlmodelc` is present in the app bundle. If that is not feasible in tonight's time box, add a
     clear `Pod::UI.warn` and document the manual check.
   - Update the morning steps and the verification doc:
     - with the model: `KEYIF_DETECTOR=1` prebuild/`pod install`;
     - cleanup: delete the folder, then run `pod install` without the variable.
2. **Decode cost and latency accounting.**
   - Read `strides`, `dataType` and the base pointer **once** per array, inside
     `withUnsafeBufferPointer(ofType:)` / `withUnsafeBytes`, so that pixel-buffer-backed arrays are handled
     correctly.
   - Add a `post` latency (decode, NMS, placement and fusion) to each `frames` row and to `stats` (p50/p95/max), next
     to `preprocess` and `inference`.
3. **Log coverage over the whole scan.**
   - Add `detectionRowsDropped` and `frameRowsDropped` counters to `stats`.
   - Once half of a cap is used, keep only every Nth frame's rows (N doubles each time the remaining budget halves),
     so the log covers the whole scan. Test this.
4. **Logged sizes in upright axes.** Compute the cluster/placement `size` from the **upright** box width and height
   (model-input box / scale), so that `size[0]` is the object's horizontal extent and `size[1]` its vertical extent
   in portrait. Test this.

## Should fix
5. If the class JSON fails to decode, set the status line to `CLASSES_INVALID` and add `classCount` to the `model`
   block.
6. Fusion matches clusters on the detector class (`cls`) plus the key, not on the key alone, so `spotlight` and
   `surface_spotlight` stay apart.
7. Overlay freshness becomes `max(1, 1.5 / effectiveRate)` seconds, so boxes do not blink at 1 Hz.
8. Rename `skippedTracking` to `unplacedTracking`, because it counts frames that were inferred but not placed.
9. In `capture.ts`, load `detectorClasses` only inside the `__DEV__` branch (`require`), so Release JS does not carry
   the table. Keep the tests green.
10. In the verification doc, state that:
    - the detector shares the frame tap's rate (2 Hz, 1 Hz at `.fair`), so field fps is not a model limit;
    - the first field check is "boxes appear on obvious objects", because the real model's output dtype and strides
      are only verified on device.

## Re-verify
- Rerun all of the following, then update `M8-01b-verification.md`:
  - mobile lint, typecheck and jest;
  - the Swift tests;
  - prebuild + Debug simulator build **with** `KEYIF_DETECTOR=1` and the model (model included);
  - prebuild without the variable (model absent from the generated resources);
  - the Release simulator check.
- Final state: `pod install` was run **with** `KEYIF_DETECTOR=1`, so the worktree is ready for the owner's Debug
  phone build.
- Reply briefly in Turkish.
