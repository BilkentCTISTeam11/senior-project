/**
 * CV3-09c §4.5 — the `storage-corner` generator: the two legs and their interior, `legDepth` bounds, fronts (open or a bi-fold
 * pair, split at the top box), no overlaps, inside the envelope, goldens, budgets and feasibility.
 */
import { describe, expect, it } from 'vitest';
import { type StorageInterior, type StorageZone } from '@keyif/scene-schema';
import { carcassFeasibility } from '../carcass/feasibility';
import { meshTriangles, partsToMeshData } from '../carcass/mesh';
import { LEG_DEPTH_MM } from './constants';
import { carcassEnvelope, carcassLayout, type Part } from '../carcass/parts';
import { type CarcassInput } from '../carcass/partFormat';
import { cornerLegsOf } from './corner';
import { closedStorageFilter } from './parts';
import { resolveStorageInteriorOf } from './resolve';
import { zoneMaxUnits, zoneMinUnits } from './constants';
import { CORNER_PRESET, STORAGE_LINE, extent, overlaps, rng, storageInput, storageLayout, storagePayload } from './storageLine.testkit';

const over = (more: Partial<CarcassInput> & { size?: { width: number; height: number; depth: number } } = {}) => ({ size: CORNER_PRESET.size, ...more, options: { ...CORNER_PRESET.options, ...(more.options ?? {}) } });
const build = (interior: StorageInterior = CORNER_PRESET.door, more: Parameters<typeof over>[0] = {}) => {
  const layout = storageLayout('STORAGE_CORNER', interior, over(more));
  expect(layout.issues).toEqual([]);
  return layout.parts;
};
const role = (parts: Part[], r: Part['role']) => parts.filter((p) => p.role === r);
const part = (parts: Part[], key: string) => parts.find((p) => p.key === key)!;
const reasons = (interior: StorageInterior, more: Parameters<typeof over>[0] = {}) => storageLayout('STORAGE_CORNER', interior, over(more)).issues.map((i) => i.reason);

