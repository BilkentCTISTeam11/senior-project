import { detectedMarkSize } from '../capture/markDefaults';

const CEILING = 2.7;
const size = (key: string, anchor: 'WALL' | 'FLOOR' | 'CEILING', measured: [number, number], ceiling = CEILING) => detectedMarkSize(key, anchor, ceiling, measured);

describe('per-key detected sizes (M9-1a fixes A5)', () => {
  it.each([
    // key, anchor, [w, h] below the range, [w, h] above it, depth
    ['decor.plant', 'FLOOR', [0.05, 0.05], [3, 5], 0.5, [0.15, 0.2], [1.5, 2.8]],
    ['decor.mirror', 'WALL', [0.05, 0.05], [5, 5], 0.05, [0.2, 0.2], [3, 2.5]],
    ['decor.mirror', 'FLOOR', [0.05, 0.05], [5, 5], 0.05, [0.3, 0.5], [1, 2.2]],
    ['decor.wall_art', 'WALL', [0.01, 0.01], [5, 5], 0.05, [0.1, 0.1], [3, 2]],
    ['appliances.range_hood', 'WALL', [0.1, 0.01], [5, 5], 0.45, [0.4, 0.1], [1.5, 1.2]],
    ['textiles.curtain', 'WALL', [0.1, 0.1], [9, 9], 0.15, [0.4, 1], [4, 3.2]],
    ['climate.air_conditioner', 'WALL', [0.1, 0.01], [5, 5], 0.25, [0.5, 0.2], [1.4, 0.5]],
    ['climate.air_conditioner', 'FLOOR', [0.1, 0.1], [5, 5], 0.4, [0.3, 0.5], [0.8, 1.8]],
    ['climate.radiator', 'WALL', [0.1, 0.01], [5, 5], 0.1, [0.3, 0.2], [2.5, 1]],
    ['lighting.chandelier', 'CEILING', [0.1, 0.1], [5, 5], 0.6, [0.25, 0.2], [1.5, 1.5]],
  ] as const)('%s on %s clamps each measured side to its own range', (key, anchor, low, high, depth, min, max) => {
    const small = size(key, anchor, [low[0], low[1]], 9);
    expect([small.width, small.height]).toEqual(min);
    const big = size(key, anchor, [high[0], high[1]], 9);
    expect([big.width, big.height]).toEqual(max);
    expect(small.depth).toBe(depth);
    expect(big.depth).toBe(depth);
  });
  it('keeps a measured value inside the range as measured', () => {
    expect(size('decor.plant', 'FLOOR', [0.6, 1.9])).toEqual({ width: 0.6, depth: 0.5, height: 1.9 });
    expect(size('decor.mirror', 'WALL', [2.2, 1.1])).toEqual({ width: 2.2, depth: 0.05, height: 1.1 });
    expect(size('appliances.range_hood', 'WALL', [0.62, 0.35])).toEqual({ width: 0.62, depth: 0.45, height: 0.35 });
    expect(size('textiles.curtain', 'WALL', [1.2, 2.2])).toEqual({ width: 1.2, depth: 0.15, height: 2.2 });
  });
  it('caps heights by the ceiling and keeps every side at least 5 cm', () => {
    expect(size('textiles.curtain', 'WALL', [1, 3.2], 2.5).height).toBe(2.5);
    expect(size('decor.plant', 'FLOOR', [1, 2.8], 2.4).height).toBe(2.4);
    expect(Object.values(size('decor.wall_art', 'WALL', [0.001, 0.001]))).not.toContain(0);
    expect(size('decor.wall_art', 'WALL', [0.001, 0.001]).width).toBeGreaterThanOrEqual(0.05);
  });
  it('uses the anchor-specific table, and the old half-to-twice rule for other anchors and unlisted keys', () => {
    expect(size('decor.mirror', 'WALL', [2, 1.5])).not.toEqual(size('decor.mirror', 'FLOOR', [2, 1.5]));
    // Mirror on the ceiling is unlisted: generic CEILING default 0.4 -> [0.2, 0.8].
    expect(size('decor.mirror', 'CEILING', [5, 5])).toEqual({ width: 0.8, depth: 0.4, height: 0.8 });
    expect(size('seating.sofa', 'FLOOR', [0.1, 5])).toEqual({ width: 0.3, depth: 0.6, height: 1.2 });
  });
  it('leaves the flat keys on their depth rule', () => {
    expect(size('textiles.rug', 'FLOOR', [9, 9])).toEqual({ width: 4, depth: 2.8, height: 0.01 });
    expect(size('lighting.spotlight', 'CEILING', [0.01, 0.01])).toEqual({ width: 0.05, depth: 0.05, height: 0.05 });
  });
  it('shows the owner-scan failures fixed: a 220 cm mirror, a tall plant, a wide hood and a tall curtain survive', () => {
    expect(size('decor.mirror', 'WALL', [2.2, 0.9]).width).toBe(2.2);
    expect(size('decor.plant', 'FLOOR', [0.5, 1.9]).height).toBe(1.9);
    expect(size('appliances.range_hood', 'WALL', [0.55, 0.3]).width).toBe(0.55);
    expect(size('textiles.curtain', 'WALL', [1.1, 1.8]).height).toBe(1.8);
  });
  // The API rejects width or depth under 5 cm and height under 1 cm (room.dto.ts); the 2026-11-08 save failed on 0.03.
  it('keeps every side at or above the API minimum for every key and anchor', () => {
    const keys = ['decor.plant', 'decor.mirror', 'decor.wall_art', 'appliances.range_hood', 'textiles.curtain',
      'climate.air_conditioner', 'climate.radiator', 'lighting.chandelier', 'lighting.spotlight', 'textiles.rug', 'appliances.freezer'];
    for (const key of keys) for (const anchor of ['FLOOR', 'WALL', 'CEILING'] as const) for (const m of [[0, 0], [0.01, 0.01], [9, 9]] as const) {
      const r = detectedMarkSize(key, anchor, 2.6, m);
      expect(Math.min(r.width, r.depth)).toBeGreaterThanOrEqual(0.05);
      expect(r.height).toBeGreaterThanOrEqual(0.01);
    }
  });
});
