import { describe, expect, it } from 'vitest';
import type { RenderLight } from '@keyif/scene-engine';
import { parseIesToTexture } from './render/iesTexture';
import { planeMeter, sampleWorkingPlane } from './workingPlane';

const lamp: RenderLight = {
  id: 'lamp', fixtureType: 'CHANDELIER', kind: 'POINT', housing: 'OPEN', position: [0, 2, 0],
  captured: false, defaultSpot: false, estimated: false, cctK: 3000, direction: [0, -1, 0],
  axis: [1, 0, 0], size: { width: 0, height: 0 }, lumens: 400 * Math.PI,
};

describe('horizontal workplane (direct, unoccluded artificial light only)', () => {
  it('uses distance squared and the receiver cosine, without tint or exposure gain', () => {
    const read = planeMeter([lamp]);
    // 400π lm over 4π sr is 100 cd. At 2 m this gives 25 lx normal to the plane.
    expect(read(0, 0, 0)).toBeCloseTo(25, 8);
    expect(read(0, 1, 0)).toBeCloseTo(100, 8);
    expect(read(2, 0, 0)).toBeCloseTo(100 / 8 / Math.SQRT2, 8);
    expect(read(0, 2, 0)).toBe(0);
    expect(read(0, 3, 0)).toBe(0);
    expect(read(0, 1.99, 0)).toBeCloseTo(40000, 5);
    expect(planeMeter([{ ...lamp, cctK: 6500 }])(0, 0, 0)).toBeCloseTo(25, 8);
  });

  it('divides a chandelier between actual centres and adds another fixture once', () => {
    const bulbs: RenderLight['bulbs'] = Array.from({ length: 5 }, (_, i) =>
      [Math.cos(i * 2 * Math.PI / 5), 2, Math.sin(i * 2 * Math.PI / 5)]);
    const ring: RenderLight = { ...lamp, bulbs, bulbSource: 'GLB' };
    const read = planeMeter([ring, { ...lamp, id: 'desk', lumens: lamp.lumens / 2 }, { ...lamp, lumens: 0 }]);
    expect(read(0, 0, 0)).toBeCloseTo(100 / 5 * (2 / Math.sqrt(5)) + 12.5, 8);
  });

  it('reads an IES lobe with its correct orientation instead of counting it twice', () => {
    const profile = parseIesToTexture('IESNA:LM-63-2002\nTILT=NONE\n1 1000 1 3 1 1 2 0 0 0\n1 1 0\n0 45 90\n0\n100 100 100');
    const profiles = new Map([[lamp.id, profile]]);
    try {
      expect(planeMeter([lamp], profiles)(0, 0, 0)).toBeCloseTo(50, 2);
      expect(planeMeter([{ ...lamp, iesDirection: [0, 1, 0] }], profiles)(0, 0, 0)).toBe(0);
    } finally { profile.texture.dispose(); }
  });

  it('respects the cone cutoff, panel orientation and finite emitter size', () => {
    const spot: RenderLight = { ...lamp, kind: 'SPOT', beamDeg: 40, penumbra: 0 };
    const panel: RenderLight = { ...lamp, kind: 'AREA_RECT', size: { width: 0.6, height: 0.6 }, profileId: 'panel-lambert' };
    expect(planeMeter([spot])(1, 0, 0)).toBe(0);
    expect(planeMeter([spot])(0, 0, 0)).toBeCloseTo(50 / (1 - Math.cos(Math.PI / 9)), 5);
    const value = planeMeter([panel])(0, 0, 0);
    expect(value).toBeLessThan(100);
    expect(value).toBeGreaterThan(95);
    expect(planeMeter([{ ...panel, direction: [0, 1, 0] }])(0, 0, 0)).toBe(0);
  });

  it('clips the grid to a concave room and computes statistics over the interior only', () => {
    const grid = sampleWorkingPlane([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]], 0.75, [lamp])!;
    expect(grid.cells).toHaveLength(24 * 24 * 0.75);
    expect(grid.cells.some((cell) => cell.x > 2 && cell.z > 2)).toBe(false);
    const values = grid.cells.map((c) => c.lux);
    expect(grid.max).toBe(Math.max(...values));
    expect(grid.uniformity).toBeCloseTo(Math.min(...values) * values.length / values.reduce((a, v) => a + v, 0), 8);
    expect(sampleWorkingPlane([[0, 0], [4, 0], [4, 2]], 1, [])?.uniformity).toBe(0);
    expect(sampleWorkingPlane([[0, 0], [1, 0], [2, 0]], 1, [lamp])).toBeNull();
  });
});
