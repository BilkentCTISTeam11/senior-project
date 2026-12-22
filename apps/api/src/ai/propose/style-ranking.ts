import type { CompactCandidate } from '../candidate-query.types';
import { spreadByPrice } from '../price-spread';
import { mergedProfile, type StyleProfile } from './style-profiles';

/**
 * RD-3 (flag `AI_STYLE_RANKING`): style-aware choice of the candidates that reach the selection stage. Pure: no clock, no random,
 * no I/O; the only entropy is the `seed` string the caller passes (the server requestKey plus the optional variation), so a test
 * pins everything. `off` never reaches this file (the pipeline keeps its spread cut); `shadow` computes the pick and only records
 * it; `on` feeds it to selection.
 */
export type StyleRankingMode = 'off' | 'shadow' | 'on';

export function styleRankingMode(value: unknown): StyleRankingMode {
  return value === 'shadow' || value === 'on' ? value : 'off';
}

/** What the service hands the pipeline (absent = flag off = today's behaviour, byte for byte). */
export interface StyleRankingInput {
  mode: 'shadow' | 'on';
  /** Server requestKey (+ variation). Same seed, same pick; another seed reorders only candidates that score within the jitter. */
  seed: string;
  /** Product ids of this user's recent FULL_ROOM proposals for the design (penalised, never excluded). */
  priorProductIds: readonly string[];
  /** Product ids already in the scene (penalised, never excluded). */
  sceneProductIds: readonly string[];
}

/** `on` runs the extra preference query only when at least this many ms of the candidate phase are left. */
export const PREFERENCE_MIN_HEADROOM_MS = 1500;

export const SCORE_WEIGHTS = {
  /**
   * A candidate carrying a brief style tag. Dominates by construction: it exceeds the best an untagged product can reach
   * (colour + material caps 4.4, price 0.6, spread 0.4, jitter 0.8 = 6.2), so a style-tagged product always outranks an untagged one
   * unless it carries a prior/scene penalty or avoid hits.
   */
  style: 7,
  /** Per profile colour / material match, at most `MATCH_CAP` of each. */
  colour: 1.2,
  material: 1,
  /** Per avoid-list hit, at most `MATCH_CAP` of each kind. */
  avoid: 1.5,
  /** 0..price: best at the slot's per-unit budget, falling to 0 at a factor of `PRICE_BAND_FACTOR` either side. */
  price: 0.6,
  /** A candidate that the plain price-spread cut would also keep (secondary: cheap and dear choices still appear). */
  spread: 0.4,
  /** Penalty for a product of a recent proposal / already in the scene. */
  prior: 2.5,
  scene: 3,
  /** Seeded jitter amplitude: the seeded tie-break. Small next to the style weight, so it only reorders products with a similar signal (another seed offers another slice of the equally good rows). */
  jitter: 0.8,
} as const;
/**
 * RD-4: modest score of a WALL paint by its `paintHex` when the palette is light (see {@link wantsLightWall}): up to +`paintMax` for a
 * high-lightness, low-chroma paint, down to -`paintMax` for a strongly chromatic one (a cream like #e9d2a2 renders mustard under warm
 * light). Far below the style weight, and never applied to a slot with a colour wish of the user.
 */
export const PAINT_WEIGHTS = { paintMax: 2, lightFrom: 0.7, lightFull: 0.82, chromaFrom: 0.12, chromaSpan: 0.2 } as const;
const MATCH_CAP = 2;

/** Lightness (HSL, 0..1) and chroma (max - min, 0..1) of a `#rrggbb` hex; null when it is not one. */
export function lightnessChroma(hex: string | null | undefined): { lightness: number; chroma: number } | null {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? '').trim());
  if (!m) return null;
  const v = m[1]!; const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  return { lightness: (max + min) / 2, chroma: max - min };
}

/** RD-4: the paint term of a WALL paint candidate (0 for anything else or an unreadable hex). */
export function paintTerm(c: CompactCandidate): number {
  if (c.kind !== 'SURFACE' || c.target !== 'WALL') return 0;
  const lc = lightnessChroma(c.paintHex);
  if (!lc) return 0;
  const w = PAINT_WEIGHTS;
  const light = Math.min(1, Math.max(0, (lc.lightness - w.lightFrom) / (w.lightFull - w.lightFrom)));
  const chroma = Math.min(1, Math.max(0, (lc.chroma - w.chromaFrom) / w.chromaSpan));
  return Math.round((light - chroma) * w.paintMax * 1000) / 1000;
}

/** RD-4: a light palette (tone LIGHT) or a soft style (japandi, minimalist, sandinavyan) wants a light, low-chroma wall. */
export const wantsLightWall = (tone: string, styles: readonly string[]): boolean =>
  tone === 'LIGHT' || styles.some((s) => ['japandi', 'minimalist', 'sandinavyan'].includes(norm(s)));
const PRICE_BAND_FACTOR = 3;

const norm = (s: string): string => s.normalize('NFKC').trim().toLocaleLowerCase('tr');

