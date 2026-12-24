/**
 * OC-44 (`sc-5g` and later): glass one cannot see through. A back-painted pane, or one that lies on a board, was given the smoked or the clear
 * glass row, and the board under it showed (a black table top came out brown). Such a pane is a gloss surface in its own colour.
 *
 *  - `saysOpaque`: the name or the agent's answer says so. `saysClear`: it says the contrary, and then no geometry speaks against it.
 *  - `backedGlass`: the glass materials nearly all of whose panes lie with one side flat on a solid part of another material that is no glass.
 *    A top on legs, a vitrine's door and a shelf have air behind them.
 */
import { Primitive, type Document, type Material } from '@gltf-transform/core';
import { wordsOfName } from './material-families';

const OPAQUE_WORDS: ReadonlySet<string> = new Set(['opaque', 'opak']);
const NOT_WORDS: ReadonlySet<string> = new Set(['not', 'non', 'semi', 'yari', 'half', 'nearly', 'almost']);
const CLEAR_WORDS: ReadonlySet<string> = new Set(['clear', 'transparent', 'translucent', 'seffaf', 'saydam', 'yarisaydam']);

export function saysOpaque(text: string): boolean {
  const words = wordsOfName(text);
  return words.some((word, i) => OPAQUE_WORDS.has(word) && !NOT_WORDS.has(words[i - 1] ?? '') && words[i + 1] !== 'degil');
}
export const saysClear = (text: string): boolean => { const words = wordsOfName(text); return words.some((word, i) => CLEAR_WORDS.has(word) && !NOT_WORDS.has(words[i - 1] ?? '')); };

/** The widest gap (m) between a pane and what it lies on: a film of glue, or a modelling tolerance. */
export const BACKING_GAP_M = 0.003;
/** The share of a material's panes that must have something behind it. */
export const BACKING_MIN_SHARE = 0.9;
/** Sample points per pane side, about. */
const SAMPLES = 240;
const FLAT = 0.95;

type V3 = [number, number, number];
interface Tri { a: V3; b: V3; c: V3; n: V3; area: number }
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The materials of `glass` that are backed; `solid`: whether another material hides what is behind it. */
export function backedGlass(doc: Document, glass: ReadonlySet<Material>, solid: (material: Material) => boolean): Set<Material> {
  const panes: { material: Material; tris: Tri[] }[] = [];
  const bodies: Tri[] = [];
  for (const node of doc.getRoot().listNodes()) {
    const m = node.getWorldMatrix();
    for (const prim of node.getMesh()?.listPrimitives() ?? []) {
      const material = prim.getMaterial();
      if (!material || prim.getMode() !== Primitive.Mode.TRIANGLES || (!glass.has(material) && !solid(material))) continue;
      const tris = trianglesOf(prim, m);
      if (glass.has(material)) panes.push({ material, tris }); else bodies.push(...tris);
    }
  }
  const sums = new Map<Material, { all: number; backed: number }>();
  for (const { material, tris } of panes) {
    const widest = tris.reduce<Tri | null>((best, tri) => (best === null || tri.area > best.area ? tri : best), null);
    if (!widest) continue;
    const sides = [1, -1].map((sign) => tris.filter((tri) => sign * dot(tri.n, widest.n) >= FLAT));
    const area = Math.max(...sides.map(areaOf));
    const sum = sums.get(material) ?? { all: 0, backed: 0 };
    sum.all += area;
    sum.backed += area * Math.max(...sides.map((side) => (areaOf(side) >= area / 2 ? backedShare(side, widest.n, bodies) : 0)));
    sums.set(material, sum);
  }
  return new Set([...sums].filter(([, { all, backed }]) => all > 0 && backed / all >= BACKING_MIN_SHARE).map(([material]) => material));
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

/** The share of a pane's side with a flat face of a body within `BACKING_GAP_M` of it. */
function backedShare(side: readonly Tri[], axis: V3, bodies: readonly Tri[]): number {
  const total = areaOf(side);
  if (!(total > 0)) return 0;
  const heights = side.map((tri) => dot(tri.a, axis)), low = Math.min(...heights) - BACKING_GAP_M, high = Math.max(...heights) + BACKING_GAP_M;
  const near = bodies.filter((tri) => { const h = dot(tri.a, axis); return Math.abs(dot(tri.n, axis)) >= FLAT && h >= low - 0.01 && h <= high + 0.01; });
  let backed = 0;
  for (const tri of side) {
    const n = Math.max(1, Math.round(Math.sqrt((SAMPLES * tri.area) / total)));
    let hits = 0, all = 0;
    // The centres of the n² small triangles.
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) for (const up of j < n - i - 1 ? [1, 2] : [1]) {
      const u = (i + up / 3) / n, v = (j + up / 3) / n;
      const p: V3 = [0, 1, 2].map((k) => tri.a[k]! + u * (tri.b[k]! - tri.a[k]!) + v * (tri.c[k]! - tri.a[k]!)) as V3;
      all++;
      if (near.some((body) => covers(body, p, axis))) hits++;
    }
    backed += tri.area * (hits / all);
  }
  return backed / total;
}

/** Whether a line along `axis` through `p` meets the triangle within the gap. */
function covers(tri: Tri, p: V3, axis: V3): boolean {
  const slope = dot(tri.n, axis), t = dot(sub(tri.a, p), tri.n) / slope;
  if (Math.abs(t) > BACKING_GAP_M) return false;
  const q: V3 = [p[0] + t * axis[0], p[1] + t * axis[1], p[2] + t * axis[2]];
  const e = 1e-6 * Math.sqrt(tri.area);
  return dot(cross(sub(tri.b, tri.a), sub(q, tri.a)), tri.n) >= -e && dot(cross(sub(tri.c, tri.b), sub(q, tri.b)), tri.n) >= -e && dot(cross(sub(tri.a, tri.c), sub(q, tri.c)), tri.n) >= -e;
}
