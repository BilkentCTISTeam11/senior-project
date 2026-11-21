import { describe, expect, it } from 'vitest';
import { mod, row, storageDraft, validDraft } from './modular.fixtures';
import {
  type ChangeSet,
  type MappingChange,
  addModule,
  defaultProfileFor,
  emptyDraft,
  moduleTypesFor,
  buildMappingPut,
  cmToM,
  draftReasons,
  editChange,
  footprintBreaks,
  footprintDelta,
  markCells,
  mToCm,
  nudgesOf,
  parseDraftJson,
  profileOf,
  rebaseChanges,
  reshapeModule,
  MODULE_TYPES,
  serverMappingOf,
  setNudge,
  slugify,
  slugValid,
  updateModule,
  formatDraft,
  asFormDraft,
} from './modular.logic';

describe('units', () => {
  it('rounds cm to metres at 1e-4 and back', () => {
    expect(cmToM(138.8)).toBe(1.388);
    expect(cmToM(33.3333)).toBe(0.3333);
    expect(cmToM(0.004)).toBe(0);
    expect(mToCm(1.388)).toBe(138.8);
  });
});

describe('form and JSON views share one draft', () => {
  it('round-trips the draft through its JSON text', () => {
    const d = validDraft();
    const parsed = parseDraftJson(formatDraft(d));
    expect(parsed.ok && asFormDraft(parsed.value)).toEqual(d);
  });

  it('a form edit changes the JSON text and a JSON edit changes the form draft', () => {
    const d = validDraft();
    const edited = updateModule(d, 1, reshapeModule(d.modules[1]!, { footprint: { w: cmToM(80.5), d: 1 } }));
    expect(JSON.parse(formatDraft(edited)).modules[1].footprint.w).toBe(0.805);
    const fromJson = parseDraftJson(formatDraft(edited).replace('"openEnd": "WARN"', '"openEnd": "BLOCK"'));
    expect(fromJson.ok && asFormDraft(fromJson.value)?.rules.openEnd).toBe('BLOCK');
  });

  it('renaming a module key follows into the preset chains', () => {
    const d = validDraft();
    const next = updateModule(d, 1, { ...d.modules[1]!, key: 'mid' });
    expect(next.presets[0]!.chain).toEqual(['a', 'mid', 'c']);
  });

  it.each([
    ['{\n  "a": 1,\n  "b": }', 3, 8],
    ['{"a": 1,}', 1, 9],
    ['{"a": [1, 2', 1, 12],
    ['', 1, 1],
    ['{"a" 1}', 1, 6],
  ])('reports line and column of a syntax error in %j', (text, line, column) => {
    const r = parseDraftJson(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect([r.line, r.column]).toEqual([line, column]);
  });

  it('a payload too malformed for the form is not a form draft', () => {
    expect(asFormDraft({ modules: 'x' })).toBeNull();
    expect(asFormDraft({ ...validDraft(), modules: [{ key: 'a' }] })).toBeNull();
  });
});

describe('connectors and the z nudge', () => {
  it('a nudge moves only z of a LEFT/RIGHT connector, within ±10 cm', () => {
    const m = mod('b', 'ARMLESS', 0.7, 1);
    const before = m.connectors.find((c) => c.key === 'r')!;
    const nudged = setNudge(m, 'r', 4).connectors.find((c) => c.key === 'r')!;
    expect(nudged.x).toBe(before.x);
    expect(nudged.z).toBeCloseTo(before.z + 0.04, 10);
    expect(setNudge(m, 'r', 50).connectors.find((c) => c.key === 'r')!.z).toBeCloseTo(before.z + 0.1, 10);
    expect(setNudge(m, 'r', -50).connectors.find((c) => c.key === 'r')!.z).toBeCloseTo(-0.5, 10);
    expect(nudgesOf(setNudge(m, 'r', 4)).r).toBe(0.04);
  });

  it('clamps |z| to d/2', () => {
    const m = mod('b', 'ARMLESS', 0.7, 0.15);
    const z = setNudge(m, 'l', 10).connectors.find((c) => c.key === 'l')!.z;
    expect(Math.abs(z)).toBeLessThanOrEqual(0.075 + 1e-9);
  });

  it('never moves a FRONT connector', () => {
    const m = mod('k', 'CORNER', 1, 1.1);
    const front = m.connectors.find((c) => c.side === 'FRONT')!;
    const after = setNudge(m, front.key, 8).connectors.find((c) => c.key === front.key)!;
    expect(after).toEqual(front);
  });

  it('changing the footprint recomputes the connectors and keeps the nudge', () => {
    const m = setNudge(mod('b', 'ARMLESS', 0.7, 1), 'r', 4);
    const wider = reshapeModule(m, { footprint: { w: 0.9, d: 1 } });
    const r = wider.connectors.find((c) => c.key === 'r')!;
    expect(r.x).toBe(0.45);
    expect(r.z).toBeCloseTo(-0.5 + 0.04, 10);
  });

  it('changing the type recomputes connectors and sets `free` for an ottoman only', () => {
    const o = reshapeModule(mod('b', 'ARMLESS', 0.7, 1), { moduleType: 'OTTOMAN' });
    expect(o.connectors).toEqual([]);
    expect(o.free).toBe(true);
    expect(reshapeModule(o, { moduleType: 'ARMLESS' }).free).toBeUndefined();
  });

  it('MOD-7 7c: a console joins on both sides, is not free, and is offered in the type list', () => {
    const c = reshapeModule(mod('t', 'ARMLESS', 0.4, 0.93), { moduleType: 'CONSOLE' });
    expect(c.connectors.map((x) => x.side)).toEqual(['LEFT', 'RIGHT']);
    expect(c.free).toBeUndefined();
    expect(MODULE_TYPES).toContain('CONSOLE');
  });

  it('never overwrites connectors that carry different profiles', () => {
    const m = mod('b', 'ARMLESS', 0.7, 1);
    const custom = { ...m, connectors: [{ ...m.connectors[0]!, profile: 'low' }, m.connectors[1]!] };
    expect(profileOf(custom)).toBeNull();
    expect(reshapeModule(custom, { footprint: { w: 0.9, d: 1 } }).connectors).toEqual(custom.connectors);
    expect(setNudge(custom, 'l', 3)).toBe(custom);
  });
});

describe('client-side validation', () => {
  it('a valid draft has no reasons; a broken one reports them (so save stays disabled)', () => {
    expect(draftReasons(validDraft())).toEqual([]);
    const broken = { ...validDraft(), presets: [{ key: 'p', labelTr: 'P', shape: 'STRAIGHT', chain: ['a', 'zzz'] }] };
    expect(draftReasons(broken)).toContain('preset-module:p:zzz');
    expect(draftReasons({ ...validDraft(), modules: [] }).length).toBeGreaterThan(0);
  });
});

describe('footprint pre-check', () => {
  it('uses the server rule: 1 cm per axis plus noise', () => {
    expect(footprintDelta({ width: 1.41, depth: 1 }, { w: 1.4, d: 1 }).ok).toBe(true);
    expect(footprintDelta({ width: 1.4101, depth: 1 }, { w: 1.4, d: 1 }).ok).toBe(false);
    expect(footprintDelta({ width: 1.482, depth: 1 }, { w: 1.4, d: 1 })).toMatchObject({ dw: 8.2, dd: 0, ok: false });
  });

  it('lists the mapped products a changed footprint would break', () => {
    const d = validDraft();
    const rows = [row('a', 'dove', 'p1', 1.4, 1), row('b', 'dove', 'p2', 0.7, 1), row('gone', 'dove', 'p3', 9, 9)];
    expect(footprintBreaks(d, rows)).toEqual([]);
    const wider = updateModule(d, 1, reshapeModule(d.modules[1]!, { footprint: { w: 0.8, d: 1 } }));
    expect(footprintBreaks(wider, rows)).toEqual([{ moduleKey: 'b', finishKey: 'dove', dw: -10, dd: 0 }]);
  });
});

describe('mapping change set', () => {
  const server = serverMappingOf([row('a', 'dove', 'p1', 1.4, 1), row('b', 'dove', 'p2', 0.7, 1)]);
  const set = (moduleKey: string, finishKey: string, productId: string, variantId: string | null = null): MappingChange => ({ kind: 'set', moduleKey, finishKey, productId, variantId });
  const remove = (moduleKey: string, finishKey: string): MappingChange => ({ kind: 'remove', moduleKey, finishKey });
  const apply = (edits: MappingChange[], from: ChangeSet = new Map()) => edits.reduce((p, e) => editChange(p, server, e), from);

  it('sends only the changes, never the unchanged rows', () => {
    const pending = apply([set('c', 'dove', 'p9'), remove('a', 'dove')]);
    expect(buildMappingPut(pending, 3)).toEqual({
      contentVersion: 3,
      set: [{ moduleKey: 'c', finishKey: 'dove', productId: 'p9', variantId: null }],
      remove: [{ moduleKey: 'a', finishKey: 'dove' }],
    });
  });

  it('a set equal to the stored row is no change', () => {
    expect(apply([set('a', 'dove', 'p1')]).size).toBe(0);
  });

  it('collapses a set and a remove on the same key', () => {
    expect(apply([set('c', 'dove', 'p9'), remove('c', 'dove')]).size).toBe(0);
    const reset = apply([remove('a', 'dove'), set('a', 'dove', 'p1')]);
    expect(reset.size).toBe(0);
    const swapped = apply([remove('a', 'dove'), set('a', 'dove', 'p7')]);
    expect(buildMappingPut(swapped, 1)).toMatchObject({ set: [{ productId: 'p7' }], remove: [] });
  });

  it('rebases after a 409: drops gone keys and entries the server already has, keeps the rest', () => {
    const pending = apply([set('c', 'dove', 'p9'), set('b', 'linen', 'p5'), remove('a', 'dove'), set('b', 'dove', 'p8')]);
    // The reload: key c is gone, 'b dove' now holds p8, 'a dove' was removed elsewhere.
    const fresh = serverMappingOf([row('b', 'dove', 'p8', 0.7, 1)]);
    const valid = new Set(['a|dove', 'b|dove', 'b|linen']);
    const next = rebaseChanges(pending, fresh, valid);
    expect([...next.keys()]).toEqual(['b|linen']);
  });

  it('keeps the remove of a retired row (its key is gone but the row is not)', () => {
    const pending = apply([remove('a', 'dove')]);
    expect(rebaseChanges(pending, server, new Set(['b|dove'])).size).toBe(1);
  });

  it('marks cells by `index` into the sent set, and the rest go to the banner', () => {
    const sent = [
      { moduleKey: 'a', finishKey: 'dove', productId: 'p', variantId: null },
      { moduleKey: 'b', finishKey: 'dove', productId: 'q', variantId: null },
    ];
    const { cells, banner } = markCells(sent, [{ index: 1, reason: 'footprint', dw: 8.2, dd: 0 }, { reason: 'taken' }]);
    expect(cells.get('b|dove')).toEqual({ reason: 'footprint', dw: 8.2, dd: 0 });
    expect(cells.size).toBe(1);
    expect(banner).toEqual(['taken']);
  });
});

describe('create form slug', () => {
  it('derives a valid slug from a Turkish name', () => {
    expect(slugify('Çok Güzel Köşe Takımı')).toBe('cok-guzel-kose-takimi');
    expect(slugValid(slugify('Bagley'))).toBe(true);
    expect(slugValid('revisions')).toBe(false);
    expect(slugValid('a')).toBe(false);
  });
});

describe('MOD-9c: kinds', () => {
  it('lists only the kind\'s module types (sofa = the MOD-2 list), keeping a stored outside type visible', () => {
    expect(moduleTypesFor('SOFA')).toEqual(MODULE_TYPES);
    expect(moduleTypesFor('STORAGE')).toEqual(['UNIT', 'CORNER_UNIT']);
    expect(moduleTypesFor('STORAGE', 'ARMLESS')).toEqual(['UNIT', 'CORNER_UNIT', 'ARMLESS']);
    expect(moduleTypesFor('STORAGE', 'UNIT')).toEqual(['UNIT', 'CORNER_UNIT']);
  });

  it('a new module row is an armless seat in a sofa system and a storage unit in a storage system', () => {
    expect(addModule(emptyDraft()).modules[0]!.connectors.map((c) => c.profile)).toEqual(['seat', 'seat']);
    expect(addModule(emptyDraft(), 'SOFA').modules[0]!.moduleType).toBe('ARMLESS');
    const unit = addModule(emptyDraft(), 'STORAGE').modules[0]!;
    expect(unit.moduleType).toBe('UNIT');
    expect(unit.connectors.map((c) => c.profile)).toEqual(['storage', 'storage']);
  });

  it('the connector profile falls back to the type\'s default, never a forced seat', () => {
    expect(defaultProfileFor('UNIT')).toBe('storage');
    expect(defaultProfileFor('CORNER_UNIT')).toBe('storage');
    expect(defaultProfileFor('ARMLESS')).toBe('seat');
    // A storage module without connectors (hand-edited JSON) gets storage connectors back, not seat ones.
    const bare = { ...mod('u', 'UNIT', 0.4, 0.29), connectors: [] };
    expect(profileOf(bare)).toBe('storage');
    expect(reshapeModule(bare, { footprint: { w: 0.5, d: 0.29 } }).connectors.map((c) => c.profile)).toEqual(['storage', 'storage']);
    expect(reshapeModule(bare, { moduleType: 'CORNER_UNIT' }).connectors.map((c) => c.profile)).toEqual(['storage', 'storage']);
    // Sofa behaviour unchanged: an ottoman turned back into a seat gets seat connectors; an existing profile is kept.
    expect(reshapeModule(reshapeModule(mod('b', 'ARMLESS', 0.7, 1), { moduleType: 'OTTOMAN' }), { moduleType: 'ARMLESS' }).connectors.map((c) => c.profile)).toEqual(['seat', 'seat']);
    const low = reshapeModule(mod('b', 'ARMLESS', 0.7, 1), { profile: 'low' });
    expect(reshapeModule(low, { footprint: { w: 0.8, d: 1 } }).connectors.map((c) => c.profile)).toEqual(['low', 'low']);
  });

  it('client validation checks the kind\'s types like the server', () => {
    expect(draftReasons(storageDraft(), 'STORAGE')).toEqual([]);
    expect(draftReasons(validDraft(), 'SOFA')).toEqual([]);
    expect(draftReasons(validDraft(), 'STORAGE').some((r) => r.startsWith('type-kind:'))).toBe(true);
    expect(draftReasons(storageDraft(), 'SOFA').some((r) => r.startsWith('type-kind:'))).toBe(true);
  });
});
