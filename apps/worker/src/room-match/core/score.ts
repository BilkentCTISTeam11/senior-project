import { matchFrontless } from '@keyif/scene-engine';
import { deltaE2000, type Lab } from './colour.js';
import { dedupeFamilyCandidates } from './families.js';
import type { Dims } from './group.js';

/**
 * B: nearest-look scoring of catalogue products for one group (port of tools/m9-match/m9_match/trial/score.py).
 * score = weighted mean of the components that exist: category, appearance (SigLIP 2 photo cosine mapped to 0..1), material (optional),
 * colour exp(-dE2000/30), size (1 - weighted mean relative axis error / 0.5, over all members of the group).
 * `rankBy` says which size the score uses: 'raw' (scale 1, what the editor places; production) or 'scaled' (best uniform scale within +-15 %, the
 * offline trial and the golden test).
 */
export const SCALE_RANGE = 0.15;
export const SCALE_STEPS = 31;
export const AXIS_W: Dims = [1, 0.6, 1];
export const DIM_FLOOR = 0.08;
export const ERR_AT_ZERO = 0.5;
export const FIT_TOL: Dims = [0.15, 0.5, 0.15];
export const HEIGHT_STRICT = 0.25;
export const FIT_ABS = 0.04;
export const WEIGHTS_PHOTO = { category: 0.1, appearance: 0.4, material: 0.1, colour: 0.1, size: 0.3 } as const;
export const WEIGHTS_NO_PHOTO = { category: 0.15, colour: 0.25, size: 0.6 } as const;
export const APP_RANGE: Readonly<Record<string, readonly [number, number]>> = { siglip2: [0.45, 0.8], dinov2: [0.1, 0.45] };
export const COLOUR_SCALE = 30;
/** Gathered textiles: the catalogue sells fixed widths at a fixed drop, so only the width is compared and no +-15 % veto applies. */
export const FLEX_WIDTH_CATEGORIES: ReadonlySet<string> = new Set(['textiles.curtain']);

export type RankBy = 'raw' | 'scaled';
type Weights = Readonly<Partial<Record<'category' | 'appearance' | 'material' | 'colour' | 'size', number>>>;

const clip01 = (x: number) => Math.max(0, Math.min(1, x));
const round = (x: number, n: number) => { const f = 10 ** n; return Math.round(x * f) / f; };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const axisErr = (o: number, p: number) => Math.abs(o - p) / Math.max(o, p, DIM_FLOOR);
const AXIS_W_SUM = AXIS_W[0] + AXIS_W[1] + AXIS_W[2];
/**
 * M9-7b: which axes of a scanned box were measured, `[w, h, d]`. A DETECTOR box has a default depth (a flat key a default height) and an axis the
 * normaliser clamped is a bound, not a measurement; such an axis is masked out of the size error, of `fits` and of the w/d orientation choice
 * (weight 0, the other weights renormalised). Absent: every axis counts (RoomPlan and manual boxes).
 */
export type AxisMask = readonly [boolean, boolean, boolean];
/** All axes masked out: the box says nothing about its size, so the size error is 0 (it cannot rank candidates by size). */
const weightedErr = (o: Dims, p: Dims, mask?: AxisMask) => {
  if (!mask) return (AXIS_W[0] * axisErr(o[0], p[0]) + AXIS_W[1] * axisErr(o[1], p[1]) + AXIS_W[2] * axisErr(o[2], p[2])) / AXIS_W_SUM;
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < 3; i++) if (mask[i]) { sum += AXIS_W[i]! * axisErr(o[i]!, p[i]!); weight += AXIS_W[i]!; }
  return weight > 0 ? sum / weight : 0;
};
export const sizeScoreFromErr = (err: number) => clip01(1 - err / ERR_AT_ZERO);
export const fits = (o: Dims, p: Dims, mask?: AxisMask) => [0, 1, 2].every((i) => (mask && !mask[i]) || Math.abs(o[i]! - p[i]!) <= Math.max(FIT_TOL[i]! * p[i]!, FIT_ABS) + 1e-12);

export interface SizeEval {
  rawScore: number; scaledScore: number; rawErr: number; scaledErr: number; scale: number;
  swappedRaw: boolean; swappedScaled: boolean; fitsRaw: boolean; fitsScaled: boolean;
  rawP: Dims; scP: Dims; flexWidth?: boolean;
}

