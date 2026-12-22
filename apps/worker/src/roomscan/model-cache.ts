import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { Lab } from '../room-match/core/colour.js';
import type { Dims } from '../room-match/core/group.js';
import { bounds, type Points } from './geometry-metrics.js';
import { invertRigid, type MeasuredBox, transformPoints } from './gen-align.js';
import { type MatchOfferCandidate, offerCandidates, OFFER_SIZE, rankCandidates, type QueryFeatures, type SimilarityResult } from './similarity.js';

/**
 * RS-04 (PR-3): the cross-user generated-model cache. When a user APPROVES a generated model (keeps it after seeing it), the model's
 * geometry can be stored, keyed by content, so that the same product scanned later in another account is offered the cached model
 * instead of paying for a new SAM 3D call. Rules:
 *  - Geometry only, in a canonical object frame (unit box, +Y up, the box's own front): no room, no world or camera matrix, no object or
 *    room id, no image. The shared entry is strict (an unknown key is an error, see `cacheEntrySchema`).
 *  - Provenance (who contributed or confirmed) is kept APART from the shared entry, only as a pseudonymous contributor reference
 *    (HMAC of the account id with a server secret), and is never part of an offer.
 *  - Lookup is by similarity (PR-2's three-part score), never by key equality: embeddings of two users' photos never hash equal.
 *    `contentKey` is a coarse bucket (category, size bucket, 16-bit embedding sign hash) for indexing and logs.
 *  - It only ASKS: `cacheOffer` returns the top 5 above the threshold with the breakdown and "none" (= generate). There is no accept path,
 *    whatever the score (PR-2 rule: the score alone never accepts).
 *  - Deletion: a contributor who withdraws consent (or deletes the account) has every contribution removed; an entry is deleted unless a
 *    DIFFERENT account has confirmed it (`purgeContributor`). A contributor re-confirming their own entry does not count. Entries never
 *    confirmed by another account expire (`sweepRetention`, provisional 180 days).
 * Storage is an interface with an in-memory implementation. NOT wired: no table, no migration, no bucket prefix in this PR (see RS-04 spec).
 * Open for the CLO: which consent covers contributing to a shared cache; whether a crop-derived embedding and a pseudonymous reference
 * may be kept (both are still personal data under KVKK/GDPR); the retention period; whether an entry kept after its origin withdrew (because
 * another account confirmed it) must have its embedding replaced by the confirmer's (today the origin's crop embedding stays).
 */
export const CACHE_EMBEDDING_MAX = 2048;
export const CACHE_ASSET_KEY = /^gen-cache\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.glb$/;
const HEX64 = /^[0-9a-f]{64}$/;

const finite = z.number().finite();
export const cacheEntrySchema = z.object({
  v: z.literal(1),
  id: z.uuid(),
  contentKey: z.string().min(1).max(128),
  category: z.string().min(1).max(64),
  /** The measured size (m) of the approved object: the product's size, not a room coordinate. */
  dims: z.tuple([finite.positive(), finite.positive(), finite.positive()]),
  /** One L2-normalised appearance vector (mean of the approving object's crop embeddings) and the embedding model's key. */
  embedding: z.array(finite).min(1).max(CACHE_EMBEDDING_MAX),
  embeddingModel: z.string().min(1).max(32),
  colourLab: z.tuple([finite, finite, finite]).nullable(),
  model: z.object({
    /** The GLB copied into the cache prefix, already in the canonical frame (unit box, +Y up). */
    assetKey: z.string().regex(CACHE_ASSET_KEY),
    frame: z.literal('unit-box'),
    generator: z.literal('fal-ai/sam-3/3d-objects'),
  }).strict(),
  createdAt: z.iso.datetime(),
}).strict();
export type CacheEntry = z.infer<typeof cacheEntrySchema>;

export const contributionSchema = z.object({
  /** HMAC-SHA256(server secret, account id), hex. Never the account id itself. */
  contributor: z.string().regex(HEX64),
  kind: z.enum(['origin', 'confirmation']),
  at: z.iso.datetime(),
}).strict();
export type Contribution = z.infer<typeof contributionSchema>;

