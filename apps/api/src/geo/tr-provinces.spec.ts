import { describe, expect, it } from 'vitest';
import { nearestTurkishProvince, TURKISH_PROVINCE_CENTRES } from './tr-provinces';

describe('nearestTurkishProvince', () => {
  it('contains all 81 Turkish provinces', () => {
    expect(TURKISH_PROVINCE_CENTRES).toHaveLength(81);
  });

  it.each([
    ['Bilkent', 39.8687, 32.7483, 'Ankara'],
    ['Kadıköy', 40.98, 29.03, 'İstanbul'],
    ['Bornova', 38.46, 27.22, 'İzmir'],
    ['Paris', 48.8566, 2.3522, null],
  ])('resolves %s to %s', (_label, latitude, longitude, expected) => {
    expect(nearestTurkishProvince(latitude, longitude)).toBe(expected);
  });
});
