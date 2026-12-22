// @vitest-environment jsdom
import { CAPTURE_ADVICE_TEXTS } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { CAPTURE_HOLD_SENTENCES_RELEASED, UNREAD_VENDOR_SENTENCES_RELEASED } from '../../lib/unreadSentences';
import { testI18n } from '../../test-i18n';
import { VendorModelPage } from './VendorModelPage';

/** OC-09 W3 and W6v on the vendor model page: the advice card, the repair's before/after, and the list's polling. */
const mocks = vi.hoisted(() => ({
  assets: undefined as Record<string, unknown>[] | undefined,
  assetsError: false,
  productError: false,
  refetch: vi.fn(),
  fetchedAt: 0,
  embedded: false,
  options: undefined as { tips?: boolean } | undefined,
  recheck: { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown, variables: undefined as { assetId: string } | undefined },
}));
vi.mock('../../embed/host', () => ({ isEmbedded: () => mocks.embedded, postToHost: vi.fn() }));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canPublish: true, canWrite: true }) }));
vi.mock('../../vendor/products.api', () => ({
  useVendorProduct: () => ({ data: { id: 'p', name: 'Sandalye', width: 0.5, depth: 0.5, height: 0.9 }, isPending: false, isError: mocks.productError }),
  useVendorAssets: (_id: string, options?: { tips?: boolean }) => (mocks.options = options, {
    data: mocks.assets ? { budget: { maxTriangles: 50000, maxFileBytes: 5e6, maxTexturePx: 2048 }, assets: mocks.assets } : undefined,
    isPending: false, isError: mocks.assetsError, refetch: mocks.refetch, dataUpdatedAt: mocks.fetchedAt,
  }),
  useUploadAsset: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMakeAssetCurrent: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  useRecheckAssetSize: () => mocks.recheck,
}));
vi.mock('../../vendor/model.api', () => ({ useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }) }));
// OC-10a part 11: the link asks the API whether the photo model is open; it has its own tests.
vi.mock('./photoModel/PhotoModelLink', () => ({ PhotoModelLink: () => null }));
vi.mock('./photoModel/VendorModelStatus', () => ({ VendorModelLine: () => null }));
vi.mock('../../api/client', () => ({ isApiError: (error: unknown) => !!error && typeof error === 'object' && 'code' in error }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'p' }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
const previews = (n: number, phases: readonly string[]) =>
  Object.fromEntries(phases.map((phase) => [phase, VIEWS.map((view) => ({ view, width: 256, height: 256, contentType: 'image/webp', url: `https://storage.test/review/${phase}/${view}.webp?X-Amz-Signature=${n}` }))]));
const repairReview = (n: number, phases: readonly string[]) => ({
  sourceAssetId: 'root', state: 'DONE', analysis: { openBase: true, strategy: 'CAP', skipReasons: [], boundaryEdgeCount: 12, nonManifoldEdgeCount: 3 }, previews: previews(n, phases),
});
/** One version as `GET vendor/products/:id/assets` sends it. */
const asset = (extra: Record<string, unknown> = {}) => ({
  id: 'a1', productId: 'p', tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', glbUrl: null, usdzUrl: null, thumbnailUrl: null, triangleCount: 10, fileSize: 100,
  boundsWidth: 0.5, boundsDepth: 0.5, boundsHeight: 0.9, reviewedAt: null, updatedAt: '2026-11-15T11:50:00.000Z', recessDepth: null, recessShape: null,
  version: 1, status: 'ADMIN_REVIEW', rejectionReason: null, isCurrent: false, createdAt: new Date().toISOString(), ...extra,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const render = (assets: Record<string, unknown>[] | undefined) => {
  mocks.assets = assets;
  return act(async () => root.render(<I18nextProvider i18n={i18n}><MemoryRouter><VendorModelPage /></MemoryRouter></I18nextProvider>));
};
const card = () => host.querySelector('[data-testid="ai-advice"]');
const renders = () => host.querySelector('[data-testid="repair-renders"]');
const images = () => [...host.querySelectorAll('img')];

beforeAll(async () => {
  i18n = await testI18n('en');
});
const consoleError = vi.spyOn(console, 'error');
beforeEach(() => {
  consoleError.mockClear();
  mocks.assetsError = mocks.productError = false;
  mocks.refetch.mockReset();
  mocks.fetchedAt = Date.now();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  // The new cards share a parent with keyed siblings: no duplicate-key (or any other) React error.
  expect(consoleError.mock.calls.map((call) => String(call[0]))).toEqual([]);
});

it('the advice card stands right under the publish lock, for the selected version', async () => {
  await render([asset({ aiReview: { status: 'DONE', band: 'NEEDS_WORK', advice: [{ code: 'RESHOOT_SLOWER', params: {} }] } })]);
  expect(card()!.textContent).toBe(`Tips for this scanNeeds work${CAPTURE_ADVICE_TEXTS.en.RESHOOT_SLOWER as string}These are tips. Our team reviews your model and decides.`);
  // The lock box is the element just before it.
  expect(card()!.previousElementSibling!.textContent).toContain('Publish lock');
});

it('no card without a review; the pending line while one is awaited', async () => {
  await render([asset()]);
  expect(card()).toBeNull();
  await render([asset({ aiReview: null })]);
  expect(card()).toBeNull();
  await render([asset({ aiReview: { status: 'PENDING' } })]);
  expect(card()!.querySelector('[role="status"]')!.textContent).toBe('Tips for this scan are being prepared.');
  // Another version, 45 minutes old: its age decides, not how long the page has been open.
  await render([asset({ id: 'a0', aiReview: { status: 'PENDING' }, createdAt: new Date(Date.now() - 45 * 60_000).toISOString() })]);
  expect(card()!.textContent).toBe('Tips for this scanTips are not ready yet.');
});

it('each version shows its own tips: picking another version in the history changes the card', async () => {
  await render([
    asset({ id: 'a2', version: 2, aiReview: { status: 'DONE', advice: [{ code: 'MORE_LIGHT', params: {} }] } }),
    asset({ id: 'a1', version: 1, aiReview: { status: 'DONE', advice: [{ code: 'CLEAR_SURROUNDINGS', params: {} }] } }),
  ]);
  expect(card()!.textContent).toContain(CAPTURE_ADVICE_TEXTS.en.MORE_LIGHT as string);
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('v1'))!.click());
  expect(card()!.textContent).toContain(CAPTURE_ADVICE_TEXTS.en.CLEAR_SURROUNDINGS as string);
  expect(card()!.textContent).not.toContain(CAPTURE_ADVICE_TEXTS.en.MORE_LIGHT as string);
});

it('rule 12: nothing of a judgement but tips and band reaches the page, whatever the response carries', async () => {
  await render([asset({
    aiReview: { status: 'DONE', band: 'RESHOOT', advice: [{ code: 'MORE_LIGHT', params: {} }], score: 34, flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }], noteTr: 'Arka yüzde delik var.', model: 'judge-model-x', promptVersion: 'judge-v3' },
    repairReview: repairReview(1, ['before', 'after']),
  })]);
  expect(host.textContent).not.toMatch(/34|HOLE|major|delik|judge-model-x|judge-v3|boundaryEdge|CAP\b/);
  expect(card()!.textContent).toContain('Re-shoot recommended');
});

