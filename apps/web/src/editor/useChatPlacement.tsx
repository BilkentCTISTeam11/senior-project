import { useContext, useEffect, useRef, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useAuthStore } from '../auth/auth.store';
import { meQueryKey, type Me } from '../auth/auth.api';
import { newBlockIssues } from './ai/mergeProposal';
import { useAiStore } from './ai/ai.store';
import { useEditorStore } from './editor.store';
import { intentKey, useAiPanelStore } from './ai-panel/ai-panel.store';
import { currentViewHeadingRad } from './viewHeading';
import { cardMoveOf, markApplied, markPreviewing, markRejected } from './ai-panel/interactionLog';
import { describeDone, describeReduced, isViewUnsupported, moveFacts, recoveryKey } from './ai/intentOutcome';
import { itemNamer, planErrorKey, planProposalSchema, planReasonKey, reportedPlanView, type PlanView } from './ai/planView';
import { isReplaceableProduct } from './replaceFit';
import { fetchProductsBatch } from './editor.api';
import { effectiveFit, roomOpenings } from '@keyif/scene-engine';
import { WALL_MATERIALS } from './materials';
import { roomDesignFields, roomDesignForm, roomDesignInsufficient } from './ai/roomDesignIntent';
import type { PlanCatalogue } from '@keyif/api-client';
import { openingFitContext, type ApplyOpeningProduct } from './newRoomDefaults';

const context = { designId: z.string().uuid(), userId: z.string().min(1), cardId: z.string().min(1).max(128).optional() };
const intentSchema = z.discriminatedUnion('kind', [
  z.object({ ...context, kind: z.literal('place'), note: z.string().max(200).optional(), productIds: z.array(z.string().uuid()).min(1).max(12) }),
  z.object({ ...context, kind: z.literal('rearrange'), designVersion: z.number().int().min(0).optional(), arrangeVariant: z.literal('different').optional(), productIds: z.array(z.string().uuid()).min(1).max(12).optional(), note: z.string().max(200).optional(), moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), moveReferenceItemId: z.string().min(1).max(128).optional(), moveReferenceItemIds: z.tuple([z.string().min(1).max(128), z.string().min(1).max(128)]).optional(), seatingIntent: z.enum(['tv', 'conversation']).optional(), destinationHint: z.object({ kind: z.string().min(1).max(64), referenceId: z.string().min(1).max(128).optional(), direction: z.string().min(1).max(64).optional(), frame: z.string().min(1).max(32).optional(), amount: z.string().min(1).max(64).optional(), distanceM: z.number().finite().positive().max(100).optional() }).optional(), canonicalDestination: z.array(z.object({ kind: z.string().min(1).max(64), referenceId: z.string().min(1).max(128).optional(), otherReferenceId: z.string().min(1).max(128).optional(), direction: z.string().min(1).max(64).optional(), frame: z.string().min(1).max(32).optional(), amount: z.string().min(1).max(64).optional(), distanceM: z.number().finite().min(0).max(100).optional(), /* FIX-01 Part 6: the resolved members of beside / against_wall / rotate (strict values: the server resolved them) */ side: z.enum(['left', 'right', 'both']).optional(), gapM: z.number().finite().min(0).max(2).optional(), openingId: z.string().min(1).max(128).optional(), wallIndex: z.number().int().min(0).max(39).optional(), cornerIndex: z.number().int().min(0).max(199).optional(), deg: z.number().finite().min(-360).max(360).optional() })).min(1).max(2).optional(), userRequest: z.string().min(1).max(2000).optional(), extraConstraints: z.array(z.string().min(1).max(60)).min(1).max(4).optional(), keepItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), planProposal: planProposalSchema.optional() }),
  z.object({ ...context, kind: z.literal('replace'), itemId: z.string().min(1).max(128), productId: z.string().uuid() }),
  z.object({ ...context, kind: z.literal('remove'), itemIds: z.array(z.string().min(1).max(128)).min(1).max(8).refine((ids) => new Set(ids).size === ids.length) }),
  z.object({ ...context, kind: z.literal('opening_product'), openingId: z.string().min(1).max(64), productId: z.string().uuid() }),
  z.object({ ...context, kind: z.literal('room_design'), ...roomDesignFields }),
  z.object({ ...context, kind: z.literal('wall_finish'), walls: z.array(z.number().int().min(1).max(40)).min(1).max(40), allWalls: z.boolean(),
    paint: z.discriminatedUnion('source', [z.object({ source: z.literal('product'), productId: z.string().uuid(), key: z.string().min(1).max(80) }), z.object({ source: z.literal('library'), key: z.string().min(1).max(80) })]) }),
]);
type Intent = z.infer<typeof intentSchema>;
/** Every card (replace, remove, wall paint, door/window, place, rearrange) shows its result in the chat; a blocked or refused one leaves the card pending or failed with the reason. */
const outcomeOf = (intent: Intent, outcome: Parameters<ReturnType<typeof useAiPanelStore.getState>['setReplaceOutcome']>[1]) =>
  useAiPanelStore.getState().setReplaceOutcome(intentKey(intent), outcome);
