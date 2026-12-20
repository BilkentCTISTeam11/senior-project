/**
 * OC-27 step 2 part 1 (`sc-4b`, spec §5.0, architect review): the plan-free embedding probe. A rigid part (wood, metal, stone,
 * glass: `materialClassOf`) belongs against a soft part's face (fabric, leather, upholstery), never inside a soft block: the
 * armchair run's builds b1–b5 put each front post inside the arm's fabric block, so the block jutted out beside and in front
 * of it (spike §5). Product-neutral: parts are told apart by their materials' classes, never by their names, and no
 * construction plan is needed.
 *
 * The rule: a soft part's surface in front of a rigid part's face, inside the rigid part's own box, means the rigid part is
 * embedded. Read on horizontal lines (along x and along y) through the rigid part's cut centre at seven heights of the band
 * the two parts share: where an inside interval of the rigid part and one of the soft part overlap by more than the joint
 * tolerance, and the soft part's entry or exit surface on that line lies within the rigid part's own box, the rigid part is
 * embedded by the distance it would have to move along the line to leave the soft part there (the smaller of the two when
 * both surfaces are in its box). A sink from below or above is not held: it is invisible (b1–b5's back legs sit 30 mm into
 * the shell from below and read 0 here). So a soft block that runs past the rigid part's box on both sides of a line is not
 * this case, and neither is one the rigid part would leave sooner upwards or downwards, on the vertical line through the
 * same point (a leg flush with a seat's back face whose top is sunk into the seat).
 *
 * Calibrated without a plan on the armchair run (spike §5): the stored out.glb of b1–b5 read 51.6–61.5 mm for the front posts
 * (and 11.9 mm along x for b5's aluminium arm caps, whose sides lie inside the arm's top), the hand-built target and its
 * seven non-embedded controls none, the control with an embedded post 57.9 mm; 3–22 ms a build. Pure: no I/O.
 */
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { glbPartMeshes, hitsAlong, type PartMesh } from './agent-thickness';
import { materialClassOf, type MaterialClass } from './material-class';

/** The joint tolerance (spec §5.5): an overlap or an embedding up to this is a touch. */
export const EMBED_TOLERANCE_MM = 5;
/**
 * Review of step 2: how far a piece of a swept soft edge (a part built in pieces, `<part>_<k>`) may sit inside a rigid part
 * without being held: the prompt sinks a swept edge about 15 mm into the soft part beneath it, and one set that much into a
 * rigid part reads as that rigid part inside the edge. A rigid part deeper inside (the armchair's posts, 52–62 mm) is held.
 */
export const EMBED_PIECE_SINK_MM = 20;
/** The heights read in the band two parts share, as shares of it (its ends are where bevels and caps sit). */
const HEIGHTS = [0.1, 0.233, 0.367, 0.5, 0.633, 0.767, 0.9] as const;
/** At most this many rigid and soft parts are read (a build is held to 64 parts). */
const MAX_PARTS = 64;

