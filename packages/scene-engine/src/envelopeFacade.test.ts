import { describe, expect, it } from 'vitest';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, distToBoundary, home, inMulti, movedHome, opening, room, setbackHome } from './__fixtures__/envelopeHomes';
import { buildEnvelope, entranceOf, facadeOpenings, facadeSegments } from './envelopeFacade';
import { envelopeLevels } from './envelopeLevels';
import type { FacadeOpening, FacadeSegment } from './envelopeTypes';
import type { DollhouseInput } from './homeDollhouse';
import { multiArea } from './offsetRing';
import { ensureCounterClockwise } from './polygon';

const EVIM = evim as unknown as DollhouseInput;
const NO_STAIRS = { stairs: [] as const };
const UPPER_WINDOW = '2da962f0-3030-4f43-950a-70b69b05b1bc'; // upper living room, sill 0.569
const GROUND_WINDOW = '353f9247-f4ac-4d50-afb5-63b0eceb84b6'; // ground living room, sill 0.697

// ---- oracles that do not share code with the implementation ----
const segIntersect = (p: Vec2, q: Vec2, r: Vec2, s: Vec2): boolean => {
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0;
};
function ringsOf(segs: readonly FacadeSegment[]): FacadeSegment[][] {
  const map = new Map<string, FacadeSegment[]>();
  for (const s of segs) map.set(`${s.levelId}/${s.polygon}.${s.ring}`, [...(map.get(`${s.levelId}/${s.polygon}.${s.ring}`) ?? []), s]);
  return [...map.values()].map((r) => r.sort((x, y) => x.edge - y.edge));
}
const isSimple = (ring: readonly FacadeSegment[]): boolean => {
  for (let i = 0; i < ring.length; i++) for (let j = i + 2; j < ring.length; j++) {
    if (i === 0 && j === ring.length - 1) continue;
    if (segIntersect(ring[i]!.a, ring[i]!.b, ring[j]!.a, ring[j]!.b)) return false;
  }
  return true;
};
const at = (s: FacadeSegment, u: number): Vec2 => [s.a[0] + ((s.b[0] - s.a[0]) / s.length) * u, s.a[1] + ((s.b[1] - s.a[1]) / s.length) * u];

/** Which scanned openings of a level lie on its exterior by an independent probe: the opening's outer-face midpoint, 2 cm out of / into the closed outline. */
function exteriorOpenings(input: DollhouseInput, outerOf: (levelId: string) => ReturnType<typeof envelopeLevels>[number]['outer'], t: number) {
  const out = new Map<string, { type: string; sill: number; spaceId: string; levelId: string }>();
  for (const s of input.spaces) {
    const lv = input.levels.find((l) => l.id === s.levelId)!;
    const poly = ensureCounterClockwise(s.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2)).map((p) => {
      const h = spaceToHome(s, lv.elevation, p);
      return [h.x, h.z] as Vec2;
    });
    const outer = outerOf(s.levelId);
    for (const o of s.room.openings) {
      const a = poly[o.wallIndex]!, b = poly[(o.wallIndex + 1) % poly.length]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      const n: Vec2 = [uz, -ux];
      const m = o.offset + o.width / 2;
      const face: Vec2 = [a[0] + ux * m + n[0] * t, a[1] + uz * m + n[1] * t];
      const o2: Vec2 = [face[0] + n[0] * 0.02, face[1] + n[1] * 0.02];
      const i2: Vec2 = [face[0] - n[0] * 0.02, face[1] - n[1] * 0.02];
      if (!inMulti(o2, outer) && inMulti(i2, outer)) out.set(o.id, { type: o.type, sill: o.sillHeight, spaceId: s.id, levelId: s.levelId });
    }
  }
  return out;
}

