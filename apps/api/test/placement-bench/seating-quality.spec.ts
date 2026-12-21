import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runScene, type BenchResult } from './run';
import { loadScenes, type BenchScene } from './scenes';

/*
 * Design-quality acceptance for the living-room seating generator (interior-designer review of the 8 bench living rooms, 2026-11-29):
 *  (c) an armchair turns toward the screen when the active rules allow it (`designRules.aimArmchairs`)
 *  (a) the TV unit stands centred on its wall rather than at a 0.3 / 0.7 spot (`designRules.centreTvWall`), seat ends keep 0.30 m off a wall
 *  (d) the sofa-to-coffee-table gap is 0.40-0.45 m where space allows (`designRules.coffeeGap`)
 * Shadow / flag-only runs never see these options (designRuleOptions returns {} there), and s31-3 (kitchen zoning) is untouched.
 */
afterEach(() => { vi.unstubAllEnvs(); });

const SEAT_SLUGS = new Set(['kanepe', 'moduler-kanepe', 'koltuk', 'berjer']);
const SOFA_SLUGS = new Set(['kanepe', 'moduler-kanepe']);
type Env = Record<string, string>;
const ACTIVE: Env = { AI_SEATING_GROUPS: 'true', AI_DESIGN_RULES: 'active' };
const SHADOW: Env = { AI_SEATING_GROUPS: 'true', AI_DESIGN_RULES: 'shadow' };
const FLAG_ONLY: Env = { AI_SEATING_GROUPS: 'true' };

async function arm(id: string, env: Env): Promise<BenchResult> {
  vi.unstubAllEnvs();
  for (const k of ['AI_SEATING_GROUPS', 'AI_DESIGN_RULES', 'AI_DESIGN_RULES_OVERRIDES']) vi.stubEnv(k, '');
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return runScene(loadScenes().find((s: BenchScene) => s.id === id)!, true);
}

type Rect = { x0: number; z0: number; x1: number; z1: number };
/** Measurements of the final scene: seat-to-wall (sides that do not back onto a wall), armchair view angle, coffee gaps, table orientation, TV centring. */
function quality(r: BenchResult) {
  const products = new Map(r.products);
  const slug = (productId: string) => products.get(productId)?.categorySlug ?? '';
  const items = r.finalScene.items;
  const rectOf = (i: (typeof items)[number]): Rect => {
    const d = products.get(i.productId)!, c = Math.abs(Math.cos(i.rotationY)), s = Math.abs(Math.sin(i.rotationY));
    const hx = (d.width * c + d.depth * s) / 2, hz = (d.width * s + d.depth * c) / 2;
    return { x0: i.position.x - hx, z0: i.position.z - hz, x1: i.position.x + hx, z1: i.position.z + hz };
  };
  const gap = (a: Rect, b: Rect) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.z0 - b.z1, b.z0 - a.z1));
  const poly = r.room.floorPolygon as [number, number][];
  const tv = items.find((i) => slug(i.productId) === 'tv-unitesi');
  const table = items.find((i) => slug(i.productId) === 'sehpa');
  const seats = items.filter((i) => SEAT_SLUGS.has(slug(i.productId)));
  const screen = tv ? (() => {
    const d = products.get(tv.productId)!;
    return [tv.position.x + Math.sin(tv.rotationY) * d.depth / 2, tv.position.z + Math.cos(tv.rotationY) * d.depth / 2] as const;
  })() : undefined;
  const rows = seats.map((s) => {
    const f = [Math.sin(s.rotationY), Math.cos(s.rotationY)] as const, R = rectOf(s);
    let wall = Infinity;
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k]!, b = poly[(k + 1) % poly.length]!;
      const seg: Rect = { x0: Math.min(a[0], b[0]), z0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), z1: Math.max(a[1], b[1]) };
      const d = gap(R, seg);
      // The wall the seat backs onto (parallel to its back, behind it, within 0.35 m) is not a side clearance.
      const parallel = Math.abs((b[0] - a[0]) * f[0] + (b[1] - a[1]) * f[1]) < 1e-6;
      const behind = (a[0] - s.position.x) * f[0] + (a[1] - s.position.z) * f[1] < 0;
      if (parallel && behind && d < 0.35) continue;
      wall = Math.min(wall, d);
    }
    const angle = screen ? (() => {
      const vx = screen[0] - s.position.x, vz = screen[1] - s.position.z;
      return Math.acos(Math.max(-1, Math.min(1, (vx * f[0] + vz * f[1]) / (Math.hypot(vx, vz) || 1)))) * 180 / Math.PI;
    })() : null;
    return { id: s.id, slug: slug(s.productId), wall, angle, coffee: table ? gap(R, rectOf(table)) : null };
  });
  const sofa = seats.filter((s) => SOFA_SLUGS.has(slug(s.productId))).sort((a, b) => products.get(b.productId)!.width - products.get(a.productId)!.width)[0];
  const tableParallel = table && sofa ? Math.abs(Math.cos(table.rotationY - sofa.rotationY)) > 0.5 : null;
  // TV unit offset from the centre of the wall it stands on (m).
  let tvOffset: number | null = null;
  if (tv) {
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k]!, b = poly[(k + 1) % poly.length]!, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len] as const, p = [tv.position.x - a[0], tv.position.z - a[1]] as const;
      const along = p[0] * dir[0] + p[1] * dir[1], across = Math.abs(p[0] * dir[1] - p[1] * dir[0]);
      if (across < 0.5 && along > 0 && along < len) tvOffset = Math.abs(along - len / 2);
    }
  }
  return {
    passed: r.measurements.passed, unplaced: r.unplaced.length, inaccessible: r.measurements.inaccessibleOpeningIds.length, rows,
    seatWallMin: Math.min(...rows.map((x) => x.wall)),
    armchairAngle: Math.max(-1, ...rows.filter((x) => !SOFA_SLUGS.has(x.slug)).map((x) => x.angle ?? -1)),
    sofaCoffee: sofa && table ? rows.find((x) => x.id === sofa.id)!.coffee : null,
    tableParallel, tvOffset,
  };
}
const poses = (r: BenchResult) => JSON.stringify(r.finalScene.items.map((i) => [i.id, i.productId, i.position, i.rotationY]));
const hash = (r: BenchResult) => createHash('sha256').update(poses(r)).digest('hex').slice(0, 16);

