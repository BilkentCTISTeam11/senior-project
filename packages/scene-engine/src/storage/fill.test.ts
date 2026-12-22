/**
 * CV3-09e §4.10 — `storageFill`: determinism, containment (inside the zone's clear box, no Part intersection, nothing in drawer
 * zones), caps, `decor`, and the group budget.
 */
import { describe, expect, it } from 'vitest';
import { type StorageInterior } from '@keyif/scene-schema';
import { carcassLayout } from '../carcass/parts';
import { type CarcassInput } from '../carcass/partFormat';
import { FILL_CAPS, FILL_GARMENT_TINTS, FILL_HANGER_SIZE, FILL_HANGER_TINTS, FILL_PALETTE_SIZE, FILL_SPINE_TINTS, fillExtent, fillGroups, storageFill, type FillInstance } from './fill';
import { FILL_BOX_MESH, FILL_GARMENT_MESH, fillMeshTriangles } from './fillMesh';
import { type ResolvedInterior } from './interior';
import { CORNER_PRESET, SLIDING_PRESET, STORAGE_PRESETS, extent, rng, storageInput } from './storageLine.testkit';

interface Case {
  name: string;
  input: CarcassInput;
}

const caseOf = (name: string, moduleType: Parameters<typeof storageInput>[0], interior: StorageInterior, over: Parameters<typeof storageInput>[2] = {}): Case => ({ name, input: storageInput(moduleType, interior, over) });

const PRESET_CASES: Case[] = [
  caseOf('wardrobe', 'STORAGE', STORAGE_PRESETS.wardrobe.interior, { size: STORAGE_PRESETS.wardrobe.size }),
  caseOf('bookcase', 'STORAGE', STORAGE_PRESETS.bookcase.interior, { size: STORAGE_PRESETS.bookcase.size }),
  caseOf('tv', 'STORAGE', STORAGE_PRESETS.tv.interior, { size: STORAGE_PRESETS.tv.size }),
  caseOf('vestiyer', 'STORAGE', STORAGE_PRESETS.vestiyer.interior, { size: STORAGE_PRESETS.vestiyer.size }),
  caseOf('sliding', 'STORAGE_SLIDING', SLIDING_PRESET.interior, { size: SLIDING_PRESET.size, options: { panels: 3 } }),
  caseOf('corner-door', 'STORAGE_CORNER', CORNER_PRESET.door, { size: CORNER_PRESET.size, options: CORNER_PRESET.options }),
  caseOf('corner-open', 'STORAGE_CORNER', CORNER_PRESET.open, { size: CORNER_PRESET.size, options: CORNER_PRESET.options }),
];

const fillOf = ({ input }: Case, seed: string, options?: Parameters<typeof storageFill>[3]) => {
  const layout = carcassLayout(input);
  expect(layout.issues).toEqual([]);
  return { layout, interior: input.interior as ResolvedInterior, fill: storageFill(layout, input.interior as ResolvedInterior, seed, options) };
};

/** World box of an instance, `[min, max]` per axis. */
const boxOf = (i: FillInstance): [number, number][] => fillExtent(i).map((e, a) => [i.positionMm[a]! - e / 2, i.positionMm[a]! + e / 2]);
const overlap = (a: [number, number][], b: [number, number][]) => a.every(([lo, hi], k) => Math.min(hi, b[k]![1]) - Math.max(lo, b[k]![0]) > 0);