describe('corner: the L carcass and its legs', () => {
  const legs = cornerLegsOf(1.0, 1.0, 580, STORAGE_LINE);
  it('cornerLegsOf: carcass depth is the leg depth less the front and its gap; leg A runs between the back panel and the end side', () => {
    expect(legs).toEqual({ Le: 5800, Dc: 5600, clearA: 10000 - 80 - 180, clearB: 10000 - 5600 - 360 });
  });

  it('the cornerL shell: two sides, two bottoms, two tops, two backs, in the CV3-02 frame (leg A back at -Z, leg B back at -X)', () => {
    const parts = build();
    expect(parts.filter((p) => p.role === 'SIDE' || p.role === 'BOTTOM' || p.role === 'TOP' || p.role === 'BACK').map((p) => p.key)).toEqual([
      'side-a', 'side-b', 'bottom-a', 'bottom-b', 'top-a', 'top-b', 'back-a', 'back-b',
    ]);
    // Leg A: x from the left back panel to the right side, z over the carcass depth; leg B: the same turned.
    expect(extent(part(parts, 'side-a'))).toEqual([[4820, 5000], [1000, 24000], [-5000, 600]]);
    expect(extent(part(parts, 'side-b'))).toEqual([[-5000, 600], [1000, 24000], [4820, 5000]]);
    expect(extent(part(parts, 'back-a'))[2]).toEqual([-5000, -4920]);
    expect(extent(part(parts, 'back-b'))[0]).toEqual([-5000, -4920]);
  });

  it('plinth to the top, no worktop; standalone draws the plinth of both legs, a run draws none', () => {
    const alone = build();
    expect(alone.filter((p) => p.role === 'PLINTH').map((p) => p.key)).toEqual(['plinth-a', 'plinth-b']);
    expect(alone.some((p) => p.role === 'WORKTOP_STUB')).toBe(false);
    const inRun = carcassLayout({ ...storageInput('STORAGE_CORNER', CORNER_PRESET.door, over()), inRun: true });
    expect(inRun.parts.some((p) => p.role === 'PLINTH')).toBe(false);
    expect(Math.max(...alone.map((p) => extent(p)[1]![1]))).toBe(24000);
  });

  it('shelves and rails stop at the leg boundary: leg A over its clear length, leg B over its own, each rail along its leg', () => {
    const parts = build();
    const sideB = extent(part(parts, 'side-b'));
    // Leg A has the HANG zone (rail along X), leg B shelves (along Z).
    const rail = part(parts, 'rail-b1z1');
    expect(extent(rail)[0]).toEqual([-5000 + 80, -5000 + 80 + 9740]);
    expect(rail.slot).toBe('metal');
    const shelves = role(parts, 'SHELF');
    expect(shelves).toHaveLength(5);
    for (const s of shelves) {
      expect(s.zone).toBe('b2z1');
      const [z0, z1] = extent(s)[2]!;
      expect(z0).toBe(-5000 + 5600 + 180); // behind the divider between the legs
      expect(z1).toBe(sideB[2]![0]); // up to the end side
      expect(extent(s)[0]![1]).toBeLessThanOrEqual(-5000 + 5600 - 200); // shelf setback from the leg front
    }
    const divider = part(parts, 'divider-v-1');
    expect(extent(divider)[2]).toEqual([600, 780]);
    // A HANG zone in leg B runs its rail along Z.
    const hangB = build({ bays: [{ zones: [{ kind: 'SHELVES', n: 1, front: 'DOOR' }] }, { zones: [{ kind: 'HANG', front: 'DOOR' }] }] });
    const railB = part(hangB, 'rail-b2z1');
    expect(extent(railB)[2]).toEqual([780, 5000 - 180]);
    expect(extent(railB)[0]![1] - extent(railB)[0]![0]).toBe(250);
  });

  it('zone dividers of each leg and the top box floor follow the legs', () => {
    const interior: StorageInterior = { bays: [{ zones: [{ kind: 'SHELVES', n: 1, h: 800, front: 'OPEN' }, { kind: 'HANG', front: 'OPEN' }] }, { zones: [{ kind: 'HANG', h: 900, front: 'OPEN' }, { kind: 'SHELVES', n: 2, front: 'OPEN' }] }] };
    const parts = build(interior, { size: { width: 1.0, height: 2.6, depth: 1.0 }, options: { topBox: 400 } });
    expect(parts.filter((p) => p.role === 'DIVIDER').map((p) => p.key)).toEqual(['divider-v-1', 'divider-b1-1', 'divider-b2-1']);
    expect(parts.filter((p) => p.key.startsWith('bottom-top-box')).map((p) => [p.key, p.zone])).toEqual([['bottom-top-box-a', 'top'], ['bottom-top-box-b', 'top']]);
  });

  it('a corner offers shelves and hanging only: a DRAWERS zone is zone-kind', () => {
    expect(reasons({ bays: [{ zones: [{ kind: 'DRAWERS', n: 2, h: 300, front: 'DOOR' }, { kind: 'HANG', front: 'DOOR' }] }, { zones: [{ kind: 'HANG', front: 'DOOR' }] }] })).toContain('zone-kind');
  });
});

describe('corner: legDepth', () => {
  const resolves = (more: Parameters<typeof over>[0]) => resolveStorageInteriorOf(storagePayload(), 'STORAGE_CORNER', STORAGE_LINE, { ...(more.size ?? CORNER_PRESET.size), options: more.options ?? {}, interior: CORNER_PRESET.door }).ok;
  it('documents 300-800 mm; a value outside, or none, is `envelope` (no interior resolves without the legs)', () => {
    expect(LEG_DEPTH_MM).toEqual({ min: 300, max: 800 });
    for (const legDepth of [580, 300, 800]) expect(resolves({ size: { width: 1.2, height: 2.4, depth: 1.2 }, options: { legDepth } })).toBe(true);
    for (const legDepth of [299, 801, 1200]) expect(resolves({ size: { width: 1.2, height: 2.4, depth: 1.2 }, options: { legDepth } })).toBe(false);
    expect(resolves({ options: {} })).toBe(false);
    const input = { ...storageInput('STORAGE_CORNER', CORNER_PRESET.door, over()), options: {} };
    expect(carcassLayout(input).issues.map((i) => i.reason)).toEqual(['envelope']);
  });

  it('the leg depth sets the carcass depth of both legs', () => {
    for (const legDepth of [400, 580, 700]) {
      const parts = build(CORNER_PRESET.open, { size: { width: 1.2, height: 2.4, depth: 1.2 }, options: { legDepth } });
      const Dc = legDepth * 10 - 200;
      expect(extent(part(parts, 'side-a'))[2]).toEqual([-6000, -6000 + Dc]);
      expect(extent(part(parts, 'side-b'))[0]).toEqual([-6000, -6000 + Dc]);
    }
  });

  it('a leg shorter than the minimum bay (0.20 m clear) is interior-shape; an envelope not larger than the leg is envelope', () => {
    // Leg B clear = depth - 0.56 m - 2 x 18 mm: 0.204 m at 0.80 m depth (builds), 0.184 m at 0.78 m.
    expect(reasons(CORNER_PRESET.open, { size: { width: 1.0, height: 2.4, depth: 0.8 } })).toEqual([]);
    expect(reasons(CORNER_PRESET.open, { size: { width: 1.0, height: 2.4, depth: 0.78 } })).toContain('interior-shape');
    expect(reasons(CORNER_PRESET.open, { size: { width: 0.58, height: 2.4, depth: 1.0 } })).toContain('envelope');
  });
});

