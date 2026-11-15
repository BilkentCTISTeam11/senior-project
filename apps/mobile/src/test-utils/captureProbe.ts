import type { CaptureProbe } from '../capture/types';

/** Numeric-only DEBUG example, separate from production sample scans. */
export function captureProbe(): CaptureProbe {
  return {
    setup: 3,
    floors: [{ y: 0, area: 20 }, { y: 0.4, area: 2 }],
    durationSeconds: 6.5,
    configurations: [0, 5].map((seconds) => ({
      seconds, available: true, worldTracking: true, frameSemantics: 24,
      planeDetection: 3, sceneReconstruction: 1, videoWidth: 1920, videoHeight: 1440, videoFps: 60,
    })),
    rerun: { status: 1, sceneDepthSupported: true, smoothedSceneDepthSupported: true, delaySeconds: 5, sceneReconstructionBefore: 24, sceneReconstructionApplied: 27 },
    depth: {
      available: true, framesUsed: 40, pointsUsed: 52000, skippedFormat: 0, normalAngleP50Deg: 3.5,
      copyMs: { p50: 0.6, p95: 1.2, max: 2 }, processMs: { p50: 6, p95: 11, max: 14 },
      upHeights: [{ y: 0.01, count: 9000 }, { y: 0.31, count: 2400 }], downHeights: [{ y: 2.51, count: 3000 }, { y: 2.31, count: 800 }],
      floorDeltaCm: [0, 0], upLevelsCm: [{ cm: 0, count: 9000 }, { cm: 30, count: 2400 }],
      downLevelsCm: [{ cm: -20, count: 800 }, { cm: 0, count: 3000 }],
    },
    mesh: {
      available: true, timedOut: false, anchors: 6, faces: 12000, vertices: 7000, bytes: 4_000_000, copyMs: 12, processMs: 30,
      footprintBeforeMb: 300, footprintPeakMb: 304, footprintAfterMb: 301, classificationAvailable: true,
      classes: [0, 100, 4000, 200, 0, 0, 0, 10], upFaces: 5000, downFaces: 4000, verticalFaces: 3000,
      upHeights: [{ y: 0.01, areaM2: 18 }, { y: 0.31, areaM2: 2 }], downHeights: [{ y: 2.51, areaM2: 16 }],
      floorDeltaCm: [0, 0], upLevelsCm: [{ cm: 0, areaM2: 18 }, { cm: 30, areaM2: 2 }],
    },
    seconds: [{
      second: 0, durationSeconds: 1, rateHz: 2, thermal: 0, sampled: 2, dropped: 1, nilFrames: 0,
      duplicates: 1, sceneDepth: 2, smoothedSceneDepth: 1,
      tracking: { normal: 2, unavailable: 0, initializing: 0, excessiveMotion: 0,
        insufficientFeatures: 0, relocalizing: 0, unknown: 0 },
      slowSamples: 1, maxProcessingMs: 151, maxFrameGapMs: 500,
      meshAnchors: 4, meshFaces: 1200, planeAnchors: 2, planeFloor: 1, planeCeiling: 0, planeOther: 1, anchorReadMs: 0.4,
    }],
    pixelBuffer: { available: true, format: 875704438, width: 1920, height: 1440 },
    walls: {
      liveCount: 2, processedCount: 2, matchedByIdentifier: 1, unmatchedLive: 0, unmatchedProcessed: 0,
      pairs: [{ byIdentifier: true, centroidCm: 10, yawDegrees: 0 },
        { byIdentifier: false, centroidCm: 20, yawDegrees: 2 }],
      medianCentroidCm: 15, maxCentroidCm: 20, medianYawDegrees: 1, maxYawDegrees: 2,
      fit: { available: true, yawDegrees: 1, translationXCm: 10, translationYCm: 0,
        translationZCm: 5, rmsCm: 2 },
    },
    outcome: { started: true, processingSucceeded: true, instructionTransitions: 3,
      deviceTooHot: false, errors: [{ seconds: 1, code: 7, roomPlanCode: 0 }] },
  };
}

/** LV-0a-era probe: none of the LV-0b keys (anchor counts, rerun delay/bits, depth, mesh). */
export function legacyCaptureProbe(): CaptureProbe {
  const { depth: _depth, mesh: _mesh, ...probe } = captureProbe();
  const { delaySeconds: _delay, sceneReconstructionBefore: _before, sceneReconstructionApplied: _applied, ...rerun } = probe.rerun;
  return {
    ...probe,
    rerun,
    seconds: probe.seconds.map((second) => {
      const { meshAnchors: _a, meshFaces: _b, planeAnchors: _c, planeFloor: _d, planeCeiling: _e, planeOther: _f, anchorReadMs: _g, ...rest } = second;
      return rest;
    }),
  };
}

/** LV-1 `level*` summary as it reaches JS (numbers only, no grid). */
export function levelCaptureProbe(): CaptureProbe {
  return {
    ...captureProbe(),
    setup: 5,
    level: {
      version: 1,
      available: true,
      stride: 2,
      interrupted: false,
      mixedCells: 12,
      slopeCells: 340,
      gridSectionsDropped: false,
      processMs: { p50: 3, p95: 9, max: 14 },
      registration: { live: { available: true, yawDeg: 0.4, originTranslationCm: [1.2, -0.8], fitDegenerate: false } },
      coverage: { floor: { fraction: 0.86, areaM2: 31.5 } },
    },
  };
}
