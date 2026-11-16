import { describe, expect, it } from 'vitest';
import { chainOrder, modularMappingKey } from '@keyif/scene-engine';
import { COMPOSE_PARAM_MAX, encodeComposeDraft } from '@keyif/scene-schema';
import { mappingRow, payload, storageView, SYSTEM_ID, view } from './modular.fixtures';
import {
  buildConfiguratorData,
  candidatesAt,
  chainEnds,
  composeParamOf,
  counterIds,
  noticeableSkips,
  dimensionsOf,
  draftIssues,
  initialDraft,
  memberViews,
  PREVIEW_BOX_HEIGHT,
  placeProductId,
  PREVIEW_FIT_MARGIN,
  previewFitMargin,
  previewSignature,
  priceOf,
  restoreDraft,
  type ConfiguratorData,
} from './modular.logic';

const data = (extra = {}): ConfiguratorData => buildConfiguratorData(view(extra))!;
const draftOf = (d: ConfiguratorData, from?: string) => initialDraft(d, counterIds(), from)!;

describe('buildConfiguratorData', () => {
  it('builds the catalogue of one system and its current revision', () => {
    const d = data();
    expect(d.catalog.get(SYSTEM_ID)?.revisions.get(1)).toBe(d.rev);
    expect(d.mapping.size).toBe(10);
  });

  it('is null for a payload that does not parse or has no preset', () => {
    expect(buildConfiguratorData(view({ payload: { nope: true } }))).toBeNull();
    expect(buildConfiguratorData(view({ payload: payload({ presets: [] }) }))).toBeNull();
  });

  it('leaves out rows whose variant is unavailable', () => {
    const rows = view().mapping.map((r) =>
      r.moduleKey === 'armless-chair' && r.finishKey === 'dove' ? { ...r, variant: { id: 'v1', name: 'Büyük', priceDelta: 0, available: false } } : r,
    );
    expect(data({ mapping: rows }).mapping.has('armless-chair|dove')).toBe(false);
  });
});

describe('priceOf', () => {
  it('sums price + variant.priceDelta per member, each rounded to 2 decimals (summarizeCost)', () => {
    const rows = view().mapping.map((r) =>
      r.moduleKey === 'armless-chair' && r.finishKey === 'dove' ? { ...r, product: { ...r.product, price: 999.999 }, variant: { id: 'v1', name: 'Büyük', priceDelta: 150.004, available: true } } : r,
    );
    const d = data({ mapping: rows });
    // 1000 + 1150 (999.999 + 150.004 = 1150.003 -> 1150) + 1000
    expect(priceOf(draftOf(d), d)).toEqual({ total: 3150, unpriced: 0 });
  });
});

describe('initialDraft', () => {
  it('opens the first preset in the first finish', () => {
    const d = data();
    expect(chainOrder(draftOf(d)).map((m) => m.moduleKey)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
  });

  it('?from= picks the first preset with that product’s module, in the finish it is mapped in', () => {
    const d = data();
    const comp = draftOf(d, 'p-corner-stone');
    expect(chainOrder(comp).map((m) => m.moduleKey)).toContain('corner');
    expect(comp.finishKey).toBe('stone');
  });

  describe('MOD-8 ?finish=', () => {
    // Linen builds only the second preset once the corner is mapped in it (the armless chair has no linen).
    const withLinenCorner = () => data({ mapping: [...view().mapping, mappingRow('corner', 'linen')] });
    const keys = (comp: ReturnType<typeof draftOf>) => chainOrder(comp).map((m) => m.moduleKey);

    it('tries the finish across the presets in order before the default', () => {
      const d = withLinenCorner();
      const comp = initialDraft(d, counterIds(), null, 'linen')!;
      expect(comp.finishKey).toBe('linen');
      expect(keys(comp)).toEqual(['laf-sofa', 'corner', 'raf-loveseat']);
    });

    it('falls back to the default for an unknown or unbuildable finish', () => {
      const d = data();
      for (const finish of ['nope', 'stone', '']) {
        const comp = initialDraft(d, counterIds(), null, finish)!;
        expect(comp.finishKey).toBe('dove');
        expect(keys(comp)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
      }
    });

    it('a ?from= product of the system wins over the finish; an unknown one does not', () => {
      const d = withLinenCorner();
      expect(initialDraft(d, counterIds(), 'p-corner-stone', 'linen')!.finishKey).toBe('stone');
      expect(initialDraft(d, counterIds(), 'p-elsewhere', 'linen')!.finishKey).toBe('linen');
    });
  });
});

describe('candidatesAt', () => {
  it('offers only modules that fit, and nothing at an arm end', () => {
    const d = data();
    const comp = draftOf(d, undefined);
    // Straight loveseat–chair–loveseat is closed at both arms.
    expect(candidatesAt(comp, d, chainEnds(comp, d.rev).end)).toEqual([]);
    expect(candidatesAt(comp, d, chainEnds(comp, d.rev).start!)).toEqual([]);
  });

  it('lists the fitting modules after the arm is removed, disabling those without a mapping or over the cap', () => {
    const d = data();
    const comp = draftOf(d);
    const arm = comp.modules[2]!.itemId;
    const open = { ...comp, modules: comp.modules.filter((m) => m.itemId !== arm) };
    const keys = candidatesAt(open, d, chainEnds(open, d.rev).end).map((c) => c.moduleKey);
    expect(keys).toEqual(expect.arrayContaining(['armless-chair', 'raf-loveseat', 'corner']));
    expect(keys).not.toContain('laf-loveseat');
  });

  it('lists every module disabled with max-modules at the cap', () => {
    const d = data({ payload: payload({ rules: { maxModules: 3, openEnd: 'WARN' } }) });
    const comp = draftOf(d);
    const candidates = candidatesAt(comp, d, chainEnds(comp, d.rev).end);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c) => c.disabled === 'max-modules')).toBe(true);
  });
});

