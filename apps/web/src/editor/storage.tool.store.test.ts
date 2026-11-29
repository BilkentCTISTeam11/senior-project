import { beforeEach, describe, expect, it } from 'vitest';
import { configuredItemProblem } from '@keyif/scene-engine';
import { emptyScene, isStorageModuleType, type PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { STORAGE_LINE_SLUG } from './kitchen';
import { applyPreset, interiorViewOf, removeZone, setCount, setKind, type InteriorEdit } from './storageInterior';
import { planRefusal } from './kitchen';
import { creationPresetsFor, DEFAULT_SPAN_WIDTH, engineSpan, nearestWidth, spanCounts, spanWidths, STORAGE_PRESET_KEYS, STORAGE_PRESETS, type StorageDraft, type StoragePresetKey } from './storage';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProducts, storageProductId } from './three/storageTestKit';

/** CV3-09h: the storage tool's store half: presets, previews, creation, run-wide changes, flags. */
const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const templates = storageCatalog();
const s = () => useEditorStore.getState();
const WALL = { wallId: 'w0' };

function load(flags: { furniture?: boolean; storage?: boolean } = { furniture: true, storage: true }) {
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'),
    products: storageProducts(), templates, customFurnitureEnabled: flags.furniture ?? false, customStorageEnabled: flags.storage ?? false,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
}
const draft = (preset: StoragePresetKey, extra: Partial<StorageDraft> = {}): StorageDraft => ({
  preset, picks: [WALL], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' }, ...extra,
});
const members = (): PlacedItem[] => s().scene!.items.filter((i) => i.runId !== undefined);
const mains = () => members().filter((i) => !['STORAGE_FILLER', 'STORAGE_END_PANEL'].includes(templates.get(i.productId)!.moduleType));
const runOf = () => s().scene!.kitchenRuns![0]!.id;

beforeEach(() => load());

describe('presets and the plan (wall pick -> plan -> items)', () => {
  it.each(STORAGE_PRESET_KEYS.map((k) => [k]))('%s: the preview plans modules of its own template on the picked wall', (key) => {
    const plan = s().previewStorage(draft(key));
    expect('refused' in plan).toBe(false);
    if ('refused' in plan) return;
    expect(plan.runs).toHaveLength(1);
    const main = plan.members.filter((m) => m.role === 'main');
    expect(main.length).toBeGreaterThan(0);
    const spec = STORAGE_PRESETS[key];
    for (const m of main) expect([seedKeys[m.productId]]).toEqual([expect.stringMatching(new RegExp(`^(${spec.main}${spec.wide ? `|${spec.wide}` : ''})$`))]);
  });

  it('the vestiyer plans at every height of its range, not only at the minimum (fitToCeiling falls back to the unscaled interior)', () => {
    for (const height of [1.8, 2.0, 2.2, 2.4, 2.6, 'ceiling' as const]) {
      const plan = s().previewStorage(draft('vestiyer', { height }));
      expect('refused' in plan ? `refused ${height}` : plan.members.filter((m) => m.role === 'main').length > 0).toBe(true);
    }
  });

  it('createStorage writes the run and its members as one undo step; undo takes them away', () => {
    const r = s().createStorage(draft('wardrobe-hinged'));
    expect(r.ok).toBe(true);
    expect(s().scene!.kitchenRuns).toHaveLength(1);
    expect(members().length).toBeGreaterThan(1);
    expect(members().every((i) => i.runId === runOf() && isStorageModuleType(templates.get(i.productId)!.moduleType))).toBe(true);
    expect(s().past).toHaveLength(1);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    s().undo();
    expect(s().scene!.items.filter((i) => i.runId !== undefined)).toEqual([]);
  });

  it('a long wall gets the wide sliding template, a short one the standard', () => {
    const wide = s().previewStorage(draft('wardrobe-sliding'));
    if ('refused' in wide) throw new Error('refused');
    // The 4 m back wall: 3.6 m is the widest sliding module, so two modules or the wide one; either way every main is a sliding template.
    expect(wide.members.filter((m) => m.role === 'main').every((m) => /^gardirop-surgulu/.test(seedKeys[m.productId]!))).toBe(true);
  });

  it('a wall already holding a run refuses a second one (neutral limit text keys exist)', () => {
    expect(s().createStorage(draft('bookcase')).ok).toBe(true);
    const plan = s().previewStorage(draft('bookcase'));
    expect('refused' in plan || plan.members.length === 0 || plan.warnings.length > 0).toBe(true);
  });
});

