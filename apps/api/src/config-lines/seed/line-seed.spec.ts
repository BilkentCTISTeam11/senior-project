import { ConfigLineOptionsSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { Refusal } from '../../bootstrap/refusal';
import { parseArgs } from './cli';
import { SEED_LINES, loadRenodaStandardLine, loadRenodaStorageLine, parseLineData, resolvePayload, slotCategorySlugs } from './line-data';
import { describeSeedError, mergeLineOptions, serverOf, stableJson } from './line-seed';

describe('config-line seed CLI arguments', () => {
  const required = ['--actor-email', 'a@x.test', '--expect-database', 'keyif_cv3_e2e'];

  it('is a dry run unless --apply, and activates only with --activate', () => {
    expect(parseArgs(required)).toEqual({ actorEmail: 'a@x.test', expectDatabase: 'keyif_cv3_e2e', apply: false, activate: false, reviseTemplates: false });
    expect(parseArgs([...required, '--apply', '--activate'])).toMatchObject({ apply: true, activate: true, reviseTemplates: false });
    expect(parseArgs([...required, '--revise-templates'])).toMatchObject({ apply: false, reviseTemplates: true });
    expect(parseArgs(['--actor-email=a@x.test', '--expect-database=db'])).toMatchObject({ actorEmail: 'a@x.test', expectDatabase: 'db' });
  });

  it('--line picks the line to seed (CV3-09f); absent it is the kitchen line, an unknown slug is refused', () => {
    expect(parseArgs(required)).not.toHaveProperty('line');
    expect(parseArgs([...required, '--line', 'renoda-dolap'])).toMatchObject({ line: 'renoda-dolap', apply: false });
    expect(parseArgs([...required, '--line=renoda-standart'])).toMatchObject({ line: 'renoda-standart' });
    expect(() => parseArgs([...required, '--line', 'renoda-x'])).toThrow(/Unknown --line renoda-x \(one of: renoda-standart, renoda-dolap\)/);
    expect(() => parseArgs([...required, '--line'])).toThrow(/--line needs a value/);
  });

  it('requires the actor and the expected database, and refuses unknown or empty flags', () => {
    expect(() => parseArgs(['--expect-database', 'db'])).toThrow(/--actor-email is required/);
    expect(() => parseArgs(['--actor-email', 'a@x.test'])).toThrow(/--expect-database is required/);
    expect(() => parseArgs([...required, '--force'])).toThrow(/Unknown argument: --force/);
    expect(() => parseArgs(['--actor-email', '--apply'])).toThrow(/--actor-email needs a value/);
  });
});

describe('Renoda standard line data', () => {
  const data = loadRenodaStandardLine();

  it('is the v1 line: 18 templates (D13 added boy-dolgu) with unique seed keys, all six carcass keys', () => {
    expect(data.version).toBe(1);
    expect(data.line).toMatchObject({ slug: 'renoda-standart', kind: 'KITCHEN' });
    expect(Object.keys(data.line.carcassDefaults).sort()).toEqual(['backT', 'panelT', 'plinthH', 'toeRecess', 'wallUnitBottom', 'worktopT']);
    expect(data.templates).toHaveLength(18);
    expect(new Set(data.templates.map((t) => t.seedKey)).size).toBe(18);
  });

  it('names its appliance categories by slug and resolves them to ids', () => {
    expect(slotCategorySlugs(data)).toEqual(['bulasik-makinesi', 'buzdolabi', 'firin']);
    const oven = data.templates.find((t) => t.seedKey === 'firin-alti')!;
    expect(resolvePayload(oven, (slug) => `id-${slug}`).slots).toEqual([{ key: 'firin', kind: 'OVEN_UNDER', acceptsCategoryIds: ['id-firin'] }]);
  });

  it('refuses duplicate seed keys and invalid payloads', () => {
    const raw = JSON.parse(JSON.stringify({ version: 1, line: { ...data.line }, templates: data.templates.map(({ rawPayload, ...t }) => ({ ...t, payload: rawPayload })) }));
    expect(() => parseLineData({ ...raw, templates: [raw.templates[0], raw.templates[0]] })).toThrow(/seed key "alt-dolap" appears twice/);
    const bad = { ...raw.templates[0], payload: { ...raw.templates[0].payload, layout: {} } };
    expect(() => parseLineData({ ...raw, templates: [bad] })).toThrow(Refusal);
    expect(() => parseLineData({ ...raw, templates: [bad] })).toThrow(/template "alt-dolap" has an invalid payload/);
    expect(() => parseLineData({ ...raw, version: 0 })).toThrow(/^line data: version: /);
  });
});

describe('Renoda Dolap storage line data (CV3-09f)', () => {
  const data = loadRenodaStorageLine();

  it('is the STORAGE line renoda-dolap: all six carcass keys, ten templates with unique seed keys, no appliance slots', () => {
    expect(data.version).toBe(1);
    expect(data.line).toMatchObject({ slug: 'renoda-dolap', name: 'Renoda Dolap', kind: 'STORAGE' });
    expect(Object.keys(data.line.carcassDefaults).sort()).toEqual(['backT', 'panelT', 'plinthH', 'toeRecess', 'wallUnitBottom', 'worktopT']);
    expect(data.templates).toHaveLength(10);
    expect(new Set(data.templates.map((t) => t.seedKey)).size).toBe(10);
    expect(slotCategorySlugs(data)).toEqual([]);
    expect(Object.keys(SEED_LINES)).toEqual(['renoda-standart', 'renoda-dolap']);
  });

  it('resolves the version 2 payload of the carcass types with their interior, and version 1 for filler and end panel', () => {
    const wardrobe = data.templates.find((t) => t.seedKey === 'gardirop-kapakli')!;
    const payload = resolvePayload(wardrobe, (slug) => `id-${slug}`);
    expect('interior' in payload && payload.interior?.default.bays[0]?.zones.map((z) => z.kind)).toEqual(['DRAWERS', 'HANG', 'SHELVES']);
    const filler = data.templates.find((t) => t.seedKey === 'dolap-dolgu')!;
    expect('interior' in resolvePayload(filler, (slug) => slug)).toBe(false);
  });

  it('refuses a kitchen module type in a storage line and a storage type in a kitchen line', () => {
    const raw = (d: ReturnType<typeof loadRenodaStorageLine>) => ({ version: 1, line: { ...d.line }, templates: d.templates.map(({ rawPayload, ...t }) => ({ ...t, payload: rawPayload })) });
    const storage = raw(data);
    expect(() => parseLineData({ ...storage, templates: [{ ...storage.templates[0], moduleType: 'BASE' }] })).toThrow(/template "gardirop-kapakli" is BASE, which does not belong to a STORAGE line/);
    const kitchen = raw(loadRenodaStandardLine() as never);
    expect(() => parseLineData({ ...kitchen, templates: [{ ...kitchen.templates[0], moduleType: 'STORAGE_FILLER' }] })).toThrow(/is STORAGE_FILLER, which does not belong to a KITCHEN line/);
  });

  it('refuses a version 2 payload with an unknown interior key, and a carcass type without one', () => {
    const wardrobe = data.templates.find((t) => t.seedKey === 'gardirop-kapakli')!;
    const { rawPayload, ...rest } = wardrobe;
    const doc = (payload: unknown) => ({ version: 1, line: { ...data.line }, templates: [{ ...rest, payload }] });
    const unknown = JSON.parse(JSON.stringify(rawPayload));
    unknown.interior.default.bays[0].zones[0].extra = 1;
    expect(() => parseLineData(doc(unknown))).toThrow(/template "gardirop-kapakli" has an invalid payload/);
    expect(() => parseLineData(doc(rawPayload))).not.toThrow();
  });
});

describe('line options merge (add only)', () => {
  const entry = (id: string, extra: Record<string, unknown> = {}) => ({ id, labelTr: id, labelEn: id, colourHex: '#000000', materialKey: `front.${id}`, tier: 0, ...extra });
  const options = (front: ReturnType<typeof entry>[]) => ConfigLineOptionsSchema.parse({ frontFinish: front });

  it('adds missing entries, keeps extra and stored labels and hidden flags, and hides what the data hides', () => {
    const stored = options([entry('a', { labelTr: 'A (admin)' }), entry('b', { hidden: true }), entry('x')]);
    const data = options([entry('a'), entry('b'), entry('c'), entry('d', { hidden: true })]);
    const merged = mergeLineOptions(stored, data);
    expect(merged.added).toEqual(['frontFinish.c', 'frontFinish.d']);
    expect(merged.hidden).toEqual([]);
    expect(merged.next.frontFinish.map((o) => [o.id, o.labelTr, o.hidden ?? false])).toEqual([
      ['a', 'A (admin)', false], ['b', 'b', true], ['x', 'x', false], ['c', 'c', false], ['d', 'd', true],
    ]);
    expect(merged.notes).toEqual([
      'option frontFinish.a: labels differ from the data; the line\'s labels kept',
      'option frontFinish.b: hidden on the line; kept hidden',
      'option frontFinish.x: not in the data; kept',
    ]);
    expect(merged.conflicts).toEqual([]);
    const hide = mergeLineOptions(options([entry('a')]), options([entry('a', { hidden: true })]));
    expect(hide.hidden).toEqual(['frontFinish.a']);
    expect(hide.next.frontFinish[0]!.hidden).toBe(true);
  });

  it('reports a frozen-field difference as a conflict, never as a write', () => {
    const merged = mergeLineOptions(options([entry('a')]), options([entry('a', { colourHex: '#ffffff' })]));
    expect(merged.conflicts).toEqual(['option frontFinish.a: changed in the data (colour, material key and tier are frozen; write a new line)']);
    expect(merged.next.frontFinish[0]!.colourHex).toBe('#000000');
  });

  it('CV3-05a5a: the approved market options are a pure addition to the 18 seeded entries (no conflict, no change)', () => {
    const data = loadRenodaStandardLine().line.options;
    const counts = { frontFinish: 6, handle: 4, carcass: 3, worktop: 5 } as const;
    const seeded = ConfigLineOptionsSchema.parse(Object.fromEntries(Object.entries(counts).map(([kind, n]) => [kind, data[kind as keyof typeof counts].slice(0, n)])));
    const merged = mergeLineOptions(seeded, data);
    expect([merged.conflicts, merged.hidden]).toEqual([[], []]);
    expect(merged.added).toHaveLength(22);
    expect(stableJson(merged.next)).toBe(stableJson(data));
    expect(Object.keys(counts).map((kind) => data[kind as keyof typeof counts].length)).toEqual([16, 9, 5, 10]);
    // Every new entry has a tier and a flat colour (no paid assets).
    for (const kind of Object.keys(counts) as (keyof typeof counts)[])
      for (const o of data[kind]) expect([o.id, typeof o.tier, /^#[0-9a-f]{6}$/.test(o.colourHex ?? '')]).toEqual([o.id, 'number', true]);
  });

  it('CV3-05a5a: a piece handle at the per-metre tier is a conflict of the seed', () => {
    const data = loadRenodaStandardLine().line.options;
    const bad = ConfigLineOptionsSchema.parse({ ...data, handle: [...data.handle, { id: 'knob-brass', labelTr: 'x', labelEn: 'x', materialKey: 'handle.knob-brass', tier: 1 }] });
    expect(mergeLineOptions(data, bad).conflicts).toEqual(['option handle.knob-brass: metre-tier-not-gola (price shape; see the reference card)']);
    expect(mergeLineOptions(data, data).conflicts).toEqual([]);
  });

  it('is a no-op on the data itself', () => {
    const data = loadRenodaStandardLine().line.options;
    const merged = mergeLineOptions(data, data);
    expect(stableJson(merged.next)).toBe(stableJson(data));
    expect([merged.added, merged.hidden, merged.notes, merged.conflicts]).toEqual([[], [], [], []]);
  });
});

describe('seed output', () => {
  it('names the server by host and port, never credentials', () => {
    expect(serverOf('postgresql://keyif:secret@localhost:5432/keyif_cv3?schema=public')).toBe('localhost:5432');
    expect(serverOf('postgresql://u:p@db.internal/keyif')).toBe('db.internal:5432');
    expect(serverOf('not a url')).toBe('?');
  });

  it('prints refusals (data errors included) and withholds other error details', () => {
    expect(describeSeedError(new Refusal('line data: seed key "x" appears twice'))).toBe('line data: seed key "x" appears twice');
    expect(describeSeedError(Object.assign(new Error('password=secret'), { code: 'P2010' }))).toBe('Error P2010 (details withheld; see the server logs of the database)');
  });
});
