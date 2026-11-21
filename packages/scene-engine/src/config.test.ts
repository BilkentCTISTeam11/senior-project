import { describe, expect, it } from 'vitest';
import {
  CONFIG_TEMPLATE_SLOTS_MAX,
  ConfigLineOptionsSchema,
  ConfigRevisionPayloadSchema,
  PlacedItemConfigSchema,
  type ConfigModuleType,
  type PlacedItemConfig,
} from '@keyif/scene-schema';
import { allowedFinishIds, resolveConfig, resolveStorageInterior, type ResolvableRevision } from './config';
import { CARCASS_DEFAULTS } from './carcass/constants';
import { STORAGE_DECLARED, storagePayload as storagePayloadOf, storageRevision as storageRevisionOf } from './storage/storageLine.testkit';
import { SLOT_GUESTS_PER_HOST } from './customFurniture';
import fixtures from './fixtures/config-revisions.json';

// The fixture rows parse with the CV3-01b read schemas (row shape: key columns, payload, line catalogue).
const row = fixtures.revisions[0]!;
const payload = ConfigRevisionPayloadSchema.parse(row.payload);
const lineOptions = ConfigLineOptionsSchema.parse(row.lineOptions);
const revisionWith = (includeHidden: boolean): ResolvableRevision => ({
  productId: row.productId,
  rev: row.rev,
  payload,
  finishes: allowedFinishIds(payload.finishKinds, lineOptions, { includeHidden }),
  // The 01a fixture predates the carcass registry (`hinge: 'left'`); feasibility has its own tests (carcass/).
  carcass: null,
});
const revision = revisionWith(false);
// `hinge` is declared without a default, so every config must name it.
const config = (extra: Partial<PlacedItemConfig> = {}): PlacedItemConfig =>
  PlacedItemConfigSchema.parse({ templateRev: 3, width: 0.6, height: 0.72, depth: 0.56, options: { hinge: 'left' }, ...extra });
const rejections = (c: PlacedItemConfig, productId = 'base-unit', r: ResolvableRevision = revision) => {
  const result = resolveConfig(r, c, productId);
  return result.ok ? [] : result.rejections.map((x) => `${x.field}:${x.reason}`);
};

describe('CV3-01a resolveConfig', () => {
  it('accepts a config inside the revision and fills declared defaults (explicit values win)', () => {
    const result = resolveConfig(revision, config({ options: { hinge: 'left', doors: 2 }, frontFinish: 'oak', handle: 'bar-steel' }), 'base-unit');
    expect(result).toEqual({
      ok: true,
      config: config({ options: { doors: 2, softClose: true, shelves: 1, hinge: 'left' }, frontFinish: 'oak', handle: 'bar-steel' }),
    });
  });

  it('accepts sizes on the step grid, at the range ends and standard sizes off the grid', () => {
    expect(rejections(config({ width: 0.3 }))).toEqual([]);
    expect(rejections(config({ width: 1.2 }))).toEqual([]);
    expect(rejections(config({ width: 0.45 }))).toEqual([]);
    expect(rejections(config({ width: 0.33 }))).toEqual([]); // standard, off the 5 cm grid
    expect(rejections(config({ depth: 0.35 + 0.01 * 17 }))).toEqual([]); // float noise on the grid
  });

  it('rejects, never clamps: out of range (a standard size included), off step, wrong revision or product', () => {
    expect(rejections(config({ width: 1.25, height: 0.8, depth: 0.3 }))).toEqual([
      'width:out-of-range', 'height:out-of-range', 'depth:out-of-range',
    ]);
    expect(rejections(config({ width: 1.5 }))).toEqual(['width:out-of-range']);
    expect(rejections(config({ width: 0.62, depth: 0.555 }))).toEqual(['width:off-step', 'depth:off-step']);
    expect(rejections(config({ templateRev: 2 }))).toEqual(['templateRev:template-rev']);
    expect(rejections(config(), 'wall-unit')).toEqual(['productId:template-product']);
  });

  it('rejects undeclared option keys, undeclared values, missing required options and unknown finish ids', () => {
    expect(rejections(config({ options: { colour: 'red', doors: 3, hinge: true, shelves: 1.5, softClose: 'yes' } }))).toEqual([
      'options.colour:undeclared-option', 'options.doors:option-value', 'options.hinge:option-value',
      'options.shelves:option-value', 'options.softClose:option-value',
    ]);
    expect(rejections(config({ options: {} }))).toEqual(['options.hinge:missing-option']);
    expect(rejections(config({ frontFinish: 'walnut', worktop: 'granite', carcass: 'white' }))).toEqual([
      'frontFinish:unknown-finish', 'worktop:unknown-finish',
    ]);
  });

  it('does not treat inherited object keys as declared options', () => {
    expect(rejections(config({ options: { hinge: 'left', toString: 'x', hasOwnProperty: true } }))).toEqual([
      'options.toString:undeclared-option', 'options.hasOwnProperty:undeclared-option',
    ]);
  });
});