describe('corner: fronts', () => {
  it('OPEN: no front, no handle, no motion group', () => {
    const parts = build(CORNER_PRESET.open);
    expect(role(parts, 'DOOR').concat(role(parts, 'HANDLE'))).toHaveLength(0);
    expect(parts.some((p) => p.group !== undefined || p.motion !== undefined)).toBe(false);
  });

  it('DOOR: a bi-fold pair, one leaf per leg, split at the top box; each leaf has its handle and motion', () => {
    const parts = build(CORNER_PRESET.door);
    const doors = role(parts, 'DOOR');
    expect(doors.map((p) => [p.key, p.group, p.thicknessAxis, JSON.stringify(p.motion)])).toEqual([
      ['door-b1-1', 'door-b1-1', 'z', '{"kind":"hinge","side":"R"}'],
      ['door-b2-1', 'door-b2-1', 'x', '{"kind":"hinge","side":"L"}'],
    ]);
    expect(role(parts, 'HANDLE').map((p) => [p.key, p.group])).toEqual([['handle-b1-1', 'door-b1-1'], ['handle-b2-1', 'door-b2-1']]);
    // Leaf A covers the corner square: from the leg B front plane to the right end, in the plane of leg A's front.
    const [a, b] = doors as [Part, Part];
    expect(extent(a)[0]![1]).toBe(5000 - 15);
    expect(extent(a)[2]).toEqual([-5000 + 5800 - 180, -5000 + 5800]);
    expect(extent(b)[0]).toEqual([-5000 + 5800 - 180, -5000 + 5800]);
    expect(extent(b)[2]![1]).toBe(5000 - 15);
    // They do not overlap (leaf A laps over the corner, leaf B starts where A ends).
    expect(overlaps(a, b)).toBe(false);
    expect(extent(b)[2]![0]).toBeGreaterThanOrEqual(extent(a)[2]![1]);
    // Handles stand proud of their leaf, at the corner end.
    const [ha, hb] = role(parts, 'HANDLE') as [Part, Part];
    expect(extent(ha)[2]![0]).toBe(extent(a)[2]![1]);
    expect(extent(hb)[0]![0]).toBe(extent(b)[0]![1]);
    expect(extent(hb)[2]![1]).toBeLessThan(extent(b)[2]![0] + (extent(b)[2]![1] - extent(b)[2]![0]) / 2);
  });

  it('with a top box: the lower leaves end under it, one top leaf per leg above', () => {
    const parts = build(CORNER_PRESET.door, { size: { width: 1.0, height: 2.7, depth: 1.0 }, options: { topBox: 400 } });
    expect(role(parts, 'DOOR').map((p) => p.key)).toEqual(['door-b1-1', 'door-b2-1', 'top-b1-1', 'top-b2-1']);
    expect(role(parts, 'DOOR').filter((p) => p.zone === 'top').map((p) => p.key)).toEqual(['top-b1-1', 'top-b2-1']);
    const [low, , up] = role(parts, 'DOOR') as [Part, Part, Part];
    expect(extent(up)[1]![0] - extent(low)[1]![1]).toBeGreaterThanOrEqual(15);
    expect(role(parts, 'HANDLE').map((p) => p.group)).toEqual(['door-b1-1', 'door-b2-1', 'top-b1-1', 'top-b2-1']);
  });

  it('a door set taller than 2.40 m is front-height, and a leaf outside 0.25-0.60 m is door-width', () => {
    expect(reasons(CORNER_PRESET.door, { size: { width: 1.0, height: 2.7, depth: 1.0 } })).toContain('front-height');
    expect(reasons(CORNER_PRESET.door, { size: { width: 1.3, height: 2.4, depth: 1.0 } })).toContain('door-width');
  });

  it('the door-width check is on the leaf the generator draws (09c review MINOR): the nominal W - legDepth is not the drawn width', () => {
    // Leaf A is drawn W - legDepth + front thickness (18 mm) - the 3 mm front gap wide; leaf B D - legDepth - 3 mm.
    const leaf = (parts: Part[], key: string, axis: 0 | 2) => {
      const e = extent(parts.find((p) => p.group === key && p.role === 'DOOR' && p.key === key)!)[axis]!;
      return e[1] - e[0];
    };
    const parts = build(CORNER_PRESET.door);
    expect(leaf(parts, 'door-b1-1', 0)).toBe(10000 - 5800 + 180 - 30);
    expect(leaf(parts, 'door-b2-1', 2)).toBe(10000 - 5800 - 30);
    // 1.16 x 1.0 m: the drawn leaf A is 0.5985 m, in range. 1.18 m: nominal 0.60 m passes the old check, the drawn 0.615 m does not.
    expect(reasons(CORNER_PRESET.door, { size: { width: 1.16, height: 2.4, depth: 1.0 } })).not.toContain('door-width');
    expect(reasons(CORNER_PRESET.door, { size: { width: 1.18, height: 2.4, depth: 1.0 } })).toContain('door-width');
    // Leaf B: depth 1.2 draws 0.627 m.
    expect(reasons(CORNER_PRESET.door, { size: { width: 1.0, height: 2.4, depth: 1.16 } })).not.toContain('door-width');
    expect(reasons(CORNER_PRESET.door, { size: { width: 1.0, height: 2.4, depth: 1.2 } })).toContain('door-width');
  });

  it('shaker and cane fronts turn with the leaf (frame members of leaf B are on the X plane); cane flags the inset', () => {
    const parts = build(CORNER_PRESET.door, { options: { frontStyle: 'cane' } });
    const b = parts.filter((p) => p.group === 'door-b2-1' && p.role === 'DOOR');
    expect(b.map((p) => p.key)).toEqual(['door-b2-1-stile-l', 'door-b2-1-stile-r', 'door-b2-1-rail-b', 'door-b2-1-rail-t', 'door-b2-1-panel']);
    expect(b.every((p) => p.thicknessAxis === 'x' && p.motion?.kind === 'hinge')).toBe(true);
    expect(parts.filter((p) => p.inset).map((p) => p.key)).toEqual(['door-b1-1-panel', 'door-b2-1-panel']);
  });
});

