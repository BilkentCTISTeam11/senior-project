import { describe, expect, it } from 'vitest';
import type { CeilingArea, Vec2 } from '@keyif/scene-schema';
import { validateAreaGroups } from './areaGroups';
import { generatePreset, type PresetRoom } from './areaPresets';
import { validateCeilingAreas } from './ceilingAreas';
import { distancePointToSegment } from './geometry';
import { pointInPolygon, polygonArea } from './polygon';

const room = (floorPolygon: Vec2[], extra: Partial<PresetRoom> = {}): PresetRoom => ({
  floorPolygon,
  ceilingHeight: 2.7,
  ceilingAreas: [],
  raisedAreas: [],
  walls: floorPolygon.map((_, i) => ({ id: `w${i}` })),
  ...extra,
});
const RECT: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const L: Vec2[] = [[0, 0], [6, 0], [6, 2.5], [3, 2.5], [3, 5], [0, 5]];
const SLANTED: Vec2[] = [[0, 0], [6, 0], [6, 3], [2, 5], [0, 3]];
const CW_RECT: Vec2[] = [[0, 0], [0, 4], [5, 4], [5, 0]];

const ok = (r: ReturnType<typeof generatePreset>) => {
  if (!r.ok) throw new Error(`refused: ${r.reason} ${r.message}`);
  return r;
};
const valid = (r: PresetRoom, areas: CeilingArea[]) => {
  const all = [...r.ceilingAreas, ...areas];
  expect(validateAreaGroups(all)).toEqual([]);
  expect(validateCeilingAreas({ ...r, ceilingAreas: all })).toEqual([]);
};
const sorted = (pts: Vec2[]) => [...pts].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
const bbox = (a: CeilingArea) => [a.x, a.z, a.width, a.depth];

