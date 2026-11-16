import { describe, expect, it } from 'vitest';
import { rotateY, spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { balconies } from './envelopeBalconies';
import { buildEnvelope } from './envelopeFacade';
import { buildBuildingRoofsUntrimmed, resolveBuildingRoofSettings, buildBuildingRoofs, resolveRoofSettings } from './envelopeRoof';
import { envelopeMeshes } from './envelopeMeshes';
import { roomInfo } from './homeShell';
import { multiArea, intersectMulti, offsetMulti, unionMulti, type MultiPoly2 } from './offsetRing';
import { surroundingsGroundOf, surroundingsInputFor, surroundingsLayout } from './surroundings';
import { placeOutline } from './buildingMassing';
import {
  balconyGuardAnswers,
  buildBuildingEnvelope,
  buildingDollhouse,
  BUILDING_LEVEL_RULES,
  type BuildingFacadeBody,
  type BuildingFacadeOpening,
  type BuildingFacadeRoom,
  type BuildingFacadeUnit,
} from './buildingExterior';
import { syntheticBuildingRooms } from './buildingSynthetic';

/**
 * P3-8e S1 (docs/tasks/mobile/P3-8e-building-exterior.md, Rev 2): the engine adapter that composes a building-frame `DollhouseInput` from the
 * placed units' rooms and runs the P3-9 chain on it. Geometry only; every unit sits in its own home frame and is moved by its placement.
 */

// ───────────────────────────── kit ─────────────────────────────

const win = (id: string, wallIndex: number, offset: number, width = 1.2): BuildingFacadeOpening => ({ id, wallIndex, type: 'WINDOW', kind: 'WINDOW', width, height: 1.3, sillHeight: 0.9, offset });
const door = (id: string, wallIndex: number, offset: number): BuildingFacadeOpening => ({ id, wallIndex, type: 'DOOR', kind: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset });

/** A box room whose building-frame (when the unit placement is `{b, bRot}`) corner is `(x0, z0)`: the home-frame pose is turned back by `bRot`. */
function roomAt(id: string, homeLevelId: string, x0: number, z0: number, w: number, d: number, place: { bx: number; bz: number; bRotationY: number; by?: number }, over: Partial<BuildingFacadeRoom> = {}): BuildingFacadeRoom {
  const [hx, hz] = rotateY([x0 - place.bx, z0 - place.bz], -place.bRotationY);
  return {
    id,
    homeLevelId,
    kind: 'ROOM',
    roomType: null,
    x: hx,
    z: hz,
    rotationY: -place.bRotationY,
    elevation: 0,
    ceilingHeight: 2.6,
    floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]],
    openings: [],
    ...over,
  };
}

const LEVELS = (n: number, extra: Record<number, string> = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: `B${i}`, kind: extra[i] ?? (i === 0 ? 'GROUND' : 'NORMAL'), sortOrder: i, elevation: i * 3 }));

interface UnitSpec {
  homeId: string;
  /** building level index -> rooms `[x0, z0, w, d, openings]` in the BUILDING frame */
  rooms: Record<number, [number, number, number, number, BuildingFacadeOpening[]?][]>;
  place?: { bx: number; bz: number; bRotationY: number };
  by?: number;
  kind?: string;
  homeDoorAnswers?: BuildingFacadeUnit['homeDoorAnswers'];
}

function unitOf(levels: { id: string; elevation: number }[], spec: UnitSpec): BuildingFacadeUnit {
  const place = { bx: 0, bz: 0, bRotationY: 0, ...spec.place };
  const by = spec.by ?? 0;
  const rooms: BuildingFacadeRoom[] = [];
  const homeLevels: BuildingFacadeUnit['homeLevels'] = [];
  for (const [li, list] of Object.entries(spec.rooms)) {
    const level = levels[Number(li)]!;
    const hl = `${spec.homeId}:HL${li}`;
    // the home level stands at `level.elevation - by` in the home frame
    homeLevels.push({ id: hl, elevation: level.elevation - by, buildingLevelId: level.id });
    list.forEach(([x0, z0, w, d, openings], i) => rooms.push(roomAt(`${spec.homeId}/L${li}r${i}`, hl, x0, z0, w, d, place, { openings: openings ?? [] })));
  }
  return { homeId: spec.homeId, kind: spec.kind ?? 'FLAT', placement: place, by, homeLevels, rooms, ...(spec.homeDoorAnswers ? { homeDoorAnswers: spec.homeDoorAnswers } : {}) };
}

const body = (levels: BuildingFacadeBody['levels'], units: BuildingFacadeUnit[]): BuildingFacadeBody => ({ levels, units });

/** Two 6 x 5 flats side by side `gap` apart on every one of `n` levels, a window on the south, north and outer side wall of each. */
function twoFlats(n: number, gap: number, place: (u: number) => { bx: number; bz: number; bRotationY: number } = () => ({ bx: 0, bz: 0, bRotationY: 0 })): BuildingFacadeBody {
  const levels = LEVELS(n);
  const units = [0, 1].map((u) => {
    const x0 = u * (6 + gap);
    const rooms: UnitSpec['rooms'] = {};
    for (let l = 0; l < n; l++) {
      const id = `u${u}l${l}`;
      rooms[l] = [[x0, 0, 6, 5, [win(`${id}-s`, 0, 2), win(`${id}-n`, 2, 2), win(`${id}-${u === 0 ? 'w' : 'e'}`, u === 0 ? 3 : 1, 1.5), win(`${id}-p`, u === 0 ? 1 : 3, 1.5)]]];
    }
    return unitOf(levels, { homeId: `U${u}`, rooms, place: place(u) });
  });
  return body(levels, units);
}

const area = (mp: MultiPoly2): number => multiArea(mp);
const perimeter = (mp: MultiPoly2): number => mp.reduce((s, poly) => s + poly.reduce((t, ring) => t + ring.reduce((u, p, i) => u + Math.hypot(ring[(i + 1) % ring.length]![0] - p[0], ring[(i + 1) % ring.length]![1] - p[1]), 0), 0), 0);

// ───────────────────────────── the adapter ─────────────────────────────

