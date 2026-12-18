import { isDeepStrictEqual } from 'node:util';
import { CanonicalDestinationSchema, convexCorners, countedPlacements, designRulesMode, destinationInconsistency, effectiveRoom, itemDims, layoutUnreachableOpenings, wallsOf, withSnappedLayer, type CanonicalDestination, type LayoutContext, type SpatialDestination } from '@keyif/scene-engine';
import { SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DEFAULT_AI_MODE } from '../../billing/catalogue';
import { type AiProposalCharge, EntitlementsService, placementRefusal, placementsLeft } from '../../entitlements/entitlements.service';
import { InteractionType, type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AppConfigService } from '../../config/app-config.service';
import { HomesService } from '../../homes/homes.service';
import { DesignsService } from '../../rooms/designs.service';
import { AiLeaseService } from '../ai-lease.service';
import { AiUsageService } from '../ai-usage.service';
import { AiUserLimitsService, centsToMicroUsd } from '../ai-user-limits.service';
import { AiError } from '../ai.errors';
import { CandidateQueryService, displayText } from '../candidate-query.service';
import { prepareBriefImages } from './brief-images';
import { canonicalJson, proposalInputHash } from './input-hash';
import { buildLayoutContext } from './room-context';
import { ProposalPipeline, type PipelineInput } from './pipeline';
import { resolvePinned } from './pinned';
import type { ProposeDto } from './propose.dto';
import { AiProposalFailedException } from './propose.errors';
import { ProposalResponseSchema, StoredProposalSchema, type ProposalCore, type ProposalResponse, type StoredProposal } from './propose.types';
import { failureOfCode } from './plan-failures';
import { actionPlanMode, buildServerPlan, correctedCardGateEnabled, planReplanEnabled, executeServerPlan, forgedPlanField, intentStatusOfPlan, PlanCardSourceSchema, planReportOf, PlanProposalSchema, refusedPlanReport, type PlanProposal, reverifyLedger, unreachableOpeningIdsOf } from './plan-proposal';
import { issuedPlanCardOf } from './plan-card-integrity';
import { sceneDigestOf } from './action-plan';
import { finalPhysicalSafetyGate, finalSaveGate } from './save-gate';
import { RECOVERY_WARNING } from './semantic-contract';
import type { PlanOutcome } from './plan-executor';
import { newOperationId, PROPOSE_COST_CAP_MICRO_USD } from './stage-runner';
import { AI_MAX_NEW_ITEMS } from './slots';
import { seatingGroupsEnabled } from './seating-group';
import { canonicalOfHint, canonicalOpeningIds, canonicalReferenceIds, targetedMoveEnabled, targetedMoveIds, turningConflict, positionConflict, type DestinationHint } from './targeted-move';
import { unfitFloorItemIds } from './fit-argument';
import { StyleVocabularyService } from './style-vocabulary.service';
import { recentFullRoomProductIds } from './recent-picks';
import { styleRankingMode, type StyleRankingInput } from './style-ranking';
import { textOfStoredContent, userRequestOfStored } from './user-turn';

export const MAX_BRIEF_CHARS = 2000;
const MAX_SNAPSHOT_BYTES = 240 * 1024;
const PROPOSAL_FEATURES = ['brief', 'selection', 'relations', 'layout-repair'] as const;

/** NFKC, format and control characters removed, whitespace collapsed, at most 2000 characters; empty is a 400. */
export function normaliseBrief(raw: string): string {
  const brief = displayText(raw, MAX_BRIEF_CHARS);
  if (brief === '') throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The brief is empty.', details: { field: 'brief' } });
  return brief;
}

/**
 * `POST /designs/:id/ai/propose`: authentication-side orchestration around the pipeline: ownership, idempotency (replay by
 * `requestKey`), entitlement, per-user lease and limits, receipt and allowance. The effects happen in this order, and
 * nothing before "lease and limits" costs money: ownership -> hash -> replay -> version check -> entitlement -> baseline ->
 * pinned -> lease -> replay re-check -> entitlement again (S2) -> user limits -> first provider call.
 */
@Injectable()
export class AiProposeService {
  private readonly logger = new Logger(AiProposeService.name);
  constructor(
    private readonly designs: DesignsService,
    private readonly entitlements: EntitlementsService,
    private readonly candidates: CandidateQueryService,
    private readonly leases: AiLeaseService,
    private readonly usage: AiUsageService,
    private readonly limits: AiUserLimitsService,
    private readonly styles: StyleVocabularyService,
    private readonly pipeline: ProposalPipeline,
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly homes: HomesService,
  ) {}

