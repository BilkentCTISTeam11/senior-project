// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import { StairEditorPanel } from './StairEditorPanel';
import { isEstimatedStair, StairsCard } from './StairsCard';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';

// "Tahmini (taramadan)": a stair the scan layout seeded (CAPTURE) with measurements is an estimate until the user saves it.
const api = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.value !== undefined ? `${key}|${String(o.value)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  updateStair: (...a: unknown[]) => api.update(...a),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const big = [[0, 0], [6, 0], [6, 4], [0, 4]];
const space = (id: string, levelId: string, name: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: big, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [], hasCapturedStairs: true },
});
const stored = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const row = (source: string, params: unknown = stored) => ({ id: 'c1', kind: 'STAIR', spaceAId: 's-b', spaceBId: 's-c', openingAId: null, openingBId: null, stale: false, params, source });
const home = (connection: unknown) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: [space('s-b', 'l1', 'Salon'), space('s-c', 'l2', 'Landing')],
  connections: [connection],
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function render(node: React.ReactNode) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>); });
}
afterEach(() => { if (root) act(() => root.unmount()); el?.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.update.mockReset().mockResolvedValue({});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});

it('isEstimatedStair: CAPTURE with params only', () => {
  expect(isEstimatedStair({ kind: 'STAIR', source: 'CAPTURE', params: stored })).toBe(true);
  expect(isEstimatedStair({ kind: 'STAIR', source: 'USER', params: stored })).toBe(false);
  expect(isEstimatedStair({ kind: 'STAIR', source: 'CAPTURE', params: null })).toBe(false);
});

it.each([
  ['CAPTURE with params', 'CAPTURE', stored, true],
  ['USER with params', 'USER', stored, false],
  ['CAPTURE without params', 'CAPTURE', null, false],
])('the stairs card row labels the estimate only for %s', async (_name, source, params, labelled) => {
  await render(<StairsCard home={home(row(source, params))} onAdd={() => undefined} onEdit={() => undefined} />);
  expect(q('stair-row-c1')!.textContent?.includes('homes.stairs.estimated')).toBe(labelled);
});

it('the editor shows the estimate note for a scan stair and a disabled-until-edited Save becomes enabled', async () => {
  await render(<StairEditorPanel home={home(row('CAPTURE'))} connectionId="c1" onClose={() => undefined} />);
  expect(q('stair-estimated')!.textContent).toBe('homes.stairs.editor.estimatedNote');
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(false);
  await act(async () => { q('stair-save')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  expect(api.update).toHaveBeenCalledTimes(1);
  expect(api.update.mock.calls[0]![3].params).toMatchObject({ type: 'STRAIGHT', riserCount: 16, width: 0.9 });
});

it('a USER stair has no note and an unedited Save stays disabled; a CAPTURE row without params has no note', async () => {
  await render(<StairEditorPanel home={home(row('USER'))} connectionId="c1" onClose={() => undefined} />);
  expect(q('stair-estimated')).toBeNull();
  expect(q('stair-save')!.hasAttribute('disabled')).toBe(true);
  act(() => root.unmount()); el.remove();
  await render(<StairEditorPanel home={home(row('CAPTURE', null))} connectionId="c1" onClose={() => undefined} />);
  expect(q('stair-estimated')).toBeNull();
});

it('the new strings exist in Turkish and English with the agreed wording', () => {
  const stairs = (r: unknown) => (r as { homes: { stairs: { estimated: string; editor: { estimatedNote: string } } } }).homes.stairs;
  expect(stairs(tr).estimated).toBe('Tahmini (taramadan)');
  expect(stairs(en).estimated).toBe('Estimated (from scan)');
  expect(stairs(tr).editor.estimatedNote).toBe('Tahmini merdiven (taramadan). Ölçüleri kontrol edip kaydedince senin merdivenin olur.');
  expect(stairs(en).editor.estimatedNote).toBe('Estimated staircase (from the scan). Check the measurements and save to make it yours.');
});