/** S1.3: the targeted move a rearrange card stands for (what the chat's interaction context tracks); null for every other card. */
const cardMove = (intent: Intent) => intent.kind === 'rearrange' && intent.cardId ? cardMoveOf(intent) : null;
const STALE_CARD = 'assistant.design.staleMoveCard';
/** The card ended without applying anything (rejected, discarded or failed): the interaction context says so, never 'applied'. */
const rejectedMove = (intent: Intent) => { const move = cardMove(intent); if (move) markRejected(intentKey(intent), move); };
const failedWith = (intent: Intent, reason: string, plan?: PlanView) => { rejectedMove(intent); outcomeOf(intent, { status: 'failed', reason, ...(plan ? { plan } : {}) }); };
/** S2.3: the coordinated plan a rearrange card carries (undefined for every other card). */
const planOf = (intent: Intent) => intent.kind === 'rearrange' ? intent.planProposal : undefined;
const HIGHLIGHT_MS = 1500;
/** How long a ready proposal may wait for its products and validation before it is thrown away and the card says it took too long. */
const REVIEW_WAIT_MS = 15000;
/** Brief outline on the changed item (the editor's hover outline): static, no camera move, so nothing to tone down for reduced motion. */
function highlightItem(itemId: string) {
  const { setHoveredItem } = useEditorStore.getState();
  setHoveredItem(itemId);
  setTimeout(() => { if (useEditorStore.getState().hoveredItemId === itemId) useEditorStore.getState().setHoveredItem(null); }, HIGHLIGHT_MS);
}
/** Confirmation consumes navigation state once; unresolved work waits for an explicit discard before retry. */
export function useChatPlacement(designId: string | undefined, editable: boolean, applyOpeningProduct?: ApplyOpeningProduct) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const userId = useAuthStore((s) => s.principal?.id);
  const panelIntent = useAiPanelStore((s) => s.intent);
  const sheet = useEditorStore((s) => s.sheet);
  const presenting = useEditorStore((s) => s.presenting);
  const consumed = useRef<string | null>(null);
  const mounted = useRef(false);
  const active = useRef<AbortController | null>(null);
  const pending = useRef<Intent | null>(null);
  const watching = useRef<(() => void) | null>(null);
  /** S1.2: a partial result waiting for the user's Approve / Reject (its preview is the AI store's review). */
  const preview = useRef<{ intent: Intent; key: string; decide: (accept: boolean) => void } | null>(null);
  const scope = useRef(`${userId ?? ''}:${designId ?? ''}`);
  const [blocked, setBlocked] = useState<Intent | null>(null);
  useEffect(() => {
    const nextScope = `${userId ?? ''}:${designId ?? ''}`;
    if (scope.current !== nextScope) { scope.current = nextScope; queueMicrotask(() => { if (mounted.current) setBlocked(null); }); }
    mounted.current = true;
    return () => {
      mounted.current = false; active.current?.abort(); watching.current?.(); watching.current = null; pending.current = null;
      // A preview nobody can approve any more is thrown away: the scene was never changed.
      if (preview.current) { const waiting = preview.current; preview.current = null; useAiStore.getState().discard(); rejectedMove(waiting.intent); outcomeOf(waiting.intent, null); }
      useAiPanelStore.getState().clearApplying(); useAiPanelStore.getState().setInlinePlacement(false);
      const panel = useAiPanelStore.getState();
      if (panel.intent && panel.intent.value.designId === designId && panel.intent.value.userId === userId) panel.clearPlacement(panel.intent.id);
      if (panel.blockedPlacement && panel.blockedPlacement.designId === designId && panel.blockedPlacement.userId === userId) panel.setBlockedPlacement(null);
    };
  }, [designId, userId]);

  const valid = (intent: Intent) => mounted.current && scope.current === `${intent.userId}:${intent.designId}` && editable && useAuthStore.getState().principal?.id === intent.userId
    && intent.designId === designId && useEditorStore.getState().designId === designId && !useEditorStore.getState().readOnly && Boolean(useEditorStore.getState().scene);
  const notice = (key: string, values?: Record<string, string | number>) => useEditorStore.setState((state) => ({ placementNotice: key, placementNoticeSeq: state.placementNoticeSeq + 1, placementNoticeParams: values ? { key, values } : null }));
  const language = i18n?.language ?? 'en';
  const unresolved = () => {
    const ai = useAiStore.getState();
    return ai.phase === 'pending' || ai.phase === 'review' || Boolean(ai.resume) || ai.resumeBlocked || useEditorStore.getState().aiPhase !== 'idle' && ai.phase !== 'error' && ai.phase !== 'applied';
  };
  /**
   * A confirmed place / rearrange card puts the result straight into the room and never opens the AI proposal view: the proposal is
   * requested in the background and, once it is ready and checked exactly as the review checks it (no new blocking issue, within the
   * placement quota, nothing unsafe), applied as ONE undoable step. When it cannot be applied the proposal is thrown away and the card
   * says why, so the user can ask again; nothing is left behind in the AI panel.
   */
  // The plan's placement limit is read from the cached profile when the proposal is ready (the review reads the same value); without a client or profile it is unknown, as in the review.
  const queryClient = useContext(QueryClientContext);
  const placementLimit = () => queryClient?.getQueryData<Me>(meQueryKey)?.entitlements.placementsPerDesign.limit ?? null;
  const watchProposal = (intent: Intent, baseline: ReturnType<typeof useEditorStore.getState>) => {
    const sceneChanged = () => {
      if (intent.kind !== 'rearrange' || !(intent.moveItemIds?.length || intent.planProposal)) return false;
      const current = useEditorStore.getState();
      return current.scene !== baseline.scene || current.version !== baseline.version;
    };
    watching.current?.();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let finished = false;
    let recheck = false;
    let awaitingDecision = false;
    const stop = () => { finished = true; useAiPanelStore.getState().setInlinePlacement(false); if (timer) clearTimeout(timer); unwatch(); if (watching.current === unwatch) watching.current = null; };
    // Development only: why a card did not place (the card shows the user-facing reason, this adds the numbers).
    const giveUp = (reason: string, detail?: Record<string, unknown>, plan?: PlanView) => {
      if (import.meta.env.DEV) console.debug('[chat-placement] gave up', reason, detail ?? {});
      stop(); useAiStore.getState().discard(); notice(reason); failedWith(intent, reason, plan);
    };
    const planned = planOf(intent);
    /** S2.3: names of the items as the editor shows them, for the plan's display. */
    const planView = (report: NonNullable<ReturnType<typeof useAiStore.getState>['proposal']>['plan'], scene = useEditorStore.getState().scene) =>
      planned && report ? reportedPlanView(planned, report, itemNamer(scene, useEditorStore.getState().products, t('assistant.design.intent.itemFallback'))) : undefined;
    const settle = (state: ReturnType<typeof useAiStore.getState>) => {
      if (finished) return;
      // A partial preview waits for the user; it only ends here when the proposal is discarded or applied from elsewhere.
      if (awaitingDecision) { if (state.phase !== 'review') { stop(); preview.current = null; if (state.phase !== 'applied') rejectedMove(intent); outcomeOf(intent, null); } return; }
      if (state.phase === 'pending') return;
      if (sceneChanged()) { giveUp(STALE_CARD); return; }
      if (state.phase === 'error') {
        stop();
        // S2.3: a plan request is refused with its own codes (stale card, disabled, a veto against the user's words, ...): each says what happened.
        const klass = state.error?.klass;
        const reason = planned && klass ? planErrorKey(klass.code, klass.details) : null;
        failedWith(intent, reason ?? 'assistant.design.proposalFailed');
        return;
      }
      if (state.phase !== 'review') { stop(); outcomeOf(intent, null); return; } // discarded or applied by hand meanwhile: the card is pending again
      // S2.3: a plan is applicable only when the server says so for the exact version the editor still shows; `unsafe`, every refusal, a shadow
      // run and an answer without a plan report have no applicable scene and are never approvable: the card says why and the room stays as it is.
      const plan = state.proposal?.plan;
      if (planned) {
        if (!plan) { giveUp(planReasonKey(null), { at: 'plan-missing' }); return; }
        if (plan.baseVersion !== useEditorStore.getState().version) { giveUp(STALE_CARD, { at: 'plan-version' }, planView(plan)); return; }
        if (!((plan.outcome === 'satisfied' && (plan.applicable || plan.requiresApproval)) || (plan.outcome === 'partial' && plan.requiresApproval))) { giveUp(planReasonKey(plan), { at: 'plan-refused', outcome: plan.outcome }, planView(plan)); return; }
      }
      // FIX-01 R4: an already-true request (satisfied, nothing moved) is told as such, not as a failed move.
      if (!planned && state.proposal?.intentOutcome?.status === 'satisfied' && state.proposal.intentOutcome.unchanged) {
        stop(); useAiStore.getState().discard(); notice('assistant.design.alreadyThere'); rejectedMove(intent); outcomeOf(intent, { status: 'unchanged' }); return;
      }
      if (state.productsStatus === 'error') { giveUp('assistant.design.placeFailed', { at: 'products' }); return; }
      if (state.productsStatus !== 'ready' || !state.review) return; // the product batch of the review is still loading
      const intentWarnings = state.proposal?.warnings ?? [];
      const has = (code: string) => intentWarnings.some(w => w.code === code);
      const intentStatus = state.proposal?.intentOutcome?.status;
      // S1.2: a partial result is not an error: it waits as a preview for the user's decision (below), so it is not listed here.
      const intentPartial = intentStatus === 'partial' || has('LAYOUT_INTENT_PARTIAL') || (planned !== undefined && (plan?.outcome === 'partial' || (plan?.requiresApproval === true && plan.outcome === 'satisfied')));
      // S1.2.1: a recovery-needed request moved nothing and asks the user one typed question (per reason); the scene is as it was.
      const recoveryReason = state.proposal?.intentOutcome?.recovery?.reason;
      const intentFailure = intentStatus === 'recovery_needed' || has('LAYOUT_INTENT_RECOVERY_NEEDED') ? recoveryKey(recoveryReason)
        : intentStatus === 'infeasible' || has('LAYOUT_INTENT_INFEASIBLE') ? 'assistant.design.intentInfeasible'
        : intentStatus === 'unsupported' || has('LAYOUT_INTENT_UNSUPPORTED') ? (isViewUnsupported(state.proposal) ? 'assistant.design.intentViewUnsupported' : 'assistant.design.intentUnsupported')
          : intentStatus === 'unresolved' || (!intentPartial && has('LAYOUT_INTENT_UNRESOLVED')) ? 'assistant.design.intentUnresolved' : null;
      if (intentFailure) { giveUp(intentFailure); return; }
      if (state.previewError) { giveUp('assistant.design.placeFailed', { at: 'preview', error: state.previewError }); return; }
      if (!state.previewScene) {
        // The store sets the review first and computes the preview right after, inside the same call: a null scene here is "not computed yet".
        // It only means "nothing placeable" if it is still null once that call is over (a later update runs `settle` again with the scene).
        if (!recheck) {
          recheck = true;
          queueMicrotask(() => {
            recheck = false;
            const now = useAiStore.getState();
            if (finished || now.phase !== 'review' || now.productsStatus !== 'ready' || !now.review || now.previewScene || now.previewError) return;
            giveUp(intent.kind === 'rearrange' ? 'assistant.design.moveNothing' : 'assistant.design.placeNothing', { at: 'preview-scene-null' });
          });
        }
        return;
      }
      if (!state.previewValidation) return; // validation runs (debounced on phones)
      const editor = useEditorStore.getState();
      const limit = placementLimit();
      if (limit !== null && state.previewScene.items.length > limit) { giveUp('assistant.design.placeQuota', { limit, items: state.previewScene.items.length }); return; }
      const blockIssues = newBlockIssues(editor.validation, state.previewValidation);
      if (state.suggestionUnsafe || blockIssues.length > 0) { giveUp('assistant.design.placeBlocked', { unsafeSuggestion: state.suggestionUnsafe, issues: blockIssues.map((issue) => ({ code: issue.code, itemIds: issue.itemIds })) }); return; }
      if (intentPartial) {
        // Keep the proposal as the room preview (the editor already draws it during review) and ask; the 15 s wait no longer applies.
        awaitingDecision = true;
        if (timer) { clearTimeout(timer); timer = null; }
        preview.current = { intent, key: intentKey(intent), decide };
        { const move = cardMove(intent); if (move) markPreviewing(intentKey(intent), move, state.proposal?.intentOutcome); }
        // A single numeric summary cannot describe a compound preview, for example an achieved distance with a missed between constraint.
        const requirements = state.proposal?.intentOutcome?.requirements;
        const compound = requirements && requirements.filter(r => r.source !== 'keep').length > 1;
        const moves = compound || planned ? [] : moveFacts(state.proposal?.intentOutcome, editor.scene, editor.products, t('assistant.design.intent.itemFallback'));
        const view = planView(plan);
        outcomeOf(intent, { status: 'preview', moves, ...(view ? { plan: view } : {}) });
        return;
      }
      stop();
      queueMicrotask(() => applyReady(false));
    };
    /** Applies the checked proposal as ONE undoable step and tells the card (and the notice) what was done. */
    const applyReady = (approvedPreview: boolean) => {
      if (!valid(intent)) { useAiStore.getState().discard(); rejectedMove(intent); outcomeOf(intent, null); return; }
      if (sceneChanged()) { useAiStore.getState().discard(); notice(STALE_CARD); failedWith(intent, STALE_CARD); return; }
      const before = useEditorStore.getState().scene;
      // AI-32 Phase 1: read the proposal's warnings before applying (applying may clear the review).
      const proposal = useAiStore.getState().proposal;
      const warnings = proposal?.warnings ?? [];
      const qualityNote = warnings.some(w => w.code === 'LAYOUT_QUALITY_FLOOR');
      const partial = warnings.some(w => w.code === 'LAYOUT_PARTIALLY_EVALUATED' || w.code === 'LAYOUT_REQUIRED_MISSING');
      const intentOutcome = proposal?.intentOutcome;
      const reduced = warnings.some(w => w.code === 'LAYOUT_INTENT_REDUCED') || intentOutcome?.status === 'reduced';
      const planReport = proposal?.plan;
      const facts = planned ? [] : moveFacts(intentOutcome, before, useEditorStore.getState().products, t('assistant.design.intent.itemFallback'));
      const result = approvedPreview ? useAiStore.getState().applySelected(true) : useAiStore.getState().applySelected();
      if (!result.ok) { useAiStore.getState().discard(); failedWith(intent, 'assistant.design.placeFailed'); return; }
      const first = useAiStore.getState().applied?.itemIds[0] ?? planned?.actions[0]?.targetId;
      // Moves are only told when the engine reported them (no intentOutcome: the notice and card stay as before).
      const told: 'reduced' | 'done' | null = facts.length === 0 ? null : reduced ? 'reduced' : approvedPreview || intentOutcome?.status === 'satisfied' ? 'done' : null;
      if (planned) notice(approvedPreview ? 'assistant.design.placedPreview' : 'assistant.design.plan.placed');
      else if (approvedPreview) notice('assistant.design.placedPreview');
      else if (told === 'reduced') notice('assistant.design.placedReduced', { note: describeReduced(t, language, facts) });
      else if (qualityNote) notice('assistant.design.placedWithQualityNote');
      else if (partial) notice('assistant.design.placedPartial');
      else if (told === 'done') notice('assistant.design.placedInRoomMoved', { note: describeDone(t, language, facts) });
      else notice('assistant.design.placedInRoom');
      const afterScene = useEditorStore.getState().scene;
      { const move = cardMove(intent); if (move) markApplied(intentKey(intent), move, { before, after: afterScene }, intentOutcome); }
      const view = planView(planReport, afterScene);
      outcomeOf(intent, { status: 'applied', itemId: first ?? '', before, after: afterScene, ...(told ? { note: told, moves: facts } : {}), ...(view ? { plan: view } : {}) });
      if (first) highlightItem(first);
    };
    /** The user's answer to a partial preview: Approve applies it (one undo step); Reject throws it away and leaves the scene as it was. */
    const decide = (accept: boolean) => {
      if (finished || !awaitingDecision) return;
      stop(); preview.current = null;
      if (accept) { applyReady(true); return; }
      useAiStore.getState().discard(); notice('assistant.design.previewRejected'); rejectedMove(intent); outcomeOf(intent, null);
    };
    const unwatch = useAiStore.subscribe(settle);
    watching.current = unwatch;
    useAiPanelStore.getState().setInlinePlacement(true);
    timer = setTimeout(() => { if (!finished && !awaitingDecision && useAiStore.getState().phase === 'review') giveUp('assistant.design.placeTimeout', { productsStatus: useAiStore.getState().productsStatus, hasReview: Boolean(useAiStore.getState().review), hasScene: Boolean(useAiStore.getState().previewScene), hasValidation: Boolean(useAiStore.getState().previewValidation) }); }, REVIEW_WAIT_MS);
    settle(useAiStore.getState());
  };
  // An open panel stays as it is: its strip offers 'discard and start'; only a closed one is opened.
  const block = (intent: Intent) => { outcomeOf(intent, null); if (useEditorStore.getState().sheet !== 'ai') useEditorStore.getState().openSheet('ai'); pending.current = intent; setBlocked(intent); useAiPanelStore.getState().setBlockedPlacement(intent); };
  async function execute(intent: Intent) {
    if (!valid(intent)) return;
    active.current?.abort();
    const run = new AbortController(); active.current = run;
    const ai = useAiStore.getState();
    if (ai.phase === 'error' && ai.error?.klass.kind === 'definitive' && ai.error.klass.action !== 'retry' && ai.error.klass.action !== 'renew') ai.refreshResume();
    const editor = useEditorStore.getState();
    if (intent.kind === 'rearrange' && intent.moveItemIds?.length && (intent.cardId || intent.designVersion !== undefined)
        && (editor.version !== intent.designVersion || editor.dirty)) {
      notice(STALE_CARD); failedWith(intent, STALE_CARD); return;
    }
    // S2.3: a plan card is for exactly one saved version of this design; unsaved edits or any other version make it stale (nothing is sent).
    const plan = planOf(intent);
    if (plan && (plan.designId !== intent.designId || editor.version !== plan.designVersion || (intent.kind === 'rearrange' && intent.designVersion !== undefined && intent.designVersion !== plan.designVersion) || editor.dirty)) {
      notice(STALE_CARD); failedWith(intent, STALE_CARD); return;
    }
    if (unresolved()) { block(intent); return; }
    pending.current = null; setBlocked(null); useAiPanelStore.getState().setBlockedPlacement(null);
    if (ai.phase === 'error' || ai.phase === 'applied') ai.reset();
    if (intent.kind === 'replace') {
      const fail = (reason: string) => { notice(reason); outcomeOf(intent, { status: 'failed', reason }); };
      outcomeOf(intent, { status: 'applying' });
      if (!editor.scene?.items.some((item) => item.id === intent.itemId)) { fail('assistant.design.itemMissing'); return; }
      try {
        const products = await fetchProductsBatch([intent.productId], { signal: run.signal });
        if (run.signal.aborted || !valid(intent)) { outcomeOf(intent, null); return; }
        if (unresolved()) { block(intent); return; }
        const refreshedAi = useAiStore.getState();
        if (refreshedAi.phase === 'error' || refreshedAi.phase === 'applied') refreshedAi.reset();
        const current = useEditorStore.getState();
        if (!current.scene?.items.some((item) => item.id === intent.itemId)) { fail('assistant.design.itemMissing'); return; }
        const product = products.find((item) => item.id === intent.productId);
        if (!isReplaceableProduct(product)) { fail('editor.no3dModel'); return; }
        // One undo step: the scene either side of it lets the card offer Undo for exactly this edit.
        const before = current.scene;
        const result = current.replaceItem(intent.itemId, product);
        if (!result.ok) { fail(result.reason); return; }
        notice('assistant.design.replaced');
        outcomeOf(intent, { status: 'applied', itemId: intent.itemId, before, after: useEditorStore.getState().scene });
        highlightItem(intent.itemId);
      } catch { if (!run.signal.aborted && valid(intent)) { notice('common.error'); outcomeOf(intent, { status: 'failed', reason: 'common.error' }); } else outcomeOf(intent, null); }
      return;
    }
    if (intent.kind === 'remove') {
      // The editor's own delete (`removeItems` = `removeItem` for several ids): guests on a removed item go with it, ONE undo step, and the chat card shows the result.
      const before = editor.scene;
      const result = editor.removeItems(intent.itemIds);
      if (!result?.ok) { const reason = result?.reason ?? 'common.error'; notice(reason); outcomeOf(intent, { status: 'failed', reason }); return; }
      notice('assistant.design.removed');
      outcomeOf(intent, { status: 'applied', itemId: intent.itemIds[0]!, before, after: useEditorStore.getState().scene });
      return;
    }
    if (intent.kind === 'opening_product') {
      // The editor's own pick-product path (`useApplyOpeningProduct`, as "Ürünle değiştir" does): the fit is recomputed here from the live room, never taken from the chat card.
      const find = (room: typeof editor.room) => (room ? roomOpenings(room).find((candidate) => candidate.id === intent.openingId) : undefined);
      if (!applyOpeningProduct || !find(editor.room)) { notice('assistant.design.openingMissing'); failedWith(intent, 'assistant.design.openingMissing'); return; }
      outcomeOf(intent, { status: 'applying' });
      try {
        const products = await fetchProductsBatch([intent.productId], { signal: run.signal });
        if (run.signal.aborted || !valid(intent)) { outcomeOf(intent, null); return; }
        if (unresolved()) { block(intent); return; }
        const refreshedAi = useAiStore.getState();
        if (refreshedAi.phase === 'error' || refreshedAi.phase === 'applied') refreshedAi.reset();
        const current = useEditorStore.getState();
        const opening = find(current.room);
        if (!current.room || !opening) { notice('assistant.design.openingMissing'); failedWith(intent, 'assistant.design.openingMissing'); return; }
        const product = products.find((item) => item.id === intent.productId);
        const fit = product?.opening && product.available !== false && product.opening.openingType === opening.type ? effectiveFit(product.opening, product, opening, openingFitContext(current.room, opening)) : null;
        if (!product || !fit || fit.state === 'TYPE_MISMATCH' || fit.blocked) { notice('assistant.design.openingProductUnavailable'); failedWith(intent, 'assistant.design.openingProductUnavailable'); return; }
        // One undo step (the scene either side of it lets the card offer Undo for exactly this edit).
        const before = useEditorStore.getState().scene;
        await applyOpeningProduct({ openingId: opening.id, product, patch: fit.patch });
        notice('assistant.design.openingProductApplied');
        outcomeOf(intent, { status: 'applied', itemId: opening.id, before, after: useEditorStore.getState().scene });
      } catch { if (!run.signal.aborted && valid(intent)) { notice('assistant.design.openingProductFailed'); failedWith(intent, 'assistant.design.openingProductFailed'); } else outcomeOf(intent, null); }
      return;
    }
    if (intent.kind === 'wall_finish') {
      // Direct, undoable scene edit (like replace): a library key, or a catalogue paint product that is still sold for walls.
      const wallIndexes = intent.walls.map((n) => n - 1);
      if (!editor.room || wallIndexes.some((index) => index >= editor.room!.floorPolygon.length) || !WALL_MATERIALS.some((m) => m.key === intent.paint.key)) { notice('assistant.design.wallFinishUnavailable'); failedWith(intent, 'assistant.design.wallFinishUnavailable'); return; }
      outcomeOf(intent, { status: 'applying' });
      try {
        let ref: { key: string; productId?: string } = { key: intent.paint.key };
        let fallback = false;
        if (intent.paint.source === 'product') {
          const productId = intent.paint.productId;
          const products = await fetchProductsBatch([productId], { signal: run.signal });
          if (run.signal.aborted || !valid(intent)) { outcomeOf(intent, null); return; }
          if (unresolved()) { block(intent); return; }
          const refreshedAi = useAiStore.getState();
          if (refreshedAi.phase === 'error' || refreshedAi.phase === 'applied') refreshedAi.reset();
          const product = products.find((item) => item.id === productId);
          if (product && product.kind === 'SURFACE' && product.available && product.surface?.targets.includes('WALL')) {
            useEditorStore.getState().addProducts([product]);
            ref = { key: intent.paint.key, productId };
          } else fallback = true;
        }
        const current = useEditorStore.getState();
        if (!current.scene || !current.room || wallIndexes.some((index) => index >= current.room!.floorPolygon.length)) { notice('assistant.design.wallFinishUnavailable'); failedWith(intent, 'assistant.design.wallFinishUnavailable'); return; }
        const before = current.scene;
        // One undo step. "All walls" is the editor's own meaning: the default wall changes and per-wall overrides are cleared.
        current.commit((scene) => intent.allWalls
          ? { ...scene, defaultWall: ref, walls: [] }
          : { ...scene, walls: [...scene.walls.filter((wall) => !wallIndexes.includes(wall.wallIndex)), ...wallIndexes.map((wallIndex) => ({ wallIndex, material: ref }))] });
        notice(fallback ? 'assistant.design.wallFinishFallback' : 'assistant.design.wallFinished');
        outcomeOf(intent, { status: 'applied', itemId: String(intent.walls[0]), before, after: useEditorStore.getState().scene });
      } catch { if (!run.signal.aborted && valid(intent)) { notice('common.error'); failedWith(intent, 'common.error'); } else outcomeOf(intent, null); }
      return;
    }
    if (intent.kind === 'room_design') {
      // RD-1: answered exactly like the "Odayı tasarla" form: the same credit gate (AiForm), FULL_ROOM with no pins, and the review opens for the user to decide. No watchProposal: nothing is auto-applied.
      // A card that already opened its review is done; a second press never starts a second paid run.
      if (useAiPanelStore.getState().replaceOutcomes[intentKey(intent)]?.status === 'applied') return;
      if (roomDesignInsufficient(queryClient?.getQueryData<Me>(meQueryKey), queryClient?.getQueryData<PlanCatalogue>(['plans', 'END_USER']))) { notice('assistant.design.roomDesign.insufficient'); failedWith(intent, 'assistant.design.roomDesign.insufficient'); return; }
      outcomeOf(intent, { status: 'applying' });
      const roomAi = useAiStore.getState();
      const before = roomAi.form;
      roomAi.setForm(roomDesignForm(intent));
      if (roomAi.submit()) { outcomeOf(intent, { status: 'applied', itemId: '', before: null, after: null }); useEditorStore.getState().openSheet('ai'); }
      else if (unresolved()) { roomAi.setForm(before); block(intent); }
      else { notice('assistant.design.cannotStart'); failedWith(intent, 'assistant.design.cannotStart'); }
      return;
    }
    if (intent.kind === 'rearrange' && !editor.scene?.items.length) { notice('assistant.design.nothingToArrange'); failedWith(intent, 'assistant.design.nothingToArrange'); return; }
    // A targeted move (items the user named in chat) moves only those items; the ids must still be in the scene the editor shows now.
    const targets = intent.kind === 'rearrange' ? intent.moveItemIds : undefined;
    if (plan) {
      const named = new Set([...plan.actions.flatMap((action) => [action.targetId, ...action.destination.flatMap((clause) => [clause.referenceId, clause.otherReferenceId])]), ...(plan.keepItemIds ?? [])]);
      named.delete(undefined);
      if (![...named].every((id) => editor.scene?.items.some((item) => item.id === id))) { notice('assistant.design.itemMissing'); failedWith(intent, 'assistant.design.itemMissing'); return; }
    }
    if (targets && !targets.every((id) => editor.scene?.items.some((item) => item.id === id))) { notice('assistant.design.itemMissing'); failedWith(intent, 'assistant.design.itemMissing'); return; }
    // The proposal is requested in the background and applied when ready (see `watchProposal`); a blocked or refused start puts the card back.
    outcomeOf(intent, { status: 'applying' });
    const currentAi = useAiStore.getState();
    const previous = currentAi.form;
    currentAi.setForm({ planProposal: plan, mode: 'PLACE_ONLY', pins: plan ? [] : intent.productIds ?? [], moveConsent: intent.kind === 'rearrange', moveItemIds: targets, arrangeVariant: intent.kind === 'rearrange' ? intent.arrangeVariant : undefined, moveReferenceItemId: targets && intent.kind === 'rearrange' ? intent.moveReferenceItemId : undefined, moveReferenceItemIds: targets && intent.kind === 'rearrange' ? intent.moveReferenceItemIds : undefined, seatingIntent: intent.kind === 'rearrange' ? intent.seatingIntent : undefined,
      destinationHint: targets && intent.kind === 'rearrange' ? intent.destinationHint : undefined, canonicalDestination: targets && intent.kind === 'rearrange' ? intent.canonicalDestination : undefined, userRequest: targets && intent.kind === 'rearrange' ? intent.userRequest : undefined, extraConstraints: targets && intent.kind === 'rearrange' ? intent.extraConstraints : undefined, keepItemIds: targets && intent.kind === 'rearrange' ? intent.keepItemIds : undefined,
      // S1.2: where the user is looking right now (undefined without a usable view: the server then reports a view-relative command as unsupported).
      viewHeadingRad: currentViewHeadingRad(),
      brief: intent.kind === 'rearrange' ? intent.note?.trim() || t('assistant.design.rearrangeBrief') : intent.note?.trim() ? `${t('assistant.design.brief')} ${intent.note.trim()}` : t('assistant.design.brief'), min: null, max: null });
    // A whole-room rearrange from the panel's quick action (no chat card, no named items, no plan) has no single target to
    // check and auto-apply: it opens the review like "Odayı tasarla", where the user sees the proposal and decides.
    const reviewInstead = intent.kind === 'rearrange' && !intent.cardId && !targets?.length && !plan;
    if (currentAi.submit()) {
      if (reviewInstead) { outcomeOf(intent, null); useAiPanelStore.getState().show('proposal'); useEditorStore.getState().openSheet('ai'); }
      else watchProposal(intent, editor);
    }
    else if (unresolved()) { currentAi.setForm(previous); block(intent); }
    else { notice('assistant.design.cannotStart'); failedWith(intent, 'assistant.design.cannotStart'); }
  }
  // S1.2: Approve / Reject of a partial preview, requested from the chat card; consumed once and only by the card that owns the preview.
  const decision = useAiPanelStore((state) => state.decision);
  useEffect(() => {
    if (!decision) return;
    useAiPanelStore.getState().clearDecision(decision.id);
    const waiting = preview.current;
    if (waiting && waiting.key === decision.key) waiting.decide(decision.accept);
  }, [decision]);
  useEffect(() => {
    if (!panelIntent || !editable) return;
    const parsed = intentSchema.safeParse(panelIntent.value);
    useAiPanelStore.getState().clearPlacement(panelIntent.id);
    if (parsed.success) queueMicrotask(() => { if (valid(parsed.data)) void execute(parsed.data); else outcomeOf(parsed.data, null); });
    // Same confirmed-intent executor as route handoff; the queue is cleared before execution to prevent replay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelIntent, editable, designId, userId]);
  useEffect(() => {
    const state = location.state as Record<string, unknown> | null;
    if (!state || !Object.hasOwn(state, 'chatPlacement') || !editable || consumed.current === location.key) return;
    consumed.current = location.key;
    const { chatPlacement, chatPlacementNotice: _notice, ...rest } = state;
    void navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: Object.keys(rest).length ? rest : null });
    const raw = chatPlacement && typeof chatPlacement === 'object' ? chatPlacement as Record<string, unknown> : {};
    const intent = intentSchema.safeParse({ ...raw, kind: raw.kind ?? 'place' });
    if (intent.success) queueMicrotask(() => { if (valid(intent.data)) void execute(intent.data); else outcomeOf(intent.data, null); });
    // Navigation is consumed once. Executing the queued confirmation rechecks the live identity/editor scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designId, editable, location, navigate, userId]);
  // S1-02 §3: hidden in presentation mode (the pending choice stays and comes back on exit).
  if (presenting || sheet === 'ai' || !blocked || blocked.userId !== userId || blocked.designId !== designId) return null;
  return createPortal(
    <div role="status" data-testid="chat-placement-blocked" className="fixed inset-x-4 top-[max(1rem,env(safe-area-inset-top))] z-[60] mx-auto max-w-lg space-y-2 rounded-xl border border-ink-200 bg-white p-4 text-ink-950 shadow-lg">
      <p>{t('assistant.design.blocked')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-lg border px-3 text-sm underline" onClick={() => {
          if (!pending.current || !valid(pending.current)) return;
          const ai = useAiStore.getState(); useEditorStore.getState().openSheet('ai');
          if (ai.resume && ai.phase !== 'pending' && ai.phase !== 'review') ai.fetchResume();
        }}>{t('assistant.design.showPrevious')}</button>
        <button type="button" className="min-h-11 rounded-lg border px-3 text-sm underline" onClick={() => {
          const intent = pending.current; if (!intent || !valid(intent)) return;
          pending.current = null; setBlocked(null); useAiPanelStore.getState().setBlockedPlacement(null);
          const ai = useAiStore.getState(); ai.discardResume(); ai.discard();
          void execute(intent);
        }}>{t('assistant.design.discardAndStart')}</button>
      </div>
    </div>, document.body,
  );
}
