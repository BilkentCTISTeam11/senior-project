import { expect, it } from 'vitest';
import { contextCapY, EMPTY_CONTEXT_CAPS, buildContextCaps } from './cutWalls';
import type { HomeDetail } from './homes.api';

it('contextCapY: the cap sits at the band top only while that top passes through the wall', () => {
  expect(contextCapY(3.65, 0, 5)).toBe(3.65); // a 5 m hall wall cut at 3.65
  expect(contextCapY(3.65, 0, 2.6)).toBeNull(); // a wall that ends under the band top: it has its own top
  expect(contextCapY(3.65, 3.65, 5)).toBeNull(); // the wall starts at the band top
  expect(contextCapY(3.65, 4, 5)).toBeNull(); // a wall above the band
  expect(contextCapY(undefined, 0, 5)).toBeNull(); // a full band (no band top)
});

it('buildContextCaps: nothing without a chosen level or a band top', () => {
  expect(buildContextCaps({ spaces: [] } as unknown as HomeDetail, [], [], null, 3)).toBe(EMPTY_CONTEXT_CAPS);
  expect(buildContextCaps({ spaces: [] } as unknown as HomeDetail, [], [], 'L1', null)).toBe(EMPTY_CONTEXT_CAPS);
});
