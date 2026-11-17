import { describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { templateCatalogOf, type KitchenPlanWarning } from '@keyif/scene-engine';
import { testI18n } from '../test-i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import {
  KITCHEN_REFUSAL_KEYS,
  KITCHEN_WARNING_CODES,
  kitchenFreeStretchText,
  kitchenRefusalText,
  kitchenWarningText,
  mergeCatalogs,
  overPlacementLimit,
  planRefusal,
  roundRuns,
} from './kitchen';
import { lineCatalog } from './three/cabinetTestKit';

/** CV3-05a §6.5 (05a1b part): the refusal and planner-warning texts, tr and en, and the pure helpers. */
const WARNINGS: KitchenPlanWarning[] = [
  { code: 'aisle.narrow', runId: 'r', cm: 95, to: 'run' },
  { code: 'shortWorktop', cm: 150 },
  { code: 'wallTooLow', wallKey: 'w:w0', ceiling: 1.8 },
  { code: 'fridgeNoWall' },
  { code: 'fridgeNoSpace' },
  { code: 'tallTooHigh', role: 'fridgeTall' },
  { code: 'tallScribe', wallKey: 'w:w0' },
  { code: 'ceilingCheck', wallKey: 'w:w0', ceiling: 2.1 },
  { code: 'cornerLeftEmpty', vertex: 1 },
  { code: 'noSink' },
  { code: 'noCookingZone' },
  { code: 'noGo', category: 'kombi', itemId: 'k', kind: 'WALL' },
  { code: 'noGo', category: 'petek', itemId: 'p', kind: 'BASE', note: 'petekMove' },
  ...(['fixed-corner', 'corner', 'inset', 'gap', 'obstacle', 'wall', 'occupied'] as const).map((reason): KitchenPlanWarning => ({ code: 'panelSkipped', runId: 'r', reason })),
];

