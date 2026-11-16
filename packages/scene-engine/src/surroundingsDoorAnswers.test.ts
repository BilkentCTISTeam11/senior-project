import { describe, expect, it } from 'vitest';
import { home, movedHome, opening, room } from './__fixtures__/envelopeHomes';
import { buildEnvelope } from './envelopeFacade';
import type { EnvelopeOptions } from './envelopeTypes';
import type { DollhouseInput } from './homeDollhouse';
import { surroundingsGroundOf, surroundingsInputFor, surroundingsLayout } from './surroundings';

/**
 * Review 2 §6 item 1: the per-door answers of `HomeExterior.doors` must reach the surroundings. `buildEnvelope` applies them (an
 * `EXTERIOR_DOOR` door of the lowest level is preferred as the entrance, a `BALCONY` one never is); `surroundingsGroundOf` used to rebuild the
 * lowest facade without them, so the road, path and tree/neighbour clear zone could sit at a different door than the envelope's entrance.
 */
const door = (id: string, offset = 2) => opening(id, { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset, sillHeight: 0 });
/** Two ground rooms side by side, a door each on the +z wall; the floor stands 15 m above the ground, so both doors are askable (not at ground level). */
const twoDoors = (): DollhouseInput =>
  home([room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [door('da')] }), room({ id: 'b', x: 6.1, z: 0, w: 6, d: 4, openings: [door('db')] })], 1);
const base: EnvelopeOptions = { wallThickness: 0.3, floorAboveGround: 15 };
const angles = [0, 0.4, Math.PI / 2, 2.2, Math.PI, -1.1];

/** The envelope's own entrance as a point and an outward normal (an oracle that shares no code with `surroundingsGroundOf`). */
const envelopeEntrance = (input: DollhouseInput, o: EnvelopeOptions) => {
  const env = buildEnvelope(input, o);
  if (!env.entrance) return null;
  const seg = env.segments.find((s) => s.id === env.entrance!.segmentId)!;
  const op = seg.openings.find((x) => x.id === env.entrance!.openingId)!;
  const u = (op.u0 + op.u1) / 2;
  return { id: env.entrance.scannedOpeningId, point: [seg.a[0] + ((seg.b[0] - seg.a[0]) / seg.length) * u, seg.a[1] + ((seg.b[1] - seg.a[1]) / seg.length) * u], normal: seg.normal };
};

describe('surroundings follow the EXTERIOR_DOOR answer', () => {
  it('the fixture is what the tests assume: without an answer the first room\'s door is the entrance', () => {
    expect(envelopeEntrance(twoDoors(), base)!.id).toBe('da');
  });

  for (const theta of angles) {
    it(`an answered EXTERIOR_DOOR on the lowest level is the entrance of the surroundings too (home rotated by ${theta.toFixed(2)})`, () => {
      const input = movedHome(twoDoors(), theta, 3, -2);
      const o: EnvelopeOptions = { ...base, doorAnswers: { db: 'EXTERIOR_DOOR' } };
      const want = envelopeEntrance(input, o)!;
      expect(want.id).toBe('db');
      const g = surroundingsGroundOf(input, o)!;
      expect(g.entrance).not.toBeNull();
      expect(g.entrance!.point[0]).toBeCloseTo(want.point[0]!, 6);
      expect(g.entrance!.point[1]).toBeCloseTo(want.point[1]!, 6);
      expect(g.entrance!.normal[0]).toBeCloseTo(want.normal[0], 6);
      expect(g.entrance!.normal[1]).toBeCloseTo(want.normal[1], 6);
      // and the path starts at that door (the layout's front axis is its normal)
      const layout = surroundingsLayout(surroundingsInputFor(g, { homeId: 'h', plot: { style: 'SUBURB', seed: 5 }, lod: 'HIGH' }));
      expect(layout.path).not.toBeNull();
      expect(layout.frame.front[0]).toBeCloseTo(want.normal[0], 6);
      expect(layout.frame.front[1]).toBeCloseTo(want.normal[1], 6);
      const ring = layout.path!.ring;
      const mid = [(ring[0]![0] + ring[1]![0] + ring[2]![0] + ring[3]![0]) / 4, (ring[0]![1] + ring[1]![1] + ring[2]![1] + ring[3]![1]) / 4];
      // the strip's near end is within 0.1 m of the door, across it (the strip is 1.4 m wide)
      const along = (mid[0]! - want.point[0]!) * want.normal[0] + (mid[1]! - want.point[1]!) * want.normal[1];
      const across = Math.abs((mid[0]! - want.point[0]!) * -want.normal[1] + (mid[1]! - want.point[1]!) * want.normal[0]);
      expect(along).toBeGreaterThan(0);
      expect(across).toBeLessThan(1e-6);
    });
  }

  it('a BALCONY answer on the other door, an UNSCANNED_ROOM answer or no answer change nothing', () => {
    const input = twoDoors();
    const plain = surroundingsGroundOf(input, base)!;
    for (const answers of [{ db: 'BALCONY' }, { db: 'UNSCANNED_ROOM' }, { da: 'BALCONY' }, { zz: 'EXTERIOR_DOOR' }] as const) {
      const g = surroundingsGroundOf(input, { ...base, doorAnswers: answers })!;
      expect(g.entrance, JSON.stringify(answers)).toEqual(plain.entrance);
    }
  });

  it('it agrees with the envelope for every answer combination', () => {
    const input = twoDoors();
    for (const da of [undefined, 'BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR'] as const) {
      for (const db of [undefined, 'BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR'] as const) {
        const answers = { ...(da ? { da } : {}), ...(db ? { db } : {}) };
        const o: EnvelopeOptions = { ...base, doorAnswers: answers };
        const want = envelopeEntrance(input, o);
        const g = surroundingsGroundOf(input, o)!;
        const tag = JSON.stringify(answers);
        if (!want) expect(g.entrance, tag).toBeNull();
        else {
          expect(g.entrance, tag).not.toBeNull();
          expect(g.entrance!.point[0], tag).toBeCloseTo(want.point[0]!, 6);
          expect(g.entrance!.point[1], tag).toBeCloseTo(want.point[1]!, 6);
        }
      }
    }
  });

  it('an EXTERIOR_DOOR answer on an upper level creates no ground entrance and no path', () => {
    const upperDoor = opening('up', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3, sillHeight: 0 });
    const input = home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: [upperDoor] })], 2);
    const o: EnvelopeOptions = { wallThickness: 0.3, doorAnswers: { up: 'EXTERIOR_DOOR' } };
    expect(buildEnvelope(input, o).entrance).toBeNull();
    for (const theta of angles) {
      const g = surroundingsGroundOf(movedHome(input, theta, 1, 1), o)!;
      expect(g.entrance).toBeNull();
      const layout = surroundingsLayout(surroundingsInputFor(g, { homeId: 'h', plot: { style: 'SUBURB', seed: 5 }, lod: 'HIGH' }));
      expect(layout.path).toBeNull();
    }
  });

  it('an upper-level EXTERIOR_DOOR does not displace the ground entrance', () => {
    const upperDoor = opening('up', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3, sillHeight: 0 });
    const input = home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6, openings: [door('gd', 5)] }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: [upperDoor] })], 2);
    const o: EnvelopeOptions = { wallThickness: 0.3 };
    const plain = surroundingsGroundOf(input, o)!;
    expect(plain.entrance).not.toBeNull();
    expect(surroundingsGroundOf(input, { ...o, doorAnswers: { up: 'EXTERIOR_DOOR' } })!.entrance).toEqual(plain.entrance);
  });
});
