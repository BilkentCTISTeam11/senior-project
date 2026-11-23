import { writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap, doorSwingPolygon, footprintCorners, footprintInsidePolygon } from '../../geometry';
import { servingPathRule } from './servingPath';
import { ctxOf, diningSet, PRODUCTS, rectangle } from './servingTestKit';

/*
 * AI-31 D1 sweep (T3a): does `dining.servingPath` at weight 1 move the dining table toward the kitchen door by 0.5-1.0 m once it
 * competes with the generator's `centring` term, and does it push the table into the door's swing? Skipped unless SWEEP=1:
 *   SWEEP=1 SWEEP_OUT=/path/to/out.txt pnpm --filter @keyif/scene-engine exec vitest run src/layout/rules/servingPath.sweep.test.ts
 * The table is 1.6 x 0.9 with its long side along the room's long (z) axis, chairs as the dining generator places them.
 */

const W = 3.6, D = 4.2, STEP = 0.25;
/** The generator's `axis` term: 0.5 when the table's long side is not parallel to the room's long axis (aspect 4.2 / 3.6 > 1.15). */
const AXIS_COST = 0.5;
const r2 = (x: number) => Math.round(x * 100) / 100;
const f = (x: number, w = 6, p = 2) => x.toFixed(p).padStart(w);

/** `centring` of diningArchetypes.ts: the dining zone is the centroid of the free floor sampled on a 0.25 m grid (here no fixed items). */
function zoneOf(): Vec2 {
  let sx = 0, sz = 0, n = 0;
  for (let x = 0.125; x < W; x += 0.25) for (let z = 0.125; z < D; z += 0.25) { sx += x; sz += z; n++; }
  return [sx / n, sz / n];
}
const ZONE = zoneOf();
const centring = (cx: number, cz: number) => Math.min(4, Math.max(0, Math.hypot(cx - ZONE[0], cz - ZONE[1]) - 0.25) * 2);

