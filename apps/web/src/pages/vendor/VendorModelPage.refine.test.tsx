// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type * as ReactRouter from 'react-router';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import type * as Unread from '../../lib/unreadSentences';
import { testI18n } from '../../test-i18n';
import type { VendorAsset } from '../../vendor/products.api';
import { refineViewOf, refinementOf, vendorVisibleAssets } from '../../vendor/refinement';
import { VendorModelPage } from './VendorModelPage';

/** OC-11 slice 2b on the vendor model page: rule 32 c's gating, RQ3's raw state, and the held-back sentences (rule 29). */
const mocks = vi.hoisted(() => ({ assets: [] as Record<string, unknown>[], released: false }));
vi.mock('../../lib/unreadSentences', async (original) => ({
  ...(await original<typeof Unread>()),
  get CAPTURE_REFINE_SENTENCES_RELEASED() { return mocks.released; },
}));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: ({ url }: { url: string }) => <div data-testid="model-canvas" data-url={url} /> }));
vi.mock('../../embed/host', () => ({ isEmbedded: () => false, postToHost: vi.fn() }));
vi.mock('../../vendor/access', () => ({ useVendorAccess: () => ({ canPublish: true, canWrite: true }) }));
vi.mock('../../vendor/products.api', () => ({
  useVendorProduct: () => ({ data: { id: 'p', name: 'Sandalye', width: 0.5, depth: 0.5, height: 0.9 }, isPending: false, isError: false }),
  useVendorAssets: () => ({
    data: { budget: { maxTriangles: 50000, maxFileBytes: 5e6, maxTexturePx: 2048 }, assets: mocks.assets },
    isPending: false, isError: false, refetch: vi.fn(), dataUpdatedAt: Date.now(),
  }),
  useUploadAsset: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMakeAssetCurrent: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  useRecheckAssetSize: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, variables: undefined }),
}));
vi.mock('../../vendor/model.api', () => ({ useSetAssetRecess: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null, isSuccess: false }) }));
vi.mock('./photoModel/PhotoModelLink', () => ({ PhotoModelLink: () => null }));
vi.mock('./photoModel/VendorModelStatus', () => ({ VendorModelLine: () => null }));
vi.mock('../../api/client', () => ({ isApiError: () => false }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'p' }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const version = (extra: Record<string, unknown> = {}) => ({
  id: 'root', productId: 'p', tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', glbUrl: null, usdzUrl: null, thumbnailUrl: null, triangleCount: 10, fileSize: 100,
  boundsWidth: 0.5, boundsDepth: 0.5, boundsHeight: 0.9, reviewedAt: null, updatedAt: '2026-11-16T11:50:00.000Z', recessDepth: null, recessShape: null,
  version: 1, status: 'ADMIN_REVIEW', rejectionReason: null, isCurrent: false, createdAt: '2026-11-16T11:40:00.000Z', repairSourceAssetId: null, ...extra,
});
const rootGlb = 'https://assets.test/root.glb';
const childGlb = 'https://assets.test/child.glb';
const root = (extra: Record<string, unknown> = {}) => version({ glbUrl: rootGlb, refinement: null, ...extra });
const child = (refinement: unknown, extra: Record<string, unknown> = {}) =>
  version({ id: 'child', version: 2, repairSourceAssetId: 'root', status: 'CONVERTING', createdAt: '2026-11-16T11:45:00.000Z', refinement, ...extra });
const versions = (list: Record<string, unknown>[]) => list as unknown as VendorAsset[];
const rawChild = (reason: string) => child({ state: 'RAW', reason }, {
  status: 'REJECTED', rejectionReason: JSON.stringify({ issues: [{ code: `REFINE_${reason}`, message: 'x' }], text: 'x' }),
});

let i18n: I18n;
let root_: Root;
let host: HTMLDivElement;
const render = async (assets: Record<string, unknown>[]) => {
  mocks.assets = assets;
  await act(async () => root_.render(<I18nextProvider i18n={i18n}><MemoryRouter><VendorModelPage /></MemoryRouter></I18nextProvider>));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); // the lazy 3D view
};
const canvas = () => host.querySelector('[data-testid="model-canvas"]')?.getAttribute('data-url') ?? null;
const previewText = () => host.querySelector('[data-testid="model-preview-text"]')?.textContent ?? null;
const note = () => host.querySelector('[data-testid="refine-note"]')?.textContent ?? null;
const history = () => [...host.querySelectorAll('[aria-pressed]')].map((button) => button.textContent ?? '');
const pick = (n: number) => act(async () => (host.querySelectorAll('[aria-pressed]')[n] as HTMLButtonElement).click());

beforeAll(async () => { i18n = await testI18n('en'); });
beforeEach(() => {
  mocks.released = false;
  host = document.createElement('div');
  document.body.append(host);
  root_ = createRoot(host);
});
afterEach(() => { act(() => root_.unmount()); host.remove(); });

