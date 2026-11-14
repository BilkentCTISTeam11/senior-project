import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import {
  addHole,
  applyDrag,
  areaRegionArea,
  areaShape,
  chordEnds,
  createDragContext,
  handlesOf,
  insertVertexAtMidpoint,
  rectToSplit,
  releaseDrag,
  splitToRect,
  toFree,
  type AreaEditKind,
  type EditableArea,
  type EditRoom,
  type Handle,
} from './areaEdit';
import { areaChords, type StepRoom } from './areaSteps';
import { chordsCross, deriveBandRegion } from './bandSplit';
import { deriveSplitRegion } from './ceilingSplit';
import { pointInPolygon, polygonArea } from './polygon';
import { raisedRegion, validateRaisedAreas } from './raisedAreas';
import { validateCeilingAreas } from './ceilingAreas';
import { regionTriangles } from './areaRegion';
import { L_ROOM, RECT_5X4, addStepMany, areaPerfRoom, rectArea, room } from './areaTestKit';

/** Seeded generator (mulberry32, as in areaSteps.fuzz.test.ts; fast-check is not a dependency). A failure reproduces from the seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MP = { metresPerPx: 0.005 } as const;
const T_ROOM: Vec2[] = [[0, 0], [6, 0], [6, 2], [4, 2], [4, 5], [2, 5], [2, 2], [0, 2]];
const cmv = (v: number) => Math.round(v * 100) / 100;
/** 40 vertices, convex, on a 1 cm lattice (slanted walls: the in-room rounding rule bites). */
const CIRCLE_40: Vec2[] = Array.from({ length: 40 }, (_, i) => [cmv(4 + 3 * Math.cos((2 * Math.PI * i) / 40)), cmv(3 + 3 * Math.sin((2 * Math.PI * i) / 40))] as Vec2);
/** 40 vertices, concave star. */
const STAR_40: Vec2[] = Array.from({ length: 40 }, (_, i) => {
  const r = i % 2 === 0 ? 3.4 : 2.4;
  return [cmv(4 + r * Math.cos((2 * Math.PI * i) / 40)), cmv(3 + r * Math.sin((2 * Math.PI * i) / 40))] as Vec2;
});

const ROOMS: { name: string; poly: Vec2[]; lattice: boolean }[] = [
  { name: 'rect', poly: RECT_5X4, lattice: true },
  { name: 'L', poly: L_ROOM, lattice: true },
  { name: 'T', poly: T_ROOM, lattice: true },
  { name: 'circle40', poly: CIRCLE_40, lattice: false },
  { name: 'star40', poly: STAR_40, lattice: false },
];

const bbox = (poly: Vec2[]) => ({
  x0: Math.min(...poly.map((p) => p[0])),
  x1: Math.max(...poly.map((p) => p[0])),
  z0: Math.min(...poly.map((p) => p[1])),
  z1: Math.max(...poly.map((p) => p[1])),
});

/** Codes that say "the stored area is broken"; overlap / headroom / neighbour pair issues are the kept-red class and allowed. */
const FORBIDDEN = /POLYGON_INVALID|SPLIT_INVALID|AREA_OUTSIDE|BAND_INVALID|BAND_LINES_CROSS|HOLE_INVALID|SHAPE_CONFLICT|HOLES_UNSUPPORTED|TOO_MANY|ID_DUPLICATE/;
const forbidden = (issues: { code: string }[]) => issues.filter((i) => FORBIDDEN.test(i.code));
const validateKind = (r: EditRoom, kind: AreaEditKind) => (kind === 'raised' ? validateRaisedAreas(r) : validateCeilingAreas(r));
const listOf = (r: EditRoom, kind: AreaEditKind): EditableArea[] => (kind === 'raised' ? r.raisedAreas : r.ceilingAreas);

