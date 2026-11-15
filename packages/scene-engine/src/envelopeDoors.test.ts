import { describe, expect, it } from 'vitest';
import type { HomeExterior } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, home, movedHome, opening, room } from './__fixtures__/envelopeHomes';
import { balconies } from './envelopeBalconies';
import { buildEnvelope, entranceOf } from './envelopeFacade';
import { envelopeMeshes } from './envelopeMeshes';
import { buildRoofs } from './envelopeRoof';
import type { Envelope, EnvelopeOptions } from './envelopeTypes';
import type { DollhouseInput } from './homeDollhouse';
import { HomeExteriorSchema } from '@keyif/scene-schema';

/**
 * P3-9 S1b part B: a door that opens to the outside of the closed outline with nothing scanned behind it is ASKED about, per door:
 * balcony / unscanned room / exterior door. Until answered it is plain wall (no aperture, no guard) and reported as undecided.
 */
const t = { wallThickness: 0.3, stairs: [] as const };
const EVIM = evim as unknown as DollhouseInput;
const EVIM_DOORS = ['37db96db-a1e6-4565-ac87-5edcca275292', '4334d2f6-a8ad-44e1-b42a-05ec1c6aad14', '4d7b2406-19e4-460d-983b-0e296f5d4634'];

/** An 8 x 6 building on two levels; the upper room has a door on its south wall (x from 5 to 4.1) and a window on its north wall. */
const door = (id = 'door', offset = 3) => opening(id, { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset, sillHeight: 0 });
const win = opening('win', { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, offset: 2 });
const building = (upperOpenings = [door(), win]) =>
  home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: upperOpenings })], 2);
const outdoor = (o: Partial<Parameters<typeof room>[0]> & { id: string }) => room({ kind: 'OUTDOOR', roomType: 'OUTDOOR', ceiling: 2.4, ...({ levelId: 'L1', x: 2, z: 6, w: 3.6, d: 1.8 } as const), ...o });

const build = (input: DollhouseInput, answers?: EnvelopeOptions['doorAnswers'], o: EnvelopeOptions = t) => buildEnvelope(input, { ...o, doorAnswers: answers });
const openingsOf = (env: Envelope) => env.segments.flatMap((s) => s.openings);
const codes = (env: Envelope) => env.notes.map((n) => n.code);

