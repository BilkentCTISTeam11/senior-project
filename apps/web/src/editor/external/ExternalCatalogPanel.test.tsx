// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import type { ExternalProduct } from '../../projects/externalProducts.api';
import { buttonByText, click, flush, mount, type } from '../../buildings/testkit';
import { useEditorStore } from '../editor.store';
import { externalRoom, externalRow, sceneWith } from './external.fixtures';
import { ExternalCatalogSwitch } from './ExternalCatalogPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => ({ calls: [] as string[], handler: (_path: string, _method: string, _body: unknown): unknown => undefined }));
vi.mock('../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
    api.calls.push(`${options.method ?? 'GET'} ${path}`);
    const result = api.handler(path, options.method ?? 'GET', options.body);
    if (result instanceof Error) throw result;
    return result;
  },
}));
vi.mock('../../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
const project = { id: 'p1', name: 'Kadıköy dairesi' };
const state = () => useEditorStore.getState();
let rows: ExternalProduct[];
let fail: boolean;
const onPlaced = vi.fn();
beforeEach(() => {
  rows = [externalRow()];
  fail = false;
  api.calls.length = 0;
  onPlaced.mockReset();
  api.handler = (path, method, body) => {
    if (path === '/users/me') return { id: 'u1', entitlements: { proTools: true } };
    if (path === '/designs/d/external-products') return fail ? new Error('down') : { project, placeable: rows, placed: [] };
    if (path === '/projects/p1/external-products' && method === 'POST') {
      rows = [{ ...externalRow(), ...(body as object), id: '11111111-2222-4333-8444-555555555555' }, ...rows];
      return rows[0];
    }
    return [];
  };
  state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: externalRoom, scene: sceneWith(), products: [] });
  useEditorStore.setState({ placementLimit: null, externalProject: project });
});
const show = async (props: Partial<{ offered: boolean; open: boolean; count: number; limit: number | null }> = {}) => {
  const onOpenChange = vi.fn();
  const page = <ExternalCatalogSwitch offered open count={0} limit={null} {...props} onOpenChange={onOpenChange} onPlaced={onPlaced}><p>katalog</p></ExternalCatalogSwitch>;
  const { element: host } = await mount([{ path: '/', element: page }], '/', 'tr');
  await flush();
  return { host, onOpenChange };
};

describe('the "Platform dışı" list of the add catalogue (PRO-V1-8)', () => {
  it('is only the catalogue without a project, outside the plain add mode and in a read-only view', async () => {
    const plain = await show({ offered: false });
    expect(plain.host.textContent).toBe('katalog');
    act(() => useEditorStore.setState({ externalProject: null }));
    expect((await show()).host.textContent).toBe('katalog');
    act(() => useEditorStore.setState({ externalProject: project, readOnly: true }));
    expect((await show()).host.textContent).toBe('katalog');
    expect(api.calls.filter((c) => c.includes('external'))).toEqual([]);
  });
  it('keeps the catalogue until the chip is chosen', async () => {
    const { host, onOpenChange } = await show({ open: false });
    expect(host.textContent).toContain('katalog');
    await click(buttonByText(host, 'Platform dışı'));
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });
  it('places a product with one press', async () => {
    const { host } = await show();
    expect(host.textContent).not.toContain('katalog');
    await click(host.querySelector<HTMLButtonElement>('[data-testid="external-card"]')!);
    expect(state().scene!.items).toHaveLength(1);
    expect(onPlaced).toHaveBeenCalledTimes(1);
  });
  it('counts what is in the design, and says so like the catalogue: the number is not the length of this list', async () => {
    const { host } = await show({ count: 3, limit: 100 });
    expect(host.textContent).toContain('Tasarımda 3 / 100 ürün');
  });
  it('says why a product cannot be placed, and disables the cards at the plan limit', async () => {
    rows = [externalRow({ height: 5 })];
    const { host } = await show();
    await click(host.querySelector<HTMLButtonElement>('[data-testid="external-card"]')!);
    expect(host.querySelector('[role="status"]')!.textContent).not.toBe('');
    expect(onPlaced).not.toHaveBeenCalled();
    const full = await show({ count: 3, limit: 3 });
    expect(full.host.querySelector<HTMLButtonElement>('[data-testid="external-card"]')!.disabled).toBe(true);
  });
  it('shows an empty list with a way to the project, and an error with a retry', async () => {
    rows = [];
    const empty = await show();
    expect(empty.host.querySelector('a')!.getAttribute('href')).toBe('/projects/p1');
    fail = true;
    const failed = await show();
    await vi.waitFor(() => expect(failed.host.textContent).toContain('Ürünler yüklenemedi.'), { timeout: 4000 });
    fail = false;
    await click(buttonByText(failed.host, 'Tekrar dene'));
    await flush();
    expect(failed.host.textContent).not.toContain('Ürünler yüklenemedi.');
  });
  it('adds a product without leaving the editor; it is then in the list', async () => {
    const { host } = await show();
    await click(buttonByText(host, 'Ürün ekle'));
    const field = (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    await type(field('name'), 'Keten berjer');
    for (const [name, value] of [['width', '80'], ['depth', '75'], ['height', '90']] as const) await type(field(name), value);
    await click(buttonByText(host, 'Kaydet'));
    await flush();
    expect(host.querySelectorAll('[data-testid="external-card"]')).toHaveLength(2);
    expect(host.textContent).toContain('Keten berjer');
    expect(host.textContent).toContain('80 × 75 × 90 cm');
  });
});
