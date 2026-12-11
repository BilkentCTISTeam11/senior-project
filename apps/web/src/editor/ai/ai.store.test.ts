// @vitest-environment jsdom
import { candidateIdOf } from '@keyif/scene-engine';
import phase4 from './__fixtures__/proposal.phase4.json';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../../api/client';
import type * as ClientModule from '../../api/client';
import type * as EditorApiModule from '../editor.api';
import { meQueryKey, type Me } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { ALL_SELECTED } from './ai.types';
import {
  AUTO_OFFSETS_MS, bindAiQueryClient, budgetFreeAt, CLIENT_TIMEOUT_MS, PRODUCTS_TIMEOUT_MS, resetAiStoreForTests, SEND_BUDGET, useAiStore,
} from './ai.store';
import { purgeAllResume, purgeForeignResume, readResume, resumeStorageKey, RESUME_PREFIX, RESUME_TTL_MS, writeResume } from './aiResume';
import { fixture, itemIdOf, loadFixture, otherProductOf, slotIdOf, unitPriceOf } from './aiTestKit';

vi.mock('../../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof ClientModule>()), api: vi.fn() }));
vi.mock('../editor.api', async (importOriginal) => ({ ...(await importOriginal<typeof EditorApiModule>()), fetchProductsBatch: vi.fn() }));

const apiMock = vi.mocked(api);
const ai = () => useAiStore.getState();
const editor = () => useEditorStore.getState();
const err = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'x', details });
const proposalJson = (patch: Record<string, unknown> = {}) => ({ ...structuredClone(fixture.response), ...patch });
const proposeCalls = () => apiMock.mock.calls.filter(([path]) => String(path).endsWith('/ai/propose'));
const proposeBodies = () => proposeCalls().map(([, options]) => (options as { body: { requestKey: string } }).body);
const settle = () => vi.advanceTimersByTimeAsync(0);
/** S3.1: the versioned save that contains the editor's current scene succeeded (what EditorPage does after the PUT): returns the saved version. */
const saveApplied = () => { const s = editor(); s.markSaved(s.version + 1, s.scene!, { scene: s.scene!, name: s.name }); return s.version + 1; };
const acceptCalls = () => apiMock.mock.calls.filter(([path]) => String(path).endsWith('/accept'));

it('S1.2.1: the between pair is per request too: any other form edit drops it', () => {
  ai().setForm({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['a'], moveReferenceItemIds: ['b', 'c'] });
  expect(ai().form.moveReferenceItemIds).toEqual(['b', 'c']);
  ai().setForm({ brief: 'edited by hand' });
  expect(ai().form.moveReferenceItemIds).toBeUndefined();
});

it('AI-29: a targeted move survives only the setForm that sets it; any other edit drops it', () => {
  ai().setForm({ mode: 'PLACE_ONLY', moveConsent: true, moveItemIds: ['a'], moveReferenceItemId: 'b' });
  expect(ai().form.moveItemIds).toEqual(['a']);
  ai().setForm({ brief: 'edited by hand' });
  expect(ai().form.moveItemIds).toBeUndefined();
  expect(ai().form.moveReferenceItemId).toBeUndefined();
  expect(ai().form).toMatchObject({ mode: 'PLACE_ONLY', moveConsent: true, brief: 'edited by hand' });
});

it('AI-29: seatingIntent is per request like the targeted move', () => {
  ai().setForm({ mode: 'PLACE_ONLY', moveConsent: true, seatingIntent: 'conversation' });
  expect(ai().form.seatingIntent).toBe('conversation');
  ai().setForm({ brief: 'edited by hand' });
  expect(ai().form.seatingIntent).toBeUndefined();
});

function fillForm(patch = {}) {
  ai().setForm({ brief: 'Sade bir oturma odası', max: 60_000, ...patch });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
  localStorage.clear();
  apiMock.mockReset();
  vi.mocked(fetchProductsBatch).mockResolvedValue(structuredClone(fixture.products));
  useAuthStore.setState({ principal: { id: 'u1', email: 'u@x.test', role: 'END_USER' }, accessToken: 't' });
  resetAiStoreForTests();
  loadFixture();
  ai().reset();
});
afterEach(() => {
  resetAiStoreForTests();
  vi.useRealTimers();
});

