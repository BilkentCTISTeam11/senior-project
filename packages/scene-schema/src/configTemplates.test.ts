import { describe, expect, it } from 'vitest';
import {
  CONFIG_LINE_OPTIONS_MAX_BYTES,
  CONFIG_MODULE_ANCHOR,
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  ConfigModuleTypeSchema,
  ConfigRevisionPayloadSchema,
  ConfigRevisionPayloadV1Schema,
  configLineOptionsChangeIssues,
  configRevisionPayloadIssues,
  configRevisionPayloadSchemaFor,
  jsonByteLength,
  type ConfigRevisionPayload,
} from './index';

const payload = (extra: Partial<ConfigRevisionPayload> = {}): ConfigRevisionPayload => ({
  params: {
    width: { min: 0.3, max: 1.2, step: 0.05, standard: [0.6, 0.9] },
    height: { min: 0.72, max: 0.72 },
    depth: { min: 0.35, max: 0.65, step: 0.01 },
  },
  options: { doors: { values: [1, 2], default: 1 }, shelves: { min: 0, max: 3, step: 1, default: 1 } },
  finishKinds: ['frontFinish', 'handle'],
  ...extra,
});
const issues = (p: ConfigRevisionPayload) => configRevisionPayloadIssues(p).map((i) => `${i.path}:${i.code}`);
const option = (id: string, extra: object = {}) => ({ id, labelTr: id, labelEn: id, ...extra });

describe('CV3-01b revision payload schema (version 1)', () => {
  it('accepts the §3.1 shape and reads it back with the schema of its version', () => {
    const value = payload({ slots: [{ key: 'oven', kind: 'OVEN_UNDER', acceptsCategoryIds: ['c1'] }] });
    expect(ConfigRevisionPayloadSchema.parse(value)).toEqual(value);
    // Review C10: the write schema is the version-1 read schema (stricter write rules live in configRevisionPayloadIssues).
    expect(ConfigRevisionPayloadSchema).toBe(ConfigRevisionPayloadV1Schema);
    // `layout` is refused until 02 defines it.
    expect(ConfigRevisionPayloadSchema.safeParse({ ...value, layout: { doors: [] } }).success).toBe(false);
    expect(configRevisionPayloadSchemaFor(1)).toBe(ConfigRevisionPayloadSchema);
    expect(configRevisionPayloadSchemaFor(2)).toBeUndefined();
  });

  it.each([
    ['the key columns inside the payload', { ...payload(), productId: 'p', rev: 1 }],
    ['a finish id list (finishes come from the line)', { ...payload(), finishes: { frontFinish: ['oak'] } }],
    ['an unknown slot kind', payload({ slots: [{ key: 'x', kind: 'GRILL' as never, acceptsCategoryIds: ['c1'] }] })],
    ['a slot accepting nothing', payload({ slots: [{ key: 'x', kind: 'HOB', acceptsCategoryIds: [] }] })],
    ['an unknown finish kind', payload({ finishKinds: ['plinth' as never] })],
    ['a reserved option key', { ...payload(), options: JSON.parse('{"__proto__": {"values": [1]}}') }],
    ['an option declaration mixing both forms', payload({ options: { doors: { values: [1], min: 0, max: 1 } as never } })],
    ['a non-positive range bound', payload({ params: { ...payload().params, width: { min: 0, max: 1 } } })],
  ])('refuses %s', (_label, value) => {
    expect(ConfigRevisionPayloadSchema.safeParse(value).success).toBe(false);
  });

  it('write-time checks: ranges, standards on step, defaults, duplicates, slot cap and size', () => {
    expect(issues(payload())).toEqual([]);
    expect(issues(payload({ params: { ...payload().params, width: { min: 1.2, max: 0.3 } } }))).toEqual(['params.width:range-inverted']);
    expect(issues(payload({ params: { ...payload().params, depth: { min: 0.3, max: 1.3 } } }))).toEqual(['params.depth:range-too-large']);
    expect(issues(payload({ params: { ...payload().params, width: { min: 0.3, max: 1.2, step: 0.05, standard: [1.5, 0.33, 0.6] } } }))).toEqual([
      'params.width.standard[0]:standard-outside',
      'params.width.standard[1]:standard-off-step',
    ]);
    expect(issues(payload({ options: { doors: { values: [1, 1], default: 3 }, shelves: { min: 0, max: 3, step: 1, default: 1.5 }, x: { min: 2, max: 1 } } }))).toEqual([
      'options.doors:duplicate', 'options.doors:default-invalid', 'options.shelves:default-invalid', 'options.x:range-inverted',
    ]);
    expect(issues(payload({ finishKinds: ['handle', 'handle'] }))).toEqual(['finishKinds:duplicate']);
    const slot = (key: string) => ({ key, kind: 'HOB' as const, acceptsCategoryIds: ['c1', 'c1'] });
    expect(issues(payload({ slots: [slot('a'), slot('a'), slot('b'), slot('c'), slot('d')] }))).toEqual([
      'slots:too-many', 'slots.a:duplicate', ...['a', 'a', 'b', 'c', 'd'].map((k) => `slots.${k}.acceptsCategoryIds:duplicate`),
    ]);
    const big = { ...payload(), options: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`o${i}`, { values: Array.from({ length: 32 }, (_, j) => `${'v'.repeat(30)}${j}`) }])) };
    expect(issues(big as ConfigRevisionPayload)).toContain(':too-large');
  });
});

