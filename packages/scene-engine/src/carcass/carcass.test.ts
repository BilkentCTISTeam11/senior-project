import { describe, expect, it } from 'vitest';
import { CONFIG_MODULE_ANCHOR, configRevisionPayloadIssues, type ConfigModuleType, type ConfigRevisionPayload, type PlacedItemConfig } from '@keyif/scene-schema';
import { resolveConfig } from '../config';
import {
  CABINET_MATERIAL_KEYS,
  CARCASS_DEFAULTS,
  EDGE_GAP,
  HANDLE_OVERHANG_MAX,
  LINE_CARCASS_KEYS,
  handleStyleOf,
  lineCarcassIssues,
  lineCarcassOf,
  missingCarcassKeys,
  runPlinthHeightOf,
  type HandleStyle,
} from './constants';
import { carcassConfigIssues, carcassFeasibility, carcassInputOf } from './feasibility';
import { WELL_KNOWN_OPTIONS, carcassVariantOf, wellKnownOptionIssues } from './options';
import { PART_UNITS_PER_METRE, carcassEnvelope, carcassLayout, type CarcassInput, type Part } from './parts';
import { defaultOptions, loadRenodaLine, optionCombos, sizesOf, type LineTemplate } from './lineData.testkit';

const data = loadRenodaLine();
const { line } = data;
const U = PART_UNITS_PER_METRE;

const inputOf = (t: LineTemplate, extra: Partial<CarcassInput> = {}): CarcassInput => {
  const firstSlotKind = t.payload.slots?.[0]?.kind;
  return {
    moduleType: t.moduleType,
    ...(firstSlotKind ? { firstSlotKind } : {}),
    width: t.width,
    height: t.height,
    depth: t.depth,
    options: defaultOptions(t.payload),
    line,
    handle: 'bar',
    inRun: false,
    ...extra,
  };
};
const template = (seedKey: string) => data.templates.find((t) => t.seedKey === seedKey)!;

/** Every configuration of a template: sizes {min, standards, max} × the declared option cross-product. */
function* configurations(t: LineTemplate) {
  for (const width of sizesOf(t.payload.params.width))
    for (const height of sizesOf(t.payload.params.height))
      for (const depth of sizesOf(t.payload.params.depth))
        for (const options of optionCombos(t.payload)) yield { width, height, depth, options: { ...defaultOptions(t.payload), ...options } };
}

/** The bounding box of the panels (hardware excluded), in units. */
function bounds(parts: readonly Part[]) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const axis = { x: 0, y: 1, z: 2 } as const;
  for (const p of parts.filter((q) => q.kind === 'PANEL')) {
    const ext = [0, 0, 0];
    const lengthAxis = { x: 'y', y: 'x', z: 'y' }[p.thicknessAxis] as 'x' | 'y' | 'z';
    const widthAxis = { x: 'z', y: 'z', z: 'x' }[p.thicknessAxis] as 'x' | 'y' | 'z';
    ext[axis[lengthAxis]] = p.sizeMm[0];
    ext[axis[widthAxis]] = p.sizeMm[1];
    ext[axis[p.thicknessAxis]] = p.sizeMm[2];
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, p.positionMm[i]! - ext[i]! / 2);
      max[i] = Math.max(max[i]!, p.positionMm[i]! + ext[i]! / 2);
    }
  }
  return { min, max };
}

