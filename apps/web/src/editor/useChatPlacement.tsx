import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useAuthStore } from '../auth/auth.store';
import { useAiStore } from './ai/ai.store';
import { useEditorStore } from './editor.store';
import { intentKey, needsProposalView, useAiPanelStore } from './ai-panel/ai-panel.store';
import { isReplaceableProduct } from './replaceFit';
import { fetchProductsBatch } from './editor.api';
import { effectiveFit, roomOpenings } from '@keyif/scene-engine';
import { WALL_MATERIALS } from './materials';
import { openingFitContext, type ApplyOpeningProduct } from './newRoomDefaults';

const context = { designId: z.string().uuid(), userId: z.string().min(1), cardId: z.string().min(1).max(128).optional() };
const intentSchema = z.discriminatedUnion('kind', [
  z.object({ ...context, kind: z.literal('place'), productIds: z.array(z.string().uuid()).min(1).max(6).refine((ids) => new Set(ids).size === ids.length) }),
  z.object({ ...context, kind: z.literal('rearrange'), note: z.string().max(200).optional(), moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), moveReferenceItemId: z.string().min(1).max(128).optional() }),
  z.object({ ...context, kind: z.literal('replace'), itemId: z.string().min(1).max(128), productId: z.string().uuid() }),
  z.object({ ...context, kind: z.literal('remove'), itemIds: z.array(z.string().min(1).max(128)).min(1).max(8).refine((ids) => new Set(ids).size === ids.length) }),
  z.object({ ...context, kind: z.literal('opening_product'), openingId: z.string().min(1).max(64), productId: z.string().uuid() }),
  z.object({ ...context, kind: z.literal('wall_finish'), walls: z.array(z.number().int().min(1).max(40)).min(1).max(40), allWalls: z.boolean(),
    paint: z.discriminatedUnion('source', [z.object({ source: z.literal('product'), productId: z.string().uuid(), key: z.string().min(1).max(80) }), z.object({ source: z.literal('library'), key: z.string().min(1).max(80) })]) }),
]);
type Intent = z.infer<typeof intentSchema>;
/** Every card (replace, remove, wall paint, door/window, place, rearrange) shows its result in the chat; a blocked or refused one leaves the card pending or failed with the reason. */
const outcomeOf = (intent: Intent, outcome: Parameters<ReturnType<typeof useAiPanelStore.getState>['setReplaceOutcome']>[1]) =>
  useAiPanelStore.getState().setReplaceOutcome(intentKey(intent), outcome);
