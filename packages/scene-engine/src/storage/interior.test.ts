/** CV3-09b1 §4.2 — `resolveInterior`, `fitInterior` and the storage clear box. */
import { describe, expect, it } from 'vitest';
import { STORAGE_INTERIOR_MAX_BYTES, STORAGE_ZONES_TOTAL_MAX, type ConfigStorageInteriorDeclaration, type StorageInterior, type StorageZone } from '@keyif/scene-schema';
import { fitInterior, mmToUnits, resolveInterior, storageClearOf, type ResolveInteriorInput } from './interior';
import { STORAGE_DECLARED } from './storageLine.testkit';
import { zoneMaxUnits, zoneMinUnits } from './constants';

const PT = 180; // 18 mm in units
const declared: ConfigStorageInteriorDeclaration = STORAGE_DECLARED;
const hang = (extra: Partial<StorageZone> = {}): StorageZone => ({ kind: 'HANG', front: 'DOOR', ...extra });
const shelves = (n: number, extra: Partial<StorageZone> = {}): StorageZone => ({ kind: 'SHELVES', n, front: 'DOOR', ...extra });
const drawers = (n: number, extra: Partial<StorageZone> = {}): StorageZone => ({ kind: 'DRAWERS', n, front: 'OPEN', ...extra });

/** A 1.2 m × 2.2 m wardrobe: 1164 mm between the sides, 2.2 − 0.1 plinth − 2 × 18 mm between the panels. */
const base = (over: Partial<ResolveInteriorInput> = {}): ResolveInteriorInput => ({
  moduleType: 'STORAGE',
  declared,
  interior: undefined,
  clearW: 11_640,
  clearH: 21_000 - 2 * PT - 1000 + 1000, // 2.1 m clear between the panels' inner faces (units)
  panelT: PT,
  ...over,
});
const reasons = (input: ResolveInteriorInput) => {
  const r = resolveInterior(input);
  return r.ok ? [] : r.issues.map((i) => (i.part ? `${i.reason}@${i.part}` : i.reason));
};
const ok = (input: ResolveInteriorInput) => {
  const r = resolveInterior(input);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.interior;
};

describe('storageClearOf', () => {
  it('takes the sides, plinth, bottom and top panel (and a top box with its divider) out of the envelope, in units', () => {
    const line = { panelT: 0.018, plinthH: 0.1 };
    expect(storageClearOf({ width: 1.2, height: 2.4 }, line)).toEqual({ clearW: 11_640, clearH: 24_000 - 1000 - 360, topBox: 0, panelT: 180 });
    expect(storageClearOf({ width: 1.2, height: 2.4 }, line, 400)).toMatchObject({ clearH: 24_000 - 1000 - 360 - 4000 - 180, topBox: 4000 });
  });
});

