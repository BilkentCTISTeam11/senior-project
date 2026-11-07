import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_KEYS, CAPTURE_REGISTRY, CaptureFixtureTypeSchema, captureKeyAncestors, captureKeyLabel,
  childrenOf, getCaptureKeyDef, isCaptureKey, keysForAnchor, captureParentKey, resolveCaptureKey,
  retypeCandidates, roomPlanBaseKey, searchCaptureKeys, siblingsOf,
  type RoomPlanAttributes,
} from './index';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const addedParents = {
  bathroom: ['FLOOR', 'FIXED', 'fixture'], beds: ['FLOOR', 'PLACED', 'item'],
  climate: ['WALL', 'FIXED', 'fixture'], electronics: ['SURFACE', 'PLACED', 'item'],
  entrance: ['FLOOR', 'PLACED', 'item'], kids: ['FLOOR', 'PLACED', 'item'],
  kitchen: ['FLOOR', 'FIXED', 'fixture'], office: ['FLOOR', 'PLACED', 'item'],
  openings: ['WALL', 'FIXED', 'opening'], outdoor: ['FLOOR', 'PLACED', 'item'],
  structure: ['FLOOR', 'FIXED', 'structure'], surfaces: ['FLOOR', 'SURFACE', 'surface'],
  'surfaces.floor': ['FLOOR', 'SURFACE', 'surface'], 'surfaces.wall': ['WALL', 'SURFACE', 'surface'],
  'surfaces.ceiling': ['CEILING', 'SURFACE', 'surface'], textiles: ['WALL', 'PLACED', 'item'],
  utilities: ['FLOOR', 'FIXED', 'structure'],
} as const;
const legacy = {
  sofa: 'seating.sofa', chair: 'seating.chair', table: 'tables', storage: 'storage', bed: 'beds.bed',
  stove: 'appliances.hob', oven: 'appliances.oven', refrigerator: 'appliances.refrigerator',
  dishwasher: 'appliances.dishwasher', washerdryer: 'appliances.washing_machine', sink: 'kitchen.sink',
  toilet: 'bathroom.toilet', bathtub: 'bathroom.bathtub', fireplace: 'climate.fireplace',
  television: 'electronics.television', stairs: 'structure.stairs', unknown: 'unknown',
};

