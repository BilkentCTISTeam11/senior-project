// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { resetCatalogMemory } from '../catalogMemory';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { materialByKey, nearestBuiltinKey } from '../materials';
import { oak, paint, surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { candidatesOf } from './FreeColorField';
import { SurfacePicker } from './SurfaceCatalog';

/** LV-8 ADR-1 1a: the free-colour field of the finish pickers, behind `materialColorEnabled`. */
vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let catalogue: EditorProduct[] = [];
const picks: unknown[] = [];

const bluePaint: EditorProduct = {
  ...paint,
  id: '00000000-0000-4000-8000-0000000000b1',
  name: 'Mavi boya',
  surface: { ...paint.surface!, productId: '00000000-0000-4000-8000-0000000000b1', paintHex: '#336699' },
};

function Panel({ target, colorHex }: { target: 'FLOOR' | 'WALL' | 'CEILING'; colorHex?: string }) {
  const current = { key: 'wall/paint-white', ...(colorHex ? { colorHex } : {}) };
  return (
    <SurfacePicker current={current} target={target} onPick={(m) => picks.push(m)}>
      <p>Library swatches</p>
    </SurfacePicker>
  );
}
async function render(target: 'FLOOR' | 'WALL' | 'CEILING', colorHex?: string) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Panel target={target} colorHex={colorHex} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  resetCatalogMemory();
  picks.length = 0;
  catalogue = [oak, bluePaint];
  await i18n.changeLanguage('tr');
  useEditorStore.getState().load({
    designId: 'd', roomId: 'room', name: 'd', version: 1, room: surfaceRoom, scene: surfaceScene(), products: [],
  });
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) =>
      path.startsWith('/products/batch') ? catalogue : { items: catalogue, page: 1, pageSize: 24, total: catalogue.length },
    );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  useEditorStore.setState({ materialColorEnabled: false });
});
const field = () => container.querySelector('[data-testid="free-color"]');
const text = () => container.querySelector('input[type="text"]') as HTMLInputElement;
async function type(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(text(), value);
    text().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });
const apply = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Uygula');

it('flag off: no colour field and no catalogue probe for it (identical to before)', async () => {
  await render('WALL', '#336699');
  expect(field()).toBeNull();
  expect(container.textContent).not.toContain('Serbest renk');
});

it('flag on: a typed colour is normalised and applied as { nearest built-in key, colorHex } in one pick', async () => {
  useEditorStore.setState({ materialColorEnabled: true });
  await render('WALL');
  expect(field()).not.toBeNull();
  expect(container.querySelector('[data-testid="free-color-unpriced"]')).toBeNull();
  await type('  #3A6');
  await click(apply()!);
  expect(picks).toEqual([{ key: nearestBuiltinKey('#33aa66', 'WALL'), colorHex: '#33aa66' }]);
  expect(String((picks[0] as { key: string }).key)).toMatch(/^wall\/paint-/);
});

it('flag on: an invalid code applies nothing and says so', async () => {
  useEditorStore.setState({ materialColorEnabled: true });
  await render('FLOOR');
  await type('mavi');
  await click(apply()!);
  expect(picks).toEqual([]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Geçerli bir renk kodu girin (ör. #a1b2c3).');
  expect(text().getAttribute('aria-invalid')).toBe('true');
});

it('a floor colour takes a floor/* fallback key, a ceiling colour a ceiling key', () => {
  expect(nearestBuiltinKey('#d9b98a', 'FLOOR')).toMatch(/^floor\//);
  expect(materialByKey(nearestBuiltinKey('#d9b98a', 'FLOOR')).color).toBeTruthy();
  expect(nearestBuiltinKey('#ffffff', 'CEILING')).toMatch(/^ceiling\//);
  expect(nearestBuiltinKey('#336699', 'WALL')).toMatch(/^wall\/paint-/);
});

it('flag on, colour applied: says it is unpriced and offers the nearest paint, whose button picks that product', async () => {
  useEditorStore.setState({ materialColorEnabled: true });
  await render('WALL', '#3a6a9c');
  await act(async () => {
    await vi.waitFor(() => expect(container.querySelector('[data-testid="paint-suggestion"]')).not.toBeNull(), { timeout: 2000 });
  });
  expect(container.querySelector('[data-testid="free-color-unpriced"]')?.textContent).toBe('Bu renk fiyatlandırılmaz.');
  expect(container.querySelector('[data-testid="paint-suggestion"]')?.textContent).toContain('Yakın boya: Mavi boya');
  await click(container.querySelector('[data-testid="paint-buy"]'));
  expect(picks).toEqual([{ key: 'wall/paint-white', productId: bluePaint.id }]);
  expect(useEditorStore.getState().products[bluePaint.id]).toBeDefined();
});

it('flag on, no paint near the colour (or none for the surface): the plain line, no button', async () => {
  useEditorStore.setState({ materialColorEnabled: true });
  await render('WALL', '#cc3333');
  await act(async () => {
    await vi.waitFor(() => expect(container.querySelector('[data-testid="paint-none"]')).not.toBeNull(), { timeout: 2000 });
  });
  expect(container.querySelector('[data-testid="paint-none"]')?.textContent).toBe('Bu renge yakın bir boya ürünü katalogda yok.');
  expect(container.querySelector('[data-testid="paint-buy"]')).toBeNull();
});

it('candidatesOf: LITRE paints only; the paint hex and each COLOUR variant hex (with its variantId); a tile and an unavailable paint give none', () => {
  const withVariants: EditorProduct = {
    ...bluePaint,
    variants: [
      { id: 'v-red', name: 'Kırmızı', type: 'COLOUR', value: '#C33', priceDelta: 0, available: true },
      { id: 'v-off', name: 'Kapalı', type: 'COLOUR', value: '#000000', priceDelta: 0, available: false },
      { id: 'v-tex', name: 'Doku', type: 'MATERIAL', value: 'https://x/y.jpg', priceDelta: 0, available: true },
    ],
  };
  const got = candidatesOf([withVariants, oak, { ...bluePaint, id: 'gone', available: false }]);
  expect(got.map((c) => [c.productId, c.variantId, c.paintHex])).toEqual([
    [bluePaint.id, undefined, '#336699'],
    [bluePaint.id, 'v-red', '#cc3333'],
  ]);
});