interface Setup { name: string; door: ReturnType<typeof doorAt>; source: Vec2 }
function doorAt(wallIndex: number, offset: number) {
  return { id: 'k', type: 'DOOR', wallIndex, offset, width: 0.9, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' };
}
const polygon = rectangle(W, D);
const arcOf = (opening: ReturnType<typeof doorAt>): Vec2[] => {
  const arc = doorSwingPolygon(polygon, opening, 16)!, hinge = arc[0]!, factor = (opening.width + 0.05) / opening.width;
  return arc.map((p): Vec2 => [hinge[0] + (p[0] - hinge[0]) * factor, hinge[1] + (p[1] - hinge[1]) * factor]);
};

const PATTERNS: { name: string; perSide: number; ends: 0 | 1 }[] = [
  { name: '4 chairs (2+2)', perSide: 2, ends: 0 }, { name: '5 chairs (2+2+1 far end)', perSide: 2, ends: 1 }, { name: '6 chairs (3+3)', perSide: 3, ends: 0 },
];

/** Inside the room and 0.6 m of room behind every chair (the generator's hard pull-out gate; here the room is empty). */
function feasible(items: PlacedItem[]): boolean {
  const shapes = items.map((i) => { const d = PRODUCTS.get(i.productId)!; return footprintCorners({ cx: i.position.x, cz: i.position.z, width: d.width, depth: d.depth, rotationY: i.rotationY }); });
  if (!shapes.every((s) => footprintInsidePolygon(s, polygon))) return false;
  return items.filter((i) => i.productId === 'chair').every((chair) => {
    const back: Vec2 = [-Math.sin(chair.rotationY), -Math.cos(chair.rotationY)], side: Vec2 = [Math.cos(chair.rotationY), -Math.sin(chair.rotationY)];
    const c: Vec2 = [chair.position.x + back[0] * (0.25 + 0.3), chair.position.z + back[1] * (0.25 + 0.3)];
    const strip = [[-0.2, -0.3], [0.2, -0.3], [0.2, 0.3], [-0.2, 0.3]].map(([a, b]): Vec2 => [c[0] + side[0] * a! + back[0] * b!, c[1] + side[1] * a! + back[1] * b!]);
    return footprintInsidePolygon(strip, polygon);
  });
}

interface Row { x: number; z: number; dist: number; width: number; crossings: number; serve: number; centre: number; swing: number }

function sweep(setup: Setup, pattern: (typeof PATTERNS)[number], xs: number[], zs: number[], theta = Math.PI / 2): Row[] {
  const arc = arcOf(setup.door), rows: Row[] = [];
  for (const x of xs) for (const z of zs) {
    const items = diningSet(x, z, pattern.perSide, pattern.ends, theta);
    if (!feasible(items)) continue;
    const ctx = ctxOf(items, { openings: [setup.door], context: { roomType: 'DINING', openings: [], servingSources: [{ kind: 'kitchenDoor', point: setup.source, openingId: 'k' }] } });
    const m = servingPathRule.measure(ctx)!;
    const swing = items.some((i) => { const d = PRODUCTS.get(i.productId)!; return convexPolygonsOverlap(footprintCorners({ cx: i.position.x, cz: i.position.z, width: d.width, depth: d.depth, rotationY: i.rotationY }), arc); }) ? 4 : 0;
    rows.push({ x, z, dist: m.servingDistanceM, width: m.servingWidthM, crossings: m.servingCrossings, serve: servingPathRule.cost(m), centre: centring(x, z) + (theta === 0 ? AXIS_COST : 0), swing });
  }
  return rows;
}

/** Serving cost with another free distance `free` (the spec uses 1.5 m), for the sensitivity block. */
const serveWith = (r: Row, free: number) => r.dist < 0 ? 9 : Math.min(6, Math.max(0, r.dist - free) * 2) + 1.5 * r.crossings;
function sensitivity(rows: Row[], say: (line?: string) => void, ref: Vec2) {
  say('  sensitivity: free distance t (cost = 2 * (d - t), cap 6, +9 no route) x weight, door-swing term included; optimum (x, z) and its distance to the zone centre');
  for (const t of [1.5, 1.0, 0.75, 0.5, 0.25]) {
    const cells = [1, 2, 3].map((w) => {
      const b = rows.reduce((a, c) => (c.centre + w * serveWith(c, t) + c.swing < a.centre + w * serveWith(a, t) + a.swing - 1e-9 ? c : a));
      return `w${w}: (${b.x}, ${b.z}) d=${r2(b.dist)} shift ${r2(Math.hypot(b.x - ref[0], b.z - ref[1]))}`;
    });
    say(`    t=${t}: ${cells.join(' | ')}`);
  }
}

const best = (rows: Row[], weight: number, withSwing: boolean) =>
  rows.reduce((a, b) => (b.centre + weight * b.serve + (withSwing ? b.swing : 0) < a.centre + weight * a.serve + (withSwing ? a.swing : 0) - 1e-9 ? b : a));

describe.skipIf(!process.env.SWEEP)('dining.servingPath sweep (D1)', () => {
  it('prints the tables', () => {
    const out: string[] = [];
    const say = (line = '') => out.push(line);
    say(`Room ${W} x ${D} m, centring zone (${r2(ZONE[0])}, ${r2(ZONE[1])}); table 1.6 x 0.9 long side along z; step ${STEP} m; swing = door arc x1.056 overlap (4 pts in the generator).`);

    // Case 1: kitchen door (0.9 m) centred on the short wall z = 0.
    const case1: Setup = { name: 'case 1: door centred on the short wall z=0', door: doorAt(0, 1.35), source: [1.8, 0.3] };
    const zs = Array.from({ length: 30 }, (_, i) => r2(0.5 + i * STEP)).filter((z) => z <= D - 0.5);
    for (const pattern of PATTERNS) {
      const rows = sweep(case1, pattern, [1.8], zs);
      say(); say(`${case1.name}; ${pattern.name}; table centre x = 1.8, source (1.80, 0.30)`);
      say('     z   dist  width  cross  serving  centring     sum  swing  sum+swing');
      for (const r of rows) say(`${f(r.z)} ${f(r.dist)} ${f(r.width)} ${f(r.crossings, 6, 0)} ${f(r.serve, 8)} ${f(r.centre, 9)} ${f(r.centre + r.serve, 7)} ${f(r.swing, 6, 0)} ${f(r.centre + r.serve + r.swing, 10)}`);
      const base = best(rows, 0, false);
      say(`  centring only: z = ${base.z} (dist ${r2(base.dist)})`);
      for (const w of [1, 1.5, 2, 3]) {
        const b = best(rows, w, false), s = best(rows, w, true);
        say(`  weight ${w}: optimum z = ${b.z} (shift ${r2(b.z - base.z)} m, dist ${r2(b.dist)}, swing ${b.swing}); with the door-swing term: z = ${s.z} (swing ${s.swing})`);
      }
      sensitivity(rows, say, ZONE);
    }

    // Case 2: door on a long wall, near the corner (wall 1, x = 3.6, offset 0.3 from z = 0), source 0.3 m inside.
    const case2: Setup = { name: 'case 2: door on the long wall x=3.6 near the corner z=0', door: doorAt(1, 0.3), source: [3.3, 0.75] };
    const xs = Array.from({ length: 11 }, (_, i) => r2(0.5 + i * STEP)).filter((x) => x <= W - 0.5);
    const zs2 = Array.from({ length: 30 }, (_, i) => r2(0.5 + i * STEP)).filter((z) => z <= D - 0.5);
    for (const [pattern, theta] of PATTERNS.flatMap((p) => [[p, Math.PI / 2], [p, 0]] as const)) {
      const rows = sweep(case2, pattern, xs, zs2, theta);
      if (!rows.length) continue;
      say(); say(`${case2.name}; ${pattern.name}; long side along ${theta === 0 ? 'x (axis cost 0.5 in the centring column)' : 'z'}; source (3.30, 0.75)`);
      const cell = (pick: (r: Row) => string, head: string) => {
        say(`  ${head} (rows z, columns x = ${xs.join(' ')})`);
        for (const z of zs2) say(`  ${f(z, 5)} ` + xs.map((x) => { const r = rows.find((q) => q.x === x && q.z === z); return r ? pick(r).padStart(6) : '     .'; }).join(''));
      };
      cell((r) => r.dist.toFixed(2), 'servingDistanceM');
      cell((r) => r.serve.toFixed(2), 'serving cost');
      cell((r) => (r.centre + r.serve).toFixed(2), 'centring + serving');
      const base = best(rows, 0, false);
      say(`  centring only: (${base.x}, ${base.z}) dist ${r2(base.dist)} swing ${base.swing}`);
      sensitivity(rows, say, ZONE);
      for (const w of [1, 1.5, 2, 3]) {
        const b = best(rows, w, false), s = best(rows, w, true);
        say(`  weight ${w}: optimum (${b.x}, ${b.z}) shift ${r2(Math.hypot(b.x - base.x, b.z - base.z))} m, dist ${r2(b.dist)}, swing ${b.swing}; with swing term (${s.x}, ${s.z}) swing ${s.swing}`);
      }
    }
    const text = out.join('\n');
    if (process.env.SWEEP_OUT) writeFileSync(process.env.SWEEP_OUT, text + '\n');
    console.log(text);
  }, 600_000);
});