describe('the creation flow\'s interior preset (09m1)', () => {
  const kinds = (i: PlacedItem) => i.config!.interior?.bays.flatMap((b) => b.zones.map((z) => z.kind));

  it('"standard" and an absent preset leave the template interior alone', () => {
    const base = s().previewStorage(draft('wardrobe-hinged'));
    const std = s().previewStorage(draft('wardrobe-hinged', { interiorPreset: 'standard' }));
    expect(std).toEqual(base);
  });

  it('createStorage puts the preset in every bay of every module (a long hang: HANG-only), in one undo step', () => {
    const r = s().createStorage(draft('wardrobe-hinged', { interiorPreset: 'longHang' }));
    expect(r.ok && r.presetSkipped).toBeFalsy();
    expect(mains().length).toBeGreaterThan(1);
    for (const i of mains()) {
      expect(kinds(i)!.length).toBeGreaterThan(0);
      expect(kinds(i)!.every((k) => k === 'HANG')).toBe(true);
      expect(configuredItemProblem({ productId: i.productId, config: i.config! }, s().templates)).toBeNull();
    }
    expect(s().past).toHaveLength(1);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    s().undo();
    expect(members()).toEqual([]);
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
  });

  it('a long hang at "Tavana kadar" on a tall wardrobe gets the smallest top box that makes its one tall door legal', () => {
    const r = s().createStorage(draft('wardrobe-hinged', { height: 'ceiling', interiorPreset: 'longHang' }));
    expect(r.ok && r.presetSkipped).toBeFalsy();
    expect(mains().length).toBeGreaterThan(1);
    for (const i of mains()) {
      expect(i.config!.interior!.bays.every((b) => b.zones.length === 1 && b.zones[0]!.kind === 'HANG')).toBe(true);
      expect(i.config!.options.topBox).toBeGreaterThan(0); // the smallest declared box that is legal (300 is too little here)
      expect([300, 400]).toContain(i.config!.options.topBox);
      expect(configuredItemProblem({ productId: i.productId, config: i.config! }, s().templates)).toBeNull();
    }
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(s().past).toHaveLength(1);
  });

  it('the ghost previews the same interior that gets built', () => {
    const plan = s().previewStorage(draft('wardrobe-hinged', { interiorPreset: 'doubleHang' }));
    if ('refused' in plan) throw new Error('refused');
    const previewed = plan.members.filter((m) => m.role === 'main').map((m) => m.config.interior);
    expect(previewed.every((i) => i?.bays.every((b) => b.zones.length === 2 && b.zones.every((z) => z.kind === 'HANG')))).toBe(true);
    s().createStorage(draft('wardrobe-hinged', { interiorPreset: 'doubleHang' }));
    expect(mains().map((i) => i.config!.interior)).toEqual(previewed);
  });

  it('a module that refuses the preset keeps its own interior and is counted', () => {
    // A bookcase offers no hanging zone: every main refuses "longHang".
    const r = s().createStorage(draft('bookcase', { interiorPreset: 'longHang' }));
    expect(r.ok).toBe(true);
    expect(r.ok && r.presetSkipped).toBe(mains().length);
    for (const i of mains()) expect(kinds(i)).not.toContain('HANG');
    expect(s().past).toHaveLength(1);
  });

  it('a bookcase takes its own preset (shelves refitted to the clear height) and counts nothing skipped', () => {
    const before = s().previewStorage(draft('bookcase'));
    if ('refused' in before) throw new Error('refused');
    const r = s().createStorage(draft('bookcase', { interiorPreset: 'bookcase' }));
    expect(r.ok && r.presetSkipped).toBeFalsy();
    for (const i of mains()) expect(i.config!.interior!.bays.every((b) => b.zones.length === 1 && b.zones[0]!.kind === 'SHELVES' && b.zones[0]!.front === 'OPEN')).toBe(true);
  });

  it('step 3 offers "standard" and the presets a planned module takes (a bookcase refuses the doors preset on this line)', () => {
    const cards = (key: StoragePresetKey) => {
      const plan = s().previewStorage(draft(key));
      if ('refused' in plan) throw new Error('refused');
      return creationPresetsFor(STORAGE_PRESETS[key].family, plan.members, templates);
    };
    expect(cards('wardrobe-hinged')).toEqual(['standard', 'longHang', 'doubleHang', 'drawersHang', 'shelves']);
    expect(cards('bookcase')).toEqual(['standard', 'bookcase']);
    expect(cards('tv')).toEqual(['standard']);
  });

  it('the guards stand: a read-only design and a missing storage flag refuse, writing nothing', () => {
    useEditorStore.setState({ readOnly: true });
    expect(s().createStorage(draft('wardrobe-hinged', { interiorPreset: 'longHang' })).ok).toBe(false);
    useEditorStore.setState({ readOnly: false });
    load({ furniture: true, storage: false });
    expect(s().createStorage(draft('wardrobe-hinged', { interiorPreset: 'longHang' })).ok).toBe(false);
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
    expect(s().past).toHaveLength(0);
  });
});

