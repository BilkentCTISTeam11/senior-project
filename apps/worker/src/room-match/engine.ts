import { type ApprovedThresholds, MATCHER_EMBEDDING, type RoomMatchErrorCode, type RoomMatchPass } from '@keyif/jobs';
import { DETECTED_HINTS_VERSION, detectedCurtainQuestions, detectedOpeningRuns, detectedPlacementHints } from '@keyif/scene-engine';
import type { DetectionSummary, RoomDocument, RoomOpening } from '@keyif/scene-schema';
import type { CropReader } from './crop-reader.js';
import type { CatalogueReader } from './catalogue.js';
import { openingProposals, OPENINGS_PROPOSAL_MAX_BYTES, type OpeningProduct } from './core/openings.js';
import { candidateRows, laneSlugs, surfaceProposals } from './core/surface.js';
import { compatFor, CURTAIN_DOOR_MAX_WIDTH, kitchenCandidates, nestedInRoomPlanBox, objectsFromRoom, plausibilityRules, R1_DECIDE_MARGIN, R1_WEIGHTS, type MatchObject } from './core/objects.js';
import { APPROX_MIN_SIZE, buildPlan, DEFAULT_THRESHOLD, SIZE_ONLY_EXTRA } from './core/plan.js';
import { TAU } from './core/group.js';
import { DETECTOR_MASKED_FITS_AUTO, SIZE_AUTO_PARAMS } from './core/size-auto.js';
import { APP_RANGE, appearanceSims, AXIS_W, FIT_TOL, type Gallery, WEIGHTS_NO_PHOTO, WEIGHTS_PHOTO, type AppSims } from './core/score.js';
import type { CropRow } from './db.js';
import { objectVectors, type PhotoStats } from './photo.js';
import { buildProposal, proposalCounts, type DemotedObject } from './proposal.js';
import type { ImageEmbedder } from './vectors.js';

/**
 * The seam between the matcher's plumbing (queue, run record, status, retries) and its algorithm (M9-4 §3.5, phase P1b): `runMatch` below is the
 * P1b engine (core/ holds the pure algorithm, a port of tools/m9-match/m9_match/trial).
 *
 * Contract for the P1b implementation:
 *  - It is pure with respect to the database: it reads only what is in `input` and what the context hands it, and never writes. The
 *    plumbing writes the run row (`finishWithProposal`), so a result of a run that was superseded meanwhile is dropped.
 *  - It never writes a design or a room, and it never calls a paid or external service (§3.2: zero paid calls).
 *  - A deterministic refusal returns `{ kind: 'failed', ... }` (no retry). Throwing means "infrastructure problem, try again": the job is
 *    retried three times with backoff and then ends FAILED / RETRIES_EXHAUSTED.
 *  - The proposal holds ids, scores and room-local numbers only (no photo bytes, no world coordinates) and is at most 256 KB.
 *  - `partial: true` ends the run PARTIAL (over budget, some crops unreadable): it keeps what it has.
 */
export interface MatchRunKey {
  id: string;
  roomId: string;
  userId: string;
  pass: RoomMatchPass;
  docHash: string;
  cropHash: string;
  matcherVersion: string;
}

/** The per-room budget of §3.2. The CPU budget is set by the P0 measurement and is not part of P1a. */
export const MATCH_LIMITS = { maxCropsPerObject: 8, maxObjects: 64, maxCandidates: 3 } as const;

/**
 * M9-4 P3: what the plumbing found of the room's detection summary. `ok`: a valid summary. `invalid`: stored but failed the shared schema (no summary is
 * used, counted). `unreadable`: the read was refused (missing grant, table or column): the run ends PARTIAL without lane proposals. Absent: no summary
 * (the run is exactly what it was before P3).
 */
export type DetectionInput = { kind: 'ok'; summary: DetectionSummary } | { kind: 'invalid' } | { kind: 'unreadable'; code: string };

