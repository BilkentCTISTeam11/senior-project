// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { type OpeningFitContext } from '@keyif/scene-engine';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { oak, surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { OpeningProductPicker } from './OpeningProductPicker';

vi.mock('../../api/client', () => ({ api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const door: EditorProduct = {
  ...oak,
  id: '00000000-0000-4000-8000-0000000000d1',
  slug: 'door',
  name: 'Ahşap kapı',
  kind: 'OBJECT',
  width: 0.9,
  height: 2.1,
  depth: 0.05,
  anchorType: 'WALL',
  variants: [],
  surface: null,
  opening: { productId: '00000000-0000-4000-8000-0000000000d1', openingType: 'DOOR', operation: 'SINGLE_LEAF' },
};
const opening = { id: 'o1', type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' as const };
const context: OpeningFitContext = { wallLength: 4, ceilingHeight: 2.6, siblings: [] };

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'room',
    name: 'd',
    version: 1,
    room: surfaceRoom,
    scene: surfaceScene(),
    products: [],
  });
  useEditorStore.setState({ openingPickerFor: 'o1' });
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) =>
      path.startsWith('/products/batch') ? [door] : { items: [door], page: 1, pageSize: 40, total: 1 },
    );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

type Apply = (product: EditorProduct | null, patch: unknown) => Promise<boolean>;
type PickerOpening = Omit<typeof opening, 'type'> & { type: 'DOOR' | 'WINDOW' };
async function renderPicker(apply: Apply, target: PickerOpening = opening, ctx = context, name = 'Ahşap kapı') {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OpeningProductPicker opening={target} context={ctx} apply={apply} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toContain(name), { timeout: 2000 });
  });
  return [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!;
}

it('60-B: a pointer pick of a door lowers the phone openings sheet to small', async () => {
  act(() => useEditorStore.getState().openSheet('openings'));
  const apply = vi.fn<Apply>(async () => true);
  const card = await renderPicker(apply);
  await act(async () => {
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: door.id }), expect.objectContaining({ swing: 'INWARD_LEFT' })); // exact size, but a door with no swing gets one
  expect(useEditorStore.getState().sheetSnap).toBe('small');
});

it('N1: a sheet switched while the resize was pending is not collapsed', async () => {
  act(() => useEditorStore.getState().openSheet('openings'));
  let finish: (ok: boolean) => void = () => {};
  // A narrower opening: picking the door resizes it first (awaited).
  const card = await renderPicker(() => new Promise<boolean>((done) => (finish = done)), { ...opening, width: 0.7 });
  act(() => {
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  act(() => useEditorStore.getState().openSheet('lighting'));
  await act(async () => finish(true));
  expect(useEditorStore.getState().sheet).toBe('lighting');
  expect(useEditorStore.getState().sheetSnap).toBe('half');
});

const texts = () => container.textContent ?? '';
const click = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
};
const cardOf = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!;

it('shows the nominal clear size on the card and the outer size the fit is judged on', async () => {
  const framed = { ...door, name: 'Nominal kapı', width: 1.04, height: 2.17, opening: { ...door.opening!, clearWidth: 0.9, clearHeight: 2.1 } };
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [framed] : { items: [framed], page: 1, pageSize: 40, total: 1 },
  );
  await renderPicker(async () => true, { ...opening, width: 1.04, height: 2.17 }, context, 'Nominal kapı');
  expect(texts()).toContain('90×210 cm');
  expect(texts()).toContain('Dış ölçü 104×217 cm');
  expect(texts()).toContain('Tam uyar');
});

it('a product of another size is labelled "Oda ölçüsü değişir" and picks with the recentred patch', async () => {
  const apply = vi.fn<Apply>(async () => true);
  const card = await renderPicker(apply, { ...opening, width: 0.7 });
  expect(texts()).toContain('Oda ölçüsü değişir');
  expect(texts()).toContain('Aşağıdakiler oda ölçüsünü değiştirir.'); // nothing fits, resize cards exist
  await click(card);
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: door.id }), expect.objectContaining({ width: 0.9, height: 2.1, offset: expect.closeTo(0.9, 6), sillHeight: 0, swing: 'INWARD_LEFT' }));
  expect(texts()).not.toContain('Dış ölçü');
});

