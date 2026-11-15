import { describe, expect, it } from 'vitest';
import { type CeilingArea, type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import {  composeElevation, relativeRise, removeArea, startLevel, type AddStepResult, type StepRoom } from './areaSteps';
import { floorElevationAt, validateRaisedAreas } from './raisedAreas';
import { ceilingElevationAt, validateCeilingAreas } from './ceilingAreas';
import { extrudeRoom } from './extrude';
import { stepEdges } from './floorProfile';
import { polygonArea } from './polygon';
import { L_ROOM, RECT_5X4, hLine, rectArea, room, vLine, addStepMany } from './areaTestKit';

const CAPS = { raisedMax: 32, ceilingMax: 64 };
const ok = (r: AddStepResult) => {
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r;
};
const withRaised = (r: StepRoom, res: AddStepResult): StepRoom => ({ ...r, raisedAreas: ok(res).areas as RaisedArea[] });
const withCeiling = (r: StepRoom, res: AddStepResult): StepRoom => ({ ...r, ceilingAreas: ok(res).areas as CeilingArea[] });
const step = (line: { a: Vec2; b: Vec2; side: 1 | -1 }, rise: number) => ({ ...line, rise });
const clean = (r: StepRoom) => expect(validateRaisedAreas(r, CAPS)).toEqual([]);

describe('addStep (LV-8a §3 table)', () => {
  it('heights: composeElevation and relativeRise are exact in decimal', () => {
    expect(composeElevation(0.15, 0.15)).toBe(0.3);
    expect(relativeRise(0.15, 0.3)).toBe(0.15);
  });

  it('base host, tapped side holds no area: a new split on the line', () => {
    const r = ok(addStepMany(room(), 'raised', step(vLine(1, -1), 0.15)));
    expect(r.host).toBe('base');
    expect(r.areas).toHaveLength(1);
    const a = r.areas[0] as RaisedArea;
    expect(a.split).toBeDefined();
    expect(a.elevation).toBe(0.15);
    expect(polygonArea(a.polygon!)).toBeCloseTo(16, 6);
    clean(withRaised(room(), r));
  });

  it('F1: two parallel steps = three levels, two risers, tops exactly the stepped part', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.15)));
    const res2 = ok(addStepMany(r1, 'raised', step(vLine(3, -1), 0.15)));
    expect(res2.host).toBe('split');
    const r2 = withRaised(r1, res2);
    expect(r2.raisedAreas).toHaveLength(2);
    const byId = new Map(r2.raisedAreas.map((a) => [a.id, a]));
    const first = r1.raisedAreas[0]!;
    expect(byId.get(first.id)!.bandSplit).toBeDefined(); // the host keeps its id and level as a band
    expect(byId.get(first.id)!.elevation).toBe(0.15);
    expect(floorElevationAt(r2, 0.5, 2)).toBe(0);
    expect(floorElevationAt(r2, 2, 2)).toBe(0.15);
    expect(floorElevationAt(r2, 4, 2)).toBe(0.3);
    clean(r2);
    // no crack: the tops add up to the whole stepped part
    const geo = extrudeRoom({ ...r2, raisedAreas: r2.raisedAreas });
    const area = (m: { positions: Float32Array; indices: Uint32Array }) => {
      let s = 0;
      for (let i = 0; i < m.indices.length; i += 3) {
        const [a, b, c] = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!];
        s += Math.abs((m.positions[b * 3]! - m.positions[a * 3]!) * (m.positions[c * 3 + 2]! - m.positions[a * 3 + 2]!) - (m.positions[c * 3]! - m.positions[a * 3]!) * (m.positions[b * 3 + 2]! - m.positions[a * 3 + 2]!)) / 2;
      }
      return s;
    };
    expect(geo.raisedTops.reduce((s, m) => s + area(m), 0)).toBeCloseTo(4 * 4, 6);
    // two risers, the second from 0.15 to 0.30; stepEdges equals the emitted risers
    expect(geo.raisedRisers).toHaveLength(2);
    const edges = stepEdges(r2);
    expect(edges).toHaveLength(2);
    const lows = edges.map((e) => [e.yLow, e.yHigh]).sort((a, b) => a[1]! - b[1]!);
    expect(lows).toEqual([
      [0, 0.15],
      [0.15, 0.3],
    ]);
  });

  it('split host, tapped side toward its line: the tapped piece takes the host id and the new level, the far piece the old level', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.3)));
    const hostId = r1.raisedAreas[0]!.id;
    const res = ok(addStepMany(r1, 'raised', step(vLine(3, 1), 0.1))); // tap x < 3: toward the host's line x = 1
    const r2 = withRaised(r1, res);
    const tapped = r2.raisedAreas.find((a) => a.id === hostId)!;
    expect(tapped.bandSplit).toBeDefined();
    expect(tapped.elevation).toBe(0.4); // start 0.3 + rise 0.1
    const far = r2.raisedAreas.find((a) => a.id !== hostId)!;
    expect(far.split).toBeDefined();
    expect(far.elevation).toBe(0.3);
    expect(floorElevationAt(r2, 2, 2)).toBe(0.4);
    expect(floorElevationAt(r2, 4, 2)).toBe(0.3);
    clean(r2);
  });

  it('split host, a drop to level 0 emits no area for that piece', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.2)));
    const res = ok(addStepMany(r1, 'raised', step(vLine(3, -1), -0.2)));
    const r2 = withRaised(r1, res);
    expect(r2.raisedAreas).toHaveLength(1); // x > 3 falls back to the base floor
    expect(floorElevationAt(r2, 4, 2)).toBe(0);
    expect(floorElevationAt(r2, 2, 2)).toBe(0.2);
    expect(res.added).toEqual([]);
    clean(r2);
  });

  it('a level below 0 or between 0 and 2 cm is RAISED_ELEVATION_RANGE', () => {
    expect(addStepMany(room(), 'raised', step(vLine(1, -1), -0.1))).toMatchObject({ ok: false, code: 'RAISED_ELEVATION_RANGE' });
    expect(addStepMany(room(), 'raised', step(vLine(1, -1), 0.01))).toMatchObject({ ok: false, code: 'RAISED_ELEVATION_RANGE' });
    expect(addStepMany(room(), 'raised', step(vLine(1, -1), 1.5))).toMatchObject({ ok: false, code: 'RAISED_ELEVATION_RANGE' });
  });

  it('bandSplit host: two bands, the tapped one takes the new level, the other keeps the host id and level', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.15)));
    const r2 = withRaised(r1, addStepMany(r1, 'raised', step(vLine(4, -1), 0.15))); // band(1,4) .15 + split(4) .30
    const band = r2.raisedAreas.find((a) => a.bandSplit)!;
    const res = ok(addStepMany(r2, 'raised', step(vLine(2.5, -1), 0.05))); // inside the band, tap toward x > 2.5
    expect(res.host).toBe('band');
    const r3 = withRaised(r2, res);
    expect(r3.raisedAreas.find((a) => a.id === band.id)!.elevation).toBe(0.15); // the piece toward x = 1 keeps the id
    expect(floorElevationAt(r3, 1.5, 2)).toBe(0.15);
    expect(floorElevationAt(r3, 3, 2)).toBe(0.2);
    expect(floorElevationAt(r3, 4.5, 2)).toBe(0.3);
    clean(r3);
  });

  it('F2: step flush against a platform edge needs no host cut; a step line through a rectangle is AREA_STEP_SHAPE', () => {
    const platform = rectArea('p', 3, 0, 2, 1, 0.4);
    const stepRect = rectArea('s', 3, 1, 2, 1, 0.2); // flush against the platform's front edge, same width
    const disjoint = { ...room(), raisedAreas: [platform, stepRect] };
    clean(disjoint);
    const edges = stepEdges(disjoint);
    // the shared edge z = 1 carries ONE riser from 0.2 to 0.4 (from the higher area)
    const shared = edges.filter((e) => Math.abs(e.a[1] - 1) < 1e-9 && Math.abs(e.b[1] - 1) < 1e-9);
    expect(shared).toHaveLength(1);
    expect([shared[0]!.yLow, shared[0]!.yHigh]).toEqual([0.2, 0.4]);
    expect(shared[0]!.sourceId).toBe('p');
    // a band step elsewhere, disjoint
    const withBand = withRaised(disjoint, addStepMany(disjoint, 'raised', step(vLine(1, 1), 0.15))); // x < 1: no area there
    clean(withBand);
    // the line x = 1 (side x > 1) tapped side holds the rectangles: nearest has no chord -> refused
    expect(addStepMany(disjoint, 'raised', step(vLine(1, -1), 0.15))).toMatchObject({ ok: false, code: 'AREA_STEP_SHAPE' });
    // a line through the rectangle
    expect(addStepMany(disjoint, 'raised', step(vLine(4, -1), 0.1))).toMatchObject({ ok: false, code: 'AREA_STEP_SHAPE' });
  });

  it('refuses a free polygon, a ring, a grouped area and a ceiling area with a transition as host', () => {
    const poly: RaisedArea = { id: 'poly', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2, polygon: [[1, 1], [3, 1], [3, 3], [1, 3]] };
    expect(addStepMany(room(RECT_5X4, { raisedAreas: [poly] }), 'raised', step(vLine(2, -1), 0.1))).toMatchObject({ ok: false, code: 'AREA_STEP_SHAPE' });
    const grouped = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.2)));
    grouped.raisedAreas[0] = { ...grouped.raisedAreas[0]!, groupId: 'g' };
    expect(addStepMany(grouped, 'raised', step(vLine(3, -1), 0.1))).toMatchObject({ ok: false, code: 'AREA_STEP_SHAPE' });
    const slope = room(RECT_5X4, {
      ceilingAreas: [{ id: 'c', x: 0, z: 0, width: 5, depth: 4, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.3 } }],
    });
    expect(addStepMany(slope, 'ceiling', step(vLine(2, -1), 0.1))).toMatchObject({ ok: false, code: 'AREA_STEP_SHAPE' });
  });

  it('F4: a new line crossing any existing chord (not only the host) is RAISED_BAND_LINES_CROSS', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(2, -1), 0.15)));
    const res = addStepMany(r1, 'raised', step(hLine(2, -1), 0.1));
    expect(res).toMatchObject({ ok: false, code: 'RAISED_BAND_LINES_CROSS', otherAreaId: r1.raisedAreas[0]!.id });
    // checked against EVERY chord: a second area whose chord is far from the host
    const r2 = withRaised(r1, addStepMany(r1, 'raised', step(vLine(4, -1), 0.1)));
    const crossingOnly = addStepMany(r2, 'raised', step(hLine(2, 1), 0.1));
    expect(crossingOnly).toMatchObject({ ok: false, code: 'RAISED_BAND_LINES_CROSS' });
  });

  it('F4: two splits whose regions nest overlap: RAISED_AREAS_OVERLAP with otherAreaId (validator)', () => {
    const a = ok(addStepMany(room(), 'raised', step(vLine(1, -1), 0.15))).areas[0] as RaisedArea;
    const b = ok(addStepMany(room(), 'raised', step(vLine(3, -1), 0.3))).areas[0] as RaisedArea;
    const nested = { ...room(), raisedAreas: [a, { ...b, id: 'other' }] };
    const issues = validateRaisedAreas(nested, CAPS);
    expect(issues).toContainEqual(expect.objectContaining({ code: 'RAISED_AREAS_OVERLAP', areaId: a.id, otherAreaId: 'other' }));
  });

  it('F3: two non-crossing diagonal steps (band + split), also lines meeting at a wall point', () => {
    const d1 = { a: [0, 3] as Vec2, b: [3, 0] as Vec2, side: -1 as const }; // far corner side
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(d1, 0.15)));
    const d2 = { a: [1.5, 4] as Vec2, b: [5, 0.5] as Vec2, side: 1 as const }; // parallel to d1, further out
    const res = ok(addStepMany(r1, 'raised', step(d2, 0.15)));
    const r2 = withRaised(r1, res);
    expect(r2.raisedAreas).toHaveLength(2);
    clean(r2);
    // meeting at a wall point (0, 4.. -> (2.5, 0)) is accepted
    const base = withRaised(room(), addStepMany(room(), 'raised', step({ a: [2.5, 0] as Vec2, b: [5, 4] as Vec2, side: -1 }, 0.1)));
    const touching = addStepMany(base, 'raised', step({ a: [2.5, 0] as Vec2, b: [0, 4] as Vec2, side: -1 }, 0.1));
    // not crossing: the verdict is never BAND_LINES_CROSS
    if (!touching.ok) expect(touching.code).not.toBe('RAISED_BAND_LINES_CROSS');
  });

  it('F3 rounding: the addStep verdict is the same with every line point rounded to 1 mm and to 1 cm', () => {
    const rnd = (v: number, st: number) => Math.round(v / st) * st;
    const cases: { a: Vec2; b: Vec2; side: 1 | -1 }[][] = [
      [{ a: [0.37, 3.02], b: [3.11, 0.4], side: -1 }, { a: [1.43, 3.97], b: [4.62, 0.78], side: 1 }], // two diagonals
      [{ a: [2.5, 0], b: [5, 3.2], side: -1 }, { a: [2.5, 0], b: [0, 3.7], side: -1 }], // meeting at a wall point
      [{ a: [2.01, 0], b: [2.01, 4], side: -1 }, { a: [0, 1.98], b: [5, 1.98], side: 1 }], // crossing
    ];
    for (const lines of cases) {
      {
        const verdicts = [0, 0.001, 0.01].map((step) => {
          let r = room();
          const out: string[] = [];
          for (const l of lines) {
            const q = step === 0 ? l : { ...l, a: [rnd(l.a[0], step), rnd(l.a[1], step)] as Vec2, b: [rnd(l.b[0], step), rnd(l.b[1], step)] as Vec2 };
            const res = addStepMany(r, 'raised', { ...q, rise: 0.15 });
            out.push(res.ok ? 'ok' : res.code);
            if (res.ok) r = { ...r, raisedAreas: res.areas as RaisedArea[] };
          }
          return out.join(',');
        });
        expect(new Set(verdicts).size).toBe(1);
      }
    }
  });

  it('startLevel: the level a row starts from (raised and ceiling)', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.15)));
    const r2 = withRaised(r1, addStepMany(r1, 'raised', step(vLine(3, -1), 0.15)));
    const bandArea = r2.raisedAreas.find((a) => a.bandSplit)!;
    const upper = r2.raisedAreas.find((a) => a.split)!;
    expect(startLevel(r2, 'raised', bandArea)).toBe(0);
    expect(startLevel(r2, 'raised', upper)).toBe(0.15);
    expect(startLevel(r2, 'raised', rectArea('x', 0, 0, 1, 1, 0.1))).toBeUndefined();
  });

  it('removeArea: the others keep their levels', () => {
    const r1 = withRaised(room(), addStepMany(room(), 'raised', step(vLine(1, -1), 0.15)));
    const r2 = withRaised(r1, addStepMany(r1, 'raised', step(vLine(3, -1), 0.15)));
    const upper = r2.raisedAreas.find((a) => a.split)!;
    const left = removeArea(r2.raisedAreas, upper.id);
    expect(left).toHaveLength(1);
    expect(floorElevationAt({ raisedAreas: left }, 2, 2)).toBe(0.15);
    expect(floorElevationAt({ raisedAreas: left }, 4, 2)).toBe(0);
  });

  it('works in an L-shaped room', () => {
    const l = room(L_ROOM);
    const r = withRaised(l, addStepMany(l, 'raised', step({ a: [4.5, 0], b: [4.5, 2], side: -1 }, 0.1)));
    expect(floorElevationAt(r, 5.5, 1)).toBe(0.1);
    expect(floorElevationAt(r, 1, 1)).toBe(0);
    expect(validateRaisedAreas(r, CAPS)).toEqual([]);
  });
});

