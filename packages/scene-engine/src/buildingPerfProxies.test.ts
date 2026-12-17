// P3-8a Rev 3 slice R3-9: the CI proxies of R3.7 that buildingMassing.test.ts does not already assert. That file holds the draw-call and
// triangle budgets and a build-time check with a fixed 450 ms; here the build time follows PERF_BUDGET_SCALE (CI sets 5) from the 150 ms of
// R3.7, and the tap lookup is timed. The JSON size is asserted in apps/web (src/buildings/buildingPerf.test.ts), where the API body shape lives.
import { describe, expect, it } from 'vitest';
import { buildingMassing, buildingMeshes, syntheticBuilding, unitAtFace } from './buildingMassing';
import { perfBudget } from './testing/perfBudget';

/** Best of `runs` after a warm-up: the engine-only cost of what the building view does on its first render. */
function bestBuildMs(build: () => ReturnType<typeof syntheticBuilding>, runs = 3): number {
  const sb = build();
  buildingMeshes(buildingMassing(sb));
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    buildingMeshes(buildingMassing(sb));
    times.push(performance.now() - t0);
  }
  return Math.min(...times);
}

describe('R3.7 build time of the massing and the meshes (scaled by PERF_BUDGET_SCALE)', () => {
  it('50 units x 8 levels, default and 32-vertex profiles: <= 150 ms', () => {
    const a = bestBuildMs(() => syntheticBuilding(50, 8, 1));
    const b = bestBuildMs(() => syntheticBuilding(50, 8, 1, { vertices: 32 }));
    console.info(`[R3-9 engine build] 50x8 default ${a.toFixed(1)} ms, 50x8 at 32 vertices ${b.toFixed(1)} ms (budget ${perfBudget(150)} ms)`);
    expect(a).toBeLessThanOrEqual(perfBudget(150));
    expect(b).toBeLessThanOrEqual(perfBudget(150));
  });

  // The stress profile is about 10x the 50 x 8 build at 32 vertices (593 / 62 ms on the author's Mac, 8-12x in a 4-core container
  // where it takes 1.2-1.9 s). A fixed 1.5 s tripwire measured the machine, so the tripwire is relative to that build, timed in the
  // same test: a regression in the stacked path still shows, on any machine. 25x leaves room for the noise of a loaded runner.
  it('stress: 400 unit-levels at 32 vertices has only a tripwire (about 10x the 50 x 8 build, a finding in P3-gates.md)', () => {
    const base = bestBuildMs(() => syntheticBuilding(50, 8, 1, { vertices: 32 }), 5);
    const t = bestBuildMs(() => syntheticBuilding(50, 8, 1, { vertices: 32, stacked: true }), 3);
    console.info(
      `[R3-9 engine build] 400 unit-levels at 32 vertices ${t.toFixed(1)} ms, ${(t / base).toFixed(1)}x the 50 x 8 build of ${base.toFixed(1)} ms (tripwire 25x)`,
    );
    expect(t).toBeLessThanOrEqual(base * 25);
  });
});

describe('R3.7 tap lookup', () => {
  it('maps 2000 faces of every level of the 400 unit-level mesh back to their units in <= 5 ms in total', () => {
    const meshes = buildingMeshes(buildingMassing(syntheticBuilding(50, 8, 1, { vertices: 32, stacked: true })));
    const t0 = performance.now();
    let found = 0;
    for (const level of meshes.levels) {
      const last = level.ranges[level.ranges.length - 1]!;
      const total = last.triStart + last.triCount;
      for (let i = 0; i < 250; i++) if (unitAtFace(level.ranges, Math.floor((i * total) / 250)) !== null) found += 1;
    }
    const ms = performance.now() - t0;
    expect(found).toBe(2000);
    expect(ms).toBeLessThanOrEqual(perfBudget(5));
  });
});