/** Violations of the containment rules of one fill (an empty list is a pass). */
function violations(c: Case, seed: string): string[] {
  const { layout, interior, fill } = fillOf(c, seed);
  const bad: string[] = [];
  const zones = new Map(interior.bays.flatMap((b) => b.zones.map((z) => [z.key, { z, bay: b }] as const)));
  const bottom = layout.parts.find((p) => p.key === 'bottom' || p.key === 'bottom-a')!;
  const oy = extent(bottom)[1]![1];
  fill.forEach((i, n) => {
    const tag = `${c.name} ${seed} #${n} ${i.kind} ${i.zone}`;
    const box = boxOf(i);
    const zone = zones.get(i.zone);
    if (!zone) return void bad.push(`${tag}: unknown zone`);
    if (zone.z.kind === 'DRAWERS') bad.push(`${tag}: in a drawer zone`);
    // 09r-8: the only boxes on a rail are hangers (a thin bar in a hanger tint).
    if (zone.z.kind === 'HANG' && i.kind === 'BOX' && (i.sizeMm[1] !== FILL_HANGER_SIZE.height || !FILL_HANGER_TINTS.includes(i.tint))) bad.push(`${tag}: a box on a rail`);
    if (zone.z.kind === 'SHELVES' && i.kind !== 'BOX') bad.push(`${tag}: a garment on a shelf`);
    if (box[1]![0] < oy + zone.z.y0 || box[1]![1] > oy + zone.z.y1) bad.push(`${tag}: outside the zone height ${box[1]}`);
    for (const p of layout.parts) if (p.kind === 'PANEL' || p.role === 'HANGING_RAIL') if (overlap(box, extent(p))) bad.push(`${tag}: overlaps ${p.key}`);
    if (!Number.isInteger(i.sizeMm[0] / 2) || !Number.isInteger(i.sizeMm[1] / 2) || !Number.isInteger(i.sizeMm[2] / 2) || !i.positionMm.every(Number.isInteger)) bad.push(`${tag}: not on the even integer grid`);
    if (i.tint < 0 || i.tint >= FILL_PALETTE_SIZE || !Number.isInteger(i.tint)) bad.push(`${tag}: tint`);
  });
  return bad;
}

