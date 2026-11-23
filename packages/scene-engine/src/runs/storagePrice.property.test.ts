/**
 * CV3-09j review: property test over random storage modules. Every priced quantity traces back to the Part list of the module's
 * own plan (no part priced twice, none missed), and no line is negative, fractional or NaN.
 */
import { describe, expect, it } from 'vitest';
import {
  RENODA_REFERENCE_CARD_V1 as KITCHEN,
  RENODA_STORAGE_REFERENCE_CARD_V1 as CARD,
  tierRate,
  type PlacedItem,
  type StorageInterior,
} from '@keyif/scene-schema';
import { carcassOptionsOf } from '../carcass/options';
import { carcassParts } from '../carcass/parts';
import { moduleCarcassPlan } from '../carcass/plan';
import { STORAGE_CATALOG, storageMember } from '../storage/storageRuns.testkit';
import { referencePrice } from './referencePrice';

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCTS = ['wardrobe', 'wardrobe', 'bookcase', 'tv', 'sliding', 'sliding', 'corner', 'filler', 'endPanel'] as const;
const KINDS = ['SHELVES', 'HANG', 'DRAWERS'] as const;
const FRONTS = ['OPEN', 'DOOR', 'GLASS'] as const;

/** A random module inside its revision's declared sizes and option values (so most are priced, some refused by the plan). */
function randomItem(r: () => number, i: number): PlacedItem {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const product = pick(PRODUCTS);
  const payload = [...STORAGE_CATALOG.get(product)!.revisions.values()][0]! as unknown as {
    params: Record<'width' | 'height' | 'depth', { min: number; max: number }>;
    options?: Record<string, { values: readonly (string | number | boolean)[] } | unknown>;
    interior?: unknown;
  };
  const between = (k: 'width' | 'height' | 'depth') => Math.round((payload.params[k].min + r() * (payload.params[k].max - payload.params[k].min)) * 100) / 100;
  const size = { width: between('width'), height: between('height'), depth: between('depth') };
  const options: Record<string, string | number | boolean> = {};
  for (const [name, spec] of Object.entries(payload.options ?? {}))
    if (spec && typeof spec === 'object' && 'values' in spec && Array.isArray(spec.values) && r() < 0.7) options[name] = pick(spec.values);
  const bayCount = 1 + Math.floor(r() * Math.max(1, Math.min(3, Math.floor(size.width / 0.45))));
  const bays = Array.from({ length: product === 'corner' ? 2 : bayCount }, () => ({
    zones: Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
      const kind = pick(KINDS);
      return { kind, front: product === 'sliding' ? 'OPEN' : product === 'corner' ? pick(['OPEN', 'DOOR'] as const) : pick(FRONTS), ...(kind === 'HANG' ? {} : { n: 1 + Math.floor(r() * 3) }) };
    }),
  })) as StorageInterior['bays'];
  const withInterior = payload.interior !== undefined && r() < 0.8;
  return storageMember(`m${i}`, 'r', 0, product, size, { options, ...(withInterior ? { interior: { bays } } : {}) });
}

describe('storage price: every priced quantity traces to the Part list (property, 400 random modules)', () => {
  it('no negative, fractional or NaN line; counts and lengths match the parts; front area never exceeds the elevation', () => {
    const r = rng(0x09_1a);
    let priced = 0;
    for (let i = 0; i < 400; i++) {
      const item = randomItem(r, i);
      const entry = STORAGE_CATALOG.get(item.productId)!;
      const price = referencePrice({ items: [item] }, STORAGE_CATALOG, [], KITCHEN, CARD);
      const plan = moduleCarcassPlan(entry, item.productId, item.config!);
      const line = price.lines.find((l) => l.itemId === item.id);
      expect(Boolean(line), `${i} ${item.productId}: priced iff the plan accepts it`).toBe(Boolean(plan));
      for (const v of [price.low, price.mid, price.high]) expect(Number.isInteger(v)).toBe(true);
      if (!line || !plan) continue;
      priced++;
      const p = line.parts!;
      const ctx = `${i} ${item.productId} ${JSON.stringify(item.config)}`;
      for (const [k, v] of Object.entries(p)) expect(Number.isInteger(v) && v >= 0, `${ctx} ${k}=${v}`).toBe(true);
      expect(line.kurus).toBe(Object.values(p).reduce((s, v) => s + v, 0));
      const parts = carcassParts(plan.input);
      const has = (role: string) => parts.some((x) => x.role === role);
      const type = entry.moduleType;
      if (type === 'STORAGE_FILLER' || type === 'STORAGE_END_PANEL') continue;

      // Drawers: one per drawer (the motion group of its box; an internal drawer is priced once, by the drawer line).
      const drawerCount = new Set(parts.filter((x) => x.role === 'DRAWER_BOX').map((x) => x.group ?? x.key)).size;
      expect(p.drawers, ctx).toBe(CARD.drawerKurus * drawerCount);
      // Sliding panels: one per panel group.
      expect(p.sliding, ctx).toBe(CARD.slidingPerPanelKurus * new Set(parts.filter((x) => x.role === 'SLIDING_PANEL').map((x) => x.group ?? x.key)).size);
      expect(p.track! > 0, ctx).toBe(has('TRACK'));
      expect(p.shelves! > 0, ctx).toBe(has('SHELF'));
      expect(p.rails! > 0, ctx).toBe(has('HANGING_RAIL'));
      // Piece handles: the HANDLE parts, the sliding grips excluded.
      const handle = tierRate(CARD.tiers.handle, entry.lineOptions.handle.find((o) => o.id === plan.config.handle)?.tier);
      if (handle.unit === 'piece') expect(p.handles, ctx).toBe(handle.rateKurus * parts.filter((x) => x.role === 'HANDLE' && !x.key.startsWith('grip-')).length);
      // Front area: anything on the front is priced, and the priced area is at most the elevation W x H (no double count).
      const anyFront = parts.some((x) => ['DOOR', 'DRAWER_FRONT', 'SLIDING_PANEL', 'GLASS_PANE', 'MIRROR'].includes(x.role));
      expect(p.fronts! + p.glass! + p.mirror! > 0 || !anyFront || p.drawers! > 0, ctx).toBe(true);
      const finish = tierRate(CARD.tiers.frontFinish, entry.lineOptions.frontFinish.find((o) => o.id === plan.config.frontFinish)?.tier).perM2Kurus;
      const style = Math.round((finish * CARD.frontStyleBp[carcassOptionsOf(plan.config.options).frontStyle]) / 10_000);
      const areaM2 = p.fronts! / style + p.glass! / CARD.glassPerM2Kurus + p.mirror! / CARD.mirrorPerM2Kurus;
      expect(areaM2, ctx).toBeLessThanOrEqual(plan.config.width * plan.config.height * 1.001 + 0.001);
    }
    expect(priced).toBeGreaterThan(100);
  });
});
