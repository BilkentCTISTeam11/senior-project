import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateRecessFixtures, recessFixturePath } from '../scripts/genRecessFixtures';

describe('owned 16x16 recess root fixtures from production worker raster', () => {
  it('regenerates checked-in maps byte for byte', () => {
    expect(`${JSON.stringify(generateRecessFixtures(), null, 2)}\n`).toBe(
      readFileSync(recessFixturePath, 'utf8'),
    );
  });
  it('really contains the lip, the pre-cut opening and the two heights after rasterization', () => {
    const { fixtures } = generateRecessFixtures();
    const byName = new Map(fixtures.map((f) => [f.name, f.heightMap]));
    expect(byName.get('counter')!.max.every((y) => y === 0.9)).toBe(true);
    expect(new Set(byName.get('counter-lipped')!.max)).toEqual(new Set([0.9, 0.907]));
    expect(byName.get('counter-precut')!.max[8 * 16 + 8]).toBeNull();
    expect(new Set(byName.get('counter-two-heights')!.max)).toEqual(new Set([0.84, 0.9]));
    for (const fixture of fixtures) expect(fixture.heightMap.max).toHaveLength(256);
  });
});
