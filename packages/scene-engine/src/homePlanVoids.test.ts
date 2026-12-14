import pc from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import type { RoomZone, Vec2 } from '@keyif/scene-schema';
import { spaceToHome } from '@keyif/scene-schema';
import { homeAreaTable, areaTableToCsv, type AreaTable, type AreaTableRow } from './homeAreaTable';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { homePlan, homeVoidInput, type HomePlanInput } from './homePlan';
import { homeStairs } from './homeStairs';
import { spaceVoids } from './homeVoids';
import { homePlanDrawing, PLAN_LAYER, PLAN_LAYERS, type PlanEntity } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { LEVELS, homeOf, rect, space, stairConn } from './roomStairTestKit';
import evim from './__fixtures__/evimStairHome.json';

/**
 * P3-6q S4: gallery voids in the plan (`HomePlan.voids`), the area table (`galleryVoid`, merged with the stair deduction) and the
 * drawing / DXF. Gallery home as in homeDollhouseVoids.test.ts: a 6 x 4 living room `R` (5.6 m) on L0, an upper room `U` (5 x 4,
 * x -2.6..2.4) over 40 % of it (cut 9.6 m2) and `B` beside `U`; `A` is the small lower room a stair starts in.
 */

const TWO = LEVELS.slice(0, 2).map((l, i) => ({ ...l, name: i === 0 ? 'Zemin' : 'Birinci kat' }));
type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
const at = (id: string, levelId: string, w: number, d: number, x: number, z: number, over: Over = {}): DollhouseSpace =>
  space(id, levelId, { x, z, ...over, room: { name: id, floorPolygon: rect(w, d), ...(over.room ?? {}) } });

