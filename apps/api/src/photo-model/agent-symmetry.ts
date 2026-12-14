/**
 * OC-22 (prompt version `sc-3`): the mirror check of the DETAILED loop, as pure functions. A shaped edge of a symmetric
 * product (a scalloped apron, an arched rail, a symmetric profile) is measured on one half and mirrored in Python; the parts
 * the agent says are built that way (a symmetric profile of `measure`, or a revision's `finish` `symmetric`) are held to it.
 *
 * The check reads the part's own triangles from the build's GLB (`glbPartMeshes`) and compares its outline on both sides of
 * its centre along its longer horizontal axis: at mirrored stations, the lowest and highest surface on vertical lines at
 * several depths (an apron's scalloped bottom edge, an arched top) and the nearest and farthest surface on lines across it
 * at several heights (a shaped front). Outlines, not vertices: a mirrored script and its tessellation agree; a profile traced
 * separately on each side does not. A part this cannot read or find gives no line (never a refusal).
 */
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { mm } from './agent-prompts';
import { sameLoosely } from './agent-gates';
import { glbPartMeshes, hitsAlong, type PartMesh } from './agent-thickness';

/** A mirrored station may differ by this much: max(2 mm, 0.5 % of the part's length). */
export const SYMMETRY_TOLERANCE_MM = 2;
export const SYMMETRY_TOLERANCE_RATIO = 0.005;
/** Mirrored station pairs along the part (inside its outer 1 % at each end). */
const STATIONS = 24;
/** Depths of the vertical lines, as shares of the part's box (near both faces, so a thin apron ring is met). */
const ACROSS = [0.013, 0.023, 0.061, 0.149, 0.297, 0.503, 0.703, 0.851, 0.939, 0.977, 0.987] as const;
/** Heights of the lines across the part, as shares of its box. */
const HEIGHTS = [0.053, 0.21, 0.503, 0.79, 0.947] as const;
/** A part with more triangles is not checked (the build is held to 50 000 in all). */
export const SYMMETRY_MAX_TRIANGLES = 60_000;
/** At most this many parts are checked in one build. */
const MAX_PARTS = 8;

export type SymmetryEdge = 'bottom' | 'top' | 'near side' | 'far side';
export interface PartSymmetry {
  part: string;
  /** The axis the part is mirrored along (its longer horizontal one). */
  axis: 'x' | 'y';
  lengthMm: number;
  /** The largest difference between mirrored stations, mm (0.1 mm), and where: the offset from the centre and which outline. */
  worstMm: number;
  atMm: number;
  edge: SymmetryEdge;
  toleranceMm: number;
  ok: boolean;
}

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** One part's mirror symmetry (see the module's note); null for a part too large to check or with no length. */
export function partSymmetry(mesh: PartMesh): PartSymmetry | null {
  if (mesh.tri.length / 9 > SYMMETRY_MAX_TRIANGLES) return null;
  const extent = [0, 1, 2].map((axis) => mesh.max[axis]! - mesh.min[axis]!);
  const along: 0 | 1 = extent[0]! >= extent[1]! ? 0 : 1;
  const across: 0 | 1 = along === 0 ? 1 : 0;
  const length = extent[along]!;
  if (!(length > 0)) return null;
  const centre = (mesh.min[along]! + mesh.max[along]!) / 2;
  const toleranceMm = Math.max(SYMMETRY_TOLERANCE_MM, SYMMETRY_TOLERANCE_RATIO * length);
  let worst = 0, at = 0;
  let edge: SymmetryEdge = 'bottom';
  /** A line that meets material on one side only (said only when no paired outline is out of tolerance): the whole span. */
  let lopsided: { span: number; at: number; edge: SymmetryEdge } | null = null;
  /** The two ends of the mirrored lines' crossings. */
  const compare = (p: number[], q: number[], offset: number, low: SymmetryEdge, high: SymmetryEdge, span: number) => {
    if (p.length === 0 && q.length === 0) return;
    if (p.length === 0 || q.length === 0) {
      if (!lopsided || span > lopsided.span) lopsided = { span, at: offset, edge: low };
      return;
    }
    for (const [difference, which] of [[Math.abs(p[0]! - q[0]!), low], [Math.abs(p.at(-1)! - q.at(-1)!), high]] as const) {
      if (difference > worst) {
        worst = difference;
        at = offset;
        edge = which;
      }
    }
  };
  for (let k = 0; k < STATIONS; k++) {
    const offset = ((k + 0.5) / STATIONS) * 0.98 * (length / 2);
    const left = centre - offset, right = centre + offset;
    for (const share of ACROSS) {
      const depth = mesh.min[across]! + share * extent[across]!;
      compare(hitsAlong(mesh, 2, along, across, left, depth), hitsAlong(mesh, 2, along, across, right, depth), offset, 'bottom', 'top', extent[2]!);
    }
    for (const share of HEIGHTS) {
      const height = mesh.min[2]! + share * extent[2]!;
      compare(hitsAlong(mesh, across, along, 2, left, height), hitsAlong(mesh, across, along, 2, right, height), offset, 'near side', 'far side', extent[across]!);
    }
  }
  const one = lopsided as { span: number; at: number; edge: SymmetryEdge } | null;
  if (worst <= toleranceMm && one) ({ span: worst, at, edge } = one);
  return { part: mesh.name, axis: along === 0 ? 'x' : 'y', lengthMm: tenth(length), worstMm: tenth(worst), atMm: tenth(at), edge, toleranceMm: tenth(toleranceMm), ok: worst <= toleranceMm };
}

/**
 * The named parts of a build, each checked: found by its name, a joined group's kept name, or loosely (as the thickness
 * check finds a row's part). `lines` are what the agent reads for the parts that are not symmetric; `missing` the names no
 * part of the build has. Null when the GLB cannot be read (nothing is said then).
 */
export function symmetryDeltas(names: readonly string[], glb: Uint8Array | null, report: Pick<PhotoModelSculptReport, 'merged'>): { results: PartSymmetry[]; lines: string[]; missing: string[] } | null {
  if (names.length === 0) return { results: [], lines: [], missing: [] };
  if (!glb) return null;
  const meshes = glbPartMeshes(glb);
  if (!meshes) return null;
  const kept = new Map<string, string>();
  for (const group of report.merged) for (const member of group.members) kept.set(member, group.keep);
  const results: PartSymmetry[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const name of names.slice(0, MAX_PARTS)) {
    const mesh = meshes.find((entry) => entry.name === name) ?? meshes.find((entry) => entry.name === kept.get(name)) ?? meshes.find((entry) => sameLoosely(entry.name, name));
    if (!mesh) {
      missing.push(name);
      continue;
    }
    if (seen.has(mesh.name)) continue;
    seen.add(mesh.name);
    const result = partSymmetry(mesh);
    if (result) results.push(result);
  }
  const lines = results.filter((result) => !result.ok).map((result) => `${result.part}: not mirror-symmetric: its ${result.edge} outline ${mm(result.atMm)} mm either side of its centre (along ${result.axis}) `
    + `differs by ${mm(result.worstMm)} mm (at most ${mm(result.toleranceMm)}). Build one measured half and mirror it in Python (the other half's points are the first's, mirrored about the centre)`);
  return { results, lines, missing };
}
