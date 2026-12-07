/**
 * CV3-09c §4.5 — the `storage-sliding` generator: panel count, overlap, the two tracks, mirror and glass mix, the interior behind
 * the panels, `Part.motion` track data (travel never pulls a panel outside the carcass), feasibility, a property test, goldens
 * and phone budgets.
 */
import { describe, expect, it } from 'vitest';
import { type StorageInterior, type StorageZone } from '@keyif/scene-schema';
import { carcassConfigIssues, carcassFeasibility } from '../carcass/feasibility';
import { meshTriangles, partsToMeshData } from '../carcass/mesh';
import { carcassEnvelope, carcassLayout, type Part } from '../carcass/parts';
import { type CarcassInput } from '../carcass/partFormat';
import { closedStorageFilter } from './parts';
import { resolveStorageInteriorOf } from './resolve';
import { zoneMaxUnits, zoneMinUnits } from './constants';
import { STORAGE_LINE, SLIDING_PRESET, extent, overlaps, rng, storageInput, storageLayout, storagePayload } from './storageLine.testkit';

const open = (zones: StorageZone[], w?: number): StorageInterior['bays'][number] => ({ ...(w ? { w } : {}), zones });
const HANG: StorageZone = { kind: 'HANG', front: 'OPEN' };
const layoutOf = (over: Parameters<typeof storageLayout>[2] = {}, interior: StorageInterior = SLIDING_PRESET.interior) => {
  const layout = storageLayout('STORAGE_SLIDING', interior, { size: SLIDING_PRESET.size, ...over });
  expect(layout.issues).toEqual([]);
  return layout.parts;
};
const role = (parts: Part[], r: Part['role']) => parts.filter((p) => p.role === r);
const panelParts = (parts: Part[], i: number) => parts.filter((p) => p.group === `panel-${i}`);
const xRange = (parts: Part[]): [number, number] => [Math.min(...parts.map((p) => extent(p)[0]![0])), Math.max(...parts.map((p) => extent(p)[0]![1]))];
const zRange = (parts: Part[]): [number, number] => [Math.min(...parts.map((p) => extent(p)[2]![0])), Math.max(...parts.map((p) => extent(p)[2]![1]))];
const bodyOf = (parts: Part[], i: number) => panelParts(parts, i).filter((p) => p.role !== 'HANDLE');
// 2.0 m wide, 1.0 / 0.9 m bays: sizes for 2, 3 and 4 panels with panel widths inside 0.55-1.25 m.
const SIZES = { 2: 1.2, 3: 3.0, 4: 3.6 } as const;
const withPanels = (panels: 2 | 3 | 4, options: Partial<CarcassInput['options']> = {}) => ({ size: { width: SIZES[panels], height: 2.4, depth: 0.65 }, options: { panels, ...options } });