describe('CV3-01b line option catalogue (§3.2)', () => {
  const stored = ConfigLineOptionsSchema.parse({ frontFinish: [option('oak'), option('walnut', { hidden: true })], handle: [option('bar')] });

  it('fills missing kinds, refuses duplicate ids, more than 64 per kind and more than 32 kB', () => {
    expect(stored.carcass).toEqual([]);
    expect(ConfigLineOptionsSchema.safeParse({ handle: [option('a'), option('a')] }).success).toBe(false);
    expect(ConfigLineOptionsSchema.safeParse({ handle: Array.from({ length: 65 }, (_, i) => option(`h${i}`)) }).success).toBe(false);
    const big = Array.from({ length: 60 }, (_, i) => option(`f${i}`, { labelTr: 'é'.repeat(80), labelEn: 'x'.repeat(80) }));
    const value = { frontFinish: big, handle: big, carcass: big, worktop: big };
    expect(jsonByteLength(value)).toBeGreaterThan(CONFIG_LINE_OPTIONS_MAX_BYTES);
    expect(ConfigLineOptionsSchema.safeParse(value).success).toBe(false);
    expect(ConfigLineOptionsSchema.safeParse({ handle: [option('a', { colourHex: '#FFF' })] }).success).toBe(false);
  });

  it('allows adding entries, toggling `hidden` and editing labels; never removing, re-keying or changing the look or tier', () => {
    const next = (value: object) => configLineOptionsChangeIssues(stored, ConfigLineOptionsSchema.parse(value)).map((i) => `${i.path}:${i.code}`);
    expect(next({ frontFinish: [option('oak', { hidden: true }), option('walnut'), option('ash')], handle: [option('bar')], worktop: [option('stone')] })).toEqual([]);
    expect(next({ frontFinish: [option('oak')], handle: [option('bar')] })).toEqual(['frontFinish.walnut:removed']);
    expect(next({ frontFinish: [option('oak2'), option('walnut', { hidden: true })], handle: [option('bar')] })).toEqual(['frontFinish.oak:removed']);
    expect(next({ frontFinish: [option('oak', { labelTr: 'Meşe', labelEn: 'Oak' }), option('walnut', { hidden: true })], handle: [option('bar')] })).toEqual([]);
    expect(next({ frontFinish: [option('oak', { colourHex: '#aa8844' }), option('walnut', { hidden: true, materialKey: 'walnut' })], handle: [option('bar', { tier: 2 })] })).toEqual([
      'frontFinish.oak:changed', 'frontFinish.walnut:changed', 'handle.bar:changed',
    ]);
    // Moving an id to another kind removes it from its own kind.
    expect(next({ frontFinish: [option('oak'), option('walnut', { hidden: true })], carcass: [option('bar')] })).toEqual(['handle.bar:removed']);
  });
});

describe('CV3-01b module types and carcass defaults', () => {
  it('maps every module type to a floor or wall anchor', () => {
    for (const type of ConfigModuleTypeSchema.options) expect(['FLOOR', 'WALL']).toContain(CONFIG_MODULE_ANCHOR[type]);
    expect(CONFIG_MODULE_ANCHOR.WALL_CORNER).toBe('WALL');
    expect(CONFIG_MODULE_ANCHOR.TALL_APPLIANCE).toBe('FLOOR');
  });

  it('accepts partial carcass defaults in metres and refuses unknown keys or absurd values', () => {
    expect(ConfigLineCarcassDefaultsSchema.parse({ panelT: 0.018, plinthH: 0.1 })).toEqual({ panelT: 0.018, plinthH: 0.1 });
    expect(ConfigLineCarcassDefaultsSchema.safeParse({ panelT: 18 }).success).toBe(false);
    expect(ConfigLineCarcassDefaultsSchema.safeParse({ colour: 'white' }).success).toBe(false);
  });
});