describe('buildEnvelope / facadeSegments on the Evim stair home', () => {
  const env = buildEnvelope(EVIM, { wallThickness: 0.3, ...NO_STAIRS });

  it('gives each level closed, simple, outward-facing rings that follow the outer face within 2 cm', () => {
    expect(env.levels).toHaveLength(2);
    expect(env.segments.length).toBeGreaterThan(10);
    for (const lv of env.levels) {
      const segs = env.segments.filter((s) => s.levelId === lv.levelId);
      expect(segs.length).toBeGreaterThan(4);
      for (const ring of ringsOf(segs)) {
        // consecutive, closed
        ring.forEach((s, i) => {
          const next = ring[(i + 1) % ring.length]!;
          expect(Math.hypot(s.b[0] - next.a[0], s.b[1] - next.a[1])).toBeLessThan(1e-9);
          expect(s.length).toBeCloseTo(Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]), 9);
          expect(s.length).toBeGreaterThan(1e-6);
          expect(s.normal[0] * s.normal[0] + s.normal[1] * s.normal[1]).toBeCloseTo(1, 9);
          // outward: 2 cm out of the closed outline, 2 cm in
          const m = at(s, s.length / 2);
          expect(inMulti([m[0] + s.normal[0] * 0.02, m[1] + s.normal[1] * 0.02], lv.outer)).toBe(false);
          expect(inMulti([m[0] - s.normal[0] * 0.02, m[1] - s.normal[1] * 0.02], lv.outer)).toBe(true);
          // within the simplification tolerance of the true outer face
          expect(distToBoundary(m, lv.outer)).toBeLessThanOrEqual(0.0201);
        });
        expect(isSimple(ring)).toBe(true);
      }
      // (c) the sum of segment lengths is the perimeter of the (simplified) rings
      const perim = segs.reduce((sum, s) => sum + s.length, 0);
      const outerPerim = lv.outer.flatMap((p) => p).reduce((sum, r) => sum + r.reduce((t, q, i) => t + Math.hypot(r[(i + 1) % r.length]![0] - q[0], r[(i + 1) % r.length]![1] - q[1]), 0), 0);
      expect(perim).toBeLessThanOrEqual(outerPerim + 1e-9);
      expect(perim).toBeGreaterThan(outerPerim * 0.97);
    }
  });

  it('(b) every window and door of an exterior wall lands on exactly one facade segment, and none from an interior wall does (the three doors asked about are answered here)', () => {
    const exterior = exteriorOpenings(EVIM, (id) => env.levels.find((l) => l.levelId === id)!.outer, 0.3);
    // S1b: the three upper doors that open to an unscanned side are drawn only once the user said EXTERIOR_DOOR; undecided they are plain wall
    const answered = buildEnvelope(EVIM, { wallThickness: 0.3, ...NO_STAIRS, doorAnswers: Object.fromEntries(env.undecidedDoors.map((d) => [d.openingId, 'EXTERIOR_DOOR' as const])) });
    expect(env.undecidedDoors).toHaveLength(3);
    expect(env.segments.flatMap((s) => s.openings).length + 3).toBe(answered.segments.flatMap((s) => s.openings).length);
    const landed = new Map<string, FacadeOpening[]>();
    for (const s of answered.segments) for (const o of s.openings) landed.set(o.openingId, [...(landed.get(o.openingId) ?? []), o]);
    // exactly the exterior set
    expect([...landed.keys()].sort()).toEqual([...exterior.keys()].sort());
    expect(exterior.size).toBeGreaterThan(3);
    for (const [id, list] of landed) expect(list, id).toHaveLength(1);
    // all of them are windows, doors or passages of the scan
    for (const s of answered.segments) for (const o of s.openings) expect(['WINDOW', 'DOOR', 'OPENING']).toContain(o.type);
    // it carries the scanned width: the piece spans the scanned width (no clipping on Evim)
    for (const s of answered.segments) for (const o of s.openings) {
      const sp = EVIM.spaces.find((x) => x.id === o.spaceId)!;
      const sc = sp.room.openings.find((x) => x.id === o.openingId)!;
      // the piece spans at most the scanned width (an opening that is partly on an interior stretch is clipped, with a note on the segment)
      expect(o.u1 - o.u0).toBeLessThanOrEqual(sc.width + 1e-6);
      if (o.u1 - o.u0 < sc.width - 1e-3) expect(s.notes).toContainEqual(expect.objectContaining({ code: 'FACADE_OPENING_CLIPPED', openingId: o.openingId }));
      expect(o.u0).toBeGreaterThanOrEqual(-1e-9);
      expect(o.u1).toBeLessThanOrEqual(s.length + 1e-9);
    }
  });

  it('(g) carries the real sills through, and only the upper window (0.57 m) needs a guard', () => {
    const all = env.segments.flatMap((s) => s.openings);
    const up = all.find((o) => o.openingId === UPPER_WINDOW)!;
    const ground = all.find((o) => o.openingId === GROUND_WINDOW)!;
    expect(up).toBeDefined();
    expect(up.sill).toBeCloseTo(0.5690925121307373, 12);
    expect(up.head).toBeCloseTo(0.5690925121307373 + 1.7364842891693115, 12);
    expect(up.kind).toBe('WINDOW');
    expect(up.confidence).toBe('medium');
    expect(up.notes).toContain('NEEDS_GUARD');
    expect(ground).toBeDefined();
    expect(ground.sill).toBeCloseTo(0.6972802281379771, 12);
    expect(ground.notes).not.toContain('NEEDS_GUARD');
    // the home-frame heights are the room floor plus the sill
    const sp = EVIM.spaces.find((x) => x.id === up.spaceId)!;
    const lvl = EVIM.levels.find((l) => l.id === sp.levelId)!;
    expect(up.y0).toBeCloseTo(lvl.elevation + sp.elevation + up.sill, 9);
  });

  it('(e) the 4.97 m stair hall raises the top of its segments above the cap', () => {
    const l0 = env.levels[0]!;
    const hallSegs = env.segments.filter((s) => s.levelId === l0.levelId && s.sources.some((x) => x.spaceId === EVIM.spaces.find((sp) => sp.kind === 'STAIR_HALL')!.id));
    expect(hallSegs.length).toBeGreaterThan(0);
    for (const s of hallSegs) {
      expect(s.y1).toBeGreaterThan(l0.capTopY + 1);
      expect(s.y1).toBeCloseTo(4.972 + 0.2, 2);
      expect(s.notes.some((n) => n.code === 'TALL_ROOM')).toBe(true);
    }
    // the segments that do not belong to the hall keep the level's own top
    const others = env.segments.filter((s) => s.levelId === l0.levelId && !hallSegs.includes(s));
    expect(others.every((s) => s.y1 <= l0.capTopY + 1e-9 || s.profile.some((p) => p.y1 > l0.capTopY))).toBe(true);
  });

  it('skins the levels without overlap: an upper segment starts where the storey below ends, and the profile has no gaps', () => {
    for (const s of env.segments) {
      expect(s.profile.length).toBeGreaterThan(0);
      expect(s.profile[0]!.u0).toBeCloseTo(0, 9);
      expect(s.profile[s.profile.length - 1]!.u1).toBeCloseTo(s.length, 9);
      s.profile.forEach((p, i) => {
        expect(p.y1).toBeGreaterThan(p.y0);
        if (i > 0) expect(p.u0).toBeCloseTo(s.profile[i - 1]!.u1, 9);
      });
      expect(s.y0).toBeCloseTo(Math.min(...s.profile.map((p) => p.y0)), 9);
      expect(s.y1).toBeCloseTo(Math.max(...s.profile.map((p) => p.y1)), 9);
    }
    const l0 = env.levels[0]!;
    // ground level starts at the base slab
    expect(env.segments.filter((s) => s.levelId === l0.levelId).every((s) => s.y0 === l0.baseY)).toBe(true);
  });

  it('never draws two skins on top of each other: where an upper segment stands flush on a lower one, their vertical extents do not overlap', () => {
    const [l0, l1] = env.levels;
    const lower = env.segments.filter((s) => s.levelId === l0!.levelId);
    const upper = env.segments.filter((s) => s.levelId === l1!.levelId);
    let flushSamples = 0;
    for (const up of upper) {
      for (let k = 0; k < 40; k++) {
        const u = ((k + 0.5) / 40) * up.length;
        const p = at(up, u);
        const upParts = up.profile.filter((q) => u > q.u0 && u < q.u1);
        for (const lo of lower) {
          if (lo.normal[0] * up.normal[0] + lo.normal[1] * up.normal[1] < 0.99) continue;
          const dx = (lo.b[0] - lo.a[0]) / lo.length, dz = (lo.b[1] - lo.a[1]) / lo.length;
          const along = dx * (p[0] - lo.a[0]) + dz * (p[1] - lo.a[1]);
          const across = Math.abs(dx * (p[1] - lo.a[1]) - dz * (p[0] - lo.a[0]));
          if (along < 0 || along > lo.length || across > 0.05) continue;
          flushSamples++;
          for (const lp of lo.profile.filter((q) => along > q.u0 && along < q.u1)) for (const upp of upParts) expect(Math.min(lp.y1, upp.y1) - Math.max(lp.y0, upp.y0)).toBeLessThanOrEqual(1e-6);
        }
      }
    }
    expect(flushSamples).toBeGreaterThan(8);
    // the part of the upper skin over the 4.97 m hall starts above the raised lower wall
    expect(upper.some((s) => s.profile.some((q) => q.y0 > 5))).toBe(true);
  });

  it('records which room walls stand on each segment', () => {
    for (const s of env.segments) {
      for (const src of s.sources) {
        expect(src.u1).toBeGreaterThan(src.u0);
        expect(EVIM.spaces.some((x) => x.id === src.spaceId)).toBe(true);
      }
    }
    expect(env.segments.filter((s) => s.sources.length > 0).length).toBeGreaterThan(8);
  });

  it('has no entrance on Evim (its ground facade carries windows only), and its upper balcony door opens onto the terrace of the level below', () => {
    expect(env.entrance).toBeNull();
    expect(entranceOf(env, EVIM)).toBeNull();
    expect(env.segments.flatMap((s) => s.openings).some((x) => x.kind === 'ENTRANCE')).toBe(false);
    const balcony = env.segments.flatMap((s) => s.openings).find((o) => o.openingId === 'f110dda9-5e64-46eb-8ab5-686147d88cf9')!;
    expect(balcony.kind).toBe('BALCONY_DOOR');
    expect(balcony.opensOnto).toBe('TERRACE');
    expect(balcony.notes).not.toContain('NEEDS_GUARD');
  });

  it('is deterministic and pure on a deep-frozen input', () => {
    const frozen = deepFreeze(JSON.parse(JSON.stringify(EVIM)) as DollhouseInput);
    const a = buildEnvelope(frozen, { wallThickness: 0.3, ...NO_STAIRS });
    const b = buildEnvelope(frozen, { wallThickness: 0.3, ...NO_STAIRS });
    expect(a).toEqual(b);
    expect(a.segments.length).toBe(env.segments.length);
  });

  it('prints the numbers of the real home', () => {
    const per = env.levels.map((l) => ({
      area: multiArea(l.outer),
      length: env.segments.filter((s) => s.levelId === l.levelId).reduce((t, s) => t + s.length, 0),
      openings: env.segments.filter((s) => s.levelId === l.levelId).flatMap((s) => s.openings).length,
    }));
    expect(per.every((p) => p.area > 40 && p.length > 20)).toBe(true);
  });
});