describe('success path', () => {
  it('previews and applies the worker-selected eight-piece replay; undo restores the input', async () => {
    const start = SceneDocumentSchema.parse(phase4.start);
    const products = phase4.products as unknown as EditorProduct[];
    editor().load({ designId:phase4.core.designId, roomId:start.roomId, name:'Replay', version:phase4.core.baseVersion,
      room:RoomDocumentSchema.parse(phase4.room), scene:start, products });
    vi.mocked(fetchProductsBatch).mockResolvedValue(products);
    apiMock.mockImplementation(async path => String(path).endsWith('/accept') ? { ok:true } : proposalJson(phase4.core));
    fillForm({ mode:'PLACE_ONLY', moveConsent:true });
    expect(ai().submit()).toBe(true);
    await settle();
    expect(ai().phase).toBe('review');
    expect(ai().previewScene).not.toBeNull();
    expect(candidateIdOf(ai().previewScene!)).toBe(phase4.selected);
    expect(ai().applySelected().ok).toBe(true);
    expect(candidateIdOf(editor().scene!)).toBe(phase4.selected);
    expect(editor().scene!.items).toHaveLength(8);
    editor().undo();
    expect(editor().scene).toEqual(start);
  });
  it('sends the editor scene and version, locks the editor, then reviews and updates the allowance', async () => {
    const qc = new QueryClient();
    qc.setQueryData(meQueryKey, { id: 'u1', entitlements: { credits: { total: 3 } } } as unknown as Me);
    bindAiQueryClient(qc);
    apiMock.mockResolvedValue(proposalJson());
    fillForm();
    expect(ai().submit()).toBe(true);
    expect(ai().phase).toBe('pending');
    expect(editor().aiPhase).toBe('pending');
    await settle();
    const body = proposeBodies()[0] as Record<string, unknown>;
    expect(body).toMatchObject({ baseVersion: 3, brief: 'Sade bir oturma odası', priceBand: { min: 0, max: 60_000 }, mode: 'FULL_ROOM' });
    expect(body.scene).toEqual(editor().scene);
    expect(ai().phase).toBe('review');
    expect(editor().aiPhase).toBe('review');
    expect(ai().productsStatus).toBe('ready');
    expect(editor().aiPreview).not.toBeNull();
    expect(editor().scene).toEqual(fixture.request.scene);
    expect(qc.getQueryData<Me>(meQueryKey)!.entitlements.credits.total).toBe(2);
    expect(ai().replayedNote).toBe(false);
  });

  it('shows the replay note for a replayed proposal and keeps the resume entry until apply', async () => {
    apiMock.mockResolvedValue(proposalJson({ replayed: true }));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().replayedNote).toBe(true);
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).not.toBeNull();
  });

  it('apply: one commit, accept with the applied counts, entry deleted, applied state', async () => {
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposalJson()));
    fillForm();
    ai().submit();
    await settle();
    const result = ai().applySelected();
    expect(result.ok).toBe(true);
    expect(ai().phase).toBe('applied');
    expect(editor().past).toHaveLength(1);
    expect(editor().aiPhase).toBe('idle');
    await settle();
    // S3.1: applying is not accepting: nothing is sent until the versioned save that contains the applied scene succeeded.
    expect(acceptCalls()).toHaveLength(0);
    const savedVersion = saveApplied();
    await settle();
    expect(acceptCalls()).toHaveLength(1);
    const accept = acceptCalls()[0]!;
    expect(accept[1]).toMatchObject({ method: 'POST', body: { requestKey: proposeBodies()[0]!.requestKey, savedVersion } });
    // the client never reports counts or totals; the server derives them
    expect((accept[1] as { body: Record<string, unknown> }).body).not.toHaveProperty('applied');
    expect((accept[1] as { body: Record<string, unknown> }).body).not.toHaveProperty('approvedPartial');
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).toBeNull();
  });

  it('S3.1: no accept when the scene was edited after the apply (the saved scene is no longer the proposal), when the save fails, or for a save that was already in flight before the apply', async () => {
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposalJson()));
    fillForm();
    ai().submit();
    await settle();
    const preApply = editor().scene!;
    expect(ai().applySelected().ok).toBe(true);
    // a save that left BEFORE the apply resolves now: it carried the old scene, the applied scene is still unsaved (dirty)
    editor().markSaved(editor().version + 1, preApply, { scene: preApply, name: editor().name });
    await settle();
    expect(editor().dirty).toBe(true);
    expect(acceptCalls()).toHaveLength(0);
    // the save of the applied scene is the one that counts, with the version it produced
    const savedVersion = saveApplied();
    await settle();
    expect(acceptCalls().map(([, o]) => (o as { body: { savedVersion: number } }).body.savedVersion)).toEqual([savedVersion]);
    // a second apply, edited before it is saved: never accepted
    ai().reset(); loadFixture(); fillForm(); ai().submit(); await settle();
    expect(ai().applySelected().ok).toBe(true);
    editor().commit((scene) => ({ ...scene, items: scene.items.slice(0, -1) }));
    saveApplied();
    await settle();
    expect(acceptCalls()).toHaveLength(1);
  });

  it('S3.1: an explicitly approved partial is reported as approvedPartial: true; an unapproved or non-partial apply never is', async () => {
    apiMock.mockImplementation(async path => String(path).endsWith('/accept') ? { ok: true } : proposalJson({ intentOutcome: { status: 'partial', items: [] } }));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().applySelected(true).ok).toBe(true);
    const savedVersion = saveApplied();
    await settle();
    expect(acceptCalls()[0]![1]).toMatchObject({ body: { savedVersion, approvedPartial: true } });
  });

  it('requires explicit approval for a partial intent and refuses blocked intent outcomes', async () => {
    apiMock.mockImplementation(async path => String(path).endsWith('/accept') ? { ok: true } : proposalJson({
      intentOutcome: { status: 'partial', items: [] },
    }));
    fillForm();
    ai().submit();
    await settle();
    const before = editor().scene;
    expect(ai().applySelected().ok).toBe(false);
    expect(editor().scene).toBe(before);
    const proposal = ai().proposal!;
    useAiStore.setState({ proposal: { ...proposal, intentOutcome: { status: 'unsupported', items: [] } } });
    expect(ai().applySelected(true).ok).toBe(false);
    expect(editor().scene).toBe(before);
    useAiStore.setState({ proposal });
    expect(ai().applySelected(true).ok).toBe(true);
  });

  it('S2.3 plan policy: satisfied applies; partial needs explicit approval of the preview; unsafe, refusals and a stale base version never apply', async () => {
    apiMock.mockImplementation(async path => String(path).endsWith('/accept') ? { ok: true } : proposalJson({ intentOutcome: { status: 'satisfied', items: [] } }));
    fillForm();
    ai().submit();
    await settle();
    const proposal = ai().proposal!;
    const base = editor().version;
    const planOf = (patch: object) => ({ outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: base, sceneDigest: 'd', actions: [], ...patch }) as never;
    const withPlan = (plan: object, status = 'satisfied') => useAiStore.setState({ proposal: { ...proposal, plan: planOf(plan), intentOutcome: { status, items: [] } } as never });
    const before = editor().scene;
    for (const [plan, status] of [
      [{ outcome: 'unsafe', applicable: false }, 'recovery_needed'], [{ outcome: 'rejected', applicable: false, refusal: { code: 'PLAN_SHADOW' } }, 'recovery_needed'],
      [{ baseVersion: base + 1 }, 'satisfied'], [{ outcome: 'partial', applicable: false, requiresApproval: false }, 'partial'],
    ] as const) { withPlan(plan, status); expect(ai().applySelected(true).ok).toBe(false); expect(editor().scene).toBe(before); }
    withPlan({ outcome: 'partial', applicable: false, requiresApproval: true }, 'partial');
    expect(ai().applySelected().ok).toBe(false);
    expect(editor().scene).toBe(before);
    expect(ai().applySelected(true).ok).toBe(true);
  });

  it('S3.3: a replanned or corrected result (satisfied, requiresApproval, not applicable) applies only with the explicit approval, and its accept carries approvedPartial', async () => {
    const start = structuredClone(fixture.request.scene);
    const first = start.items[0]!;
    const server = { ...structuredClone(start), items: start.items.map((i) => (i.id === first.id ? { ...i, position: { ...i.position, x: i.position.x + 0.3 } } : i)) };
    const plan = { outcome: 'satisfied', applicable: false, requiresApproval: true, replanned: true, baseVersion: editor().version, sceneDigest: 'd', actions: [] };
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposalJson({ scene: server, aiItemIds: [first.id], slots: [], plan, intentOutcome: { status: 'satisfied', items: [] } })));
    fillForm({ mode: 'PLACE_ONLY', moveConsent: true });
    ai().submit();
    await settle();
    const before = editor().scene;
    expect(ai().applySelected().ok).toBe(false);
    expect(editor().scene).toBe(before);
    expect(ai().applySelected(true).ok).toBe(true);
    expect(editor().scene).toEqual(server);
    saveApplied();
    await settle();
    expect(acceptCalls().map(([, o]) => (o as { body: { approvedPartial?: boolean } }).body.approvedPartial)).toEqual([true]);
  });

  it('S3.1: a plan proposal is returned = previewed = saved: the preview and the applied scene equal the server scene, the save keeps it, and only then the accept goes out', async () => {
    const start = structuredClone(fixture.request.scene);
    const first = start.items[0]!;
    const server = { ...structuredClone(start), items: start.items.map((i) => (i.id === first.id ? { ...i, position: { ...i.position, x: i.position.x - 0.4137 } } : i)) };
    const plan = { outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: editor().version, sceneDigest: 'd', actions: [] };
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposalJson({ scene: server, aiItemIds: [first.id], slots: [], plan, intentOutcome: { status: 'satisfied', items: [] } })));
    fillForm({ mode: 'PLACE_ONLY', moveConsent: true });
    ai().submit();
    await settle();
    expect(ai().previewScene).toEqual(server);
    expect(ai().applySelected().ok).toBe(true);
    expect(editor().scene).toEqual(server);
    const savedVersion = saveApplied();
    await settle();
    expect(editor().scene).toEqual(server);
    expect(acceptCalls().map(([, o]) => (o as { body: { savedVersion: number } }).body.savedVersion)).toEqual([savedVersion]);
  });

  it('S3.1: a plan item the editor cannot merge exactly (a composition member) refuses the whole apply: no partial silent merge, no accept', async () => {
    const start = structuredClone(fixture.request.scene);
    const first = start.items[0]!;
    const grouped = { ...structuredClone(start), items: start.items.map((i) => (i.id === first.id ? { ...i, compositionId: 'comp-1' } : i)) } as never;
    loadFixture(grouped);
    const server = { ...structuredClone(grouped) as { items: { id: string; position: { x: number } }[] }, items: (grouped as { items: { id: string; position: { x: number; y: number; z: number } }[] }).items.map((i) => (i.id === first.id ? { ...i, position: { ...i.position, x: i.position.x + 0.6 } } : i)) };
    const plan = { outcome: 'satisfied', applicable: true, requiresApproval: false, baseVersion: editor().version, sceneDigest: 'd', actions: [] };
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposalJson({ scene: server, aiItemIds: [first.id], slots: [], plan, intentOutcome: { status: 'satisfied', items: [] } })));
    fillForm({ mode: 'PLACE_ONLY', moveConsent: true });
    ai().submit();
    await settle();
    const before = editor().scene;
    expect(ai().applySelected()).toEqual({ ok: false, reason: 'editor.ai.blocked' });
    expect(editor().scene).toBe(before);
    expect(acceptCalls()).toHaveLength(0);
  });

  it('AI-20b: approved existing-item suggestions apply in the SAME commit; one undo restores the exact scene; the accept follows the save', async () => {
    const from = { productId: '00000000-0000-4000-8000-000000000073', position: { x: 4.6, y: 0, z: 3.4 }, rotationY: 0 };
    const suggestions = [
      { id: 'x1', itemId: 'item-user-1', action: 'REMOVE', reason: 'FLOW', note: 'Geçişi daraltıyor.', from, priceDeltaTry: -17_500 },
      { id: 'x2', itemId: 'item-user-1', action: 'MOVE', reason: 'FLOW', note: null, from, to: { position: { x: 1, y: 0, z: 3.6 }, rotationY: 0 }, priceDeltaTry: 0 },
    ];
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposalJson({ existingSuggestions: suggestions })));
    fillForm();
    ai().submit();
    await settle();
    const before = structuredClone(editor().scene);
    expect(ai().selection.acceptedSuggestions.size).toBe(0);
    // Only the removal, and none of the new items: the applied total is negative (the sehpa leaves the design).
    const rows = ai().review!.groups.flatMap((g) => g.rows);
    ai().setSelection({
      ...ai().selection,
      removedSlots: new Set(rows.filter((r) => r.kind === 'slot').map((r) => r.id)),
      skipBaseboard: true, skipLightPreset: true,
      acceptedSuggestions: new Set(['x1']),
    });
    expect(ai().applySelected().ok).toBe(true);
    expect(editor().past).toHaveLength(1);
    expect(editor().scene!.items.some((i) => i.id === 'item-user-1')).toBe(false);
    expect(ai().applied!.itemIds).toEqual([]);
    expect(ai().applied!.suggestionCount).toBe(1);
    const savedVersion = saveApplied();
    await settle();
    // S3.1: the suggestion counts and the (negative) total are no longer sent; the server derives what it records.
    const accept = acceptCalls()[0]!;
    expect((accept[1] as { body: Record<string, unknown> }).body).toMatchObject({ savedVersion });
    expect((accept[1] as { body: Record<string, unknown> }).body).not.toHaveProperty('applied');
    editor().undo();
    expect(editor().scene).toEqual(before);
  });

  it('accept retries once after 5 s on a 5xx and never blocks the editor', async () => {
    let accepts = 0;
    apiMock.mockImplementation(async (path) => {
      if (String(path).endsWith('/accept')) {
        accepts += 1;
        throw err(503, 'ERROR');
      }
      return proposalJson();
    });
    fillForm();
    ai().submit();
    await settle();
    ai().applySelected();
    await settle();
    expect(accepts).toBe(0);
    saveApplied();
    await settle();
    expect(accepts).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(accepts).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(accepts).toBe(2);
    expect(editor().scene!.items).toHaveLength(6);
  });
});

