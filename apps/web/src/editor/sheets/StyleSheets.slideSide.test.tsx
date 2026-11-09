// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { oak } from '../surfaceProducts.fixtures';
import { RoomSheet } from './StyleSheets';

/** CV2-16g1b-1b-UI: the "Kapı & pencere" card of a door whose product slides shows stack-side chips; the wall action reaches the picker. */
vi.mock('../../api/client', () => ({
  api: vi.fn(),
  isApiError: (e: unknown) => typeof e === 'object' && e !== null && 'statusCode' in e,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PID = '00000000-0000-4000-8000-0000000000b1';
const product = (slideMode: 'SURFACE' | 'POCKET' | 'IN_FRAME' | null, operation: 'SLIDING' | 'SINGLE_LEAF' = 'SLIDING'): EditorProduct => ({
  ...oak,
  id: PID,
  slug: 'p',
  name: 'Deneme kapı',
  kind: 'OBJECT',
  width: slideMode === 'SURFACE' ? 1 : 0.9,
  height: slideMode === 'SURFACE' ? 2.2 : 2.1,
  depth: 0.05,
  anchorType: 'WALL',
  variants: [],
  surface: null,
  opening: { productId: PID, openingType: 'DOOR', operation, slideMode, clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT' },
});

const baseRoom = {
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 2.6,
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
};
const outerRoom = (offset: number, swing: string) =>
  RoomDocumentSchema.parse({ ...baseRoom, openings: [{ id: 'o1', wallIndex: 0, type: 'DOOR', offset, width: 0.9, height: 2.1, swing }] });
const interiorRoom = RoomDocumentSchema.parse({
  ...baseRoom,
  openings: [],
  structures: [{ id: 'w1', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 3, depth: 0.1, rotationY: 0 }],
  structureOpenings: [{ id: 'o1', structureId: 'w1', type: 'DOOR', offset: 1, width: 0.9, height: 2.1, swing: 'INWARD_LEFT' }],
});

let root: Root;
let container: HTMLDivElement;
let catalogue: EditorProduct[] = [];
let patched: unknown[] = [];
async function mount(room: ReturnType<typeof outerRoom>, fitted: EditorProduct | null, pickerOpen = false) {
  catalogue = fitted ? [fitted] : [];
  patched = [];
  const scene = { ...emptyScene('r'), ...(fitted ? { openings: [{ openingId: 'o1', productId: fitted.id }] } : {}) };
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene, products: fitted ? [fitted] : [] });
  useEditorStore.setState({ openingPickerFor: pickerOpen ? 'o1' : null, openDoors: {} });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoomSheet tab="openings" onClose={() => {}} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(api).mockReset().mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    if (path.startsWith('/rooms/') && options?.method === 'PATCH') {
      patched.push(options.body);
      const body = options.body as { openings?: unknown[]; structureOpenings?: unknown[]; structures?: unknown[] };
      const room = useEditorStore.getState().room!;
      return {
        id: 'r',
        updatedAt: 'x',
        document: { ...room, openings: body.openings ?? room.openings, structureOpenings: body.structureOpenings ?? room.structureOpenings, structures: body.structures ?? room.structures },
      };
    }
    if (path.startsWith('/designs/d/opening-product'))
      return { design: { version: 2, scene: useEditorStore.getState().scene }, room: { id: 'r', updatedAt: 'x', document: useEditorStore.getState().room } };
    if (path.startsWith('/products/batch')) return catalogue;
    return { items: catalogue, page: 1, pageSize: 40, total: catalogue.length };
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const card = () => container.querySelector('[data-testid="opening-card"]')!;
const chips = () => [...card().querySelectorAll('button[aria-pressed]')].map((b) => b.textContent);
const chip = (label: string) => [...card().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });

it('a sliding door shows Sola topla / Sağa topla instead of the hinge chips; the title and the aç/kapat button follow', async () => {
  await mount(outerRoom(2, 'INWARD_LEFT'), product('SURFACE'));
  expect(card().textContent).toContain('Toplanma yönü');
  expect(card().textContent).not.toContain('Açılış yönü');
  const labels = chips();
  expect(labels).toEqual(expect.arrayContaining(['Sola topla', 'Sağa topla']));
  for (const hinge of ['Yok', 'İçe sol', 'Dışa sol', 'İçe sağ', 'Dışa sağ']) expect(labels).not.toContain(hinge);
  expect(chip('Sola topla').getAttribute('aria-pressed')).toBe('true');
  expect(chip('Sağa topla').getAttribute('aria-pressed')).toBe('false');
  // aç/kapat stays and drives the same open flag.
  const open = [...card().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Kapıyı aç')!;
  await click(open);
  expect(useEditorStore.getState().openDoors.o1).toBe(true);
  expect([...card().querySelectorAll('button')].some((b) => b.textContent === 'Kapıyı kapat')).toBe(true);
});

it('Sağa topla saves INWARD_RIGHT through the room PATCH', async () => {
  await mount(outerRoom(2, 'INWARD_LEFT'), product('POCKET'));
  await click(chip('Sağa topla'));
  expect(patched).toHaveLength(1);
  expect((patched[0] as { openings: Array<{ swing: string }> }).openings[0]!.swing).toBe('INWARD_RIGHT');
});

it('a side with no free wall is disabled with the reason', async () => {
  await mount(outerRoom(1.0, 'INWARD_RIGHT'), product('SURFACE'));
  expect(chip('Sola topla').disabled).toBe(true);
  expect(chip('Sola topla').title).toContain('yeterli boş duvar yok');
  expect(chip('Sağa topla').disabled).toBe(false);
  // Visible text (not only the hover title): it names the blocked side and why, so a touch user learns it.
  expect(card().textContent).toContain('Kanat sola toplanamaz: yeterli boş duvar yok.');
  expect(card().textContent).not.toContain('Kanat sağa toplanamaz');
});

it('with swing NONE the effective side (stackHint LEFT) shows pressed; an OUTWARD door is pressed on its side and pressing it saves nothing', async () => {
  await mount(outerRoom(2, 'NONE'), product('POCKET'));
  expect(chip('Sola topla').getAttribute('aria-pressed')).toBe('true');
  expect(chip('Sağa topla').getAttribute('aria-pressed')).toBe('false');
  act(() => root.unmount());
  container.remove();
  await mount(outerRoom(2, 'OUTWARD_LEFT'), product('POCKET'));
  expect(chip('Sola topla').getAttribute('aria-pressed')).toBe('true');
  await click(chip('Sola topla'));
  expect(patched).toHaveLength(0);
});

it('a hinged door keeps the five hinge chips exactly', async () => {
  await mount(outerRoom(2, 'INWARD_LEFT'), product(null, 'SINGLE_LEAF'));
  expect(card().textContent).toContain('Açılış yönü');
  expect(card().textContent).not.toContain('Toplanma yönü');
  expect(chips().filter((c) => ['Yok', 'Sola topla', 'Sağa topla'].includes(c ?? ''))).toEqual(['Yok']);
  expect(chips().length).toBeGreaterThanOrEqual(5);
});

it('a door with no product, and a SLIDING product with no slide mode, keep the hinge chips', async () => {
  await mount(outerRoom(2, 'INWARD_LEFT'), null);
  expect(card().textContent).toContain('Açılış yönü');
  act(() => root.unmount());
  container.remove();
  await mount(outerRoom(2, 'INWARD_LEFT'), product(null));
  expect(card().textContent).toContain('Açılış yönü');
  expect(card().textContent).not.toContain('Sola topla');
});

it('an interior-wall pocket door blocked for wall depth offers "Duvarı 12,5 cm yap" in the sheet picker; the action PATCHes that wall only', async () => {
  const pocket = { ...product('POCKET'), id: '00000000-0000-4000-8000-0000000000c1' };
  await mount(interiorRoom as never, pocket, true);
  const action = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Duvarı 12,5 cm yap'));
  expect(action).toBeDefined();
  await click(action!);
  await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
  expect(patched).toHaveLength(1); // the pick went through, so the wall was not put back
  expect(vi.mocked(api).mock.calls.some((c) => String(c[0]).startsWith('/designs/d/opening-product'))).toBe(true);
  const body = patched[0] as { structures: Array<{ id: string; depth: number }>; openings?: unknown };
  expect(body.structures).toEqual([expect.objectContaining({ id: 'w1', depth: 0.125 })]);
  expect(body.openings).toBeUndefined();
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.125);
});