describe('buildingDollhouse: poses, heights, ids', () => {
  it('a room moved by the unit placement equals `placeOutline` of its home-frame polygon (rotate, then translate), for several turns', () => {
    for (const bRotationY of [0, 0.7, Math.PI / 2, Math.PI, -2.3]) {
      const levels = LEVELS(1);
      const place = { bx: 13.7, bz: -8.4, bRotationY };
      const u: BuildingFacadeUnit = {
        homeId: 'H', kind: 'FLAT', placement: place, by: 0, homeLevels: [{ id: 'HL', elevation: 0, buildingLevelId: 'B0' }],
        rooms: [{ id: 'r', homeLevelId: 'HL', kind: 'ROOM', roomType: null, x: 2.5, z: -1.25, rotationY: 0.3, elevation: 0, ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [] }],
      };
      const d = buildingDollhouse(body(levels, [u]));
      expect(d.ok).toBe(true);
      const s = d.input.spaces[0]!;
      const level = d.input.levels[0]!;
      const got = s.room.floorPolygon.map((p) => spaceToHome(s, level.elevation, p)).map((h) => [h.x, h.z] as Vec2);
      const home = u.rooms[0]!.floorPolygon.map((p) => spaceToHome({ x: 2.5, z: -1.25, rotationY: 0.3, elevation: 0 }, 0, p)).map((h) => [h.x, h.z] as Vec2);
      const want = placeOutline([[home]], place)[0]![0]!;
      got.forEach((p, i) => {
        expect(p[0]).toBeCloseTo(want[i]![0], 9);
        expect(p[1]).toBeCloseTo(want[i]![1], 9);
      });
    }
  });

  it('heights: y0 = by + home level elevation + room elevation (the building level elevation drops out)', () => {
    const levels = LEVELS(2);
    const u = unitOf(levels, { homeId: 'H', rooms: { 1: [[0, 0, 4, 4]] }, by: 0.18 });
    const d = buildingDollhouse(body(levels, [u]));
    const info = roomInfo(d.input.spaces[0]!, d.input.levels.find((l) => l.id === 'B1')!.elevation);
    expect(info.y0).toBeCloseTo(3, 9); // by 0.18 + home level elevation (3 - 0.18)
    expect(info.top).toBeCloseTo(3 + 2.6, 9);
    const odd = { ...u, rooms: u.rooms.map((r) => ({ ...r, elevation: 0.15 })) };
    const d2 = buildingDollhouse(body(levels, [odd]));
    expect(roomInfo(d2.input.spaces[0]!, 3).y0).toBeCloseTo(3.15, 9);
  });

  it('composes `connections: []`, `stairs: []`, entrance NONE, the level floors and the unit of every space', () => {
    const b = twoFlats(2, 0.2);
    const d = buildingDollhouse(b);
    expect(d.input.connections).toEqual([]);
    expect(d.options.stairs).toEqual([]);
    expect(d.options.entrance).toBe('NONE');
    expect(d.options.levelFloors).toEqual({ B0: 0, B1: 3 });
    expect(d.options.building?.unitOf['U0/L0r0']).toBe('U0');
    expect(d.input.spaces.every((s) => s.placed && !s.room.invalid)).toBe(true);
    expect(d.input.spaces).toHaveLength(4);
  });

  it('unplaced units and unmapped home levels contribute nothing and are listed', () => {
    const b = twoFlats(2, 0.2);
    b.units[1] = { ...b.units[1]!, placement: null };
    b.units[0] = { ...b.units[0]!, homeLevels: b.units[0]!.homeLevels.map((l) => (l.id.endsWith('HL1') ? { ...l, buildingLevelId: null } : l)) };
    const d = buildingDollhouse(b);
    expect(d.input.spaces.map((s) => s.id)).toEqual(['U0/L0r0']);
    expect(d.notes.map((n) => n.code).sort()).toEqual(['LEVEL_UNMAPPED', 'UNIT_UNPLACED']);
  });

  it('id collision fails closed: no envelope, a note naming the id, nothing dropped silently', () => {
    const b = twoFlats(1, 0.2);
    b.units[1]!.rooms[0] = { ...b.units[1]!.rooms[0]!, id: b.units[0]!.rooms[0]!.id };
    const d = buildingDollhouse(b);
    expect(d.ok).toBe(false);
    expect(d.notes).toContainEqual(expect.objectContaining({ code: 'ID_COLLISION', id: 'U0/L0r0' }));
    const r = buildBuildingEnvelope(b, {});
    expect(r.ok).toBe(false);
    expect(r.envelope).toBeNull();
    expect(r.ground).toBeNull();
    expect(r.notes.some((n) => n.code === 'ID_COLLISION')).toBe(true);
    // an opening id used twice would mix up the door answers (keyed by opening id alone)
    const c = twoFlats(1, 0.2);
    c.units[1]!.rooms[0]!.openings[0] = { ...c.units[1]!.rooms[0]!.openings[0]!, id: c.units[0]!.rooms[0]!.openings[0]!.id };
    const e = buildBuildingEnvelope(c, {});
    expect(e.ok).toBe(false);
    expect(e.notes).toContainEqual(expect.objectContaining({ code: 'ID_COLLISION', id: c.units[0]!.rooms[0]!.openings[0]!.id }));
  });
});

// ───────────────────────────── the envelope in a building frame ─────────────────────────────

