// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as Client from '../api/client';
import { buttonByText, click, flush, mount, type } from '../buildings/testkit';
import { HomeDesignsCard } from './HomeDesignsCard';

const state = vi.hoisted(() => ({ supported: true, api: undefined as unknown as (path: string, options?: { method?: string; body?: unknown }) => Promise<unknown> }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: (path: string, options?: { method?: string; body?: unknown }) => state.api(path, options),
}));
vi.mock('../api/capabilities', () => ({ useServerCapability: () => ({ supported: state.supported, pending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const set = (id: string, name: string, members: number[] = []) => ({
  id, homeId: 'h1', name, createdAt: '2026-11-16T00:00:00Z', updatedAt: '2026-11-16T00:00:00Z',
  members: members.map((itemCount, i) => ({ roomId: `r${i}`, spaceId: `s${i}`, designId: `d${i}`, version: 1, itemCount, updatedAt: '2026-11-16T00:00:00Z', thumbnailUrl: null })),
});
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });

let sets: ReturnType<typeof set>[];
let calls: { path: string; method?: string; body?: unknown }[];
let failNext: unknown;
let hold: Promise<void> | undefined;
beforeEach(() => {
  sets = [set('a', 'Yaz', [2, 3])];
  calls = [];
  failNext = undefined;
  hold = undefined;
  state.supported = true;
  state.api = async (path, options) => {
    calls.push({ path, method: options?.method, body: options?.body });
    if (options?.method && options.method !== 'GET') {
      if (hold) await hold;
      if (failNext) { const e = failNext; failNext = undefined; throw e; }
      const id = path.split('/').pop()!;
      if (options.method === 'POST') { sets = [...sets, set('new', (options.body as { name: string }).name)]; return sets[sets.length - 1]; }
      if (options.method === 'PATCH') { sets = sets.map((s) => (s.id === id ? { ...s, name: (options.body as { name: string }).name } : s)); return sets.find((s) => s.id === id); }
      if (options.method === 'DELETE') { sets = sets.filter((s) => s.id !== id); return undefined; }
    }
    return sets;
  };
});
afterEach(() => { document.body.innerHTML = ''; });

const mountCard = () => mount([{ path: '/homes/:id', element: <HomeDesignsCard homeId="h1" /> }], '/homes/h1', 'tr');
const q = (el: Element, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('HomeDesignsCard', () => {
  it('is hidden without the home-design capability', async () => {
    state.supported = false;
    const { element, done } = await mountCard();
    expect(q(element, 'home-designs-card')).toBeNull();
    expect(calls).toHaveLength(0);
    done();
  });

  it('lists the sets with their member counts and a link to the set page', async () => {
    const { element, done } = await mountCard();
    await flush();
    expect(q(element, 'home-design-name')?.textContent).toBe('Yaz');
    expect(element.textContent).toContain('2 odada tasarım · 5 ürün');
    expect(q(element, 'home-design-open-a')?.getAttribute('href')).toBe('/homes/h1/designs/a');
    done();
  });

  it('creates a set: the button is disabled while the request runs and the form closes after', async () => {
    let release!: () => void;
    hold = new Promise((r) => { release = r; });
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-new'));
    const create = q(element, 'home-design-create') as HTMLButtonElement;
    expect(create.disabled).toBe(true); // no name yet
    await type(element.querySelector('input[type="text"], input:not([type])'), 'Kış');
    await click(q(element, 'home-design-adopt'));
    await click(create);
    expect((q(element, 'home-design-create') as HTMLButtonElement).disabled).toBe(true);
    expect((q(element, 'home-design-new') as HTMLButtonElement).disabled).toBe(true);
    expect(calls.filter((c) => c.method === 'POST')).toEqual([{ path: '/homes/h1/designs', method: 'POST', body: { name: 'Kış', adopt: 'LATEST' } }]);
    release();
    await flush();
    await flush();
    expect(q(element, 'home-design-form')).toBeNull();
    expect([...element.querySelectorAll('[data-testid="home-design-name"]')].map((n) => n.textContent)).toEqual(['Yaz', 'Kış']);
    done();
  });

  it('sends adopt NONE by default', async () => {
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-new'));
    await type(element.querySelector('input:not([type])') ?? element.querySelector('input[type="text"]'), 'Boş');
    await click(q(element, 'home-design-create'));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Boş', adopt: 'NONE' });
    done();
  });

  it('says the quota error in Turkish and keeps the form', async () => {
    failNext = apiError(403, 'QUOTA_EXCEEDED');
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-new'));
    await type(element.querySelector('input:not([type])'), 'Kış');
    await click(q(element, 'home-design-create'));
    expect(q(element, 'home-design-error')?.textContent).toContain('Tasarım hakkın dolmuş');
    expect(q(element, 'home-design-form')).not.toBeNull();
    done();
  });

  it('says the 5-per-home error in Turkish', async () => {
    failNext = apiError(422, 'HOME_LIMIT');
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-new'));
    await type(element.querySelector('input:not([type])'), 'Kış');
    await click(q(element, 'home-design-create'));
    expect(q(element, 'home-design-error')?.textContent).toContain('en fazla 5 ev tasarımı');
    done();
  });

  it('disables "Yeni ev tasarımı" at five sets and says why', async () => {
    sets = ['a', 'b', 'c', 'd', 'e'].map((id) => set(id, id));
    const { element, done } = await mountCard();
    await flush();
    expect((q(element, 'home-design-new') as HTMLButtonElement).disabled).toBe(true);
    expect(q(element, 'home-design-limit')?.textContent).toContain('en fazla 5');
    done();
  });

  it('renames a set in place with a PATCH', async () => {
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-rename-a'));
    const input = element.querySelector<HTMLInputElement>('li input')!;
    expect(input.value).toBe('Yaz');
    await type(input, 'Yaz 2');
    await click(q(element, 'home-design-rename-save'));
    await flush();
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ path: '/home-designs/a', method: 'PATCH', body: { name: 'Yaz 2' } });
    expect(q(element, 'home-design-name')?.textContent).toBe('Yaz 2');
    done();
  });

  it('shows a rename error in the row', async () => {
    failNext = apiError(404, 'NOT_FOUND');
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-rename-a'));
    await click(q(element, 'home-design-rename-save'));
    expect(q(element, 'home-design-error')).not.toBeNull();
    expect(element.querySelector('li input')).not.toBeNull();
    done();
  });

  it('asks in the page before deleting (no window.confirm), cancel keeps the set, confirm deletes it', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    const { element, done } = await mountCard();
    await flush();
    await click(q(element, 'home-design-delete-a'));
    expect(q(element, 'home-design-confirm')?.textContent).toContain('“Yaz” silinsin mi?');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await click(buttonByText(q(element, 'home-design-confirm')!, 'Vazgeç'));
    expect(q(element, 'home-design-confirm')).toBeNull();
    expect(q(element, 'home-design-name')?.textContent).toBe('Yaz');
    await click(q(element, 'home-design-delete-a'));
    await click(q(element, 'home-design-confirm-delete'));
    await flush();
    expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/home-designs/a');
    expect(q(element, 'home-designs-empty')).not.toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    done();
  });
});