/** The pseudonymous contributor reference. The secret stays server-side; recomputing it is how the purge finds a user's entries. */
export function contributorRef(accountId: string, secret: string): string {
  if (secret.length < 16) throw new Error('the contributor secret must be at least 16 characters');
  return createHmac('sha256', secret).update(`roomscan-cache:${accountId}`).digest('hex');
}

/** mulberry32: a fixed pseudo-random stream, so the hash planes are the same in every process. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const planes = new Map<number, Float64Array[]>();
function hashPlanes(dim: number): Float64Array[] {
  let p = planes.get(dim);
  if (!p) {
    const r = prng(0x52533034 ^ dim);
    p = Array.from({ length: 16 }, () => Float64Array.from({ length: dim }, () => r() * 2 - 1));
    planes.set(dim, p);
  }
  return p;
}

/** Size bucket: log steps of 10 %, width/depth sorted (a turned box keeps its bucket). */
export function sizeBucket(dims: Dims): string {
  const q = (x: number) => Math.round(Math.log(x) / Math.log(1.1));
  const [a, b] = [dims[0], dims[2]].sort((x, y) => x - y);
  return `${q(a!)}.${q(dims[1])}.${q(b!)}`;
}

/** Coarse content key: category, size bucket and a 16-bit sign hash of the embedding. For indexing/logs only; lookup is by similarity. */
export function contentKey(embedding: ArrayLike<number>, dims: Dims, category: string): string {
  let bits = 0;
  hashPlanes(embedding.length).forEach((pl, i) => {
    let s = 0;
    for (let k = 0; k < embedding.length; k++) s += pl[k]! * embedding[k]!;
    if (s >= 0) bits |= 1 << i;
  });
  return `${category}:${sizeBucket(dims)}:${bits.toString(16).padStart(4, '0')}`;
}

/** Mean of L2-normalised embeddings, normalised again (one vector per object). */
export function meanEmbedding(embeddings: readonly Float32Array[]): Float32Array {
  if (!embeddings.length) throw new Error('no embedding');
  const out = new Float32Array(embeddings[0]!.length);
  for (const e of embeddings) {
    if (e.length !== out.length) throw new Error('embedding length mismatch');
    for (let i = 0; i < e.length; i++) out[i]! += e[i]!;
  }
  const n = Math.hypot(...out);
  if (!(n > 0)) throw new Error('degenerate embedding');
  for (let i = 0; i < out.length; i++) out[i]! /= n;
  return out;
}

/**
 * World points of a placed model -> the canonical frame: box-local, divided by the box size (unit box centred on the origin), +Y up,
 * front = the box's +z. No room coordinate survives. (The M9 port does the same to the GLB: bake `bakeYaw`, BOX fit into the unit box.)
 */
export function canonicalModel(world: Points, box: MeasuredBox): Points {
  const loc = transformPoints(invertRigid(box.boxToWorld), world);
  const out = new Float64Array(loc.length);
  for (let i = 0; i < loc.length; i += 3) for (let k = 0; k < 3; k++) out[i + k] = loc[i + k]! / box.size[k]!;
  return out;
}

/** Canonical points -> world, for an object with a measured box (turn 0: the canonical front is the box front). */
export function placeCanonical(canonical: Points, box: MeasuredBox): Points {
  const b = bounds(canonical);
  const ext = [0, 1, 2].map((k) => Math.max(b.max[k]! - b.min[k]!, 1e-6));
  const loc = new Float64Array(canonical.length);
  for (let i = 0; i < canonical.length; i += 3) {
    loc[i] = ((canonical[i]! - (b.min[0] + b.max[0]) / 2) * box.size[0]) / ext[0]!;
    loc[i + 1] = ((canonical[i + 1]! - b.min[1]) * box.size[1]) / ext[1]! - box.size[1] / 2;
    loc[i + 2] = ((canonical[i + 2]! - (b.min[2] + b.max[2]) / 2) * box.size[2]) / ext[2]!;
  }
  return transformPoints(box.boxToWorld, loc);
}

export interface CacheOfferCandidate extends Omit<MatchOfferCandidate, 'productId'> {
  entryId: string;
}

