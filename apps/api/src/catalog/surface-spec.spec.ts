import { describe, expect, it } from 'vitest';
import { assertSurfaceSpec } from './surface-spec';
const base = { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 };
describe('service surface validation', () => {
  it('requires a spec and nonempty targets', () => {
    expect(() => assertSurfaceSpec('SURFACE', undefined)).toThrow();
    expect(() => assertSurfaceSpec('SURFACE', { ...base, targets: [] })).toThrow();
  });
  it('permits drafts without textures but requires colour on activation', () => {
    expect(() => assertSurfaceSpec('SURFACE', base)).not.toThrow();
    expect(() => assertSurfaceSpec('SURFACE', base, true)).toThrow();
    expect(() =>
      assertSurfaceSpec('SURFACE', { ...base, colorMapUrl: 'https://example.com/map.jpg' }, true),
    ).not.toThrow();
  });
  it('requires valid paint colour and coverage and rejects paint textures', () => {
    const paint = { ...base, priceUnit: 'LITRE', paintHex: '#abcdef', coverageM2PerLitre: 10 };
    expect(() => assertSurfaceSpec('SURFACE', paint)).not.toThrow();
    for (const patch of [
      { paintHex: undefined },
      { paintHex: 'red' },
      { coverageM2PerLitre: undefined },
      { coverageM2PerLitre: 31 },
      { coats: 4 },
      { colorMapUrl: 'map' },
    ])
      expect(() => assertSurfaceSpec('SURFACE', { ...paint, ...patch })).toThrow();
  });
});