describe('PELMET (perde kovanı)', () => {
  it('a rectangle: a full-length strip along each wall, depth and drop defaults, group and preset on the area', () => {
    const r = room(RECT);
    const out = ok(generatePreset('PELMET', { wallId: 'w0' }, r));
    const [a] = out.areas;
    expect(out.areas).toHaveLength(1);
    expect(a).toMatchObject({ elevation: 0.2, groupId: out.groupId, preset: { kind: 'PELMET', params: { wallId: 'w0', depth: 0.18, drop: 0.2 } } });
    expect(bbox(a!)).toEqual([0, 0, 5, 0.18]);
    expect(a!.polygon).toEqual([[0, 0], [5, 0], [5, 0.18], [0, 0.18]]);
    valid(r, out.areas);
    const expected: Record<string, number[]> = { w1: [4.82, 0, 0.18, 4], w2: [0, 3.82, 5, 0.18], w3: [0, 0, 0.18, 4] };
    for (const [id, box] of Object.entries(expected)) {
      const o = ok(generatePreset('PELMET', { wallId: id }, r));
      expect(bbox(o.areas[0]!), id).toEqual(box);
      valid(r, o.areas);
    }
  });

  it('custom depth and drop are stored as given; params carry no coordinates', () => {
    const out = ok(generatePreset('PELMET', { wallId: 'w2', depth: 0.25, drop: 0.3 }, room(RECT)));
    expect(out.preset.params).toEqual({ wallId: 'w2', depth: 0.25, drop: 0.3 });
    expect(out.areas[0]!.elevation).toBe(0.3);
    expect(polygonArea(out.areas[0]!.polygon!)).toBeCloseTo(5 * 0.25, 9);
  });

  it('from / to: the part of the wall between them, square ends, either end optional', () => {
    const r = room(RECT);
    const part = ok(generatePreset('PELMET', { wallId: 'w0', from: 0.5, to: 2 }, r));
    expect(sorted(part.areas[0]!.polygon!)).toEqual(sorted([[0.5, 0], [2, 0], [2, 0.18], [0.5, 0.18]]));
    expect(part.preset.params).toMatchObject({ from: 0.5, to: 2 });
    expect(ok(generatePreset('PELMET', { wallId: 'w0', from: 1 }, r)).areas[0]!.polygon).toEqual([[1, 0], [5, 0], [5, 0.18], [1, 0.18]]);
    expect(ok(generatePreset('PELMET', { wallId: 'w0', to: 1.5 }, r)).areas[0]!.polygon).toEqual([[0, 0], [1.5, 0], [1.5, 0.18], [0, 0.18]]);
    // along the wall's own direction: wall 1 runs +z, from is measured from its start (5, 0)
    expect(sorted(ok(generatePreset('PELMET', { wallId: 'w1', from: 1, to: 2 }, r)).areas[0]!.polygon!)).toEqual(sorted([[4.82, 1], [5, 1], [5, 2], [4.82, 2]]));
    valid(r, part.areas);
  });

  it('refuses a range outside the wall, an empty range and non-numbers', () => {
    const r = room(RECT);
    for (const bad of [{ from: -1 }, { from: 5 }, { to: 5.5 }, { to: 0 }, { from: 2, to: 2 }, { from: 3, to: 2 }]) {
      const out = generatePreset('PELMET', { wallId: 'w0', ...bad }, r);
      expect(out, JSON.stringify(bad)).toMatchObject({ ok: false, reason: 'PELMET_RANGE' });
    }
    expect(generatePreset('PELMET', { wallId: 'w0', from: 'x' }, r)).toMatchObject({ ok: false, reason: 'PRESET_PARAMS_INVALID' });
  });

  it('an L room: the strip along the wall next to the concave corner follows the neighbouring walls and fits the room', () => {
    const r = room(L);
    for (let i = 0; i < L.length; i++) {
      const out = generatePreset('PELMET', { wallId: `w${i}` }, r);
      const a = ok(out).areas[0]!;
      valid(r, [a]);
      // every vertex lies in the room (the boundary included)
      for (const p of a.polygon!) expect(pointInPolygon(p, L), `wall ${i} ${p}`).toBe(true);
    }
    // wall 2 (6,2.5)->(3,2.5) ends on the concave corner: the strip is 3 m long and 0.18 deep, inside
    const a = ok(generatePreset('PELMET', { wallId: 'w2' }, r)).areas[0]!;
    expect(polygonArea(a.polygon!)).toBeCloseTo(3 * 0.18, 6);
  });

  it('a slanted wall: the strip is parallel to the wall at the depth, ends follow the neighbours, valid', () => {
    const r = room(SLANTED);
    // wall 3 (2,5)->(0,3) and wall 2 (6,3)->(2,5) are slanted
    for (const id of ['w2', 'w3']) {
      const out = ok(generatePreset('PELMET', { wallId: id }, r));
      const a = out.areas[0]!;
      valid(r, [a]);
      const index = Number(id.slice(1));
      const wa = SLANTED[index]!;
      const wb = SLANTED[(index + 1) % SLANTED.length]!;
      const poly = a.polygon!;
      // the strip has two vertices on the wall and two at `depth` from it
      const dists = poly.map((p) => distancePointToSegment(p, wa, wb)).sort((x, y) => x - y);
      expect(dists[0]).toBeCloseTo(0, 6);
      expect(dists[1]).toBeCloseTo(0, 6);
      const lineDist = (p: Vec2) => Math.abs((wb[0] - wa[0]) * (wa[1] - p[1]) - (wa[0] - p[0]) * (wb[1] - wa[1])) / Math.hypot(wb[0] - wa[0], wb[1] - wa[1]);
      expect(poly.map(lineDist).sort((x, y) => x - y).slice(2).map((v) => Math.round(v * 1000) / 1000)).toEqual([0.18, 0.18]);
      for (const p of poly) expect(pointInPolygon(p, SLANTED)).toBe(true);
    }
  });

  it('a clockwise outline gives the same strip for the same physical wall, counter-clockwise polygon out', () => {
    const cw = room(CW_RECT);
    // CW edges: 0 left (0,0)->(0,4), 1 top, 2 right, 3 bottom (5,0)->(0,0)
    const a = ok(generatePreset('PELMET', { wallId: 'w3' }, cw)).areas[0]!;
    expect(bbox(a)).toEqual([0, 0, 5, 0.18]);
    expect(polygonArea(a.polygon!)).toBeGreaterThan(0);
    const left = ok(generatePreset('PELMET', { wallId: 'w0' }, cw)).areas[0]!;
    expect(bbox(left)).toEqual([0, 0, 0.18, 4]);
    valid(cw, [a]);
    valid(cw, [left]);
    // from / to follow the wall's own direction in the stored order: wall 3 runs from (5,0) to (0,0)
    const part = ok(generatePreset('PELMET', { wallId: 'w3', from: 1, to: 2 }, cw)).areas[0]!;
    expect(bbox(part)).toEqual([3, 0, 1, 0.18]);
  });

  it('refuses a room without wall ids and an unknown wall id', () => {
    expect(generatePreset('PELMET', { wallId: 'w0' }, room(RECT, { walls: undefined }))).toMatchObject({ ok: false, reason: 'PELMET_NO_WALL_IDS' });
    expect(generatePreset('PELMET', { wallId: 'w0' }, room(RECT, { walls: [] }))).toMatchObject({ ok: false, reason: 'PELMET_NO_WALL_IDS' });
    expect(generatePreset('PELMET', { wallId: 'nope' }, room(RECT))).toMatchObject({ ok: false, reason: 'PELMET_WALL_UNKNOWN' });
    expect(generatePreset('PELMET', {}, room(RECT))).toMatchObject({ ok: false, reason: 'PRESET_PARAMS_INVALID' });
  });

  it('a drop the headroom cannot take is refused with the validator issue and adds nothing', () => {
    const tall = generatePreset('PELMET', { wallId: 'w0', drop: 0.95 }, room(RECT));
    expect(tall).toMatchObject({ ok: false, reason: 'PRESET_AREA_INVALID' });
    expect(!tall.ok && tall.issues!.map((i) => i.code)).toContain('CEILING_HEADROOM');
    const huge = generatePreset('PELMET', { wallId: 'w0', drop: 1.5 }, { ...room(RECT), ceilingHeight: 3.5 });
    expect(!huge.ok && huge.issues!.map((i) => i.code)).toContain('CEILING_ELEVATION_RANGE');
    expect(generatePreset('PELMET', { wallId: 'w0', depth: 0.005 }, room(RECT))).toMatchObject({ ok: false, reason: 'PRESET_AREA_INVALID' }); // under the minimum area
  });
});

