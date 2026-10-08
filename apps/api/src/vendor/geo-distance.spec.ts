import { describe, expect, it } from 'vitest';
import { distanceMeters } from './geo-distance';

describe('distanceMeters', () => {
  it('is zero for the same point', () => {
    expect(distanceMeters({ latitude: 41, longitude: 29 }, { latitude: 41, longitude: 29 })).toBe(0);
  });

  it('measures about 111 km per degree of latitude', () => {
    const d = distanceMeters({ latitude: 41, longitude: 29 }, { latitude: 42, longitude: 29 });
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('measures short city distances', () => {
    const d = distanceMeters({ latitude: 40.99, longitude: 29.025 }, { latitude: 40.99378, longitude: 29.025 });
    expect(d).toBeGreaterThan(400);
    expect(d).toBeLessThan(440);
  });
});
