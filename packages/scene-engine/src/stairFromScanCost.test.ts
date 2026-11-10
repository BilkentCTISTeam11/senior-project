import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { defaultStairParams } from './stairDefaults';
import * as shrink from './stairShrinkToFit';
import type * as ShrinkModule from './stairShrinkToFit';
import { stairFromScanObjects, STAIR_SCAN_MAX_SHRUNK_READINGS, type StairScanObject } from './stairFromScan';

vi.mock('./stairShrinkToFit', async (importOriginal) => {
  const actual = await importOriginal<typeof ShrinkModule>();
  return { ...actual, shrinkStairToFit: vi.fn((...args: Parameters<typeof actual.shrinkStairToFit>) => actual.shrinkStairToFit(...args)) };
});

const box = (width: number, depth: number, height: number, x: number, y: number, z: number, rotationY = 0): StairScanObject => ({ category: 'structure.stairs', width, depth, height, position: { x, y, z }, rotationY });
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

describe('P3-6l cost: the shrink runs for few readings, once per stair and hall, within a budget', () => {
  beforeEach(() => { vi.mocked(shrink.shrinkStairToFit).mockClear(); });

  it('a scan with several readings that do not fit shrinks at most STAIR_SCAN_MAX_SHRUNK_READINGS different stairs', () => {
    // Two antiparallel flights, 1.0 m and 1.5 m wide in a 3.4 x 3 m hall: four readings stand partly outside the hall.
    const r = stairFromScanObjects({ objects: [box(1.0, 2.2, 1.2, 0.5, 0, 1.1), box(1.5, 2.2, 1.2, 1.95, 1.25, 1.1)], hallPolygon: rect(3.4, 3), rise: 2.45 });
    expect(r.reasons.map((x) => x.code)).toContain('WIDTH_IMPLAUSIBLE');
    const stairs = new Set(vi.mocked(shrink.shrinkStairToFit).mock.calls.map((c) => JSON.stringify(c[0])));
    expect(stairs.size).toBeGreaterThan(0);
    expect(stairs.size).toBeLessThanOrEqual(STAIR_SCAN_MAX_SHRUNK_READINGS);
    expect(STAIR_SCAN_MAX_SHRUNK_READINGS).toBe(2);
  });

  it('a scan whose readings all fit never calls the shrink', () => {
    const r = stairFromScanObjects({ objects: [box(1, 3.2, 2, 0.5, 0, 1.6)], hallPolygon: rect(3, 4), rise: 2 });
    expect(r.params).not.toBeNull();
    expect(vi.mocked(shrink.shrinkStairToFit)).not.toHaveBeenCalled();
  });

  const stair = { ...defaultStairParams('STRAIGHT', 2), width: 1, treadDepth: 0.32 };
  const hall = rect(1.2, 2.9);

  it('the same stair and hall give the same result object again (cached), and a different hall does not', () => {
    const a = shrink.shrinkStairToFit(stair, hall, 0, 2);
    expect(a).not.toBeNull();
    expect(shrink.shrinkStairToFit(stair, hall, 0, 2)).toBe(a);
    expect(shrink.shrinkStairToFit(stair, rect(1.2, 3.0), 0, 2)).not.toBe(a);
  });

  it('the work budget: a stair that shrinks with the default budget gives up with none (null), cached apart', () => {
    expect(shrink.STAIR_SHRINK_MAX_VARIANTS).toBeGreaterThan(0);
    expect(shrink.shrinkStairToFit(stair, hall, 0, 2, 0)).toBeNull();
    expect(shrink.shrinkStairToFit(stair, hall, 0, 2)).not.toBeNull();
  });
});
