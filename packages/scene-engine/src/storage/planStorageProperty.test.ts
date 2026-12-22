/**
 * CV3-09d §4.11 — `planStorage` property sweep (as the kitchen's, `runs/planProperty.test.ts`): rectangles, L rooms, skewed quads
 * (85-95 degrees) and obtuse rooms; 0-2 openings; columns, partitions (face picks), raised floors and soffits; ceilings 1.90-2.80;
 * every preset, corner choice, target height and `'ceiling'`. Every plan validates with no BLOCK; the residual warnings are printed.
 */
import { describe, expect, it } from 'vitest';
import type { PlacedItem, RoomDocument, RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import { wallsOf } from '../polygon';
import { door, window } from '../runs/plan.testkit';
import { rectRoom, rng, roomOf } from '../runs/runs.testkit';
import { planIssues, planOf, PRESET_TEMPLATES, requestOf, sceneFor } from './planStorage.testkit';
import type { StoragePlanRequest, StoragePreset } from './plan';

const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const step = (r: () => number, a: number, b: number) => Math.round((a + r() * (b - a)) * 10) / 10;

interface Case { room: RoomDocument; items: PlacedItem[]; face: boolean }

function shape(r: () => number, ceilingHeight: number): RoomDocument {
  const W = step(r, 1.2, 6), D = step(r, 1.5, 6);
  const k = r();
  if (k < 0.45) return rectRoom(W, D, { ceilingHeight });
  if (k < 0.65) {
    const w2 = Math.max(1.2, W / 2), d2 = Math.max(1.2, D / 2);
    return roomOf([[0, 0], [W, 0], [W, d2], [w2, d2], [w2, D], [0, D]], { ceilingHeight });
  }
  if (k < 0.85) {
    const t = (deg: number) => D * Math.tan((deg * Math.PI) / 180);
    const a = (r() - 0.5) * 10, b = (r() - 0.5) * 10;
    return roomOf([[0, 0], [W, 0], [W + t(a), D], [t(b), D]], { ceilingHeight });
  }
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
  let face = false;
  if (r() < 0.25) {
    const wi = Math.floor(r() * walls.length);
    const L = walls[wi]!.length;
    if (L > 1) {
      const [x, z] = at(wi, 0.3 + r() * (L - 0.6), 0.15);
      structures.push({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: 0.3, depth: 0.3, rotationY: -rot(wi) });
    }
  }
  const spanX = Math.max(...base.floorPolygon.map((p) => p[0])) - Math.min(...base.floorPolygon.map((p) => p[0]));
  const spanZ = Math.max(...base.floorPolygon.map((p) => p[1])) - Math.min(...base.floorPolygon.map((p) => p[1]));
  if (r() < 0.15 && base.floorPolygon.length === 4 && Math.min(spanX, spanZ) >= 2.6) {
    const cx = base.floorPolygon.reduce((s, p) => s + p[0], 0) / 4, cz = base.floorPolygon.reduce((s, p) => s + p[1], 0) / 4;
    structures.push({ id: 'part', kind: 'WALL', shape: 'RECT', x: cx, z: cz, width: 1.6, depth: 0.1, rotationY: 0 });
    face = r() < 0.6;
  }
  const raisedAreas = r() < 0.15 && base.floorPolygon.length === 4 && walls[0]!.dir[1] === 0
    ? [{ id: 'ra', x: 0.4 + Math.round(r() * 10) / 10, z: 0, width: 1.0, depth: 0.9, elevation: 0.15 }] : [];
  const ceilingAreas = r() < 0.2 && base.floorPolygon.length === 4 && walls[0]!.dir[1] === 0
    ? [{ id: 'ca', x: 0.8 + Math.round(r() * 10) / 10, z: 0, width: 1.0, depth: 0.6, elevation: 0.25, ...(r() < 0.4 ? { transition: { kind: 'CHAMFER' as const, run: 0.3 } } : {}) }] : [];
  return { room: { ...base, openings, structures, raisedAreas, ceilingAreas }, items: [], face };
}

const PRESETS: StoragePreset[] = ['HINGED', 'HINGED', 'SLIDING', 'TV'];

function sweep(seed: number, count: number) {
  const r = rng(seed);
  const blocks: string[] = [];
  const warnings = new Map<string, number>();
  let planned = 0, refused = 0, corners = 0, fillers = 0;
  for (let n = 0; n < count; n++) {
    const c = randomCase(r);
    const walls = c.room.floorPolygon.length;
    const start = Math.floor(r() * walls);
    const picks = c.face
      ? [{ structureId: 'part', side: r() < 0.5 ? 'A' as const : 'B' as const }]
      : Array.from({ length: 1 + Math.floor(r() * 3) }, (_, k) => ({ wallId: `w${(start + k) % walls}` }));
    const preset = pick(r, PRESETS);
    const templates = { ...PRESET_TEMPLATES[preset], ...(r() < 0.2 ? { corner: undefined } : {}) } as StoragePlanRequest['templates'];
    const height = pick(r, [undefined, 'ceiling' as const, 1.8, 2.2, 2.4, 2.6]);
    const req = requestOf(preset, picks, { templates, ...(height !== undefined ? { height } : {}) });
    const scene = sceneFor(c.room, c.items);
    const result = planOf(c.room, req, scene);
    if ('refused' in result) {
      refused++;
      continue;
    }
    planned++;
    corners += result.members.filter((m) => m.role === 'corner').length;
    fillers += result.members.filter((m) => m.role === 'filler').length;
    for (const issue of planIssues(c.room, result, scene)) {
      if (issue.severity === 'BLOCK') blocks.push(`#${n} ${preset} ${JSON.stringify(picks)} h=${height}: ${issue.code} ${JSON.stringify(issue.details ?? {})}`);
      else warnings.set(issue.code, (warnings.get(issue.code) ?? 0) + 1);
    }
  }
  return { blocks, warnings, planned, refused, corners, fillers };
}

describe('planStorage property sweep', () => {
  it.each([[101, 400], [202, 400], [303, 400]] as const)('seed %i: %i random plans validate with no BLOCK', (seed, count) => {
    const out = sweep(seed, count);
    console.log(`storage sweep ${seed}: ${out.planned} planned, ${out.refused} refused, ${out.corners} corners, ${out.fillers} fillers; warnings ${JSON.stringify(Object.fromEntries(out.warnings))}`);
    expect(out.blocks.slice(0, 12)).toEqual([]);
    expect(out.planned).toBeGreaterThan(count * 0.5);
  });
});
