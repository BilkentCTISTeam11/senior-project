import type { DesignZone, RoomStructure, SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { opening, partition, placed, SMALL_ROOMS, unfoldingInput } from './__fixtures__/unfoldingKitchen';
import { formatLength } from './length';
import { wallUnfolding } from './planUnfolding';
import { unfoldingChains, type UnfoldingChain } from './planUnfoldingChains';
import { lineMember } from './runs/parts.testkit';
import { rectRoom, run, sceneOf } from './runs/runs.testkit';
import { unfoldingView, unfoldingWalls, type UnfoldingView, type UnfoldingWall, type WallUnfoldingInput } from './wallUnfolding';

/** PRO-V2-13 §13.4: the faces of interior walls. The numbers are written by hand from the sizes of `partition`, so that a mirrored side B cannot pass. */
const cm = (c: UnfoldingChain): string => c.parts.map((p) => formatLength(p.to - p.from, 'cm', 'tr')).join(' ');
const rows = (v: UnfoldingView) => { const c = unfoldingChains(v); return { below: c.below.map(cm), above: c.above.map(cm) }; };
const span = (v: UnfoldingView, id: string) => v.subjects.find((s) => s.id === id)?.u.map((x) => Math.round(x * 1000));
const A: UnfoldingWall = { structureId: 'part', side: 'A' }, B: UnfoldingWall = { structureId: 'part', side: 'B' };
const notes = (input: WallUnfoldingInput, wall: UnfoldingWall) => wallUnfolding(input, wall, { sheet: true }).notes;
const free = (...items: SceneDocument['items']) => sceneOf(items, []);
const wallOf = (id: string, extra: Partial<RoomStructure> = {}): RoomStructure => ({ id, kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 3, depth: 0.1, rotationY: 0, ...extra });

describe('the two faces of one wall', () => {
  const a = unfoldingView(partition(), A), b = unfoldingView(partition(), B);
  it('side A: from the start of the wall to the right', () => {
    expect(rows(a)).toEqual({ below: ['40 60 75 125', '300'], above: ['190 80 30'] });
    expect([span(a, 'a1'), span(a, 'a2'), span(a, 'a3')]).toEqual([[0, 400], [400, 1000], [1000, 1750]]);
  });
  it('side B: the same wall from behind, so the door stands left and the run begins at the right', () => {
    expect(rows(b)).toEqual({ below: ['120 70 60 50', '300'], above: ['30 80 190'] });
    expect([span(b, 'b1'), span(b, 'b2'), span(b, 'b3')]).toEqual([[2500, 3000], [1900, 2500], [1200, 1900]]);
  });
  it('the worktop is one piece over the own cabinets', () => {
    const top = (v: UnfoldingView) => v.lines.filter((l) => l.layer === 'MODULE' && l.a[1] === 0.86 && l.b[1] === 0.86).map((l) => [l.a[0], l.b[0]]);
    expect([top(a), top(b)]).toEqual([[[0, 1.75]], [[1.2, 3]]]);
  });
  it('each has its own run, turned to its viewer, and names the other one', () => {
    for (const [view, own, side] of [[a, ['a1', 'a2', 'a3'], A], [b, ['b1', 'b2', 'b3'], B]] as const) {
      expect(view.subjects.map((s) => s.id)).toEqual(own);
      expect(view.subjects.every((s) => s.seen === 'DRAWN' && s.y[0] === 0 && Math.abs(s.y[1] - 0.86) < 1e-9)).toBe(true);
      // Of the two with doors; a cabinet seen from behind has no fronts.
      expect(new Set(view.fronts.map((f) => f.id))).toEqual(new Set([own[0], own[2]]));
      expect(notes(partition(), side)).toContain('Başka duvarda, çizilmedi: 3 ürün.');
    }
    expect(a.subjects[0]!.item.rotationY).toBeCloseTo(0, 9);
    expect(Math.cos(b.subjects[0]!.item.rotationY)).toBeCloseTo(-1, 9);
  });
  it('the hinge of one door is on the side where its viewer sees it', () => {
    const door = (v: UnfoldingView, id: string) => v.fronts.filter((f) => f.id === id).map((f) => [Math.round(f.u[0] * 100), f.opening.kind === 'SIDE' ? f.opening.side : f.opening.kind]);
    // The same module on both faces, at its own place, with its hinge on the same hand.
    expect(door(a, 'a1').map((d) => d[1])).toEqual(door(b, 'b1').map((d) => d[1]));
    expect(door(a, 'a1')[0]![0]).toBe(0);
    expect(door(b, 'b1')[0]![0]).toBe(250);
  });
  it('the wall itself is neither in front of itself nor away from itself, and its door is not left out', () => {
    for (const [v, other] of [[a, 'b'], [b, 'a']] as const) {
      expect(v.leftOut).toEqual({ OTHER_WALL: [1, 2, 3].map((n) => ({ id: `item:${other}${n}`, name: '' })) });
      expect(v.openings).toHaveLength(1);
      expect(v.openings[0]!.faces).toHaveLength(1);
      expect(v.jogs).toEqual([]);
    }
  });
  it('the names and the notes', () => {
    expect(a.name).toBe('Bölme 1, A yüzü');
    expect(wallUnfolding(partition(), B).title).toBe('Duvar açınımı – Mutfak, Bölme 1, B yüzü');
    expect(notes(partition(), B)).toContain('Bölmenin B yüzünün görünüşü. Ölçüler cm, kotlar metre; kotlar bu odanın bitmiş zemininden.');
    expect(notes(partition(), B).join(' ')).not.toMatch(/arkasındaki odanın|içeriden görünüşü/);
    expect(notes(partition(), 0).join(' ')).toMatch(/Duvarın içeriden görünüşü.*arkasındaki odanın/);
  });
});

describe('the place of the wall', () => {
  it('a turned wall has the same sheets', () => {
    for (const rotationY of [0.7, -Math.PI / 2, 2.9]) for (const side of [A, B]) {
      const turned = unfoldingView(partition({ rotationY, x: 2.4, z: 2.1, width: 3 }), side), straight = unfoldingView(partition(), side);
      expect(rows(turned)).toEqual(rows(straight));
      expect(turned.fronts.map((f) => [f.id, f.key, f.u.map((x) => Math.round(x * 1000))])).toEqual(straight.fronts.map((f) => [f.id, f.key, f.u.map((x) => Math.round(x * 1000))]));
      expect(turned.leftOut).toEqual(straight.leftOut);
      // Turned by a quarter it runs like a wall of the room, but it is no piece of it.
      expect(turned.jogs).toEqual([]);
    }
  });
  it('another wall against its end does not shorten it; one that ends at the face stands on the sheet', () => {
    // The end piece lies beyond x = 4; the other wall comes from the opposite wall and meets A 220 to 230 cm from its start, in front of the door.
    const input = partition({}, { structures: [wallOf('part'), wallOf('end', { x: 4.05, width: 1, rotationY: Math.PI / 2 }), wallOf('tee', { x: 3.25, z: 3.025, width: 1.95, rotationY: Math.PI / 2 })] });
    const view = unfoldingView(input, A);
    expect(view.length).toBeCloseTo(3, 9);
    const upright = view.lines.filter((l) => l.layer === 'WALL' && l.a[0] === l.b[0]).map((l) => Math.round(l.a[0] * 1000));
    expect(upright).toEqual(expect.arrayContaining([2200, 2300]));
    // Neither stands in front of B.
    expect(unfoldingView(input, B).leftOut.STRUCTURE_FAR).toHaveLength(2);
  });
  it('a wall centred on the end is cut at the end of the face', () => {
    const input = partition({}, { structures: [wallOf('part'), wallOf('end', { x: 4, width: 2, rotationY: Math.PI / 2 })] });
    for (const [side, from, to] of [[A, 2.95, 3], [B, 0, 0.05]] as const) {
      const view = unfoldingView(input, side), us = view.lines.flatMap((l) => [l.a[0], l.b[0]]);
      expect([Math.min(...us) >= 0, Math.max(...us) <= 3]).toEqual([true, true]);
      expect(view.lines.some((l) => l.layer === 'WALL' && l.a[0] === (side === A ? from : to) && l.b[0] === l.a[0])).toBe(true);
    }
  });
  it('of two interior walls each has its own doors and its own number', () => {
    const input = partition({}, { structures: [wallOf('part'), wallOf('other', { z: 3, width: 2 })], structureOpenings: [
      { id: 'd1', structureId: 'part', type: 'DOOR', offset: 1.9, width: 0.8, height: 2.05, sillHeight: 0, swing: 'NONE' }, { id: 'w1', structureId: 'other', type: 'WINDOW', offset: 0.2, width: 0.5, height: 1, sillHeight: 1, swing: 'NONE' },
    ] });
    const view = unfoldingView(input, { structureId: 'other', side: 'B' });
    expect(view.name).toBe('Bölme 2, B yüzü');
    expect(rows(view).above).toEqual(['130 50 20']);
    expect(rows(unfoldingView(input, B)).above).toEqual(['30 80 190']);
  });
  it('a face without anything has its outline, its length and its door', () => {
    const { scene: _scene, ...rest } = partition(), input = unfoldingInput(rest.room, free());
    expect(rows(unfoldingView(input, B))).toEqual({ below: ['300'], above: ['30 80 190'] });
    expect(unfoldingView(input, B).leftOut).toEqual({});
  });
  it('a wall of the room and an interior wall of the same length have different sheets', () => {
    const input = unfoldingInput(rectRoom(3, 4, { openings: [opening('w', 0, 'WINDOW', 0.2, 1, 1.2, 0.9)], structures: [wallOf('part', { x: 1.5 })] }), free());
    expect(wallUnfolding(input, 0).title).toBe('Duvar açınımı – Mutfak, Duvar 1');
    expect(wallUnfolding(input, A).title).toBe('Duvar açınımı – Mutfak, Bölme 1, A yüzü');
    expect([0, A, B].map((w) => unfoldingView(input, w as UnfoldingWall).openings.length)).toEqual([1, 0, 0]);
  });
  it('throws for a face that is not there', () => {
    expect(() => unfoldingView(partition(), { structureId: 'gone', side: 'A' })).toThrow(RangeError);
  });
});

describe('what is stored for the walls of the room is not on a face', () => {
  // On wall 1: a lining, a light line, a curtain rail and a zone that is refused because it lies over the lining. The floor is 15 cm higher in front of side A only.
  const base = partition({}, { raisedAreas: [{ id: 'step', x: 0, z: 2.05, width: 5, depth: 1.95, elevation: 0.15 }] });
  const designZones = [
    { id: 'lining', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2, top: 2.2, protrusion: 0.15 }, { id: 'refused', kind: 'WALL_ZONE', wallId: 'w0', from: 0.6, to: 1, finish: { key: 'wall/white' } },
    { id: 'light', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w0', from: 2.5, to: 4, edge: 'CEILING' } },
  ] as unknown as DesignZone[];
  const curtainRails = [{ id: 'rail', wallIndex: 0, offset: 0.5, length: 2, height: 2.4 }] as SceneDocument['curtainRails'];
  const scene = { ...base.scene, designZones, curtainRails }, input = { ...unfoldingInput(base.room, scene), roomName: 'Mutfak' };
  it('the fixture: all four are on the sheet of wall 1', () => {
    const view = unfoldingView(input, 0);
    expect([view.leftOut.LED?.length, view.leftOut.CURTAIN?.length, view.leftOut.RAIL_OTHER_WALL]).toEqual([1, 1, undefined]);
    expect(view.lines.some((l) => l.layer === 'WALL' && l.a[1] === 2.2 && l.b[1] === 2.2)).toBe(true);
    expect(notes(input, 0).join(' ')).toContain('Tasarımda olup uygulanamayan, çizilmeyen: 1 duvar alanı.');
  });
  it.each([[A, 0.15], [B, 0]] as const)('%j: none of them, and the floor as it is in front of this face (%d m)', (side, floor) => {
    const view = unfoldingView(input, side), plain = unfoldingView(base, side);
    expect(view.leftOut).toEqual({ ...plain.leftOut, RAIL_OTHER_WALL: [{ id: 'rail:rail', name: '' }] });
    expect(view.lines).toEqual(plain.lines);
    expect(view.jogs).toEqual([]);
    expect(notes(input, side).join(' ')).not.toMatch(/uygulanamayan|Işık hattı|Perde/);
    expect(view.floor).toHaveLength(1);
    expect(view.floor[0]!.y.map((y) => Math.round(y * 1000))).toEqual([floor * 1000, floor * 1000]);
  });
});

describe('what stands elsewhere', () => {
  // 5 x 4 m, the wall at z = 2: one sofa with its back to A, one to B, one to wall 1, one free.
  const input = unfoldingInput(rectRoom(5, 4, { structures: [wallOf('part')] }), free(
    placed('onA', 'chair', 1.6, 2.32), placed('onB', 'chair', 2.2, 1.68, { rotationY: Math.PI }), placed('onRoom', 'chair', 2.5, 0.3), placed('free', 'chair', 3, 3.1),
  ));
  it.each([[A, 'onA'], [B, 'onB'], [0 as UnfoldingWall, 'onRoom']])('on %j only %s is drawn', (wall, id) => {
    const view = unfoldingView(input, wall);
    expect(view.subjects.map((s) => s.id)).toEqual([id]);
    expect(notes(input, wall)).toEqual(expect.arrayContaining(['Başka duvarda, çizilmedi: 2 ürün.', wall === 0 ? 'Odada duvardan uzak, çizilmedi: 1 ürün.' : 'Bu yüzün önünde olmayan diğer ürünler, çizilmedi: 1.']));
  });
  it('what joins the wall or stands at its narrow end is not said to be away from it', () => {
    // An L: the other wall goes on from the end at x = 4 to +z. A chair stands at the end at x = 1, a scanned cabinet at side A.
    const corner = unfoldingInput(rectRoom(5, 4, { structures: [wallOf('part'), wallOf('l', { x: 4.05, z: 2.75, width: 1.6, rotationY: Math.PI / 2 })], capturedObjects: [
      { id: 'c', category: 'cabinet', width: 0.8, depth: 0.5, height: 0.9, position: { x: 2.5, y: 0, z: 2.32 }, rotationY: 0, visible: true, userCorrected: false },
    ] }), free(placed('end', 'chair', 0.72, 2, { rotationY: -Math.PI / 2 })));
    expect(notes(corner, B)).toEqual(expect.arrayContaining(['Bu yüzün önünde olmayan kolon ve iç duvar, çizilmedi: 1.', 'Bu yüzün önünde olmayan diğer ürünler, çizilmedi: 1.', 'Bu yüzün önünde olmayan mevcut eşya, çizilmedi: 1.']));
    for (const side of [A, B]) expect(notes(corner, side).join(' ')).not.toMatch(/[Dd]uvardan uzak/);
    // The sheets of the walls of the room keep their words.
    expect(notes(corner, 0).join(' ')).toMatch(/Duvardan uzak kolon ve iç duvar, çizilmedi: 2\./);
  });
  it('side B counts from the other end', () => {
    const wide = (id: string, wall: UnfoldingWall) => { const [from, to] = unfoldingView(input, wall).subjects.find((s) => s.id === id)!.u; return Math.round(((from + to) / 2) * 100); };
    expect(wide('onA', A)).toBe(60);
    expect(wide('onB', B)).toBe(180);
  });
});

describe('a wall that hangs from the ceiling', () => {
  const { input, wall } = SMALL_ROOMS.hangingFace();
  it('side B: the run in mirrored order', () => {
    expect(rows(unfoldingView(input, wall))).toEqual({ below: ['200'], above: ['30 50 60 60'] });
  });
  it('its lower edge is drawn where no cabinet hides it, and has a level', () => {
    const edge = unfoldingView(input, wall).lines.filter((l) => l.layer === 'WALL' && l.a[1] === 1.7 && l.b[1] === 1.7).map((l) => [l.a[0], l.b[0]]);
    expect(edge).toEqual([[0, 0.3], [1.4, 2]]);
    const levels = wallUnfolding(input, wall).entities.flatMap((e) => (e.kind === 'text' && e.layer === 'A-LEVL--T-' ? [e.text] : []));
    expect(levels).toContain('+1,70 bölme altı');
    expect(notes(input, wall)).toContain('Bölme tavandan sarkar; alt kenarının altı açıktır.');
    expect(notes(partition(), A).join(' ')).not.toContain('sarkar');
  });
});

describe('the walls to choose from', () => {
  const names = (input: WallUnfoldingInput) => unfoldingWalls(input.room, input.scene).map((w) => w.name + (w.cabinets ? ' *' : ''));
  it('the walls of the room, then both faces, with a mark for cabinets', () => {
    expect(names(partition())).toEqual(['Duvar 1', 'Duvar 2', 'Duvar 3', 'Duvar 4', 'Bölme 1, A yüzü *', 'Bölme 1, B yüzü *']);
    const kitchen = unfoldingInput(rectRoom(3, 3), sceneOf([lineMember('a', 'r', 0)], [run('r', 'w2'), run('empty', 'w1')]));
    expect(names(kitchen)).toEqual(['Duvar 1', 'Duvar 2', 'Duvar 3 *', 'Duvar 4']);
  });
  it('a hanging wall counts in the numbers, but only a face with a run is listed', () => {
    const structures = [wallOf('hang', { z: 1, drop: 0.4 }), { ...wallOf('column', { width: 0.3 }), kind: 'COLUMN' as const }, wallOf('part')];
    expect(names(unfoldingInput(rectRoom(5, 4, { structures }), free())).slice(4)).toEqual(['Bölme 2, A yüzü', 'Bölme 2, B yüzü']);
    expect(names(SMALL_ROOMS.hangingFace().input).slice(4)).toEqual(['Bölme 1, B yüzü *']);
  });
  it('a wall of the design follows, a lining is none', () => {
    const designZones = [
      { id: 'lining', kind: 'WALL_ZONE', wallId: 'w0', from: 0.5, to: 2, top: 2.7, protrusion: 0.15 },
      { id: 'new', kind: 'NEW_WALL', x: 2, z: 3.2, width: 1.5, depth: 0.1, rotationY: 0 },
    ] as unknown as DesignZone[];
    const input = unfoldingInput(rectRoom(5, 4, { structures: [wallOf('part')] }), { ...free(), designZones });
    expect((input.room.structures ?? []).map((s) => s.id)).toEqual(expect.arrayContaining(['part', 'dz:lining', 'dz:new']));
    expect(names(input).slice(4)).toEqual(['Bölme 1, A yüzü', 'Bölme 1, B yüzü', 'Bölme 2, A yüzü', 'Bölme 2, B yüzü']);
    expect(unfoldingWalls(input.room, input.scene)[6]!.wall).toEqual({ structureId: 'dz:new', side: 'A' });
    expect(wallUnfolding(input, { structureId: 'dz:new', side: 'B' }).title).toMatch(/Bölme 2, B yüzü$/);
  });
});
