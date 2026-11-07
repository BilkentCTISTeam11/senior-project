// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import i18n from '../../i18n';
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
const opening = { id: 'o1', type: 'DOOR' as const, width: 0.9, height: 2.1 };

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

async function renderPicker(resize: () => Promise<boolean>, target = opening) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OpeningProductPicker opening={target} resize={resize} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(container.textContent).toContain('Ahşap kapı'), { timeout: 2000 });
  });
  return [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Ahşap kapı'))!;
}

it('60-B: a pointer pick of a door lowers the phone openings sheet to small', async () => {
  act(() => useEditorStore.getState().openSheet('openings'));
  const card = await renderPicker(async () => true);
  await act(async () => {
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  expect(useEditorStore.getState().scene!.openings?.[0]?.productId).toBe(door.id);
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