/** members: [w, h, d] of the group; prod: [w, h, d]. w/d may swap (not for wall things). One uniform scale for the whole group. */
export function sizeEval(members: readonly Dims[], prod: Dims, allowSwap = true, scaleRange = SCALE_RANGE, masks?: ReadonlyArray<AxisMask | undefined>): SizeEval {
  const orients: Array<[Dims, boolean]> = [[prod, false]];
  if (allowSwap && Math.abs(prod[0] - prod[2]) > 1e-6) orients.push([[prod[2], prod[1], prod[0]], true]);
  const step = (2 * scaleRange) / (SCALE_STEPS - 1);
  const scales = Array.from({ length: SCALE_STEPS }, (_, i) => (i === SCALE_STEPS - 1 ? 1 + scaleRange : 1 - scaleRange + i * step));
  const meanErr = (p: Dims, s: number) => members.reduce((a, m, i) => a + weightedErr(m, [p[0] * s, p[1] * s, p[2] * s], masks?.[i]), 0) / members.length;

  let raw: { err: number; sw: boolean; p: Dims } | undefined;
  for (const [p, sw] of orients) { const err = meanErr(p, 1); if (!raw || err < raw.err) raw = { err, sw, p }; }
  let sc: { err: number; sw: boolean; p: Dims; s: number } | undefined;
  for (const [p, sw] of orients) {
    for (const s of scales) {
      const err = meanErr(p, s);
      if (!sc || err < sc.err || (err === sc.err && Math.abs(s - 1) < Math.abs(sc.s - 1))) sc = { err, sw, p, s };
    }
  }
  const r = raw!;
  const c = sc!;
  const scP: Dims = [c.p[0] * c.s, c.p[1] * c.s, c.p[2] * c.s];
  return {
    rawScore: sizeScoreFromErr(r.err), scaledScore: sizeScoreFromErr(c.err), rawErr: r.err, scaledErr: c.err, scale: c.s,
    swappedRaw: r.sw, swappedScaled: c.sw, fitsRaw: members.every((m, i) => fits(m, r.p, masks?.[i])), fitsScaled: members.every((m, i) => fits(m, scP, masks?.[i])),
    rawP: r.p, scP,
  };
}

/** Size for FLEX_WIDTH_CATEGORIES: width error only, scale 1, always fits (the drop is the product's own). */
export function widthEval(members: readonly Dims[], prod: Dims): SizeEval {
  const err = members.reduce((a, m) => a + axisErr(m[0], prod[0]), 0) / members.length;
  const sc = sizeScoreFromErr(err);
  return { rawScore: sc, scaledScore: sc, rawErr: err, scaledErr: err, scale: 1, swappedRaw: false, swappedScaled: false, fitsRaw: true, fitsScaled: true, rawP: prod, scP: prod, flexWidth: true };
}

/** Per-member numbers using the orientation and scale the group chose. */
export function memberSize(dims: Dims, ev: SizeEval, mask?: AxisMask): { rawScore: number; scaledScore: number; deltaCm: { w: number; d: number; h: number } } {
  const p = ev.rawP;
  const delta = { w: round((p[0] - dims[0]) * 100, 1), d: round((p[2] - dims[2]) * 100, 1), h: round((p[1] - dims[1]) * 100, 1) };
  if (ev.flexWidth) { const s = sizeScoreFromErr(axisErr(dims[0], ev.scP[0])); return { rawScore: s, scaledScore: s, deltaCm: delta }; }
  return { rawScore: sizeScoreFromErr(weightedErr(dims, ev.rawP, mask)), scaledScore: sizeScoreFromErr(weightedErr(dims, ev.scP, mask)), deltaCm: delta };
}

export function colourScore(objLab: Lab, prodLab: Lab): { score: number; de: number } {
  const de = deltaE2000(objLab, prodLab);
  return { score: Math.exp(-de / COLOUR_SCALE), de };
}

export const materialOverlap = (p: readonly number[], q: readonly number[]) => p.reduce((s, v, i) => s + Math.min(v, q[i] ?? 0), 0);

export const mapCos = (model: string, c: number): number => {
  const r = APP_RANGE[model];
  if (!r) throw new Error('unknown appearance model');
  return clip01((c - r[0]) / (r[1] - r[0]));
};

/** Catalogue photo vectors of one model, per product, for a best-photo cosine. Rows must be sorted by (productId, sortOrder, imageId). */
export class Gallery {
  private constructor(
    readonly pids: string[], private readonly starts: number[], readonly imageIds: string[], private readonly matrix: Float32Array[],
  ) {}

