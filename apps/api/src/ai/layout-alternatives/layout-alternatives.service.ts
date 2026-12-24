import { createHash } from 'node:crypto';
import {
  constraintsHash, effectiveRoom, withExternalDims, withSnappedLayer,
  type LayoutAlternativesInput, type LayoutAlternativesResult, type ProductDims,
} from '@keyif/scene-engine';
import { SceneDocumentSchema, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { BadRequestException, ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { InteractionType, type AiLayoutProposal, type Design, type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DesignsService } from '../../rooms/designs.service';
import { sceneDigestOf } from '../propose/action-plan';
import { canonicalJson } from '../propose/input-hash';
import { textOfStoredContent } from '../propose/user-turn';
import { buildLayoutRequest, chatLayoutProfile, resolveLayoutRequest, storedLayoutRequestOf, type LayoutBalance, type LayoutRequestIntent } from '../chat/layout-alternatives-request';
import type { InteractionContext } from '../propose/interaction-context';
import { unreachableOpeningIdsOf } from '../propose/plan-proposal';
import { finalPhysicalSafetyGate, finalSaveGate } from '../propose/save-gate';
import type { PooledLayoutRunner } from '../propose/solver-runner';
import { LAYOUT_ALTERNATIVES_POLICY } from './layout-alternatives.verify-task';
import { LAYOUT_ALTERNATIVES_APPLY_GATE, LAYOUT_ALTERNATIVES_RUNNER, type AlternativesApplyGate } from './layout-alternatives.gate';
import { chatLayoutConstraints, isLayoutPresetId, isLayoutProfileId, LAYOUT_PRESETS, layoutProfile } from './layout-alternatives.presets';
import { z } from 'zod';

/** The retention and size bounds of the dev table. */
export const LAYOUT_PROPOSAL_KEEP_DECIDED = 5;
export const LAYOUT_PROPOSAL_MAX_BYTES = 2_000_000;
/** What the service needs of a runner: a PooledLayoutRunner (the dedicated alternatives pool in the module). */
export type AlternativesRunner = Pick<PooledLayoutRunner, 'workers' | 'alternatives' | 'verify'>;
const sha256 = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex');
const chatRequestCutoff = () => new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
const chatRequestInput = z.strictObject({
  chatRequestId: z.string().uuid(), confirmedScope: z.literal('whole-room'), confirmedBalance: z.enum(['symmetric', 'asymmetric']).optional(),
});
const presetInput = z.strictObject({ preset: z.string(), profile: z.string().optional() });
const err = (status: 404 | 409 | 422 | 503, code: string, message: string, details?: unknown): HttpException => {
  const body = { code, message, ...(details !== undefined ? { details } : {}) };
  return status === 404 ? new NotFoundException(body) : status === 409 ? new ConflictException(body) : status === 503 ? new ServiceUnavailableException(body) : new UnprocessableEntityException(body);
};

/** One stored candidate: the exact full scene plus its sha256 digest and the engine's verification summary (see `LayoutAlternative`). */
type StoredCandidate = LayoutAlternativesResult['alternatives'][number] & { sceneDigest: string };
interface StoredCandidates { digest: string; list: StoredCandidate[] }
type ApiTimings = { loadMs: number; runMs: number; persistMs: number; totalMs: number };

type Verification = LayoutAlternativesResult['reference']['verification'];
/** Payload bounds of the policy summary (the engine itself is bounded by doors x seats and the advisory issue count; these are hard stops). */
const MAX_ROUTES = 48, MAX_ADVISORY = 32, MAX_CONTRADICTIONS = 16, MAX_HARD_IDS = 16;
/** One required route as shown to a person: the verdict and the width it was judged at; the pinch is a diagnostic only (never a verdict). */
export interface RouteView { verdict: 'pass' | 'fail' | 'uncertain'; widthM: number; door: string; item: string; bandM?: readonly [number, number]; reason?: string; pinch?: { atX: number; atZ: number; clearanceM: number } }
export interface AdvisoryEntryView { id: string; kind: 'floor' | 'circulation'; ruleId: string; unit: string; baseline?: number; candidate?: number }
/** The s4.5 policy summary of one layout (a candidate or the current reference). */
export interface PolicyView {
  hard: { status: 'pass' | 'fail' | 'uncertain' | 'contradictory'; failed: string[]; uncertain: string[]; contradictory: string[] };
  advisory: { status: 'pass' | 'fail' | 'unmeasured'; preexisting: AdvisoryEntryView[]; resolved: AdvisoryEntryView[]; introduced: AdvisoryEntryView[]; worsened: AdvisoryEntryView[];
    tradeOff: { resolved: string[]; introducedOrWorsened: string[] } | null; unmeasured: string[]; counts: { preexisting: number; resolved: number; introduced: number; worsened: number };
    /** True when any entry list above was cut at the bound (the counts stay complete). */
    truncated: boolean };
  contradictions: { kind: string; itemId: string; regionId: string }[];
  routes: RouteView[];
  routesTruncated: boolean;
  /** Untruncated route counts (the list above puts failing and undecided routes first, then clear ones, and is cut at the bound). */
  routesTotal: number; routesFailing: number; routesUncertain: number;
}

export interface LayoutAlternativesView {
  /** null when nothing was stored (no alternative was found: nothing is persisted and no earlier proposal is superseded). */
  proposalId: string | null; designId: string; baseVersion: number; status: string; preset: string; profile: unknown; applyGate: AlternativesApplyGate;
  /** False while the apply gate is blocked or the proposal is no longer open. */
  applicable: boolean;
  reference: Omit<LayoutAlternativesResult['reference'], 'verification'> & { applicable: false; verification: Omit<Verification, 'hard' | 'advisory' | 'contradictions' | 'routes'> } & PolicyView;
  alternatives: (Omit<StoredCandidate, 'verification'> & { verification: Omit<Verification, 'hard' | 'advisory' | 'contradictions' | 'routes'>; applicable: boolean } & PolicyView)[];
  pipelineStatus: string;
  rejected: unknown; diagnostics: unknown; knowledge: unknown; missingEvidence: unknown; timings: unknown; apiTimings: unknown; inline: boolean;
  acceptedCandidateId: string | null; acceptedVersion: number | null; undoneVersion: number | null;
}

/**
 * S4.5 Phase B (dev only, behind AI_DESIGN_ALTERNATIVES_DEV): the materialized layout proposal. The server authors the constraints (a
 * preset id selects a server function), runs the engine pipeline on the solver pool, stores the exact candidate scenes, and applies one only
 * through the same versioned save path as a manual save after re-verifying the whole materialized scene against the CURRENT design.
 */
@Injectable()
export class LayoutAlternativesService {
  private readonly logger = new Logger('AiLayoutAlternatives');

  constructor(
    private readonly prisma: PrismaService,
    private readonly designs: DesignsService,
    @Inject(LAYOUT_ALTERNATIVES_RUNNER) private readonly runner: AlternativesRunner,
    @Inject(LAYOUT_ALTERNATIVES_APPLY_GATE) private readonly gate: AlternativesApplyGate,
  ) {}

  // ------------------------------------------------------------------------------------------------------------------------------
  // create / read
  // ------------------------------------------------------------------------------------------------------------------------------
  /** The pipeline and the approve-time verification never run on the event loop: with AI_SOLVER_WORKERS=0 the routes answer 503 ALT_POOL_REQUIRED. */
  private requirePool(): void {
    if (this.runner.workers < 1) throw err(503, 'ALT_POOL_REQUIRED', 'Layout alternatives need a solver worker pool (AI_SOLVER_WORKERS >= 1).');
  }

  private async sourceMessage(userId: string, conversationId: string, messageId: string) {
    return this.prisma.aiChatMessage.findFirst({
      where: { id: messageId, conversationId, role: 'user', createdAt: { gte: chatRequestCutoff() }, conversation: { userId, deletedAt: null } },
      select: { content: true, createdAt: true },
    });
  }

  /** The candidate scope and profile claims from the model are evidence for review, not authority. */
  async prepareChatRequest(userId: string, designId: string, source: { conversationId: string; messageId: string },
    intent: LayoutRequestIntent, interaction?: InteractionContext) {
    const message = await this.sourceMessage(userId, source.conversationId, source.messageId);
    if (!message || intent.scope !== 'whole-room' || intent.unsupported.length) return;
    const requestText = textOfStoredContent(message.content);
    const design = await this.designs.owned(userId, designId);
    const selectedItemIds = [...new Set(interaction?.selectedItemIds ?? [])].sort();
    if (selectedItemIds.length && (interaction?.designId !== design.id || interaction.designVersion !== design.version)) return;
    const ctx = await this.context(design);
    const protectedItemIds = resolveLayoutRequest(intent, requestText, ctx.room, ctx.scene, ctx.products, selectedItemIds);
    if (!protectedItemIds || !chatLayoutConstraints({ ...ctx, baseVersion: design.version }, protectedItemIds).movable.length) return;
    return buildLayoutRequest({
      designId, baseVersion: design.version, baselineDigest: sceneDigestOf(design.scene as SceneDocument),
      userMessageId: source.messageId, requestText, intent, selectedItemIds, protectedItemIds,
    });
  }

  private assertChatRevision(design: Pick<Design, 'version' | 'scene'>, request: { baseVersion: number; baselineDigest: string }) {
    if (design.version !== request.baseVersion || sceneDigestOf(design.scene as SceneDocument) !== request.baselineDigest) {
      throw err(409, 'ALT_STALE', 'The design changed after this chat request. Ask for alternatives again in the current design.',
        { baseVersion: request.baseVersion, currentVersion: design.version });
    }
  }

  private async chatAuthorization(userId: string, design: Design, ctx: Awaited<ReturnType<LayoutAlternativesService['context']>>,
    requestId: string, confirmedBalance?: LayoutBalance) {
    const missing = () => err(404, 'ALT_CHAT_REQUEST_NOT_FOUND', 'This chat request is unavailable. Ask for alternatives again in the current design.');
    const row = await this.prisma.aiChatMessage.findFirst({
      where: { id: requestId, role: 'assistant', truncated: false, createdAt: { gte: chatRequestCutoff() }, conversation: { userId, deletedAt: null } },
      select: { conversationId: true, content: true, createdAt: true },
    });
    const request = row && storedLayoutRequestOf(row.content);
    if (!row || !request || request.designId !== design.id) throw missing();
    this.assertChatRevision(design, request);
    const message = await this.sourceMessage(userId, row.conversationId, request.userMessageId);
    if (!message || message.createdAt > row.createdAt || textOfStoredContent(message.content) !== request.requestText) throw missing();
    const protectedIds = resolveLayoutRequest(request.intent, request.requestText, ctx.room, ctx.scene, ctx.products, request.selectedItemIds);
    if (!protectedIds || sha256(protectedIds) !== sha256(request.protectedItemIds)) {
      throw err(409, 'ALT_STALE', 'Protected items or preferences no longer match this chat request. Ask for alternatives again.');
    }
    if (confirmedBalance !== undefined && request.intent.preference?.balance !== confirmedBalance) {
      throw err(409, 'ALT_CHAT_CONFIRMATION_MISMATCH', 'The preference does not match the chat request. Review the card and confirm again.');
    }
    return {
      request, selection: chatLayoutConstraints({ ...ctx, baseVersion: design.version }, protectedIds),
      profile: confirmedBalance ? chatLayoutProfile(userId, requestId, request, confirmedBalance, message.createdAt) : undefined,
    };
  }

  async create(userId: string, designId: string, dto: { preset?: string; profile?: string; chatRequestId?: string; confirmedScope?: string; confirmedBalance?: LayoutBalance }): Promise<LayoutAlternativesView> {
    const started = Date.now();
    this.requirePool();
    const body = Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== undefined));
    const chatInput = chatRequestInput.safeParse(body);
    const manual = presetInput.safeParse(body);
    const fixture = manual.success && isLayoutPresetId(manual.data.preset) && (manual.data.profile === undefined || isLayoutProfileId(manual.data.profile))
      ? { preset: manual.data.preset, profile: isLayoutProfileId(manual.data.profile) ? manual.data.profile : undefined } : undefined;
    if (!chatInput.success && !fixture) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Choose a preset or confirm an issued chat request.' });
    const design = await this.designs.owned(userId, designId);
    const ctx = await this.context(design);
    const chatRequestId = chatInput.success ? chatInput.data.chatRequestId : undefined;
    const confirmedBalance = chatInput.success ? chatInput.data.confirmedBalance : undefined;
    const chat = chatRequestId ? await this.chatAuthorization(userId, design, ctx, chatRequestId, confirmedBalance) : undefined;
    const preset = chat ? 'chat' : fixture!.preset;
    const proposed = chat?.selection ?? LAYOUT_PRESETS[fixture!.preset]({ ...ctx, baseVersion: design.version });
    const { constraints, movable } = proposed;
    if (movable.length === 0) throw err(422, 'ALT_NOTHING_TO_ARRANGE', 'No eligible item can be rearranged in this scope.');
    const loaded = chat ? chat.profile : fixture?.profile ? layoutProfile(fixture.profile, userId) : undefined;
    const assertSameConfirmation = (previous: AiLayoutProposal) => {
      if (sha256(previous.profileRef) !== sha256(loaded?.ref ?? null)) {
        throw err(409, 'ALT_CHAT_CONFIRMATION_MISMATCH', 'This request already has a proposal with a different preference choice. Ask for alternatives again.');
      }
    };
    if (chatRequestId) {
      const previous = await this.prisma.aiLayoutProposal.findFirst({ where: { id: chatRequestId, userId, designId } });
      if (previous) {
        assertSameConfirmation(previous);
        return this.view(previous);
      }
    }
    const loadMs = Date.now() - started;

    const input: LayoutAlternativesInput = {
      room: ctx.room, roomId: design.roomId, products: ctx.products, baseline: ctx.scene, constraints, mode: 'absolute',
      ...(loaded ? { profile: loaded.profile } : {}), catalogueTagsAvailable: false, budget: { deadlineMs: 8_000 },
      // the server sets the policy (never the client): hard / advisory split, analytic routes, contradictions; the reference is verified under it too
      verifyOptions: { policy: LAYOUT_ALTERNATIVES_POLICY },
    };
    const t1 = Date.now();
    const { result, inline } = await this.runner.alternatives(input);
    const runMs = Date.now() - t1;
    if (result.status === 'error' || result.status === 'invalid_input') {
      this.logger.warn({ code: 'AI_LAYOUT_ALT_FAILED', status: result.status, error: result.diagnostics.error ?? null, inline });
      throw err(422, 'ALT_GENERATION_FAILED', 'The layout alternatives could not be generated.', { status: result.status });
    }

    const list: StoredCandidate[] = result.alternatives.map((a) => ({ ...a, sceneDigest: sceneDigestOf(a.scene) }));
    const candidates: StoredCandidates = { digest: sha256(list), list };
    const knowledgeJson = {
      pipelineStatus: result.status, knowledge: result.knowledge, missingEvidence: result.missingEvidence, rejected: result.rejected, diagnostics: result.diagnostics,
      timings: result.timings, inline, constraintsHash: result.constraintsHash, ...(chatRequestId ? { chatRequestId, confirmedBalance: confirmedBalance ?? null } : {}),
    };
    const baselineScene = design.scene;
    const data = {
      ...(chatRequestId ? { id: chatRequestId } : {}),
      userId, designId, baseVersion: design.version, baselineSceneDigest: sceneDigestOf(baselineScene as SceneDocument), baselineScene: baselineScene as Prisma.InputJsonValue, preset,
      constraintsJson: constraints as unknown as Prisma.InputJsonValue, constraintsDigest: sha256(constraints),
      ...(loaded ? { profileRef: loaded.ref as unknown as Prisma.InputJsonValue } : {}),
      knowledgeJson: knowledgeJson as unknown as Prisma.InputJsonValue, candidatesJson: candidates as unknown as Prisma.InputJsonValue,
      referenceJson: result.reference as unknown as Prisma.InputJsonValue, status: 'open',
    };
    if (chat) this.assertChatRevision(await this.designs.owned(userId, designId), chat.request);
    // No alternative: nothing is stored and no earlier open proposal is superseded; the diagnostics come back with proposalId null.
    if (list.length === 0) {
      return this.view({ ...data, id: null, createdAt: new Date(), decidedAt: null, acceptedCandidateId: null, acceptedVersion: null, acceptedSceneDigest: null, undoneVersion: null, profileRef: loaded?.ref ?? null } as never,
        { loadMs, runMs, persistMs: 0, totalMs: Date.now() - started });
    }
    if (JSON.stringify(data).length > LAYOUT_PROPOSAL_MAX_BYTES) throw err(422, 'ALT_TOO_LARGE', 'The proposal is too large to store.');
    const t2 = Date.now();
    const row = await this.prisma.$transaction(async (tx) => {
      // serialises concurrent creates of one design, so at most one proposal stays open
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${designId}))`;
      if (chatRequestId && chat) {
        const current = await tx.design.findFirst({ where: { id: designId, userId, deletedAt: null }, select: { version: true, scene: true } });
        if (!current) throw err(404, 'NOT_FOUND', 'Design not found.');
        this.assertChatRevision(current, chat.request);
        const previous = await tx.aiLayoutProposal.findFirst({ where: { id: chatRequestId, userId, designId } });
        if (previous) {
          assertSameConfirmation(previous);
          return previous;
        }
      }
      await tx.aiLayoutProposal.updateMany({ where: { userId, designId, status: 'open' }, data: { status: 'superseded', decidedAt: new Date() } });
      const created = await tx.aiLayoutProposal.create({ data });
      // retention: keep the newest few decided rows of this user and design
      const old = await tx.aiLayoutProposal.findMany({
        where: { userId, designId, status: { in: ['superseded', 'rejected'] } }, orderBy: { createdAt: 'desc' }, skip: LAYOUT_PROPOSAL_KEEP_DECIDED, select: { id: true },
      });
      if (old.length) await tx.aiLayoutProposal.deleteMany({ where: { userId, designId, id: { in: old.map((r) => r.id) } } });
      return created;
    });
    const api: ApiTimings = { loadMs, runMs, persistMs: Date.now() - t2, totalMs: Date.now() - started };
    this.logger.log({ code: 'AI_LAYOUT_ALT', status: result.status, alternatives: list.length, inline, workers: this.runner.workers, timings: result.timings, api });
    return this.view(row, api);
  }

  async get(userId: string, designId: string, proposalId: string): Promise<LayoutAlternativesView> {
    await this.designs.owned(userId, designId);
    return this.view(await this.load(userId, designId, proposalId));
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // approve
  // ------------------------------------------------------------------------------------------------------------------------------
  /**
   * What still runs on the event loop here: `evaluate`, `assertProductRules`, `prepareSave` and `commitPrepared`, i.e. the costs of the existing
   * manual save path. The pipeline and the verification run on the dedicated solver pool.
   */
  async approve(userId: string, designId: string, proposalId: string, candidateId: string, capabilities: ReadonlySet<string> = new Set()) {
    const row = await this.load(userId, designId, proposalId);
    if (this.gate !== 'open') throw err(409, 'ALT_APPLY_BLOCKED', 'Applying layout alternatives is blocked while the layout rules are under review.');
    if (row.status !== 'open') throw err(409, 'ALT_NOT_OPEN', 'This proposal is no longer open.', { status: row.status });
    this.requirePool();
    const design = await this.designs.owned(userId, designId);
    const ctx = await this.context(design);

    // staleness: the same design revision AND the exact (verbatim) scene the proposal was derived from
    if (design.version !== row.baseVersion || sceneDigestOf(design.scene as SceneDocument) !== row.baselineSceneDigest) {
      throw err(409, 'ALT_STALE', 'The design changed after this proposal was made.', { baseVersion: row.baseVersion, currentVersion: design.version });
    }
    // integrity of the stored row (accidental or malicious edits)
    const stored = row.candidatesJson as unknown as StoredCandidates;
    const tampered = (what: string) => err(422, 'ALT_TAMPERED', 'The stored proposal does not match its digests.', { what });
    if (!stored || !Array.isArray(stored.list) || stored.digest !== sha256(stored.list)) throw tampered('candidates');
    if (sha256(row.constraintsJson) !== row.constraintsDigest) throw tampered('constraints');
    if (sha256(row.baselineScene) !== row.baselineSceneDigest) throw tampered('baseline');
    const candidate = stored.list.find((c) => c.candidateId === candidateId);
    if (!candidate) throw err(404, 'NOT_FOUND', 'Alternative not found.');
    if (sceneDigestOf(candidate.scene) !== candidate.sceneDigest) throw tampered('scene');

    // Re-derive all authority from the current design and the preset or the issued chat request.
    const { chatRequestId, confirmedBalance } = (row.knowledgeJson ?? {}) as Record<string, unknown>;
    if ((row.preset === 'chat' || chatRequestId !== undefined) && (row.preset !== 'chat' || chatRequestId !== row.id)) throw tampered('chat-source');
    if (row.preset !== 'chat') {
      // A proposal with the ID of a sealed request cannot be reclassified as a fixture preset.
      const source = await this.prisma.aiChatMessage.findFirst({
        where: { id: row.id, role: 'assistant', conversation: { userId } }, select: { content: true },
      });
      if (source && storedLayoutRequestOf(source.content)) throw tampered('chat-source');
    }
    if (row.preset === 'chat' && confirmedBalance !== null && confirmedBalance !== 'symmetric' && confirmedBalance !== 'asymmetric') {
      throw tampered('chat-profile');
    }
    const chat = row.preset === 'chat' ? await this.chatAuthorization(
      userId, design, ctx, row.id, confirmedBalance === 'symmetric' || confirmedBalance === 'asymmetric' ? confirmedBalance : undefined,
    ) : undefined;
    if (chat && sha256(chat.profile?.ref ?? null) !== sha256(row.profileRef)) throw tampered('chat-profile');
    if (!chat && !isLayoutPresetId(row.preset)) throw tampered('preset');
    const constraints = chat ? chat.selection.constraints : LAYOUT_PRESETS[row.preset as keyof typeof LAYOUT_PRESETS]({ ...ctx, baseVersion: design.version }).constraints;
    if (sha256(constraints) !== row.constraintsDigest) throw err(409, 'ALT_STALE', 'The constraints of this proposal no longer match the current design.', { what: 'constraints' });
    if (constraintsHash(constraints) !== candidate.verification.constraintsHash) throw tampered('constraints-hash');
    const { result: report } = await this.runner.verify({
      room: ctx.room, roomId: design.roomId, products: ctx.products, baseline: ctx.scene, constraints, candidate: { id: candidateId, scene: candidate.scene, baseRevision: constraints.baseRevision },
    });
    // s4.5: applicable only when the hard checks pass (an uncertain or contradictory outcome never is) AND the advisory no-regression check passes.
    // A candidate stored under another policy (s4.4) hashes differently, so it is refused here as well (mismatch: 'verification-hash').
    if (!report.verified || report.hardStatus !== 'pass' || report.sceneHash !== candidate.sceneHash || report.verificationHash !== candidate.verification.verificationHash) {
      throw err(422, 'ALT_UNSAFE', 'The alternative no longer passes verification.', {
        failedChecks: [...report.failed, ...report.unmeasurable], hardStatus: report.hardStatus,
        ...(report.contradictions.length ? { contradictions: report.contradictions.slice(0, MAX_CONTRADICTIONS) } : {}),
        ...(report.verified && report.hardStatus === 'pass' ? { mismatch: 'verification-hash' } : {}),
      });
    }

    // the same final gates every proposal passes before it is saved
    const scene = SceneDocumentSchema.parse(candidate.scene);
    const evaluated = await this.designs.evaluate(design.roomId, scene, ctx.scene);
    const gate = { validation: evaluated.validation, unreachableOpeningIds: unreachableOpeningIdsOf(ctx.room, evaluated.dims, scene) };
    const save = finalSaveGate(gate);
    if (!save.passed) throw err(422, 'ALT_UNSAFE', 'The alternative fails the final save gate.', { failedChecks: [`save-gate:${save.blockCodes[0] ?? 'UNREACHABLE_OPENING'}`] });
    if (!finalPhysicalSafetyGate({ ...gate, scene, room: ctx.room, products: evaluated.dims }).passed) throw err(422, 'ALT_UNSAFE', 'The alternative fails the physical safety gate.', { failedChecks: ['physical-safety-gate'] });
    try {
      await this.designs.assertProductRules(ctx.room, scene, ctx.scene);
    } catch (error) {
      if (error instanceof HttpException) throw err(422, 'ALT_UNSAFE', 'The alternative fails the product rules.', { failedChecks: ['product-rules'] });
      throw error;
    }

    // the versioned save path: prepareSave (CAS base = the current version), then commit + the proposal + the audit event in ONE transaction
    const prepared = await this.designs.prepareSave(userId, design, { scene, baseVersion: design.version }, externalOnly(capabilities));
    if (sceneDigestOf(prepared.scene) !== candidate.sceneDigest) {
      throw err(422, 'ALT_UNSAFE', 'The save path would change the verified scene.', { failedChecks: ['save-normalisation'] });
    }
    const saved = await this.prisma.$transaction(async (tx) => {
      const written = await this.designs.commitPrepared(tx, userId, prepared, { baseVersion: design.version });
      const writtenScene = SceneDocumentSchema.parse(written.scene);
      const savedDigest = sceneDigestOf(written.scene as SceneDocument);
      if (sceneDigestOf(writtenScene) !== candidate.sceneDigest) throw err(409, 'ALT_STALE', 'The room changed while saving; nothing was applied.');
      const marked = await tx.aiLayoutProposal.updateMany({
        where: { id: row.id, userId, designId, status: 'open' },
        data: { status: 'accepted', acceptedCandidateId: candidateId, acceptedVersion: written.version, acceptedSceneDigest: savedDigest, decidedAt: new Date() },
      });
      if (marked.count !== 1) throw err(409, 'ALT_NOT_OPEN', 'This proposal is no longer open.');
      await tx.interactionEvent.create({
        data: { type: InteractionType.AI_ACCEPT, userId, productId: null,
          metadata: { kind: 'layout_alternative', proposalId: row.id, candidateId, savedVersion: written.version, sceneDigest: savedDigest, designId } },
      });
      return { design: written, sceneDigest: savedDigest, scene: writtenScene };
    });
    return {
      design: { id: saved.design.id, version: saved.design.version, scene: saved.scene },
      receipt: { proposalId: row.id, candidateId, savedVersion: saved.design.version, sceneDigest: saved.sceneDigest },
    };
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // reject / undo
  // ------------------------------------------------------------------------------------------------------------------------------
  async reject(userId: string, designId: string, proposalId: string): Promise<{ proposalId: string; status: 'rejected' }> {
    await this.designs.owned(userId, designId);
    const row = await this.load(userId, designId, proposalId);
    if (row.status !== 'open') throw err(409, 'ALT_NOT_OPEN', 'This proposal is no longer open.', { status: row.status });
    const marked = await this.prisma.aiLayoutProposal.updateMany({ where: { id: row.id, userId, designId, status: 'open' }, data: { status: 'rejected', decidedAt: new Date() } });
    if (marked.count !== 1) throw err(409, 'ALT_NOT_OPEN', 'This proposal is no longer open.');
    return { proposalId: row.id, status: 'rejected' };
  }

  /**
   * One step: restores the VERBATIM stored baseline scene through the same versioned save, only while the accepted result is still the current
   * design. If the save path would store a different scene than the verbatim baseline (e.g. it snaps a legacy off-grid layer), nothing is
   * written (ALT_UNDO_BLOCKED) rather than writing something other than the baseline. Limitation: `prepareSave` also runs the placement-quota
   * check (`design.place`); there is no narrower option on the shared save path, so an unrelated quota change can block an undo (then undo in the editor).
   */
  async undo(userId: string, designId: string, proposalId: string, capabilities: ReadonlySet<string> = new Set()) {
    const row = await this.load(userId, designId, proposalId);
    if (row.status !== 'accepted') throw err(409, 'ALT_NOT_ACCEPTED', 'Only an accepted proposal can be undone.', { status: row.status });
    const design = await this.designs.owned(userId, designId);
    if (design.version !== row.acceptedVersion || sceneDigestOf(design.scene as SceneDocument) !== row.acceptedSceneDigest) {
      throw err(409, 'ALT_UNDO_STALE', 'The design changed after this proposal was applied; undo it in the editor.', { acceptedVersion: row.acceptedVersion, currentVersion: design.version });
    }
    if (sha256(row.baselineScene) !== row.baselineSceneDigest) throw err(422, 'ALT_TAMPERED', 'The stored proposal does not match its digests.', { what: 'baseline' });
    const baseline = SceneDocumentSchema.parse(row.baselineScene);
    const prepared = await this.designs.prepareSave(userId, design, { scene: baseline, baseVersion: design.version }, externalOnly(capabilities));
    if (sceneDigestOf(prepared.scene) !== sceneDigestOf(baseline)) throw err(409, 'ALT_UNDO_BLOCKED', 'The baseline cannot be restored exactly through the save path; undo it in the editor.');
    const saved = await this.prisma.$transaction(async (tx) => {
      const written = await this.designs.commitPrepared(tx, userId, prepared, { baseVersion: design.version });
      const marked = await tx.aiLayoutProposal.updateMany({
        where: { id: row.id, userId, designId, status: 'accepted' }, data: { status: 'undone', undoneVersion: written.version },
      });
      if (marked.count !== 1) throw err(409, 'ALT_UNDO_STALE', 'This proposal was already undone.');
      return written;
    });
    const scene = SceneDocumentSchema.parse(saved.scene);
    return { design: { id: saved.id, version: saved.version, scene }, receipt: { proposalId: row.id, undoneVersion: saved.version, sceneDigest: sceneDigestOf(saved.scene as SceneDocument) } };
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // internals
  // ------------------------------------------------------------------------------------------------------------------------------
  /**
   * `load` scopes by (id, userId, designId); the routes also check `designs.owned` first. Note: `ai_layout_proposals.design_id` has no foreign key
   * (dev table, additive migration), so a deleted design leaves its rows until the user is deleted; every read is design-scoped through `owned`.
   * Guard order: the flag guard is a controller guard, so it runs after the global auth/role guards (an unauthenticated caller still gets 401).
   */
  private async load(userId: string, designId: string, proposalId: string): Promise<AiLayoutProposal> {
    const row = await this.prisma.aiLayoutProposal.findFirst({ where: { id: proposalId, userId, designId } });
    if (!row) throw err(404, 'NOT_FOUND', 'Proposal not found.');
    return row;
  }

  /** The current design as the engine sees it: a 1 cm layer snap is ENGINE INPUT ONLY; digests, the stored baseline and undo use the verbatim `design.scene`. */
  private async context(design: Design): Promise<{ scene: SceneDocument; room: RoomDocument; products: ReadonlyMap<string, ProductDims> }> {
    const roomDoc = await this.designs.roomDocument(design.roomId);
    const scene = withSnappedLayer(SceneDocumentSchema.parse(design.scene), roomDoc.floorPolygon, roomDoc.walls);
    const { dims } = await this.designs.catalogForProductIds(scene.items.map((i) => i.productId));
    return { scene, room: effectiveRoom(roomDoc, scene), products: withExternalDims(dims, scene.items) };
  }

  private view(row: AiLayoutProposal, api?: ApiTimings): LayoutAlternativesView {
    const stored = row.candidatesJson as unknown as StoredCandidates;
    const k = row.knowledgeJson as unknown as Record<string, unknown>;
    const applicable = this.gate === 'open' && row.status === 'open' && row.id !== null;
    return {
      proposalId: row.id ?? null, designId: row.designId, baseVersion: row.baseVersion, status: row.id ? row.status : 'none', preset: row.preset, profile: row.profileRef ?? null, applyGate: this.gate, applicable,
      reference: referenceView(row.referenceJson as unknown as LayoutAlternativesResult['reference']),
      alternatives: (stored?.list ?? []).map((c) => ({ ...slimCandidate(c), ...policyViewOf(c.verification),
        // never applicable unless the stored hard status is a pass (selection already drops the others; a stored s4.4 row has no hard block at all)
        applicable: applicable && c.verification.verified === true && c.verification.hard?.status === 'pass' })),
      pipelineStatus: String(k.pipelineStatus ?? ''), rejected: k.rejected ?? {}, diagnostics: k.diagnostics ?? {}, knowledge: k.knowledge ?? {}, missingEvidence: k.missingEvidence ?? [],
      timings: k.timings ?? {}, apiTimings: api ?? null, inline: k.inline === true,
      acceptedCandidateId: row.acceptedCandidateId, acceptedVersion: row.acceptedVersion, undoneVersion: row.undoneVersion,
    };
  }
}

/**
 * PRO-V1-8: of what the client declared, only the capability of off-platform items is passed on to the save, so a design that holds some can be
 * arranged. Designs with other gated content keep today's answer of this development-only route (409 SCENE_CAPABILITY_REQUIRED).
 */
const externalOnly = (capabilities: ReadonlySet<string>): ReadonlySet<string> => new Set([...capabilities].filter((key) => key === 'external-products-v1'));

const entryView = (e: { id: string; kind: 'floor' | 'circulation'; ruleId: string; unit: string; baseline?: number; candidate?: number }): AdvisoryEntryView =>
  ({ id: e.id, kind: e.kind, ruleId: e.ruleId, unit: e.unit, ...(e.baseline !== undefined ? { baseline: e.baseline } : {}), ...(e.candidate !== undefined ? { candidate: e.candidate } : {}) });
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/** The bounded s4.5 policy summary of a stored verification. A verification without a hard block (stored under s4.4) reads as hard `uncertain`, never as a pass. */
export function policyViewOf(v: Verification): PolicyView {
  const hard = v.hard ?? { status: 'uncertain' as const, failed: [], uncertain: [], contradictory: [] };
  const adv = v.advisory;
  const rank = { fail: 0, uncertain: 1, pass: 2 } as const;
  // failing and undecided routes first, so the bound never hides the ones that matter (stable within a verdict)
  const routes = [...(v.routes ?? [])].map((r, i) => ({ r, i })).sort((a, b) => rank[a.r.verdict] - rank[b.r.verdict] || a.i - b.i).map((x) => x.r);
  return {
    hard: { status: hard.status, failed: hard.failed.slice(0, MAX_HARD_IDS), uncertain: hard.uncertain.slice(0, MAX_HARD_IDS), contradictory: hard.contradictory.slice(0, MAX_HARD_IDS) },
    advisory: adv ? {
      status: adv.status, preexisting: adv.preexisting.slice(0, MAX_ADVISORY).map(entryView), resolved: adv.resolved.slice(0, MAX_ADVISORY).map(entryView),
      introduced: adv.introduced.slice(0, MAX_ADVISORY).map(entryView), worsened: adv.worsened.slice(0, MAX_ADVISORY).map(entryView),
      tradeOff: adv.tradeOff ? { resolved: adv.tradeOff.resolved.slice(0, MAX_ADVISORY), introducedOrWorsened: adv.tradeOff.introducedOrWorsened.slice(0, MAX_ADVISORY) } : null,
      unmeasured: adv.unmeasured.slice(0, MAX_ADVISORY),
      counts: { preexisting: adv.preexisting.length, resolved: adv.resolved.length, introduced: adv.introduced.length, worsened: adv.worsened.length },
      truncated: [adv.preexisting, adv.resolved, adv.introduced, adv.worsened].some((l) => l.length > MAX_ADVISORY),
    } : { status: 'unmeasured', preexisting: [], resolved: [], introduced: [], worsened: [], tradeOff: null, unmeasured: ['advisory'], counts: { preexisting: 0, resolved: 0, introduced: 0, worsened: 0 }, truncated: false },
    contradictions: (v.contradictions ?? []).slice(0, MAX_CONTRADICTIONS).map((c) => ({ kind: c.kind, itemId: c.itemId, regionId: c.regionId })),
    routes: routes.slice(0, MAX_ROUTES).map((r): RouteView => ({ verdict: r.verdict, widthM: r3(r.widthM), door: r.doorId, item: r.itemId,
      ...(r.bandM ? { bandM: [r3(r.bandM[0]), r3(r.bandM[1])] as const } : {}), ...(r.reason ? { reason: r.reason } : {}),
      ...(r.pinch ? { pinch: { atX: r3(r.pinch.at[0]), atZ: r3(r.pinch.at[1]), clearanceM: r3(r.pinch.clearanceM) } } : {}) })),
    routesTruncated: routes.length > MAX_ROUTES, routesTotal: routes.length,
    routesFailing: routes.filter((r) => r.verdict === 'fail').length, routesUncertain: routes.filter((r) => r.verdict === 'uncertain').length,
  };
}
const slimVerification = (v: Verification): Omit<Verification, 'hard' | 'advisory' | 'contradictions' | 'routes'> => {
  const { hard: _h, advisory: _a, contradictions: _c, routes: _r, ...rest } = v;
  return rest;
};
const slimCandidate = (c: StoredCandidate) => ({ ...c, verification: slimVerification(c.verification) });
const referenceView = (ref: LayoutAlternativesResult['reference']): LayoutAlternativesView['reference'] =>
  ({ ...ref, verification: slimVerification(ref.verification), label: 'current', applicable: false, ...policyViewOf(ref.verification) });
