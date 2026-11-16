import type { AnchorType } from './index';

/**
 * M9-7b S1a-1: the detector size tables, moved here from `apps/mobile/src/capture/markDefaults.ts` so that the capture normaliser
 * (mobile) and the apply-side hints (scene-engine, worker) read one table. Mobile re-exports `markSize`, `FLAT_DETECTED_KEYS` and
 * `detectedMarkSize` unchanged and a parity test pins the re-export (and the native ground-merge constants, below).
 */

const sizes: Record<string, readonly [number, number, number]> = {
  'lighting.chandelier': [0.6, 0.6, 0.6], 'lighting.pendant': [0.35, 0.35, 0.5],
  'lighting.spotlight': [0.1, 0.1, 0.05], 'textiles.curtain': [2, 0.15, 2.4],
  'climate.air_conditioner': [0.9, 0.25, 0.3], 'textiles.rug': [2, 1.4, 0.01],
  'climate.radiator': [1, 0.1, 0.6],
};
const generic: Record<AnchorType, readonly [number, number, number]> = {
  FLOOR: [0.6, 0.6, 0.6], WALL: [0.6, 0.15, 0.6], CEILING: [0.4, 0.4, 0.4], SURFACE: [0.3, 0.3, 0.3],
};
export function markSize(key: string, anchor: AnchorType, ceiling: number) {
  const [width, depth, height] = key === 'structure.wall' ? [1.2, 0.1, ceiling]
    : key === 'structure.column' ? [0.4, 0.4, ceiling] : sizes[key] ?? generic[anchor];
  return { width, depth, height: Math.min(height, ceiling) };
}
/** Flat detector keys: the box's second side is a foreshortened depth, not a height. */
export const FLAT_DETECTED_KEYS: readonly string[] = ['textiles.rug', 'lighting.ceiling', 'lighting.spotlight', 'lighting.track'];
interface DetectedSizeSpec {
  /** Default width, depth, height in metres; only the unmeasured side (the depth) comes from here for a measured box. */
  readonly size: readonly [number, number, number];
  readonly width: readonly [number, number];
  readonly height: readonly [number, number];
}
/**
 * Per-key defaults and measured ranges (M9-1a fixes A5, from the owner's living-room scan). A key listed under an
 * anchor applies to that anchor only; `ANY` covers every anchor. Unlisted keys and FLAT_DETECTED_KEYS keep the
 * half-to-twice-default rule.
 */
const DETECTED_SIZES: Readonly<Record<string, Readonly<Partial<Record<AnchorType | 'ANY', DetectedSizeSpec>>>>> = {
  'decor.plant': { ANY: { size: [0.5, 0.5, 1], width: [0.15, 1.5], height: [0.2, 2.8] } },
  'decor.mirror': {
    WALL: { size: [0.6, 0.05, 0.9], width: [0.2, 3], height: [0.2, 2.5] },
    FLOOR: { size: [0.6, 0.05, 1.6], width: [0.3, 1], height: [0.5, 2.2] },
  },
  'decor.wall_art': { ANY: { size: [0.6, 0.05, 0.5], width: [0.1, 3], height: [0.1, 2] } },
  'appliances.range_hood': { ANY: { size: [0.6, 0.45, 0.6], width: [0.4, 1.5], height: [0.1, 1.2] } },
  'textiles.curtain': { ANY: { size: [1.4, 0.15, 2.4], width: [0.4, 4], height: [1, 3.2] } },
  'climate.air_conditioner': {
    WALL: { size: [0.9, 0.25, 0.3], width: [0.5, 1.4], height: [0.2, 0.5] },
    FLOOR: { size: [0.5, 0.4, 1.7], width: [0.3, 0.8], height: [0.5, 1.8] },
  },
  'climate.radiator': { ANY: { size: [1, 0.1, 0.6], width: [0.3, 2.5], height: [0.2, 1] } },
  'lighting.chandelier': { ANY: { size: [0.6, 0.6, 0.6], width: [0.25, 1.5], height: [0.2, 1.5] } },
};
/**
 * A detected box keeps the measured sides it can see: width and height for upright keys, width and depth for flat
 * keys; the third side comes from the defaults. Listed keys use their own range per side; the rest stay within half
 * and twice their default. Every side is at least 5 cm and heights never exceed the ceiling.
 */