describe('CV3-02a Renoda standard line data (§11)', () => {
  it('is the frozen version 1: line renoda-standart, KITCHEN, all six carcass keys, the §7 options and 18 templates (D13 added boy-dolgu)', () => {
    expect(data.raw.version).toBe(1);
    expect(data.raw.line).toMatchObject({ slug: 'renoda-standart', kind: 'KITCHEN' });
    expect(missingCarcassKeys(data.carcassDefaults)).toEqual([]);
    expect(line).toEqual(CARCASS_DEFAULTS);
    expect(data.templates.map((t) => `${t.seedKey}:${t.moduleType}:${t.payload.slots?.[0]?.kind ?? '-'}`)).toEqual([
      'alt-dolap:BASE:-',
      'evye-alti:BASE_SINK:-',
      'cekmeceli-alt:BASE_DRAWER:-',
      'firin-alti:BASE:OVEN_UNDER',
      'bulasik-makinesi-kapagi:BASE:DISHWASHER',
      'l-kose-alt:BASE_CORNER_L:-',
      'kor-kose-alt:BASE_CORNER_BLIND:-',
      'ust-dolap:WALL:-',
      'ust-dolap-kisa:WALL:-',
      'kose-ust:WALL_CORNER:-',
      'acik-raf:WALL:-',
      'ust-dolgu:WALL:-',
      'boy-dolap:TALL:-',
      'firin-boy:TALL_APPLIANCE:OVEN_TALL',
      'buzdolabi-boy:TALL_APPLIANCE:FRIDGE_INT',
      'alt-dolgu:FILLER:-',
      'yan-panel:END_PANEL:-',
      'boy-dolgu:FILLER:-',
    ]);
    expect(new Set(data.templates.map((t) => t.seedKey)).size).toBe(18);
    // Every option entry names a §7 material key of its slot; glass is never a front choice.
    const keys = [...CABINET_MATERIAL_KEYS.front, ...CABINET_MATERIAL_KEYS.carcass, ...CABINET_MATERIAL_KEYS.handle] as string[];
    for (const kind of ['frontFinish', 'handle', 'carcass'] as const) for (const o of data.options[kind]) expect(keys).toContain(o.materialKey);
    // CV3-09f: the key lists are add-only; the kitchen line names the leading entries.
    expect(data.options.frontFinish.map((o) => o.materialKey)).toEqual(CABINET_MATERIAL_KEYS.front.slice(0, data.options.frontFinish.length));
    expect(data.options.carcass.map((o) => o.materialKey)).toEqual(CABINET_MATERIAL_KEYS.carcass.slice(0, data.options.carcass.length));
    expect(data.options.handle.map((o) => o.materialKey)).toEqual(CABINET_MATERIAL_KEYS.handle.slice(0, data.options.handle.length));
    // Appliance slots name category slugs (02c resolves them to ids).
    expect(data.raw.templates.flatMap((t) => t.payload.slots ?? []).map((s) => s.acceptsCategorySlugs)).toEqual([
      ['firin'], ['bulasik-makinesi'], ['firin'], ['buzdolabi'],
    ]);
  });

  it.each(data.templates.map((t) => [t.seedKey, t] as const))('%s passes the write-time rules, the registry, feasibility and its default size', (_key, t) => {
    expect(configRevisionPayloadIssues(t.payload)).toEqual([]);
    expect(wellKnownOptionIssues(t.moduleType, t.payload)).toEqual([]);
    expect(carcassFeasibility(t.moduleType, t.payload, line, t)).toBeNull();
    const config: PlacedItemConfig = { templateRev: 1, width: t.width, height: t.height, depth: t.depth, options: {} };
    expect(resolveConfig({ productId: 'p', rev: 1, payload: t.payload, finishes: {}, carcass: { moduleType: t.moduleType, line } }, config, 'p')).toMatchObject({ ok: true });
    expect(CONFIG_MODULE_ANCHOR[t.moduleType]).toBe(t.moduleType.startsWith('WALL') ? 'WALL' : 'FLOOR');
  });
});

