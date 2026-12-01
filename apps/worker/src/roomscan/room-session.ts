import type { Points } from './geometry-metrics.js';
import { alignLegacy, alignMeasured, type AlignResult, legacyAzimuth, type MeasuredBox } from './gen-align.js';
import { type ChainResult, type Generator, type GenView, posed, rankGenViews, runGenChain } from './gen-chain.js';
import type { GenChainConfig } from './gen-config.js';
import { type Cluster, clusterRoom, makeCluster, pickRepresentative, type RoomObject } from './dedupe.js';
import { type CacheEntry, cacheOffer, type CacheOffer, canonicalModel, contributeModel, contributionSchema, type ModelCacheStore, placeCanonical } from './model-cache.js';
import { classifyFalFailure, FalBillingBreaker, falBillingAlertEvent, type FalBillingReason } from './fal-errors.js';
import { boxPreview, type Preview, type PreviewAdapter, PreviewUnavailable, sf3dLocalPreview } from './preview.js';
import type { RoomConfig } from './room-config.js';
import { expectedCalls, type RoomScanMetrics, usd } from './room-metrics.js';
import { type HullResult, measuredPoints } from './visual-hull.js';

/**
 * RS-04 (PR-3): one room's generation session on top of the PR-2 chain (`runGenChain`, unchanged):
 *   objects -> dedupe clusters -> (cache offer per cluster: ASK only) -> cheap preview -> SAM 3D on the representative
 *   (eagerly, or on the user's first edit/place with ROOMSCAN_ON_DEMAND=1) -> the representative's raw mesh aligned to EVERY member's
 *   own box and measured points -> per-member QA (a failing copy leaves the cluster and gets its own call) -> metrics.
 * Pure orchestration: the generator, the preview adapter and the cache store are injected; nothing here calls a paid or external
 * service. NOT wired into production (the M9 tool and the editor do not call it yet; see the RS-04 spec).
 * RS-05 (PR-4) adds, with the SF3D adapter (`deps.preview`, the staging GPU service):
 *  - background SF3D previews (ROOMSCAN_SF3D_PREVIEW=1, on demand only): untouched objects go box -> SF3D mesh, never over a result;
 *  - the billing fallback: a SAM 3D call that fails for balance/quota/access (fal-errors.ts) latches the session (no further paid call
 *    in this room) and the shared breaker (no paid call in the worker for the cooldown), logs ONE alert event, and the cluster's objects
 *    fall back to SF3D, then to the chain's own fallback (hull/box), each with the reason recorded.
 */
type MeshPreview = Extract<Preview, { kind: 'mesh' }>;
type FallbackReason = FalBillingReason | 'GENERATOR_FAILED' | 'QA_REJECTED';
export type Trigger = 'edit' | 'place' | 'request';

export type ObjectOutcome =
  | { status: 'preview'; preview: Preview }
  | { status: 'generated'; source: 'sam3d' | 'copy' | 'cache'; world: Points; align: AlignResult | null; residual: number | null; alignFallback: boolean; cacheEntryId?: string }
  /** RS-05: the SF3D model taken when SAM 3D failed (`fallbackReason`); `sf3d` carries its bakeYaw and GLB. Never cached or approved. */
  | { status: 'generated'; source: 'sf3d'; world: Points; align: null; residual: number | null; alignFallback: boolean; fallbackReason: FallbackReason; sf3d: MeshPreview }
  | { status: 'hull'; hull: HullResult; fallbackReason?: FallbackReason }
  | { status: 'box'; reason: string };

export interface ObjectState {
  objectId: string;
  clusterId: string;
  role: 'representative' | 'member';
  outcome: ObjectOutcome;
  /** The cluster's cache offer (asked once per cluster), until it is answered. */
  cacheOffer: CacheOffer | null;
}

export interface SessionDeps {
  generate: Generator;
  preview?: PreviewAdapter;
  cache?: { store: ModelCacheStore; loadModel(entry: CacheEntry): Promise<Points | null>; embeddingModel?: string };
  hullCells?: number;
  /** RS-05: the worker-wide fal latch, shared by every session of the process (default: one for this session only). */
  falBreaker?: FalBillingBreaker;
  /** RS-05: log sink for alert events (`roomscan.fal_billing_alert`). Never throws into the session. */
  onEvent?: (event: Record<string, unknown>) => void;
}