describe('ISLAND (ada)', () => {
  it('a rectangle centred on the anchor, 15 cm drop by default, group and preset with the anchor point', () => {
    const r = room(RECT);
    const out = ok(generatePreset('ISLAND', { anchor: [2.5, 2], width: 2, depth: 1.5 }, r));
    const a = out.areas[0]!;
    expect(a).toMatchObject({ x: 1.5, z: 1.25, width: 2, depth: 1.5, elevation: 0.15, groupId: out.groupId });
    expect(a).not.toHaveProperty('polygon');
    expect(a.preset).toEqual({ kind: 'ISLAND', params: { anchor: [2.5, 2], width: 2, depth: 1.5, drop: 0.15 } });
    valid(r, out.areas);
  });

  it('the anchor stays the centre when the room is re-anchored (the server shifts x, z and params.anchor together)', () => {
    const a = ok(generatePreset('ISLAND', { anchor: [2.5, 2], width: 2, depth: 1.5, drop: 0.2 }, room(RECT))).areas[0]!;
    const [dx, dz] = [-1, 0.5];
    const shifted = { ...a, x: a.x + dx, z: a.z + dz, preset: { ...a.preset!, params: { ...a.preset!.params, anchor: [2.5 + dx, 2 + dz] } } };
    const anchor = shifted.preset!.params.anchor as Vec2;
    expect([shifted.x + shifted.width / 2, shifted.z + shifted.depth / 2]).toEqual(anchor);
  });

  it('works on an L room and a clockwise outline; refuses outside the room, bad numbers, a too-tall drop', () => {
    const l = room(L);
    valid(l, ok(generatePreset('ISLAND', { anchor: [1.5, 1.2], width: 1, depth: 1 }, l)).areas);
    const cw = room(CW_RECT);
    valid(cw, ok(generatePreset('ISLAND', { anchor: [2.5, 2], width: 1, depth: 1 }, cw)).areas);
    const out = generatePreset('ISLAND', { anchor: [5, 4], width: 2, depth: 2 }, room(RECT));
    expect(out).toMatchObject({ ok: false, reason: 'PRESET_AREA_INVALID' });
    expect(!out.ok && out.issues!.map((i) => i.code)).toContain('CEILING_AREA_OUTSIDE');
    for (const bad of [{ anchor: [1] }, { anchor: 'x' }, { width: 0 }, { depth: -1 }, { drop: 0 }, { width: Number.NaN }])
      expect(generatePreset('ISLAND', { anchor: [2, 2], width: 1, depth: 1, ...bad }, room(RECT)), JSON.stringify(bad)).toMatchObject({ ok: false, reason: 'PRESET_PARAMS_INVALID' });
    expect(generatePreset('ISLAND', { anchor: [2, 2], width: 1, depth: 1, drop: 0.95 }, room(RECT))).toMatchObject({ ok: false, reason: 'PRESET_AREA_INVALID' });
  });
});