function expectSound(q: ReturnType<typeof quality>) {
  expect(q.passed).toBe(true);
  expect(q.unplaced).toBe(0);
  expect(q.inaccessible).toBe(0);
}

describe('living-room seating quality under AI_DESIGN_RULES=active (design review 2026-11-29)', () => {
  it('b-wide: TV unit centred on its wall, armchair turned to <= 25 deg, sofa 0.40-0.45 m from the coffee table, seat sides >= 0.30 m off a wall', async () => {
    const q = quality(await arm('b-wide', ACTIVE));
    expectSound(q);
    expect(q.tvOffset).toBeLessThan(0.05); // was 1.36 m (0.7 wall spot)
    expect(q.armchairAngle).toBeLessThanOrEqual(25); // was 41.9
    expect(q.sofaCoffee).toBeGreaterThanOrEqual(0.4 - 1e-6); // was 0.35
    expect(q.sofaCoffee).toBeLessThanOrEqual(0.45 + 1e-6);
    expect(q.seatWallMin).toBeGreaterThanOrEqual(0.3);
    expect(q.tableParallel).toBe(true);
  });
  it('b-partly-furnished: armchair turned to <= 25 deg, sofa gap 0.40-0.45 m', async () => {
    const q = quality(await arm('b-partly-furnished', ACTIVE));
    expectSound(q);
    expect(q.armchairAngle).toBeLessThanOrEqual(25); // was 47.5
    expect(q.sofaCoffee).toBeGreaterThanOrEqual(0.4 - 1e-6); // was 0.35
    expect(q.sofaCoffee).toBeLessThanOrEqual(0.45 + 1e-6);
    expect(q.seatWallMin).toBeGreaterThanOrEqual(0.3);
    expect(q.tvOffset).toBeLessThan(0.05);
  });
  it('b-balcony: armchair turned to <= 25 deg with its back corner kept 8 cm off the wall (rug keeps the 0.35 m sofa gap and the turned table)', async () => {
    const q = quality(await arm('b-balcony', ACTIVE));
    expectSound(q);
    expect(q.armchairAngle).toBeLessThanOrEqual(25); // was 36.4
    expect(q.seatWallMin).toBeGreaterThanOrEqual(0.08 - 1e-6);
    expect(q.tvOffset).toBeLessThan(0.05);
  });
  it('b-narrow, b-irregular, b-inward-door, b-outward-door keep their layouts sound (armchairs already within 33 deg)', async () => {
    for (const id of ['b-narrow', 'b-irregular', 'b-inward-door', 'b-outward-door']) {
      const q = quality(await arm(id, ACTIVE));
      expectSound(q);
      expect(q.armchairAngle, id).toBeLessThanOrEqual(33);
    }
  });
  it('s31-3 (mixed kitchen zoning) stays byte-identical', async () => {
    // D3 (owner decision 2026-12-01): only the four dining chairs differ, each tucked 8 cm under the table (0.14 m closer: x 1.475 -> 1.615
    // and 3.025 -> 2.885). Was aee9145da4616dfb.
    expect(hash(await arm('s31-3', ACTIVE))).toBe('9060802f81390bd6');
  });
  it('shadow and flag-only runs are byte-identical to the layouts before the quality terms', async () => {
    // b-balcony: was a68dbabf8562cc76 before the rug limit change (RUG_PAST_GROUP_M 0.5 m a side, owner 2026-11-30), which is not flag-gated.
    // s31-3: was 25311340dc647f18 before D3 (owner decision 2026-12-01, not flag-gated): only its four chairs differ, tucked 8 cm (0.14 m in).
    const before: Record<string, string> = { 'b-wide': 'c468d601034a2840', 'b-partly-furnished': '0c84a9bccb7aee02', 'b-balcony': 'e292891424a0daf2', 's31-3': 'd65028b646468bb6' };
    for (const [id, expected] of Object.entries(before)) {
      expect(hash(await arm(id, SHADOW)), `${id} shadow`).toBe(expected);
      expect(hash(await arm(id, FLAG_ONLY)), `${id} flag-only`).toBe(expected);
    }
  });
  it('overriding seating.allSeatsView to shadow turns the quality terms off (b-wide keeps its old 0.7 wall spot)', async () => {
    const q = quality(await arm('b-wide', { ...ACTIVE, AI_DESIGN_RULES_OVERRIDES: 'seating.allSeatsView:shadow' }));
    expectSound(q);
    expect(q.tvOffset).toBeGreaterThan(1);
  });
});