const R = at('R', 'L0', 6, 4, 0, 0, { room: { ceilingHeight: 5.6 } });
const U = at('U', 'L1', 5, 4, -2.6, 0);
const B = at('B', 'L1', 4, 4, -6.6, 0);
const A = at('A', 'L0', 2, 3, -2, 0.5);
const STAIR = { version: 1, type: 'STRAIGHT', origin: [0.5, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;
const stairToU = () => stairConn(STAIR, { id: 'c1', spaceAId: 'A', spaceBId: 'U' });

const gallery = (spaces: DollhouseSpace[] = [R, U, B]): DollhouseInput => homeOf(spaces, [], TWO);
const withStair = (): DollhouseInput => homeOf([R, U, B, A], [stairToU()], TWO);

const rowOf = (t: AreaTable, name: string): AreaTableRow => t.rows.find((r) => r.name === name)!;
const shoelace = (r: readonly (readonly number[])[]): number => r.reduce((s, p, i) => s + p[0]! * r[(i + 1) % r.length]![1]! - r[(i + 1) % r.length]![0]! * p[1]!, 0) / 2;
const mpArea = (mp: pc.MultiPolygon): number => mp.reduce((s, poly) => s + poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * Math.abs(shoelace(ring)), 0), 0);
const geom = (rings: readonly (readonly (readonly number[])[])[]): pc.Geom[] => rings.map((r) => [r.map((p) => [p[0], p[1]] as [number, number])] as pc.Polygon);
const ringArea = (r: readonly Vec2[]) => Math.abs(shoelace(r));
const box = (rings: readonly Vec2[][]): [number, number, number, number] => {
  const pts = rings.flat();
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
};

describe('homePlan: voids of the level whose floor is open', () => {
  const input = gallery();

  it('the upper level carries one PlanVoid per ring in the home frame; the lower level none', () => {
    const upper = homePlan(input, 'L1');
    expect(upper.voids).toHaveLength(1);
    const v = upper.voids[0]!;
    expect(v).toMatchObject({ id: 'SPACE:R:L1:0', cause: 'SPACE', spaceId: 'R' });
    expect(box([v.polygon])).toEqual([0, 0, 2.4, 4]);
    expect(ringArea(v.polygon)).toBeCloseTo(9.6, 6);
    expect(v.labelPoint[0]).toBeGreaterThan(0);
    expect(v.labelPoint[0]).toBeLessThan(2.4);
    expect(homePlan(input, 'L0').voids).toEqual([]);
  });

  it('{ voids: [] } gives none; an explicit list is used as given; the rest of the plan is the same', () => {
    const off = homePlan(input, 'L1', { voids: [] });
    expect(off.voids).toEqual([]);
    expect(homePlan(input, 'L1', { voids: spaceVoids(input).voids })).toEqual(homePlan(input, 'L1'));
    const { voids: _a, ...onRest } = homePlan(input, 'L1');
    const { voids: _b, ...offRest } = off;
    expect(onRest).toEqual(offRest);
  });

  it('a moved space is handled: the polygon follows it in the home frame', () => {
    const moved = gallery([{ ...R, x: 10, z: 5 }, { ...U, x: 7.4, z: 5 }, { ...B, x: 3.4, z: 5 }]);
    const v = homePlan(moved, 'L1').voids[0]!;
    expect(box([v.polygon])).toEqual([10, 5, 12.4, 9]);
  });

  it('a rotated tall room: the polygon is the overlap of the two rooms\' home-frame polygons', () => {
    // R turned a quarter turn about its own origin (home frame x 1..5, z -1..5), so it still overlaps U over x 1..2.4.
    const turned: DollhouseSpace = { ...R, rotationY: Math.PI / 2, x: 1, z: 5 };
    const input2 = gallery([turned, U, B]);
    const home = (s: DollhouseSpace) => s.room.floorPolygon.map((p) => { const h = spaceToHome(s, 0, p); return [h.x, h.z] as Vec2; });
    const expected = mpArea(pc.intersection(geom([home(turned)])[0]!, geom([home(U)])[0]!));
    expect(expected).toBeGreaterThan(5);
    const voids = homePlan(input2, 'L1').voids;
    expect(voids.length).toBeGreaterThan(0);
    expect(voids.reduce((s, v) => s + ringArea(v.polygon), 0)).toBeCloseTo(expected, 3);
    const rBox = box([home(turned)]);
    for (const p of voids.flatMap((v) => v.polygon)) {
      expect(p[0]).toBeGreaterThanOrEqual(rBox[0] - 1e-6);
      expect(p[0]).toBeLessThanOrEqual(rBox[2] + 1e-6);
      expect(p[1]).toBeGreaterThanOrEqual(rBox[1] - 1e-6);
      expect(p[1]).toBeLessThanOrEqual(rBox[3] + 1e-6);
    }
  });

  it('a space without a ceiling height makes no void, and as an upper room it is still a floor (no false free void)', () => {
    const tallNoHeight = { ...R, room: { ...R.room, ceilingHeight: undefined } } as unknown as DollhouseSpace;
    expect(homePlan(gallery([tallNoHeight, U, B]) as unknown as HomePlanInput, 'L1').voids).toEqual([]);
    const upperNoHeight = { ...U, room: { ...U.room, ceilingHeight: undefined } } as unknown as DollhouseSpace;
    const noHeightHome = gallery([R, upperNoHeight, B]) as unknown as HomePlanInput;
    const plan = homePlan(noHeightHome, 'L1');
    expect(plan.voids).toHaveLength(1);
    expect(ringArea(plan.voids[0]!.polygon)).toBeCloseTo(9.6, 6);
    // The converted input has a height everywhere and the caller's space is not mutated.
    expect(homeVoidInput(noHeightHome).spaces.every((s) => s.room.ceilingHeight > 0)).toBe(true);
    expect((upperNoHeight.room as { ceilingHeight?: number }).ceilingHeight).toBeUndefined();
  });

  it('Evim has none, and the plan equals the plan with { voids: [] }', () => {
    const e = evim as never as HomePlanInput;
    for (const l of e.levels) {
      expect(homePlan(e, l.id).voids).toEqual([]);
      expect(homePlan(e, l.id)).toEqual(homePlan(e, l.id, { voids: [] }));
    }
  });
});

describe('homeAreaTable: the gallery void is taken off the room above', () => {
  const input = gallery();
  const t = homeAreaTable(input);
  const off = homeAreaTable(input, { voids: [] });

  it('the overlapping upper room loses the cut: galleryVoid, netArea and the note', () => {
    const u = rowOf(t, 'U');
    expect(u.netAreaScan).toBe(20);
    expect(u.galleryVoid).toBe(9.6);
    expect(u.stairVoid).toBe(0);
    expect(u.netArea).toBe(10.4);
    expect(u.countedArea).toBe(10.4);
    expect(u.notes).toContain('boşluk: çift yükseklik 9,60 m² (alt katta sayıldı)');
    expect(u.notes).not.toContain('çift yükseklik');
  });

  it('the tall room says "çift yükseklik" once and keeps its area; the room beside is unchanged', () => {
    const r = rowOf(t, 'R');
    expect(r.notes.filter((n) => n === 'çift yükseklik')).toHaveLength(1);
    expect([r.galleryVoid, r.netArea]).toEqual([0, 24]);
    expect(rowOf(t, 'B')).toEqual(rowOf(off, 'B'));
    expect(rowOf(t, 'B').galleryVoid).toBe(0);
  });

  it('the total and the subtotal are reduced by exactly the cut area', () => {
    expect(off.total).toBe(60);
    expect(t.total).toBe(50.4);
    expect(t.groups.find((g) => g.key === 'INDOOR')!.subtotal).toBe(50.4);
    expect(t.notes).toEqual(off.notes);
  });

  it('with { voids: [] } the home is the table it was: no galleryVoid, no tall-room note', () => {
    expect(rowOf(off, 'U').netArea).toBe(20);
    expect(off.rows.every((r) => r.galleryVoid === 0)).toBe(true);
    expect(off.rows.flatMap((r) => r.notes)).not.toContain('çift yükseklik');
    expect(homeAreaTable(input, { voids: spaceVoids(input).voids })).toEqual(t);
  });

  it('a stair inside the cut: stairVoid is what it is without the space void, galleryVoid is only the rest', () => {
    const home = withStair();
    const stair = homeStairs(home)[0]!;
    expect(stair.stairwell.length).toBeGreaterThan(0);
    const both = homeAreaTable(home);
    const stairOnly = homeAreaTable(home, { voids: [] });
    const u = rowOf(both, 'U');
    const u0 = rowOf(stairOnly, 'U');
    expect(u0.stairVoid).toBeGreaterThan(0.5);
    expect(u.stairVoid).toBe(u0.stairVoid);
    expect(u0.galleryVoid).toBe(0);
    // Independent check: area(U ∩ (well ∪ cut)) = stair + gallery, the overlap counted once.
    const cut = spaceVoids(home).voids[0]!.cuts[0]!;
    const uPoly: Vec2[] = [[-2.6, 0], [2.4, 0], [2.4, 4], [-2.6, 4]];
    const union = mpArea(pc.intersection(pc.union(geom(stair.stairwell), geom(cut.rings)), geom([uPoly])[0]!));
    const stairIn = mpArea(pc.intersection(geom(stair.stairwell), geom([uPoly])[0]!));
    expect(Math.abs(u.stairVoid + u.galleryVoid - union)).toBeLessThan(0.011);
    expect(Math.abs(u.stairVoid - stairIn)).toBeLessThan(0.011);
    expect(u.galleryVoid).toBeLessThan(cut.area - 0.5);
    expect(u.galleryVoid).toBeGreaterThan(0);
    expect(u.netArea).toBeCloseTo(u.netAreaScan - u.stairVoid - u.galleryVoid, 9);
    // Stair note first, the gallery note right after it.
    const stairNote = u.notes.findIndex((n) => n.startsWith('boşluk: merdiven'));
    expect(stairNote).toBeGreaterThanOrEqual(0);
    expect(u.notes[stairNote + 1]).toMatch(/^boşluk: çift yükseklik \d+,\d\d m² \(alt katta sayıldı\)$/);
    // The lower rooms are not touched by either.
    expect(rowOf(both, 'A').stairVoid).toBe(0);
    expect(rowOf(both, 'A').galleryVoid).toBe(0);
  });

  describe('an upper room with zones', () => {
    const zone = (id: string, name: string, x0: number, z0: number, x1: number, z1: number): RoomZone =>
      ({ id, name, roomType: null, polygon: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], source: 'USER' });
    const upper = (zones: RoomZone[] | undefined) => at('U', 'L1', 5, 4, -2.6, 0, { room: { ...(zones ? { zones } : {}) } });
    const strip = (x: AreaTable): AreaTable => JSON.parse(JSON.stringify(x, (k, v) => (k === 'zoneRows' ? undefined : v)));

    it('the sub-rows sum to the row\'s net area (the floor that exists) and the deduction stays on the parent row', () => {
      // Review 2: the zone (12 m2) holds 1.6 m2 of the gallery cut, so its sub-row is 10.4 m2 and no remainder row is left (was: 12 + 8 = netAreaScan 20).
      const zones = [zone('z', 'Çalışma', 0, 0, 3, 4)];
      const withZones = homeAreaTable(gallery([R, upper(zones), B]));
      const row = rowOf(withZones, 'U');
      expect(row.zoneRows).toHaveLength(1);
      expect(row.zoneRows![0]!.area).toBeCloseTo(10.4, 2);
      expect(row.zoneRows!.reduce((a, z) => a + z.area, 0)).toBeCloseTo(row.netArea, 9);
      expect(row.netAreaScan).toBe(20);
      expect(row.galleryVoid).toBe(9.6);
      expect(row.netArea).toBe(10.4);
      expect(strip(withZones)).toEqual(strip(homeAreaTable(gallery([R, upper(undefined), B]))));
    });
  });
});

