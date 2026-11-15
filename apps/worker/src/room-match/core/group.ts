import { deltaE2000, safeHexToLab } from './colour.js';

/**
 * C: duplicate grouping (port of tools/m9-match/m9_match/trial/group.py). One catalogue choice per group, applied to every member.
 * Two objects link when they have the same category, every box axis agrees within SIZE_TOL (the w/d swap is allowed), their colours (when both
 * exist) are within COLOUR_DE and, when BOTH have a photo vector, the cosine is at least TAU. A member without a vector joins by category and
 * size (and colour) only and is listed as `inherited`. Groups are complete-linkage (every pair must link), built greedily from the largest
 * object down, so chains cannot drift.
 */
export const SIZE_TOL = 0.1;
export const SIZE_FLOOR_M = 0.04;
export const COLOUR_DE = 25;
export const TAU = 0.8;

export type Dims = readonly [number, number, number]; // w, h, d

export interface GItem {
  id: string;
  category: string;
  dims: Dims;
  colorHex?: string | null;
  /** L2-normalised photo vector of the object (SigLIP 2). Absent without crops. */
  vec?: Float32Array;
  /** True when the object has a photo vector even if `vec` itself is not held here (a golden replay injects the cosines). */
  hasVec?: boolean;
  /** M9-7b: never linked to another item: a LOW-quality box must not shape a group, and a curtain run is one item. */
  solo?: boolean;
}

export type Similarity = (a: GItem, b: GItem) => number | null;

const axis = (a: number, b: number, tol: number, floor: number) => Math.abs(a - b) <= Math.max(tol * Math.max(a, b), floor) + 1e-12;

export function sizeSimilar(a: Dims, b: Dims, tol = SIZE_TOL, floor = SIZE_FLOOR_M): boolean {
  const [aw, ah, ad] = a;
  const [bw, bh, bd] = b;
  if (!axis(ah, bh, tol, floor)) return false;
  return (axis(aw, bw, tol, floor) && axis(ad, bd, tol, floor)) || (axis(aw, bd, tol, floor) && axis(ad, bw, tol, floor));
}

const hasVector = (i: GItem) => i.hasVec === true || i.vec !== undefined;

function relMean(x: Dims, y: Dims): number {
  let s = 0;
  for (let i = 0; i < 3; i++) s += Math.abs(x[i]! - y[i]!) / Math.max(x[i]!, y[i]!, 1e-6);
  return s / 3;
}
/** Mean relative axis difference, using the better of the direct and the w/d-swapped orientation. */
export const sizeDist = (a: Dims, b: Dims): number => Math.min(relMean(a, b), relMean(a, [b[2], b[1], b[0]]));

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export const embeddingSimilarity: Similarity = (a, b) => (a.vec && b.vec ? dot(a.vec, b.vec) : null);

export interface Link { ok: boolean; why: 'category' | 'size' | 'colour' | 'size-only' | 'size+embedding' | 'embedding'; sim: number | null }

export function link(a: GItem, b: GItem, opts: { tau?: number; tol?: number; similarity?: Similarity } = {}): Link {
  const tau = opts.tau ?? TAU;
  if (a.category !== b.category) return { ok: false, why: 'category', sim: null };
  if (a.solo || b.solo) return { ok: false, why: 'size', sim: null };
  if (!sizeSimilar(a.dims, b.dims, opts.tol ?? SIZE_TOL)) return { ok: false, why: 'size', sim: null };
  const la = safeHexToLab(a.colorHex);
  const lb = safeHexToLab(b.colorHex);
  if (la && lb && deltaE2000(la, lb) > COLOUR_DE) return { ok: false, why: 'colour', sim: null };
  const sim = (opts.similarity ?? embeddingSimilarity)(a, b);
  if (sim === null) return { ok: true, why: 'size-only', sim: null };
  return { ok: sim >= tau, why: sim >= tau ? 'size+embedding' : 'embedding', sim };
}

export interface Group {
  id: string;
  category: string;
  members: string[];
  basis: 'single' | 'size+embedding' | 'size-only' | 'mixed';
  inherited: string[];
  minSim: number | null;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const round4 = (x: number) => Math.round(x * 1e4) / 1e4;
const volume = (d: Dims) => d[0] * d[1] * d[2];

export function groupItems(items: readonly GItem[], opts: { tau?: number; tol?: number; similarity?: Similarity } = {}): Group[] {
  const order = [...items].sort((x, y) => cmp(x.category, y.category) || volume(y.dims) - volume(x.dims) || cmp(x.id, y.id));
  const groups: GItem[][] = [];
  for (const it of order) {
    let best: GItem[] | undefined;
    let bestKey: [number, number, number] | undefined;
    groups.forEach((g, n) => {
      if (g[0]!.category !== it.category) return;
      const links = g.map((m) => link(it, m, opts));
      if (!links.every((l) => l.ok)) return;
      const sims = links.map((l) => l.sim).filter((s): s is number => s !== null);
      const dist = round4(g.reduce((s, m) => s + sizeDist(it.dims, m.dims), 0) / g.length);
      const key: [number, number, number] = [dist, -(sims.length ? sims.reduce((s, v) => s + v, 0) / sims.length : 0), n];
      if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])))) {
        best = g;
        bestKey = key;
      }
    });
    if (best) best.push(it);
    else groups.push([it]);
  }
  const minId = (g: GItem[]) => g.reduce((m, x) => (x.id < m ? x.id : m), g[0]!.id);
  const out: Group[] = [...groups]
    .sort((g, h) => cmp(g[0]!.category, h[0]!.category) || h.length - g.length || cmp(minId(g), minId(h)))
    .map((g) => {
      const pairs: Link[] = [];
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) pairs.push(link(g[i]!, g[j]!, opts));
      const sims = pairs.map((p) => p.sim).filter((s): s is number => s !== null);
      const withVec = g.filter(hasVector);
      return {
        id: '',
        category: g[0]!.category,
        members: g.map((m) => m.id).sort(cmp),
        basis: g.length === 1 ? 'single' : sims.length && sims.length === pairs.length ? 'size+embedding' : !sims.length ? 'size-only' : 'mixed',
        inherited: withVec.length ? g.filter((m) => !hasVector(m)).map((m) => m.id).sort(cmp) : [],
        minSim: sims.length ? Math.min(...sims) : null,
      } satisfies Group;
    });
  out.forEach((g, n) => { g.id = `G${String(n + 1).padStart(2, '0')}`; });
  return out;
}