interface ClusterRun {
  cluster: Cluster;
  offer: CacheOffer | null;
  offerAnswered: boolean;
  ran: boolean;
  resolvedByCache: boolean;
  running: Promise<void> | null;
  done: boolean;
}

export interface ContributionContext {
  contributor: string;
  consented: boolean;
  at: Date;
}

export class RoomGenSession {
  private readonly objects = new Map<string, RoomObject>();
  private readonly runs = new Map<string, ClusterRun>();
  private readonly clusterOf = new Map<string, string>();
  private readonly outcomes = new Map<string, ObjectOutcome>();
  private readonly baseline = new Map<string, number>();
  private calls = 0;
  private triggers = 0;
  private detachedByQa = 0;
  private splitByUser = 0;
  private previews = { box: 0, mesh: 0 };
  private previewFallbacks = 0;
  private cacheOffersShown = 0;
  private readonly breaker: FalBillingBreaker;
  /** Set by the first balance/quota/access failure in this room: no further paid call in this session. */
  private billingStop: FalBillingReason | null = null;
  private falFailedCalls = 0;
  private falBlockedCalls = 0;
  private sf3dBackground = 0;
  private sf3dSkipped = { busy: 0, unavailable: 0, failed: 0 };
  private fallbackCounts = { objects: 0, toSf3d: 0, toHull: 0, toBox: 0, reasons: { FAL_PAYMENT: 0, FAL_QUOTA: 0, FAL_AUTH: 0, GENERATOR_FAILED: 0, QA_REJECTED: 0 } };
  private backgroundRun: Promise<void> | null = null;
  /** One SF3D job per object at a time: the background pass and a fallback share it (no second GPU job for the same object). */
  private readonly sf3dInFlight = new Map<string, Promise<Preview>>();
  private stopped = false;

  private constructor(
    objects: readonly RoomObject[],
    private readonly deps: SessionDeps,
    private readonly room: RoomConfig,
    private readonly chain: GenChainConfig,
  ) {
    for (const o of objects) {
      this.objects.set(o.id, o);
      this.baseline.set(o.id, expectedCalls(o.views, chain));
    }
    this.breaker = deps.falBreaker ?? new FalBillingBreaker(room.falBreakerCooldownMs);
  }

  static async start(objects: readonly RoomObject[], deps: SessionDeps, room: RoomConfig, chain: GenChainConfig): Promise<RoomGenSession> {
    const s = new RoomGenSession(objects, deps, room, chain);
    for (const o of objects) s.outcomes.set(o.id, await s.preview(o));
    for (const c of clusterRoom(objects, room.dedupe)) s.addCluster(c, s.offerFor(c));
    if (!room.onDemand) await s.generatePending();
    else if (room.sf3dPreview && s.sf3d) s.backgroundRun = s.runBackground().catch(() => undefined);
    return s;
  }

  /** The SF3D adapter, when one is injected and the switches allow SF3D at all (the legacy rollback never does). */
  private get sf3d(): PreviewAdapter | null {
    return this.deps.preview?.id === 'sf3d-local' ? this.deps.preview : null;
  }

  /** Resolves when the background SF3D pass has finished (or immediately when none runs). */
  async idle(): Promise<void> {
    await this.backgroundRun;
  }

  /** Stops the background SF3D pass after its current object (room closed). */
  stopBackground() {
    this.stopped = true;
  }

  private emit(event: Record<string, unknown>) {
    try {
      this.deps.onEvent?.(event);
    } catch { /* a broken log sink never fails the room */ }
  }

  private countSkip(err: unknown) {
    const r = err instanceof PreviewUnavailable ? err.reason : 'CLIENT_FAILED';
    if (r === 'GPU_BUSY') this.sf3dSkipped.busy++;
    else if (r === 'MODEL_UNAVAILABLE' || r === 'NO_CLIENT') this.sf3dSkipped.unavailable++;
    else this.sf3dSkipped.failed++;
    return r;
  }

  /** An object is "untouched" while it shows the box preview and its cluster has neither run nor started. */
  private untouched(id: string, current: ObjectOutcome | undefined): boolean {
    const r = this.runs.get(this.clusterOf.get(id)!);
    return !!r && !r.done && !r.running && current?.status === 'preview' && current.preview.kind === 'box';
  }

