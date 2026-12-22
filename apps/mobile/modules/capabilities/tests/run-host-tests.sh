#!/usr/bin/env bash
# Host-compiled Swift tests for the capabilities module (no simulator, no device, no camera).
# Usage: tests/run-host-tests.sh [name ...]   names: detector vote depth depthopt c4 lane laneopt crop surface color util scanstore evidence productcapture productreplay productcaptureopt devicekey  (default: all)
# `productcapture` also runs `productreplay` and `productcaptureopt` (the silhouette edge pass's cost, -O).
# `depthopt` is the depth test built with -O (KEYIF_HOST_OPTIMISED=1): the C4 evidence cost limit of 1 ms per frame is checked there.
# `lane` is the M9-1f surface lane test; `laneopt` is the same built with -O, where the lane cost budget (p95 <= 1.5 ms per inferred frame) is checked.
# `assert` needs a non-optimised build, hence -Onone. RoomDetectorTests takes an optional model path as its first argument
# (see docs/tasks/mobile/M8-01b-verification.md); it is skipped here.
set -e
here="$(cd "$(dirname "$0")" && pwd)"; ios="$here/../ios"; out="${TMPDIR:-/tmp}/keyif-host-tests"; mkdir -p "$out"
# OC-12 S7b review: the test binaries get the same TMPDIR the script writes under (Swift's FileManager.temporaryDirectory
# ignores TMPDIR on macOS, so the store checks read it themselves and fail without it).
export TMPDIR="${TMPDIR:-/tmp}"
cache="$out/module-cache"
build() { # name, sources...
  local name="$1"; shift
  xcrun swiftc ${OPT:--Onone} -D DEBUG -swift-version 5 -warnings-as-errors -module-cache-path "$cache" "$@" -o "$out/$name"
  "$out/$name"
}
# OC-12 P2.1: the live box replayed on recorded captures read by path (KEYIF_PRODUCT_REPLAY; skipped when unset).
productreplay() {
  build ProductCaptureReplayTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
    "$ios/RoomCropSelection.swift" "$ios/RoomCropGen.swift" "$ios/RoomScanStore.swift" "$ios/RoomCropStore.swift" "$ios/HomeCaptureMath.swift" \
    "$ios/HomeCaptureStore.swift" "$ios/ProductDepthCaptureStore.swift" "$ios/ProductCaptureMath.swift" "$ios/ProductDepthDiagnostics.swift" \
    "$ios/ProductCaptureControls.swift" "$ios/ProductCaptureMeasure.swift" "$ios/ProductCaptureAiImage.swift" "$ios/ProductCaptureTurn.swift" "$here/ProductCaptureReplayTests.swift"
}
# OC-12 P2 Code Review I4: the silhouette edge pass's cost on a 512 x 512 mask, built with -O (as `depthopt`).
productcaptureopt() {
  OPT=-O KEYIF_HOST_OPTIMISED=1 build ProductCaptureCostTestsOpt "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
    "$ios/RoomCropSelection.swift" "$ios/RoomCropGen.swift" "$ios/RoomScanStore.swift" "$ios/RoomCropStore.swift" "$ios/HomeCaptureMath.swift" \
    "$ios/HomeCaptureStore.swift" "$ios/ProductDepthCaptureStore.swift" "$ios/ProductCaptureMath.swift" "$ios/ProductDepthDiagnostics.swift" \
    "$ios/ProductCaptureControls.swift" "$ios/ProductCaptureMeasure.swift" "$ios/ProductCaptureAiImage.swift" "$ios/ProductCaptureTurn.swift" "$here/ProductCaptureCostTests.swift"
}
want=("$@"); [[ ${#want[@]} -eq 0 ]] && want=(detector vote depth depthopt c4 lane laneopt crop color util scanstore evidence productcapture devicekey)  # `surface` needs the M8-19 fold fixture in /tmp, so it is opt-in
for t in "${want[@]}"; do
  case $t in
    detector)
      build RoomDetectorTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomDetectorInput.swift" "$ios/DetectorModelStore.swift" "$here/RoomDetectorTests.swift" ;;
    vote)
      build RoomObjectVoteTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$here/RoomObjectVoteTests.swift" ;;
    depth)
      build RoomDepthShadowTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$here/RoomDepthShadowTests.swift" ;;
    depthopt)
      OPT=-O KEYIF_HOST_OPTIMISED=1 build RoomDepthShadowTestsOpt "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$here/RoomDepthShadowTests.swift" ;;
    c4)
      build RoomC4Tests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$here/RoomC4Tests.swift" ;;
    lane)
      build RoomSurfaceLaneTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$ios/RoomSurfaceLane.swift" "$here/RoomSurfaceLaneTests.swift" ;;
    laneopt)
      OPT=-O KEYIF_HOST_OPTIMISED=1 build RoomSurfaceLaneTestsOpt "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$ios/RoomSurfaceLane.swift" "$here/RoomSurfaceLaneTests.swift" ;;
    crop)
      build RoomCropTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomCropGen.swift" "$ios/RoomCropStore.swift" "$ios/RoomScanStore.swift" \
        "$here/RoomCropTests.swift" "$here/RoomCropGenTests.swift" ;;
    surface)
      build SurfacePlacementTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$here/SurfacePlacementTests.swift" ;;
    color)
      build RoomColorTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$here/RoomColorTests.swift" ;;
    util)
      build CaptureUtilitiesTests "$ios/CaptureUtilities.swift" "$here/CaptureUtilitiesTests.swift" ;;
    scanstore)
      build RoomScanStoreTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" "$ios/RoomCropSelection.swift" "$ios/RoomCropGen.swift" "$ios/RoomScanStore.swift" "$ios/RoomCropStore.swift" "$here/RoomScanStoreTests.swift" ;;
    evidence)  # OC-06 06c-1: frame selection and the encoder on real files (ImageIO on the host)
      build ObjectCaptureEvidenceTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/ObjectCaptureEvidence.swift" "$here/ObjectCaptureEvidenceTests.swift" ;;
    productcapture)  # OC-12 S4R-2: the guided product capture's maths and manifest v2 records; §19: diagnostics lines, button layout; §20: measure lines, AI crops
      build ProductCaptureMathTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomCropGen.swift" "$ios/RoomScanStore.swift" "$ios/RoomCropStore.swift" "$ios/HomeCaptureMath.swift" \
        "$ios/HomeCaptureStore.swift" "$ios/ProductDepthCaptureStore.swift" "$ios/ProductCaptureMath.swift" "$ios/ProductDepthDiagnostics.swift" \
        "$ios/ProductCaptureControls.swift" "$ios/ProductCaptureMeasure.swift" "$ios/ProductCaptureAiImage.swift" "$ios/ProductCaptureTurn.swift" "$here/ProductCaptureMathTests.swift"
      productreplay
      productcaptureopt ;;
    productreplay) productreplay ;;
    productcaptureopt) productcaptureopt ;;
    devicekey)
      build DeviceKeyTests "$ios/DeviceKey.swift" "$here/DeviceKeyTests.swift" ;;
    *) echo "unknown test $t"; exit 2 ;;
  esac
done