it('a balcony door (sill 0) fits a DOOR opening of any sill and the patch sets the sill to 0', async () => {
  const balcony = { ...door, name: 'Balkon kapısı', width: 1, height: 2.2, opening: { ...door.opening!, sillHeight: 0 } };
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [balcony] : { items: [balcony], page: 1, pageSize: 40, total: 1 },
  );
  const apply = vi.fn<Apply>(async () => true);
  const card = await renderPicker(apply, { ...opening, width: 1, height: 2.2, sillHeight: 0.4 }, context, 'Balkon kapısı');
  expect(texts()).toContain('Yerden yükseklik 0 cm olur');
  await click(card);
  expect(apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sillHeight: 0 }));
});

it('a product the opening cannot take is disabled with the reason, and a window product is never offered for a door', async () => {
  const wide = { ...door, name: 'Geniş kapı', width: 3, height: 2.1 };
  const win = { ...door, id: '00000000-0000-4000-8000-0000000000w1', name: 'Pencere ürünü', opening: { ...door.opening!, openingType: 'WINDOW' as const } };
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [wide, win] : { items: [wide, win], page: 1, pageSize: 40, total: 2 },
  );
  await renderPicker(async () => true, opening, { ...context, wallLength: 2 }, 'Geniş kapı');
  expect(texts()).toContain('Bu genişlik duvara sığmıyor.');
  expect((cardOf('Geniş kapı') as HTMLButtonElement).disabled).toBe(true);
  expect(texts()).not.toContain('Pencere ürünü');
});

it('loads the next page of the listing past the first 40', async () => {
  const second = { ...door, id: '00000000-0000-4000-8000-0000000000d2', name: 'İkinci sayfa kapısı' };
  vi.mocked(api).mockImplementation(async (path) => {
    if (path.startsWith('/products/batch')) return path.includes('d2') ? [door, second] : [door];
    return path.includes('page=2')
      ? { items: [second], page: 2, pageSize: 40, total: 41 }
      : { items: [door], page: 1, pageSize: 40, total: 41 };
  });
  await renderPicker(async () => true);
  expect(texts()).toContain('Daha fazla göster (1 / 41)');
  await click(cardOf('Daha fazla göster'));
  await act(async () => {
    await vi.waitFor(() => expect(texts()).toContain('İkinci sayfa kapısı'), { timeout: 2000 });
  });
});

it('names the other designs of the room', async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OpeningProductPicker opening={opening} context={context} apply={async () => true} otherDesigns={2} />
      </QueryClientProvider>,
    );
  });
  expect(texts()).toContain('2 diğer tasarım bu odayı kullanıyor');
});

// CV2-16g2a (spec rev 2 section 8.4): a window product's spec sill (the denizlik, 0.90 m) is applied on pick, so the card says so first.
const pvcWindow: EditorProduct = {
  ...door,
  id: '00000000-0000-4000-8000-0000000000w9',
  slug: 'pvc-pencere',
  name: 'PVC Pencere, Tek Kanat Vasistas, Beyaz — 90 × 120 cm',
  width: 0.9,
  height: 1.22,
  opening: {
    productId: '00000000-0000-4000-8000-0000000000w9',
    openingType: 'WINDOW',
    operation: 'TILT_TURN',
    clearWidth: 0.9,
    clearHeight: 1.2,
    sillHeight: 0.9,
  },
};
const windowOpening = { id: 'o1', type: 'WINDOW' as const, width: 0.9, height: 1.22, sillHeight: 0.9, offset: 1, swing: 'NONE' as const };
const withWindow = () =>
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [pvcWindow] : { items: [pvcWindow], page: 1, pageSize: 40, total: 1 },
  );

it('a window pick keeps the sill of the opening: no sill note, and the patch carries the opening sill, not the spec sill (section 9)', async () => {
  withWindow();
  const apply = vi.fn<Apply>(async () => true);
  const card = await renderPicker(apply, { ...windowOpening, height: 1.2, sillHeight: 0.6 }, context, pvcWindow.name);
  expect(texts()).not.toContain('Denizlik yüksekliği');
  expect(texts()).not.toContain('Yerden yükseklik');
  await click(card);
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: pvcWindow.id }), expect.objectContaining({ height: 1.22, sillHeight: 0.6 }));
});