describe('sliding: panels and tracks', () => {
  it.each([2, 3, 4] as const)('%i panels: one group per panel, alternating front and rear track, each with one metal grip', (n) => {
    const parts = layoutOf(withPanels(n));
    const groups = [...new Set(parts.filter((p) => p.group?.startsWith('panel-')).map((p) => p.group))];
    expect(groups).toEqual(Array.from({ length: n }, (_, i) => `panel-${i + 1}`));
    for (let i = 1; i <= n; i++) {
      expect(role(panelParts(parts, i), 'SLIDING_PANEL')).toHaveLength(1);
      expect(role(panelParts(parts, i), 'HANDLE')).toMatchObject([{ key: `grip-${i}`, slot: 'metal', kind: 'HARDWARE' }]);
      expect(panelParts(parts, i).every((p) => p.motion?.kind === 'track' && p.motion.track === (i - 1) % 2)).toBe(true);
    }
    expect(role(parts, 'TRACK').map((p) => [p.key, p.slot, p.kind])).toEqual([['track-bottom', 'metal', 'HARDWARE'], ['track-top', 'metal', 'HARDWARE']]);
    // The tracks span the clear width and both panel planes in depth.
    const [bottom, top] = role(parts, 'TRACK') as [Part, Part];
    expect(bottom.sizeMm[0]).toBe(top.sizeMm[0]);
    expect(top.positionMm[1]).toBeGreaterThan(bottom.positionMm[1]);
  });

  it('neighbours overlap by 25 mm on different tracks (different depth: they never share volume); same-track panels leave a gap', () => {
    const parts = layoutOf(withPanels(3));
    const body = [1, 2, 3].map((i) => bodyOf(parts, i));
    const [x1, x2, x3] = body.map(xRange) as [[number, number], [number, number], [number, number]];
    expect(x1[1] - x2[0]).toBe(250);
    expect(x2[1] - x3[0]).toBe(250);
    expect(x3[0] - x1[1]).toBeGreaterThan(0);
    const z = body.map(zRange) as [[number, number], [number, number], [number, number]];
    expect(z[0]).toEqual(z[2]);
    expect(z[0]![0]).toBeGreaterThanOrEqual(z[1]![1]); // front panels are in front of the rear one
    // Together the panels cover the clear width: first panel at the left side, last at the right side, within the edge gap.
    const side = (key: string) => extent(parts.find((p) => p.key === key)!)[0]!;
    expect(x1[0] - side('side-l')[1]).toBe(15);
    expect(side('side-r')[0] - x3[1]).toBeGreaterThanOrEqual(15);
    expect(side('side-r')[0] - x3[1]).toBeLessThan(15 + 8);
    // Equal widths; the rounding remainder (a few units) goes to the gap at the right side.
    expect(x1[1] - x1[0]).toBe(x2[1] - x2[0]);
    expect(x1[1] - x1[0]).toBe(x3[1] - x3[0]);
  });

  it('panels stay recessed between the sides and the tracks, behind the carcass front', () => {
    const parts = layoutOf(withPanels(2));
    const env = carcassEnvelope({ moduleType: 'STORAGE_SLIDING', ...withPanels(2).size, line: STORAGE_LINE });
    const frontZ = env.max[2] - 200; // the carcass front: front thickness 18 mm + gap 2 mm
    for (let i = 1; i <= 2; i++)
      for (const p of panelParts(parts, i).filter((q) => q.role !== 'HANDLE')) expect(extent(p)[2]![1]).toBeLessThanOrEqual(frontZ);
    const sideL = extent(parts.find((p) => p.key === 'side-l')!);
    expect(sideL[2]![1]).toBe(frontZ);
  });

  it('the interior stops at the track zone: 85 mm behind the carcass front', () => {
    const parts = layoutOf(withPanels(3));
    const zS = 3250 - 200 - 850;
    for (const p of parts.filter((q) => ['SHELF', 'HANGING_RAIL', 'DIVIDER', 'DRAWER_BOX', 'DRAWER_FRONT'].includes(q.role)))
      expect(extent(p)[2]![1], p.key).toBeLessThanOrEqual(zS);
    // Dividers reach it (they are the interior's front edge).
    expect(Math.max(...role(parts, 'DIVIDER').map((p) => extent(p)[2]![1]))).toBe(zS);
  });

  it('every zone is open: the drawers of a bay are internal (flat fronts, no handle, hidden boxes) and behind the panels', () => {
    const parts = layoutOf(withPanels(3));
    expect(role(parts, 'DRAWER_FRONT')).toHaveLength(2);
    expect(role(parts, 'DRAWER_BOX')).toHaveLength(8);
    expect(role(parts, 'HANDLE').every((p) => p.key.startsWith('grip-'))).toBe(true);
    expect(role(parts, 'DOOR')).toHaveLength(0);
  });

  it('a zone with a DOOR or GLASS front is refused at resolve (the panels are the fronts)', () => {
    const r = resolveStorageInteriorOf(storagePayload(), 'STORAGE_SLIDING', STORAGE_LINE, { ...SLIDING_PRESET.size, options: {}, interior: { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] } });
    expect(r.ok).toBe(false);
  });
});