describe('corner: feasibility through the revision', () => {
  it('a declared leg depth is checked with every size; an infeasible combination is named', () => {
    const base = storagePayload();
    const params = { width: { min: 1.0, max: 1.15 }, height: { min: 2.0, max: 2.4 }, depth: { min: 1.0, max: 1.15 } };
    const payload = { ...base, params, options: { legDepth: { values: [580], default: 580 } }, interior: { ...base.interior!, default: CORNER_PRESET.door } } as typeof base;
    expect(carcassFeasibility('STORAGE_CORNER', payload, STORAGE_LINE)).toBeNull();
    // 1.5 m wide leaves leaf A 0.92 m: door-width.
    expect(carcassFeasibility('STORAGE_CORNER', { ...payload, params: { ...params, width: { min: 1.0, max: 1.5 } } }, STORAGE_LINE)).toMatchObject({ reason: 'door-width' });
    // No declared legDepth: envelope.
    expect(carcassFeasibility('STORAGE_CORNER', { ...payload, options: {} }, STORAGE_LINE)).toMatchObject({ reason: 'envelope' });
  });
});

describe('corner: golden Part lists', () => {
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
  const cases: [string, StorageInterior, Parameters<typeof over>[0]][] = [
    ['doors flat', CORNER_PRESET.door, {}],
    ['doors shaker', CORNER_PRESET.door, { options: { frontStyle: 'shaker' } }],
    ['open', CORNER_PRESET.open, {}],
    ['doors flat, top box 400, leg 700 on 1.2 x 1.2', CORNER_PRESET.door, { size: { width: 1.2, height: 2.7, depth: 1.2 }, options: { topBox: 400, legDepth: 700 } }],
  ];
  it('the corner preset in four variants', async () => {
    const text = cases
      .map(([label, interior, more]) => {
        const layout = storageLayout('STORAGE_CORNER', interior, over(more));
        expect(layout.issues, label).toEqual([]);
        return [`## ${label}`, ...layout.parts.map(line)].join('\n');
      })
      .join('\n\n');
    await expect(`${text}\n`).toMatchFileSnapshot('./__golden__/storage-corner.txt');
  });
});

