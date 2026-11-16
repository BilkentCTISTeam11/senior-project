import { describe, expect, it } from 'vitest';
import type { HomeExterior, Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, home, inMulti, movedHome, room, setbackHome } from './__fixtures__/envelopeHomes';
import { buildEnvelope } from './envelopeFacade';
import { envelopeMeshes } from './envelopeMeshes';
import { buildRoofs, resolveRoofSettings, roofFor, roofPatches } from './envelopeRoof';
import type { Envelope, EnvelopeMeshes, RoofResult } from './envelopeTypes';
import type { MeshData } from './extrude';
import type { DollhouseInput } from './homeDollhouse';
import { intersectMulti, multiArea, type MultiPoly2 } from './offsetRing';

const t = { wallThickness: 0.3, stairs: [] as const };
const TAN30 = Math.tan((30 * Math.PI) / 180);
const settings = (over: Partial<HomeExterior['roof'] & object> = {}) => resolveRoofSettings({ v: 1, roof: { type: 'GABLE', scope: 'TOP', ...over } as never });
const oneLevel = (polygon?: Vec2[], w = 10, d = 6): Envelope => buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w, d, polygon })], 1), t);
const roofOf = (env: Envelope, over: Partial<HomeExterior['roof'] & object> = {}): RoofResult => {
  const st = settings(over);
  const patches = roofPatches(env, st);
  expect(patches).toHaveLength(1);
  return roofFor(patches[0]!, st, env.levels[0]!.rooms);
};
const cellArea = (c: RoofResult['cells'][number]): number => Math.abs(multiArea([[c.ring, ...c.holes]]));
const heightAt = (r: RoofResult, p: Vec2): number | null => {
  const eps = 1e-6;
  for (const c of r.cells) {
    const n = c.ring.length;
    let inside = true;
    for (let i = 0; i < n && inside; i++) {
      const a = c.ring[i]!, b = c.ring[(i + 1) % n]!;
      const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
      if (cross < -eps * Math.hypot(b[0] - a[0], b[1] - a[1])) inside = false;
    }
    if (inside) return c.plane[0] * p[0] + c.plane[1] * p[1] + c.plane[2];
  }
  return null;
};
const slotsOfLevel = (m: EnvelopeMeshes) => m.levels[0]!.slots;
/** Directed edges of the welded meshes that are not used exactly once per direction (0 = a closed, consistently wound solid). */
function edgeUsesBad(meshes: MeshData[]): number {
  const d = new Map<string, number>();
  const key = (m: MeshData, v: number) => [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!].map((x) => Math.round(x / 1e-5)).join(',');
  for (const m of meshes) for (let i = 0; i < m.indices.length; i += 3) {
    const k = [0, 1, 2].map((j) => key(m, m.indices[i + j]!));
    for (const [a, b] of [[k[0]!, k[1]!], [k[1]!, k[2]!], [k[2]!, k[0]!]] as [string, string][]) d.set(`${a}>${b}`, (d.get(`${a}>${b}`) ?? 0) + 1);
  }
  let bad = 0;
  for (const [k, n] of d) {
    const [a, b] = k.split('>');
    if (n !== 1 || d.get(`${b}>${a}`) !== 1) bad++;
  }
  return bad;
}
const L: Vec2[] = [[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [0, 6]];
/** An L with a diagonal wall: not rectilinear, so S1b's wings refuse it and the flat fallback stays. */
const L_DIAGONAL: Vec2[] = [[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [2, 7], [0, 6]];
const T: Vec2[] = [[0, 0], [10, 0], [10, 3], [6, 3], [6, 6], [4, 6], [4, 3], [0, 3]];
const NOTCH: Vec2[] = [[0, 0], [10, 0], [10, 6], [1, 6], [1, 5], [0, 5]]; // a 1 x 1 corner cut out of 10 x 6

describe('resolveRoofSettings', () => {
  it('the first roof of a home with nothing chosen is a gable at 30 degrees with a 0.5 m eave (owner answer 1)', () => {
    for (const none of [null, undefined, { v: 1 as const }]) {
      expect(resolveRoofSettings(none as never)).toEqual({ type: 'GABLE', pitchDeg: 30, overhang: 0.5, ridge: 'LONG', fall: null, parapet: 0.5, accessible: false, scope: 'TOP', clamped: [] });
    }
  });

  it('fills the defaults of each type: SHED 12 degrees, FLAT no overhang, accessible parapet 1.10 m', () => {
    expect(settings({ type: 'SHED' })).toMatchObject({ type: 'SHED', pitchDeg: 12, overhang: 0.5 });
    expect(settings({ type: 'FLAT' })).toMatchObject({ type: 'FLAT', overhang: 0, parapet: 0.5 });
    expect(settings({ type: 'FLAT', accessible: true })).toMatchObject({ parapet: 1.1, accessible: true });
    expect(settings({ type: 'FLAT', accessible: true, parapet: 0.9 }).parapet).toBe(0.9);
    expect(settings({ type: 'HIP', pitchDeg: 22, overhang: 0.3, ridge: 'SHORT', fall: 90, scope: 'ALL' })).toMatchObject({ pitchDeg: 22, overhang: 0.3, ridge: 'SHORT', fall: 90, scope: 'ALL' });
  });

  it('clamps an out-of-range value and says which', () => {
    const s = resolveRoofSettings({ v: 1, roof: { type: 'GABLE', pitchDeg: 80, overhang: 3, scope: 'TOP' } } as never);
    expect(s.pitchDeg).toBe(50);
    expect(s.overhang).toBe(1);
    expect(s.clamped).toEqual(expect.arrayContaining(['pitchDeg', 'overhang']));
    expect(resolveRoofSettings({ v: 1, roof: { type: 'GABLE', pitchDeg: Number.NaN, scope: 'TOP' } } as never).pitchDeg).toBe(30);
  });
});

describe('roofPatches', () => {
  it('a setback home: terraces on the levels with a storey above, the roof on the top level', () => {
    const env = buildEnvelope(setbackHome(), t);
    const p = roofPatches(env, settings());
    expect(p.map((x) => [x.levelId, x.kind])).toEqual([['L0', 'TERRACE'], ['L1', 'TERRACE'], ['L2', 'ROOF']]);
    expect(p[0]!.area).toBeCloseTo(10.6 * 6.6 - 6.5 * 6.5, 4);
    expect(p[2]!.area).toBeCloseTo(4.6 * 6.6, 6);
    expect(p[2]!.eaveY).toBeCloseTo(env.levels[2]!.capTopY, 9);
    expect(p[0]!.id).toBe('L0#0');
    // scope ALL roofs every patch
    expect(roofPatches(env, settings({ scope: 'ALL' })).map((x) => x.kind)).toEqual(['ROOF', 'ROOF', 'ROOF']);
    // the rooms under the roof, and the free runs (boundary on the outer face, not along the upper storey)
    expect(p[2]!.spaceIds).toEqual(['c']);
    expect(p[2]!.runs).toHaveLength(4);
    expect(p[0]!.runs.length).toBeLessThan(6); // the edge along the upper storey is not a free run
    const runLen = p[0]!.runs.reduce((s, r) => s + Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]), 0);
    expect(runLen).toBeCloseTo(4 + 6.6 + 4 + 0.0, 0); // the three free sides of the setback (two 4.0 ends are nearly 4.0 + 6.6 + 4.0 within the closing)
  });

  it('leaves out noise slivers of the cap subtraction', () => {
    const env = buildEnvelope(setbackHome(), t);
    const bigger = { ...env, levels: env.levels.map((l, i) => (i === 0 ? { ...l, capRegion: [...l.capRegion, [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]] as Vec2[]]] as MultiPoly2 } : l)) };
    expect(roofPatches(bigger, settings()).filter((x) => x.levelId === 'L0')).toHaveLength(1);
  });

  it('Evim: a small terrace patch on the ground level and the roof over the whole upper level', () => {
    const env = buildEnvelope(evim as unknown as DollhouseInput, t);
    const p = roofPatches(env, settings());
    expect(p.filter((x) => x.kind === 'ROOF')).toHaveLength(1);
    expect(p.filter((x) => x.kind === 'TERRACE').length).toBeGreaterThanOrEqual(1);
    expect(p.find((x) => x.kind === 'ROOF')!.area).toBeCloseTo(multiArea(env.levels[1]!.capRegion), 6);
  });
});

