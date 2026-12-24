/**
 * OC-44 (`sc-5g` and later): glass one cannot see through. A back-painted pane, or one that lies on a board, was given the smoked or the clear
 * glass row, and the board under it showed (a black table top came out brown). Such a pane is a gloss surface in its own colour.
 *
 *  - `saysOpaque`: the name or the agent's answer says so. `saysClear`: it says the contrary, and then no geometry speaks against it.
 *  - `backedGlass`: the glass materials nearly all of whose large faces, in every direction, have a solid part of another material that is no
 *    glass right behind a thin pane. A top on legs, a vitrine's door and a shelf have air behind them. Only a dark pane is asked
 *    (`material-pick.ts`): a light one shows what it lies on, and so does a smoked one.
 */
import { Primitive, type Document, type Material } from '@gltf-transform/core';
import { wordsOfName } from './material-families';

const OPAQUE_WORDS: ReadonlySet<string> = new Set(['opaque', 'opak', 'backpainted']);
const PAINTED_WORDS: ReadonlySet<string> = new Set(['painted', 'boyali']);
const BACK_WORDS: ReadonlySet<string> = new Set(['back', 'arka', 'arkasi']);
export const GLASS_WORDS: ReadonlySet<string> = new Set(['glass', 'cam']);
const NOT_WORDS: ReadonlySet<string> = new Set(['not', 'non', 'less', 'semi', 'yari', 'half', 'partly', 'nearly', 'almost', 'az']);
const NOT_AFTER: ReadonlySet<string> = new Set(['degil', 'olmayan']);
const CLEAR_WORDS: ReadonlySet<string> = new Set(['clear', 'transparent', 'translucent', 'seffaf', 'saydam', 'yarisaydam']);

/** `not fully opaque`: a negation may stand one word away. `painted` is the pane's own only beside it: `painted_frame_glass` is not. */
export function saysOpaque(text: string): boolean {
  const words = wordsOfName(text);
  return words.some((word, i) => (OPAQUE_WORDS.has(word) || (PAINTED_WORDS.has(word) && (GLASS_WORDS.has(words[i + 1] ?? '') || BACK_WORDS.has(words[i - 1] ?? ''))))
    && !words.slice(Math.max(0, i - 2), i).some((before) => NOT_WORDS.has(before)) && !NOT_AFTER.has(words[i + 1] ?? ''));
}
export const saysClear = (text: string): boolean => { const words = wordsOfName(text); return words.some((word, i) => CLEAR_WORDS.has(word) && !NOT_WORDS.has(words[i - 1] ?? '')); };

/** The widest gap (m) between a pane and what it lies on: a film of glue, or a modelling tolerance. */
export const BACKING_GAP_M = 0.003;
/** The thickest pane (m); a thicker piece of glass is a body one looks into. */
export const PANE_MAX_M = 0.02;
/** The share of a material's large faces that must have something behind it. */
export const BACKING_MIN_SHARE = 0.9;
/** A direction with less than this share of the largest one's area is a pane's edge. */
const EDGE_SHARE = 0.2;
/** Sample points per direction, whatever the number of its triangles. */
const SAMPLES = 400;
const FLAT = 0.95;

type V3 = [number, number, number];
interface Tri { a: V3; b: V3; c: V3; n: V3; area: number;
  /** The square of the farthest corner's distance from `a`. */
  reach: number }
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The materials of `glass` that are backed; `solid`: whether another material hides what is behind it. */
export function backedGlass(doc: Document, glass: ReadonlySet<Material>, solid: (material: Material) => boolean): Set<Material> {
  const panes = new Map<Material, Tri[]>(), bodies: Tri[] = [];
  for (const node of doc.getRoot().listNodes()) {
    const m = node.getWorldMatrix();
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const material = prim.getMaterial();
      if (!material || prim.getMode() !== Primitive.Mode.TRIANGLES || (!glass.has(material) && !solid(material))) continue;
      const into = glass.has(material) ? panes.get(material) ?? [] : bodies;
      for (const tri of trianglesOf(prim, m)) into.push(tri);
      if (glass.has(material)) panes.set(material, into);
    }
  }
  const out = new Set<Material>();
  for (const [material, tris] of panes) {
    const sides: Tri[][] = [];
    for (const tri of [...tris].sort((a, b) => b.area - a.area)) { const side = sides.find((one) => dot(one[0]!.n, tri.n) >= FLAT); if (side) side.push(tri); else sides.push([tri]); }
    const widest = Math.max(0, ...sides.map(areaOf)), large = sides.filter((side) => areaOf(side) >= widest * EDGE_SHARE);
    const all = large.reduce((sum, side) => sum + areaOf(side), 0), backed = large.reduce((sum, side) => sum + areaOf(side) * backedShare(side, tris, bodies), 0);
    if (all > 0 && backed / all >= BACKING_MIN_SHARE) out.add(material);
  }
  return out;
}