describe('groups, regenerate, never a throw', () => {
  it('the default group id is the first free `kind-n`; two presets get two groups, each with one preset', () => {
    const r = room(RECT);
    const first = ok(generatePreset('ISLAND', { anchor: [2.5, 2], width: 1, depth: 1 }, r));
    expect(first.groupId).toBe('island-1');
    const r2 = { ...r, ceilingAreas: first.areas };
    const second = ok(generatePreset('ISLAND', { anchor: [1, 1], width: 0.5, depth: 0.5 }, r2));
    expect(second.groupId).toBe('island-2');
    valid(r2, second.areas);
  });

  it('regenerate replaces the members of the group; without `replace` the same group id is refused (one preset per group)', () => {
    const r = room(RECT);
    const first = ok(generatePreset('PELMET', { wallId: 'w0' }, r));
    const withFirst = { ...r, ceilingAreas: first.areas };
    const again = generatePreset('PELMET', { wallId: 'w2', depth: 0.3 }, withFirst, { groupId: first.groupId, replace: true });
    const regen = ok(again);
    expect(regen.groupId).toBe(first.groupId);
    expect(regen.areas[0]!.id).toBe(first.areas[0]!.id);
    expect(bbox(regen.areas[0]!)).toEqual([0, 3.7, 5, 0.3]);
    const clash = generatePreset('PELMET', { wallId: 'w2' }, withFirst, { groupId: first.groupId });
    expect(clash).toMatchObject({ ok: false, reason: 'PRESET_AREA_INVALID' });
  });

  it('a room that already has an unrelated issue does not make a good preset fail', () => {
    const tooTall = room(RECT, { ceilingAreas: [{ id: 'x', x: 1, z: 1, width: 1, depth: 1, elevation: 1.2 } as CeilingArea] });
    expect(validateCeilingAreas(tooTall as never).length).toBeGreaterThan(0);
    const out = generatePreset('ISLAND', { anchor: [3.5, 3], width: 0.5, depth: 0.5 }, tooTall);
    expect(out.ok).toBe(true);
  });

  it('B1: after Ayır (the member keeps its id) another preset of the same kind gets a different group and is accepted', () => {
    const r = room(RECT);
    const first = ok(generatePreset('PELMET', { wallId: 'w0' }, r));
    const { groupId: _g, preset: _p, ...detached } = first.areas[0]!; // what "Ayır" leaves: the id stays
    expect(detached.id).toBe('pelmet-1-m0');
    const r2 = { ...r, ceilingAreas: [detached as CeilingArea] };
    const second = ok(generatePreset('PELMET', { wallId: 'w2' }, r2));
    expect(second.groupId).toBe('pelmet-2');
    expect(second.areas[0]!.id).toBe('pelmet-2-m0');
    valid(r2, second.areas);
    // an area whose id is a bare group id, or a member id of a later number, is skipped too
    const r3 = { ...r, ceilingAreas: [{ ...detached, id: 'island-1' }, { ...detached, id: 'island-2-m3', x: 1 }] as CeilingArea[] };
    expect(ok(generatePreset('ISLAND', { anchor: [2.5, 2], width: 0.4, depth: 0.4 }, r3)).groupId).toBe('island-3');
  });

  it('N1: a bad group elsewhere in the room does not block a good preset (only the new group\'s own issues count)', () => {
    const foreign: CeilingArea = { id: 'bad', x: 3, z: 3, width: 1, depth: 1, elevation: 0.1, groupId: 'g', preset: { kind: 'lower', params: {} } };
    const r = room(RECT, { ceilingAreas: [foreign] });
    expect(validateAreaGroups(r.ceilingAreas).length).toBeGreaterThan(0);
    expect(generatePreset('PELMET', { wallId: 'w0' }, r).ok).toBe(true);
    // but the new group's own bad id is still refused
    expect(generatePreset('PELMET', { wallId: 'w0' }, r, { groupId: 'x'.repeat(41) })).toMatchObject({ ok: false, reason: 'PRESET_AREA_INVALID' });
  });

  it('N2: a room without wall ids answers PELMET_NO_WALL_IDS even when the params are bad too', () => {
    expect(generatePreset('PELMET', {}, room(RECT, { walls: undefined }))).toMatchObject({ ok: false, reason: 'PELMET_NO_WALL_IDS' });
    expect(generatePreset('PELMET', { wallId: 5, depth: -1 }, room(RECT, { walls: [{ id: 'a' }] }))).toMatchObject({ ok: false, reason: 'PELMET_NO_WALL_IDS' }); // 1 wall id for 4 edges
    expect(generatePreset('PELMET', {}, room(RECT))).toMatchObject({ ok: false, reason: 'PRESET_PARAMS_INVALID' });
  });

  it('refuses unknown kinds and never throws on garbage', () => {
    expect(generatePreset('COFFER', {}, room(RECT))).toMatchObject({ ok: false, reason: 'PRESET_KIND_UNKNOWN' });
    for (const params of [null, undefined, 5, 'x', [], { wallId: 5 }, { anchor: null }] as unknown as Record<string, unknown>[]) {
      for (const kind of ['PELMET', 'ISLAND', 'X']) expect(() => generatePreset(kind, params, room(RECT))).not.toThrow();
    }
    expect(() => generatePreset('PELMET', { wallId: 'w0' }, { ...room(RECT), floorPolygon: [[0, 0], [0, 0], [1, 1]], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }] })).not.toThrow();
  });
});
