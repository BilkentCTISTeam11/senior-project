import { describe, expect, it } from 'vitest';
import { CAPTURE_REGISTRY } from './registry';
import {
  CAPTURE_CATEGORY_SLUG,
  CAPTURE_CATEGORY_SLUGS,
  catalogCategoryForCaptureKey,
} from './catalog';

// No catalogue product replaces these roles/items in M8-20. Keep exceptions explicit.
const NOT_REPLACEABLE = new Set([
  'unknown',
  'kitchen',
  'kitchen.base_cabinet',
  'kitchen.wall_cabinet',
  'kitchen.tall_cabinet',
  'kitchen.island',
  'kitchen.countertop',
  'kitchen.sink',
  'kitchen.bar_counter',
  'textiles',
  'textiles.cushion',
  'textiles.throw',
  'outdoor',
  'outdoor.seating',
  'outdoor.table',
  'outdoor.lounger',
  'outdoor.awning',
  'outdoor.drying_rack',
  'outdoor.barbecue',
  'outdoor.light',
  'openings.shutter',
  'openings.window_sill',
  'entrance',
  'entrance.doormat',
  'entrance.intercom',
  'climate.ac_outdoor_unit',
  'climate.fireplace',
  'climate.heater',
  'climate.fan',
  'appliances.small',
  'electronics.speaker',
  'electronics.computer',
  'electronics.projector',
]);

describe('capture catalogue mapping', () => {
  it('freezes live keys and its unique slug vocabulary', () => {
    expect(Object.isFrozen(CAPTURE_CATEGORY_SLUG)).toBe(true);
    expect(Object.isFrozen(CAPTURE_CATEGORY_SLUGS)).toBe(true);
    const live = new Set(CAPTURE_REGISTRY.filter((d) => !d.deprecated).map((d) => d.key));
    for (const [key, slug] of Object.entries(CAPTURE_CATEGORY_SLUG)) {
      expect(live.has(key), key).toBe(true);
      if (slug !== null) expect(CAPTURE_CATEGORY_SLUGS).toContain(slug);
    }
    expect(new Set(CAPTURE_CATEGORY_SLUGS).size).toBe(CAPTURE_CATEGORY_SLUGS.length);
  });

  it('normalizes aliases, walks parents, and honors explicit stops', () => {
    for (const [key, slug] of [
      ['storage.cabinet', 'depolama'],
      ['decor.vase', 'dekorasyon'],
      ['kids.changing_unit', 'cocuk-odasi'],
      ['tv_unit', 'tv-unitesi'],
      ['hob', 'ocak'],
      ['spotlight', 'spot'],
      ['painting_frame', 'tablo'],
      ['potted_plant', 'bitki'],
      ['bathroom.bathtub', 'kuvet'],
      ['appliances.freezer', 'buzdolabi'],
      ['appliances.range', 'firin'],
    ])
      expect(catalogCategoryForCaptureKey(key!)).toBe(slug);
    for (const key of [
      'unknown',
      'structure.column',
      'surfaces.floor.parquet',
      ...Object.keys(CAPTURE_CATEGORY_SLUG).filter((k) => CAPTURE_CATEGORY_SLUG[k] === null),
    ]) {
      expect(catalogCategoryForCaptureKey(key), key).toBeUndefined();
    }
  });

  it('covers every live item and fixture or documents the exception', () => {
    for (const def of CAPTURE_REGISTRY) {
      if (def.deprecated || !['item', 'fixture'].includes(def.role)) continue;
      expect(
        Boolean(catalogCategoryForCaptureKey(def.key)) || NOT_REPLACEABLE.has(def.key),
        def.key,
      ).toBe(true);
    }
  });
});
