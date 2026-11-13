import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { defaultStairParams } from './stairDefaults';
import type { HomeStair } from './homeStairs';
import { stairLayout } from './stairs';
import { stairSolidConflicts, type StairSolidObstacle } from './stairSolidConflicts';

const obstacle = (x: number, z: number, width: number, depth: number, minY = 0, maxY = 2.8): StairSolidObstacle => ({ spaceId: 'room', obstacleId: 'column', part: 'column', prisms: [{ polygon: [[x, z], [x + width, z], [x + width, z + depth], [x, z + depth]] as Vec2[], minY, maxY }] });
function stair(type: 'STRAIGHT' | 'U' = 'STRAIGHT', openRisers = false): HomeStair {
  const params = { ...defaultStairParams(type, 2.8), origin: [0, 0] as Vec2, openRisers };
  return { connectionId: 'stair', lowerSpaceId: 'a', upperSpaceId: 'b', lowerLevelId: 'l0', upperLevelId: 'l1', lowerY: 0, upperY: 2.8, params, layout: stairLayout(params, 0, 2.8), stairwell: [], railings: null, warnings: [] };
}
describe('partial canonical solid classifier', () => {
  it('reports a thin column wholly inside a closed flight with an actual witness', () => {
    const result = stairSolidConflicts(stair(), [obstacle(0.5, -0.02, 0.01, 0.01, 0.01, 0.03)]);
    expect(result.status).toBe('CONFIRMED_MODEL_INTERSECTION');
    expect(result.conflicts[0]).toMatchObject({ connectionId: 'stair', obstacleId: 'column', spaceId: 'room' });
    const [x, y, z] = result.conflicts[0]!.witness;
    expect(x).toBeGreaterThan(0.5); expect(x).toBeLessThan(0.51);
    expect(y).toBeGreaterThan(0.01); expect(y).toBeLessThan(0.03);
    expect(z).toBeGreaterThan(-0.02); expect(z).toBeLessThan(-0.01);
  });
  it('does not mark a U void solid', () => {
    const s = stair('U');
    const f = s.layout!.flights;
    const a = f[0]!, b = f[1]!;
    const x = (a.start[0] + b.start[0]) / 2 + a.dir[0] * 0.5;
    const z = (a.start[1] + b.start[1]) / 2 + a.dir[1] * 0.5;
    expect(stairSolidConflicts(s, [obstacle(x - 0.02, z - 0.02, 0.04, 0.04)]).status).toBe('CLEAR');
  });
  it('treats open treads as the real 0.04 m slabs and distant obstacles as clear', () => {
    const s = stair('STRAIGHT', true);
    expect(stairSolidConflicts(s, [obstacle(100, 100, 1, 1)]).status).toBe('CLEAR');
    expect(stairSolidConflicts(s, [obstacle(0.4, -0.1, 0.1, 0.2)]).status).toBe('CONFIRMED_MODEL_INTERSECTION');
  });
  it('fails closed on malformed or non-convex obstacles and an unsupported bound near the stair', () => {
    const s = stair('STRAIGHT', false);
    const l: StairSolidObstacle = { spaceId: 'room', obstacleId: 'l', part: 'column', prisms: [{ polygon: [[5, 5], [7, 5], [7, 6], [6, 6], [6, 7], [5, 7]] as Vec2[], minY: 0, maxY: 2 }] };
    expect(stairSolidConflicts(s, [l]).status).toBe('UNRESOLVED_EVIDENCE');
    expect(stairSolidConflicts(s, [{ spaceId: 'room', obstacleId: 'x', part: 'column' }]).status).toBe('UNRESOLVED_EVIDENCE');
    expect(stairSolidConflicts(s, [{ spaceId: 'room', obstacleId: 'x', part: 'column', unresolvedBounds: { minX: 0.4, maxX: 0.5, minY: 0, maxY: 1, minZ: -0.1, maxZ: 0.1 } }]).status).toBe('UNRESOLVED_EVIDENCE');
    expect(stairSolidConflicts(s, [{ spaceId: 'room', obstacleId: 'x', part: 'column', unresolvedBounds: { minX: 50, maxX: 51, minY: 0, maxY: 1, minZ: 50, maxZ: 51 } }]).status).toBe('CLEAR');
  });
  it('detects winder and radial stairs through their true surfaces and closed winder bodies', () => {
    for (const type of ['L', 'SPIRAL'] as const) {
      const params = { ...defaultStairParams(type, 2.8), origin: [0, 0] as Vec2 };
      const layout = stairLayout(params, 0, 2.8);
      const s: HomeStair = { connectionId: 'w', lowerSpaceId: 'a', upperSpaceId: 'b', lowerLevelId: 'l0', upperLevelId: 'l1', lowerY: 0, upperY: 2.8, params, layout, stairwell: [], railings: null, warnings: [] };
      const fp = layout.footprint;
      const cx = fp.reduce((a, p) => a + p[0], 0) / fp.length, cz = fp.reduce((a, p) => a + p[1], 0) / fp.length;
      const wall = obstacle(cx - 0.02, cz - 3, 0.04, 6, 0, 3); // a thin wall crossing the whole stair body
      expect(stairSolidConflicts(s, [wall]).status).toBe('CONFIRMED_MODEL_INTERSECTION');
      expect(stairSolidConflicts(s, [obstacle(cx + 50, cz + 50, 1, 1)]).status).toBe('CLEAR');
    }
  });
});
describe('unresolved evidence names its space (E22d review)', () => {
  it('records the space of a non-convex or unreadable obstacle prism', () => {
    const bowtie: StairSolidObstacle = { spaceId: 'hall', obstacleId: 'wall:3', part: 'outer-wall', prisms: [{ polygon: [[0, 0], [2, 0], [0, 1], [2, 1]] as Vec2[], minY: 0, maxY: 2 }] };
    const r = stairSolidConflicts(stair(), [bowtie]);
    expect(r).toMatchObject({ status: 'UNRESOLVED_EVIDENCE', unresolvedSpaceIds: ['hall'] });
  });
});

