// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import type { CalibrationCandidate, CalibrationTask, ThresholdConfig, ThresholdReport } from '../../admin/matchCalibration.api';
import en from '../../i18n/locales/en.json';

vi.hoisted(() => {
  (import.meta.env as Record<string, string>).VITE_ROOM_MATCH_CALIBRATION = '1';
});
const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: mocks.api }));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: false } }) }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, vars?: Record<string, unknown>) => {
      const raw = key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], en);
      const text = typeof raw === 'string' ? raw : (vars?.defaultValue as string | undefined) ?? key;
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(vars?.[k] ?? ''));
    },
  }),
}));

import { AdminMatchCalibrationPage } from './AdminMatchCalibrationPage';

const cand = (rank: number, label: CalibrationCandidate['label'] = null): CalibrationCandidate => ({
  rank, productId: `p${rank}`, name: `Chair ${rank}`, thumbnailUrl: null, score: 0.8 - rank * 0.05, components: {}, sizeDeltaCm: { w: 2, d: -1, h: 0 }, fits: rank !== 3, label,
});
const task = (id: string, labels: CalibrationCandidate['label'][] = [null, null, null]): CalibrationTask => ({
  key: `run1:${id}`, roomId: 'room1', roomName: 'Salon', runId: 'run1', capturedId: id, groupId: null, groupSize: 1, category: 'seating.chair', family: 'seating', basis: 'photo', tier: 'CHOOSE',
  approximate: false, matchOnly: false, reasonTr: '', cropCount: 1, box: { w: 0.5, d: 0.5, h: 0.9 }, review: null, candidates: labels.map((l, i) => cand(i + 1, l)),
});
const family = (over: Partial<ThresholdReport['families'][number]> = {}): ThresholdReport['families'][number] => ({
  family: 'seating', n: 8, same: 6, similar: 1, different: 1, skipped: 0, tAuto: 0.7, precisionAtT: 1, precisionSameOnlyAtT: 0.9, coverage: 0.75, nAtT: 6, cpLower: 0.61, publicEligible: false, looN: 6, looPrecision: 1, looCoverage: 0.75, status: 'ok', ...over,
});
const report: ThresholdReport = {
  matcherVersion: 'p1b.0', minN: 5, minPrecision: 0.9, families: [family()], overall: { n: 8, autoN: 6, coverage: 0.75, precision: 1 }, excluded: { sizeBasis: 0, approximate: 0, matchOnly: 0, notFits: 0, lowerRanks: 0 },
  photoRows: 8, scoring: { embedders: ['siglip2-base@r1'], catalogueVersions: 1 }, digest: 'd'.repeat(64), tAuto: { seating: 0.7 },
};
const proposed: ThresholdConfig = { id: 'cfg1', status: 'PROPOSED', matcherVersion: 'p1b.0', params: { tAuto: { seating: 0.7 }, minN: 5, minPrecision: 0.9, basis: 'photo' }, evidence: report, digest: report.digest, createdAt: '2026-11-14T10:00:00.000Z', decidedAt: null };

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let tasks: CalibrationTask[];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const press = (key: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
const click = (node: HTMLElement) => act(async () => { node.click(); });
const button = (name: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === name)!;
const puts = () => mocks.api.mock.calls.filter(([url, init]) => String(url).endsWith('/labels') && (init as { method?: string })?.method === 'PUT').map(([, init]) => (init as { body: { capturedId: string; labels: unknown[] } }).body);

async function mount(status: 'ok' | 'off' = 'ok') {
  const { ApiError } = await vi.importActual<typeof ApiClient>('../../api/client');
  mocks.api.mockReset().mockImplementation(async (url: string, _init?: { method?: string }) => {
    if (url.endsWith('/status')) {
      if (status === 'off') throw new ApiError({ statusCode: 404, code: 'CALIBRATION_DISABLED', message: 'Not found.' });
      return { matcherVersion: 'p1b.0', sourceAccounts: 1, rooms: 1, minN: 5, minPrecision: 0.9, approved: null, proposed };
    }
    if (url.includes('/tasks')) return { items: tasks, nextCursor: null, progress: { total: 3, labelled: 1, skipped: 0, remaining: 2 } };
    if (url.endsWith('/labels')) return { saved: 1, cleared: 0 };
    if (url.endsWith('/crop-url')) return { url: 'https://bucket.example/crop.jpg?X-Amz-Expires=60', expiresAt: '2099-01-01T00:00:00.000Z', index: 0, count: 1 };
    if (url.includes('/thresholds/configs/') && url.endsWith('/approve')) return { ...proposed, status: 'APPROVED' };
    if (url.endsWith('/thresholds/configs')) return [proposed];
    if (url.includes('/thresholds')) return report;
    if (url.endsWith('/tuning')) return { matcherVersion: 'p1b.0', reference: { tChoose: 0.6, sizeOnlyExtra: 0.1, approxMinSize: 0.5, r1DecideMargin: 3 }, r1: { answered: 0, decidedWithoutCard: 0, sweep: [], terms: [] }, approxBands: [], ranking: { families: [], bands: [] } };
    return {};
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter><AdminMatchCalibrationPage /></MemoryRouter></QueryClientProvider>);
  });
  await settle();
}
beforeEach(() => { tasks = [task('o1'), task('o2')]; });
afterEach(() => { act(() => root.unmount()); client.clear(); container.remove(); });

