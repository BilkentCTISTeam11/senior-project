import { describe, expect, it } from 'vitest';
import { CAPTURE_REGISTRY } from './registry';
import { captureKeyAncestors } from './index';
import {
  CAPTURE_CATEGORY_SLUG,
  CAPTURE_CATEGORY_SLUGS,
  MATCH_ONLY_CATEGORY_SLUG,
  catalogCategoryForCaptureKey,
  matchCategoryForCaptureKey,
} from './catalog';
import { EDITOR_SLUG_BASELINE } from '../../test-fixtures/catalog.baseline';

// No catalogue product replaces these roles/items in M8-20. Keep exceptions explicit.
// CV2-22 step 1 removed climate.fan, appliances.small, electronics.speaker, electronics.computer (they now have
// editor slugs). openings.shutter and textiles.throw leave this list in step 4, when kepenk / battaniye exist;
// the new parent key `electrics` joins it then.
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
      ['storage.cabinet', 'dolap'],
      ['decor.vase', 'vazo-obje'],
      ['decor.sculpture', 'dekorasyon'],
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

  it('limits the editor table to the explicit CV2-22 step-1 edits against the frozen baseline', () => {
    // tables.side (sehpa) and beds.dressing_table (yatak-odasi) stay as on main: live content is there and
    // yan-sehpa / makyaj-masasi are match-only until the importer fills them.
    // Step 4 adds its own edits (lavabo, evrak-dolabi, kepenk, battaniye) to this map; new registry keys get
    // `null` entries in the baseline fixture first.
    const STEP_EDITS: Record<string, string | null> = {
      'storage.wall_shelf': 'duvar-rafi',
      'storage.cabinet': 'dolap',
      'decor.vase': 'vazo-obje',
      'decor.clock': 'duvar-saati',
      'climate.fan': 'vantilator',
      'appliances.small': 'kucuk-ev-aleti',
      'electronics.computer': 'bilgisayar-yazici',
      'electronics.speaker': 'ses-sistemi',
    };
    expect(Object.keys(EDITOR_SLUG_BASELINE).sort()).toEqual(
      CAPTURE_REGISTRY.map((d) => d.key).sort(),
    );
    for (const def of CAPTURE_REGISTRY) {
      const expected = def.key in STEP_EDITS ? STEP_EDITS[def.key] : EDITOR_SLUG_BASELINE[def.key];
      expect(catalogCategoryForCaptureKey(def.key) ?? null, def.key).toBe(expected);
    }
    // Every edit really changes the baseline (no dead rows).
    for (const key of Object.keys(STEP_EDITS))
      expect(STEP_EDITS[key], key).not.toBe(EDITOR_SLUG_BASELINE[key]);
  });

  it('never adds match-only keys to the editor table', () => {
    for (const key of Object.keys(CAPTURE_CATEGORY_SLUG)) {
      expect(key.startsWith('kitchen'), key).toBe(false);
      expect(key, key).not.toBe('textiles.cushion');
      expect(key, key).not.toBe('decor.sculpture');
      expect(key, key).not.toBe('decor.candle');
    }
    // Editor replace stays off for these: the editor function never sees the match-only table.
    for (const key of [
      'kitchen',
      'kitchen.base_cabinet',
      'kitchen.wall_cabinet',
      'kitchen.tall_cabinet',
      'kitchen.island',
      'kitchen.countertop',
      'kitchen.sink',
      'kitchen.bar_counter',
      'textiles.cushion',
    ]) {
      expect(catalogCategoryForCaptureKey(key), key).toBeUndefined();
      expect(NOT_REPLACEABLE.has(key), key).toBe(true);
    }
    // Known open item (spec 12.1): sculpture and candle still fall back to the `decor` root in the editor.
    expect(catalogCategoryForCaptureKey('decor.candle')).toBe('dekorasyon');
    expect(catalogCategoryForCaptureKey('beds.headboard')).toBe('yatak');
    // Live content sits in sehpa / yatak-odasi; yan-sehpa / makyaj-masasi are match-only for now.
    expect(catalogCategoryForCaptureKey('tables.side')).toBe('sehpa');
    expect(catalogCategoryForCaptureKey('beds.dressing_table')).toBe('yatak-odasi');
    expect(catalogCategoryForCaptureKey('electronics.projector')).toBeUndefined();
  });
});

