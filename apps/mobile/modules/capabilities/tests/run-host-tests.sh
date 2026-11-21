#!/usr/bin/env bash
# Host-compiled Swift tests for the capabilities module (no simulator, no device, no camera).
# Usage: tests/run-host-tests.sh [name ...]   names: detector vote depth depthopt c4 lane laneopt crop surface color util scanstore level levelbridge levelprobe levelextract levelextractopt  (default: all except the LV level ones, which are opt-in: `tests/run-host-tests.sh level levelbridge levelprobe levelextract`)
# `levelextract` (LV-2b) generates SYNTHETIC grids with the Python reference (tests/LevelExtractorParityGen.py, into a scratch folder, nothing in the repo) and
# feeds identical inputs to the Swift floor extractor: regions, elevations, edges. `levelextractopt` is the same built with -O (timing). KEYIF_LV2B_SEEDS=N: N seeds per case.
# `depthopt` is the depth test built with -O (KEYIF_HOST_OPTIMISED=1): the C4 evidence cost limit of 1 ms per frame is checked there.
# `lane` is the M9-1f surface lane test; `laneopt` is the same built with -O, where the lane cost budget (p95 <= 1.5 ms per inferred frame) is checked.
# `assert` needs a non-optimised build, hence -Onone. RoomDetectorTests takes an optional model path as its first argument
# (see docs/tasks/mobile/M8-01b-verification.md); it is skipped here.
set -e
here="$(cd "$(dirname "$0")" && pwd)"; ios="$here/../ios"; out="${TMPDIR:-/tmp}/keyif-host-tests"; mkdir -p "$out"
cache="$out/module-cache"
build() { # name, sources...
  local name="$1"; shift
  xcrun swiftc ${OPT:--Onone} -D DEBUG -swift-version 5 -warnings-as-errors -module-cache-path "$cache" "$@" -o "$out/$name"
  "$out/$name"
}
want=("$@"); [[ ${#want[@]} -eq 0 ]] && want=(detector vote depth depthopt c4 lane laneopt crop color util scanstore)  # `surface` needs the M8-19 fold fixture in /tmp, so it is opt-in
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
    level)
      build LevelGridTests "$ios/LevelProbeMath.swift" "$ios/LevelExtractor.swift" "$ios/LevelGridMath.swift" "$here/LevelGridTests.swift" ;;
    levelbridge)
      build LevelGridBridgeTests "$ios/LevelProbeMath.swift" "$ios/LevelExtractor.swift" "$ios/LevelGridMath.swift" "$here/LevelGridBridgeTests.swift" ;;
    levelprobe)
      build LevelProbeTests "$ios/LevelProbeMath.swift" "$here/LevelProbeTests.swift" ;;
    levelextract|levelextractopt)
      fixtures="$out/lv2b-fixtures"
      python3 -I -B "$here/LevelExtractorParityGen.py" "$fixtures" $([[ -n "${KEYIF_LV2B_SEEDS:-}" ]] && echo "--all --seeds $KEYIF_LV2B_SEEDS") > "$out/lv2b-gen.log"
      tail -1 "$out/lv2b-gen.log"
      xcrun swiftc $([[ $t == levelextractopt ]] && echo -O || echo -Onone) -D DEBUG -swift-version 5 -warnings-as-errors -module-cache-path "$cache" "$ios/LevelExtractor.swift" "$here/LevelExtractorTests.swift" -o "$out/LevelExtractorTests"
      "$out/LevelExtractorTests" "$fixtures/lv2b-fixtures.json" ;;
    *) echo "unknown test $t"; exit 2 ;;
  esac
done
