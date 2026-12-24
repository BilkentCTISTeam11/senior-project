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

const OPAQUE_WORDS: ReadonlySet<string> = new Set(['opaque', 'opak', 'painted', 'backpainted', 'boyali']);
const NOT_WORDS: ReadonlySet<string> = new Set(['not', 'non', 'less', 'semi', 'yari', 'half', 'partly', 'nearly', 'almost', 'az']);
const NOT_AFTER: ReadonlySet<string> = new Set(['degil', 'olmayan']);
const CLEAR_WORDS: ReadonlySet<string> = new Set(['clear', 'transparent', 'translucent', 'seffaf', 'saydam', 'yarisaydam']);

/** `not fully opaque`: a negation may stand one word away. */
export function saysOpaque(text: string): boolean {
  const words = wordsOfName(text);
  return words.some((word, i) => OPAQUE_WORDS.has(word) && !words.slice(Math.max(0, i - 2), i).some((before) => NOT_WORDS.has(before)) && !NOT_AFTER.has(words[i + 1] ?? ''));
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
/** Sample points per direction, about. */
const SAMPLES = 240;
const FLAT = 0.95;

type V3 = [number, number, number];
interface Tri { a: V3; b: V3; c: V3; n: V3; area: number }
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
  const out: Tri[] = [];
  for (let i = 0; i + 2 < count; i += 3) {
    const a = at(i), b = at(i + 1), c = at(i + 2), n = cross(sub(b, a), sub(c, a)), twice = Math.hypot(...n);
    if (twice > 1e-12) out.push({ a, b, c, n: [n[0] / twice, n[1] / twice, n[2] / twice], area: twice / 2 });
  }
  return out;
}

/** The share of one direction's faces with a solid body on them, or right behind the thin pane they are the front of. */
function backedShare(side: readonly Tri[], own: readonly Tri[], bodies: readonly Tri[]): number {
  const total = areaOf(side), axis = side[0]!.n;
  const backs = own.filter((tri) => dot(tri.n, axis) <= -FLAT), flat = bodies.filter((tri) => Math.abs(dot(tri.n, axis)) >= FLAT);
  let backed = 0;
  for (const tri of side) {
    const n = Math.max(1, Math.round(Math.sqrt((SAMPLES * tri.area) / total)));
    let hits = 0, all = 0;
    // The centres of the n² small triangles.
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) for (const up of j < n - i - 1 ? [1, 2] : [1]) {
      const u = (i + up / 3) / n, v = (j + up / 3) / n;
      const p: V3 = [0, 1, 2].map((k) => tri.a[k]! + u * (tri.b[k]! - tri.a[k]!) + v * (tri.c[k]! - tri.a[k]!)) as V3;
      const onBody = (at: number): boolean => flat.some((body) => { const t = along(body, p, axis); return t !== null && Math.abs(t - at) <= BACKING_GAP_M; });
      // The pane's other side: the nearest one behind the point.
      const back = backs.reduce((best, other) => { const t = along(other, p, axis); return t !== null && t < 0 && t > best ? t : best; }, -Infinity);
      all++;
      if ((back === -Infinity || back >= -PANE_MAX_M) && (onBody(0) || (back !== -Infinity && onBody(back)))) hits++;
    }
    backed += tri.area * (hits / all);
  }
  return backed / total;
}

/** How far along `axis` from `p` a line meets the triangle; null: not at all. */
function along(tri: Tri, p: V3, axis: V3): number | null {
  const t = dot(sub(tri.a, p), tri.n) / dot(tri.n, axis);
  const q: V3 = [p[0] + t * axis[0], p[1] + t * axis[1], p[2] + t * axis[2]];
  const e = 1e-6 * Math.sqrt(tri.area);
  return dot(cross(sub(tri.b, tri.a), sub(q, tri.a)), tri.n) >= -e && dot(cross(sub(tri.c, tri.b), sub(q, tri.b)), tri.n) >= -e && dot(cross(sub(tri.a, tri.c), sub(q, tri.c)), tri.n) >= -e ? t : null;
}