describe('buildBuildingEnvelope: rotated placements and the same building in another frame', () => {
  const sig = (b: BuildingFacadeBody) => {
    const r = buildBuildingEnvelope(b, { wallThickness: 0.3 });
    expect(r.ok).toBe(true);
    const env = r.envelope!;
    const ops = env.segments.flatMap((s) => s.openings);
    return {
      levels: env.levels.length,
      outer: env.levels.map((l) => area(l.outer)),
      perimeter: env.levels.map((l) => perimeter(l.outer)),
      segmentLength: env.levels.map((l) => env.segments.filter((s) => s.levelId === l.levelId).reduce((t, s) => t + s.length, 0)),
      openings: ops.length,
      widths: ops.map((o) => Math.round((o.u1 - o.u0) * 1e6) / 1e6).sort((a, b2) => a - b2),
    };
  };

  it('every unit turned about its own origin (the geometry in the building frame unchanged) gives the same envelope', () => {
    const levels = LEVELS(2);
    const make = (turn: (u: number) => { bx: number; bz: number; bRotationY: number }) =>
      body(levels, [0, 1, 2].map((u) => {
        const x0 = u * 6.2;
        const rooms: UnitSpec['rooms'] = {};
        for (let l = 0; l < 2; l++) rooms[l] = [[x0, 0, 6, 5, [win(`u${u}l${l}s`, 0, 2), win(`u${u}l${l}n`, 2, 2), win(`u${u}l${l}x`, u === 0 ? 3 : u === 2 ? 1 : 0, 1.5)]]];
        return unitOf(levels, { homeId: `U${u}`, rooms, place: turn(u) });
      }));
    const base = sig(make(() => ({ bx: 0, bz: 0, bRotationY: 0 })));
    const turns = [0, 0.7, Math.PI / 2, Math.PI];
    const turned = sig(make((u) => ({ bx: 13.7 + u, bz: -8.4 - u, bRotationY: turns[(u + 1) % 4]! })));
    expect(turned.levels).toBe(base.levels);
    turned.outer.forEach((a, i) => expect(a).toBeCloseTo(base.outer[i]!, 6));
    expect(turned.openings).toBe(base.openings);
    expect(turned.widths).toEqual(base.widths);
  });

  it('the whole building turned and shifted: areas equal within 1e-6, segment lengths sum to the ring perimeter, same openings', () => {
    const a = twoFlats(3, 0.2);
    const base = sig(a);
    for (const [theta, dx, dz] of [[0.7, 13.7, -8.4], [Math.PI / 2, -3, 5], [Math.PI, 0, 0], [2.1, 31, -17]] as const) {
      const turned: BuildingFacadeBody = {
        ...a,
        units: a.units.map((u) => {
          const [bx, bz] = rotateY([u.placement!.bx, u.placement!.bz], theta);
          return { ...u, placement: { bx: bx + dx, bz: bz + dz, bRotationY: u.placement!.bRotationY + theta } };
        }),
      };
      const t = sig(turned);
      t.outer.forEach((v, i) => expect(v, `theta ${theta}`).toBeCloseTo(base.outer[i]!, 6));
      expect(t.openings).toBe(base.openings);
      expect(t.widths).toEqual(base.widths);
      t.segmentLength.forEach((len, i) => expect(len, `theta ${theta}`).toBeCloseTo(t.perimeter[i]!, 2));
    }
  });

  it('is deterministic: the same body twice gives deep-equal envelopes', () => {
    const b = twoFlats(3, 0.2);
    expect(buildBuildingEnvelope(b, {})).toEqual(buildBuildingEnvelope(structuredClone(b), {}));
  });
});

describe('buildBuildingEnvelope: units with gaps (hand placement)', () => {
  const outerOf = (gap: number) => buildBuildingEnvelope(twoFlats(2, gap), { wallThickness: 0.3 });

  it('a 0.35 m slot between two units gives ONE facade run with no notch (4 segments per level)', () => {
    const r = outerOf(0.35);
    for (const lv of r.envelope!.levels) {
      expect(lv.outer).toHaveLength(1);
      expect(lv.outer[0]).toHaveLength(1);
      expect(r.envelope!.segments.filter((s) => s.levelId === lv.levelId)).toHaveLength(4);
    }
  });
  it('gaps up to 0.9 m (a 0.3 m slot after growth) are closed; a 1.6 m gap stays a notch', () => {
    for (const g of [0.1, 0.5, 0.9]) expect(outerOf(g).envelope!.segments.filter((s) => s.levelId === 'B0'), `gap ${g}`).toHaveLength(4);
    expect(outerOf(1.6).envelope!.segments.filter((s) => s.levelId === 'B0').length).toBeGreaterThan(4);
  });
  it('windows on the party walls vanish; the ones on the outside stay', () => {
    const r = buildBuildingEnvelope(twoFlats(2, 0.35), { wallThickness: 0.3 });
    const env = r.envelope!;
    const ids = env.segments.flatMap((s) => s.openings.map((o) => o.openingId));
    for (const l of [0, 1]) {
      expect(ids).toContain(`u0l${l}-w`);
      expect(ids).toContain(`u1l${l}-e`);
      expect(ids).not.toContain(`u0l${l}-p`);
      expect(ids).not.toContain(`u1l${l}-p`);
    }
  });
  it('a window facing a notch stays, a window facing a filled hole is dropped (the unscanned common core)', () => {
    // five flats round a 4 x 4 m core (hole) and a 1.2 m wide light well open to the south
    const levels = LEVELS(2);
    const geo: [number, number, number, number, string, number][] = [
      // x0, z0, w, d, name, wall index of the window that faces the core / the well
      [0, 0, 6, 5, 'a', 1], // west block; its east wall faces the well (x = 6.0 .. 7.2)
      [7.2, 0, 6, 5, 'b', 3], // east block; its west wall faces the well
      [0, 5.2, 13.2, 3, 'c', 0], // south block spans over the well
    ];
    const units = geo.map(([x0, z0, w, d, name, wi], i) => unitOf(levels, { homeId: name, rooms: { 0: [[x0, z0, w, d, [win(`${name}-core`, wi, 1.5), win(`${name}-out`, i === 2 ? 2 : 0, 1.5)]]], 1: [[x0, z0, w, d, [win(`${name}-core1`, wi, 1.5), win(`${name}-out1`, i === 2 ? 2 : 0, 1.5)]]] } }));
    const r = buildBuildingEnvelope(body(levels, units), { wallThickness: 0.3 });
    const ids = r.envelope!.segments.flatMap((s) => s.openings.map((o) => o.openingId));
    // the well is 1.2 m wide, grown by 0.3 each side it is 0.6 m: still a notch (open to the outside at z = 0), its windows stay
    expect(ids).toContain('a-core');
    expect(ids).toContain('b-core');
    // a hole: four units round a 3 x 3 m courtyard that no scan covers
    const ring: [number, number, number, number, string, number][] = [
      [0, 0, 9, 3, 'n', 0], [0, 3, 3, 3, 'w', 3], [6, 3, 3, 3, 'e', 1], [0, 6, 9, 3, 's', 2],
    ];
    const u2 = ring.map(([x0, z0, w, d, name, wi]) => unitOf(levels, { homeId: name, rooms: { 0: [[x0, z0, w, d, [win(`${name}-in`, name === 'n' ? 2 : name === 's' ? 0 : name === 'w' ? 1 : 3, 1.2), win(`${name}-out`, name === 'n' ? 0 : name === 's' ? 2 : name === 'w' ? 3 : 1, 1.2)]]] } }));
    const h = buildBuildingEnvelope(body(levels, u2), { wallThickness: 0.3 });
    const hid = h.envelope!.segments.flatMap((s) => s.openings.map((o) => o.openingId));
    for (const n of ['n', 'w', 'e', 's']) {
      expect(hid, `${n}-out`).toContain(`${n}-out`);
      expect(hid, `${n}-in`).not.toContain(`${n}-in`);
    }
    expect(h.envelope!.levels[0]!.outer.every((poly) => poly.length === 1)).toBe(true); // every hole filled
    expect(h.notes).toContainEqual(expect.objectContaining({ code: 'BUILDING_HOLE_FILLED', levelId: 'B0' }));
  });
});