it('a failed background refetch leaves the page as it was; a list that never loaded shows the error', async () => {
  await render([asset({ aiReview: { status: 'PENDING' } })]);
  const before = host.innerHTML;
  mocks.assetsError = true;
  await render(mocks.assets);
  expect(host.innerHTML).toBe(before);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  mocks.productError = true; // a failed product refetch with its data kept does not replace the page either
  await render(mocks.assets);
  expect(host.innerHTML).toBe(before);
  // Never loaded: the error replaces the page, with a retry.
  await render(undefined);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(card()).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
});

it('W6v: a repaired version (both phases) shows before and after under the preview, with the neutral caption and no analysis numbers', async () => {
  await render([asset({ repairReview: repairReview(1, ['before', 'after']) })]);
  expect(renders()!.querySelector('h3')!.textContent).toBe('Before and after the repair');
  expect([...renders()!.querySelectorAll('figcaption')].map((c) => c.textContent)).toEqual(['Before repair', 'After repair']);
  expect(images()).toHaveLength(12);
  expect(renders()!.textContent).toContain("Views follow the file's axes.");
  expect(renders()!.textContent).not.toMatch(/\d/);
  // It is inside the preview section, after the model's box.
  const preview = [...host.querySelectorAll('h2')].find((h) => h.textContent?.includes('v1'))!.closest('section')!;
  expect(preview.contains(renders())).toBe(true);
});

