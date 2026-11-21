#!/usr/bin/env bash
# Regenerates pre-c4-rows.json from the code BEFORE M9-1d C4 (the parent of the C4 commit ad492e1e). Only needed if snapshot-input.json changes;
# the expected rows are never produced by the current code. Usage: tests/c4-golden/regen.sh
set -e
here="$(cd "$(dirname "$0")" && pwd)"; ios="$here/../../ios"; out="${TMPDIR:-/tmp}/keyif-c4-golden"; mkdir -p "$out"
git -C "$here" show ad492e1e~1:apps/mobile/modules/capabilities/ios/RoomDetectorMath.swift > "$out/RoomDetectorMath.swift"
xcrun swiftc -Onone -swift-version 5 -module-cache-path "$out/module-cache" "$ios/CaptureUtilities.swift" "$ios/SurfacePlacement.swift" "$ios/RoomColorMath.swift" \
  "$out/RoomDetectorMath.swift" "$here/PreC4Rows.swift" -o "$out/PreC4Rows"
"$out/PreC4Rows" "$here/snapshot-input.json" > "$here/pre-c4-rows.json"
echo "wrote $here/pre-c4-rows.json"