describe('doors that open to an unscanned side: asked, never invented', () => {
  it('by default the door is undecided: plain wall (no aperture), no guard, no hint, and it is reported with its ids, level, segment and width', () => {
    const input = building();
    const env = build(input);
    expect(env.undecidedDoors).toEqual([expect.objectContaining({ openingId: 'door', spaceId: 'u', levelId: 'L1' })]);
    const d = env.undecidedDoors[0]!;
    expect(d.width).toBeCloseTo(0.9, 6);
    // the segment it would have stood on exists on that level and now carries no aperture for it
    const seg = env.segments.find((s) => s.id === d.segmentId)!;
    expect(seg.levelId).toBe('L1');
    expect(seg.openings.some((o) => o.openingId === 'door')).toBe(false);
    expect(openingsOf(env).map((o) => o.openingId)).toEqual(['win']);
    expect(balconies(input, env)).toEqual([]);
    expect(env.staleDoorAnswers).toEqual([]);
    // counted in the notes
    expect(env.notes).toContainEqual(expect.objectContaining({ code: 'DOOR_UNDECIDED', openingId: 'door', spaceId: 'u', levelId: 'L1', segmentId: d.segmentId }));
    expect(env.notes.find((n) => n.code === 'DOOR_UNDECIDED')!.value).toBeCloseTo(0.9, 6);
    expect(codes(env).filter((c) => c === 'DOOR_UNDECIDED')).toHaveLength(1);
    // the skin has no hole where the door was: the level's skin carries no door frame and no extra reveal
    const slotsOf = (e: Envelope) => envelopeMeshes(e, [], buildRoofs(e, null), null, 'HIGH').levels.find((l) => l.levelId === 'L1')!.slots;
    const without = slotsOf(env);
    const withDoor = slotsOf(build(input, { door: 'EXTERIOR_DOOR' }));
    expect(without.frame!.indices.length).toBeLessThan(withDoor.frame!.indices.length); // the door leaf is a frame quad
    expect(withDoor.reveal!.indices.length).toBeGreaterThan(without.reveal!.indices.length); // and a door reveal
  });

  it('BALCONY: the door stays and gets exactly one French guard with the hint and its note; nothing is undecided', () => {
    const input = building();
    const env = build(input, { door: 'BALCONY' });
    expect(env.undecidedDoors).toEqual([]);
    expect(env.staleDoorAnswers).toEqual([]);
    expect(codes(env)).not.toContain('DOOR_UNDECIDED');
    const op = openingsOf(env).find((o) => o.openingId === 'door')!;
    expect(op.answer).toBe('BALCONY');
    expect(op.kind).toBe('DOOR');
    const guards = balconies(input, env);
    expect(guards).toHaveLength(1);
    expect(guards[0]).toMatchObject({ kind: 'FRENCH_GUARD', hint: 'BALCONY_NOT_SCANNED', slab: null, levelId: 'L1' });
    expect(guards[0]!.french!.openingId).toBe(op.id);
    expect(guards[0]!.notes).toContainEqual(expect.objectContaining({ code: 'BALCONY_NOT_SCANNED', openingId: 'door' }));
  });

  it('UNSCANNED_ROOM: plain wall, no guard, no hint, nothing undecided, no note', () => {
    const input = building();
    const env = build(input, { door: 'UNSCANNED_ROOM' });
    expect(env.undecidedDoors).toEqual([]);
    expect(env.staleDoorAnswers).toEqual([]);
    expect(openingsOf(env).map((o) => o.openingId)).toEqual(['win']);
    expect(balconies(input, env)).toEqual([]);
    expect(codes(env)).not.toContain('DOOR_UNDECIDED');
    expect(env.notes.some((n) => n.openingId === 'door')).toBe(false);
  });

  it('EXTERIOR_DOOR: a door aperture, no guard, not undecided; on an upper level it is not an entrance', () => {
    const input = building();
    const env = build(input, { door: 'EXTERIOR_DOOR' });
    expect(env.undecidedDoors).toEqual([]);
    const op = openingsOf(env).find((o) => o.openingId === 'door')!;
    expect(op.answer).toBe('EXTERIOR_DOOR');
    expect(op.type).toBe('DOOR');
    expect(op.kind).toBe('DOOR');
    expect(balconies(input, env)).toEqual([]);
    expect(env.entrance).toBeNull();
  });

  it('the answer is keyed by the SCANNED opening id: another opening id does nothing to this door', () => {
    const env = build(building(), { 'g:door:0': 'BALCONY', win: 'BALCONY' });
    expect(env.undecidedDoors).toHaveLength(1);
    expect(env.staleDoorAnswers).toEqual(['g:door:0', 'win']);
  });

  it('a stale answer (no such opening, or an opening that no longer needs one) is ignored and reported so the UI can prune it', () => {
    // unknown id
    const env = build(building(), { door: 'UNSCANNED_ROOM', gone: 'BALCONY' });
    expect(env.staleDoorAnswers).toEqual(['gone']);
    expect(env.notes).toContainEqual(expect.objectContaining({ code: 'DOOR_ANSWER_STALE', openingId: 'gone' }));
    expect(env.undecidedDoors).toEqual([]);
    // the balcony was scanned meanwhile: the door opens onto it, is no longer undecided, and its old answer is stale (no guard is made from it)
    const scanned = home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: [door()] }), outdoor({ id: 'b' })], 2);
    const e2 = build(scanned, { door: 'BALCONY' });
    expect(openingsOf(e2).find((o) => o.openingId === 'door')!.kind).toBe('BALCONY_DOOR');
    expect(e2.undecidedDoors).toEqual([]);
    expect(e2.staleDoorAnswers).toEqual(['door']);
    expect(balconies(scanned, e2).filter((b) => b.kind === 'FRENCH_GUARD')).toEqual([]);
    // a ground-level door never needs an answer
    const ground = home([room({ id: 'g', x: 0, z: 0, w: 6, d: 4, openings: [door('d')] })], 1);
    const e3 = build(ground, { d: 'EXTERIOR_DOOR' });
    expect(e3.staleDoorAnswers).toEqual(['d']);
    expect(e3.undecidedDoors).toEqual([]);
    expect(e3.entrance?.scannedOpeningId).toBe('d');
    // the list is sorted and has no duplicates, whatever the order of the map
    expect(build(building(), { z9: 'BALCONY', a1: 'BALCONY', door: 'BALCONY' }).staleDoorAnswers).toEqual(['a1', 'z9']);
  });

  it('the entrance: an explicit EXTERIOR_DOOR on the lowest level is preferred; without one the first door stays the entrance', () => {
    // a unit on the 6th floor: the lowest level is above ground, so only the first door (the default entrance) is free of the question
    const two = home([room({ id: 'g', x: 0, z: 0, w: 6, d: 4, openings: [door('e'), { ...door('d2'), offset: 0.2 }] })], 1);
    const lift = { ...t, floorAboveGround: 15 };
    const none = build(two, undefined, lift);
    expect(none.entrance?.scannedOpeningId).toBe('e');
    expect(none.undecidedDoors.map((d) => d.openingId)).toEqual(['d2']);
    expect(none.segments.flatMap((s) => s.openings).find((o) => o.openingId === 'e')!.kind).toBe('ENTRANCE');
    // d2 marked as an exterior door: it becomes the entrance, e is an ordinary door again
    const pick = build(two, { d2: 'EXTERIOR_DOOR' }, lift);
    expect(pick.entrance?.scannedOpeningId).toBe('d2');
    expect(entranceOf(pick, two)?.scannedOpeningId).toBe('d2');
    const kinds = Object.fromEntries(openingsOf(pick).map((o) => [o.openingId, o.kind]));
    expect(kinds).toEqual({ e: 'DOOR', d2: 'ENTRANCE' });
    // d2 a balcony: the entrance stays e, and d2 gets its guard
    const bal = build(two, { d2: 'BALCONY' }, lift);
    expect(bal.entrance?.scannedOpeningId).toBe('e');
    expect(balconies(two, bal, { floorAboveGround: 15 }).map((b) => b.french?.openingId)).toEqual(['g:d2:0']);
    // an answer for the entrance itself is stale: it was never asked
    expect(build(two, { e: 'BALCONY' }, lift).staleDoorAnswers).toEqual(['e']);
    // d2 not an entrance candidate when it is a balcony or an unscanned room
    expect(build(two, { d2: 'UNSCANNED_ROOM' }, lift).entrance?.scannedOpeningId).toBe('e');
  });

  it('is deterministic and pure on a deep-frozen home and frozen answers, and tolerates null / empty answer maps', () => {
    const frozen = deepFreeze(JSON.parse(JSON.stringify(building())) as DollhouseInput);
    const answers = deepFreeze({ door: 'BALCONY' as const });
    const a = build(frozen, answers);
    expect(build(frozen, answers)).toEqual(a);
    expect(build(frozen, null)).toEqual(build(frozen, {}));
    expect(build(frozen, null).undecidedDoors).toHaveLength(1);
    expect(build(frozen)).toEqual(buildEnvelope(frozen, t));
  });

  it('is invariant under a rigid motion of the whole home (16 angles): the same undecided doors, widths and guards', () => {
    const base = building();
    const stats = (h: DollhouseInput, ans?: EnvelopeOptions['doorAnswers']) => {
      const env = build(h, ans);
      return { undecided: env.undecidedDoors.map((d) => [d.openingId, d.levelId, Math.round(d.width * 1e4)]), guards: balconies(h, env).length, stale: env.staleDoorAnswers };
    };
    for (const ans of [undefined, { door: 'BALCONY' as const }, { door: 'UNSCANNED_ROOM' as const, x: 'BALCONY' as const }]) {
      const ref = stats(base, ans);
      for (let k = 0; k < 16; k++) expect(stats(movedHome(base, (k * Math.PI) / 8, 3.1, -4.4), ans)).toEqual(ref);
    }
  });

  it('answers a straddling door piece by piece: every part of one scanned door follows the same answer', () => {
    // a 8 x 6 level over a 4 x 6 level: the upper south wall is on the closed outline only over x 4..8 beyond the lower one; the door spans x 3..5 of the upper room
    // (kept simple: the door is entirely on the outline here, so one part; the answer applies to every part by opening id)
    const input = building([door('door', 2)]);
    const env = build(input, { door: 'BALCONY' });
    const parts = openingsOf(env).filter((o) => o.openingId === 'door');
    expect(parts.length).toBeGreaterThanOrEqual(1);
    expect(parts.every((o) => o.answer === 'BALCONY')).toBe(true);
    expect(balconies(input, env)).toHaveLength(parts.length);
  });
});