describe('buildBuildingEnvelope: heights, steps, missing units, duplex', () => {
  it('units of different heights: the skin spans the building levels, whatever the unit floors are (`levelFloors`)', () => {
    const levels = LEVELS(3);
    const mk = (id: string, x0: number, by: number, elev: number, ceiling: number) =>
      unitOf(levels, { homeId: id, by, rooms: { 0: [[x0, 0, 6, 5, [win(`${id}0`, 0, 2)]]], 1: [[x0, 0, 6, 5, [win(`${id}1`, 0, 2)]]], 2: [[x0, 0, 6, 5, [win(`${id}2`, 0, 2)]]] } });
    const a = mk('A', 0, 0, 0, 2.6);
    const b = mk('B', 6.2, 0.15, 0, 3.1);
    b.rooms = b.rooms.map((r) => ({ ...r, ceilingHeight: 3.1 }));
    const r = buildBuildingEnvelope(body(levels, [a, b]), { wallThickness: 0.3 });
    const env = r.envelope!;
    expect(env.levels.map((l) => l.floorY)).toEqual([0, 3, 6]);
    // baseY is the lower of the level floor and the lowest unit floor, minus the slab under it; the unit that is 0.15 m high does not lift the skin
    env.levels.forEach((l, i) => expect(l.baseY).toBeCloseTo(i * 3 - 0.1, 9));
    // the level below ends where the next one begins: the terrace/cap rule reads the real next floor
    expect(env.levels[0]!.nextFloorY).toBe(3);
    expect(env.levels[1]!.aboveLevelId).toBe('B2');
    // levelFloors off (a plain home call) takes the lower median of the unit floors instead
    const raw = buildEnvelope(buildingDollhouse(body(levels, [a, b])).input, { wallThickness: 0.3, building: { unitOf: {} }, entrance: 'NONE', stairs: [] });
    expect(raw.levels.map((l) => l.floorY)).toEqual([0, 3, 6]);
    const skewed = body(levels, [{ ...a, by: 0.15 }, { ...b, by: 0.3 }]); // every unit floor 0.15 m above its building level
    const skew = buildEnvelope(buildingDollhouse(skewed).input, { wallThickness: 0.3, stairs: [] });
    expect(skew.levels[0]!.floorY).toBeCloseTo(0.15, 9); // today's rule (a home): the unit floors decide
    expect(buildBuildingEnvelope(skewed, { wallThickness: 0.3 }).envelope!.levels[0]!.floorY).toBe(0); // the building's: the level elevation
    // the lowest unit floor is 0.15 m above the level, so the ground plane (what the surroundings use: `floorAboveGround` of the envelope under the slab) is 0.15 m under
    // the slab underside (-0.1): the skin reaches down to it (plinth, P3-8e review), instead of floating 0.15 m above the lawn
    const sk = buildBuildingEnvelope(skewed, { wallThickness: 0.3 }).envelope!.levels[0]!;
    expect(sk.baseY).toBeCloseTo(-0.25, 9);
    expect(sk.plinthDrop).toBeCloseTo(0.15, 9);
    expect(r.envelope!.notes.every((n) => n.code !== ('ELEVATION_MISMATCH' as never))).toBe(true);
  });

  it('a stepped top: a 6-storey wing next to a 3-storey wing gets two ROOF patches under scope WINGS (and one TERRACE under TOP)', () => {
    const levels = LEVELS(6);
    const tall = unitOf(levels, { homeId: 'T', rooms: Object.fromEntries([0, 1, 2, 3, 4, 5].map((l) => [l, [[0, 0, 8, 8, [win(`t${l}`, 0, 3)]]]])) });
    const low = unitOf(levels, { homeId: 'L', rooms: Object.fromEntries([0, 1, 2].map((l) => [l, [[8.2, 0, 8, 8, [win(`l${l}`, 0, 3)]]]])) });
    const r = buildBuildingEnvelope(body(levels, [tall, low]), { wallThickness: 0.3 });
    const env = r.envelope!;
    const wings = buildBuildingRoofs(env, resolveBuildingRoofSettings({ type: 'FLAT' }));
    const roofLevels = wings.filter((x) => x.requested !== 'FLAT' || true).map((x) => x.levelId);
    expect(roofLevels).toContain('B5');
    expect(roofLevels).toContain('B2');
    const hip = buildBuildingRoofs(env, resolveBuildingRoofSettings({ type: 'HIP' }));
    const hipKinds = hip.map((x) => [x.levelId, x.requested] as const);
    expect(hipKinds).toContainEqual(['B5', 'HIP']);
    expect(hipKinds).toContainEqual(['B2', 'HIP']);
    const top = buildBuildingRoofs(env, resolveBuildingRoofSettings({ type: 'HIP', scope: 'TOP' }));
    expect(top.find((x) => x.levelId === 'B2')!.requested).toBe('FLAT'); // a terrace: no pitched roof
    expect(top.find((x) => x.levelId === 'B5')!.requested).toBe('HIP');
  });

  it('a 2 m setback in front of a penthouse stays a TERRACE under WINGS; an 8 m one is roofed', () => {
    const levels = LEVELS(3);
    const mk = (depth: number) => buildBuildingEnvelope(body(levels, [
      unitOf(levels, { homeId: 'P', rooms: { 0: [[0, 0, 12, 10, [win('p0', 0, 3)]]], 1: [[0, 0, 12, 10, [win('p1', 0, 3)]]], 2: [[0, 10 - depth, 12, depth, [win('p2', 0, 3)]]] } }),
    ]), { wallThickness: 0.3 }).envelope!;
    const narrow = buildBuildingRoofs(mk(8), resolveBuildingRoofSettings({ type: 'HIP' }));
    expect(narrow.find((x) => x.levelId === 'B1')!.requested).toBe('FLAT'); // the strip in front of an 8 m penthouse is 2 m (+ the wall): mean width below 4 m: a terrace
    expect(narrow.find((x) => x.levelId === 'B2')!.requested).toBe('HIP');
    const wide = buildBuildingRoofs(mk(2), resolveBuildingRoofSettings({ type: 'HIP' }));
    expect(wide.find((x) => x.levelId === 'B1')!.requested).toBe('HIP'); // the strip is 8 m wide: a roof
  });

  it('no roof crosses a higher skin: edges against a higher wing get no overhang (and the home roof of the same plan does)', () => {
    const levels = LEVELS(6);
    const tall = unitOf(levels, { homeId: 'T', rooms: Object.fromEntries([0, 1, 2, 3, 4, 5].map((l) => [l, [[0, 0, 8, 8, [win(`t${l}`, 0, 3)]]]])) });
    const low = unitOf(levels, { homeId: 'L', rooms: Object.fromEntries([0, 1, 2].map((l) => [l, [[8.2, 0, 8, 8, [win(`l${l}`, 0, 3)]]]])) });
    const env = buildBuildingEnvelope(body(levels, [tall, low]), { wallThickness: 0.3 }).envelope!;
    const settings = resolveBuildingRoofSettings({ type: 'HIP', overhang: 0.8 });
    const higherOf = (levelId: string): MultiPoly2 => {
      const floor = env.levels.find((l) => l.levelId === levelId)!.floorY;
      return unionMulti(env.levels.filter((l) => l.floorY > floor + 0.05).map((l) => offsetMulti(l.outer, -0.06)));
    };
    const crossing = (roofs: ReturnType<typeof buildBuildingRoofs>): number => Math.max(0, ...roofs.map((r) => {
      const region = higherOf(r.levelId);
      return region.length === 0 ? 0 : r.cells.reduce((s, c) => s + multiArea(intersectMulti([[c.ring, ...c.holes]], region)), 0);
    }));
    expect(crossing(buildBuildingRoofsUntrimmed(env, settings)), 'the uncut roof does reach into the higher wing (the test is not vacuous)').toBeGreaterThan(0.1);
    expect(crossing(buildBuildingRoofs(env, settings))).toBeLessThan(1e-6);
    // the free edges keep their overhang
    const low2 = buildBuildingRoofs(env, settings).find((r) => r.levelId === 'B2')!;
    const xs = low2.cells.flatMap((c) => c.ring.map((p) => p[0]));
    expect(Math.max(...xs)).toBeGreaterThan(16.2 + 0.3 + 0.5); // east side: eave 0.8 beyond the 0.3 wall
  });

  it('the trimmed roofs of a stepped building mesh: HIP and GABLE, HIGH and LOW, finite positions, valid indices, a roof slot on both wings', () => {
    const levels = LEVELS(6);
    const tall = unitOf(levels, { homeId: 'T', rooms: Object.fromEntries([0, 1, 2, 3, 4, 5].map((l) => [l, [[0, 0, 8, 8, [win(`t${l}`, 0, 3)]]]])) });
    const low = unitOf(levels, { homeId: 'L', rooms: Object.fromEntries([0, 1, 2].map((l) => [l, [[8.2, 0, 8, 8, [win(`l${l}`, 0, 3)]]]])) });
    const r = buildBuildingEnvelope(body(levels, [tall, low]), { wallThickness: 0.3 });
    const env = r.envelope!;
    const bal = balconies(r.dollhouse.input, env, { floorAboveGround: env.floorAboveGround });
    for (const type of ['HIP', 'GABLE'] as const) {
      const roofs = buildBuildingRoofs(env, resolveBuildingRoofSettings({ type, overhang: 0.8 }));
      for (const detail of ['HIGH', 'LOW'] as const) {
        const m = envelopeMeshes(env, bal, roofs, null, detail);
        for (const lv of ['B2', 'B5']) {
          const roof = m.levels.find((x) => x.levelId === lv)?.slots.roof;
          expect(roof, `${type} ${detail} ${lv}`).toBeDefined();
          expect(roof!.indices.length, `${type} ${detail} ${lv}`).toBeGreaterThan(0);
        }
        for (const lv of m.levels) {
          for (const mesh of Object.values(lv.slots)) {
            expect(Array.from(mesh!.positions).every(Number.isFinite)).toBe(true);
            expect(Array.from(mesh!.indices).every((i) => i >= 0 && i < mesh!.positions.length / 3)).toBe(true);
            expect(mesh!.indices.length % 3).toBe(0);
          }
        }
      }
    }
  });

  it('a missing unit leaves its part of the level empty; a level with no unit at all is absent and the one above it is flagged unsupported', () => {
    const levels = LEVELS(3);
    const full = (id: string, x0: number, ls: number[]) => unitOf(levels, { homeId: id, rooms: Object.fromEntries(ls.map((l) => [l, [[x0, 0, 6, 5, [win(`${id}${l}`, 0, 2)]]]])) });
    const r = buildBuildingEnvelope(body(levels, [full('A', 0, [0, 1, 2]), full('B', 6.2, [0, 2])]), { wallThickness: 0.3 });
    const env = r.envelope!;
    expect(env.levels.map((l) => l.levelId)).toEqual(['B0', 'B1', 'B2']);
    expect(area(env.levels[1]!.outer)).toBeLessThan(area(env.levels[0]!.outer) - 5);
    const gone = buildBuildingEnvelope(body(levels, [full('A', 0, [0, 2])]), { wallThickness: 0.3 });
    expect(gone.envelope!.levels.map((l) => l.levelId)).toEqual(['B0', 'B2']);
    expect(gone.notes).toContainEqual(expect.objectContaining({ code: 'LEVEL_UNSUPPORTED', levelId: 'B2' }));
    expect(r.notes.some((n) => n.code === 'LEVEL_UNSUPPORTED')).toBe(false);
  });

  it('a duplex unit that spans two building levels is skinned on both, with its windows on both', () => {
    const levels = LEVELS(2);
    const d = unitOf(levels, { homeId: 'D', rooms: { 0: [[0, 0, 6, 5, [win('d0a', 0, 2), win('d0b', 2, 2)]]], 1: [[0, 0, 6, 5, [win('d1a', 0, 2), win('d1b', 2, 2)]]] } });
    const r = buildBuildingEnvelope(body(levels, [d]), { wallThickness: 0.3 });
    const env = r.envelope!;
    expect(env.levels.map((l) => l.levelId)).toEqual(['B0', 'B1']);
    for (const l of ['B0', 'B1']) expect(env.segments.filter((s) => s.levelId === l).flatMap((s) => s.openings)).toHaveLength(2);
    expect(env.levels[0]!.aboveLevelId).toBe('B1');
  });
});