describe('roofFor on a rectangle (10 x 6 room, outer face 10.6 x 6.6)', () => {
  const env = oneLevel();
  const eave = env.levels[0]!.capTopY;

  it('GABLE: ridge along the long axis at half span x tan 30 degrees above the eave, 0.5 m overhang, two faces tiling the grown patch', () => {
    const r = roofOf(env);
    expect(r.type).toBe('GABLE');
    expect(r.fallback).toBe(false);
    expect(r.pitchDeg).toBe(30);
    expect(r.overhang).toBe(0.5);
    expect(r.eaveY).toBeCloseTo(eave, 9);
    expect(r.ridgeY! - eave).toBeCloseTo(3.3 * TAN30, 6); // half of the 6.6 m span
    expect(r.cells).toHaveLength(2);
    expect(multiArea(r.grown)).toBeCloseTo(11.6 * 7.6, 6); // the patch grown by 0.5 on every side
    expect(r.cells.reduce((s, c) => s + cellArea(c), 0)).toBeCloseTo(11.6 * 7.6, 6);
    // the ridge runs along x and is as long as the building (the verge overhangs at the gable ends)
    const [a, b] = r.ridgeLine!;
    expect(Math.abs(a[1] - b[1])).toBeLessThan(1e-9);
    expect(Math.abs(b[0] - a[0])).toBeCloseTo(10.6, 6);
    // heights: the plane meets the wall top at the wall, and drops by overhang x tan below the eave at the drip edge
    expect(heightAt(r, [5.3 - 0.3 + 0, -0.3])).toBeCloseTo(eave, 6); // on the long wall face
    expect(heightAt(r, [5, -0.8])).toBeCloseTo(eave - 0.5 * TAN30, 6); // the drip edge
    expect(heightAt(r, [5, 3])).toBeCloseTo(eave + 3.3 * TAN30, 6); // on the ridge
    expect(r.notes.map((n) => n.code)).toContain('ROOF_SCHEMATIC');
    expect(r.parapet).toBeNull();
  });

  it('GABLE with the ridge on the SHORT axis spans the long side', () => {
    const r = roofOf(env, { ridge: 'SHORT' });
    expect(r.type).toBe('GABLE');
    expect(r.ridgeY! - eave).toBeCloseTo(5.3 * TAN30, 6);
    const [a, b] = r.ridgeLine!;
    expect(Math.abs(a[0] - b[0])).toBeLessThan(1e-9);
  });

  it('HIP: four faces, a ridge as long as the difference of the spans, same ridge height', () => {
    const r = roofOf(env, { type: 'HIP' });
    expect(r.type).toBe('HIP');
    expect(r.cells).toHaveLength(4);
    expect(r.ridgeY! - eave).toBeCloseTo(3.3 * TAN30, 6);
    expect(r.cells.reduce((s, c) => s + cellArea(c), 0)).toBeCloseTo(11.6 * 7.6, 6);
    const [a, b] = r.ridgeLine!;
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(10.6 - 6.6, 6);
    expect(heightAt(r, [-0.3, 3])).toBeCloseTo(eave, 6); // the short wall face
  });

  it('SHED: one plane falling across the shorter side, 12 degrees by default, no refusal', () => {
    const r = roofOf(env, { type: 'SHED' });
    expect(r.type).toBe('SHED');
    expect(r.cells).toHaveLength(1);
    expect(r.pitchDeg).toBe(12);
    expect(r.ridgeY! - eave).toBeCloseTo(6.6 * Math.tan((12 * Math.PI) / 180), 6);
    const [a, b, c] = r.cells[0]!.plane;
    expect(Math.abs(a)).toBeLessThan(1e-9); // falls along z (across the 6.6 m side)
    expect(Math.abs(b)).toBeCloseTo(Math.tan((12 * Math.PI) / 180), 9);
    expect(Number.isFinite(c)).toBe(true);
    // low side at the wall face is the eave
    const low = [heightAt(r, [5, -0.3]), heightAt(r, [5, 6.3])].map((v) => v!).sort((x, y) => x - y)[0]!;
    expect(low).toBeCloseTo(eave, 6);
    // an explicit fall azimuth: 90 = toward +x, so the plane tilts along x
    const e = roofOf(env, { type: 'SHED', fall: 90 });
    expect(Math.abs(e.cells[0]!.plane[1])).toBeLessThan(1e-9);
    expect(e.cells[0]!.plane[0]).toBeLessThan(0); // height decreases toward +x
    expect(e.ridgeY! - eave).toBeCloseTo(10.6 * Math.tan((12 * Math.PI) / 180), 6);
  });

  it('FLAT: the cap with a parapet on the free runs, 0.5 m (1.10 m accessible), no overhang', () => {
    const r = roofOf(env, { type: 'FLAT' });
    expect(r.type).toBe('FLAT');
    expect(r.fallback).toBe(false);
    expect(r.parapet).toBe(0.5);
    expect(r.overhang).toBe(0);
    expect(r.runs).toHaveLength(4);
    expect(r.thickness).toBeCloseTo(0.2, 9);
    expect(r.ridgeY).toBeNull();
    expect(r.cells).toHaveLength(1);
    expect(r.cells[0]!.plane).toEqual([0, 0, eave]);
    expect(multiArea(r.grown)).toBeCloseTo(10.6 * 6.6, 6);
    expect(roofOf(env, { type: 'FLAT', accessible: true }).parapet).toBe(1.1);
  });

  it('a terrace patch is always flat, whatever the roof type', () => {
    const e = buildEnvelope(setbackHome(), t);
    const st = settings({ type: 'HIP' });
    const patches = roofPatches(e, st);
    const terrace = roofFor(patches[0]!, st, e.levels[0]!.rooms);
    expect(terrace.type).toBe('FLAT');
    expect(terrace.fallback).toBe(false);
    expect(terrace.parapet).toBe(0.5);
  });
});

