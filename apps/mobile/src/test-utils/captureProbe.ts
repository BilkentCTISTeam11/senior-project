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
    rerun: { status: 1, sceneDepthSupported: true, smoothedSceneDepthSupported: true },
    seconds: [{
      second: 0, durationSeconds: 1, rateHz: 2, thermal: 0, sampled: 2, dropped: 1, nilFrames: 0,
      duplicates: 1, sceneDepth: 2, smoothedSceneDepth: 1,
      tracking: { normal: 2, unavailable: 0, initializing: 0, excessiveMotion: 0,
        insufficientFeatures: 0, relocalizing: 0, unknown: 0 },
      slowSamples: 1, maxProcessingMs: 151, maxFrameGapMs: 500,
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