// ───────────────────────────── level kinds ─────────────────────────────

describe('level kinds', () => {
  const flat = (levels: BuildingFacadeBody['levels'], idx: number[], extra: (l: number) => Partial<BuildingFacadeRoom> = () => ({})): BuildingFacadeBody => {
    const u = unitOf(levels, { homeId: 'U', rooms: Object.fromEntries(idx.map((l) => [l, [[0, 0, 6, 5, [win(`w${l}`, 0, 2)]]]])) });
    u.rooms = u.rooms.map((r, i) => ({ ...r, ...extra(idx[i]!) }));
    return body(levels, [u]);
  };
  it('the rule table: basements are left out, a mezzanine never stands in the stack, the rest is skinned', () => {
    expect(BUILDING_LEVEL_RULES).toEqual({
      BASEMENT: 'SKIP', SEMI_BASEMENT: 'SKIP', MEZZANINE: 'SKIP', GROUND: 'SKIN', NORMAL: 'SKIN', ATTIC: 'SKIN', ROOF_FLOOR: 'SKIN', TERRACE: 'SKIN',
    });
  });
  it('BASEMENT and SEMI_BASEMENT are left out of the skin (SEMI_BASEMENT = BASEMENT in v1); the ground level is the ground', () => {
    for (const kind of ['BASEMENT', 'SEMI_BASEMENT']) {
      const levels = [{ id: 'S', kind, sortOrder: 0, elevation: -3 }, { id: 'G', kind: 'GROUND', sortOrder: 1, elevation: 0 }, { id: 'N', kind: 'NORMAL', sortOrder: 2, elevation: 3 }];
      const r = buildBuildingEnvelope(flat(levels, [0, 1, 2]), { wallThickness: 0.3 });
      expect(r.envelope!.levels.map((l) => l.levelId), kind).toEqual(['G', 'N']);
      expect(r.notes).toContainEqual(expect.objectContaining({ code: 'LEVEL_SKIPPED', levelId: 'S', kind }));
      expect(r.envelope!.floorAboveGround).toBe(0);
      expect(r.ground!.baseY).toBeCloseTo(-0.1, 9);
    }
  });
  it('the typed height above the ground is measured from the ground level, with a basement under it', () => {
    const levels = [{ id: 'S', kind: 'BASEMENT', sortOrder: 0, elevation: -3 }, { id: 'G', kind: 'GROUND', sortOrder: 1, elevation: 0 }];
    const r = buildBuildingEnvelope(flat(levels, [0, 1]), { wallThickness: 0.3, floorAboveGround: 0.8 });
    expect(r.envelope!.floorAboveGround).toBeCloseTo(0.8, 9);
    const noGround = buildBuildingEnvelope(flat([{ id: 'S', kind: 'BASEMENT', sortOrder: 0, elevation: -3 }, { id: 'N', kind: 'NORMAL', sortOrder: 1, elevation: 0 }], [0, 1]), { wallThickness: 0.3 });
    expect(noGround.envelope!.levels.map((l) => l.levelId)).toEqual(['N']); // no GROUND level: the lowest skinned level is the ground
  });
  it('a mezzanine never caps a double-height storey: it is not a level of the stack, the storey stays under the level above', () => {
    const levels = [{ id: 'G', kind: 'GROUND', sortOrder: 0, elevation: 0 }, { id: 'M', kind: 'MEZZANINE', sortOrder: 1, elevation: 2.6 }, { id: 'N', kind: 'NORMAL', sortOrder: 2, elevation: 5.4 }];
    const b = flat(levels, [0, 1, 2], (l) => (l === 0 ? { ceilingHeight: 5.2 } : {}));
    const r = buildBuildingEnvelope(b, { wallThickness: 0.3 });
    const env = r.envelope!;
    expect(env.levels.map((l) => l.levelId)).toEqual(['G', 'N']);
    const g = env.levels[0]!;
    expect(g.aboveLevelId).toBe('N');
    expect(g.nextFloorY).toBe(5.4);
    expect(g.capTopY).toBeGreaterThanOrEqual(5.2);
    expect(r.notes).toContainEqual(expect.objectContaining({ code: 'LEVEL_SKIPPED', levelId: 'M', kind: 'MEZZANINE' }));
    // the same plan with the mezzanine as a NORMAL level would cap the storey at 2.5 m
    const asNormal = buildBuildingEnvelope(flat(levels.map((l) => (l.id === 'M' ? { ...l, kind: 'NORMAL' } : l)), [0, 1, 2], (l) => (l === 0 ? { ceilingHeight: 5.2 } : {})), { wallThickness: 0.3 });
    expect(asNormal.envelope!.levels[0]!.aboveLevelId).toBe('M');
  });
  it('ATTIC and ROOF_FLOOR levels are skinned like any level and the roof goes on them (a top level)', () => {
    for (const kind of ['ATTIC', 'ROOF_FLOOR']) {
      const levels = [{ id: 'G', kind: 'GROUND', sortOrder: 0, elevation: 0 }, { id: 'T', kind, sortOrder: 1, elevation: 3 }];
      const r = buildBuildingEnvelope(flat(levels, [0, 1]), { wallThickness: 0.3 });
      expect(r.envelope!.levels.map((l) => l.levelId), kind).toEqual(['G', 'T']);
      const roofs = buildBuildingRoofs(r.envelope!, resolveBuildingRoofSettings({ type: 'GABLE' }));
      expect(roofs.map((x) => [x.levelId, x.requested])).toEqual([['T', 'GABLE']]);
    }
  });
});