describe('a chosen width on the wall (09w)', () => {
  const builtWidth = (plan: ReturnType<typeof s>['previewStorage'] extends (d: never) => infer R ? R : never) => {
    if ('refused' in plan) throw new Error(`refused ${JSON.stringify(plan)}`);
    return plan.members.reduce((sum, m) => sum + m.config.width, 0);
  };

  it('a chosen width covers only that much of the wall; "Tüm duvar" (or no choice) fills it', () => {
    const whole = s().previewStorage(draft('wardrobe-hinged'));
    const free = builtWidth(whole);
    expect(free).toBeGreaterThan(3);
    expect(builtWidth(s().previewStorage(draft('wardrobe-hinged', { span: { width: 'wall', align: 'left' } })))).toBeCloseTo(free, 3);
    for (const width of [1.2, 1.8, 2.4]) expect(builtWidth(s().previewStorage(draft('wardrobe-hinged', { span: { width, align: 'center' } })))).toBeCloseTo(width, 3);
  });

  it('the alignment moves the run along the wall (the ghost and the built run agree)', () => {
    const inset = (align: 'left' | 'center' | 'right') => {
      const plan = s().previewStorage(draft('wardrobe-hinged', { span: { width: 1.8, align } }));
      if ('refused' in plan) throw new Error('refused');
      return [plan.runs[0]!.fixedEnd, plan.runs[0]!.inset] as const;
    };
    const [l, c, r] = [inset('left'), inset('center'), inset('right')];
    // Three different places on one wall: the distance from the fixed end differs, or the fixed end flips.
    expect(new Set([l, c, r].map((x) => x.join(':'))).size).toBe(3);
  });

  it('createStorage builds exactly the previewed width in ONE undo step', () => {
    const d = draft('bookcase', { span: { width: 1.8, align: 'right' } });
    const planned = builtWidth(s().previewStorage(d));
    expect(s().createStorage(d).ok).toBe(true);
    expect(members().reduce((sum, i) => sum + i.config!.width, 0)).toBeCloseTo(planned, 3);
    expect(planned).toBeCloseTo(1.8, 3);
    expect(s().past).toHaveLength(1);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    s().undo();
    expect(members()).toEqual([]);
  });

  it('a width that cannot be built is refused in plain Turkish keys with the nearest width', () => {
    const plan = s().previewStorage(draft('wardrobe-hinged', { span: { width: 0.3, align: 'center' } }));
    expect(plan).toEqual({ refused: 'span', nearest: 0.4 });
    if (!('refused' in plan)) return;
    expect(planRefusal(plan)).toEqual({ key: 'editor.kitchen.refuse.spanNearest', params: { cm: 40 } });
    expect(s().createStorage(draft('wardrobe-hinged', { span: { width: 0.3, align: 'center' } })).ok).toBe(false);
    expect(s().scene!.kitchenRuns ?? []).toHaveLength(0);
  });

  it('a sliding width between the main template and the wide one is built by whichever template can', () => {
    const plan = s().previewStorage(draft('wardrobe-sliding', { span: { width: 3.0, align: 'center' } }));
    expect(builtWidth(plan)).toBeCloseTo(3.0, 3);
  });

  it('two walls ignore the width (a corner layout fills its walls); engineSpan says so', () => {
    const picks = [WALL, { wallId: 'w1' }];
    expect(engineSpan({ picks, span: { width: 1.2, align: 'left' } })).toBeUndefined();
    expect(engineSpan({ picks: [WALL], span: { width: 'wall', align: 'left' } })).toBeUndefined();
    expect(engineSpan({ picks: [WALL], span: { width: 1.2, align: 'left' } })).toEqual({ width: 1.2, align: 'left' });
    expect(s().previewStorage(draft('wardrobe-hinged', { picks, span: { width: 1.2, align: 'left' } }))).toEqual(s().previewStorage(draft('wardrobe-hinged', { picks })));
  });

  it('every preset has a standard width the wall of this room can take, and the width list snaps to buildable ones', () => {
    for (const key of STORAGE_PRESET_KEYS) {
      const plan = s().previewStorage(draft(key, { span: { width: DEFAULT_SPAN_WIDTH[key], align: 'center' } }));
      expect('refused' in plan).toBe(false);
    }
    const widths = spanWidths('wardrobe-sliding', templates, seedKeys, 4);
    expect(widths[0]).toBe(1.7);
    expect(nearestWidth(widths, 1.0)).toBe(1.7);
    expect(nearestWidth([], 1)).toBeNull();
  });
});