it('shows the crop beside three candidates with their scores and progress; the crop URL is only in the image', async () => {
  await mount();
  expect(container.textContent).toContain('Salon · seating.chair');
  expect(container.textContent).toContain('Chair 1');
  expect(container.textContent).toContain('Score 0.75');
  expect(container.textContent).toContain('May not fit'); // candidate 3 does not fit
  expect(container.textContent).toContain('1 / 3 objects labelled');
  const img = container.querySelector('img[alt="Photo of the scanned object"]') as HTMLImageElement;
  expect(img.src).toContain('X-Amz-Expires=60');
  expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(container.textContent).not.toContain('bucket.example');
  expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('1');
});

it('A / B / F label the active candidate, move to the next unlabelled one and then to the next object', async () => {
  await mount();
  await press('a');
  await press('b');
  expect(puts()).toEqual([{ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p1', label: 'SAME' }] }, { runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p2', label: 'SIMILAR' }] }]);
  await press('f');
  expect(puts()[2]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p3', label: 'DIFFERENT' }] });
  expect(container.textContent).toContain('Object 2 / 2'); // advanced after the last candidate
  expect(container.querySelector('[role="status"].sr-only')?.textContent).toBe('Label saved');
});

it('1-3 choose the candidate; shortcuts are ignored in a field and with a modifier; Z undoes by CLEAR', async () => {
  await mount();
  await press('3');
  await press('a');
  expect(puts()[0]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p3', label: 'SAME' }] });
  await press('z');
  expect(puts()[1]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p3', label: 'CLEAR' }] });
  const select = container.querySelector('select')!;
  await press('a', select);
  expect(puts()).toHaveLength(2);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true })); });
  expect(puts()).toHaveLength(2);
});

it('S skips the unlabelled candidates of the whole object and moves on; Z after S restores them', async () => {
  await mount();
  await press('a');
  await press('s');
  expect(puts()[1]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p2', label: 'SKIP' }, { productId: 'p3', label: 'SKIP' }] });
  expect(container.textContent).toContain('Object 2 / 2');
  await press('z');
  expect(puts()[2]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p2', label: 'CLEAR' }, { productId: 'p3', label: 'CLEAR' }] });
  expect(container.textContent).toContain('Object 1 / 2');
});

it('a button on another candidate labels THAT candidate, not the active one', async () => {
  await mount();
  const farklı = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent === 'Different');
  await click(farklı[2]!);
  expect(puts()[0]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p3', label: 'DIFFERENT' }] });
});

it('a held key does not label; the shortcut switch turns the single keys off; an open dialog blocks them', async () => {
  await mount();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', repeat: true, cancelable: true })); });
  expect(puts()).toHaveLength(0);
  await click(button(en.admin.matchCal.keys.on));
  await press('a');
  expect(puts()).toHaveLength(0);
  await click(button(en.admin.matchCal.keys.off));
  const modal = document.createElement('div');
  modal.setAttribute('aria-modal', 'true');
  document.body.appendChild(modal);
  await press('a');
  expect(puts()).toHaveLength(0);
  modal.remove();
  await press('a');
  expect(puts()).toHaveLength(1);
});

it('a failed save is retried once, then the screen returns to the server state and says so', async () => {
  await mount();
  const base = mocks.api.getMockImplementation()!;
  mocks.api.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (String(url).endsWith('/labels')) throw Object.assign(new Error('x'), { name: 'ApiError', statusCode: 500, code: 'X' });
    return base(url, init);
  });
  await press('a');
  await settle();
  expect(puts()).toHaveLength(2); // the save and its single retry
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not save');
  expect(container.textContent).toContain('Object 1 / 2'); // refetched: back at the server's state
});

