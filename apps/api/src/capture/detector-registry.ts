/**
 * M9-1a §5: shapes shared by the detector model registry (DetectorModel), its download endpoint and the register CLI. The
 * migration 20261111131000_detector_models repeats the version and digest rules as CHECKs.
 */

/** Part of the storage key and of the phone's cache path (architect review finding 6). */
export const DETECTOR_VERSION = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/** Lower-case hex sha256. */
export const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The phone refuses larger archives (§6.3); the registry does too. */
export const DETECTOR_MAX_BYTES = 64 * 1024 * 1024;

/** How long a model download link lives (§5). */
export const DETECTOR_URL_TTL_SECONDS = 300;

export const detectorStorageKey = (version: string): string => `models/detector/${version}.aar`;

/**
 * M9-1g: the Core ML compute units a model may require of the phone (MLComputeUnits names). Optional per model; absent means the
 * phone's own default (`all`). Repeated as a CHECK in migration 20261111136000 and as an allow-list in DetectorModelStore.swift.
 */
export const DETECTOR_COMPUTE_UNITS = ['all', 'cpuAndGPU', 'cpuOnly', 'cpuAndNeuralEngine'] as const;
export type DetectorComputeUnits = (typeof DETECTOR_COMPUTE_UNITS)[number];
