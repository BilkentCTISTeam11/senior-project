// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalProduct } from '../../projects/externalProducts.api';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { CostSheet } from '../sheets/CostSheet';
import { selectionToolbarVisible } from '../shellSelection';
import { catalogueSofa, EXT_ID, externalItem, externalRoom, externalRow, GONE_ID, placedItem, sceneWith } from './external.fixtures';
import { ExternalInfoSheet } from './ExternalInfo';
import { ExternalInfoButton } from './ExternalInfoButton';
import { externalEditorProducts } from './externalItems';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = () => useEditorStore.getState();
let root: Root;
let host: HTMLDivElement;
const load = (rows: ExternalProduct[], readOnly = false) => {
  const scene = sceneWith(externalItem('a', 1.5, 1.5), externalItem('g', 4.5, 1.5, GONE_ID), placedItem('s', 'sofa', 3, 4));
  useEditorStore.setState({ sheet: null });
  state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: externalRoom, scene, readOnly, products: [catalogueSofa, ...externalEditorProducts(scene, rows, 'Platform dışı ürün')] });
};
/** The button of the toolbar and the sheet, as the editor mounts them: the toolbar is gone while a sheet is open (`selectionToolbarVisible`). */
function Editor() {
  const sheet = useEditorStore((s) => s.sheet);
  const product = useEditorStore((s) => s.products[s.scene?.items.find((i) => i.id === s.selectedId)?.productId ?? '']);
  return (
    <div data-testid="editor">
      {product && selectionToolbarVisible({ sheet, wallPick: false, surfacePick: null, cameraMode: 'ORBIT' }) && <ExternalInfoButton product={product} />}
      {sheet === 'externalInfo' && <ExternalInfoSheet onClose={() => state().openSheet(null)} />}
    </div>
  );
}
const render = async (node = <Editor />) => {
  await act(async () => root.render(<StrictMode><QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider></StrictMode>));
};
const button = () => host.querySelector<HTMLButtonElement>('[data-testid="external-info-button"]');
const sheet = () => host.querySelector<HTMLElement>('[data-testid="external-info-sheet"]');

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('"Ürün bilgisi" of an off-platform product (PRO-V1-8)', () => {
  it('is offered for an off-platform product only', async () => {
    load([externalRow()]);
    act(() => state().select('s'));
    await render();
    expect(button()).toBeNull();
    act(() => state().select('a'));
    expect(button()!.getAttribute('aria-label')).toBe('Ürün bilgisi');
  });
  it('shows what the designer typed; closing gives the focus back to the button', async () => {
    load([externalRow()]);
    act(() => state().select('a'));
    await render();
    act(() => button()!.focus());
    act(() => button()!.click());
    const text = sheet()!.textContent!;
    for (const part of ['Mermer sehpa', '120 × 60 × 40 cm', 'Örnek Atölye', 'ornek.test', '12.500']) expect(text).toContain(part);
    const link = sheet()!.querySelector<HTMLAnchorElement>('a[target="_blank"]')!;
    expect([link.href, link.rel]).toEqual(['https://ornek.test/sehpa', 'noopener noreferrer nofollow']);
    act(() => state().openSheet(null));
    expect(sheet()).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button()));
    // Only the sheet it opened gives the focus back: another sheet, or another item picked meanwhile, does not.
    act(() => button()!.blur());
    act(() => state().openSheet('cost'));
    act(() => state().openSheet(null));
    expect(document.activeElement).toBe(document.body);
    act(() => button()!.click());
    act(() => state().select('g'));
    act(() => state().openSheet(null));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(document.activeElement).toBe(document.body);
  });
  it('gives the focus back on a phone too, where the small catalogue the item came from has an opener of its own', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    load([externalRow()]);
    act(() => state().select('a'));
    await render();
    act(() => opener.focus()); // the catalogue sheet left the focus here when "Ürün bilgisi" took its place
    act(() => button()!.click());
    act(() => state().openSheet(null));
    await vi.waitFor(() => expect(document.activeElement).toBe(button()));
    opener.remove();
  });
  it('never renders a link the browser would run', async () => {
    load([externalRow({ link: 'javascript:alert(1)', price: null, supplierName: null })]);
    act(() => state().select('a'));
    await render();
    act(() => button()!.click());
    expect(sheet()!.querySelector('a[target="_blank"]')).toBeNull();
    expect(sheet()!.textContent).toContain('Fiyat girilmedi');
  });
  it('explains a deleted product, and offers a retry when the rows could not be read', async () => {
    load([externalRow()]);
    act(() => state().select('g'));
    await render();
    act(() => button()!.click());
    expect(sheet()!.textContent).toContain('projeden silinmiş');
    act(() => useEditorStore.setState({ externalFailed: true }));
    expect(sheet()!.textContent).toContain('yüklenemedi');
  });
  it('closes when its item is deleted', async () => {
    load([externalRow()]);
    act(() => state().select('a'));
    await render();
    act(() => button()!.click());
    act(() => void state().removeItems(['a']));
    expect(state().sheet).toBeNull();
  });
  it('a read-only view cannot open it', () => {
    load([], true);
    act(() => state().select('a'));
    act(() => state().openSheet('externalInfo'));
    expect(state().sheet).toBeNull();
  });
});

describe('the cost sheet with off-platform products', () => {
  it('keeps the Renoda sums, adds the group with "Fiyat girilmedi" and shows the grand total', async () => {
    load([externalRow()]);
    await render(<CostSheet onClose={() => {}} />);
    const at = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
    expect(at('cost-external')).toContain('Mermer sehpa');
    expect(at('cost-external')).toContain('Fiyat girilmedi');
    expect(at('cost-external')).toContain('1 ürünün fiyatı girilmedi');
    expect(at('cost-external')).not.toContain('Örnek Atölye');
    expect(at('cost-renoda-total')).toContain('20.000');
    expect(at('cost-grand-total')).toContain('32.500');
  });
  it('looks as before without any', async () => {
    const scene = sceneWith(placedItem('s', 'sofa', 3, 4));
    state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: externalRoom, scene, products: [catalogueSofa] });
    await render(<CostSheet onClose={() => {}} />);
    expect(host.querySelector('[data-testid="cost-external"]')).toBeNull();
    expect(host.querySelector('[data-testid="cost-renoda-total"]')).toBeNull();
    expect(host.querySelector('[data-testid="cost-grand-total"]')!.textContent).toContain('20.000');
  });
  it('asks for a retry when the rows could not be read', async () => {
    load([]);
    useEditorStore.setState({ externalFailed: true });
    await render(<CostSheet onClose={() => {}} />);
    expect(host.textContent).toContain('Platform dışı ürünlerin adı ve fiyatı yüklenemedi.');
    expect(state().products[EXT_ID]!.name).toBe('Platform dışı ürün');
  });
});