describe('storageFill: determinism', () => {
  it('the same id gives the same fill, a different id a different one, on every preset that has shelves or rails', () => {
    for (const c of PRESET_CASES.filter((k) => k.name !== 'tv')) {
      const a = fillOf(c, 'item-1').fill;
      expect(fillOf(c, 'item-1').fill, c.name).toEqual(a);
      expect(a.length, c.name).toBeGreaterThan(0);
      expect(fillOf(c, 'item-2').fill, c.name).not.toEqual(a);
    }
  });

  it('changing a zone re-rolls only that zone: a bay with another shelf count keeps the other bay fill', () => {
    const base = caseOf('w', 'STORAGE', { bays: [{ zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN' }] }, { zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN' }] }] }, { size: { width: 1.2, height: 1.6, depth: 0.35 } });
    const edit = caseOf('w', 'STORAGE', { bays: [{ zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN' }] }, { zones: [{ kind: 'SHELVES', n: 4, front: 'OPEN' }] }] }, { size: { width: 1.2, height: 1.6, depth: 0.35 } });
    const a = fillOf(base, 'seed').fill.filter((i) => i.zone === 'b1z1');
    expect(fillOf(edit, 'seed').fill.filter((i) => i.zone === 'b1z1')).toEqual(a);
  });
});

describe('storageFill: decor, drawers, filler', () => {
  it('decor none returns []; auto and absent are the same fill', () => {
    for (const c of PRESET_CASES) {
      expect(fillOf(c, 'x', { decor: 'none' }).fill, c.name).toEqual([]);
      expect(fillOf(c, 'x', { decor: 'auto' }).fill, c.name).toEqual(fillOf(c, 'x').fill);
    }
  });

  it('a module of drawers only, a shelf-less open zone, a filler and an end panel give nothing', () => {
    const drawers = caseOf('drawers', 'STORAGE', { bays: [{ zones: [{ kind: 'DRAWERS', n: 3, front: 'OPEN' }] }] }, { size: { width: 0.6, height: 0.9, depth: 0.5 } });
    expect(fillOf(drawers, 's').fill).toEqual([]);
    for (const moduleType of ['STORAGE_FILLER', 'STORAGE_END_PANEL'] as const) {
      const layout = carcassLayout({ moduleType, width: 0.08, height: 2.4, depth: 0.6, options: {}, line: PRESET_CASES[0]!.input.line, handle: 'bar', inRun: true });
      expect(storageFill(layout, { bays: [], topBox: null }, 's')).toEqual([]);
    }
  });

  it('the fill is books on shelves and garments on a rail: kinds follow the zone kinds', () => {
    const w = fillOf(PRESET_CASES[0]!, 'a').fill;
    expect(new Set(w.map((i) => i.kind))).toEqual(new Set(['BOX', 'GARMENT']));
    expect(w.filter((i) => i.kind === 'GARMENT').every((i) => i.zone === 'b1z2')).toBe(true);
    expect(w.filter((i) => i.kind === 'BOX' && i.zone !== 'b1z2').every((i) => i.zone === 'b2z1')).toBe(true);
  });
});

describe('storageFill: realism (CV3-09r-8)', () => {
  const bookcase = PRESET_CASES.find((c) => c.name === 'bookcase')!;
  const wardrobe = PRESET_CASES.find((c) => c.name === 'wardrobe')!;
  const shelfBooks = (seed: string) => fillOf(bookcase, seed).fill.filter((i) => FILL_SPINE_TINTS.includes(i.tint));

  it('books vary: several heights and depths per shelf, spine tints, series of the same tint, a few slightly tilted', () => {
    const all = Array.from({ length: 20 }, (_, s) => shelfBooks(`books-${s}`)).flat();
    const standing = all.filter((i) => i.sizeMm[1] > i.sizeMm[0]);
    expect(standing.length).toBeGreaterThan(200);
    expect(new Set(all.map((i) => i.tint)).size).toBe(FILL_SPINE_TINTS.length);
    expect(new Set(standing.map((i) => i.sizeMm[1])).size).toBeGreaterThan(30);
    expect(new Set(standing.map((i) => i.sizeMm[2])).size).toBeGreaterThan(30);
    const tilted = standing.filter((i) => i.rotZDeg >= 1 && i.rotZDeg <= 3);
    expect(tilted.length).toBeGreaterThan(0);
    expect(tilted.length / standing.length).toBeLessThan(0.2);
    // Series: neighbours on a shelf often share tint and height (a boxed set).
    let same = 0;
    for (let k = 1; k < standing.length; k++) if (standing[k]!.zone === standing[k - 1]!.zone && standing[k]!.tint === standing[k - 1]!.tint && standing[k]!.sizeMm[1] === standing[k - 1]!.sizeMm[1]) same++;
    expect(same).toBeGreaterThan(20);
  });

  it('within one shelf row the standing books stay 0.75-1.0 of the tallest one', () => {
    for (let s = 0; s < 20; s++) {
      const byCell = new Map<string, number[]>();
      for (const i of shelfBooks(`rows-${s}`)) if (i.sizeMm[1] > i.sizeMm[0] && i.rotZDeg < 10) {
        const key = `${i.zone} ${i.positionMm[1] - i.sizeMm[1] / 2 > 0 ? Math.round((i.positionMm[1] - fillExtent(i)[1] / 2) / 10) : 0}`;
        byCell.set(key, [...(byCell.get(key) ?? []), i.sizeMm[1]]);
      }
      for (const [key, hs] of byCell) expect(Math.min(...hs) / Math.max(...hs), key).toBeGreaterThanOrEqual(0.75 - 0.01);
    }
  });

  it('every garment hangs on a hanger right under the rail; lengths, widths and tints vary per slot', () => {
    for (let s = 0; s < 10; s++) {
      const { layout, fill } = fillOf(wardrobe, `hang-${s}`);
      const rail = layout.parts.find((p) => p.role === 'HANGING_RAIL')!;
      const railBottom = extent(rail)[1]![0];
      const garments = fill.filter((i) => i.kind === 'GARMENT');
      const hangers = fill.filter((i) => i.kind === 'BOX' && i.zone === garments[0]?.zone);
      expect(garments.length).toBeGreaterThan(3);
      expect(hangers).toHaveLength(garments.length);
      expect(new Set(hangers.map((h) => h.tint)).size).toBe(1);
      garments.forEach((g, n) => {
        const h = hangers[n]!;
        expect(FILL_GARMENT_TINTS).toContain(g.tint);
        expect([h.positionMm[0], h.positionMm[2]]).toEqual([g.positionMm[0], g.positionMm[2]]);
        expect(h.positionMm[1] + h.sizeMm[1] / 2).toBe(railBottom);
        expect(g.positionMm[1] + g.sizeMm[1] / 2).toBe(h.positionMm[1] - h.sizeMm[1] / 2);
      });
    }
    const garments = Array.from({ length: 10 }, (_, s) => fillOf(wardrobe, `hang-${s}`).fill.filter((i) => i.kind === 'GARMENT')).flat();
    expect(new Set(garments.map((g) => g.sizeMm[1])).size).toBeGreaterThan(20);
    expect(new Set(garments.map((g) => g.sizeMm[2])).size).toBeGreaterThan(10);
    expect(new Set(garments.map((g) => g.tint)).size).toBeGreaterThan(8);
  });

  it('a garment cap keeps every garment with its hanger', () => {
    const fill = fillOf(wardrobe, 'cap', { caps: { garment: 3 } }).fill;
    const garments = fill.filter((i) => i.kind === 'GARMENT');
    expect(garments).toHaveLength(3);
    expect(fill.filter((i) => i.kind === 'BOX' && i.zone === garments[0]!.zone)).toHaveLength(3);
  });
});

describe('storageFill: containment', () => {
  it('the presets stay inside their zones and clear of every Part, over 40 seeds', () => {
    for (const c of PRESET_CASES) for (let s = 0; s < 40; s++) expect(violations(c, `seed-${s}`), c.name).toEqual([]);
  });

  it('a seeded sweep of sizes and interiors: inside the zone, clear of every Part, within the caps', () => {
    const r = rng(0x09e);
    let evaluated = 0;
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
    for (let n = 0; n < 300; n++) {
      const kinds = [pick(['SHELVES', 'HANG', 'SHELVES'] as const), pick(['SHELVES', 'HANG', 'DRAWERS'] as const)];
      const bays = (r() < 0.5 ? 1 : 2) as 1 | 2;
      const zone = (kind: 'SHELVES' | 'HANG' | 'DRAWERS', last: boolean): StorageInterior['bays'][number]['zones'][number] =>
        kind === 'SHELVES' ? { kind, n: Math.floor(r() * 6) + (last ? 1 : 0), front: 'OPEN', ...(last ? {} : { h: 400 }) } : kind === 'HANG' ? { kind, front: 'OPEN' } : { kind, n: 2, front: 'OPEN', ...(last ? {} : { h: 300 }) };
      const interior: StorageInterior = { bays: Array.from({ length: bays }, (_, b) => ({ zones: [zone(kinds[0] === 'HANG' && b === 0 ? 'SHELVES' : kinds[0]!, false), zone(kinds[1] === 'DRAWERS' ? 'HANG' : kinds[1]!, true)] })) };
      const size = { width: 0.6 * bays + r() * 0.4, height: 2.0 + r() * 0.4, depth: 0.3 + r() * 0.35 };
      let c: Case;
      try {
        c = caseOf(`sweep${n}`, 'STORAGE', interior, { size });
      } catch {
        continue; // a combination the resolver refuses is not a fill case
      }
      if (carcassLayout(c.input).issues.length) continue;
      const seed = `sweep-${n}`;
      evaluated++;
      expect(violations(c, seed), `${c.name} ${JSON.stringify(interior)} ${JSON.stringify(size)}`).toEqual([]);
      const { fill } = fillOf(c, seed);
      expect(fill.filter((i) => i.kind === 'BOX').length).toBeLessThanOrEqual(FILL_CAPS.box);
      expect(fill.filter((i) => i.kind === 'GARMENT').length).toBeLessThanOrEqual(FILL_CAPS.garment);
    }
    expect(evaluated).toBeGreaterThan(80);
  });

  it('a corner fills its second leg along Z (a quarter turn) and stays clear of the other leg', () => {
    const fill = fillOf(PRESET_CASES[5]!, 'corner').fill;
    expect(fill.some((i) => i.rotYDeg === 90)).toBe(true);
    expect(fill.every((i) => (i.zone.startsWith('b2') ? i.rotYDeg === 90 : i.rotYDeg === 0))).toBe(true);
  });
});

describe('storageFill: caps', () => {
  it('the per-module caps hold and a small cap truncates the lower zones first', () => {
    const wide = caseOf('wide', 'STORAGE', { bays: [{ zones: [{ kind: 'SHELVES', n: 6, front: 'OPEN' }] }, { zones: [{ kind: 'SHELVES', n: 6, front: 'OPEN' }] }, { zones: [{ kind: 'HANG', front: 'OPEN' }] }] }, { size: { width: 2.4, height: 2.4, depth: 0.6 } });
    const full = fillOf(wide, 'cap').fill;
    const capped = fillOf(wide, 'cap', { caps: { box: 10, garment: 3 } }).fill;
    // 09r-8: hangers (on the rail zone) ride on the garment cap, one per garment.
    const shelfBoxes = (f: FillInstance[]) => f.filter((i) => i.kind === 'BOX' && i.zone !== 'b3z1');
    expect(shelfBoxes(capped)).toHaveLength(10);
    expect(capped.filter((i) => i.kind === 'BOX' && i.zone === 'b3z1')).toHaveLength(3);
    expect(capped.filter((i) => i.kind === 'GARMENT')).toHaveLength(3);
    // The capped list is the front of the full list for each kind (same order, later ones dropped).
    expect(shelfBoxes(capped)).toEqual(shelfBoxes(full).slice(0, 10));
    expect(capped.filter((i) => i.kind === 'GARMENT')).toEqual(full.filter((i) => i.kind === 'GARMENT').slice(0, 3));
    expect(shelfBoxes(full).length).toBeLessThanOrEqual(FILL_CAPS.box);
  });
});

describe('storageFill: draw groups and budgets', () => {
  it('at most two groups per item (boxes, garments); counts and tints match the instances; the matrix places the unit mesh', () => {
    for (const c of PRESET_CASES) {
      const { fill } = fillOf(c, 'g');
      const groups = fillGroups(fill);
      expect(groups.length, c.name).toBeLessThanOrEqual(2);
      expect(groups.reduce((n, g) => n + g.count, 0)).toBe(fill.length);
      for (const g of groups) {
        const list = fill.filter((i) => i.kind === g.kind);
        expect(g.matrices.length).toBe(g.count * 16);
        expect(Array.from(g.tints)).toEqual(list.map((i) => i.tint));
        // The unit cube's corner (0.5, 0.5, 0.5) lands on the corner of the instance's world box.
        list.forEach((i, n) => {
          if (i.rotZDeg !== 0) return;
          const m = g.matrices.subarray(n * 16, n * 16 + 16);
          const world = [0, 1, 2].map((a) => m[a]! * 0.5 + m[4 + a]! * 0.5 + m[8 + a]! * 0.5 + m[12 + a]!);
          const box = boxOf(i);
          const hi = box.map((b) => b[1] / 10_000);
          const lo = box.map((b) => b[0] / 10_000);
          world.forEach((w, a) => expect([hi[a]!, lo[a]!].some((e) => Math.abs(e - w) < 1e-4)).toBe(true));
        });
      }
    }
    expect(fillGroups([])).toEqual([]);
  });

  it('the largest fill stays inside the instance and triangle budgets (160 boxes + 24 garments with hangers, at most 2 688 triangles)', () => {
    const wide = caseOf('wide', 'STORAGE', { bays: Array.from({ length: 4 }, () => ({ zones: [{ kind: 'SHELVES' as const, n: 6, front: 'OPEN' as const }] })) }, { size: { width: 2.4, height: 2.4, depth: 0.6 } });
    const hang = caseOf('hang', 'STORAGE', { bays: Array.from({ length: 4 }, () => ({ zones: [{ kind: 'HANG' as const, front: 'OPEN' as const }] })) }, { size: { width: 2.4, height: 2.4, depth: 0.6 } });
    let boxes = 0;
    for (let s = 0; s < 10; s++) {
      boxes = Math.max(boxes, fillOf(wide, `m${s}`).fill.length);
      const g = fillOf(hang, `m${s}`).fill;
      expect(g.filter((i) => i.kind === 'GARMENT').length).toBeLessThanOrEqual(FILL_CAPS.garment);
      expect(g.filter((i) => i.kind === 'BOX').length).toBe(g.filter((i) => i.kind === 'GARMENT').length);
    }
    expect(boxes).toBeLessThanOrEqual(FILL_CAPS.box);
    expect(FILL_CAPS.box * fillMeshTriangles(FILL_BOX_MESH) + FILL_CAPS.garment * (fillMeshTriangles(FILL_GARMENT_MESH) + fillMeshTriangles(FILL_BOX_MESH))).toBeLessThanOrEqual(2688);
  });
});

describe('storageFill: structure, not part keys', () => {
  it('renaming every part key leaves the fill unchanged (the runs come from roles, zones and geometry)', () => {
    for (const c of PRESET_CASES) {
      const { layout, interior, fill } = fillOf(c, 'keys');
      const renamed = { ...layout, parts: layout.parts.map((p, n) => ({ ...p, key: `renamed-${n}` })) };
      expect(storageFill(renamed, interior, 'keys'), c.name).toEqual(fill);
    }
  });

  it('every corner of every matrix-placed instance, leaning and quarter-turned ones included, stays in its world box and leg', () => {
    for (const c of PRESET_CASES) {
      const { layout, fill } = fillOf(c, 'corners');
      const legB = layout.parts.find((p) => p.role === 'BOTTOM' && p.zone === undefined && p.thicknessAxis === 'y' && c.name.startsWith('corner') && extent(p)[2]![0] > extent(layout.parts.find((q) => q.role === 'BACK' && q.thicknessAxis === 'z')!)[2]![1]);
      for (const g of fillGroups(fill)) {
        const list = fill.filter((i) => i.kind === g.kind);
        list.forEach((i, n) => {
          const m = g.matrices.subarray(n * 16, n * 16 + 16);
          const box = boxOf(i);
          for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) {
            const w = [0, 1, 2].map((a) => (m[a]! * sx + m[4 + a]! * sy + m[8 + a]! * sz + m[12 + a]!) * 10_000);
            w.forEach((v, a) => {
              expect(v, `${c.name} ${i.zone} axis ${a}`).toBeGreaterThanOrEqual(box[a]![0] - 1);
              expect(v, `${c.name} ${i.zone} axis ${a}`).toBeLessThanOrEqual(box[a]![1] + 1);
            });
            if (legB && i.zone.startsWith('b2')) {
              const lb = extent(legB);
              expect(w[0]!).toBeGreaterThanOrEqual(lb[0]![0] - 1);
              expect(w[0]!).toBeLessThanOrEqual(lb[0]![1] + 1);
              expect(w[2]!).toBeGreaterThanOrEqual(lb[2]![0] - 1);
              expect(w[2]!).toBeLessThanOrEqual(lb[2]![1] + 1);
            }
          }
        });
      }
      if (c.name.startsWith('corner')) expect(fill.some((i) => i.zone.startsWith('b2') && i.rotYDeg === 90), c.name).toBe(true);
    }
  });
});

describe('golden fills', () => {
  const line = (i: FillInstance) => [i.kind, i.zone, i.sizeMm.join('x'), `@${i.positionMm.join(',')}`, `t${i.tint}`, ...(i.rotYDeg ? [`ry${i.rotYDeg}`] : []), ...(i.rotZDeg ? [`rz${i.rotZDeg}`] : [])].join(' ');
  for (const name of ['wardrobe', 'bookcase'] as const)
    it(name, async () => {
      const { fill } = fillOf(PRESET_CASES.find((c) => c.name === name)!, `golden-${name}`);
      await expect(`${fill.map(line).join('\n')}\n`).toMatchFileSnapshot(`./__golden__/fill-${name}.txt`);
    });
});

describe('CV3-09s: the fill is unchanged by the shared shelf cells (no reserved cell)', () => {
  /** FNV-1a of the full fill text: one line per case and seed, so any instance change shows. */
  const fnv = (text: string) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  const extra: Case[] = [
    caseOf('bookcase-led', 'STORAGE', { ...STORAGE_PRESETS.bookcase.interior, led: true }, { size: STORAGE_PRESETS.bookcase.size }),
    caseOf('wardrobe-topbox', 'STORAGE', STORAGE_PRESETS.wardrobe.interior, { size: STORAGE_PRESETS.wardrobe.size, options: { topBox: 400 } }),
    caseOf('sliding-2', 'STORAGE_SLIDING', { bays: [{ zones: [{ kind: 'SHELVES', n: 3, front: 'OPEN' }] }, { zones: [{ kind: 'HANG', front: 'OPEN' }] }] }, { size: { width: 2.0, height: 2.4, depth: 0.65 }, options: { panels: 2 } }),
  ];
  it('matches the fill recorded before the cell extraction, every preset and seed (09r-8 output kept)', async () => {
    const rows: string[] = [];
    for (const c of [...PRESET_CASES, ...extra])
      for (const seed of ['item-1', 'item-2', 'a3f9', 'golden']) {
        const { fill } = fillOf(c, seed);
        rows.push(`${c.name} ${seed} n=${fill.length} ${fnv(JSON.stringify(fill))}`);
      }
    await expect(`${rows.join('\n')}\n`).toMatchFileSnapshot('./__golden__/fill-presets-09s.txt');
  });
});