describe('resolveInterior: bays', () => {
  it('uses the revision default when the config has no interior, one bay taking the whole width', () => {
    const interior = ok(base());
    expect(interior.bays).toHaveLength(1);
    expect(interior.bays[0]).toMatchObject({ index: 1, x0: 0, x1: 11_640, hinge: 'L' });
    expect(interior.bays[0]!.zones).toEqual([{ key: 'b1z1', kind: 'HANG', front: 'DOOR', n: 0, y0: 0, y1: 20_640 }]);
    expect(interior.topBox).toBeNull();
  });

  it('free bays share what the fixed bays and the dividers leave; the last takes the remainder (even units, tiling exactly)', () => {
    const interior = ok(base({ interior: { bays: [{ w: 400, zones: [hang()] }, { zones: [hang()] }, { zones: [hang()] }] } }));
    const [a, b, c] = interior.bays;
    expect(a).toMatchObject({ x0: 0, x1: 4000 });
    // (11 640 − 2 × 180 − 4 000) / 2 = 3 640 each.
    expect([b!.x0, b!.x1, c!.x0, c!.x1]).toEqual([4180, 7820, 8000, 11_640]);
    expect(c!.x1).toBe(11_640);
  });

  it('an odd share keeps every width even: the last free bay takes the extra unit', () => {
    // Free total 13 362 − 5 000 − 2 × 180 = 8 002 over two bays: 4 000 and 4 002.
    const interior = ok(base({ clearW: 13_362, interior: { bays: [{ w: 500, zones: [hang()] }, { zones: [hang()] }, { zones: [hang()] }] } }));
    expect(interior.bays.map((b) => b.x1 - b.x0)).toEqual([5000, 4000, 4002]);
    expect(interior.bays.at(-1)!.x1).toBe(13_362);
  });

  it('refuses a bay count outside the declared range, and none free, and a fixed width outside the declared range', () => {
    expect(reasons(base({ interior: { bays: Array.from({ length: 5 }, () => ({ zones: [hang()] })) } }))).toContain('interior-shape');
    expect(reasons(base({ interior: { bays: [{ w: 600, zones: [hang()] }] } }))).toEqual(['interior-shape']);
    expect(reasons(base({ interior: { bays: [{ w: 250, zones: [hang()] }, { zones: [hang()] }] } }))).toEqual(['interior-shape']);
    expect(reasons(base({ interior: { bays: [{ w: 1100, zones: [hang()] }, { zones: [hang()] }] } }))).toEqual(['interior-shape']);
  });

  it('refuses when the fixed bays leave nothing, or a share below the declared minimum', () => {
    expect(reasons(base({ interior: { bays: [{ w: 1000, zones: [hang()] }, { w: 1000, zones: [hang()] }, { zones: [hang()] }] } }))).toEqual(['interior-shape']);
    // 4 bays of 291 mm each would be below the 300 mm minimum.
    expect(reasons(base({ interior: { bays: Array.from({ length: 4 }, () => ({ zones: [hang()] })) }, clearW: 11_640 - 3000 }))).toEqual(['interior-shape']);
  });

  it('keeps the hinge side of a bay', () => {
    expect(ok(base({ interior: { bays: [{ hinge: 'R', zones: [hang()] }] } })).bays[0]!.hinge).toBe('R');
  });
});

