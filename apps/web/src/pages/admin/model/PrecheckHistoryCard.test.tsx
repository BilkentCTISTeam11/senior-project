// @vitest-environment jsdom
import { CAPTURE_ADVICE_TEXTS } from '@keyif/scene-schema';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminPrecheck, AdminPrecheckHistory } from '../../../admin/prechecks.api';
import type * as Client from '../../../api/client';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { testI18n } from '../../../test-i18n';
import { PrecheckHistoryCard } from './PrecheckHistoryCard';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
vi.mock('../../../admin/format', () => ({ formatDateTime: (iso: string | null | undefined) => (iso ? `@${iso.slice(0, 16)}` : '—') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const texts = CAPTURE_ADVICE_TEXTS.en as unknown as Record<string, string> & { route: Record<string, string>; blocker: Record<string, string> };
/** One pre-check as `adminPrecheck` builds it (apps/api/src/capture-ai/precheck-rules.ts). */
const precheck = (extra: Partial<AdminPrecheck> = {}): AdminPrecheck => ({
  id: 'pc-1', createdAt: '2026-11-14T10:00:00.000Z', source: 'PHOTOS', promptVersion: 'precheck-v2', model: 'precheck-model-x',
  read: { route: 'SCAN', complexity: 'MEDIUM', reflective: 'MAIN_SURFACE', blockers: ['CHROME'], frontal: true, frontRatio: 0.5234, conditions: ['MORE_LIGHT'], photoSlots: ['FRONT', null] },
  vendor: {
    id: 'pc-1', createdAt: '2026-11-14T10:00:00.000Z', source: 'PHOTOS', route: 'PHOTO', scanWarning: true, blockers: ['CHROME'], size: 'MISMATCH',
    advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }, { code: 'CHECK_SIZE', params: {} }, { code: 'MORE_LIGHT', params: {} }],
    photos: { slots: ['FRONT', null], missingFromThese: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']] },
  },
  declaredRatios: { widthOverHeight: 0.4, depthOverHeight: 0.25 },
  ...extra,
});
const history = (prechecks: AdminPrecheck[], extra: Partial<AdminPrecheckHistory> = {}): AdminPrecheckHistory => ({ productId: 'p1', declared: { width: 0.8, depth: 0.5, height: 2 }, limit: 20, prechecks, ...extra });

let i18n: I18n;
let client: QueryClient;
let root: Root;
let host: HTMLDivElement;
const mount = () => act(async () => root.render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><PrecheckHistoryCard productId="p1" /></QueryClientProvider></I18nextProvider>));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const show = async (answer: AdminPrecheckHistory | Error) => {
  mocks.api.mockImplementation(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  await mount();
  await settle();
};
const body = () => host.textContent ?? '';
const side = (name: 'vendor' | 'model', row = 0) => host.querySelectorAll(`[data-precheck-side="${name}"]`)[row]!;

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  mocks.api.mockReset();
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

describe('PrecheckHistoryCard', () => {
  it('asks for the product\'s last 20 pre-checks, once, and for nothing else', async () => {
    await show(history([precheck()]));
    expect(mocks.api.mock.calls.map(([path, options]) => [path, options])).toEqual([['/admin/products/p1/capture-prechecks?limit=20', undefined]]);
  });

  it('what the vendor was told, in the vendor\'s own words: the proposal, the warning with its blockers, the advice, the missing views', async () => {
    await show(history([precheck()]));
    const told = side('vendor');
    expect(told.querySelector('h3')!.textContent).toBe('Told to the vendor');
    expect(told.textContent).toContain(texts.route.PHOTO);
    expect(told.textContent).toContain('The scan warning was shown');
    expect(told.textContent).toContain(texts.blocker.CHROME);
    // The advice list is the shared component, in the order sent.
    expect([...told.querySelectorAll('ul.list-disc > li')].map((li) => li.textContent)).toEqual([texts.blocker.CHROME, texts.USE_PHOTO_ROUTE, texts.CHECK_SIZE, texts.MORE_LIGHT]);
    expect(told.textContent).toContain('Not in the checked photos: Front left diagonal / Front right diagonal, Side');
    expect(told.textContent).toContain('Size verdict (against the size declared now):does not fit');
  });

  it('beside it, what the model read: its own route, complexity, reflective, blockers, conditions, slots, frontal and the ratio against the declared ratios', async () => {
    await show(history([precheck()]));
    const read = side('model');
    expect(read.querySelector('h3')!.textContent).toBe('Read by the model');
    // The model said SCAN; the blocker rule made the proposal PHOTO. Both are on the page, each on its side.
    expect(read.textContent).toContain("The model's own route:scan");
    expect(side('vendor').textContent).not.toContain("The model's own route");
    expect(read.textContent).toContain('Complexity:medium');
    expect(read.textContent).toContain('Reflective surface:main surface');
    expect(read.textContent).toContain(`Scan blockers:${texts.blocker.CHROME}`);
    expect(read.textContent).toContain(`Shoot conditions:${texts.MORE_LIGHT}`);
    expect(read.textContent).toContain('Views of the photos:Front, unclear');
    expect(read.textContent).toContain('First photo straight at the front:yes');
    expect(read.textContent).toContain('Front face ratio (width / height):0.52; declared: width / height 0.40, depth / height 0.25');
    // Both sides stand in one grid that is two columns from 640 px and stacked below.
    expect(read.parentElement).toBe(side('vendor').parentElement);
    expect(read.parentElement!.className).toContain('sm:grid-cols-2');
    expect(read.parentElement!.className).not.toMatch(/(^| )grid-cols-2/);
  });

  it('says that the size verdict uses the size declared now, with that size', async () => {
    await show(history([precheck()]));
    expect(body()).toContain('The size verdict uses the size declared now, not the size of the day the check ran: 80 × 50 × 200 cm.');
  });

  it('each row has when, the source, the model and the prompt version; rows keep the order sent (newest first)', async () => {
    await show(history([
      precheck({ id: 'pc-3', createdAt: '2026-11-15T09:00:00.000Z', source: 'SCAN_FRAMES' }),
      precheck({ id: 'pc-2', createdAt: '2026-11-14T12:00:00.000Z', source: null }),
      precheck(),
    ]));
    const rows = [...host.querySelectorAll('[data-precheck]')];
    expect(rows.map((row) => row.getAttribute('data-precheck'))).toEqual(['pc-3', 'pc-2', 'pc-1']);
    expect(rows.map((row) => row.querySelector('p')!.textContent)).toEqual([
      '@2026-11-15T09:00 · First frames of a scan',
      '@2026-11-14T12:00 · Source unknown',
      "@2026-11-14T10:00 · The vendor's photos",
    ]);
    for (const row of rows) expect(row.textContent).toContain('Model: precheck-model-x · Prompt version: precheck-v2');
  });

  it('a pre-check with nothing to report: the plain proposal, no warning box, "no advice", "none seen"', async () => {
    await show(history([precheck({
      read: { route: 'EITHER', complexity: null, reflective: 'NONE', blockers: [], frontal: null, frontRatio: null, conditions: [], photoSlots: [] },
      vendor: { id: 'pc-1', createdAt: 'x', source: 'PHOTOS', route: 'EITHER', scanWarning: false, blockers: [], size: 'UNKNOWN', advice: [], photos: { slots: [], missingFromThese: [] } },
      declaredRatios: null,
    })]));
    expect(side('vendor').textContent).toContain(texts.route.EITHER);
    expect(side('vendor').textContent).not.toContain('scan warning');
    expect(side('vendor').textContent).toContain('No advice was given.');
    expect(side('vendor').textContent).not.toContain('Not in the checked photos');
    expect(side('vendor').textContent).toContain('could not be compared');
    expect(side('model').textContent).toContain("The model's own route:either");
    expect(side('model').textContent).toContain('Complexity:—');
    expect(side('model').textContent).toContain('Scan blockers:none seen');
    expect(side('model').textContent).toContain('Shoot conditions:none seen');
    expect(side('model').textContent).toContain('First photo straight at the front:not said');
    expect(side('model').textContent).toContain('Front face ratio (width / height):—');
  });

  it('a code this build does not know is printed as written, never as another label; unknown advice is left out', async () => {
    await show(history([precheck({
      read: { route: 'VIDEO', complexity: 'HUGE', reflective: 'SOME', blockers: ['NEW_BLOCKER'], frontal: false, frontRatio: 1, conditions: ['NEW_CONDITION'], photoSlots: ['INSIDE'] },
      vendor: { id: 'pc-1', createdAt: 'x', source: 'PHOTOS', route: 'VIDEO', scanWarning: true, blockers: ['NEW_BLOCKER'], size: 'ROUGH', advice: [{ code: 'NEW_ADVICE', params: {} }], photos: { slots: ['INSIDE'], missingFromThese: [['NEW_SLOT']] } },
    })]));
    expect(side('model').textContent).toContain("The model's own route:VIDEO");
    expect(side('model').textContent).toContain('Complexity:HUGE');
    expect(side('model').textContent).toContain('Reflective surface:SOME');
    expect(side('model').textContent).toContain('Scan blockers:NEW_BLOCKER');
    expect(side('model').textContent).toContain('Shoot conditions:NEW_CONDITION');
    expect(side('model').textContent).toContain('Views of the photos:unclear');
    expect(side('vendor').textContent).toContain('VIDEO');
    expect(side('vendor').textContent).toContain('ROUGH');
    expect(side('vendor').textContent).toContain('No advice was given.');
    expect(side('vendor').textContent).not.toContain('NEW_ADVICE');
    expect(body()).not.toMatch(/admin\.models|captureAdvice\./);
  });

  it('a row that cannot be read back keeps its place and says so', async () => {
    await show(history([precheck({ id: 'pc-9', read: null, vendor: null, declaredRatios: null }), precheck()]));
    const rows = [...host.querySelectorAll('[data-precheck]')];
    expect(rows[0]!.querySelector('[role="alert"]')!.textContent).toBe('This pre-check record cannot be read back.');
    expect(rows[0]!.querySelector('[data-precheck-side]')).toBeNull();
    expect(rows[0]!.textContent).toContain('Model: precheck-model-x');
    expect(rows[1]!.querySelectorAll('[data-precheck-side]')).toHaveLength(2);
  });

  it('empty: "No pre-check was run for this product"', async () => {
    await show(history([]));
    expect(body()).toContain('No pre-check was run for this product.');
    expect(host.querySelector('ol')).toBeNull();
  });

  it('a full page says that only the newest are shown', async () => {
    await show(history([precheck(), precheck({ id: 'pc-2' })], { limit: 2 }));
    expect(body()).toContain('The newest 2 pre-checks are shown.');
    client.clear();
    await show(history([precheck()], { limit: 20 }));
    expect(body()).not.toContain('are shown');
  });

  it('loading, then an error with a retry that asks again', async () => {
    let release!: (value: AdminPrecheckHistory) => void;
    mocks.api.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    await mount();
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Loading…');
    await act(async () => release(history([])));
    await settle();
    expect(body()).toContain('No pre-check was run');

    act(() => root.unmount());
    root = createRoot(host);
    client.clear();
    await show(new Error('offline'));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('The pre-check history could not be loaded.');
    mocks.api.mockImplementation(async () => history([precheck()]));
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!.click());
    await settle();
    expect(host.querySelectorAll('[data-precheck]')).toHaveLength(1);
  });

  it('is read-only: no control but the retry of a failed load', async () => {
    await show(history([precheck()]));
    expect(host.querySelectorAll('button, a, input, select, textarea')).toHaveLength(0);
  });

  it('admin.models.prechecks has the same keys in tr and en, with a label for every route, complexity, reflective and size value', () => {
    type Tree = { [key: string]: string | Tree };
    const leaves = (tree: Tree, prefix = ''): string[] => Object.entries(tree).flatMap(([key, value]) => (typeof value === 'string' ? [`${prefix}${key}`] : leaves(value, `${prefix}${key}.`)));
    const pick = (locale: unknown) => leaves((locale as { admin: { models: { prechecks: Tree } } }).admin.models.prechecks).sort();
    expect(pick(tr)).toEqual(pick(en));
    for (const key of ['route.SCAN', 'route.PHOTO', 'route.EITHER', 'complexity.SIMPLE', 'complexity.MEDIUM', 'complexity.COMPLEX', 'reflective.NONE', 'reflective.PARTS', 'reflective.MAIN_SURFACE', 'size.OK', 'size.MISMATCH', 'size.UNKNOWN', 'source.PHOTOS', 'source.SCAN_FRAMES', 'source.unknown']) expect(pick(en)).toContain(key);
    expect(JSON.stringify((tr as unknown as { admin: { models: { prechecks: Tree } } }).admin.models.prechecks)).not.toMatch(/vendor/i);
  });
});
