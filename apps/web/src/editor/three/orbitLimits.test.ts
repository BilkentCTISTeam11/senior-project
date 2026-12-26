import { describe, expect, it } from 'vitest';
import { orbitModeLimits, restoreLimitsFor } from './orbitLimits';

const MODE = orbitModeLimits({ mode: 'ORBIT', span: 5, lightingDistance: null, top3dDistance: 8, elevationMinDistance: 1 });

describe('v1-7a: restore limits of a corrected camera', () => {
  it('the polar angle is locked level, the distance is still widened', () => {
    const limits = restoreLimitsFor({ position: [30, 1.4, 0], target: [0, 1.4, 0], verticalShift: 0 }, MODE);
    expect(limits.minPolar).toBe(Math.PI / 2);
    expect(limits.maxPolar).toBe(Math.PI / 2);
    expect(limits.maxDistance).toBeGreaterThanOrEqual(30);
  });
  it('without a shift the range is the mode range widened by the pose, as before', () => {
    const limits = restoreLimitsFor({ position: [3, 1.4, 0], target: [0, 1.4, 0] }, MODE);
    expect(limits.minPolar).toBe(MODE.minPolar);
    expect(limits.maxPolar).toBeCloseTo(Math.PI / 2, 8);
  });
});

describe('zoom-out limit: a phone goes about two steps past its start pose', () => {
  // Start distances measured with `fitPose` for a 5.2 x 4.1 m room: 390 x 844 about 3.8 spans, 1280 x 800 about 1.56 (ORBIT)
  // and 2.08 (DOLLHOUSE).
  const span = 5.2;
  const max = (startSpans: number, mode: 'ORBIT' | 'DOLLHOUSE' | 'TOP_3D' = 'ORBIT', top3dDistance = 8) =>
    orbitModeLimits({ mode, span, lightingDistance: null, top3dDistance, elevationMinDistance: 1, startDistance: startSpans * span }).maxDistance;

  it('phone: 1.5 x the start distance', () => {
    expect(max(3.8)).toBeCloseTo(3.8 * span * 1.5, 9);
    expect(max(3.8, 'DOLLHOUSE')).toBeCloseTo(3.8 * span * 1.5, 9);
    // The straight-down view of a narrow screen starts at its own fit distance.
    expect(max(3.8, 'TOP_3D', 3.8 * span)).toBeCloseTo(3.8 * span * 1.5, 9);
  });
  it('desktop: the usual three spans, unchanged', () => {
    expect(max(1.56)).toBeCloseTo(span * 3, 9);
    expect(max(2.08, 'DOLLHOUSE')).toBeCloseTo(span * 3, 9);
  });
});