  async propose(userId: string, designId: string, dto: ProposeDto, closeSignal?: AbortSignal): Promise<ProposalResponse> {
    const startedAt = Date.now();
    const design = await this.designs.owned(userId, designId);
    // S2.3: a coordinated plan has its own server path (no LLM, no legacy fallback). Everything below is the legacy / targeted path.
    if (dto.plan !== undefined) return this.proposePlan(userId, design, designId, dto, closeSignal);

    const allowMoveManual = dto.allowMoveManual ?? false;
    if (allowMoveManual && dto.mode !== 'PLACE_ONLY') {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'allowMoveManual is only valid with PLACE_ONLY.', details: { rule: 'ALLOW_MOVE_ONLY_PLACE_ONLY' } });
    }
    const moveItemIds = dto.moveItemIds?.length ? [...dto.moveItemIds] : undefined;
    // AI-30 Y2: the targeted move (and with it its lock) is a flag of its own. Off, a request that names items is refused, never run as a
    // whole-room rearrange that would move everything.
    if (moveItemIds && !targetedMoveEnabled()) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Targeted move is not enabled.', details: { rule: 'TARGETED_MOVE_DISABLED' } });
    }
    if (moveItemIds && !allowMoveManual) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'moveItemIds needs PLACE_ONLY with allowMoveManual.', details: { rule: 'MOVE_IDS_NEED_ALLOW_MOVE' } });
    }
    // S1.2.1: a between request carries two fixed references; `moveReferenceItemId` stays the single-reference field. The pair is
    // normalised once here: `moveReferenceItemIds` (exactly two distinct ids) or the single id, never both.
    const pair = dto.moveReferenceItemIds?.length === 2 ? [...dto.moveReferenceItemIds] : undefined;
    if (pair && (pair[0] === pair[1] || (dto.moveReferenceItemId && !pair.includes(dto.moveReferenceItemId)))) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'moveReferenceItemIds must be two distinct items.', details: { rule: 'MOVE_REFERENCE_INVALID' } });
    }
    const moveReferenceItemIds = pair;
    const moveReferenceItemId = pair ? pair[0] : dto.moveReferenceItemId || undefined;
    // S1.2: the camera heading rides only with a PLACE_ONLY request (with or without allowMoveManual) and matters only to a targeted move.
    const viewHeadingRad = dto.mode === 'PLACE_ONLY' && dto.viewHeadingRad !== undefined && Number.isFinite(dto.viewHeadingRad) ? dto.viewHeadingRad : undefined;
    if ([moveReferenceItemId, ...(moveReferenceItemIds ?? [])].some((id) => id && (!moveItemIds || moveItemIds.includes(id)))) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'moveReferenceItemId needs moveItemIds and cannot be one of them.', details: { rule: 'MOVE_REFERENCE_INVALID' } });
    }
    // S1.3: the follow-up hint and the keep list only make sense for a targeted move, and never name a moved item as the reference / the kept one.
    const keepItemIds = dto.keepItemIds?.length ? [...dto.keepItemIds] : undefined;
    if (keepItemIds && (!moveItemIds || keepItemIds.some((id) => moveItemIds.includes(id)))) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'keepItemIds needs moveItemIds and cannot overlap them.', details: { rule: 'KEEP_ITEM_INVALID' } });
    }
    let destinationHint: DestinationHint | undefined;
    if (dto.destinationHint) {
      const { kind, referenceId, direction, frame, amount, distanceM } = dto.destinationHint;
      destinationHint = { kind, ...(referenceId !== undefined ? { referenceId } : {}), ...(direction ? { direction } : {}), ...(frame ? { frame } : {}), ...(amount ? { amount } : {}), ...(distanceM !== undefined ? { distanceM } : {}) };
      const needsReference = kind !== 'displacement' || frame === 'reference' || direction === 'toward' || direction === 'away';
      const invalid = !moveItemIds ? 'DESTINATION_HINT_NEEDS_TARGETS'
        : needsReference && !referenceId ? 'DESTINATION_HINT_INVALID'
        : referenceId && moveItemIds.includes(referenceId) ? 'DESTINATION_HINT_INVALID'
        : kind === 'displacement' ? (destinationInconsistency({ kind: 'displacement', ...(direction ? { direction } : {}), ...(frame ? { frame } : {}), ...(amount ? { amount } : {}), ...(distanceM !== undefined ? { distanceM } : {}), ...(referenceId ? { referenceId } : {}) }) ? 'DESTINATION_HINT_INVALID' : undefined)
        : distanceM !== undefined || direction || frame ? 'DESTINATION_HINT_INVALID' : undefined;
      if (invalid) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'destinationHint is not consistent with the request.', details: { rule: invalid } });
    }
    // S1.4: ONE representation of the destination. The canonical clauses (1-2 engine clauses with item ids) are what the pipeline reads; the
    // legacy one-clause `destinationHint` is mapped onto them here and never reaches the pipeline. Both together are a client error.
    let canonicalDestination: CanonicalDestination[] | undefined;
    if (dto.canonicalDestination?.length) {
      const reject = (rule: string): never => { throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'canonicalDestination is not consistent with the request.', details: { rule } }); };
      if (!moveItemIds) reject('CANONICAL_NEEDS_TARGETS');
      if (destinationHint) reject('CANONICAL_AND_HINT');
      const parsed = dto.canonicalDestination.map((clause) => CanonicalDestinationSchema.safeParse(clause));
      if (parsed.some((p) => !p.success)) reject('CANONICAL_INVALID');
      canonicalDestination = parsed.flatMap((p) => (p.success ? [p.data] : []));
      if (canonicalDestination.some((clause) => destinationInconsistency(clause) || (clause.kind === 'between' && clause.referenceId === clause.otherReferenceId)) || turningConflict(canonicalDestination) || positionConflict(canonicalDestination)) reject('CANONICAL_INVALID');
    } else if (destinationHint) canonicalDestination = canonicalOfHint(destinationHint);
    const canonicalRefs = canonicalDestination?.length ? canonicalReferenceIds(canonicalDestination) : undefined;
    const legacyRefs = moveReferenceItemIds ?? (moveReferenceItemId ? [moveReferenceItemId] : []);
    if (canonicalRefs && legacyRefs.length && legacyRefs.some((id) => !canonicalRefs.includes(id))) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The reference fields disagree with the destination.', details: { rule: 'CANONICAL_REFERENCE_MISMATCH' } });
    }
    const between = canonicalDestination?.find((clause) => clause.kind === 'between');
    const pipelineReferencePair = canonicalRefs
      ? between?.kind === 'between' ? [between.referenceId, between.otherReferenceId] : undefined
      : moveReferenceItemIds;
    const pipelineReference = canonicalRefs
      ? pipelineReferencePair?.[0] ?? (canonicalRefs.length === 1 ? canonicalRefs[0] : undefined)
      : moveReferenceItemId;
    const userRequest = moveItemIds ? dto.userRequest?.trim() || undefined : undefined;
    const extraConstraints = dto.extraConstraints?.map(phrase => phrase.trim());
    if (extraConstraints?.length && (!moveItemIds || extraConstraints.some(phrase => !phrase))) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Explicit placement requirements need a target and nonempty wording.',
        details: { rule: 'EXTRA_CONSTRAINTS_INVALID' } });
    }
    // AI-14 F8 (D1): no band is valid (no budget); a band that is sent must be a real one.
    const priceBand = dto.priceBand ? { min: dto.priceBand.min, max: dto.priceBand.max } : null;
    if (priceBand && (priceBand.min > priceBand.max || priceBand.max <= 0)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The price band is invalid.', details: { rule: 'PRICE_BAND' } });
    }
    const brief = normaliseBrief(dto.brief);
    let sent: SceneDocument | null = null;
    if (dto.scene !== undefined) {
      const parsed = SceneDocumentSchema.safeParse(dto.scene);
      if (!parsed.success) throw new BadRequestException({ code: 'SCENE_INVALID', message: 'The scene document is not valid.', details: parsed.error.issues.slice(0, 10) });
      if (parsed.data.roomId !== design.roomId) throw new BadRequestException({ code: 'SCENE_ROOM_MISMATCH', message: 'Scene belongs to a different room.' });
      // LV-8e: the same 1 cm snap of the layer as a save (the AI creates no zones; it must not carry unsnapped ones into a proposal).
      const snapRoom = await this.designs.roomDocument(design.roomId);
      sent = withSnappedLayer(parsed.data, snapRoom.floorPolygon, snapRoom.walls);
    }
    const pinnedIds = [...(dto.pinnedProductIds ?? [])];
    const locale = dto.locale ?? 'tr';
    const photos = await prepareBriefImages(dto.images, dto.imageConsent, dto.mode);
    // S6 §4.4: PICK_ONLY is a product suggestion, FULL_ROOM and PLACE_ONLY a room design; the AI mode sets the price.
    const charge: AiProposalCharge = { job: dto.mode === 'PICK_ONLY' ? 'product_suggestion' : 'room_design', mode: dto.aiMode ?? DEFAULT_AI_MODE };
    const variation = dto.mode === 'FULL_ROOM' ? dto.variation : undefined;
    const inputHash = proposalInputHash({
      imageDigests: photos.digests,
      designId, baseVersion: dto.baseVersion, scene: dto.scene ?? null, brief, priceBand, mode: dto.mode, allowMoveManual, pinned: pinnedIds, locale,
      // AI-20a: the flag is ignored in PLACE_ONLY, so it is hashed only where it changes the answer.
      existingSuggestions: dto.mode === 'PLACE_ONLY' ? undefined : dto.existingSuggestions,
      // AI-29: hashed only where it can change the answer (flag on, a rearrange).
      arrangeVariant: dto.mode === 'PLACE_ONLY' && dto.allowMoveManual ? dto.arrangeVariant : undefined,
      seatingIntent: seatingGroupsEnabled() && dto.mode === 'PLACE_ONLY' ? dto.seatingIntent : undefined,
      moveItemIds,
      ...(moveReferenceItemIds ? { moveReferenceItemIds } : { moveReferenceItemId }),
      viewHeadingRad,
      ...(destinationHint ? { destinationHint } : {}), ...(keepItemIds ? { keepItemIds } : {}),
      // S1.4: hashed as the DTO carried them (the hint-derived canonical is not hashed twice); absent hashes exactly as before.
      ...(dto.canonicalDestination?.length ? { canonicalDestination: dto.canonicalDestination } : {}),
      ...(userRequest ? { userRequest } : {}), ...(extraConstraints?.length ? { extraConstraints } : {}),
      aiMode: charge.mode,
      // RD-3: only a FULL_ROOM request carries it; absent hashes exactly as before.
      ...(variation ? { variation } : {}),
    });
    const identity = { requestKey: dto.requestKey, inputHash };

    // Replay first: a stored proposal is returned even when the allowance is gone or the design was saved since.
    const replay = await this.replayOf(userId, identity);
    if (replay) return replay;

    if (dto.baseVersion !== design.version) {
      throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'This design was changed elsewhere. Reload to continue.', details: { currentVersion: design.version } });
    }
    const storedRoom = await this.designs.roomDocument(design.roomId);
    const stored = withSnappedLayer(SceneDocumentSchema.parse(design.scene), storedRoom.floorPolygon, storedRoom.walls);
    const working = sent ?? stored;
    // LV-8 ADR-1 §3.4: the AI works on the room as designed (the working scene's layer); `evaluate` below merges it too.
    const room = effectiveRoom(await this.designs.roomDocument(design.roomId), working);
    // FIX-01 Part 6: an `against_wall` clause names a wall of THIS room; an index past the last wall is a client error.
    // FIX-01 Part 7: an opening reference must be a wall opening of THIS room (never an item id, never an interior structure opening).
    if (canonicalDestination && canonicalOpeningIds(canonicalDestination).some((id) => !room.openings.some((o) => o.id === id && o.wallIndex < wallsOf(room.floorPolygon).length))) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'canonicalDestination names an opening the room does not have.', details: { rule: 'CANONICAL_INVALID' } });
    }
    if (canonicalDestination?.some((clause) => clause.kind === 'against_wall' && clause.wallIndex >= wallsOf(room.floorPolygon).length)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'canonicalDestination names a wall the room does not have.', details: { rule: 'CANONICAL_INVALID' } });
    }
    // FIX-01 Part 9: a corner index must be a convex vertex of THIS room; `beside both` is for exactly two targets.
    if (canonicalDestination?.some((clause) => clause.kind === 'corner' && clause.cornerIndex !== undefined && !convexCorners(room.floorPolygon).includes(clause.cornerIndex))
      || (canonicalDestination?.some((clause) => clause.kind === 'beside' && clause.side === 'both') && new Set(moveItemIds ?? []).size !== 2)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'canonicalDestination names a corner the room does not have, or beside both without exactly two items.', details: { rule: 'CANONICAL_INVALID' } });
    }
    // AI-29 targeted move: an id that is not an item of the scene being rearranged is a client error, never silently dropped.
    if (moveItemIds) {
      const known = new Set(working.items.map((i) => i.id));
      const unknown = [...moveItemIds, ...(moveReferenceItemIds ?? (moveReferenceItemId ? [moveReferenceItemId] : [])), ...(keepItemIds ?? []), ...(canonicalDestination ? canonicalReferenceIds(canonicalDestination) : [])].filter((id) => !known.has(id));
      if (unknown.length) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'moveItemIds names an item that is not in the design.', details: { rule: 'MOVE_ITEM_UNKNOWN' } });
      // S1.4: a canonical clause may only name FIXED items: not a moved one, nor one resting on a moved one (it travels with it).
      const travelling = targetedMoveIds(working.items, moveItemIds) ?? new Set<string>();
      if (canonicalDestination && canonicalReferenceIds(canonicalDestination).some((id) => travelling.has(id))) {
        throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'canonicalDestination names an item that moves.', details: { rule: 'CANONICAL_REFERENCE_NOT_FIXED' } });
      }
    }

    const ent = await this.entitlements.forUser(userId);
    this.entitlements.assertAiPropose(ent, charge);
    // Rearranging existing items adds no placements; a full design can still be rearranged.
    const rearrangeOnly = dto.mode === 'PLACE_ONLY' && allowMoveManual && pinnedIds.length === 0;
    // S6 §4.5: placements counted as a save counts them (`countedPlacements`), per room and in total, grandfathered against the
    // stored design (a design above a lowered limit can be rearranged, not grown).
    const placedBefore = countedPlacements(stored, effectiveRoom(storedRoom, stored));
    const placedNow = countedPlacements(working, room);
    const headroom = await this.entitlements.placementHeadroom(userId, designId);
    const assertPlacements = (after: number) => {
      const refusal = placementRefusal(headroom, placedBefore, after);
      if (refusal) throw refusal;
    };
    assertPlacements(placedNow + (rearrangeOnly ? 0 : 1));
    // AI-17: the AI ceiling combined with what the plan still allows; the model is told this number, never the raw plan quota.
    const planLeft = placementsLeft(headroom, placedBefore, placedNow);
    const maxNewItems = planLeft === null ? AI_MAX_NEW_ITEMS : Math.min(planLeft, AI_MAX_NEW_ITEMS);

    if (dto.mode === 'PLACE_ONLY' && pinnedIds.length === 0 && !(allowMoveManual && working.items.length > 0)) {
      throw new BadRequestException({ code: 'NOTHING_TO_PLACE', message: 'Pin a product or allow moving your own items.' });
    }
    const moved = dto.mode === 'PLACE_ONLY' && allowMoveManual ? (moveItemIds ? moveItemIds.length : working.items.length) : 0;
    // PLACE_ONLY adds exactly the pinned products; the other modes may add as many as the plan and the AI ceiling allow (AI-17: an
    // unlimited plan counts the ceiling too, not only the pinned products).
    const newItems = dto.mode === 'PLACE_ONLY' ? pinnedIds.length : maxNewItems;
    if (moved + newItems > 64) {
      throw new AiProposalFailedException('TOO_MANY_ITEMS', { items: moved });
    }

    const baseline = await this.designs.evaluate(design.roomId, working, stored);
    const blocks = baseline.validation.issues.filter((i) => i.severity === 'BLOCK');
    const unreachable = layoutUnreachableOpenings({ room, products: baseline.dims }, working);
    // AI-29 step 3b (flag on, a rearrange): a baseline blocked ONLY by objects that provably cannot fit this room (a bed larger than the
    // room) is not an error; the pipeline lists them unplaced with the reason and places the rest. Anything else still blocks.
    const unfitOnly = (blocks.length > 0 || unreachable.length > 0) && seatingGroupsEnabled() && dto.mode === 'PLACE_ONLY' && allowMoveManual
      && (() => {
        const unfit = unfitFloorItemIds(room, working.items.flatMap((it) => {
          const d = itemDims(it, baseline.dims);
          return d ? [{ id: it.id, anchor: it.anchor, category: d.categorySlug ?? '', width: d.width, depth: d.depth }] : [];
        }));
        return unfit.size > 0 && blocks.every((b) => b.itemIds.some((id) => unfit.has(id)));
      })();
    if ((blocks.length > 0 || unreachable.length > 0) && !unfitOnly) {
      throw new AiProposalFailedException('BASELINE_BLOCKED', { issueCodes: [...new Set(blocks.map((b) => b.code))].slice(0, 10), unreachableOpenings: unreachable.length });
    }
    const pinned = resolvePinned(await this.candidates.pinnedFor(pinnedIds, room), design.roomId, room, priceBand);
    if (pinned.length > 0) assertPlacements(placedNow + pinned.length);

    if (closeSignal?.aborted) throw new AiError('AI_ABORTED');
    const lease = await this.leases.acquire(`user:${userId}`);
    try {
      const again = await this.replayOf(userId, identity);
      if (again) return again;
      // S2: the entitlement and the allowance were read before the lease. Another request of this user may have run and
      // debited while we waited, so check again here, before the first provider call: a paid proposal that can no longer
      // be charged must not start. AI-12 F5 (m16): the per-plan limits come from this in-lease read, never from the
      // pre-lease `ent`, so a plan switch made meanwhile is honoured.
      const fresh = await this.entitlements.forUser(userId);
      this.entitlements.assertAiPropose(fresh, charge);
      await this.limits.assertDailyOperations(userId, PROPOSAL_FEATURES, fresh.aiDailyAttempts, 'AI_DAILY_LIMIT');
      await this.limits.assertUserMonthlyBudget(userId, PROPOSE_COST_CAP_MICRO_USD, centsToMicroUsd(fresh.aiMonthlyCostCapCents));
      if (closeSignal?.aborted) throw new AiError('AI_ABORTED');
      // From here on a client disconnect changes nothing: the proposal completes, is stored and charged, and the same
      // requestKey replays it.
      const operationId = newOperationId();
      const roomContext = await this.roomContext(design.roomId, room);
      const input: PipelineInput = {
        roomId: design.roomId, userId, designId, baseVersion: dto.baseVersion, operationId, lease, startedAt,
        mode: dto.mode, brief, priceBand, allowMoveManual, pinned,
        ...(photos.images.length ? { images: photos.images } : {}),
        room, ...(roomContext ? { roomContext } : {}), working, stored, maxNewItems, styles: await this.styles.styles(), locale, catalogueCategories: await this.styles.categories(),
        existingSuggestions: dto.existingSuggestions !== false,
        ...(dto.allowMoveManual && dto.mode === 'PLACE_ONLY' && dto.arrangeVariant ? { arrangeVariant: dto.arrangeVariant } : {}),
        ...(seatingGroupsEnabled() && dto.seatingIntent ? { seatingIntent: dto.seatingIntent } : {}),
        ...(moveItemIds ? { moveItemIds } : {}),
        ...(moveItemIds && pipelineReference ? { moveReferenceItemId: pipelineReference } : {}),
        ...(moveItemIds && pipelineReferencePair ? { moveReferenceItemIds: pipelineReferencePair } : {}),
        ...(moveItemIds && viewHeadingRad !== undefined ? { viewHeadingRad } : {}),
        ...(moveItemIds && canonicalDestination?.length ? { canonicalDestination, ...(destinationHint ? { canonicalSource: 'followup_hint' as const } : {}) } : {}),
        ...(moveItemIds && userRequest ? { userRequest } : {}),
        ...(moveItemIds && extraConstraints?.length ? { extraConstraints } : {}),
        ...(moveItemIds && keepItemIds ? { keepItemIds } : {}),
        curtainLayersEnabled: this.config.get('CURTAIN_LAYERS_ENABLED'),
        ...(dto.mode === 'FULL_ROOM' && this.config.get('AI_ROOM_COMPLETENESS') === 'on' ? { roomCompleteness: true } : {}),
        ...(await this.styleRankingFor(userId, designId, dto.mode, dto.requestKey, variation, working)),
        finalChecks: async (scene) => {
          await this.designs.assertProductRules(room, scene, stored);
          // Read again: the user's other designs may have grown while the pipeline ran.
          await this.entitlements.assertPlacements(userId, designId, { before: placedBefore, after: countedPlacements(scene, room) });
        },
      };
      const core = await this.pipeline.run(input);
      return await this.finalize(userId, identity, charge, operationId, core);
    } finally {
      await lease.release();
    }
  }

  /**
   * S2.3: `POST /designs/:id/ai/propose` with `plan`. Order: ownership (done) -> flag gate -> shape -> hash -> replay -> version -> saved scene
   * authoritative -> entitlements -> lease -> replay re-check -> trusted rebuild + execution -> post-checks -> `finalize` (receipt, allowance).
   * No provider call, no fallback to the targeted path. Client-side failures of the PLAN (forged fields, wrong design, stale version / scene,
   * unknown items, a veto against the user's own words) are HTTP errors with no receipt; a plan the server could not execute is a stored
   * response with `plan.applicable = false` and the SAVED scene (it consumes the allowance like any stored proposal).
   */
  private async proposePlan(userId: string, design: Awaited<ReturnType<DesignsService['owned']>>, designId: string, dto: ProposeDto, closeSignal?: AbortSignal): Promise<ProposalResponse> {
    const startedAt = Date.now();
    const flag = actionPlanMode();
    if (flag === 'off') throw new BadRequestException({ code: 'PLAN_EXECUTOR_DISABLED', message: 'The coordinated plan executor is not enabled.' });
    const refuse = (rule: string): never => { throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'The plan request is not valid.', details: { rule } }); };
    if (forgedPlanField(dto.plan)) refuse('PLAN_FIELD_FORBIDDEN');
    const parsedPlan = PlanProposalSchema.safeParse(dto.plan);
    if (!parsedPlan.success) return refuse('PLAN_INVALID');
    const clientProposal = parsedPlan.data;
    if (dto.moveItemIds?.length || dto.moveReferenceItemId || dto.moveReferenceItemIds?.length || dto.destinationHint || dto.canonicalDestination?.length || dto.userRequest
      || dto.extraConstraints?.length || dto.keepItemIds?.length || dto.pinnedProductIds?.length || dto.images?.length) refuse('PLAN_EXCLUSIVE');
    if (dto.mode !== 'PLACE_ONLY' || dto.allowMoveManual !== true) refuse('PLAN_NEEDS_MOVE_CONSENT');
    const viewHeadingRad = dto.viewHeadingRad !== undefined && Number.isFinite(dto.viewHeadingRad) ? dto.viewHeadingRad : undefined;
    const brief = normaliseBrief(dto.brief);
    let sent: SceneDocument | null = null;
    if (dto.scene !== undefined) {
      const parsed = SceneDocumentSchema.safeParse(dto.scene);
      if (!parsed.success) throw new BadRequestException({ code: 'SCENE_INVALID', message: 'The scene document is not valid.', details: parsed.error.issues.slice(0, 10) });
      if (parsed.data.roomId !== design.roomId) throw new BadRequestException({ code: 'SCENE_ROOM_MISMATCH', message: 'Scene belongs to a different room.' });
      const snapRoom = await this.designs.roomDocument(design.roomId);
      sent = withSnappedLayer(parsed.data, snapRoom.floorPolygon, snapRoom.walls);
    }
    // S6 §4.4: a plan is a PLACE_ONLY room design; the AI mode sets the price (and is hashed, so a replay never crosses prices).
    const charge: AiProposalCharge = { job: 'room_design', mode: dto.aiMode ?? DEFAULT_AI_MODE };
    const inputHash = proposalInputHash({
      designId, baseVersion: dto.baseVersion, scene: dto.scene ?? null, brief, priceBand: null, mode: dto.mode, allowMoveManual: true, pinned: [],
      locale: dto.locale ?? 'tr', plan: clientProposal, ...(viewHeadingRad !== undefined ? { viewHeadingRad } : {}), aiMode: charge.mode,
    });
    const identity = { requestKey: dto.requestKey, inputHash };
    // A replay of a stored receipt (same caller, key and input hash) is answered first, even if the chat turn was deleted since (review fix).
    const replay = await this.replayOf(userId, identity);
    if (replay) return replay;
    // New proposals execute only the exact plan the server issued for this caller's stored turn.
    const proposal = await this.boundProposal(userId, clientProposal);
    if (dto.baseVersion !== design.version) {
      throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'This design was changed elsewhere. Reload to continue.', details: { currentVersion: design.version, failure: failureOfCode('VERSION_CONFLICT') } });
    }
    const storedRoom = await this.designs.roomDocument(design.roomId);
    const stored = withSnappedLayer(SceneDocumentSchema.parse(design.scene), storedRoom.floorPolygon, storedRoom.walls);
    // The SAVED scene is authoritative: an editor scene that differs (unsaved edits) is a stale request, never a different baseline.
    if (sent && sceneDigestOf(sent) !== sceneDigestOf(stored)) {
      throw new ConflictException({ code: 'SCENE_STALE', message: 'The editor scene differs from the saved design. Save or reload to continue.', details: { currentVersion: design.version, failure: failureOfCode('SCENE_STALE') } });
    }
    const room = effectiveRoom(storedRoom, stored);
    this.entitlements.assertAiPropose(await this.entitlements.forUser(userId), charge);
    // S6 §4.5: a plan only moves existing items; placements are counted as a save counts them, grandfathered against the stored design.
    const placedBefore = countedPlacements(stored, room);
    if (closeSignal?.aborted) throw new AiError('AI_ABORTED');
    const lease = await this.leases.acquire(`user:${userId}`);
    try {
      const again = await this.replayOf(userId, identity);
      if (again) return again;
      this.entitlements.assertAiPropose(await this.entitlements.forUser(userId), charge);
      if (closeSignal?.aborted) throw new AiError('AI_ABORTED');
      const operationId = newOperationId();
      const baseline = await this.designs.evaluate(design.roomId, stored, stored);
      const rebuilt = buildServerPlan({ proposal, design: { id: design.id, version: design.version, scene: stored }, room, products: baseline.dims, ...(viewHeadingRad !== undefined ? { viewHeadingRad } : {}) });
      if (!rebuilt.ok) {
        const failure = failureOfCode(rebuilt.code, rebuilt.detail ? { detail: rebuilt.detail } : {});
        const body = { code: rebuilt.code, message: 'The plan was refused.', ...(rebuilt.detail || failure ? { details: { ...(rebuilt.detail ? { detail: rebuilt.detail } : {}), ...(rebuilt.recovery ? { recovery: rebuilt.recovery } : {}), ...(failure ? { failure } : {}) } } : {}) };
        throw rebuilt.status === 409 ? new ConflictException(body) : new BadRequestException(body);
      }
      const { built } = rebuilt;
      const run = executeServerPlan(built, { design: { id: design.id, version: design.version, scene: stored }, room, products: baseline.dims, ...(planReplanEnabled() ? { replan: true } : {}) });
      const title = (dto.locale ?? 'tr') === 'en' ? 'Coordinated rearrangement' : 'Koordineli yeniden düzenleme';
      const base = { designId, baseVersion: dto.baseVersion, mode: dto.mode, summary: { roomType: null, style: [] as string[], title } };
      // The response of a plan that changes nothing: the SAVED scene, a status the editor refuses to apply, the reason in `plan.refusal`.
      const noScene = (outcome: PlanOutcome, refusal: { code: string; detail?: string }, execution?: Parameters<typeof planReportOf>[0]['execution'], shadow = false): ProposalCore => {
        const status = shadow ? 'recovery_needed' : intentStatusOfPlan(outcome);
        const report = execution
          ? planReportOf({ built, execution, outcome, applicable: false, requiresApproval: false, baseVersion: design.version, scene: stored, refusal })
          : refusedPlanReport({ built, outcome, baseVersion: design.version, scene: stored, refusal });
        const itemIds = built.plan.actions.flatMap((a) => ('targetId' in a ? [String((a as { targetId: string }).targetId)] : [])).slice(0, 20);
        const warningCode = { satisfied: undefined, partial: 'LAYOUT_INTENT_PARTIAL', unsupported: 'LAYOUT_INTENT_UNSUPPORTED', infeasible: 'LAYOUT_INTENT_INFEASIBLE', unresolved: 'LAYOUT_INTENT_UNRESOLVED', recovery_needed: RECOVERY_WARNING }[status];
        return {
          ...base, scene: stored, aiItemIds: [], cost: baseline.cost as unknown as ProposalCore['cost'], band: null, addedTotalTry: 0, slots: [], unplaced: [],
          warnings: warningCode ? [{ code: warningCode, itemIds }] : [], unlitFixtureItemIds: [],
          intentOutcome: { status, items: [], ...(status === 'recovery_needed' ? { recovery: { reason: outcome === 'contradictory' ? 'CONTRADICTORY' as const : 'UNVERIFIED_REQUIREMENTS' as const } } : {}) },
          plan: report,
        };
      };
      if (run.stage === 'refused') {
        this.logger.log({ code: 'AI_PLAN_REFUSED', mode: flag, outcome: run.outcome, refusal: run.refusal.code });
        if (flag === 'shadow') return await this.uncharged(userId, operationId, noScene(run.outcome, run.refusal));
        return await this.finalize(userId, identity, charge, operationId, noScene(run.outcome, run.refusal));
      }
      // S3.3: a card with a parent attempt (corrected / repaired) is never silently applicable while a correction gate is on: it needs the user's approval.
      const corrected = Boolean(proposal.source && 'parentAttemptId' in proposal.source && proposal.source.parentAttemptId) && correctedCardGateEnabled();
      const execution = corrected && (run.execution.outcome === 'satisfied' || run.execution.outcome === 'partial')
        ? { ...run.execution, applicable: false, requiresApproval: true } : run.execution;
      this.logger.log({ code: flag === 'shadow' ? 'AI_PLAN_SHADOW' : 'AI_PLAN_EXECUTED', outcome: execution.outcome, strategy: execution.trace.strategy, evaluations: execution.trace.evaluations,
        ms: execution.trace.ms, satisfied: execution.satisfiedActionIds.length, unmet: execution.unmetActionIds.length, ...(execution.refusal ? { refusal: execution.refusal.code } : {}) });
      // Shadow: the executor ran and was observed; the editor gets no scene and nothing it could apply, so nothing is charged (S6 §4.4).
      if (flag === 'shadow') return await this.uncharged(userId, operationId, noScene('rejected', { code: 'PLAN_SHADOW' }, execution, true));
      // satisfied = applicable; partial = approvable (the executor sets requiresApproval, not applicable): both carry the scene, partial needs the user's approval.
      // S3.3: a satisfied result can also be approval-gated (replanned / corrected): applicable:false, requiresApproval:true.
      const applicable = (execution.outcome === 'satisfied' || execution.outcome === 'partial') && (execution.applicable || execution.requiresApproval);
      if (!applicable) return await this.finalize(userId, identity, charge, operationId, noScene(execution.outcome, execution.refusal ?? { code: execution.unmetReason ? execution.unmetReason.toUpperCase() : execution.outcome.toUpperCase() }, execution));

      // Post-checks on the MATERIALISED scene: the executor's own gate is not the last word.
      const final = SceneDocumentSchema.parse(execution.scene);
      const unsafe = (code: string, detail?: string) => this.finalize(userId, identity, charge, operationId, noScene('unsafe', { code, ...(detail ? { detail } : {}) }, execution));
      // S3.1: the editor merge never moves a composition member (MOD-00 section 4.6), so a plan that changes one cannot be applied as previewed: refused, no scene.
      const changedIds = changedItemIds(stored, final);
      const storedById = new Map(stored.items.map((i) => [i.id, i] as const));
      const member = final.items.find((i) => changedIds.includes(i.id) && (i.compositionId || storedById.get(i.id)?.compositionId));
      if (member) return await unsafe('EDITOR_MERGE_UNSUPPORTED', member.id.slice(0, 80));
      const evaluated = await this.designs.evaluate(design.roomId, final, stored);
      const unreachable = unreachableOpeningIdsOf(room, evaluated.dims, final);
      const gate = { validation: evaluated.validation, unreachableOpeningIds: unreachable };
      if (!finalSaveGate(gate).passed) return await unsafe('POST_SAVE_GATE', finalSaveGate(gate).blockCodes[0]);
      if (!finalPhysicalSafetyGate({ ...gate, scene: final, room, products: evaluated.dims }).passed) return await unsafe('POST_PHYSICAL_SAFETY');
      try {
        await this.designs.assertProductRules(room, final, stored);
      } catch (error) {
        if (error instanceof HttpException) return await unsafe('POST_PRODUCT_RULES');
        throw error;
      }
      await this.entitlements.assertPlacements(userId, designId, { before: placedBefore, after: countedPlacements(final, room) });
      const ledger = reverifyLedger({ built, execution, scene: final, room, products: evaluated.dims, ...(viewHeadingRad !== undefined ? { viewHeadingRad } : {}) });
      if (!ledger.ok) return await unsafe('POST_LEDGER', ledger.detail);

      const outcome = execution.outcome;
      const status = intentStatusOfPlan(outcome) as 'satisfied' | 'partial';
      const report = planReportOf({ built, execution, outcome, applicable: execution.outcome === 'satisfied' && execution.applicable, requiresApproval: execution.requiresApproval, baseVersion: design.version, scene: final, withScene: true, ...(corrected ? { corrected: true } : {}) });
      const opOf = (actionId: string) => proposal.actions.find((a) => a.id === actionId)?.destination[0]?.kind ?? 'move';
      const unmetIds = execution.verdicts.filter((v) => v.status !== 'satisfied').map((v) => v.targetId);
      const core: ProposalCore = {
        // The editor merges exactly these ids (as the S1 path's placed ids): every item the plan actually changed, carried children included.
        ...base, scene: final, aiItemIds: changedIds, cost: evaluated.cost as unknown as ProposalCore['cost'], band: null, addedTotalTry: 0, slots: [], unplaced: [],
        warnings: [...evaluated.validation.issues.filter((i) => i.severity === 'WARNING').slice(0, 20).map((i) => ({ code: i.code as string, itemIds: [...i.itemIds] })),
          ...(status === 'partial' ? [{ code: 'LAYOUT_INTENT_PARTIAL', itemIds: unmetIds.slice(0, 20) }] : [])],
        unlitFixtureItemIds: [],
        intentOutcome: {
          status,
          items: report.actions.slice(0, 40).map((a) => ({ itemId: a.targetId, operation: opOf(a.actionId), achievedM: a.movedM })),
          requirements: execution.verdicts.flatMap((v) => v.requirements).slice(0, 64).map((r) => ({ id: r.id, itemId: r.itemId, source: r.source, predicate: r.predicate, status: r.status === 'unmet' ? 'unmet' : r.status })) as NonNullable<ProposalCore['intentOutcome']>['requirements'],
        },
        plan: report,
      };
      this.logger.debug?.(`AI plan ${designId} ${outcome} in ${Date.now() - startedAt} ms`);
      return await this.finalize(userId, identity, charge, operationId, core);
    } finally {
      await lease.release();
    }
  }

  private async boundProposal(userId: string, proposal: PlanProposal): Promise<PlanProposal> {
    const unbound = (message: string) => new BadRequestException({ code: 'USER_REQUEST_UNBOUND', message });
    const { source } = proposal;
    if (!source) throw unbound('The plan is not bound to a chat message.');
    const scope = { conversationId: source.conversationId, conversation: { id: source.conversationId, userId, deletedAt: null } };
    const row = await this.prisma.aiChatMessage.findFirst({
      where: { ...scope, id: source.messageId, role: 'user' },
      select: { content: true },
    });
    const authoritative = row ? userRequestOfStored(textOfStoredContent(row.content)) : '';
    if (!authoritative) throw unbound('The chat message of this plan was not found.');
    if (proposal.userRequest !== authoritative) throw new BadRequestException({ code: 'USER_REQUEST_MISMATCH', message: 'The request text does not match the chat message.' });

    const identity = PlanCardSourceSchema.safeParse(source);
    const noCard = () => new BadRequestException({ code: 'PLAN_CARD_UNBOUND', message: 'The issued plan card was not found.' });
    if (!identity.success) throw noCard();
    const assistant = await this.prisma.aiChatMessage.findFirst({
      where: { ...scope, id: identity.data.assistantMessageId, role: 'assistant', truncated: false },
      select: { content: true },
    });
    const stored = assistant && issuedPlanCardOf(assistant.content, identity.data.assistantMessageId)?.planProposal;
    if (!stored) throw noCard();
    if (canonicalJson(proposal) !== canonicalJson(stored)) {
      throw new BadRequestException({ code: 'PLAN_CARD_MISMATCH', message: 'The plan does not match the issued card.' });
    }
    const parentId = stored.source.parentAttemptId;
    if (parentId) {
      const parent = await this.prisma.aiChatMessage.findFirst({
        where: { ...scope, id: parentId, role: 'assistant', truncated: false },
        select: { content: true },
      });
      if (!Array.isArray(parent?.content) || !parent.content.some((block) => block && typeof block === 'object'
        && 'type' in block && block.type === 'tool_use' && 'name' in block && block.name === 'propose_rearrange')) throw noCard();
    }
    return stored;
  }

  /**
   * AI-31: the room's home context for the layout engine. With `AI_DESIGN_RULES=off` there is no read at all; a failed read never
   * fails a proposal (the context is advisory), it only means none. The brief's room type is filled in by the pipeline.
   */
  private async roomContext(roomId: string, room: Parameters<typeof buildLayoutContext>[0]): Promise<LayoutContext | undefined> {
    if (designRulesMode() === 'off') return undefined;
    try {
      return buildLayoutContext(room, await this.homes.contextForRoom(roomId));
    } catch (error) {
      this.logger.warn(`AI-31 room context unavailable for room ${roomId}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** AI-24: receipt-only recovery; no body, photos, generation, lease or quota charge on this path. */
  async proposalReceipt(userId: string, designId: string, requestKey: string): Promise<ProposalResponse> {
    await this.designs.owned(userId, designId);
    if (!/^[\x21-\x7e]{1,128}$/.test(requestKey))
      throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Invalid request key.' });
    const receipt = await this.prisma.aiProposalReceipt.findUnique({
      where: { userId_requestKey: { userId, requestKey } }, select: { id: true, proposalJson: true },
    });
    // The initial POST may still be in flight, or may never have arrived. Never replace it with a text-only proposal.
    if (!receipt) throw new AiError('AI_BUSY');
    const stored = StoredProposalSchema.parse(receipt.proposalJson);
    if (stored.designId !== designId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Proposal not found.' });
    const ent = await this.entitlements.forUser(userId);
    return ProposalResponseSchema.parse({
      ...stored, proposalId: receipt.id, replayed: true, usage: { ...stored.usage, replayed: true }, allowance: { remaining: ent.credits.total },
    });
  }

  /**
   * RD-3 (env `AI_STYLE_RANKING`): the ranking input of a FULL_ROOM proposal, or nothing (off, other modes, or a failed read: the
   * pipeline then keeps today's spread cut). Seed = the server requestKey plus the optional variation. One bounded read of this
   * user's recent receipts (see {@link recentFullRoomProductIds}); the scene's own product ids ride along.
   */
  private async styleRankingFor(
    userId: string, designId: string, mode: string, requestKey: string, variation: string | undefined, working: SceneDocument,
  ): Promise<{ styleRanking?: StyleRankingInput }> {
    const flag = styleRankingMode(this.config.get('AI_STYLE_RANKING'));
    if (flag === 'off' || mode !== 'FULL_ROOM') return {};
    const priorProductIds = await recentFullRoomProductIds(this.prisma, userId, designId, () => Date.now()).catch(() => []);
    return { styleRanking: { mode: flag, seed: variation ? `${requestKey}|${variation}` : requestKey, priorProductIds, sceneProductIds: [...new Set(working.items.map((i) => i.productId))] } };
  }

  private async finalize(userId: string, identity: { requestKey: string; inputHash: string }, charge: AiProposalCharge, operationId: string, core: ProposalCore): Promise<ProposalResponse> {
    const ledger = await this.usage.operationUsage(operationId);
    const stored: StoredProposal = {
      ...core,
      usage: {
        replayed: false, calls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens,
        cacheReadTokens: ledger.cacheReadTokens, cacheWriteTokens: ledger.cacheWriteTokens, costMicroUsd: ledger.costMicroUsd.toString(), durationMs: ledger.durationMs,
        stages: ledger.rows.map((r) => ({ feature: r.feature, outcome: r.outcome, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costMicroUsd: r.costMicroUsd === null ? null : r.costMicroUsd.toString() })),
      },
    };
    let checked = StoredProposalSchema.safeParse(stored);
    // AI-20a (code review 2-3): the optional existing-item suggestions never cost the proposal: a list the contract refuses, or one
    // that pushes the snapshot over its size limit, is left out and the proposal is stored without it.
    const withoutSuggestions = () => {
      const { existingSuggestions: _dropped, ...rest } = stored;
      return StoredProposalSchema.safeParse(rest);
    };
    if (!checked.success && stored.existingSuggestions) checked = withoutSuggestions();
    if (!checked.success) throw new AiProposalFailedException('SAVE_RULES', { stage: 'RESPONSE' });
    let json = JSON.stringify(checked.data);
    if (Buffer.byteLength(json, 'utf8') > MAX_SNAPSHOT_BYTES && checked.data.existingSuggestions) {
      checked = withoutSuggestions();
      if (!checked.success) throw new AiProposalFailedException('SAVE_RULES', { stage: 'RESPONSE' });
      json = JSON.stringify(checked.data);
    }
    if (Buffer.byteLength(json, 'utf8') > MAX_SNAPSHOT_BYTES) throw new AiProposalFailedException('TOO_LARGE');
    const receipt = await this.entitlements.consumeAiProposal(userId, identity, JSON.parse(json) as Prisma.InputJsonObject, charge);
    const ent = await this.entitlements.forUser(userId);
    return { ...checked.data, proposalId: receipt.id, replayed: false, allowance: { remaining: ent.credits.total } };
  }

  /**
   * S6 §4.4: a plan answer the user cannot apply in shadow mode (AI_ACTION_PLAN_EXECUTOR=shadow) costs nothing: no credit charge and no
   * receipt. Without a receipt a repeat of the same request runs the deterministic executor again (no provider call) and returns the
   * same uncharged answer; `accept` finds no receipt for it (a shadow result is never accept-eligible anyway).
   */
  private async uncharged(userId: string, operationId: string, core: ProposalCore): Promise<ProposalResponse> {
    const ledger = await this.usage.operationUsage(operationId);
    const ent = await this.entitlements.forUser(userId);
    return ProposalResponseSchema.parse({
      ...core, proposalId: operationId, replayed: false, allowance: { remaining: ent.credits.total },
      usage: {
        replayed: false, calls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens,
        cacheReadTokens: ledger.cacheReadTokens, cacheWriteTokens: ledger.cacheWriteTokens, costMicroUsd: ledger.costMicroUsd.toString(), durationMs: ledger.durationMs,
        stages: ledger.rows.map((r) => ({ feature: r.feature, outcome: r.outcome, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costMicroUsd: r.costMicroUsd === null ? null : r.costMicroUsd.toString() })),
      },
    });
  }

  private async replayOf(userId: string, identity: { requestKey: string; inputHash: string }): Promise<ProposalResponse | null> {
    const receipt = await this.entitlements.aiProposalReceipt(userId, identity);
    if (!receipt) return null;
    const stored = StoredProposalSchema.parse(receipt.proposalJson);
    const ent = await this.entitlements.forUser(userId);
    return ProposalResponseSchema.parse({
      ...stored, proposalId: receipt.id, replayed: true, usage: { ...stored.usage, replayed: true }, allowance: { remaining: ent.credits.total },
    });
  }

  /**
   * Records `AI_ACCEPT` once per accepted proposal, and only for a proposal that was really applied and saved (S3.1). The event id is the
   * receipt id, so a repeat is a primary-key violation (P2002), which is success; an existing event answers first (idempotent), before any
   * check, so a replay after the design moved on is still `{ ok: true }`. Everything stored is derived from the RECEIPT and the SAVED scene:
   * the client's counts are never read (`claim.applied` is accepted for old clients and ignored). Refusals are 409 with a stable code:
   *  - ACCEPT_NOT_ELIGIBLE: shadow / unsafe / refused / unsupported / unresolved receipts, or one that carried no applicable scene;
   *  - ACCEPT_NOT_APPROVED: a partial plan without the user's explicit approval (`approvedPartial: true`);
   *  - ACCEPT_STALE: the design is not at the version the client says it just saved (or none was sent);
   *  - ACCEPT_SCENE_MISMATCH: the saved scene is not the scene the plan receipt materialised (its digest, normalised as `propose` does);
   *  - ACCEPT_NOT_APPLIED: none of the receipt's items is in the saved scene as proposed.
   * Ordinary manual saving is untouched: this endpoint is an audit record, never an authorisation.
   */
  async accept(userId: string, designId: string, requestKey: string, claim: AcceptClaim = {}): Promise<{ ok: true }> {
    const design = await this.designs.owned(userId, designId);
    const receipt = await this.prisma.aiProposalReceipt.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
    const parsed = receipt ? StoredProposalSchema.safeParse(receipt.proposalJson) : null;
    if (!receipt || !parsed?.success || parsed.data.designId !== designId) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Proposal not found.' });
    }
    const p = parsed.data;
    if (await this.prisma.interactionEvent.findUnique({ where: { id: receipt.id }, select: { id: true } })) return { ok: true };
    const refuse = (code: string, message: string): never => { throw new ConflictException({ code, message }); };
    const plan = p.plan;
    const status = p.intentOutcome?.status;
    const finishCount = plan ? 0 : p.slots.filter((x) => x.status === 'FINISH').length;
    let outcome: string;
    let needsApproval: boolean;
    if (plan) {
      const satisfied = plan.outcome === 'satisfied' && (plan.applicable || plan.requiresApproval) && !plan.refusal;
      const partial = plan.outcome === 'partial' && plan.requiresApproval && !plan.refusal;
      if (!satisfied && !partial) return refuse('ACCEPT_NOT_ELIGIBLE', 'This proposal had no applicable scene.');
      outcome = plan.outcome;
      needsApproval = partial || plan.requiresApproval;
    } else {
      // A finish-only S1 proposal (paint / floor, no items) is eligible; its finishes are checked on the saved scene below.
      if (status === 'recovery_needed' || status === 'unsupported' || status === 'infeasible' || status === 'unresolved' || (p.aiItemIds.length === 0 && finishCount === 0)) {
        return refuse('ACCEPT_NOT_ELIGIBLE', 'This proposal had no applicable scene.');
      }
      outcome = status ?? 'applied';
      needsApproval = status === 'partial';
    }
    if (needsApproval && claim.approvedPartial !== true) return refuse('ACCEPT_NOT_APPROVED', 'A partial proposal needs the explicit approval of the user.');
    if (claim.savedVersion === undefined || design.version !== claim.savedVersion) return refuse('ACCEPT_STALE', 'The design is not at the version this proposal was saved as.');
    // The saved scene, normalised exactly as the receipt digest was computed (`propose` hashes `withSnappedLayer(parse(design.scene), floor, walls)` + moves).
    let saved = SceneDocumentSchema.parse(design.scene);
    if (plan) {
      const room = await this.designs.roomDocument(design.roomId);
      saved = withSnappedLayer(saved, room.floorPolygon, room.walls);
      if (sceneDigestOf(saved) !== plan.sceneDigest) return refuse('ACCEPT_SCENE_MISMATCH', 'The saved scene is not the scene of this proposal.');
    }
    const proposed = new Map(p.scene.items.map((i) => [i.id, i] as const));
    const savedById = new Map(saved.items.map((i) => [i.id, i] as const));
    const itemCount = p.aiItemIds.filter((id) => proposed.has(id) && isDeepStrictEqual(savedById.get(id), proposed.get(id))).length;
    // Finish-only S1 proposals: each FINISH slot is checked on the scene field its layer writes (floor / walls / ceiling) as proposed (review fix).
    const finishFields: Record<string, readonly (keyof SceneDocument)[]> = { FLOOR: ['floor'], WALL: ['defaultWall', 'walls'], CEILING: ['ceiling'] };
    const finishesMatched = plan ? 0 : p.slots.filter((x) => x.status === 'FINISH' && (finishFields[x.layer] ?? []).length > 0
      && (finishFields[x.layer] ?? []).every((field) => isDeepStrictEqual((saved as Record<string, unknown>)[field], (p.scene as Record<string, unknown>)[field]))).length;
    if (itemCount === 0 && !(p.aiItemIds.length === 0 && finishesMatched > 0)) return refuse('ACCEPT_NOT_APPLIED', 'None of the proposed items or finishes is in the saved scene.');
    const totalTry = p.addedTotalTry ?? p.band?.proposalTotal ?? addedTotalOf(p);
    try {
      await this.prisma.interactionEvent.create({
        data: {
          id: receipt.id, type: InteractionType.AI_ACCEPT, userId, productId: null,
          metadata: {
            designId, proposalId: receipt.id, receiptId: receipt.id, mode: p.mode, outcome, itemCount, proposedItemCount: p.aiItemIds.length, totalTry,
            ...(finishCount > 0 ? { finishCount, finishesMatched } : {}),
            sceneDigest: sceneDigestOf(saved), savedVersion: design.version, baseVersion: p.baseVersion, approvedPartial: claim.approvedPartial === true,
            ...(p.existingSuggestions?.length ? { suggestionsOffered: p.existingSuggestions.length } : {}),
          },
        },
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error;
    }
    return { ok: true };
  }
}

/** What an accept call claims. `applied` is the legacy client count block: accepted for compatibility, never read. */
export interface AcceptClaim { savedVersion?: number; approvedPartial?: boolean; applied?: { itemCount: number; totalTry: number; suggestionsOffered?: number; suggestionsAccepted?: number } }

/**
 * AI-14 F8: what a proposal without a band adds (its priced slots; finishes and openings at their unit price x 1). Only for receipts
 * stored before `addedTotalTry` (AI-16 E): a per-m2/L finish is not priced by its area here.
 */
function addedTotalOf(p: { slots: { unitPrice: number | null; itemIds: string[]; status: string }[] }): number {
  return Math.round(p.slots.reduce((n, x) => n + (x.unitPrice ?? 0) * (x.status === 'PLACED' || x.status === 'PICKED' ? Math.max(1, x.itemIds.length) : x.status === 'FINISH' ? 1 : 0), 0) * 100) / 100;
}

/** Ids of the items whose record differs between the saved and the returned scene (moved targets and their carried children). */
function changedItemIds(before: SceneDocument, after: SceneDocument): string[] {
  const saved = new Map(before.items.map((i) => [i.id, i] as const));
  return after.items.filter((i) => !isDeepStrictEqual(saved.get(i.id), i)).map((i) => i.id);
}
