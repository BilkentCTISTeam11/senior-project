import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { applyDrag, chordEnds, createDragContext, handlesOf, type EditRoom, type Handle } from './areaEdit';
import { deriveSplitRegion } from './ceilingSplit';
import { areaPerfRoom } from './areaTestKit';
import { createWallIndex, labelsFor } from './wallNames';

/**
 * LV-8b §3 budgets, as TARGETS (not measured on the phone): `applyDrag` + live checks <= 0.5 ms per move at 64 areas (x3 on CI,
 * like layout/performance.test.ts). The bounds below are deliberately loose (the target x 4) so they only fail on an algorithmic
 * regression, never on a loaded runner; the measured numbers are printed with `AREA_EDIT_STATS=1`.
 */
const SLOW = process.env.CI ? 3 : 1;
const TARGET_MS = 0.5;

function perMove(room: EditRoom, kind: 'raised' | 'ceiling', areaId: string, handle: Handle, from: Vec2, moves: number): number {
  const ctx = createDragContext(room, kind, areaId)!;
  // warm up
  for (let i = 0; i < 50; i++) applyDrag(room, kind, areaId, handle, [from[0] + 0.001 * i, from[1]], { metresPerPx: 0.005, context: ctx });
  const t0 = performance.now();
  for (let i = 0; i < moves; i++) {
    applyDrag(room, kind, areaId, handle, [from[0] + 0.002 * (i % 100) + 0.01, from[1] + 0.001 * (i % 50) + 0.01], { metresPerPx: 0.005, context: ctx });
  }
  return (performance.now() - t0) / moves;
}

describe('areaEdit performance (targets)', () => {
  const big = areaPerfRoom(32, 64);

  it('a move at 32 + 64 areas costs <= 0.5 ms (target) for corner, vertex and body handles', () => {
    const rect = big.raisedAreas[5]!;
    const corner = perMove(big, 'raised', rect.id, { type: 'corner', index: 2 }, [rect.x + rect.width, rect.z + rect.depth], 2000);
    const body = perMove(big, 'ceiling', 'c20', { type: 'body', from: [3, 3] }, [3, 3], 2000);
    if (process.env.AREA_EDIT_STATS) console.log('perMove ms', { corner, body });
    expect(corner).toBeLessThan(TARGET_MS * 4 * SLOW);
    expect(body).toBeLessThan(TARGET_MS * 4 * SLOW);
  });

  it('polygon vertex and step-line-end moves on a 64-vertex area stay within the target', () => {
    const n = 64;
    const circle: Vec2[] = Array.from({ length: n }, (_, i) => [Math.round((6 + 1.2 * Math.cos((2 * Math.PI * i) / n)) * 100) / 100, Math.round((4 + 1.2 * Math.sin((2 * Math.PI * i) / n)) * 100) / 100] as Vec2);
    const room: EditRoom = { ...big, raisedAreas: [...big.raisedAreas.filter((a) => a.x > 9 || a.z > 5), { id: 'poly', x: 4.8, z: 2.8, width: 2.4, depth: 2.4, elevation: 0.3, polygon: circle }] };
    const v = perMove(room, 'raised', 'poly', { type: 'vertex', index: 10 }, circle[10]!, 1000);
    if (process.env.AREA_EDIT_STATS) console.log('perMove ms 64-vertex', v);
    expect(v).toBeLessThan(TARGET_MS * 4 * SLOW * 2);
  });

  it('a step-line-end move in the 96-zone room (derive + crossing against the other chords) stays within the target', () => {
    const d = (x: number) => {
      const split = { a: [x, 0] as Vec2, b: [x, big.floorPolygon[2]![1]] as Vec2, side: 1 as const };
      const r = deriveSplitRegion(big.floorPolygon, split);
      if (!r.ok) throw new Error(r.reason);
      return { id: `s${x}`, x: 0, z: 0, width: x, depth: big.floorPolygon[2]![1], elevation: 0.3, polygon: r.polygon, split };
    };
    const room: EditRoom = { ...big, raisedAreas: [...big.raisedAreas, d(2.45), d(7.35)] };
    const [P, Q] = chordEnds(room.floorPolygon, room.raisedAreas[room.raisedAreas.length - 1]!)[0]!;
    void P;
    const t = perMove(room, 'raised', 's7.35', { type: 'end', line: 'split', end: 'Q' }, Q, 2000);
    if (process.env.AREA_EDIT_STATS) console.log('perMove ms step end', t);
    expect(t).toBeLessThan(TARGET_MS * 4 * SLOW);
  });

  it('asymptotic guard: doubling the zones costs at most 3x per move', () => {
    const small = areaPerfRoom(16, 32);
    const r1 = small.raisedAreas[3]!;
    const r2 = big.raisedAreas[3]!;
    const a = perMove(small, 'raised', r1.id, { type: 'corner', index: 2 }, [r1.x + r1.width, r1.z + r1.depth], 3000);
    const b = perMove(big, 'raised', r2.id, { type: 'corner', index: 2 }, [r2.x + r2.width, r2.z + r2.depth], 3000);
    if (process.env.AREA_EDIT_STATS) console.log('guard', { a, b });
    expect(b).toBeLessThan(Math.max(a * 3, 0.05));
  });

  it('building the gesture context once costs O(areas); handles list and labels are cheap', () => {
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) createDragContext(big, 'raised', 'r7');
    const ctxMs = (performance.now() - t0) / 50;
    if (process.env.AREA_EDIT_STATS) console.log('context ms', ctxMs);
    expect(ctxMs).toBeLessThan(20 * SLOW);
    expect(handlesOf(big, big.raisedAreas[0]!)).toHaveLength(8);
    const idx = createWallIndex(big);
    const t1 = performance.now();
    for (let i = 0; i < 2000; i++) labelsFor(idx, [3 + (i % 50) * 0.01, 4]);
    expect((performance.now() - t1) / 2000).toBeLessThan(0.1 * SLOW);
  });
});
