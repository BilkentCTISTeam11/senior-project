import { LANE_CANDIDATE_CLASSES, LANE_CARRIER_CATEGORIES, LANE_CLASS_KEYS, matchCategoryForCaptureKey, type DetectionSummary, type RoomDocument } from '@keyif/scene-schema';
import { APPROX_MIN_SIZE } from './plan.js';
import { axisErr, FIT_ABS, FIT_TOL, sizeScoreFromErr, type Product } from './score.js';

/**
 * M9-4 P3 (spec docs/tasks/mobile/M9-4-P3-surface-lights-spec.md section 3): what the matcher proposes for the small items the phone saw on tables
 * and shelves (cushions, lamps, decoration, small appliances, microwaves). Pure: it reads the stored detection summary, the room document and the
 * catalogue pool and writes nothing. Lane items have a footprint (width, depth) and nothing else (no height, photo or colour), so candidates are
 * ranked on size alone and are `approximate` by construction: nothing here is ever applied automatically.
 *
 * Overlap with detector objects (review NIT 9, spec L3): a lane cluster never becomes a `capturedObjects` entry. The phone fuses and marks only
 * wall, floor and ceiling anchored detections; SURFACE-first classes (lamps, cushions, decoration, small appliances) are logged and sent through
 * this lane only (docs/tasks/mobile/M9-1f-surface-suggestions-b2.md section 1; `det:<clusterId>` is the id of a phone-only crop row, not an
 * object). So a lane `table_lamp` item and a DETECTOR `lighting.table_lamp` object cannot describe one lamp through two paths, and the sheet shows
 * one row per lamp. Should B2 ever promote a lane cluster to an object, this lane must skip that cluster.
 */
export const MAX_SURFACE_PROPOSALS = 30;
export const MAX_SURFACE_CANDIDATES = 3;
/** Products a lane item can stand for sit on a surface or the floor (a wall or ceiling product is never a table-top guest). */
export const SURFACE_GUEST_ANCHORS: readonly string[] = ['SURFACE', 'FLOOR'];

export interface SurfaceCandidate {
  productId: string;
  /** Size score in 0..1 (rounded to 4 decimals) over the two footprint axes, in the better of the two orientations. */
  score: number;
  /** Product minus detected item, in cm (one decimal), in the orientation the score chose. */
  sizeDeltaCm: { w: number; d: number };
  fits: boolean;
  approximate: true;
}

/** `NO_PRODUCT` covers both an empty pool and a pool with nothing within the size floor; the web text ("no product matches this size") says both. */
export type SurfaceReasonCode = 'SIZE_ONLY' | 'NO_PRODUCT';

