// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import type * as ReactI18next from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as EditorApi from './editor.api';
import { fetchProductsBatch } from './editor.api';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { buildProposeBody } from './ai/ai.api';
import { CanonicalDestinationSchema } from '@keyif/scene-engine';
import { parsePlacement } from '../assistant/DesignCards';
import { useChatPlacement } from './useChatPlacement';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { meQueryKey } from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import { useEditorStore } from './editor.store';
import { cardKey, openingKey, placeKey, rearrangeKey, removeKey, replaceKey, useAiPanelStore, wallFinishKey } from './ai-panel/ai-panel.store';
import { useAiStore } from './ai/ai.store';
import { registerViewCamera } from './viewHeading';
import { buildInteractionContext, markUndone, resetInteractionLog } from './ai-panel/interactionLog';
import { PerspectiveCamera } from 'three';

vi.mock('./editor.api', async (original) => ({ ...(await original<typeof EditorApi>()), fetchProductsBatch: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key), i18n: { language: 'en' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
const productId = '019a1122-1234-7123-8123-123456789abd';
let root: Root;
let host: HTMLDivElement;
let submit: ReturnType<typeof vi.fn<() => boolean>>;
let form: ReturnType<typeof useAiStore.getState>['form'];
const applyOpening = vi.fn<(input: { openingId: string; product: unknown; patch?: unknown }) => Promise<void>>();
function Harness({ editable = true }: { editable?: boolean }) {
  const notice = useChatPlacement(designId, editable, applyOpening as never);
  const location = useLocation();
  return <div data-state={JSON.stringify(location.state)}>{notice}</div>;
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useAuthStore.setState({ principal: { id: 'u1', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({
    designId,
    readOnly: false,
    scene: { items: [] } as unknown as NonNullable<
      ReturnType<typeof useEditorStore.getState>['scene']
    >,
    aiPhase: 'idle',
    sheet: null,
    hoveredItemId: null,
  });
  useAiPanelStore.setState({ view: 'home', intent: null, blockedPlacement: null, replaceOutcomes: {} });
  submit = vi.fn<() => boolean>().mockReturnValue(true);
  form = useAiStore.getState().form;
  vi.spyOn(useAiStore.getState(), 'submit').mockImplementation(submit);
  useAiStore.setState({ phase: 'idle', resume: null, resumeBlocked: false, error: null, request: null });
  vi.mocked(fetchProductsBatch).mockReset();
  applyOpening.mockReset().mockResolvedValue();
  localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  useAiStore.setState({ form });
});
async function mount(state: unknown, editable = true) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[{ pathname: `/editor/${designId}`, state }]}>
        <Harness editable={editable} />
      </MemoryRouter>,
    ),
  );
}
it('consumes a confirmed placement once, pins products in PLACE_ONLY and requests the proposal without opening the AI panel', async () => {
  await mount({ chatPlacement: { designId, productIds: [productId], userId: 'u1' } });
  expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form).toMatchObject({
    mode: 'PLACE_ONLY',
    pins: [productId],
    moveConsent: false,
    min: null,
    max: null,
  });
  expect(useEditorStore.getState().sheet).not.toBe('ai');
  expect(host.querySelector('div')?.dataset.state).toBe('null');
});
const placeIntent = { designId, productIds: [productId], userId: 'u1', cardId: 'c1' };
const sceneWith = (count: number) => ({ ...emptyScene('room'), items: Array.from({ length: count }, (_, i) => ({ id: `n${i}`, productId, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'FLOOR', origin: 'AI', variantId: null, assetVersion: 1 })) });
const ready = (extra: object = {}) => useAiStore.setState({ phase: 'review', productsStatus: 'ready', review: { groups: [] } as never, previewScene: sceneWith(1) as never, previewValidation: { issues: [] } as never, previewError: null, suggestionUnsafe: false, ...extra });
/** The real `submit()` moves the store to pending synchronously; the stub does the same so the watcher sees a request in flight. */
const startPending = () => submit.mockImplementation(() => { useAiStore.setState({ phase: 'pending' }); return true; });
const placed = () => useAiPanelStore.getState().replaceOutcomes[cardKey('c1')];
it('a place intent with a note sends it to the arrangement step in the brief, after the standing sentence; without one the brief is unchanged', async () => {
  startPending();
  await mount({ chatPlacement: { ...placeIntent, note: 'pencerenin önüne' } });
  expect(useAiStore.getState().form.brief).toBe('assistant.design.brief pencerenin önüne');
});
it('a placement of several of one product keeps every pin: 4 chairs are asked for as 4 pins', async () => {
  startPending();
  await mount({ chatPlacement: { ...placeIntent, productIds: [productId, productId, productId, productId] } });
  expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form.pins).toEqual([productId, productId, productId, productId]);
});
it('the preview is computed right after the review is set: a scene that is still null at that instant is not "nothing placeable"', async () => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected').mockImplementation(() => { useAiStore.setState({ applied: { itemIds: ['n0'] } as never }); return { ok: true }; });
  startPending();
  await mount({ chatPlacement: placeIntent });
  // Same order as the store: first the review (productsStatus ready, no preview scene yet) ...
  await act(async () => {
    useAiStore.setState({ phase: 'review', productsStatus: 'ready', review: { groups: [] } as never, previewScene: null, previewValidation: null, previewError: null, suggestionUnsafe: false });
    // ... then, in the same synchronous run, the preview and its validation.
    useAiStore.setState({ previewScene: sceneWith(1) as never });
    useAiStore.setState({ previewValidation: { issues: [] } as never });
  });
  expect(apply).toHaveBeenCalledOnce();
  expect(placed()).toMatchObject({ status: 'applied', itemId: 'n0' });
});
it('a ready proposal is applied straight into the room as one undoable step, with the AI panel left closed', async () => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected').mockImplementation(() => { useAiStore.setState({ applied: { itemIds: ['n0'] } as never }); useEditorStore.setState({ scene: sceneWith(1) as never }); return { ok: true }; });
  startPending();
  await mount({ chatPlacement: placeIntent });
  expect(placed()).toMatchObject({ status: 'applying' });
  expect(useAiPanelStore.getState().inlinePlacement).toBe(true); // the panel shows no proposal strip while the card is placing
  expect(useAiPanelStore.getState().view).not.toBe('proposal');
  await act(async () => { ready(); });
  expect(useAiPanelStore.getState().inlinePlacement).toBe(false);
  expect(apply).toHaveBeenCalledOnce();
  expect(useEditorStore.getState().sheet).not.toBe('ai');
  expect(placed()).toMatchObject({ status: 'applied', itemId: 'n0' });
  expect((placed() as { before: unknown }).before).not.toBe((placed() as { after: unknown }).after);
});
it.each([
  ['with LAYOUT_QUALITY_FLOOR', [{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: ['n0'] }], 'assistant.design.placedWithQualityNote'],
  ['with incomplete evaluation', [{ code:'LAYOUT_PARTIALLY_EVALUATED', itemIds:[] }], 'assistant.design.placedPartial'],
  ['without it', [{ code: 'TV_RETARGETED', itemIds: [] }], 'assistant.design.placedInRoom'],
])('AI-32: a proposal %s is applied with the matching notice (read before applying)', async (_label, warnings, expected) => {
  vi.spyOn(useAiStore.getState(), 'applySelected').mockImplementation(() => { useAiStore.setState({ applied: { itemIds: ['n0'] } as never, proposal: null }); return { ok: true }; });
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings } as never }); ready(); });
  expect(useEditorStore.getState().placementNotice).toBe(expected);
});
it.each([
  ['LAYOUT_INTENT_UNRESOLVED', 'intentUnresolved'],
  ['LAYOUT_INTENT_UNSUPPORTED', 'intentUnsupported'],
  ['LAYOUT_INTENT_INFEASIBLE', 'intentInfeasible'],
])('keeps the room intact and explains %s', async (code, reason) => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected');
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code, itemIds:[] }] } as never }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status:'failed', reason:`assistant.design.${reason}` });
});
// S1.2.1: a recovery-needed proposal moved nothing; the card asks the typed question of its reason and nothing is applied.
it.each([
  ['MISSING_REFERENCE', 'MISSING_REFERENCE'], ['MISSING_DESTINATION', 'MISSING_DESTINATION'], ['MISSING_QUANTITY', 'MISSING_QUANTITY'],
  ['CONTRADICTORY', 'CONTRADICTORY'], ['AMBIGUOUS_INSTRUCTION', 'AMBIGUOUS_INSTRUCTION'], ['PROHIBITED_BY_USER', 'PROHIBITED_BY_USER'], [undefined, 'GENERIC'],
])('recovery_needed (%s): the room stays as it was and the card asks the %s question', async (reason, key) => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected');
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code: 'LAYOUT_INTENT_RECOVERY_NEEDED', itemIds: ['n0'] }], intentOutcome: { status: 'recovery_needed', items: [], ...(reason ? { recovery: { reason } } : {}) } } as never }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed', reason: `assistant.design.intentRecovery.${key}` });
});
const outcomeOf2 = (status: string, items: object[]) => ({ status, items });
const moveItems = [{ itemId: 'n0', operation: 'closer', frame: 'reference', requestedM: 1.5, achievedM: 0.08 }];
const partialProposal = (extra: object = {}) => ({ warnings: [{ code: 'LAYOUT_INTENT_PARTIAL', itemIds: ['n0'] }], intentOutcome: outcomeOf2('partial', moveItems), ...extra }) as never;
const applyStub = () => vi.spyOn(useAiStore.getState(), 'applySelected').mockImplementation(() => { useAiStore.setState({ applied: { itemIds: ['n0'] } as never, proposal: null }); useEditorStore.setState({ scene: sceneWith(1) as never }); return { ok: true }; });
const decide = (accept: boolean) => act(async () => { useAiPanelStore.getState().decidePartial(cardKey('c1'), accept); });
it('S1.2 partial: the proposal is kept as a preview (never applied, never discarded) and the card waits for the user', async () => {
  const apply = applyStub();
  const discard = vi.spyOn(useAiStore.getState(), 'discard');
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
  expect(useAiStore.getState().phase).toBe('review');
  expect(placed()).toMatchObject({ status: 'preview', moves: [{ verb: 'closer', achievedM: 0.08, targetM: 1.5 }] });
  expect(useAiPanelStore.getState().inlinePlacement).toBe(true); // the card, not the AI panel, owns the decision
});
it('S1.2 partial: Approve applies it once as one undo step; a second Approve does nothing', async () => {
  const apply = applyStub();
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  await decide(true);
  await decide(true);
  expect(apply).toHaveBeenCalledOnce();
  expect(placed()).toMatchObject({ status: 'applied', itemId: 'n0', note: 'done', moves: [{ achievedM: 0.08 }] });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.placedPreview');
  expect(useAiPanelStore.getState().inlinePlacement).toBe(false);
  expect(useAiPanelStore.getState().decision).toBeNull();
});
it('S1.2 partial: Reject discards the proposal and leaves the scene as it was', async () => {
  const apply = applyStub();
  const discard = vi.spyOn(useAiStore.getState(), 'discard');
  const sceneBefore = useEditorStore.getState().scene;
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  await decide(false);
  expect(apply).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledOnce();
  expect(useEditorStore.getState().scene).toBe(sceneBefore);
  expect(placed()).toBeUndefined(); // the card is pending again
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.previewRejected');
  expect(useAiPanelStore.getState().inlinePlacement).toBe(false);
});
it('S1.2 partial: an answer for another card is ignored, and the 15 s review wait never applies or discards a partial', async () => {
  vi.useFakeTimers();
  try {
    const apply = applyStub();
    const discard = vi.spyOn(useAiStore.getState(), 'discard');
    startPending();
    await mount({ chatPlacement: placeIntent });
    await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
    await act(async () => { useAiPanelStore.getState().decidePartial(cardKey('other'), true); });
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(apply).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    expect(placed()).toMatchObject({ status: 'preview' });
    await decide(true);
    expect(apply).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
it('S1.2 partial: a preview that is discarded elsewhere puts the card back to pending; leaving the editor throws a waiting preview away', async () => {
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  await act(async () => { useAiStore.setState({ phase: 'idle' }); });
  expect(placed()).toBeUndefined();
  await act(async () => root.unmount());
  root = createRoot(host);
  startPending();
  await mount({ chatPlacement: { ...placeIntent, cardId: 'c1' } });
  await act(async () => { useAiStore.setState({ phase: 'pending' }); useAiStore.setState({ proposal: partialProposal() }); ready(); });
  expect(placed()).toMatchObject({ status: 'preview' });
  const discard = vi.spyOn(useAiStore.getState(), 'discard');
  await act(async () => root.unmount());
  expect(discard).toHaveBeenCalledOnce();
  expect(placed()).toBeUndefined();
  root = createRoot(host);
});
it('S1.2 partial without an outcome (older server) still waits as a preview with no facts', async () => {
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code: 'LAYOUT_INTENT_PARTIAL', itemIds: [] }] } as never }); ready(); });
  expect(placed()).toEqual({ status: 'preview', moves: [] });
});
it('S1.2 reduced: applied as usual, with a note that tells how far it went and the target', async () => {
  const apply = applyStub();
  startPending();
  await mount({ chatPlacement: placeIntent });
  const outcome = outcomeOf2('reduced', [{ itemId: 'n0', operation: 'closer', preferredM: 0.2, achievedM: 0.06 }]);
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code: 'LAYOUT_INTENT_REDUCED', itemIds: ['n0'] }, { code: 'LAYOUT_INTENT_FALLBACK', itemIds: [] }], intentOutcome: outcome } as never }); ready(); });
  expect(apply).toHaveBeenCalledOnce();
  expect(placed()).toMatchObject({ status: 'applied', note: 'reduced', moves: [{ verb: 'closer', achievedM: 0.06, targetM: 0.2 }] });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.placedReduced');
  expect(useEditorStore.getState().placementNoticeParams?.values.note).toContain('reducedTarget');
});
it('S1.2 satisfied: the achieved movement is added to the applied card and notice only when the outcome is present', async () => {
  applyStub();
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [], intentOutcome: outcomeOf2('satisfied', [{ itemId: 'n0', operation: 'closer', requestedM: 0.2, achievedM: 0.2 }]) } as never }); ready(); });
  expect(placed()).toMatchObject({ status: 'applied', note: 'done', moves: [{ achievedM: 0.2 }] });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.placedInRoomMoved');
});
it('FIX-01 Part 6: a pure TURN (satisfied, no translation, no `unchanged`) is applied and told as a turn, never "already there"', async () => {
  const apply = applyStub();
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [], intentOutcome: outcomeOf2('satisfied', [{ itemId: 'n0', operation: 'rotate', achievedM: 0, turnedDeg: 90 }]) } as never }); ready(); });
  expect(apply).toHaveBeenCalledOnce();
  expect(placed()).toMatchObject({ status: 'applied', note: 'done', moves: [{ achievedM: 0, turnedDeg: 90 }] });
  expect(placed()).not.toEqual({ status: 'unchanged' });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.placedInRoomMoved');
  expect(useEditorStore.getState().placementNotice).not.toBe('assistant.design.alreadyThere');
  expect(String(useEditorStore.getState().placementNoticeParams?.values.note)).toContain('doneTurned');
});
it('S1.2 a FALLBACK trace warning alone shows nothing extra', async () => {
  applyStub();
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code: 'LAYOUT_INTENT_FALLBACK', itemIds: [] }] } as never }); ready(); });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.placedInRoom');
  expect((placed() as { note?: string }).note).toBeUndefined();
});
it('S1.2 an unsupported view-relative command says the direction could not be taken from the camera; other unsupported ones keep their message', async () => {
  const apply = applyStub();
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code: 'LAYOUT_INTENT_UNSUPPORTED', itemIds: [] }], intentOutcome: outcomeOf2('unsupported', [{ itemId: 'n0', operation: 'move', frame: 'view', direction: 'left', achievedM: 0 }]) } as never }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.intentViewUnsupported' });
});
it('S1.2 the request carries the camera heading when one is available and none otherwise (never guessed)', async () => {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 1.5, 0);
  camera.lookAt(1, 1.5, 0);
  camera.updateMatrixWorld(true);
  const off = registerViewCamera(() => camera);
  try {
    startPending();
    await mount({ chatPlacement: placeIntent });
    expect(useAiStore.getState().form.viewHeadingRad).toBeCloseTo(Math.PI / 2, 3);
  } finally { off(); }
  await act(async () => root.unmount());
  root = createRoot(host);
  useAiStore.getState().discard();
  startPending();
  await mount({ chatPlacement: { ...placeIntent, cardId: 'c2' } });
  expect(useAiStore.getState().form.viewHeadingRad).toBeUndefined();
  expect(useAiStore.getState().form.mode).toBe('PLACE_ONLY');
});
it.each([
  ['a new blocking issue', () => ready({ previewValidation: { issues: [{ code: 'OVERLAP', severity: 'BLOCK', itemIds: ['n0'] }] } as never }), 'assistant.design.placeBlocked'],
  ['nothing placeable', () => ready({ previewScene: null }), 'assistant.design.placeNothing'],
  ['a failed preview', () => ready({ previewError: 'swap' }), 'assistant.design.placeFailed'],
  ['an unsafe suggestion', () => ready({ suggestionUnsafe: true }), 'assistant.design.placeBlocked'],
  ['a failed product batch', () => useAiStore.setState({ phase: 'review', productsStatus: 'error', review: null }), 'assistant.design.placeFailed'],
])('%s is never applied silently and never opens the AI panel: the proposal is thrown away and the card says why', async (_name, arrive, reason) => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected');
  const discard = vi.spyOn(useAiStore.getState(), 'discard');
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { arrive(); });
  expect(apply).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledOnce();
  expect(useEditorStore.getState().sheet).not.toBe('ai');
  expect(useAiPanelStore.getState().view).not.toBe('proposal');
  expect(placed()).toMatchObject({ status: 'failed', reason });
  expect(useAiPanelStore.getState().inlinePlacement).toBe(false);
  expect(useAiStore.getState().phase).toBe('idle'); // nothing is left to review or resume
});
it('a proposal that would exceed the placement quota of the plan is not applied and the card says so', async () => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected');
  const client = new QueryClient();
  client.setQueryData(meQueryKey, { entitlements: { placementsPerDesign: { limit: 1 } } });
  startPending();
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[{ pathname: `/editor/${designId}`, state: { chatPlacement: placeIntent } }]}><Harness /></MemoryRouter></QueryClientProvider>));
  await act(async () => { ready({ previewScene: sceneWith(2) as never }); });
  expect(apply).not.toHaveBeenCalled();
  expect(useEditorStore.getState().sheet).not.toBe('ai');
  expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.placeQuota' });
});
it('a proposal that is not ready in time is thrown away and the card says it took too long', async () => {
  vi.useFakeTimers();
  try {
    startPending();
    await mount({ chatPlacement: placeIntent });
    act(() => { useAiStore.setState({ phase: 'review', productsStatus: 'loading', review: null }); });
    await act(async () => { vi.advanceTimersByTime(16000); });
    expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.placeTimeout' });
    expect(useEditorStore.getState().sheet).not.toBe('ai');
  } finally { vi.useRealTimers(); }
});
it('a proposal that fails leaves the card failed and applies nothing', async () => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected');
  startPending();
  await mount({ chatPlacement: placeIntent });
  await act(async () => { useAiStore.setState({ phase: 'error' }); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.proposalFailed' });
});
it.each(['wrong-owner', 'wrong-design', 'invalid', 'not-loaded'])(
  'does not submit a %s intent',
  async (kind) => {
    await mount(
      {
        chatPlacement: {
          designId: kind === 'wrong-design' ? productId : designId,
          productIds: kind === 'invalid' ? ['bad'] : [productId],
          userId: kind === 'wrong-owner' ? 'other' : 'u1',
        },
      },
      kind !== 'not-loaded',
    );
    expect(submit).not.toHaveBeenCalled();
  },
);
it('preserves an existing pending proposal and never silently supersedes it', async () => {
  useAiStore.setState({ phase: 'pending' });
  await mount({ chatPlacement: { designId, productIds: [productId], userId: 'u1' } });
  expect(submit).not.toHaveBeenCalled();
  expect(useAiStore.getState().form).toBe(form);
  expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ designId, userId: 'u1' });
  act(() => useEditorStore.getState().openSheet(null));
  expect(document.body.textContent).toContain('assistant.design.blocked');
  expect(document.body.querySelector('[data-testid="chat-placement-blocked"]')?.parentElement).toBe(document.body);
  expect(document.body.querySelector('[data-testid="chat-placement-blocked"]')?.className).toContain('z-[60]');
});