describe('flags', () => {
  it('storage runs need features.customStorage as well as customFurniture', () => {
    load({ furniture: true, storage: false });
    const r = s().createStorage(draft('wardrobe-hinged'));
    expect(r.ok).toBe(false);
    expect(s().scene!.kitchenRuns ?? []).toEqual([]);
    load({ furniture: false, storage: true });
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(false);
  });

  it('loadLineCatalog reads nothing without the flags', async () => {
    load({ furniture: true, storage: false });
    expect(await s().loadLineCatalog(STORAGE_LINE_SLUG)).toBe(false);
  });
});

describe('the tool state', () => {
  it('openStorageTool opens the kitchen shell on the preset; leaving the sheet clears tool and draft', () => {
    s().openSheet('customDesign');
    s().openStorageTool('bookcase');
    expect(s().sheet).toBe('kitchen');
    expect(s().storageTool).toEqual({ preset: 'bookcase', step: 1, tab: 'interior', runId: null });
    expect(s().storageDraft).toEqual({ preset: 'bookcase', picks: [] });
    s().setStorageDraft({ preset: 'tv', picks: [] });
    expect(s().storageTool!.preset).toBe('tv');
    s().openSheet('customDesign');
    expect(s().storageTool).toBeNull();
    expect(s().storageDraft).toBeNull();
  });

  it('the creation step lives in the tool state: it starts at 1, moves, and is gone with the tool (09m1)', () => {
    s().setStorageStep(3);
    expect(s().storageTool).toBeNull(); // no tool, nothing to move
    s().openStorageTool('wardrobe-hinged');
    expect(s().storageTool!.step).toBe(1);
    s().setStorageStep(3);
    expect(s().storageTool!.step).toBe(3);
    s().openSheet(null);
    expect(s().storageTool).toBeNull();
    s().openStorageTool('wardrobe-hinged');
    expect(s().storageTool!.step).toBe(1);
  });

  it('a design load resets the tool and the storage catalogue state', () => {
    s().openStorageTool('tv');
    load();
    expect(s().storageTool).toBeNull();
  });
});