describe('draftIssues and memberViews', () => {
  it('a closed preset has no issues and lays out', () => {
    const d = data();
    const comp = draftOf(d);
    expect(draftIssues(comp, d)).toEqual([]);
    expect(memberViews(comp, d).members).toHaveLength(3);
    expect(dimensionsOf(comp, d)!.width).toBeGreaterThan(3);
  });

  it('an open end is a WARNING under rules.openEnd WARN', () => {
    const d = data();
    const comp = draftOf(d);
    const open = { ...comp, modules: comp.modules.slice(0, 2) };
    const issues = draftIssues(open, d);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['COMPOSITION_OPEN_END', 'WARNING']]);
  });

  it('prefers the mobile derivative', () => {
    const d = data();
    expect(memberViews(draftOf(d), d).members[0]!.glbUrl).toBe('/laf-loveseat-dove-m.glb');
  });
});

describe('compose round-trip and rebuild', () => {
  it('encodes a draft and restores the same chain and finishes', () => {
    const d = data();
    const comp = draftOf(d);
    const raw = composeParamOf(comp, d)!;
    expect(raw).not.toBeNull();
    expect(raw.length).toBeLessThan(COMPOSE_PARAM_MAX);
    const restored = restoreDraft(d, raw, counterIds('r'));
    expect(restored).toMatchObject({ ok: true, dropped: 0 });
    if (restored.ok) expect(chainOrder(restored.comp).map((m) => m.moduleKey)).toEqual(chainOrder(comp).map((m) => m.moduleKey));
  });

  it('drops a module the revision no longer has, with a count', () => {
    const d = data();
    const raw = encodeComposeDraft({ s: SYSTEM_ID, r: 7, f: 'dove', m: [['laf-loveseat'], ['gone'], ['armless-chair'], ['raf-loveseat']] });
    const restored = restoreDraft(d, raw, counterIds());
    expect(restored).toMatchObject({ ok: true, dropped: 1 });
  });

  it('refuses another system, a too-long, a malformed and a schema-invalid parameter', () => {
    const d = data();
    expect(restoreDraft(d, encodeComposeDraft({ s: '11111111-1111-4111-8111-111111111111', r: 1, f: 'dove', m: [['laf-loveseat']] }), counterIds())).toEqual({ ok: false, reason: 'compose-system' });
    expect(restoreDraft(d, 'a'.repeat(COMPOSE_PARAM_MAX + 1), counterIds())).toEqual({ ok: false, reason: 'compose-too-long' });
    expect(restoreDraft(d, '***', counterIds())).toEqual({ ok: false, reason: 'compose-encoding' });
    expect(restoreDraft(d, btoa('{"s":100}'), counterIds())).toEqual({ ok: false, reason: 'compose-schema' });
  });

  it('a broken chain has no compose parameter (placing is disabled)', () => {
    const d = data();
    const comp = draftOf(d);
    const broken = { ...comp, modules: comp.modules.map(({ attach: _attach, ...m }) => m) };
    expect(composeParamOf(broken, d)).toBeNull();
  });

  it('placeProductId is the first module’s mapped product', () => {
    const d = data();
    expect(placeProductId(draftOf(d), d)).toBe('p-laf-loveseat-dove');
    expect(mappingRow('a', 'b').product.id).toBe('p-a-b');
  });
});

