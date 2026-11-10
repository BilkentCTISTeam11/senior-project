import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { productFitsOpening } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { WINDOW_SIZES } from './room-plan.normalize';

/** Read as plain JSON: the room-draft specs stay independent of the eval harness modules. */
type FixtureProduct = { category: string; status: string; width: number; height: number };
const fixture = JSON.parse(readFileSync(join(__dirname, '../../../test/live/eval/catalogue.fixture.json'), 'utf8')) as { products: FixtureProduct[] };

describe('room draft window sizes against the eval catalogue (E6g)', () => {
  const windows = fixture.products.filter((p) => p.category === 'pencere' && p.status === 'ACTIVE');

  it('every standard size except NARROW takes at least one catalogue window as is (frame within the 50-A tolerance)', () => {
    expect(windows.length).toBeGreaterThan(0);
    for (const size of ['DEFAULT', 'WIDE'] as const) {
      const { w, h } = WINDOW_SIZES[size];
      const fitting = windows.filter((p) => productFitsOpening({ width: p.width, height: p.height }, { width: w, height: h }));
      expect(fitting.length, size).toBeGreaterThanOrEqual(1);
    }
  });
});