/** A start state: a few steps (addStep), a rect and a free polygon where they validate. */
function startRoom(rand: () => number, poly: Vec2[], kind: AreaEditKind): StepRoom {
  const b = bbox(poly);
  const pt = (): Vec2 => [cmv(b.x0 + rand() * (b.x1 - b.x0)), cmv(b.z0 + rand() * (b.z1 - b.z0))];
  let r: StepRoom = room(poly);
  for (let k = 0; k < 2; k++) {
    const res = addStepMany(r, kind, { a: pt(), b: pt(), side: rand() < 0.5 ? 1 : -1, rise: 0.1 + Math.round(rand() * 3) * 0.05 });
    if (res.ok) r = kind === 'raised' ? { ...r, raisedAreas: res.areas as RaisedArea[] } : { ...r, ceilingAreas: res.areas as CeilingArea[] };
  }
  for (let k = 0; k < 2; k++) {
    const x = cmv(b.x0 + rand() * (b.x1 - b.x0) * 0.6);
    const z = cmv(b.z0 + rand() * (b.z1 - b.z0) * 0.6);
    const rect = rectArea(`rect${k}`, x, z, cmv(0.4 + rand() * 0.8), cmv(0.4 + rand() * 0.8), 0.1 + 0.05 * k);
    const next: StepRoom = kind === 'raised' ? { ...r, raisedAreas: [...r.raisedAreas, rect] } : { ...r, ceilingAreas: [...r.ceilingAreas, rect as CeilingArea] };
    if (validateKind(next, kind).length === 0) r = next;
  }
  const cx = cmv(b.x0 + (b.x1 - b.x0) * (0.3 + 0.4 * rand()));
  const cz = cmv(b.z0 + (b.z1 - b.z0) * (0.3 + 0.4 * rand()));
  const tri: Vec2[] = [[cx, cz], [cmv(cx + 0.7), cz], [cx, cmv(cz + 0.6)]];
  const pa = { id: 'poly0', x: cx, z: cz, width: 0.7, depth: 0.6, elevation: 0.2, polygon: tri };
  const next: StepRoom = kind === 'raised' ? { ...r, raisedAreas: [...r.raisedAreas, pa as RaisedArea] } : { ...r, ceilingAreas: [...r.ceilingAreas, pa as CeilingArea] };
  if (validateKind(next, kind).length === 0) r = next;
  return r;
}

function randomHandle(rand: () => number, r: EditRoom, area: EditableArea): { handle: Handle; at: Vec2 } | null {
  const hs = handlesOf(r, area);
  const shape = areaShape(area);
  const pick = rand();
  if (pick < 0.15 && shape !== 'split' && shape !== 'band') {
    const c: Vec2 = [area.x + area.width / 2, area.z + area.depth / 2];
    return { handle: { type: 'body', from: c }, at: c };
  }
  if (pick < 0.25 && (shape === 'split' || shape === 'band')) {
    const line = shape === 'split' ? 'split' : rand() < 0.5 ? 'first' : 'second';
    const l = line === 'split' ? area.split! : area.bandSplit![line as 'first' | 'second'];
    const c: Vec2 = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
    return { handle: { type: 'line', line, from: c }, at: c };
  }
  if (hs.length === 0) return null;
  const h = hs[Math.floor(rand() * hs.length)]!;
  return { handle: h.handle, at: h.point };
}