describe('CV3-02a envelope contract (§3)', () => {
  it('base modules are 0.86 = plinth 0.10 + carcass 0.72 + worktop 0.04; wall envelope = carcass; depth = carcass + front + gap', () => {
    for (const t of data.templates) {
      const { width, height, depth } = t;
      const env = carcassEnvelope({ moduleType: t.moduleType, width, height, depth, line });
      // D13: the full-height filler is tall-family (plinth zone, no worktop zone).
      if (t.moduleType === 'FILLER' && t.height > 0.86) expect([env.plinth, env.worktop]).toEqual([[0, 0.1 * U], null]);
      else if (t.moduleType.startsWith('BASE') || t.moduleType === 'FILLER') {
        expect(height).toBe(0.86);
        expect(env.plinth).toEqual([0, 0.1 * U]);
        expect(env.worktop).toEqual([0.82 * U, 0.86 * U]);
      } else if (t.moduleType.startsWith('WALL')) expect([env.plinth, env.worktop]).toEqual([null, null]);
      else if (t.moduleType.startsWith('TALL')) expect([env.plinth, env.worktop]).toEqual([[0, 0.1 * U], null]);
    }
    // Base carcass depth 0.58 behind the 0.018 front and the 0.002 gap.
    const side = carcassLayout(inputOf(template('alt-dolap'))).parts.find((p) => p.key === 'side-l')!;
    expect(side.sizeMm[1]).toBe(0.58 * U);
    expect(runPlinthHeightOf(line)).toBe(0.1);
  });

  it('standalone: the panels fill the envelope exactly (open units excepted); in a run they stay inside it and leave plinth and worktop to the run', () => {
    for (const t of data.templates)
      for (const c of configurations(t)) {
        const env = carcassEnvelope({ moduleType: t.moduleType, ...c, line });
        const alone = carcassLayout(inputOf(t, c));
        const run = carcassLayout(inputOf(t, { ...c, inRun: true }));
        expect(alone.issues, `${t.seedKey} ${JSON.stringify(c)}`).toEqual([]);
        const open = t.moduleType === 'WALL' && c.options.doors === 0 && c.options.panelOnly !== true;
        const b = bounds(alone.parts);
        if (open) expect(b.max[2]).toBeLessThan(env.max[2]);
        else expect(b, `${t.seedKey} ${JSON.stringify(c)}`).toEqual({ min: env.min, max: env.max });
        const r = bounds(run.parts);
        for (let i = 0; i < 3; i++) {
          expect(r.min[i]).toBeGreaterThanOrEqual(env.min[i]!);
          expect(r.max[i]).toBeLessThanOrEqual(env.max[i]!);
        }
        expect(run.parts.some((p) => p.role === 'PLINTH' || p.role === 'WORKTOP_STUB')).toBe(false);
        // In a run nothing is drawn in the plinth zone (the end panel covers it by design; the dishwasher has no carcass).
        if (env.plinth && t.moduleType !== 'END_PANEL') expect(r.min[1]).toBeGreaterThanOrEqual(env.plinth[1]);
        if (env.plinth && run.parts.some((p) => p.role === 'SIDE')) expect(r.min[1]).toBe(env.plinth[1]);
        // Handles stand proud of the front, never more than HANDLE_OVERHANG_MAX.
        for (const h of alone.parts.filter((p) => p.kind === 'HARDWARE' && p.role === 'HANDLE'))
          expect(h.positionMm[2] + h.sizeMm[2] / 2).toBeLessThanOrEqual(env.max[2] + HANDLE_OVERHANG_MAX * U);
      }
  });

  it('CV3-04 §4.8: in a run a module loses exactly its PLINTH and WORKTOP_STUB parts, every config of every template', () => {
    for (const t of data.templates)
      for (const c of configurations(t))
        for (const handle of ['bar', 'knob', 'gola'] as const) {
          const alone = carcassLayout(inputOf(t, { ...c, handle })).parts;
          const run = carcassLayout(inputOf(t, { ...c, handle, inRun: true })).parts;
          expect(run, `${t.seedKey} ${JSON.stringify(c)} ${handle}`).toEqual(alone.filter((p) => p.role !== 'PLINTH' && p.role !== 'WORKTOP_STUB'));
        }
  });

  it('corner modules: width = leg A, depth = leg B, backs at −Z and −X', () => {
    const parts = carcassLayout(inputOf(template('l-kose-alt'))).parts;
    const backA = parts.find((p) => p.key === 'back-a')!;
    const backB = parts.find((p) => p.key === 'back-b')!;
    expect(backA.thicknessAxis).toBe('z');
    expect(backA.positionMm[2] - backA.sizeMm[2] / 2).toBe(-0.45 * U);
    expect(backB.thicknessAxis).toBe('x');
    expect(backB.positionMm[0] - backB.sizeMm[2] / 2).toBe(-0.45 * U);
    expect(parts.filter((p) => p.role === 'DOOR').map((p) => [p.key, p.thicknessAxis])).toEqual([['door-a', 'z'], ['door-b', 'x']]);
  });
});

