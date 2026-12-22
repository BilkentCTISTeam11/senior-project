// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAssetEvidence, AdminEvidenceSet, AdminEvidenceView } from '../../../admin/evidence.api';
import { ASSET_DECISION_KEY } from '../../../admin/products.api';
import type * as Client from '../../../api/client';
import { ApiError } from '../../../api/client';
import { testI18n } from '../../../test-i18n';
import { EvidencePhotosCard } from './EvidencePhotosCard';

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiBlob: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiBlob: mocks.apiBlob }));
vi.mock('../../../admin/format', () => ({ formatDateTime: (iso: string | null | undefined) => (iso ? `@${iso.slice(0, 16)}` : '—') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ASSET = 'asset-1';
const SET = 'set-1';
const set = (extra: Partial<AdminEvidenceSet> = {}): AdminEvidenceSet => ({
  id: SET, purpose: 'SCAN_FRAMES', createdAt: '2026-11-10T08:00:00.000Z', expiresAt: '2026-12-10T08:00:00.000Z', frameCount: 9, consentVersion: 2, aiUsable: true,
  viewedByMe: false, viewedAt: null, ...extra,
});
const meta = (extra: Partial<AdminAssetEvidence> = {}): AdminAssetEvidence => ({ storage: 'ON', canViewFrames: true, sets: [set()], ...extra });
const view = (extra: Partial<AdminEvidenceView> = {}): AdminEvidenceView => ({
  evidenceId: SET, firstView: true, viewedAt: '2026-11-15T12:00:00.000Z', expiresAt: '2026-12-10T08:00:00.000Z',
  frames: Array.from({ length: 9 }, (_, index) => ({ index, width: 1280, height: 960, bytes: 200_000 })), ...extra,
});
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });

/** What the mocked API answers; a test changes these and the calls are recorded. */
let metadata: () => AdminAssetEvidence | Promise<AdminAssetEvidence>;
let viewAnswer: () => AdminEvidenceView | Promise<AdminEvidenceView>;
let frameAnswer: (index: number) => Promise<Blob>;
const posts = () => mocks.api.mock.calls.filter(([, options]) => (options as { method?: string } | undefined)?.method === 'POST').map(([path]) => path as string);
const frameCalls = () => mocks.apiBlob.mock.calls.map(([path]) => path as string);
const created: string[] = [];
const revoked: string[] = [];

let i18n: I18n;
let client: QueryClient;
let root: Root;
let host: HTMLDivElement;
let decide: () => Promise<unknown>;
function Decision() {
  const mutation = useMutation({ mutationKey: ASSET_DECISION_KEY, mutationFn: async () => ({ ok: true }) });
  const { mutateAsync } = mutation;
  // Handed out after the render, as a page would call it from an event.
  useEffect(() => {
    decide = () => mutateAsync();
  }, [mutateAsync]);
  return null;
}
const mount = (assetId = ASSET) =>
  act(async () => root.render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><Decision /><EvidencePhotosCard key={assetId} assetId={assetId} /></QueryClientProvider></I18nextProvider>));
const body = () => host.textContent ?? '';
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label);
const thumbs = () => [...host.querySelectorAll<HTMLImageElement>('ul img')];
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const showPhotos = async () => {
  await act(async () => button('Show photos')!.click());
  await settle();
};

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  mocks.api.mockReset();
  mocks.apiBlob.mockReset();
  created.length = revoked.length = 0;
  metadata = () => meta();
  viewAnswer = () => view();
  frameAnswer = async () => new Blob(['x'], { type: 'image/jpeg' });
  mocks.api.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (options?.method === 'POST') return viewAnswer();
    if (path === `/admin/assets/${ASSET}/evidence`) return metadata();
    throw new Error(`unexpected ${path}`);
  });
  mocks.apiBlob.mockImplementation(async (path: string) => frameAnswer(Number(path.split('/').pop())));
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${++n}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
});

