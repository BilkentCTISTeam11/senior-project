#!/bin/sh
set -eu
case "${CONFIGURATION:-}" in
  *Release*)
    # Fail before app resources are copied if pod install opted into private weights.
    if [ "${KEYIF_DETECTOR_INCLUDED:-0}" = "1" ]; then
      echo "error: Private RenodaDetector weights are configured for Release. Remove Detector/ and run pod install without KEYIF_DETECTOR."
      exit 1
    fi
    # Also reject an already-populated app bundle (including incremental builds).
    for app in "${BUILT_PRODUCTS_DIR}"/*.app; do
      if [ -e "$app/RenodaDetector.mlmodelc" ]; then
        echo "error: Private RenodaDetector weights found in a Release app bundle. Remove the model and clean the app build."
        exit 1
      fi
    done
    ;;
esac
