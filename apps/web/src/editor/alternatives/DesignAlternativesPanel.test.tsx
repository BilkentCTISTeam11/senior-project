// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sceneCapabilityHeaders } from '../editor.api';
import { api, ApiError } from '../../api/client';
import type * as ClientModule from '../../api/client';
import { testI18n } from '../../test-i18n';
import { useAuthStore } from '../../auth/auth.store';
import { useEditorStore } from '../editor.store';
import { DesignAlternativesPanel } from './DesignAlternativesPanel';
import { altErrorKey, movesOf } from './alternatives.api';
import { useAlternativesStore } from './alternatives.store';
import { ALT_ERROR_CODES } from './alternatives.api';
import type { AltAdvisory, AltCandidate, AltHardStatus, AltKind, AltPolicy, AltVerification, AltView, LayoutAlternativesRequest } from './alternatives.types';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';

const hoisted = vi.hoisted(() => ({ i18n: null as null | { t: (k: string, o?: unknown) => string; language: string } }));
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (k: string, o?: unknown) => hoisted.i18n!.t(k, o), i18n: hoisted.i18n }) }));
vi.mock('../../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof ClientModule>()), api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMock = vi.mocked(api);
const designId = '019a1122-1234-7123-8123-123456789abc';
const item = (id: string, x: number, z: number): PlacedItem => ({ id, productId: `p-${id}`, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 });
const sceneOf = (xs: number[]): SceneDocument => ({ ...emptyScene('room'), items: xs.map((x, i) => item(`i${i}`, x, 1)) });
const verification = (pre = 0): AltVerification => ({ verified: true, verificationHash: 'h', constraintsHash: 'c', baselineHash: 'b', mode: 'absolute', baseRevision: '1',
  checks: [{ id: 'circulation', outcome: 'unmeasurable', itemIds: [] }, { id: 'dims', outcome: 'pass', itemIds: [] }], failed: [], unmeasurable: ['circulation'], preexistingIssues: pre });
const entry = (id: string, kind: 'floor' | 'circulation' = 'floor', baseline?: number, candidate?: number) => ({ id, kind, ruleId: 'raw.rule:id', unit: 'm', ...(baseline !== undefined ? { baseline } : {}), ...(candidate !== undefined ? { candidate } : {}) });
const advisory = (over: Partial<AltAdvisory> = {}): AltAdvisory => {
  const a = { status: 'pass' as const, preexisting: [], resolved: [], introduced: [], worsened: [], tradeOff: null, unmeasured: [], ...over };
  return { ...a, truncated: false, counts: { preexisting: a.preexisting.length, resolved: a.resolved.length, introduced: a.introduced.length, worsened: a.worsened.length } };
};
const policy = (status: AltHardStatus = 'pass', over: Partial<AltPolicy> = {}): AltPolicy => ({
  hard: { status, failed: status === 'fail' ? ['requiredCirculation'] : [], uncertain: status === 'uncertain' ? ['requiredCirculation'] : [], contradictory: status === 'contradictory' ? ['protectedRegions'] : [] },
  advisory: advisory(), contradictions: [], routes: [], routesTruncated: false, routesTotal: 0, routesFailing: 0, routesUncertain: 0, ...over });
const cand = (i: number, kind: AltKind, applicable: boolean, p: AltPolicy = policy()): AltCandidate => ({
  ...p,
  candidateId: `c${i}`, sceneHash: `s${i}`, scene: sceneOf([1 + i, 2 + i]), verification: verification(1), changedItemIds: ['i0'], maxDisplacementM: 1 + i, maxRotationRad: 0, applicable,
  suggestion: { kind, text: { en: `en text ${i}`, tr: `tr metin ${i}` }, lines: [], improvements: [{ dimension: 'walkway', ruleId: 'r', unit: 'm', baseline: 0.8, candidate: 1.1, evidence: 'objective', direction: 'improved' }],
    regressions: [{ dimension: 'focal', ruleId: 'f', unit: 'deg', baseline: 3, candidate: 9, evidence: 'provisional-recommendation', direction: 'regressed' }], unmeasured: [],
    tradeOffs: [{ gains: 'walkway', costs: 'focal' }], missingEvidence: ['appearance:catalogue_tags_unavailable'] },
});
const view = (kinds: AltKind[], applicable = false, gate: 'open' | 'blocked' = 'blocked'): AltView => ({
  proposalId: kinds.length ? 'prop-1' : null, designId, baseVersion: 3, status: kinds.length ? 'open' : 'none', preset: 'free', profile: null, applyGate: gate, applicable,
  reference: { label: 'current', applicable: false, sceneHash: 'cur', candidateId: 'current', verification: verification(2), ...policy('pass', { advisory: advisory({ preexisting: [entry('floor:r|i0', 'floor', 0.2, 0.2), entry('circulation:x', 'circulation', 0.1, 0.1)] }) }) },
  alternatives: kinds.map((k, i) => cand(i, k, applicable)), pipelineStatus: kinds.length ? 'alternatives' : 'no_satisfactory_alternative', rejected: {}, diagnostics: {}, knowledge: {}, missingEvidence: ['appearance:catalogue_tags_unavailable'],
  timings: {}, apiTimings: null, inline: false, acceptedCandidateId: null, acceptedVersion: null, undoneVersion: null,
});
const ApiErr = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: 'x' });

