import { describe, expect, it } from 'vitest';
import { cityWithStores, locationForCity } from './locationForCity';

const istanbul = { id: 'a', city: 'İstanbul' };
const ankara = { id: 'b', city: 'Ankara' };

describe('locationForCity', () => {
  it('prefers the store in the chosen city', () => {
    expect(locationForCity([istanbul, ankara], 'Ankara')).toBe(ankara);
  });
  it('matches Turkish casing', () => {
    expect(locationForCity([ankara, istanbul], 'istanbul')).toBe(istanbul);
  });
  it('falls back to the first store when none is in the city or no city is chosen', () => {
    expect(locationForCity([istanbul, ankara], 'İzmir')).toBe(istanbul);
    expect(locationForCity([istanbul, ankara], null)).toBe(istanbul);
  });
  it('returns undefined for a vendor without stores', () => {
    expect(locationForCity([], 'Ankara')).toBeUndefined();
  });
});

describe('cityWithStores', () => {
  const cities = ['Ankara', 'İstanbul'];
  it('returns the stores’ spelling of a city that has a store', () => {
    expect(cityWithStores('istanbul', cities)).toBe('İstanbul');
    expect(cityWithStores('Ankara', cities)).toBe('Ankara');
  });
  it('returns undefined for a city without stores or no city', () => {
    expect(cityWithStores('İzmir', cities)).toBeUndefined();
    expect(cityWithStores(null, cities)).toBeUndefined();
  });
});
