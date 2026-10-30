import { describe, expect, it } from 'vitest';
import { PlacedItemConfigSchema, type PlacedItemConfig } from '@keyif/scene-schema';
import { resolveConfig, type ConfigRevisionPayload } from './config';
import fixtures from './fixtures/config-revisions.json';

const revision = fixtures.revisions[0] as ConfigRevisionPayload;
const config = (extra: Partial<PlacedItemConfig> = {}): PlacedItemConfig =>
  PlacedItemConfigSchema.parse({ templateRev: 3, width: 0.6, height: 0.72, depth: 0.56, ...extra });
const rejections = (c: PlacedItemConfig) => {
  const result = resolveConfig(revision, c);
  return result.ok ? [] : result.rejections.map((r) => `${r.field}:${r.reason}`);
};

describe('CV3-01a resolveConfig', () => {
  it('accepts a config inside the revision and fills declared defaults (explicit values win)', () => {
    const result = resolveConfig(revision, config({ options: { hinge: 'left', doors: 2 }, frontFinish: 'oak', handle: 'bar-steel' }));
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

  it('rejects, never clamps: out of range, off step, wrong revision', () => {
    expect(rejections(config({ width: 1.25, height: 0.8, depth: 0.3 }))).toEqual([
      'width:out-of-range', 'height:out-of-range', 'depth:out-of-range',
    ]);
    expect(rejections(config({ width: 0.62, depth: 0.555 }))).toEqual(['width:off-step', 'depth:off-step']);
    expect(rejections(config({ templateRev: 2 }))).toEqual(['templateRev:template-rev']);
  });

  it('rejects undeclared option keys, undeclared values and unknown finish ids', () => {
    expect(rejections(config({ options: { colour: 'red', doors: 3, hinge: true, shelves: 1.5, softClose: 'yes' } }))).toEqual([
      'options.colour:undeclared-option', 'options.doors:option-value', 'options.hinge:option-value',
      'options.shelves:option-value', 'options.softClose:option-value',
    ]);
    expect(rejections(config({ frontFinish: 'walnut', worktop: 'granite', carcass: 'white' }))).toEqual([
      'frontFinish:unknown-finish', 'worktop:unknown-finish',
    ]);
  });

  it('does not treat inherited object keys as declared options', () => {
    expect(rejections(config({ options: { toString: 'x', hasOwnProperty: true } }))).toEqual([
      'options.toString:undeclared-option', 'options.hasOwnProperty:undeclared-option',
    ]);
  });
});