  /**
   * Background SF3D previews (ROOMSCAN_SF3D_PREVIEW=1): one object at a time, in id order. A result is written only if the object is
   * still the SAME untouched box preview after the await (an edit, a split or a detach in the meantime wins). A busy GPU or missing
   * weights end the pass: the rest keep the box (no retry loop; the next room session tries again).
   */
  private async runBackground() {
    const adapter = this.sf3d!;
    for (const id of [...this.objects.keys()].sort()) {
      if (this.stopped) return;
      const before = this.outcomes.get(id);
      if (!this.untouched(id, before)) continue;
      let p: Preview;
      try {
        p = await this.sf3dJob(adapter, id);
      } catch (err) {
        const reason = this.countSkip(err);
        if (reason === 'GPU_BUSY' || reason === 'MODEL_UNAVAILABLE' || reason === 'NO_CLIENT') return;
        continue;
      }
      if (this.outcomes.get(id) !== before || !this.untouched(id, before)) continue;
      this.outcomes.set(id, { status: 'preview', preview: p });
      this.previews[p.kind]++;
      this.sf3dBackground++;
    }
  }

  private addCluster(c: Cluster, offer: CacheOffer | null) {
    if (this.runs.has(c.id)) throw new Error('cluster id collision');
    if (offer) this.cacheOffersShown++;
    this.runs.set(c.id, { cluster: c, offer, offerAnswered: offer === null, ran: false, resolvedByCache: false, running: null, done: false });
    for (const id of c.memberIds) this.clusterOf.set(id, c.id);
  }

  private offerFor(c: Cluster): CacheOffer | null {
    if (!this.room.cache || !this.deps.cache) return null;
    const rep = this.objects.get(c.representativeId)!;
    const members = c.memberIds.map((id) => this.objects.get(id)!);
    return cacheOffer(this.deps.cache.store, {
      embeddings: members.flatMap((m) => m.embeddings), dims: rep.box.size, category: rep.category, colourLab: rep.colourLab, allowSwap: rep.allowSwap ?? true,
    }, { minScore: this.room.cache.minScore, model: this.deps.cache.embeddingModel });
  }

  private async preview(o: RoomObject): Promise<ObjectOutcome> {
    // The switch decides (ROOMSCAN_PREVIEW, and the legacy rollback forces box); an injected adapter is used only when it matches.
    const adapter = this.room.preview === 'sf3d' ? (this.deps.preview?.id === 'sf3d-local' ? this.deps.preview : sf3dLocalPreview()) : boxPreview;
    let p: Preview;
    try {
      p = await adapter.preview(o);
    } catch (err) {
      if (adapter.id !== 'box') {
        this.previewFallbacks++;
        this.countSkip(err);
      }
      p = await boxPreview.preview(o);
    }
    this.previews[p.kind]++;
    return { status: 'preview', preview: p };
  }

  /** Eager mode (and "none" on a cache offer in eager mode): every cluster that is not waiting for a cache answer. */
  private async generatePending() {
    for (const r of [...this.runs.values()]) if (!r.done && r.offerAnswered) await this.generate(r);
  }

  private generate(r: ClusterRun): Promise<void> {
    if (r.done) return Promise.resolve();
    // Generating answers the cache offer ("generate"): it closes now, so a cache choice can never race the running call.
    r.offerAnswered = true;
    r.offer = null;
    // Two edits of two members at once share ONE in-flight call.
    r.running ??= this.runCluster(r).finally(() => { r.running = null; });
    return r.running;
  }