describe('run-wide changes (setStorageRun)', () => {
  beforeEach(() => {
    expect(s().createStorage(draft('wardrobe-hinged', { height: 2.4 })).ok).toBe(true);
  });

  it('"Tavana kadar" fits every module under the ceiling (the 4 mm gap), with a top box when the door would be too tall', () => {
    const r = s().setStorageRun(runOf(), { height: 'ceiling' });
    expect(r.ok).toBe(true);
    for (const i of mains()) {
      expect(i.config!.height).toBeLessThanOrEqual(2.6 - 0.004 + 1e-9);
      expect(i.config!.height).toBeGreaterThan(2.58);
      expect(configuredItemProblem({ productId: i.productId, config: i.config! }, s().templates)).toBeNull();
    }
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK' && /CEILING/.test(i.code))).toEqual([]);
  });

  it('a ceiling above the template maximum fits to the maximum', () => {
    useEditorStore.setState((st) => ({ room: { ...st.room!, ceilingHeight: 3.4 } }));
    expect(s().setStorageRun(runOf(), { height: 'ceiling' }).ok).toBe(true);
    for (const i of mains()) expect(i.config!.height).toBe(2.8);
  });

  it('a ceiling the template cannot reach leaves the module alone and counts it', () => {
    useEditorStore.setState((st) => ({ room: { ...st.room!, ceilingHeight: 1.9 } }));
    const before = s().scene;
    const r = s().setStorageRun(runOf(), { height: 'ceiling' });
    expect(r.ok && r.lookSkipped).toBeGreaterThan(0);
    for (const i of mains()) expect(before!.items.find((x) => x.id === i.id)!.config!.height).toBe(i.config!.height);
  });

  it('a stated height changes every module that takes it; the filler follows within its range', () => {
    expect(s().setStorageRun(runOf(), { height: 2.2 }).ok).toBe(true);
    for (const i of members()) expect(i.config!.height).toBe(2.2);
  });

  it('declared options change on the members that declare them and skip the others', () => {
    expect(s().setStorageRun(runOf(), { options: { frontStyle: 'shaker', metal: 'black', glassTint: 'fume', decor: 'none' } }).ok).toBe(true);
    for (const i of mains()) expect(i.config!.options).toMatchObject({ frontStyle: 'shaker', metal: 'black', glassTint: 'fume', decor: 'none' });
    const filler = members().find((i) => templates.get(i.productId)!.moduleType === 'STORAGE_FILLER');
    if (filler) expect(filler.config!.options).toEqual({});
  });

  it('an undeclared option value changes nothing', () => {
    const before = s().scene;
    const r = s().setStorageRun(runOf(), { options: { frontStyle: 'arched' } });
    expect(r).toMatchObject({ ok: true, changed: false });
    expect(s().scene).toBe(before);
  });

  it('the top box changes the clear height: the interior is fitted and the config still resolves', () => {
    expect(s().setStorageRun(runOf(), { options: { topBox: 400 } }).ok).toBe(true);
    for (const i of mains()) {
      expect(i.config!.options.topBox).toBe(400);
      expect(configuredItemProblem({ productId: i.productId, config: i.config! }, s().templates)).toBeNull();
    }
    expect(s().setStorageRun(runOf(), { options: { topBox: 0 } }).ok).toBe(true);
    for (const i of mains()) expect(i.config!.options.topBox).toBe(0);
  });

  it('depth changes within the template range; outside it nothing', () => {
    expect(s().setStorageRun(runOf(), { depth: 0.6 }).ok).toBe(true);
    for (const i of mains()) expect(i.config!.depth).toBe(0.6);
    expect(s().setStorageRun(runOf(), { depth: 2 })).toMatchObject({ ok: true, changed: false });
  });

  it('preview checks without writing; an unknown run is refused', () => {
    const before = s().scene;
    expect(s().setStorageRun(runOf(), { height: 2.2 }, { preview: true }).ok).toBe(true);
    expect(s().scene).toBe(before);
    expect(s().setStorageRun('nope', { height: 2.2 }).ok).toBe(false);
  });

  it('one run action is one undo step', () => {
    const depth = s().past.length;
    s().setStorageRun(runOf(), { options: { frontStyle: 'fluted' } });
    expect(s().past.length).toBe(depth + 1);
    s().undo();
    for (const i of mains()) expect(i.config!.options.frontStyle).toBe('flat');
  });
});

