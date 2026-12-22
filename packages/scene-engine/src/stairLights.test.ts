import { describe, expect, it } from 'vitest';
import type { DesignZone, StairLight, StairParams } from '@keyif/scene-schema';
import { resolveStairLights, STAIR_LIGHT_SPOT_PIECE_KURUS, stairLightPrice, stairLightRuns, type LightStair } from './lightLines';
import { stairLayout } from './stairs';

const base = { version: 1, origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;
const stairOf = (over: Partial<StairParams> & Pick<StairParams, 'type'>, connectionId = 'c1'): LightStair => {
  const params = { ...base, ...over } as StairParams;
  return { connectionId, params, layout: stairLayout(params, 0, 2.8) };
};
const light = (over: Partial<StairLight> = {}): StairLight => ({ id: 'z1', kind: 'STAIR_LIGHT', connectionId: 'c1', mode: 'NOSING', every: 1, ...over });
const ok = (zone: StairLight, stair: LightStair) => {
  const r = stairLightRuns(zone, [stair]);
  if (!r.ok) throw new Error(r.code);
  return r;
};

const STRAIGHT = stairOf({ type: 'STRAIGHT', wallSide: 'LEFT' });
const WINDERS = stairOf({ type: 'L', turn: 'LEFT', landing: { mode: 'WINDERS' }, wallSide: 'BOTH' } as never);
const U = stairOf({ type: 'U', turn: 'LEFT', wallSide: 'BOTH' } as never);
const SPIRAL = stairOf({ type: 'SPIRAL', width: 0.8, wallSide: 'BOTH', radial: { outerRadius: 0.9, innerRadius: 0.1, totalAngle: 360, rotation: 'CW' } } as never);

describe('stair step light (CV3-11 §4.7)', () => {
  it('lights every riser of a straight stair, the width less 5 cm a side, under the tread', () => {
    const r = ok(light(), STRAIGHT);
    expect(r.runs).toHaveLength(14);
    expect(r.washes).toHaveLength(14);
    for (const run of r.runs) expect(run.length).toBeCloseTo(0.9, 6);
    expect(r.runs[0]!.box.y[1]).toBeCloseTo(0.2 - 0.005, 6);
    // The strip stands out of the first riser face (x = 0), toward who climbs.
    const { origin, normal } = r.runs[0]!.frame;
    expect(origin[0]).toBeCloseTo(0, 6);
    expect(normal[0]).toBeCloseTo(-1, 6);
    expect(ok(light({ every: 3 }), STRAIGHT).runs).toHaveLength(5);
  });

  it('washes the tread below on open risers', () => {
    const open = stairOf({ type: 'STRAIGHT', openRisers: true });
    const quad = ok(light(), open).washes[1]!;
    for (const p of quad) expect(p[1]).toBeCloseTo(0.202, 6);
  });

  it('follows winders and a U landing, one strip per riser edge', () => {
    for (const stair of [WINDERS, U]) {
      const r = ok(light(), stair);
      expect(r.runs).toHaveLength(14);
      const tops = r.runs.map((run) => run.box.y[1]);
      expect([...tops].sort((a, b) => a - b)).toEqual(tops);
      expect(new Set(tops.map((y) => y.toFixed(3))).size).toBe(14);
    }
  });

  it('puts wall spots 30 cm above the tread on the wall side only', () => {
    const r = ok(light({ mode: 'WALL_SPOT', side: 'LEFT', every: 2 }), STRAIGHT);
    expect(r.runs).toHaveLength(7);
    expect(r.washes).toHaveLength(0);
    expect(r.runs[0]!.box.y[0]).toBeCloseTo(0.5, 6);
    expect(Math.abs(r.runs[0]!.frame.origin[1])).toBeCloseTo(0.5, 6);
    expect(stairLightRuns(light({ mode: 'WALL_SPOT', side: 'RIGHT' }), [STRAIGHT])).toMatchObject({ ok: false, code: 'STAIR_LIGHT_NO_WALL' });
    expect(ok(light({ mode: 'WALL_SPOT', side: 'LEFT' }), { ...STRAIGHT, params: { ...STRAIGHT.params, wallSide: undefined }, autoWall: { left: true, right: false } }).runs).toHaveLength(14);
    expect(ok(light({ mode: 'WALL_SPOT', side: 'RIGHT' }), WINDERS).runs.length).toBeGreaterThan(6);
  });

  it('lights a spiral under the nosings and refuses wall spots there', () => {
    expect(ok(light(), SPIRAL).runs.length).toBeGreaterThan(10);
    expect(stairLightRuns(light({ mode: 'WALL_SPOT', side: 'LEFT' }), [SPIRAL])).toMatchObject({ ok: false, code: 'STAIR_LIGHT_NO_WALL' });
  });

  it('refuses a missing stair and a second light, and prices metres or pieces', () => {
    const zones: DesignZone[] = [light(), light({ id: 'z2' }), light({ id: 'z3', connectionId: 'gone' })];
    const { lights, refused } = resolveStairLights(zones, [STRAIGHT]);
    expect(lights).toHaveLength(1);
    expect(refused.map((x) => x.code)).toEqual(['STAIR_LIGHT_DUPLICATE', 'STAIR_LIGHT_STAIR_MISSING']);
    const metres = stairLightPrice(lights).lines[0]!;
    expect(metres).toMatchObject({ kind: 'stairLight', unit: 'METRE', quantity: 12.6 });
    const spots = stairLightPrice([ok(light({ mode: 'WALL_SPOT', side: 'LEFT', every: 2 }), STRAIGHT)]).lines[0]!;
    expect(spots).toMatchObject({ unit: 'PIECE', quantity: 7, kurus: 7 * STAIR_LIGHT_SPOT_PIECE_KURUS });
  });
});