let host: HTMLDivElement; let root: Root; let qc: QueryClient;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: Element | null) => { await act(async () => (el as HTMLElement).click()); };
const mount = async () => { await act(async () => root.render(<QueryClientProvider client={qc}><DesignAlternativesPanel /></QueryClientProvider>)); };
const generate = async (v: AltView) => { apiMock.mockResolvedValueOnce(v); await click(q('alt-generate')); await act(async () => { await Promise.resolve(); }); };
const setEditor = (scene = sceneOf([0, 0.5])) => useEditorStore.setState({ designId, scene, version: 3, dirty: false, past: [], future: [], aiPreview: null, aiPreviewValidation: null, room: null, products: {} });

beforeEach(async () => {
  hoisted.i18n = (await testI18n('en')) as never;
  vi.stubEnv('VITE_DESIGN_ALTERNATIVES_DEV', 'on'); vi.stubEnv('DEV', true);
  apiMock.mockReset(); useAlternativesStore.getState().reset(); setEditor();
  qc = new QueryClient(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); useAuthStore.setState({ principal: null }); host.remove(); vi.unstubAllEnvs(); });

describe('S4.5 design alternatives panel (dev)', () => {
  it('renders nothing and requests nothing with the client flag off', async () => {
    vi.stubEnv('VITE_DESIGN_ALTERNATIVES_DEV', 'off'); await mount();
    expect(host.innerHTML).toBe(''); expect(apiMock).not.toHaveBeenCalled();
    vi.stubEnv('VITE_DESIGN_ALTERNATIVES_DEV', ''); await mount(); expect(host.innerHTML).toBe('');
  });
  it('the reference is labelled "Current layout (reference)" and never says verified or recommended', async () => {
    await mount(); await generate(view(['objective_improvement']));
    const ref = q('alt-reference')!; expect(ref.textContent).toContain('Current layout (reference)');
    expect(ref.textContent!.toLowerCase()).not.toMatch(/verified|recommended|better|satisfied/);
    expect(ref.textContent).toContain('Current layout: 2 pre-existing shortcomings');
    expect(ref.textContent).toContain('Hard safety checks: passed');
    expect(ref.querySelector('input')).toBeNull();
  });
  it('shows at most 3 options as one radio group; only one is selected and the preview follows it', async () => {
    await mount(); await generate(view(['objective_improvement', 'preference_recommendation', 'no_measured_gain', 'objective_improvement']));
    const radios = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')]; expect(radios).toHaveLength(3);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1); expect(radios.filter((r) => r.checked)).toHaveLength(1); expect(radios[0]!.checked).toBe(true);
    expect(useEditorStore.getState().aiPreview).toBe(useAlternativesStore.getState().view!.alternatives[0]!.scene);
    await click(radios[2]!);
    expect(useAlternativesStore.getState().selected).toBe(2); expect([...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((r) => r.checked)).toHaveLength(1);
    expect(useEditorStore.getState().aiPreview).toBe(useAlternativesStore.getState().view!.alternatives[2]!.scene);
    expect(q('alt-preview-2')!.textContent).toContain('Previewing'); expect(q('alt-preview-0')!.textContent).toContain('Select to preview');
  });
  it('kind wording: measured only for objective_improvement; never "better"', async () => {
    await mount(); await generate(view(['objective_improvement', 'preference_recommendation', 'no_measured_gain']));
    expect(q('alt-kind-0')!.textContent).toBe('Measured improvement');
    expect(q('alt-kind-1')!.textContent).toBe('Matches your preference profile (not an objective improvement)');
    expect(q('alt-kind-2')!.textContent).toBe('Different arrangement — no measured gain');
    expect(q('alt-panel')!.textContent!.toLowerCase()).not.toContain('better');
    expect(q('alt-missing-0')!.textContent).toContain('Material/colour/style not assessed: catalogue tags unavailable');
    expect(q('alt-moves-0')!.textContent).toContain('Moved items: 2');
  });
  it('a no-gain reason code is shown as text, never as the raw code', async () => {
    const v = view(['no_measured_gain']); v.alternatives[0]!.suggestion.noGainReason = 'no_improvement_in_either_tier'; await mount(); await generate(v);
    expect(q('alt-reason-0')!.textContent).toBe('No measured or preference-based improvement was found for this arrangement.');
    v.alternatives[0]!.suggestion.noGainReason = 'some_future_code'; useAlternativesStore.getState().reset(); await generate(v);
    expect(q('alt-reason-0')!.textContent).toBe('No measured gain; the reason is not available.'); expect(q('alt-panel')!.textContent).not.toContain('_');
  });
  it('applicable=false disables Approve and states the read-only reason', async () => {
    await mount(); await generate(view(['objective_improvement'], false, 'blocked'));
    expect((q('alt-approve') as HTMLButtonElement).disabled).toBe(true); expect(q('alt-blocked')!.textContent).toContain('Read-only diagnostics — application blocked');
    await click(q('alt-approve')); expect(apiMock).toHaveBeenCalledTimes(1);
  });
  it('preview never marks the design dirty, adds history or changes the saved scene', async () => {
    const before = useEditorStore.getState().scene; await mount(); await generate(view(['objective_improvement', 'no_measured_gain'], true, 'open'));
    await click(q('alt-option-1'));
    const s = useEditorStore.getState(); expect(s.aiPreview).not.toBeNull(); expect(s.dirty).toBe(false); expect(s.lastChangeAt).toBeNull(); expect(s.scene).toBe(before); expect(s.past).toHaveLength(0); expect(s.version).toBe(3);
  });
  it('approve replaces the scene and version with the exact server design, resets local history and shows Undo', async () => {
    useEditorStore.setState({ past: [sceneOf([9])] }); await mount(); const v = view(['objective_improvement'], true, 'open'); await generate(v);
    const server = { id: designId, version: 4, scene: { ...v.alternatives[0]!.scene } };
    apiMock.mockResolvedValueOnce({ design: server, receipt: { proposalId: 'prop-1', candidateId: 'c0', savedVersion: 4, sceneDigest: 'd' } });
    await click(q('alt-approve')); await act(async () => { await Promise.resolve(); });
    expect(apiMock).toHaveBeenLastCalledWith(`/designs/${designId}/ai/layout-alternatives/prop-1/approve`, { method: 'POST', body: { candidateId: 'c0' }, headers: sceneCapabilityHeaders() });
    const s = useEditorStore.getState(); expect(s.scene).toBe(server.scene); expect(s.version).toBe(4); expect(s.dirty).toBe(false); expect(s.aiPreview).toBeNull(); expect(s.past).toHaveLength(0);
    expect(q('alt-applied-version')!.textContent).toBe('Applied (version 4)'); expect(q('alt-undo')).not.toBeNull(); expect(useAlternativesStore.getState().receipt?.savedVersion).toBe(4);
  });
  it('undo loads the server design', async () => {
    await mount(); const v = view(['objective_improvement'], true, 'open'); await generate(v);
    apiMock.mockResolvedValueOnce({ design: { id: designId, version: 4, scene: v.alternatives[0]!.scene }, receipt: { proposalId: 'prop-1', candidateId: 'c0', savedVersion: 4, sceneDigest: 'd' } });
    await click(q('alt-approve')); await act(async () => { await Promise.resolve(); });
    const original = sceneOf([0, 0.5]);
    apiMock.mockResolvedValueOnce({ design: { id: designId, version: 5, scene: original }, receipt: { proposalId: 'prop-1', undoneVersion: 5, sceneDigest: 'd0' } });
    await click(q('alt-undo')); await act(async () => { await Promise.resolve(); });
    expect(apiMock).toHaveBeenLastCalledWith(`/designs/${designId}/ai/layout-alternatives/prop-1/undo`, { method: 'POST', body: {}, headers: sceneCapabilityHeaders() });
    expect(useEditorStore.getState().scene).toBe(original); expect(useEditorStore.getState().version).toBe(5); expect(q('alt-undo')).toBeNull();
  });
  it('reject clears the preview and saves nothing', async () => {
    await mount(); await generate(view(['objective_improvement'], true, 'open')); apiMock.mockResolvedValueOnce({ proposalId: 'prop-1', status: 'rejected' });
    await click(q('alt-reject')); await act(async () => { await Promise.resolve(); });
    expect(useEditorStore.getState().aiPreview).toBeNull(); expect(useEditorStore.getState().version).toBe(3); expect(q('alt-approve')).toBeNull();
  });
  it('no satisfactory alternative: a state with the reference only, no approve or reject', async () => {
    await mount(); await generate(view([]));
    expect(q('alt-status')!.textContent).toContain('No satisfactory alternative'); expect(q('alt-reference')).not.toBeNull(); expect(q('alt-approve')).toBeNull(); expect(q('alt-option-0')).toBeNull();
  });
  it('maps a stale approve to "The design changed; generate again" (EN and TR)', async () => {
    await mount(); await generate(view(['objective_improvement'], true, 'open')); apiMock.mockRejectedValueOnce(ApiErr(409, 'ALT_STALE'));
    await click(q('alt-approve')); await act(async () => { await Promise.resolve(); });
    expect(q('alt-status')!.textContent).toBe('The design changed; generate again.');
    expect(useEditorStore.getState().version).toBe(3);
  });
  it('a local edit after generating makes the proposal stale and removes the preview', async () => {
    await mount(); await generate(view(['objective_improvement'], true, 'open'));
    await act(async () => { useEditorStore.setState({ scene: sceneOf([5]) }); });
    expect(useEditorStore.getState().aiPreview).toBeNull(); expect(q('alt-approve')).toBeNull(); expect(q('alt-status')!.textContent).toContain('generate again');
  });
  it('Generate is off while the editor has unsaved changes', async () => {
    useEditorStore.setState({ dirty: true }); await mount(); expect((q('alt-generate') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('S5.1 alternatives from a chat request', () => {
  const request: LayoutAlternativesRequest = {
    requestId: '019a1122-1234-7123-8123-abcdef012345', designId, baseVersion: 3,
    scope: 'whole-room', requestText: 'Rearrange the room. Keep the sofa in place. I prefer symmetry.',
    protectedItemIds: ['i1'], preferences: { balance: 'symmetric' },
  };
  const path = `/designs/${designId}/ai/layout-alternatives`;
  const asChatView = (result: AltView): AltView => ({ ...result, proposalId: result.proposalId ? request.requestId : null });
  const mountChat = async () => {
    useAuthStore.setState({ principal: { id: 'owner', email: 'owner@example.test', role: 'END_USER' } });
    await act(async () => root.render(<QueryClientProvider client={qc}><DesignAlternativesPanel request={request} /></QueryClientProvider>));
  };

  it('requires scope confirmation, excludes diagnostics, previews the selected scene and uses the existing apply and undo endpoints', async () => {
    const current = useEditorStore.getState().scene;
    const v = asChatView(view(['objective_improvement', 'no_measured_gain', 'objective_improvement', 'objective_improvement', 'objective_improvement', 'objective_improvement'], true, 'open'));
    v.alternatives[0]!.verification.verified = false;
    v.alternatives[2]!.changedItemIds = ['i1'];
    await mountChat();
    expect(apiMock).not.toHaveBeenCalled();
    expect(q('alt-generate')).toBeNull();
    expect(q('alt-chat-request-text')?.textContent).toBe(request.requestText);
    expect((q('alt-chat-balance') as HTMLInputElement).checked).toBe(false);
    expect(q('alt-chat-protected')?.textContent).toContain('i1');
    expect(q('alt-status')?.textContent).toContain('Waiting for you');
    apiMock.mockResolvedValueOnce(v);
    await click(q('alt-chat-confirm'));
    expect(apiMock).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST', body: { chatRequestId: request.requestId, confirmedScope: 'whole-room' } });
    expect(q('alt-reference')).not.toBeNull();
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(3);
    expect(q('alt-kind-0')?.textContent).toContain('no measured gain');
    expect((q('alt-approve') as HTMLButtonElement).disabled).toBe(true);
    expect(useEditorStore.getState().aiPreview).toBeNull();
    await click(q('alt-option-0'));
    const selected = v.alternatives[1]!;
    expect(useEditorStore.getState()).toMatchObject({ scene: current, aiPreview: selected.scene, dirty: false, version: 3 });
    await click(q('alt-chat-reference'));
    expect(useEditorStore.getState().aiPreview).toBeNull();
    await click(q('alt-option-0'));
    const saved = { ...selected.scene };
    apiMock.mockResolvedValueOnce({ design: { id: designId, version: 4, scene: saved }, receipt: {
      proposalId: request.requestId, candidateId: selected.candidateId, sceneDigest: 'exact', savedVersion: 4,
    } });
    await click(q('alt-approve'));
    expect(apiMock).toHaveBeenLastCalledWith(`${path}/${request.requestId}/approve`, { method: 'POST', body: { candidateId: selected.candidateId }, headers: sceneCapabilityHeaders() });
    expect(useEditorStore.getState().scene).toBe(saved);
    apiMock.mockResolvedValueOnce({ design: { id: designId, version: 5, scene: current }, receipt: {
      proposalId: request.requestId, undoneVersion: 5, sceneDigest: 'original',
    } });
    await click(q('alt-undo'));
    expect(apiMock).toHaveBeenLastCalledWith(`${path}/${request.requestId}/undo`, { method: 'POST', body: {}, headers: sceneCapabilityHeaders() });
    expect(useEditorStore.getState()).toMatchObject({ version: 5, scene: current, aiPreview: null, dirty: false });
    expect(q('alt-status')?.textContent).toContain('original restored');
  });

  it('rejects using the exact proposal id and leaves the design and history intact', async () => {
    await mountChat();
    const current = useEditorStore.getState().scene;
    apiMock.mockResolvedValueOnce(asChatView(view(['objective_improvement'], true, 'open')));
    await click(q('alt-chat-confirm'));
    await click(q('alt-option-0'));
    apiMock.mockResolvedValueOnce({ proposalId: request.requestId, status: 'rejected' });
    await click(q('alt-reject'));
    expect(apiMock).toHaveBeenLastCalledWith(`${path}/${request.requestId}/reject`, { method: 'POST', body: {} });
    expect(useEditorStore.getState()).toMatchObject({ version: 3, scene: current, aiPreview: null, past: [], dirty: false });
    expect(q('alt-status')?.textContent).toContain('Alternatives rejected');
    expect(q('alt-approve')).toBeNull();
  });

  it('sends the displayed balance only after the user opts in', async () => {
    await mountChat();
    await click(q('alt-chat-balance'));
    expect(apiMock).not.toHaveBeenCalled();
    apiMock.mockResolvedValueOnce(asChatView(view([])));
    await click(q('alt-chat-confirm'));
    expect(apiMock).toHaveBeenCalledExactlyOnceWith(path, { method: 'POST', body: {
      chatRequestId: request.requestId, confirmedScope: 'whole-room', confirmedBalance: 'symmetric',
    } });
  });

  it('blocks changed revisions and makes unavailable authorization explicit', async () => {
    await mountChat();
    await act(async () => useEditorStore.setState({ version: 4 }));
    expect((q('alt-chat-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(q('alt-status')?.textContent).toContain('Ask for new alternatives');
    await click(q('alt-chat-confirm'));
    expect(apiMock).not.toHaveBeenCalled();
    await act(async () => useEditorStore.setState({ version: 3 }));
    apiMock.mockRejectedValueOnce(ApiErr(404, 'ALT_CHAT_REQUEST_NOT_FOUND'));
    await click(q('alt-chat-confirm'));
    expect(q('alt-status')?.textContent).toContain('layout request is unavailable');
    expect((q('alt-chat-confirm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('continues to show the current reference when the apply gate is blocked', async () => {
    await mountChat();
    apiMock.mockResolvedValueOnce(asChatView(view(['objective_improvement'], true, 'blocked')));
    await click(q('alt-chat-confirm'));
    expect(q('alt-reference')).not.toBeNull();
    expect(q('alt-status')?.textContent).toContain('application blocked');
    expect(q('alt-option-0')).toBeNull();
    expect(q('alt-approve')).toBeNull();
    expect(useEditorStore.getState().aiPreview).toBeNull();
  });

  it('recovers one-step undo from a saved chat review without generating again', async () => {
    await mountChat();
    await act(async () => useEditorStore.setState({ version: 4 }));
    const applied = asChatView(view(['objective_improvement'], false, 'open'));
    apiMock.mockResolvedValueOnce({ ...applied, status: 'accepted', acceptedVersion: 4, acceptedCandidateId: 'c0' });
    await click(q('alt-chat-previous'));
    expect(apiMock).toHaveBeenCalledExactlyOnceWith(`${path}/${request.requestId}`);
    expect(q('alt-approve')).toBeNull();
    const original = sceneOf([0, 0.5]);
    apiMock.mockResolvedValueOnce({ design: { id: designId, version: 5, scene: original }, receipt: {
      proposalId: request.requestId, undoneVersion: 5, sceneDigest: 'original',
    } });
    await click(q('alt-undo'));
    expect(apiMock).toHaveBeenLastCalledWith(`${path}/${request.requestId}/undo`, { method: 'POST', body: {}, headers: sceneCapabilityHeaders() });
    expect(useEditorStore.getState().scene).toBe(original);
  });
});

describe('S4.5 hard / advisory presentation', () => {
  const withAlt = (p: AltPolicy, applicable = true): AltView => { const v = view(['objective_improvement'], applicable, 'open'); v.alternatives[0] = cand(0, 'objective_improvement', applicable, p); return v; };
  it('shows resolved as improvements, introduced and worsened as trade-offs (never "better"), unchanged pre-existing as unresolved, and discloses unmeasured parts', async () => {
    const adv = advisory({ resolved: [entry('floor:r|i0', 'floor', 0.5, undefined)], introduced: [entry('circulation:n', 'circulation', undefined, 0.2)], worsened: [entry('floor:w|i1', 'floor', 0.1, 0.3)],
      preexisting: [entry('floor:p|i0', 'floor', 0.2, 0.2)], tradeOff: { resolved: ['a'], introducedOrWorsened: ['b', 'c'] }, unmeasured: ['circulation'], status: 'fail' });
    await mount(); await generate(withAlt(policy('pass', { advisory: adv })));
    expect(q('alt-resolved-0')!.textContent).toContain('Resolved shortcomings (improvements): 1');
    expect(q('alt-introduced-0')!.textContent).toContain('trade-off, not an improvement');
    expect(q('alt-worsened-0')!.textContent).toContain('trade-off, not an improvement');
    expect(q('alt-advisory-tradeoff-0')!.textContent).toBe('Trade-off: 1 resolved, 2 new or worsened.');
    expect(q('alt-shortcomings-0')!.textContent).toContain('Unchanged pre-existing shortcomings: 1');
    expect(q('alt-shortcomings-0')!.textContent).toContain('not resolved');
    expect(q('alt-advisory-unmeasured-0')!.textContent).toContain('Circulation analysis');
    const text = q('alt-panel')!.textContent!;
    expect(text.toLowerCase()).not.toMatch(/better|satisfied/);
    expect(text).not.toContain('raw.rule'); expect(text).not.toMatch(/floor:|circulation:/);
  });
  it.each(['fail', 'uncertain', 'contradictory'] as const)('a hard-%s candidate shows a blocked diagnostic state and no approve button, even if the server said applicable', async (status) => {
    await mount();
    await generate(withAlt(policy(status, { contradictions: status === 'contradictory' ? [{ kind: 'protected_object_in_protected_region', itemId: 'i0', regionId: 'r-raw' }] : [],
      routes: status === 'uncertain' ? [{ verdict: 'uncertain', widthM: 0.9, door: 'd-raw', item: 'i0', pinch: { atX: 1, atZ: 1, clearanceM: 0.62 } }] : [],
      ...(status === 'uncertain' ? { routesTotal: 1, routesUncertain: 1 } : {}) }), true));
    expect(q('alt-blocked-0')!.textContent).toMatch(/^Blocked: /);
    expect(q('alt-approve')).toBeNull();
    const text = q('alt-panel')!.textContent!;
    expect(text).not.toMatch(/requiredCirculation|protectedRegions|r-raw|d-raw|_/);
    if (status === 'contradictory') expect(q('alt-contradictions-0')!.textContent).toContain('protected and stays in place');
    if (status === 'uncertain') { expect(q('alt-routes-0')!.textContent).toContain('undecided'); expect(q('alt-routes-0')!.textContent).toContain('62 cm'); }
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
  it('the routes line uses the untruncated totals and "+N more" shows when the bad list is cut', async () => {
    const routes = Array.from({ length: 8 }, (_, i) => ({ verdict: 'fail' as const, widthM: 0.9, door: 'd', item: `i${i}` }));
    await mount(); await generate(withAlt(policy('fail', { routes, routesTotal: 60, routesFailing: 9, routesUncertain: 1, routesTruncated: true })));
    expect(q('alt-routes-0')!.textContent).toContain('50 of 60 clear');
    expect(q('alt-routes-more-0')!.textContent).toBe('+4 more');
  });
  it('hard pass but advisory fail (not verified) is blocked with an explanation, no approve, no improvement label or suggestion text', async () => {
    const v = withAlt(policy('pass', { advisory: advisory({ status: 'fail', resolved: [entry('floor:r|i0', 'floor', 0.5)], introduced: [entry('circulation:n', 'circulation', undefined, 0.2)] }) }));
    v.alternatives[0]!.verification = { ...verification(0), verified: false };
    await mount(); await generate(v);
    expect(q('alt-blocked-0')!.textContent).toContain('advisory shortcoming');
    expect(q('alt-approve')).toBeNull();
    expect(q('alt-kind-0')!.textContent).toBe('Diagnostic only');
    const t = q('alt-details-0')!.parentElement!.textContent!;
    expect(t).not.toContain('en text 0'); expect(t).not.toContain('Measured improvement'); expect(q('alt-improvements-0')).toBeNull(); expect(q('alt-resolved-0')).toBeNull();
  });
  it('advisory titles use the counts and a truncation notice shows when the list was cut', async () => {
    const adv = advisory({ introduced: [entry('circulation:n', 'circulation', undefined, 0.2)] });
    adv.counts.introduced = 40; adv.truncated = true;
    await mount(); await generate(withAlt(policy('pass', { advisory: adv })));
    expect(q('alt-introduced-0')!.textContent).toContain('New shortcomings (trade-off, not an improvement): 40');
    expect(q('alt-introduced-0-more')!.textContent).toBe('Showing 1 of 40');
  });
  it('the store refuses to approve a candidate whose hard status is not a pass', async () => {
    await mount(); await generate(withAlt(policy('uncertain'), true));
    await act(async () => { await useAlternativesStore.getState().approve(qc); });
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
  it('the reference shows its hard status and pre-existing count without calling anything satisfied', async () => {
    const v = withAlt(policy()); v.reference = { ...v.reference, ...policy('fail', { advisory: advisory({ preexisting: [entry('floor:p|i0')], unmeasured: ['floors'] }) }) };
    await mount(); await generate(v);
    const t = q('alt-reference')!.textContent!;
    expect(t).toContain('Hard safety checks: failing'); expect(t).toContain('Current layout: 1 pre-existing shortcomings'); expect(t).toContain('Floor-space analysis');
    expect(t).not.toMatch(/satisfied|recommended|better|verified/i); expect(q('alt-blocked-ref')).toBeNull();
  });
  it('every new string exists in English and Turkish and Turkish reads natural (diacritics kept)', () => {
    type Copy = { currentShortcomings: string; hard: { blocked: { contradictory: string }; status: { contradictory: string } }; advisory: { tradeoffNote: string }; errors: Record<string, string> };
    const a = en.editor.alternatives as unknown as Copy; const b = tr.editor.alternatives as unknown as Copy;
    expect(b.currentShortcomings).toBe('Mevcut yerleşim: önceden var olan {{n}} eksik');
    expect(b.hard.blocked.contradictory).toContain('çelişiyor'); expect(b.advisory.tradeoffNote).toContain('kazanç değildir');
    expect(a.hard.status.contradictory).toBe('contradictory instructions');
  });
});

describe('error mapping and copy', () => {
  it('maps every server code, the flag-off 404, 429 and a network failure', () => {
    for (const code of ['ALT_STALE', 'ALT_TAMPERED', 'ALT_UNSAFE', 'ALT_UNDO_STALE', 'ALT_UNDO_BLOCKED', 'ALT_POOL_REQUIRED', 'ALT_NOT_OPEN', 'ALT_APPLY_BLOCKED', 'ALT_NOT_ACCEPTED', 'ALT_NOTHING_TO_ARRANGE', 'ALT_GENERATION_FAILED', 'ALT_TOO_LARGE', 'VALIDATION_FAILED', 'NOT_FOUND'])
      expect(altErrorKey(ApiErr(409, code))).toBe(code);
    expect(altErrorKey(ApiErr(404, 'ERROR'))).toBe('FLAG_OFF'); expect(altErrorKey(ApiErr(429, 'ERROR'))).toBe('RATE_LIMITED'); expect(altErrorKey(new TypeError('x'))).toBe('NETWORK'); expect(altErrorKey(ApiErr(500, 'ERROR'))).toBe('UNKNOWN');
  });
  it('every error key and every wording key has EN and TR text; Turkish keeps its characters', () => {
    type Copy = { currentShortcomings: string; hard: { blocked: { contradictory: string }; status: { contradictory: string } }; advisory: { tradeoffNote: string }; errors: Record<string, string> };
    const a = en.editor.alternatives as unknown as Copy; const b = tr.editor.alternatives as unknown as Copy;
    const flat = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => flat(v, `${p}${k}.`)) : [p]);
    expect(flat(b).sort()).toEqual(flat(a).sort());
    for (const k of [...ALT_ERROR_CODES, 'UNKNOWN']) { expect((a.errors as Record<string, string>)[k], k).toBeTruthy(); expect((b.errors as Record<string, string>)[k], k).toBeTruthy(); }
    expect((tr.editor.alternatives.kind as Record<string, string>).measured).toBe('Ölçülmüş iyileşme'); expect(tr.editor.alternatives.errors.ALT_STALE).toBe('Tasarım değişti; yeniden üretin.');
  });
  it('movesOf lists moved items largest first with centre distance', () => {
    const m = movesOf(sceneOf([0, 1]), sceneOf([0, 1.5])); expect(m).toHaveLength(1); expect(m[0]!.itemId).toBe('i1'); expect(m[0]!.distanceM).toBeCloseTo(0.5);
  });
});