/** FNV-1a 32-bit over the UTF-16 units of `text`, mapped to [0, 1). Deterministic and platform independent. */
export function seededUnit(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  // One avalanche round so near-identical seeds ("k1", "k2") do not give near-identical units.
  h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 0x100000000;
}

export interface ScoreContext {
  /** The brief's style words (normalised on use). */
  styles: readonly string[];
  profile: StyleProfile;
  /** TRY per unit the slot aims at (0 = no budget: no price term). */
  unitBudget: number;
  prior: ReadonlySet<string>;
  scene: ReadonlySet<string>;
  /** Products the plain price-spread cut keeps. */
  spreadIds: ReadonlySet<string>;
  seed: string;
  slotId: string;
  /** RD-4: prefer light, low-chroma WALL paints (absent = no paint term). */
  lightWall?: boolean;
}

export interface ScoreParts {
  paint: number;
  style: number; colour: number; material: number; avoid: number; price: number; spread: number; penalty: number; jitter: number; total: number;
}

const overlap = (have: readonly string[], want: ReadonlySet<string>): number => {
  let n = 0; for (const v of new Set(have.map(norm))) if (want.has(v)) n++; return n;
};

/** Pure score of one candidate (higher = better). The jitter is the seeded tie-break among near-equal scores. */
export function scoreCandidate(c: CompactCandidate, ctx: ScoreContext): ScoreParts {
  const w = SCORE_WEIGHTS;
  const wantStyles = new Set(ctx.styles.map(norm));
  const style = c.style.some((s) => wantStyles.has(norm(s))) ? w.style : 0;
  const colour = Math.min(MATCH_CAP, overlap(c.colour, new Set(ctx.profile.colours))) * w.colour;
  const material = Math.min(MATCH_CAP, overlap(c.material, new Set(ctx.profile.materials))) * w.material;
  const avoid = -(Math.min(MATCH_CAP, overlap(c.colour, new Set(ctx.profile.avoidColours)))
    + Math.min(MATCH_CAP, overlap(c.material, new Set(ctx.profile.avoidMaterials)))) * w.avoid;
  let price = 0;
  if (ctx.unitBudget > 0 && c.price > 0) {
    const off = Math.abs(Math.log(c.price / ctx.unitBudget)) / Math.log(PRICE_BAND_FACTOR);
    price = Math.max(0, 1 - off) * w.price;
  }
  const spread = ctx.spreadIds.has(c.id) ? w.spread : 0;
  const penalty = -((ctx.prior.has(c.id) ? w.prior : 0) + (ctx.scene.has(c.id) ? w.scene : 0));
  const jitter = seededUnit(`${ctx.seed}|${ctx.slotId}|${c.id}`) * w.jitter;
  const paint = ctx.lightWall ? paintTerm(c) : 0;
  return { paint, style, colour, material, avoid, price, spread, penalty, jitter, total: style + colour + material + avoid + price + spread + penalty + jitter + paint };
}

export interface RankedPick {
  picked: CompactCandidate[];
  /** What the plain price spread would have kept (the `off` behaviour), for the shadow comparison. */
  spread: CompactCandidate[];
  scores: { id: string; total: number }[];
}

export function rankCandidates(
  pool: readonly CompactCandidate[], limit: number,
  opts: { styles: readonly string[]; unitBudget: number; ranking: StyleRankingInput; slotId: string; lightWall?: boolean },
): RankedPick {
  const spread = spreadByPrice(pool, limit);
  const ctx: ScoreContext = {
    styles: opts.styles, profile: mergedProfile(opts.styles), unitBudget: opts.unitBudget,
    prior: new Set(opts.ranking.priorProductIds), scene: new Set(opts.ranking.sceneProductIds),
    spreadIds: new Set(spread.map((c) => c.id)), seed: opts.ranking.seed, slotId: opts.slotId,
    ...(opts.lightWall ? { lightWall: true } : {}),
  };
  const scored = pool.map((c) => ({ c, s: scoreCandidate(c, ctx).total }));
  scored.sort((a, b) => b.s - a.s || (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0));
  const top = scored.slice(0, limit);
  // The selection stage reads them in price order, like the spread cut: only WHICH rows are offered changes.
  const picked = top.map((t) => t.c).sort((a, b) => a.price - b.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { picked, spread, scores: top.map((t) => ({ id: t.c.id, total: Math.round(t.s * 1000) / 1000 })) };
}

/** Union of two candidate lists by product id (first list wins), in a stable order. */
export function unionById(...lists: readonly (readonly CompactCandidate[])[]): CompactCandidate[] {
  const seen = new Set<string>(); const out: CompactCandidate[] = [];
  for (const list of lists) for (const c of list) if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
  return out;
}

/** The recorded shadow/on comparison of one slot (ids and counts only; no text). */
export interface StyleRankingSlotTrace {
  slotId: string; mode: 'shadow' | 'on'; poolSize: number; preferenceQuery: boolean; picked: string[]; spread: string[];
  /** Ids in `picked` that the spread cut would not have kept. */
  changed: number;
}