describe('request key and retries', () => {
  it('a network failure resends the SAME body and key on the schedule, never more than 4 per minute', async () => {
    apiMock.mockRejectedValue(new TypeError('Failed to fetch'));
    fillForm();
    ai().submit();
    await settle();
    expect(proposeCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(AUTO_OFFSETS_MS[1]);
    expect(proposeCalls()).toHaveLength(2);
    expect(ai().pendingNote).toBe('retry');
    await vi.advanceTimersByTimeAsync(AUTO_OFFSETS_MS[2] - AUTO_OFFSETS_MS[1]);
    expect(proposeCalls()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(AUTO_OFFSETS_MS[3] - AUTO_OFFSETS_MS[2]);
    expect(proposeCalls()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(proposeCalls()).toHaveLength(4);
    expect(new Set(proposeBodies().map((b) => b.requestKey)).size).toBe(1);
    expect(ai().phase).toBe('error');
    expect(editor().aiPhase).toBe('idle');
    expect(ai().error?.klass.code).toBe('NETWORK');
    // "Tekrar dene" reuses the key
    ai().retrySame();
    await settle();
    expect(proposeBodies().at(-1)!.requestKey).toBe(proposeBodies()[0]!.requestKey);
  });

  it('the scheduler never issues more than SEND_BUDGET sends in any 60 s window', async () => {
    const sentAt: number[] = [];
    apiMock.mockImplementation(async () => {
      sentAt.push(Date.now());
      throw err(502, 'ERROR');
    });
    fillForm();
    ai().submit();
    await settle();
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      if (ai().phase === 'error') {
        ai().retrySame();
        await settle();
      }
    }
    expect(sentAt.length).toBeGreaterThan(SEND_BUDGET);
    for (const t of sentAt) expect(sentAt.filter((x) => x > t - 60_000 && x <= t).length).toBeLessThanOrEqual(SEND_BUDGET);
    expect(budgetFreeAt(Date.now())).toBeGreaterThanOrEqual(Date.now());
  });

  it('an unchanged body keeps its key, a changed body gets a new one', async () => {
    apiMock.mockRejectedValue(err(422, 'AI_REFUSAL'));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().phase).toBe('error');
    ai().backToForm();
    ai().submit();
    await settle();
    ai().backToForm();
    fillForm({ brief: 'Başka bir tarif' });
    ai().submit();
    await settle();
    const keys = proposeBodies().map((b) => b.requestKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('AI_BUSY after the first send waits 15 s between sends, for at most 120 s', async () => {
    apiMock.mockRejectedValue(err(429, 'AI_BUSY'));
    fillForm();
    ai().submit();
    await settle();
    await vi.advanceTimersByTimeAsync(5_000); // second send after the first AI_BUSY (normal schedule)
    expect(proposeCalls()).toHaveLength(2);
    expect(ai().pendingNote).toBe('busy');
    await vi.advanceTimersByTimeAsync(14_000);
    expect(proposeCalls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(proposeCalls()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(ai().phase).toBe('error');
    expect(ai().error?.klass.code).toBe('AI_BUSY');
    expect(new Set(proposeBodies().map((b) => b.requestKey)).size).toBe(1);
  });

  it('the 502/504 "definitive for display" group keeps the entry and retries with the same key', async () => {
    apiMock.mockRejectedValueOnce(err(502, 'AI_OUTPUT_FAILED')).mockResolvedValue(proposalJson());
    fillForm();
    ai().submit();
    await settle();
    expect(ai().phase).toBe('error');
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).not.toBeNull();
    ai().retrySame();
    await settle();
    expect(ai().phase).toBe('review');
    expect(proposeBodies()[1]!.requestKey).toBe(proposeBodies()[0]!.requestKey);
  });

  it('a definitive 4xx clears the entry; the next click with a changed body uses a new key', async () => {
    apiMock.mockRejectedValue(err(400, 'VALIDATION_FAILED', { rule: 'PRICE_BAND' }));
    fillForm();
    ai().submit();
    await settle();
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).toBeNull();
    ai().backToForm();
    fillForm({ max: 70_000 });
    ai().submit();
    await settle();
    expect(proposeBodies()[1]!.requestKey).not.toBe(proposeBodies()[0]!.requestKey);
  });

  it('VERSION_CONFLICT after our own save offers "Yeniden iste" with a new key; elsewhere it reloads', async () => {
    apiMock.mockRejectedValueOnce(err(409, 'VERSION_CONFLICT', { currentVersion: 3 }));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().error?.klass.action).toBe('renew');
    expect(ai().request).toBeNull();
    apiMock.mockResolvedValue(proposalJson());
    ai().renew();
    await settle();
    expect(proposeBodies()[1]!.requestKey).not.toBe(proposeBodies()[0]!.requestKey);
    ai().backToForm();
    apiMock.mockRejectedValueOnce(err(409, 'VERSION_CONFLICT', { currentVersion: 9 }));
    fillForm({ brief: 'Başka' });
    ai().submit();
    await settle();
    expect(ai().error?.klass.action).toBe('reload');
  });

  it('a superseded attempt is ignored; "Sonra getir" aborts, unlocks and keeps the entry', async () => {
    let release: (value: unknown) => void = () => {};
    let signal: AbortSignal | undefined;
    apiMock.mockImplementation((_path, options) => {
      signal = (options as { signal?: AbortSignal }).signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    fillForm();
    ai().submit();
    await settle();
    ai().later();
    expect(signal?.aborted).toBe(true);
    expect(ai().phase).toBe('idle');
    expect(editor().aiPhase).toBe('idle');
    expect(ai().resume).not.toBeNull();
    release(proposalJson());
    await settle();
    expect(ai().phase).toBe('idle');
    expect(ai().proposal).toBeNull();
  });

  it('a client timeout aborts the fetch and counts as an unknown outcome', async () => {
    apiMock.mockImplementation(
      (_path, options) =>
        new Promise((_resolve, reject) => {
          (options as { signal: AbortSignal }).signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    fillForm();
    ai().submit();
    // AI-17: 98 s, just under the Cloudflare Tunnel's ~100 s origin timeout (server deadline 80 s + grace + finalize).
    expect(CLIENT_TIMEOUT_MS).toBe(98_000);
    await vi.advanceTimersByTimeAsync(CLIENT_TIMEOUT_MS - 1);
    expect(ai().pendingNote).not.toBe('retry');
    await vi.advanceTimersByTimeAsync(1);
    expect(ai().pendingNote).toBe('retry');
    await vi.advanceTimersByTimeAsync(0);
    expect(proposeCalls().length).toBeGreaterThanOrEqual(1);
  });

  it('works when storage throws', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    apiMock.mockResolvedValue(proposalJson());
    fillForm();
    expect(ai().submit()).toBe(true);
    await settle();
    expect(ai().phase).toBe('review');
    spy.mockRestore();
  });
});

describe('design switch', () => {
  it('load of another design drops the pending state, aborts the fetch and unlocks', async () => {
    let signal: AbortSignal | undefined;
    apiMock.mockImplementation((_path, options) => {
      signal = (options as { signal?: AbortSignal }).signal;
      return new Promise(() => {});
    });
    fillForm();
    ai().submit();
    await settle();
    editor().load({ designId: 'design-2', roomId: 'room-1', name: 'Other', version: 1, room: structuredClone(fixture.room), scene: structuredClone(fixture.request.scene), products: structuredClone(fixture.products) });
    expect(signal?.aborted).toBe(true);
    expect(ai().phase).toBe('idle');
    expect(editor().aiPhase).toBe('idle');
    expect(editor().aiPreview).toBeNull();
    // the resume entry of design-1 stays
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).not.toBeNull();
  });

  it('a late response for design A while design B is open writes no review state', async () => {
    let release: (value: unknown) => void = () => {};
    apiMock.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    fillForm();
    ai().submit();
    await settle();
    editor().load({ designId: 'design-2', roomId: 'room-1', name: 'Other', version: 1, room: structuredClone(fixture.room), scene: structuredClone(fixture.request.scene), products: structuredClone(fixture.products) });
    release(proposalJson());
    await settle();
    expect(ai().phase).toBe('idle');
    expect(ai().proposal).toBeNull();
    expect(editor().aiPhase).toBe('idle');
  });
});

describe('resume entry', () => {
  it('is keyed per user and design, resent unchanged, pruned after 24 h and purged on logout', async () => {
    apiMock.mockRejectedValue(err(422, 'AI_REFUSAL'));
    const body = { ...(structuredClone(fixture.request) as object) } as never;
    writeResume('u1', 'design-1', { userId: 'u1', requestKey: 'old-key', body, sentAt: Date.now() });
    expect(localStorage.getItem(`${RESUME_PREFIX}u1.design-1`)).not.toBeNull();
    ai().refreshResume();
    expect(ai().resume?.requestKey).toBe('old-key');
    apiMock.mockResolvedValue(proposalJson());
    ai().fetchResume();
    await settle();
    expect(proposeBodies()[0]).toEqual({ ...(body as object) });
    expect(ai().phase).toBe('review');
    // another user's entry is invisible
    expect(readResume('u2', 'design-1')).toBeNull();
    // older than 24 h
    writeResume('u1', 'design-9', { userId: 'u1', requestKey: 'k', body, sentAt: Date.now() - RESUME_TTL_MS - 1000 });
    writeResume('u1', 'design-8', { userId: 'u1', requestKey: 'k2', body, sentAt: Date.now() });
    expect(localStorage.getItem(`${RESUME_PREFIX}u1.design-9`)).toBeNull();
    purgeAllResume();
    expect(Object.keys(localStorage).filter((k) => k.startsWith(RESUME_PREFIX))).toEqual([]);
  });
});

describe('alternatives', () => {
  const tableSlot = slotIdOf('sehpa');
  const floorSlot = slotIdOf('parke');
  const tableAlt = otherProductOf('sehpa');
  const floorAlt = otherProductOf('parke', 'SURFACE');
  const altPrice = (id: string) => fixture.products.find((p) => p.id === id)!.price;
  async function review() {
    apiMock.mockImplementation(async (path, options) => {
      if (String(path).endsWith('/alternatives')) {
        const request = (options as { body: { slotId: string } }).body;
        return request.slotId === tableSlot
          ? { alternatives: [{ productId: tableAlt, unitPrice: altPrice(tableAlt) }], more: false }
          : { alternatives: [{ productId: floorAlt, unitPrice: altPrice(floorAlt) }], more: true };
      }
      return proposalJson();
    });
    fillForm();
    ai().submit();
    await settle();
  }

  it('an object slot sends maxUnitPrice, a surface slot does not; cards are trial-swapped', async () => {
    await review();
    await ai().loadAlternatives(tableSlot);
    const call = apiMock.mock.calls.find(([path]) => String(path).endsWith('/alternatives'))!;
    expect((call[1] as { body: Record<string, unknown> }).body).toMatchObject({ slotId: tableSlot, limit: 3, requestKey: proposeBodies()[0]!.requestKey });
    expect((call[1] as { body: Record<string, unknown> }).body.maxUnitPrice).toBeGreaterThan(0);
    const card = ai().alts[tableSlot]!.cards[0]!;
    expect(card.fits).toBe(true);
    // the swapped table carries no variant, so the cost change is the price difference to the proposed unit price
    expect(card.deltaTry).toBe(altPrice(tableAlt) - unitPriceOf('sehpa'));
    await ai().loadAlternatives(floorSlot);
    const surface = apiMock.mock.calls.filter(([path]) => String(path).endsWith('/alternatives')).at(-1)!;
    expect('maxUnitPrice' in (surface[1] as { body: object }).body).toBe(false);
    expect(ai().alts[floorSlot]!.more).toBe(true);
  });

  it('choosing a card swaps in place and moves the preview; undoing the swap restores it', async () => {
    await review();
    await ai().loadAlternatives(tableSlot);
    ai().chooseAlternative(tableSlot, tableAlt);
    expect(ai().selection.swaps[tableSlot]).toEqual({ productId: tableAlt });
    expect(editor().aiPreview!.items.find((i) => i.id === itemIdOf('sehpa'))!.productId).toBe(tableAlt);
    ai().chooseAlternative(tableSlot, null);
    expect(ai().selection.swaps).toEqual({});
  });

  it('a NO_TARGET answer keeps the item and says so; the error never changes the selection', async () => {
    await review();
    apiMock.mockRejectedValueOnce(err(400, 'VALIDATION_FAILED', { rule: 'NO_TARGET' }));
    await ai().loadAlternatives(floorSlot);
    expect(ai().alts[floorSlot]).toMatchObject({ status: 'error', noTarget: true });
    expect(ai().selection.swaps).toEqual({});
    expect(ALL_SELECTED.swaps).toEqual({});
  });
});

describe('RD-3 variation nonce for a re-run of an unchanged FULL_ROOM brief', () => {
  it('a shown proposal re-submitted unchanged gets a new key and a fresh variation; the first run and a failed run carry none', async () => {
    apiMock.mockResolvedValue(proposalJson());
    fillForm();
    ai().submit();
    await settle();
    expect(ai().phase).toBe('review');
    expect(proposeBodies()[0]).not.toHaveProperty('variation');
    // back to the form without "again"/"discard": the request is still stored and resolved
    ai().backToForm();
    expect(ai().submit()).toBe(true);
    await settle();
    ai().backToForm();
    expect(ai().submit()).toBe(true);
    await settle();
    const bodies = proposeBodies() as { requestKey: string; variation?: string }[];
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies.map((b) => b.requestKey)).size).toBe(3);
    expect(bodies[1]!.variation).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(bodies[2]!.variation).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(bodies[2]!.variation).not.toBe(bodies[1]!.variation);
  });

  it('a request that never produced a proposal keeps its key and adds no nonce', async () => {
    apiMock.mockRejectedValue(err(422, 'AI_PROPOSAL_FAILED'));
    fillForm();
    ai().submit();
    await settle();
    ai().backToForm();
    ai().submit();
    await settle();
    const bodies = proposeBodies() as { requestKey: string; variation?: string }[];
    expect(bodies[1]!.requestKey).toBe(bodies[0]!.requestKey);
    expect(bodies[1]).not.toHaveProperty('variation');
  });
});

describe('"Yeniden öner" is a new, charged request (M3, O5)', () => {
  it('uses a NEW key with an unchanged form, while resume, retry and the unknown-outcome resend keep the key', async () => {
    apiMock.mockResolvedValue(proposalJson());
    fillForm();
    ai().submit();
    await settle();
    expect(ai().phase).toBe('review');
    ai().again();
    expect(ai().phase).toBe('idle');
    expect(editor().aiPhase).toBe('idle');
    // the stored first request is a resolved one (its proposal was seen): the new one may replace it
    expect(ai().submit()).toBe(true);
    await settle();
    const keys = proposeBodies().map((b) => b.requestKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
    expect(readResume('u1', 'design-1')?.requestKey).toBe(keys[1]);
    // the key of the running request is reused by resume, "Tekrar dene" and the automatic resend
    ai().backToForm();
    ai().fetchResume();
    await settle();
    ai().retrySame();
    await settle();
    expect(new Set(proposeBodies().slice(1).map((b) => b.requestKey)).size).toBe(1);
  });

  it('a network failure still resends the same key after "again" produced it', async () => {
    apiMock.mockResolvedValueOnce(proposalJson());
    fillForm();
    ai().submit();
    await settle();
    ai().again();
    apiMock.mockRejectedValue(new TypeError('offline'));
    ai().submit();
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    const keys = proposeBodies().map((b) => b.requestKey);
    expect(keys.length).toBeGreaterThanOrEqual(3);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
  });
});

describe('an unresolved earlier request is never overwritten (S1, S4)', () => {
  it('"Sonra getir" on the first send, then a changed body is refused until it is fetched or dismissed', async () => {
    apiMock.mockReturnValue(new Promise(() => {}));
    fillForm();
    ai().submit();
    await settle();
    ai().later(); // available on the first send too
    expect(ai().phase).toBe('idle');
    const first = readResume('u1', 'design-1')!;
    // unchanged body: the same key is allowed
    expect(ai().submit()).toBe(true);
    await settle();
    expect(proposeBodies().at(-1)!.requestKey).toBe(first.requestKey);
    ai().later();
    // changed body: refused, the entry survives, no call goes out
    const calls = proposeCalls().length;
    fillForm({ brief: 'Başka bir tarif' });
    expect(ai().submit()).toBe(false);
    expect(ai().resumeBlocked).toBe(true);
    expect(proposeCalls()).toHaveLength(calls);
    expect(readResume('u1', 'design-1')?.requestKey).toBe(first.requestKey);
    // after an explicit dismissal the new body goes out with a new key
    ai().discardResume();
    expect(readResume('u1', 'design-1')).toBeNull();
    expect(ai().submit()).toBe(true);
    await settle();
    expect(proposeBodies().at(-1)!.requestKey).not.toBe(first.requestKey);
  });

  it('fetching the stored request resolves it; the changed body is then free to go', async () => {
    const body = { ...structuredClone(fixture.request), requestKey: 'old-key' };
    writeResume('u1', 'design-1', { userId: 'u1', requestKey: 'old-key', body, sentAt: Date.now() });
    ai().refreshResume();
    fillForm({ brief: 'Yepyeni' });
    expect(ai().submit()).toBe(false);
    apiMock.mockResolvedValue(proposalJson());
    ai().fetchResume();
    await settle();
    expect(ai().phase).toBe('review');
    expect(proposeBodies()[0]!.requestKey).toBe('old-key');
    ai().again();
    expect(ai().submit()).toBe(true);
  });

  it('a definitive error leaves nothing that blocks; a stored entry of another design does not block', async () => {
    apiMock.mockRejectedValue(err(400, 'VALIDATION_FAILED', { rule: 'PRICE_BAND' }));
    fillForm();
    ai().submit();
    await settle();
    ai().backToForm();
    fillForm({ max: 70_000 });
    expect(ai().submit()).toBe(true);
    writeResume('u1', 'other-design', { userId: 'u1', requestKey: 'x', body: structuredClone(fixture.request), sentAt: Date.now() });
    await settle();
    ai().backToForm();
    fillForm({ max: 80_000 });
    expect(ai().submit()).toBe(true);
  });

  it('VERSION_CONFLICT keeps the entry of the old request until the renewed request replaces it', async () => {
    apiMock.mockRejectedValueOnce(err(409, 'VERSION_CONFLICT', { currentVersion: 3 }));
    fillForm();
    ai().submit();
    await settle();
    const first = readResume('u1', 'design-1');
    expect(first).not.toBeNull();
    expect(ai().error?.klass.action).toBe('renew');
    // back out instead of renewing: the entry is still fetchable, a changed body is refused
    ai().backToForm();
    expect(ai().resume?.requestKey).toBe(first!.requestKey);
    fillForm({ brief: 'Başka' });
    expect(ai().submit()).toBe(false);
    // renewing is the explicit supersede
    apiMock.mockResolvedValue(proposalJson());
    ai().renew();
    await settle();
    expect(proposeBodies()[1]!.requestKey).not.toBe(first!.requestKey);
    expect(readResume('u1', 'design-1')?.requestKey).toBe(proposeBodies()[1]!.requestKey);
  });
});

describe('review product batch (M1)', () => {
  it('a failing batch leaves "Sonra getir" and "Vazgeç": both unlock the editor', async () => {
    apiMock.mockResolvedValue(proposalJson());
    vi.mocked(fetchProductsBatch).mockRejectedValue(new Error('404'));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().productsStatus).toBe('error');
    expect(editor().aiPhase).toBe('review');
    ai().backToForm();
    expect(editor().aiPhase).toBe('idle');
    expect(ai().resume).not.toBeNull();
    // retry still fails the same way; discard drops the stored entry as well
    ai().fetchResume();
    await settle();
    expect(ai().productsStatus).toBe('error');
    ai().discard();
    expect(editor().aiPhase).toBe('idle');
    expect(ai().phase).toBe('idle');
    expect(readResume('u1', 'design-1')).toBeNull();
  });

  it('a hanging batch times out into the error state', async () => {
    apiMock.mockResolvedValue(proposalJson());
    vi.mocked(fetchProductsBatch).mockReturnValue(new Promise(() => {}));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().productsStatus).toBe('loading');
    await vi.advanceTimersByTimeAsync(PRODUCTS_TIMEOUT_MS + 1);
    expect(ai().productsStatus).toBe('error');
    ai().discard();
    expect(editor().aiPhase).toBe('idle');
  });
});

describe('session end (S5, S6)', () => {
  it('signing out drops the pending request, its timers and its lock, but keeps the user-scoped entry', async () => {
    apiMock.mockRejectedValue(new TypeError('offline'));
    fillForm();
    ai().submit();
    await settle();
    expect(ai().phase).toBe('pending');
    const sends = proposeCalls().length;
    useAuthStore.getState().clear();
    expect(ai().phase).toBe('idle');
    expect(ai().request).toBeNull();
    expect(ai().form.brief).toBe('');
    expect(editor().aiPhase).toBe('idle');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(proposeCalls()).toHaveLength(sends);
    // signing in again as the same user brings the stored request back
    useAuthStore.setState({ principal: { id: 'u1', email: 'u@x.test', role: 'END_USER' } });
    expect(ai().resume).not.toBeNull();
  });

  it('purgeForeignResume removes other users\' entries and does nothing without a principal', () => {
    const body = structuredClone(fixture.request);
    writeResume('u1', 'd1', { userId: 'u1', requestKey: 'a', body, sentAt: Date.now() });
    writeResume('u2', 'd1', { userId: 'u2', requestKey: 'b', body, sentAt: Date.now() });
    purgeForeignResume(null); // an expired token leaves the principal null: the same user's entry must survive
    expect(Object.keys(localStorage).filter((k) => k.startsWith(RESUME_PREFIX))).toHaveLength(2);
    purgeForeignResume('u1');
    expect(Object.keys(localStorage).filter((k) => k.startsWith(RESUME_PREFIX))).toEqual([resumeStorageKey('u1', 'd1')]);
  });
});

describe('AI-24 photo request privacy', () => {
  const photos = [{ mediaType: 'image/jpeg' as const, data: 'request-only-photo' }];

  it('sends photos once, keeps them out of store/storage and fetches a resumed job with GET only', async () => {
    apiMock.mockResolvedValue(proposalJson());
    fillForm();
    expect(ai().submit(photos)).toBe(true);
    expect(JSON.stringify(ai())).not.toContain('request-only-photo');
    const stored = localStorage.getItem(resumeStorageKey('u1', 'design-1'))!;
    expect(stored).not.toContain('request-only-photo');
    expect(stored).not.toContain('images');
    expect(stored).not.toContain('imageConsent');
    expect(JSON.parse(stored).receiptOnly).toBe(true);
    await settle();
    expect(proposeBodies()[0]).toMatchObject({ images: photos, imageConsent: true });
    expect(ai().request?.body).not.toHaveProperty('images');
    expect(ai().request?.body).not.toHaveProperty('imageConsent');
    const key = ai().request!.requestKey;
    ai().later();
    ai().fetchResume();
    await settle();
    expect(apiMock.mock.calls.at(-1)).toEqual([`/designs/design-1/ai/proposals/${encodeURIComponent(key)}`, expect.objectContaining({ signal: expect.any(AbortSignal) })]);
    expect(proposeCalls()).toHaveLength(1);
  });

  it('uses receipt-only GET for automatic retries after an unknown photo request outcome', async () => {
    apiMock.mockRejectedValueOnce(new TypeError('network')).mockResolvedValue(proposalJson({ replayed: true }));
    fillForm(); ai().submit(photos); await settle();
    expect(ai().pendingNote).toBe('retry');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(proposeCalls()).toHaveLength(1);
    expect(apiMock.mock.calls[1]![0]).toContain('/ai/proposals/');
    expect(apiMock.mock.calls[1]![1]).not.toHaveProperty('body');
    expect(ai().phase).toBe('review');
    expect(JSON.stringify(ai())).not.toContain('request-only-photo');
  });

  it('never reuses the old photo key for a new text-only request', async () => {
    apiMock.mockResolvedValue(proposalJson());
    fillForm(); ai().submit(photos); await settle();
    const first = ai().request!.requestKey;
    ai().backToForm();
    expect(ai().submit()).toBe(true);
    expect(ai().request!.requestKey).not.toBe(first);
    expect(ai().request).not.toHaveProperty('receiptOnly');
    await settle();
    expect(proposeBodies()[1]).not.toHaveProperty('images');
  });

  it('refuses photos in PLACE_ONLY and more than ten without sending or creating a resume entry', async () => {
    fillForm({ mode: 'PLACE_ONLY', moveConsent: true });
    expect(ai().submit(photos)).toBe(false);
    fillForm({ mode: 'FULL_ROOM' });
    expect(ai().submit(Array.from({ length: 11 }, () => photos[0]!))).toBe(false);
    await settle(); expect(apiMock).not.toHaveBeenCalled();
    expect(readResume('u1', 'design-1')).toBeNull();
  });

  it('strips transient images at the storage boundary and rejects any image-bearing stored entry', () => {
    const body = { ...structuredClone(fixture.request), images: photos, imageConsent: true as const };
    writeResume('u1', 'design-1', { userId: 'u1', requestKey: body.requestKey, body, sentAt: Date.now(), receiptOnly: true });
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).not.toContain('request-only-photo');
    expect(readResume('u1', 'design-1')?.body).not.toHaveProperty('images');
    localStorage.setItem(resumeStorageKey('u1', 'design-1'), JSON.stringify({ userId: 'u1', requestKey: body.requestKey, body, sentAt: Date.now() }));
    expect(readResume('u1', 'design-1')).toBeNull();
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).toBeNull();
  });
});