describe('capture registry integrity and draft parity', () => {
  it('matches exactly the 160 draft rows plus the 17 parents and unknown, with draft metadata', async () => {
    const draft = await readFile(path.join(root, 'docs/tasks/mobile/M8-03-taxonomy-draft.md'), 'utf8');
    const keysSection = draft.split('## 2. Keys')[1];
    expect(keysSection, 'Taxonomy draft must contain the ## 2. Keys section').toBeDefined();
    const section = keysSection!.split('## 3.')[0]!;
    // These slashes share a noun across adjectives, rather than separating complete names.
    const nameTrOverrides: Record<string, string> = {
      'kids.bed': 'Çocuk karyolası',
      'outdoor.seating': 'Balkon oturma grubu',
      'surfaces.wall.stone': 'Taş kaplama',
    };
    const rows = section.split('\n').filter((line) => /^\| `[a-z0-9_.]+` \|/.test(line));
    const draftKeys = rows.map((row) => row.split('|')[1]!.trim().slice(1, -1));
    expect(draftKeys).toHaveLength(160);
    expect(CAPTURE_KEYS).toHaveLength(178);
    expect([...CAPTURE_KEYS].sort()).toEqual([...draftKeys, ...Object.keys(addedParents), 'unknown'].sort());
    const anchorCodes: Record<string, string> = { F: 'FLOOR', W: 'WALL', C: 'CEILING', S: 'SURFACE' };
    const codes: Record<string, string[]> = { P: ['PLACED', 'item'], FX: ['FIXED', 'fixture'], ST: ['FIXED', 'structure'], OP: ['FIXED', 'opening'], SU: ['SURFACE', 'surface'] };
    for (const row of rows) {
      const cells = row.split('|').map((cell) => cell.trim());
      const def = getCaptureKeyDef(cells[1]!.slice(1, -1))!;
      expect(def.nameTr).toBe(nameTrOverrides[def.key] ?? cells[2]!.split(/ \/ |\s*\(/)[0]);
      expect(def.nameEn).toBe(cells[3]!.replace(' (generic)', ''));
      expect([def.kind, def.role]).toEqual(codes[cells[4]!]);
      expect(def.allowedAnchors).toEqual(cells[5]!.split('/').map((code) => anchorCodes[code]));
      expect(def.defaultAnchor).toBe(def.allowedAnchors[0]);
      if (def.key.startsWith('lighting')) {
        expect(def.fixtureType).toBe(['NONE', '(none, Q7)'].includes(cells[6]!) ? undefined : cells[6]);
      }
    }
  });
  it('has valid unique immutable entries, complete prefixes, and correct kinds and light types', () => {
    expect(new Set(CAPTURE_KEYS).size).toBe(178);
    expect(Object.isFrozen(CAPTURE_KEYS)).toBe(true);
    for (const def of CAPTURE_REGISTRY) {
      expect(def.key).toMatch(/^[a-z0-9_]+(?:\.[a-z0-9_]+){0,2}$/);
      expect(def.nameTr.trim()).not.toBe(''); expect(def.nameEn.trim()).not.toBe('');
      expect(def.nameEn).not.toContain('(generic)');
      expect(def.allowedAnchors).toContain(def.defaultAnchor);
      expect(new Set(def.allowedAnchors).size).toBe(def.allowedAnchors.length);
      expect(Object.isFrozen(def)).toBe(true);
      for (const prefix of captureKeyAncestors(def.key)) expect(isCaptureKey(prefix)).toBe(true);
      expect(def.kind === 'PLACED' ? def.role === 'item' : def.kind === 'SURFACE' ? def.role === 'surface' : ['fixture', 'structure', 'opening'].includes(def.role)).toBe(true);
      if (def.fixtureType) {
        expect(def.key.startsWith('lighting.')).toBe(true);
        expect(CaptureFixtureTypeSchema.safeParse(def.fixtureType).success).toBe(true);
      }
      if (def.deprecated) expect(getCaptureKeyDef(def.replacedBy!)?.deprecated).toBeUndefined();
    }
    expect(getCaptureKeyDef('lighting')?.fixtureType).toBeUndefined();
    expect(getCaptureKeyDef('lighting.ceiling')?.fixtureType).toBeUndefined();
    expect(getCaptureKeyDef('unknown')).toMatchObject({ nameTr: 'Bilinmeyen eşya', nameEn: 'Unknown item', kind: 'PLACED', role: 'item', defaultAnchor: 'FLOOR' });
  });
  it('uses exactly nine unambiguous spike aliases, disjoint from keys and v1 labels', () => {
    const aliasPairs = CAPTURE_REGISTRY.flatMap((def) => def.aliases.map((alias) => [alias, def.key] as const));
    expect(aliasPairs.map(([alias]) => alias).sort()).toEqual([
      'hob', 'range_hood', 'painting_frame', 'potted_plant', 'pendant_light',
      'recessed_spot', 'spotlight', 'tv_unit', 'water_dispenser',
    ].sort());
    expect(new Set(aliasPairs.map(([alias]) => alias)).size).toBe(9);
    for (const [alias, key] of aliasPairs) {
      expect(isCaptureKey(alias)).toBe(false);
      expect(Object.keys(legacy)).not.toContain(alias);
      expect(isCaptureKey(key)).toBe(true);
      expect(resolveCaptureKey(alias)).toBe(key);
    }
  });
  it('is a subset of the Prisma FixtureType values except NONE, without importing Prisma (CV2-16a: PANEL/LINEAR are not capture types)', async () => {
    const prisma = await readFile(path.join(root, 'apps/api/prisma/schema.prisma'), 'utf8');
    const values = prisma.match(/enum FixtureType\s*\{([^}]+)\}/)![1]!.trim().split(/\s+/).filter((value) => value !== 'NONE');
    for (const option of CaptureFixtureTypeSchema.options) expect(values).toContain(option);
    expect(values.filter((value) => !(CaptureFixtureTypeSchema.options as readonly string[]).includes(value))).toEqual(['PANEL', 'LINEAR']);
  });
  it('assigns each missing parent its reviewed metadata and the union of descendant anchors', () => {
    for (const [key, [anchor, kind, role]] of Object.entries(addedParents)) {
      const def = getCaptureKeyDef(key)!;
      expect([def.defaultAnchor, def.kind, def.role]).toEqual([anchor, kind, role]);
      const union = new Set(CAPTURE_REGISTRY.filter((child) => child.key.startsWith(`${key}.`)).flatMap((child) => child.allowedAnchors));
      expect(new Set(def.allowedAnchors)).toEqual(union);
    }
  });
});

