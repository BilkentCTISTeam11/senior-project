// @vitest-environment jsdom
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
  AUTO_OFFSETS_MS, bindAiQueryClient, budgetFreeAt, resetAiStoreForTests, SEND_BUDGET, useAiStore,
} from './ai.store';
import { purgeAllResume, readResume, resumeStorageKey, RESUME_PREFIX, RESUME_TTL_MS, writeResume } from './aiResume';
import { fixture, loadFixture } from './aiTestKit';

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
  it('sends the editor scene and version, locks the editor, then reviews and updates the allowance', async () => {
    const qc = new QueryClient();
    qc.setQueryData(meQueryKey, { id: 'u1', entitlements: { aiAllowanceRemaining: 3 } } as unknown as Me);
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
    expect(qc.getQueryData<Me>(meQueryKey)!.entitlements.aiAllowanceRemaining).toBe(2);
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
    const accept = apiMock.mock.calls.find(([path]) => String(path).endsWith('/accept'))!;
    expect(accept[1]).toMatchObject({ method: 'POST', body: { requestKey: proposeBodies()[0]!.requestKey, applied: { itemCount: 5 } } });
    expect(localStorage.getItem(resumeStorageKey('u1', 'design-1'))).toBeNull();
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
    await vi.advanceTimersByTimeAsync(90_000);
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
  async function review() {
    apiMock.mockImplementation(async (path, options) => {
      if (String(path).endsWith('/alternatives')) {
        const request = (options as { body: { slotId: string } }).body;
        return request.slotId === 's7'
          ? { alternatives: [{ productId: '00000000-0000-4000-8000-000000000007', unitPrice: 8500 }], more: false }
          : { alternatives: [{ productId: '00000000-0000-4000-8000-00000000000e', unitPrice: 380 }], more: true };
      }
      return proposalJson();
    });
    fillForm();
    ai().submit();
    await settle();
  }

  it('an object slot sends maxUnitPrice, a surface slot does not; cards are trial-swapped', async () => {
    await review();
    await ai().loadAlternatives('s7');
    const call = apiMock.mock.calls.find(([path]) => String(path).endsWith('/alternatives'))!;
    expect((call[1] as { body: Record<string, unknown> }).body).toMatchObject({ slotId: 's7', limit: 3, requestKey: proposeBodies()[0]!.requestKey });
    expect((call[1] as { body: Record<string, unknown> }).body.maxUnitPrice).toBeGreaterThan(0);
    const card = ai().alts.s7!.cards[0]!;
    expect(card.fits).toBe(true);
    expect(card.deltaTry).toBe(-3500);
    await ai().loadAlternatives('s1');
    const surface = apiMock.mock.calls.filter(([path]) => String(path).endsWith('/alternatives')).at(-1)!;
    expect('maxUnitPrice' in (surface[1] as { body: object }).body).toBe(false);
    expect(ai().alts.s1!.more).toBe(true);
  });

  it('choosing a card swaps in place and moves the preview; undoing the swap restores it', async () => {
    await review();
    await ai().loadAlternatives('s7');
    ai().chooseAlternative('s7', '00000000-0000-4000-8000-000000000007');
    expect(ai().selection.swaps.s7).toEqual({ productId: '00000000-0000-4000-8000-000000000007' });
    expect(editor().aiPreview!.items.find((i) => i.id === 'item-ai-sofa')!.productId).toBe('00000000-0000-4000-8000-000000000007');
    ai().chooseAlternative('s7', null);
    expect(ai().selection.swaps).toEqual({});
  });

  it('a NO_TARGET answer keeps the item and says so; the error never changes the selection', async () => {
    await review();
    apiMock.mockRejectedValueOnce(err(400, 'VALIDATION_FAILED', { rule: 'NO_TARGET' }));
    await ai().loadAlternatives('s1');
    expect(ai().alts.s1).toMatchObject({ status: 'error', noTarget: true });
    expect(ai().selection.swaps).toEqual({});
    expect(ALL_SELECTED.swaps).toEqual({});
  });
});
