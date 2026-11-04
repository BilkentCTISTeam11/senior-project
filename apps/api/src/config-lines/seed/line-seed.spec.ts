import { ConfigLineOptionsSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { Refusal } from '../../bootstrap/refusal';
import { parseArgs } from './cli';
import { loadRenodaStandardLine, parseLineData, resolvePayload, slotCategorySlugs } from './line-data';
import { describeSeedError, mergeLineOptions, serverOf, stableJson } from './line-seed';

describe('config-line seed CLI arguments', () => {
  const required = ['--actor-email', 'a@x.test', '--expect-database', 'keyif_cv3_e2e'];

  it('is a dry run unless --apply, and activates only with --activate', () => {
    expect(parseArgs(required)).toEqual({ actorEmail: 'a@x.test', expectDatabase: 'keyif_cv3_e2e', apply: false, activate: false, reviseTemplates: false });
    expect(parseArgs([...required, '--apply', '--activate'])).toMatchObject({ apply: true, activate: true, reviseTemplates: false });
    expect(parseArgs([...required, '--revise-templates'])).toMatchObject({ apply: false, reviseTemplates: true });
    expect(parseArgs(['--actor-email=a@x.test', '--expect-database=db'])).toMatchObject({ actorEmail: 'a@x.test', expectDatabase: 'db' });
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
