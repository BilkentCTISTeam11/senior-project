import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, home, inMulti, movedHome, opening, room } from './__fixtures__/envelopeHomes';
import { balconies } from './envelopeBalconies';
import { buildEnvelope } from './envelopeFacade';
import type { BalconyModel } from './envelopeTypes';
import type { DollhouseInput } from './homeDollhouse';

const t = { wallThickness: 0.3, stairs: [] as const };
const slabContains = (b: BalconyModel, p: Vec2): boolean => inMulti(p, [[b.slab!]]);
const run = (input: DollhouseInput, o: Parameters<typeof balconies>[2] = {}, opts: Parameters<typeof buildEnvelope>[1] = t) => {
  const env = buildEnvelope(input, opts);
  return { env, list: balconies(input, env, { floorAboveGround: opts.floorAboveGround, ...o }) };
};

/** A 8 x 6 building on two levels; the upper room has a door on its south wall (wall 2: from (8,6) to (0,6)) opening onto the balcony. */
const door = (id = 'door') => opening(id, { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3, sillHeight: 0 }); // x from 5 to 4.1
const building = (extra: ReturnType<typeof room>[] = [], upperOpenings = [door()]) =>
  home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: upperOpenings }), ...extra], 2);
const outdoor = (o: Partial<Parameters<typeof room>[0]> & { id: string }) => room({ kind: 'OUTDOOR', roomType: 'OUTDOOR', ceiling: 2.4, ...({ levelId: 'L1', x: 2, z: 6, w: 3.6, d: 1.8 } as const), ...o });