const itemId = 'existing-item';
const intent = (kind: string, extra: object = {}) => ({ chatPlacement: { kind, designId, userId: 'u1', ...extra } });
const withItem = () => useEditorStore.setState({ scene: { ...emptyScene('room'), items: [{ id: itemId, productId, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 }] } });
const fresh = { id: productId, kind: 'OBJECT', width: 1, depth: 1, height: 1, isBundle: false, currentValidatedAsset: { glbUrl: '/asset.glb' } } as EditorApi.EditorProduct;
const click = async (key: string) => { if (useEditorStore.getState().sheet === 'ai') act(() => useEditorStore.getState().openSheet(null)); const button = [...document.body.querySelectorAll('button')].find((entry) => entry.textContent === key); expect(button).toBeDefined(); await act(async () => button!.click()); };
it('rearranges existing items with no pins and maps consent to allowMoveManual', async () => {
  withItem();
  await mount(intent('rearrange', { note: 'Keep the doorway clear' }));
  expect(submit).toHaveBeenCalledOnce();
  const form = useAiStore.getState().form;
  expect(form).toMatchObject({ mode: 'PLACE_ONLY', pins: [], moveConsent: true, brief: 'Keep the doorway clear' });
  const body = buildProposeBody({ form, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 });
  expect(body.allowMoveManual).toBe(true); expect(body.pinnedProductIds).toBeUndefined();
});
it('targeted move: the named items go to the form and the request body, nothing else is unlocked', async () => {
  withItem();
  await mount(intent('rearrange', { note: 'next to the other armchair', moveItemIds: [itemId], moveReferenceItemId: 'other-item' }));
  expect(submit).toHaveBeenCalledOnce();
  const form = useAiStore.getState().form;
  expect(form).toMatchObject({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: [itemId], moveReferenceItemId: 'other-item', brief: 'next to the other armchair' });
  const body = buildProposeBody({ form, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 });
  expect(body.allowMoveManual).toBe(true); expect(body.moveItemIds).toEqual([itemId]); expect(body.moveReferenceItemId).toBe('other-item');
});
it('S1.2.1 between: both references reach the form and the request body (instead of the single one)', async () => {
  withItem();
  await mount(intent('rearrange', { note: 'between the sofa and the armchair', moveItemIds: [itemId], moveReferenceItemIds: ['sofa-item', 'chair-item'] }));
  expect(submit).toHaveBeenCalledOnce();
  const form = useAiStore.getState().form;
  expect(form).toMatchObject({ moveItemIds: [itemId], moveReferenceItemIds: ['sofa-item', 'chair-item'] });
  const body = buildProposeBody({ form, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 });
  expect(body.moveReferenceItemIds).toEqual(['sofa-item', 'chair-item']); expect('moveReferenceItemId' in body).toBe(false);
});
it('AI-29: a rearrange intent with seatingIntent reaches the form and the body; one without leaves the body unchanged', async () => {
  withItem();
  await mount(intent('rearrange', { note: 'salonu düzenle', seatingIntent: 'conversation' }));
  const form = useAiStore.getState().form;
  expect(form).toMatchObject({ mode: 'PLACE_ONLY', moveConsent: true, seatingIntent: 'conversation' });
  const body = buildProposeBody({ form, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 });
  expect(body.seatingIntent).toBe('conversation');
  const { seatingIntent: _drop, ...without } = body;
  const plain = buildProposeBody({ form: { ...form, seatingIntent: undefined }, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 });
  expect(JSON.stringify(plain)).toBe(JSON.stringify(without));
});
it('pins repeated product ids alongside a targeted move', async () => {
  withItem();
  const productIds = [productId, productId, productId, productId];
  await mount(intent('rearrange', { moveItemIds: [itemId], productIds }));
  expect(submit).toHaveBeenCalledOnce();
  const form = useAiStore.getState().form;
  expect(form).toMatchObject({ mode: 'PLACE_ONLY', pins: productIds, moveConsent: true, moveItemIds: [itemId] });
  const body = buildProposeBody({ form, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 });
  expect(body).toMatchObject({ pinnedProductIds: productIds, allowMoveManual: true, moveItemIds: [itemId] });
});
it('targeted move: an item that is no longer in the scene starts nothing', async () => {
  withItem();
  await mount(intent('rearrange', { moveItemIds: ['gone'] }));
  expect(submit).not.toHaveBeenCalled(); expect(useEditorStore.getState().placementNotice).toBe('assistant.design.itemMissing');
});
it('a plain rearrange after a targeted one clears the targets (the whole room moves as before)', async () => {
  withItem();
  useAiStore.setState({ form: { ...useAiStore.getState().form, mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: [itemId] } });
  await mount(intent('rearrange', { note: 'tidy' }));
  const form = useAiStore.getState().form;
  expect(form.moveItemIds).toBeUndefined();
  expect('moveItemIds' in buildProposeBody({ form, scene: emptyScene('room'), requestKey: 'key', baseVersion: 1 })).toBe(false);
});
it('the panel quick action (whole-room rearrange, no card) opens the review instead of auto-applying', async () => {
  withItem();
  await mount(intent('rearrange', { arrangeVariant: 'different' }));
  expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form).toMatchObject({ mode: 'PLACE_ONLY', moveConsent: true, arrangeVariant: 'different' });
  expect(useAiPanelStore.getState().view).toBe('proposal');
  expect(useEditorStore.getState().sheet).toBe('ai');
  expect(Object.values(useAiPanelStore.getState().replaceOutcomes).some((o) => o?.status === 'applying')).toBe(false);
  await act(async () => { ready({ previewScene: null }); });
  // nothing watches it: no give-up notice, the review stays for the user to decide
  expect(useEditorStore.getState().placementNotice).not.toBe('assistant.design.moveNothing');
  expect(useEditorStore.getState().sheet).toBe('ai');
});
it('a move that changes nothing says the item was left where it was, on the card and as an editor notice (not "no spot for these products")', async () => {
  withItem();
  startPending();
  await mount(intent('rearrange', { cardId: 'c1', designVersion: useEditorStore.getState().version, note: 'sofa centred on the window', moveItemIds: [itemId] }));
  await act(async () => { ready({ previewScene: null }); });
  expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.moveNothing' });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.moveNothing');
  expect(useEditorStore.getState().sheet).not.toBe('ai');
});
it('FIX-01 R4: an already-true move (satisfied, unchanged) says it is already there: a non-failure outcome, not moveNothing', async () => {
  withItem();
  startPending();
  await mount(intent('rearrange', { cardId: 'c1', designVersion: useEditorStore.getState().version, note: 'sofa near the window', moveItemIds: [itemId] }));
  await act(async () => { ready({ previewScene: null, proposal: { intentOutcome: { status: 'satisfied', items: [], unchanged: true }, warnings: [] } as never }); });
  expect(placed()).toEqual({ status: 'unchanged' });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.alreadyThere');
  expect(useEditorStore.getState().sheet).not.toBe('ai');
});
it('does not rearrange an empty scene', async () => {
  await mount(intent('rearrange'));
  expect(submit).not.toHaveBeenCalled(); expect(useEditorStore.getState().placementNotice).toBe('assistant.design.nothingToArrange');
});
it('replaces an existing item with freshly fetched public product and never calls AI', async () => {
  withItem(); vi.mocked(fetchProductsBatch).mockResolvedValue([fresh]);
  const replace = vi.spyOn(useEditorStore.getState(), 'replaceItem').mockReturnValue({ ok: true, value: undefined });
  await mount(intent('replace', { itemId, productId }));
  expect(fetchProductsBatch).toHaveBeenCalledWith([productId], { signal: expect.any(AbortSignal) });
  expect(replace).toHaveBeenCalledWith(itemId, fresh); expect(submit).not.toHaveBeenCalled();
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.replaced');
});
it('ignores a missing target without even fetching a product', async () => {
  await mount(intent('replace', { itemId, productId }));
  expect(fetchProductsBatch).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.itemMissing');
});
it('rechecks the target and rejects unplaceable products after fetching', async () => {
  withItem(); vi.mocked(fetchProductsBatch).mockResolvedValue([{ ...fresh, isBundle: true }]);
  const replace = vi.spyOn(useEditorStore.getState(), 'replaceItem');
  await mount(intent('replace', { itemId, productId }));
  expect(replace).not.toHaveBeenCalled(); expect(useEditorStore.getState().placementNotice).toBe('editor.no3dModel');
});
it('discards an unresolved proposal only after confirmation, then runs the original intent once', async () => {
  useAiStore.setState({ phase: 'review' });
  const discard = vi.spyOn(useAiStore.getState(), 'discard');
  await mount(intent('place', { productIds: [productId] }));
  expect(discard).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
  await click('assistant.design.showPrevious'); expect(discard).not.toHaveBeenCalled();
  await click('assistant.design.discardAndStart');
  expect(discard).toHaveBeenCalledOnce(); expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form.pins).toEqual([productId]);
});
it.each(['error', 'applied'] as const)('resets terminal %s state and starts the confirmed intent', async (phase) => {
  useAiStore.setState({ phase }); const reset = vi.spyOn(useAiStore.getState(), 'reset');
  await mount(intent('place', { productIds: [productId] }));
  expect(reset).toHaveBeenCalledOnce(); expect(submit).toHaveBeenCalledOnce();
});
it('refreshes a stale resume after a definitive terminal failure before resetting', async () => {
  useAiStore.setState({ phase: 'error', error: { klass: { kind: 'definitive', action: 'none' } as never, error: null }, resume: { requestKey: 'old' } as never });
  await mount(intent('place', { productIds: [productId] }));
  expect(submit).toHaveBeenCalledOnce();
});
it('does not edit if another AI proposal starts while the product is loading', async () => {
  withItem(); let resolve!: (products: EditorApi.EditorProduct[]) => void;
  vi.mocked(fetchProductsBatch).mockReturnValue(new Promise((done) => { resolve = done; }));
  const replace = vi.spyOn(useEditorStore.getState(), 'replaceItem');
  await mount(intent('replace', { itemId, productId }));
  useAiStore.setState({ phase: 'pending' });
  await act(async () => resolve([fresh]));
  expect(replace).not.toHaveBeenCalled();
  expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ kind: 'replace', itemId });
  act(() => useEditorStore.getState().openSheet(null));
  expect(document.body.textContent).toContain('assistant.design.discardAndStart');
});
it('aborts replacement on logout and ignores its late response', async () => {
  withItem(); let resolve!: (products: EditorApi.EditorProduct[]) => void;
  vi.mocked(fetchProductsBatch).mockReturnValue(new Promise((done) => { resolve = done; }));
  const replace = vi.spyOn(useEditorStore.getState(), 'replaceItem');
  await mount(intent('replace', { itemId, productId }));
  const signal = vi.mocked(fetchProductsBatch).mock.calls[0]![1]!.signal;
  await act(async () => useAuthStore.setState({ principal: null }));
  expect(signal?.aborted).toBe(true);
  await act(async () => resolve([fresh])); expect(replace).not.toHaveBeenCalled();
});