// ───────────────────────────── entrance ─────────────────────────────

describe('entrance NONE and the stored entrance point', () => {
  /** A raised ground floor (1 m above the ground) with a door on the south wall: the AUTO entrance, which is exempt from the door questions. */
  const withDoor = (): BuildingFacadeBody => {
    const levels = LEVELS(2);
    return body(levels, [unitOf(levels, { homeId: 'U', rooms: { 0: [[0, 0, 8, 6, [door('front', 0, 2), win('w0', 2, 2)]]], 1: [[0, 0, 8, 6, [win('w1', 0, 2)]]] } })]);
  };
  it('AUTO (the engine default) derives the entrance and exempts it from the questions; NONE derives none', () => {
    const dh = buildingDollhouse(withDoor());
    const base = { wallThickness: 0.3, floorAboveGround: 1, stairs: [], levelFloors: dh.options.levelFloors, building: dh.options.building };
    const auto = buildEnvelope(dh.input, base);
    expect(auto.entrance?.scannedOpeningId).toBe('front');
    expect(auto.undecidedDoors.map((d) => d.openingId)).not.toContain('front');
    const none = buildEnvelope(dh.input, { ...base, entrance: 'NONE' });
    expect(none.entrance).toBeNull();
    expect(none.segments.flatMap((s) => s.openings).some((o) => o.kind === 'ENTRANCE')).toBe(false);
    expect(none.undecidedDoors.map((d) => d.openingId)).toContain('front');
    expect(surroundingsGroundOf(dh.input, base)?.entrance).not.toBeNull();
    expect(surroundingsGroundOf(dh.input, { ...base, entrance: 'NONE' })?.entrance).toBeNull();
  });
  it('a building has no road or entrance until a point is stored; the point snaps to the nearest lowest-level facade within 3 m', () => {
    const b = withDoor();
    const bare = buildBuildingEnvelope(b, { wallThickness: 0.3 });
    expect(bare.envelope!.entrance).toBeNull();
    expect(bare.entrance).toBeNull();
    expect(bare.ground!.entrance).toBeNull();
    const lay0 = surroundingsLayout(surroundingsInputFor(bare.ground!, { homeId: 'B', plot: { style: 'SUBURB', seed: 3 }, lod: 'HIGH' }));
    expect(lay0.path).toBeNull();

    const marked = buildBuildingEnvelope(b, { wallThickness: 0.3, entrancePoint: [4, -1.2] }); // 0.9 m south of the south face (z = -0.3)
    expect(marked.entrance).not.toBeNull();
    expect(marked.entrance!.point[0]).toBeCloseTo(4, 6);
    expect(marked.entrance!.point[1]).toBeCloseTo(-0.3, 6);
    expect(marked.entrance!.normal[1]).toBeLessThan(-0.99);
    expect(marked.ground!.entrance).toEqual(marked.entrance);
    const lay = surroundingsLayout(surroundingsInputFor(marked.ground!, { homeId: 'B', plot: { style: 'SUBURB', seed: 3 }, lod: 'HIGH' }));
    expect(lay.path).not.toBeNull();

    const stale = buildBuildingEnvelope(b, { wallThickness: 0.3, entrancePoint: [4, -9] });
    expect(stale.entrance).toBeNull();
    expect(stale.ground!.entrance).toBeNull();
    expect(stale.notes).toContainEqual(expect.objectContaining({ code: 'ENTRANCE_STALE' }));
  });
  it('a building frame ground equals the home path of `surroundingsGroundOf` on the same composed input (no second envelope pass)', () => {
    const b = twoFlats(3, 0.2);
    const r = buildBuildingEnvelope(b, { wallThickness: 0.3 });
    const dh = r.dollhouse;
    const old = surroundingsGroundOf(dh.input, { wallThickness: 0.3, ...dh.options, floorAboveGround: r.envelope!.floorAboveGround });
    expect(r.ground).toEqual(old);
  });
});

