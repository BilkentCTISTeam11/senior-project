// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { HomePlanInput } from '@keyif/scene-engine';
import { beforeEach, expect, it, vi } from 'vitest';
import evim from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { OverlapCard } from './OverlapCard';
import type { HomeDetail } from './homes.api';

const del = vi.hoisted(() => ({ fn: undefined as unknown }));
// The card now reaches the api client (the merge action), whose import chain initialises i18n: keep the real exports besides `useTranslation`.
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k) }),
}));
vi.mock('./rooms.api', () => ({ useDeleteRoom: () => ({ mutateAsync: (id: string) => (del.fn as (i: string) => Promise<void>)(id), isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const home = { id: 'evim', ...(evim as unknown as HomePlanInput) } as unknown as HomeDetail;
const KEY = 'homes.overlapDismissed.evim';

function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => { root.render(<QueryClientProvider client={new QueryClient()}><OverlapCard home={home} /></QueryClientProvider>); });
  return { el, done: () => { act(() => root.unmount()); el.remove(); } };
}
const btn = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
const click = async (e: Element) => { await act(async () => { e.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };

beforeEach(() => { window.localStorage.clear(); del.fn = vi.fn().mockResolvedValue(undefined); });

it('lists the Corridor / Stairs pair with its share and the hint', () => {
  const { el, done } = mount();
  const rows = el.querySelectorAll('[data-testid="home-overlap-row"]');
  expect(rows.length).toBeGreaterThanOrEqual(1);
  expect(el.textContent).toContain('homes.overlap.pair');
  expect(el.textContent).toContain('"a":"Corridor / Hall"');
  expect(el.textContent).toContain('"b":"Stairs"');
  expect(el.textContent).toMatch(/"share":9\d/);
  expect(el.textContent).toContain('homes.overlap.hint');
  expect(el.textContent).not.toContain('rescan');
  done();
});

it('Birini sil asks which room, then deletes that room', async () => {
  const { el, done } = mount();
  await click(btn(el, 'homes.overlap.deleteOne'));
  expect(del.fn).not.toHaveBeenCalled();
  await click(btn(el, 'Stairs'));
  expect(del.fn).toHaveBeenCalledWith(home.spaces.find((s) => s.room.name === 'Stairs')!.room.id);
  done();
});

it('Yine de birak stores the dismissal per home and pair, and hides the row', async () => {
  const { el, done } = mount();
  await click(btn(el, 'homes.overlap.keep'));
  expect(el.querySelector('[data-testid="home-overlap-card"]')).toBeNull();
  expect(JSON.parse(window.localStorage.getItem(KEY)!)).toHaveLength(1);
  done();
  const again = mount();
  expect(again.el.querySelector('[data-testid="home-overlap-card"]')).toBeNull();
  again.done();
});

it('renders without storage (every access throws)', async () => {
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  const { el, done } = mount();
  expect(el.querySelector('[data-testid="home-overlap-card"]')).not.toBeNull();
  await click(btn(el, 'homes.overlap.keep'));
  expect(el.querySelector('[data-testid="home-overlap-card"]')).toBeNull();
  done();
  get.mockRestore(); set.mockRestore();
});