describe('sliding: front style, mirror and glass mix', () => {
  it('the front style applies to the panels; the grips never change', () => {
    const shaker = layoutOf(withPanels(2, { frontStyle: 'shaker' }));
    expect(panelParts(shaker, 1).filter((p) => p.role === 'SLIDING_PANEL').map((p) => p.key)).toEqual(['panel-1-stile-l', 'panel-1-stile-r', 'panel-1-rail-b', 'panel-1-rail-t', 'panel-1-panel']);
    expect(panelParts(shaker, 2).filter((p) => p.role === 'SLIDING_PANEL')).toHaveLength(5);
    const cane = layoutOf(withPanels(2, { frontStyle: 'cane' }));
    expect(cane.filter((p) => p.inset).map((p) => p.key)).toEqual(['panel-1-panel', 'panel-2-panel']);
    expect(role(layoutOf(withPanels(2, { frontStyle: 'flat' })), 'SLIDING_PANEL').every((p) => p.slot === 'front')).toBe(true);
  });

  it('alt-mirror: every second panel is a 20 mm metal frame around a MIRROR; the odd ones keep the style', () => {
    const parts = layoutOf(withPanels(4, { panelMix: 'alt-mirror', frontStyle: 'shaker' }));
    expect(role(parts, 'MIRROR').map((p) => [p.key, p.group, p.slot])).toEqual([['panel-2-mirror', 'panel-2', 'glass'], ['panel-4-mirror', 'panel-4', 'glass']]);
    for (const i of [2, 4]) {
      const frame = panelParts(parts, i).filter((p) => p.role === 'SLIDING_PANEL');
      expect(frame).toHaveLength(4);
      expect(frame.every((p) => p.slot === 'metal')).toBe(true);
      expect(frame[0]!.sizeMm[1]).toBe(200); // stile width
      expect(frame[0]!.sizeMm[2]).toBe(200); // one panel thick
    }
    for (const i of [1, 3]) expect(panelParts(parts, i).filter((p) => p.role === 'SLIDING_PANEL' && p.slot === 'front')).toHaveLength(5);
    expect(role(parts, 'GLASS_PANE')).toHaveLength(0);
  });

  it('alt-glass: GLASS_PANE in the same frame; the front style is ignored for it', () => {
    for (const frontStyle of ['flat', 'cane'] as const) {
      const parts = layoutOf(withPanels(3, { panelMix: 'alt-glass', frontStyle }));
      expect(role(parts, 'GLASS_PANE').map((p) => [p.key, p.slot])).toEqual([['panel-2-glass', 'glass']]);
      expect(panelParts(parts, 2).some((p) => p.inset)).toBe(false);
      expect(role(parts, 'MIRROR')).toHaveLength(0);
    }
  });

  it('panelMix same draws no glass and no mirror', () => {
    const parts = layoutOf(withPanels(3));
    expect(role(parts, 'MIRROR').concat(role(parts, 'GLASS_PANE'))).toHaveLength(0);
  });
});

describe('sliding: motion track data', () => {
  it.each([2, 3, 4] as const)('%i panels: every part carries its panel track and the offsets keep the panel inside the clear box', (n) => {
    const parts = layoutOf(withPanels(n, { panelMix: 'alt-mirror' }));
    const sideL = extent(parts.find((p) => p.key === 'side-l')!)[0]![1];
    const sideR = extent(parts.find((p) => p.key === 'side-r')!)[0]![0];
    const strides: number[] = [];
    for (let i = 1; i <= n; i++) {
      const all = panelParts(parts, i);
      const motions = new Set(all.map((p) => JSON.stringify(p.motion)));
      expect(motions.size).toBe(1);
      const m = all[0]!.motion;
      if (m?.kind !== 'track') throw new Error('track motion expected');
      const [x0, x1] = xRange(bodyOf(parts, i));
      // min <= 0 <= max, and the whole range keeps body and grip between the sides.
      expect(m.min).toBeLessThanOrEqual(0);
      expect(m.max).toBeGreaterThanOrEqual(0);
      expect(x0 + m.min).toBeGreaterThanOrEqual(sideL);
      expect(x1 + m.max).toBeLessThanOrEqual(sideR);
      const [g0, g1] = xRange(all);
      expect(g0 + m.min).toBeGreaterThanOrEqual(sideL);
      expect(g1 + m.max).toBeLessThanOrEqual(sideR);
      strides.push(x0);
    }
    // No two panels on one track can overlap anywhere in their ranges (they cannot pass on a track).
    for (let i = 1; i + 2 <= strides.length; i++) {
      const a = panelParts(parts, i)[0]!.motion;
      const c = panelParts(parts, i + 2)[0]!.motion;
      if (a?.kind !== 'track' || c?.kind !== 'track') throw new Error('track');
      expect(xRange(bodyOf(parts, i))[1] + a.max).toBeLessThanOrEqual(strides[i + 1]!);
      expect(strides[i + 1]! + c.min).toBeGreaterThanOrEqual(xRange(bodyOf(parts, i))[1]);
    }
  });
});