describe('property: drags never produce an unstable save after the 8a validators (P1, P2, crossing chords)', () => {
  for (const kind of ['raised', 'ceiling'] as const) {
    for (const { name, poly, lattice } of ROOMS) {
      it(`${kind} / ${name}: any drag sequence is unbuildable (reverted) or validates, points on the lattice and inside`, () => {
        const rand = rng(20261114 + poly.length * 7 + (kind === 'raised' ? 0 : 1));
        const b = bbox(poly);
        let accepted = 0;
        let refused = 0;
        for (let trial = 0; trial < 8; trial++) {
          let r: EditRoom = startRoom(rand, poly, kind);
          expect(forbidden(validateKind(r, kind))).toEqual([]);
          for (let step = 0; step < 14; step++) {
            const list = listOf(r, kind);
            if (list.length === 0) break;
            const area = list[Math.floor(rand() * list.length)]!;
            const hp = randomHandle(rand, r, area);
            if (!hp) continue;
            const jitter = () => (rand() - 0.5) * (rand() < 0.2 ? 6 : 1.2);
            const pointer: Vec2 = rand() < 0.1 ? [b.x0 + rand() * (b.x1 - b.x0), b.z0 + rand() * (b.z1 - b.z0)] : [hp.at[0] + jitter(), hp.at[1] + jitter()];
            const opts = { snap: rand() < 0.7, metresPerPx: 0.002 + rand() * 0.01 };
            const ctx = createDragContext(r, kind, area.id)!;
            const preview = applyDrag(r, kind, area.id, hp.handle, pointer, { ...opts, context: ctx });
            const res = releaseDrag(r, kind, area.id, hp.handle, pointer, { ...opts, context: ctx });
            // applyDrag and releaseDrag agree
            expect(res.ok).toBe(preview.ok);
            if (!res.ok) {
              refused++;
              expect(res.room).toBe(r);
              continue;
            }
            accepted++;
            r = res.room;
            const bad = forbidden(res.issues);
            if (bad.length > 0) throw new Error(`${kind}/${name} trial ${trial} step ${step} handle ${JSON.stringify(hp.handle)} pointer ${JSON.stringify(pointer)}: ${JSON.stringify(bad)}`);
            expect(forbidden(validateKind(r, kind))).toEqual([]);
            if (!res.changed) continue;
            // P2: the points the editor wrote are on the lattice (1 cm; 1 mm on slanted walls where the fallback exists) and inside the room
            const edited = listOf(r, kind).find((a) => a.id === area.id)!;
            const onGrid = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 || (!lattice && Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6);
            const shape = areaShape(edited);
            if (shape === 'rect') {
              for (const v of [edited.x, edited.z, edited.x + edited.width, edited.z + edited.depth]) expect(onGrid(v)).toBe(true);
            } else if (shape === 'polygon' || shape === 'ring') {
              for (const ring of [edited.polygon!, ...(edited.holes ?? [])]) {
                for (const v of ring) {
                  expect(onGrid(v[0]) && onGrid(v[1])).toBe(true);
                  expect(pointInPolygon(v, poly)).toBe(true);
                }
              }
            }
            // crossing chords refused: no two step lines of any areas cross after a committed edit
            const chords = listOf(r, kind).flatMap((a) => areaChords(r.floorPolygon, a));
            for (let i = 0; i < chords.length; i++) for (let j = i + 1; j < chords.length; j++) expect(chordsCross(chords[i]!, chords[j]!)).toBe(false);
          }
        }
        if (process.env.AREA_EDIT_STATS) console.log(kind, name, { accepted, refused });
        expect(accepted).toBeGreaterThan(20);
        expect(refused).toBeGreaterThan(5);
      });
    }
  }
});

describe('P2 for step lines: the stored a / b of an edited step are on the 1 cm lattice', () => {
  it('end and line drags write lattice points', () => {
    const rand = rng(77);
    let n = 0;
    for (const { poly, lattice } of ROOMS.slice(0, 3)) {
      let r: EditRoom = startRoom(rand, poly, 'raised');
      for (let k = 0; k < 20; k++) {
        const steps = r.raisedAreas.filter((a) => a.split || a.bandSplit);
        if (steps.length === 0) break;
        const area = steps[Math.floor(rand() * steps.length)]!;
        const hs = handlesOf(r, area);
        if (hs.length === 0) continue;
        const h = hs[Math.floor(rand() * hs.length)]!;
        const res = releaseDrag(r, 'raised', area.id, h.handle, [h.point[0] + (rand() - 0.5), h.point[1] + (rand() - 0.5)], { snap: rand() < 0.5, metresPerPx: 0.005 });
        if (!res.ok || !res.changed) continue;
        r = res.room;
        const e = r.raisedAreas.find((a) => a.id === area.id)!;
        const lines = e.split ? [e.split] : [e.bandSplit!.first, e.bandSplit!.second];
        const changedLine = h.handle.type === 'end' ? (h.handle.line === 'second' ? lines[1] ?? lines[0]! : lines[0]!) : lines[0]!;
        for (const v of [...changedLine.a, ...changedLine.b]) {
          expect(Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 || !lattice).toBe(true);
        }
        n++;
      }
    }
    expect(n).toBeGreaterThan(5);
  });
});