describe('balconies', () => {
  it('an open cantilevered balcony: slab, depth, attached edge, free guard runs with the floor on their right, cantilever notes', () => {
    const { list } = run(building([outdoor({ id: 'b' })]));
    expect(list).toHaveLength(1);
    const b = list[0]!;
    expect(b.kind).toBe('OPEN');
    expect(b.support).toBe('CANTILEVER');
    expect(b.spaceId).toBe('b');
    expect(b.levelId).toBe('L1');
    expect(b.slabY).toBeCloseTo(2.8, 9);
    expect(b.slabThickness).toBe(0.15);
    expect(b.depth).toBeCloseTo(1.8, 6);
    expect(b.slab).toHaveLength(4);
    expect(b.edges.filter((e) => e.attached)).toHaveLength(1);
    expect(b.edges.filter((e) => !e.attached)).toHaveLength(3);
    expect(b.segmentIds).toHaveLength(1);
    expect(b.hint).toBeNull();
    // 1.80 m cantilever: a note, never an error, plus the structural-engineer remark
    expect(b.notes.map((n) => n.code)).toEqual(expect.arrayContaining(['CANTILEVER_DEPTH', 'STRUCTURAL_ENGINEER']));
    expect(b.notes.find((n) => n.code === 'CANTILEVER_DEPTH')!.value).toBeCloseTo(1.8, 6);
    // guard: 1.10 m, free runs only (1.8 + 3.6 + 1.8), each with the slab on its right
    expect(b.guard).toMatchObject({ style: 'SOLID', height: 1.1 });
    const len = b.guard!.runs.reduce((s, r) => s + r.slice(1).reduce((u, p, i) => u + Math.hypot(p[0] - r[i]![0], p[1] - r[i]![1]), 0), 0);
    expect(len).toBeCloseTo(1.8 + 3.6 + 1.8, 6);
    for (const r of b.guard!.runs) {
      for (let i = 0; i + 1 < r.length; i++) {
        const [p, q] = [r[i]!, r[i + 1]!];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const right: Vec2 = [(p[0] + q[0]) / 2 + ((q[1] - p[1]) / l) * 0.05, (p[1] + q[1]) / 2 - ((q[0] - p[0]) / l) * 0.05];
        expect(slabContains(b, right)).toBe(true);
      }
    }
    expect(run(building([outdoor({ id: 'b' })]), { guardStyle: 'RAILING' }).list[0]!.guard!.style).toBe('RAILING');
  });

  it('the door onto the balcony is a balcony door: no French guard for it', () => {
    const { env, list } = run(building([outdoor({ id: 'b' })]));
    const d = env.segments.flatMap((s) => s.openings).find((o) => o.openingId === 'door')!;
    expect(d.kind).toBe('BALCONY_DOOR');
    expect(d.opensOnto).toBe('OUTDOOR');
    expect(list.filter((x) => x.kind === 'FRENCH_GUARD')).toEqual([]);
  });

  it('the owner-sized balcony (3.1 x 3.6 m) is open, deeper than 1.50 m, and keeps its footprint', () => {
    const { list } = run(building([outdoor({ id: 'b', w: 3.1, d: 3.6 })]));
    const b = list[0]!;
    expect(b.kind).toBe('OPEN');
    expect(b.depth).toBeCloseTo(3.6, 6);
    expect(b.notes.some((n) => n.code === 'CANTILEVER_DEPTH')).toBe(true);
  });

  it('a depth of 1.20 m cantilever carries no depth note', () => {
    const b = run(building([outdoor({ id: 'b', d: 1.2 })])).list[0]!;
    expect(b.depth).toBeCloseTo(1.2, 6);
    expect(b.notes.some((n) => n.code === 'CANTILEVER_DEPTH')).toBe(false);
  });

  it('a glazed balcony: windows covering 60 % of an edge glaze it from the slab to the ceiling height, and there is no guard on that edge', () => {
    // wall 1 (x = 5.6 side) is 1.8 long: a 1.2 m window = 67 %; wall 2 (z = 7.8, 3.6 long): 2.2 m = 61 %; wall 3 (x = 2 side): none
    const ops = [
      opening('w1', { wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.4, offset: 0.3, sillHeight: 0.8 }),
      opening('w2', { wallIndex: 2, type: 'WINDOW', width: 2.2, height: 1.4, offset: 0.7, sillHeight: 0.8 }),
    ];
    const b = run(building([outdoor({ id: 'b', openings: ops })])).list[0]!;
    expect(b.kind).toBe('GLAZED');
    expect(b.glazedHeight).toBeCloseTo(2.4, 9);
    expect(b.edges.map((e) => e.glazed)).toEqual([false, true, true, false]);
    const len = b.guard!.runs.reduce((s, r) => s + r.slice(1).reduce((u, p, i) => u + Math.hypot(p[0] - r[i]![0], p[1] - r[i]![1]), 0), 0);
    expect(len).toBeCloseTo(1.8, 6); // only the unglazed open edge (the x = 2 side)
    // 50 % is not enough
    const half = run(building([outdoor({ id: 'b', openings: [opening('w2', { wallIndex: 2, type: 'WINDOW', width: 1.8, height: 1.4, offset: 0.7, sillHeight: 0.8 })] })])).list[0]!;
    expect(half.kind).toBe('OPEN');
    expect(half.edges.every((e) => !e.glazed)).toBe(true);
  });

  it('a terrace on a lower roof is that roof: no slab, no guard, support ON_TERRACE', () => {
    const h = home(
      [room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 10, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 6, d: 6, openings: [opening('d', { wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, offset: 2, sillHeight: 0 })] }), outdoor({ id: 't', levelId: 'L1', x: 6.6, z: 1, w: 3, d: 4 })],
      2,
    );
    const { env, list } = run(h);
    const b = list.find((x) => x.spaceId === 't')!;
    expect(b.kind).toBe('TERRACE');
    expect(b.support).toBe('ON_TERRACE');
    expect(b.slab).toBeNull();
    expect(b.guard).toBeNull();
    expect(b.notes.some((n) => n.code === 'CANTILEVER_DEPTH')).toBe(false);
    // the door above it opens onto the terrace: no French guard
    expect(list.filter((x) => x.kind === 'FRENCH_GUARD')).toEqual([]);
    expect(env.segments.flatMap((s) => s.openings).find((o) => o.openingId === 'd')!.opensOnto).toMatch(/TERRACE|OUTDOOR/);
  });

  it('a paved terrace at ground level is ON_GROUND with no guard', () => {
    const h = home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6, openings: [door('gd')] }), outdoor({ id: 'p', levelId: 'L0', elevation: -0.05 })], 1);
    const b = run(h).list[0]!;
    expect(b.support).toBe('ON_GROUND');
    expect(b.guard).toBeNull();
    expect(b.kind).toBe('OPEN');
    expect(b.slab).not.toBeNull();
    expect(b.notes.some((n) => n.code === 'CANTILEVER_DEPTH' || n.code === 'STRUCTURAL_ENGINEER')).toBe(false);
  });

  it('a recess between two wings is a loggia: slab and a guard on the mouth, no cantilever', () => {
    // wings at x 0..2 and 2.6..8, joined at the back; the 0.6 m recess is inside the closed outline
    const spaces = [
      room({ id: 'w', levelId: 'L1', x: 0, z: 0, w: 2, d: 6 }),
      room({ id: 'e', levelId: 'L1', x: 2.6, z: 0, w: 5.4, d: 6 }),
      room({ id: 'n', levelId: 'L1', x: 0, z: 3, w: 8, d: 3 }),
      room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }),
      outdoor({ id: 'l', levelId: 'L1', x: 2, z: 0, w: 0.6, d: 3 }),
    ];
    const b = run(home(spaces, 2)).list[0]!;
    expect(b.kind).toBe('LOGGIA');
    expect(b.support).toBe('IN_BUILDING');
    expect(b.slab).not.toBeNull();
    expect(b.guard!.runs.length).toBeGreaterThan(0); // the mouth edge
    expect(b.notes.some((n) => n.code === 'CANTILEVER_DEPTH')).toBe(false);
  });

  it('a door to an unscanned balcony is asked about (S1b): without an answer there is no guard, with BALCONY a French-balcony guard and the hint, and no slab is invented', () => {
    expect(run(building()).list).toEqual([]);
    expect(run(building()).env.undecidedDoors.map((d) => d.openingId)).toEqual(['door']);
    const { env, list } = run(building(), {}, { ...t, doorAnswers: { door: 'BALCONY' } });
    expect(list).toHaveLength(1);
    const f = list[0]!;
    expect(f.kind).toBe('FRENCH_GUARD');
    expect(f.hint).toBe('BALCONY_NOT_SCANNED');
    expect(f.slab).toBeNull();
    expect(f.support).toBeNull();
    expect(f.depth).toBe(0);
    expect(f.guard).toMatchObject({ style: 'RAILING', height: 1.1 });
    expect(f.guard!.runs).toHaveLength(1);
    const [p, q] = f.guard!.runs[0]!;
    expect(Math.hypot(q![0] - p![0], q![1] - p![1])).toBeCloseTo(0.9, 6);
    expect(f.notes).toContainEqual(expect.objectContaining({ code: 'BALCONY_NOT_SCANNED', openingId: 'door' }));
    expect(f.levelId).toBe('L1');
    const seg = env.segments.find((s) => s.id === f.segmentIds[0])!;
    expect(seg.openings.some((o) => o.openingId === 'door')).toBe(true);
    expect(f.french!.openingId).toBe(seg.openings.find((o) => o.openingId === 'door')!.id);
  });

  it('a door at ground level, an entrance, a window and a passage never get a French guard', () => {
    const ground = home([room({ id: 'g', x: 0, z: 0, w: 6, d: 4, openings: [door('d1'), opening('w', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 1 }), opening('p', { wallIndex: 1, type: 'OPENING', width: 1, height: 2, offset: 1 })] })], 1);
    expect(run(ground).list).toEqual([]);
    // the same door on the 6th floor (floorAboveGround counts); the first door of the lowest level is the entrance and stays free
    const two = home([room({ id: 'g', x: 0, z: 0, w: 6, d: 4, openings: [door('e'), { ...door('d2'), offset: 0.2 }] })], 1);
    expect(run(two, {}, { ...t, floorAboveGround: 15 }).list).toEqual([]); // S1b: d2 is undecided until the user answers
    const lifted = run(two, {}, { ...t, floorAboveGround: 15, doorAnswers: { d2: 'BALCONY', e: 'BALCONY' } }).list; // an answer for the entrance is stale
    expect(lifted.map((x) => x.french?.openingId)).toEqual(['g:d2:0']);
  });

  it('is deterministic, pure on a deep-frozen input, and never throws on bad outdoor spaces', () => {
    const frozen = deepFreeze(JSON.parse(JSON.stringify(building([outdoor({ id: 'b' })]))) as DollhouseInput);
    const a = run(frozen).list;
    expect(run(frozen).list).toEqual(a);
    const bad = building([outdoor({ id: 'nan', x: Number.NaN }), outdoor({ id: 'unplaced', placed: false }), outdoor({ id: 'line', polygon: [[0, 0], [1, 0], [2, 0]] }), outdoor({ id: 'ok' })]);
    expect(() => run(bad)).not.toThrow();
    expect(run(bad).list.filter((b) => b.kind !== 'FRENCH_GUARD').map((b) => b.spaceId)).toEqual(['ok']);
    expect(JSON.stringify(run(bad).list, (_, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NONFINITE' : v))).not.toContain('NONFINITE');
    expect(balconies({ levels: [], spaces: [], connections: [] }, buildEnvelope({ levels: [], spaces: [], connections: [] }, t))).toEqual([]);
  });

  it('a rigid motion of the whole home leaves kind, depth, guard length and counts unchanged (16 angles)', () => {
    const base = building([outdoor({ id: 'b', w: 3.1, d: 2.2 })]);
    const stats = (h: DollhouseInput) => run(h).list.map((b) => ({ kind: b.kind, support: b.support, depth: b.depth, edges: b.edges.length, guard: b.guard ? b.guard.runs.reduce((s, r) => s + Math.hypot(r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]), 0) : 0 }));
    const ref = stats(base);
    expect(ref).toHaveLength(1);
    for (let k = 0; k < 16; k++) {
      const m = stats(movedHome(base, (k * Math.PI) / 8, 5, -3));
      expect(m).toHaveLength(1);
      expect(m[0]!.kind).toBe(ref[0]!.kind);
      expect(m[0]!.support).toBe(ref[0]!.support);
      expect(m[0]!.edges).toBe(ref[0]!.edges);
      expect(m[0]!.depth).toBeCloseTo(ref[0]!.depth, 5);
      expect(m[0]!.guard).toBeCloseTo(ref[0]!.guard, 5);
    }
  });

  it('the Evim home has no OUTDOOR space: its three upper doors without a balcony are undecided (no guard), answered BALCONY they get guards, its balcony door (onto the terrace) never does', () => {
    expect(run(evim as unknown as DollhouseInput).list).toEqual([]);
    const ids = ['37db96db-a1e6-4565-ac87-5edcca275292', '4334d2f6-a8ad-44e1-b42a-05ec1c6aad14', '4d7b2406-19e4-460d-983b-0e296f5d4634'];
    const { list } = run(evim as unknown as DollhouseInput, {}, { ...t, doorAnswers: Object.fromEntries([...ids, 'f110dda9-5e64-46eb-8ab5-686147d88cf9'].map((id) => [id, 'BALCONY' as const])) });
    expect(list.every((b) => b.kind === 'FRENCH_GUARD')).toBe(true);
    expect(list.map((b) => b.french!.openingId.split(':')[1]).sort()).toEqual(['37db96db-a1e6-4565-ac87-5edcca275292', '4334d2f6-a8ad-44e1-b42a-05ec1c6aad14', '4d7b2406-19e4-460d-983b-0e296f5d4634']);
    expect(list.every((b) => b.slab === null && b.hint === 'BALCONY_NOT_SCANNED')).toBe(true);
  });
});