describe('corner: phone budgets (§10)', () => {
  it.each(['door', 'open'] as const)('%s: closed <= 600 triangles, static interior <= 1400', (kind) => {
    for (const frontStyle of ['flat', 'shaker', 'cane'] as const) {
      const input = storageInput('STORAGE_CORNER', CORNER_PRESET[kind], over({ options: { frontStyle } }));
      const layout = carcassLayout(input);
      expect(meshTriangles(partsToMeshData(layout.parts, closedStorageFilter(input.interior!))), `${kind} ${frontStyle} closed`).toBeLessThanOrEqual(600);
      expect(meshTriangles(partsToMeshData(layout.parts, (p) => p.visible && p.group === undefined)), `${kind} ${frontStyle} static`).toBeLessThanOrEqual(1400);
    }
  });
});

describe('property: corner parts stay inside the envelope and do not overlap', () => {
  const randomInterior = (r: () => number, front: 'OPEN' | 'DOOR'): StorageInterior => {
    const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
    return {
      bays: Array.from({ length: 2 }, () => {
        const count = int(1, 3);
        const rest = int(0, count - 1);
        return {
          zones: Array.from({ length: count }, (_, zi): StorageZone => {
            const kind = (['SHELVES', 'HANG'] as const)[int(0, 1)]!;
            const n = kind === 'SHELVES' ? int(0, 4) : undefined;
            const min = zoneMinUnits(kind, n ?? 0, 180) / 10;
            const max = zoneMaxUnits(kind, n ?? 0);
            const h = Math.min(Math.ceil(min) + int(0, 400), max === null ? 3000 : max / 10);
            return { kind, ...(n === undefined ? {} : { n }), front, ...(zi === rest ? {} : { h }) };
          }),
        };
      }),
    };
  };
  it('for any corner that resolves and builds (seeded, 800 cases)', () => {
    const r = rng(0x09c2);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    let built = 0;
    const roles = new Set<string>();
    for (let n = 0; n < 800; n++) {
      const size = { width: pick([0.9, 1.0, 1.1, 1.2]), height: pick([1.8, 2.2, 2.4, 2.7]), depth: pick([0.9, 1.0, 1.1, 1.2]) };
      const options = { legDepth: pick([350, 450, 580, 700]), frontStyle: pick(['flat', 'shaker', 'cane']), topBox: pick([0, 300, 400]) };
      const interior = randomInterior(r, pick(['OPEN', 'DOOR'] as const));
      const resolved = resolveStorageInteriorOf(storagePayload(), 'STORAGE_CORNER', STORAGE_LINE, { ...size, options, interior });
      if (!resolved.ok) continue;
      const input: CarcassInput = { moduleType: 'STORAGE_CORNER', ...size, options, line: STORAGE_LINE, handle: pick(['bar', 'knob', 'gola'] as const), inRun: r() < 0.3, interior: resolved.interior };
      const layout = carcassLayout(input);
      if (layout.issues.length) continue;
      built += 1;
      const env = carcassEnvelope({ moduleType: 'STORAGE_CORNER', ...size, line: STORAGE_LINE });
      const keys = new Set<string>();
      for (const p of layout.parts) {
        roles.add(p.role);
        expect(keys.has(p.key), `case ${n}: duplicate key ${p.key}`).toBe(false);
        keys.add(p.key);
        extent(p).forEach(([lo, hi], i) => {
          expect(lo, `case ${n} ${p.key}`).toBeGreaterThanOrEqual(env.min[i]!);
          // Handles stand proud of the leaf: in front (Z) of leg A, and in front (X) of leg B.
          expect(hi, `case ${n} ${p.key}`).toBeLessThanOrEqual(env.max[i]! + (p.kind === 'HARDWARE' && i !== 1 ? 350 : 0));
        });
        expect(p.sizeMm.every((v) => v > 0 && v % 2 === 0)).toBe(true);
      }
      for (let i = 0; i < layout.parts.length; i++)
        for (let j = i + 1; j < layout.parts.length; j++)
          if (overlaps(layout.parts[i]!, layout.parts[j]!)) throw new Error(`case ${n}: ${layout.parts[i]!.key} overlaps ${layout.parts[j]!.key}`);
      for (const g of new Set(layout.parts.flatMap((p) => (p.group ? [p.group] : [])))) {
        const members = layout.parts.filter((p) => p.group === g);
        expect(members.some((p) => p.role === 'DOOR')).toBe(true);
        expect(new Set(members.map((p) => JSON.stringify(p.motion))).size).toBe(1);
        expect(g).toMatch(/^(door|top)-b[12]-\d+$/);
      }
    }
    expect(built).toBeGreaterThan(80);
    for (const name of ['SIDE', 'SHELF', 'HANGING_RAIL', 'DOOR', 'HANDLE', 'DIVIDER', 'BACK']) expect(roles.has(name), name).toBe(true);
  });
});
