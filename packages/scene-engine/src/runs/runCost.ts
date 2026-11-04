/**
 * CV3-04 §7 (04b, M4) — linear cost lines of the runs: worktop metres, area, slabs, joints and cutouts, plinth metres and
 * returns, cornice metres. Quantities only: no price and no vendor (05b/07 price them on the server). Derived from the
 * same `runParts` result the editor draws.
 */
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { convexPolygonsOverlap } from '../geometry';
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
  plinth?: { finish: string | null; lengthM: number; returns: number };
  cornice?: { finish: string | null; lengthM: number; heightM: number };
}

const UNITS = 10_000;
const m3 = (metres: number) => Math.round(metres * 1000) / 1000;
const m4 = (value: number) => Math.round(value * 10_000) / 10_000;
/** Two pieces touch (share an edge) within 0.1 mm. */
const touch = (a: RunPart, b: RunPart) => convexPolygonsOverlap(a.quad, b.quad, -1e-4);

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
        const corner = layout.corners.find((c) => c.runs.includes(ra) && c.runs.includes(rb));
        out.push({ runId: corner?.joiner ?? [ra, rb].sort()[1]!, corner: true, a: a.key, b: b.key });
      }
    }
  return out;
}

/** §7: one line per attached run with a known line. `dims` names the cutout guests' categories (no cutouts without it). */
export function runCostLines(
  room: RoomDocument,
  scene: SceneDocument,
  templates: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims> | null,
): RunCostLine[] {
  if (!scene.kitchenRuns?.length) return [];
  const { scene: derived, layout } = deriveRuns(room, scene, dims ?? undefined, templates);
  const result = runParts(room, derived, layout, templates, dims);
  const joints = worktopJoints(result, layout);
  const slabRun = new Map<string, string>();
  for (const r of result.runs.values()) for (const p of r.parts) if (p.role === 'WORKTOP') slabRun.set(p.key, p.runId);
  const worktops = [...result.runs.values()].flatMap((r) => r.parts.filter((p) => p.role === 'WORKTOP'));
  const itemById = new Map(derived.items.map((i) => [i.id, i] as const));
  const lines: RunCostLine[] = [];
  for (const [runId, { parts }] of result.runs) {
    const l = layout.runs.get(runId)!;
    const lineId = l.members.map((m) => m.lineId).find((id): id is string => id !== null);
    if (lineId === undefined) continue;
    const line: RunCostLine = { runId, kind: l.run.kind, lineId };
    const own = parts.filter((p) => p.role === 'WORKTOP');
    // The slabs attributed to this run: every piece whose slab key is a piece of this run.
    const slabs = new Map<string, RunPart[]>();
    for (const p of worktops) if (slabRun.get(p.slab) === runId) slabs.set(p.slab, [...(slabs.get(p.slab) ?? []), p]);
    if (own.length || slabs.size) {
      let length = 0;
      let area = 0;
      for (const pieces of slabs.values())
        for (const p of pieces) {
          length += p.sizeMm[0] / UNITS;
          area += polygonArea(p.quad);
        }
      line.worktop = {
        finish: (own[0] ?? [...slabs.values()][0]![0]!).finishId,
        lengthM: m3(length),
        areaM2: m4(area),
        slabs: slabs.size,
        joints: joints.filter((j) => j.runId === runId && !j.corner).length,
        cornerJoints: joints.filter((j) => j.runId === runId && j.corner).length,
        cutouts: own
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
      };
    const cornices = parts.filter((p) => p.role === 'CORNICE');
    if (cornices.length)
      line.cornice = {
        finish: cornices[0]!.finishId,
        lengthM: m3(cornices.reduce((sum, p) => sum + p.sizeMm[0] / UNITS, 0)),
        heightM: m3(Math.max(...cornices.map((p) => p.sizeMm[1] / UNITS))),
      };
    lines.push(line);
  }
  return lines;
}