it.each([
  ['one phase only (an unrepaired scan)', { repairReview: repairReview(1, ['before']) }],
  ['only the after phase', { repairReview: repairReview(1, ['after']) }],
  ['no previews', { repairReview: { previews: {} } }],
  ['no repairReview', {}],
])('W6v: %s: no viewer, and nothing is said', async (_name, extra) => {
  await render([asset(extra)]);
  expect(renders()).toBeNull();
  expect(images()).toHaveLength(0);
  expect(host.textContent).not.toMatch(/render|Before repair|Renders of the scan/i);
});

it('W6v: the list\'s polling brings new links every time; no image is loaded a second time', async () => {
  await render([asset({ aiReview: { status: 'PENDING' }, repairReview: repairReview(1, ['before', 'after']) })]);
  const first = images();
  for (const n of [2, 3, 4]) await render([asset({ aiReview: { status: 'PENDING' }, repairReview: repairReview(n, ['before', 'after']) })]);
  // The poll that brings the finished tips changes the card and still no image.
  await render([asset({ aiReview: { status: 'DONE', advice: [{ code: 'MORE_LIGHT', params: {} }] }, repairReview: repairReview(5, ['before', 'after']) })]);
  expect(card()!.textContent).toContain(CAPTURE_ADVICE_TEXTS.en.MORE_LIGHT as string);
  expect(images()).toEqual(first);
  expect(images().every((img) => img.src.endsWith('X-Amz-Signature=1'))).toBe(true);
});

it('W6v: a render that failed offers a retry that refetches the list; another version shows its own renders', async () => {
  await render([asset({ repairReview: repairReview(1, ['before', 'after']) })]);
  await act(async () => { images()[0]!.dispatchEvent(new Event('error')); });
  const retry = renders()!.querySelector<HTMLButtonElement>('[data-review-image-failed] button')!;
  expect(retry.className).toMatch(/\bmin-h-11\b/);
  await act(async () => retry.click());
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
  await render([asset({ id: 'a2', version: 2, repairReview: repairReview(7, ['before', 'after']) }), asset({ repairReview: repairReview(8, ['before', 'after']) })]);
  expect(images()).toHaveLength(12);
  expect(images().every((img) => img.src.endsWith('X-Amz-Signature=7'))).toBe(true);
});

it('the model page asks its list to keep looking for tips (the other pages do not)', async () => {
  await render([asset()]);
  expect(mocks.options).toEqual({ tips: true });
});

it('W6v: picking a version whose links come from an answer older than four minutes refetches the list once; a fresh answer does not', async () => {
  const versions = [asset({ id: 'a2', version: 2, repairReview: repairReview(1, ['before', 'after']) }), asset({ repairReview: repairReview(1, ['before', 'after']) })];
  await render(versions);
  expect(mocks.refetch).not.toHaveBeenCalled();
  // The answer on the page is five minutes old when the vendor picks version 1: its render links have expired.
  mocks.fetchedAt = Date.now() - 5 * 60_000;
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('v1'))!.click());
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
  // Re-renders of the same version (the refetch's answer, a poll) do not ask again.
  await render(versions);
  await render(versions);
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
  // Back to version 2 with an answer three minutes old: no refetch.
  mocks.fetchedAt = Date.now() - 3 * 60_000;
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('v2'))!.click());
  expect(mocks.refetch).toHaveBeenCalledTimes(1);
});