export interface MatchInput {
  run: MatchRunKey;
  /** The room document, already validated against the scene schema. */
  room: RoomDocument;
  /** P1d-2: the owner's approved thresholds for this version and embedder, resolved by the plumbing (`resolveThresholds`). Absent: no AUTO tier. */
  auto?: { configId: string; thresholds: ApprovedThresholds };
  /**
   * ROOM_MATCH_SIZE_AUTO (owner decision 2026-11-15): entries of the size basis that pass the size rule (core/size-auto.ts) get tier AUTO with `autoBasis: 'size'`.
   * The plumbing passes it only for a run whose account passed the gate (ROOM_DETECTOR) at the start of the job. Absent: exactly the proposal of before.
   */
  sizeAuto?: boolean;
  /**
   * ROOM_MATCH_SIZE_AUTO_AMBIGUOUS (owner decision 2026-11-15, only with `sizeAuto`): the rank-2 margin is not required, the best candidate is placed anyway
   * and marked `autoAmbiguous` when rivals of the same size exist. Candidates of equal score are then ordered by colour distance, size error, product id.
   */
  sizeAutoAmbiguous?: boolean;
  /**
   * ROOM_MATCH_SIZE_AUTO_MODE=fits (owner decision 2026-11-15, only with `sizeAuto`; implies the ambiguous behaviour): the best candidate is AUTO whenever it fits at scale 1
   * in its exact class, is not approximate and not GLB-sized - no axis tolerance, no rank-2 margin. An entry more than 3 cm / 5 % off is marked `autoLoose`.
   */
  sizeAutoFits?: boolean;
  /** The capture's detection summary, read separately from the room (see `getDetectionSummary`). */
  detection?: DetectionInput;
  /** Crop metadata rows of the room (empty for a SIZE run). Bytes come from `ctx.crops`. */
  crops: readonly CropRow[];
  limits: typeof MATCH_LIMITS;
}

export interface MatchContext {
  /** Reads one crop object with the matcher's read-only key. Absent when the private bucket is not configured (then PHOTO is PARTIAL at best). */
  crops: CropReader | undefined;
  signal?: AbortSignal;
  /** The matcher's read-only catalogue view (its own database role). A run cannot be made without it: its absence is a configuration problem and throws. */
  catalogue?: CatalogueReader;
  /** The image embedder (SigLIP 2 base). Absent: a PHOTO run is PARTIAL and carries the SIZE result (nothing is faked). */
  embedder?: ImageEmbedder;
  /** Yields to the event loop between groups and crops (default: setImmediate); a test passes a no-op. */
  yieldFn?: () => Promise<void>;
}

export type MatchResult =
  | { kind: 'proposal'; proposal: unknown; counts: Record<string, number>; params: Record<string, unknown>; catalogueVersion?: string; partial?: boolean }
  | { kind: 'failed'; errorCode: Extract<RoomMatchErrorCode, 'NOT_IMPLEMENTED' | 'INVALID_INPUT' | 'DEADLINE'> };

export type RunMatch = (input: MatchInput, ctx: MatchContext) => Promise<MatchResult>;


const setImmediateYield = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A captured object id the proposal can carry: the document schema only demands a non-empty string, but an id with a control character (NUL breaks jsonb) or an absurd length is refused. */
const safeObjectId = (id: string): boolean => id.length >= 1 && id.length <= 64 && ![...id].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

/** The parameters this version ranks with, stored on the run (`params`) so a proposal says what produced it. */
export const MATCH_PARAMS = {
  rankBy: 'raw' as const,
  threshold: DEFAULT_THRESHOLD,
  sizeOnlyExtra: SIZE_ONLY_EXTRA,
  tAuto: null,
  approximateMinSize: APPROX_MIN_SIZE,
  r1DecideMargin: R1_DECIDE_MARGIN,
  r1Weights: R1_WEIGHTS,
  groupTau: TAU,
  weightsPhoto: WEIGHTS_PHOTO,
  weightsNoPhoto: WEIGHTS_NO_PHOTO,
  appearanceRange: { siglip2: APP_RANGE.siglip2 },
  axisWeightsWhd: AXIS_W,
  fitTolWhd: FIT_TOL,
  embedding: MATCHER_EMBEDDING,
  detectedHintsVersion: DETECTED_HINTS_VERSION,
  detectorMaskedFitsAuto: DETECTOR_MASKED_FITS_AUTO,
} as const;

/**
 * The P1b engine (spec 3.5): eligibility and plausibility rules (R1 to R4), duplicate grouping (C), nearest-look ranking against the catalogue (B)
 * at scale 1, tiers (never AUTO: T_auto is null), a proposal of ids and numbers. SIZE: geometry, colour and category only. PHOTO: the same plus the
 * SigLIP 2 vectors of the object's crops against the catalogue photos; without an embedder or bucket it is PARTIAL and equals the SIZE result.
 * Reads the room and the catalogue only; writes nothing and calls nothing external.
 */