describe('the sliding wardrobe', () => {
  it('panels change on the sliding template', () => {
    expect(s().createStorage(draft('wardrobe-sliding')).ok).toBe(true);
    const target = mains()[0]!.config!.options.panels as number;
    const other = target === 2 ? 3 : 2;
    const r = s().setStorageRun(runOf(), { options: { panels: other } });
    expect(r.ok).toBe(true);
    // Only a template that declares the value takes it; the others keep theirs.
    expect(mains().every((i) => [2, 3, 4].includes(i.config!.options.panels as number))).toBe(true);
  });
});

describe('setRunInterior: one interior edit on every module of the run (09m2, "Tümü")', () => {
  const view = (i: PlacedItem) => interiorViewOf(i.config!, templates.get(i.productId)!)!;
  const kindsOf = (i: PlacedItem, bay = 0) => i.config!.interior!.bays[bay]!.zones.map((z) => z.kind);
  const moreDrawers = (v: ReturnType<typeof view>): InteriorEdit => setCount(v.interior, { bay: 0, zone: 0 }, 3, v.ctx);

  it('changes every compatible module in ONE undo step, and undo restores them all', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    const before = mains().map((i) => JSON.stringify(i.config!.interior ?? null));
    useEditorStore.setState({ past: [], future: [] });
    expect(mains().length).toBeGreaterThan(1);
    const r = s().setRunInterior(runOf(), moreDrawers, { reference: mains()[0]!.id });
    expect(r).toMatchObject({ ok: true, changed: true, interiorApplied: mains().length, interiorSkipped: 0 });
    expect(mains().every((i) => i.config!.interior!.bays[0]!.zones[0]!.n === 3)).toBe(true);
    expect(s().past).toHaveLength(1);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    s().undo();
    expect(mains().map((i) => JSON.stringify(i.config!.interior ?? null))).toEqual(before);
  });

  it('skips a module of another shape (counted), and one the edit refuses', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    const [first, second, ...rest] = mains();
    // Give the second module another shape: one zone less.
    const v2 = view(second!);
    const fewer = removeZone(v2.interior, { bay: 0, zone: 2 });
    if (!fewer.ok) throw new Error(fewer.refusal);
    expect(s().setModuleConfig(second!.id, { interior: fewer.interior }).ok).toBe(true);
    useEditorStore.setState({ past: [], future: [] });
    const r = s().setRunInterior(runOf(), (v) => setCount(v.interior, { bay: 0, zone: 0 }, 3, v.ctx), { reference: first!.id });
    expect(r).toMatchObject({ ok: true, interiorApplied: 1 + rest.length, interiorSkipped: 1 });
    expect(mains().find((i) => i.id === second!.id)!.config!.interior!.bays[0]!.zones[0]!.n).not.toBe(3);
    expect(s().past).toHaveLength(1);
    // The edit itself refusing a module (here: every module) is a skip, never a clamp.
    const refused = s().setRunInterior(runOf(), () => ({ ok: false, refusal: 'bounds' }), { reference: first!.id });
    expect(refused).toMatchObject({ ok: true, changed: false, interiorApplied: 0 });
  });

  it('without a reference every module takes a preset regardless of its shape', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    const r = s().setRunInterior(runOf(), (v) => applyPreset(v.interior, 0, 'longHang', v.ctx));
    expect(r.ok).toBe(true);
    expect(mains().every((i) => kindsOf(i).includes('HANG'))).toBe(true);
  });

  it('setRunPresetWithTopBox: a long hang at "Tavana kadar" gets the smallest top cupboard it needs, every module in ONE undo step; one module only with moduleId', () => {
    expect(s().createStorage(draft('wardrobe-hinged', { height: 'ceiling' })).ok).toBe(true);
    const before = mains().map((i) => JSON.stringify(i.config));
    useEditorStore.setState({ past: [], future: [] });
    const one = mains()[0]!;
    const r1 = s().setRunPresetWithTopBox(runOf(), 'longHang', one.id);
    expect(r1).toMatchObject({ ok: true, changed: true, interiorApplied: 1, interiorSkipped: 0 });
    expect(Number(mains()[0]!.config!.options.topBox)).toBeGreaterThan(0);
    expect(mains()[1]!.config!.options.topBox ?? 0).toBe(0);
    const r = s().setRunPresetWithTopBox(runOf(), 'longHang');
    expect(r).toMatchObject({ ok: true, interiorApplied: mains().length, interiorSkipped: 0 });
    for (const i of mains()) {
      expect(Number(i.config!.options.topBox)).toBeGreaterThan(0);
      expect(configuredItemProblem({ productId: i.productId, config: i.config! }, templates)).toBeNull();
      expect(kindsOf(i).every((k) => k === 'HANG')).toBe(true);
    }
    expect(s().past).toHaveLength(2);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    s().undo();
    s().undo();
    expect(mains().map((i) => JSON.stringify(i.config))).toEqual(before);
  });

  it('setRunPresetWithTopBox: nothing applied (no bölüm takes the preset, no refusal) commits no empty undo step', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    useEditorStore.setState({ past: [], future: [] });
    const scene = s().scene;
    const r = s().setRunPresetWithTopBox(runOf(), 'longHang', 'no-such-module');
    expect(r).toMatchObject({ ok: true, changed: false, interiorApplied: 0 });
    expect(s().past).toHaveLength(0);
    expect(s().scene).toBe(scene);
  });

  it('a stepper chain with coalesce is one undo entry; a preview writes nothing', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    const ref = mains()[0]!.id;
    useEditorStore.setState({ past: [], future: [] });
    const scene0 = s().scene;
    expect(s().setRunInterior(runOf(), moreDrawers, { reference: ref, preview: true })).toMatchObject({ ok: true });
    expect(s().scene).toBe(scene0);
    s().setRunInterior(runOf(), moreDrawers, { reference: ref, coalesce: true });
    s().setRunInterior(runOf(), (v) => setKind(v.interior, { bay: 0, zone: 0 }, 'SHELVES', v.ctx), { reference: ref, coalesce: true });
    s().flushRunSteps();
    expect(s().past).toHaveLength(1);
  });

  it('refuses an unknown run and a reference that is not in it', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    expect(s().setRunInterior('nope', moreDrawers)).toMatchObject({ ok: false });
    expect(s().setRunInterior(runOf(), moreDrawers, { reference: 'nope' })).toMatchObject({ ok: false });
    expect(s().past).toHaveLength(1);
  });
});