describe('resolveInterior: zones', () => {
  const bay = (zones: StorageZone[]): StorageInterior => ({ bays: [{ zones }] });

  it('stacks zones bottom to top with a divider between, the remainder zone taking the rest', () => {
    const interior = ok(base({ interior: bay([drawers(3, { h: 450 }), hang(), shelves(2, { h: 600 })]) }));
    const zones = interior.bays[0]!.zones;
    // clearH 20 640; two dividers; 4 500 and 6 000 fixed → 20 640 − 360 − 10 500 = 9 780.
    expect(zones.map((z) => [z.key, z.y0, z.y1])).toEqual([['b1z1', 0, 4500], ['b1z2', 4680, 14_460], ['b1z3', 14_640, 20_640]]);
    expect(zones.at(-1)!.y1).toBe(base().clearH);
  });

  it('integer mm convert exactly to units (1 mm = 10 units), whatever the clear size', () => {
    expect(mmToUnits(1234)).toBe(12_340);
    const interior = ok(base({ clearH: 20_642, interior: bay([hang({ h: 1001 }), shelves(1)]) }));
    expect(interior.bays[0]!.zones[0]!.y1 - interior.bays[0]!.zones[0]!.y0).toBe(10_010);
    expect(interior.bays[0]!.zones[1]!.y1).toBe(20_642);
  });

  it('refuses zero or two remainder zones, and more zones than the declared maximum', () => {
    expect(reasons(base({ interior: bay([hang({ h: 800 }), shelves(1, { h: 600 })]) }))).toContain('interior-shape@b1');
    expect(reasons(base({ interior: bay([hang(), shelves(1)]) }))).toContain('interior-shape@b1');
    expect(reasons(base({ interior: bay([shelves(1, { h: 300 }), shelves(1, { h: 300 }), shelves(1, { h: 300 }), shelves(1, { h: 300 }), shelves(1)]) }))).toContain('interior-shape@b1');
  });

  it('refuses a kind or a front the revision does not offer', () => {
    const narrow = { ...declared, zoneKinds: ['SHELVES'], fronts: ['OPEN', 'DOOR'] } as ConfigStorageInteriorDeclaration;
    expect(reasons(base({ declared: narrow, interior: bay([hang()]) }))).toEqual(['zone-kind@b1z1']);
    expect(reasons(base({ declared: narrow, interior: bay([shelves(1, { front: 'GLASS' })]) }))).toEqual(['zone-front@b1z1']);
  });

  it('refuses a missing or out-of-range count: shelves 0..8, drawers 1..5, none on a rail', () => {
    expect(reasons(base({ interior: bay([{ kind: 'SHELVES', front: 'OPEN' }]) }))).toEqual(['zone-count@b1z1']);
    expect(reasons(base({ interior: bay([drawers(0, { h: 300 }), hang()]) }))).toEqual(['zone-count@b1z1']);
    expect(reasons(base({ interior: bay([drawers(6, { h: 1000 }), hang()]) }))).toEqual(['zone-count@b1z1']);
    expect(reasons(base({ interior: bay([hang({ n: 1 })]) }))).toEqual(['zone-count@b1z1']);
    expect(reasons(base({ interior: bay([shelves(0)]) }))).toEqual([]);
  });

  it('enforces the minimum clear heights: shelves (n + 1) × 0.12 + n × panelT, rail 0.80, drawers n × 0.12', () => {
    expect(zoneMinUnits('SHELVES', 3, PT)).toBe(4 * 1200 + 3 * PT);
    expect(zoneMinUnits('HANG', 0, PT)).toBe(8000);
    expect(zoneMinUnits('DRAWERS', 4, PT)).toBe(4800);
    const at = (h: number, z: StorageZone) => reasons(base({ interior: bay([{ ...z, h }, hang()]) }));
    expect(at(533, shelves(3))).toEqual(['zone-height@b1z1']);
    expect(at(534, shelves(3))).toEqual([]);
    expect(at(799, hang())).toEqual(['zone-height@b1z1']);
    expect(at(800, hang())).toEqual([]);
    expect(at(479, drawers(4))).toEqual(['zone-height@b1z1']);
    expect(at(480, drawers(4))).toEqual([]);
  });

  it('bounds drawers from above, n × 0.32 m', () => {
    expect(zoneMaxUnits('DRAWERS', 2)).toBe(6400);
    expect(zoneMaxUnits('SHELVES', 2)).toBeNull();
    expect(reasons(base({ interior: bay([drawers(2, { h: 641 }), hang()]) }))).toEqual(['zone-height@b1z1']);
    expect(reasons(base({ interior: bay([drawers(2, { h: 640 }), hang()]) }))).toEqual([]);
  });

  it('refuses a remainder that is not positive or below its minimum', () => {
    expect(reasons(base({ clearH: 8000, interior: bay([hang({ h: 800 }), shelves(1)]) }))).toContain('zone-height@b1z2');
    expect(reasons(base({ clearH: 8000, interior: bay([hang({ h: 800 }), hang({ h: 800 }), shelves(1)]) }))).toContain('zone-height@b1z3');
  });

  it('a corner lays out one bay per leg, all fronts OPEN or all DOOR; a sliding module only OPEN', () => {
    const corner = (fronts: StorageZone['front'][]): ResolveInteriorInput =>
      base({ moduleType: 'STORAGE_CORNER', clearW: [9000, 8000], interior: { bays: fronts.map((front) => ({ zones: [hang({ front })] })) } });
    expect(ok(corner(['DOOR', 'DOOR'])).bays.map((b) => b.x1 - b.x0)).toEqual([9000, 8000]);
    expect(reasons(corner(['OPEN', 'DOOR']))).toEqual(['zone-front@b1z1', 'zone-front@b2z1']);
    expect(reasons(corner(['GLASS', 'GLASS']))).toEqual(['zone-front@b1z1', 'zone-front@b2z1']);
    expect(reasons({ ...corner(['DOOR']), interior: { bays: [{ zones: [hang()] }] } })).toEqual(['interior-shape']);
    expect(reasons(base({ moduleType: 'STORAGE_SLIDING', interior: { bays: [{ zones: [hang({ front: 'DOOR' })] }] } }))).toEqual(['zone-front@b1z1']);
    expect(reasons(base({ moduleType: 'STORAGE_SLIDING', interior: { bays: [{ zones: [hang({ front: 'OPEN' })] }] } }))).toEqual([]);
  });

  it('places the top box above the zones and one divider', () => {
    const interior = ok(base({ topBox: 4000 }));
    expect(interior.topBox).toEqual([20_640 + PT, 20_640 + PT + 4000]);
  });
});