describe('CV3-02a Part model (§4)', () => {
  it('is deterministic, integer, even-sized, keyed uniquely in the order carcass → fronts → hardware, for every configuration', () => {
    const rank = (p: Part) => (p.kind === 'HARDWARE' ? 2 : p.slot === 'front' || p.slot === 'glass' ? 1 : 0);
    for (const t of data.templates)
      for (const c of configurations(t))
        for (const handle of ['bar', 'knob', 'gola'] as HandleStyle[]) {
          const parts = carcassLayout(inputOf(t, { ...c, handle })).parts;
          expect(carcassLayout(inputOf(t, { ...c, handle })).parts).toEqual(parts);
          expect(new Set(parts.map((p) => p.key)).size).toBe(parts.length);
          const ranks = parts.map(rank);
          expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
          for (const p of parts) {
            expect(p.sizeMm.every((s) => Number.isInteger(s) && s > 0 && s % 2 === 0), p.key).toBe(true);
            expect(p.positionMm.every(Number.isInteger), p.key).toBe(true);
            expect(p.visible).toBe(true);
            expect(p.kind === 'HARDWARE').toBe(p.slot === 'handle');
          }
        }
  });

  it('fronts and gaps add up to the span exactly; equal fronts except the last, which takes the remainder', () => {
    const eg = EDGE_GAP * U;
    const check = (t: LineTemplate, options: Record<string, unknown>, role: 'DOOR' | 'DRAWER_FRONT', axis: 0 | 1, lo: (w: number) => number, hi: (w: number) => number) => {
      for (const width of sizesOf(t.payload.params.width)) {
        const fronts = carcassLayout(inputOf(t, { width, options: { ...defaultOptions(t.payload), ...options } as CarcassInput['options'] })).parts.filter((p) => p.role === role);
        const size = (p: Part) => (axis === 0 ? p.sizeMm[1] : p.sizeMm[0]);
        const start = (p: Part) => p.positionMm[axis] - size(p) / 2;
        const end = (p: Part) => p.positionMm[axis] + size(p) / 2;
        expect(start(fronts[0]!)).toBe(lo(width) + eg);
        for (let i = 1; i < fronts.length; i++) {
          // The gap between fronts is EDGE_GAP, plus the odd 0.1 mm a front gave up to stay even.
          expect(start(fronts[i]!) - end(fronts[i - 1]!)).toBeGreaterThanOrEqual(eg);
          expect(start(fronts[i]!) - end(fronts[i - 1]!)).toBeLessThanOrEqual(eg + 1);
        }
        expect(hi(width) - eg - end(fronts.at(-1)!)).toBeGreaterThanOrEqual(0);
        expect(hi(width) - eg - end(fronts.at(-1)!)).toBeLessThanOrEqual(1);
        const sizes = fronts.map(size);
        for (const s of sizes.slice(0, -1)) expect(Math.abs(s - sizes[0]!)).toBeLessThanOrEqual(1);
      }
    };
    check(template('alt-dolap'), {}, 'DOOR', 0, (w) => -w * U / 2, (w) => w * U / 2);
    check(template('ust-dolap'), {}, 'DOOR', 0, (w) => -w * U / 2, (w) => w * U / 2);
    check(template('cekmeceli-alt'), { drawers: 4 }, 'DRAWER_FRONT', 1, () => 0.1 * U, () => 0.82 * U);
    // One door up to 0.60 m, two beyond, when `doors` is not declared.
    expect(carcassLayout(inputOf(template('alt-dolap'), { width: 0.6 })).parts.filter((p) => p.role === 'DOOR')).toHaveLength(1);
    expect(carcassLayout(inputOf(template('alt-dolap'), { width: 0.61 })).parts.filter((p) => p.role === 'DOOR')).toHaveLength(2);
  });

  it('options shape the parts: shelves, glass frames and panes, drawer split, gola, knob, blind side, fridge split', () => {
    const keys = (seedKey: string, extra: Partial<CarcassInput> & { options?: Record<string, string | number | boolean> } = {}) =>
      carcassLayout(inputOf(template(seedKey), { ...extra, options: { ...defaultOptions(template(seedKey).payload), ...extra.options } })).parts.map((p) => p.key);
    expect(keys('alt-dolap', { options: { shelves: 2 } }).filter((k) => k.startsWith('shelf'))).toEqual(['shelf-1', 'shelf-2']);
    expect(keys('ust-dolap', { width: 0.8, options: { glass: true } }).filter((k) => k.startsWith('door'))).toEqual([
      'door-1-stile-l', 'door-1-stile-r', 'door-1-rail-b', 'door-1-rail-t', 'door-1-glass',
      'door-2-stile-l', 'door-2-stile-r', 'door-2-rail-b', 'door-2-rail-t', 'door-2-glass',
    ]);
    const drawers = (split: string) =>
      carcassLayout(inputOf(template('cekmeceli-alt'), { options: { drawers: 4, drawerSplit: split } })).parts.filter((p) => p.role === 'DRAWER_FRONT').map((p) => p.sizeMm[0]);
    expect(drawers('top-small').at(-1)).toBe(1384);
    expect(new Set(drawers('equal').slice(0, -1)).size).toBe(1);
    expect(keys('alt-dolap', { handle: 'gola' }).filter((k) => k.startsWith('handle') || k.startsWith('gola'))).toEqual(['gola-rail']);
    const knob = carcassLayout(inputOf(template('alt-dolap'), { handle: 'knob' })).parts.find((p) => p.role === 'HANDLE')!;
    expect(knob.sizeMm).toEqual([300, 300, 300]);
    const blind = (side: 'L' | 'R') => carcassLayout(inputOf(template('kor-kose-alt'), { options: { blindSide: side, hinge: 'L' } })).parts.find((p) => p.key === 'blind-panel')!.positionMm[0];
    expect(blind('L')).toBeLessThan(0);
    expect(blind('R')).toBeGreaterThan(0);
    expect(keys('firin-alti', { options: { drawers: 0 } })).toContain('front-fixed');
    expect(keys('bulasik-makinesi-kapagi').filter((k) => /^(side|bottom|back)/.test(k))).toEqual([]);
  });

  it('review fixes: tall rows at the wall-unit bottom, three fridge fronts, oven fronts over the shelf, L corner, blind part, gola profiles', () => {
    const parts = (seedKey: string, extra: Partial<CarcassInput> & { options?: Record<string, string | number | boolean> } = {}) =>
      carcassLayout(inputOf(template(seedKey), { ...extra, options: { ...defaultOptions(template(seedKey).payload), ...extra.options } })).parts;
    const part = (list: Part[], key: string) => list.find((p) => p.key === key)!;
    const top = (p: Part) => p.positionMm[1] + p.sizeMm[0] / 2;
    const bottom = (p: Part) => p.positionMm[1] - p.sizeMm[0] / 2;
    // 2: two rows split at wallUnitBottom (1.45), lower handle at the top, upper at the bottom; glass in the upper row only.
    const tall = parts('boy-dolap', { height: 2.17, options: { glass: true } });
    expect(top(part(tall, 'door-1'))).toBe(14500 - 7);
    expect(bottom(part(tall, 'door-2-stile-l'))).toBe(14500 + 8);
    expect(tall.some((p) => p.key === 'door-1-glass')).toBe(false);
    expect(tall.filter((p) => p.role === 'HANDLE').map((p) => p.positionMm[1] > 14500)).toEqual([false, true]);
    const tallGola = parts('boy-dolap', { height: 2.17, handle: 'gola' });
    expect(top(part(tallGola, 'door-1'))).toBe(14500 - 7 - 300);
    expect(tallGola.filter((p) => p.kind === 'HARDWARE').map((p) => p.key)).toEqual(['gola-rail']);
    // 3: freezer to the split, fridge to the niche divider, a storage door above it; hinge moves the handles.
    const fridge = parts('buzdolabi-boy', { height: 2.35, options: { fridgeSplit: 820, hinge: 'R' } });
    expect(fridge.filter((p) => p.role === 'DOOR').map((p) => [p.key, bottom(p), top(p)])).toEqual([
      ['door-1', 1015, 8193], ['door-2', 8208, 18972], ['door-3', 18988, 23484],
    ]);
    expect(fridge.filter((p) => p.role === 'HANDLE').every((p) => p.positionMm[0] < 0)).toBe(true);
    // 7: the front under an oven niche ends one gap under the shelf top and covers its edge.
    expect(top(part(parts('firin-alti'), 'drawer-1'))).toBeGreaterThanOrEqual(2250 - 15 - 1);
    expect(top(part(parts('firin-boy', { height: 2.17 }), 'drawer-2'))).toBeGreaterThanOrEqual(8200 - 15 - 1);
    // 6: door A laps over door B's edge; the B-leg horizontals band their Z-running front edge; gola on both legs.
    const corner = parts('l-kose-alt', { handle: 'gola' });
    expect(part(corner, 'door-a').positionMm[0] - part(corner, 'door-a').sizeMm[1] / 2).toBe(-4500 + 6000 - 180 + 15);
    expect([part(corner, 'bottom-b').edges, part(corner, 'top-b').grainAlongLength]).toEqual([{ widthA: true }, false]);
    expect(corner.filter((p) => p.kind === 'HARDWARE').map((p) => p.key)).toEqual(['gola-rail-a', 'gola-rail-b']);
    // 8: the blind part is the run depth.
    expect(part(parts('kor-kose-alt', { width: 1.0 }), 'blind-panel').sizeMm[1]).toBe(6000 - 15 - 7);
    // 12: gola gives each drawer a grip profile and hides the base front rail above lowered fronts.
    const drawers = parts('cekmeceli-alt', { handle: 'gola' });
    expect(drawers.filter((p) => p.kind === 'HARDWARE').map((p) => p.key)).toEqual(['gola-1', 'gola-2', 'gola-3']);
    expect(drawers.some((p) => p.key === 'rail-front')).toBe(false);
    expect(parts('alt-dolap', { handle: 'gola' }).some((p) => p.key === 'rail-front')).toBe(false);
    expect(parts('alt-dolap').some((p) => p.key === 'rail-front')).toBe(true);
  });
});

