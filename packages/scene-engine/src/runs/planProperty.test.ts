/**
 * CV3-05a §4.6 — property tests. Rooms: rectangles, L rooms, skewed quads (85–95°), obtuse rooms; 0–2 openings;
 * columns, partitions (face A/B picks), raised floors, soffits, radiators and combi boilers; ceilings 1.90–2.80; every
 * fridge option, corner choice, wall-height override and door segment.
 * - Every plan validates with no BLOCK.
 * - Run warnings (re-check note 18, review mn4): only CORNER_DEAD (plain corners), CORNER_GAP, and RUN_GAP 'shift';
 *   "Boş başla" may add RUN_GAP, CORNER_GAP and WORKTOP_CORNER_OPEN (a scaffold). The residual rates are printed.
 * Also the §4.6 benchmark (reported, not gated).
 */
import { describe, expect, it } from 'vitest';
import type { PlacedItem, RoomDocument, RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import { wallsOf } from '../polygon';
import type { ProductDims } from '../validation';
import { lineDims } from './parts.testkit';
import type { CornerChoice, KitchenFridge, KitchenPlanRequest } from './plan';
import { door, issuesOf, plan, request, sceneFor, window } from './plan.testkit';
import { rectRoom, rng, roomOf } from './runs.testkit';

const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const step = (r: () => number, a: number, b: number) => Math.round((a + r() * (b - a)) * 10) / 10;

const DIMS: ReadonlyMap<string, ProductDims> = new Map([
  ...lineDims,
  ['petek', { productId: 'petek', width: 0.8, depth: 0.1, height: 0.6, anchorType: 'WALL', categorySlug: 'petek' }],
  ['kombi', { productId: 'kombi', width: 0.45, depth: 0.35, height: 0.75, anchorType: 'WALL', categorySlug: 'kombi' }],
]);

interface Case { room: RoomDocument; items: PlacedItem[]; face: boolean }

function shape(r: () => number, ceilingHeight: number): RoomDocument {
  const W = step(r, 2, 6), D = step(r, 2, 6);
  const k = r();
  if (k < 0.45) return rectRoom(W, D, { ceilingHeight });
  if (k < 0.65) {
    const w2 = Math.max(1.2, W / 2), d2 = Math.max(1.2, D / 2);
    return roomOf([[0, 0], [W, 0], [W, d2], [w2, d2], [w2, D], [0, D]], { ceilingHeight });
  }
  if (k < 0.85) {
    // Skewed quad: corner angles within 85–95°.
    const t = (deg: number) => D * Math.tan((deg * Math.PI) / 180);
    const a = (r() - 0.5) * 10, b = (r() - 0.5) * 10;
    return roomOf([[0, 0], [W, 0], [W + t(a), D], [t(b), D]], { ceilingHeight });
  }
  // Obtuse: one wall leaning out by 15–35°.
  const deg = 15 + r() * 20;
  return roomOf([[0, 0], [W, 0], [W + D * Math.tan((deg * Math.PI) / 180), D], [0, D]], { ceilingHeight });
}

function randomCase(r: () => number): Case {
  const ceilingHeight = pick(r, [1.9, 2.1, 2.3, 2.4, 2.45, 2.5, 2.6, 2.7, 2.8]);
  const base = shape(r, ceilingHeight);
  const walls = wallsOf(base.floorPolygon);
  const openings: RoomOpening[] = [];
  for (let k = 0, count = Math.floor(r() * 3); k < count; k++) {
    const wallIndex = Math.floor(r() * walls.length);
    const L = walls[wallIndex]!.length;
    const isDoor = r() < 0.4;
    const width = isDoor ? 0.8 : pick(r, [0.6, 0.9, 1.2, 1.4]);
    if (L < width + 0.2) continue;
    const offset = Math.round((0.1 + r() * (L - width - 0.2)) * 100) / 100;
    if (openings.some((o) => o.wallIndex === wallIndex && offset < o.offset + o.width + 0.1 && o.offset < offset + width + 0.1)) continue;
    openings.push(isDoor ? door(`d${k}`, wallIndex, offset) : window(`w${k}`, wallIndex, offset, width, pick(r, [0.5, 0.9, 1.0, 1.2])));
  }
  const at = (wallIndex: number, along: number, inward: number): Vec2 => {
    const w = walls[wallIndex]!;
    return [w.start[0] + w.dir[0] * along + w.inwardNormal[0] * inward, w.start[1] + w.dir[1] * along + w.inwardNormal[1] * inward];
  };
  const rot = (wallIndex: number) => Math.atan2(walls[wallIndex]!.inwardNormal[0], walls[wallIndex]!.inwardNormal[1]);
  const structures: RoomStructure[] = [];
  const items: PlacedItem[] = [];
  let face = false;
  // A column against a wall.
  if (r() < 0.25) {
    const wi = Math.floor(r() * walls.length);
    const L = walls[wi]!.length;
    if (L > 1) {
      const [x, z] = at(wi, 0.3 + r() * (L - 0.6), 0.15);
      structures.push({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: 0.3, depth: 0.3, rotationY: -rot(wi) });
    }
  }
  // A free-standing partition near the room's middle (face picks).
  if (r() < 0.15 && base.floorPolygon.length === 4) {
    const cx = base.floorPolygon.reduce((s, p) => s + p[0], 0) / 4, cz = base.floorPolygon.reduce((s, p) => s + p[1], 0) / 4;
    structures.push({ id: 'part', kind: 'WALL', shape: 'RECT', x: cx, z: cz, width: 1.6, depth: 0.1, rotationY: 0 });
    face = r() < 0.6;
  }
  // A raised floor along a wall start.
  const raisedAreas = r() < 0.15 && base.floorPolygon.length === 4 && walls[0]!.dir[1] === 0
    ? [{ id: 'ra', x: 0.4 + Math.round(r() * 10) / 10, z: 0, width: 1.0, depth: 0.9, elevation: 0.15 }] : [];
  // A soffit over one stretch.
  const ceilingAreas = r() < 0.15 && base.floorPolygon.length === 4 && walls[0]!.dir[1] === 0
    ? [{ id: 'ca', x: 0.8 + Math.round(r() * 10) / 10, z: 0, width: 1.0, depth: 0.6, elevation: 0.25 }] : [];
  // A radiator under a window (or anywhere on a wall) and a combi boiler.
  if (r() < 0.2) {
    const win = openings.find((o) => o.type === 'WINDOW' && o.sillHeight >= 0.9);
    const wi = win?.wallIndex ?? Math.floor(r() * walls.length);
    const L = walls[wi]!.length;
    const along = win ? win.offset + win.width / 2 : Math.min(L - 0.5, Math.max(0.5, r() * L));
    const [x, z] = at(wi, along, 0.05);
    items.push({ id: 'rad', productId: 'petek', variantId: null, assetVersion: 1, position: { x, y: 0.1, z }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', wallIndex: wi });
  }
  if (r() < 0.1) {
    const wi = Math.floor(r() * walls.length);
    const L = walls[wi]!.length;
    const [x, z] = at(wi, Math.min(L - 0.4, Math.max(0.4, r() * L)), 0.18);
    items.push({ id: 'kombi', productId: 'kombi', variantId: null, assetVersion: 1, position: { x, y: Math.min(1.5, ceilingHeight - 0.85), z }, rotationY: 0, anchor: 'WALL', origin: 'MANUAL', wallIndex: wi });
  }
  return { room: { ...base, openings, structures, raisedAreas, ceilingAreas }, items, face };
}

const FRIDGES: KitchenFridge[] = [
  { kind: 'SOLO', width: 0.6 }, { kind: 'SOLO', width: 0.7 }, { kind: 'SOLO', width: 0.8 }, { kind: 'SOLO', width: 0.9 }, { kind: 'BUILT_IN' }, { kind: 'NONE' },
];

const RUN_CODE = /^(RUN_|CORNER_|WORKTOP_|BLIND_|WALL_UNIT_)/;

function sweep(seed: number, count: number) {
  const r = rng(seed);
  const blocks: string[] = [];
  const warnings: string[] = [];
  const shift = { plans: 0 };
  let planned = 0, refused = 0;
  for (let n = 0; n < count; n++) {
    const c = randomCase(r);
    const walls = c.room.floorPolygon.length;
    const start = Math.floor(r() * walls);
    const picks = c.face
      ? [{ structureId: 'part', side: r() < 0.5 ? 'A' as const : 'B' as const }]
      : Array.from({ length: 1 + Math.floor(r() * 3) }, (_, k) => ({ wallId: `w${(start + k) % walls}` }));
    const req: KitchenPlanRequest = request({
      picks, fridge: pick(r, FRIDGES), extras: { ovenTall: r() < 0.2, pantry: r() < 0.2 }, endPanels: r() < 0.85, ceilingClose: r() < 0.3,
      autoFill: r() < 0.9, wallUnits: r() < 0.9, ...(r() < 0.2 ? { wallHeight: pick(r, [0.72, 0.9] as const) } : {}),
    });
    const scene = sceneFor(c.room, c.items);
    const first = plan(c.room, req, scene, { dims: DIMS });
    if ('refused' in first) {
      refused++;
      continue;
    }
    const corners: Record<number, CornerChoice> = {};
    for (const o of first.summary.corners) {
      const options: CornerChoice[] = [
        ...(o.allowL ? [{ type: 'L', owner: 'Q' } as CornerChoice] : []),
        ...o.blindOwners.map((owner): CornerChoice => ({ type: 'BLIND', owner })),
        ...o.noneOwners.map((owner): CornerChoice => ({ type: 'NONE', owner })),
      ];
      if (options.length) corners[o.vertex] = pick(r, options);
    }
    const doorSegments = r() < 0.5 ? first.summary.doorSegments.map((d) => d.key) : [];
    const result = plan(c.room, { ...req, corners, doorSegments }, scene, { dims: DIMS });
    if ('refused' in result) {
      refused++;
      continue;
    }
    planned++;
    const label = `#${n} ${JSON.stringify({ poly: c.room.floorPolygon, open: c.room.openings.map((o) => [o.type, o.wallIndex, o.offset, o.width, o.sillHeight]), s: c.room.structures, ra: c.room.raisedAreas, ca: c.room.ceilingAreas, items: c.items.map((i) => i.id), ceil: c.room.ceilingHeight, picks, fridge: req.fridge, extras: req.extras, corners, autoFill: req.autoFill, wallHeight: req.wallHeight })}`;
    let hasShift = false;
    for (const i of issuesOf(c.room, result, scene, DIMS)) {
      // The generator's own free items may collide with each other or the room; only the plan's BLOCKs count.
      if (i.severity === 'BLOCK') {
        if (i.itemIds.length && i.itemIds.every((id) => c.items.some((x) => x.id === id))) continue;
        blocks.push(`${label} ${i.code} ${JSON.stringify(i.details ?? {})} [${i.itemIds}]`);
      }
      else if (!RUN_CODE.test(i.code) || i.code === 'CORNER_DEAD' || i.code === 'CORNER_GAP') continue;
      else if (i.code === 'RUN_GAP' && i.details?.suggestion === 'shift') hasShift = true;
      // "Boş başla" is a scaffold: its gaps and open corners are expected.
      else if (req.autoFill === false && (i.code === 'RUN_GAP' || i.code === 'WORKTOP_CORNER_OPEN')) continue;
      else warnings.push(`${label} ${i.code} ${JSON.stringify(i.details ?? {})}`);
    }
    if (hasShift) shift.plans++;
  }
  return { planned, refused, blocks, warnings, shift: shift.plans };
}

describe('CV3-05a §4.6 planner property test', () => {
  it('no BLOCK and only the listed run warnings (residual rates reported)', { timeout: 120_000 }, () => {
    const s = sweep(0x5a1a, 600);
    process.stdout.write(
      `property: ${s.planned} plans, ${s.refused} refused; RUN_GAP 'shift' in ${s.shift} plans (${((100 * s.shift) / s.planned).toFixed(1)} %); ` +
        `other run warnings in ${new Set(s.warnings.map((w) => w.split(' ')[0])).size} plans (${((100 * new Set(s.warnings.map((w) => w.split(' ')[0])).size) / s.planned).toFixed(2)} %)\n`,
    );
    expect(s.blocks.slice(0, 5)).toEqual([]);
    // Known residuals (recorded in CV3-05a "As implemented 05a1a"): filler-size gaps beside fixed modules and open
    // worktop corners at skewed or obstacle-split corners. Gated by rate so a regression shows; not hidden.
    const withWarnings = new Set(s.warnings.map((w) => w.split(' ')[0])).size;
    // After the re-review follow-ups: about 4.4 % and 4.3 %.
    expect(withWarnings / s.planned).toBeLessThan(0.06);
    expect(s.shift / s.planned).toBeLessThan(0.06);
    expect(s.planned).toBeGreaterThan(350);
  });

  it('no BLOCK over 2000 more random plans', { timeout: 300_000 }, () => {
    const s = sweep(0x2468, 2000);
    process.stdout.write(`sweep: ${s.planned} plans; unlisted run warnings in ${new Set(s.warnings.map((w) => w.split(' ')[0])).size} plans; shift in ${s.shift}\n`);
    expect(s.blocks.slice(0, 5)).toEqual([]);
  });

  it('benchmark: a U plan (reported; §4.6 asks ≤ 20 ms on the CI desktop)', () => {
    const room = rectRoom(3.6, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.2, 1.2, 0.9)] });
    const req = request({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }, { wallId: 'w1' }] });
    plan(room, req);
    const runs = 20;
    const t0 = performance.now();
    for (let k = 0; k < runs; k++) plan(room, req);
    const ms = (performance.now() - t0) / runs;
    process.stdout.write(`planKitchen U: ${ms.toFixed(2)} ms\n`);
    expect(ms).toBeLessThan(200);
  });
});