describe('resolveInterior: size bound and module kinds (09a leftover)', () => {
  const wide = { ...declared, bays: { min: 1, max: 6 }, zonesMax: 8 } as ConfigStorageInteriorDeclaration;
  const bayOf = (zones: number): StorageInterior['bays'][number] => ({ zones: [...Array.from({ length: zones - 1 }, () => shelves(1, { h: 300 })), shelves(1)] });
  const six = (zones: number[]): StorageInterior => ({ bays: zones.map(bayOf) });
  const run = (interior: StorageInterior) => reasons(base({ declared: wide, interior, clearW: 20_000, clearH: 40_000 }));

  it('accepts exactly 24 zones and maps the 25th to interior-shape (STORAGE_ZONES_TOTAL_MAX)', () => {
    expect(STORAGE_ZONES_TOTAL_MAX).toBe(24);
    expect(run(six([4, 4, 4, 4, 4, 4]))).toEqual([]);
    expect(run(six([5, 4, 4, 4, 4, 4]))).toEqual(['interior-shape']);
  });

  it('maps the 1.5 kB serialised bound to interior-shape (an interior padded past it, as an unparsed client could send)', () => {
    const padded = { ...six([4, 4]), note: 'x'.repeat(STORAGE_INTERIOR_MAX_BYTES) } as unknown as StorageInterior;
    expect(run(padded)).toEqual(['interior-shape']);
  });

  it('a filler or an end panel carries no interior', () => {
    for (const moduleType of ['STORAGE_FILLER', 'STORAGE_END_PANEL'] as const) {
      expect(reasons(base({ moduleType, declared: undefined, interior: { bays: [{ zones: [hang()] }] } }))).toEqual(['interior-shape']);
      expect(ok(base({ moduleType, declared: undefined }))).toEqual({ bays: [], topBox: null });
    }
  });

  it('refuses a storage module with neither a config interior nor a declared default', () => {
    expect(reasons(base({ declared: undefined }))).toEqual(['interior-shape']);
  });
});