it('does not replay a placement during StrictMode effect remounts', async () => {
  await act(async () => root.render(<StrictMode><MemoryRouter initialEntries={[{ pathname: `/editor/${designId}`, state: intent('place', { productIds: [productId] }) }]}><Harness /></MemoryRouter></StrictMode>));
  expect(submit).toHaveBeenCalledOnce();
});
it('does not revive a blocked intent after leaving and returning to the same account', async () => {
  useAiStore.setState({ phase: 'pending' });
  await mount(intent('place', { productIds: [productId] }));
  expect(useAiPanelStore.getState().blockedPlacement).not.toBeNull();
  act(() => useEditorStore.getState().openSheet(null));
  expect(document.body.querySelector('[data-testid="chat-placement-blocked"]')).not.toBeNull();
  await act(async () => useAuthStore.setState({ principal: null }));
  await act(async () => useAuthStore.setState({ principal: { id: 'u1', role: 'END_USER', email: 'u@test' } }));
  expect(document.body.querySelector('[data-testid="chat-placement-blocked"]')).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});
it('ignores a replacement whose item was removed while the product loaded', async () => {
  withItem(); let resolve!: (products: EditorApi.EditorProduct[]) => void;
  vi.mocked(fetchProductsBatch).mockReturnValue(new Promise((done) => { resolve = done; }));
  const replace = vi.spyOn(useEditorStore.getState(), 'replaceItem');
  await mount(intent('replace', { itemId, productId }));
  useEditorStore.setState({ scene: emptyScene('room') });
  await act(async () => resolve([fresh]));
  expect(replace).not.toHaveBeenCalled(); expect(useEditorStore.getState().placementNotice).toBe('assistant.design.itemMissing');
});