describe('the wardrobe editor\'s tab and entry (09m2)', () => {
  it('opens the tool on İç düzen; the tab is view state: no scene write, no undo entry', () => {
    s().openStorageTool('wardrobe-hinged');
    expect(s().storageTool).toMatchObject({ tab: 'interior' });
    const scene = s().scene;
    s().setStorageTab('size');
    expect(s().storageTool!.tab).toBe('size');
    expect(s().scene).toBe(scene);
    expect(s().past).toHaveLength(0);
  });

  it('openStorageEditor: the run of a module, that module selected, the tab back on İç düzen; a member of the open run keeps the tool', () => {
    expect(s().createStorage(draft('wardrobe-hinged')).ok).toBe(true);
    const [a, b] = mains();
    useEditorStore.setState({ sheet: null, storageTool: null });
    s().openStorageEditor(a!.id);
    expect(s().storageTool).toMatchObject({ preset: 'wardrobe-hinged', runId: runOf(), tab: 'interior' });
    expect(s().sheet).toBe('kitchen');
    expect(s().selectedId).toBe(a!.id);
    s().setStorageTab('look');
    s().openStorageEditor(b!.id);
    expect(s().selectedId).toBe(b!.id);
    expect(s().storageTool!.tab).toBe('interior');
    s().openStorageEditor('nope');
    expect(s().selectedId).toBe(b!.id);
  });
});

describe('read-only and AI-lock guards (review)', () => {
  it('answers a refusal, never undefined, in a read-only editor and during an AI phase', () => {
    for (const patch of [{ readOnly: true }, { aiPhase: 'pending' as const }]) {
      load();
      useEditorStore.setState(patch);
      expect(s().previewStorage(draft('bookcase'))).toEqual({ refused: 'unavailable' });
      expect(s().createStorage(draft('bookcase'))).toEqual({ ok: false, refusal: { key: expect.any(String) } });
      expect(s().setStorageRun('r', { height: 2 })).toEqual({ ok: false, refusal: { key: expect.any(String) } });
      expect(s().setRunInterior('r', () => ({ ok: false, refusal: 'nothing' }))).toEqual({ ok: false, refusal: { key: expect.any(String) } });
      s().openStorageTool('wardrobe-hinged');
      s().setStorageTab('size');
      expect(s().storageTool?.tab).not.toBe('size');
      expect(s().scene!.items).toEqual([]);
    }
  });

  it('loadLineCatalog answers false in a read-only editor', async () => {
    useEditorStore.setState({ readOnly: true });
    await expect(s().loadLineCatalog(STORAGE_LINE_SLUG)).resolves.toBe(false);
  });
});