describe('taxonomy helpers', () => {
  it('resolves exact, aliases, longest prefixes and garbage without mapping v1 labels', () => {
    expect(resolveCaptureKey('seating.sofa')).toBe('seating.sofa');
    expect(resolveCaptureKey('pendant_light')).toBe('lighting.pendant');
    expect(resolveCaptureKey('seating.foo')).toBe('seating');
    expect(resolveCaptureKey('surfaces.floor.future.variant')).toBe('surfaces.floor');
    expect(resolveCaptureKey('seating.sofa.future')).toBe('seating.sofa');
    for (const input of ['garbage', '', 'sofa', 'chair', 'sink', 'bed', 'table', '__proto__']) expect(resolveCaptureKey(input)).toBe('unknown');
    expect(getCaptureKeyDef('garbage')).toBeUndefined();
  });
  it('lists direct children, nearest-first ancestors and siblings', () => {
    expect(captureParentKey('seating.sofa')).toBe('seating');
    expect(captureParentKey('seating')).toBeNull();
    expect(captureKeyAncestors('surfaces.floor.wood')).toEqual(['surfaces.floor', 'surfaces']);
    expect(captureKeyAncestors('unknown')).toEqual([]);
    expect(childrenOf('surfaces')).toEqual(['surfaces.floor', 'surfaces.wall', 'surfaces.ceiling']);
    expect(childrenOf('seating.sofa')).toEqual([]);
    expect(childrenOf('garbage')).toEqual([]);
    expect(childrenOf('seating')).toContain('seating.sofa');
    expect(siblingsOf('seating.sofa')).toContain('seating.corner_sofa');
    expect(siblingsOf('seating.sofa')).not.toContain('seating.sofa');
    expect(siblingsOf('garbage')).toEqual([]);
    expect(keysForAnchor('WALL')).toContain('appliances.oven');
    expect(keysForAnchor('FLOOR')).not.toContain('lighting.pendant');
  });
  it('orders siblings and parent first, allowed-anchor matches next and unknown last', () => {
    const candidates = retypeCandidates('seating.sofa', 'en');
    const siblings = siblingsOf('seating.sofa').sort((a, b) => captureKeyLabel(a, 'en').localeCompare(captureKeyLabel(b, 'en'), 'en'));
    expect(candidates.slice(0, siblings.length + 1)).toEqual([...siblings, 'seating']);
    expect(candidates.at(-1)).toBe('unknown');
    expect(candidates).not.toContain('seating.sofa');
    expect(new Set(candidates).size).toBe(candidates.length);
    for (const key of candidates.slice(siblings.length + 1, -1)) expect(getCaptureKeyDef(key)?.allowedAnchors).toContain('FLOOR');
    const remaining = candidates.slice(siblings.length + 1, -1);
    expect(remaining).toEqual([...remaining].sort((a, b) => captureKeyLabel(a, 'en').localeCompare(captureKeyLabel(b, 'en'), 'en')));
    // WALL is an allowed anchor even though their defaults are FLOOR and CEILING.
    expect(retypeCandidates('decor.wall_art')).toContain('appliances.oven');
    expect(retypeCandidates('decor.wall_art')).toContain('lighting.led_strip');
  });
  it('keeps role groups separate and never offers opening/surface roles', () => {
    for (const source of CAPTURE_KEYS) {
      const def = getCaptureKeyDef(source)!;
      const candidates = retypeCandidates(source);
      if (def.role === 'opening' || def.role === 'surface') expect(candidates).toEqual([]);
      else expect(candidates.at(-1)).toBe('unknown');
      for (const key of candidates.filter((key) => key !== 'unknown')) {
        const role = getCaptureKeyDef(key)!.role;
        expect(def.role === 'structure' ? role === 'structure' : ['item', 'fixture'].includes(role)).toBe(true);
      }
    }
    expect(retypeCandidates('decor.wall_art')).toContain('openings.shutter'); // FX, not OP.
    expect(retypeCandidates('structure.column')).toContain('utilities.duct_box'); // ST, not fixture.
  });
  it.each(['kose', 'KÖŞE', 'köşe'])('folds Turkish search %s', (query) => {
    expect(searchCaptureKeys(query, 'tr')).toContain('seating.corner_sofa');
  });
  it('folds every Turkish letter and searches synonyms/keys with exact-name precedence', () => {
    for (const query of ['petek', 'kalorifer', 'RADYATÖR']) expect(searchCaptureKeys(query, 'tr')).toContain('climate.radiator');
    expect(searchCaptureKeys('SIFONYER', 'tr')).toContain('storage.chest_of_drawers');
    expect(searchCaptureKeys('İKLİMLENDİRME', 'tr')).toContain('climate');
    expect(searchCaptureKeys('camasir', 'tr')).toContain('appliances.washing_machine');
    expect(searchCaptureKeys('dogal tas', 'tr')).toContain('surfaces.floor.stone');
    expect(searchCaptureKeys('supurgelik', 'tr')).toContain('structure.skirting');
    expect(searchCaptureKeys('duvar kagidi', 'tr')).toContain('surfaces.wall.wallpaper');
    expect(searchCaptureKeys('sofa', 'en')[0]).toBe('seating.sofa');
    const tables = searchCaptureKeys('table', 'en');
    expect(tables[0]).toBe('tables'); // Exact name before prefixes.
    expect(tables.indexOf('lighting.table_lamp')).toBeLessThan(tables.indexOf('beds.dressing_table')); // Prefix before substring.
    expect(searchCaptureKeys('tables.coffee', 'en')).toEqual(['tables.coffee']);
    const bench = searchCaptureKeys('bank', 'tr');
    expect(bench[0]).toBe('seating.bench');
    expect(searchCaptureKeys('no such item xyz', 'tr')).toEqual([]);
    expect(searchCaptureKeys('', 'en')).toHaveLength(178);
  });
  it('labels both locales and falls back through the longest parent to unknown', () => {
    expect(captureKeyLabel('seating.corner_sofa', 'tr')).toBe('Köşe koltuk');
    expect(captureKeyLabel('seating.corner_sofa', 'en')).toBe('Corner sofa');
    expect(captureKeyLabel('seating.future', 'en')).toBe('Seating');
    expect(captureKeyLabel('surfaces.floor.future', 'tr')).toBe('Zemin');
    expect(captureKeyLabel('something.new', 'en')).toBe('Unknown item');
    expect(captureKeyLabel('hob', 'tr')).toBe('Ocak');
  });
});