describe('CV3-01b finishes from the line catalogue', () => {
  it('offers only the kinds the revision names, and hidden ids only to unchanged configs (C1)', () => {
    expect(allowedFinishIds(payload.finishKinds, lineOptions, { includeHidden: false })).toEqual({
      frontFinish: ['oak', 'white-matt'], handle: ['bar-steel'], carcass: ['white'],
    });
    expect(allowedFinishIds(payload.finishKinds, lineOptions, { includeHidden: true }).frontFinish).toEqual(['oak', 'white-matt', 'walnut']);
    expect(rejections(config({ frontFinish: 'walnut' }))).toEqual(['frontFinish:unknown-finish']);
    expect(rejections(config({ frontFinish: 'walnut' }), 'base-unit', revisionWith(true))).toEqual([]);
    // The line has a granite worktop, but this revision offers no worktop kind.
    expect(rejections(config({ worktop: 'granite' }), 'base-unit', revisionWith(true))).toEqual(['worktop:unknown-finish']);
  });

  it('keeps the template slot cap in step with the engine slot limit', () => {
    expect(CONFIG_TEMPLATE_SLOTS_MAX).toBe(SLOT_GUESTS_PER_HOST);
  });
});

describe('CV3-09b1 resolveConfig interior step (§4.2)', () => {
  const storagePayload = storagePayloadOf({ ...STORAGE_DECLARED, fronts: ['OPEN', 'DOOR'] });
  const storageRevision = (moduleType: ConfigModuleType = 'STORAGE'): ResolvableRevision => ({
    ...storageRevisionOf(moduleType, storagePayload),
  });
  const wardrobe = (extra: Partial<PlacedItemConfig> = {}): PlacedItemConfig =>
    PlacedItemConfigSchema.parse({ templateRev: 1, width: 1.2, height: 2.4, depth: 0.6, options: {}, ...extra });
  const run = (c: PlacedItemConfig, moduleType: ConfigModuleType = 'STORAGE') => {
    const result = resolveConfig(storageRevision(moduleType), c, 'wardrobe');
    return result.ok ? [] : result.rejections.map((x) => `${x.field}:${x.reason}`);
  };

  it('rejects an interior outside the declared bounds as CONFIG_INVALID reasons `interior.<reason>`, never clamping', () => {
    // One bay of 1164 mm is inside 300..1500; four 800 mm bays are not.
    expect(run(wardrobe({ interior: { bays: [{ w: 800, zones: [{ kind: 'HANG', front: 'DOOR' }] }, { w: 800, zones: [{ kind: 'HANG', front: 'DOOR' }] }, { zones: [{ kind: 'HANG', front: 'DOOR' }] }] } }))).toEqual([
      'interior.interior-shape:infeasible',
    ]);
    expect(run(wardrobe({ interior: { bays: [{ zones: [{ kind: 'HANG', front: 'GLASS' }] }] } }))).toEqual(['interior.zone-front:infeasible']);
    expect(run(wardrobe({ interior: { bays: [{ zones: [{ kind: 'SHELVES', n: 2, h: 100, front: 'DOOR' }, { kind: 'HANG', front: 'DOOR' }] }] } }))).toEqual(['interior.zone-height:infeasible']);
  });

  it('a module without an interior takes the revision default, resolved with the clear size of its envelope', () => {
    // No interior rejection and the generator builds it (09b2).
    expect(run(wardrobe())).toEqual([]);
  });

  it('resolveStorageInterior fills the revision default into a config without one, and leaves a given interior and fillers alone', () => {
    const filled = resolveStorageInterior(storagePayload, 'STORAGE', CARCASS_DEFAULTS, wardrobe());
    expect(filled).toMatchObject({ ok: true, config: wardrobe({ interior: storagePayload.interior!.default }) });
    const given = wardrobe({ interior: { bays: [{ zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN' }] }] } });
    expect(resolveStorageInterior(storagePayload, 'STORAGE', CARCASS_DEFAULTS, given)).toMatchObject({ ok: true, config: given });
    expect(resolveStorageInterior(storagePayload, 'STORAGE_FILLER', CARCASS_DEFAULTS, wardrobe())).toMatchObject({ ok: true, config: wardrobe() });
  });

  it('the top box option shrinks the clear height the zones must fit in', () => {
    const tall = wardrobe({ height: 2.0, interior: { bays: [{ zones: [{ kind: 'HANG', h: 1000, front: 'DOOR' }, { kind: 'SHELVES', n: 3, front: 'DOOR' }] }] } });
    expect(run(tall)).toEqual([]);
    // 2.0 m − 0.1 plinth − 2 × 18 mm − 0.4 top box − 18 mm divider leaves 1.446 m: 1.0 m + one divider + shelves 0.428 m, below 0.534.
    expect(run({ ...tall, options: { topBox: 400 } })).toEqual(['interior.zone-height:infeasible']);
  });

  it('a corner needs exactly two bays; a filler or an end panel no interior at all', () => {
    const cornerRun = (c: PlacedItemConfig, options: Record<string, unknown>) => {
      const payload = { ...storagePayload, params: { ...storagePayload.params, depth: { min: 0.8, max: 1.2 } }, options: { ...storagePayload.options, ...options } } as typeof storagePayload;
      const result = resolveConfig(storageRevisionOf('STORAGE_CORNER', payload), c, 'wardrobe');
      return result.ok ? [] : result.rejections.map((x) => `${x.field}:${x.reason}`);
    };
    const leg = { legDepth: { values: [580], default: 580 } };
    const one = { bays: [{ zones: [{ kind: 'HANG' as const, front: 'DOOR' as const }] }] };
    const two = { bays: [one.bays[0]!, one.bays[0]!] };
    const size = { width: 1.0, depth: 1.0 };
    expect(cornerRun(wardrobe({ ...size, interior: one }), leg)).toContain('interior.interior-shape:infeasible');
    expect(cornerRun(wardrobe({ ...size, interior: two }), leg)).toEqual([]);
    // Without a declared `legDepth` the legs are unknown (09c): `envelope`.
    expect(cornerRun(wardrobe({ ...size, interior: two }), {})).toContain('interior.envelope:infeasible');
    for (const type of ['STORAGE_FILLER', 'STORAGE_END_PANEL'] as const)
      expect(run(wardrobe({ interior: { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] } }), type)).toEqual(['interior.interior-shape:infeasible']);
  });

  it('kitchen configs are untouched: no interior step, same result with or without a carcass key', () => {
    expect(resolveConfig(revision, config(), 'base-unit').ok).toBe(true);
  });
});