describe('CV3-02a well-known options and feasibility (§5)', () => {
  const payload = (extra: Partial<ConfigRevisionPayload> = {}): ConfigRevisionPayload => ({
    params: { width: { min: 0.3, max: 1.2, step: 0.01, standard: [0.6, 0.9] }, height: { min: 0.86, max: 0.86 }, depth: { min: 0.6, max: 0.6 } },
    options: {},
    finishKinds: ['frontFinish'],
    ...extra,
  });
  const issues = (moduleType: ConfigModuleType, p: ConfigRevisionPayload) => wellKnownOptionIssues(moduleType, p).map((i) => `${i.path}:${i.code}`);

  it('CV3-09 R14: a storage template may not declare the kitchen hinge or glass keys; its own keys are read per variant', () => {
    for (const moduleType of ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'] as const) {
      expect(issues(moduleType, payload({ options: { hinge: { values: ['L', 'R'], default: 'L' } } }))).toContain('options.hinge:option-not-applicable');
      expect(issues(moduleType, payload({ options: { glass: { values: [false, true], default: false } } }))).toContain('options.glass:option-not-applicable');
    }
    for (const moduleType of ['STORAGE_FILLER', 'STORAGE_END_PANEL'] as const)
      expect(issues(moduleType, payload({ options: { metal: { values: ['chrome'], default: 'chrome' } } }))).toContain('options.metal:option-not-applicable');
    expect(issues('STORAGE', payload({ options: { panels: { values: [2, 3], default: 2 } } }))).toContain('options.panels:option-not-applicable');
    expect(issues('STORAGE_SLIDING', payload({ options: { panels: { values: [2, 3], default: 2 }, topBox: { values: [0, 300], default: 0 } } }))).not.toContain('options.panels:option-not-applicable');
    expect(issues('STORAGE', payload({ options: { topBox: { values: [0, 250], default: 0 } } }))).toContain('options.topBox:option-value');
    // Every storage variant has a generator (09b2, 09c).
    for (const moduleType of ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'] as const) expect(issues(moduleType, payload())).not.toContain('slots:carcass-unsupported');
    // `legDepth` is declared with whole millimetres in 300-800 (09c).
    expect(issues('STORAGE_CORNER', payload({ options: { legDepth: { values: [580], default: 580 } } }))).toEqual([]);
    expect(issues('STORAGE_CORNER', payload({ options: { legDepth: { values: [850], default: 850 } } }))).toContain('options.legDepth:option-value');
    expect(issues('STORAGE_CORNER', payload({ options: { legDepth: { values: [250], default: 250 } } }))).toContain('options.legDepth:option-value');
  });

  it('the registry declares type, module types and shape for every key, and its module types match the generators', () => {
    expect(Object.keys(WELL_KNOWN_OPTIONS).sort()).toEqual([
      'blindSide', 'decor', 'doors', 'drawerSplit', 'drawers', 'fridgeSplit', 'frontStyle', 'glass', 'glassTint', 'hinge', 'legDepth', 'metal', 'panelMix', 'panelOnly', 'panels', 'shelves', 'topBox',
    ]);
    expect(WELL_KNOWN_OPTIONS.glass.moduleTypes).toEqual(['WALL', 'TALL']);
    expect(carcassVariantOf('TALL_APPLIANCE', undefined)).toBeNull();
    expect(carcassVariantOf('TALL_APPLIANCE', 'MICRO')).toBeNull();
    expect(carcassVariantOf('BASE', 'HOB')).toBe('base');
    expect(carcassVariantOf('BASE', 'DISHWASHER')).toBe('base-dishwasher');
  });

  it('refuses a well-known key with the wrong values, type or shape, or on a template whose generator does not read it', () => {
    expect(issues('BASE', payload({ options: { hinge: { values: ['left', 'right'], default: 'left' } } }))).toEqual(['options.hinge:option-value']);
    expect(issues('BASE', payload({ options: { doors: { values: ['1', '2'], default: '1' } } }))).toEqual(['options.doors:option-value']);
    expect(issues('BASE', payload({ options: { doors: { values: [1, 2, 3], default: 1 } } }))).toEqual(['options.doors:option-value']);
    expect(issues('BASE', payload({ options: { shelves: { min: 0, max: 2, step: 1, default: 0 } } }))).toEqual(['options.shelves:option-shape']);
    expect(issues('TALL_APPLIANCE', payload({ options: { fridgeSplit: { values: [820], default: 820 } }, slots: [{ key: 'f', kind: 'FRIDGE_INT', acceptsCategoryIds: ['c'] }] }))).toEqual(['options.fridgeSplit:option-shape']);
    expect(issues('WALL', payload({ options: { drawers: { values: [1], default: 1 } } }))).toEqual(['options.drawers:option-not-applicable']);
    expect(issues('BASE', payload({ options: { glass: { values: [true], default: true } } }))).toEqual(['options.glass:option-not-applicable']);
    // BASE reads `drawers` only with an OVEN_UNDER slot, and `shelves` never then.
    expect(issues('BASE', payload({ options: { drawers: { values: [1], default: 1 } } }))).toEqual(['options.drawers:option-not-applicable']);
    expect(issues('BASE', payload({ options: { shelves: { values: [1], default: 1 } }, slots: [{ key: 'o', kind: 'OVEN_UNDER', acceptsCategoryIds: ['c'] }] }))).toEqual(['options.shelves:option-not-applicable']);
    expect(issues('TALL_APPLIANCE', payload())).toEqual(['slots:carcass-unsupported']);
    // Unknown keys are carried and ignored.
    expect(issues('BASE', payload({ options: { softClose: { values: [true, false], default: true } } }))).toEqual([]);
  });

  it('known-bad combinations fail with the right reason', () => {
    const bad = (moduleType: ConfigModuleType, input: Partial<CarcassInput>, slot?: CarcassInput['firstSlotKind']) =>
      carcassConfigIssues({ moduleType, width: 0.6, height: 0.86, depth: 0.6, options: {}, line, ...(slot ? { firstSlotKind: slot } : {}), ...input }).map((i) => i.reason).filter((r, i, all) => all.indexOf(r) === i);
    expect(bad('BASE', { width: 0.9, options: { doors: 1 } })).toEqual(['door-width']);
    expect(bad('BASE', { width: 0.45, options: { doors: 2 } })).toEqual(['door-width']);
    expect(bad('BASE', { width: 1.3 })).toEqual(['door-width']);
    expect(bad('BASE_DRAWER', { height: 0.5, options: { drawers: 4 } })).toEqual(['drawer-height']);
    expect(bad('BASE_DRAWER', { options: { drawers: 4, drawerSplit: 'top-small' } })).toEqual([]);
    expect(bad('WALL', { height: 0.36, depth: 0.35, options: { shelves: 2 } })).toEqual(['shelf-pitch']);
    expect(bad('BASE', { width: 0.5 }, 'OVEN_UNDER')).toEqual(['niche']);
    expect(bad('BASE', { options: { drawers: 2 } }, 'OVEN_UNDER')).toEqual(['drawer-height']);
    expect(bad('BASE', { width: 0.4 }, 'DISHWASHER')).toEqual(['niche']);
    expect(bad('TALL_APPLIANCE', { height: 1.9 }, 'FRIDGE_INT')).toContain('niche');
    // Review 3: the fridge split stays inside the niche with room for both fronts.
    expect(bad('TALL_APPLIANCE', { height: 2.17, line: { ...line, plinthH: 0.45 }, options: { fridgeSplit: 500 } }, 'FRIDGE_INT')).toContain('niche');
    expect(bad('TALL_APPLIANCE', { height: 2.17, options: { fridgeSplit: 1300, hinge: 'R' } }, 'FRIDGE_INT')).toEqual([]);
    // Review 2: no front taller than FRONT_MAX_H (tall rows split at the wall-unit bottom).
    expect(bad('TALL', { height: 2.35, line: { ...line, wallUnitBottom: 1.6 } })).toEqual(['front-height']);
    expect(bad('TALL', { height: 2.35, line: { ...line, wallUnitBottom: 2.4 } })).toEqual(['front-height']);
    // Review 9: panels stay inside the envelope; a line value that is not exact geometry is refused, not rounded.
    expect(bad('BASE', { depth: 0.3, line: { ...line, toeRecess: 0.29 } })).toEqual(['envelope']);
    expect(bad('BASE', { line: { ...line, panelT: 0.0185 } })).toEqual(['carcass-defaults']);
    expect(bad('TALL_APPLIANCE', {})).toEqual(['unsupported']);
    expect(bad('WALL', { depth: 0.35, options: { panelOnly: true, doors: 1 } })).toEqual(['panel-only']);
    expect(bad('WALL_CORNER', { width: 0.55, height: 0.72, depth: 0.6 })).toContain('door-width');
  });

  it('the write-time check names the first infeasible size × value combination (gola lowers the fronts, so it is checked too)', () => {
    expect(carcassFeasibility('BASE', payload({ options: { doors: { values: [1, 2], default: 1 } } }), line)).toEqual({
      reason: 'door-width',
      part: 'door-1',
      combination: { width: 0.3, height: 0.86, depth: 0.6, options: { doors: 2 }, handle: 'bar' },
    });
    expect(carcassFeasibility('BASE', payload({ options: { doors: { values: [2], default: 2 } }, params: { ...payload().params, width: { min: 0.6, max: 1.2 } } }), line)).toBeNull();
    // Review 10: every on-step size is checked, not only the standard ones: one door fails first at 0.61 m.
    const onStep = payload({ options: { doors: { values: [1], default: 1 } }, params: { ...payload().params, width: { min: 0.3, max: 1.2, step: 0.01, standard: [0.6] } } });
    expect(carcassFeasibility('BASE', onStep, line)?.combination?.width).toBe(0.61);
    // A product default size off the standards is checked too.
    const narrow = payload({ options: { doors: { values: [2], default: 2 } }, params: { ...payload().params, width: { min: 0.6, max: 1.2, step: 0.01 } } });
    expect(carcassFeasibility('BASE', narrow, line, { width: 0.6, height: 0.86, depth: 0.6 })).toBeNull();
    expect(carcassFeasibility('TALL_APPLIANCE', payload(), line)).toEqual({ reason: 'unsupported' });
    const huge = payload({ params: { width: { min: 0.3, max: 1.2, standard: Array.from({ length: 30 }, (_, i) => 0.3 + i * 0.03) }, height: { min: 0.86, max: 0.9, standard: Array.from({ length: 30 }, (_, i) => 0.86 + i * 0.001) }, depth: { min: 0.5, max: 0.6, standard: Array.from({ length: 30 }, (_, i) => 0.5 + i * 0.003) } } });
    expect(carcassFeasibility('BASE', huge, line)).toEqual({ reason: 'too-many-combinations' });
    // Gola only: four equal drawers in a low drawer unit fit with a bar but not under a gola rail.
    const low = payload({ params: { width: { min: 0.6, max: 0.6 }, height: { min: 0.555, max: 0.555 }, depth: { min: 0.6, max: 0.6 } }, options: { drawers: { values: [4], default: 4 } } });
    expect(carcassFeasibility('BASE_DRAWER', low, line)).toMatchObject({ reason: 'drawer-height', combination: { handle: 'gola' } });
  });

  it('resolveConfig adds `infeasible` for configs in range that cannot be built; `carcass: null` skips the check', () => {
    const p = payload({ options: { doors: { values: [1, 2], default: 1 } } });
    const revision = { productId: 'p', rev: 1, payload: p, finishes: {}, carcass: { moduleType: 'BASE' as const, line } };
    const config = (width: number, doors?: number): PlacedItemConfig => ({ templateRev: 1, width, height: 0.86, depth: 0.6, options: doors ? { doors } : {} });
    expect(resolveConfig(revision, config(0.92), 'p')).toEqual({ ok: false, rejections: [{ field: 'carcass.door-width', reason: 'infeasible' }] });
    expect(resolveConfig(revision, config(0.92, 2), 'p')).toMatchObject({ ok: true });
    expect(resolveConfig({ ...revision, carcass: null }, config(0.92), 'p')).toMatchObject({ ok: true });
    // Range rejections come first; feasibility runs only on a config that passes them.
    expect(resolveConfig(revision, config(1.5), 'p')).toEqual({ ok: false, rejections: [{ field: 'width', reason: 'out-of-range' }] });
  });
});

describe('CV3-02a carcass constants', () => {
  it('fills missing keys from the defaults; reports the missing ones; maps handle keys to geometry', () => {
    expect(lineCarcassOf({ plinthH: 0.15 })).toEqual({ ...CARCASS_DEFAULTS, plinthH: 0.15 });
    expect(lineCarcassOf({ panelT: 'x' })).toEqual(CARCASS_DEFAULTS);
    expect(lineCarcassOf(undefined)).toEqual(CARCASS_DEFAULTS);
    expect(missingCarcassKeys({ panelT: 0.018 })).toEqual(LINE_CARCASS_KEYS.filter((k) => k !== 'panelT'));
    // Review 9: write-time sanity of the line values (exact even 0.1 mm, positive thicknesses, a plinth inside a base).
    expect(lineCarcassIssues(CARCASS_DEFAULTS)).toEqual([]);
    expect(lineCarcassIssues({ panelT: 0.0185, backT: 0, toeRecess: 0.59 })).toEqual([
      { path: 'panelT', code: 'not-representable' }, { path: 'backT', code: 'too-small' }, { path: 'toeRecess', code: 'too-large' },
    ]);
    expect([handleStyleOf('handle.bar-steel'), handleStyleOf('handle.knob-steel'), handleStyleOf('handle.gola'), handleStyleOf(undefined)]).toEqual(['bar', 'knob', 'gola', 'bar']);
    // CV3-05a5a: knob-black is a knob; push-open and profile-black have no geometry of their own yet and draw as a bar.
    expect([handleStyleOf('handle.knob-black'), handleStyleOf('handle.push-open'), handleStyleOf('handle.profile-black'), handleStyleOf('handle.bar-gold')]).toEqual(['knob', 'bar', 'bar', 'bar']);
  });
});

describe('CV3-00 D13 (R12) end panel finish', () => {
  it('a revision offering frontFinish draws the end panel in the front slot; revision 1 (carcass only) keeps the carcass', () => {
    const t = template('yan-panel');
    const slot = (finishKinds: ConfigRevisionPayload['finishKinds']) => {
      const input = carcassInputOf('END_PANEL', { ...t.payload, finishKinds }, { width: t.width, height: t.height, depth: t.depth, options: {} }, line, { handle: 'bar', inRun: true });
      return carcassLayout(input).parts.filter((p) => p.key === 'end-panel').map((p) => p.slot);
    };
    expect(t.payload.finishKinds).toEqual(['frontFinish', 'carcass']);
    expect(slot(['frontFinish', 'carcass'])).toEqual(['front']);
    expect(slot(['carcass'])).toEqual(['carcass']);
  });
});