it('executes an in-panel confirmation through the same actor once without route state', async () => {
  await mount(null);
  await act(async () => useAiPanelStore.getState().requestPlacement({ kind: 'place', designId, userId: 'u1', productIds: [productId] }));
  expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form.pins).toEqual([productId]);
  expect(useAiPanelStore.getState().intent).toBeNull();
  expect(host.querySelector('div')?.dataset.state).toBe('null');
});

const wallIntent = (extra: object = {}) => intent('wall_finish', { walls: [2], allWalls: false, paint: { source: 'library', key: 'wall/paint-forest' }, ...extra });
const setRoom = () => useEditorStore.setState({ room: RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7 }), scene: emptyScene('room'), past: [], future: [] } as never);
const paint = { id: productId, kind: 'SURFACE', available: true, surface: { targets: ['WALL', 'CEILING'], paintHex: '#3a5a47' }, variants: [] } as unknown as EditorApi.EditorProduct;
it('wall finish: paints only the chosen walls with a library paint in one undoable step, without an AI run', async () => {
  setRoom();
  await mount(wallIntent({ walls: [2, 4] }));
  const scene = useEditorStore.getState().scene!;
  expect(scene.walls).toEqual([{ wallIndex: 1, material: { key: 'wall/paint-forest' } }, { wallIndex: 3, material: { key: 'wall/paint-forest' } }]);
  expect(scene.defaultWall).toEqual(emptyScene('room').defaultWall);
  expect(useEditorStore.getState().past).toHaveLength(1); expect(submit).not.toHaveBeenCalled(); expect(fetchProductsBatch).not.toHaveBeenCalled();
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.wallFinished');
});
it('wall finish: all walls sets the default wall and clears per-wall overrides; a product paint is fetched, registered and kept with its library fallback key', async () => {
  setRoom();
  useEditorStore.setState({ scene: { ...emptyScene('room'), walls: [{ wallIndex: 0, material: { key: 'wall/paint-navy' } }] } } as never);
  vi.mocked(fetchProductsBatch).mockResolvedValue([paint]);
  await mount(wallIntent({ walls: [1, 2, 3, 4], allWalls: true, paint: { source: 'product', productId, key: 'wall/paint-forest' } }));
  const state = useEditorStore.getState();
  expect(fetchProductsBatch).toHaveBeenCalledWith([productId], expect.anything());
  expect(state.scene!.defaultWall).toEqual({ key: 'wall/paint-forest', productId }); expect(state.scene!.walls).toEqual([]);
  expect(state.products[productId]).toBeDefined(); expect(state.placementNotice).toBe('assistant.design.wallFinished');
});
it('wall finish: a withdrawn paint product falls back to the library colour and says so', async () => {
  setRoom();
  vi.mocked(fetchProductsBatch).mockResolvedValue([{ ...paint, available: false } as EditorApi.EditorProduct]);
  await mount(wallIntent({ walls: [1, 2, 3, 4], allWalls: true, paint: { source: 'product', productId, key: 'wall/paint-forest' } }));
  expect(useEditorStore.getState().scene!.defaultWall).toEqual({ key: 'wall/paint-forest' });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.wallFinishFallback');
});
it('wall finish: an unknown paint key, a wall that no longer exists or a pending AI proposal change nothing', async () => {
  setRoom();
  await mount(wallIntent({ walls: [9] }));
  expect(useEditorStore.getState().scene).toEqual(emptyScene('room')); expect(useEditorStore.getState().placementNotice).toBe('assistant.design.wallFinishUnavailable');
});
it('wall finish: waits behind an unresolved AI proposal instead of editing the scene', async () => {
  setRoom(); useAiStore.setState({ phase: 'pending' });
  await mount(wallIntent());
  expect(useEditorStore.getState().scene).toEqual(emptyScene('room')); expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ kind: 'wall_finish', designId });
});