it('the off state: a 404 from the API (or the flag) renders the "off" page, nothing else', async () => {
  await mount('off');
  expect(container.textContent).toContain(en.admin.matchCal.disabled.title);
  expect(container.querySelector('[role="tablist"]')).toBeNull();
});

it('Thresholds tab: the per-family table, the proposal, and a confirm dialog that shows n and the lower bound first and calls approve with the digest', async () => {
  await mount();
  await click(button(en.admin.matchCal.tabs.thresholds));
  await settle();
  expect(container.textContent).toContain('seating');
  expect(container.textContent).toContain('0.70');
  expect(container.textContent).toContain(en.admin.matchCal.thresholds.proposed.hint);
  await click(button(en.admin.matchCal.thresholds.proposed.approve));
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('lower bound 61 %');
  expect(dialog.textContent).toContain(en.admin.matchCal.thresholds.confirm.description);
  expect(dialog.textContent).toContain(en.admin.matchCal.thresholds.confirm.note);
  expect(document.activeElement?.textContent).toBe('Cancel'); // the safe button has the focus
  await click(Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === en.admin.matchCal.thresholds.confirm.confirm)!);
  await settle();
  expect(mocks.api).toHaveBeenCalledWith('/admin/match-calibration/thresholds/configs/cfg1/approve', { method: 'POST', body: { digest: report.digest, confirm: true, autoApply: true } });
});

it('Thresholds tab with no photo labels says "insufficient" and cannot propose', async () => {
  await mount();
  mocks.api.mockImplementation(async (url: string) => (url.includes('/thresholds') && !url.includes('configs') ? { ...report, families: [], photoRows: 0, tAuto: {}, overall: { n: 0, autoN: 0, coverage: null, precision: null } } : url.endsWith('/status') ? { matcherVersion: 'p1b.0', sourceAccounts: 1, rooms: 1, minN: 5, minPrecision: 0.9, approved: null, proposed: null } : url.endsWith('/configs') ? [] : { items: [], nextCursor: null, progress: { total: 0, labelled: 0, skipped: 0, remaining: 0 } }));
  await click(button(en.admin.matchCal.tabs.thresholds));
  await settle();
  await client.invalidateQueries();
  await settle();
  expect(container.textContent).toContain(en.admin.matchCal.thresholds.insufficient);
  expect((button(en.admin.matchCal.thresholds.propose) as HTMLButtonElement).disabled).toBe(true);
});

it('M9-5: an approval with autoApply says the matcher READS the table; only an older record-only approval says it is a record, and neither says the matcher ignores approvals', async () => {
  await mount();
  const approved = (autoApply: boolean): ThresholdConfig => ({ ...proposed, status: 'APPROVED', params: { ...proposed.params, autoApply }, decidedAt: '2026-11-14T12:00:00.000Z' });
  const withApproved = (config: ThresholdConfig) => mocks.api.mockImplementation(async (url: string) => (
    url.endsWith('/status') ? { matcherVersion: 'p1b.0', sourceAccounts: 1, rooms: 1, minN: 5, minPrecision: 0.9, approved: config, proposed: null }
      : url.endsWith('/thresholds/configs') ? [config]
        : url.includes('/thresholds') ? report
          : { items: [], nextCursor: null, progress: { total: 0, labelled: 0, skipped: 0, remaining: 0 } }));
  withApproved(approved(true));
  await click(button(en.admin.matchCal.tabs.thresholds));
  await client.invalidateQueries();
  await settle();
  expect(container.textContent).toContain('The matcher reads this table');
  expect(container.textContent).not.toContain('does not read this table');
  withApproved(approved(false));
  await client.invalidateQueries();
  await settle();
  expect(container.textContent).toContain('record only');
  expect(container.textContent).toContain('propose the table again');
  expect(container.textContent).not.toContain('the matcher does not read');
});
