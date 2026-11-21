/**
 * M9-1e-A §1 steps 1 to 4 — which scanned boxes can form a kitchen run: classes, wall attachment, height band and the
 * per-wall, per-band chains with their kitchen evidence. Pure geometry, no catalogue.
 */
import type { CapturedObject, RoomDocument } from '@keyif/scene-schema';
import { wallsOf, type WallSegment } from '../polygon';
import type { KitchenLabel, KitchenScanOptions, ReasonCode } from './types';

export type BoxKind =
  | 'base'
  | 'wall'
  | 'tall'
  | 'storage'
  | 'oven'
  | 'range'
  | 'dishwasher'
  | 'fridge'
  | 'hood'
  | 'sink'
  | 'countertop'
  | 'noTemplate'
  | 'island';

const KINDS: Readonly<Record<string, BoxKind>> = {
  'kitchen.base_cabinet': 'base',
  'kitchen.wall_cabinet': 'wall',
  'kitchen.tall_cabinet': 'tall',
  'storage.cabinet': 'storage',
  'appliances.oven': 'oven',
  'appliances.range': 'range',
  'appliances.dishwasher': 'dishwasher',
  'appliances.refrigerator': 'fridge',
  'appliances.freezer': 'fridge',
  'appliances.range_hood': 'hood',
  'appliances.hob': 'noTemplate',
  'appliances.microwave': 'noTemplate',
  'kitchen.sink': 'sink',
  'kitchen.countertop': 'countertop',
  'kitchen.island': 'island',
  'kitchen.bar_counter': 'island',
};

/** M9-9 9d: the adapter's kind of a capture category (undefined = not a kitchen class). */
export const kitchenBoxKind = (category: string): BoxKind | undefined => KINDS[category];

export type Band = 'BASE' | 'TALL' | 'WALL';

/** A box that takes part in the adapter, with its wall frame (`a..b` is its extent along the wall from the wall start). */
export interface ScanBox {
  box: CapturedObject;
  category: string;
  kind: BoxKind;
  wall: number;
  a: number;
  b: number;
  /** Distance of the box back from the wall plane (positive = in front of the wall). */
  gap: number;
  band: Band | null;
  /** True for kitchen classes and appliances: a run needs at least one. */
  evidence: boolean;
}

export interface Unmatched {
  box: CapturedObject;
  category: string;
  reasons: ReasonCode[];
}

export interface ScanResult {
  walls: WallSegment[];
  /** Boxes attached to a wall and sorted into the run groups, before the joiner and evidence rules. */
  attached: ScanBox[];
  hoods: ScanBox[];
  /** Every range hood on a wall, including one an existing item already replaced (its span, for the wall band gap). */
  hoodSpans: HoodSpan[];
  sinks: ScanBox[];
  countertops: ScanBox[];
  unmatched: Unmatched[];
}

/** A hood on a wall: its extent along the wall, and whether a placed item (not just the scan) stands for it. */
export interface HoodSpan {
  boxId: string;
  wall: number;
  a: number;
  b: number;
  replaced: boolean;
}

const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

export interface Fit {
  wall: number;
  a: number;
  b: number;
  gap: number;
  yawErr: number;
  /** How far the centre lies beyond the wall ends (0 inside). */
  outside: number;
}

/** The wall a box fits best (small back gap, matching yaw, centre inside the wall), with its numbers. Exported for M9-9 9d (the hob's wall span). */
export function bestWall(box: CapturedObject, walls: readonly WallSegment[]): Fit {
  let best: Fit | null = null;
  let bestScore = Infinity;
  for (const w of walls) {
    const rx = box.position.x - w.start[0];
    const rz = box.position.z - w.start[1];
    const s = rx * w.inwardNormal[0] + rz * w.inwardNormal[1];
    const along = rx * w.dir[0] + rz * w.dir[1];
    const gap = s - box.depth / 2;
    const yawErr = angleDiff(box.rotationY, Math.atan2(w.inwardNormal[0], w.inwardNormal[1]));
    const outside = Math.max(0, -along, along - w.length);
    // The half-width projected on the wall: the footprint along the wall.
    const score = Math.abs(gap) + outside + yawErr;
    if (score < bestScore - 1e-12) {
      bestScore = score;
      best = { wall: w.index, a: along - box.width / 2, b: along + box.width / 2, gap, yawErr, outside };
    }
  }
  return best!;
}

/** Attachment reasons of a fit (empty = attached). Exported for M9-9 9d (a hob passes the base box test). */
export function attachReasons(fit: Fit, depth: number, kind: BoxKind, o: KitchenScanOptions): ReasonCode[] {
  const reasons: ReasonCode[] = [];
  if (Math.abs(fit.gap) > o.wallBackTol) reasons.push('NOT_WALL_ATTACHED');
  else {
    if (fit.yawErr > o.yawTolRad) reasons.push('YAW_MISMATCH');
    if (fit.outside > o.alongEndTol) reasons.push('OFF_WALL_END');
  }
  const cabinet = kind === 'base' || kind === 'tall' || kind === 'storage' || kind === 'wall';
  if (cabinet && depth < o.minDepth) reasons.push('TOO_SHALLOW');
  return reasons;
}

