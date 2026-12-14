import { BLACK_LEVEL, EXPOSURE_KEY } from '../render/exposure';
// Type only: the rasterizer (and its WebP encoder) stays in the lazily loaded bake chunk.
import { type BakeTimeOfDayMode } from './atlasRasterizer';
import { type BakeManifest, type BakeTimeOfDayV2 } from './bake.api';

/**
 * S7-07a §5 / §9 items 2–3: the exposure of the baked camera, computed from the manifest alone (pure). The bake recorded
 * the displayed radiance's log-average and its adaptation share; this maps that log-average to Render's key 0.18, scaled
 * by the adaptation so a partially adapted night stays darker than the day (decision 3b default).
 */

/** Bounds of the baked camera's exposure (before `ACES_MATCH_EXPOSURE`). */
export const BAKED_EXPOSURE_MIN = 0.02;
export const BAKED_EXPOSURE_MAX = 20;

/**
 * `e = EXPOSURE_KEY · clamp(adaptation, 0, 1) / displayLogLuminance`, clamped; null when a field is missing, not finite, or
 * black (`displayLogLuminance ≤ BLACK_LEVEL`, the same 1e-6 as `BAKE_BLACK_LEVEL`). An adaptation of 0 is what the bake records
 * for a black scene, so it is null too.
 */
function timeOfDayExposure(entry: BakeTimeOfDayV2 | undefined): number | null {
  const adaptation = entry?.adaptation;
  const logLuminance = entry?.displayLogLuminance;
  if (typeof adaptation !== 'number' || !Number.isFinite(adaptation) || !(adaptation > 0)) return null;
  if (typeof logLuminance !== 'number' || !Number.isFinite(logLuminance) || !(logLuminance > BLACK_LEVEL)) return null;
  const e = (EXPOSURE_KEY * Math.min(1, adaptation)) / logLuminance;
  return Math.min(BAKED_EXPOSURE_MAX, Math.max(BAKED_EXPOSURE_MIN, e));
}

/**
 * The baked camera's exposure for one time of day, or null (stay on the legibility rig): a v1 manifest, or a day without
 * the S7-07a fields. A night that is missing or black (no lit fixture) uses the day's exposure, so the day/night toggle
 * never leaves ACES (§9 item 3).
 */
export function bakedExposure(manifest: BakeManifest | null | undefined, mode: BakeTimeOfDayMode): number | null {
  if (!manifest || manifest.version !== 2) return null;
  const day = timeOfDayExposure(manifest.day);
  if (day === null) return null;
  if (mode === 'day') return day;
  return timeOfDayExposure(manifest.night) ?? day;
}
