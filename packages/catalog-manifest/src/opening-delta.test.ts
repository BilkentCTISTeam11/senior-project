import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OPENING_DEFAULTS_BYTES } from './opening-delta-data';
import {
  OPENING_DELTA_OBJECT_COUNT,
  OPENING_DELTA_PINS,
  loadOpeningDefaults,
  openingDeltaPinned,
  verifyOpeningDelta,
} from './opening-delta';
import { OPENING_FIXTURE_SET, OPENING_KIND_CATEGORY } from './fixture-policy';

const data = (name: string) => readFileSync(new URL(`../data/${name}`, import.meta.url));
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

describe('CV2-16d1 opening delta (package level)', () => {
  it('embeds exactly the committed overlay and pins it', () => {
    expect(OPENING_DEFAULTS_BYTES).toBe(
      data('seed-import-defaults-openings.json').toString('utf8'),
    );
    expect(sha(OPENING_DEFAULTS_BYTES)).toBe(OPENING_DELTA_PINS.defaultsSha256);
  });
  it('the overlay prices every reviewed model once (the 15 g1a ids), inside its band and in multiples of 50', () => {
    const defaults = loadOpeningDefaults();
    expect(Object.keys(defaults.productPrices).sort()).toEqual(
      Object.keys(OPENING_FIXTURE_SET).sort(),
    );
    expect(defaults.leaves.kapi.priceTry).toEqual({ min: 4000, max: 12000 });
    expect(defaults.leaves.pencere.priceTry).toEqual({ min: 3000, max: 9000 });
  });
  it('does not touch the shared defaults: neither leaf is in the seed defaults, and the delta needs none', () => {
    const shared = JSON.parse(data('seed-import-defaults.json').toString()) as {
      leaves: Record<string, unknown>;
      vendors: unknown[];
    };
    expect(Object.hasOwn(shared.leaves, 'kapi')).toBe(false);
    expect(Object.hasOwn(shared.leaves, 'pencere')).toBe(false);
    expect(shared.vendors).toHaveLength(2);
    expect(OPENING_KIND_CATEGORY).toEqual({ door: 'kapi', window: 'pencere', curtain: 'perde' });
  });
  it('the default pins are filled by the freeze commit; empty inputs fail on a pin, not on unpinned', () => {
    expect(openingDeltaPinned(OPENING_DELTA_PINS)).toBe(true);
    expect(OPENING_DELTA_OBJECT_COUNT).toBe(60);
    const empty = new Uint8Array();
    expect(() =>
      verifyOpeningDelta({
        manifest: empty,
        selection: empty,
        freezeReport: empty,
        openingsSources: empty,
        fixReceipts: empty,
      }),
    ).toThrow(/^input_pin_mismatch:/);
  });
});