describe('bölüm count (09m)', () => {
  const mainWidths = (plan: ReturnType<typeof s>['previewStorage'] extends (d: never) => infer R ? R : never) => {
    if ('refused' in plan) throw new Error(`refused ${JSON.stringify(plan)}`);
    return plan.members.filter((m) => m.role === 'main').map((m) => Math.round(m.config.width * 100));
  };

  it('240 cm hinged offers 2 to 6 bölüm, with the bölüm width; a TV unit offers none', () => {
    const counts = spanCounts('wardrobe-hinged', templates, seedKeys, 2.4);
    expect(counts.map((c) => c.count)).toEqual([2, 3, 4, 5, 6]);
    expect(Math.round(counts[0]!.width * 100)).toBe(120);
    expect(spanCounts('tv', templates, seedKeys, 1.8)).toEqual([]);
  });

  it('the default is 2 bölüm of 120 cm; a chosen count builds equal narrower bölüm over the same width', () => {
    const base = { width: 2.4, align: 'center' as const };
    expect(mainWidths(s().previewStorage(draft('wardrobe-hinged', { span: base })))).toEqual([120, 120]);
    expect(mainWidths(s().previewStorage(draft('wardrobe-hinged', { span: { ...base, count: 2 } })))).toEqual([120, 120]);
    expect(mainWidths(s().previewStorage(draft('wardrobe-hinged', { span: { ...base, count: 3 } })))).toEqual([80, 80, 80]);
    expect(mainWidths(s().previewStorage(draft('wardrobe-hinged', { span: { ...base, count: 4 } })))).toEqual([60, 60, 60, 60]);
  });

  it('a count that cannot be built is refused; engineSpan carries the count and drops it for several walls', () => {
    expect(s().previewStorage(draft('wardrobe-hinged', { span: { width: 2.4, align: 'center', count: 1 } }))).toMatchObject({ refused: 'span' });
    expect(engineSpan({ picks: [WALL], span: { width: 2.4, align: 'left', count: 3 } })).toEqual({ width: 2.4, align: 'left', count: 3 });
    expect(engineSpan({ picks: [WALL, { wallId: 'w1' }], span: { width: 2.4, align: 'left', count: 3 } })).toBeUndefined();
  });

  it('createStorage builds the chosen count in ONE undo step', () => {
    const d = draft('wardrobe-hinged', { span: { width: 2.4, align: 'center', count: 3 } });
    expect(s().createStorage(d).ok).toBe(true);
    expect(members().filter((i) => i.config!.width < 0.9)).toHaveLength(3);
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(members()).toEqual([]);
  });
});

describe('one bölüm look (CV3-09m)', () => {
  it('setModuleConfig changes the look of the chosen bölüm only; undo is one step', () => {
    expect(s().createStorage(draft('wardrobe-hinged', { width: 2.4 } as Partial<StorageDraft>)).ok).toBe(true);
    const [a, b] = mains();
    expect(b).toBeDefined();
    const past = s().past.length;
    const r = s().setModuleConfig(b!.id, { frontFinish: 'mel-anthracite' });
    expect(r.ok).toBe(true);
    const after = mains();
    expect(after.find((i) => i.id === b!.id)!.config!.frontFinish).toBe('mel-anthracite');
    expect(after.find((i) => i.id === a!.id)!.config!.frontFinish).toBe(a!.config!.frontFinish);
    expect(s().past).toHaveLength(past + 1);
    s().undo();
    expect(mains().find((i) => i.id === b!.id)!.config!.frontFinish).toBe(b!.config!.frontFinish);
  });
});