  static fromRows(rows: ReadonlyArray<{ productId: string; imageId: string; sortOrder: number; vec: Float32Array }>): Gallery {
    const sorted = [...rows].sort((a, b) => cmp(a.productId, b.productId) || a.sortOrder - b.sortOrder || cmp(a.imageId, b.imageId));
    const pids: string[] = [];
    const starts: number[] = [];
    sorted.forEach((r, i) => { if (pids[pids.length - 1] !== r.productId) { pids.push(r.productId); starts.push(i); } });
    return new Gallery(pids, starts, sorted.map((r) => r.imageId), sorted.map((r) => r.vec));
  }

  get size(): number { return this.matrix.length; }

  /** {product id: [best cosine, image id of that photo]} */
  best(vec: Float32Array): Map<string, [number, string]> {
    const out = new Map<string, [number, string]>();
    for (let p = 0; p < this.pids.length; p++) {
      const a = this.starts[p]!;
      const b = p + 1 < this.starts.length ? this.starts[p + 1]! : this.matrix.length;
      let bi = a;
      let bs = -Infinity;
      for (let i = a; i < b; i++) {
        const row = this.matrix[i]!;
        let s = 0;
        for (let k = 0; k < vec.length; k++) s += row[k]! * vec[k]!;
        if (s > bs) { bs = s; bi = i; }
      }
      out.set(this.pids[p]!, [bs, this.imageIds[bi]!]);
    }
    return out;
  }
}

export type AppSims = Record<string, Map<string, [number, string]>>;

/** For each model: product -> [mean over the members of their best-photo cosine, image of the best member]. A product must be present for every member. */
export function appearanceSims(galleries: Readonly<Record<string, Gallery>>, memberVecs: ReadonlyArray<Readonly<Record<string, Float32Array>>>): AppSims {
  const out: AppSims = {};
  for (const [model, gal] of Object.entries(galleries)) {
    const perMember = memberVecs.filter((v) => v[model]).map((v) => gal.best(v[model]!));
    if (!perMember.length) continue;
    const m = new Map<string, [number, string]>();
    for (const pid of perMember[0]!.keys()) {
      if (!perMember.every((pm) => pm.has(pid))) continue;
      const hits = perMember.map((pm) => pm.get(pid)!);
      let bestHit = hits[0]!;
      for (const h of hits) if (h[0] > bestHit[0]) bestHit = h;
      m.set(pid, [hits.reduce((s, h) => s + h[0], 0) / hits.length, bestHit[1]]);
    }
    out[model] = m;
  }
  return out;
}

export interface Product {
  productId: string;
  slug: string;
  familyId: string | null;
  dims: Dims;
  anchor: string;
  /** False when the measured GLB bounds disagree with the product's size (the reference excludes such products). */
  boundsOk: boolean;
  /** S6: `dims` are the validated GLB's measured bounds because the declared size disagreed with them by more than 5 % (catalogue.ts). */
  dimsFromGlb?: boolean;
}

export interface GroupCtx {
  category: string;
  memberDims: readonly Dims[];
  /** M9-7b: the measured axes of each member (parallel to `memberDims`); ignored for the width-only (FLEX) categories. */
  memberMasks?: ReadonlyArray<AxisMask | undefined>;
  compat: Readonly<Record<string, number>>;
  wallType: boolean;
  /** Every member box hangs from the ceiling (M9-7a S5: such a box is front-less whatever the product is). */
  ceiling?: boolean;
  /** At least one member has a photo vector. */
  hasMemberPhoto: boolean;
  colourLab: Lab | null;
}

export interface Components {
  category: number; appearance: number | null; appearanceCos: Record<string, number>; material: number | null; colour: number | null; colourDE: number | null;
  sizeRaw: number; sizeScaled: number; scale: number; swapped: boolean; fitsRaw: boolean; fitsScaled: boolean; heightOff: boolean;
}

export interface Candidate {
  productId: string; familyId: string | null; slug: string; sizeM: Dims; anchor: string; imageId: string | null;
  components: Components;
  /** The ranking score (by `rankBy`), rounded to 4 decimals like the reference. */
  score: number; scoreRaw: number; scoreScaled: number; scoreTinted: number;
  /** False when appearance did not take part for this product (no vector, `missingVector: 'size-only'`). */
  scoredWithPhoto: boolean;
  /** S6: the product's size is its GLB's measured bounds (the declared size disagreed). */
  dimsFromGlb?: true;
  ev: SizeEval;
}