describe('RoomPlan base keys only', () => {
  it.each(Object.entries(legacy))('maps v1 %s to %s with no attributes', (label, key) => {
    expect(roomPlanBaseKey(label)).toBe(key);
  });
  it.each<[string, RoomPlanAttributes, string]>([
    ['sofa', { sofaType: 'rectangular' }, 'seating.sofa'], ['sofa', { sofaType: 'unidentified' }, 'seating.sofa'],
    ['sofa', { sofaType: 'lShaped' }, 'seating.corner_sofa'], ['sofa', { sofaType: 'lShapedExtension' }, 'seating.corner_sofa'],
    ['sofa', { sofaType: 'singleSeat' }, 'seating.armchair'],
    ['chair', { chairType: 'stool', chairLegType: 'star' }, 'seating.stool'],
    ['chair', { chairType: 'swivel', chairLegType: 'four' }, 'office.chair'],
    ['chair', { chairType: 'dining', chairLegType: 'star' }, 'office.chair'],
    ['chair', { chairType: 'unidentified' }, 'seating.chair'], ['chair', { chairType: 'dining' }, 'seating.chair'],
    ['chair', { chairLegType: 'star' }, 'office.chair'], ['chair', { chairLegType: 'four' }, 'seating.chair'],
    ['table', { tableType: 'dining' }, 'tables.dining'], ['table', { tableType: 'coffee' }, 'tables.coffee'],
    ['table', { tableType: 'unidentified' }, 'tables'], ['storage', { storageType: 'cabinet' }, 'storage.cabinet'],
    ['storage', { storageType: 'shelf' }, 'storage.shelf'], ['storage', { chairType: 'stool' }, 'storage'],
    ['sink', { section: 'bathroom' }, 'kitchen.sink'], ['bed', { height: '2' }, 'beds.bed'],
  ])('maps v2 %s / %j to %s without context refinement', (label, attrs, key) => {
    expect(roomPlanBaseKey(label, attrs)).toBe(key);
    expect(isCaptureKey(key)).toBe(true);
  });
  it.each(['garbage', 'walls', 'doors', 'windows', 'openings', 'hob', 'RoomPlanFutureCategory'])('keeps non-object/unrecognized %s unknown', (label) => {
    expect(roomPlanBaseKey(label)).toBe('unknown');
  });
});