const winRoom = () => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7,
  openings: [{ id: 'win-1', wallIndex: 1, type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 0.9, offset: 0.8, swing: 'NONE' }, { id: 'door-1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 0.5, swing: 'INWARD_LEFT' }] });
const windowProduct = (extra: object = {}, opening: object = {}) => ({ id: productId, kind: 'OBJECT', available: true, width: 1.4, depth: 0.1, height: 1.2, isBundle: false, currentValidatedAsset: { glbUrl: '/w.glb' },
  opening: { openingType: 'WINDOW', operation: 'TILT_TURN', sillHeight: 1.1, clearWidth: null, clearHeight: null, slideMode: null, stackHint: null, ...opening }, ...extra }) as unknown as EditorApi.EditorProduct;
const openingIntent = (extra: object = {}) => intent('opening_product', { openingId: 'win-1', productId, ...extra });
const setWindowRoom = () => useEditorStore.setState({ room: winRoom(), scene: emptyScene('room') } as never);
it('opening product: refetches the product, recomputes the fit from the live room and applies through the editor opening-product path (window keeps its sill)', async () => {
  setWindowRoom();
  const product = windowProduct({ width: 1.8 });
  vi.mocked(fetchProductsBatch).mockResolvedValue([product]);
  await mount(openingIntent());
  expect(fetchProductsBatch).toHaveBeenCalledWith([productId], expect.anything());
  expect(applyOpening).toHaveBeenCalledOnce();
  expect(applyOpening).toHaveBeenCalledWith({ openingId: 'win-1', product, patch: expect.objectContaining({ width: 1.8, height: 1.2, sillHeight: 0.9 }) });
  expect(submit).not.toHaveBeenCalled(); expect(useEditorStore.getState().placementNotice).toBe('assistant.design.openingProductApplied');
});
it('opening product: an exact fit passes a null patch (nothing to resize)', async () => {
  setWindowRoom(); vi.mocked(fetchProductsBatch).mockResolvedValue([windowProduct()]);
  await mount(openingIntent());
  expect(applyOpening).toHaveBeenCalledWith(expect.objectContaining({ openingId: 'win-1', patch: null }));
});
it.each([
  ['the opening was removed since', () => openingIntent({ openingId: 'gone' }), () => windowProduct(), 'openingMissing'],
  ['the product is withdrawn', () => openingIntent(), () => windowProduct({ available: false }), 'openingProductUnavailable'],
  ['the product is a door but the opening a window', () => openingIntent(), () => windowProduct({}, { openingType: 'DOOR', operation: 'SINGLE_LEAF' }), 'openingProductUnavailable'],
  ['the product has no opening spec any more', () => openingIntent(), () => windowProduct({ opening: undefined }), 'openingProductUnavailable'],
  ['it no longer fits the live wall and ceiling', () => openingIntent(), () => windowProduct({ height: 2.2 }), 'openingProductUnavailable'],
])('opening product: changes nothing when %s', async (_label, makeIntent, makeProduct, key) => {
  setWindowRoom(); vi.mocked(fetchProductsBatch).mockResolvedValue([makeProduct()]);
  await mount(makeIntent());
  expect(applyOpening).not.toHaveBeenCalled(); expect(useEditorStore.getState().placementNotice).toBe(`assistant.design.${key}`);
});
it('opening product: says so when the server refuses, and waits behind an unresolved AI proposal', async () => {
  setWindowRoom(); vi.mocked(fetchProductsBatch).mockResolvedValue([windowProduct({ width: 1.8 })]);
  applyOpening.mockRejectedValue(new Error('409'));
  await mount(openingIntent());
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.openingProductFailed');
  applyOpening.mockClear(); useAiStore.setState({ phase: 'pending' });
  await act(async () => { root.unmount(); }); root = createRoot(host);
  await mount(openingIntent());
  expect(applyOpening).not.toHaveBeenCalled(); expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ kind: 'opening_product', designId, openingId: 'win-1' });
});

