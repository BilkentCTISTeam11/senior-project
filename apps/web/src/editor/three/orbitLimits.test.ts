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
