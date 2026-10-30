import { describe, expect, it } from 'vitest';
import {
  CONFIG_TEMPLATE_SLOTS_MAX,
  ConfigLineOptionsSchema,
  ConfigRevisionPayloadSchema,
  PlacedItemConfigSchema,
  type PlacedItemConfig,
} from '@keyif/scene-schema';
import { allowedFinishIds, resolveConfig, type ResolvableRevision } from './config';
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