describe('sliding: feasibility', () => {
  // Enough hanging bays of at most 1.4 m for the width (a bay is at most 1.5 m clear).
  const issues = (over: Parameters<typeof storageLayout>[2], interior?: StorageInterior) =>
    storageLayout('STORAGE_SLIDING', interior ?? { bays: Array.from({ length: Math.ceil(over!.size!.width / 1.4) }, () => open([HANG])) }, over).issues.map((i) => i.reason);
  it('a panel narrower than 0.55 m or wider than 1.25 m is panel-width', () => {
    expect(issues({ size: { width: 1.2, height: 2.4, depth: 0.65 }, options: { panels: 2 } })).toEqual([]);
    expect(issues({ size: { width: 0.9, height: 2.4, depth: 0.65 }, options: { panels: 2 } })).toContain('panel-width'); // 0.44 m panels
    expect(issues({ size: { width: 2.6, height: 2.4, depth: 0.65 }, options: { panels: 2 } })).toContain('panel-width'); // 1.31 m
    expect(issues({ size: { width: 2.0, height: 2.4, depth: 0.65 }, options: { panels: 4 } })).toContain('panel-width'); // 0.52 m
  });
  it('a panel taller than 2.70 m is front-height; a top box fixes it', () => {
    const size = { width: 3.0, height: 3.0, depth: 0.65 };
    expect(issues({ size, options: { panels: 3 } })).toContain('front-height');
    expect(issues({ size, options: { panels: 3, topBox: 300 } })).toEqual([]);
  });
  it('3.6 m with 3 or 4 panels builds; the revision check finds the first infeasible size', () => {
    expect(issues(withPanels(4), SLIDING_PRESET.interior)).toEqual([]);
    expect(issues({ size: { width: 3.6, height: 2.4, depth: 0.65 }, options: { panels: 3 } }, SLIDING_PRESET.interior)).toEqual([]);
    const base = storagePayload({ ...storagePayload().interior!, default: SLIDING_PRESET.interior as unknown as never });
    const payload = { ...base, params: { width: { min: 1.2, max: 3.6 }, height: { min: 2.0, max: 2.8 }, depth: { min: 0.6, max: 0.68 } }, options: { panels: { values: [2, 3, 4], default: 3 } } } as typeof base;
    expect(carcassFeasibility('STORAGE_SLIDING', payload, STORAGE_LINE)).toMatchObject({ reason: 'panel-width' });
  });
  it('the top box adds one door set per bay in front, above the tracks', () => {
    const parts = layoutOf({ size: { width: 3.0, height: 2.7, depth: 0.65 }, options: { panels: 3, topBox: 300 } });
    // bays of about 0.96 m clear: two leaves each
    expect(role(parts, 'DOOR').map((p) => p.key)).toEqual(['top-b1-1', 'top-b1-2', 'top-b2-1', 'top-b2-2', 'top-b3-1', 'top-b3-2']);
    const track = role(parts, 'TRACK').find((p) => p.key === 'track-top')!;
    const door = role(parts, 'DOOR')[0]!;
    expect(extent(door)[1]![0]).toBeGreaterThanOrEqual(extent(track)[1]![1]);
    expect(carcassConfigIssues({ ...storageInput('STORAGE_SLIDING', SLIDING_PRESET.interior, { size: { width: 3.0, height: 2.7, depth: 0.65 }, options: { panels: 3, topBox: 300 } }) })).toEqual([]);
  });
});

