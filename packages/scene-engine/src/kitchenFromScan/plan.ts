/**
 * M9-1e-A §1 steps 5 and 6 — one run plan per (wall, band): fixed end, corner links and the owner of each corner. The
 * plan holds boxes only; modules, offsets and insets are assembled later (`assemble.ts`) so a repair can re-run them.
 */
import type { WallSegment } from '../polygon';
import { IMPLICIT_CORNER_REACH } from '../runs/constants';
import type { GroupBox, RunGroup } from './group';
import type { KitchenScanOptions } from './types';

export interface RunPlan {
  id: string;
  wall: number;
  wallId: string;
  kind: 'BASE' | 'WALL';
  seg: WallSegment;
  boxes: GroupBox[];
  /** Run ids that meet this run at the wall's start and end vertex (reciprocal). */
  links: { start?: string; end?: string };
  /** This run owns the corner at that end (its box reaches the vertex). */
  owns: { start: boolean; end: boolean };
  /** The first box at the wall start becomes an L corner module (0.9 x 0.9). */
  lCorner: boolean;
  /** That box (a repair that removes it does not turn its neighbour into the corner module). */
  lBoxId?: string;
  fixed: 'START' | 'END';
}

const L_CORNER_WIDTH = 0.9;
const L_CORNER_TOL = 0.1;
const L_BOX_TOL = 0.05;

export function planRuns(
  groups: readonly RunGroup[],
  walls: readonly WallSegment[],
  wallIds: readonly string[],
  depthOf: Readonly<Record<'BASE' | 'WALL', number>>,
  mintId: (wall: number, kind: 'BASE' | 'WALL') => string,
  o: KitchenScanOptions,
): RunPlan[] {
  const plans: RunPlan[] = groups.map((g) => ({
    id: mintId(g.wall, g.kind),
    wall: g.wall,
    wallId: wallIds[g.wall]!,
    kind: g.kind,
    seg: walls[g.wall]!,
    boxes: g.boxes,
    links: {},
    owns: { start: false, end: false },
    lCorner: false,
    fixed: 'START',
  }));
  const n = walls.length;
  for (const kind of ['BASE', 'WALL'] as const) {
    const byWall = new Map(plans.filter((p) => p.kind === kind).map((p) => [p.wall, p] as const));
    for (let v = 0; v < n; v++) {
      const P = byWall.get((v - 1 + n) % n);
      const Q = byWall.get(v);
      if (!P || !Q || P === Q) continue;
      const wp = walls[P.wall]!;
      const wq = walls[Q.wall]!;
      const cross = wp.dir[0] * wq.dir[1] - wp.dir[1] * wq.dir[0];
      const cos = -(wp.dir[0] * wq.dir[0] + wp.dir[1] * wq.dir[1]);
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      if (!(cross > 0) || Math.abs(angle - 90) > o.cornerAngleTolDeg) continue;
      const offP = Math.max(0, wp.length - Math.max(...P.boxes.map((b) => b.b)));
      const offQ = Math.max(0, Math.min(...Q.boxes.map((b) => b.a)));
      if (offP > IMPLICIT_CORNER_REACH || offQ > IMPLICIT_CORNER_REACH) continue;
      const reachP = offP <= o.cornerReach;
      const reachQ = offQ <= o.cornerReach;
      if (!reachP && !reachQ) continue;
      const extent = (p: RunPlan) => Math.max(...p.boxes.map((b) => b.b)) - Math.min(...p.boxes.map((b) => b.a));
      const ownerIsQ = reachP && reachQ ? extent(Q) >= extent(P) : reachQ;
      const owner = ownerIsQ ? Q : P;
      const offJ = ownerIsQ ? offP : offQ;
      const firstQ = [...Q.boxes].sort((a, b) => a.a - b.a)[0]!;
      const lShape =
        ownerIsQ && kind === 'BASE' && (firstQ.role === 'cabinet') && Math.abs(firstQ.box.width - L_CORNER_WIDTH) <= L_BOX_TOL &&
        Math.abs(offJ - L_CORNER_WIDTH) <= L_CORNER_TOL;
      const linkable = lShape || (reachP && reachQ) || Math.abs(offJ - depthOf[kind]) <= o.cornerButtTol;
      if (!linkable) continue;
      P.links.end = Q.id;
      Q.links.start = P.id;
      if (owner === P) P.owns.end = true;
      else Q.owns.start = true;
      if (lShape) {
        Q.lCorner = true;
        Q.lBoxId = firstQ.box.id;
      }
    }
  }
  for (const p of plans) {
    const both = p.links.start !== undefined && p.links.end !== undefined;
    if (both) p.fixed = p.owns.end && !p.owns.start ? 'END' : 'START';
    else if (p.links.start !== undefined) p.fixed = 'START';
    else if (p.links.end !== undefined) p.fixed = 'END';
    else {
      const offStart = Math.min(...p.boxes.map((b) => b.a));
      const offEnd = p.seg.length - Math.max(...p.boxes.map((b) => b.b));
      p.fixed = offEnd < offStart - 1e-9 ? 'END' : 'START';
    }
  }
  return plans;
}

