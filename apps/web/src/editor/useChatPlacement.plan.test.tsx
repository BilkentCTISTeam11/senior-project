// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import type * as EditorApi from './editor.api';
import { buildProposeBody } from './ai/ai.api';
import { planErrorKey, planReasonKey } from './ai/planView';
import { useChatPlacement } from './useChatPlacement';
import { useAuthStore } from '../auth/auth.store';
import { useEditorStore } from './editor.store';
import { cardKey, useAiPanelStore } from './ai-panel/ai-panel.store';
import { useAiStore } from './ai/ai.store';
import { buildInteractionContext, operationGroupOf, resetInteractionLog } from './ai-panel/interactionLog';
import trJson from '../i18n/locales/tr.json';
import enJson from '../i18n/locales/en.json';

vi.mock('./editor.api', async (original) => ({ ...(await original<typeof EditorApi>()), fetchProductsBatch: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key}|${JSON.stringify(values)}` : key), i18n: { language: 'en' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
const productId = '019a1122-1234-7123-8123-123456789abd';
let root: Root; let host: HTMLDivElement;
let submit: ReturnType<typeof vi.fn<() => boolean>>;
let form: ReturnType<typeof useAiStore.getState>['form'];
function Harness() { useChatPlacement(designId, true); return null; }
const item = (id: string, x: number) => ({ id, productId, position: { x, y: 0, z: 0 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 });
const sceneOf = (xs: Record<string, number>) => ({ ...emptyScene('room'), items: Object.entries(xs).map(([id, x]) => item(id, x)) });
const planProposal = {
  designId, designVersion: 4, userRequest: 'move the chair near the table and the lamp next to the sofa',
  actions: [
    { id: 'a1', targetId: 'chair', mode: 'move' as const, destination: [{ kind: 'closer', referenceId: 'table' }] },
    { id: 'a2', targetId: 'lamp', mode: 'move' as const, destination: [{ kind: 'near', referenceId: 'sofa' }], dependsOn: ['a1'] },
  ],
  unsupported: ['facing the window'], keepItemIds: ['sofa'],
};
const intent = (extra: object = {}) => ({ designId, userId: 'u1', cardId: 'c1', kind: 'rearrange', designVersion: 4, planProposal, ...extra });
const report = (extra: object = {}) => ({
  outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: 4, sceneDigest: 'd',
  actions: [
    { actionId: 'a1', targetId: 'chair', mode: 'move', status: 'satisfied', effect: 'moved', movedM: 0.8, effects: [], requirements: [{ id: 'r1', itemId: 'chair', source: 'canonical', predicate: 'closer', status: 'satisfied' }] },
    { actionId: 'a2', targetId: 'lamp', mode: 'move', status: 'satisfied', effect: 'moved', movedM: 0.4, effects: [], requirements: [] },
  ], ...extra,
});
const proposalOf = (plan: object, status = 'satisfied', extra: object = {}) => ({
  warnings: status === 'partial' ? [{ code: 'LAYOUT_INTENT_PARTIAL', itemIds: ['lamp'] }] : [],
  intentOutcome: { status, items: [{ itemId: 'chair', operation: 'closer', achievedM: 0.8 }, { itemId: 'lamp', operation: 'near', achievedM: 0.4 }] }, plan, ...extra,
}) as never;
const ready = () => useAiStore.setState({ phase: 'review', productsStatus: 'ready', review: { groups: [] } as never, previewScene: sceneOf({ chair: 1, lamp: 1, table: 0, sofa: 0 }) as never, previewValidation: { issues: [] } as never, previewError: null, suggestionUnsafe: false });
const startPending = () => submit.mockImplementation(() => { useAiStore.setState({ phase: 'pending' }); return true; });
const placed = () => useAiPanelStore.getState().replaceOutcomes[cardKey('c1')];
const op = () => buildInteractionContext(designId)?.operations.find((o) => o.id === 'c1');
const applyStub = () => vi.spyOn(useAiStore.getState(), 'applySelected').mockImplementation(() => { useAiStore.setState({ applied: { itemIds: ['chair', 'lamp'] } as never, proposal: null }); useEditorStore.setState({ scene: sceneOf({ chair: 1.8, lamp: 1.4, table: 0, sofa: 0 }) as never }); return { ok: true }; });
const decide = (accept: boolean) => act(async () => { useAiPanelStore.getState().decidePartial(cardKey('c1'), accept); });
async function mount(state: unknown) {
  await act(async () => root.render(<MemoryRouter initialEntries={[{ pathname: `/editor/${designId}`, state }]}><Harness /></MemoryRouter>));
}
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  resetInteractionLog();
  useAuthStore.setState({ principal: { id: 'u1', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, readOnly: false, scene: sceneOf({ chair: 1, lamp: 1, table: 0, sofa: 0 }) as never, aiPhase: 'idle', sheet: null, hoveredItemId: null, version: 4, dirty: false, past: [], future: [] });
  useAiPanelStore.setState({ view: 'home', intent: null, blockedPlacement: null, replaceOutcomes: {} });
  submit = vi.fn<() => boolean>().mockReturnValue(true);
  form = useAiStore.getState().form;
  vi.spyOn(useAiStore.getState(), 'submit').mockImplementation(submit);
  useAiStore.setState({ phase: 'idle', resume: null, resumeBlocked: false, error: null, request: null });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); useAiStore.setState({ form }); });

it('sends ONE plan request: plan + baseVersion, no targeted-move field, no validation/authority/scope/digest field', async () => {
  startPending();
  await mount({ chatPlacement: intent() });
  expect(submit).toHaveBeenCalledOnce();
  const f = useAiStore.getState().form;
  expect(f).toMatchObject({ mode: 'PLACE_ONLY', moveConsent: true, planProposal, pins: [] });
  expect(f.moveItemIds).toBeUndefined();
  const body = buildProposeBody({ requestKey: 'k', baseVersion: 4, scene: sceneOf({ chair: 1 }) as never, form: { ...f, userRequest: 'x', keepItemIds: ['y'], moveItemIds: ['z'], canonicalDestination: [{ kind: 'near' }], pins: [productId] } });
  expect(body).toMatchObject({ baseVersion: 4, mode: 'PLACE_ONLY', allowMoveManual: true, plan: planProposal });
  for (const key of ['moveItemIds', 'canonicalDestination', 'userRequest', 'keepItemIds', 'pinnedProductIds', 'destinationHint', 'extraConstraints', 'moveReferenceItemId', 'images']) expect(key in body).toBe(false);
  expect(Object.keys(body.plan!).sort()).toEqual(['actions', 'designId', 'designVersion', 'keepItemIds', 'unsupported', 'userRequest']);
  expect(JSON.stringify(body)).not.toMatch(/validation|authority|scope|digest|binding|ledger/i);
});
it('a plan with a smuggled field is never sent (the card is refused, nothing is requested)', async () => {
  startPending();
  await mount({ chatPlacement: intent({ planProposal: { ...planProposal, authority: [{ id: 'a1' }] } }) });
  expect(submit).not.toHaveBeenCalled();
});
it('satisfied: applied once as ONE undoable step, with both actions shown and recorded as one operation group', async () => {
  const apply = applyStub(); startPending();
  const before = useEditorStore.getState().scene;
  await mount({ chatPlacement: intent() });
  await act(async () => { useAiStore.setState({ proposal: proposalOf(report()) }); ready(); });
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith();
  expect(placed()).toMatchObject({ status: 'applied', plan: { outcome: 'satisfied', actions: [{ actionId: 'a1', movedM: 0.8, status: 'satisfied', effect: 'moved' }, { actionId: 'a2', movedM: 0.4 }] } });
  expect(op()).toMatchObject({ status: 'applied', targetIds: ['chair', 'lamp'], referenceIds: ['table', 'sofa'], afterPoses: { chair: { x: 1.8 }, lamp: { x: 1.4 } } });
  expect(operationGroupOf(cardKey('c1'))).toMatchObject([{ actionId: 'a1', targetId: 'chair', referenceIds: ['table'], kind: 'closer', achievedM: 0.8, afterPose: { x: 1.8 } }, { actionId: 'a2', targetId: 'lamp', referenceIds: ['sofa'], kind: 'near', achievedM: 0.4 }]);
  // one undo step: the editor's history step is recognised from the exact scenes
  const after = useEditorStore.getState().scene;
  useEditorStore.setState({ scene: before, past: [], future: [after!] });
  expect(op()?.status).toBe('undone');
});
it('partial: waits for approval of the exact preview; Approve applies once as one undo step', async () => {
  const apply = applyStub(); startPending();
  await mount({ chatPlacement: intent() });
  await act(async () => { useAiStore.setState({ proposal: proposalOf(report({ outcome: 'partial', applicable: false, requiresApproval: true }), 'partial') }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'preview', plan: { outcome: 'partial', requiresApproval: true } });
  expect(op()?.status).toBe('previewing');
  await decide(true); await decide(true);
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith(true);
  expect(placed()).toMatchObject({ status: 'applied' });
  expect(op()?.status).toBe('applied');
});
it('rejection keeps the saved scene and logs the operation as rejected', async () => {
  const apply = applyStub(); startPending();
  const sceneBefore = useEditorStore.getState().scene;
  await mount({ chatPlacement: intent() });
  await act(async () => { useAiStore.setState({ proposal: proposalOf(report({ outcome: 'partial', applicable: false, requiresApproval: true }), 'partial') }); ready(); });
  await decide(false);
  expect(apply).not.toHaveBeenCalled();
  expect(useEditorStore.getState().scene).toBe(sceneBefore);
  expect(op()?.status).toBe('rejected');
  expect(op()?.afterPoses).toBeUndefined();
});
it.each([
  ['unsafe', { outcome: 'unsafe', applicable: false, requiresApproval: false, refusal: { code: 'POST_PHYSICAL_SAFETY' } }, 'assistant.design.plan.reason.POST_PHYSICAL_SAFETY'],
  ['shadow', { outcome: 'rejected', applicable: false, requiresApproval: false, refusal: { code: 'PLAN_SHADOW' } }, 'assistant.design.plan.reason.PLAN_SHADOW'],
  ['infeasible', { outcome: 'infeasible', applicable: false, requiresApproval: false, refusal: { code: 'INFEASIBLE' } }, 'assistant.design.plan.outcome.infeasible'],
  ['unsupported', { outcome: 'unsupported', applicable: false, requiresApproval: false }, 'assistant.design.plan.outcome.unsupported'],
  ['unresolved', { outcome: 'unresolved', applicable: false, requiresApproval: false }, 'assistant.design.plan.outcome.unresolved'],
  ['partial without approval flag', { outcome: 'partial', applicable: false, requiresApproval: false }, 'assistant.design.plan.outcome.partial'],
  ['stale version', { baseVersion: 5 }, 'assistant.design.staleMoveCard'],
])('%s is never approvable: no apply, no preview, the card says why', async (_n, patch, reason) => {
  const apply = applyStub(); startPending();
  await mount({ chatPlacement: intent() });
  await act(async () => { useAiStore.setState({ proposal: proposalOf(report(patch), 'recovery_needed') }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed', reason });
  expect(placed()).toMatchObject({ plan: { actions: [{ actionId: 'a1' }, { actionId: 'a2' }] } });
  expect(op()?.status).toBe('rejected');
});
it('an answer without a plan report for a plan request is refused', async () => {
  const apply = applyStub(); startPending();
  await mount({ chatPlacement: intent() });
  await act(async () => { useAiStore.setState({ proposal: { warnings: [], intentOutcome: { status: 'satisfied', items: [] } } as never }); ready(); });
  expect(apply).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed' });
});
it.each([{ version: 5 }, { dirty: true }])('a stale card (%o) is refused before anything is sent', async (change) => {
  startPending(); useEditorStore.setState(change);
  await mount({ chatPlacement: intent() });
  expect(submit).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.staleMoveCard' });
  expect(op()?.status).toBe('rejected');
});
it('a card whose plan was made for another design version is stale', async () => {
  startPending();
  await mount({ chatPlacement: intent({ planProposal: { ...planProposal, designVersion: 3 } }) });
  expect(submit).not.toHaveBeenCalled();
  expect(placed()).toMatchObject({ status: 'failed', reason: 'assistant.design.staleMoveCard' });
});
it.each([['SCENE_STALE', 'assistant.design.staleMoveCard'], ['VERSION_CONFLICT', 'assistant.design.staleMoveCard'], ['PLAN_STALE', 'assistant.design.staleMoveCard'], ['PLAN_EXECUTOR_DISABLED', 'assistant.design.plan.error.PLAN_EXECUTOR_DISABLED'], ['PLAN_VETO', 'assistant.design.plan.error.PLAN_VETO']])('server error %s tells the right reason', async (code, reason) => {
  startPending();
  await mount({ chatPlacement: intent() });
  act(() => useAiStore.setState({ phase: 'error', error: { klass: { kind: 'definitive', code, status: 409, action: 'edit' }, error: null } }));
  expect(placed()).toMatchObject({ status: 'failed', reason });
});
const lookup = (json: unknown, key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], json);
it('every plan reason / outcome / error string exists in Turkish and English', () => {
  const keys = [
    ...['GENERIC', 'STALE_REVISION', 'STALE', 'CONTRADICTORY_ACTIONS', 'UNSUPPORTED_OPERATION', 'UNRESOLVED_ACTION', 'AMBIGUOUS_REFERENCE', 'MISSING_REFERENCE', 'BINDING', 'POLICY', 'INVALID_BUDGET', 'UNSAFE_BASELINE', 'POST_SAVE_GATE', 'POST_PHYSICAL_SAFETY', 'POST_PRODUCT_RULES', 'POST_LEDGER', 'PLAN_SHADOW', 'INVALID_PLAN', 'DUPLICATE_ID'].map((c) => planReasonKey({ outcome: 'rejected', refusal: { code: c } })),
    ...['partial', 'infeasible', 'not_found', 'budget_exhausted', 'unsupported', 'contradictory', 'unresolved', 'stale', 'rejected', 'unsafe'].map((o) => planReasonKey({ outcome: o })),
    ...['NOT_FOUND', 'BUDGET_EXHAUSTED', 'INFEASIBLE', 'UNSAFE'].map((c) => planReasonKey({ outcome: 'x', refusal: { code: c } })),
    ...['PLAN_EXECUTOR_DISABLED', 'PLAN_VETO', 'PLAN_INVALID', 'PLAN_ITEM_UNKNOWN', 'PLAN_DESIGN_MISMATCH', 'PLAN_FIELD_FORBIDDEN', 'PLAN_EXCLUSIVE', 'PLAN_NEEDS_MOVE_CONSENT'].map((c) => planErrorKey(c)!),
    ...['partialAsk', 'placed', 'requirements', 'unsupported', 'moved', 'unchanged', 'mode.move', 'mode.achieve', 'mode.maintain', 'status.satisfied', 'status.unmet', 'clause.closer', 'clause.farther', 'clause.near', 'clause.between', 'clause.distance', 'clause.displacement', 'clause.other'].map((k) => `assistant.design.plan.${k}`),
  ];
  for (const key of keys) { expect(typeof lookup(trJson, key), `tr ${key}`).toBe('string'); expect(typeof lookup(enJson, key), `en ${key}`).toBe('string'); }
});