describe('sliding: golden Part lists', () => {
  const line = (p: Part) =>
    [
      p.key,
      p.role,
      p.slot,
      p.thicknessAxis,
      p.sizeMm.join('x'),
      `@${p.positionMm.join(',')}`,
      p.grainAlongLength === null ? 'g-' : p.grainAlongLength ? 'gL' : 'gW',
      p.edges ? `e:${(['lengthA', 'lengthB', 'widthA', 'widthB'] as const).filter((e) => p.edges![e]).join('+')}` : 'e-',
      ...(p.kind === 'HARDWARE' ? ['hw'] : []),
      ...(p.visible ? [] : ['hidden']),
      ...(p.zone ? [`zone=${p.zone}`] : []),
      ...(p.group ? [`group=${p.group}`] : []),
      ...(p.inset ? ['inset'] : []),
      ...(p.motion ? [p.motion.kind === 'hinge' ? `hinge=${p.motion.side}` : p.motion.kind === 'slide' ? `slide=${p.motion.travel}` : `track=${p.motion.track}[${p.motion.min},${p.motion.max}]`] : []),
    ].join(' ');
  const cases: [string, Parameters<typeof storageLayout>[2]][] = [
    ['2 panels', withPanels(2)],
    ['3 panels', withPanels(3)],
    ['4 panels', withPanels(4)],
    ['3 panels alt-mirror shaker', withPanels(3, { panelMix: 'alt-mirror', frontStyle: 'shaker' })],
    ['4 panels alt-glass top box', { size: { width: 3.6, height: 2.7, depth: 0.65 }, options: { panels: 4, panelMix: 'alt-glass', topBox: 300 } }],
  ];
  it('the sliding preset in five variants', async () => {
    const text = cases
      .map(([label, over]) => {
        const layout = storageLayout('STORAGE_SLIDING', SLIDING_PRESET.interior, over);
        expect(layout.issues, label).toEqual([]);
        return [`## ${label}`, ...layout.parts.map(line)].join('\n');
      })
      .join('\n\n');
    await expect(`${text}\n`).toMatchFileSnapshot('./__golden__/storage-sliding.txt');
  });
});

describe('sliding: phone budgets (§10)', () => {
  it('closed <= 700 triangles (panels hide the interior; alt-glass shows it), visible interior static <= 2400, at most 5 meshes', () => {
    for (const panels of [2, 3, 4] as const)
      for (const panelMix of ['same', 'alt-mirror', 'alt-glass'] as const)
        for (const frontStyle of ['flat', 'shaker', 'cane'] as const) {
          const input = storageInput('STORAGE_SLIDING', SLIDING_PRESET.interior, { ...withPanels(panels, { panelMix, frontStyle }) });
          const layout = carcassLayout(input);
          const filter = closedStorageFilter(input.interior!, panelMix !== 'alt-glass');
          const meshes = partsToMeshData(layout.parts, filter);
          const label = `${panels} ${panelMix} ${frontStyle}`;
          expect(meshTriangles(meshes), `${label} closed`).toBeLessThanOrEqual(panelMix === 'alt-glass' ? 2400 : 700);
          expect(Object.keys(meshes).length).toBeLessThanOrEqual(5);
          expect(meshTriangles(partsToMeshData(layout.parts, (p) => p.visible && p.group === undefined)), `${label} static`).toBeLessThanOrEqual(2400);
        }
  });
});