const outcome = () => useAiPanelStore.getState().replaceOutcomes[replaceKey(designId, itemId, productId)];
it('applies a replace in place: the panel stays in the chat, the result records the one undo step, the item is outlined for 1.5 s', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    withItem(); vi.mocked(fetchProductsBatch).mockResolvedValue([fresh]);
    useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
    const before = useEditorStore.getState().scene;
    vi.spyOn(useEditorStore.getState(), 'replaceItem').mockImplementation((id) => {
      useEditorStore.setState({ scene: { ...before!, items: before!.items.map((entry) => (entry.id === id ? { ...entry, productId: 'new' } : entry)) } });
      return { ok: true, value: undefined };
    });
    await mount(intent('replace', { itemId, productId }));
    expect(useAiPanelStore.getState().view).toBe('chat');
    expect(useEditorStore.getState().sheet).not.toBe('ai');
    expect(outcome()).toEqual({ status: 'applied', itemId, before, after: useEditorStore.getState().scene });
    expect(outcome()).toMatchObject({ after: expect.not.objectContaining({ items: before!.items }) });
    expect(useEditorStore.getState().hoveredItemId).toBe(itemId);
    await act(async () => { vi.advanceTimersByTime(1499); }); expect(useEditorStore.getState().hoveredItemId).toBe(itemId);
    await act(async () => { vi.advanceTimersByTime(2); }); expect(useEditorStore.getState().hoveredItemId).toBeNull();
  } finally { vi.useRealTimers(); }
});
it('does not clear an outline another item has taken since', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    withItem(); vi.mocked(fetchProductsBatch).mockResolvedValue([fresh]);
    vi.spyOn(useEditorStore.getState(), 'replaceItem').mockReturnValue({ ok: true, value: undefined });
    await mount(intent('replace', { itemId, productId }));
    act(() => useEditorStore.getState().setHoveredItem('other'));
    await act(async () => { vi.advanceTimersByTime(2000); }); expect(useEditorStore.getState().hoveredItemId).toBe('other');
  } finally { vi.useRealTimers(); }
});
it.each([
  ['the item is gone', () => undefined, 'assistant.design.itemMissing'],
  ['the product has no 3D model', () => { withItem(); vi.mocked(fetchProductsBatch).mockResolvedValue([{ ...fresh, currentValidatedAsset: null } as never]); }, 'editor.no3dModel'],
  ['the editor refuses it', () => { withItem(); vi.mocked(fetchProductsBatch).mockResolvedValue([fresh]); vi.spyOn(useEditorStore.getState(), 'replaceItem').mockReturnValue({ ok: false, reason: 'editor.replaceAnchorRefused' }); }, 'editor.replaceAnchorRefused'],
  ['the product request fails', () => { withItem(); vi.mocked(fetchProductsBatch).mockRejectedValue(new Error('network')); }, 'common.error'],
])('records the reason on the card when %s, and leaves the view alone', async (_name, arrange, reason) => {
  arrange(); useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
  await mount(intent('replace', { itemId, productId }));
  expect(outcome()).toEqual({ status: 'failed', reason }); expect(useEditorStore.getState().placementNotice).toBe(reason);
  expect(useAiPanelStore.getState().view).toBe('chat'); expect(useEditorStore.getState().hoveredItemId).toBeNull();
});
it('a blocked replace leaves the card pending and the user in the chat while the proposal strip asks them to decide', async () => {
  withItem(); useAiStore.setState({ phase: 'pending' }); useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
  useEditorStore.getState().openSheet('ai'); useAiPanelStore.setState({ view: 'chat' });
  const replace = vi.spyOn(useEditorStore.getState(), 'replaceItem');
  await mount(intent('replace', { itemId, productId }));
  expect(replace).not.toHaveBeenCalled(); expect(outcome()).toBeUndefined();
  expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ kind: 'replace', itemId });
  expect(useAiPanelStore.getState().view).toBe('chat');
});

const removeOutcome = () => useAiPanelStore.getState().replaceOutcomes[removeKey(designId, [itemId])];
it('applies a remove through the editor delete: the panel stays in the chat, the result records the one undo step', async () => {
  withItem(); useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
  const before = useEditorStore.getState().scene;
  const remove = vi.spyOn(useEditorStore.getState(), 'removeItems').mockImplementation(() => {
    useEditorStore.setState({ scene: { ...before!, items: [] } });
    return { ok: true, removed: 1 };
  });
  await mount(intent('remove', { itemIds: [itemId] }));
  expect(remove).toHaveBeenCalledWith([itemId]); expect(submit).not.toHaveBeenCalled(); expect(fetchProductsBatch).not.toHaveBeenCalled();
  expect(useAiPanelStore.getState().view).toBe('chat'); expect(useEditorStore.getState().sheet).not.toBe('ai');
  expect(removeOutcome()).toEqual({ status: 'applied', itemId, before, after: useEditorStore.getState().scene });
  expect(useEditorStore.getState().placementNotice).toBe('assistant.design.removed');
});
it.each([
  ['the editor refuses it', 'assistant.design.removeModular'],
  ['the item is gone', 'assistant.design.itemMissing'],
])('records the reason on the remove card when %s, and leaves the view alone', async (_name, reason) => {
  withItem(); useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
  vi.spyOn(useEditorStore.getState(), 'removeItems').mockReturnValue({ ok: false, reason });
  await mount(intent('remove', { itemIds: [itemId] }));
  expect(removeOutcome()).toEqual({ status: 'failed', reason }); expect(useEditorStore.getState().placementNotice).toBe(reason);
  expect(useAiPanelStore.getState().view).toBe('chat');
});
it('a read-only editor answers nothing: the card fails with a generic reason, nothing is removed', async () => {
  withItem(); useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
  vi.spyOn(useEditorStore.getState(), 'removeItems').mockReturnValue(undefined as never);
  await mount(intent('remove', { itemIds: [itemId] }));
  expect(removeOutcome()).toEqual({ status: 'failed', reason: 'common.error' });
});
it('a blocked remove waits for the user decision and leaves the card pending', async () => {
  withItem(); useAiStore.setState({ phase: 'pending' }); useAiPanelStore.setState({ view: 'chat', replaceOutcomes: {} });
  const remove = vi.spyOn(useEditorStore.getState(), 'removeItems');
  await mount(intent('remove', { itemIds: [itemId] }));
  expect(remove).not.toHaveBeenCalled(); expect(removeOutcome()).toBeUndefined();
  expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ kind: 'remove', itemIds: [itemId] });
});
it('rejects a malformed remove intent (no ids, duplicates) without touching the scene', async () => {
  withItem(); const remove = vi.spyOn(useEditorStore.getState(), 'removeItems');
  await mount(intent('remove', { itemIds: [] })); await mount(intent('remove', { itemIds: [itemId, itemId] }));
  expect(remove).not.toHaveBeenCalled();
});

const outcomes = () => useAiPanelStore.getState().replaceOutcomes;
it('wall finish: the card gets an applied result carrying the one undo step; a missing wall fails the card with its reason', async () => {
  setRoom();
  const before = useEditorStore.getState().scene;
  await mount(wallIntent({ walls: [2] }));
  expect(outcomes()[wallFinishKey(designId, false, [2], 'wall/paint-forest')]).toEqual({ status: 'applied', itemId: '2', before, after: useEditorStore.getState().scene });
  expect(useEditorStore.getState().past).toHaveLength(1);
  useAiPanelStore.setState({ replaceOutcomes: {} }); await act(async () => { root.unmount(); }); root = createRoot(host);
  await mount(wallIntent({ walls: [9] }));
  expect(outcomes()[wallFinishKey(designId, false, [9], 'wall/paint-forest')]).toEqual({ status: 'failed', reason: 'assistant.design.wallFinishUnavailable' });
});
it('wall finish: a blocked paint leaves the card pending', async () => {
  setRoom(); useAiStore.setState({ phase: 'pending' });
  await mount(wallIntent());
  expect(outcomes()[wallFinishKey(designId, false, [2], 'wall/paint-forest')]).toBeUndefined();
});
it('opening product: the card gets an applied result; a refusal fails it with the reason', async () => {
  setWindowRoom(); vi.mocked(fetchProductsBatch).mockResolvedValue([windowProduct({ width: 1.8 })]);
  const before = useEditorStore.getState().scene;
  await mount(openingIntent());
  expect(outcomes()[openingKey(designId, 'win-1', productId)]).toEqual({ status: 'applied', itemId: 'win-1', before, after: useEditorStore.getState().scene });
  useAiPanelStore.setState({ replaceOutcomes: {} }); await act(async () => { root.unmount(); }); root = createRoot(host);
  applyOpening.mockRejectedValue(new Error('409'));
  await mount(openingIntent());
  expect(outcomes()[openingKey(designId, 'win-1', productId)]).toEqual({ status: 'failed', reason: 'assistant.design.openingProductFailed' });
});
it('place and rearrange: a started proposal keeps the card applying; a refused start fails it', async () => {
  startPending();
  await mount(null);
  await act(async () => useAiPanelStore.getState().requestPlacement({ kind: 'place', designId, userId: 'u1', productIds: [productId] }));
  expect(outcomes()[placeKey(designId, [productId])]).toEqual({ status: 'applying' });
  submit.mockReturnValue(false);
  useAiStore.setState({ phase: 'idle' });
  useEditorStore.setState({ scene: { items: [{ id: 'a' }] } } as never);
  await act(async () => useAiPanelStore.getState().requestPlacement({ kind: 'rearrange', designId, userId: 'u1' }));
  expect(outcomes()[rearrangeKey(designId)]).toEqual({ status: 'failed', reason: 'assistant.design.cannotStart' });
});

