/**
 * CV3-04 §7 (04b, M4) — linear cost lines of the runs: worktop metres, area, slabs, joints and cutouts, plinth metres and
 * returns, cornice metres. Quantities only: no price and no vendor (05b/07 price them on the server). Derived from the
 * same `runParts` result the editor draws.
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { polygonArea } from '../polygon';
import type { TemplateCatalog } from '../templateCatalog';
import type { ProductDims } from '../validation';
import { deriveRuns } from './layout';
import { runParts, type RunPart, type RunPartsResult } from './parts';
import type { RunsLayout } from './types';

export interface RunCostLine {
  runId: string;
  kind: 'BASE' | 'WALL';
  lineId: string;
  worktop?: {
    finish: string | null;
    /** Σ of the bounding lengths of the slabs attributed to the run, metres (1 mm). */
    lengthM: number;
    areaM2: number;
    slabs: number;
    /** Slab-to-slab joints inside the run (abutting slabs both attributed to it). */
    joints: number;
    /** Butt joints at corners where this run is the joiner (never subtracted from `joints`). */
    cornerJoints: number;
    cutouts: { guestId: string; categorySlug: string | null }[];
  };
  /** `returns` counts the returns at open ends, `returnsLengthM` their summed length (wall to back face, 1 mm). */
  plinth?: { finish: string | null; lengthM: number; returns: number; returnsLengthM?: number };
  /**
   * O7: the cornice returns, like the plinth's. Optional (O7 review): a stored share cost written before O7 lacks them;
   * read `returns ?? 0`.
   */
  cornice?: { finish: string | null; lengthM: number; heightM: number; returns?: number; returnsLengthM?: number };
}

const UNITS = 10_000;
const m3 = (metres: number) => Math.round(metres * 1000) / 1000;
const m4 = (value: number) => Math.round(value * 10_000) / 10_000;
/**
 * Two pieces abut: an edge of one lies on an edge of the other (within 0.2 mm) over at least `JOINT_MIN_CONTACT`. Pieces
 * that meet only at a point or over a few centimetres (two runs stopping short of an empty corner square) are no joint
 * (04b review mn-5).
 */
export const JOINT_MIN_CONTACT = 0.1;
function touch(a: RunPart, b: RunPart): boolean {
  for (let i = 0; i < 4; i++) {
    const p0 = a.quad[i]!, p1 = a.quad[(i + 1) % 4]!;
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (len < 1e-9) continue;
    const dir = [(p1[0] - p0[0]) / len, (p1[1] - p0[1]) / len] as const;
    const off = (q: readonly [number, number]) => Math.abs((q[0] - p0[0]) * dir[1] - (q[1] - p0[1]) * dir[0]);
    const along = (q: readonly [number, number]) => (q[0] - p0[0]) * dir[0] + (q[1] - p0[1]) * dir[1];
    for (let j = 0; j < 4; j++) {
      const q0 = b.quad[j]!, q1 = b.quad[(j + 1) % 4]!;
      if (off(q0) > 2e-4 || off(q1) > 2e-4) continue;
      const [lo, hi] = [Math.min(along(q0), along(q1)), Math.max(along(q0), along(q1))];
      if (Math.min(hi, len) - Math.max(lo, 0) >= JOINT_MIN_CONTACT) return true;
    }
  }
  return false;
}

/**
 * The physical worktop joints of a parts result: every pair of touching worktop pieces of different slabs, with the run
 * it is counted on. A joint between slabs attributed to one run is internal (`joints`); one between slabs of two runs is
 * a corner butt joint, counted on that corner's joiner (`cornerJoints`). Each slab is attributed to the run of the piece
 * whose key it carries (the joiner, for an L leg B sharing the joiner's slab).
 */
export function worktopJoints(
  result: Pick<RunPartsResult, 'runs'>,
  layout: Pick<RunsLayout, 'corners'>,
): { runId: string; corner: boolean; a: string; b: string }[] {
  const pieces = [...result.runs.values()].flatMap((r) => r.parts.filter((p) => p.role === 'WORKTOP'));
  const slabRun = new Map(pieces.map((p) => [p.key, p.runId] as const));
  const out: { runId: string; corner: boolean; a: string; b: string }[] = [];
  for (let i = 0; i < pieces.length; i++)
    for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i]!, b = pieces[j]!;
      if (a.slab === b.slab || Math.min(a.y[1], b.y[1]) - Math.max(a.y[0], b.y[0]) <= 1e-4 || !touch(a, b)) continue;
      const ra = slabRun.get(a.slab) ?? a.runId;
      const rb = slabRun.get(b.slab) ?? b.runId;
      if (ra === rb) out.push({ runId: ra, corner: false, a: a.key, b: b.key });
      else {
        // Review n-3: slabs of two runs that touch with no corner between them (a partition run meeting a wall run end
        // on) are still a butt joint between runs; with no joiner to name it goes to the greater run id (deterministic).
        const corner = layout.corners.find((c) => c.runs.includes(ra) && c.runs.includes(rb));
        out.push({ runId: corner?.joiner ?? [ra, rb].sort()[1]!, corner: true, a: a.key, b: b.key });
      }
    }
  return out;
}