export interface EmbeddedPart {
  /** The rigid part, and the soft part it is deepest inside. */
  part: string;
  soft: string;
  /** How far it would have to move to leave the soft part, mm (0.1 mm), and the line and height where that is deepest. */
  depthMm: number;
  axis: 'x' | 'y';
  z: number;
}
/** `checked: false`: the build has no rigid part or no soft part by its materials, so nothing was measured. */
export type EmbeddingProbe = { checked: false } | { checked: true; embedded: EmbeddedPart[] };

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** Where the plane at `z` cuts the mesh: the centre of the cut's x and y extent; null when it cuts nothing. */
function cutCentre(mesh: PartMesh, z: number): [number, number] | null {
  const t = mesh.tri;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < t.length; i += 9) {
    for (const [p, q] of [[0, 3], [3, 6], [6, 0]] as const) {
      const za = t[i + p + 2]!, zb = t[i + q + 2]!;
      if ((za - z) * (zb - z) > 0 || za === zb) continue;
      const s = (z - za) / (zb - za);
      const x = t[i + p]! + s * (t[i + q]! - t[i + p]!), y = t[i + p + 1]! + s * (t[i + q + 1]! - t[i + p + 1]!);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return Number.isFinite(x0) ? [(x0 + x1) / 2, (y0 + y1) / 2] : null;
}

/** The inside intervals of a line through a closed mesh (pairs of crossings); none for an odd count (a line along an edge). */
function intervals(hits: readonly number[]): [number, number][] {
  if (hits.length % 2 !== 0) return [];
  const out: [number, number][] = [];
  for (let i = 0; i < hits.length; i += 2) out.push([hits[i]!, hits[i + 1]!]);
  return out;
}
/** Along x (`axis` 0) or y (1) through (`other`, `z`). */
const inside = (mesh: PartMesh, axis: 0 | 1, other: number, z: number): [number, number][] => intervals(hitsAlong(mesh, axis, axis === 0 ? 1 : 0, 2, other, z));
/** How far the rigid part would move up or down to leave the soft part at (x, y, z); Infinity when the vertical line does not show both there. */
function verticalEscape(rigid: PartMesh, soft: PartMesh, x: number, y: number, z: number): number {
  const own = intervals(hitsAlong(rigid, 2, 0, 1, x, y)).find(([r0, r1]) => r0 <= z && z <= r1);
  const block = intervals(hitsAlong(soft, 2, 0, 1, x, y)).find(([s0, s1]) => s0 <= z && z <= s1);
  return own && block ? Math.min(own[1] - block[0], block[1] - own[0]) : Infinity;
}

const overlaps = (a: PartMesh, b: PartMesh): boolean =>
  [0, 1, 2].every((axis) => a.min[axis]! <= b.max[axis]! + EMBED_TOLERANCE_MM && b.min[axis]! <= a.max[axis]! + EMBED_TOLERANCE_MM);

/** How deep `rigid` is inside `soft` (see the module's note), with where; null when it is not. */
function embeddedIn(rigid: PartMesh, soft: PartMesh): Omit<EmbeddedPart, 'part' | 'soft'> | null {
  const lo = Math.max(rigid.min[2]!, soft.min[2]!), hi = Math.min(rigid.max[2]!, soft.max[2]!);
  if (!(hi > lo)) return null;
  let best: Omit<EmbeddedPart, 'part' | 'soft'> | null = null;
  for (const share of HEIGHTS) {
    const z = lo + share * (hi - lo);
    const centre = cutCentre(rigid, z);
    if (!centre) continue;
    for (const axis of [0, 1] as const) {
      const other = centre[axis === 0 ? 1 : 0];
      const own = inside(rigid, axis, other, z);
      if (own.length === 0) continue;
      for (const [a0, a1] of own) {
        for (const [b0, b1] of inside(soft, axis, other, z)) {
          if (Math.min(a1, b1) - Math.max(a0, b0) <= EMBED_TOLERANCE_MM) continue;
          // The soft part's surfaces on this line that lie in the rigid part's own box, and how far each would move it out.
          const ways: number[] = [];
          if (b0 >= rigid.min[axis]! - EMBED_TOLERANCE_MM && b0 < a1) ways.push(a1 - b0);
          if (b1 <= rigid.max[axis]! + EMBED_TOLERANCE_MM && b1 > a0) ways.push(b1 - a0);
          if (ways.length === 0) continue;
          const depth = Math.min(...ways);
          if (depth <= EMBED_TOLERANCE_MM || (best && depth <= best.depthMm)) continue;
          // A rigid part that would leave the soft part sooner up or down is sunk into it from below or above: not held. Read
          // inside the overlap it judges (a part lying on a sloped or curved soft surface may miss it at its own centre).
          const mid = (Math.max(a0, b0) + Math.min(a1, b1)) / 2;
          if (verticalEscape(rigid, soft, axis === 0 ? mid : other, axis === 0 ? other : mid, z) < depth) continue;
          best = { depthMm: tenth(depth), axis: axis === 0 ? 'x' : 'y', z: tenth(z) };
        }
      }
    }
  }
  return best;
}

/**
 * The probe on a build's GLB (the stored out.glb: under `plan` it is the build as written, with no union). `classes` gives
 * each part's material class (`partMaterialClasses`). Null when the GLB cannot be read. `pieces`: the build's parts that are
 * pieces of a part (`pieceGroups`); a soft one a rigid part is inside by at most `EMBED_PIECE_SINK_MM` is not held.
 */
export function embeddingProbe(glb: Uint8Array | null, classes: ReadonlyMap<string, MaterialClass>, pieces: ReadonlySet<string> = new Set()): EmbeddingProbe | null {
  if (!glb) return null;
  const meshes = glbPartMeshes(glb);
  if (!meshes) return null;
  const rigid = meshes.filter((mesh) => classes.get(mesh.name) === 'rigid').slice(0, MAX_PARTS);
  const soft = meshes.filter((mesh) => classes.get(mesh.name) === 'soft').slice(0, MAX_PARTS);
  if (rigid.length === 0 || soft.length === 0) return { checked: false };
  const embedded: EmbeddedPart[] = [];
  for (const part of rigid) {
    let deepest: EmbeddedPart | null = null;
    for (const block of soft) {
      if (!overlaps(part, block)) continue;
      const found = embeddedIn(part, block);
      // A swept edge's piece set into the rigid part as far as the prompt's sink (review of step 2): read past, before the deepest is chosen.
      if (found && pieces.has(block.name) && found.depthMm <= EMBED_PIECE_SINK_MM) continue;
      if (found && (!deepest || found.depthMm > deepest.depthMm)) deepest = { part: part.name, soft: block.name, ...found };
    }
    if (deepest) embedded.push(deepest);
  }
  return { checked: true, embedded: embedded.sort((a, b) => b.depthMm - a.depthMm || (a.part < b.part ? -1 : 1)) };
}

/** Each part's material class from the report's materials and the GLB's metallic factors (`glbMaterialColours`). */
export function partMaterialClasses(report: Pick<PhotoModelSculptReport, 'parts'>, materials: readonly { name: string; metallic: number }[]): Map<string, MaterialClass> {
  const metallic = new Map(materials.map((material) => [material.name, material.metallic]));
  const classes = new Map<string, MaterialClass>();
  for (const part of report.parts) {
    const kind = materialClassOf(part.material, part.material === null ? 0 : metallic.get(part.material) ?? 0);
    if (kind) classes.set(part.name, kind);
  }
  return classes;
}