  private async runCluster(r: ClusterRun) {
    const rep = this.objects.get(r.cluster.representativeId)!;
    const raws = new Map<number, Points>();
    const st: { billing: FalBillingReason | null } = { billing: null };
    const gen: Generator = async (v) => {
      // The latch: after a balance/quota/access failure no paid call starts (this room: never again; the worker: until the cooldown).
      const ticket = this.billingStop ? null : this.breaker.allow();
      if (!ticket) {
        st.billing ??= this.billingStop ?? this.breaker.reason ?? 'FAL_PAYMENT';
        this.falBlockedCalls++;
        return null;
      }
      this.calls++;
      let p: Points | null;
      try {
        p = await this.deps.generate(v);
      } catch (err) {
        const f = classifyFalFailure(err);
        if (f.kind === 'billing') {
          st.billing = f.reason;
          this.latchBilling(f.reason);
        } else this.breaker.settled(ticket);
        throw err;
      }
      // fal answered: the account is not locked (an unusable mesh is the generator's problem, not billing).
      this.breaker.success(ticket);
      if (p) raws.set(v.index, p);
      return p;
    };
    let res: ChainResult;
    try {
      res = await runGenChain({ category: rep.category, box: rep.box, views: rep.views }, gen, this.chain, { hullCells: this.deps.hullCells });
    } catch {
      res = { kind: 'box', attempts: [], calls: 0, reason: 'GENERATOR_FAILED' };
    }
    r.ran = true;
    r.done = true;
    r.offerAnswered = true;
    const detached: RoomObject[] = [];
    if (res.kind === 'generated') {
      this.outcomes.set(rep.id, { status: 'generated', source: 'sam3d', world: res.align.world, align: res.align, residual: res.align.residual, alignFallback: res.alignFallback });
      const raw = raws.get(res.viewIndex)!;
      const repView = rep.views.find((v) => v.index === res.viewIndex && v.kind === 'GEN')!;
      for (const id of r.cluster.memberIds) {
        if (id === rep.id) continue;
        const m = this.objects.get(id)!;
        const copy = this.alignCopy(raw, m, rep.box, repView);
        if (copy) this.outcomes.set(id, copy);
        else detached.push(m);
      }
    } else {
      const other: FallbackReason | null = this.room.sf3dFallback === 'any' && res.reason !== 'NO_GEN_VIEW' ? res.reason : null;
      const fallback: FallbackReason | null = st.billing ?? other;
      if (fallback) await this.fallBack(r, rep.id, res, fallback);
      else {
        this.outcomes.set(rep.id, res.kind === 'hull' ? { status: 'hull', hull: res.hull } : { status: 'box', reason: res.reason });
        // A hull is the representative's own measured shape: never copied. Members keep the box; a user split gives them their own call.
        for (const id of r.cluster.memberIds) if (id !== rep.id) this.outcomes.set(id, { status: 'box', reason: `REPRESENTATIVE_${res.reason}` });
      }
    }
    for (const m of detached) {
      this.detachedByQa++;
      await this.detach(m);
    }
  }

  private sf3dJob(adapter: PreviewAdapter, id: string): Promise<Preview> {
    let job = this.sf3dInFlight.get(id);
    if (!job) {
      job = adapter.preview(this.objects.get(id)!).finally(() => this.sf3dInFlight.delete(id));
      this.sf3dInFlight.set(id, job);
    }
    return job;
  }

  private latchBilling(reason: FalBillingReason) {
    this.falFailedCalls++;
    this.breaker.trip(reason);
    if (this.billingStop) return;
    this.billingStop = reason;
    this.emit(falBillingAlertEvent(reason, this.breaker.trips));
  }

  /**
   * SAM 3D failed for `reason`: every object of the cluster (members too, each in its own box) gets SF3D when the switch allows it and
   * the GPU service answers (a background SF3D preview already shown is reused: no second GPU job), and SF3D's placement passes the same
   * QA as a SAM 3D model; else the chain's own fallback: the representative's hull when the chain produced one, otherwise the box.
   * The reason is recorded on every object and counted; it is a fixed enum, never fal's text.
   */
  private async fallBack(r: ClusterRun, repId: string, res: Exclude<ChainResult, { kind: 'generated' }>, reason: FallbackReason) {
    let useSf3d = this.room.sf3dFallback !== 'off' && !!this.sf3d;
    for (const id of r.cluster.memberIds) {
      let out: ObjectOutcome | null = null;
      if (useSf3d) {
        const cur = this.outcomes.get(id);
        let mesh: MeshPreview | null = cur?.status === 'preview' && cur.preview.kind === 'mesh' ? cur.preview : null;
        if (!mesh) {
          try {
            const p = await this.sf3dJob(this.sf3d!, id);
            mesh = p.kind === 'mesh' ? p : null;
          } catch (err) {
            const why = this.countSkip(err);
            // A busy GPU or a missing model will not change for the next member: the rest go straight to hull/box.
            if (why === 'GPU_BUSY' || why === 'MODEL_UNAVAILABLE' || why === 'NO_CLIENT') useSf3d = false;
          }
        }
        const qaOk = !mesh || this.chain.qaMaxResidual === null || mesh.residual === null || mesh.residual <= this.chain.qaMaxResidual;
        if (mesh && qaOk) out = { status: 'generated', source: 'sf3d', world: mesh.world, align: null, residual: mesh.residual, alignFallback: mesh.alignMode !== 'measured', fallbackReason: reason, sf3d: mesh };
      }
      if (!out) out = id === repId && res.kind === 'hull' ? { status: 'hull', hull: res.hull, fallbackReason: reason } : { status: 'box', reason };
      this.outcomes.set(id, out);
      this.fallbackCounts.objects++;
      this.fallbackCounts.reasons[reason]++;
      if (out.status === 'generated') this.fallbackCounts.toSf3d++;
      else if (out.status === 'hull') this.fallbackCounts.toHull++;
      else this.fallbackCounts.toBox++;
    }
  }