describe('EvidencePhotosCard: closed by default', () => {
  it('shows what is kept (date, expiry, count, consent, AI use, whether opened) and requests no photo and no look', async () => {
    await mount();
    await settle();
    expect(body()).toContain('Shot: @2026-11-10T08:00');
    expect(body()).toContain('Kept until: @2026-12-10T08:00');
    expect(body()).toContain('9 photos');
    expect(body()).toContain('Consent text version: 2');
    expect(body()).toContain('The AI judge may use this set.');
    expect(body()).toContain('You have not opened this set.');
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api.mock.calls[0]![0]).toBe(`/admin/assets/${ASSET}/evidence`);
    expect(posts()).toEqual([]);
    expect(frameCalls()).toEqual([]);
    expect(host.querySelectorAll('img')).toHaveLength(0);
    expect(host.querySelector('dialog')!.open).toBe(false);
  });

  it('says before the click that the look is recorded, and the button points to that sentence', async () => {
    await mount();
    await settle();
    const show = button('Show photos')!;
    const sentence = document.getElementById(show.getAttribute('aria-describedby')!)!;
    expect(sentence.textContent).toBe('When you open the photos, your first look at this set is written to the audit log.');
    expect(sentence.compareDocumentPosition(show) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('an admin who opened the set before reads when, and that opening again writes nothing new', async () => {
    metadata = () => meta({ sets: [set({ viewedByMe: true, viewedAt: '2026-11-12T09:00:00.000Z', aiUsable: false })] });
    await mount();
    await settle();
    expect(body()).toContain('You first opened this set on @2026-11-12T09:00.');
    expect(body()).toContain('Your first look at this set was written to the audit log on @2026-11-12T09:00; opening it again writes nothing new.');
    expect(body()).toContain('The AI judge may not use this set (older consent text version).');
  });

  it('while the metadata loads it says so', async () => {
    let release!: (value: AdminAssetEvidence) => void;
    metadata = () => new Promise((resolve) => { release = resolve; });
    await mount();
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Loading…');
    await act(async () => release(meta()));
    await settle();
    expect(button('Show photos')).toBeDefined();
  });

  it('a failed load of the metadata has its own sentence and a retry', async () => {
    metadata = () => Promise.reject(apiError(500, 'ERROR'));
    await mount();
    await settle();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('The photo information could not be loaded.');
    expect(button('Show photos')).toBeUndefined();
    metadata = () => meta();
    await act(async () => button('Retry')!.click());
    await settle();
    expect(button('Show photos')).toBeDefined();
  });
});

describe('EvidencePhotosCard: nothing to show', () => {
  it('no live set: says why there can be none', async () => {
    metadata = () => meta({ sets: [] });
    await mount();
    await settle();
    expect(body()).toContain('No photos are kept for this scan (not consented, consent withdrawn, expired or deleted after approval).');
    expect(host.querySelector('button')).toBeNull();
  });

  it('storage off: says so, and offers no button even when a set is listed', async () => {
    metadata = () => meta({ storage: 'OFF' });
    await mount();
    await settle();
    expect(body()).toContain('Photo storage is switched off.');
    expect(host.querySelector('button')).toBeNull();
  });

  it('a role that cannot decide on a model sees counts and dates only: no button, and no request for a look or a photo', async () => {
    metadata = () => meta({ canViewFrames: false });
    await mount();
    await settle();
    expect(body()).toContain('9 photos');
    expect(body()).toContain('Kept until: @2026-12-10T08:00');
    expect(body()).toContain('Your role cannot view shoot photos.');
    expect(host.querySelector('button')).toBeNull();
    expect(body()).not.toContain('audit log');
    expect(posts()).toEqual([]);
    expect(frameCalls()).toEqual([]);
  });
});

describe('EvidencePhotosCard: "Show photos"', () => {
  it('records the look with one POST and only then fetches the frames, as bytes with the client\'s bearer helper', async () => {
    await mount();
    await settle();
    expect(frameCalls()).toEqual([]);
    await showPhotos();
    expect(posts()).toEqual([`/admin/assets/${ASSET}/evidence/${SET}/view`]);
    expect(frameCalls().sort()).toEqual(Array.from({ length: 9 }, (_, index) => `/admin/assets/${ASSET}/evidence/${SET}/frames/${index}`));
    // The POST came before the first frame request.
    const post = mocks.api.mock.invocationCallOrder[mocks.api.mock.calls.findIndex(([, o]) => (o as { method?: string } | undefined)?.method === 'POST')]!;
    expect(Math.min(...mocks.apiBlob.mock.invocationCallOrder)).toBeGreaterThan(post);
    expect(thumbs()).toHaveLength(9);
    expect(thumbs().map((img) => img.alt)).toEqual(Array.from({ length: 9 }, (_, index) => `Photo ${index + 1} of 9 from the shoot`));
    expect(thumbs().every((img) => img.src.startsWith('blob:test/'))).toBe(true);
    expect(body()).toContain('This look was written to the audit log.');
    expect(body()).toContain('You first opened this set on @2026-11-15T12:00.');
    expect(body()).toContain('Kept until: @2026-12-10T08:00');
  });

  it('a later look writes nothing and the card does not claim it did', async () => {
    viewAnswer = () => view({ firstView: false, viewedAt: '2026-11-12T09:00:00.000Z' });
    await mount();
    await settle();
    await showPhotos();
    expect(body()).not.toContain('This look was written');
    expect(body()).toContain('You first opened this set on @2026-11-12T09:00.');
  });

  it('loads four frames at a time', async () => {
    const pending: (() => void)[] = [];
    frameAnswer = () => new Promise((resolve) => pending.push(() => resolve(new Blob(['x']))));
    await mount();
    await settle();
    await showPhotos();
    expect(frameCalls()).toHaveLength(4);
    expect(thumbs()).toHaveLength(0);
    await act(async () => pending.shift()!());
    await settle();
    expect(frameCalls()).toHaveLength(5);
    expect(thumbs()).toHaveLength(1);
    while (pending.length > 0) {
      await act(async () => pending.shift()!());
      await settle();
    }
    expect(frameCalls()).toHaveLength(9);
    expect(thumbs()).toHaveLength(9);
  });

  it('a thumbnail opens the photo at full size in a native dialog, which closes again', async () => {
    await mount();
    await settle();
    await showPhotos();
    const dialog = host.querySelector('dialog')!;
    expect(dialog.querySelector('img')).toBeNull();
    await act(async () => thumbs()[2]!.closest('button')!.click());
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('img')!.alt).toBe('Photo 3 of 9 from the shoot');
    expect(dialog.querySelector('img')!.src).toBe(thumbs()[2]!.src);
    expect(dialog.getAttribute('aria-label')).toBe('Photo 3 of 9 from the shoot');
    await act(async () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Close')!.click());
    expect(dialog.open).toBe(false);
    expect(dialog.querySelector('img')).toBeNull();
  });

  it('there is no way to download: no link, no download attribute', async () => {
    await mount();
    await settle();
    await showPhotos();
    expect(host.querySelectorAll('a, [download]')).toHaveLength(0);
    expect(thumbs().every((img) => img.getAttribute('draggable') === 'false')).toBe(true);
  });
});

describe('EvidencePhotosCard: the photos do not outlive the set', () => {
  const opened = async () => {
    await mount();
    await settle();
    await showPhotos();
    expect(created).toHaveLength(9);
    expect(revoked).toEqual([]);
  };
  const allRevoked = () => expect([...revoked].sort()).toEqual([...created].sort());

  it('unmount revokes every object URL', async () => {
    await opened();
    await act(async () => root.unmount());
    root = createRoot(host);
    allRevoked();
  });

  it('a successful approve or reject clears the photos at once and revokes every URL', async () => {
    await opened();
    await act(async () => { await decide(); });
    await settle();
    expect(thumbs()).toHaveLength(0);
    expect(host.querySelector('dialog')!.open).toBe(false);
    allRevoked();
  });

  it('a refetch that no longer lists the set clears the photos and revokes every URL', async () => {
    await opened();
    metadata = () => meta({ sets: [] });
    await act(async () => { await client.invalidateQueries({ queryKey: ['admin', 'catalog'] }); });
    await settle();
    expect(thumbs()).toHaveLength(0);
    expect(body()).toContain('No photos are kept for this scan');
    allRevoked();
  });

  it('a 404 on any frame switches the whole card to "No photos are kept": every loaded photo goes and is revoked', async () => {
    // Frame 0 loads, frame 1 is gone, the others are still on their way.
    frameAnswer = (index) => (index === 0 ? Promise.resolve(new Blob(['x'])) : index === 1 ? Promise.reject(apiError(404, 'NOT_FOUND')) : new Promise<Blob>(() => {}));
    await mount();
    await settle();
    await showPhotos();
    expect(created).toHaveLength(1);
    expect(thumbs()).toHaveLength(0);
    expect(body()).toContain('No photos are kept for this scan.');
    expect(button('Show photos')).toBeUndefined();
    allRevoked();
    // No frame is asked for after the 404, and the requests still under way were aborted.
    expect(frameCalls().length).toBeLessThan(9);
    const signals = mocks.apiBlob.mock.calls.map(([, options]) => (options as { signal: AbortSignal }).signal);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it('"Hide photos" closes the card again and revokes every URL', async () => {
    await opened();
    await act(async () => button('Hide photos')!.click());
    expect(thumbs()).toHaveLength(0);
    expect(button('Show photos')).toBeDefined();
    allRevoked();
  });

  it('a frame that arrives after the photos were dropped is thrown away', async () => {
    const pending: (() => void)[] = [];
    frameAnswer = () => new Promise((resolve) => pending.push(() => resolve(new Blob(['x']))));
    await mount();
    await settle();
    await showPhotos();
    await act(async () => button('Hide photos')!.click());
    await act(async () => pending.forEach((release) => release()));
    await settle();
    expect(created).toEqual([]);
    expect(thumbs()).toHaveLength(0);
  });
});

describe('EvidencePhotosCard: each refusal has its own sentence', () => {
  const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((a) => a.textContent);

  it.each([
    [429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.'],
    [503, 'EVIDENCE_STORAGE_UNAVAILABLE', 'Photo storage is not available right now.'],
    [403, 'EVIDENCE_ROLE_FORBIDDEN', 'Your role cannot view shoot photos.'],
    [500, 'ERROR', 'The photos could not be opened.'],
  ])('"Show photos" refused with %i %s', async (status, code, sentence) => {
    viewAnswer = () => Promise.reject(apiError(status, code));
    await mount();
    await settle();
    await showPhotos();
    expect(alerts()).toEqual([sentence]);
    expect(frameCalls()).toEqual([]);
    expect(thumbs()).toHaveLength(0);
    expect(button('Show photos')!.disabled).toBe(false);
  });

  it('"Show photos" answered 404: the set is gone', async () => {
    viewAnswer = () => Promise.reject(apiError(404, 'NOT_FOUND'));
    await mount();
    await settle();
    await showPhotos();
    expect(body()).toContain('No photos are kept for this scan.');
    expect(frameCalls()).toEqual([]);
  });

  it('a frame answered 403 EVIDENCE_VIEW_REQUIRED: the photos close and the card says the set has to be opened first', async () => {
    frameAnswer = async () => { throw apiError(403, 'EVIDENCE_VIEW_REQUIRED'); };
    await mount();
    await settle();
    await showPhotos();
    expect(alerts()).toEqual(['The set has to be opened, and the first look recorded, before its photos are shown. Press "Show photos" again.']);
    expect(thumbs()).toHaveLength(0);
    expect(button('Show photos')).toBeDefined();
  });

  it.each([
    [429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.'],
    [503, 'EVIDENCE_STORAGE_UNAVAILABLE', 'Photo storage is not available right now.'],
  ])('a frame answered %i: the loaded photos stay, the sentence is shown and "Load the rest" asks only for the missing ones', async (status, code, sentence) => {
    let fail = true;
    frameAnswer = async (index) => {
      if (fail && index >= 4) throw apiError(status, code);
      return new Blob(['x']);
    };
    await mount();
    await settle();
    await showPhotos();
    expect(alerts()).toContain(sentence);
    expect(thumbs()).toHaveLength(4);
    const before = frameCalls().length;
    fail = false;
    await act(async () => button('Load the rest')!.click());
    await settle();
    expect(thumbs()).toHaveLength(9);
    expect(frameCalls().slice(before).map((path) => Number(path.split('/').pop())).sort()).toEqual([4, 5, 6, 7, 8]);
    expect(alerts()).toEqual([]);
    expect(revoked).toEqual([]);
  });

  it('one frame that fails for another reason is marked and the rest load', async () => {
    frameAnswer = async (index) => {
      if (index === 3) throw apiError(500, 'ERROR');
      return new Blob(['x']);
    };
    await mount();
    await settle();
    await showPhotos();
    expect(thumbs()).toHaveLength(8);
    expect(alerts()).toEqual(['Could not be loaded']);
  });
});