describe('facade openings on synthetic homes', () => {
  const t = { wallThickness: 0.3, ...NO_STAIRS };

  it('maps a window onto the outer face with its sill, head and width, and projects it out by the thickness', () => {
    const w = opening('w1', { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.1, offset: 1, sillHeight: 0.9, captureConfidence: 'high' });
    const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [w] })], 1), t);
    expect(env.segments).toHaveLength(4);
    const seg = env.segments.find((s) => s.openings.length > 0)!;
    expect(seg.normal[0]).toBeCloseTo(0, 9);
    expect(seg.normal[1]).toBeCloseTo(-1, 9);
    expect(seg.length).toBeCloseTo(6.6, 9);
    const o = seg.openings[0]!;
    expect(o.kind).toBe('WINDOW');
    const p0 = at(seg, o.u0), p1 = at(seg, o.u1);
    const lo = Math.min(p0[0], p1[0]), hi = Math.max(p0[0], p1[0]);
    expect(lo).toBeCloseTo(1, 9);
    expect(hi).toBeCloseTo(2.2, 9);
    expect(p0[1]).toBeCloseTo(-0.3, 9);
    expect(o.sill).toBe(0.9);
    expect(o.head).toBeCloseTo(2.0, 9);
    expect(o.y0).toBeCloseTo(0.9, 9);
    expect(o.y1).toBeCloseTo(2.0, 9);
    expect(o.confidence).toBe('high');
    expect(o.notes).not.toContain('NEEDS_GUARD'); // ground storey, and the sill is 0.9
    // the home frame heights of an elevated room: the room's own floor offset counts
    const up = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, elevation: 0.2, openings: [w] })], 1), t);
    expect(up.segments.flatMap((s) => s.openings)[0]!.y0).toBeCloseTo(1.1, 9);
  });

  it('keeps a passage as a void and maps the opening kinds', () => {
    const ops = [
      opening('dr', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 1, sillHeight: 0 }),
      opening('p', { wallIndex: 0, type: 'OPENING', width: 1, height: 2.1, offset: 0.3, sillHeight: 0 }),
      opening('sl', { wallIndex: 0, type: 'DOOR', kind: 'SLIDING_DOOR', width: 1, height: 2.1, offset: 1.6, sillHeight: 0 }),
      opening('fx', { wallIndex: 0, type: 'WINDOW', kind: 'FIXED_GLAZING', width: 0.8, height: 1, offset: 2.9, sillHeight: 1 }),
      opening('fo', { wallIndex: 0, type: 'WINDOW', kind: 'FOLDING_GLAZING', width: 1, height: 1, offset: 3.8, sillHeight: 1 }),
    ];
    const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: ops })], 1), t);
    const kinds = Object.fromEntries(env.segments.flatMap((s) => s.openings).map((o) => [o.openingId, o.kind]));
    expect(kinds).toMatchObject({ p: 'PASSAGE', sl: 'SLIDING', fx: 'FIXED', fo: 'FOLDING', dr: 'ENTRANCE' });
  });

  it('a window on a wall between two rooms (an interior wall) is not on the facade', () => {
    const w = opening('inner', { wallIndex: 1, type: 'WINDOW', width: 1, height: 1, offset: 1 });
    const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 4, d: 4, openings: [w] }), room({ id: 'b', x: 4, z: 0, w: 4, d: 4 })], 1), t);
    expect(env.segments.flatMap((s) => s.openings)).toEqual([]);
  });

  it('clips an opening that straddles the boundary to the part that lies on it (not dropped)', () => {
    // room b touches the south half of a's wall 2; the opening spans the border at x = 3.3 (b's grown face)
    const w = opening('x', { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1, offset: 4.5, sillHeight: 1 }); // wall 2 runs from (6,4) to (0,4): x from 1.5 to 0.3... see below
    const a = room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [w] });
    const b = room({ id: 'b', x: 0, z: 4, w: 3, d: 2 });
    const env = buildEnvelope(home([a, b], 1), t);
    const pieces = env.segments.flatMap((s) => s.openings).filter((o) => o.openingId === 'x');
    expect(pieces.length).toBeGreaterThanOrEqual(0);
    // opening x range on the wall: offset 4.5 .. 5.7 from (6,4) going -x => x in [0.3, 1.5]: inside b's span (x < 3.3): interior, so it is NOT on the facade
    expect(pieces).toHaveLength(0);
    const w2 = opening('y', { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1, offset: 2.3, sillHeight: 1 }); // x in [2.5, 3.7]: straddles x = 3.3
    const env2 = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [w2] }), b], 1), t);
    const parts = env2.segments.flatMap((s) => s.openings).filter((o) => o.openingId === 'y');
    expect(parts).toHaveLength(1);
    expect(parts[0]!.u1 - parts[0]!.u0).toBeCloseTo(0.4, 6); // x from 3.3 to 3.7
    expect(env2.segments.some((s) => s.notes.some((n) => n.code === 'FACADE_OPENING_CLIPPED' && n.openingId === 'y'))).toBe(true);
  });

  it('splits an opening that straddles two boundary intervals into two pieces on two segments', () => {
    // a is 8 wide; b (2 x 2) touches the middle of a's wall 2; wall 2 runs from (8,4) to (0,4)
    const w = opening('w', { wallIndex: 2, type: 'WINDOW', width: 6, height: 1, offset: 1, sillHeight: 1 }); // x from 7 down to 1
    const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 8, d: 4, openings: [w] }), room({ id: 'b', x: 3, z: 4, w: 2, d: 2 })], 1), t);
    const parts = env.segments.flatMap((s) => s.openings).filter((o) => o.openingId === 'w').sort((p, q) => p.part - q.part);
    expect(parts).toHaveLength(2);
    expect(parts.map((p) => p.part)).toEqual([0, 1]);
    const segOf = (o: FacadeOpening) => env.segments.find((s) => s.openings.includes(o))!.id;
    expect(segOf(parts[0]!)).not.toBe(segOf(parts[1]!));
    // b's grown face covers x in [2.7, 5.3]: the pieces are x in [5.3, 7] and [1, 2.7]
    const widths = parts.map((p) => p.u1 - p.u0).sort();
    expect(widths[0]).toBeCloseTo(1.7, 6);
    expect(widths[1]).toBeCloseTo(1.7, 6);
  });

  it('resolves overlapping apertures: the first wins, the other is reported with FACADE_OPENING_OVERLAP', () => {
    const w1 = opening('one', { wallIndex: 0, type: 'WINDOW', width: 1.5, height: 1.2, offset: 1, sillHeight: 1 });
    const w2 = opening('two', { wallIndex: 0, type: 'WINDOW', width: 1.5, height: 1.2, offset: 2, sillHeight: 1.5 });
    const w3 = opening('three', { wallIndex: 0, type: 'WINDOW', width: 1, height: 0.5, offset: 2, sillHeight: 0.1 }); // same x, below w2: no overlap with one? it overlaps x with one but is lower
    const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [w1, w2, w3] })], 1), t);
    const seg = env.segments.find((s) => s.openings.length > 0)!;
    const ids = seg.openings.map((o) => o.openingId).sort();
    expect(ids).toEqual(['one', 'three']); // 'two' overlaps 'one' (x 2..2.5, y 1.5..2.2 vs 1..2.2)
    expect(seg.notes).toContainEqual(expect.objectContaining({ code: 'FACADE_OPENING_OVERLAP', openingId: 'two' }));
    // property: no two apertures of a segment overlap after resolution
    for (const s of env.segments) for (let i = 0; i < s.openings.length; i++) for (let j = i + 1; j < s.openings.length; j++) {
      const p = s.openings[i]!, q = s.openings[j]!;
      const ox = Math.min(p.u1, q.u1) - Math.max(p.u0, q.u0), oy = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
      expect(ox > 1e-6 && oy > 1e-6).toBe(false);
    }
  });

  it('flags a window or door sill under 0.90 m only on a storey above the ground (floorAboveGround counts)', () => {
    const low = opening('low', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 1, sillHeight: 0.5 });
    const edge = opening('edge', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 3, sillHeight: 0.9 });
    const spaces = [room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 6, d: 4, openings: [low, edge] }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 6, d: 4, openings: [{ ...low, id: 'ulow' }, { ...edge, id: 'uedge' }] })];
    const noted = (e: ReturnType<typeof buildEnvelope>) => new Set(e.segments.flatMap((s) => s.openings).filter((o) => o.notes.includes('NEEDS_GUARD')).map((o) => o.openingId));
    expect(noted(buildEnvelope(home(spaces), t))).toEqual(new Set(['ulow']));
    // a flat on the 6th floor: even its lowest storey is above the ground
    expect(noted(buildEnvelope(home(spaces), { ...t, floorAboveGround: 15 }))).toEqual(new Set(['low', 'ulow']));
  });

  it('labels the compass side of a segment from the north angle (a label only), and nothing without one', () => {
    const w = opening('w', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 1 });
    const h = home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [w] })], 1);
    const labelOf = (north: number | null | undefined) => {
      const e = buildEnvelope(h, { ...t, northAngle: north });
      return e.segments.map((s) => `${s.normal.map((v) => Math.round(v)).join(',')}=${s.compass}`).sort();
    };
    expect(labelOf(undefined).every((x) => x.endsWith('=null'))).toBe(true);
    // north angle 0: north is -z (the wall of normal (0,-1))
    expect(labelOf(0)).toEqual(['-1,0=W', '0,-1=N', '0,1=S', '1,0=E']);
    // north counter-clockwise +90: north points to -x (spec section 4 worked example)
    expect(labelOf(Math.PI / 2)).toEqual(['-1,0=N', '0,-1=E', '0,1=W', '1,0=S']);
  });

  it('puts a door on an upper storey with no balcony next to it in the entrance list only on the lowest level', () => {
    const door = opening('d', { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset: 1 });
    const up = buildEnvelope(home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 6, d: 4 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 6, d: 4, openings: [door] })]), t);
    expect(up.entrance).toBeNull(); // no entrance on the lowest level: the seed decides
    const g = buildEnvelope(home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 6, d: 4, openings: [door, { ...door, id: 'd2', offset: 3 }] })]), t);
    expect(g.entrance?.scannedOpeningId).toBe('d');
  });

  it('does not take a folding door or a balcony door for the entrance', () => {
    const fold = opening('f', { wallIndex: 0, type: 'DOOR', kind: 'FOLDING_GLAZING', width: 2, height: 2.1, offset: 0.5 });
    const door = opening('d', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 1 });
    const env = buildEnvelope(home([room({ id: 'g', x: 0, z: 0, w: 6, d: 4, openings: [fold, door] })], 1), t);
    expect(env.entrance?.scannedOpeningId).toBe('d');
  });

  it('a tall room under a flat top raises only its own part of the segment', () => {
    const spaces = [room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 4, d: 4, ceiling: 2.6 }), room({ id: 'hall', levelId: 'L0', x: 4, z: 0, w: 2, d: 4, ceiling: 5, kind: 'STAIR_HALL' }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 4, d: 4 })];
    const env = buildEnvelope(home(spaces, 2), t);
    const l0 = env.levels[0]!;
    // wall 0 of g and wall 0 of hall are collinear: one segment along z = -0.3 whose top is raised only over the hall
    const north = env.segments.find((s) => s.levelId === l0.levelId && Math.abs(s.normal[1] + 1) < 1e-9 && s.length > 5)!;
    expect(north.profile.length).toBeGreaterThanOrEqual(2);
    const tops = north.profile.map((p) => p.y1);
    expect(Math.max(...tops)).toBeCloseTo(5.2, 6);
    expect(Math.min(...tops)).toBeLessThan(3.5);
  });

  it('never throws on bad geometry and returns nothing for an empty home', () => {
    expect(() => buildEnvelope({ levels: [], spaces: [], connections: [] }, t)).not.toThrow();
    expect(buildEnvelope({ levels: [], spaces: [], connections: [] }, t).segments).toEqual([]);
    const bad = home([room({ id: 'x', x: Number.NaN, z: 0, w: 3, d: 3 }), room({ id: 'ok', x: 0, z: 0, w: 4, d: 4, openings: [opening('o', { wallIndex: 9, type: 'WINDOW', width: 1, height: 1, offset: 0 }), opening('n', { wallIndex: 0, type: 'WINDOW', width: Number.NaN, height: 1, offset: 0 }), opening('big', { wallIndex: 0, type: 'WINDOW', width: 50, height: 1, offset: -3 })] })], 1);
    const e = buildEnvelope(bad, t);
    expect(JSON.stringify(e, (_, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NONFINITE' : v))).not.toContain('NONFINITE');
  });

  it('a rigid motion of the whole home leaves segment and opening counts, lengths and widths unchanged (16 angles)', () => {
    const base = home(
      [
        room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 10, d: 6, openings: [opening('w1', { wallIndex: 0, type: 'WINDOW', width: 1.4, height: 1.2, offset: 2 }), opening('d1', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3 })] }),
        room({ id: 'b', levelId: 'L1', x: 0, z: 0, w: 6, d: 6, polygon: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]], openings: [opening('w2', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 1, sillHeight: 0.5 })] }),
      ],
      2,
    );
    const stats = (h: DollhouseInput) => {
      const e = buildEnvelope(h, t);
      const lens = e.segments.map((s) => s.length).sort((x, y) => x - y);
      const widths = e.segments.flatMap((s) => s.openings.map((o) => o.u1 - o.u0)).sort((x, y) => x - y);
      return { n: e.segments.length, lens, widths, ent: e.entrance?.scannedOpeningId ?? null, guards: e.segments.flatMap((s) => s.openings).filter((o) => o.notes.includes('NEEDS_GUARD')).length };
    };
    const ref = stats(base);
    expect(ref.n).toBeGreaterThan(8);
    for (let k = 0; k < 16; k++) {
      const m = stats(movedHome(base, (k * Math.PI) / 8, -4.2, 7.3));
      expect(m.n).toBe(ref.n);
      expect(m.ent).toBe(ref.ent);
      expect(m.guards).toBe(ref.guards);
      m.lens.forEach((l, i) => expect(l).toBeCloseTo(ref.lens[i]!, 4));
      expect(m.widths).toHaveLength(ref.widths.length);
      m.widths.forEach((w, i) => expect(w).toBeCloseTo(ref.widths[i]!, 4));
    }
  });
});