  private measured(o: RoomObject) {
    if (this.chain.align === 'legacy') return null;
    return measuredPoints(o.box, posed(rankGenViews(o.views)), { cells: this.deps.hullCells });
  }

  /**
   * The representative's raw mesh placed in a member's own box. With measured points: the measured turn + QA (null = rejected, the member
   * leaves the cluster). Without: the turn cannot be measured, so the legacy placement with the representative's azimuth in ITS box is
   * used (the members' boxes share RoomPlan's front convention), flagged `alignFallback`, exactly like an own call without masks.
   */
  private alignCopy(raw: Points, m: RoomObject, repBox: MeasuredBox, repView: GenView): ObjectOutcome | null {
    const measured = this.measured(m);
    let align: AlignResult;
    try {
      if (measured) align = alignMeasured({ points: raw, box: m.box, measured: measured.points });
      else align = alignLegacy({ points: raw, box: m.box, view: { azimuthDeg: legacyAzimuth({ azimuthDeg: this.chain.align === 'legacy' ? repView.meta.azimuthDeg : null, cameraToWorld: repView.meta.cameraToWorld }, repBox).deg } });
    } catch {
      return null;
    }
    if (this.chain.qaMaxResidual !== null && align.residual !== null && align.residual > this.chain.qaMaxResidual) return null;
    return { status: 'generated', source: 'copy', world: align.world, align, residual: align.residual, alignFallback: !measured && this.chain.align !== 'legacy' };
  }

  /** Moves a member into its own cluster (pending: a preview until triggered; eager mode generates it now). */
  private async detach(m: RoomObject) {
    // The preview is computed BEFORE the new cluster exists, so a trigger cannot finish first and be overwritten by a stale preview.
    const preview = await this.preview(m);
    const old = this.runs.get(this.clusterOf.get(m.id)!)!;
    const rest = old.cluster.memberIds.filter((id) => id !== m.id);
    if (rest.length) {
      // The remaining cluster keeps its run state and its id (assigned at formation). If the representative left (a cached model that
      // failed QA in its own box), the best remaining member becomes the representative.
      const representativeId = old.cluster.representativeId === m.id ? pickRepresentative(rest.map((id) => this.objects.get(id)!)).id : old.cluster.representativeId;
      old.cluster = { ...old.cluster, representativeId, memberIds: rest };
    } else this.runs.delete(old.cluster.id);
    const solo = makeCluster([m]);
    this.outcomes.set(m.id, preview);
    this.addCluster(solo, null);
    if (!this.room.onDemand) await this.generate(this.runs.get(solo.id)!);
  }

  /** The user edited or placed the object (or asked for the model): generates its cluster once, then returns the object's state. */
  async onUserAction(objectId: string, _trigger: Trigger): Promise<ObjectState> {
    this.requireObject(objectId);
    this.triggers++;
    // Bounded: a detached member's own cluster is a singleton, which can detach nobody.
    for (let i = 0; i < 2; i++) {
      const r = this.runs.get(this.clusterOf.get(objectId)!)!;
      if (r.done) break;
      await this.generate(r);
    }
    return this.state(objectId);
  }