/** Always `ask`: the user picks a cached model or "none" (= SAM 3D generates, on demand). There is deliberately no `accept` kind. */
export interface CacheOffer {
  kind: 'ask';
  candidates: CacheOfferCandidate[];
  topScore: number | null;
  none: 'generate';
}

export interface ModelCacheStore {
  /** Entries of the category whose size is within `tolerance` (relative, per axis, width/depth swap allowed): the similarity prefilter. */
  query(category: string, dims: Dims, tolerance: number): CacheEntry[];
  get(entryId: string): CacheEntry | null;
  contributions(entryId: string): Contribution[];
  insert(entry: CacheEntry, origin: Contribution): void;
  /** Adds a confirmation. Ignored (returns false) when the contributor already contributed to the entry (own re-confirmation). */
  confirm(entryId: string, c: Contribution): boolean;
  purgeContributor(contributor: string): PurgeResult;
  sweepRetention(now: Date, opts?: RetentionOptions): PurgeResult;
}

export interface PurgeResult {
  entriesDeleted: number;
  contributionsRemoved: number;
  /** Entries the purged account had contributed to that stay, because another account still stands behind them (its origin or a confirmation). */
  entriesKept: number;
  /** Cache GLBs the caller must delete from the asset bucket (cache prefix only; no user or room id in them). */
  assetKeys: string[];
}

/** Counts only, for the log. */
export const purgeLog = (r: PurgeResult) => ({ event: 'roomscan.model_cache_purged', entriesDeleted: r.entriesDeleted, contributionsRemoved: r.contributionsRemoved, entriesKept: r.entriesKept });

export interface RetentionOptions {
  /** An entry no other account confirmed is deleted after this many days. Provisional: the CLO sets the period. */
  unconfirmedDays?: number;
}
export const DEFAULT_UNCONFIRMED_DAYS = 180;

const within = (a: Dims, b: Dims, tol: number) => {
  const ok = (p: Dims) => [0, 1, 2].every((k) => Math.abs(a[k]! - p[k]!) <= tol * Math.max(a[k]!, p[k]!));
  return ok(b) || ok([b[2], b[1], b[0]]);
};

/** In-memory store (tests, the offline replay). A production store keeps the same contract over a table (not in this PR). */
export class InMemoryModelCache implements ModelCacheStore {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly prov = new Map<string, Contribution[]>();