it('a RESIZE pick of a window (a 1.5 m window into the default 1.2 x 1.2 opening at sill 0.9) keeps the sill and applies the new size', async () => {
  const wide = {
    ...pvcWindow,
    name: 'PVC Pencere, Çift Kanat, Beyaz — 150 × 140 cm',
    width: 1.5,
    height: 1.42,
    opening: { ...pvcWindow.opening!, operation: 'DOUBLE_LEAF' as const, clearWidth: 1.5, clearHeight: 1.4 },
  };
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [wide] : { items: [wide], page: 1, pageSize: 40, total: 1 },
  );
  const apply = vi.fn<Apply>(async () => true);
  const card = await renderPicker(apply, { ...windowOpening, width: 1.2, height: 1.2, sillHeight: 0.9 }, context, wide.name);
  expect(texts()).toContain('Oda ölçüsü değişir');
  expect(texts()).not.toContain('Denizlik yüksekliği');
  await click(card);
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({ id: wide.id }),
    expect.objectContaining({ width: 1.5, height: 1.42, sillHeight: 0.9 }),
  );
});

it('a window product on an opening that already has its sill says nothing about the sill', async () => {
  withWindow();
  await renderPicker(async () => true, windowOpening, context, pvcWindow.name);
  expect(texts()).toContain('Tam uyar');
  expect(texts()).not.toContain('Denizlik yüksekliği');
  expect(texts()).not.toContain('Yerden yükseklik');
});

// CV2-16g1b-1a-ii: a barn is fitted by its HOLE (the clear size), a pocket door needs wall depth, both need free wall beside the hole.
const slider = (name: string, slideMode: 'SURFACE' | 'POCKET', extra: Partial<EditorProduct> = {}): EditorProduct => ({
  ...door,
  id: `00000000-0000-4000-8000-00000000${slideMode === 'SURFACE' ? 'b1' : 'c1'}00`,
  slug: slideMode,
  name,
  width: slideMode === 'SURFACE' ? 1.0 : 0.9,
  height: slideMode === 'SURFACE' ? 2.2 : 2.1,
  opening: { ...door.opening!, operation: 'SLIDING', slideMode, clearWidth: 0.9, clearHeight: 2.1, slideDepth: slideMode === 'SURFACE' ? 0.1 : 0.01, stackHint: 'LEFT' },
  ...extra,
});

it('a barn fits the 90 x 210 hole exactly (not the 100 x 220 leaf) and picks with the stack side', async () => {
  const barn = slider('Barn kapı', 'SURFACE');
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [barn] : { items: [barn], page: 1, pageSize: 40, total: 1 },
  );
  const apply = vi.fn<Apply>(async () => true);
  const card = await renderPicker(apply, { ...opening, offset: 1.5 }, { ...context, wallDepth: 0.1 }, 'Barn kapı');
  expect(texts()).toContain('Tam uyar');
  await click(card);
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: barn.id }), expect.objectContaining({ swing: 'INWARD_LEFT', width: 0.9, height: 2.1 }));
});

it('a barn with no free wall beside the hole is disabled with the reason', async () => {
  const barn = slider('Barn kapı', 'SURFACE');
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [barn] : { items: [barn], page: 1, pageSize: 40, total: 1 },
  );
  await renderPicker(async () => true, opening, { ...context, wallLength: 2.2, wallDepth: 0.1 }, 'Barn kapı');
  expect(texts()).toContain('yeterli boş duvar yok');
  expect((cardOf('Barn kapı') as HTMLButtonElement).disabled).toBe(true);
});

const pocketPicker = async (wallDepth: number) => {
  const pocket = slider('Cep kapı', 'POCKET');
  vi.mocked(api).mockImplementation(async (path) =>
    path.startsWith('/products/batch') ? [pocket] : { items: [pocket], page: 1, pageSize: 40, total: 1 },
  );
  await renderPicker(async () => true, { ...opening, swing: 'INWARD_LEFT' as never }, { ...context, wallDepth }, 'Cep kapı');
};

it('a pocket door is disabled in a wall thinner than 12.5 cm', async () => {
  await pocketPicker(0.1);
  expect(texts()).toContain('en az 12,5 cm kalınlık gerekir');
  expect((cardOf('Cep kapı') as HTMLButtonElement).disabled).toBe(true);
});

it('a pocket door is offered in a 12.5 cm wall', async () => {
  await pocketPicker(0.125);
  expect(texts()).not.toContain('en az 12,5 cm kalınlık gerekir');
  expect((cardOf('Cep kapı') as HTMLButtonElement).disabled).toBe(false);
});