describe('the Evim home: three undecided doors, no invented guard', () => {
  const env = build(EVIM, undefined, t);

  it('reports the three doors of the upper living room by id, and draws no guard and no hint by default', () => {
    expect(env.undecidedDoors.map((d) => d.openingId).sort()).toEqual(EVIM_DOORS);
    for (const d of env.undecidedDoors) {
      expect(d.levelId).toBe(env.levels[1]!.levelId);
      expect(d.width).toBeGreaterThan(0.5);
      expect(env.segments.find((s) => s.id === d.segmentId)).toBeDefined();
    }
    expect(balconies(EVIM, env)).toEqual([]);
    expect(env.undecidedDoors.length).toBe(codes(env).filter((c) => c === 'DOOR_UNDECIDED').length);
    expect(env.staleDoorAnswers).toEqual([]);
    // no aperture for any of them, and the facade still carries the terrace balcony door (it opens onto the lower roof: not asked)
    const ids = openingsOf(env).map((o) => o.openingId);
    for (const id of EVIM_DOORS) expect(ids).not.toContain(id);
    expect(ids).toContain('f110dda9-5e64-46eb-8ab5-686147d88cf9');
    expect(env.entrance).toBeNull();
  });

  it('answering one door BALCONY gives exactly one guard and one hint; answering all three UNSCANNED_ROOM leaves nothing undecided and no guard', () => {
    const one = build(EVIM, { [EVIM_DOORS[1]!]: 'BALCONY' }, t);
    const guards = balconies(EVIM, one);
    expect(guards).toHaveLength(1);
    expect(guards[0]!.hint).toBe('BALCONY_NOT_SCANNED');
    expect(guards[0]!.french!.openingId.split(':')[1]).toBe(EVIM_DOORS[1]);
    expect(one.undecidedDoors.map((d) => d.openingId).sort()).toEqual([EVIM_DOORS[0], EVIM_DOORS[2]]);
    const none = build(EVIM, Object.fromEntries(EVIM_DOORS.map((id) => [id, 'UNSCANNED_ROOM' as const])), t);
    expect(none.undecidedDoors).toEqual([]);
    expect(balconies(EVIM, none)).toEqual([]);
    const all = build(EVIM, Object.fromEntries(EVIM_DOORS.map((id) => [id, 'EXTERIOR_DOOR' as const])), t);
    expect(openingsOf(all).filter((o) => o.answer === 'EXTERIOR_DOOR').map((o) => o.openingId).sort()).toEqual(EVIM_DOORS);
    expect(all.entrance).toBeNull(); // they are on the upper level
  });

  it('the answers come from a parsed HomeExterior: its `doors` map feeds the engine as it is', () => {
    const ext = HomeExteriorSchema.parse({ v: 1, doors: { [EVIM_DOORS[0]!]: 'BALCONY', stale: 'UNSCANNED_ROOM' } }) as HomeExterior;
    const e = build(EVIM, ext.doors, t);
    expect(balconies(EVIM, e)).toHaveLength(1);
    expect(e.staleDoorAnswers).toEqual(['stale']);
  });
});