describe('kitchen texts', () => {
  it.each(['tr', 'en'] as const)('every refusal and warning has a %s text (no missing key)', async (lng) => {
    const i18n = await testI18n(lng);
    const missing: string[] = [];
    i18n.on('missingKey', (_l, _ns, key) => missing.push(key));
    i18n.options.saveMissing = true;
    for (const key of KITCHEN_REFUSAL_KEYS) {
      expect(i18n.exists(key), key).toBe(true);
      expect(kitchenRefusalText(i18n.t, { key, params: { cm: 56, limit: 8, vertex: 0, role: 'sinkBase', reason: 'x' } })).not.toContain('{{');
    }
    expect(new Set(WARNINGS.map((w) => w.code))).toEqual(new Set(KITCHEN_WARNING_CODES));
    for (const w of WARNINGS) {
      const text = kitchenWarningText(i18n.t, w);
      expect(text, w.code).not.toMatch(/editor\.kitchen|\{\{/);
    }
    for (const c of ['petek', 'kombi', 'termosifon', 'klima']) expect(i18n.exists(`editor.kitchen.noGo.${c}`)).toBe(true);
    expect(i18n.exists('editor.run.useKitchen')).toBe(true);
    expect(kitchenFreeStretchText(i18n.t, 0.25)).toMatch(/25/);
    expect(missing).toEqual([]);
  });

  it('the spec’s sample texts; a new BLOCK reads as its own issue text', async () => {
    const i18n = await testI18n('tr');
    expect(kitchenRefusalText(i18n.t, planRefusal({ refused: 'aisle.refuseU', cm: 56 }))).toBe(
      'Karşılıklı dolaplar arasında 56 cm kalıyor; U mutfak için en az 90 cm gerekir. L deneyin.',
    );
    expect(kitchenWarningText(i18n.t, { code: 'noGo', category: 'kombi', itemId: 'k', kind: 'WALL' })).toBe('Kombi nedeniyle bu bölüme üst dolap konmadı.');
    const issue = { code: 'RUN_MODULE_OVERLAP' as const, severity: 'BLOCK' as const, itemIds: ['a', 'b'], message: 'Two modules of a run overlap.' };
    expect(kitchenRefusalText(i18n.t, { key: 'editor.kitchen.refuse.block', issue })).toBe(`Bu değişiklik yapılamadı: ${i18n.t('editor.issues.RUN_MODULE_OVERLAP', { defaultValue: issue.message })}`);
  });

  it('planRefusal maps every planner refusal onto a listed key', () => {
    const refusals = [
      { refused: 'empty' }, { refused: 'tooMany' }, { refused: 'notAdjacent' }, { refused: 'faceMixed' }, { refused: 'hasRun' }, { refused: 'unknownWall' },
      { refused: 'unavailable' }, { refused: 'corner', vertex: 1 }, { refused: 'aisle.refuseU', cm: 50 }, { refused: 'refuse.config', role: 'sinkBase' },
      { refused: 'nothing' }, { refused: 'limit.runs' }, { refused: 'limit.modules' }, { refused: 'detached' }, { refused: 'wallTooLow' },
    ] as const;
    for (const r of refusals) expect(KITCHEN_REFUSAL_KEYS).toContain(planRefusal(r).key);
  });
});

describe('kitchen helpers', () => {
  it('roundRuns: offsets and insets at 0.1 mm, the same object when nothing changes', () => {
    const scene = { ...emptyScene('r'), kitchenRuns: [{ id: 'r', kind: 'BASE' as const, wall: { wallId: 'w' }, fixedEnd: 'START' as const, inset: 0.10004 }] };
    const rounded = roundRuns({ ...scene, items: [{ id: 'm', productId: 'p', variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', runId: 'r', runOffset: 0.60006 }] });
    expect(rounded.kitchenRuns![0]!.inset).toBe(0.1);
    expect(rounded.items[0]!.runOffset).toBe(0.6001);
    expect(roundRuns(rounded)).toBe(rounded);
  });

  it('mergeCatalogs: the fresh entry wins, the pinned revisions stay', () => {
    const current = lineCatalog();
    const id = [...current.keys()][0]!;
    const fresh = templateCatalogOf({ products: [{ id, available: true, configTemplate: { ...current.get(id)!, currentRev: 2 } }], revisions: [], lines: [] });
    const merged = mergeCatalogs(current, fresh);
    expect(merged.get(id)!.currentRev).toBe(2);
    expect([...merged.get(id)!.revisions.keys()]).toEqual([1]);
    expect(merged.size).toBe(current.size);
  });

  it('overPlacementLimit: over the plan (a downgrade) is flagged for the banner; no limit never is', () => {
    const scene = { ...emptyScene('r'), kitchenRuns: [{ id: 'a', kind: 'BASE' as const, wall: { wallId: 'w' }, fixedEnd: 'START' as const, inset: 0 }, { id: 'b', kind: 'BASE' as const, wall: { wallId: 'w' }, fixedEnd: 'START' as const, inset: 0 }] };
    expect(overPlacementLimit(scene, 1)).toBe(true);
    expect(overPlacementLimit(scene, 2)).toBe(false);
    expect(overPlacementLimit(scene, null)).toBe(false);
    expect(overPlacementLimit(null, 0)).toBe(false);
  });
});

describe('kitchen UI keys (§6.5)', () => {
  const flat = (o: unknown, prefix = ''): string[] =>
    o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => flat(v, prefix ? `${prefix}.${k}` : k)) : [prefix];
  it('tr and en hold the same editor.kitchen keys, including the §6.5 set', () => {
    const trKeys = flat(tr.editor.kitchen).sort();
    expect(flat(en.editor.kitchen).sort()).toEqual(trKeys);
    for (const key of [
      'corner.lBlocked', 'corner.continuingWall', 'fridge.title', 'fridge.solo', 'fridge.builtIn', 'fridge.none', 'fridge.width',
      'extras.ovenTall', 'extras.pantry', 'wallHeight.fromCeiling', 'ceilingClose', 'aisle.refuseU', 'aisle.narrow', 'shortWorktop',
      'wallTooLow', 'fridgeNoWall', 'noCookingZone', 'noGo.petek', 'noGo.kombi', 'noGo.termosifon', 'noGo.klima', 'freeStretch',
      'module.position', 'chain.faceMixed',
    ])
      expect(trKeys, key).toContain(key);
  });
});