/**
 * Which products may be scored turned 90 degrees (w and d swapped). 'frontless' (production, M9-7a S5): only a front-less product, i.e. the ones the editor
 * places in the orientation the matcher scored (a coffee table, a rug, a ceiling light ...); a fronted product (a fridge, a chair) is scored the way it is
 * placed, so its score, size delta and `fits` describe what the user gets. 'all': every non-wall product, the offline reference's behaviour (the golden
 * replay of the trial `plan.json` only).
 */
export type SwapPolicy = 'frontless' | 'all';

/** The one place that decides whether a product may be swapped for a group; shares `matchFrontless` with the editor's `matchYawClass` (parity test). */
export function swapAllowed(ctx: Pick<GroupCtx, 'category' | 'wallType' | 'ceiling'>, product: Pick<Product, 'slug' | 'dims'>, policy: SwapPolicy = 'frontless'): boolean {
  if (ctx.wallType) return false;
  return policy === 'all' || matchFrontless({ captureKey: ctx.category, boxAnchor: ctx.ceiling ? 'CEILING' : 'FLOOR', categorySlug: product.slug, height: product.dims[1] });
}

export interface RankStats {
  candidates: number; excluded: { noCompat: number; bounds: number; badDims: number }; familyHidden: number; weights: 'photo' | 'no-photo';
}

export interface RankOptions {
  top?: number;
  rankBy?: RankBy;
  /** 'score' (default): best score first. 'size': nearest size first (the owner's Q2a: below the bar the nearest-size product is offered). */
  sortBy?: 'score' | 'size';
  /**
   * A product with no catalogue vector while the group has photos. 'zero' (the reference): appearance scores 0, so it cannot win on look. 'size-only'
   * (production): it is scored without appearance (category, colour, size) and flagged `scoredWithPhoto: false`, so that products whose photos the licence
   * decision does not allow to be embedded (vendor uploads, swatch sources) are not buried behind products that have vectors; the caller holds such a
   * candidate to the size-only threshold.
   */
  missingVector?: 'zero' | 'size-only';
  /** Among candidates of the same score, the one whose colour is nearer the group's colour (dE2000) comes first, before the size error; a product without colour comes after one with. */
  tieColour?: boolean;
  productColours: ReadonlyMap<string, Lab>;
  /** See `SwapPolicy`. Default 'frontless'. */
  swap?: SwapPolicy;
  /**
   * Zero-shot material overlap of the group with a product, 0..1 (reference: SigLIP 2 text tower). Not provided in production (no text tower
   * ships): the weight is then dropped and the other weights renormalise, as the reference does for any missing component.
   */
  material?: (productId: string) => number | null;
  appSims: AppSims;
}

