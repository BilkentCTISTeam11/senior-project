#!/usr/bin/env bash
# Host-compiled Swift tests for the capabilities module (no simulator, no device, no camera).
# Usage: tests/run-host-tests.sh [name ...]   names: detector vote depth depthopt c4 lane laneopt crop surface color util scanstore planopt livebox liveboxopt liveplan proxy proxyopt proxyrel homepipe home  (default: all)
# `homepipe` (M9-2 N1) is the pure core of the home-capture detector pipeline (run state with the always-firing join, the room file's `marks` field, the home raw scan, the reseat, the start options); `home` is the P3-2b home capture phase machine, store and bridge validation (M9-2 N4 adds the `marks` strip cases).
# `planopt` (M9-6 S0) is the cached-median equivalence test plus the live mark plan cost gate, built with -O (KEYIF_HOST_OPTIMISED=1); KEYIF_PRINT_GOLDENS=1 prints the fixture fingerprints instead of checking them.
# `liveplan` (M9-6 S1-core) is the live mark plan -> boxes test on the seeded fixtures (see = get, RoomPlan overlap, manual proximity, outside room, merges, no cap).
# `livebox` (M9-6 S1-core) is the pure live-box test (projection round trip with the marking path, clipping, edges, tracker, chips, mailboxes); `liveboxopt` is the same built with -O,
# where the per-tick cost budget (p95 <= 0.3 ms for 120 tracks) is checked. They compile the crop and lane sources too: the box builder `detectorClusterBox` lives in RoomCropGen.swift.
# `proxy` (M9-7b P1) is the 3D proxy box test on SYNTHETIC rendered depth (back-projection and rejection, voxel stores, fit, rows, flag-off equivalence); `proxyopt` is the same built with -O
# (KEYIF_HOST_OPTIMISED=1), where the cost gates are checked (< 1 ms per frame, fit of 12 dirty stores <= 5 ms, snapshot of 96 stores <= 60 ms, memory <= 2.5 MB). Both compile the crop sources:
# the ray box `detectorClusterBox` lives in RoomCropGen.swift. `proxyrel` compiles the pure sources WITHOUT -D DEBUG (the Release configuration) and asserts the shadow switch is off and the block unchanged.
# `depthopt` is the depth test built with -O (KEYIF_HOST_OPTIMISED=1): the C4 evidence cost limit of 1 ms per frame is checked there.
# `lane` is the M9-1f surface lane test; `laneopt` is the same built with -O, where the lane cost budget (p95 <= 1.5 ms per inferred frame) is checked.
# `assert` needs a non-optimised build, hence -Onone. RoomDetectorTests takes an optional model path as its first argument
# (see docs/tasks/mobile/M8-01b-verification.md); it is skipped here.
set -e
here="$(cd "$(dirname "$0")" && pwd)"; ios="$here/../ios"; out="${TMPDIR:-/tmp}/keyif-host-tests"; mkdir -p "$out"
cache="$out/module-cache"
build() { # name, sources...
  local name="$1"; shift
  local debug=(-D DEBUG); [[ -n "${NODEBUG:-}" ]] && debug=()   # `proxyrel` builds the Release configuration (no DEBUG)
  xcrun swiftc ${OPT:--Onone} "${debug[@]}" -swift-version 5 -warnings-as-errors -module-cache-path "$cache" "$@" -o "$out/$name"
  "$out/$name"
}
want=("$@"); [[ ${#want[@]} -eq 0 ]] && want=(detector vote depth depthopt c4 lane laneopt crop color util scanstore planopt livebox liveboxopt liveplan proxy proxyopt proxyrel homepipe home)  # `surface` needs the M8-19 fold fixture in /tmp, so it is opt-in
# M9-6: the pure live-box maths and its box builder need the lane, crop and scan-store sources besides the detector maths.
livebox_sources=("$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" "$ios/RoomCropSelection.swift"
  "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$ios/RoomSurfaceLane.swift" "$ios/RoomCropGen.swift"
  "$ios/RoomCropStore.swift" "$ios/RoomScanStore.swift" "$ios/RoomLiveBoxMath.swift")
proxy_sources=("$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" "$ios/RoomCropSelection.swift"
  "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$ios/RoomCropGen.swift" "$ios/RoomCropStore.swift" "$ios/RoomScanStore.swift"
  "$ios/RoomProxyBoxMath.swift" "$here/RoomPlanFixtures.swift")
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
    planopt)
      OPT=-O KEYIF_HOST_OPTIMISED=1 build RoomPlanPerfTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" \
        "$ios/RoomCropSelection.swift" "$ios/RoomObjectVoteMath.swift" "$ios/RoomDepthShadowMath.swift" "$ios/RoomDepthCopy.swift" "$here/RoomPlanFixtures.swift" "$here/RoomPlanPerfTests.swift" ;;
    livebox)
      build RoomLiveBoxTests "${livebox_sources[@]}" "$here/RoomLiveBoxTests.swift" ;;
    liveboxopt)
      OPT=-O KEYIF_HOST_OPTIMISED=1 build RoomLiveBoxTestsOpt "${livebox_sources[@]}" "$here/RoomLiveBoxTests.swift" ;;
    liveplan)
      build LivePlanTests "${livebox_sources[@]}" "$here/RoomPlanFixtures.swift" "$here/LivePlanTests.swift" ;;
    proxy)
      build RoomProxyTests "${proxy_sources[@]}" "$here/RoomProxyTests.swift" ;;
    proxyopt)
      OPT=-O KEYIF_HOST_OPTIMISED=1 build RoomProxyTestsOpt "${proxy_sources[@]}" "$here/RoomProxyTests.swift" ;;
    proxyrel)
      NODEBUG=1 build RoomProxyReleaseTests "${proxy_sources[@]}" "$here/RoomProxyReleaseTests.swift" ;;
    surface)
      build SurfacePlacementTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$here/SurfacePlacementTests.swift" ;;
    color)
      build RoomColorTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$here/RoomColorTests.swift" ;;
    util)
      build CaptureUtilitiesTests "$ios/CaptureUtilities.swift" "$here/CaptureUtilitiesTests.swift" ;;
    scanstore)
      build RoomScanStoreTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" "$ios/RoomCropSelection.swift" "$ios/RoomCropGen.swift" "$ios/RoomScanStore.swift" "$ios/RoomCropStore.swift" "$here/RoomScanStoreTests.swift" ;;
    homepipe)
      build RoomCapturePipelineTests "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" "$ios/RoomDetectorMath.swift" "$ios/RoomDetectorInput.swift" "$ios/DetectorModelStore.swift" \
        "$ios/RoomScanStore.swift" "$here/RoomCropStoreStub.swift" "$ios/RoomCapturePipelineMath.swift" "$here/RoomCapturePipelineTests.swift" ;;
    home)
      build HomeCaptureTests "$ios/CaptureUtilities.swift" "$ios/RoomScanStore.swift" "$here/RoomCropStoreStub.swift" "$ios/HomeCaptureMath.swift" "$ios/HomeCaptureStore.swift" "$here/HomeCaptureTests.swift" ;;
    *) echo "unknown test $t"; exit 2 ;;
  esac
done
