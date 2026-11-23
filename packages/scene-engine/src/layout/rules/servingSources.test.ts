import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { servingSourcesFromScene, servingSourcesOf } from './servingSources';
import { ctxOf, inputOf, item } from './servingTestKit';

const near = (p: Vec2, x: number, z: number) => { expect(p[0]).toBeCloseTo(x, 6); expect(p[1]).toBeCloseTo(z, 6); };
// Room 3.6 x 4.2: wall 0 is z = 0 (inward +z), wall 1 x = 3.6 (inward -x), wall 3 x = 0 (inward +x, runs from z = 4.2 to 0).
const straight = [item('c1', 'cab', 0.3, 0.3), item('c2', 'cab', 0.9, 0.3), item('c3', 'cab', 1.5, 0.3)];

describe('servingSourcesFromScene (kitchenRun)', () => {
  it('a straight run gives one source: front-line midpoint, 0.5 m in front of the cabinets', () => {
    const sources = servingSourcesFromScene(inputOf(straight));
    expect(sources).toHaveLength(1);
    expect(sources[0]!.kind).toBe('kitchenRun');
    near(sources[0]!.point, 0.9, 1.1);
  });

  it('an L run gives two sources, one per wall', () => {
    const l = [item('c1', 'cab', 0.3, 0.3), item('c2', 'cab', 0.9, 0.3), item('c3', 'cab', 0.3, 0.9, Math.PI / 2), item('c4', 'cab', 0.3, 1.5, Math.PI / 2)];
    const sources = servingSourcesFromScene(inputOf(l));
    expect(sources).toHaveLength(2);
    // The corner cabinet joins the arm with more members (wall 3); each arm's source is the midpoint of its own front line.
    near(sources[0]!.point, 0.9, 1.1);
    near(sources[1]!.point, 1.1, 0.9);
  });

  it('a corner cabinet at the end of a straight run makes no second run on the other wall', () => {
    const run = [item('c1', 'cab', 0.3, 3.9, Math.PI), item('c2', 'cab', 0.9, 3.9, Math.PI), item('c3', 'cab', 1.5, 3.9, Math.PI)];
    const sources = servingSourcesFromScene(inputOf(run));
    expect(sources).toHaveLength(1);
    near(sources[0]!.point, 0.9, 3.1);
  });

  it('a run rotated a little off its wall (scan noise) is still a run; one rotated 0.2 rad is not', () => {
    const tilted = (angle: number) => [0.3, 0.9, 1.5].map((x, i) => item(`c${i}`, 'cab', x, 0.3 + 0.03, angle));
    for (const angle of [0.01, 0.03]) expect(servingSourcesFromScene(inputOf(tilted(angle))), `${angle} rad`).toHaveLength(1);
    expect(servingSourcesFromScene(inputOf(tilted(0.2)))).toEqual([]);
    // Each cabinet turned about its own centre by 0.03 rad, the way a scan leaves them.
    const [source] = servingSourcesFromScene(inputOf(tilted(0.03)));
    expect(Math.hypot(source!.point[0] - 0.9, source!.point[1] - 1.13)).toBeLessThan(0.05);
  });

  it('an island is not a run; neither is a fridge on its own', () => {
    expect(servingSourcesFromScene(inputOf([item('i', 'cab', 2.0, 2.0)]))).toEqual([]);
    expect(servingSourcesFromScene(inputOf([item('f', 'fridge', 0.35, 0.35)]))).toEqual([]);
  });

  it('a fridge on the same wall extends the run', () => {
    const run = [...straight, item('f', 'fridge', 2.15, 0.35)];
    const [source] = servingSourcesFromScene(inputOf(run));
    // Extent 0 .. 2.5; the fridge front is 0.7, so the source stands 1.2 m off the wall.
    near(source!.point, 1.25, 1.2);
  });

  it('a configured module uses its own size, not the template default', () => {
    const wide = item('c1', 'cab', 0.9, 0.3, 0, { config: { width: 1.8, depth: 0.6, height: 0.9 } } as never);
    const [source] = servingSourcesFromScene(inputOf([wide]));
    near(source!.point, 0.9, 1.1);
  });

  it('captured kitchen boxes count; a hung or hidden one does not', () => {
    const box = (id: string, category: string, x: number, y: number, over: object = {}) =>
      ({ id, category, width: 0.6, depth: 0.6, height: 0.9, position: { x, y, z: 0.3 }, rotationY: 0, visible: true, userCorrected: false, ...over });
    const captured = [box('k1', 'kitchen.base_cabinet', 0.3, 0), box('k2', 'kitchen.base_cabinet', 0.9, 0), box('k3', 'kitchen.wall_cabinet', 2.5, 1.4, { anchor: 'WALL' }), box('k4', 'kitchen.base_cabinet', 3.0, 0, { visible: false })];
    const [source, ...rest] = servingSourcesFromScene(inputOf([], { capturedObjects: captured }));
    expect(rest).toEqual([]);
    near(source!.point, 0.6, 1.1);
  });

  it('is independent of item order', () => {
    const a = servingSourcesFromScene(inputOf(straight)), b = servingSourcesFromScene(inputOf([...straight].reverse()));
    expect(b).toEqual(a);
  });
});

describe('servingSourcesOf (context + scene, memoised)', () => {
  const doorSource = { kind: 'kitchenDoor' as const, point: [1.8, 0.3] as Vec2, openingId: 'k' };
  it('merges the context sources with the scene runs', () => {
    const ctx = ctxOf(straight, { context: { openings: [], servingSources: [doorSource] } });
    expect(servingSourcesOf(ctx).map((s) => s.kind)).toEqual(['kitchenDoor', 'kitchenRun']);
    expect(servingSourcesOf(ctx)).toBe(servingSourcesOf(ctx));
  });
  it('does not count a run twice when the context already carries it', () => {
    const run = { kind: 'kitchenRun' as const, point: [0.9, 1.1] as Vec2 };
    expect(servingSourcesOf(ctxOf(straight, { context: { openings: [], servingSources: [run] } }))).toEqual([run]);
  });
  it('has none without a context, a run or geometry', () => {
    expect(servingSourcesOf(ctxOf([]))).toEqual([]);
    const bare = { input: {} as never, items: [], caches: ctxOf([]).caches };
    expect(servingSourcesOf(bare)).toEqual([]);
  });
});