export function rankGroup(ctx: GroupCtx, products: readonly Product[], opts: RankOptions): { top: Candidate[]; stats: RankStats } {
  const top = opts.top ?? 3;
  const rankBy = opts.rankBy ?? 'raw';
  const appSims = opts.appSims;
  // Photos but no catalogue gallery (no model has stored vectors): appearance cannot be scored, so the no-photo weights apply instead of a 0.
  const hasPhoto = ctx.hasMemberPhoto && Object.keys(appSims).length > 0;
  const excluded = { noCompat: 0, bounds: 0, badDims: 0 };
  const rows: Candidate[] = [];
  for (const p of products) {
    const c = Object.hasOwn(ctx.compat, p.slug) ? ctx.compat[p.slug]! : 0;
    if (c <= 0) { excluded.noCompat++; continue; }
    if (!p.boundsOk) { excluded.bounds++; continue; }
    if (Math.min(...p.dims) <= 0) { excluded.badDims++; continue; }
    const ev = FLEX_WIDTH_CATEGORIES.has(ctx.category) ? widthEval(ctx.memberDims, p.dims) : sizeEval(ctx.memberDims, p.dims, swapAllowed(ctx, p, opts.swap), undefined, ctx.memberMasks);
    const noVector = hasPhoto && opts.missingVector === 'size-only' && !Object.values(appSims).some((m) => m.has(p.productId));
    const withPhoto = hasPhoto && !noVector;
    const pw: Weights = withPhoto ? WEIGHTS_PHOTO : WEIGHTS_NO_PHOTO;
    const comp: Record<string, number | null> = { category: c, size: ev.scaledScore };
    const appCos: Record<string, number> = {};
    let thumb: string | null = null;
    if (withPhoto) {
      const mapped: number[] = [];
      for (const [model, sims] of Object.entries(appSims)) {
        const hit = sims.get(p.productId);
        if (hit) { appCos[model] = round(hit[0], 4); mapped.push(mapCos(model, hit[0])); thumb ??= hit[1]; }
        else mapped.push(0); // no embedding for this product: it cannot win on look
      }
      comp.appearance = mapped.length ? mapped.reduce((a, b) => a + b, 0) / mapped.length : 0;
      comp.material = opts.material?.(p.productId) ?? null;
    }
    const dc = opts.productColours.get(p.productId);
    let de: number | null = null;
    if (ctx.colourLab && dc) { const cs = colourScore(ctx.colourLab, dc); comp.colour = cs.score; de = cs.de; } else comp.colour = null;

    const total = (size: number, colourOverride?: number): number => {
      const vals: Record<string, number | null | undefined> = { ...comp, size };
      if (colourOverride !== undefined && vals.colour !== null && vals.colour !== undefined) vals.colour = colourOverride;
      let num = 0;
      let den = 0;
      for (const [k, w] of Object.entries(pw) as Array<[string, number]>) {
        const v = vals[k];
        if (v === null || v === undefined) continue;
        num += v * w;
        den += w;
      }
      return num / den;
    };
    const scoreScaled = round(total(ev.scaledScore), 4);
    const scoreRaw = round(total(ev.rawScore), 4);
    const hp = rankBy === 'raw' ? ev.rawP : ev.scP; // the product as it would be placed in this mode
    const heightOff = ev.flexWidth ? false : ctx.memberDims.some((m, i) => ctx.memberMasks?.[i]?.[1] !== false && Math.abs(m[1] - hp[1]) > Math.max(HEIGHT_STRICT * hp[1], FIT_ABS));
    rows.push({
      productId: p.productId, familyId: p.familyId, slug: p.slug, sizeM: [round(p.dims[0], 3), round(p.dims[1], 3), round(p.dims[2], 3)], anchor: p.anchor, imageId: thumb,
      components: {
        category: round(c, 3), appearance: comp.appearance === undefined ? null : round(comp.appearance as number, 4), appearanceCos: appCos,
        material: comp.material === undefined || comp.material === null ? null : round(comp.material, 4),
        colour: comp.colour === null ? null : round(comp.colour, 4), colourDE: de === null ? null : round(de, 2),
        sizeRaw: round(ev.rawScore, 4), sizeScaled: round(ev.scaledScore, 4), scale: round(ev.scale, 4), swapped: rankBy === 'raw' ? ev.swappedRaw : ev.swappedScaled,
        fitsRaw: ev.fitsRaw, fitsScaled: ev.fitsScaled, heightOff,
      },
      score: rankBy === 'raw' ? scoreRaw : scoreScaled, scoreRaw, scoreScaled, scoreTinted: round(total(ev.scaledScore, 1), 4), scoredWithPhoto: withPhoto, ...(p.dimsFromGlb ? { dimsFromGlb: true as const } : {}), ev,
    });
  }
  const errOf = (r: Candidate) => (rankBy === 'raw' ? r.ev.rawErr : r.ev.scaledErr);
  if (opts.sortBy === 'size') rows.sort((a, b) => errOf(a) - errOf(b) || b.score - a.score || cmp(a.productId, b.productId));
  else if (opts.tieColour) {
    const de = (r: Candidate) => r.components.colourDE ?? Infinity; // Infinity - Infinity is NaN: compare explicitly
    const byColour = (a: Candidate, b: Candidate) => (de(a) === de(b) ? 0 : de(a) < de(b) ? -1 : 1);
    rows.sort((a, b) => b.score - a.score || byColour(a, b) || errOf(a) - errOf(b) || cmp(a.productId, b.productId));
  } else rows.sort((a, b) => b.score - a.score || errOf(a) - errOf(b) || cmp(a.productId, b.productId));
  const { kept, hidden } = dedupeFamilyCandidates(rows.slice(0, top * 30));
  return { top: kept.slice(0, top), stats: { candidates: rows.length, excluded, familyHidden: hidden, weights: hasPhoto ? 'photo' : 'no-photo' } };
}