describe('Evim: no void, the table and the drawing are what they were', () => {
  const e = evim as never as DollhouseInput;

  it('the area table equals the one with { voids: [] }, CSV included, with no gallery void anywhere', () => {
    const a = homeAreaTable(e);
    const b = homeAreaTable(e, { voids: [] });
    expect(a).toEqual(b);
    expect(areaTableToCsv(a)).toBe(areaTableToCsv(b));
    expect(a.rows.length).toBeGreaterThan(0);
    expect(a.rows.every((r) => r.galleryVoid === 0)).toBe(true);
    expect(a.rows.some((r) => r.stairVoid > 0)).toBe(true);
    expect(a.rows.flatMap((r) => r.notes).some((n) => n.includes('çift yükseklik'))).toBe(false);
  });

  it('the DXF of every level equals the one with { voids: [] }', () => {
    for (const l of e.levels) {
      const a = planDrawingToDxf(homePlanDrawing(e, l.id, { homeName: 'Evim' }));
      const b = planDrawingToDxf(homePlanDrawing(e, l.id, { homeName: 'Evim', voids: [] }));
      expect(a).toBe(b);
      expect(a).not.toContain('BO\\U+015ELUK');
    }
    const all = planDrawingToDxf(homePlanDrawing(e, null, { homeName: 'Evim' }));
    expect(all).toBe(planDrawingToDxf(homePlanDrawing(e, null, { homeName: 'Evim', voids: [] })));
  });
});