// ───────────────────────────── door answers ─────────────────────────────

describe('door answers per building', () => {
  const flats = () => {
    const levels = LEVELS(3);
    const units = [0, 1].map((u) => unitOf(levels, { homeId: `U${u}`, rooms: Object.fromEntries([0, 1, 2].map((l) => [l, [[u * 6.2, 0, 6, 5, [win(`u${u}l${l}w`, 0, 2), door(`u${u}l${l}d`, 2, 2)]]]])) }));
    return body(levels, units);
  };
  it('upper-floor doors that open to nothing are asked (undecided, plain wall); ground doors are not', () => {
    const r = buildBuildingEnvelope(flats(), { wallThickness: 0.3 });
    expect(r.undecidedDoors.map((d) => d.openingId).sort()).toEqual(['u0l1d', 'u0l2d', 'u1l1d', 'u1l2d']);
    expect(r.envelope!.segments.flatMap((s) => s.openings).some((o) => o.openingId === 'u0l1d')).toBe(false);
  });
  it('a building answer wins over the unit\'s own answer; the unit\'s answer is the fallback; stale building keys are listed', () => {
    const b = flats();
    b.units[0] = { ...b.units[0]!, homeDoorAnswers: { u0l1d: 'UNSCANNED_ROOM', u0l2d: 'BALCONY' } };
    const r = buildBuildingEnvelope(b, { wallThickness: 0.3, doors: { u0l1d: 'BALCONY', ghost: 'BALCONY' } });
    const ops = r.envelope!.segments.flatMap((s) => s.openings);
    expect(ops.find((o) => o.openingId === 'u0l1d')?.answer).toBe('BALCONY');
    expect(ops.find((o) => o.openingId === 'u0l2d')?.answer).toBe('BALCONY'); // the home's answer, nothing asked again
    expect(r.undecidedDoors.map((d) => d.openingId).sort()).toEqual(['u1l1d', 'u1l2d']);
    expect(r.staleDoorAnswers).toEqual(['ghost']);
  });
  it('the "all balcony" helper expands the undecided doors and never overrides an explicit answer', () => {
    const r = buildBuildingEnvelope(flats(), { wallThickness: 0.3 });
    expect(balconyGuardAnswers(r.undecidedDoors, { u0l1d: 'UNSCANNED_ROOM' })).toEqual({ u0l1d: 'UNSCANNED_ROOM', u0l2d: 'BALCONY', u1l1d: 'BALCONY', u1l2d: 'BALCONY' });
    expect(balconyGuardAnswers([], undefined)).toEqual({});
  });
  it('doorsDefault BALCONY is expanded before the build: every question answered, a guard on each door, explicit answers kept, two passes', () => {
    const r = buildBuildingEnvelope(flats(), { wallThickness: 0.3, doorsDefault: 'BALCONY', doors: { u1l2d: 'UNSCANNED_ROOM' } });
    expect(r.passes).toBe(2);
    expect(r.undecidedDoors).toEqual([]);
    const bal = balconies(r.dollhouse.input, r.envelope!, { floorAboveGround: r.envelope!.floorAboveGround });
    expect(bal.filter((x) => x.kind === 'FRENCH_GUARD')).toHaveLength(3);
    const none = buildBuildingEnvelope(flats(), { wallThickness: 0.3, doorsDefault: 'ASK' });
    expect(none.passes).toBe(1);
    expect(none.undecidedDoors).toHaveLength(4);
  });
});