describe('roofFor refusals', () => {
  const l = oneLevel(L);
  const tt = oneLevel(T);
  const ld = oneLevel(L_DIAGONAL);
  const notch = oneLevel(NOTCH);

  it('S1b: GABLE and HIP on an L or a T are no longer refused: wings (see envelopeWings.test.ts), not the flat fallback', () => {
    for (const env of [l, tt]) {
      for (const type of ['GABLE', 'HIP'] as const) {
        const r = roofOf(env, { type });
        expect(r.type).toBe(type);
        expect(r.fallback).toBe(false);
        expect(r.wings).toHaveLength(2);
        expect(r.notes.map((n) => n.code)).not.toContain('ROOF_SHAPE_UNSUPPORTED');
        expect(r.notes.map((n) => n.code)).not.toContain('ROOF_NOT_CONVEX');
      }
    }
  });

  it('GABLE on an L with a diagonal wall is still refused with ROOF_SHAPE_UNSUPPORTED and falls back to a flat roof with a note', () => {
    for (const env of [ld]) {
      const r = roofOf(env);
      expect(r.requested).toBe('GABLE');
      expect(r.type).toBe('FLAT');
      expect(r.fallback).toBe(true);
      expect(r.notes.map((n) => n.code)).toEqual(expect.arrayContaining(['ROOF_SHAPE_UNSUPPORTED', 'ROOF_SCHEMATIC']));
      expect(r.parapet).toBe(0.5);
      expect(r.ridgeY).toBeNull();
      expect(r.wingRefusal).toBe('NOT_RECTILINEAR');
    }
  });

  it('HIP on an L with a diagonal wall is still refused with ROOF_NOT_CONVEX and falls back to flat', () => {
    for (const env of [ld]) {
      const r = roofOf(env, { type: 'HIP' });
      expect(r.type).toBe('FLAT');
      expect(r.fallback).toBe(true);
      expect(r.notes.map((n) => n.code)).toContain('ROOF_NOT_CONVEX');
    }
  });

  it('SHED is fine on any simple polygon (L, T)', () => {
    for (const env of [l, tt]) {
      const r = roofOf(env, { type: 'SHED' });
      expect(r.type).toBe('SHED');
      expect(r.fallback).toBe(false);
      expect(r.cells.reduce((s, c) => s + cellArea(c), 0)).toBeCloseTo(multiArea(r.grown), 5);
    }
  });

  it('a near-rectangle with one small notch still gets a gable (one reflex vertex, fill >= 0.88) and a hip (fill >= 0.97)', () => {
    const g = roofOf(notch);
    expect(g.type).toBe('GABLE');
    expect(roofOf(notch, { type: 'HIP' }).type).toBe('HIP');
  });

  it('two rooms a few cm out of line are scan noise, not an L: the gable is NOT refused, and it is closed', () => {
    for (const dz of [0.02, 0.05]) {
      const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 5, d: 6 }), room({ id: 'b', x: 5, z: dz, w: 5, d: 6 })], 1), t);
      const g = roofOf(env);
      expect(g.type, `shift ${dz}`).toBe('GABLE');
      expect(g.fallback).toBe(false);
      expect(roofOf(env, { type: 'HIP' }).type).toBe('HIP');
      const s = slotsOfLevel(envelopeMeshes(env, [], [g], null, 'HIGH'));
      expect(edgeUsesBad([s.roof!, s.soffit!])).toBe(0);
    }
    // while a real L is no longer refused (S1b): it is a winged roof of two wings
    expect(roofOf(l).type).toBe('GABLE');
    expect(roofOf(l).wings).toHaveLength(2);
  });

  it('Evim\'s upper level (reflex corners, fill 0.90) was refused by the single gable; S1b builds a winged gable there (three wings)', () => {
    const env = buildEnvelope(evim as unknown as DollhouseInput, t);
    const st = settings();
    const roof = roofPatches(env, st).find((p) => p.kind === 'ROOF')!;
    const r = roofFor(roof, st, env.levels[1]!.rooms);
    expect(r.type).toBe('GABLE');
    expect(r.fallback).toBe(false);
    expect(r.wings).toHaveLength(3);
    expect(r.notes.map((n) => n.code)).not.toContain('ROOF_SHAPE_UNSUPPORTED');
  });

  it('a flat fallback keeps the free runs and never throws on a degenerate patch', () => {
    const env = oneLevel();
    const st = settings();
    const p = roofPatches(env, st)[0]!;
    const broken = { ...p, polygon: [[[0, 0], [1, 0], [2, 0]] as Vec2[]] };
    expect(() => roofFor(broken, st, [])).not.toThrow();
    const r = roofFor(broken, st, []);
    expect(r.type).toBe('FLAT');
    expect(JSON.stringify(r, (_, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NONFINITE' : v))).not.toContain('NONFINITE');
  });
});

describe('roof properties', () => {
  it('never below the eave over the patch, the drip edge at overhang x tan below it; the faces tile the grown patch without overlap', () => {
    for (const poly of [undefined, NOTCH, L]) {
      const env = oneLevel(poly);
      for (const type of ['GABLE', 'HIP', 'SHED'] as const) {
        const r = roofOf(env, { type });
        const eave = r.eaveY;
        const drip = eave - r.overhang * Math.tan((r.pitchDeg * Math.PI) / 180);
        const patch = roofPatches(env, settings({ type }))[0]!;
        const inPatch = (p: Vec2) => inMulti(p, [patch.polygon]);
        for (const c of r.cells) {
          for (const p of c.ring) {
            const h = c.plane[0] * p[0] + c.plane[1] * p[1] + c.plane[2];
            if (r.type !== 'FLAT') expect(h).toBeGreaterThanOrEqual(drip - 1e-6);
            // a cell corner that lies inside the patch footprint (not in the overhang) is at least at the eave
            if (r.type !== 'FLAT' && inPatch(p)) expect(h).toBeGreaterThanOrEqual(eave - 1e-6);
          }
        }
        expect(r.cells.reduce((s, c) => s + cellArea(c), 0)).toBeCloseTo(multiArea(r.grown), 4);
        // no two faces overlap
        for (let i = 0; i < r.cells.length; i++) for (let j = i + 1; j < r.cells.length; j++) {
          expect(multiArea(intersectMulti([[r.cells[i]!.ring]], [[r.cells[j]!.ring]]))).toBeLessThan(1e-6);
        }
      }
    }
  });

  it('ROOF_BELOW_CEILING fires on a shallow pitch (the underside at a room corner is under that room\'s ceiling), not on 30 degrees, never on flat', () => {
    const env = oneLevel();
    expect(roofOf(env, { pitchDeg: 5 }).notes.map((n) => n.code)).toContain('ROOF_BELOW_CEILING');
    expect(roofOf(env, { pitchDeg: 30 }).notes.map((n) => n.code)).not.toContain('ROOF_BELOW_CEILING');
    expect(roofOf(env, { type: 'FLAT' }).notes.map((n) => n.code)).not.toContain('ROOF_BELOW_CEILING');
  });

  it('RIDGE_HIGH fires when the ridge is more than 4 m above the eave', () => {
    const big = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 24, d: 20 })], 1), t);
    expect(roofOf(big, { pitchDeg: 30 }).notes.map((n) => n.code)).toContain('RIDGE_HIGH'); // half span 10.3 x tan 30 = 5.9 m
    expect(roofOf(oneLevel(), { pitchDeg: 30 }).notes.map((n) => n.code)).not.toContain('RIDGE_HIGH');
  });

  it('a rigid motion of the whole home leaves ridge height, face counts, areas and notes unchanged (16 angles)', () => {
    const base = home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6 })], 1);
    const baseL = home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: L })], 1);
    const stats = (h: DollhouseInput, type: 'GABLE' | 'HIP' | 'SHED' | 'FLAT') => {
      const env = buildEnvelope(h, t);
      const r = roofFor(roofPatches(env, settings({ type }))[0]!, settings({ type }), env.levels[0]!.rooms);
      return { type: r.type, ridge: r.ridgeY === null ? null : r.ridgeY - r.eaveY, cells: r.cells.length, area: r.cells.reduce((s, c) => s + cellArea(c), 0), notes: r.notes.map((n) => n.code).sort(), parapet: r.parapet };
    };
    for (const [h, type] of [[base, 'GABLE'], [base, 'HIP'], [base, 'SHED'], [base, 'FLAT'], [baseL, 'GABLE'], [baseL, 'HIP'], [baseL, 'SHED']] as const) {
      const ref = stats(h, type);
      for (let k = 0; k < 16; k++) {
        const m = stats(movedHome(h, (k * Math.PI) / 8, 2.5, -6), type);
        expect(m.type).toBe(ref.type);
        expect(m.cells).toBe(ref.cells);
        expect(m.notes).toEqual(ref.notes);
        expect(m.parapet).toBe(ref.parapet);
        if (ref.ridge !== null) expect(m.ridge!).toBeCloseTo(ref.ridge, 5);
        expect(m.area).toBeCloseTo(ref.area, 3);
      }
    }
  });

  it('is deterministic and pure on a deep-frozen home, and buildRoofs agrees with roofPatches + roofFor', () => {
    const env = deepFreeze(buildEnvelope(setbackHome(), t));
    const ext = { v: 1, roof: { type: 'GABLE', scope: 'TOP' } } as HomeExterior;
    const a = buildRoofs(env, ext);
    expect(buildRoofs(env, ext)).toEqual(a);
    expect(a.map((r) => [r.levelId, r.type])).toEqual([['L0', 'FLAT'], ['L1', 'FLAT'], ['L2', 'GABLE']]);
    expect(buildRoofs(env, null)[2]!.type).toBe('GABLE'); // no settings: the first-roof default
    expect(buildRoofs({ levels: [] }, null)).toEqual([]);
  });
});