export interface SurfaceProposal {
  /** The decision id: `s-` + the item id (38 characters). */
  key: string;
  itemId: string;
  cls: string;
  /** The capture key of the class (`textiles.cushion`, ...). */
  captureKey: string;
  /** The catalogue slug the candidates were drawn from; null when the key has no slug. */
  slug: string | null;
  /** Only when the carrier still exists in the room as a visible object of an allowed kind. */
  carrierId?: string;
  /** The carrier's RoomPlan category (`sofa`, `table`, ...): the web words "kanepenin ustunde" from it. */
  carrierCategory?: string;
  /** Offset in the carrier's frame, metres (only with `carrierId`). */
  local?: [number, number];
  /** Detected footprint, width x depth in cm (one decimal). */
  sizeCm: [number, number];
  candidates: SurfaceCandidate[];
  approximate?: true;
  reasonCode: SurfaceReasonCode;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Bedding leaves under `dekorasyon` (cv2.2.2 tree, migration 20261110120100): a size-only score cannot tell a 20 x 20 cm decoration from a pillow or a
 * blanket, so the decoration pool never contains them (cushions have their own lane class; the rest are dressed-bed guests, not table-top items).
 */
export const BEDDING_LEAF_SLUGS: readonly string[] = Object.freeze(['kirlent', 'yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye']);

const subtreeOf = (root: string, childrenOf: ReadonlyMap<string, readonly string[]>): Set<string> => {
  const out = new Set<string>();
  const queue = [root];
  while (queue.length) {
    const s = queue.pop()!;
    if (out.has(s)) continue;
    out.add(s);
    for (const child of childrenOf.get(s) ?? []) queue.push(child);
  }
  return out;
};

/**
 * The slug and every descendant slug of a lane class (`childrenOf`: parent slug -> child slugs). Empty when the key has no slug. The subtrees of the OTHER
 * lane classes' slugs and of the bedding leaves are subtracted (`decor` sits above `kirlent` and the bedding leaves, so a decoration item would otherwise get
 * cushions and duvets as candidates); a subtree that contains the class's own slug is never subtracted.
 */
export function laneSlugs(captureKey: string, childrenOf: ReadonlyMap<string, readonly string[]>): { slug: string | null; slugs: Set<string> } {
  const slug = matchCategoryForCaptureKey(captureKey) ?? null;
  if (!slug) return { slug, slugs: new Set() };
  const slugs = subtreeOf(slug, childrenOf);
  const others = new Set<string>(BEDDING_LEAF_SLUGS);
  for (const key of Object.values(LANE_CLASS_KEYS)) {
    const other = matchCategoryForCaptureKey(key);
    if (other) others.add(other);
  }
  for (const other of others) {
    if (other === slug) continue;
    const excluded = subtreeOf(other, childrenOf);
    if (excluded.has(slug)) continue;
    for (const s of excluded) slugs.delete(s);
  }
  return { slug, slugs };
}

/** The candidate classes that have items (count-only rows need no products). */
export const candidateRows = (summary: DetectionSummary) => summary.lane.filter((r) => LANE_CANDIDATE_CLASSES.includes(r.cls) && r.items.length > 0);

/**
 * Size-only candidates for one footprint [w, d] (metres): the error is the worse of the two axes, in the better of the two orientations (the
 * unswapped one wins a tie); `fits` uses the width and depth tolerances of the plan on those two axes only. The floor is the plan's `APPROX_MIN_SIZE`.
 */
export function sizeCandidates(item: readonly [number, number], pool: readonly Product[]): SurfaceCandidate[] {
  const [w, d] = item;
  const out: SurfaceCandidate[] = [];
  for (const p of pool) {
    const [pw, , pd] = p.dims;
    const plain = Math.max(axisErr(w, pw), axisErr(d, pd));
    const swapped = Math.max(axisErr(w, pd), axisErr(d, pw));
    const swap = swapped < plain;
    const [aw, ad] = swap ? [pd, pw] : [pw, pd];
    const score = r4(sizeScoreFromErr(swap ? swapped : plain));
    if (score < APPROX_MIN_SIZE) continue;
    const fits = Math.abs(w - aw) <= Math.max(FIT_TOL[0] * aw, FIT_ABS) + 1e-12 && Math.abs(d - ad) <= Math.max(FIT_TOL[2] * ad, FIT_ABS) + 1e-12;
    out.push({ productId: p.productId, score, sizeDeltaCm: { w: r1((aw - w) * 100), d: r1((ad - d) * 100) }, fits, approximate: true });
  }
  out.sort((a, b) => b.score - a.score || cmp(a.productId, b.productId));
  return out.slice(0, MAX_SURFACE_CANDIDATES);
}

/** The pool of one lane class: live products (the catalogue reader's filters) with a verified model, a surface or floor anchor and a size, in the class's slugs. */
export function lanePool(products: readonly Product[], slugs: ReadonlySet<string>): Product[] {
  return products.filter((p) => slugs.has(p.slug) && p.boundsOk && SURFACE_GUEST_ANCHORS.includes(p.anchor) && p.dims[0] > 0 && p.dims[2] > 0);
}

export interface SurfaceResult { items: SurfaceProposal[]; skipped: number }

/**
 * One entry per lane item of a candidate class, in the summary's order, at most `MAX_SURFACE_PROPOSALS`. Items of other classes (placeholders and the
 * built-in hob), duplicate item ids, ids that would collide with a captured object id and items past the cap are counted in `skipped`.
 */
export function surfaceProposals(
  room: Pick<RoomDocument, 'capturedObjects'>,
  summary: DetectionSummary,
  products: readonly Product[],
  childrenOf: ReadonlyMap<string, readonly string[]>,
): SurfaceResult {
  const objects = new Map(room.capturedObjects.map((o) => [o.id, o]));
  const seen = new Set<string>();
  const items: SurfaceProposal[] = [];
  let skipped = 0;
  const pools = new Map<string, { slug: string | null; pool: Product[] }>();
  for (const row of summary.lane) {
    for (const item of row.items) {
      const key = `s-${item.id}`;
      if (!LANE_CANDIDATE_CLASSES.includes(row.cls) || seen.has(key) || objects.has(key) || items.length >= MAX_SURFACE_PROPOSALS) { skipped++; continue; }
      seen.add(key);
      let lane = pools.get(row.cls);
      if (!lane) {
        const { slug, slugs } = laneSlugs(row.key, childrenOf);
        lane = { slug, pool: lanePool(products, slugs) };
        pools.set(row.cls, lane);
      }
      const candidates = sizeCandidates(item.size, lane.pool);
      const carrier = item.carrierId === undefined ? undefined : objects.get(item.carrierId);
      const kinds = Object.hasOwn(LANE_CARRIER_CATEGORIES, row.cls) ? LANE_CARRIER_CATEGORIES[row.cls] : undefined; // review N1: `cls` is stored client text
      // The carrier must still be a visible object of an allowed RoomPlan kind that was not retyped into a structure (`rawCategory`, not `category`).
      const linked = carrier !== undefined && carrier.visible && !!kinds && carrier.rawCategory !== undefined && kinds.includes(carrier.rawCategory) && !carrier.category.startsWith('structure.');
      items.push({
        key, itemId: item.id, cls: row.cls, captureKey: row.key, slug: lane.slug,
        ...(linked ? { carrierId: carrier.id, carrierCategory: carrier.rawCategory!, ...(item.local ? { local: [item.local[0], item.local[1]] as [number, number] } : {}) } : {}),
        sizeCm: [r1(item.size[0] * 100), r1(item.size[1] * 100)],
        candidates,
        ...(candidates.length ? { approximate: true as const } : {}),
        reasonCode: candidates.length ? 'SIZE_ONLY' : 'NO_PRODUCT',
      });
    }
  }
  return { items, skipped };
}