// ───────────────────────────── roof settings ─────────────────────────────

describe('building roof settings', () => {
  it('the default is a HIP roof at 30 degrees with a 0.5 m eave and the WINGS scope; the scope is read as it is', () => {
    expect(resolveBuildingRoofSettings(null)).toEqual({ type: 'HIP', pitchDeg: 30, overhang: 0.5, ridge: 'LONG', fall: null, parapet: 0.5, accessible: false, scope: 'WINGS', clamped: [] });
    expect(resolveBuildingRoofSettings({ scope: 'TOP' }).scope).toBe('TOP');
    expect(resolveBuildingRoofSettings({ scope: 'ALL' }).scope).toBe('ALL');
    expect(resolveBuildingRoofSettings({ type: 'GABLE', pitchDeg: 80 }).clamped).toEqual(['pitchDeg']);
    expect(resolveBuildingRoofSettings({ type: 'FLAT' }).overhang).toBe(0);
  });
  it('the home resolver still maps WINGS (and anything but ALL) to TOP', () => {
    expect(resolveRoofSettings({ v: 1, roof: { type: 'HIP', scope: 'WINGS' } as never }).scope).toBe('TOP');
  });
});

// ───────────────────────────── the generator and a 24-flat block ─────────────────────────────

describe('syntheticBuildingRooms and a 24-flat block', () => {
  it('is deterministic and shaped as asked: ids unique, every unit placed, rooms inside the cell', () => {
    const a = syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 3 });
    expect(syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 3 })).toEqual(a);
    expect(a.units).toHaveLength(24);
    expect(a.levels).toHaveLength(6);
    expect(a.units.every((u) => u.placement && u.rooms.length === 6)).toBe(true);
    const ids = a.units.flatMap((u) => u.rooms.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
    const ops = a.units.flatMap((u) => u.rooms.flatMap((r) => r.openings.map((o) => o.id)));
    expect(new Set(ops).size).toBe(ops.length);
    expect(buildingDollhouse(a).ok).toBe(true);
  });
  it('builds: every level skinned, windows only on the outside (none on a party line), roofs and meshes finite, same result turned', () => {
    const b = syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 1 });
    const r = buildBuildingEnvelope(b, { wallThickness: 0.3, doorsDefault: 'BALCONY' });
    expect(r.ok).toBe(true);
    const env = r.envelope!;
    expect(env.levels).toHaveLength(6);
    const ops = env.segments.flatMap((s) => s.openings);
    expect(ops.length).toBeGreaterThan(50);
    // the party lines of the block: x = k * (W + 0.2) - 0.1 for the unit width W
    const W = b.units[0]!.rooms.reduce((m, rm) => Math.max(m, rm.x + Math.max(...rm.floorPolygon.map((p) => p[0]))), 0);
    for (const s of env.segments) {
      for (const o of s.openings) {
        const dx = (s.b[0] - s.a[0]) / s.length;
        const x = s.a[0] + dx * ((o.u0 + o.u1) / 2);
        for (let k = 1; k < 4; k++) expect(Math.abs(x - (k * (W + 0.2) - 0.1))).toBeGreaterThan(0.01);
      }
    }
    const roofs = buildBuildingRoofs(env, resolveBuildingRoofSettings(null));
    const meshes = envelopeMeshes(env, balconies(r.dollhouse.input, env, { floorAboveGround: env.floorAboveGround }), roofs, null, 'LOW');
    expect(meshes.levels.length).toBeGreaterThan(0);
    const turned = buildBuildingEnvelope(syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 1, rotation: 0.7 }), { wallThickness: 0.3, doorsDefault: 'BALCONY' });
    expect(turned.envelope!.segments.flatMap((s) => s.openings)).toHaveLength(ops.length);
    turned.envelope!.levels.forEach((l, i) => expect(area(l.outer)).toBeCloseTo(area(env.levels[i]!.outer), 6));
  });
});