  query(category: string, dims: Dims, tolerance: number): CacheEntry[] {
    return [...this.entries.values()].filter((e) => e.category === category && within(dims, e.dims, tolerance)).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  get(entryId: string): CacheEntry | null {
    return this.entries.get(entryId) ?? null;
  }

  contributions(entryId: string): Contribution[] {
    return (this.prov.get(entryId) ?? []).map((c) => ({ ...c }));
  }

  insert(entry: CacheEntry, origin: Contribution): void {
    const e = cacheEntrySchema.parse(entry);
    const o = contributionSchema.parse(origin);
    if (o.kind !== 'origin') throw new Error('an entry starts with its origin contribution');
    if (this.entries.has(e.id)) throw new Error('cache entry exists');
    this.entries.set(e.id, e);
    this.prov.set(e.id, [o]);
  }

  confirm(entryId: string, c: Contribution): boolean {
    const list = this.prov.get(entryId);
    const v = contributionSchema.parse(c);
    if (!list || v.kind !== 'confirmation' || list.some((x) => x.contributor === v.contributor)) return false;
    list.push(v);
    return true;
  }

  private remove(id: string, out: PurgeResult) {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    this.prov.delete(id);
    out.entriesDeleted++;
    out.assetKeys.push(e.model.assetKey);
  }

  purgeContributor(contributor: string): PurgeResult {
    const out: PurgeResult = { entriesDeleted: 0, contributionsRemoved: 0, entriesKept: 0, assetKeys: [] };
    for (const [id, list] of [...this.prov]) {
      if (!list.some((c) => c.contributor === contributor)) continue;
      const rest = list.filter((c) => c.contributor !== contributor);
      out.contributionsRemoved += list.length - rest.length;
      // Kept only when another account still stands behind it (an origin that did not withdraw, or a confirmation by someone else).
      if (rest.length) { this.prov.set(id, rest); out.entriesKept++; } else this.remove(id, out);
    }
    return out;
  }

  sweepRetention(now: Date, opts: RetentionOptions = {}): PurgeResult {
    const days = opts.unconfirmedDays ?? DEFAULT_UNCONFIRMED_DAYS;
    const out: PurgeResult = { entriesDeleted: 0, contributionsRemoved: 0, entriesKept: 0, assetKeys: [] };
    for (const [id, e] of [...this.entries]) {
      const list = this.prov.get(id) ?? [];
      const confirmedByOther = list.some((c) => c.kind === 'confirmation');
      if (!confirmedByOther && now.getTime() - Date.parse(e.createdAt) > days * 86_400_000) {
        out.contributionsRemoved += list.length;
        this.remove(id, out);
      }
    }
    return out;
  }
}

export interface CacheOfferOptions {
  minScore: number;
  /** Size prefilter (relative, per axis). Default 0.25. */
  tolerance?: number;
  model?: string;
}

function toCandidate(e: CacheEntry) {
  return { productId: e.id, embeddings: [Float32Array.from(e.embedding)], dims: e.dims, category: e.category, colourLab: e.colourLab as Lab | null };
}

/** The cache's "is it one of these?" offer for one object (or one dedupe cluster): top 5 above `minScore`, with appearance evidence. */
export function cacheOffer(store: ModelCacheStore, query: QueryFeatures, opts: CacheOfferOptions): CacheOffer | null {
  if (!query.embeddings.length) return null;
  const model = opts.model ?? 'siglip2';
  const entries = store.query(query.category, query.dims, opts.tolerance ?? 0.25).filter((e) => e.embeddingModel === model);
  if (!entries.length) return null;
  const ranked: SimilarityResult[] = rankCandidates(query, entries.map(toCandidate), { compat: (a, b) => (a === b ? 1 : 0), model })
    .filter((r) => r.score >= opts.minScore && r.components.appearance !== null);
  if (!ranked.length) return null;
  return {
    kind: 'ask',
    candidates: offerCandidates(ranked, OFFER_SIZE).map(({ productId, ...rest }) => ({ entryId: productId, ...rest })),
    topScore: ranked[0]!.score,
    none: 'generate',
  };
}

export interface ContributeInput {
  entryId: string;
  assetKey: string;
  category: string;
  dims: Dims;
  embeddings: readonly Float32Array[];
  embeddingModel?: string;
  colourLab: Lab | null;
  contributor: string;
  /** The contributing account's consent to share the model (which consent: open for the CLO). Without it nothing is stored. */
  consented: boolean;
  at: Date;
}

/**
 * Stores an approved model as a NEW entry with its origin contribution. There is deliberately no automatic "this is the same as an
 * existing entry" confirmation: the composite score cannot tell a look-alike from the same product (PR-2 bench), and an automatic
 * confirmation would keep another account's entry alive past its origin's withdrawal and past retention. A confirmation only comes
 * from an explicit user choice of a cached candidate (`RoomGenSession.chooseCache`). Near-duplicate entries may therefore accumulate;
 * merging them needs the same explicit evidence (follow-up). Returns null when nothing was stored (no consent / no embedding).
 */
export function contributeModel(store: ModelCacheStore, input: ContributeInput): { entryId: string; created: true } | null {
  if (!input.consented || !input.embeddings.length) return null;
  const at = input.at.toISOString();
  const model = input.embeddingModel ?? 'siglip2';
  const emb = meanEmbedding(input.embeddings);
  store.insert({
    v: 1, id: input.entryId, contentKey: contentKey(emb, input.dims, input.category), category: input.category, dims: [...input.dims] as [number, number, number],
    embedding: Array.from(emb), embeddingModel: model, colourLab: input.colourLab ? [...input.colourLab] as [number, number, number] : null,
    model: { assetKey: input.assetKey, frame: 'unit-box', generator: 'fal-ai/sam-3/3d-objects' }, createdAt: at,
  }, { contributor: input.contributor, kind: 'origin', at });
  return { entryId: input.entryId, created: true };
}