  /**
   * The answer to the cluster's cache offer. `entry`: the cached model is placed in every member's box (measured turn + QA where measured
   * points exist; a member that fails QA leaves the cluster); the choosing account adds a confirmation when it consented. `none`: the
   * offer closes and SAM 3D generates as usual (now in eager mode, on the next edit/place on demand).
   */
  async chooseCache(objectId: string, choice: { kind: 'entry'; entryId: string } | { kind: 'none' }, ctx?: ContributionContext): Promise<ObjectState> {
    this.requireObject(objectId);
    const r = this.runs.get(this.clusterOf.get(objectId)!)!;
    if (!r.offer || r.offerAnswered || r.running || r.done) throw new Error('no open cache offer for this object');
    const confirmation = ctx?.consented ? contributionSchema.parse({ contributor: ctx.contributor, kind: 'confirmation', at: ctx.at.toISOString() }) : null;
    if (choice.kind === 'none') {
      r.offerAnswered = true;
      r.offer = null;
      if (!this.room.onDemand) await this.generate(r);
      return this.state(objectId);
    }
    if (!r.offer.candidates.some((c) => c.entryId === choice.entryId)) throw new Error('the chosen cache entry was not offered');
    const cache = this.deps.cache!;
    const entry = cache.store.get(choice.entryId);
    const canonical = entry ? await cache.loadModel(entry).catch(() => null) : null;
    if (!entry || !canonical || canonical.length < 9) throw new Error('cached model unavailable');
    // Re-check after the await: an edit may have started a call, or a split may have replaced the cluster, in the meantime.
    if (this.runs.get(r.cluster.id) !== r || r.offerAnswered || r.running || r.done) throw new Error('the cache offer was closed meanwhile');
    r.offerAnswered = true;
    r.offer = null;
    r.done = true;
    r.resolvedByCache = true;
    const detached: RoomObject[] = [];
    for (const id of r.cluster.memberIds) {
      const m = this.objects.get(id)!;
      const placed = this.placeCached(canonical, m, entry.id);
      if (placed) this.outcomes.set(id, placed);
      else detached.push(m);
    }
    // Confirm only a model that fit at least one of this account's objects.
    if (confirmation && detached.length < r.cluster.memberIds.length) cache.store.confirm(entry.id, confirmation);
    for (const m of detached) {
      this.detachedByQa++;
      await this.detach(m);
    }
    return this.state(objectId);
  }

  private placeCached(canonical: Points, m: RoomObject, entryId: string): ObjectOutcome | null {
    const measured = this.measured(m);
    if (!measured) return { status: 'generated', source: 'cache', world: placeCanonical(canonical, m.box), align: null, residual: null, alignFallback: true, cacheEntryId: entryId };
    let align: AlignResult;
    try {
      align = alignMeasured({ points: canonical, box: m.box, measured: measured.points });
    } catch {
      return null;
    }
    if (this.chain.qaMaxResidual !== null && align.residual !== null && align.residual > this.chain.qaMaxResidual) return null;
    return { status: 'generated', source: 'cache', world: align.world, align, residual: align.residual, alignFallback: false, cacheEntryId: entryId };
  }

  /** "This one is different": the user takes an object out of its cluster. It gets its own preview and, when triggered, its own call. */
  async split(objectId: string): Promise<ObjectState> {
    this.requireObject(objectId);
    let r = this.runs.get(this.clusterOf.get(objectId)!)!;
    // Never re-form a cluster under a running call: wait for it, then split what it produced.
    if (r.running) await r.running;
    r = this.runs.get(this.clusterOf.get(objectId)!)!;
    if (r.cluster.memberIds.length < 2) return this.state(objectId);
    if (r.cluster.representativeId === objectId) {
      // The representative leaves: the rest is re-formed around a new representative; done work of the old one stays with it.
      const rest = r.cluster.memberIds.filter((id) => id !== objectId).map((id) => this.objects.get(id)!);
      const previews = new Map<string, ObjectOutcome>();
      for (const m of rest) previews.set(m.id, await this.preview(m));
      if (this.runs.get(r.cluster.id) !== r || r.running) throw new Error('the cluster changed during the split');
      this.runs.delete(r.cluster.id);
      const solo = makeCluster([this.objects.get(objectId)!]);
      this.addCluster(solo, null);
      Object.assign(this.runs.get(solo.id)!, { ran: r.ran, done: r.done, resolvedByCache: r.resolvedByCache, offerAnswered: true });
      const regrouped = makeCluster(rest);
      for (const [id, p] of previews) this.outcomes.set(id, p);
      this.addCluster(regrouped, null);
      if (!this.room.onDemand) await this.generate(this.runs.get(regrouped.id)!);
    } else {
      await this.detach(this.objects.get(objectId)!);
    }
    this.splitByUser++;
    return this.state(objectId);
  }