export const runMatch: RunMatch = async (input, ctx) => {
  if (!ctx.catalogue) throw new Error('the matcher has no catalogue reader');
  const baseYield = ctx.yieldFn ?? setImmediateYield;
  // The per-job deadline (ctx.signal) is checked at every yield: an aborted run throws (infrastructure: the job retries) instead of holding the lock.
  const yieldFn = async () => { await baseYield(); if (ctx.signal?.aborted) throw new Error('aborted'); };
  const { room, limits } = input;
  if (room.capturedObjects.some((o) => !safeObjectId(o.id))) return { kind: 'failed', errorCode: 'INVALID_INPUT' };
  const partialReasons: string[] = [];

  // M9-7b: the detector hints, computed once here and carried in the proposal (the web applies what the worker decided). An interior door narrower than
  // 1.2 m is never a binding target for a curtain (review B1: the 0.4 m reach would otherwise bind a curtain to a door it barely covers or does not touch).
  // R3 below still demotes the curtain that sits over such a door; one that also reaches a window binds to the window.
  const rejectNarrowDoor = (op: RoomOpening) => op.type === 'DOOR' && op.width < CURTAIN_DOOR_MAX_WIDTH;
  const hints = detectedPlacementHints(room, { rejectOpening: rejectNarrowDoor });
  const { objects: all, capped } = objectsFromRoom(room, limits.maxObjects, hints);
  if (capped > 0) partialReasons.push('objects over the per-room cap were not matched');

  // R4 and R5 (and, before S1c, R3) demote an object to KEEP before anything is grouped (a detector false positive must not shape a group).
  const demoted: DemotedObject[] = [];
  const demotedIds = new Set<string>();
  for (const o of all) {
    if (!o.replaceable) continue;
    // S1c (owner Q1 (c), spec 3.2b): R3 (a curtain box over a narrow interior door is a detector false positive) is no longer a silent KEEP. Such a curtain binds to no
    // opening, so it is ASKED about with the other unbound curtains of its wall ("is there a window or a balcony door behind it?"), see `askedCurtains` below.
    if (!nestedInRoomPlanBox(o, all)) continue;
    demoted.push({ id: o.id, reasonCode: 'R4', reasonTr: 'Başka bir eşyanın kutusunun içinde: kutu kalsın' });
    demotedIds.add(o.id);
  }
  // R5: the second box of one floor or ceiling item (the hint names the kept twin). Never when the kept one is itself a box that stays (R3/R4) or not replaceable.
  const absorbs = new Map<string, string[]>();
  const replaceableIds = new Set(all.filter((o) => o.replaceable).map((o) => o.id));
  for (const o of all) {
    const keptId = o.hint?.duplicateOf;
    if (!keptId || !o.replaceable || demotedIds.has(o.id) || demotedIds.has(keptId) || !replaceableIds.has(keptId)) continue;
    demoted.push({ id: o.id, reasonCode: 'R5', reasonTr: 'Aynı eşyanın ikinci kutusu: kutu kalsın' });
    demotedIds.add(o.id);
    absorbs.set(keptId, [...(absorbs.get(keptId) ?? []), o.id]);
  }
  const planObjects = all.filter((o) => !demotedIds.has(o.id));
  const kitchen = kitchenCandidates(planObjects);

  const detection = input.detection;
  const laneRows = detection?.kind === 'ok' ? candidateRows(detection.summary) : [];
  const catalogue = await ctx.catalogue.load((childrenOf) => {
    const slugs = new Set<string>();
    for (const o of planObjects) if (o.replaceable) for (const s of Object.keys(compatFor(o.category, childrenOf))) slugs.add(s);
    // R1 compares a hood box with air conditioners (photo evidence) and may re-class it: the AC slugs are needed whenever a hood is in the room.
    if (planObjects.some((o) => o.category.startsWith('appliances.range_hood'))) for (const s of Object.keys(compatFor('climate.air_conditioner', childrenOf))) slugs.add(s);
    // P3: the lane classes with items add their slug and every descendant (only then: a room without a summary loads exactly what it did before).
    for (const row of laneRows) for (const s of laneSlugs(row.key, childrenOf).slugs) slugs.add(s);
    return slugs;
  });

  // PHOTO: one vector per object from its crops.
  let objVecs: Map<string, Float32Array> | undefined;
  let photo: PhotoStats | undefined;
  const embedder = ctx.embedder && ctx.embedder.model === MATCHER_EMBEDDING.model && ctx.embedder.revision === MATCHER_EMBEDDING.revision ? ctx.embedder : undefined;
  if (input.run.pass === 'PHOTO') {
    if (!embedder || !ctx.crops) partialReasons.push(!ctx.crops ? 'no private bucket settings: crops were not read' : 'no image embedder: photos were not compared');
    else {
      const ids = planObjects.filter((o) => o.replaceable).sort((a, b) => b.w * b.h * b.d - a.w * a.h * a.d || (a.id < b.id ? -1 : 1)).map((o) => o.id);
      const res = await objectVectors(input.crops, ids, {
        reader: ctx.crops, embedder, scope: { userId: input.run.userId, roomId: input.run.roomId }, maxCropsPerObject: limits.maxCropsPerObject, signal: ctx.signal, yieldFn,
      });
      objVecs = res.vecs;
      photo = res.stats;
      if (res.stats.budgetHit) partialReasons.push('photo budget reached');
      if (res.stats.cropsFailed > 0) partialReasons.push('some crops could not be read or embedded');
    }
  }

  // Galleries (catalogue photo vectors) per category that has an object with a vector; loaded before the plan, which is synchronous per group.
  const galleries = new Map<string, Gallery>();
  if (objVecs?.size) {
    for (const o of planObjects) {
      if (!objVecs.has(o.id) || galleries.has(o.category)) continue;
      const slugs = new Set(Object.keys(compatFor(o.category, catalogue.childrenOf)));
      const ids = catalogue.products.filter((p) => slugs.has(p.slug)).map((p) => p.productId);
      galleries.set(o.category, await ctx.catalogue.gallery(ids, MATCHER_EMBEDDING.model, MATCHER_EMBEDDING.revision));
    }
  }
  // R1 photo evidence: how much a hood box's crops look like catalogue air conditioners rather than hoods (best catalogue photo of each kind).
  const galleryOf = async (category: string) => {
    let g = galleries.get(category);
    if (!g) {
      const slugs = new Set(Object.keys(compatFor(category, catalogue.childrenOf)));
      g = await ctx.catalogue!.gallery(catalogue.products.filter((p) => slugs.has(p.slug)).map((p) => p.productId), MATCHER_EMBEDDING.model, MATCHER_EMBEDDING.revision);
      galleries.set(category, g);
    }
    return g;
  };
  const photoAcMinusHood = new Map<string, number>();
  for (const o of planObjects) {
    const v = objVecs?.get(o.id);
    if (!v || !o.category.startsWith('appliances.range_hood')) continue;
    const best = (g: Gallery) => Math.max(-1, ...[...g.best(v).values()].map(([cos]) => cos));
    const [acGal, hoodGal] = [await galleryOf('climate.air_conditioner'), await galleryOf(o.category)];
    if (acGal.size && hoodGal.size) photoAcMinusHood.set(o.id, best(acGal) - best(hoodGal));
  }
  const conflicts = plausibilityRules(planObjects, { ceilingHeight: room.ceilingHeight, photoAcMinusHood });
  // A hood box the evidence clearly says is the air conditioner is matched as one; one that stays undecided is asked about, with no preselected answer.
  const decidedAc = conflicts.filter((c) => c.rule === 'R1' && c.decision === 'decided' && c.chosen === 'climate.air_conditioner');
  // With a separate AC object beside it the hood box is the same unit read twice: it stays a box and the real AC carries the match.
  const reclassDuplicate = new Set(decidedAc.filter((c) => c.members.length > 1).map((c) => c.members[0]!));
  const reclass = new Set(decidedAc.filter((c) => c.members.length === 1).map((c) => c.members[0]!));
  for (const id of reclassDuplicate) demoted.push({ id, reasonCode: 'R1_AC_DUPLICATE', reasonTr: 'Aynı klima iki kez algılanmış: kutu kalsın, klima ayrı eşleştirildi' });
  const reclassified = planObjects.filter((o) => !reclassDuplicate.has(o.id)).map((o) => (reclass.has(o.id) ? { ...o, category: 'climate.air_conditioner' } : o));
  // M9-7b: the curtains bound to one opening are ONE run, built before grouping: the leader (the widest) enters the plan alone with the run's dims and
  // place, the others leave it and follow its choice. Boxes the plan keeps for another reason (R3/R4/R5, LOW quality, not replaceable) join no run.
  const usable = new Set(reclassified.filter((o) => o.replaceable && o.hint?.hintQuality !== 'LOW').map((o) => o.id));
  const runs = detectedOpeningRuns(room, hints, { exclude: new Set([...hints.keys()].filter((id) => !usable.has(id))) });
  const fixedRuns = new Map<string, { x: number; z: number; width: number; members: string[] }>();
  const runMembers = new Map<string, string[]>();
  const runLeader = new Map<string, (typeof runs)[number]>();
  const followers = new Set<string>();
  for (const run of runs) {
    runLeader.set(run.leaderId, run);
    fixedRuns.set(run.leaderId, { x: run.x, z: run.z, width: run.width, members: [...run.memberIds] });
    runMembers.set(run.leaderId, run.memberIds.filter((id) => id !== run.leaderId));
    for (const id of run.memberIds) if (id !== run.leaderId) followers.add(id);
  }
  // S1c: the unbound curtains of one wall (no opening to bind to, and not a box that stays for another reason) are ONE question: leader the widest, the others follow it.
  // They are planned like an opening run (the leader alone, with the span's dims and place), and the proposal turns the leader's entry into the question.
  const askable = new Set(reclassified.filter((o) => o.replaceable && o.category.startsWith('textiles.curtain') && o.source === 'DETECTOR' && !followers.has(o.id) && !runLeader.has(o.id)
    && o.hint !== undefined && !o.hint.opening && o.hint.reasons.includes('NO_OPENING') && !o.hint.reasons.includes('INSIDE_ROOMPLAN')).map((o) => o.id));
  const questions = detectedCurtainQuestions(room, hints, askable);
  const curtainQuestions = new Set<string>();
  for (const q of questions) {
    curtainQuestions.add(q.leaderId);
    runLeader.set(q.leaderId, { rotationY: q.rotationY, x: q.x, z: q.z, width: q.width, h: q.h, d: q.d } as (typeof runs)[number]);
    fixedRuns.set(q.leaderId, { x: q.x, z: q.z, width: q.width, members: [...q.memberIds] });
    runMembers.set(q.leaderId, q.memberIds.filter((id) => id !== q.leaderId));
    for (const id of q.memberIds) if (id !== q.leaderId) followers.add(id);
  }
  const matchObjects = reclassified.filter((o) => !followers.has(o.id)).map((o) => {
    const run = runLeader.get(o.id);
    return run ? { ...o, w: run.width, h: run.h, d: run.d, x: run.x, z: run.z, rotationY: run.rotationY } : o;
  });
  const vecOf = (id: string) => objVecs?.get(id);
  const appearance = (memberIds: readonly string[], category: string): AppSims => {
    const gal = galleries.get(category);
    if (!gal || !gal.size) return {};
    return appearanceSims({ siglip2: gal }, memberIds.flatMap((m) => (vecOf(m) ? [{ siglip2: vecOf(m)! }] : [])));
  };

  const sizeAutoFits = input.sizeAuto === true && input.sizeAutoFits === true;
  const sizeAutoAmbiguous = sizeAutoFits || (input.sizeAuto === true && input.sizeAutoAmbiguous === true);
  const plan = await buildPlan(matchObjects, {
    products: catalogue.products, childrenOf: catalogue.childrenOf, productColours: catalogue.colours, objVecs, appearance,
    rankBy: MATCH_PARAMS.rankBy, top: limits.maxCandidates, missingVector: 'size-only', yieldFn, ...(fixedRuns.size ? { fixedRuns } : {}), ...(sizeAutoAmbiguous ? { tieColour: true } : {}),
  });

  const captured = new Map(room.capturedObjects.map((c) => [c.id, c]));
  const proposal = buildProposal({
    roomId: input.run.roomId, docHash: input.run.docHash, pass: input.run.pass, objects: matchObjects, captured, plan, conflicts, kitchen, demoted, templates: catalogue.proxyTemplates,
    hints, runMembers, absorbs, curtainQuestions,
    ...(input.auto ? { auto: { thresholds: input.auto.thresholds, userId: input.run.userId, matcherVersion: input.run.matcherVersion } } : {}),
    ...(input.sizeAuto ? { sizeAuto: true } : {}),
    ...(sizeAutoAmbiguous ? { sizeAutoAmbiguous: true } : {}),
    ...(sizeAutoFits ? { sizeAutoFits: true } : {}),
  });
  // P2: doors and windows (finish suggestion, products within 5 cm, glass question). The room is only read.
  let openingStats = { openings: 0, openingsWithCandidates: 0, openingsFinish: 0, openingsSkipped: 0 };
  if (room.openings.some((o) => o.type === 'DOOR' || o.type === 'WINDOW')) {
    // A failed read (the role lacks the grant, a deploy order slip) costs the door/window proposals only: the objects stay and the run is PARTIAL.
    let products: OpeningProduct[] | undefined = [];
    try {
      if (ctx.catalogue.openingProducts) products = await ctx.catalogue.openingProducts();
    } catch (e) {
      // Only a missing privilege, table or column degrades (the deploy-order slip); a dropped connection or a timeout is infrastructure: the job retries.
      const sqlState = (e as { code?: unknown } | null)?.code;
      if (sqlState !== '42501' && sqlState !== '42P01' && sqlState !== '42703') throw e;
      products = undefined;
      partialReasons.push(`door and window products could not be read (${sqlState})`);
    }
    if (products) {
      const { items, skipped } = openingProposals(room, products, new Set(room.capturedObjects.map((c) => c.id)));
      // The run fails when the proposal is over the size limit: the openings give way before the objects do.
      if (items.length > 0 && Buffer.byteLength(JSON.stringify({ ...proposal, openings: items })) <= OPENINGS_PROPOSAL_MAX_BYTES) proposal.openings = items;
      else if (items.length > 0) partialReasons.push('door and window proposals dropped: proposal too large');
      openingStats = { openings: items.length, openingsWithCandidates: items.filter((i) => i.candidates.length > 0).length, openingsFinish: items.filter((i) => i.finish).length, openingsSkipped: skipped };
    }
  }
  // P3: table and shelf items from the capture's detection summary (size-only, approximate). Read-only; nothing is applied. The size guard runs after the
  // openings, and the lane proposals are dropped first (objects and openings stay).
  let surfaceStats: Record<string, number> = {};
  if (detection?.kind === 'unreadable') partialReasons.push(`detection summary could not be read (${detection.code})`);
  else if (detection?.kind === 'invalid') surfaceStats = { detectionSummaryInvalid: 1 };
  else if (detection?.kind === 'ok') {
    const { items, skipped } = surfaceProposals(room, detection.summary, catalogue.products, catalogue.childrenOf);
    if (items.length > 0 && Buffer.byteLength(JSON.stringify({ ...proposal, surface: items })) <= OPENINGS_PROPOSAL_MAX_BYTES) proposal.surface = items;
    else if (items.length > 0) partialReasons.push('table and shelf item proposals dropped: proposal too large');
    const kept = proposal.surface ?? [];
    surfaceStats = { surface: kept.length, surfaceWithCandidates: kept.filter((i) => i.candidates.length > 0).length, surfaceSkipped: skipped, ...(items.length > kept.length ? { surfaceDropped: items.length - kept.length } : {}) };
  }
  const counts = proposalCounts(proposal, {
    ...openingStats, ...surfaceStats,
    objects: all.length, objectsCapped: capped, groups: plan.length, products: catalogue.products.length,
    productsBoundsMismatch: catalogue.boundsMismatch, photoObjects: photo?.objectsWithVectors ?? 0, photoCrops: photo?.cropsEmbedded ?? 0, photoCropsFailed: photo?.cropsFailed ?? 0, conflicts: conflicts.length, lowQuality: [...hints.values()].filter((h) => h.hintQuality === 'LOW').length, lowQualityShare: hints.size ? Math.round(([...hints.values()].filter((h) => h.hintQuality === 'LOW').length / hints.size) * 1000) / 1000 : 0, hinted: hints.size, r5: demoted.filter((d) => d.reasonCode === 'R5').length, openingRuns: runs.length, curtainQuestions: curtainQuestions.size, boundCurtains: [...hints.values()].filter((h) => h.opening).length, levelEntries: [...hints.values()].filter((h) => h.level).length, r1Decided: conflicts.filter((c) => c.rule === 'R1' && c.decision === 'decided').length, demoted: demoted.length, productsWithColour: catalogue.colours.size,
  });
  const result: MatchResult = {
    kind: 'proposal', proposal, counts, params: { ...MATCH_PARAMS, ...(input.auto ? { tAuto: input.auto.thresholds.tAuto, autoConfigId: input.auto.configId } : {}), ...(input.sizeAuto ? { sizeAuto: { ...SIZE_AUTO_PARAMS, ...(sizeAutoAmbiguous ? { ambiguous: true } : {}), ...(sizeAutoFits ? { fits: true } : {}) } } : {}), partialReasons }, catalogueVersion: catalogue.version, ...(partialReasons.length ? { partial: true } : {}),
  };
  return result;
};

export type { MatchObject };