describe('the drawing and the DXF draw the void on the stair opening layer', () => {
  const input = gallery();
  const upper = homePlanDrawing(input, 'L1', { homeName: 'Galeri' });
  const lower = homePlanDrawing(input, 'L0', { homeName: 'Galeri' });
  const onStair = (d: ReturnType<typeof homePlanDrawing>) => d.entities.filter((e) => e.layer === PLAN_LAYER.stair);

  it('one closed solid outline and one BOŞLUK text, in the drawing frame; none on the lower level', () => {
    const entities = onStair(upper);
    expect(entities.map((e) => e.kind)).toEqual(['polyline', 'text']);
    const [outline, text] = entities as [Extract<PlanEntity, { kind: 'polyline' }>, Extract<PlanEntity, { kind: 'text' }>];
    expect(outline.closed).toBe(true);
    expect(outline.dashed).toBe(false);
    expect(outline.points).toHaveLength(4);
    // 2.4 m x 4 m in millimetres, whatever the view rotation.
    const xs = outline.points.map((p) => p[0]), ys = outline.points.map((p) => p[1]);
    const dims = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].sort((a, b) => a - b);
    expect(dims[0]).toBeCloseTo(2400, 0);
    expect(dims[1]).toBeCloseTo(4000, 0);
    expect(text.text).toBe('BOŞLUK');
    expect(text.align).toBe('center');
    expect(text.at[0]).toBeGreaterThan(Math.min(...xs));
    expect(text.at[0]).toBeLessThan(Math.max(...xs));
    expect(text.at[1]).toBeGreaterThan(Math.min(...ys));
    expect(text.at[1]).toBeLessThan(Math.max(...ys));
    expect(onStair(lower)).toEqual([]);
    expect(lower.entities.some((e) => e.kind === 'text' && e.text === 'BOŞLUK')).toBe(false);
  });

  it('the layer list is exactly the existing one; the void adds nothing but its two entities', () => {
    expect(upper.layers).toBe(PLAN_LAYERS);
    expect(PLAN_LAYERS).toHaveLength(18); // PRO-V1-4 added A-DIMS--T- (room dimensions)
    const off = homePlanDrawing(input, 'L1', { homeName: 'Galeri', voids: [] });
    expect(upper.entities.filter((e) => e.layer !== PLAN_LAYER.stair)).toEqual(off.entities.filter((e) => e.layer !== PLAN_LAYER.stair));
    expect(onStair(off)).toEqual([]);
    expect(upper.rooms).toEqual(off.rooms);
    expect(upper.notes).toEqual(off.notes);
  });

  it('the DXF names only declared layers, writes the text escaped and the outline closed', () => {
    const dxf = planDrawingToDxf(upper);
    expect(/^[\x20-\x7e\n]*$/.test(dxf)).toBe(true);
    expect(dxf).toContain('BO\\U+015ELUK');
    const lines = dxf.split('\n');
    const layerNames = new Set<string>();
    lines.forEach((l, i, a) => { if (l === '100' && a[i + 1] === 'AcDbLayerTableRecord') layerNames.add(a[i + 3]!); });
    // The DXF's own layer '0' plus the plan layers, nothing else.
    expect([...layerNames].sort()).toEqual(['0', ...PLAN_LAYERS.map((l) => l.name)].sort());
    // The closed four-vertex LWPOLYLINE on the stair layer (group code / value pairs up to the next entity).
    const polys = lines.flatMap((l, i) => {
      if (l !== 'LWPOLYLINE') return [];
      const pairs: [string, string][] = [];
      for (let k = i + 1; k + 1 < lines.length && lines[k] !== '0'; k += 2) pairs.push([lines[k]!, lines[k + 1]!]);
      return [pairs];
    });
    const rec = polys.filter((r) => r.some(([c, v]) => c === '8' && v === PLAN_LAYER.stair));
    expect(rec).toHaveLength(1);
    expect(rec[0]!.find(([c]) => c === '90')![1]).toBe('4');
    expect(rec[0]!.find(([c]) => c === '70')![1]).toBe('1');
  });
});
