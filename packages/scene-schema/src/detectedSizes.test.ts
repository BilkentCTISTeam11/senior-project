import { describe, expect, it } from 'vitest';
import {
  DETECTOR_GROUND_CAP_DEFAULT,
  DETECTOR_GROUND_CAPS,
  DETECTOR_GROUND_GAP,
  FLAT_DETECTED_KEYS,
  detectedMarkSize,
  detectedSizeBounds,
  detectorClusterRadius,
  markSize,
  type AnchorType,
} from './index';

const ANCHORS: AnchorType[] = ['WALL', 'FLOOR', 'CEILING'];
const KEYS = [
  'decor.plant', 'decor.mirror', 'decor.wall_art', 'appliances.range_hood', 'textiles.curtain', 'climate.air_conditioner', 'climate.radiator',
  'lighting.chandelier', 'lighting.pendant', 'textiles.rug', 'lighting.ceiling', 'lighting.spotlight', 'lighting.track', 'seating.sofa', 'decor.vase',
];

describe('detectedSizeBounds', () => {
  it('pins the listed table (width, height) per key and anchor', () => {
    const b = (key: string, anchor: AnchorType, ceiling = 2.7) => {
      const x = detectedSizeBounds(key, anchor, ceiling);
      return [x.width, x.second];
    };
    expect(b('decor.plant', 'FLOOR')).toEqual([[0.15, 1.5], [0.2, 2.7]]);
    expect(b('decor.mirror', 'WALL')).toEqual([[0.2, 3], [0.2, 2.5]]);
    expect(b('decor.mirror', 'FLOOR')).toEqual([[0.3, 1], [0.5, 2.2]]);
    expect(b('decor.wall_art', 'WALL')).toEqual([[0.1, 3], [0.1, 2]]);
    expect(b('appliances.range_hood', 'WALL')).toEqual([[0.4, 1.5], [0.1, 1.2]]);
    expect(b('textiles.curtain', 'WALL')).toEqual([[0.4, 4], [1, 2.7]]);
    expect(b('climate.air_conditioner', 'WALL')).toEqual([[0.5, 1.4], [0.2, 0.5]]);
    expect(b('climate.air_conditioner', 'FLOOR')).toEqual([[0.3, 0.8], [0.5, 1.8]]);
    expect(b('climate.radiator', 'WALL')).toEqual([[0.3, 2.5], [0.2, 1]]);
    expect(b('lighting.chandelier', 'CEILING')).toEqual([[0.25, 1.5], [0.2, 1.5]]);
  });

  it('caps the height range at the ceiling', () => {
    expect(detectedSizeBounds('textiles.curtain', 'WALL', 2.5).second).toEqual([1, 2.5]);
    expect(detectedSizeBounds('decor.plant', 'FLOOR', 2.4).second).toEqual([0.2, 2.4]);
  });

  it('uses half-to-twice the default for unlisted keys and flat keys, with a 5 cm floor', () => {
    expect(detectedSizeBounds('seating.sofa', 'FLOOR', 2.7)).toEqual({ flat: false, width: [0.3, 1.2], second: [0.3, 1.2] });
    expect(detectedSizeBounds('lighting.spotlight', 'CEILING', 2.7)).toEqual({ flat: true, width: [0.05, 0.2], second: [0.05, 0.2] });
    expect(detectedSizeBounds('textiles.rug', 'FLOOR', 2.7)).toEqual({ flat: true, width: [1, 4], second: [0.7, 2.8] });
    expect(detectedSizeBounds('decor.mirror', 'CEILING', 2.7)).toEqual({ flat: false, width: [0.2, 0.8], second: [0.2, 0.8] });
  });

  it('agrees with detectedMarkSize: every output lies within the bounds and the extremes land exactly on them', () => {
    const probes = [0, 0.001, 0.05, 0.1, 0.3, 0.5, 0.9, 1.5, 2.5, 4, 9];
    for (const ceiling of [2.4, 2.7, 3.5]) {
      for (const key of KEYS) {
        for (const anchor of ANCHORS) {
          const bounds = detectedSizeBounds(key, anchor, ceiling);
          const lows: number[] = [];
          for (const a of probes) {
            for (const c of probes) {
              const out = detectedMarkSize(key, anchor, ceiling, [a, c]);
              const second = bounds.flat ? out.depth : out.height;
              expect(out.width).toBeGreaterThanOrEqual(bounds.width[0] - 1e-9);
              expect(out.width).toBeLessThanOrEqual(bounds.width[1] + 1e-9);
              expect(second).toBeGreaterThanOrEqual(bounds.second[0] - 1e-9);
              expect(second).toBeLessThanOrEqual(bounds.second[1] + 1e-9);
              lows.push(out.width);
            }
          }
          expect(Math.min(...lows)).toBeCloseTo(bounds.width[0], 9);
          expect(Math.max(...lows)).toBeCloseTo(bounds.width[1], 9);
          const tiny = detectedMarkSize(key, anchor, ceiling, [0.001, 0.001]);
          const huge = detectedMarkSize(key, anchor, ceiling, [99, 99]);
          expect(bounds.flat ? tiny.depth : tiny.height).toBeCloseTo(bounds.second[0], 9);
          expect(bounds.flat ? huge.depth : huge.height).toBeCloseTo(bounds.second[1], 9);
        }
      }
    }
  });

  it('flat keys are exactly FLAT_DETECTED_KEYS', () => {
    expect(FLAT_DETECTED_KEYS).toEqual(['textiles.rug', 'lighting.ceiling', 'lighting.spotlight', 'lighting.track']);
    for (const key of KEYS) expect(detectedSizeBounds(key, 'FLOOR', 2.7).flat).toBe(FLAT_DETECTED_KEYS.includes(key));
  });
});

describe('moved tables behave as before', () => {
  it('markSize keeps its defaults and the ceiling cap', () => {
    expect(markSize('textiles.curtain', 'WALL', 2.5)).toEqual({ width: 2, depth: 0.15, height: 2.4 });
    expect(markSize('textiles.curtain', 'WALL', 2)).toEqual({ width: 2, depth: 0.15, height: 2 });
    expect(markSize('structure.wall', 'WALL', 2.7)).toEqual({ width: 1.2, depth: 0.1, height: 2.7 });
    expect(markSize('seating.sofa', 'FLOOR', 2.7)).toEqual({ width: 0.6, depth: 0.6, height: 0.6 });
  });
  it('detectedMarkSize keeps the measured sides and the default depth', () => {
    expect(detectedMarkSize('decor.plant', 'FLOOR', 2.7, [0.6, 1.9])).toEqual({ width: 0.6, depth: 0.5, height: 1.9 });
    expect(detectedMarkSize('textiles.rug', 'FLOOR', 2.7, [9, 9])).toEqual({ width: 4, depth: 2.8, height: 0.01 });
  });
});

describe('native ground-merge constants (pinned against the Swift source in the mobile parity test)', () => {
  it('has the caps, the default, the gap and the radii', () => {
    expect(DETECTOR_GROUND_CAPS).toEqual({
      'decor.plant': 1.5, 'lighting.chandelier': 1.5, 'textiles.rug': 4, 'decor.mirror': 1, 'climate.air_conditioner': 0.8, 'climate.radiator': 2.5,
    });
    expect(DETECTOR_GROUND_CAP_DEFAULT).toBe(2);
    expect(DETECTOR_GROUND_GAP).toBe(0.15);
    expect([detectorClusterRadius('CEILING'), detectorClusterRadius('WALL'), detectorClusterRadius('FLOOR')]).toEqual([0.35, 0.4, 0.6]);
  });
});