describe('fitInterior', () => {
  const interior: StorageInterior = { bays: [{ w: 400, zones: [drawers(3, { h: 450 }), hang()] }, { zones: [shelves(4, { h: 900 }), shelves(1)] }] };
  const from = { clearW: 11_640, clearH: 20_640 };

  it('scales fixed widths and heights proportionally to whole millimetres; unsized bays and zones are left to absorb the rest', () => {
    const fitted = fitInterior(interior, from, { clearW: 17_460, clearH: 25_800 }, declared);
    expect(fitted.bays[0]!.w).toBe(600);
    expect(fitted.bays[0]!.zones[0]!.h).toBe(563); // 450 × 1.25 = 562.5 rounds up
    expect(fitted.bays[1]!.w).toBeUndefined();
    expect(fitted.bays[1]!.zones[1]!.h).toBeUndefined();
    expect(Number.isInteger(fitted.bays[1]!.zones[0]!.h)).toBe(true);
  });

  it('keeps the LED option (CV3-09r-6)', () => {
    expect(fitInterior({ ...interior, led: true }, from, { clearW: 17_460, clearH: 25_800 }, declared).led).toBe(true);
    expect(fitInterior(interior, from, from, declared)).not.toHaveProperty('led');
  });

  it('is the identity for an unchanged size, and a round trip stays within rounding', () => {
    expect(fitInterior(interior, from, from, declared)).toEqual(interior);
    const there = fitInterior(interior, from, { clearW: 15_000, clearH: 24_000 }, declared);
    const back = fitInterior(there, { clearW: 15_000, clearH: 24_000 }, from, declared);
    expect(Math.abs(back.bays[0]!.w! - 400)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.bays[0]!.zones[0]!.h! - 450)).toBeLessThanOrEqual(1);
  });

  it('keeps fixed widths inside the declared bounds and the schema bounds', () => {
    const squeezed = fitInterior(interior, from, { clearW: 2000, clearH: 20_640 }, declared);
    expect(squeezed.bays[0]!.w).toBe(300);
    const stretched = fitInterior(interior, from, { clearW: 90_000, clearH: 500_000 }, declared);
    expect(stretched.bays[0]!.w).toBe(1500);
    // A three-drawer zone stops at 3 × 320 mm (its count's maximum), a shelf zone at the schema maximum.
    expect(stretched.bays[0]!.zones[0]!.h).toBe(960);
    expect(stretched.bays[1]!.zones[0]!.h).toBe(3000);
    expect(fitInterior(interior, from, { clearW: 1, clearH: 1 }, declared).bays[0]!.zones[0]!.h).toBe(360);
  });

  it('keeps a drawer zone within its count bounds, so a taller module stays resolvable (the vestiyer one-drawer zone)', () => {
    const one: StorageInterior = { bays: [{ zones: [drawers(1, { h: 300 }), hang(), shelves(1, { h: 400 })] }] };
    const fitted = fitInterior(one, { clearW: 8_640, clearH: 21_640 }, { clearW: 8_640, clearH: 25_640 }, declared);
    expect(fitted.bays[0]!.zones[0]!.h).toBe(320);
    expect(fitted.bays[0]!.zones[2]!.h).toBe(474);
  });

  it('does not touch the input', () => {
    const copy = JSON.stringify(interior);
    fitInterior(interior, from, { clearW: 15_000, clearH: 24_000 }, declared);
    expect(JSON.stringify(interior)).toBe(copy);
  });
});

// ───────────────────────────── property tests (seeded; fast-check is not a dependency) ─────────────────────────────

/** mulberry32, as in `areaSteps.fuzz.test.ts`: a failure reproduces from the seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Mostly valid shapes (so the accepted branch is exercised), with a share of random violations (counts, heights, widths). */
const randomInterior = (r: () => number): StorageInterior => {
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const sloppy = () => r() < 0.08;
  const bays = int(1, 4);
  const free = int(0, bays - 1);
  return {
    bays: Array.from({ length: bays }, (_, bi) => {
      const zoneCount = int(1, 3);
      const rest = int(0, zoneCount - 1);
      return {
        ...(bi === free ? {} : { w: sloppy() ? int(150, 1600) : int(320, 700) }),
        ...(r() < 0.3 ? { hinge: r() < 0.5 ? ('L' as const) : ('R' as const) } : {}),
        zones: Array.from({ length: zoneCount }, (_, zi): StorageZone => {
          const kind = (['SHELVES', 'HANG', 'DRAWERS'] as const)[int(0, 2)]!;
          const n = kind === 'SHELVES' ? int(0, sloppy() ? 10 : 4) : kind === 'DRAWERS' ? int(sloppy() ? 0 : 1, 4) : undefined;
          const minMm = zoneMinUnits(kind, n ?? 0, PT) / 10;
          return { kind, ...(n === undefined ? {} : { n }), front: (['OPEN', 'DOOR', 'GLASS'] as const)[int(0, 2)]!, ...(zi === rest ? {} : { h: Math.max(100, Math.ceil(minMm) + int(sloppy() ? -300 : 0, 300)) }) };
        }),
      };
    }),
  };
};