const areaOf = (tris: readonly Tri[]): number => tris.reduce((sum, tri) => sum + tri.area, 0);

function trianglesOf(prim: Primitive, m: readonly number[]): Tri[] {
  const array = prim.getAttribute('POSITION')?.getArray();
  if (!array) return [];
  const order = prim.getIndices()?.getArray(), count = order ? order.length : array.length / 3;
  const at = (i: number): V3 => {
    const v = order ? Number(order[i]) : i, x = array[v * 3]!, y = array[v * 3 + 1]!, z = array[v * 3 + 2]!;
    return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
  };
  // A mirrored node turns its triangles' winding.
  const turned = dot(cross([m[0]!, m[1]!, m[2]!], [m[4]!, m[5]!, m[6]!]), [m[8]!, m[9]!, m[10]!]) < 0;
  const out: Tri[] = [];
  for (let i = 0; i + 2 < count; i += 3) {
    const a = at(i), b = at(turned ? i + 2 : i + 1), c = at(turned ? i + 1 : i + 2), n = cross(sub(b, a), sub(c, a)), twice = Math.hypot(...n);
    if (twice > 1e-12) out.push({ a, b, c, n: [n[0] / twice, n[1] / twice, n[2] / twice], area: twice / 2, reach: Math.max(dot(sub(b, a), sub(b, a)), dot(sub(c, a), sub(c, a))) });
  }
  return out;
}

/** The share of one direction's faces with a solid body on them, or right behind the thin pane they are the front of. */
function backedShare(side: readonly Tri[], own: readonly Tri[], bodies: readonly Tri[]): number {
  const total = areaOf(side), axis = side[0]!.n;
  const backs = own.filter((tri) => dot(tri.n, axis) <= -FLAT), flat = bodies.filter((tri) => Math.abs(dot(tri.n, axis)) >= FLAT);
  const onBody = (p: V3, at: number): boolean => flat.some((body) => { const t = along(body, p, axis); return t !== null && Math.abs(t - at) <= BACKING_GAP_M; });
  let hits = 0, k = 0, passed = side[0]!.area;
  for (let s = 0; s < SAMPLES; s++) {
    // Evenly over the area, and inside a triangle by a sequence that fills it evenly (Roberts' R2).
    while (passed < ((s + 0.5) / SAMPLES) * total && k < side.length - 1) passed += side[++k]!.area;
    const tri = side[k]!;
    let u = (0.5 + s * 0.7548776662466927) % 1, v = (0.5 + s * 0.5698402909980532) % 1;
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const p: V3 = [0, 1, 2].map((c) => tri.a[c]! + u * (tri.b[c]! - tri.a[c]!) + v * (tri.c[c]! - tri.a[c]!)) as V3;
    // The pane's other side: the nearest one behind the point.
    const back = backs.reduce((best, other) => { const t = along(other, p, axis); return t !== null && t < 0 && t > best ? t : best; }, -Infinity);
    if ((back === -Infinity || back >= -PANE_MAX_M) && (onBody(p, 0) || (back !== -Infinity && onBody(p, back)))) hits++;
  }
  return hits / SAMPLES;
}

/** How far along `axis` from `p` a line meets the triangle; null: not at all. */
function along(tri: Tri, p: V3, axis: V3): number | null {
  const x = p[0] - tri.a[0], y = p[1] - tri.a[1], z = p[2] - tri.a[2], h = x * axis[0] + y * axis[1] + z * axis[2];
  // Too far to the side: most triangles of a fine mesh.
  if (x * x + y * y + z * z - h * h > tri.reach * 1.01) return null;
  const t = dot(sub(tri.a, p), tri.n) / dot(tri.n, axis);
  const q: V3 = [p[0] + t * axis[0], p[1] + t * axis[1], p[2] + t * axis[2]];
  const e = 1e-6 * Math.sqrt(tri.area);
  return dot(cross(sub(tri.b, tri.a), sub(q, tri.a)), tri.n) >= -e && dot(cross(sub(tri.c, tri.b), sub(q, tri.b)), tri.n) >= -e && dot(cross(sub(tri.a, tri.c), sub(q, tri.c)), tri.n) >= -e ? t : null;
}