it('keys a place/rearrange/wall result by the card id, so identical content from another message is a different card', async () => {
  withItem(); startPending(); await mount(null);
  await act(async () => useAiPanelStore.getState().requestPlacement({ kind: 'rearrange', designId, userId: 'u1', cardId: 'm1', note: 'toparla' }));
  const outcomes = useAiPanelStore.getState().replaceOutcomes;
  expect(outcomes[cardKey('m1')]).toMatchObject({ status: 'applying' });
  expect(outcomes[rearrangeKey(designId, 'toparla')]).toBeUndefined();
  expect(outcomes[cardKey('m2')]).toBeUndefined();
});
it('a place/rearrange card goes back to failed when the proposal request that it started ends in an error', async () => {
  startPending();
  await mount(null);
  await act(async () => useAiPanelStore.getState().requestPlacement({ kind: 'place', designId, userId: 'u1', cardId: 'm1', productIds: [productId] }));
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m1')]).toMatchObject({ status: 'applying' });
  act(() => useAiStore.setState({ phase: 'error' }));
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m1')]).toEqual({ status: 'failed', reason: 'assistant.design.proposalFailed' });
});
it('a proposal discarded while it is being prepared puts the card back to pending', async () => {
  startPending();
  await mount(null);
  await act(async () => useAiPanelStore.getState().requestPlacement({ kind: 'place', designId, userId: 'u1', cardId: 'm1', productIds: [productId] }));
  act(() => useAiStore.setState({ phase: 'idle' }));
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m1')]).toBeUndefined();
});

// S1.3: the conversation lifecycle of a targeted move, as the chat's interaction context reports it.
const moveIntent = { designId, userId: 'u1', cardId: 'c1', kind: 'rearrange', designVersion: 4, moveItemIds: ['n0'], moveReferenceItemId: 'r1', destinationHint: { kind: 'closer', referenceId: 'r1', frame: 'reference', amount: 'little' }, keepItemIds: ['k1'] };
const interactionOp = () => buildInteractionContext(designId)?.operations.find((o) => o.id === 'c1');
const beforeMove = () => { resetInteractionLog(); useEditorStore.setState({ scene: { ...sceneWith(1), items: [{ ...sceneWith(1).items[0], position: { x: 0, y: 0, z: 0 } }] } as never, past: [], future: [], version: 4, dirty: false }); };
it('S1.3 the destination hint and the kept items go to the proposal form with the targeted move (and to no other form)', async () => {
  beforeMove(); startPending();
  await mount({ chatPlacement: moveIntent });
  expect(useAiStore.getState().form).toMatchObject({ moveItemIds: ['n0'], moveReferenceItemId: 'r1', destinationHint: moveIntent.destinationHint, keepItemIds: ['k1'] });
  expect('destinationHint' in buildProposeBody({ requestKey: 'k', baseVersion: 4, scene: sceneWith(1) as never, form: useAiStore.getState().form })).toBe(true);
});
it('S1.4 the canonical destination, the user\'s own message and the extra constraints go to the proposal form and body with the targeted move; the interaction log preserves both canonical clauses through apply and undo', async () => {
  beforeMove(); applyStub(); startPending();
  const before = useEditorStore.getState().scene;
  const canonical = [{ kind: 'closer', referenceId: 'r1', amount: 'little' }, { kind: 'between', referenceId: 'r1', otherReferenceId: 'r2' }];
  const intent = { designId, userId: 'u1', cardId: 'c1', kind: 'rearrange', designVersion: 4, moveItemIds: ['n0'], moveReferenceItemId: 'r1', canonicalDestination: canonical, userRequest: 'move it a little closer', extraConstraints: ['in the corner'], keepItemIds: ['k1'] };
  await mount({ chatPlacement: intent });
  const form = useAiStore.getState().form;
  expect(form).toMatchObject({ moveItemIds: ['n0'], canonicalDestination: canonical, userRequest: 'move it a little closer', extraConstraints: ['in the corner'] });
  expect(form.destinationHint).toBeUndefined();
  const body = buildProposeBody({ requestKey: 'k', baseVersion: 4, scene: sceneWith(1) as never, form });
  expect(body).toMatchObject({ canonicalDestination: canonical, userRequest: 'move it a little closer', extraConstraints: ['in the corner'] });
  expect('destinationHint' in body).toBe(false);
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  expect(interactionOp()).toMatchObject({ status: 'previewing', targetIds: ['n0'], referenceIds: ['r1', 'r2'], canonicalDestination: canonical, extraConstraints: ['in the corner'] });
  await decide(true);
  expect(interactionOp()).toMatchObject({ status: 'applied', canonicalDestination: canonical, extraConstraints: ['in the corner'] });
  useEditorStore.setState({ scene: before, past: [], future: [useEditorStore.getState().scene!] });
  expect(interactionOp()).toMatchObject({ status: 'undone', canonicalDestination: canonical });
});
it.each([
  [{ kind: 'rotate', deg: 90 }], [{ kind: 'rotate', deg: -45.5 }], [{ kind: 'facing', referenceId: 'r1' }], [{ kind: 'beside', referenceId: 'r1', side: 'left' }],
  [{ kind: 'beside', referenceId: 'r1', side: 'right', gapM: 0.3 }], [{ kind: 'against_wall', wallIndex: 3 }],
  [{ kind: 'near', openingId: 'win-1' }], [{ kind: 'beside', openingId: 'win-1', side: 'left' }], [{ kind: 'closer', openingId: 'win-1', amount: 'little' }],
  [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'win-1', distanceM: 0.5 }],
  // FIX-01 Part 9
  [{ kind: 'in_front_of', referenceId: 'r1' }], [{ kind: 'in_front_of', referenceId: 'r1', gapM: 0.4 }], [{ kind: 'in_front_of', openingId: 'win-1' }], [{ kind: 'corner' }],
  [{ kind: 'corner', cornerIndex: 2 }], [{ kind: 'opposite', referenceId: 'r1' }], [{ kind: 'beside', referenceId: 'r1', side: 'both' }], [{ kind: 'beside', openingId: 'win-1', side: 'both' }],
])('FIX-01 Part 6 round trip: the chat card clause %j survives card parse -> chat intent -> proposal form -> propose body and is a valid engine CanonicalDestination', async (clause) => {
  beforeMove(); applyStub(); startPending();
  const card = parsePlacement({ kind: 'rearrange', designId, designVersion: 4, products: [], moveItemIds: ['n0'], ...('referenceId' in clause ? { moveReferenceItemId: 'r1' } : {}), canonicalDestination: [clause], userRequest: 'çevir' })!;
  expect(card).toMatchObject({ canonicalDestination: [clause] });
  const destination = (card as { canonicalDestination: typeof clause[] }).canonicalDestination;
  const intent = { designId, userId: 'u1', cardId: 'c1', kind: 'rearrange', designVersion: 4, moveItemIds: ['n0'], ...('referenceId' in clause ? { moveReferenceItemId: 'r1' } : {}), canonicalDestination: destination, userRequest: 'çevir' };
  await mount({ chatPlacement: intent });
  const form = useAiStore.getState().form;
  expect(form.canonicalDestination).toEqual([clause]);
  const body = buildProposeBody({ requestKey: 'k', baseVersion: 4, scene: sceneWith(1) as never, form });
  expect(body.canonicalDestination).toEqual([clause]);
  // the server's own schema accepts exactly what was sent (no member dropped on the way, none invented)
  expect(CanonicalDestinationSchema.parse(body.canonicalDestination![0])).toEqual(clause);
});
it('S1.3 lifecycle: waiting partial preview -> previewing; Reject -> rejected, never applied', async () => {
  beforeMove(); applyStub(); startPending();
  await mount({ chatPlacement: moveIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  expect(interactionOp()).toMatchObject({ status: 'previewing', targetIds: ['n0'], referenceIds: ['r1'], kind: 'closer', frame: 'reference', amount: 'little', achievedM: 0.08 });
  await decide(false);
  expect(interactionOp()).toMatchObject({ status: 'rejected', targetIds: ['n0'] });
  expect(interactionOp()?.afterPoses).toBeUndefined();
});
it('S1.3 lifecycle: Approve -> applied with the moved item pose from the applied scene; the undo of that step -> undone', async () => {
  beforeMove(); applyStub(); startPending();
  const sceneBefore = useEditorStore.getState().scene;
  await mount({ chatPlacement: moveIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  await decide(true);
  expect(interactionOp()).toMatchObject({ status: 'applied', targetIds: ['n0'], referenceIds: ['r1'], achievedM: 0.08, afterPoses: { n0: { x: 0, z: 0, rotationY: 0 } } });
  const afterScene = useEditorStore.getState().scene;
  useEditorStore.setState({ scene: sceneBefore, past: [], future: [afterScene!] }); // the editor's undo
  expect(interactionOp()?.status).toBe('undone');
  markUndone(cardKey('c1'));
  expect(interactionOp()?.status).toBe('undone');
});
it('S1.3 lifecycle: a satisfied move applied directly -> applied; a failed or recovery-needed request -> rejected (nothing moved)', async () => {
  beforeMove(); applyStub(); startPending();
  await mount({ chatPlacement: moveIntent });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [], intentOutcome: outcomeOf2('satisfied', moveItems) } as never }); ready(); });
  expect(interactionOp()).toMatchObject({ status: 'applied', kind: 'closer', afterPoses: { n0: expect.any(Object) } });
  beforeMove(); useAiPanelStore.setState({ replaceOutcomes: {} }); useAiStore.setState({ phase: 'idle', proposal: null });
  await act(async () => root.unmount()); root = createRoot(host); startPending();
  await mount({ chatPlacement: { ...moveIntent, cardId: 'c1' } });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [{ code: 'LAYOUT_INTENT_RECOVERY_NEEDED', itemIds: ['n0'] }], intentOutcome: { status: 'recovery_needed', items: [], recovery: { reason: 'MISSING_REFERENCE' } } } as never }); ready(); });
  expect(interactionOp()).toMatchObject({ status: 'rejected' });
  expect(interactionOp()?.afterPoses).toBeUndefined();
});
it('S1.3 lifecycle: a waiting preview thrown away when the editor is left is rejected', async () => {
  beforeMove(); applyStub(); startPending();
  await mount({ chatPlacement: moveIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  await act(async () => root.unmount());
  expect(interactionOp()).toMatchObject({ status: 'rejected' });
  root = createRoot(host);
});

it.each([{ version: 5 }, { dirty: true }])('refuses a targeted card against an incompatible revision (%o)', async (change) => {
  beforeMove(); startPending();
  useEditorStore.setState(change);
  await mount({ chatPlacement: moveIntent });
  expect(submit).not.toHaveBeenCalled();
  expect(interactionOp()).toMatchObject({ status: 'rejected' });
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('c1')]).toMatchObject({ status: 'failed', reason: 'assistant.design.staleMoveCard' });
});