describe('property: sliding parts stay inside the envelope, never overlap, and the travel never leaves the carcass', () => {
  const randomInterior = (r: () => number, width: number): StorageInterior => {
    const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
    const bays = Math.min(4, Math.ceil(width / 1.4) + int(0, 1));
    const free = int(0, bays - 1);
    return {
      bays: Array.from({ length: bays }, (_, bi) => {
        const count = int(1, 3);
        const rest = int(0, count - 1);
        return open(
          Array.from({ length: count }, (_, zi): StorageZone => {
            const kind = (['SHELVES', 'HANG', 'DRAWERS'] as const)[int(0, 2)]!;
            const n = kind === 'SHELVES' ? int(0, 4) : kind === 'DRAWERS' ? int(1, 3) : undefined;
            const min = zoneMinUnits(kind, n ?? 0, 180) / 10;
            const max = zoneMaxUnits(kind, n ?? 0);
            const h = Math.min(Math.ceil(min) + int(0, 400), max === null ? 3000 : max / 10);
            return { kind, ...(n === undefined ? {} : { n }), front: 'OPEN', ...(zi === rest ? {} : { h }) };
          }),
          bi === free ? undefined : int(320, 700),
        );
      }),
    };
  };
  it('for any interior, panel count and mix that builds (seeded, 600 cases)', () => {
    const r = rng(0x09c1);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    const declared = { ...storagePayload().interior!, zonesMax: 4, bays: { min: 1, max: 4 } };
    let built = 0;
    const roles = new Set<string>();
    for (let n = 0; n < 600; n++) {
      const panels = pick([2, 3, 4] as const);
      const size = { width: pick({ 2: [1.2, 1.8, 2.2], 3: [1.8, 2.4, 3.0, 3.6], 4: [2.4, 3.0, 3.6] }[panels]), height: pick([2.0, 2.4, 2.6, 2.8]), depth: pick([0.6, 0.65, 0.68]) };
      const interior = randomInterior(r, size.width);
      const options = { panels, panelMix: pick(['same', 'alt-mirror', 'alt-glass']), frontStyle: pick(['flat', 'shaker', 'cane']), topBox: pick([0, 300, 450]) };
      const resolved = resolveStorageInteriorOf(storagePayload(declared), 'STORAGE_SLIDING', STORAGE_LINE, { ...size, options, interior });
      if (!resolved.ok) continue;
      const layout = carcassLayout({ moduleType: 'STORAGE_SLIDING', ...size, options, line: STORAGE_LINE, handle: 'bar', inRun: false, interior: resolved.interior });
      if (layout.issues.length) continue;
      built += 1;
      const env = carcassEnvelope({ moduleType: 'STORAGE_SLIDING', ...size, line: STORAGE_LINE });
      const keys = new Set<string>();
      for (const p of layout.parts) {
        roles.add(p.role);
        expect(keys.has(p.key), `case ${n}: duplicate key ${p.key}`).toBe(false);
        keys.add(p.key);
        extent(p).forEach(([lo, hi], i) => {
          expect(lo, `case ${n} ${p.key}`).toBeGreaterThanOrEqual(env.min[i]!);
          expect(hi, `case ${n} ${p.key}`).toBeLessThanOrEqual(env.max[i]! + (i === 2 && p.kind === 'HARDWARE' ? 350 : 0));
        });
        expect(p.sizeMm.every((v) => v > 0 && v % 2 === 0)).toBe(true);
      }
      for (let i = 0; i < layout.parts.length; i++)
        for (let j = i + 1; j < layout.parts.length; j++)
          if (overlaps(layout.parts[i]!, layout.parts[j]!)) throw new Error(`case ${n}: ${layout.parts[i]!.key} overlaps ${layout.parts[j]!.key}`);
      // The panel travel never pulls a part outside the carcass: both extremes keep every part of the group between the sides.
      const sideL = extent(layout.parts.find((p) => p.key === 'side-l')!)[0]![1];
      const sideR = extent(layout.parts.find((p) => p.key === 'side-r')!)[0]![0];
      const count = options.panels;
      for (let k = 1; k <= count; k++) {
        const all = layout.parts.filter((p) => p.group === `panel-${k}`);
        const m = all[0]!.motion;
        if (m?.kind !== 'track') throw new Error(`case ${n}: panel ${k} has no track motion`);
        for (const p of all) expect(p.motion).toEqual(m);
        for (const p of all) {
          const [lo, hi] = extent(p)[0]!;
          expect(lo + m.min, `case ${n} ${p.key}`).toBeGreaterThanOrEqual(sideL);
          expect(hi + m.max, `case ${n} ${p.key}`).toBeLessThanOrEqual(sideR);
        }
      }
    }
    expect(built).toBeGreaterThan(60);
    for (const name of ['SLIDING_PANEL', 'MIRROR', 'GLASS_PANE', 'TRACK', 'HANDLE', 'SHELF', 'HANGING_RAIL', 'DRAWER_BOX']) expect(roles.has(name), name).toBe(true);
  });
});
