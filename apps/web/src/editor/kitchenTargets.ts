/**
 * CV3-05a §6.2 (05a3) — where a palette module may be inserted: the "+" target chips at each accepting run's fixed and
 * far ends and on its gaps that no obstacle explains. A chip is offered only when the engine's own checks accept it:
 * `insertIntoRun` (overflow, corner limits, doors), no hard obstacle of the module's family on the new or rippled
 * spans (`runObstacles`), and, on a gap, a rest the fill can still close (`fillReachable`, a filler, or nothing). The
 * store's `insertModule` re-checks it in full (parity), so a chip never commits a BLOCK. At most 12 chips.
 */
import {
  alongInterval,
  editLimits,
  fillReachable,
  gapExplained,
  insertIntoRun,
  layoutRuns,
  runObstacleHit,
  runKindAccepts,
  runObstacles,
  type ProductDims,
  type RunMemory,
  type TemplateCatalog,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';

export interface InsertTarget {
  runId: string;
  /** The new module's `runOffset`. */
  t: number;
  width: number;
  at: 'fixed' | 'far' | 'gap';
  /** Review a11y M3: what the target is called to someone who cannot see it: the run's number and kind, its neighbours. */
  runNumber: number;
  kind: 'BASE' | 'WALL';
  /** The member before it (lower `t`) and the one after it, when there is one. */
  prev?: string;
  next?: string;
  /** Where the chip floats (world metres): in front of the slot, at about worktop or wall-unit height. */
  position: [number, number, number];
}

export const MAX_TARGET_CHIPS = 12;
const EPS = 1e-6;

export function insertTargets(
  room: RoomDocument,
  scene: SceneDocument,
  templates: TemplateCatalog,
  dims: ReadonlyMap<string, ProductDims>,
  productId: string,
  defaultWidth: number | undefined,
  memory?: RunMemory,
): InsertTarget[] {
  const entry = templates.get(productId);
  const payload = entry?.revisions.get(entry.currentRev);
  if (!entry || !payload) return [];
  const range = payload.params.width;
  const standards = [...new Set([defaultWidth ?? range.min, ...(range.standard ?? []), range.min])]
    .filter((w) => w >= range.min - EPS && w <= range.max + EPS)
    .sort((a, b) => (a === defaultWidth ? -1 : b === defaultWidth ? 1 : b - a));
  const height = payload.params.height.min;
  const layout = layoutRuns(room, scene, dims, templates, memory);
  const out: InsertTarget[] = [];
  let runNumber = 0;
  for (const l of layout.runs.values()) {
    runNumber++;
    if (!l.frame || !runKindAccepts(l.run.kind, entry.moduleType)) continue;
    const obstacles = runObstacles(layout, l.run.id, scene, dims, { room });
    const limits = editLimits(layout, l.run.id, l.members.length ? undefined : { width: standards[0]!, depth: payload.params.depth.min });
    const edit = { ...l, cornerLimits: limits };
    const fits = (t: number, w: number, mode: 'ripple' | 'refuse') => {
      const r = insertIntoRun(edit, { id: '__new', width: w }, t, mode);
      if (!r.ok) return false;
      const spans = [{ moduleType: entry.moduleType, height, t0: t, t1: t + w }];
      for (const m of l.members) {
        const moved = r.offsets.get(m.item.id);
        if (moved !== undefined) spans.push({ moduleType: m.moduleType!, height: m.height, t0: moved, t1: moved + m.width });
      }
      return !spans.some((s) => runObstacleHit(obstacles, s, s.t0, s.t1));
    };
    const candidates: { t: number; at: InsertTarget['at']; room?: number }[] = [];
    const maxT1 = Math.max(0, ...l.members.map((m) => m.t1));
    // Never beyond a corner module: it must stay its run's corner-side end member (CORNER_MODULE_MISPLACED).
    const isCorner = (m: (typeof l.members)[number] | undefined) =>
      !!m && (m.moduleType === 'BASE_CORNER_L' || m.moduleType === 'BASE_CORNER_BLIND' || m.moduleType === 'WALL_CORNER');
    const last = [...l.members].sort((a, b) => b.t1 - a.t1)[0];
    if (!isCorner(last) || l.members.length === 0) candidates.push({ t: l.members.length ? maxT1 : (limits.fixed ?? 0), at: 'far' });
    const cornerFirst = isCorner(l.members[0]);
    if (l.members.length && !cornerFirst && l.run.corners?.[l.run.fixedEnd === 'END' ? 'end' : 'start'] === undefined)
      candidates.push({ t: Math.max(0, limits.fixed ?? 0), at: 'fixed' });
    for (const g of l.gaps) {
      if (g.width < range.min - EPS || gapExplained(g.t0, g.t0 + g.width, obstacles)) continue;
      candidates.push({ t: g.t0, at: 'gap', room: g.width });
    }
    for (const c of candidates) {
      const width = standards.find((w) => {
        if (c.room !== undefined) {
          if (w > c.room + EPS) return false;
          const rest = Math.round((c.room - w) * 100);
          const restOk = rest <= 0 || (rest >= 3 && rest <= 15) || fillReachable(rest);
          return restOk && fits(c.t, w, 'refuse');
        }
        // The fixed end inserts before the first member, which ripples the run (a gap there is a gap chip).
        if (c.at === 'fixed' && !l.members.some((m) => Math.abs(m.t0 - c.t) < EPS)) return false;
        return fits(c.t, w, 'ripple');
      });
      if (width === undefined) continue;
      const [a0, a1] = alongInterval(l.frame, c.t, c.t + width);
      const along = (a0 + a1) / 2;
      const wall = l.frame.wall;
      const depth = l.run.kind === 'BASE' ? 0.65 : 0.4;
      const y = l.run.kind === 'BASE' ? 0.95 : Math.max(1.5, ...l.members.map((m) => (m.pose ?? m.item).position.y + m.height / 2));
      const sorted = [...l.members].sort((a, b) => a.t0 - b.t0);
      const end = c.t + (c.room ?? width);
      const prev = c.at === 'fixed' ? undefined : [...sorted].reverse().find((m) => m.t1 <= c.t + EPS);
      const next = c.at === 'far' ? undefined : sorted.find((m) => m.t0 >= (c.at === 'fixed' ? c.t - EPS : end - EPS));
      out.push({
        runId: l.run.id,
        t: Math.round(c.t * 10000) / 10000,
        width,
        at: c.at,
        runNumber,
        kind: l.run.kind,
        ...(prev ? { prev: prev.item.id } : {}),
        ...(next ? { next: next.item.id } : {}),
        position: [wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * depth, y, wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * depth],
      });
      if (out.length >= MAX_TARGET_CHIPS) return out;
    }
  }
  return out;
}