it('W6v: an old answer refetches nothing for a version without both phases (no renders are about to be shown)', async () => {
  mocks.fetchedAt = Date.now() - 10 * 60_000;
  await render([asset({ repairReview: repairReview(1, ['before']) })]);
  expect(mocks.refetch).not.toHaveBeenCalled();
});

const closedSide = (advice: unknown[]) => ({ suspected: true, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], side: null, phone: 'NO_SCAN_PASS', advice });
it('OC-07 07e: the closed-side advice is shown through the shared advice texts (a shipped code proves the wiring)', async () => {
  await render([asset({ repairReview: { ...repairReview(1, ['before']), closedSide: closedSide([{ code: 'RESHOOT_SIDE_PASS', params: {} }]) } })]);
  expect(host.textContent).toContain(CAPTURE_ADVICE_TEXTS.en.RESHOOT_SIDE_PASS as string);
});
describe('OC-00 rule 28 (b): checking a size rejection again against the corrected listing', () => {
  const sizeOnly = JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { model: '0.50 × 0.50 × 0.90', listing: '1.00 × 1.00 × 1.80', units: 0 } }], text: 'x' });
  const rejected = (extra: Record<string, unknown> = {}) => asset({ status: 'REJECTED', rejectionReason: sizeOnly, ...extra });
  beforeEach(() => { mocks.recheck = { mutate: vi.fn(), isPending: false, isError: false, error: null, variables: undefined }; });
  it('beside the version the API offers it for: the size sentence and the button, which re-checks that version', async () => {
    await render([rejected({ sizeRecheck: true })]);
    const box = host.querySelector('[data-testid="size-recheck-a1"]')!;
    expect(box.textContent).toContain('The listed size is now 0.50 × 0.50 × 0.90 m. You can have the scan checked against it without scanning again.');
    await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Check against the new size')!.click());
    expect(mocks.recheck.mutate).toHaveBeenCalledWith({ id: 'p', assetId: 'a1' });
  });
  it('nothing where the API does not offer it (another rejection, an older API, a version in review)', async () => {
    await render([rejected({ sizeRecheck: false }), rejected({ id: 'a0', version: 0 }), asset({ id: 'a2', version: 2 })]);
    expect(host.querySelector('[data-testid^="size-recheck-"]')).toBeNull();
    expect(host.textContent).not.toContain('Check against the new size');
  });
  it.each(['ASSET_RECHECK_BUSY', 'ASSET_RECHECK_FILE_GONE', 'ASSET_RECHECK_NOT_ALLOWED', 'QUEUE_UNAVAILABLE'])(
    'OC-00 rule 31: a refusal (%s) reads as its own owner-approved sentence under that version, in both languages', async (code) => {
      // released by the owner 2026-11-16 (plan rule 31)
      expect(UNREAD_VENDOR_SENTENCES_RELEASED).toBe(true);
      mocks.recheck = { mutate: vi.fn(), isPending: false, isError: true, error: { code, statusCode: code === 'QUEUE_UNAVAILABLE' ? 503 : 409 }, variables: { assetId: 'a1' } };
      const english = i18n;
      try {
        for (const [lng, locale] of [['en', en], ['tr', tr]] as const) {
          i18n = await testI18n(lng);
          await render([rejected({ sizeRecheck: true })]);
          const own = (locale.vendorModel.recheck.errors as Record<string, string>)[code]!;
          expect(own).toBeTruthy();
          expect(host.querySelector('[data-testid="size-recheck-a1"] [role="alert"]')!.textContent).toBe(own);
          expect(host.textContent).not.toContain(locale.common.error);
        }
      } finally {
        i18n = english;
      }
    });
});

