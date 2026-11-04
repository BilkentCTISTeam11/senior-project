/**
 * CV3-05a §4.5 — the kitchen vectors K1–K5 (hand-checked scenes) and the planner's unit rules. Rev 2.1 (05a1a reviews):
 * narrow neighbours merge into one custom width (P2), the cooking zone is scored (P1), wall units line up with the base
 * run over a fridge gap (P7).
 */
import { describe, expect, it } from 'vitest';
import { rectRoom, roomOf } from './runs.testkit';
import { door, issuesOf, ok, onWall, plan, request, runOn, window } from './plan.testkit';

const w = (id: string) => ({ wallId: id });

describe('CV3-05a §4.5 kitchen vectors', () => {
  it('K1 — straight 4.20 m wall to wall, window [1.50, 2.70] sill 0.90, Solo 70', () => {
    const room = rectRoom(4.2, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.5, 1.2, 0.9)] });
    const p = ok(plan(room, request({ picks: [w('w0')] })));
    expect(p.summary.fridge).toEqual({ placed: true, wallKey: 'w:w0', side: 'start' });
    const base = runOn(p, 'w0', 'BASE');
    expect(base.map((r) => [r.fixedEnd, r.inset])).toEqual([['END', 0]]);
    // P2: rev 2's 30 + 40 between the sink and the marker is one 70 (two doors, custom width).
    expect(onWall(room, p, 'w0', 'BASE')).toEqual([
      'panel [0.782, 0.8]', '90 [0.8, 1.7]', 'sink 80 [1.7, 2.5]', '70 [2.5, 3.2]', 'drawer 60 [3.2, 3.8]', '30(R) [3.8, 4.1]', 'F10 [4.1, 4.2]',
    ]);
    expect(runOn(p, 'w0', 'WALL').map((r) => [r.fixedEnd, r.inset])).toEqual([['END', 0]]);
    // P7: the wall units start at the base run's end panel (0.782), the rest stays by the window.
    expect(onWall(room, p, 'w0', 'WALL')).toEqual(['60(L) [0.782, 1.382]', '60(R) [2.75, 3.35]', '80 [3.35, 4.15]', 'F5 [4.15, 4.2]']);
    expect(p.summary.sink && p.summary.cookingZone).toBe(true);
    expect(issuesOf(room, p).map((i) => `${i.code}:${i.severity}`)).toEqual([]);
  });

  it('K2 — L: Q 3.00 (vertex at its start), P 2.40, far ends wall-closed, Solo 70, L corner', () => {
    // Vertex 0 at the origin: P = w3 (2.40, ends there), Q = w0 (3.00, starts there).
    const room = rectRoom(3, 2.4, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0')] })));
    expect(p.summary.shape).toBe('L');
    expect(p.summary.corners.map((c) => [c.vertex, c.preselect])).toEqual([[0, { type: 'L', owner: 'Q' }]]);
    expect(p.summary.fridge).toEqual({ placed: true, wallKey: 'w:w0', side: 'end' });
    const [q] = runOn(p, 'w0', 'BASE');
    const [pp] = runOn(p, 'w3', 'BASE');
    expect([q!.fixedEnd, q!.inset, q!.corners]).toEqual(['START', 0, { start: pp!.id }]);
    expect([pp!.fixedEnd, pp!.inset, pp!.corners]).toEqual(['END', 0, { end: q!.id }]);
    // P1/P6: no window, so the sink and the cooking zone are placed together; the zone sits on P beside the L.
    expect(onWall(room, p, 'w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '50(R) [1.7, 2.2]', 'panel [2.2, 2.218]']);
    expect(onWall(room, p, 'w3', 'BASE')).toEqual(['F5 [0, 0.05]', '45(L) [0.05, 0.5]', 'drawer 60 [0.5, 1.1]', '40(L) [1.1, 1.5]']);
    expect(p.summary.cookingZone).toBe(true);
    expect(onWall(room, p, 'w0', 'WALL')).toEqual(['WC60 [0, 0.6]', '80 [0.6, 1.4]', '80 [1.4, 2.2]']);
    expect(onWall(room, p, 'w3', 'WALL')).toEqual(['F10 [0, 0.1]', '80 [0.1, 0.9]', '90 [0.9, 1.8]']);
    expect(p.summary.placements).toBe(4);
    expect(issuesOf(room, p).map((i) => `${i.code}:${i.severity}`)).toEqual([]);
  });

  it('K3 — straight 3.60 m, door span [0.20, 1.10] (planning [0.15, 1.15]), Mutfakta değil', () => {
    const room = rectRoom(3.6, 3, { ceilingHeight: 2.6, openings: [door('d', 0, 0.25)] });
    const p = ok(plan(room, request({ picks: [w('w0')], fridge: { kind: 'NONE' } })));
    expect(runOn(p, 'w0', 'BASE').map((r) => [r.fixedEnd, r.inset])).toEqual([['END', 0]]);
    // P1: a cooking zone fits (0.60 from the sink, 0.40 from the side wall); the door-side panel stays clear of the door.
    expect(onWall(room, p, 'w0', 'BASE')).toEqual([
      'panel [1.182, 1.2]', 'sink 80 [1.2, 2]', '60(R) [2, 2.6]', 'drawer 60 [2.6, 3.2]', '30(R) [3.2, 3.5]', 'F10 [3.5, 3.6]',
    ]);
    expect(p.summary.doorSegments).toEqual([]);
    expect(p.summary.cookingZone).toBe(true);
    expect(onWall(room, p, 'w0', 'WALL')).toEqual(['60(R) [1.15, 1.75]', '60(R) [1.75, 2.35]', '60(R) [2.35, 2.95]', '60(R) [2.95, 3.55]', 'F5 [3.55, 3.6]']);
    expect(issuesOf(room, p).filter((i) => i.severity === 'BLOCK' || /^(RUN_|CORNER_|WORKTOP_)/.test(i.code)).map((i) => i.code)).toEqual([]);
  });

  it('K4 — U 2.40 / 3.00 / 2.40 in a 3.00 × 2.40 room, L at both corners, Mutfakta değil', () => {
    const room = rectRoom(3, 2.4, { ceilingHeight: 2.6 });
    const p = ok(plan(room, request({ picks: [w('w3'), w('w0'), w('w1')], fridge: { kind: 'NONE' } })));
    expect(p.summary.shape).toBe('U');
    expect(p.summary.corners.map((c) => c.preselect.type)).toEqual(['L', 'L']);
    // P6: the sink on the U's back wall; P1: the cooking zone on the right leg beside its L module.
    expect(onWall(room, p, 'w0', 'BASE')).toEqual(['L90 [0, 0.9]', 'sink 80 [0.9, 1.7]', '40(L) [1.7, 2.1]']);
    expect(onWall(room, p, 'w3', 'BASE')).toEqual(['F10 [0, 0.1]', '60(L) [0.1, 0.7]', '80 [0.7, 1.5]']);
    expect(onWall(room, p, 'w1', 'BASE')).toEqual(['L90 [0, 0.9]', 'drawer 60 [0.9, 1.5]', '80 [1.5, 2.3]', 'F10 [2.3, 2.4]']);
    expect(p.summary.corners.map((c) => c.planned)).toEqual([{ type: 'L', owner: 'Q' }, { type: 'L', owner: 'Q' }]);
    expect(issuesOf(room, p).filter((i) => i.severity === 'BLOCK').map((i) => i.code)).toEqual([]);
  });

  it('K5 — the same U in a room 1.80 m wide: the leg-to-leg aisle is 0.56 m, U refused, L allowed', () => {
    const room = rectRoom(1.8, 2.4, { ceilingHeight: 2.6 });
    expect(plan(room, request({ picks: [w('w3'), w('w0'), w('w1')], fridge: { kind: 'NONE' } }))).toEqual({ refused: 'aisle.refuseU', cm: 56 });
    const l = ok(plan(room, request({ picks: [w('w3'), w('w0')], fridge: { kind: 'NONE' } })));
    expect(l.summary.shape).toBe('L');
  });
});

describe('CV3-05a §4.2 chain', () => {
  const room = rectRoom(4, 3);
  it('normalises the picks along the ring with the wrap', () => {
    const p = ok(plan(room, request({ picks: [w('w0'), w('w3'), w('w1')], fridge: { kind: 'NONE' } })));
    expect(p.summary.corners.map((c) => c.vertex)).toEqual([0, 1]);
  });
  it('refuses tooMany, notAdjacent, faceMixed', () => {
    expect(plan(room, request({ picks: [w('w0'), w('w1'), w('w2'), w('w3')] }))).toEqual({ refused: 'tooMany' });
    expect(plan(room, request({ picks: [w('w0'), w('w2')] }))).toEqual({ refused: 'notAdjacent' });
    const withWall = rectRoom(4, 3, { structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 1.2, depth: 0.1, rotationY: 0 }] });
    expect(plan(withWall, request({ picks: [w('w0'), { structureId: 's', side: 'A' }] }))).toEqual({ refused: 'faceMixed' });
  });
  it('a reflex vertex splits the chain', () => {
    const lroom = roomOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]);
    const p = ok(plan(lroom, request({ picks: [w('w2'), w('w3')], fridge: { kind: 'NONE' } })));
    expect(p.summary.corners).toEqual([]);
  });
});

void roomOf;
