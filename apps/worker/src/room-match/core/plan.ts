import type { Lab } from './colour.js';
import { safeHexToLab } from './colour.js';
import type { DetectedReason } from '@keyif/scene-engine';
import { curtainRuns, runPlace, type RunBox } from './curtains.js';
import { groupItems, TAU, type Dims, type GItem, type Group, type Similarity } from './group.js';
import type { MatchObject } from './objects.js';
import { compatFor, dimsOf } from './objects.js';
import { FLEX_WIDTH_CATEGORIES, rankGroup, type AppSims, type Candidate, type Product, type RankBy, type RankStats, type SwapPolicy } from './score.js';

export const DEFAULT_THRESHOLD = 0.6;
/** A group with no photo must beat the threshold by this much. */
export const SIZE_ONLY_EXTRA = 0.1;
/** Owner answer Q2a offers the nearest-size product below the bar; it must still be close enough in size to be worth showing (raw size score floor). */
export const APPROX_MIN_SIZE = 0.5;

export type Decision = 'benzer' | 'keep-box';

export interface PlanGroup {
  id: string;
  category: string;
  memberIds: string[];
  basis: Group['basis'];
  inherited: string[];
  minSim: number | null;
  hasPhoto: boolean;
  scoredWithPhoto: boolean;
  colourSource: 'RoomPlan colorHex' | 'crop' | null;
  decision: Decision;
  /** The nearest product kept although the score or the fit is below the bar (owner answer Q2a: shown as "yaklasik"). */
  approximate: boolean;
  reason: string;
  thresholdUsed: number;
  compat: Record<string, number>;
  stats: RankStats;
  candidates: Candidate[];
  /** Merged curtain runs: leader id -> place. `merged` maps a member to its leader. */
  places: Map<string, { x: number; z: number; width: number; members: string[] }>;
  merged: Map<string, string>;
  /** The dims the group was scored with (curtain runs replace their members' dims). */
  scoredDims: Dims[];
  /** M9-7b: the group is one LOW-quality detector box; these are its hint reasons (first = the one shown). */
  low?: DetectedReason[];
}

export interface PlanDeps {
  products: readonly Product[];
  childrenOf?: ReadonlyMap<string, readonly string[]>;
  productColours: ReadonlyMap<string, Lab>;
  /** Material overlap of a group's members with a product (optional, see `RankOptions.material`). */
  materialFor?: (memberIds: readonly string[], productId: string) => number | null;
  /** Photo vectors per object (SigLIP 2). */
  objVecs?: ReadonlyMap<string, Float32Array>;
  /** True for an object with a photo even when no vector is held here (a golden replay). Default: objVecs has it. */
  hasPhoto?: (id: string) => boolean;
  /** The crop colour of an object (used only when no member has a colorHex). */
  cropLab?: ReadonlyMap<string, Lab>;
  /** Appearance cosines of the group's members against the catalogue. Default: none (the no-photo weights apply). */
  appearance?: (memberIds: readonly string[], category: string) => AppSims;
  similarity?: Similarity;
  threshold?: number;
  tau?: number;
  rankBy?: RankBy;
  top?: number;
  /** See `RankOptions.missingVector`. */
  missingVector?: 'zero' | 'size-only';
  /** See `SwapPolicy`. Default 'frontless'; only the golden replay of the offline reference passes 'all'. */
  swap?: SwapPolicy;
  /**
   * M9-7b: curtain runs built before grouping, by leader id (an opening's bound curtains, `detectedOpeningRuns`). The leader's own dims are already the
   * run's; it is grouped alone and gets this `place` (a single bound curtain too). Its members are not in the plan.
   */
  fixedRuns?: ReadonlyMap<string, { x: number; z: number; width: number; members: string[] }>;
  /** Replaces the curtain runs' dims (a golden replay has no wall geometry). */
  runDims?: (memberIds: readonly string[]) => readonly Dims[] | undefined;
  /** Yield to the event loop between groups (a CPU-bound pass must not hold the 120 s queue lock). */
  yieldFn?: () => Promise<void>;
  /** Order candidates of equal score by colour distance to the group's colour first (ROOM_MATCH_SIZE_AUTO_AMBIGUOUS). */
  tieColour?: boolean;
  /** Products of one catalogue family, for the curtain inheritance. */
  familyProducts?: (familyId: string | null, productId: string) => readonly Product[];
}

/** A curtain group that stays a box because nothing was photographed (the SIZE pass): LOW does not turn it into a suggestion. */
const flexNoPhoto = (flex: ReadonlySet<string>, cat: string, hasPhoto: boolean, inheritedFrom: string | null) => flex.has(cat) && !hasPhoto && !inheritedFrom;