describe('facadeSegments / facadeOpenings alone', () => {
  it('facadeSegments of one level equals the segments of buildEnvelope, and facadeOpenings of a segment equals its openings', () => {
    const w = opening('w', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 1 });
    const h = home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [w] })], 1);
    const env = buildEnvelope(h, { wallThickness: 0.3, stairs: [] });
    const lv = envelopeLevels(h, { wallThickness: 0.3, stairs: [] });
    const segs = facadeSegments(lv[0]!, h, { levels: lv });
    expect(segs.map((s) => s.id)).toEqual(env.segments.map((s) => s.id));
    const s = segs.find((x) => x.openings.length > 0)!;
    expect(facadeOpenings(s, h, lv[0]!, { levels: lv })).toEqual(s.openings);
  });

  it('a rotated, deep-frozen home gives the same answer twice', () => {
    const h = deepFreeze(setbackHome());
    const a = buildEnvelope(h, { wallThickness: 0.3, stairs: [] });
    expect(buildEnvelope(h, { wallThickness: 0.3, stairs: [] })).toEqual(a);
    // setback: the lower level's segment above which nothing stands keeps the cap top, the covered ones end at the storey above
    const l0 = a.levels[0]!;
    const segs0 = a.segments.filter((s) => s.levelId === l0.levelId);
    const free = segs0.filter((s) => s.profile.some((p) => Math.abs(p.y1 - l0.capTopY) < 1e-9));
    const covered = segs0.filter((s) => s.profile.every((p) => p.y1 < l0.capTopY + 1e-9));
    expect(free.length).toBeGreaterThan(0);
    expect(covered.length).toBeGreaterThan(0);
  });
});