export function detectedMarkSize(key: string, anchor: AnchorType, ceiling: number, measured: readonly [number, number]) {
  const spec = FLAT_DETECTED_KEYS.includes(key) ? undefined : DETECTED_SIZES[key]?.[anchor] ?? DETECTED_SIZES[key]?.ANY;
  if (spec) {
    const within = (value: number, [min, max]: readonly [number, number]) => Math.max(0.05, Math.min(max, Math.max(min, value)));
    return { width: within(measured[0], spec.width), depth: Math.max(0.05, spec.size[1]), height: Math.min(within(measured[1], spec.height), ceiling) };
  }
  const base = markSize(key, anchor, ceiling);
  const fit = (value: number, reference: number) => Math.max(0.05, Math.min(reference * 2, Math.max(reference * 0.5, value)));
  return FLAT_DETECTED_KEYS.includes(key)
    ? { width: fit(measured[0], base.width), depth: fit(measured[1], base.depth), height: base.height }
    : { width: fit(measured[0], base.width), depth: base.depth, height: Math.min(fit(measured[1], base.height), ceiling) };
}

export interface DetectedSizeBounds {
  /** Flat keys measure width and depth (`second` is the depth range); upright keys measure width and height. */
  readonly flat: boolean;
  /** The smallest and largest width `detectedMarkSize` can return for this key and anchor. */
  readonly width: readonly [number, number];
  /** The same for the second measured side: the depth (flat) or the height (upright, capped at the ceiling). */
  readonly second: readonly [number, number];
}
/**
 * The ranges `detectedMarkSize` clamps a measured box into, derived from the same table, so that a saved width or height sitting exactly on
 * a bound can be read as "clamped by the normaliser" (M9-7b rule 6). Same 5 cm floor and ceiling cap as `detectedMarkSize`.
 */
export function detectedSizeBounds(key: string, anchor: AnchorType, ceiling: number): DetectedSizeBounds {
  const flat = FLAT_DETECTED_KEYS.includes(key);
  const spec = flat ? undefined : DETECTED_SIZES[key]?.[anchor] ?? DETECTED_SIZES[key]?.ANY;
  const floor = (range: readonly [number, number]): readonly [number, number] => [Math.max(0.05, range[0]), Math.max(0.05, range[1])];
  if (spec) return { flat: false, width: floor(spec.width), second: capped(floor(spec.height), ceiling) };
  const base = markSize(key, anchor, ceiling);
  const half = (reference: number): readonly [number, number] => floor([reference * 0.5, reference * 2]);
  return flat
    ? { flat: true, width: half(base.width), second: half(base.depth) }
    : { flat: false, width: half(base.width), second: capped(half(base.height), ceiling) };
}
const capped = (range: readonly [number, number], ceiling: number): readonly [number, number] => [Math.min(range[0], ceiling), Math.min(range[1], ceiling)];

/**
 * The native ground merge (`RoomDetectorMath.swift`: `detectorClusterRadius`, `detectorGroundCaps`, `detectorGroundCapDefault`,
 * `detectorGroundGap`), replayed by M9-7b rule 4 (R5) for rooms captured before the merge existed. A parity test in the mobile package
 * pins every number against the Swift source.
 */
export const DETECTOR_GROUND_CAPS: Readonly<Record<string, number>> = Object.freeze({
  'decor.plant': 1.5, 'lighting.chandelier': 1.5, 'textiles.rug': 4, 'decor.mirror': 1, 'climate.air_conditioner': 0.8, 'climate.radiator': 2.5,
});
export const DETECTOR_GROUND_CAP_DEFAULT = 2;
export const DETECTOR_GROUND_GAP = 0.15;
/** The merge radius of a cluster by anchor: ceiling 0.35 m, wall 0.4 m, anything else (floor) 0.6 m. */
export function detectorClusterRadius(anchor: AnchorType): number {
  return anchor === 'CEILING' ? 0.35 : anchor === 'WALL' ? 0.4 : 0.6;
}