const meanLab = (labs: readonly Lab[]): Lab | null =>
  labs.length ? [0, 1, 2].map((i) => labs.reduce((s, l) => s + l[i]!, 0) / labs.length) as unknown as Lab : null;

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2; };
export const groupSizeM = (dims: readonly Dims[]): Dims => [median(dims.map((d) => d[0])), median(dims.map((d) => d[1])), median(dims.map((d) => d[2]))];

/**
 * Group duplicates (C), rank catalogue candidates per group (B) and decide (port of plan.py `build_plan`, without the owner-label paths).
 * `decision` is `benzer` when the best candidate passes the threshold and fits; otherwise `keep-box`, with the reason. The caller turns it into tiers.
 */
export async function buildPlan(objs: readonly MatchObject[], deps: PlanDeps): Promise<PlanGroup[]> {
  const threshold = deps.threshold ?? DEFAULT_THRESHOLD;
  const rankBy = deps.rankBy ?? 'raw';
  const byId = new Map(objs.map((o) => [o.id, o]));
  const replaceable = objs.filter((o) => o.replaceable);
  const hasPhotoOf = (id: string) => deps.hasPhoto?.(id) ?? deps.objVecs?.has(id) ?? false;
  const gitems: GItem[] = replaceable.map((o) => ({ id: o.id, category: o.category, dims: dimsOf(o), colorHex: o.colorHex, vec: deps.objVecs?.get(o.id), hasVec: hasPhotoOf(o.id), ...(o.hint?.hintQuality === 'LOW' || deps.fixedRuns?.has(o.id) ? { solo: true } : {}) }));
  const groups = groupItems(gitems, { tau: deps.tau ?? TAU, similarity: deps.similarity });

  // Curtains in one room are usually one kind: photographed curtain groups go first, and a curtain group without a photo takes the family of
  // the best photographed one (its nearest width). Without a photographed curtain the box stays.
  const flex = FLEX_WIDTH_CATEGORIES;
  const ordered = [...groups].sort((a, b) => Number(!(flex.has(a.category) && a.members.some(hasPhotoOf))) - Number(!(flex.has(b.category) && b.members.some(hasPhotoOf))));
  const roomFlex = new Map<string, { group: string; familyId: string | null; productId: string; score: number }>();
  const out: PlanGroup[] = [];

  for (const g of ordered) {
    if (deps.yieldFn) await deps.yieldFn();
    const members = g.members.map((m) => byId.get(m)!);
    const cat = g.category;
    const compat = compatFor(cat, deps.childrenOf);
    const labsHex = members.map((m) => safeHexToLab(m.colorHex)).filter((l): l is Lab => l !== null);
    let labs = labsHex;
    let colourSource: PlanGroup['colourSource'] = labsHex.length ? 'RoomPlan colorHex' : null;
    if (!labs.length) {
      labs = members.map((m) => deps.cropLab?.get(m.id)).filter((l): l is Lab => !!l);
      colourSource = labs.length ? 'crop' : null;
    }
    const places = new Map<string, { x: number; z: number; width: number; members: string[] }>();
    const merged = new Map<string, string>();
    let dims: Dims[] = members.map(dimsOf);
    const forced = flex.has(cat) ? deps.runDims?.(g.members) : undefined;
    if (forced) dims = [...forced];
    else if (flex.has(cat) && members.length > 1) {
      dims = [];
      for (const run of curtainRuns<RunBox & MatchObject>(members as Array<RunBox & MatchObject>)) {
        const pl = runPlace(run);
        dims.push([pl.width, Math.max(...run.map((o) => o.h)), Math.max(...run.map((o) => o.d))]);
        if (run.length > 1) {
          places.set(run[0]!.id, { ...pl, members: run.map((o) => o.id) });
          for (const o of run.slice(1)) merged.set(o.id, run[0]!.id);
        }
      }
    }
    const fixed = members.length === 1 ? deps.fixedRuns?.get(members[0]!.id) : undefined;
    if (fixed) places.set(members[0]!.id, { ...fixed, members: [...fixed.members] });
    const ctx = {
      category: cat, memberDims: dims, ...(flex.has(cat) ? {} : { memberMasks: members.map((m) => m.axisMask) }), compat, wallType: members[0]!.wallType, ceiling: members.every((m) => m.anchor === 'CEILING'), hasMemberPhoto: members.some((m) => hasPhotoOf(m.id)),
      colourLab: meanLab(labs),
    };
    const rankOpts = { rankBy, top: deps.top, missingVector: deps.missingVector, tieColour: deps.tieColour, ...(deps.swap ? { swap: deps.swap } : {}), productColours: deps.productColours, material: deps.materialFor ? (pid: string) => deps.materialFor!(g.members, pid) : undefined };
    const appSims = deps.appearance?.(g.members, cat) ?? {};
    let { top, stats } = rankGroup(ctx, deps.products, { ...rankOpts, appSims });
    const hasPhoto = stats.weights === 'photo';
    // A candidate scored without appearance (no vector: not embeddable under the licence decision) must beat the size-only bar, like a group without photo.
    const bestPhoto = top[0]?.scoredWithPhoto ?? hasPhoto;
    const thr = hasPhoto && bestPhoto ? threshold : threshold + SIZE_ONLY_EXTRA;
    let best: Candidate | undefined = top[0];
    let inheritedFrom: string | null = null;
    if (flex.has(cat) && !hasPhoto && roomFlex.has(cat)) {
      const src = roomFlex.get(cat)!;
      const fam = deps.familyProducts?.(src.familyId, src.productId) ?? deps.products.filter((p) => (src.familyId ? p.familyId === src.familyId : p.productId === src.productId));
      ({ top, stats } = rankGroup(ctx, fam, { ...rankOpts, appSims }));
      best = top[0];
      inheritedFrom = src.group;
    }
    const fitsOk = (c: Candidate) => (rankBy === 'raw' ? c.components.fitsRaw : c.components.fitsScaled);
    let decision: Decision;
    let reason = '';
    let approximate = false;
    if (inheritedFrom && best) { decision = 'benzer'; reason = `curtain family taken from photographed group ${inheritedFrom}`; }
    else if (inheritedFrom) { decision = 'keep-box'; reason = `curtain family of ${inheritedFrom} has no usable product`; }
    else if (flex.has(cat) && !hasPhoto) { decision = 'keep-box'; reason = 'no photo and no photographed curtain in this room to copy'; }
    else if (!best) { decision = 'keep-box'; reason = 'no compatible catalogue product with a GLB' + (Object.keys(compat).length ? '' : ' (category has no catalogue mapping)'); }
    else if (best.score < thr) { decision = 'keep-box'; reason = `best score ${best.score.toFixed(2)} < threshold ${thr.toFixed(2)}` + (hasPhoto ? '' : ' (size-only: no photo)'); approximate = true; }
    else if (!fitsOk(best)) { decision = 'keep-box'; reason = rankBy === 'raw' ? 'size does not fit at the scanned size' : 'size does not fit even with a +-15 % scale'; approximate = true; }
    else decision = 'benzer';
    // M9-7b: a LOW-quality detector box (a fragment, a clamped size, a level edge, no window, ...) is never a confident match: its group's own best candidates
    // are offered as "yaklasik" with NO re-rank by size (a clamped AC's nearest size is the smallest AC), or the box stays when there is none. A box that stays
    // for another reason (a curtain without a photographed curtain, no product) is left as it is.
    const low = members.length === 1 && members[0]!.hint?.hintQuality === 'LOW' ? members[0]!.hint.reasons : undefined;
    if (low && !flexNoPhoto(flex, cat, hasPhoto, inheritedFrom) && top.length) {
      decision = 'keep-box'; approximate = true; reason = `low quality: ${low.join(', ')}`;
    }
    if (approximate && rankBy === 'raw' && !low) {
      // Q2a: below the bar the product offered is the nearest in size (not the best look), and only when its size is close enough to show.
      const near = rankGroup(ctx, deps.products, { ...rankOpts, appSims, sortBy: 'size' }).top.filter((c) => c.components.sizeRaw >= APPROX_MIN_SIZE);
      if (near.length) top = near;
      else { approximate = false; top = []; reason += '; no product close in size'; }
    }
    if (flex.has(cat) && hasPhoto && decision === 'benzer' && best) {
      const prev = roomFlex.get(cat);
      if (!prev || best.score > prev.score) roomFlex.set(cat, { group: g.id, familyId: best.familyId, productId: best.productId, score: best.score });
    }
    out.push({
      id: g.id, category: cat, memberIds: g.members, basis: g.basis, inherited: g.inherited, minSim: g.minSim, hasPhoto: ctx.hasMemberPhoto, scoredWithPhoto: hasPhoto,
      colourSource, decision, approximate, reason, thresholdUsed: Math.round(thr * 1000) / 1000, compat, stats, candidates: top, places, merged, scoredDims: dims, ...(low ? { low: [...low] } : {}),
    });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