it('OC-07 07e: SIDE_NOT_SHOT, released (owner-approved 2026-11-15), shows its sentence; no other field of the flag shows', async () => {
  await render([asset({ repairReview: { ...repairReview(1, ['before']), closedSide: closedSide([{ code: 'SIDE_NOT_SHOT', params: {} }]) } })]);
  const page = host.textContent ?? '';
  expect(page).toContain('One side of the product seems not to have been shot; the model may not be right on that side. If you can shoot that side too, shoot again.');
  expect(page).toContain(CAPTURE_ADVICE_TEXTS.en.SIDE_NOT_SHOT as string);
  expect(page).not.toMatch(/SIDE_NOT_SHOT|CLOSED_SIDE|PHONE_NO_SCAN_PASS|NO_SCAN_PASS|captureAdvice\./);
});

describe('OC-11 A: a scan the score gate holds, its sentences released (rule 31)', () => {
  const held = { status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }], hold: { reason: 'LOW_SCORE' } };
  it('shows the tips, the hold title and body, "earlier shoot" on an older held version, and no publish lock, no "in review", no "our team decides"', async () => {
    // released by the owner 2026-11-16 (plan rule 31)
    expect(CAPTURE_HOLD_SENTENCES_RELEASED).toBe(true);
    const english = i18n;
    try {
      for (const [lng, locale] of [['en', en], ['tr', tr]] as const) {
        i18n = await testI18n(lng);
        await render([asset({ id: 'a2', version: 2, aiReview: held }), asset({ id: 'a1', version: 1, aiReview: held })]);
        const page = host.textContent ?? '';
        const hold = locale.vendorModel.hold;
        for (const key of ['title', 'body', 'reshoot', 'earlier'] as const) expect(hold[key]).toBeTruthy();
        expect(card()).not.toBeNull();
        expect(page).toContain(CAPTURE_ADVICE_TEXTS[lng].RESHOOT_SIDE_PASS as string);
        // The hold box stands in place of the publish lock: its title and body; "shoot again" only inside the app.
        expect(host.querySelector('[data-testid="capture-hold"]')!.textContent).toBe(`${hold.title}${hold.body}`);
        expect(page).not.toContain(hold.reshoot);
        // The version history: the newest held scan reads the hold title, an older one "earlier shoot".
        const version = (n: number) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(`v${n} · `))!.textContent!;
        expect(version(2).startsWith(`v2 · ${hold.title} · `)).toBe(true);
        expect(version(1).startsWith(`v1 · ${hold.earlier} · `)).toBe(true);
        expect(page).not.toContain(locale.vendorModel.ai.decides);
        expect(page).not.toContain(locale.vendorModel.lock.ADMIN_REVIEW.title);
        expect(page).not.toContain(locale.vendorModel.lock.ADMIN_REVIEW.body);
        expect(page).not.toContain(`· ${locale.vendorModel.version.ADMIN_REVIEW} ·`);
      }
    } finally {
      i18n = english;
    }
  });
  it.each([['1', true], ['', false]] as const)('OC-19: inside the app, "shoot again" shows only with the scan build flag on (VITE_OBJECT_CAPTURE_SCAN=%j)', async (flag, shown) => {
    vi.stubEnv('VITE_OBJECT_CAPTURE_SCAN', flag);
    mocks.embedded = true;
    try {
      await render([asset({ aiReview: held })]);
      expect(host.querySelector('[data-testid="capture-hold"]')).not.toBeNull();
      expect((host.textContent ?? '').includes(en.vendorModel.hold.reshoot)).toBe(shown);
    } finally { mocks.embedded = false; vi.unstubAllEnvs(); }
  });
  it('an unheld scan in review is shown as before', async () => {
    await render([asset({ aiReview: { status: 'DONE', advice: held.advice } })]);
    const page = host.textContent ?? '';
    expect(page).toContain(en.vendorModel.ai.decides);
    expect(page).toContain(en.vendorModel.lock.ADMIN_REVIEW.title);
    expect(page).toContain(`· ${en.vendorModel.version.ADMIN_REVIEW} ·`);
  });
});