describe('noticeableSkips (MOD-7 7a-2: "N modülde yok")', () => {
  // Elvas-like: `seat` exists in beige and polka, `chaise` only in lime.
  const data = {
    rev: { finishes: [{ key: 'beige' }, { key: 'polka' }, { key: 'lime' }] },
    mapping: new Map([
      [modularMappingKey('seat', 'beige'), {}],
      [modularMappingKey('seat', 'polka'), {}],
      [modularMappingKey('chaise', 'lime'), {}],
    ]),
  } as unknown as Parameters<typeof noticeableSkips>[2];
  const comp = { modules: [{ itemId: 's1', moduleKey: 'seat' }, { itemId: 'c1', moduleKey: 'chaise' }] } as unknown as Parameters<typeof noticeableSkips>[0];

  it('does not count a module that exists in one finish only', () => {
    expect(noticeableSkips(comp, ['c1'], data)).toBe(0);
  });

  it('counts a module that has other finishes but not this one, and ignores unknown ids', () => {
    expect(noticeableSkips(comp, ['s1', 'c1', 'gone'], data)).toBe(1);
  });
});

describe('MOD-9c storage preview', () => {
  const storage = () => buildConfiguratorData(storageView())!;

  it('carries the system kind into the engine entry (the editor orients a new storage group, 9b)', () => {
    expect(storage().catalog.get(SYSTEM_ID)!.kind).toBe('STORAGE');
    expect(data().catalog.get(SYSTEM_ID)!.kind).toBe('SOFA');
  });

  it('member boxes are as tall as the mapped product in the current finish, 0.8 m without a height', () => {
    const d = storage();
    const comp = draftOf(d);
    expect(memberViews(comp, d).members.map((m) => m.height)).toEqual([1.2, 1.2, 1.2]);
    const oak = { ...comp, finishKey: 'oak' };
    expect(memberViews(oak, d).members.map((m) => m.height)).toEqual([0.9, PREVIEW_BOX_HEIGHT, 0.9]);
    // An override follows the module's own finish.
    const mixed = { ...comp, modules: comp.modules.map((m, i) => (i === 0 ? { ...m, finishKey: 'oak' } : m)) };
    expect(memberViews(mixed, d).members.map((m) => m.height)).toEqual([0.9, 1.2, 1.2]);
    // Unmapped: the fallback.
    const unmapped = { ...comp, finishKey: 'none' };
    expect(memberViews(unmapped, d).members.every((m) => m.height === PREVIEW_BOX_HEIGHT)).toBe(true);
  });

  it('the composition height is the tallest member', () => {
    const d = storage();
    const comp = draftOf(d);
    expect(dimensionsOf(comp, d)).toMatchObject({ width: 1.2, depth: 0.29, height: 1.2 });
    expect(dimensionsOf({ ...comp, finishKey: 'oak' }, d)!.height).toBe(0.9);
    // Sofa fixtures: 0.8 m products.
    expect(dimensionsOf(draftOf(data()), data())!.height).toBe(0.8);
  });

  it('the camera refit key is today\'s floor key for sofas and adds the tallest member for storage', () => {
    const rect = { minX: -0.6, minZ: -0.145, maxX: 0.6, maxZ: 0.145 };
    const legacy = [rect.minX, rect.minZ, rect.maxX, rect.maxZ].map((n) => n.toFixed(2)).join(',');
    expect(previewSignature(rect, [{ height: 1.2 }, { height: 0.9 }])).toBe(legacy);
    expect(previewSignature(rect, [{ height: 1.2 }, { height: 0.9 }], false)).toBe(legacy);
    expect(previewSignature(rect, [{ height: 1.2 }, { height: 0.9 }], true)).toBe(`${legacy},1.20`);
    expect(previewSignature(rect, [{ height: 0.9 }], true)).not.toBe(previewSignature(rect, [{ height: 1.2 }], true));
    expect(previewSignature(null, [], true)).toBe('none');
  });

  it('MOD-9d: the camera margin grows for a compact tall storage group (a corner) and stays the base for rows and sofas', () => {
    const corner = { minX: 0, minZ: 0, maxX: 0.7, maxZ: 0.7 };
    const row = { minX: 0, minZ: 0, maxX: 1.54, maxZ: 0.29 };
    expect(previewFitMargin(corner, [{ height: 0.88 }], true)).toBeCloseTo(1.5 * (Math.hypot(0.7, 0.7, 0.88) / 0.88 / 1.25), 6);
    expect(previewFitMargin(corner, [{ height: 0.88 }], true)).toBeGreaterThan(1.75);
    expect(previewFitMargin(row, [{ height: 0.9 }, { height: 0.3 }], true)).toBe(PREVIEW_FIT_MARGIN);
    // sofas (no height line) are untouched, whatever their shape
    expect(previewFitMargin(corner, [{ height: 0.88 }])).toBe(PREVIEW_FIT_MARGIN);
    expect(previewFitMargin(corner, [{ height: 0.88 }], false)).toBe(PREVIEW_FIT_MARGIN);
    expect(previewFitMargin(null, [], true)).toBe(PREVIEW_FIT_MARGIN);
    expect(previewFitMargin({ minX: 0, minZ: 0, maxX: 0, maxZ: 0 }, [], true)).toBe(PREVIEW_FIT_MARGIN);
  });
});
