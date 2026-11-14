import { describe, expect, it } from 'vitest';
import { type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import { createLevelIndex, resolveFloorPlacement } from './floorPlacement';

/** 32 areas (concave L polygons), each with 8 holes, in a 40 x 20 m room: the worst case of the spec's budget (§5). */
function worstRoom() {
  const areas: RaisedArea[] = [];
  for (let k = 0; k < 32; k++) {
    const ox = (k % 8) * 5 + 0.2;
    const oz = Math.floor(k / 8) * 5 + 0.2;
    const outline: Vec2[] = [[ox, oz], [ox + 4.6, oz], [ox + 4.6, oz + 2.4], [ox + 2.4, oz + 2.4], [ox + 2.4, oz + 4.6], [ox, oz + 4.6]];
    const holes: Vec2[][] = [];
    for (let h = 0; h < 8; h++) {
      const hx = ox + 0.3 + (h % 4) * 0.55;
      const hz = oz + 0.3 + Math.floor(h / 4) * 0.7;
      holes.push([[hx, hz], [hx + 0.35, hz], [hx + 0.35, hz + 0.45], [hx, hz + 0.45]]);
    }
    areas.push({ id: `a${k}`, x: ox, z: oz, width: 4.6, depth: 4.6, elevation: 0.1 + (k % 5) * 0.05, polygon: outline, holes });
  }
  const floorPolygon: Vec2[] = [[0, 0], [40, 0], [40, 20], [0, 20]];
  return { floorPolygon, raisedAreas: areas };
}

describe('resolveFloorPlacement cost (spec §5: 0.3 ms typical, 2 ms worst; CI threshold 5 ms)', () => {
  it('stays far below a frame at 32 areas with 8 holes each', () => {
    const room = worstRoom();
    const index = createLevelIndex(room);
    const times: number[] = [];
    let seed = 7;
    const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 400; i++) {
      const footprint = { cx: 0.5 + next() * 39, cz: 0.5 + next() * 19, width: 0.4 + next(), depth: 0.4 + next(), rotationY: next() * 3 };
      const t0 = performance.now();
      resolveFloorPlacement({ room, footprint, index, from: [footprint.cx, footprint.cz], previous: { levelId: null }, attract: i % 2 === 0 });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const mean = times.reduce((s, t) => s + t, 0) / times.length;
    const worst = times[times.length - 1]!;
    process.stderr.write(`floorPlacement bench: mean ${mean.toFixed(3)} ms, p95 ${times[Math.floor(times.length * 0.95)]!.toFixed(3)} ms, worst ${worst.toFixed(3)} ms\n`);
    expect(mean).toBeLessThan(5);
  });
});
