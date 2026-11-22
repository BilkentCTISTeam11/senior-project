/**
 * CV3-09e §4.10 — `storageFill`: determinism, containment (inside the zone's clear box, no Part intersection, nothing in drawer
 * zones), caps, `decor`, and the group budget.
 */
import { describe, expect, it } from 'vitest';
import { type StorageInterior } from '@keyif/scene-schema';
import { carcassLayout, type Part } from '../carcass/parts';
import { type CarcassInput } from '../carcass/partFormat';
import { FILL_CAPS, fillExtent, storageFill, type FillInstance } from './fill';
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
    if (zone.z.kind === 'HANG' && i.kind !== 'GARMENT') bad.push(`${tag}: a box on a rail`);
    if (zone.z.kind === 'SHELVES' && i.kind !== 'BOX') bad.push(`${tag}: a garment on a shelf`);
    if (box[1]![0] < oy + zone.z.y0 || box[1]![1] > oy + zone.z.y1) bad.push(`${tag}: outside the zone height ${box[1]}`);
    for (const p of layout.parts) if (p.kind === 'PANEL' || p.role === 'HANGING_RAIL') if (overlap(box, extent(p))) bad.push(`${tag}: overlaps ${p.key}`);
    if (!Number.isInteger(i.sizeMm[0] / 2) || !Number.isInteger(i.sizeMm[1] / 2) || !Number.isInteger(i.sizeMm[2] / 2) || !i.positionMm.every(Number.isInteger)) bad.push(`${tag}: not on the even integer grid`);
    if (i.tint < 0 || i.tint > 15 || !Number.isInteger(i.tint)) bad.push(`${tag}: tint`);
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
    expect(w.filter((i) => i.kind === 'BOX').every((i) => i.zone === 'b2z1')).toBe(true);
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
    expect(capped.filter((i) => i.kind === 'BOX')).toHaveLength(10);
    expect(capped.filter((i) => i.kind === 'GARMENT')).toHaveLength(3);
    // The capped list is the front of the full list for each kind (same order, later ones dropped).
    for (const kind of ['BOX', 'GARMENT'] as const) expect(capped.filter((i) => i.kind === kind)).toEqual(full.filter((i) => i.kind === kind).slice(0, capped.filter((i) => i.kind === kind).length));
    expect(full.filter((i) => i.kind === 'BOX').length).toBeLessThanOrEqual(FILL_CAPS.box);
  });
});