describe('addStep for ceilings', () => {
  it('C1: two nested steps, each lower than the last, need no band (lowest wins)', () => {
    const r1 = withCeiling(room(), addStepMany(room(), 'ceiling', step(vLine(1, -1), 0.1)));
    const r2 = withCeiling(r1, addStepMany(r1, 'ceiling', step(vLine(3, -1), 0.1)));
    expect(validateCeilingAreas(r2, CAPS)).toEqual([]);
    expect(ceilingElevationAt(r2, 0.5, 2)).toBeCloseTo(2.7, 9);
    expect(ceilingElevationAt(r2, 2, 2)).toBeCloseTo(2.6, 9);
    expect(ceilingElevationAt(r2, 4, 2)).toBeCloseTo(2.5, 9);
  });

  it('C2: a step back up uses a band cut: the nested higher area would hide under the lower one', () => {
    const r1 = withCeiling(room(), addStepMany(room(), 'ceiling', step(vLine(1, -1), 0.3)));
    const res = ok(addStepMany(r1, 'ceiling', step(vLine(3, -1), -0.1))); // x > 3 only drops 0.2: back up by 0.1
    const r2 = withCeiling(r1, res);
    expect(ceilingElevationAt(r2, 2, 2)).toBeCloseTo(2.4, 9);
    expect(ceilingElevationAt(r2, 4, 2)).toBeCloseTo(2.5, 9);
    expect(validateCeilingAreas(r2, CAPS)).toEqual([]);
  });
});