it('refuses a targeted card without a recorded source revision', async () => {
  beforeMove(); startPending();
  await mount({ chatPlacement: { ...moveIntent, designVersion: undefined } });
  expect(submit).not.toHaveBeenCalled();
  expect(interactionOp()).toMatchObject({ status: 'rejected' });
});

it('refuses to apply a targeted preview if the scene changes while it awaits approval', async () => {
  beforeMove(); const apply = applyStub(); startPending();
  await mount({ chatPlacement: moveIntent });
  await act(async () => { useAiStore.setState({ proposal: partialProposal() }); ready(); });
  useEditorStore.setState({ scene: { ...useEditorStore.getState().scene! }, dirty: true });
  await decide(true);
  expect(apply).not.toHaveBeenCalled();
  expect(interactionOp()).toMatchObject({ status: 'rejected' });
});

const roomIntent = (extra: object = {}) => ({ chatPlacement: { kind: 'room_design', designId, userId: 'u1', cardId: 'c1', designVersion: 2, brief: 'japandi bir salon tasarla', ...extra } });
const mountWithClient = async (state: unknown, client: QueryClient) => act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[{ pathname: `/editor/${designId}`, state }]}><Harness /></MemoryRouter></QueryClientProvider>));
it('room design card: submits the FULL_ROOM form like "Odayı tasarla" (no pins, no move consent) and opens the AI sheet in review, never auto-applying', async () => {
  const apply = vi.spyOn(useAiStore.getState(), 'applySelected');
  startPending();
  await mount(roomIntent({ budgetMaxTry: 150000, style: 'japandi' }));
  expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form).toMatchObject({ mode: 'FULL_ROOM', brief: 'japandi bir salon tasarla', pins: [], moveConsent: false, min: null, max: null }); // the budget stays the user's choice in the review
  expect(useEditorStore.getState().sheet).toBe('ai');
  expect(useAiPanelStore.getState().inlinePlacement).toBe(false); // no watchProposal
  await act(async () => { ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(useAiStore.getState().phase).toBe('review');
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('c1')]).toMatchObject({ status: 'applied' }); // opened: the card shows done
});
it('room design card: pressing again after the review opened starts nothing (no second paid run)', async () => {
  startPending();
  await mount(roomIntent());
  expect(submit).toHaveBeenCalledOnce();
  await act(async () => { useAiPanelStore.getState().requestPlacement({ kind: 'room_design', designId, userId: 'u1', cardId: 'c1', brief: 'japandi bir salon tasarla' }); });
  expect(submit).toHaveBeenCalledOnce();
});
it('room design card without a budget leaves the price range empty and keeps the long brief intact', async () => {
  const brief = 'salon '.repeat(300).trim();
  await mount(roomIntent({ brief }));
  expect(useAiStore.getState().form).toMatchObject({ mode: 'FULL_ROOM', brief, min: null, max: null });
  expect(submit).toHaveBeenCalledOnce();
});
it('room design card: not enough credits is refused like the form (nothing submitted, card says why)', async () => {
  const client = new QueryClient();
  client.setQueryData(meQueryKey, { entitlements: { credits: { total: 1 } } });
  client.setQueryData(['plans', 'END_USER'], { jobModes: { room_design: ['auto'] }, creditCosts: { room_design: { auto: 5 } }, plans: [] });
  await mountWithClient(roomIntent(), client);
  expect(submit).not.toHaveBeenCalled();
  expect(useEditorStore.getState().sheet).not.toBe('ai');
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('c1')]).toMatchObject({ status: 'failed', reason: 'assistant.design.roomDesign.insufficient' });
});
it('room design card: enough credits submits; an unknown cost or profile never blocks', async () => {
  const client = new QueryClient();
  client.setQueryData(meQueryKey, { entitlements: { credits: { total: 5 } } });
  client.setQueryData(['plans', 'END_USER'], { jobModes: { room_design: ['auto'] }, creditCosts: { room_design: { auto: 5 } }, plans: [] });
  await mountWithClient(roomIntent(), client);
  expect(submit).toHaveBeenCalledOnce();
});
it('room design card: waits behind an unresolved AI proposal instead of replacing it', async () => {
  useAiStore.setState({ phase: 'pending' });
  await mount(roomIntent());
  expect(submit).not.toHaveBeenCalled();
  expect(useAiPanelStore.getState().blockedPlacement).toMatchObject({ kind: 'room_design', designId });
});