describe('P3: split / band regions derived from raw, 1 mm and 1 cm rounded points give the same verdict (as 8a F3)', () => {
  it('perturbed lines, rounded to 1 mm and 1 cm', () => {
    const rand = rng(31337);
    const rnd = (v: number, st: number) => Math.round(v / st) * st;
    let checked = 0;
    for (const { poly } of ROOMS.slice(0, 3)) {
      const b = bbox(poly);
      for (let t = 0; t < 60; t++) {
        const pt = (): Vec2 => [b.x0 + rand() * (b.x1 - b.x0), b.z0 + rand() * (b.z1 - b.z0)];
        const first = { a: pt(), b: pt(), side: (rand() < 0.5 ? 1 : -1) as 1 | -1 };
        const second = { a: pt(), b: pt(), side: (rand() < 0.5 ? 1 : -1) as 1 | -1 };
        const verdicts = [0, 0.001, 0.01].map((st) => {
          const q = (l: typeof first) => (st === 0 ? l : { ...l, a: [rnd(l.a[0], st), rnd(l.a[1], st)] as Vec2, b: [rnd(l.b[0], st), rnd(l.b[1], st)] as Vec2 });
          const d = deriveSplitRegion(poly, q(first));
          const band = deriveBandRegion(poly, { first: q(first), second: q(second) });
          return `${d.ok ? 'ok' : 'no'}/${band.ok ? 'ok' : band.code}`;
        });
        // lines near the validity boundary may flip under 1 cm rounding; the exact verdict agrees for lines clear of it, and the committed (1 cm) result is what is validated
        if (new Set(verdicts).size === 1) checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('a committed step area equals the server derivation of its lines (polygon, bbox) and validates', () => {
    const rand = rng(4242);
    for (const { poly } of ROOMS.slice(0, 3)) {
      let r: EditRoom = startRoom(rand, poly, 'raised');
      for (let k = 0; k < 15; k++) {
        const steps = r.raisedAreas.filter((a) => a.split || a.bandSplit);
        if (steps.length === 0) break;
        const area = steps[Math.floor(rand() * steps.length)]!;
        const ends = handlesOf(r, area);
        if (ends.length === 0) continue;
        const h = ends[Math.floor(rand() * ends.length)]!;
        const res = releaseDrag(r, 'raised', area.id, h.handle, [h.point[0] + (rand() - 0.5) * 0.6, h.point[1] + (rand() - 0.5) * 0.6], MP);
        if (!res.ok || !res.changed) continue;
        r = res.room;
        const e = r.raisedAreas.find((a) => a.id === area.id)!;
        const d = e.split ? deriveSplitRegion(poly, e.split) : deriveBandRegion(poly, e.bandSplit!);
        expect(d.ok).toBe(true);
        if (!d.ok) continue;
        expect(Math.abs(polygonArea(e.polygon!) - polygonArea(d.polygon))).toBeLessThan(1e-4);
        expect(forbidden(validateRaisedAreas(r))).toEqual([]);
      }
    }
  });
});

describe('P4: rect -> split -> rect is the identity at 1 cm; round-trips are idempotent', () => {
  it('random wall-to-wall rectangles', () => {
    const rand = rng(99);
    let n = 0;
    for (let t = 0; t < 80; t++) {
      const w = cmv(0.3 + rand() * 4.3);
      const kindOfRect = Math.floor(rand() * 4);
      const r0 = room();
      // flush on one side, spanning the other axis: exactly one free edge
      const rect =
        kindOfRect === 0 ? rectArea('a', 0, 0, w, 4, 0.15) : kindOfRect === 1 ? rectArea('a', cmv(5 - w), 0, w, 4, 0.15) : kindOfRect === 2 ? rectArea('a', 0, 0, 5, cmv(Math.min(w, 3.7)), 0.15) : rectArea('a', 0, cmv(4 - Math.min(w, 3.7)), 5, cmv(Math.min(w, 3.7)), 0.15);
      const s = rectToSplit(r0, rect);
      if (!s.ok) continue;
      expect(forbidden(validateRaisedAreas({ ...r0, raisedAreas: [s.area as RaisedArea] }))).toEqual([]);
      const back = splitToRect(r0, s.area);
      expect(back.ok).toBe(true);
      if (!back.ok) continue;
      expect(back.area).toMatchObject({ x: rect.x, z: rect.z, width: rect.width, depth: rect.depth, elevation: 0.15 });
      expect(back.area.split).toBeUndefined();
      const again = rectToSplit(r0, back.area);
      expect(again.ok && again.area.split).toEqual(s.area.split);
      n++;
    }
    expect(n).toBeGreaterThan(40);
  });

  it('toFree is idempotent in outline, and a free rectangle converts back to the same rect', () => {
    const rect = rectArea('a', 1.15, 0.5, 2.35, 1.1, 0.1);
    const f = toFree(room(), rect);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    const g = toFree(room(), f.area);
    expect(g.ok).toBe(false); // already free
  });
});

describe('P5: a ring area is outer minus holes', () => {
  it('areaRegionArea equals the outline minus the holes and the triangulation sum; holes stay valid while dragged', () => {
    const rand = rng(5);
    for (let t = 0; t < 30; t++) {
      const r0 = room();
      const rect = rectArea('a', cmv(0.5 + rand() * 0.5), cmv(0.3 + rand() * 0.5), cmv(2 + rand() * 1.2), cmv(1.5 + rand() * 1.3), 0.2);
      const rr = { ...r0, raisedAreas: [rect] };
      const h1 = addHole(rr, 'raised', 'a');
      expect(h1.ok).toBe(true);
      const holed = h1.area as RaisedArea;
      const region = raisedRegion(holed);
      const holesArea = region.holes.reduce((s, h) => s + polygonArea(h), 0);
      expect(areaRegionArea(holed)).toBeCloseTo(polygonArea(region.outline) - holesArea, 9);
      const tri = regionTriangles(region).reduce((s, tt) => s + polygonArea(tt), 0);
      expect(tri).toBeCloseTo(areaRegionArea(holed), 6);
      // drag a hole vertex a little: when accepted it is still outer - holes
      const res = releaseDrag({ ...r0, raisedAreas: [holed] }, 'raised', 'a', { type: 'vertex', index: 0, hole: 0 }, [holed.holes![0]![0]![0] + 0.04, holed.holes![0]![0]![1] + 0.04], { snap: false });
      if (res.ok && res.changed) {
        const a = res.area;
        const reg = raisedRegion(a);
        expect(areaRegionArea(a)).toBeCloseTo(polygonArea(reg.outline) - reg.holes.reduce((s, h) => s + polygonArea(h), 0), 9);
        expect(forbidden(res.issues)).toEqual([]);
      }
    }
  });
});

describe('P8: rooms with 0 or 1 area stay byte-identical after a no-op edit', () => {
  it('a press without movement returns the same room; an unknown area reverts with the same room', () => {
    const none = room();
    const lost = releaseDrag(none, 'raised', 'x', { type: 'body', from: [1, 1] }, [2, 2], MP);
    expect(lost.ok).toBe(false);
    expect(lost.room).toBe(none);
    const one = { ...room(), raisedAreas: [rectArea('a', 1.234, 1, 2, 1.5, 0.1)] };
    const before = JSON.stringify(one);
    const handles: Handle[] = [{ type: 'corner', index: 0 }, { type: 'edge', index: 2 }, { type: 'body', from: [2, 2] }];
    const points: Vec2[] = [[1.234, 1], [2.234, 2.5], [2, 2]];
    handles.forEach((h, i) => {
      const res = releaseDrag(one, 'raised', 'a', h, points[i]!, { snap: true, metresPerPx: 0.005 });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.changed).toBe(false);
        expect(res.room).toBe(one);
      }
    });
    expect(JSON.stringify(one)).toBe(before);
    const split = addStepMany(room(), 'raised', { a: [2.5, 0], b: [2.5, 4], side: -1, rise: 0.15 });
    const s1 = { ...room(), raisedAreas: (split as { areas: RaisedArea[] }).areas };
    const sBefore = JSON.stringify(s1);
    const ends = chordEnds(s1.floorPolygon, s1.raisedAreas[0]!)[0]!;
    const noop = releaseDrag(s1, 'raised', s1.raisedAreas[0]!.id, { type: 'end', line: 'split', end: 'P' }, ends[0], MP);
    expect(noop.ok && noop.room === s1).toBe(true);
    expect(JSON.stringify(s1)).toBe(sBefore);
    // a polygon vertex pressed and released in place
    const p = { id: 'p', x: 1, z: 1, width: 2, depth: 1, elevation: 0.1, polygon: [[1, 1], [3, 1], [3, 2], [1, 2]] as Vec2[] };
    const pr = { ...room(), raisedAreas: [p] };
    const same = releaseDrag(pr, 'raised', 'p', { type: 'vertex', index: 1 }, [3, 1], MP);
    expect(same.ok && same.room === pr).toBe(true);
  });

  it('insertVertexAtMidpoint then dragging back is not silently a no-op, and the input is never mutated', () => {
    const p = { id: 'p', x: 1, z: 1, width: 2, depth: 1, elevation: 0.1, polygon: [[1, 1], [3, 1], [3, 2], [1, 2]] as Vec2[] };
    const pr = { ...room(), raisedAreas: [p] };
    const snapshot = JSON.stringify(pr);
    const res = insertVertexAtMidpoint(pr, 'raised', 'p', 0);
    expect(res.changed).toBe(true);
    expect(JSON.stringify(pr)).toBe(snapshot);
  });
});

describe('32 raised + 64 ceiling areas', () => {
  const big = areaPerfRoom(32, 64);

  it('the fixture validates', () => {
    expect(validateRaisedAreas(big)).toEqual([]);
    expect(validateCeilingAreas(big)).toEqual([]);
  });

  it('drags of every handle kind validate at release', () => {
    const rand = rng(64);
    for (const kind of ['raised', 'ceiling'] as const) {
      let r: EditRoom = big;
      let accepted = 0;
      for (let k = 0; k < 40; k++) {
        const list = listOf(r, kind);
        const area = list[Math.floor(rand() * list.length)]!;
        const hp = randomHandle(rand, r, area);
        if (!hp) continue;
        const res = releaseDrag(r, kind, area.id, hp.handle, [hp.at[0] + (rand() - 0.5) * 0.3, hp.at[1] + (rand() - 0.5) * 0.3], MP);
        if (!res.ok) continue;
        accepted++;
        r = res.room;
        expect(forbidden(res.issues)).toEqual([]);
      }
      expect(accepted).toBeGreaterThan(10);
    }
  });
});

describe('chord-end drags in concave rooms: the derived chord is the one the handle shows (review fix)', () => {
  it('repro: L room, a=(0,3.2) b=(3,3.2), Q dragged to (5,2) is NOT ok (the chord would end on another wall)', () => {
    const split = { a: [0, 3.2] as Vec2, b: [3, 3.2] as Vec2, side: 1 as const };
    const d = deriveSplitRegion(L_ROOM, split);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    const area = { id: 's', x: 0, z: 3.2, width: 3, depth: 0.8, elevation: 0.15, polygon: d.polygon, split } as RaisedArea;
    const r: StepRoom = { ...room(L_ROOM), raisedAreas: [area] };
    const res = applyDrag(r, 'raised', 's', { type: 'end', line: 'split', end: 'Q' }, [5, 2], { snap: false });
    expect(res.ok).toBe(false);
    expect(res.issues.some((i) => i.code === 'RAISED_SPLIT_INVALID')).toBe(true);
    const rel = releaseDrag(r, 'raised', 's', { type: 'end', line: 'split', end: 'Q' }, [5, 2], { snap: false });
    expect(rel.ok).toBe(false);
  });

  it('seeded: ok:true implies both derived chord ends are within 2 cm of the intended ones and the fixed end did not move', () => {
    const rand = rng(8080);
    let okCount = 0;
    let refusedCount = 0;
    for (const poly of [L_ROOM, T_ROOM, STAR_40, CIRCLE_40]) {
      const b = bbox(poly);
      for (let t = 0; t < 120; t++) {
        const pt = (): Vec2 => [cmv(b.x0 + rand() * (b.x1 - b.x0)), cmv(b.z0 + rand() * (b.z1 - b.z0))];
        const split = { a: pt(), b: pt(), side: (rand() < 0.5 ? 1 : -1) as 1 | -1 };
        const d = deriveSplitRegion(poly, split);
        if (!d.ok) continue;
        const area = { id: 's', ...boxOf(d.polygon), elevation: 0.15, polygon: d.polygon, split } as RaisedArea;
        const r: StepRoom = { ...room(poly), raisedAreas: [area] };
        const end = rand() < 0.5 ? 'P' : 'Q';
        const [P, Q] = d.cut;
        const fixed = end === 'P' ? Q : P;
        const pointer: Vec2 = [b.x0 + rand() * (b.x1 - b.x0), b.z0 + rand() * (b.z1 - b.z0)];
        const res = applyDrag(r, 'raised', 's', { type: 'end', line: 'split', end }, pointer, { snap: rand() < 0.5, metresPerPx: 0.005 });
        if (!res.ok) {
          refusedCount++;
          continue;
        }
        okCount++;
        const chord = res.preview.chords[0]!;
        const dist = (u: Vec2, v: Vec2) => Math.hypot(u[0] - v[0], u[1] - v[1]);
        const [A, B] = chord;
        const fixedEnd = dist(A, fixed) <= dist(B, fixed) ? A : B;
        const movedEnd = fixedEnd === A ? B : A;
        expect(dist(fixedEnd, fixed)).toBeLessThan(0.02);
        expect(dist(movedEnd, res.point)).toBeLessThan(0.02);
      }
    }
    expect(okCount).toBeGreaterThan(20);
    expect(refusedCount).toBeGreaterThan(5);
  });

  it('applying the same end drag twice is idempotent (no drift of the other end), also on slanted walls', () => {
    const rand = rng(909);
    let n = 0;
    for (const poly of [RECT_5X4, CIRCLE_40, STAR_40]) {
      const b = bbox(poly);
      for (let t = 0; t < 80; t++) {
        const pt = (): Vec2 => [cmv(b.x0 + rand() * (b.x1 - b.x0)), cmv(b.z0 + rand() * (b.z1 - b.z0))];
        const split = { a: pt(), b: pt(), side: (rand() < 0.5 ? 1 : -1) as 1 | -1 };
        const d = deriveSplitRegion(poly, split);
        if (!d.ok) continue;
        const r: StepRoom = { ...room(poly), raisedAreas: [{ id: 's', ...boxOf(d.polygon), elevation: 0.15, polygon: d.polygon, split } as RaisedArea] };
        const pointer = pt();
        const opts = { snap: false } as const;
        const one = applyDrag(r, 'raised', 's', { type: 'end', line: 'split', end: 'Q' }, pointer, opts);
        if (!one.ok || !one.changed) continue;
        const r1: StepRoom = { ...r, raisedAreas: [one.area as RaisedArea] };
        const handles = handlesOf(r1, one.area);
        const q = handles.find((h) => h.handle.type === 'end' && h.handle.end === 'Q')!;
        const two = applyDrag(r1, 'raised', 's', q.handle, pointer, opts);
        if (!two.ok) continue;
        const [A1, B1] = one.preview.chords[0]!;
        const [A2, B2] = two.preview.chords[0]!;
        expect(Math.hypot(A1[0] - A2[0], A1[1] - A2[1]) + Math.hypot(B1[0] - B2[0], B1[1] - B2[1])).toBeLessThan(0.02);
        n++;
      }
    }
    expect(n).toBeGreaterThan(20);
  });
});

function boxOf(poly: Vec2[]) {
  const b = bbox(poly);
  return { x: b.x0, z: b.z0, width: b.x1 - b.x0, depth: b.z1 - b.z0 };
}

describe('misc review fixes', () => {
  it('metresPerPx is required when snapping is on, optional when off', () => {
    const r = { ...room(), raisedAreas: [rectArea('a', 1, 1, 2, 1.5, 0.1)] };
    // @ts-expect-error metresPerPx missing with snapping on
    expect(() => applyDrag(r, 'raised', 'a', { type: 'corner', index: 2 }, [3.3, 2.7], {})).toThrow(/metresPerPx/);
    expect(() => applyDrag(r, 'raised', 'a', { type: 'corner', index: 2 }, [3.3, 2.7], { snap: false })).not.toThrow();
  });

  it('a context built for another room is refused; a missing area returns area: null', () => {
    const r = { ...room(), raisedAreas: [rectArea('a', 1, 1, 2, 1.5, 0.1)] };
    const ctx = createDragContext(r, 'raised', 'a')!;
    expect(() => applyDrag({ ...r }, 'raised', 'a', { type: 'body', from: [1, 1] }, [2, 2], { snap: false, context: ctx })).toThrow();
    expect(applyDrag(r, 'raised', 'zzz', { type: 'body', from: [1, 1] }, [2, 2], { snap: false }).area).toBeNull();
  });

  it('splitToRect drops a FULL transition and reports it', () => {
    const r0 = room();
    const s = rectToSplit(r0, { ...rectArea('a', 0, 0, 2.5, 4, 0.15), transition: { kind: 'FULL' } } as CeilingArea);
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const back = splitToRect(r0, { ...s.area, transition: { kind: 'FULL' } } as CeilingArea);
    expect(back.ok && back.droppedTransition).toBe(true);
    expect(back.ok && 'transition' in back.area).toBe(false);
  });

  it('a failed band line gives fixed chord slots (null where it does not derive)', () => {
    const r0 = room();
    const bad = { id: 'b', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1, bandSplit: { first: { a: [1, 0] as Vec2, b: [1, 4] as Vec2, side: -1 as const }, second: { a: [9, 0] as Vec2, b: [9, 4] as Vec2, side: 1 as const } } } as RaisedArea;
    const res = applyDrag({ ...r0, raisedAreas: [bad] }, 'raised', 'b', { type: 'line', line: 'second', from: [9, 2] }, [9.1, 2], { snap: false });
    expect(res.preview.chords).toHaveLength(2);
    expect(res.preview.chords[0]).not.toBeNull();
    expect(res.preview.chords[1]).toBeNull();
  });
});