  /**
   * The user approved the object's generated model (kept it after seeing it): contributes it to the cross-user cache when the cache is on
   * and the account consented. Only SAM 3D models (own or copied) whose turn was measured (`alignFallback` copies never: their orientation
   * is a guess); cached models are confirmed on choice; hulls/boxes never. The embedding is the approving object's own crops.
   * Returns the canonical geometry the caller uploads as `assetKey` ONLY when a new entry was created; null when nothing is stored.
   */
  approve(objectId: string, ctx: ContributionContext & { entryId: string; assetKey: string }): { entryId: string; created: boolean; canonical: Points } | null {
    const o = this.requireObject(objectId);
    const out = this.outcomes.get(objectId)!;
    if (!this.room.cache || !this.deps.cache || out.status !== 'generated' || out.source === 'cache' || out.source === 'sf3d' || out.alignFallback) return null;
    const res = contributeModel(this.deps.cache.store, {
      entryId: ctx.entryId, assetKey: ctx.assetKey, category: o.category, dims: o.box.size, embeddings: o.embeddings,
      embeddingModel: this.deps.cache.embeddingModel, colourLab: o.colourLab, contributor: ctx.contributor, consented: ctx.consented, at: ctx.at,
    });
    return res?.created ? { ...res, canonical: canonicalModel(out.world, o.box) } : null;
  }

  private requireObject(id: string): RoomObject {
    const o = this.objects.get(id);
    if (!o) throw new Error('unknown object');
    return o;
  }

  state(objectId: string): ObjectState {
    this.requireObject(objectId);
    const r = this.runs.get(this.clusterOf.get(objectId)!)!;
    return {
      objectId, clusterId: r.cluster.id, role: r.cluster.representativeId === objectId ? 'representative' : 'member',
      outcome: this.outcomes.get(objectId)!, cacheOffer: r.offerAnswered ? null : r.offer,
    };
  }

  states(): ObjectState[] {
    return [...this.objects.keys()].sort().map((id) => this.state(id));
  }

  clusters(): Cluster[] {
    return [...this.runs.values()].map((r) => r.cluster).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  metrics(): RoomScanMetrics {
    let called = 0, dedupe = 0, cache = 0, deferred = 0, dedupedObjects = 0;
    const outcomes = { preview: 0, sam3d: 0, copy: 0, cache: 0, sf3d: 0, hull: 0, box: 0 };
    let sf3dModels = 0;
    for (const r of this.runs.values()) {
      if (r.cluster.memberIds.length > 1) dedupedObjects += r.cluster.memberIds.length;
      for (const id of r.cluster.memberIds) {
        const b = this.baseline.get(id)!;
        if (r.resolvedByCache && !r.ran) cache += b;
        else if (!r.done) deferred += b;
        else if (id === r.cluster.representativeId) called += b;
        else dedupe += b;
      }
    }
    for (const o of this.outcomes.values()) {
      if (o.status === 'generated') outcomes[o.source]++;
      else outcomes[o.status]++;
      if ((o.status === 'generated' && o.source === 'sf3d') || (o.status === 'preview' && o.preview.kind === 'mesh')) sf3dModels++;
    }
    const baselineCalls = called + dedupe + cache + deferred;
    const runs = [...this.runs.values()];
    return {
      objects: this.objects.size,
      clusters: this.runs.size,
      dedupedObjects,
      detachedByQa: this.detachedByQa,
      splitByUser: this.splitByUser,
      sam3dCalls: this.calls,
      baselineCalls,
      calledBaselineCalls: called,
      dedupeSavedCalls: dedupe,
      cacheSavedCalls: cache,
      deferredCalls: deferred,
      cacheOffers: this.cacheOffersShown,
      cacheAccepted: runs.filter((r) => r.resolvedByCache).length,
      onDemandTriggers: this.triggers,
      previews: { ...this.previews },
      previewFallbacks: this.previewFallbacks,
      outcomes,
      sf3d: { models: sf3dModels, background: this.sf3dBackground, skipped: { ...this.sf3dSkipped } },
      fallbacks: { ...this.fallbackCounts, reasons: { ...this.fallbackCounts.reasons } },
      fal: { failedCalls: this.falFailedCalls, blockedCalls: this.falBlockedCalls, billingReason: this.billingStop },
      costUsd: usd(this.calls),
      baselineCostUsd: usd(baselineCalls),
      savedUsd: usd(baselineCalls - this.calls),
    };
  }
}

