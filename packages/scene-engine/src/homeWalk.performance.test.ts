import { describe, expect, it } from 'vitest';
import { corpusHomes } from './__fixtures__/homeCorpus';
import { lcg } from './__fixtures__/homeOracles';
import { buildHomeWalk, homeWalkSpawn, stepHomeWalk, type HomeWalk, type WalkPose } from './homeWalk';
import { perfBudget } from './testing/perfBudget';

/**
 * Performance of the home walk on the corpus home `h-stress17` (17 rooms on FOUR levels with three stairs; the spec asked for a 3-level one: this is
 * the largest corpus home). The walk is built outside the timer; the timed part is 600 seeded steps of 0.08 m (an occasional 1 m stride) from every
 * one of three spawns. Best of 3 after a warm-up; the budget is a tripwire against an order-of-magnitude regression, not a target.
 */
const STEPS = 600;
const stress = corpusHomes().find((h) => h.id === 'h-stress17')!;

function run(walk: HomeWalk, seed: number): WalkPose {
  const rand = lcg(seed);
  let pose = homeWalkSpawn(walk, { spaceId: walk.rooms[seed % walk.rooms.length]!.spaceId })!;
  let heading = rand() * Math.PI * 2;
  for (let i = 0; i < STEPS; i++) {
    const stride = rand() < 0.08 ? 1.0 : 0.08;
    heading += (rand() - 0.5) * 0.9;
    const next = stepHomeWalk(walk, pose, [pose.x + Math.cos(heading) * stride, pose.z + Math.sin(heading) * stride]);
    if (next === pose) heading = rand() * Math.PI * 2;
    pose = next;
  }
  return pose;
}

const best = (fn: () => unknown, runs = 3): number => {
  fn();
  let b = Infinity;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    b = Math.min(b, performance.now() - t0);
  }
  return b;
};

describe('home walk performance (h-stress17)', () => {
  const input = structuredClone(stress.input);
  it(`builds the walk (rooms, portals, stairs, blockers) under budget`, () => {
    const ms = best(() => buildHomeWalk(structuredClone(input)));
    console.info(`[S11 walk build] h-stress17 ${ms.toFixed(1)} ms (budget ${perfBudget(60)} ms)`);
    expect(ms).toBeLessThan(perfBudget(60));
  });
  it(`${STEPS} steps from three spawns stay under budget`, () => {
    const walk = buildHomeWalk(input);
    expect(walk.rooms).toHaveLength(17);
    const ms = best(() => [1, 2, 3].map((s) => run(walk, s)));
    console.info(`[S11 walk steps] h-stress17 3 x ${STEPS} steps ${ms.toFixed(1)} ms = ${(ms / (3 * STEPS)).toFixed(3)} ms per step (budget ${perfBudget(150)} ms)`);
    expect(ms).toBeLessThan(perfBudget(150));
  });
});