describe('M9 match table', () => {
  const liveKeys = CAPTURE_REGISTRY.filter((d) => !d.deprecated).map((d) => d.key);

  it('is frozen, maps only live keys and uses unique frozen entries', () => {
    expect(Object.isFrozen(MATCH_ONLY_CATEGORY_SLUG)).toBe(true);
    for (const key of Object.keys(MATCH_ONLY_CATEGORY_SLUG)) expect(liveKeys, key).toContain(key);
    expect(MATCH_ONLY_CATEGORY_SLUG).toEqual({
      kitchen: 'mutfak',
      'kitchen.base_cabinet': 'mutfak-dolabi',
      'kitchen.wall_cabinet': 'mutfak-dolabi',
      'kitchen.tall_cabinet': 'mutfak-dolabi',
      'kitchen.island': 'mutfak-dolabi',
      'kitchen.countertop': 'tezgah',
      'kitchen.bar_counter': 'tezgah',
      'kitchen.sink': 'evye',
      'textiles.cushion': 'kirlent',
      'tables.side': 'yan-sehpa',
      'beds.dressing_table': 'makyaj-masasi',
      'decor.sculpture': 'vazo-obje',
      'decor.candle': 'vazo-obje',
      'beds.headboard': 'yatak-basligi',
    });
    expect(Object.values(MATCH_ONLY_CATEGORY_SLUG)).not.toContain('mutfak-modulu');
    expect(Object.values(MATCH_ONLY_CATEGORY_SLUG)).not.toContain('banko-kasa');
  });

  it('matches the documented slugs, including the bar counter and the headboard', () => {
    for (const [key, slug] of [
      ['kitchen', 'mutfak'],
      ['kitchen.island', 'mutfak-dolabi'],
      ['kitchen.countertop', 'tezgah'],
      ['kitchen.bar_counter', 'tezgah'],
      ['kitchen.sink', 'evye'],
      ['textiles.cushion', 'kirlent'],
      ['decor.sculpture', 'vazo-obje'],
      ['decor.candle', 'vazo-obje'],
      ['beds.headboard', 'yatak-basligi'],
      ['tables.side', 'yan-sehpa'],
      ['beds.dressing_table', 'makyaj-masasi'],
      ['electronics.speaker', 'ses-sistemi'],
    ] as const)
      expect(matchCategoryForCaptureKey(key), key).toBe(slug);
    expect(matchCategoryForCaptureKey('electronics.projector')).toBeUndefined();
    expect(matchCategoryForCaptureKey('unknown')).toBeUndefined();
  });

  it('equals the editor slug for every key outside the match-only namespaces', () => {
    for (const key of liveKeys) {
      const covered = [key, ...captureKeyAncestors(key)].some((k) => k in MATCH_ONLY_CATEGORY_SLUG);
      if (covered) continue;
      expect(matchCategoryForCaptureKey(key), key).toBe(catalogCategoryForCaptureKey(key));
    }
  });

  it('prefers a match-only entry on the key itself over its own editor entry', () => {
    // beds.headboard: editor `yatak`, match-only `yatak-basligi` at the same level.
    expect(catalogCategoryForCaptureKey('beds.headboard')).toBe('yatak');
    expect(matchCategoryForCaptureKey('beds.headboard')).toBe('yatak-basligi');
    expect(
      matchCategoryForCaptureKey('beds.headboard', {
        editor: { 'beds.headboard': 'e', beds: 'e-parent' },
        matchOnly: { 'beds.headboard': 'm' },
      }),
    ).toBe('m');
  });

  it('lets a key own editor entry beat the match-only entry of its namespace', () => {
    const tables = {
      editor: { 'kitchen.island': 'x' },
      matchOnly: { kitchen: 'mutfak' },
    };
    expect(matchCategoryForCaptureKey('kitchen.island', tables)).toBe('x');
    // A sibling without its own entry falls through to the namespace's match slug.
    expect(matchCategoryForCaptureKey('kitchen.sink', tables)).toBe('mutfak');
  });

  it('stops the walk at an editor null and walks parents otherwise', () => {
    expect(
      matchCategoryForCaptureKey('kitchen.island', {
        editor: { 'kitchen.island': null },
        matchOnly: { kitchen: 'mutfak' },
      }),
    ).toBeUndefined();
    // Level-by-level: the null on the key beats a match-only entry on a higher level, and a
    // match-only entry on a lower level beats an editor null above it.
    expect(
      matchCategoryForCaptureKey('kitchen.island', {
        editor: { kitchen: null },
        matchOnly: { 'kitchen.island': 'm' },
      }),
    ).toBe('m');
    expect(
      matchCategoryForCaptureKey('kitchen.island', { editor: { kitchen: null }, matchOnly: {} }),
    ).toBeUndefined();
    expect(
      matchCategoryForCaptureKey('kitchen.island', { editor: {}, matchOnly: {} }),
    ).toBeUndefined();
  });

  it('normalizes aliases and resolves keys the registry does not know to their parent', () => {
    expect(matchCategoryForCaptureKey('tv_unit')).toBe('tv-unitesi');
    // An unknown child resolves to its registered ancestor before the walk.
    expect(matchCategoryForCaptureKey('kitchen.not_a_real_key')).toBe('mutfak');
  });
});