describe('the refinement, read by code', () => {
  it('parses only the closed states', () => {
    expect([undefined, null, 'RAW', { state: 'X' }].map(refinementOf)).toEqual([null, null, null, null]);
    expect(refinementOf({ state: 'REFINED' })).toEqual({ state: 'REFINED', by: 'CLEANUP' });
    expect(refinementOf({ state: 'RAW', reason: 'NOTHING_TO_FIX', url: 'x' })).toEqual({ state: 'RAW', reason: 'NOTHING_TO_FIX' });
  });
  it('leaves out only a RAW refined child', () => {
    const list = [rawChild('NOTHING_TO_FIX'), child({ state: 'RUNNING' }, { id: 'c2' }), root(), version({ id: 'other', status: 'REJECTED' })];
    expect(vendorVisibleAssets(versions(list)).map((a) => a.id)).toEqual(['c2', 'root', 'other']);
  });
  it.each([
    ['NOTHING_TO_FIX', 'vendorModel.refine.nothing'], ['MAX_STEPS', 'vendorModel.refine.raw'], ['WATCH', 'vendorModel.refine.raw'],
    ['CALL_FAILED', 'vendorModel.refine.raw'], ['ADMIN_DECIDED', null],
  ])('a root whose child ended RAW %s: its own model, line %s', (reason, key) => {
    const [shown, ...rest] = versions([root(), rawChild(reason), root()]);
    expect(refineViewOf(shown!, rest)).toEqual({ hideModel: false, running: false, rawRoot: false, noteKey: key });
  });
  it('the drafted sentences exist in both languages', () => {
    for (const locale of [en, tr]) {
      expect(Object.keys(locale.vendorModel.refine).sort()).toEqual(['done', 'nothing', 'raw', 'running']);
      expect(typeof locale.vendorModel.version.raw).toBe('string');
    }
  });
});

describe('the model page with a refine run (rule 32 c)', () => {
  it.each([false, true])('RUNNING (released: %s): a progress state; the root\'s raw 3D view is not offered', async (released) => {
    mocks.released = released;
    // Even a running child whose row links a file shows no model until it is refined.
    await render([child({ state: 'RUNNING' }, { glbUrl: childGlb }), root()]);
    const running = released ? en.vendorModel.refine.running : en.vendorModel.processing;
    expect(previewText()).toBe(running);
    expect(canvas()).toBeNull();
    // The lock box says no "converted to GLB" for a run of up to 20 minutes.
    expect(host.textContent).not.toContain(en.vendorModel.lock.CONVERTING.body);
    expect(history()[1]).toContain(released ? en.vendorModel.version.raw : en.vendorModel.version.ADMIN_REVIEW);
    await pick(1); // the root, by hand
    expect(canvas()).toBeNull();
    expect(previewText()).toBe(running);
  });

  it.each([false, true])('REFINED (released: %s): the refined model is shown; the root\'s is not', async (released) => {
    mocks.released = released;
    await render([child({ state: 'REFINED', by: 'AI' }, { status: 'ADMIN_REVIEW', glbUrl: childGlb }), root()]);
    expect(canvas()).toBe(childGlb);
    expect(note()).toBe(released ? en.vendorModel.refine.done : null);
    expect(history()[1]).toContain(released ? en.vendorModel.version.raw : en.vendorModel.version.ADMIN_REVIEW);
    await pick(1);
    expect(canvas()).toBeNull();
    expect(previewText()).toBe(en.vendorModel.noPreview);
    expect(note()).toBeNull();
  });

  it('REFINED by the clean-up alone: no "compared with the photos" line, even released', async () => {
    mocks.released = true;
    await render([child({ state: 'REFINED', by: 'CLEANUP' }, { status: 'ADMIN_REVIEW', glbUrl: childGlb }), root()]);
    expect(canvas()).toBe(childGlb);
    expect(note()).toBeNull();
  });

  it('a refined child an admin turned down is an ordinary rejected version; the root\'s view is offered again', async () => {
    mocks.released = true;
    await render([child({ state: 'REFINED', by: 'AI' }, { status: 'REJECTED', reviewedAt: '2026-11-16T12:00:00.000Z', rejectionReason: 'Kötü' }), root()]);
    expect(history()).toHaveLength(2);
    expect(history()[0]).toContain(en.vendorModel.version.REJECTED);
    expect(history()[1]).not.toContain(en.vendorModel.version.raw);
    await pick(1);
    expect(canvas()).toBe(rootGlb);
  });

  it.each([
    [false, 'NOTHING_TO_FIX', null],
    [true, 'NOTHING_TO_FIX', en.vendorModel.refine.nothing],
    [true, 'DEADLINE', en.vendorModel.refine.raw],
    [true, 'NOT_FIXED', en.vendorModel.refine.raw],
  ])('RAW (released: %s, %s): no rejected version; the uploaded scan is shown, with its line once released', async (released, reason, line) => {
    mocks.released = released;
    await render([rawChild(reason), root()]);
    expect(history()).toHaveLength(1);
    expect(host.textContent).not.toContain(en.vendorModel.version.REJECTED);
    expect(host.textContent).not.toContain(en.vendorModel.lock.REJECTED.title);
    expect(history()[0]).toContain(en.vendorModel.version.ADMIN_REVIEW);
    expect(canvas()).toBe(rootGlb);
    expect(note()).toBe(line);
  });

  it('2026-11-26: a held scan carries no refinement line beside the hold (it read as the opposite)', async () => {
    mocks.released = true;
    await render([rawChild('NOTHING_TO_FIX'), root({ aiReview: { status: 'DONE', advice: [], band: null, hold: { reason: 'LOW_SCORE' } } })]);
    expect(canvas()).toBe(rootGlb);
    expect(note()).toBeNull();
  });

  it('flags off (no refinement on any version): the page as before, a repair child included', async () => {
    mocks.released = true; // even released, nothing of 2b shows without a refine run
    const v2child = version({ id: 'child', version: 2, repairSourceAssetId: 'root', status: 'REJECTED', rejectionReason: 'x' });
    await render([v2child, version({ glbUrl: rootGlb })]);
    expect(history()).toHaveLength(2);
    expect(history()[0]).toContain(en.vendorModel.version.REJECTED);
    await pick(1);
    expect(canvas()).toBe(rootGlb);
    expect(note()).toBeNull();
    expect(history()[1]).not.toContain(en.vendorModel.version.raw);
  });
});