export function bandOf(box: CapturedObject, ceiling: number, o: KitchenScanOptions): Band | null {
  const bottom = box.position.y;
  const top = bottom + box.height;
  if (bottom <= o.baseBottomMax) {
    if (box.height <= o.baseHeightMax) return 'BASE';
    if (box.height >= o.tallHeightMin) return 'TALL';
    return null;
  }
  if (bottom >= o.wallBottomMin && top <= ceiling + o.ceilingTol) return 'WALL';
  return null;
}

export function scanBoxes(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'>,
  boxes: readonly CapturedObject[],
  labels: ReadonlyMap<string, KitchenLabel>,
  o: KitchenScanOptions,
  replaced: ReadonlySet<string> = new Set(),
  /** World x and z of the item that replaced a box (a replaced hood is where its item stands) and, when known, its width. */
  replacedAt: ReadonlyMap<string, { x: number; z: number; width?: number }> = new Map(),
): ScanResult {
  const walls = wallsOf(room.floorPolygon);
  const out: ScanResult = { walls, attached: [], hoods: [], hoodSpans: [], sinks: [], countertops: [], unmatched: [] };
  const fail = (box: CapturedObject, category: string, ...reasons: ReasonCode[]) =>
    out.unmatched.push({ box, category, reasons });

  for (const box of [...boxes].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))) {
    const label = labels.get(box.id);
    const category = label !== undefined && label !== 'NOT_KITCHEN' ? label : box.category;
    const kind = KINDS[category];
    if (label === 'NOT_KITCHEN') {
      fail(box, category, 'NOT_KITCHEN');
      continue;
    }
    if (!kind) continue; // not a kitchen class: not part of the report
    const fit = bestWall(box, walls);
    if (replaced.has(box.id)) {
      if (kind === 'hood' && attachReasons(fit, box.depth, kind, o).length === 0) {
        // The item that replaced the hood stands where the item is, not where the scan saw the box.
        const at = replacedAt.get(box.id);
        const w = walls[fit.wall]!;
        const along = at ? (at.x - w.start[0]) * w.dir[0] + (at.z - w.start[1]) * w.dir[1] : (fit.a + fit.b) / 2;
        // Its gap is the item's width when that is known (the placed hood replaced the scanned box and may be wider or narrower).
        const half = (at?.width ?? box.width) / 2;
        out.hoodSpans.push({ boxId: box.id, wall: fit.wall, a: along - half, b: along + half, replaced: true });
      }
      fail(box, category, 'ALREADY_REPLACED');
      continue;
    }
    if (kind === 'island') {
      fail(box, category, 'ISLAND_NOT_IN_V1');
      continue;
    }
    const sb = (): ScanBox => ({
      box, category, kind, wall: fit.wall, a: fit.a, b: fit.b, gap: fit.gap, band: bandOf(box, room.ceilingHeight, o),
      evidence: kind !== 'storage' && kind !== 'hood' && kind !== 'noTemplate' && kind !== 'sink' && kind !== 'countertop',
    });
    if (kind === 'hood') {
      // A hood is evidence for the cooking position only, never placed.
      if (attachReasons(fit, box.depth, kind, o).length === 0) {
        out.hoods.push(sb());
        out.hoodSpans.push({ boxId: box.id, wall: fit.wall, a: fit.a, b: fit.b, replaced: false });
      }
      fail(box, category, 'NO_TEMPLATE');
      continue;
    }
    if (kind === 'noTemplate') {
      fail(box, category, 'NO_TEMPLATE');
      continue;
    }
    if (kind === 'sink') {
      // A sink sits inside a 0.6 m worktop, so its back may stand further from the wall than a cabinet's; it must still be
      // on a wall, facing it and inside its length before it can pick its host.
      const sinkReasons = attachReasons(fit, box.depth, kind, { ...o, wallBackTol: o.wallBackTol + 0.2 });
      if (sinkReasons.length) fail(box, category, ...sinkReasons);
      else out.sinks.push(sb());
      continue;
    }
    if (kind === 'countertop') {
      out.countertops.push(sb());
      continue;
    }
    const reasons = attachReasons(fit, box.depth, kind, o);
    if (reasons.length) {
      // A generic cabinet that is not on a wall is simply not kitchen; a kitchen class says why it was refused.
      fail(box, category, ...(kind === 'storage' ? (['NOT_KITCHEN'] as ReasonCode[]) : reasons));
      continue;
    }
    const s = sb();
    if (s.band === null) {
      fail(box, category, kind === 'storage' ? 'NOT_KITCHEN' : 'BAND_AMBIGUOUS');
      continue;
    }
    out.attached.push(s);
  }
  return out;
}