describe('resolveInterior / fitInterior properties', () => {
  it('an accepted interior tiles the clear width and every bay\'s clear height exactly, with unique keys and even integer spans', () => {
    const r = rng(0x09b1);
    let accepted = 0;
    for (let i = 0; i < 4000; i++) {
      const clearW = 2 * (6000 + Math.floor(r() * 9000));
      const clearH = 2 * (6000 + Math.floor(r() * 9000));
      const interior = randomInterior(r);
      const result = resolveInterior(base({ declared: { ...declared, bays: { min: 1, max: 6 }, zonesMax: 8 }, interior, clearW, clearH }));
      if (!result.ok) {
        expect(result.issues.length).toBeGreaterThan(0);
        continue;
      }
      accepted++;
      const bays = result.interior.bays;
      expect(bays[0]!.x0).toBe(0);
      expect(bays.at(-1)!.x1).toBe(clearW);
      bays.forEach((bay, bi) => {
        if (bi > 0) expect(bay.x0).toBe(bays[bi - 1]!.x1 + PT);
        expect(bay.x1 - bay.x0).toBeGreaterThanOrEqual(mmToUnits(300));
        expect((bay.x1 - bay.x0) % 2).toBe(0);
        expect(bay.zones[0]!.y0).toBe(0);
        expect(bay.zones.at(-1)!.y1).toBe(clearH);
        bay.zones.forEach((z, zi) => {
          if (zi > 0) expect(z.y0).toBe(bay.zones[zi - 1]!.y1 + PT);
          expect(Number.isInteger(z.y0) && Number.isInteger(z.y1)).toBe(true);
          expect(z.y1 - z.y0).toBeGreaterThanOrEqual(zoneMinUnits(z.kind, z.n, PT));
        });
      });
      const keys = bays.flatMap((b) => b.zones.map((z) => z.key));
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(accepted).toBeGreaterThan(300);
  });

  it('zone keys do not depend on the width', () => {
    const interior: StorageInterior = { bays: [{ w: 500, zones: [shelves(2, { h: 600 }), hang()] }, { zones: [drawers(3, { h: 400 }), shelves(1)] }] };
    const keys = (clearW: number) => ok(base({ interior, clearW })).bays.flatMap((b) => b.zones.map((z) => z.key));
    expect(keys(11_640)).toEqual(keys(16_000));
  });

  it('fitInterior either resolves at the new size or fails with an issue, and never leaves the declared bounds', () => {
    const r = rng(0xf17);
    const wide = { ...declared, bays: { min: 1, max: 6 }, zonesMax: 8 } as ConfigStorageInteriorDeclaration;
    let resolved = 0;
    for (let i = 0; i < 4000; i++) {
      const from = { clearW: 2 * (6000 + Math.floor(r() * 9000)), clearH: 2 * (6000 + Math.floor(r() * 9000)) };
      const to = { clearW: 2 * (6000 + Math.floor(r() * 9000)), clearH: 2 * (6000 + Math.floor(r() * 9000)) };
      const start = randomInterior(r);
      if (!resolveInterior(base({ declared: wide, interior: start, ...from })).ok) continue;
      const fitted = fitInterior(start, from, to, wide);
      for (const bay of fitted.bays) {
        if (bay.w !== undefined) expect(bay.w >= wide.bayWidth.min && bay.w <= wide.bayWidth.max).toBe(true);
        for (const z of bay.zones) if (z.h !== undefined) expect(Number.isInteger(z.h) && z.h >= 100 && z.h <= 3000).toBe(true);
      }
      expect(fitted.bays.length).toBe(start.bays.length);
      const result = resolveInterior(base({ declared: wide, interior: fitted, ...to }));
      if (result.ok) resolved++;
      else expect(result.issues.length).toBeGreaterThan(0);
    }
    expect(resolved).toBeGreaterThan(100);
  });
});