describe('review fixes', () => {
  it('normalizes exact keys, aliases and aliased ancestor prefixes consistently', () => {
    expect(resolveCaptureKey(' SEATING.SOFA ')).toBe('seating.sofa');
    expect(resolveCaptureKey(' HOB ')).toBe('appliances.hob');
    expect(resolveCaptureKey(' HOB.x.y ')).toBe('appliances.hob');
    expect(resolveCaptureKey(' PENDANT_LIGHT.future ')).toBe('lighting.pendant');
    expect(isCaptureKey(' SEATING.SOFA ')).toBe(true);
    expect(isCaptureKey(' HOB ')).toBe(false); // Aliases are not registry keys.
    expect(getCaptureKeyDef(' SEATING.SOFA ')).toBe(getCaptureKeyDef('seating.sofa'));
    expect(captureKeyLabel(' SEATING.SOFA ', 'tr')).toBe('Kanepe');
    expect(captureParentKey(' SURFACES.FLOOR.WOOD ')).toBe('surfaces.floor');
    expect(captureKeyAncestors(' SURFACES.FLOOR.WOOD ')).toEqual(['surfaces.floor', 'surfaces']);
    expect(childrenOf(' SEATING ')).toEqual(childrenOf('seating'));
    expect(siblingsOf(' SEATING.SOFA ')).toEqual(siblingsOf('seating.sofa'));
    expect(retypeCandidates(' SEATING.SOFA ')).toEqual(retypeCandidates('seating.sofa'));
    for (const [label, key] of Object.entries(legacy)) expect(roomPlanBaseKey(` ${label.toUpperCase()} `)).toBe(key);
    expect(roomPlanBaseKey(' SOFA ', { sofaType: 'lShaped' })).toBe('seating.corner_sofa');
  });
  it('finds NFC/NFD names, circumflexes, and the curated suffix synonyms', () => {
    expect(searchCaptureKeys('mekan', 'tr')).toContain('outdoor.light');
    expect(searchCaptureKeys('köşe'.normalize('NFD'), 'tr')).toContain('seating.corner_sofa');
    expect(searchCaptureKeys('KO\u0308S\u0327E', 'tr')).toContain('seating.corner_sofa');
    for (const query of ['mEKÂN', 'mekân'.normalize('NFD')]) expect(searchCaptureKeys(query, 'tr')).toContain('outdoor.light');
    for (const query of ['bîblo', 'BÎBLO']) expect(searchCaptureKeys(query, 'tr')).toContain('decor.sculpture');
    for (const query of ['kûvet', 'KÛVET']) expect(searchCaptureKeys(query, 'tr')).toContain('bathroom.bathtub');
    for (const query of ['ofis koltuk', 'calisma koltuk']) expect(searchCaptureKeys(query, 'tr')).toContain('office.chair');
    expect(searchCaptureKeys('dinlenme koltuk', 'tr')).toContain('seating.recliner');
    expect(searchCaptureKeys('klima ic unitesi', 'tr')).toContain('climate.air_conditioner');
    expect(getCaptureKeyDef('climate.radiator')?.synonymsTr).toEqual(['kalorifer', 'radyatör']);
    expect(searchCaptureKeys('petek', 'tr')).toContain('climate.radiator');
  });
  it.each(['tr', 'en'] as const)('returns all keys in localized picker order for an empty %s query, including cached repeats', (locale) => {
    const collator = new Intl.Collator(locale);
    const expected = [...CAPTURE_KEYS].sort((a, b) => collator.compare(captureKeyLabel(a, locale), captureKeyLabel(b, locale)) || collator.compare(a, b));
    expect(searchCaptureKeys('', locale)).toEqual(expected);
    expect(searchCaptureKeys('  ', locale)).toEqual(expected);
    expect(searchCaptureKeys('kose', 'tr')).toEqual(searchCaptureKeys('KÖŞE', 'tr'));
    const result = searchCaptureKeys('', locale);
    result.pop();
    expect(searchCaptureKeys('', locale)).toHaveLength(178);
  });
});
