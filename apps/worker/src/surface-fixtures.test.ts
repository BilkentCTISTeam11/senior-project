import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateSurfaceFixtures, surfaceFixturePath } from '../scripts/genSurfaceFixtures';

describe('owned 16x16 support fixtures from production worker raster', () => {
  it('regenerates checked-in maps byte for byte', () => {
    expect(`${JSON.stringify(generateSurfaceFixtures(), null, 2)}\n`).toBe(
      readFileSync(surfaceFixturePath, 'utf8'),
    );
  });
  it('really contains empty and uneven cells after conservative rasterization', () => {
    const { fixtures } = generateSurfaceFixtures();
    const byName = new Map(fixtures.map((f) => [f.name, f.heightMap]));
    expect(byName.get('holed')!.max[8 * 16 + 8]).toBeNull();
    expect(byName.get('shelf')!.max[8 * 16 + 8]).toBe(0.5);
    expect(new Set(byName.get('uneven')!.max)).toEqual(new Set([0.75, 1]));
    expect(byName.get('table')!.max.every((y) => y === 1)).toBe(true);
    for (const fixture of fixtures) expect(fixture.heightMap.max).toHaveLength(256);
  });
});