const failedWith = (intent: Intent, reason: string) => outcomeOf(intent, { status: 'failed', reason });
const HIGHLIGHT_MS = 1500;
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
  const { t } = useTranslation();
  const userId = useAuthStore((s) => s.principal?.id);
  const panelIntent = useAiPanelStore((s) => s.intent);
  const sheet = useEditorStore((s) => s.sheet);
  const presenting = useEditorStore((s) => s.presenting);
  const consumed = useRef<string | null>(null);
  const mounted = useRef(false);
  const active = useRef<AbortController | null>(null);
  const pending = useRef<Intent | null>(null);
  const watching = useRef<(() => void) | null>(null);
  const scope = useRef(`${userId ?? ''}:${designId ?? ''}`);
  const [blocked, setBlocked] = useState<Intent | null>(null);
  useEffect(() => {
    const nextScope = `${userId ?? ''}:${designId ?? ''}`;
    if (scope.current !== nextScope) { scope.current = nextScope; queueMicrotask(() => { if (mounted.current) setBlocked(null); }); }
    mounted.current = true;
    return () => {
      mounted.current = false; active.current?.abort(); watching.current?.(); watching.current = null; pending.current = null; useAiPanelStore.getState().clearApplying();
      const panel = useAiPanelStore.getState();
      if (panel.intent && panel.intent.value.designId === designId && panel.intent.value.userId === userId) panel.clearPlacement(panel.intent.id);
      if (panel.blockedPlacement && panel.blockedPlacement.designId === designId && panel.blockedPlacement.userId === userId) panel.setBlockedPlacement(null);
    };
  }, [designId, userId]);

  const valid = (intent: Intent) => mounted.current && scope.current === `${intent.userId}:${intent.designId}` && editable && useAuthStore.getState().principal?.id === intent.userId
    && intent.designId === designId && useEditorStore.getState().designId === designId && !useEditorStore.getState().readOnly && Boolean(useEditorStore.getState().scene);
  const notice = (key: string) => useEditorStore.setState((state) => ({ placementNotice: key, placementNoticeSeq: state.placementNoticeSeq + 1, placementNoticeParams: null }));
  const unresolved = () => {
    const ai = useAiStore.getState();
    return ai.phase === 'pending' || ai.phase === 'review' || Boolean(ai.resume) || ai.resumeBlocked || useEditorStore.getState().aiPhase !== 'idle' && ai.phase !== 'error' && ai.phase !== 'applied';
  };
  /** The card says "opened" once the request starts; if the proposal then ends in an error, the card goes back to failed so it can be tried again. */
  const watchProposal = (intent: Intent) => {
    watching.current?.();
    const stop = () => { unwatch(); if (watching.current === unwatch) watching.current = null; };
    const unwatch = useAiStore.subscribe((state) => {
      if (state.phase === 'pending') return;
      if (state.phase === 'error') failedWith(intent, 'assistant.design.proposalFailed');
      stop();
    });
    watching.current = unwatch;
  };
  const block = (intent: Intent) => { outcomeOf(intent, null); if (needsProposalView(intent) || useEditorStore.getState().sheet !== 'ai') useEditorStore.getState().openSheet('ai'); pending.current = intent; setBlocked(intent); useAiPanelStore.getState().setBlockedPlacement(intent); };
  async function execute(intent: Intent) {
    if (!valid(intent)) return;
    active.current?.abort();
    const run = new AbortController(); active.current = run;
    const ai = useAiStore.getState();
    if (ai.phase === 'error' && ai.error?.klass.kind === 'definitive' && ai.error.klass.action !== 'retry' && ai.error.klass.action !== 'renew') ai.refreshResume();
    const editor = useEditorStore.getState();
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
    if (intent.kind === 'rearrange' && !editor.scene?.items.length) { notice('assistant.design.nothingToArrange'); failedWith(intent, 'assistant.design.nothingToArrange'); return; }
    // A targeted move (items the user named in chat) moves only those items; the ids must still be in the scene the editor shows now.
    const targets = intent.kind === 'rearrange' ? intent.moveItemIds : undefined;
    if (targets && !targets.every((id) => editor.scene?.items.some((item) => item.id === id))) { notice('assistant.design.itemMissing'); failedWith(intent, 'assistant.design.itemMissing'); return; }
    // The proposal view takes over from here, so the card's result is "opened"; a blocked or refused start puts the card back.
    outcomeOf(intent, { status: 'applying' });
    editor.openSheet('ai');
    const currentAi = useAiStore.getState();
    const previous = currentAi.form;
    currentAi.setForm({ mode: 'PLACE_ONLY', pins: intent.kind === 'place' ? intent.productIds : [], moveConsent: intent.kind === 'rearrange', moveItemIds: targets, moveReferenceItemId: targets && intent.kind === 'rearrange' ? intent.moveReferenceItemId : undefined,
      brief: intent.kind === 'rearrange' ? intent.note?.trim() || t('assistant.design.rearrangeBrief') : t('assistant.design.brief'), min: null, max: null });
    if (currentAi.submit()) { outcomeOf(intent, { status: 'applied', itemId: '', before: null, after: null }); watchProposal(intent); }
    else if (unresolved()) { currentAi.setForm(previous); block(intent); }
    else { notice('assistant.design.cannotStart'); failedWith(intent, 'assistant.design.cannotStart'); }
  }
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