/**
 * §7: one line per attached run with a member of a known template. Derives the poses and the parts itself; a caller
 * that already holds them (the server's `evaluate`, the share) uses `runCostLinesOf`. `dims` names the cutout guests'
 * categories (no cutouts without it).
 */
export function runCostLines(
  room: RoomDocument,
  scene: SceneDocument,
  templates: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims> | null,
): RunCostLine[] {
  if (!scene.kitchenRuns?.length) return [];
  // No run memory: the scene is already normalised (server) or derived (editor), so its rotations are the derived ones
  // and the face-swap vote cannot differ (04b review n-4).
  const { scene: derived, layout } = deriveRuns(room, scene, dims ?? undefined, templates);
  return runCostLinesOf(derived, layout, runParts(room, derived, layout, templates, dims), templates, dims);
}

/**
 * §7 from a precomputed derivation: `scene` and `layout` as `deriveRuns` gave them and `result` the `runParts` of that
 * layout (04b review MJ-1, mn-4, n-7: computed once and shared with validation, or by the share from the poses it
 * shows). A run's line comes from its members' templates in `templates`; a run with none there gives no line.
 */
export function runCostLinesOf(
  scene: Pick<SceneDocument, 'items'>,
  layout: Pick<RunsLayout, 'runs' | 'corners'>,
  result: Pick<RunPartsResult, 'runs'>,
  templates: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims> | null,
): RunCostLine[] {
  const joints = worktopJoints(result, layout);
  const slabRun = new Map<string, string>();
  for (const r of result.runs.values()) for (const p of r.parts) if (p.role === 'WORKTOP') slabRun.set(p.key, p.runId);
  const worktops = [...result.runs.values()].flatMap((r) => r.parts.filter((p) => p.role === 'WORKTOP'));
  const itemById = new Map(scene.items.map((i) => [i.id, i] as const));
  const lines: RunCostLine[] = [];
  for (const [runId, { parts }] of result.runs) {
    const l = layout.runs.get(runId);
    if (!l) continue;
    const lineId = l.members.map((m) => templates.get(m.item.productId)?.lineId).find((id): id is string => id !== undefined);
    if (lineId === undefined) continue;
    const line: RunCostLine = { runId, kind: l.run.kind, lineId };
    // The slabs attributed to this run: every piece whose slab key is a piece of this run.
    const slabs = new Map<string, RunPart[]>();
    for (const p of worktops)
      if (slabRun.get(p.slab) === runId) {
        const list = slabs.get(p.slab) ?? [];
        list.push(p);
        slabs.set(p.slab, list);
      }
    if (slabs.size) {
      const pieces = [...slabs.values()].flat();
      line.worktop = {
        finish: pieces[0]!.finishId,
        lengthM: m3(pieces.reduce((sum, p) => sum + p.sizeMm[0] / UNITS, 0)),
        areaM2: m4(pieces.reduce((sum, p) => sum + polygonArea(p.quad), 0)),
        slabs: slabs.size,
        joints: joints.filter((j) => j.runId === runId && !j.corner).length,
        cornerJoints: joints.filter((j) => j.runId === runId && j.corner).length,
        // 04b review mn-1: the holes of the attributed slabs (an L leg B's hole goes with the joiner's slab).
        cutouts: pieces
          .flatMap((p) => p.cutouts.map((c) => c.guestId))
          .sort()
          .map((guestId) => {
            const productId = itemById.get(guestId)?.productId;
            return { guestId, categorySlug: (productId === undefined ? undefined : dims?.get(productId)?.categorySlug) ?? null };
          }),
      };
    }
    const plinths = parts.filter((p) => p.role === 'PLINTH');
    if (plinths.length)
      line.plinth = {
        finish: plinths[0]!.finishId,
        lengthM: m3(plinths.reduce((sum, p) => sum + p.sizeMm[0] / UNITS, 0)),
        returns: parts.filter((p) => p.role === 'PLINTH_RETURN').length,
        returnsLengthM: m3(parts.filter((p) => p.role === 'PLINTH_RETURN').reduce((sum, p) => sum + p.sizeMm[0] / UNITS, 0)),
      };
    const cornices = parts.filter((p) => p.role === 'CORNICE');
    if (cornices.length)
      line.cornice = {
        finish: cornices[0]!.finishId,
        lengthM: m3(cornices.reduce((sum, p) => sum + p.sizeMm[0] / UNITS, 0)),
        heightM: m3(Math.max(...cornices.map((p) => p.sizeMm[1] / UNITS))),
        returns: parts.filter((p) => p.role === 'CORNICE_RETURN').length,
        returnsLengthM: m3(parts.filter((p) => p.role === 'CORNICE_RETURN').reduce((sum, p) => sum + p.sizeMm[0] / UNITS, 0)),
      };
    lines.push(line);
  }
  return lines;
}
