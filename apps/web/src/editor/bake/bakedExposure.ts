import { BLACK_LEVEL, EXPOSURE_KEY, NIGHT_SHARE_MAX } from '../render/exposure';
// Type only: the rasterizer (and its WebP encoder) stays in the lazily loaded bake chunk.
import { type BakeTimeOfDayMode } from './atlasRasterizer';
import { type BakeManifest, type BakeTimeOfDayV2 } from './bake.api';

/**
 * S7-07a §5 / §9 items 2–3: the exposure of the baked camera, computed from the manifest alone (pure). The bake recorded
 * the displayed radiance's log-average and the share of the day level to display; this maps that log-average to Render's key
 * 0.18 times the share.
 *
 * S7-07c (owner decision 3b, layout C): night texels are stored at the day key, so the camera carries the whole night share
 * (`nightShare`, 0.15..1.6): a dim room is shown darker than day, a brightly lit one brighter. A v2 bake made before S7-07c
 * (night texels already darkened, share 0.5..1) still displays its old law: e then stays near the day's.
 */

/** Bounds of the baked camera's exposure (before `ACES_MATCH_EXPOSURE`). */
export const BAKED_EXPOSURE_MIN = 0.02;
export const BAKED_EXPOSURE_MAX = 20;

/** The baked camera of one time of day: exposure `e` (before `ACES_MATCH_EXPOSURE`) and the share of the day level it shows. */
export interface BakedCameraExposure {
  exposure: number;
  share: number;
}

/**
 * `share = clamp(adaptation, 0, maxShare)`, `e = EXPOSURE_KEY · share / displayLogLuminance`, clamped; null when a field is
 * missing, not finite, or black (`displayLogLuminance ≤ BLACK_LEVEL`, the same 1e-6 as `BAKE_BLACK_LEVEL`). An adaptation of 0 is
 * what the bake records for a black scene, so it is null too.
 */
function timeOfDay(entry: BakeTimeOfDayV2 | undefined, maxShare: number): BakedCameraExposure | null {
  const adaptation = entry?.adaptation;
  const logLuminance = entry?.displayLogLuminance;
  if (typeof adaptation !== 'number' || !Number.isFinite(adaptation) || !(adaptation > 0)) return null;
  if (typeof logLuminance !== 'number' || !Number.isFinite(logLuminance) || !(logLuminance > BLACK_LEVEL)) return null;
  const share = Math.min(maxShare, adaptation);
  const e = (EXPOSURE_KEY * share) / logLuminance;
  return { exposure: Math.min(BAKED_EXPOSURE_MAX, Math.max(BAKED_EXPOSURE_MIN, e)), share };
}

/**
 * The baked camera for one time of day, or null (stay on the legibility rig): a v1 manifest, or a day without the S7-07a
 * fields. The day's share is at most 1 (day is unchanged, S7-07c); the night's at most `NIGHT_SHARE_MAX`. A night that is
 * missing or black (no lit fixture) uses the day's camera, so the day/night toggle never leaves ACES (§9 item 3).
 */
export function bakedCamera(manifest: BakeManifest | null | undefined, mode: BakeTimeOfDayMode): BakedCameraExposure | null {
  if (!manifest || manifest.version !== 2) return null;
  const day = timeOfDay(manifest.day, 1);
  if (day === null) return null;
  if (mode === 'day') return day;
  return timeOfDay(manifest.night, NIGHT_SHARE_MAX) ?? day;
}

/** The baked camera's exposure for one time of day (`bakedCamera(...).exposure`), or null. */
export function bakedExposure(manifest: BakeManifest | null | undefined, mode: BakeTimeOfDayMode): number | null {
  return bakedCamera(manifest, mode)?.exposure ?? null;
}

/** The share of the day level the baked camera shows for one time of day (1 by day and for the day fallback), or null. */
export function bakedShare(manifest: BakeManifest | null | undefined, mode: BakeTimeOfDayMode): number | null {
  return bakedCamera(manifest, mode)?.share ?? null;
}
